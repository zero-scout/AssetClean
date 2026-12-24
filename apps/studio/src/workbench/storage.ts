import {
  createId,
  syncProjectScenes,
  type StudioAnimation,
  type StudioAnimationFrame,
  type StudioAsset,
  type StudioAudio,
  type StudioProject,
  type UiNode,
} from "../model";
import { sha256Hex } from "../engines/hash";
import { flushPendingPngs } from "../pending-png";
import { renderThumbnail } from "./thumbnail";
import { visibleCopy } from "../beta/guard";

/**
 * 本机项目库（IndexedDB v3 内容寻址 CAS 架构）：
 * - project_meta / project_docs / version_meta / version_docs 仅存轻量化元数据与 JSON 引用；
 * - blobs 按 SHA-256 去重存储不可变二进制（图片、字体贴图、音频、序列帧、缩略图），只写一次、零重复拷贝；
 * - 保留旧版 v2 的 projects / versions 表结构用于在线双读回退与崩溃安全迁移。
 */
export type ProjectSource = "psd" | "png" | "blank";

/** 这个本机项目对应的云端项目。本机始终是工作副本，改动先存本机、再同步到云端。 */
export interface CloudLink {
  /** 云端项目 id */
  id: string;
  /** 上次同步时云端的版本号 */
  revision: number;
  syncedAt: number;
  /** 本机有还没同步上去的改动 */
  dirty: boolean;
  /** 我在这个云端项目里的权限；没有这个字段就是项目主人 */
  role?: "owner" | "editor" | "viewer";
  /** 共享给我的项目：主人的名字（显示用） */
  ownerName?: string;
  /** 建立关联时登录的账号 id。旧数据没有这个字段，在下一次成功同步时补记；和当前登录账号不同时不同步 */
  accountId?: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
  width: number;
  height: number;
  source: ProjectSource;
  nodeCount: number;
  thumbnail?: Blob;
  cloud?: CloudLink;
}

export interface BlobRef {
  blobHash: string;
  mimeType: string;
  size: number;
}

type StoredAsset = Omit<StudioAsset, "previewUrl">;
type StoredAudio = Omit<StudioAudio, "previewUrl">;
type StoredAnimationFrame = Omit<StudioAnimationFrame, "previewUrl">;
type StoredAnimation = Omit<StudioAnimation, "frames"> & { frames: StoredAnimationFrame[] };
type StoredProject = Omit<StudioProject, "assets" | "audios" | "animations"> & {
  assets: StoredAsset[];
  audios?: StoredAudio[];
  animations?: StoredAnimation[];
};

interface ProjectRecord extends ProjectSummary {
  warnings: string[];
  project: StoredProject;
}

type DehydratedAsset = Omit<StoredAsset, "blob" | "textureBlob"> & {
  blobRef?: BlobRef;
  textureBlobRef?: BlobRef;
};
type DehydratedAudio = Omit<StoredAudio, "blob"> & {
  blobRef?: BlobRef;
};
type DehydratedAnimationFrame = Omit<StoredAnimationFrame, "blob"> & {
  blobRef: BlobRef;
};
type DehydratedAnimation = Omit<StoredAnimation, "frames"> & {
  frames: DehydratedAnimationFrame[];
};
type DehydratedProject = Omit<StoredProject, "assets" | "audios" | "animations"> & {
  assets: DehydratedAsset[];
  audios?: DehydratedAudio[];
  animations?: DehydratedAnimation[];
};

interface ProjectMetaRecord extends ProjectSummary {
  thumbHash?: string;
  visualSig?: string;
  thumbUpdatedAt?: number;
  latestSnapAt?: number;
  latestSnapHash?: string;
}

interface ProjectDocRecord {
  id: string;
  warnings: string[];
  project: DehydratedProject;
}

export type VersionSummary = {
  vid: string;
  projectId: string;
  createdAt: number;
  nodeCount: number;
  label: string;
  thumbnail?: Blob;
};

type LegacyVersionRecord = VersionSummary & { hash: string; project: StoredProject };

interface VersionMetaRecord {
  vid: string;
  projectId: string;
  createdAt: number;
  nodeCount: number;
  label: string;
  hash: string;
  thumbHash?: string;
  thumbnail?: Blob;
}

interface VersionDocRecord {
  vid: string;
  projectId: string;
  project: DehydratedProject;
}

interface BlobRecord {
  hash: string;
  blob: Blob;
  size: number;
  type: string;
  createdAt: number;
  lastSeenAt: number;
}

const DB_NAME = "cocos-ui-studio";
const DB_VERSION = 3;

const LEGACY_PROJECTS = "projects";
const LEGACY_VERSIONS = "versions";
const PROJECT_META = "project_meta";
const PROJECT_DOCS = "project_docs";
const VERSION_META = "version_meta";
const VERSION_DOCS = "version_docs";
const BLOBS = "blobs";

const MAX_VERSIONS = 20;
const AUTO_SNAPSHOT_GAP = 5 * 60 * 1000;
const THUMB_THROTTLE_MS = 2500;
const DEFAULT_GC_GRACE_MS = 60_000;
const INLINE_VERSION_THUMB_MAX = 128 * 1024;
const WORKER_HASH_MIN_BYTES = 8 * 1024;

let dbPromise: Promise<IDBDatabase> | undefined;
let activeDb: IDBDatabase | undefined;
let autoMigrationEnabled = true;
let migrationScheduled = false;
let idleMigrationTimer: ReturnType<typeof setTimeout> | undefined;
let inFlightMigration: Promise<{ migrated: number; remaining: number }> | undefined;

type ThumbCacheEntry = {
  visualSig?: string;
  thumbUpdatedAt?: number;
  hasThumb: boolean;
};
const thumbCache = new Map<string, ThumbCacheEntry>();

/** 进程内防 GC 钉选集合：保存、迁移或导入尚未落盘前防止被并发清扫。 */
const pinnedHashes = new Map<string, number>();

export function pinBlobHashes(hashes: Iterable<string>): () => void {
  const list = [...hashes];
  for (const hash of list) {
    pinnedHashes.set(hash, (pinnedHashes.get(hash) ?? 0) + 1);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const hash of list) {
      const next = (pinnedHashes.get(hash) ?? 0) - 1;
      if (next <= 0) pinnedHashes.delete(hash);
      else pinnedHashes.set(hash, next);
    }
  };
}

/* ---------- SHA-256 哈希（HTTPS WebCrypto / HTTP Worker+纯 JS 兜底 + WeakMap 零重复） ---------- */

const blobHashCache = new WeakMap<Blob, string>();
const inFlightHashes = new WeakMap<Blob, Promise<string>>();

type HashWorkerReply =
  | { id: number; ok: true; hash: string }
  | { id: number; ok: false; error: string };

let hashWorker: Worker | undefined;
let hashWorkerDisabled = false;
let hashWorkerSeq = 0;
const hashWorkerPending = new Map<number, { resolve: (hash: string) => void; reject: (err: Error) => void }>();

function resetHashWorker(err?: Error): void {
  if (hashWorker) {
    try {
      hashWorker.terminate();
    } catch {
      // ignore terminate errors
    }
    hashWorker = undefined;
  }
  if (err && hashWorkerPending.size > 0) {
    for (const pending of hashWorkerPending.values()) pending.reject(err);
    hashWorkerPending.clear();
  }
}

function getHashWorker(): Worker | undefined {
  if (hashWorkerDisabled || typeof Worker === "undefined") return undefined;
  if (hashWorker) return hashWorker;
  try {
    const worker = new Worker(new URL("./blob-hash-worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<HashWorkerReply>) => {
      const data = event.data;
      if (!data) return;
      const pending = hashWorkerPending.get(data.id);
      if (!pending) return;
      hashWorkerPending.delete(data.id);
      if (data.ok) pending.resolve(data.hash);
      else pending.reject(new Error(data.error || "SHA-256 Worker 计算失败"));
    });
    worker.addEventListener("error", (event: ErrorEvent) => {
      hashWorkerDisabled = true;
      const err = new Error(event.message || "SHA-256 Worker 异常退出");
      err.name = "WorkerBootError";
      resetHashWorker(err);
    });
    hashWorker = worker;
    return worker;
  } catch {
    hashWorkerDisabled = true;
    return undefined;
  }
}

function hashBufferInWorker(buffer: ArrayBuffer): Promise<string> {
  const worker = getHashWorker();
  if (!worker) {
    const err = new Error("Worker unavailable");
    err.name = "WorkerBootError";
    return Promise.reject(err);
  }
  const id = ++hashWorkerSeq;
  return new Promise<string>((resolve, reject) => {
    hashWorkerPending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, buffer }, [buffer]);
    } catch {
      hashWorkerPending.delete(id);
      hashWorkerDisabled = true;
      const err = new Error("Worker postMessage failed");
      err.name = "WorkerBootError";
      resetHashWorker(err);
      reject(err);
    }
  });
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/** 将已知可信的 CAS 哈希记入 WeakMap，避免后续保存或云同步对同一 Blob 重复哈希。 */
export function rememberBlobHash(blob: Blob, hash: string): void {
  if (hash) blobHashCache.set(blob, hash);
}

/** 计算 Blob 的 64 位小写 SHA-256 十六进制哈希（HTTPS 走 WebCrypto，HTTP 走 Worker/纯 JS，命中 WeakMap 零开销）。 */
export async function hashBlob(blob: Blob): Promise<string> {
  const cached = blobHashCache.get(blob);
  if (cached) return cached;
  const inflight = inFlightHashes.get(blob);
  if (inflight) return inflight;

  const task = (async (): Promise<string> => {
    const subtle = globalThis.crypto?.subtle;
    if (subtle) {
      const buf = await blob.arrayBuffer();
      const digest = await subtle.digest("SHA-256", buf);
      return bytesToHex(new Uint8Array(digest));
    }
    const buf = await blob.arrayBuffer();
    if (buf.byteLength >= WORKER_HASH_MIN_BYTES && !hashWorkerDisabled && typeof Worker !== "undefined") {
      try {
        return await hashBufferInWorker(buf);
      } catch (err) {
        if (!(err instanceof Error && err.name === "WorkerBootError")) throw err;
        // buffer 可能已被 transfer，重新读取后在主线程同步兜底
        const retryBuf = await blob.arrayBuffer();
        return sha256Hex(new Uint8Array(retryBuf));
      }
    }
    return sha256Hex(new Uint8Array(buf));
  })().then(
    (hex) => {
      blobHashCache.set(blob, hex);
      inFlightHashes.delete(blob);
      return hex;
    },
    (err) => {
      inFlightHashes.delete(blob);
      throw err;
    },
  );

  inFlightHashes.set(blob, task);
  return task;
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

/* ---------- IndexedDB 连接、升级与事务原语 ---------- */

function scheduleIdleMigration(): void {
  if (!autoMigrationEnabled || migrationScheduled) return;
  migrationScheduled = true;
  idleMigrationTimer = setTimeout(() => {
    idleMigrationTimer = undefined;
    if (!autoMigrationEnabled) return;
    void migrateLegacyProjects().catch(() => undefined);
  }, 1500);
  if (typeof idleMigrationTimer === "object" && idleMigrationTimer !== null && "unref" in idleMigrationTimer) {
    (idleMigrationTimer as { unref?: () => void }).unref?.();
  }
}

/** 开关打开库后的自动后台迁移（供确定性测试检查未迁移双读态）。 */
export function setAutoMigrationEnabled(enabled: boolean): void {
  autoMigrationEnabled = enabled;
  if (!enabled && idleMigrationTimer !== undefined) {
    clearTimeout(idleMigrationTimer);
    idleMigrationTimer = undefined;
  }
}

/** 关闭当前数据库连接并清理内存缓存与空闲定时器（用于多标签测试或重置环境）。 */
export function closeStorageDb(): void {
  if (idleMigrationTimer !== undefined) {
    clearTimeout(idleMigrationTimer);
    idleMigrationTimer = undefined;
  }
  migrationScheduled = false;
  inFlightMigration = undefined;
  thumbCache.clear();
  if (activeDb) {
    try {
      activeDb.close();
    } catch {
      // ignore close errors
    }
    activeDb = undefined;
  }
  dbPromise = undefined;
  resetHashWorker();
}

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("这个浏览器不支持本机存储"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      // 严禁在 onupgradeneeded 中 await 任何非 IDB 异步操作；
      // 同步创建 v3 规范化表并完整保留旧版 projects / versions 以确保 100% 崩溃可回滚。
      const db = request.result;
      if (!db.objectStoreNames.contains(LEGACY_PROJECTS)) {
        db.createObjectStore(LEGACY_PROJECTS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(LEGACY_VERSIONS)) {
        db.createObjectStore(LEGACY_VERSIONS, { keyPath: "vid" }).createIndex("projectId", "projectId");
      }
      if (!db.objectStoreNames.contains(PROJECT_META)) {
        db.createObjectStore(PROJECT_META, { keyPath: "id" }).createIndex("by_updatedAt", "updatedAt");
      }
      if (!db.objectStoreNames.contains(PROJECT_DOCS)) {
        db.createObjectStore(PROJECT_DOCS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(VERSION_META)) {
        const store = db.createObjectStore(VERSION_META, { keyPath: "vid" });
        store.createIndex("projectId", "projectId");
        store.createIndex("by_project_time", ["projectId", "createdAt"]);
      }
      if (!db.objectStoreNames.contains(VERSION_DOCS)) {
        db.createObjectStore(VERSION_DOCS, { keyPath: "vid" }).createIndex("projectId", "projectId");
      }
      if (!db.objectStoreNames.contains(BLOBS)) {
        db.createObjectStore(BLOBS, { keyPath: "hash" });
      }
    };
    request.onblocked = () => {
      console.warn("[storage] 本机存储正在升级到 v3，等待其他标签页释放旧连接...");
    };
    request.onsuccess = () => {
      const db = request.result;
      activeDb = db;
      db.onversionchange = () => {
        db.close();
        if (activeDb === db) activeDb = undefined;
        dbPromise = undefined;
        migrationScheduled = false;
      };
      db.onclose = () => {
        if (activeDb === db) activeDb = undefined;
        dbPromise = undefined;
        migrationScheduled = false;
      };
      scheduleIdleMigration();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("打不开本机存储"));
  });
  dbPromise.catch(() => {
    dbPromise = undefined;
  });
  return dbPromise;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyIdbRequest = IDBRequest<any>;
type IdbRequestResult<R> = R extends IDBRequest<infer T> ? T : never;

function whenAll<const TReqs extends readonly AnyIdbRequest[]>(
  requests: TReqs,
  onDone: (results: { -readonly [K in keyof TReqs]: IdbRequestResult<TReqs[K]> }) => void,
  onStep?: (completed: number, total: number) => void,
): void {
  if (requests.length === 0) {
    onDone([] as unknown as { -readonly [K in keyof TReqs]: IdbRequestResult<TReqs[K]> });
    return;
  }
  const results = new Array<unknown>(requests.length);
  let remaining = requests.length;
  for (let i = 0; i < requests.length; i += 1) {
    const index = i;
    const req = requests[index]!;
    req.onsuccess = () => {
      results[index] = req.result;
      remaining -= 1;
      if (onStep) {
        try {
          onStep(requests.length - remaining, requests.length);
        } catch {
          // 忽略进度回调异常，不影响事务完成
        }
      }
      if (remaining === 0) {
        onDone(results as { -readonly [K in keyof TReqs]: IdbRequestResult<TReqs[K]> });
      }
    };
  }
}

async function runTx<T>(
  storeNames: string[],
  mode: IDBTransactionMode,
  executor: (transaction: IDBTransaction, setResult: (value: T) => void, abortWith: (err: unknown) => void) => void,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    let result!: T;
    let customError: unknown;
    const transaction = db.transaction(storeNames, mode);
    const abortWith = (err: unknown) => {
      customError = err;
      try {
        transaction.abort();
      } catch {
        reject(err);
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(customError ?? transaction.error ?? new Error("本机存储出错"));
    transaction.onabort = () => reject(customError ?? transaction.error ?? new Error("本机存储被中止（空间可能不够）"));
    try {
      executor(
        transaction,
        (value) => {
          result = value;
        },
        abortWith,
      );
    } catch (err) {
      abortWith(err);
    }
  });
}

function ensureBlobsInTx(blobsStore: IDBObjectStore, entries: Map<string, Blob>, now: number): void {
  for (const [hash, blob] of entries) {
    const req = blobsStore.getKey(hash);
    req.onsuccess = () => {
      if (req.result === undefined) {
        const record: BlobRecord = {
          hash,
          blob,
          size: blob.size,
          type: blob.type || "application/octet-stream",
          createdAt: now,
          lastSeenAt: now,
        };
        blobsStore.put(record);
      }
    };
  }
}

function pruneVersionsInTx(versionMetaStore: IDBObjectStore, versionDocsStore: IDBObjectStore, projectId: string): void {
  const range = IDBKeyRange.bound([projectId, Number.MIN_SAFE_INTEGER], [projectId, Number.MAX_SAFE_INTEGER]);
  const cursorReq = versionMetaStore.index("by_project_time").openKeyCursor(range, "prev");
  let kept = 0;
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    kept += 1;
    if (kept > MAX_VERSIONS) {
      const oldVid = cursor.primaryKey as string;
      versionMetaStore.delete(oldVid);
      versionDocsStore.delete(oldVid);
    }
    cursor.continue();
  };
}

function fetchBlobsInTx(
  blobsStore: IDBObjectStore,
  hashes: Iterable<string>,
  onDone: (map: Map<string, Blob>) => void,
  onProgress?: (loaded: number, total: number) => void,
): void {
  const unique = [...new Set(hashes)];
  if (unique.length === 0) {
    if (onProgress) {
      try {
        onProgress(0, 0);
      } catch {
        // ignore progress errors
      }
    }
    onDone(new Map());
    return;
  }
  const reqs = unique.map((hash) => blobsStore.get(hash) as IDBRequest<BlobRecord | undefined>);
  const report = onProgress
    ? (() => {
        const total = reqs.length;
        const step = total > 20 ? Math.max(1, Math.floor(total / 20)) : 1;
        let lastReported = -1;
        return (done: number) => {
          if (done === total || done - lastReported >= step) {
            lastReported = done;
            onProgress(done, total);
          }
        };
      })()
    : undefined;
  whenAll(
    reqs,
    (records) => {
      const map = new Map<string, Blob>();
      for (const rec of records) {
        if (rec?.blob) {
          rememberBlobHash(rec.blob, rec.hash);
          map.set(rec.hash, rec.blob);
        }
      }
      onDone(map);
    },
    report,
  );
}

/* ---------- 纯内存辅助（节点计数、指纹、视觉签名、脱水/水化） ---------- */

function fnv1aTag(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  }
  return `${text.length}-${(hash >>> 0).toString(16)}`;
}

function countNodes(project: StudioProject): number {
  let count = 0;
  const walk = (node: StudioProject["root"]) => {
    for (const child of node.children) {
      count += 1;
      walk(child);
    }
  };
  for (const scene of syncProjectScenes(project).scenes) {
    walk(scene.root);
  }
  return count;
}

/** 缩略图：面积最大的那张图（通常是背景）。 */
function pickThumbnail(project: StudioProject): Blob | undefined {
  let best: StudioAsset | undefined;
  for (const asset of project.assets) {
    if ((asset.kind ?? "image") !== "image" || !asset.blob) continue;
    if (!best || (asset.width ?? 0) * (asset.height ?? 0) > (best.width ?? 0) * (best.height ?? 0)) best = asset;
  }
  return best?.blob;
}

/**
 * 视觉脏签名：只涵盖影响 renderThumbnail 像素输出的画布与可见节点/图片信息，
 * 改节点名、改多语言、锁图层、加批注、编辑音频不会触发缩略图重绘。
 */
function computeVisualSig(project: Pick<DehydratedProject, "canvas" | "root" | "assets" | "canvasMode" | "frameMeta">): string {
  const assetById = new Map<string, DehydratedAsset>();
  for (const asset of project.assets) assetById.set(asset.id, asset);

  const parts: string[] = [
    `${project.canvasMode ?? "fixed"}:${project.canvas.width}x${project.canvas.height}:${project.canvas.backgroundColor}`,
  ];

  const walk = (nodes: UiNode[]) => {
    for (const node of nodes) {
      if (!node.visible) continue;
      const f = node.frame;
      const asset = node.assetId ? assetById.get(node.assetId) : undefined;
      let assetTag = "";
      if (asset) {
        const s = asset.slice;
        const sliceTag = s ? `${s.left},${s.right},${s.top},${s.bottom}` : "";
        assetTag = `${asset.kind ?? "image"}:${asset.blobRef?.blobHash ?? ""}:${asset.blobRef?.size ?? 0}:${sliceTag}`;
      }
      let textTag = "";
      if (node.text && (node.kind === "text" || node.kind === "button")) {
        const st = node.textStyle;
        const outline = st?.outline ? `${st.outline.color}:${st.outline.width}` : "";
        textTag = `${node.text}|${st?.fontSize ?? ""}|${st?.color ?? ""}|${st?.bold ? 1 : 0}|${st?.italic ? 1 : 0}|${st?.horizontalAlign ?? ""}|${st?.verticalAlign ?? ""}|${st?.lineHeight ?? ""}|${outline}`;
      }
      const placeholderBtn = node.kind === "button" && node.children.length === 0 ? "1" : "0";
      parts.push(
        `${node.kind};${f.x},${f.y},${f.width},${f.height};${node.opacity ?? 1};${placeholderBtn};${assetTag};${textTag}`,
      );
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(project.root.children);
  return fnv1aTag(parts.join("\n"));
}

function fingerprintDehydrated(project: DehydratedProject): string {
  const text = JSON.stringify({
    root: project.root,
    canvas: project.canvas,
    canvasMode: project.canvasMode ?? null,
    frameMeta: project.frameMeta ?? null,
    i18n: project.i18n ?? null,
    lockedIds: project.lockedIds ?? null,
    scenes: project.scenes ?? null,
    activeSceneId: project.activeSceneId ?? null,
    components: project.components ?? null,
    componentInstances: project.componentInstances ?? null,
    annotations: project.annotations ?? null,
    nodeAnimations: project.nodeAnimations ?? null,
    assets: project.assets.map((asset) => [
      asset.id,
      asset.fileName,
      asset.blobRef?.size ?? 0,
      asset.blobRef?.blobHash ?? "",
      asset.textureBlobRef?.blobHash ?? "",
      asset.contentHash ?? "",
    ]),
    audios: (project.audios ?? []).map((audio) => [
      audio.id,
      audio.fileName,
      audio.blobRef?.size ?? 0,
      audio.blobRef?.blobHash ?? "",
    ]),
    animations: (project.animations ?? []).map((anim) => [
      anim.id,
      anim.name,
      anim.fps,
      anim.loop,
      anim.frames.map((frame) => [frame.id, frame.blobRef.size, frame.blobRef.blobHash]),
    ]),
  });
  return fnv1aTag(text);
}

function fingerprintLegacy(project: StoredProject): string {
  const text = JSON.stringify({
    root: project.root,
    canvas: project.canvas,
    canvasMode: project.canvasMode ?? null,
    frameMeta: project.frameMeta ?? null,
    i18n: project.i18n ?? null,
    lockedIds: project.lockedIds ?? null,
    scenes: project.scenes ?? null,
    activeSceneId: project.activeSceneId ?? null,
    components: project.components ?? null,
    componentInstances: project.componentInstances ?? null,
    annotations: project.annotations ?? null,
    nodeAnimations: project.nodeAnimations ?? null,
    assets: project.assets.map((asset) => [asset.id, asset.fileName, asset.blob?.size ?? 0, asset.contentHash ?? ""]),
    audios: (project.audios ?? []).map((audio) => [audio.id, audio.fileName, audio.blob?.size ?? 0]),
    animations: (project.animations ?? []).map((anim) => [
      anim.id,
      anim.name,
      anim.fps,
      anim.loop,
      anim.frames.map((f) => [f.id, f.blob.size]),
    ]),
  });
  return fnv1aTag(text);
}

function collectProjectBlobs(project: Pick<StudioProject, "assets" | "audios" | "animations">, out: Set<Blob>): void {
  for (const asset of project.assets) {
    if (asset.blob) out.add(asset.blob);
    if (asset.textureBlob) out.add(asset.textureBlob);
  }
  for (const audio of project.audios ?? []) {
    if (audio.blob) out.add(audio.blob);
  }
  for (const anim of project.animations ?? []) {
    for (const frame of anim.frames) {
      if (frame.blob) out.add(frame.blob);
    }
  }
}

async function ensureBlobHashes(blobs: Iterable<Blob>): Promise<Map<Blob, string>> {
  const unique: Blob[] = [];
  const seen = new Set<Blob>();
  const resolved = new Map<Blob, string>();
  for (const blob of blobs) {
    if (seen.has(blob)) continue;
    seen.add(blob);
    const cached = blobHashCache.get(blob);
    if (cached) {
      resolved.set(blob, cached);
    } else {
      unique.push(blob);
    }
  }
  if (unique.length > 0) {
    const hashes = await runPool(unique, 6, (b) => hashBlob(b));
    for (let i = 0; i < unique.length; i += 1) {
      resolved.set(unique[i]!, hashes[i]!);
    }
  }
  return resolved;
}

function dehydrateWithHashMap(
  project: StudioProject | StoredProject,
  hashByBlob: Map<Blob, string>,
  blobsByHash: Map<string, Blob>,
): DehydratedProject {
  const refOf = (blob: Blob, fallbackMime: string): BlobRef => {
    const blobHash = hashByBlob.get(blob) ?? blobHashCache.get(blob);
    if (!blobHash) throw new Error("Blob 哈希缺失");
    if (!blobsByHash.has(blobHash)) blobsByHash.set(blobHash, blob);
    return {
      blobHash,
      mimeType: blob.type || fallbackMime || "application/octet-stream",
      size: blob.size,
    };
  };

  const { animations: rawAnimations, audios: rawAudios, assets: rawAssets, ...rest } = project;
  const assets: DehydratedAsset[] = rawAssets.map((raw) => {
    const { previewUrl: _url, blob, textureBlob, ...assetRest } = raw as StudioAsset;
    return {
      ...assetRest,
      ...(blob ? { blobRef: refOf(blob, assetRest.mimeType) } : {}),
      ...(textureBlob ? { textureBlobRef: refOf(textureBlob, "image/png") } : {}),
    };
  });
  const audios: DehydratedAudio[] | undefined = rawAudios?.length
    ? rawAudios.map((raw) => {
        const { previewUrl: _url, blob, ...audioRest } = raw as StudioAudio;
        return {
          ...audioRest,
          ...(blob ? { blobRef: refOf(blob, audioRest.mimeType || "audio/mpeg") } : {}),
        };
      })
    : undefined;
  const animations: DehydratedAnimation[] | undefined = rawAnimations?.length
    ? rawAnimations.map((anim) => ({
        ...anim,
        frames: anim.frames.map((rawFrame) => {
          const { previewUrl: _url, blob, ...frameRest } = rawFrame as StudioAnimationFrame;
          return {
            ...frameRest,
            blobRef: refOf(blob, "image/png"),
          };
        }),
      }))
    : undefined;

  return {
    ...rest,
    assets,
    ...(audios ? { audios } : {}),
    ...(animations ? { animations } : {}),
  };
}

function collectDocBlobHashes(doc: DehydratedProject, out: Set<string>): void {
  for (const asset of doc.assets) {
    if (asset.blobRef?.blobHash) out.add(asset.blobRef.blobHash);
    if (asset.textureBlobRef?.blobHash) out.add(asset.textureBlobRef.blobHash);
  }
  for (const audio of doc.audios ?? []) {
    if (audio.blobRef?.blobHash) out.add(audio.blobRef.blobHash);
  }
  for (const anim of doc.animations ?? []) {
    for (const frame of anim.frames) {
      if (frame.blobRef?.blobHash) out.add(frame.blobRef.blobHash);
    }
  }
}

function retypeBlobIfNeeded(blob: Blob | undefined, ref: BlobRef | undefined): Blob | undefined {
  if (!blob || !ref) return blob;
  if (ref.mimeType && blob.type !== ref.mimeType) {
    const wrapped = new Blob([blob], { type: ref.mimeType });
    rememberBlobHash(wrapped, ref.blobHash);
    return wrapped;
  }
  return blob;
}

function hydrateDehydratedProject(
  doc: DehydratedProject,
  blobMap: Map<string, Blob>,
  createPreviewUrls: boolean,
): StudioProject {
  const canPreview = createPreviewUrls && typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const assets: StudioAsset[] = doc.assets.map((raw) => {
    const { blobRef, textureBlobRef, ...rest } = raw;
    const blob = retypeBlobIfNeeded(blobRef ? blobMap.get(blobRef.blobHash) : undefined, blobRef);
    const textureBlob = retypeBlobIfNeeded(textureBlobRef ? blobMap.get(textureBlobRef.blobHash) : undefined, textureBlobRef);
    const preview = rest.kind === "bitmap-font" ? textureBlob : blob;
    return {
      ...rest,
      ...(blob ? { blob } : {}),
      ...(textureBlob ? { textureBlob } : {}),
      ...(canPreview && preview ? { previewUrl: URL.createObjectURL(preview) } : {}),
    };
  });
  const audios: StudioAudio[] | undefined = doc.audios?.map((raw) => {
    const { blobRef, ...rest } = raw;
    const blob = retypeBlobIfNeeded(blobRef ? blobMap.get(blobRef.blobHash) : undefined, blobRef);
    return {
      ...rest,
      ...(blob ? { blob } : {}),
      ...(canPreview && blob ? { previewUrl: URL.createObjectURL(blob) } : {}),
    };
  });
  const animations: StudioAnimation[] | undefined = doc.animations
    ?.map((anim) => {
      const frames = anim.frames
        .map((rawFrame): StudioAnimationFrame | undefined => {
          const { blobRef, ...rest } = rawFrame;
          const blob = retypeBlobIfNeeded(blobMap.get(blobRef.blobHash), blobRef);
          if (!blob) return undefined;
          return {
            ...rest,
            blob,
            ...(canPreview ? { previewUrl: URL.createObjectURL(blob) } : {}),
          };
        })
        .filter((f): f is StudioAnimationFrame => Boolean(f));
      return frames.length > 0 ? { ...anim, frames } : undefined;
    })
    .filter((a): a is StudioAnimation => Boolean(a));

  const { assets: _a, audios: _au, animations: _an, ...projectRest } = doc;
  return {
    ...projectRest,
    assets,
    ...(audios ? { audios } : {}),
    ...(animations && animations.length > 0 ? { animations } : {}),
  };
}

function hydrateLegacyProject(stored: StoredProject, createPreviewUrls = true): StudioProject {
  const canPreview = createPreviewUrls && typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const assets: StudioAsset[] = stored.assets.map((asset) => {
    const preview = asset.kind === "bitmap-font" ? asset.textureBlob : asset.blob;
    return { ...asset, ...(canPreview && preview ? { previewUrl: URL.createObjectURL(preview) } : {}) };
  });
  const audios = stored.audios?.map((audio) => ({
    ...audio,
    ...(canPreview && audio.blob ? { previewUrl: URL.createObjectURL(audio.blob) } : {}),
  }));
  const animations = stored.animations?.map((anim) => ({
    ...anim,
    frames: anim.frames.map((frame) => ({
      ...frame,
      ...(canPreview ? { previewUrl: URL.createObjectURL(frame.blob) } : {}),
    })),
  }));
  return { ...stored, assets, ...(audios ? { audios } : {}), ...(animations ? { animations } : {}) };
}

function toProjectSummary(meta: ProjectMetaRecord | ProjectRecord): ProjectSummary {
  return {
    id: meta.id,
    name: meta.name,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    ...(meta.deletedAt !== undefined ? { deletedAt: meta.deletedAt } : {}),
    width: meta.width,
    height: meta.height,
    source: meta.source,
    nodeCount: meta.nodeCount,
    ...(meta.thumbnail ? { thumbnail: meta.thumbnail } : {}),
    ...(meta.cloud ? { cloud: meta.cloud } : {}),
  };
}

function isProjectAllowedForAccount(meta: { cloud?: CloudLink }, accountId?: number | null): boolean {
  if (accountId === undefined) return true;
  if (!meta.cloud) return true;
  if (accountId === null) return false;
  if (meta.cloud.accountId === undefined) return true;
  return meta.cloud.accountId === accountId;
}

/* ---------- 公开 API：项目读写 ---------- */

export function newProjectId(): string {
  return createId("project");
}

export async function listProjects(): Promise<ProjectSummary[]> {
  return runTx<ProjectSummary[]>([PROJECT_META, LEGACY_PROJECTS], "readonly", (transaction, setResult) => {
    const metaReq = transaction.objectStore(PROJECT_META).getAll() as IDBRequest<ProjectMetaRecord[]>;
    const legacyReq = transaction.objectStore(LEGACY_PROJECTS).getAll() as IDBRequest<ProjectRecord[]>;
    whenAll([metaReq, legacyReq], ([v3Raw, legacyRaw]) => {
      const v3 = v3Raw as ProjectMetaRecord[];
      const legacy = legacyRaw as ProjectRecord[];
      const seen = new Set<string>();
      const out: ProjectSummary[] = [];
      for (const item of v3) {
        seen.add(item.id);
        out.push(toProjectSummary(item));
      }
      for (const item of legacy) {
        if (!seen.has(item.id)) out.push(toProjectSummary(item));
      }
      out.sort((a, b) => b.updatedAt - a.updatedAt);
      setResult(out.filter(visibleCopy));
    });
  });
}

/** O(1) 读取单个项目元数据（不触碰任何图片 Blob，用于 readCloudLink 等热路径）。 */
export async function loadProjectMeta(id: string): Promise<ProjectSummary | undefined> {
  return runTx<ProjectSummary | undefined>([PROJECT_META, LEGACY_PROJECTS], "readonly", (transaction, setResult) => {
    const metaReq = transaction.objectStore(PROJECT_META).get(id) as IDBRequest<ProjectMetaRecord | undefined>;
    metaReq.onsuccess = () => {
      if (metaReq.result) {
        setResult(visibleCopy(metaReq.result) ? toProjectSummary(metaReq.result) : undefined);
        return;
      }
      const legacyReq = transaction.objectStore(LEGACY_PROJECTS).get(id) as IDBRequest<ProjectRecord | undefined>;
      legacyReq.onsuccess = () => {
        setResult(legacyReq.result && visibleCopy(legacyReq.result) ? toProjectSummary(legacyReq.result) : undefined);
      };
    };
  });
}

async function readThumbStateFromDb(id: string): Promise<ThumbCacheEntry | undefined> {
  return runTx<ThumbCacheEntry | undefined>([PROJECT_META], "readonly", (transaction, setResult) => {
    const req = transaction.objectStore(PROJECT_META).get(id) as IDBRequest<ProjectMetaRecord | undefined>;
    req.onsuccess = () => {
      const meta = req.result;
      if (!meta) {
        setResult(undefined);
        return;
      }
      const entry: ThumbCacheEntry = {
        visualSig: meta.visualSig,
        thumbUpdatedAt: meta.thumbUpdatedAt,
        hasThumb: Boolean(meta.thumbnail || meta.thumbHash),
      };
      thumbCache.set(id, entry);
      setResult(entry);
    };
  }).catch(() => undefined);
}

export async function saveProject(
  id: string,
  project: StudioProject,
  options: {
    source: ProjectSource;
    warnings: string[];
    createdAt?: number;
    snapshot?: "auto" | "force";
    snapshotLabel?: string;
    cloud?: CloudLink | null;
    expectedLocal?: { link: CloudLink; updatedAt: number };
    /** 在写入事务内同步复核下载归属，失败时连同新增的素材一起回滚。 */
    beforeCommit?: () => void;
  },
): Promise<number> {
  await flushPendingPngs(project, rememberBlobHash);
  const synced = project.scenes?.length ? { ...project, ...syncProjectScenes(project) } : project;

  // Phase A（事务外）：只对 WeakMap 中尚未命中的新 Blob 计算 SHA-256；文本/布局编辑零哈希
  const rawBlobs = new Set<Blob>();
  collectProjectBlobs(synced, rawBlobs);
  const hashByBlob = await ensureBlobHashes(rawBlobs);
  const blobsToEnsure = new Map<string, Blob>();
  const dehydrated = dehydrateWithHashMap(synced, hashByBlob, blobsToEnsure);
  const visualSig = computeVisualSig(dehydrated);
  const nodeCount = countNodes(synced);

  // 视觉脏标 + 2.5s 节流门控：画面未变 0 重绘；快速连续拖拽节流；首次保存或 force 必绘
  const nowBeforeRender = Date.now();
  const cachedThumb = thumbCache.get(id) ?? (await readThumbStateFromDb(id));
  const force = options.snapshot === "force";
  const visualUnchanged = Boolean(cachedThumb?.hasThumb && cachedThumb.visualSig === visualSig);
  const throttled = Boolean(
    !force &&
      !visualUnchanged &&
      cachedThumb?.hasThumb &&
      nowBeforeRender - (cachedThumb.thumbUpdatedAt ?? 0) < THUMB_THROTTLE_MS,
  );
  const shouldRenderThumb = !visualUnchanged && !throttled;

  let renderedThumb: Blob | undefined;
  let renderedThumbHash: string | undefined;
  if (shouldRenderThumb) {
    renderedThumb = (await renderThumbnail(synced).catch(() => undefined)) ?? pickThumbnail(synced);
    if (renderedThumb) {
      renderedThumbHash = hashByBlob.get(renderedThumb) ?? (await hashBlob(renderedThumb));
      if (!blobsToEnsure.has(renderedThumbHash)) {
        blobsToEnsure.set(renderedThumbHash, renderedThumb);
      }
    }
  }

  // Fallback thumbnail in case an uncached/deleted project skipped rendering
  const fallbackThumb = pickThumbnail(synced);
  const fallbackThumbHash = fallbackThumb ? hashByBlob.get(fallbackThumb) ?? blobHashCache.get(fallbackThumb) : undefined;

  const unpin = pinBlobHashes(blobsToEnsure.keys());
  try {
    let savedAt = 0;
    const finalThumbState = await runTx<ThumbCacheEntry>(
      [PROJECT_META, PROJECT_DOCS, BLOBS, VERSION_META, VERSION_DOCS, LEGACY_PROJECTS],
      "readwrite",
      (transaction, setResult, abortWith) => {
        const metaStore = transaction.objectStore(PROJECT_META);
        const docStore = transaction.objectStore(PROJECT_DOCS);
        const blobsStore = transaction.objectStore(BLOBS);
        const verMetaStore = transaction.objectStore(VERSION_META);
        const verDocStore = transaction.objectStore(VERSION_DOCS);
        const legacyProjStore = transaction.objectStore(LEGACY_PROJECTS);

        const now = Date.now();

        // 1) 仅写入缺失的 Blob（不变的二进制 0 写入）
        ensureBlobsInTx(blobsStore, blobsToEnsure, now);

        // 2) 在同一事务内读 project_meta（不存在则回退读旧 projects），彻底消除与 setCloudLink 的 RMW 竞态
        const metaReq = metaStore.get(id) as IDBRequest<ProjectMetaRecord | undefined>;
        metaReq.onsuccess = () => {
          const existingMeta = metaReq.result;
          const finishWithExisting = (existingLegacy?: ProjectRecord) => {
            const base = existingMeta ?? existingLegacy;
            try {
              options.beforeCommit?.();
            } catch (error) {
              abortWith(error);
              return;
            }
            const expected = options.expectedLocal;
            if (expected && (!base || base.deletedAt || base.updatedAt !== expected.updatedAt || !base.cloud ||
                !sameCloudVersion(base.cloud, expected.link) || base.cloud.dirty !== expected.link.dirty)) {
              abortWith(new Error("下载期间本机项目已修改或解除关联，请重新打开后核对版本"));
              return;
            }
            savedAt = Math.max(now, (base?.updatedAt ?? 0) + 1);
            const cloud =
              options.cloud === null
                ? undefined
                : options.cloud ??
                  (base?.cloud ? { ...base.cloud, dirty: base.cloud.role !== "viewer" } : undefined);

            let finalThumbnail: Blob | undefined;
            let finalThumbHash: string | undefined;
            let finalVisualSig: string | undefined;
            let finalThumbUpdatedAt: number | undefined;

            if (shouldRenderThumb) {
              finalThumbnail = renderedThumb;
              finalThumbHash = renderedThumbHash;
              finalVisualSig = visualSig;
              finalThumbUpdatedAt = renderedThumb ? now : existingMeta?.thumbUpdatedAt;
            } else if (existingMeta && (existingMeta.thumbnail || existingMeta.thumbHash)) {
              finalThumbnail = existingMeta.thumbnail;
              finalThumbHash = existingMeta.thumbHash;
              // 节流跳过时保留旧 visualSig，确保下次节流窗口过后能自动补绘
              finalVisualSig = existingMeta.visualSig;
              finalThumbUpdatedAt = existingMeta.thumbUpdatedAt;
            } else if (existingLegacy?.thumbnail) {
              finalThumbnail = existingLegacy.thumbnail;
              finalVisualSig = undefined;
              finalThumbUpdatedAt = existingLegacy.updatedAt;
            } else if (fallbackThumb) {
              finalThumbnail = fallbackThumb;
              finalThumbHash = fallbackThumbHash;
              finalVisualSig = undefined;
              finalThumbUpdatedAt = now;
            }

            // 3) O(1) 5 分钟历史快照门控（直接读 project_meta.latestSnapAt/Hash，0 额外 IDB 读取）
            let latestSnapAt = existingMeta?.latestSnapAt;
            let latestSnapHash = existingMeta?.latestSnapHash;
            const needSnapshotCheck =
              force || latestSnapAt === undefined || now - latestSnapAt >= AUTO_SNAPSHOT_GAP;

            if (needSnapshotCheck) {
              const snapHash = fingerprintDehydrated(dehydrated);
              if (latestSnapHash === undefined || snapHash !== latestSnapHash) {
                const snapCreatedAt = latestSnapAt !== undefined && now <= latestSnapAt ? latestSnapAt + 1 : now;
                const vid = createId("ver");
                const vMeta: VersionMetaRecord = {
                  vid,
                  projectId: id,
                  createdAt: snapCreatedAt,
                  nodeCount,
                  label: options.snapshotLabel ?? (force ? "手动保存" : "自动保存"),
                  hash: snapHash,
                  ...(finalThumbHash ? { thumbHash: finalThumbHash } : {}),
                  ...(finalThumbnail && finalThumbnail.size <= INLINE_VERSION_THUMB_MAX
                    ? { thumbnail: finalThumbnail }
                    : {}),
                };
                const vDoc: VersionDocRecord = {
                  vid,
                  projectId: id,
                  project: dehydrated,
                };
                verMetaStore.put(vMeta);
                verDocStore.put(vDoc);
                pruneVersionsInTx(verMetaStore, verDocStore, id);
                latestSnapAt = snapCreatedAt;
                latestSnapHash = snapHash;
              }
            }

            const nextMeta: ProjectMetaRecord = {
              id,
              name: synced.name,
              createdAt: base?.createdAt ?? options.createdAt ?? now,
              updatedAt: savedAt,
              ...(base?.deletedAt !== undefined ? { deletedAt: base.deletedAt } : {}),
              width: synced.canvas.width,
              height: synced.canvas.height,
              source: base?.source ?? options.source,
              nodeCount,
              ...(finalThumbnail ? { thumbnail: finalThumbnail } : {}),
              ...(finalThumbHash ? { thumbHash: finalThumbHash } : {}),
              ...(finalVisualSig !== undefined ? { visualSig: finalVisualSig } : {}),
              ...(finalThumbUpdatedAt !== undefined ? { thumbUpdatedAt: finalThumbUpdatedAt } : {}),
              ...(latestSnapAt !== undefined ? { latestSnapAt } : {}),
              ...(latestSnapHash !== undefined ? { latestSnapHash } : {}),
              ...(cloud ? { cloud } : {}),
            };

            const nextDoc: ProjectDocRecord = {
              id,
              warnings: options.warnings,
              project: dehydrated,
            };

            docStore.put(nextDoc);
            metaStore.put(nextMeta);
            if (existingLegacy) {
              legacyProjStore.delete(id);
            }

            setResult({
              visualSig: finalVisualSig,
              thumbUpdatedAt: finalThumbUpdatedAt,
              hasThumb: Boolean(finalThumbnail || finalThumbHash),
            });
          };

          if (existingMeta) {
            finishWithExisting();
          } else {
            const legacyReq = legacyProjStore.get(id) as IDBRequest<ProjectRecord | undefined>;
            legacyReq.onsuccess = () => finishWithExisting(legacyReq.result);
          }
        };
      },
    );
    thumbCache.set(id, finalThumbState);
    return savedAt;
  } finally {
    unpin();
  }
}

/** 单事务原子更新 project_meta（未迁移时自动回退到 legacy projects），0 Blob 读写、无 RMW 丢更新竞态。 */
async function patchMetaAtomic(
  id: string,
  updateMeta: (meta: ProjectMetaRecord) => ProjectMetaRecord,
  updateLegacy: (record: ProjectRecord) => ProjectRecord,
): Promise<void> {
  await runTx<void>([PROJECT_META, LEGACY_PROJECTS], "readwrite", (transaction) => {
    const metaStore = transaction.objectStore(PROJECT_META);
    const metaReq = metaStore.get(id) as IDBRequest<ProjectMetaRecord | undefined>;
    metaReq.onsuccess = () => {
      if (metaReq.result) {
        metaStore.put(updateMeta(metaReq.result));
        return;
      }
      const legacyStore = transaction.objectStore(LEGACY_PROJECTS);
      const legacyReq = legacyStore.get(id) as IDBRequest<ProjectRecord | undefined>;
      legacyReq.onsuccess = () => {
        if (legacyReq.result) {
          legacyStore.put(updateLegacy(legacyReq.result));
        }
      };
    };
  });
}

/** 只改云端关联，不动项目内容和修改时间（单事务原子 RMW，0 Blob 读写）。 */
export function setCloudLink(id: string, link: CloudLink | undefined, expected?: CloudLink): Promise<void> {
  return patchMetaAtomic(
    id,
    ({ cloud, ...meta }) => expected && cloud && !sameCloudVersion(cloud, expected) ? { ...meta, cloud } : (link ? { ...meta, cloud: link } : meta),
    ({ cloud, ...record }) => expected && cloud && !sameCloudVersion(cloud, expected) ? { ...record, cloud } : (link ? { ...record, cloud: link } : record),
  );
}

function sameCloudVersion(a: CloudLink, b: CloudLink): boolean {
  return a.id === b.id && a.accountId === b.accountId && a.revision === b.revision && a.role === b.role;
}

/** 只确认仍属于本次推送的版本。其他标签页的新保存、解绑、重绑优先。 */
export async function confirmCloudSave(id: string, previous: CloudLink, next: CloudLink, savedAt: number): Promise<CloudLink | undefined> {
  let result: CloudLink | undefined;
  function apply<T extends ProjectMetaRecord | ProjectRecord>(record: T): T {
    const link = record.cloud;
    if (!link || !sameCloudVersion(link, previous)) return record;
    result = { ...next, dirty: next.dirty || record.updatedAt !== savedAt };
    return { ...record, cloud: result };
  }
  await patchMetaAtomic(id, apply, apply);
  return result;
}

/** 首次上传期间仍可继续编辑。关联与检查修改时间在同一事务内，不能把后来的编辑标为已同步。 */
export async function linkUploadedProject(id: string, link: CloudLink, uploadedAt: number): Promise<CloudLink> {
  let result: CloudLink | undefined;
  function attach<T extends ProjectMetaRecord | ProjectRecord>(record: T): T {
    if (record.cloud) return record;
    result = { ...link, dirty: record.updatedAt !== uploadedAt };
    return { ...record, cloud: result };
  }
  await patchMetaAtomic(id, attach, attach);
  if (!result) throw new Error("本机项目已移除或已关联其他云端项目，请刷新项目列表");
  return result;
}

/** 本机记的缩略图（同步到云端时一起传；仅读 project_meta 或按 thumbHash 点查 blobs）。 */
export async function loadThumbnail(id: string): Promise<Blob | undefined> {
  return runTx<Blob | undefined>([PROJECT_META, BLOBS, LEGACY_PROJECTS], "readonly", (transaction, setResult) => {
    const metaReq = transaction.objectStore(PROJECT_META).get(id) as IDBRequest<ProjectMetaRecord | undefined>;
    metaReq.onsuccess = () => {
      const meta = metaReq.result;
      if (meta) {
        if (meta.thumbnail) {
          if (meta.thumbHash) rememberBlobHash(meta.thumbnail, meta.thumbHash);
          setResult(meta.thumbnail);
          return;
        }
        if (meta.thumbHash) {
          const blobReq = transaction.objectStore(BLOBS).get(meta.thumbHash) as IDBRequest<BlobRecord | undefined>;
          blobReq.onsuccess = () => {
            const rec = blobReq.result;
            if (rec?.blob) rememberBlobHash(rec.blob, rec.hash);
            setResult(rec?.blob);
          };
          return;
        }
        setResult(undefined);
        return;
      }
      const legacyReq = transaction.objectStore(LEGACY_PROJECTS).get(id) as IDBRequest<ProjectRecord | undefined>;
      legacyReq.onsuccess = () => setResult(legacyReq.result?.thumbnail);
    };
  });
}

/** 现在的内容先留一版历史（用云端版本覆盖本机之前调用，免得本机的改动找不回来）。 */
export async function snapshotProject(id: string, label: string): Promise<void> {
  await runTx<void>(
    [PROJECT_META, PROJECT_DOCS, VERSION_META, VERSION_DOCS, LEGACY_PROJECTS, LEGACY_VERSIONS],
    "readwrite",
    (transaction) => {
      const metaStore = transaction.objectStore(PROJECT_META);
      const docStore = transaction.objectStore(PROJECT_DOCS);
      const verMetaStore = transaction.objectStore(VERSION_META);
      const verDocStore = transaction.objectStore(VERSION_DOCS);
      const legacyProjStore = transaction.objectStore(LEGACY_PROJECTS);
      const legacyVerStore = transaction.objectStore(LEGACY_VERSIONS);

      const metaReq = metaStore.get(id) as IDBRequest<ProjectMetaRecord | undefined>;
      const docReq = docStore.get(id) as IDBRequest<ProjectDocRecord | undefined>;
      whenAll([metaReq, docReq], ([metaRaw, docRaw]) => {
        const meta = metaRaw as ProjectMetaRecord | undefined;
        const doc = docRaw as ProjectDocRecord | undefined;
        if (meta && doc) {
          const snapHash = fingerprintDehydrated(doc.project);
          if (meta.latestSnapHash === snapHash) return;
          const now = Date.now();
          const snapCreatedAt = meta.latestSnapAt !== undefined && now <= meta.latestSnapAt ? meta.latestSnapAt + 1 : now;
          const vid = createId("ver");
          const vMeta: VersionMetaRecord = {
            vid,
            projectId: id,
            createdAt: snapCreatedAt,
            nodeCount: meta.nodeCount,
            label,
            hash: snapHash,
            ...(meta.thumbHash ? { thumbHash: meta.thumbHash } : {}),
            ...(meta.thumbnail && meta.thumbnail.size <= INLINE_VERSION_THUMB_MAX ? { thumbnail: meta.thumbnail } : {}),
          };
          const vDoc: VersionDocRecord = { vid, projectId: id, project: doc.project };
          verMetaStore.put(vMeta);
          verDocStore.put(vDoc);
          pruneVersionsInTx(verMetaStore, verDocStore, id);
          metaStore.put({ ...meta, latestSnapAt: snapCreatedAt, latestSnapHash: snapHash });
          return;
        }
        // 回退：未迁移的旧 v2 项目
        const legacyReq = legacyProjStore.get(id) as IDBRequest<ProjectRecord | undefined>;
        legacyReq.onsuccess = () => {
          const legacy = legacyReq.result;
          if (!legacy) return;
          const listReq = legacyVerStore.index("projectId").getAll(id) as IDBRequest<LegacyVersionRecord[]>;
          listReq.onsuccess = () => {
            const list = (listReq.result ?? []).sort((a, b) => b.createdAt - a.createdAt);
            const hash = fingerprintLegacy(legacy.project);
            if (list[0] && list[0].hash === hash) return;
            const now = Date.now();
            const createdAt = list[0] && now <= list[0].createdAt ? list[0].createdAt + 1 : now;
            const rec: LegacyVersionRecord = {
              vid: createId("ver"),
              projectId: id,
              createdAt,
              nodeCount: legacy.nodeCount,
              label,
              hash,
              project: legacy.project,
              ...(legacy.thumbnail ? { thumbnail: legacy.thumbnail } : {}),
            };
            legacyVerStore.put(rec);
            for (const old of list.slice(MAX_VERSIONS - 1)) {
              legacyVerStore.delete(old.vid);
            }
          };
        };
      });
    },
  );
}

/* ---------- 历史版本读取（双读回退） ---------- */

export async function listVersions(projectId: string): Promise<VersionSummary[]> {
  return runTx<VersionSummary[]>([VERSION_META, BLOBS, LEGACY_VERSIONS], "readonly", (transaction, setResult) => {
    const v3Req = transaction.objectStore(VERSION_META).index("projectId").getAll(projectId) as IDBRequest<
      VersionMetaRecord[]
    >;
    const legacyReq = transaction.objectStore(LEGACY_VERSIONS).index("projectId").getAll(projectId) as IDBRequest<
      LegacyVersionRecord[]
    >;
    whenAll([v3Req, legacyReq], ([v3Raw, legacyRaw]) => {
      const v3List = v3Raw as VersionMetaRecord[];
      const legacyList = legacyRaw as LegacyVersionRecord[];

      const missingThumbHashes: string[] = [];
      for (const item of v3List) {
        if (!item.thumbnail && item.thumbHash) missingThumbHashes.push(item.thumbHash);
      }

      const buildResult = (thumbMap: Map<string, Blob>) => {
        const seen = new Set<string>();
        const out: VersionSummary[] = [];
        for (const item of v3List) {
          seen.add(item.vid);
          const thumb = item.thumbnail ?? (item.thumbHash ? thumbMap.get(item.thumbHash) : undefined);
          out.push({
            vid: item.vid,
            projectId: item.projectId,
            createdAt: item.createdAt,
            nodeCount: item.nodeCount,
            label: item.label,
            ...(thumb ? { thumbnail: thumb } : {}),
          });
        }
        for (const item of legacyList) {
          if (seen.has(item.vid)) continue;
          out.push({
            vid: item.vid,
            projectId: item.projectId,
            createdAt: item.createdAt,
            nodeCount: item.nodeCount,
            label: item.label,
            ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
          });
        }
        out.sort((a, b) => b.createdAt - a.createdAt);
        setResult(out);
      };

      if (missingThumbHashes.length > 0) {
        fetchBlobsInTx(transaction.objectStore(BLOBS), missingThumbHashes, buildResult);
      } else {
        buildResult(new Map());
      }
    });
  });
}

/** 读回某一版：和 loadProject 一样给图片与声音重新生成预览地址（v3 优先，回退旧表）。 */
export async function loadVersion(vid: string): Promise<StudioProject | undefined> {
  return runTx<StudioProject | undefined>([VERSION_DOCS, BLOBS, LEGACY_VERSIONS], "readonly", (transaction, setResult) => {
    const vDocReq = transaction.objectStore(VERSION_DOCS).get(vid) as IDBRequest<VersionDocRecord | undefined>;
    vDocReq.onsuccess = () => {
      const vDoc = vDocReq.result;
      if (vDoc) {
        const hashes = new Set<string>();
        collectDocBlobHashes(vDoc.project, hashes);
        fetchBlobsInTx(transaction.objectStore(BLOBS), hashes, (blobMap) => {
          setResult(hydrateDehydratedProject(vDoc.project, blobMap, true));
        });
        return;
      }
      const legacyReq = transaction.objectStore(LEGACY_VERSIONS).get(vid) as IDBRequest<LegacyVersionRecord | undefined>;
      legacyReq.onsuccess = () => {
        setResult(legacyReq.result ? hydrateLegacyProject(legacyReq.result.project, true) : undefined);
      };
    };
  });
}

/** 读回项目：给图片与声音重新生成预览地址（v3 优先，未迁移时透明回退旧 projects）。 */
export async function loadProject(
  id: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<{ project: StudioProject; warnings: string[]; source: ProjectSource; updatedAt: number; cloud?: CloudLink } | undefined> {
  return runTx<{ project: StudioProject; warnings: string[]; source: ProjectSource; updatedAt: number; cloud?: CloudLink } | undefined>(
    [PROJECT_META, PROJECT_DOCS, BLOBS, LEGACY_PROJECTS],
    "readonly",
    (transaction, setResult) => {
      const metaReq = transaction.objectStore(PROJECT_META).get(id) as IDBRequest<ProjectMetaRecord | undefined>;
      const docReq = transaction.objectStore(PROJECT_DOCS).get(id) as IDBRequest<ProjectDocRecord | undefined>;
      whenAll([metaReq, docReq], ([metaRaw, docRaw]) => {
        const meta = metaRaw as ProjectMetaRecord | undefined;
        const doc = docRaw as ProjectDocRecord | undefined;
        if (meta && !visibleCopy(meta)) return setResult(undefined);
        if (meta && doc) {
          thumbCache.set(id, {
            visualSig: meta.visualSig,
            thumbUpdatedAt: meta.thumbUpdatedAt,
            hasThumb: Boolean(meta.thumbnail || meta.thumbHash),
          });
          const hashes = new Set<string>();
          collectDocBlobHashes(doc.project, hashes);
          fetchBlobsInTx(
            transaction.objectStore(BLOBS),
            hashes,
            (blobMap) => {
              setResult({
                updatedAt: meta.updatedAt,
                ...(meta.cloud ? { cloud: meta.cloud } : {}),
                project: hydrateDehydratedProject(doc.project, blobMap, true),
                warnings: doc.warnings,
                source: meta.source,
              });
            },
            onProgress,
          );
          return;
        }
        const legacyReq = transaction.objectStore(LEGACY_PROJECTS).get(id) as IDBRequest<ProjectRecord | undefined>;
        legacyReq.onsuccess = () => {
          const legacy = legacyReq.result;
          if (!legacy || !visibleCopy(legacy)) {
            setResult(undefined);
            return;
          }
          setResult({
            updatedAt: legacy.updatedAt,
            ...(legacy.cloud ? { cloud: legacy.cloud } : {}),
            project: hydrateLegacyProject(legacy.project, true),
            warnings: legacy.warnings,
            source: legacy.source,
          });
        };
      });
    },
  );
}

/* ---------- 云端拉取 O(1) CAS 本地 Blob 按需复用（HTTP/HTTPS 全支持 + 账号严格隔离） ---------- */

/**
 * 按请求的 SHA-256 哈希集合在本地 CAS 库中点查可复用 Blob：
 * - 仅扫描满足 accountId 隔离规则的 project_meta 与轻量化 JSON project_docs，0 全库 Blob 读取、0 重复哈希；
 * - 仅对命中的哈希执行 blobs.get(hash)，在明文 HTTP（无 crypto.subtle）下同样 100% 复用。
 */
export async function lookupLocalBlobs(
  hashes: string[],
  preferredProjectId?: string,
  accountId?: number | null,
): Promise<Map<string, Blob>> {
  if (typeof indexedDB === "undefined" || hashes.length === 0) return new Map();
  const wanted = new Set(hashes);

  const { matched, legacyCount } = await runTx<{ matched: Map<string, Blob>; legacyCount: number }>(
    [PROJECT_META, PROJECT_DOCS, BLOBS, LEGACY_PROJECTS],
    "readonly",
    (transaction, setResult) => {
      const metaStore = transaction.objectStore(PROJECT_META);
      const docStore = transaction.objectStore(PROJECT_DOCS);
      const blobsStore = transaction.objectStore(BLOBS);
      const legacyStore = transaction.objectStore(LEGACY_PROJECTS);

      const metasReq = metaStore.getAll() as IDBRequest<ProjectMetaRecord[]>;
      const legacyCountReq = legacyStore.count();
      whenAll([metasReq, legacyCountReq], ([metasRaw, legacyCountRaw]) => {
        const metas = metasRaw as ProjectMetaRecord[];
        const legacyCountVal = legacyCountRaw as number;

        const preferredMeta = preferredProjectId ? metas.find((m) => m.id === preferredProjectId) : undefined;
        const preferredAllowed = preferredMeta && isProjectAllowedForAccount(preferredMeta, accountId);

        const otherAllowedIds = metas
          .filter((m) => !m.deletedAt && m.id !== preferredProjectId && isProjectAllowedForAccount(m, accountId))
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 50)
          .map((m) => m.id);

        const foundHashes = new Set<string>();
        const scanDoc = (doc: ProjectDocRecord | undefined) => {
          if (!doc) return;
          const docHashes = new Set<string>();
          collectDocBlobHashes(doc.project, docHashes);
          for (const h of docHashes) {
            if (wanted.has(h)) foundHashes.add(h);
          }
        };

        const fetchMatchedBlobs = () => {
          if (foundHashes.size === 0) {
            setResult({ matched: new Map(), legacyCount: legacyCountVal });
            return;
          }
          fetchBlobsInTx(blobsStore, foundHashes, (blobMap) => {
            setResult({ matched: blobMap, legacyCount: legacyCountVal });
          });
        };

        const scanOthers = () => {
          if (foundHashes.size >= wanted.size || otherAllowedIds.length === 0) {
            fetchMatchedBlobs();
            return;
          }
          const docReqs = otherAllowedIds.map((pid) => docStore.get(pid) as IDBRequest<ProjectDocRecord | undefined>);
          whenAll(docReqs, (docs) => {
            for (const doc of docs) {
              scanDoc(doc);
              if (foundHashes.size >= wanted.size) break;
            }
            fetchMatchedBlobs();
          });
        };

        if (preferredAllowed && preferredProjectId) {
          const prefReq = docStore.get(preferredProjectId) as IDBRequest<ProjectDocRecord | undefined>;
          prefReq.onsuccess = () => {
            scanDoc(prefReq.result);
            scanOthers();
          };
        } else {
          scanOthers();
        }
      });
    },
  ).catch(() => ({ matched: new Map<string, Blob>(), legacyCount: 0 }));

  // 仅当存在尚未迁移的旧版 v2 项目且仍有未命中的哈希时，才回退扫描旧表
  if (legacyCount > 0 && matched.size < wanted.size) {
    const legacyBlobs = await collectLegacyAllowedBlobs(preferredProjectId, accountId).catch(() => [] as Blob[]);
    if (legacyBlobs.length > 0) {
      const hashMap = await ensureBlobHashes(legacyBlobs);
      for (const blob of legacyBlobs) {
        const hash = hashMap.get(blob);
        if (hash && wanted.has(hash) && !matched.has(hash)) {
          matched.set(hash, blob);
          if (matched.size >= wanted.size) break;
        }
      }
    }
  }

  return matched;
}

async function collectLegacyAllowedBlobs(preferredProjectId?: string, accountId?: number | null): Promise<Blob[]> {
  return runTx<Blob[]>([LEGACY_PROJECTS], "readonly", (transaction, setResult) => {
    const store = transaction.objectStore(LEGACY_PROJECTS);
    const allReq = store.getAll() as IDBRequest<ProjectRecord[]>;
    allReq.onsuccess = () => {
      const all = allReq.result ?? [];
      const blobs: Blob[] = [];
      const pushRecord = (record: ProjectRecord) => {
        if (!isProjectAllowedForAccount(record, accountId)) return;
        for (const asset of record.project.assets) {
          if (asset.blob) blobs.push(asset.blob);
          if (asset.textureBlob) blobs.push(asset.textureBlob);
        }
        for (const audio of record.project.audios ?? []) {
          if (audio.blob) blobs.push(audio.blob);
        }
        for (const anim of record.project.animations ?? []) {
          for (const frame of anim.frames) blobs.push(frame.blob);
        }
      };
      if (preferredProjectId) {
        const pref = all.find((r) => r.id === preferredProjectId);
        if (pref) pushRecord(pref);
      }
      for (const rec of all
        .filter((item) => !item.deletedAt && item.id !== preferredProjectId && isProjectAllowedForAccount(item, accountId))
        .slice(0, 20)) {
        pushRecord(rec);
      }
      setResult(blobs);
    };
  });
}

/** 兼容旧签名：收集本机已存项目的二进制 Blob（v3 CAS 去重读取 + 账号隔离）。 */
export async function loadLocalBlobs(preferredProjectId?: string, accountId?: number | null): Promise<Blob[]> {
  if (typeof indexedDB === "undefined") return [];
  const { blobs: v3Blobs, legacyCount } = await runTx<{ blobs: Blob[]; legacyCount: number }>(
    [PROJECT_META, PROJECT_DOCS, BLOBS, LEGACY_PROJECTS],
    "readonly",
    (transaction, setResult) => {
      const metaStore = transaction.objectStore(PROJECT_META);
      const docStore = transaction.objectStore(PROJECT_DOCS);
      const blobsStore = transaction.objectStore(BLOBS);
      const legacyStore = transaction.objectStore(LEGACY_PROJECTS);

      const metasReq = metaStore.getAll() as IDBRequest<ProjectMetaRecord[]>;
      const legacyCountReq = legacyStore.count();
      whenAll([metasReq, legacyCountReq], ([metasRaw, legacyCountRaw]) => {
        const metas = metasRaw as ProjectMetaRecord[];
        const legacyCountVal = legacyCountRaw as number;
        const ids: string[] = [];
        if (preferredProjectId) {
          const pref = metas.find((m) => m.id === preferredProjectId);
          if (pref && isProjectAllowedForAccount(pref, accountId)) ids.push(pref.id);
        }
        for (const meta of metas
          .filter((item) => !item.deletedAt && item.id !== preferredProjectId && isProjectAllowedForAccount(item, accountId))
          .slice(0, 20)) {
          ids.push(meta.id);
        }
        if (ids.length === 0) {
          setResult({ blobs: [], legacyCount: legacyCountVal });
          return;
        }
        const docReqs = ids.map((pid) => docStore.get(pid) as IDBRequest<ProjectDocRecord | undefined>);
        whenAll(docReqs, (docs) => {
          const hashes = new Set<string>();
          for (const doc of docs) {
            if (doc) collectDocBlobHashes(doc.project, hashes);
          }
          fetchBlobsInTx(blobsStore, hashes, (map) => {
            setResult({ blobs: [...map.values()], legacyCount: legacyCountVal });
          });
        });
      });
    },
  ).catch(() => ({ blobs: [] as Blob[], legacyCount: 0 }));

  if (legacyCount > 0) {
    const legacyBlobs = await collectLegacyAllowedBlobs(preferredProjectId, accountId).catch(() => [] as Blob[]);
    return [...v3Blobs, ...legacyBlobs];
  }
  return v3Blobs;
}

/** 导出全部未删项目用的完整读取（不创建 object URL）。 */
export async function loadAllFullProjects(): Promise<
  Array<{
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    source: ProjectSource;
    warnings: string[];
    cloud?: CloudLink;
    project: StudioProject;
  }>
> {
  return runTx(
    [PROJECT_META, PROJECT_DOCS, BLOBS, LEGACY_PROJECTS],
    "readonly",
    (transaction, setResult) => {
      const metaReq = transaction.objectStore(PROJECT_META).getAll() as IDBRequest<ProjectMetaRecord[]>;
      const docReq = transaction.objectStore(PROJECT_DOCS).getAll() as IDBRequest<ProjectDocRecord[]>;
      const legacyReq = transaction.objectStore(LEGACY_PROJECTS).getAll() as IDBRequest<ProjectRecord[]>;
      whenAll([metaReq, docReq, legacyReq], ([metasRaw, docsRaw, legacyRaw]) => {
        const metas = (metasRaw as ProjectMetaRecord[]).filter((m) => !m.deletedAt);
        const docsById = new Map((docsRaw as ProjectDocRecord[]).map((d) => [d.id, d]));
        const legacy = (legacyRaw as ProjectRecord[]).filter((r) => !r.deletedAt);

        const hashes = new Set<string>();
        const v3Entries: Array<{ meta: ProjectMetaRecord; doc: ProjectDocRecord }> = [];
        const v3Ids = new Set<string>();
        for (const meta of metas) {
          const doc = docsById.get(meta.id);
          if (!doc) continue;
          v3Ids.add(meta.id);
          v3Entries.push({ meta, doc });
          collectDocBlobHashes(doc.project, hashes);
        }

        fetchBlobsInTx(transaction.objectStore(BLOBS), hashes, (blobMap) => {
          const out: Array<{
            id: string;
            name: string;
            createdAt: number;
            updatedAt: number;
            source: ProjectSource;
            warnings: string[];
            cloud?: CloudLink;
            project: StudioProject;
          }> = [];

          for (const { meta, doc } of v3Entries) {
            out.push({
              id: meta.id,
              name: meta.name,
              createdAt: meta.createdAt,
              updatedAt: meta.updatedAt,
              source: meta.source,
              warnings: doc.warnings,
              ...(meta.cloud ? { cloud: meta.cloud } : {}),
              project: hydrateDehydratedProject(doc.project, blobMap, false),
            });
          }

          for (const record of legacy) {
            if (v3Ids.has(record.id)) continue;
            out.push({
              id: record.id,
              name: record.name,
              createdAt: record.createdAt,
              updatedAt: record.updatedAt,
              source: record.source,
              warnings: record.warnings,
              ...(record.cloud ? { cloud: record.cloud } : {}),
              project: hydrateLegacyProject(record.project, false),
            });
          }

          out.sort((a, b) => b.updatedAt - a.updatedAt);
          setResult(out);
        });
      });
    },
  );
}

/* ---------- 原子元数据变更、复制与彻底删除 ---------- */

export async function renameProject(id: string, name: string): Promise<void> {
  const now = Date.now();
  await runTx<void>([PROJECT_META, PROJECT_DOCS, LEGACY_PROJECTS], "readwrite", (transaction) => {
    const metaStore = transaction.objectStore(PROJECT_META);
    const docStore = transaction.objectStore(PROJECT_DOCS);
    const metaReq = metaStore.get(id) as IDBRequest<ProjectMetaRecord | undefined>;
    metaReq.onsuccess = () => {
      const meta = metaReq.result;
      if (meta) {
        metaStore.put({
          ...meta,
          name,
          updatedAt: now,
          ...(meta.cloud ? { cloud: { ...meta.cloud, dirty: meta.cloud.role !== "viewer" } } : {}),
        });
        const docReq = docStore.get(id) as IDBRequest<ProjectDocRecord | undefined>;
        docReq.onsuccess = () => {
          const doc = docReq.result;
          if (doc) {
            docStore.put({
              ...doc,
              project: {
                ...doc.project,
                name,
                root: { ...doc.project.root, name },
              },
            });
          }
        };
        return;
      }
      const legacyStore = transaction.objectStore(LEGACY_PROJECTS);
      const legacyReq = legacyStore.get(id) as IDBRequest<ProjectRecord | undefined>;
      legacyReq.onsuccess = () => {
        const record = legacyReq.result;
        if (!record) return;
        legacyStore.put({
          ...record,
          name,
          updatedAt: now,
          ...(record.cloud ? { cloud: { ...record.cloud, dirty: record.cloud.role !== "viewer" } } : {}),
          project: { ...record.project, name, root: { ...record.project.root, name } },
        });
      };
    };
  });
}

export function trashProject(id: string): Promise<void> {
  const now = Date.now();
  return patchMetaAtomic(
    id,
    (meta) => ({ ...meta, deletedAt: now }),
    (record) => ({ ...record, deletedAt: now }),
  );
}

export function restoreProject(id: string): Promise<void> {
  const now = Date.now();
  return patchMetaAtomic(
    id,
    ({ deletedAt: _deleted, ...meta }) => ({ ...meta, updatedAt: now }),
    ({ deletedAt: _deleted, ...record }) => ({ ...record, updatedAt: now }),
  );
}

/** 原子删除项目及其全部历史版本（含旧版表残留），永久修复 240 MB 孤儿快照泄漏，随后触发单事务 Mark-and-Sweep GC。 */
export async function deleteProject(
  id: string,
  options?: { gcGraceMs?: number; skipGc?: boolean },
): Promise<void> {
  thumbCache.delete(id);
  await runTx<void>(
    [PROJECT_META, PROJECT_DOCS, VERSION_META, VERSION_DOCS, LEGACY_PROJECTS, LEGACY_VERSIONS],
    "readwrite",
    (transaction) => {
      const metaStore = transaction.objectStore(PROJECT_META);
      const docStore = transaction.objectStore(PROJECT_DOCS);
      const verMetaStore = transaction.objectStore(VERSION_META);
      const verDocStore = transaction.objectStore(VERSION_DOCS);
      const legacyProjStore = transaction.objectStore(LEGACY_PROJECTS);
      const legacyVerStore = transaction.objectStore(LEGACY_VERSIONS);

      metaStore.delete(id);
      docStore.delete(id);
      legacyProjStore.delete(id);

      const deleteByProjectIndex = (store: IDBObjectStore, alsoDeleteFrom?: IDBObjectStore) => {
        const cursorReq = store.index("projectId").openKeyCursor(IDBKeyRange.only(id));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          store.delete(cursor.primaryKey);
          alsoDeleteFrom?.delete(cursor.primaryKey);
          cursor.continue();
        };
      };

      deleteByProjectIndex(verMetaStore, verDocStore);
      deleteByProjectIndex(verDocStore);
      deleteByProjectIndex(legacyVerStore);
    },
  );
  if (!options?.skipGc) {
    await collectUnreferencedBlobs(
      options?.gcGraceMs !== undefined ? { graceMs: options.gcGraceMs } : undefined,
    ).catch(() => undefined);
  }
}

export async function duplicateProject(id: string): Promise<string | undefined> {
  const copyId = newProjectId();
  const now = Date.now();
  return runTx<string | undefined>([PROJECT_META, PROJECT_DOCS, LEGACY_PROJECTS], "readwrite", (transaction, setResult) => {
    const metaStore = transaction.objectStore(PROJECT_META);
    const docStore = transaction.objectStore(PROJECT_DOCS);
    const metaReq = metaStore.get(id) as IDBRequest<ProjectMetaRecord | undefined>;
    const docReq = docStore.get(id) as IDBRequest<ProjectDocRecord | undefined>;
    whenAll([metaReq, docReq], ([metaRaw, docRaw]) => {
      const meta = metaRaw as ProjectMetaRecord | undefined;
      const doc = docRaw as ProjectDocRecord | undefined;
      if (meta && doc) {
        const name = `${meta.name} 副本`;
        const {
          deletedAt: _deleted,
          cloud: _cloud,
          latestSnapAt: _snapAt,
          latestSnapHash: _snapHash,
          ...restMeta
        } = meta;
        // 副本直接共享 blobs 中的不可变二进制引用，0 二进制拷贝
        metaStore.put({ ...restMeta, id: copyId, name, createdAt: now, updatedAt: now });
        docStore.put({
          id: copyId,
          warnings: [...doc.warnings],
          project: { ...doc.project, name, root: { ...doc.project.root, name } },
        });
        setResult(copyId);
        return;
      }
      const legacyStore = transaction.objectStore(LEGACY_PROJECTS);
      const legacyReq = legacyStore.get(id) as IDBRequest<ProjectRecord | undefined>;
      legacyReq.onsuccess = () => {
        const record = legacyReq.result;
        if (!record) {
          setResult(undefined);
          return;
        }
        const name = `${record.name} 副本`;
        const { deletedAt: _deleted, cloud: _cloud, ...rest } = record;
        legacyStore.put({
          ...rest,
          id: copyId,
          name,
          createdAt: now,
          updatedAt: now,
          project: { ...record.project, name, root: { ...record.project.root, name } },
        });
        setResult(copyId);
      };
    });
  });
}

/* ---------- 单事务原子 Mark-and-Sweep GC ---------- */

/**
 * 在单个覆盖全部元数据/文档表与 blobs 表的 readwrite 事务内完成 Mark-and-Sweep：
 * - 因 IndexedDB 严格串行化重叠的 readwrite 事务，跨标签页绝不可能在 GC 标记与清扫间隙复用旧 Blob 导致误删；
 * - 若仍存在未迁移的旧版 v2 记录则安全跳过删除，待在线迁移完成后自动回收。
 */
export async function collectUnreferencedBlobs(options?: {
  graceMs?: number;
  now?: number;
}): Promise<{ scanned: number; deleted: number; skippedLegacy: boolean }> {
  const graceMs = options?.graceMs ?? DEFAULT_GC_GRACE_MS;
  const now = options?.now ?? Date.now();

  return runTx<{ scanned: number; deleted: number; skippedLegacy: boolean }>(
    [PROJECT_META, PROJECT_DOCS, VERSION_META, VERSION_DOCS, BLOBS, LEGACY_PROJECTS, LEGACY_VERSIONS],
    "readwrite",
    (transaction, setResult) => {
      const legacyProjCountReq = transaction.objectStore(LEGACY_PROJECTS).count();
      const legacyVerCountReq = transaction.objectStore(LEGACY_VERSIONS).count();
      whenAll([legacyProjCountReq, legacyVerCountReq], ([legacyProjCount, legacyVerCount]) => {
        if ((legacyProjCount ?? 0) > 0 || (legacyVerCount ?? 0) > 0) {
          setResult({ scanned: 0, deleted: 0, skippedLegacy: true });
          return;
        }

        const pMetaReq = transaction.objectStore(PROJECT_META).getAll() as IDBRequest<ProjectMetaRecord[]>;
        const pDocReq = transaction.objectStore(PROJECT_DOCS).getAll() as IDBRequest<ProjectDocRecord[]>;
        const vMetaReq = transaction.objectStore(VERSION_META).getAll() as IDBRequest<VersionMetaRecord[]>;
        const vDocReq = transaction.objectStore(VERSION_DOCS).getAll() as IDBRequest<VersionDocRecord[]>;

        whenAll([pMetaReq, pDocReq, vMetaReq, vDocReq], ([pMetasRaw, pDocsRaw, vMetasRaw, vDocsRaw]) => {
          const liveSet = new Set<string>(pinnedHashes.keys());
          for (const meta of pMetasRaw as ProjectMetaRecord[]) {
            if (meta.thumbHash) liveSet.add(meta.thumbHash);
          }
          for (const vMeta of vMetasRaw as VersionMetaRecord[]) {
            if (vMeta.thumbHash) liveSet.add(vMeta.thumbHash);
          }
          for (const doc of pDocsRaw as ProjectDocRecord[]) {
            collectDocBlobHashes(doc.project, liveSet);
          }
          for (const vDoc of vDocsRaw as VersionDocRecord[]) {
            collectDocBlobHashes(vDoc.project, liveSet);
          }

          const cutoff = now - graceMs;
          const blobsStore = transaction.objectStore(BLOBS);
          let scanned = 0;
          let deleted = 0;
          const cursorReq = blobsStore.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) {
              setResult({ scanned, deleted, skippedLegacy: false });
              return;
            }
            scanned += 1;
            const rec = cursor.value as BlobRecord;
            const pastGrace = graceMs <= 0 ? rec.lastSeenAt <= now : rec.lastSeenAt < cutoff;
            if (!liveSet.has(rec.hash) && pastGrace) {
              cursor.delete();
              deleted += 1;
            }
            cursor.continue();
          };
        });
      });
    },
  );
}

/* ---------- 崩溃安全在线迁移（v2 → v3） ---------- */

async function migrateSingleLegacyProject(
  projectId: string,
  onBeforeCommit?: (projectId: string) => void,
): Promise<boolean> {
  // Phase A（事务外）：读取旧项目与其历史版本并计算所有唯一 Blob 的 SHA-256
  const loaded = await runTx<{ project?: ProjectRecord; versions: LegacyVersionRecord[] }>(
    [LEGACY_PROJECTS, LEGACY_VERSIONS],
    "readonly",
    (transaction, setResult) => {
      const pReq = transaction.objectStore(LEGACY_PROJECTS).get(projectId) as IDBRequest<ProjectRecord | undefined>;
      const vReq = transaction.objectStore(LEGACY_VERSIONS).index("projectId").getAll(projectId) as IDBRequest<
        LegacyVersionRecord[]
      >;
      whenAll([pReq, vReq], ([pRaw, vRaw]) => {
        setResult({
          project: pRaw as ProjectRecord | undefined,
          versions: vRaw as LegacyVersionRecord[],
        });
      });
    },
  );

  const legacyProject = loaded.project;
  if (!legacyProject) return false;

  const uniqueBlobs = new Set<Blob>();
  collectProjectBlobs(legacyProject.project, uniqueBlobs);
  if (legacyProject.thumbnail) uniqueBlobs.add(legacyProject.thumbnail);
  for (const ver of loaded.versions) {
    collectProjectBlobs(ver.project, uniqueBlobs);
    if (ver.thumbnail) uniqueBlobs.add(ver.thumbnail);
  }

  const hashByBlob = await ensureBlobHashes(uniqueBlobs);
  const blobsToWrite = new Map<string, Blob>();
  const dehydratedProject = dehydrateWithHashMap(legacyProject.project, hashByBlob, blobsToWrite);
  const visualSig = computeVisualSig(dehydratedProject);

  let thumbHash: string | undefined;
  if (legacyProject.thumbnail) {
    thumbHash = hashByBlob.get(legacyProject.thumbnail);
    if (thumbHash && !blobsToWrite.has(thumbHash)) {
      blobsToWrite.set(thumbHash, legacyProject.thumbnail);
    }
  }

  const sortedVersions = [...loaded.versions].sort((a, b) => b.createdAt - a.createdAt);
  const migratedVersions: Array<{ meta: VersionMetaRecord; doc: VersionDocRecord }> = sortedVersions.map((ver) => {
    const dehydratedVer = dehydrateWithHashMap(ver.project, hashByBlob, blobsToWrite);
    const vHash = fingerprintDehydrated(dehydratedVer);
    let vThumbHash: string | undefined;
    if (ver.thumbnail) {
      vThumbHash = hashByBlob.get(ver.thumbnail);
      if (vThumbHash && !blobsToWrite.has(vThumbHash)) {
        blobsToWrite.set(vThumbHash, ver.thumbnail);
      }
    }
    return {
      meta: {
        vid: ver.vid,
        projectId: ver.projectId,
        createdAt: ver.createdAt,
        nodeCount: ver.nodeCount,
        label: ver.label,
        hash: vHash,
        ...(vThumbHash ? { thumbHash: vThumbHash } : {}),
        ...(ver.thumbnail && ver.thumbnail.size <= INLINE_VERSION_THUMB_MAX ? { thumbnail: ver.thumbnail } : {}),
      },
      doc: {
        vid: ver.vid,
        projectId: ver.projectId,
        project: dehydratedVer,
      },
    };
  });

  const newestVer = migratedVersions[0]?.meta;
  const metaRecord: ProjectMetaRecord = {
    id: legacyProject.id,
    name: legacyProject.name,
    createdAt: legacyProject.createdAt,
    updatedAt: legacyProject.updatedAt,
    ...(legacyProject.deletedAt !== undefined ? { deletedAt: legacyProject.deletedAt } : {}),
    width: legacyProject.width,
    height: legacyProject.height,
    source: legacyProject.source,
    nodeCount: legacyProject.nodeCount,
    ...(legacyProject.thumbnail ? { thumbnail: legacyProject.thumbnail } : {}),
    ...(thumbHash ? { thumbHash } : {}),
    visualSig,
    ...(legacyProject.thumbnail ? { thumbUpdatedAt: legacyProject.updatedAt } : {}),
    ...(newestVer ? { latestSnapAt: newestVer.createdAt, latestSnapHash: newestVer.hash } : {}),
    ...(legacyProject.cloud ? { cloud: legacyProject.cloud } : {}),
  };
  const docRecord: ProjectDocRecord = {
    id: legacyProject.id,
    warnings: legacyProject.warnings,
    project: dehydratedProject,
  };

  // Phase B：单个原子多表 readwrite 事务落盘新表并删除旧表；提交前崩溃旧数据 100% 完好，提交后崩溃新数据 100% 完好
  const unpin = pinBlobHashes(blobsToWrite.keys());
  try {
    return await runTx<boolean>(
      [PROJECT_META, PROJECT_DOCS, VERSION_META, VERSION_DOCS, BLOBS, LEGACY_PROJECTS, LEGACY_VERSIONS],
      "readwrite",
      (transaction, setResult, abortWith) => {
        const metaStore = transaction.objectStore(PROJECT_META);
        const docStore = transaction.objectStore(PROJECT_DOCS);
        const verMetaStore = transaction.objectStore(VERSION_META);
        const verDocStore = transaction.objectStore(VERSION_DOCS);
        const blobsStore = transaction.objectStore(BLOBS);
        const legacyProjStore = transaction.objectStore(LEGACY_PROJECTS);
        const legacyVerStore = transaction.objectStore(LEGACY_VERSIONS);

        const now = Date.now();
        const legacyKeyReq = legacyProjStore.getKey(projectId);
        const v3KeyReq = metaStore.getKey(projectId);

        whenAll([legacyKeyReq, v3KeyReq], ([legacyKey, v3Key]) => {
          if (legacyKey === undefined) {
            setResult(false);
            return;
          }
          ensureBlobsInTx(blobsStore, blobsToWrite, now);
          if (v3Key === undefined) {
            metaStore.put(metaRecord);
            docStore.put(docRecord);
          }
          for (const item of migratedVersions) {
            verMetaStore.put(item.meta);
            verDocStore.put(item.doc);
            legacyVerStore.delete(item.meta.vid);
          }
          legacyProjStore.delete(projectId);
          if (onBeforeCommit) {
            try {
              onBeforeCommit(projectId);
            } catch (err) {
              abortWith(err);
              return;
            }
          }
          setResult(true);
        });
      },
    );
  } finally {
    unpin();
  }
}

/** 迁移遗留在旧版 versions 表中的历史版本（例如项目先通过 saveProject 迁入 v3，或旧版 deleteProject 留下的孤儿快照）。 */
async function migrateRemainingLegacyVersions(): Promise<void> {
  const remaining = await runTx<LegacyVersionRecord[]>([LEGACY_VERSIONS], "readonly", (transaction, setResult) => {
    const req = transaction.objectStore(LEGACY_VERSIONS).getAll() as IDBRequest<LegacyVersionRecord[]>;
    req.onsuccess = () => setResult(req.result ?? []);
  });
  if (remaining.length === 0) return;

  const byProject = new Map<string, LegacyVersionRecord[]>();
  for (const ver of remaining) {
    const list = byProject.get(ver.projectId);
    if (list) list.push(ver);
    else byProject.set(ver.projectId, [ver]);
  }

  for (const [projectId, versions] of byProject) {
    const uniqueBlobs = new Set<Blob>();
    for (const ver of versions) {
      collectProjectBlobs(ver.project, uniqueBlobs);
      if (ver.thumbnail) uniqueBlobs.add(ver.thumbnail);
    }
    const hashByBlob = await ensureBlobHashes(uniqueBlobs);
    const blobsToWrite = new Map<string, Blob>();
    const prepared = versions.map((ver) => {
      const dehydratedVer = dehydrateWithHashMap(ver.project, hashByBlob, blobsToWrite);
      let vThumbHash: string | undefined;
      if (ver.thumbnail) {
        vThumbHash = hashByBlob.get(ver.thumbnail);
        if (vThumbHash && !blobsToWrite.has(vThumbHash)) blobsToWrite.set(vThumbHash, ver.thumbnail);
      }
      return {
        meta: {
          vid: ver.vid,
          projectId: ver.projectId,
          createdAt: ver.createdAt,
          nodeCount: ver.nodeCount,
          label: ver.label,
          hash: fingerprintDehydrated(dehydratedVer),
          ...(vThumbHash ? { thumbHash: vThumbHash } : {}),
          ...(ver.thumbnail && ver.thumbnail.size <= INLINE_VERSION_THUMB_MAX ? { thumbnail: ver.thumbnail } : {}),
        } satisfies VersionMetaRecord,
        doc: {
          vid: ver.vid,
          projectId: ver.projectId,
          project: dehydratedVer,
        } satisfies VersionDocRecord,
      };
    });

    const unpin = pinBlobHashes(blobsToWrite.keys());
    try {
      await runTx<void>(
        [PROJECT_META, VERSION_META, VERSION_DOCS, BLOBS, LEGACY_PROJECTS, LEGACY_VERSIONS],
        "readwrite",
        (transaction) => {
          const metaStore = transaction.objectStore(PROJECT_META);
          const legacyProjStore = transaction.objectStore(LEGACY_PROJECTS);
          const verMetaStore = transaction.objectStore(VERSION_META);
          const verDocStore = transaction.objectStore(VERSION_DOCS);
          const blobsStore = transaction.objectStore(BLOBS);
          const legacyVerStore = transaction.objectStore(LEGACY_VERSIONS);

          const v3ExistsReq = metaStore.getKey(projectId);
          const legacyExistsReq = legacyProjStore.getKey(projectId);
          whenAll([v3ExistsReq, legacyExistsReq], ([v3Key, legacyKey]) => {
            if (legacyKey !== undefined) {
              // 该项目本身尚未迁移，留待项目迁移流程一并处理
              return;
            }
            const now = Date.now();
            if (v3Key !== undefined) {
              ensureBlobsInTx(blobsStore, blobsToWrite, now);
              for (const item of prepared) {
                verMetaStore.put(item.meta);
                verDocStore.put(item.doc);
              }
              pruneVersionsInTx(verMetaStore, verDocStore, projectId);
            }
            // 项目已迁入 v3 或已被旧版 deleteProject 删除：安全清理旧表 versions
            for (const item of prepared) {
              legacyVerStore.delete(item.meta.vid);
            }
          });
        },
      );
    } finally {
      unpin();
    }
  }
}

/**
 * 在线逐项目将旧版 v2 数据（projects / versions）原子迁移到 v3 CAS 表。
 * 事务外哈希 + 单事务原子写新删旧，任意时刻中断均可 100% 无损恢复。
 */
export async function migrateLegacyProjects(options?: {
  limit?: number;
  onBeforeCommit?: (projectId: string) => void;
}): Promise<{ migrated: number; remaining: number }> {
  const run = async (): Promise<{ migrated: number; remaining: number }> => {
    const keys = await runTx<string[]>([LEGACY_PROJECTS], "readonly", (transaction, setResult) => {
      const req = transaction.objectStore(LEGACY_PROJECTS).getAllKeys();
      req.onsuccess = () => setResult((req.result ?? []).map(String));
    });

    const maxCount = options?.limit !== undefined ? Math.max(0, options.limit) : keys.length;
    let migrated = 0;
    for (let i = 0; i < keys.length && migrated < maxCount; i += 1) {
      const didMigrate = await migrateSingleLegacyProject(keys[i]!, options?.onBeforeCommit);
      if (didMigrate) migrated += 1;
    }

    if (options?.limit === undefined) {
      await migrateRemainingLegacyVersions();
    }

    const remaining = await runTx<number>([LEGACY_PROJECTS], "readonly", (transaction, setResult) => {
      const req = transaction.objectStore(LEGACY_PROJECTS).count();
      req.onsuccess = () => setResult(req.result ?? 0);
    });

    return { migrated, remaining };
  };

  if (options?.onBeforeCommit || options?.limit !== undefined) {
    return run();
  }
  if (!inFlightMigration) {
    inFlightMigration = run().finally(() => {
      inFlightMigration = undefined;
    });
  }
  return inFlightMigration;
}

export async function storageUsage(): Promise<{ used: number; quota: number } | undefined> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return undefined;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  return { used: usage, quota };
}
