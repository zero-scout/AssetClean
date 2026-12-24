import {
  blackToAlphaCopy,
  removeBackgroundInPlace,
  suppressGreenSpillInPlace,
  type MattingWorkerRequest,
  type MattingWorkerResponse,
} from "./matting-worker";

/**
 * 浏览器本地的图片处理（不上传）：读图、去纯色背景、黑底转透明、裁透明边、压缩、九宫格识别。
 * 都基于 canvas 的像素数据，给工具箱和 AI 抠图页用。
 */

export type Pixels = { width: number; height: number; data: Uint8ClampedArray };

export async function loadPixels(source: Blob): Promise<Pixels> {
  const bitmap = await createImageBitmap(source);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: image.width, height: image.height, data: image.data };
}

export function toCanvas(pixels: Pixels): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, pixels.width);
  canvas.height = Math.max(1, pixels.height);
  if (pixels.width > 0 && pixels.height > 0) canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("浏览器没能生成图片"))), type, quality));
}

export async function toPngBlob(pixels: Pixels): Promise<Blob> {
  return canvasToBlob(toCanvas(pixels));
}

/** 去掉纯色背景：从四条边往里找和边角颜色接近的像素，连成一片的都变透明；边缘按色差给半透明。 */
export function removeSolidBackground(source: Pixels, tolerance = 32): Pixels {
  const data = new Uint8ClampedArray(source.data);
  removeBackgroundInPlace(data, source.width, source.height, tolerance, false);
  return { width: source.width, height: source.height, data };
}

/** 轻微消除绿幕抠像边缘溢出的绿色荧光（despill），不破坏红/蓝/金色主体色彩。 */
export function suppressGreenSpill(source: Pixels, strength = 0.72): Pixels {
  const data = new Uint8ClampedArray(source.data);
  suppressGreenSpillInPlace(data, strength);
  return { width: source.width, height: source.height, data };
}

/**
 * 纯色 / 绿幕抠像（供视频拆帧与外部 AI 图生视频回流使用）：
 * 1. 先做外圈连通纯色洪水抠除（预分配 Int32Array 栈，单份拷贝原地融合）；
 * 2. 若四角主背景色是典型绿幕（G 明显高于 R/B），一并清除角色双腿/手臂围合出的内部纯绿孤岛；
 * 3. 可选开启绿边抑制（despill），去除半透明边缘绿光。
 */
export function removeChromaOrSolidBackground(
  source: Pixels,
  options: { tolerance?: number; despill?: boolean } = {},
): Pixels {
  const data = new Uint8ClampedArray(source.data);
  removeBackgroundInPlace(data, source.width, source.height, options.tolerance ?? 32, true, options.despill);
  return { width: source.width, height: source.height, data };
}

let mattingTaskSeq = 0;

function createMattingAbortError(): Error {
  const err = new Error("操作已取消");
  err.name = "AbortError";
  return err;
}

function cleanSingleFrameMainThread(
  frame: Pixels,
  mode: "black" | "solid",
  tolerance: number,
  despill: boolean | undefined,
): Pixels {
  if (mode === "black") return blackToAlpha(frame);
  return removeChromaOrSolidBackground(frame, { tolerance, despill });
}

/**
 * 多核并行批量帧清理（Web Worker 池 + ArrayBuffer 零拷贝移交，严格保序、支持 AbortSignal 取消、
 * 批次结束立即销毁 Worker；Worker 不可用或异步启动失败时无缝回退到主线程）。
 */
export async function batchCleanFrames(
  frames: Pixels[],
  mode: "none" | "black" | "solid",
  options: { tolerance?: number; despill?: boolean; signal?: AbortSignal } = {},
  onProgress?: (done: number, total: number) => void,
): Promise<Pixels[]> {
  const { signal } = options;
  if (signal?.aborted) throw createMattingAbortError();
  const total = frames.length;
  if (total === 0) return [];
  if (mode === "none") {
    onProgress?.(total, total);
    return frames.slice();
  }

  const tolerance = options.tolerance ?? 32;
  const despill = options.despill;

  const runMainThreadRemaining = (results: Array<Pixels | undefined>, initialDone: number): Pixels[] => {
    let done = initialDone;
    for (let i = 0; i < total; i += 1) {
      if (signal?.aborted) throw createMattingAbortError();
      if (results[i] !== undefined) continue;
      results[i] = cleanSingleFrameMainThread(frames[i]!, mode, tolerance, despill);
      done += 1;
      onProgress?.(done, total);
    }
    return results as Pixels[];
  };

  if (total < 4 || typeof Worker === "undefined") {
    return runMainThreadRemaining(new Array<Pixels | undefined>(total), 0);
  }

  const hw =
    typeof navigator !== "undefined" &&
    typeof navigator.hardwareConcurrency === "number" &&
    navigator.hardwareConcurrency > 0
      ? navigator.hardwareConcurrency
      : 4;
  const workerCount = Math.min(total, Math.min(4, Math.max(1, hw - 1)));

  const workers: Worker[] = [];
  try {
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(new Worker(new URL("./matting-worker.ts", import.meta.url), { type: "module" }));
    }
  } catch {
    for (const w of workers) {
      try {
        w.terminate();
      } catch {
        // ignore
      }
    }
    return runMainThreadRemaining(new Array<Pixels | undefined>(total), 0);
  }

  const results = new Array<Pixels | undefined>(total);
  const queue: number[] = [];
  for (let i = 0; i < total; i += 1) queue.push(i);
  let queueHead = 0;
  let done = 0;

  const fallbackNeeded = await new Promise<boolean>((resolve, reject) => {
    let settled = false;
    type Slot = {
      worker: Worker;
      alive: boolean;
      busyIndex: number | null;
      busyTaskId: number;
      onMessage: (event: MessageEvent<MattingWorkerResponse>) => void;
      onError: () => void;
    };
    const slots: Slot[] = [];

    const cleanupAll = () => {
      signal?.removeEventListener("abort", onAbort);
      for (const slot of slots) {
        slot.alive = false;
        slot.worker.removeEventListener("message", slot.onMessage);
        slot.worker.removeEventListener("error", slot.onError);
        try {
          slot.worker.terminate();
        } catch {
          // ignore
        }
      }
    };

    const finish = (needFallback: boolean) => {
      if (settled) return;
      settled = true;
      cleanupAll();
      resolve(needFallback);
    };

    const failAbort = () => {
      if (settled) return;
      settled = true;
      cleanupAll();
      reject(createMattingAbortError());
    };

    const onAbort = () => failAbort();
    if (signal?.aborted) {
      failAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const dispatchNext = (slot: Slot) => {
      if (settled || !slot.alive || slot.busyIndex !== null) return;
      if (signal?.aborted) {
        failAbort();
        return;
      }
      if (queueHead >= queue.length) return;
      const frameIndex = queue[queueHead++]!;
      const frame = frames[frameIndex]!;
      const taskId = ++mattingTaskSeq;
      slot.busyIndex = frameIndex;
      slot.busyTaskId = taskId;
      // 拷贝紧凑缓冲移交 Worker 原地计算（总拷贝仅 1 次，且 Worker 异常退出时原帧数据完好可无缝回退主线程）
      const copy = new Uint8ClampedArray(frame.data);
      const req: MattingWorkerRequest = {
        id: taskId,
        index: frameIndex,
        width: frame.width,
        height: frame.height,
        mode,
        tolerance,
        despill,
        buffer: copy.buffer,
      };
      try {
        slot.worker.postMessage(req, [copy.buffer]);
      } catch {
        handleSlotFailure(slot);
      }
    };

    const handleSlotFailure = (slot: Slot) => {
      if (settled || !slot.alive) return;
      slot.alive = false;
      const failedIndex = slot.busyIndex;
      slot.busyIndex = null;
      slot.worker.removeEventListener("message", slot.onMessage);
      slot.worker.removeEventListener("error", slot.onError);
      try {
        slot.worker.terminate();
      } catch {
        // ignore
      }
      if (failedIndex !== null && results[failedIndex] === undefined) {
        queue.push(failedIndex);
      }
      const aliveSlots = slots.filter((s) => s.alive);
      if (aliveSlots.length === 0) {
        finish(true);
        return;
      }
      for (const s of aliveSlots) {
        if (s.busyIndex === null) dispatchNext(s);
      }
    };

    for (const worker of workers) {
      const slot: Slot = {
        worker,
        alive: true,
        busyIndex: null,
        busyTaskId: 0,
        onMessage: (event) => {
          if (settled || !slot.alive) return;
          const msg = event.data;
          if (!msg || msg.id !== slot.busyTaskId) return;
          if (!msg.ok) {
            handleSlotFailure(slot);
            return;
          }
          slot.busyIndex = null;
          if (results[msg.index] === undefined) {
            results[msg.index] = {
              width: msg.width,
              height: msg.height,
              data: new Uint8ClampedArray(msg.buffer),
            };
            done += 1;
            onProgress?.(done, total);
          }
          if (done >= total) {
            finish(false);
            return;
          }
          dispatchNext(slot);
        },
        onError: () => {
          handleSlotFailure(slot);
        },
      };
      worker.addEventListener("message", slot.onMessage);
      worker.addEventListener("error", slot.onError);
      slots.push(slot);
    }

    for (const slot of slots) {
      dispatchNext(slot);
    }
  });

  if (fallbackNeeded) {
    return runMainThreadRemaining(results, done);
  }
  return results as Pixels[];
}

/**
 * 为透明角色 / 道具 / 特效合成纯色垫底首帧像素（#00FF00 绿幕或 #000000 黑底），
 * 四周自动留出安全边距并将宽高对齐到偶数像素，避免外部图生视频工具裁边或把透明通道填成噪点。
 */
export function composePaddedFirstFramePixels(
  source: Pixels,
  bgMode: "green" | "black",
  marginRatio = 0.12,
): Pixels {
  const safeRatio = Math.max(0, Math.min(0.4, marginRatio));
  const padX = Math.max(16, Math.round(source.width * safeRatio));
  const padY = Math.max(16, Math.round(source.height * safeRatio));
  let outW = Math.max(2, source.width + padX * 2);
  let outH = Math.max(2, source.height + padY * 2);
  if (outW % 2 !== 0) outW += 1;
  if (outH % 2 !== 0) outH += 1;

  const offsetX = Math.floor((outW - source.width) / 2);
  const offsetY = Math.floor((outH - source.height) / 2);
  const bgR = 0;
  const bgG = bgMode === "green" ? 255 : 0;
  const bgB = 0;

  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = bgR;
    out[i + 1] = bgG;
    out[i + 2] = bgB;
    out[i + 3] = 255;
  }

  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      const si = (y * source.width + x) * 4;
      const sa = source.data[si + 3]! / 255;
      if (sa <= 0) continue;
      const di = ((y + offsetY) * outW + (x + offsetX)) * 4;
      const inv = 1 - sa;
      out[di] = Math.round(source.data[si]! * sa + bgR * inv);
      out[di + 1] = Math.round(source.data[si + 1]! * sa + bgG * inv);
      out[di + 2] = Math.round(source.data[si + 2]! * sa + bgB * inv);
      out[di + 3] = 255;
    }
  }

  return { width: outW, height: outH, data: out };
}

/** 黑底转透明：发光、粒子这类“叠加”素材，亮度就是不透明度，颜色按亮度还原（64 KB 查表比特等价）。 */
export function blackToAlpha(source: Pixels): Pixels {
  return { width: source.width, height: source.height, data: blackToAlphaCopy(source.data) };
}

export type Trimmed = { pixels: Pixels; x: number; y: number; sourceWidth: number; sourceHeight: number };

/** 裁掉四周全透明的部分，记下裁掉的位置（图集要用）。 */
export function trimTransparent(source: Pixels): Trimmed {
  const { width, height, data } = source;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3]! > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { pixels: { width: 1, height: 1, data: new Uint8ClampedArray(4) }, x: 0, y: 0, sourceWidth: width, sourceHeight: height };
  return { pixels: crop(source, minX, minY, maxX - minX + 1, maxY - minY + 1), x: minX, y: minY, sourceWidth: width, sourceHeight: height };
}

export function crop(source: Pixels, x: number, y: number, w: number, h: number): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    const from = ((y + row) * source.width + x) * 4;
    data.set(source.data.subarray(from, from + w * 4), row * w * 4);
  }
  return { width: w, height: h, data };
}

export type Compressed = { blob: Blob; type: string; before: number; after: number; kept: boolean };

/** 重新编码压缩。PNG 只能无损重编；要明显变小用 WebP 或 JPEG（JPEG 没有透明通道）。变大了就保留原图。 */
export async function compressImage(file: Blob, format: "webp" | "jpeg" | "png", quality: number): Promise<Compressed> {
  if (typeof createImageBitmap === "function" && typeof document !== "undefined") {
    const bitmap = await createImageBitmap(file);
    try {
      const width = Math.max(1, bitmap.width);
      const height = Math.max(1, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      if (format === "jpeg") {
        // JPEG 没有透明：直接铺白底后绘入位图，省去 getImageData -> 拷贝 -> putImageData 往返
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvasToBlob(canvas, `image/${format}`, quality / 100);
      return pick(file, blob);
    } finally {
      bitmap.close();
    }
  }
  const pixels = await loadPixels(file);
  const canvas = toCanvas(pixels);
  if (format === "jpeg") {
    // JPEG 没有透明：铺白底
    const flat = document.createElement("canvas");
    flat.width = canvas.width;
    flat.height = canvas.height;
    const ctx = flat.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(canvas, 0, 0);
    const blob = await canvasToBlob(flat, "image/jpeg", quality / 100);
    return pick(file, blob);
  }
  const blob = await canvasToBlob(canvas, `image/${format}`, quality / 100);
  return pick(file, blob);
}

function pick(original: Blob, blob: Blob): Compressed {
  const kept = blob.size >= original.size;
  return { blob: kept ? original : blob, type: kept ? original.type : blob.type, before: original.size, after: kept ? original.size : blob.size, kept };
}

export type Insets = { top: number; right: number; bottom: number; left: number };

/**
 * 九宫格识别：找中间一段“每一列都一样”的列（左右能拉伸的部分）和“每一行都一样”的行。
 * 行主序单遍 Uint32Array 视图扫描（L1 缓存友好，结果与逐列扫描 100% 一致）；中间没有能拉伸的部分时返回 null。
 */
export function detectNineSlice(source: Pixels, tolerance = 4): Insets | null {
  const { width, height, data } = source;
  if (width <= 0 || height <= 0 || tolerance < 0) return null;

  const total = width * height;
  const colSame = new Uint8Array(width);
  colSame.fill(1);
  colSame[0] = 0;
  const rowSame = new Uint8Array(height);
  rowSame.fill(1);
  rowSame[0] = 0;

  const canUseU32 = (data.byteOffset & 3) === 0 && data.byteLength >= total * 4;
  if (canUseU32) {
    const u32 = new Uint32Array(data.buffer, data.byteOffset, total);
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      const prevRowOff = rowOff - width;
      let rMatch = y > 0;
      for (let x = 0; x < width; x += 1) {
        const curPx = u32[rowOff + x]!;
        if (x > 0 && colSame[x]) {
          if (curPx !== u32[rowOff + x - 1]) {
            const p = (rowOff + x) * 4;
            const q = p - 4;
            if (
              Math.abs(data[p]! - data[q]!) > tolerance ||
              Math.abs(data[p + 1]! - data[q + 1]!) > tolerance ||
              Math.abs(data[p + 2]! - data[q + 2]!) > tolerance ||
              Math.abs(data[p + 3]! - data[q + 3]!) > tolerance
            ) {
              colSame[x] = 0;
            }
          }
        }
        if (rMatch) {
          if (curPx !== u32[prevRowOff + x]) {
            const p = (rowOff + x) * 4;
            const q = (prevRowOff + x) * 4;
            if (
              Math.abs(data[p]! - data[q]!) > tolerance ||
              Math.abs(data[p + 1]! - data[q + 1]!) > tolerance ||
              Math.abs(data[p + 2]! - data[q + 2]!) > tolerance ||
              Math.abs(data[p + 3]! - data[q + 3]!) > tolerance
            ) {
              rMatch = false;
            }
          }
        }
      }
      if (!rMatch) rowSame[y] = 0;
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      const prevRowOff = rowOff - width;
      let rMatch = y > 0;
      for (let x = 0; x < width; x += 1) {
        const p = (rowOff + x) * 4;
        if (x > 0 && colSame[x]) {
          const q = p - 4;
          if (
            Math.abs(data[p]! - data[q]!) > tolerance ||
            Math.abs(data[p + 1]! - data[q + 1]!) > tolerance ||
            Math.abs(data[p + 2]! - data[q + 2]!) > tolerance ||
            Math.abs(data[p + 3]! - data[q + 3]!) > tolerance
          ) {
            colSame[x] = 0;
          }
        }
        if (rMatch) {
          const q = (prevRowOff + x) * 4;
          if (
            Math.abs(data[p]! - data[q]!) > tolerance ||
            Math.abs(data[p + 1]! - data[q + 1]!) > tolerance ||
            Math.abs(data[p + 2]! - data[q + 2]!) > tolerance ||
            Math.abs(data[p + 3]! - data[q + 3]!) > tolerance
          ) {
            rMatch = false;
          }
        }
      }
      if (!rMatch) rowSame[y] = 0;
    }
  }

  const longest = (arr: Uint8Array, count: number) => {
    let bestStart = 0;
    let bestEnd = -1;
    let start = 0;
    for (let i = 1; i <= count; i += 1) {
      if (i < count && arr[i]) continue;
      if (i - 1 - start > bestEnd - bestStart) {
        bestStart = start;
        bestEnd = i - 1;
      }
      start = i;
    }
    return { start: bestStart, end: bestEnd };
  };
  const cols = longest(colSame, width);
  const rows = longest(rowSame, height);
  if (cols.end - cols.start < 2 && rows.end - rows.start < 2) return null;
  // 留一像素给拉伸区，四个角不要贴着拉伸区
  return {
    left: cols.end - cols.start >= 2 ? cols.start + 1 : 0,
    right: cols.end - cols.start >= 2 ? width - cols.end - 1 : 0,
    top: rows.end - rows.start >= 2 ? rows.start + 1 : 0,
    bottom: rows.end - rows.start >= 2 ? height - rows.end - 1 : 0,
  };
}

/** 九宫格边距写成图层名后缀：#20 / #20,30 / #上,右,下,左 */
export function insetsSuffix({ top, right, bottom, left }: Insets): string {
  if (top === right && right === bottom && bottom === left) return `#${top}`;
  if (top === bottom && left === right) return `#${top},${left}`;
  return `#${top},${right},${bottom},${left}`;
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

export function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}
