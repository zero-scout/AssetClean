// 直接引用零依赖纯算法子模块，避免经由 barrel 入口把 ag-psd 静态拉入 storage/sync/export 主包分片
import type { PendingPngImage } from "../../../packages/psd-import/src/convert";
import { sha256Hex } from "../../../packages/psd-import/src/hash";
import { decodePng } from "../../../packages/psd-import/src/image-ops";
import { encodePngFast, encodePngStored } from "../../../packages/psd-import/src/png";
import type { StudioAsset, StudioProject } from "./model";
import type { PngWorkerRequest, PngWorkerResponse } from "./psd-png-worker";

/**
 * PSD 零阻塞秒开 + 后台 4-Worker 便携 PNG 编码池 + 强制栅栏（Wave 3 Pillar 2）：
 * 1. 导入期同步用 encodePngStored 生成合法的零压缩存储块 PNG Blob，编辑器立刻可渲染（<img> / 9-slice / createImageBitmap）；
 * 2. 原始 RGBA 缓冲零拷贝 Transfer 到有界同源 Worker 池（最多 4 个，严格符合 CSP worker-src 'self'），并行跑 Sub + CompressionStream + SHA-256；
 * 3. 队列排空后立刻 terminate 空闲 Worker，零后台内存驻留；
 * 4. 以 placeholderBlob 为 WeakMap 键登记待编码 Promise，即便 React 对 project/asset 做了浅拷贝，
 *    在保存、云同步与全引擎 ZIP 导出前调用 `await flushPendingPngs(project)` 仍能精确回填压缩 PNG 与 64 位 contentHash/textureHash，
 *    且不会覆盖用户期间手动替换过的新图片。
 */

export interface EncodedPngResult {
  blob: Blob;
  hash: string;
}

interface PendingPngRecord {
  placeholderBlob: Blob;
  slot: "blob" | "texture";
  promise: Promise<EncodedPngResult>;
}

interface EncodeJob {
  id: number;
  width: number;
  height: number;
  /** 原始 RGBA；零拷贝 Transfer 发往 Worker 后立即释放引用。 */
  data: Uint8Array | undefined;
  placeholderBlob: Blob;
  resolve: (result: EncodedPngResult) => void;
  reject: (err: Error) => void;
}

interface PoolSlot {
  worker: Worker;
  busyJob: EncodeJob | null;
  onMessage: (event: MessageEvent<PngWorkerResponse>) => void;
  onError: (event: ErrorEvent) => void;
}

const MAX_PNG_WORKERS = 4;
const MAIN_THREAD_FALLBACK_CONCURRENCY = 2;

const pendingByPlaceholderBlob = new WeakMap<Blob, PendingPngRecord>();
const encodedBlobHashes = new WeakMap<Blob, string>();

const queue: EncodeJob[] = [];
const pool: PoolSlot[] = [];
let jobSeq = 0;
let disabledWorkerCtor: unknown = null;
let anyWorkerSucceeded = false;
let fallbackRunning = 0;
let fallbackScheduled = false;

function desiredPoolSize(): number {
  const cores =
    typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number" && navigator.hardwareConcurrency > 0
      ? navigator.hardwareConcurrency
      : 4;
  return Math.min(MAX_PNG_WORKERS, Math.max(1, cores - 1));
}

function canUseWorkers(): boolean {
  return typeof Worker !== "undefined" && disabledWorkerCtor !== Worker;
}

function toTransferableBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function destroySlot(slot: PoolSlot): void {
  const index = pool.indexOf(slot);
  if (index >= 0) pool.splice(index, 1);
  try {
    slot.worker.removeEventListener("message", slot.onMessage);
    slot.worker.removeEventListener("error", slot.onError);
    slot.worker.terminate();
  } catch {
    // ignore terminate errors
  }
}

async function runJobOnMainThread(job: EncodeJob): Promise<void> {
  try {
    const raw = job.data;
    job.data = undefined;
    const expectedLen = job.width * job.height * 4;
    const rgba =
      raw && raw.byteLength === expectedLen
        ? { width: job.width, height: job.height, data: raw }
        : await decodePng(new Uint8Array(await job.placeholderBlob.arrayBuffer()));
    const pngBytes = await encodePngFast(rgba);
    const hash = await sha256Hex(pngBytes);
    const compactBlob = new Blob([pngBytes as Uint8Array<ArrayBuffer>], { type: "image/png" });
    encodedBlobHashes.set(compactBlob, hash);
    job.resolve({ blob: compactBlob, hash });
  } catch (err: unknown) {
    job.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

function scheduleMainThreadFallback(): void {
  if (fallbackScheduled) return;
  fallbackScheduled = true;
  queueMicrotask(() => {
    fallbackScheduled = false;
    pumpMainThreadFallback();
  });
}

function pumpMainThreadFallback(): void {
  while (fallbackRunning < MAIN_THREAD_FALLBACK_CONCURRENCY && queue.length > 0) {
    const job = queue.shift()!;
    fallbackRunning += 1;
    void runJobOnMainThread(job).finally(() => {
      fallbackRunning -= 1;
      if (queue.length > 0) {
        pumpMainThreadFallback();
      }
    });
  }
}

function disableWorkersAndFallback(): void {
  if (typeof Worker !== "undefined") {
    disabledWorkerCtor = Worker;
  }
  const activeSlots = pool.splice(0, pool.length);
  const rescuedJobs: EncodeJob[] = [];
  for (const slot of activeSlots) {
    const job = slot.busyJob;
    slot.busyJob = null;
    try {
      slot.worker.removeEventListener("message", slot.onMessage);
      slot.worker.removeEventListener("error", slot.onError);
      slot.worker.terminate();
    } catch {
      // ignore terminate errors
    }
    if (job) rescuedJobs.push(job);
  }
  if (rescuedJobs.length > 0) {
    queue.unshift(...rescuedJobs);
  }
  if (queue.length > 0) {
    scheduleMainThreadFallback();
  }
}

function dispatchToSlot(slot: PoolSlot, job: EncodeJob): boolean {
  const raw = job.data;
  if (!raw || raw.byteLength !== job.width * job.height * 4) {
    void runJobOnMainThread(job);
    return false;
  }
  const buffer = toTransferableBuffer(raw);
  job.data = undefined;
  slot.busyJob = job;
  const req: PngWorkerRequest = {
    id: job.id,
    width: job.width,
    height: job.height,
    buffer,
  };
  try {
    slot.worker.postMessage(req, [buffer]);
    return true;
  } catch {
    slot.busyJob = null;
    destroySlot(slot);
    if (!anyWorkerSucceeded) {
      queue.unshift(job);
      disableWorkersAndFallback();
    } else {
      void runJobOnMainThread(job);
    }
    return false;
  }
}

function createPoolSlot(): PoolSlot | null {
  if (!canUseWorkers()) return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./psd-png-worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }

  const slot: PoolSlot = {
    worker,
    busyJob: null,
    onMessage: (event: MessageEvent<PngWorkerResponse>) => {
      const data = event.data;
      const job = slot.busyJob;
      if (!data || !job || data.id !== job.id) return;
      slot.busyJob = null;

      if (data.ok) {
        anyWorkerSucceeded = true;
        const compactBlob = new Blob([data.png], { type: "image/png" });
        encodedBlobHashes.set(compactBlob, data.hash);
        job.resolve({ blob: compactBlob, hash: data.hash });
      } else {
        // 单个任务在 Worker 中编码异常时，回退主线程兜底重试一次
        void runJobOnMainThread(job);
      }

      if (queue.length > 0 && canUseWorkers()) {
        const nextJob = queue.shift()!;
        dispatchToSlot(slot, nextJob);
      } else {
        destroySlot(slot);
      }
    },
    onError: () => {
      const failedJob = slot.busyJob;
      slot.busyJob = null;
      destroySlot(slot);
      if (!anyWorkerSucceeded) {
        if (failedJob) queue.unshift(failedJob);
        disableWorkersAndFallback();
      } else {
        if (failedJob) void runJobOnMainThread(failedJob);
        pumpPool();
      }
    },
  };

  worker.addEventListener("message", slot.onMessage);
  worker.addEventListener("error", slot.onError);
  pool.push(slot);
  return slot;
}

function pumpPool(): void {
  if (queue.length === 0) {
    for (const slot of [...pool]) {
      if (!slot.busyJob) destroySlot(slot);
    }
    return;
  }

  if (!canUseWorkers()) {
    scheduleMainThreadFallback();
    return;
  }

  const maxSlots = desiredPoolSize();
  while (queue.length > 0) {
    let target = pool.find((slot) => slot.busyJob === null);
    if (!target) {
      if (pool.length >= maxSlots) break;
      const created = createPoolSlot();
      if (!created) {
        disableWorkersAndFallback();
        return;
      }
      target = created;
    }
    const job = queue.shift()!;
    if (!dispatchToSlot(target, job) && !canUseWorkers()) {
      return;
    }
  }
}

/**
 * 为延迟编码的 PSD 资源同步注入零压缩存储块 PNG 预览（秒开画布），
 * 并立即把原始 RGBA 派发至后台 4-Worker 便携 PNG 压缩池。
 */
export function enqueuePendingPngs(assets: StudioAsset[], pendingPngs: readonly PendingPngImage[]): void {
  if (pendingPngs.length === 0) return;

  const assetById = new Map<string, StudioAsset>();
  for (const asset of assets) {
    assetById.set(asset.id, asset);
  }
  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";

  for (const item of pendingPngs) {
    const asset = assetById.get(item.assetId);
    if (!asset) continue;

    // 1. 同步生成 100% 标准合法的零压缩存储块 PNG，让 <img> / 9-slice / createImageBitmap 秒开渲染
    const storedPng = encodePngStored({ width: item.width, height: item.height, data: item.data });
    const placeholderBlob = new Blob([storedPng as Uint8Array<ArrayBuffer>], { type: "image/png" });

    if (item.slot === "texture") {
      asset.textureBlob = placeholderBlob;
      if (canPreview && !asset.previewUrl) {
        asset.previewUrl = URL.createObjectURL(placeholderBlob);
      }
    } else {
      asset.blob = placeholderBlob;
      if (canPreview && !asset.previewUrl) {
        asset.previewUrl = URL.createObjectURL(placeholderBlob);
      }
    }

    // 2. 创建编码 Promise 并按 placeholderBlob 弱引用登记，天然兼容 React 浅拷贝且不误覆盖用户替换的新图
    let resolveJob!: (result: EncodedPngResult) => void;
    let rejectJob!: (err: Error) => void;
    const promise = new Promise<EncodedPngResult>((resolve, reject) => {
      resolveJob = resolve;
      rejectJob = reject;
    });

    pendingByPlaceholderBlob.set(placeholderBlob, {
      placeholderBlob,
      slot: item.slot,
      promise,
    });

    // 后台编码完成后自动原地升级原 StudioAsset（保留原 previewUrl 防编辑器闪烁）
    void promise.then(
      ({ blob, hash }) => {
        if (item.slot === "texture") {
          if (asset.textureBlob === placeholderBlob) {
            asset.textureBlob = blob;
            asset.textureHash = hash;
          }
        } else if (asset.blob === placeholderBlob) {
          asset.blob = blob;
          asset.contentHash = hash;
        }
      },
      () => {
        // 异常交由 flushPendingPngs(project) 显式抛出，不触发后台未捕获拒绝
      },
    );

    queue.push({
      id: ++jobSeq,
      width: item.width,
      height: item.height,
      data: item.data,
      placeholderBlob,
      resolve: resolveJob,
      reject: rejectJob,
    });
  }

  pumpPool();
}

/**
 * 强制栅栏：在持久化（IDB CAS）、云端同步或任意引擎/项目包 ZIP 导出前调用，
 * 等待所有仍在后台编码的 PNG 完成，并把最终压缩 PNG Blob 与精确 64 位 SHA-256 contentHash/textureHash
 * 回填到传入 `project.assets`（即便已被 React 浅拷贝过）。
 */
export async function flushPendingPngs(
  project: Pick<StudioProject, "assets"> | undefined,
  onBlobHash?: (blob: Blob, hash: string) => void,
): Promise<void> {
  if (!project || project.assets.length === 0) return;

  const tasks: Array<Promise<void>> = [];
  for (const asset of project.assets) {
    if (asset.blob) {
      const record = pendingByPlaceholderBlob.get(asset.blob);
      if (record && record.slot === "blob") {
        const expectedPlaceholder = record.placeholderBlob;
        tasks.push(
          record.promise.then(({ blob, hash }) => {
            if (asset.blob === expectedPlaceholder) {
              asset.blob = blob;
              asset.contentHash = hash;
            }
            onBlobHash?.(blob, hash);
          }),
        );
      } else if (onBlobHash) {
        const cachedHash = encodedBlobHashes.get(asset.blob);
        if (cachedHash) onBlobHash(asset.blob, cachedHash);
      }
    }

    if (asset.textureBlob) {
      const record = pendingByPlaceholderBlob.get(asset.textureBlob);
      if (record && record.slot === "texture") {
        const expectedPlaceholder = record.placeholderBlob;
        tasks.push(
          record.promise.then(({ blob, hash }) => {
            if (asset.textureBlob === expectedPlaceholder) {
              asset.textureBlob = blob;
              asset.textureHash = hash;
            }
            onBlobHash?.(blob, hash);
          }),
        );
      } else if (onBlobHash) {
        const cachedHash = encodedBlobHashes.get(asset.textureBlob);
        if (cachedHash) onBlobHash(asset.textureBlob, cachedHash);
      }
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

/** 查询由后台 PNG 池编码完成并已算过 SHA-256 的 Blob 哈希（O(1) WeakMap）。 */
export function peekEncodedPngHash(blob: Blob): string | undefined {
  return encodedBlobHashes.get(blob);
}

/** 返回当前活跃的后台 PNG Worker 数量（供回归测试校验上限 <= 4 且排空后归零）。 */
export function getActivePngWorkerCount(): number {
  return pool.length;
}

/** 重置后台池状态并终止全部存活 Worker（仅供测试隔离使用）。 */
export function resetPendingPngPool(): void {
  const activeSlots = pool.splice(0, pool.length);
  for (const slot of activeSlots) {
    slot.busyJob = null;
    try {
      slot.worker.removeEventListener("message", slot.onMessage);
      slot.worker.removeEventListener("error", slot.onError);
      slot.worker.terminate();
    } catch {
      // ignore terminate errors
    }
  }
  queue.length = 0;
  disabledWorkerCtor = null;
  anyWorkerSucceeded = false;
  fallbackRunning = 0;
  fallbackScheduled = false;
}
