import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { backup as sqliteBackup, DatabaseSync } from "node:sqlite";

/**
 * 备份目录的结构：
 *
 *   <目标目录>/
 *     blobs/                      所有备份共用的文件池，布局和 BLOB_DIR 相同（<用户>/<哈希前两位>/<哈希>）
 *     20260101-020000-123/        一次备份（时间为 UTC）
 *       community.db             数据库的一致性快照
 *       manifest.json             这次备份包含的文件清单（相对 blobs/ 的路径和大小）
 *
 * 云端文件按内容哈希命名，同名即同内容，所以文件池里已有的不再复制；
 * 删除旧备份后，不再被任何备份引用的文件会从文件池里清掉。
 */

export const DB_NAME = "community.db";
const STAMP_RE = /^\d{8}-\d{6}-\d{3}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
export const DEFAULT_KEEP = 7;

export type Manifest = {
  version: 1;
  createdAt: string;
  db: { file: string; bytes: number; userVersion: number; sha256?: string };
  blobs: { count: number; bytes: number; copied: number; reused: number };
  files: Array<{ path: string; size: number }>;
};

export type BackupResult = {
  dir: string;
  manifest: Manifest;
  removed: string[];
  prunedFiles: number;
};

export type BackupOptions = {
  dbFile: string;
  blobDir: string;
  target: string;
  keep?: number;
  now?: () => Date;
};

function stamp(date: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}-${p(date.getUTCMilliseconds(), 3)}`;
}

/** child 是否等于 parent 或在 parent 里面 */
function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** 列出目录下所有“哈希命名”的文件（忽略上传中的 .tmp）。路径用 / 分隔，相对该目录。 */
function listBlobs(root: string): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (entry.isFile() && HASH_RE.test(entry.name)) out.push(rel);
    }
  };
  walk(root, "");
  return out.sort();
}

export function listBackups(target: string): string[] {
  if (!existsSync(target)) return [];
  return readdirSync(target, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && STAMP_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** 对运行中的数据库做快照、增量复制文件、保留最近 keep 份。 */
export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const keep = options.keep ?? DEFAULT_KEEP;
  if (!Number.isInteger(keep) || keep < 1) throw new Error(`保留份数要是不小于 1 的整数：${String(options.keep)}`);
  const target = resolve(options.target);
  const dbFile = resolve(options.dbFile);
  const blobDir = resolve(options.blobDir);
  if (!existsSync(dbFile)) throw new Error(`找不到数据库：${dbFile}`);
  if (isInside(blobDir, target) || target === dirname(dbFile)) throw new Error("备份目录不能放在数据目录里面");
  if (!existsSync(target)) {
    // 只创建最后一级：上一级不存在多半是路径写错，或者备份盘没有挂载，不要悄悄备份到本机别处。
    if (!existsSync(dirname(target))) throw new Error(`备份目录的上一级不存在：${dirname(target)}（路径写错了，或者备份盘没有挂载？）`);
    await mkdir(target, { mode: 0o700 });
  } else if (!statSync(target).isDirectory()) {
    throw new Error(`备份目标不是目录：${target}`);
  }

  const date = (options.now ?? (() => new Date()))();
  const dir = join(target, stamp(date));
  const partial = `${dir}.partial`;
  if (existsSync(dir) || existsSync(partial)) throw new Error(`备份目录已存在：${dir}`);
  await mkdir(partial, { mode: 0o700 });

  try {
    // 1) 数据库：SQLite 在线备份，不阻塞写入，得到的是一致的快照。
    const source = new DatabaseSync(dbFile);
    try {
      source.exec("PRAGMA busy_timeout = 5000");
      await sqliteBackup(source, join(partial, DB_NAME));
    } finally {
      source.close();
    }
    let userVersion = 0;
    const snapshot = new DatabaseSync(join(partial, DB_NAME), { readOnly: true });
    try {
      const check = snapshot.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
      if (check.length !== 1 || Object.values(check[0]!)[0] !== "ok") throw new Error(`快照没有通过完整性检查：${JSON.stringify(check)}`);
      userVersion = Number((snapshot.prepare("PRAGMA user_version").get() as Record<string, unknown>).user_version);
    } finally {
      snapshot.close();
    }

    // 2) 文件：先在文件池里补齐没有的。快照之后才上传的文件也可能被一并带上，无害。
    const pool = join(target, "blobs");
    const files: Manifest["files"] = [];
    let copied = 0;
    let reused = 0;
    let bytes = 0;
    for (const rel of listBlobs(blobDir)) {
      const from = join(blobDir, ...rel.split("/"));
      const to = join(pool, ...rel.split("/"));
      let size: number;
      try {
        size = (await stat(from)).size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; // 备份途中被用户删除
        throw error;
      }
      const have = await stat(to).then((s) => s.size, () => -1);
      if (have === size && await sha256(to) === basename(rel)) {
        reused++;
      } else {
        await mkdir(dirname(to), { recursive: true, mode: 0o700 });
        const temp = `${to}.${stamp(date)}.tmp`;
        try {
          await copyFile(from, temp);
          if (await sha256(temp) !== basename(rel)) throw new Error("源素材与内容摘要不符，备份已取消");
          await rename(temp, to);
        } catch (error) {
          await rm(temp, { force: true });
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        copied++;
      }
      bytes += size;
      files.push({ path: rel, size });
    }

    const manifest: Manifest = {
      version: 1,
      createdAt: date.toISOString(),
      db: { file: DB_NAME, bytes: (await stat(join(partial, DB_NAME))).size, userVersion, sha256: await sha256(join(partial, DB_NAME)) },
      blobs: { count: files.length, bytes, copied, reused },
      files,
    };
    await writeFile(join(partial, "manifest.json"), JSON.stringify(manifest, null, 2));
    const verified = await verifyBackup(partial);
    if (!verified.ok) throw new Error("备份未通过校验，保留上一份快照：" + verified.problems.join("，"));
    await rename(partial, dir); // 改名成功才算一次完整的备份
    const { removed, prunedFiles } = await prune(target, keep);
    return { dir, manifest, removed, prunedFiles };
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
}

/** 只保留最近 keep 份；再清掉文件池里不再被引用的文件。清单读不出来时宁可不清理。 */
async function prune(target: string, keep: number): Promise<{ removed: string[]; prunedFiles: number }> {
  const all = listBackups(target);
  const removed = all.slice(0, Math.max(0, all.length - keep));
  for (const name of removed) await rm(join(target, name), { recursive: true, force: true });
  const used = new Set<string>();
  for (const name of all.slice(removed.length)) {
    try {
      const manifest = JSON.parse(await readFile(join(target, name, "manifest.json"), "utf8")) as Manifest;
      for (const file of manifest.files) used.add(file.path);
    } catch {
      return { removed, prunedFiles: 0 };
    }
  }
  let prunedFiles = 0;
  const pool = join(target, "blobs");
  for (const rel of listBlobs(pool)) {
    if (used.has(rel)) continue;
    await rm(join(pool, ...rel.split("/")), { force: true });
    prunedFiles++;
  }
  return { removed, prunedFiles };
}

const sha256 = (file: string): Promise<string> =>
  new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", fail).on("end", () => done(hash.digest("hex")));
  });

export type VerifyResult = { ok: boolean; problems: string[]; manifest: Manifest | null };

/** 校验一份备份：库能打开且 integrity_check 通过，清单里的文件都在、大小对、内容的哈希和文件名一致。 */
export async function verifyBackup(backupDir: string): Promise<VerifyResult> {
  const dir = resolve(backupDir);
  const problems: string[] = [];
  let manifest: Manifest;
  try {
    manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as Manifest;
    if (!manifest.db || manifest.db.file !== DB_NAME || !Number.isSafeInteger(manifest.db.bytes) ||
        !Array.isArray(manifest.files) || manifest.files.length !== manifest.blobs.count ||
        manifest.files.some(file => !file || typeof file.path !== "string" || !/^[0-9]+\/[a-f0-9]{2}\/[a-f0-9]{64}$/.test(file.path) || !Number.isSafeInteger(file.size))) {
      throw new Error("备份素材清单格式或数量不匹配");
    }
    if (manifest.version !== 1) throw new Error(`不认识的清单版本 ${String(manifest.version)}`);
  } catch (error) {
    return { ok: false, problems: [`读不到有效的 manifest.json：${(error as Error).message}`], manifest: null };
  }
  const dbPath = join(dir, DB_NAME);
  if (!existsSync(dbPath)) {
    problems.push(`缺少 ${DB_NAME}`);
  } else {
    try {
      if ((await stat(dbPath)).size !== manifest.db.bytes) problems.push("数据库大小不匹配");
      if (manifest.db.sha256 && await sha256(dbPath) !== manifest.db.sha256) problems.push("数据库摘要不匹配");
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const sizes = new Map(manifest.files.map(file => [file.path, file.size]));
        const refs = db.prepare(`SELECT DISTINCT p.user_id, pf.hash, b.size FROM project_files pf
          JOIN projects p ON p.id=pf.project_id LEFT JOIN blobs b ON b.user_id=p.user_id AND b.hash=pf.hash`);
        for (const row of refs.iterate()) {
          const hash = String(row.hash);
          if (sizes.get(row.user_id + "/" + hash.slice(0, 2) + "/" + hash) !== row.size) {
            problems.push("项目或历史版本引用的素材缺失或大小不符");
            break;
          }
        }
        const rows = db.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
        if (rows.length !== 1 || Object.values(rows[0]!)[0] !== "ok") problems.push(`integrity_check 未通过：${JSON.stringify(rows).slice(0, 300)}`);
      } finally {
        db.close();
      }
    } catch (error) {
      problems.push(`数据库打不开：${(error as Error).message}`);
    }
  }
  const pool = join(dirname(dir), "blobs");
  for (const file of manifest.files) {
    if (file.path.split("/").some((part) => part === ".." || part === "")) {
      problems.push(`清单里有不安全的路径：${file.path}`);
      continue;
    }
    const path = join(pool, ...file.path.split("/"));
    const size = await stat(path).then((s) => s.size, () => -1);
    if (size < 0) problems.push(`缺少文件：${file.path}`);
    else if (size !== file.size) problems.push(`文件大小不对：${file.path}`);
    else if ((await sha256(path)) !== basename(file.path)) problems.push(`文件内容和哈希对不上：${file.path}`);
  }
  return { ok: problems.length === 0, problems, manifest };
}

/** 供外部定时告警使用。对镜像目录只读核对，不能据此推断它位于不同物理主机。 */
export async function checkBackupHealth(target: string, replica?: string, now = Date.now()): Promise<string> {
  const latest = listBackups(target).at(-1);
  if (!latest) throw new Error("没有已完成的备份");
  if (replica && existsSync(replica)) {
    const sameFile = async (a: string, b: string) => {
      const [left, right] = await Promise.all([stat(a), stat(b)]);
      return (left.dev === right.dev && left.ino === right.ino) || await realpath(a) === await realpath(b);
    };
    const copy = join(replica, latest, DB_NAME);
    const pool = join(replica, "blobs");
    if (await sameFile(target, replica) ||
        (existsSync(pool) && existsSync(join(target, "blobs")) && await sameFile(join(target, "blobs"), pool)) ||
        (existsSync(copy) && await sameFile(join(target, latest, DB_NAME), copy))) {
      throw new Error("副本不能指向主备份");
    }
  }
  for (const root of replica ? [target, replica] : [target]) {
    const dir = join(root, latest);
    const { ok, manifest } = await verifyBackup(dir);
    if (!ok || !manifest?.db.sha256) throw new Error("最新备份或副本不完整、损坏或缺少数据库摘要");
    const created = new Date(manifest.createdAt);
    const age = now - created.getTime();
    if (stamp(created) !== latest || age < 0 || age > 26 * 3600_000) throw new Error("备份超过 26 小时或时间异常");
    if (process.platform !== "win32") {
      for (const path of [root, dir, join(root, "blobs")]) {
        if (existsSync(path) && (statSync(path).mode & 0o077)) throw new Error("备份目录权限过宽");
      }
    }
    if (root !== target && await sha256(join(dir, "manifest.json")) !== await sha256(join(target, latest, "manifest.json"))) {
      throw new Error("副本清单与主备份不一致");
    }
  }
  return latest;
}

/** 把一份备份恢复到一个空的数据目录（得到 community.db 和 blobs/）。目录里已有数据时拒绝，避免覆盖。 */
export async function restoreBackup(backupDir: string, dataDir: string): Promise<{ files: number }> {
  const dir = resolve(backupDir);
  const data = resolve(dataDir);
  const check = await verifyBackup(dir);
  if (!check.ok || !check.manifest) throw new Error(`备份校验没有通过，不恢复：\n  ${check.problems.join("\n  ")}`);
  const dbTarget = join(data, DB_NAME);
  const blobTarget = join(data, "blobs");
  if (existsSync(dbTarget) || existsSync(`${dbTarget}-wal`) || existsSync(`${dbTarget}-shm`)) throw new Error(`${data} 里已有数据库，请换一个空目录，或先把旧数据移走`);
  if (existsSync(blobTarget) && (await readdir(blobTarget)).length > 0) throw new Error(`${blobTarget} 不是空的，请先把旧数据移走`);
  await mkdir(blobTarget, { recursive: true, mode: 0o700 });
  const pool = join(dirname(dir), "blobs");
  for (const file of check.manifest.files) {
    const to = join(blobTarget, ...file.path.split("/"));
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await copyFile(join(pool, ...file.path.split("/")), to);
  }
  await copyFile(join(dir, DB_NAME), dbTarget); // 最后放数据库：中途失败不会留下“有库没文件”的半成品
  return { files: check.manifest.files.length };
}
