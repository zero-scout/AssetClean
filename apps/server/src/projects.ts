import { createHash, randomBytes } from "node:crypto";
import { createReadStream, renameSync } from "node:fs";
import { rm, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { PROJECT_COLS, createAccess, nameOf, summarize, type ProjectRow, type Role } from "./access.ts";
import { HASH_RE, blobExists, blobPath, removeBlob, stageBlob } from "./blobs.ts";
import { HttpError, readJson, sendJson } from "./http.ts";
import { FREE_MAX_VERSIONS } from "./plans.ts";
import type { Deps, Route } from "./types.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const MB = 1024 * 1024;

const MAX_DOC_BYTES = 4 * MB;
const MAX_FILES = 5000;
const BLOB_BATCH_SIZE = 500;
const FSCK_CONCURRENCY = 32;
/** 每个项目最多留多少个历史版本 */
export const MAX_VERSIONS = FREE_MAX_VERSIONS;
/** 自动保存最短隔多久才留一版历史 */
const AUTO_SNAPSHOT_GAP = 5 * MINUTE;
/** 上传了但没被任何项目用上的文件，超过这么久才会被清理（给“先传文件、后提交项目”留时间） */
const ORPHAN_GRACE = HOUR;
/** 后台孤儿文件定时清理间隔 */
const ORPHAN_SWEEP_INTERVAL = 15 * MINUTE;
const SOURCES = ["psd", "png", "blank"];

type FileRef = { hash: string; size: number };

type Input = {
  name: string;
  width: number;
  height: number;
  nodeCount: number;
  source: string;
  doc: unknown;
  docText: string;
  docHash: string;
  files: FileRef[];
  thumbnail: string | null;
};

type FullRow = ProjectRow & { doc: string; files: string; doc_hash: string };
type SnapRow = { id: number; label: string; node_count: number; thumb_hash: string | null; doc: string; files: string; created_at: number };

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function bad(message: string, extra?: Record<string, unknown>): never {
  throw new HttpError(400, message, extra);
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) bad(`${label}不正确`);
  return value;
}

const CONTROL = /[\u0000-\u001f\u007f]/;

/** 直接输出已拼装好的合法 JSON 字符串，保留与 sendJson 完全一致的安全与缓存响应头。 */
function sendRawJson(res: ServerResponse, status: number, payload: string, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

export type ProjectsService = {
  routes: Route[];
  /** 立即扫描并清理所有超过宽限期的未引用孤儿文件（含从未建过项目的账号残留） */
  collectOrphans(): Promise<number>;
  close(): Promise<void>;
};

export function createProjects(deps: Deps, held?: () => boolean): ProjectsService {
  const { db, limiter, now, config, billing } = deps;
  const access = createAccess(db);
  let closed = false;

  /** 按 ownerId 维护在途流式上传预占字节，防止并发请求击穿云端配额。 */
  const inFlightBytes = new Map<number, number>();
  /** 按 (ownerId, hash) 串行化落盘与删除，避免并发重传与清理竞态误删文件。 */
  const blobLocks = new Map<string, Promise<void>>();
  const pendingSweeps = new Set<Promise<unknown>>();
  /** 按 ownerId 合并后台孤儿清理，避免高频保存重复扫描。 */
  const ownerSweeps = new Map<number, Promise<void>>();
  /** 已确认在磁盘存在的 blob 集合（key 为 `${ownerId}:${hash}`），热路径零 existsSync。 */
  const verifiedBlobs = new Set<string>();
  const blobKey = (ownerId: number, hash: string): string => `${ownerId}:${hash}`;

  async function withBlobLock<T>(ownerId: number, hash: string, run: () => Promise<T> | T): Promise<T> {
    const key = blobKey(ownerId, hash);
    const prev = blobLocks.get(key);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = prev ? prev.then(() => gate) : gate;
    blobLocks.set(key, next);
    if (prev) await prev;
    try {
      return await run();
    } finally {
      release();
      if (blobLocks.get(key) === next) blobLocks.delete(key);
    }
  }

  const q = {
    list: db.prepare(`SELECT ${PROJECT_COLS} FROM projects WHERE user_id = ? ORDER BY updated_at DESC`),
    count: db.prepare("SELECT COUNT(*) AS n FROM projects WHERE user_id = ?"),
    get: db.prepare(`SELECT ${PROJECT_COLS}, doc, files, doc_hash FROM projects WHERE id = ?`),
    insert: db.prepare("INSERT INTO projects (id, user_id, name, width, height, node_count, source, revision, thumb_hash, doc, files, doc_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)"),
    update: db.prepare("UPDATE projects SET name = ?, width = ?, height = ?, node_count = ?, source = ?, revision = revision + 1, thumb_hash = ?, doc = ?, files = ?, doc_hash = ?, updated_at = ? WHERE id = ? AND revision = ?"),
    remove: db.prepare("DELETE FROM projects WHERE id = ?"),
    latestSnap: db.prepare("SELECT id, doc_hash, created_at FROM project_versions WHERE project_id = ? ORDER BY id DESC LIMIT 1"),
    insertSnap: db.prepare("INSERT INTO project_versions (project_id, label, width, height, node_count, source, thumb_hash, doc, files, doc_hash, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
    listSnaps: db.prepare("SELECT v.id, v.label, v.node_count, v.thumb_hash, v.created_at, u.display_name, u.email FROM project_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.project_id = ? ORDER BY v.id DESC"),
    getSnap: db.prepare("SELECT id, label, node_count, thumb_hash, doc, files, created_at FROM project_versions WHERE project_id = ? AND id = ?"),
    snapsToPrune: db.prepare("SELECT files FROM project_versions WHERE project_id = ? AND id NOT IN (SELECT id FROM project_versions WHERE project_id = ? ORDER BY id DESC LIMIT ?)"),
    pruneSnaps: db.prepare("DELETE FROM project_versions WHERE project_id = ? AND id NOT IN (SELECT id FROM project_versions WHERE project_id = ? ORDER BY id DESC LIMIT ?)"),
    snapFiles: db.prepare("SELECT files FROM project_versions WHERE project_id = ?"),
    addLink: db.prepare("INSERT OR IGNORE INTO project_files (project_id, hash) VALUES (?, ?)"),
    delLink: db.prepare("DELETE FROM project_files WHERE project_id = ? AND hash = ?"),
    projectHashes: db.prepare("SELECT hash FROM project_files WHERE project_id = ?"),
    usedElsewhere: db.prepare("SELECT 1 AS ok FROM project_files pf JOIN projects p ON p.id = pf.project_id WHERE p.user_id = ? AND pf.hash = ? LIMIT 1"),
    hasLink: db.prepare("SELECT 1 AS ok FROM project_files WHERE project_id = ? AND hash = ?"),
    userExists: db.prepare("SELECT id FROM users WHERE id = ?"),
    allBlobs: db.prepare("SELECT user_id, hash FROM blobs"),
    blob: db.prepare("SELECT size, created_at FROM blobs WHERE user_id = ? AND hash = ?"),
    blobsBatch: db.prepare("SELECT hash, size FROM blobs WHERE user_id = ? AND hash IN (SELECT value FROM json_each(?))"),
    putBlob: db.prepare("INSERT OR REPLACE INTO blobs (user_id, hash, size, created_at) VALUES (?, ?, ?, ?)"),
    delBlob: db.prepare("DELETE FROM blobs WHERE user_id = ? AND hash = ?"),
    used: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM blobs WHERE user_id = ?"),
    orphans: db.prepare("SELECT b.hash FROM blobs b WHERE b.user_id = ? AND b.created_at < ? AND NOT EXISTS (SELECT 1 FROM project_files pf JOIN projects p ON p.id = pf.project_id WHERE p.user_id = b.user_id AND pf.hash = b.hash)"),
    allOrphans: db.prepare("SELECT b.user_id, b.hash FROM blobs b WHERE b.created_at < ? AND NOT EXISTS (SELECT 1 FROM project_files pf JOIN projects p ON p.id = pf.project_id WHERE p.user_id = b.user_id AND pf.hash = b.hash) LIMIT 500"),
  };

  /** 启动期异步自检：校验已有 blobs 记录在磁盘上是否真实存在，对账掉外部误删的记录并预热 verifiedBlobs。 */
  let startupFsck: Promise<void> | null = null;
  {
    const initialRows = q.allBlobs.all() as unknown as Array<{ user_id: number; hash: string }>;
    if (initialRows.length > 0) {
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (!closed) {
          const index = cursor++;
          if (index >= initialRows.length) return;
          const row = initialRows[index]!;
          const ownerId = Number(row.user_id);
          const hash = row.hash;
          const info = await stat(blobPath(config.blobDir, ownerId, hash)).catch(() => null);
          if (closed) return;
          if (info?.isFile()) {
            verifiedBlobs.add(blobKey(ownerId, hash));
          } else {
            await withBlobLock(ownerId, hash, () => {
              if (closed || held?.()) return;
              const removed = transaction(db, () => {
                if (!blobExists(config.blobDir, ownerId, hash)) {
                  q.delBlob.run(ownerId, hash);
                  return true;
                }
                return false;
              });
              if (removed) verifiedBlobs.delete(blobKey(ownerId, hash));
              else verifiedBlobs.add(blobKey(ownerId, hash));
            });
          }
        }
      };
      const workers = Math.min(FSCK_CONCURRENCY, initialRows.length);
      const task = Promise.all(Array.from({ length: workers }, () => worker()))
        .then(() => undefined)
        .catch((error) => console.error("[blobs] 启动自检出错", (error as Error).message))
        .finally(() => {
          if (startupFsck === task) startupFsck = null;
          pendingSweeps.delete(task);
        });
      startupFsck = task;
      pendingSweeps.add(task);
    }
  }

  /** 文件都存在项目主人名下，占主人的空间：成员往共享项目里传图，算主人的；上限按主人的生效套餐。 */
  const usage = (ownerId: number) => ({ used: Number((q.used.get(ownerId) as unknown as { n: number }).n), quota: billing.effective(ownerId).entitlements.storageBytes });

  function limitWrites(userId: number): void {
    if (!limiter.take(`proj-write:${userId}`, 300, MINUTE)) throw new HttpError(429, "操作太频繁，请稍后再试");
  }

  /** 按权限取项目：没关系的人 404，权限不够 403。 */
  function openProject(id: string, userId: number, need: Role): { row: FullRow; role: Role; ownerId: number } {
    const granted = access(id, userId, need);
    const row = q.get.get(id) as unknown as FullRow | undefined;
    if (!row) throw new HttpError(404, "找不到这个云端项目");
    return { row, ...granted };
  }

  /** 按 500 分块批量查询 ownerId 名下已落库且在磁盘上存在的 blob，热路径零同步 stat。 */
  function fetchExistingBlobs(ownerId: number, uniqueHashes: string[]): Map<string, number> {
    const found = new Map<string, number>();
    if (uniqueHashes.length === 0) return found;
    for (let offset = 0; offset < uniqueHashes.length; offset += BLOB_BATCH_SIZE) {
      const chunk = offset === 0 && uniqueHashes.length <= BLOB_BATCH_SIZE
        ? uniqueHashes
        : uniqueHashes.slice(offset, offset + BLOB_BATCH_SIZE);
      const rows = q.blobsBatch.all(ownerId, JSON.stringify(chunk)) as unknown as Array<{ hash: string; size: number }>;
      for (const row of rows) {
        const key = blobKey(ownerId, row.hash);
        if (verifiedBlobs.has(key)) {
          found.set(row.hash, Number(row.size));
        } else if (blobExists(config.blobDir, ownerId, row.hash)) {
          verifiedBlobs.add(key);
          found.set(row.hash, Number(row.size));
        }
      }
    }
    return found;
  }

  function parseFiles(value: unknown, ownerId: number): FileRef[] {
    if (!Array.isArray(value) || value.length > MAX_FILES) bad(`文件列表不正确（最多 ${MAX_FILES} 个）`);
    const entries: FileRef[] = [];
    const seen = new Map<string, FileRef>();
    for (const item of value) {
      const entry = item as { hash?: unknown; size?: unknown } | null;
      if (!entry || typeof entry.hash !== "string" || !HASH_RE.test(entry.hash)) bad("文件列表里有不合法的校验值");
      const size = integer(entry.size, "文件大小", 0, Number.MAX_SAFE_INTEGER);
      const ref: FileRef = { hash: entry.hash, size };
      entries.push(ref);
      seen.set(entry.hash, ref);
    }
    if (entries.length === 0) return [];
    const existing = fetchExistingBlobs(ownerId, [...seen.keys()]);
    const missing: string[] = [];
    const missingSet = new Set<string>();
    for (const entry of entries) {
      const actualSize = existing.get(entry.hash);
      if (actualSize === undefined || actualSize !== entry.size) {
        if (!missingSet.has(entry.hash)) {
          missingSet.add(entry.hash);
          missing.push(entry.hash);
        }
      }
    }
    if (missing.length > 0) bad(`有 ${missing.length} 个文件还没有上传完整，请重试`, { code: "missing-files", missing: missing.slice(0, 200) });
    return [...seen.values()];
  }

  function parseInput(body: Record<string, unknown>, ownerId: number): Input {
    if (typeof body.name !== "string") bad("请给项目起个名字");
    const name = body.name.trim();
    if (name.length < 1 || name.length > 120 || CONTROL.test(name)) bad("项目名称要在 1 到 120 个字符之间");
    const meta = (body.meta ?? {}) as Record<string, unknown>;
    const width = integer(meta.width, "画布宽度", 1, 100000);
    const height = integer(meta.height, "画布高度", 1, 100000);
    const nodeCount = integer(meta.nodeCount, "节点数量", 0, 10_000_000);
    if (typeof meta.source !== "string" || !SOURCES.includes(meta.source)) bad("项目来源不正确");
    if (typeof body.doc !== "object" || body.doc === null || Array.isArray(body.doc)) bad("项目内容格式不正确");
    const docText = JSON.stringify(body.doc);
    if (Buffer.byteLength(docText) > MAX_DOC_BYTES) throw new HttpError(413, "项目内容太大");
    const files = parseFiles(body.files, ownerId);
    let thumbnail: string | null = null;
    if (body.thumbnail !== undefined && body.thumbnail !== null) {
      if (typeof body.thumbnail !== "string" || !files.some((file) => file.hash === body.thumbnail)) bad("缩略图必须在文件列表里");
      thumbnail = body.thumbnail;
    }
    return { name, width, height, nodeCount, source: meta.source, doc: body.doc, docText, docHash: createHash("sha256").update(docText).digest("hex"), files, thumbnail };
  }

  const hashesOf = (projectId: string) => (q.projectHashes.all(projectId) as unknown as Array<{ hash: string }>).map((row) => row.hash);

  /** 新建项目首次登记文件引用。 */
  function relinkInitial(projectId: string, files: FileRef[]): void {
    for (const file of files) q.addLink.run(projectId, file.hash);
  }

  /**
   * 增量更新 project_files 引用：
   * - 文件集合未变且无快照被裁剪时，零 SQL 直接返回 []；
   * - 仅对新增哈希执行 INSERT OR IGNORE；
   * - 仅在存在移除候选（含被裁剪旧快照中引用过的哈希）时扫描剩余历史快照，精准删除真正不再被引用的链接并返回待释放列表。
   */
  function relinkIncremental(projectId: string, prevFilesJson: string, nextFilesJson: string, nextFiles: FileRef[], prunedHashes: string[]): string[] {
    if (prevFilesJson === nextFilesJson && prunedHashes.length === 0) return [];

    const prevSet = new Set<string>();
    for (const file of JSON.parse(prevFilesJson) as FileRef[]) prevSet.add(file.hash);
    const nextSet = new Set<string>();
    for (const file of nextFiles) nextSet.add(file.hash);

    const added: string[] = [];
    for (const hash of nextSet) {
      if (!prevSet.has(hash)) added.push(hash);
    }

    const candidates = new Set<string>();
    for (const hash of prevSet) {
      if (!nextSet.has(hash)) candidates.add(hash);
    }
    for (const hash of prunedHashes) {
      if (!nextSet.has(hash)) candidates.add(hash);
    }

    if (added.length === 0 && candidates.size === 0) return [];

    for (const hash of added) q.addLink.run(projectId, hash);
    if (candidates.size === 0) return [];

    for (const row of q.snapFiles.all(projectId) as unknown as Array<{ files: string }>) {
      for (const file of JSON.parse(row.files) as FileRef[]) {
        if (candidates.delete(file.hash) && candidates.size === 0) return [];
      }
    }

    const released: string[] = [];
    for (const hash of candidates) {
      const del = q.delLink.run(projectId, hash);
      if (Number(del.changes) > 0) released.push(hash);
    }
    return released;
  }

  /** 这些文件如果已经没有任何项目在用，立刻删掉，让云端空间马上腾出来（加锁防止与同哈希重传竞态）。 */
  async function releaseFiles(ownerId: number, hashes: string[]): Promise<void> {
    for (const hash of hashes) {
      if (closed) return;
      await withBlobLock(ownerId, hash, async () => {
        if (closed) return;
        const shouldRemove = transaction(db, () => {
          if (q.usedElsewhere.get(ownerId, hash)) return false;
          q.delBlob.run(ownerId, hash);
          return true;
        });
        if (shouldRemove) {
          verifiedBlobs.delete(blobKey(ownerId, hash));
          await removeBlob(blobPath(config.blobDir, ownerId, hash)).catch(() => undefined);
        }
      });
    }
  }

  function addSnapshot(projectId: string, label: string, input: Input, filesJson: string, time: number, authorId: number): void {
    q.insertSnap.run(projectId, label, input.width, input.height, input.nodeCount, input.source, input.thumbnail, input.docText, filesJson, input.docHash, time, authorId);
  }

  /** 按规则决定这次保存要不要留一版历史；裁剪旧版本前先读出它们的 files 列表交给增量 relink，避免独占旧文件泄漏。 */
  function maybeSnapshot(projectId: string, input: Input, filesJson: string, mode: "auto" | "force", time: number, authorId: number, maxVersions: number): { snapAdded: boolean; prunedHashes: string[] } {
    const latest = q.latestSnap.get(projectId) as unknown as { doc_hash: string; created_at: number } | undefined;
    const same = latest?.doc_hash === input.docHash;
    const due = mode === "force" ? !same : !latest || (!same && time - Number(latest.created_at) >= AUTO_SNAPSHOT_GAP);
    if (!due) return { snapAdded: false, prunedHashes: [] };
    addSnapshot(projectId, mode === "force" ? "手动保存" : "自动保存", input, filesJson, time, authorId);
    const toPrune = q.snapsToPrune.all(projectId, projectId, maxVersions) as unknown as Array<{ files: string }>;
    const prunedHashes: string[] = [];
    if (toPrune.length > 0) {
      const seenPruned = new Set<string>();
      for (const row of toPrune) {
        for (const file of JSON.parse(row.files) as FileRef[]) {
          if (!seenPruned.has(file.hash)) {
            seenPruned.add(file.hash);
            prunedHashes.push(file.hash);
          }
        }
      }
      q.pruneSnaps.run(projectId, projectId, maxVersions);
    }
    return { snapAdded: true, prunedHashes };
  }

  async function removeOrphanEntry(ownerId: number, hash: string, cutoff: number): Promise<boolean> {
    if (closed) return false;
    return withBlobLock(ownerId, hash, async () => {
      if (closed) return false;
      const shouldRemove = transaction(db, () => {
        const row = q.blob.get(ownerId, hash) as unknown as { size: number; created_at: number } | undefined;
        // 并发重传会刷新 created_at；若已被重传或被新项目引用则跳过清理
        if (!row || Number(row.created_at) >= cutoff) return false;
        if (q.usedElsewhere.get(ownerId, hash)) return false;
        q.delBlob.run(ownerId, hash);
        return true;
      });
      if (shouldRemove) {
        verifiedBlobs.delete(blobKey(ownerId, hash));
        await removeBlob(blobPath(config.blobDir, ownerId, hash)).catch(() => undefined);
      }
      return shouldRemove;
    });
  }

  /** 按 ownerId 合并的后台孤儿清理，不阻塞 PUT/DELETE 响应的磁盘删除链路，close() 会安全等待其完成。 */
  function scheduleGarbageCollect(ownerId: number): void {
    if (closed || ownerSweeps.has(ownerId)) return;
    const cutoff = now() - ORPHAN_GRACE;
    const rows = q.orphans.all(ownerId, cutoff) as unknown as Array<{ hash: string }>;
    if (rows.length === 0) return;
    const task = (async () => {
      for (const { hash } of rows) {
        if (closed) return;
        await removeOrphanEntry(ownerId, hash, cutoff);
      }
    })()
      .catch((error) => console.error("[blobs] 清理孤儿文件出错", (error as Error).message))
      .finally(() => {
        ownerSweeps.delete(ownerId);
        pendingSweeps.delete(task);
      });
    ownerSweeps.set(ownerId, task);
    pendingSweeps.add(task);
  }

  async function collectOrphans(): Promise<number> {
    if (closed || held?.()) return 0;
    const cutoff = now() - ORPHAN_GRACE;
    const rows = q.allOrphans.all(cutoff) as unknown as Array<{ user_id: number; hash: string }>;
    let removed = 0;
    for (const row of rows) {
      if (closed) break;
      if (await removeOrphanEntry(Number(row.user_id), row.hash, cutoff)) removed++;
    }
    return removed;
  }

  const orphanTimer = setInterval(() => {
    const task = collectOrphans().catch((error) => console.error("[blobs] 清理孤儿文件出错", (error as Error).message));
    pendingSweeps.add(task);
    void task.finally(() => pendingSweeps.delete(task));
  }, ORPHAN_SWEEP_INTERVAL);
  orphanTimer.unref();

  /** 往哪个目录传文件：带了 project 参数就是往那个项目里传（要有编辑权限，传到主人名下），否则传到自己名下。 */
  function storageOwner(userId: number, projectId: unknown): number {
    if (projectId === undefined || projectId === null || projectId === "") return userId;
    if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{3,64}$/.test(projectId)) bad("项目 id 不正确");
    return access(projectId, userId, "editor").ownerId;
  }

  const route = (method: Route["method"], pattern: RegExp, handler: Route["handler"]): Route => ({ method, pattern, handler });
  const ID = "([A-Za-z0-9_-]{3,64})";

  const routes: Route[] = [
    route("GET", /^\/api\/projects$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      if (startupFsck) await startupFsck;
      const rows = q.list.all(user.id) as unknown as ProjectRow[];
      sendJson(res, 200, { projects: rows.map(summarize), usage: usage(user.id) });
    }),

    route("POST", /^\/api\/projects$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      limitWrites(user.id);
      const maxProjects = billing.effective(user.id).entitlements.maxProjects;
      if (Number((q.count.get(user.id) as unknown as { n: number }).n) >= maxProjects) throw new HttpError(409, `云端项目数量已达上限（${maxProjects} 个）`);
      if (startupFsck) await startupFsck;
      const input = parseInput(await readJson(req, 10 * MB), user.id);
      const id = `pr_${randomBytes(12).toString("base64url")}`;
      const time = now();
      const filesJson = JSON.stringify(input.files);
      transaction(db, () => {
        // 读取 10MB 请求体期间可能有并发建项目请求完成，在事务内复核上限防止 TOCTOU 穿透
        const freshMax = billing.effective(user.id).entitlements.maxProjects;
        if (Number((q.count.get(user.id) as unknown as { n: number }).n) >= freshMax) {
          throw new HttpError(409, `云端项目数量已达上限（${freshMax} 个）`);
        }
        q.insert.run(id, user.id, input.name, input.width, input.height, input.nodeCount, input.source, input.thumbnail, input.docText, filesJson, input.docHash, time, time);
        addSnapshot(id, "首次上传", input, filesJson, time, user.id);
        relinkInitial(id, input.files);
      });
      sendJson(res, 201, { project: summarize(openProject(id, user.id, "owner").row) });
    }),

    route("GET", new RegExp(`^/api/projects/${ID}$`), ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      const { row, role } = openProject(id!, user.id, "viewer");
      const payload = `{"project":${JSON.stringify(summarize(row))},"role":${JSON.stringify(role)},"doc":${row.doc},"files":${row.files}}`;
      sendRawJson(res, 200, payload);
    }),

    // 只看版本号和我的权限，不带项目内容：打开项目时用它对账，很轻
    route("GET", new RegExp(`^/api/projects/${ID}/summary$`), ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      const { row, role } = openProject(id!, user.id, "viewer");
      sendJson(res, 200, { project: summarize(row), role });
    }),

    route("PUT", new RegExp(`^/api/projects/${ID}$`), async ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      // 先确认有权限并过限流，再读取最多 10MB 请求体：没关系的人一律 404，不浪费内存与带宽
      const { row, ownerId } = openProject(id!, user.id, "editor");
      limitWrites(user.id);
      const body = await readJson(req, 10 * MB);
      if (startupFsck) await startupFsck;
      const input = parseInput(body, ownerId);
      const mode = body.snapshot === "force" ? "force" : "auto";
      const base = integer(body.baseRevision, "版本号", 0, Number.MAX_SAFE_INTEGER);
      if (base !== Number(row.revision)) throw new HttpError(409, "云端有更新的版本", { code: "conflict", revision: Number(row.revision) });
      const time = now();
      const nextFilesJson = JSON.stringify(input.files);
      const released = transaction(db, () => {
        // 读取 10MB 请求体期间成员权限可能已被撤销或降为只读，事务内复核写权限
        const fresh = openProject(id!, user.id, "editor");
        const prevFilesJson = fresh.row.files;
        const result = q.update.run(input.name, input.width, input.height, input.nodeCount, input.source, input.thumbnail, input.docText, nextFilesJson, input.docHash, time, id!, base);
        if (Number(result.changes) !== 1) throw new HttpError(409, "云端有更新的版本", { code: "conflict", revision: Number(fresh.row.revision) });
        const { prunedHashes } = maybeSnapshot(id!, input, nextFilesJson, mode, time, user.id, billing.effective(fresh.ownerId).entitlements.maxVersions);
        return relinkIncremental(id!, prevFilesJson, nextFilesJson, input.files, prunedHashes);
      });
      if (released.length > 0) await releaseFiles(ownerId, released);
      scheduleGarbageCollect(ownerId);
      sendJson(res, 200, { project: summarize(openProject(id!, user.id, "editor").row) });
    }),

    route("DELETE", new RegExp(`^/api/projects/${ID}$`), async ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      limitWrites(user.id);
      if (startupFsck) await startupFsck;
      const { ownerId } = openProject(id!, user.id, "owner");
      const hashes = hashesOf(id!);
      transaction(db, () => q.remove.run(id!));
      // 这个项目独占的文件马上删掉，云端空间立刻腾出来；上传了但没人用的文件在后台按宽限期清理
      await releaseFiles(ownerId, hashes);
      scheduleGarbageCollect(ownerId);
      sendJson(res, 200, { ok: true });
    }),

    route("GET", new RegExp(`^/api/projects/${ID}/versions$`), ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      openProject(id!, user.id, "viewer");
      const rows = q.listSnaps.all(id!) as unknown as Array<{ id: number; label: string; node_count: number; thumb_hash: string | null; created_at: number; display_name: string | null; email: string | null }>;
      sendJson(res, 200, {
        versions: rows.map((row) => ({
          id: Number(row.id),
          label: row.label,
          nodeCount: Number(row.node_count),
          thumbnail: row.thumb_hash,
          createdAt: Number(row.created_at),
          author: row.email ? nameOf({ display_name: row.display_name, email: row.email }) : null,
        })),
      });
    }),

    route("GET", new RegExp(`^/api/projects/${ID}/versions/([0-9]{1,12})$`), ({ req, res }, [id, versionId]) => {
      const user = deps.requireUser(req);
      openProject(id!, user.id, "viewer");
      const snap = q.getSnap.get(id!, Number(versionId)) as unknown as SnapRow | undefined;
      if (!snap) throw new HttpError(404, "找不到这个历史版本");
      const version = {
        id: Number(snap.id),
        label: snap.label,
        nodeCount: Number(snap.node_count),
        thumbnail: snap.thumb_hash,
        createdAt: Number(snap.created_at),
      };
      const payload = `{"version":${JSON.stringify(version)},"doc":${snap.doc},"files":${snap.files}}`;
      sendRawJson(res, 200, payload);
    }),

    route("GET", new RegExp(`^/api/projects/${ID}/files/([0-9a-f]{64})$`), async ({ req, res }, [id, hash]) => {
      const user = deps.requireUser(req);
      const { ownerId } = access(id!, user.id, "viewer");
      if (!q.hasLink.get(id!, hash!)) throw new HttpError(404, "找不到这个文件");
      const path = blobPath(config.blobDir, ownerId, hash!);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) {
        // 磁盘文件缺失时自愈内存集合与数据库记录，让后续 check / 重传及时感知
        verifiedBlobs.delete(blobKey(ownerId, hash!));
        await withBlobLock(ownerId, hash!, () => {
          if (closed) return;
          const removed = transaction(db, () => {
            if (!blobExists(config.blobDir, ownerId, hash!)) {
              q.delBlob.run(ownerId, hash!);
              return true;
            }
            return false;
          });
          if (!removed) verifiedBlobs.add(blobKey(ownerId, hash!));
        });
        throw new HttpError(404, "找不到这个文件");
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": info.size,
        // 文件名就是内容的哈希，永远不会变；带 private 是因为只有有权限的登录用户能取
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment",
      });
      try {
        await pipeline(createReadStream(path), res);
      } catch {
        res.destroy();
      }
    }),

    route("POST", /^\/api\/blobs\/check$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      if (!limiter.take(`blob-check:${user.id}`, 120, MINUTE)) throw new HttpError(429, "检查太频繁，请稍后再试");
      const body = await readJson(req, 1 * MB);
      const ownerId = storageOwner(user.id, body.projectId);
      if (!Array.isArray(body.hashes) || body.hashes.length > MAX_FILES) bad(`校验值列表不正确（最多 ${MAX_FILES} 个）`);
      const uniqueHashes: string[] = [];
      const seenHashes = new Set<string>();
      for (const hash of body.hashes as unknown[]) {
        if (typeof hash !== "string" || !HASH_RE.test(hash)) bad("校验值格式不正确");
        if (!seenHashes.has(hash)) {
          seenHashes.add(hash);
          uniqueHashes.push(hash);
        }
      }
      if (startupFsck) await startupFsck;
      const existing = fetchExistingBlobs(ownerId, uniqueHashes);
      const missing = uniqueHashes.filter((hash) => !existing.has(hash));
      sendJson(res, 200, { missing, usage: usage(ownerId) });
    }),

    route("PUT", /^\/api\/blobs\/([0-9a-f]{64})$/, async ({ req, res }, [hash]) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      if (!/^application\/octet-stream\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "文件要用 application/octet-stream 上传");
      if (!limiter.take(`blob-put:${user.id}`, 600, MINUTE)) throw new HttpError(429, "上传太频繁，请稍后再试");
      if (startupFsck) await startupFsck;
      const projectId = new URL(req.url ?? "/", "http://localhost").searchParams.get("project");
      const ownerId = storageOwner(user.id, projectId);
      // 排队或流式接收期间会话、项目和协作权限都可能发生变化。
      const confirmUpload = () => {
        const current = deps.requireUser(req);
        deps.requireVerified(current);
        if (current.id !== user.id || storageOwner(current.id, projectId) !== ownerId) throw new HttpError(404, "项目不存在");
      };
      const quotaError = () => {
        const space = ownerId === user.id ? "云端空间" : "项目主人的云端空间";
        const action = ownerId === user.id ? "请释放空间后重试。" : "请联系项目主人释放空间后重试。";
        const message = config.betaMode ? space + "不足，" + action : space + "不够了（套餐已到期或空间已满）";
        return new HttpError(413, message, { code: "quota" });
      };

      // 快路径同样走同哈希锁与事务并刷新 created_at，防止刚返回 existed:true 就被并发清理/孤儿回收误删
      const fastExisting = await withBlobLock(ownerId, hash!, () => {
        const size = transaction(db, () => {
          confirmUpload();
          const existing = q.blob.get(ownerId, hash!) as unknown as { size: number } | undefined;
          if (!existing || !blobExists(config.blobDir, ownerId, hash!)) return null;
          q.putBlob.run(ownerId, hash!, Number(existing.size), now());
          return Number(existing.size);
        });
        if (size !== null) verifiedBlobs.add(blobKey(ownerId, hash!));
        else verifiedBlobs.delete(blobKey(ownerId, hash!));
        return size;
      });
      if (fastExisting !== null) {
        req.resume();
        sendJson(res, 200, { ok: true, size: fastExisting, existed: true });
        return;
      }

      const rawLength = req.headers["content-length"];
      const declared = rawLength !== undefined ? Number(rawLength) : 0;
      if (!Number.isFinite(declared) || declared < 0) throw new HttpError(400, "Content-Length 不正确");
      if (declared > config.maxBlobBytes) throw new HttpError(413, `单个文件最大 ${Math.floor(config.maxBlobBytes / MB)} MB`, { code: "too-large" });

      const currentInFlight = inFlightBytes.get(ownerId) ?? 0;
      const { used, quota } = usage(ownerId);
      const room = quota - used - currentInFlight;
      if (declared > room || (declared === 0 && room < 0)) throw quotaError();

      let reserved = declared > 0 ? declared : 0;
      if (reserved > 0) inFlightBytes.set(ownerId, currentInFlight + reserved);
      const finalPath = blobPath(config.blobDir, ownerId, hash!);
      let tempPath: string | null = null;
      try {
        const staged = await stageBlob(req, {
          path: finalPath,
          hash: hash!,
          limit: config.maxBlobBytes,
          onBytes: (_delta, total) => {
            if (total > config.maxBlobBytes) {
              throw new HttpError(413, `单个文件最大 ${Math.floor(config.maxBlobBytes / MB)} MB`, { code: "too-large" });
            }
            if (total > reserved) {
              const extra = total - reserved;
              const liveInFlight = inFlightBytes.get(ownerId) ?? 0;
              const live = usage(ownerId);
              if (live.used + liveInFlight + extra > live.quota) {
                throw quotaError();
              }
              inFlightBytes.set(ownerId, liveInFlight + extra);
              reserved += extra;
            }
          },
        });
        tempPath = staged.tempPath;
        const size = staged.size;

        const outcome = await withBlobLock(ownerId, hash!, () => {
          const result = transaction(db, () => {
            if (!q.userExists.get(ownerId)) {
              return { status: "user-gone" as const };
            }
            confirmUpload();
            const already = q.blob.get(ownerId, hash!) as unknown as { size: number } | undefined;
            if (already && blobExists(config.blobDir, ownerId, hash!)) {
              // 刷新时间戳防止正要提交的同名文件被孤儿清理误删
              q.putBlob.run(ownerId, hash!, Number(already.size), now());
              return { status: "existed" as const, size: Number(already.size) };
            }
            const fresh = usage(ownerId);
            if (fresh.used + size > fresh.quota) {
              return { status: "quota" as const };
            }
            q.putBlob.run(ownerId, hash!, size, now());
            renameSync(tempPath!, finalPath);
            tempPath = null;
            return { status: "stored" as const, size };
          });
          if (result.status === "stored" || result.status === "existed") {
            verifiedBlobs.add(blobKey(ownerId, hash!));
          }
          return result;
        });

        if (outcome.status === "user-gone") {
          if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
          tempPath = null;
          // 注销账号与流式上传并发时，顺手清掉刚建出的孤儿用户目录
          await rm(join(config.blobDir, String(ownerId)), { recursive: true, force: true }).catch(() => undefined);
          throw new HttpError(ownerId === user.id ? 401 : 404, ownerId === user.id ? "账号已注销" : "项目主人账号已不存在");
        }
        if (outcome.status === "existed") {
          if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
          tempPath = null;
          sendJson(res, 200, { ok: true, size: outcome.size, existed: true });
          return;
        }
        if (outcome.status === "quota") {
          if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
          tempPath = null;
          throw quotaError();
        }
        sendJson(res, 200, { ok: true, size: outcome.size });
      } finally {
        if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
        if (reserved > 0) {
          const next = (inFlightBytes.get(ownerId) ?? 0) - reserved;
          if (next > 0) inFlightBytes.set(ownerId, next);
          else inFlightBytes.delete(ownerId);
        }
      }
    }),
  ];

  return {
    routes,
    collectOrphans,
    async close(): Promise<void> {
      closed = true;
      clearInterval(orphanTimer);
      await Promise.allSettled([...pendingSweeps, ...blobLocks.values()]);
    },
  };
}

export function projectRoutes(deps: Deps): Route[] {
  return createProjects(deps).routes;
}
