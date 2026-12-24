import type { Rect } from "../model";

export type SnapGuide = { axis: "x" | "y"; pos: number };

export type SnapTargets = {
  xs: readonly number[];
  ys: readonly number[];
};

export type PreparedSnapTargets = {
  xs: Float64Array;
  ys: Float64Array;
};

export type SnapResult = {
  dx: number;
  dy: number;
  guides: SnapGuide[];
};

/** 坐标量化（与 tree.ts 的 moveSubtree 保持逐像素等价）。 */
export function quantizeCoord(value: number, snapPixel: boolean): number {
  return snapPixel ? Math.round(value) : Math.round(value * 10) / 10;
}

/**
 * 计算扁平兄弟 DOM 在 GPU translate3d 合成态拖动时的逐节点位移量，
 * 确保 `orig.x + tx === quantizeCoord(orig.x + dx, snapPixel)` 与松手 `moveSubtree` 零跳变一致。
 */
export function computeQuantizedTransform(
  orig: Rect,
  dx: number,
  dy: number,
  snapPixel: boolean,
): { tx: number; ty: number } {
  return {
    tx: quantizeCoord(orig.x + dx, snapPixel) - orig.x,
    ty: quantizeCoord(orig.y + dy, snapPixel) - orig.y,
  };
}

function sortAndDedupe(values: readonly number[]): Float64Array {
  const n = values.length;
  if (n === 0) return new Float64Array(0);
  const buf = new Float64Array(n);
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    const v = values[i]!;
    if (Number.isFinite(v)) {
      buf[count++] = v === 0 ? 0 : v;
    }
  }
  if (count === 0) return new Float64Array(0);
  const view = count === n ? buf : buf.subarray(0, count);
  view.sort();
  let uniqueCount = 1;
  for (let i = 1; i < count; i += 1) {
    const v = view[i]!;
    if (v !== view[uniqueCount - 1]) {
      view[uniqueCount++] = v;
    }
  }
  return uniqueCount === n ? buf : buf.slice(0, uniqueCount);
}

/** pointerdown 时一次性排序并去重吸附线，后续拖动帧内仅做 O(log N) 二分查找。 */
export function prepareSnapTargets(targets: SnapTargets): PreparedSnapTargets {
  return {
    xs: sortAndDedupe(targets.xs),
    ys: sortAndDedupe(targets.ys),
  };
}

function lowerBound(lines: Float64Array, target: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function pickAxisSorted(
  e0: number,
  e1: number,
  e2: number,
  lines: Float64Array,
  threshold: number,
): { diff: number; line: number } | undefined {
  const len = lines.length;
  if (len === 0) return undefined;

  let found = false;
  let bestDiff = 0;
  let bestLine = 0;
  let bestAbs = Infinity;

  // 严格按左/中/右（上/中/下）顺序检查，保持与线性 snap 完全一致的跨边平局优先级
  for (let i = 0; i < 3; i += 1) {
    const edge = i === 0 ? e0 : i === 1 ? e1 : e2;
    const idx = lowerBound(lines, edge);
    if (idx > 0) {
      const line = lines[idx - 1]!;
      const diff = line - edge;
      const abs = Math.abs(diff);
      if (abs <= threshold && (!found || abs < bestAbs)) {
        found = true;
        bestAbs = abs;
        bestDiff = diff;
        bestLine = line;
      }
    }
    if (idx < len) {
      const line = lines[idx]!;
      const diff = line - edge;
      const abs = Math.abs(diff);
      if (abs <= threshold && (!found || abs < bestAbs)) {
        found = true;
        bestAbs = abs;
        bestDiff = diff;
        bestLine = line;
      }
    }
  }

  return found ? { diff: bestDiff, line: bestLine } : undefined;
}

/**
 * 移动时吸附（O(log N) 二分版）：
 * 拖动对象的左/中/右（上/中/下）贴近预排序目标线就对齐过去，返回调整后的位移和要画的参考线。
 */
export function snapSorted(
  frame: Rect,
  dx: number,
  dy: number,
  prepared: PreparedSnapTargets,
  threshold: number,
): SnapResult {
  const x = frame.x + dx;
  const y = frame.y + dy;
  const bestX = pickAxisSorted(x, x + frame.width / 2, x + frame.width, prepared.xs, threshold);
  const bestY = pickAxisSorted(y, y + frame.height / 2, y + frame.height, prepared.ys, threshold);
  const guides: SnapGuide[] = [];
  if (bestX) guides.push({ axis: "x", pos: bestX.line });
  if (bestY) guides.push({ axis: "y", pos: bestY.line });
  return {
    dx: dx + (bestX?.diff ?? 0),
    dy: dy + (bestY?.diff ?? 0),
    guides,
  };
}
