/**
 * 同源 Web Worker 并行抠图内核（CSP worker-src 'self' 兼容，零 DOM 依赖）。
 * 同时导出纯像素原地处理函数供 image.ts 主线程与 Worker 共享单一真实实现，保证 100% 比特等价（diffBytes === 0）。
 */

export type MattingWorkerMode = "black" | "solid";

export interface MattingWorkerRequest {
  id: number;
  index: number;
  width: number;
  height: number;
  mode: MattingWorkerMode;
  tolerance: number;
  despill?: boolean;
  buffer: ArrayBuffer;
}

export type MattingWorkerResponse =
  | {
      id: number;
      index: number;
      ok: true;
      width: number;
      height: number;
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      index: number;
      ok: false;
      error: string;
    };

let div255Lut: Uint8Array | null = null;

function getDiv255Lut(): Uint8Array {
  if (div255Lut) return div255Lut;
  const lut = new Uint8Array(65536);
  for (let a = 1; a < 256; a += 1) {
    const base = a << 8;
    for (let c = 0; c <= a; c += 1) {
      lut[base | c] = Math.round((c * 255) / a);
    }
    for (let c = a + 1; c < 256; c += 1) {
      lut[base | c] = 255;
    }
  }
  div255Lut = lut;
  return lut;
}

/** 64 KB 整数查表黑底转透明（新建缓冲，跳过纯黑零像素写入），与浮点公式 100% 比特一致。 */
export function blackToAlphaCopy(src: Uint8ClampedArray): Uint8ClampedArray {
  const lut = getDiv255Lut();
  const len = src.length;
  const out = new Uint8ClampedArray(len);
  for (let i = 0; i < len; i += 4) {
    const r = src[i]!;
    const g = src[i + 1]!;
    const b = src[i + 2]!;
    const a = r > g ? (r > b ? r : b) : (g > b ? g : b);
    if (a === 0) continue;
    const base = a << 8;
    out[i] = lut[base | r]!;
    out[i + 1] = lut[base | g]!;
    out[i + 2] = lut[base | b]!;
    out[i + 3] = ((a * src[i + 3]! + 128) * 257) >>> 16;
  }
  return out;
}

/** 64 KB 整数查表原地黑底转透明（专供 Worker 独占缓冲零额外拷贝处理）。 */
export function blackToAlphaInPlace(data: Uint8ClampedArray): void {
  const lut = getDiv255Lut();
  for (let i = 0, len = data.length; i < len; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const a = r > g ? (r > b ? r : b) : (g > b ? g : b);
    if (a === 0) {
      data[i + 3] = 0;
      continue;
    }
    const base = a << 8;
    data[i] = lut[base | r]!;
    data[i + 1] = lut[base | g]!;
    data[i + 2] = lut[base | b]!;
    data[i + 3] = ((a * data[i + 3]! + 128) * 257) >>> 16;
  }
}

/** 原地绿边抑制（despill），与 suppressGreenSpill 100% 比特一致。 */
export function suppressGreenSpillInPlace(data: Uint8ClampedArray, strength = 0.72): void {
  const k = Math.max(0, Math.min(1, strength));
  if (k === 0) return;
  for (let i = 0, len = data.length; i < len; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const ceiling = r > b ? r : b;
    if (g > ceiling) {
      data[i + 1] = Math.round(g - (g - ceiling) * k);
    }
  }
}

/**
 * 单遍融合原地纯色/绿幕抠图（预分配 Int32Array 栈 + 四角多数票 + L∞ 洪泛 + 边缘羽化 + 内部绿岛 + 绿边抑制）。
 * 通过 seen[p] = 3 隔离内部绿岛清理对前序软羽化邻接判定的影响，确保与三遍分离原算法 diffBytes === 0。
 */
export function removeBackgroundInPlace(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 32,
  chromaMode = true,
  despillOpt?: boolean,
): void {
  if (width <= 0 || height <= 0) return;

  const c0 = 0;
  const c1 = (width - 1) * 4;
  const c2 = (height - 1) * width * 4;
  const c3 = ((height - 1) * width + (width - 1)) * 4;
  const cr0 = data[c0]!, cg0 = data[c0 + 1]!, cb0 = data[c0 + 2]!;
  const cr1 = data[c1]!, cg1 = data[c1 + 1]!, cb1 = data[c1 + 2]!;
  const cr2 = data[c2]!, cg2 = data[c2 + 1]!, cb2 = data[c2 + 2]!;
  const cr3 = data[c3]!, cg3 = data[c3 + 1]!, cb3 = data[c3 + 2]!;
  const cr = [cr0, cr1, cr2, cr3];
  const cg = [cg0, cg1, cg2, cg3];
  const cb = [cb0, cb1, cb2, cb3];

  let bestIdx = 0;
  let bestScore = 0;
  for (let i = 0; i < 4; i += 1) {
    let score = 0;
    const r = cr[i]!;
    const g = cg[i]!;
    const b = cb[i]!;
    for (let j = 0; j < 4; j += 1) {
      if (Math.abs(cr[j]! - r) + Math.abs(cg[j]! - g) + Math.abs(cb[j]! - b) < 30) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  const bgR = cr[bestIdx]!;
  const bgG = cg[bestIdx]!;
  const bgB = cb[bestIdx]!;

  const total = width * height;
  const seen = new Uint8Array(total);
  const stack = new Int32Array(total);
  let sp = 0;

  const tryPush = (p: number) => {
    if (seen[p]) return;
    seen[p] = 1;
    const i = p * 4;
    if (data[i + 3] === 0) {
      stack[sp++] = p;
      return;
    }
    let dr = data[i]! - bgR; if (dr < 0) dr = -dr;
    let dg = data[i + 1]! - bgG; if (dg < 0) dg = -dg;
    let db = data[i + 2]! - bgB; if (db < 0) db = -db;
    const dist = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
    if (dist <= tolerance) stack[sp++] = p;
  };

  const lastRow = (height - 1) * width;
  for (let x = 0; x < width; x += 1) {
    tryPush(x);
    tryPush(lastRow + x);
  }
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    tryPush(row);
    tryPush(row + width - 1);
  }

  while (sp > 0) {
    const p = stack[--sp]!;
    data[p * 4 + 3] = 0;
    const x = p % width;
    const y = (p - x) / width;
    if (x + 1 < width) tryPush(p + 1);
    if (x > 0) tryPush(p - 1);
    if (y + 1 < height) tryPush(p + width);
    if (y > 0) tryPush(p - width);
  }

  const soft = tolerance * 2.5;
  const softSpan = soft - tolerance;
  const runChroma = chromaMode && width >= 2 && height >= 2;
  const isGreenScreen = runChroma && bgG > bgR + 25 && bgG > bgB + 25;
  const doDespill = runChroma && (despillOpt ?? isGreenScreen);
  const greenExcessMin = Math.max(32, 80 - tolerance);
  const innerTol = Math.max(18, tolerance * 1.1);
  const w4 = width * 4;

  for (let y = 0; y < height; y += 1) {
    const rowP = y * width;
    let i = rowP * 4;
    for (let x = 0; x < width; x += 1, i += 4) {
      const a = data[i + 3]!;
      if (a === 0) continue;

      const p = rowP + x;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const rbMax = r > b ? r : b;

      const touches =
        (x > 0 && data[i - 1] === 0 && seen[p - 1] !== 3) ||
        (x + 1 < width && data[i + 7] === 0) ||
        (y > 0 && data[i - w4 + 3] === 0 && seen[p - width] !== 3) ||
        (y + 1 < height && data[i + w4 + 3] === 0);

      const maybeGreenIsland = isGreenScreen && g - rbMax >= greenExcessMin;
      if (touches || maybeGreenIsland) {
        let dr = r - bgR; if (dr < 0) dr = -dr;
        let dg = g - bgG; if (dg < 0) dg = -dg;
        let db = b - bgB; if (db < 0) db = -db;
        const d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);

        if (touches && d < soft) {
          const ratio = (d - tolerance) / softSpan + 0.25;
          const nextA = Math.round(a * (ratio < 1 ? ratio : 1));
          if (nextA <= 0) {
            data[i + 3] = 0;
            continue;
          }
          data[i + 3] = nextA;
        }

        if (maybeGreenIsland && d <= innerTol) {
          data[i + 3] = 0;
          seen[p] = 3;
          continue;
        }
      }

      if (doDespill && g > rbMax) {
        data[i + 1] = Math.round(g - (g - rbMax) * 0.75);
      }
    }
  }
}

export function cleanPixelsInPlace(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mode: MattingWorkerMode,
  tolerance = 32,
  despill?: boolean,
): void {
  if (mode === "black") {
    blackToAlphaInPlace(data);
  } else {
    removeBackgroundInPlace(data, width, height, tolerance, true, despill);
  }
}

const isDedicatedWorker =
  typeof document === "undefined" &&
  typeof window === "undefined" &&
  typeof self !== "undefined" &&
  typeof self.addEventListener === "function" &&
  typeof self.postMessage === "function";

if (isDedicatedWorker) {
  self.addEventListener("message", (event: MessageEvent<MattingWorkerRequest>) => {
    const req = event.data;
    if (!req || typeof req.id !== "number") return;
    try {
      const data = new Uint8ClampedArray(req.buffer);
      cleanPixelsInPlace(data, req.width, req.height, req.mode, req.tolerance, req.despill);
      const response: MattingWorkerResponse = {
        id: req.id,
        index: req.index,
        ok: true,
        width: req.width,
        height: req.height,
        buffer: data.buffer,
      };
      self.postMessage(response, { transfer: [data.buffer] });
    } catch (err: unknown) {
      const response: MattingWorkerResponse = {
        id: req.id,
        index: req.index,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(response);
    }
  });
}
