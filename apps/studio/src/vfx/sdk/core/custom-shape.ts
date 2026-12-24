// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import type {
  CompiledLayer,
  CustomShapeCurve,
  IndexSurfaceLike,
  Point2D,
  VfxAssetRegistry,
  VfxTelemetry,
  VfxTextureAsset,
  VfxTimelineResult,
} from "../types";
import { clamp, fbm2, lerp } from "./math";
import { buildRibbon, rasterizeRibbon } from "./ribbon";

export const CURVE_COLORS = [
  "#5e9eff", "#f59e0b", "#34d399", "#f472b6", "#a78bfa",
  "#38bdf8", "#fb7185", "#a3e635", "#fbbf24", "#2dd4bf",
] as const;

export function stabilizePoint(prev: Point2D | null | undefined, raw: Point2D, alpha = 0.42): Point2D {
  if (!prev) return [raw[0], raw[1]];
  return [lerp(prev[0], raw[0], alpha), lerp(prev[1], raw[1], alpha)];
}

function roundPt(p: Point2D): Point2D {
  return [Number(clamp(p[0], 1, 127).toFixed(1)), Number(clamp(p[1], 1, 127).toFixed(1))];
}

function perpDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-6) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function trimHooks(pts: Point2D[]): Point2D[] {
  if (pts.length < 6) return pts.slice();
  let start = 0;
  let end = pts.length - 1;
  for (let k = 0; k < 2 && end - start >= 4; k++) {
    const a = pts[start]!;
    const b = pts[start + 1]!;
    const c = pts[start + 2]!;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l1 < 5.5 && l2 > 0.5) {
      const dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / Math.max(1e-4, l1 * l2);
      if (dot < -0.25) start++;
      else break;
    } else break;
  }
  for (let k = 0; k < 2 && end - start >= 4; k++) {
    const a = pts[end - 2]!;
    const b = pts[end - 1]!;
    const c = pts[end]!;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l2 < 5.5 && l1 > 0.5) {
      const dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / Math.max(1e-4, l1 * l2);
      if (dot < -0.25) end--;
      else break;
    } else break;
  }
  return pts.slice(start, end + 1);
}

function taubinSmooth(pts: Point2D[], passes = 3, lambda = 0.5, mu = -0.53): Point2D[] {
  if (pts.length <= 2) return pts.slice();
  let cur: Point2D[] = pts.map(p => [p[0], p[1]]);
  const step = (arr: Point2D[], factor: number): Point2D[] => {
    const next: Point2D[] = arr.map(p => [p[0], p[1]]);
    for (let i = 1; i < arr.length - 1; i++) {
      const avgX = (arr[i - 1]![0] + arr[i + 1]![0]) * 0.5;
      const avgY = (arr[i - 1]![1] + arr[i + 1]![1]) * 0.5;
      next[i]![0] = arr[i]![0] + (avgX - arr[i]![0]) * factor;
      next[i]![1] = arr[i]![1] + (avgY - arr[i]![1]) * factor;
    }
    return next;
  };
  for (let p = 0; p < passes; p++) {
    cur = step(cur, lambda);
    cur = step(cur, mu);
  }
  return cur;
}

function resampleUniform(pts: Point2D[], targetCount: number): Point2D[] {
  if (pts.length <= 2) return pts.slice();
  const arc = buildPolylineArc(pts);
  const n = Math.max(2, targetCount);
  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const p = arc.at(i / (n - 1));
    out.push([p.x, p.y]);
  }
  return out;
}

export function fitCubicBezier(pts: Point2D[]): { points: Point2D[]; maxError: number } {
  const n = pts.length;
  const p0 = pts[0]!;
  const p3 = pts[n - 1]!;
  const chord = Math.max(1e-4, Math.hypot(p3[0] - p0[0], p3[1] - p0[1]));
  if (n <= 2) {
    return {
      points: [
        p0,
        [lerp(p0[0], p3[0], 1 / 3), lerp(p0[1], p3[1], 1 / 3)],
        [lerp(p0[0], p3[0], 2 / 3), lerp(p0[1], p3[1], 2 / 3)],
        p3,
      ],
      maxError: 0,
    };
  }

  const u = new Float64Array(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    acc += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
    u[i] = acc;
  }
  const total = Math.max(1e-4, acc);
  for (let i = 0; i < n; i++) u[i] = u[i]! / total;

  const kEnd = Math.min(n - 1, Math.max(1, Math.floor(n * 0.2)));
  let t1x = pts[kEnd]![0] - p0[0];
  let t1y = pts[kEnd]![1] - p0[1];
  const l1 = Math.max(1e-4, Math.hypot(t1x, t1y));
  t1x /= l1;
  t1y /= l1;

  const kStart = Math.max(0, n - 1 - kEnd);
  let t2x = pts[kStart]![0] - p3[0];
  let t2y = pts[kStart]![1] - p3[1];
  const l2 = Math.max(1e-4, Math.hypot(t2x, t2y));
  t2x /= l2;
  t2y /= l2;

  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  for (let i = 0; i < n; i++) {
    const t = u[i]!;
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * mt * mt * t;
    const b2 = 3 * mt * t * t;
    const b3 = t * t * t;
    const a1x = t1x * b1;
    const a1y = t1y * b1;
    const a2x = t2x * b2;
    const a2y = t2y * b2;
    c00 += a1x * a1x + a1y * a1y;
    c01 += a1x * a2x + a1y * a2y;
    c11 += a2x * a2x + a2y * a2y;

    const bx = p0[0] * (b0 + b1) + p3[0] * (b2 + b3);
    const by = p0[1] * (b0 + b1) + p3[1] * (b2 + b3);
    const rx = pts[i]![0] - bx;
    const ry = pts[i]![1] - by;
    x0 += a1x * rx + a1y * ry;
    x1 += a2x * rx + a2y * ry;
  }

  const det = c00 * c11 - c01 * c01;
  let alpha1 = chord / 3;
  let alpha2 = chord / 3;
  if (Math.abs(det) > 1e-6) {
    alpha1 = (c11 * x0 - c01 * x1) / det;
    alpha2 = (c00 * x1 - c01 * x0) / det;
  }
  const minA = chord * 0.08;
  const maxA = total * 0.85;
  if (!Number.isFinite(alpha1) || alpha1 < minA || alpha1 > maxA) alpha1 = clamp(chord / 3, 2, maxA);
  if (!Number.isFinite(alpha2) || alpha2 < minA || alpha2 > maxA) alpha2 = clamp(chord / 3, 2, maxA);

  const p1: Point2D = [p0[0] + t1x * alpha1, p0[1] + t1y * alpha1];
  const p2: Point2D = [p3[0] + t2x * alpha2, p3[1] + t2y * alpha2];

  let maxError = 0;
  for (let i = 0; i < n; i++) {
    const t = u[i]!;
    const mt = 1 - t;
    const ex = mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0];
    const ey = mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1];
    const err = Math.hypot(pts[i]![0] - ex, pts[i]![1] - ey);
    if (err > maxError) maxError = err;
  }
  return { points: [p0, p1, p2, p3], maxError };
}

export function sampleCatmullRom(anchors: Point2D[], segsPerSpan = 6): Point2D[] {
  if (!Array.isArray(anchors) || anchors.length < 2) return anchors || [];
  if (anchors.length === 2) return [anchors[0]!, anchors[1]!];
  const n = anchors.length;
  const out: Point2D[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = anchors[Math.max(0, i - 1)]!;
    const p1 = anchors[i]!;
    const p2 = anchors[i + 1]!;
    const p3 = anchors[Math.min(n - 1, i + 2)]!;
    for (let s = 0; s < segsPerSpan; s++) {
      const t = s / segsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push([clamp(x, 1, 127), clamp(y, 1, 127)]);
    }
  }
  out.push(anchors[n - 1]!);
  return out;
}

export function sampleEllipsePoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotation = 0,
  steps = 48,
): Point2D[] {
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const out: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const lx = Math.cos(a) * rx;
    const ly = Math.sin(a) * ry;
    out.push([cx + lx * cosR - ly * sinR, cy + lx * sinR + ly * cosR]);
  }
  return out;
}

export interface CorrectedStrokeResult extends CustomShapeCurve {
  mode: "freehand";
  points: Point2D[];
  rawPoints: Point2D[];
  fittedKind: string;
}

export function correctFreehandStroke(
  rawPts: Point2D[],
  { level = "standard" }: { level?: "off" | "light" | "standard" | "strong" | string } = {},
): CorrectedStrokeResult {
  if (!Array.isArray(rawPts) || rawPts.length < 2) {
    return { mode: "freehand", points: rawPts || [], rawPoints: rawPts || [], fittedKind: "raw" };
  }
  const cleanRaw = rawPts.map(roundPt);
  if (level === "off") {
    const pts = simplifyAndSmoothStroke(cleanRaw, 3.5);
    return { mode: "freehand", points: pts, rawPoints: cleanRaw, fittedKind: "raw" };
  }

  const trimmed = trimHooks(cleanRaw);
  const arc = buildPolylineArc(trimmed);
  const len = arc.length;
  const p0 = trimmed[0]!;
  const pEnd = trimmed[trimmed.length - 1]!;
  const chord = Math.hypot(pEnd[0] - p0[0], pEnd[1] - p0[1]);

  if (len < 4 || trimmed.length <= 2) {
    return { mode: "freehand", points: [roundPt(p0), roundPt(pEnd)], rawPoints: cleanRaw, fittedKind: "raw" };
  }

  if (level === "standard" || level === "strong") {
    let maxPerp = 0;
    for (let i = 1; i < trimmed.length - 1; i++) {
      const d = perpDist(trimmed[i]!, p0, pEnd);
      if (d > maxPerp) maxPerp = d;
    }
    const lineThresh = level === "strong" ? Math.max(4.0, len * 0.065) : Math.max(2.6, len * 0.042);
    if (maxPerp <= lineThresh && chord >= 8) {
      const mid: Point2D = [lerp(p0[0], pEnd[0], 0.5), lerp(p0[1], pEnd[1], 0.5)];
      return {
        mode: "freehand",
        points: [roundPt(p0), roundPt(mid), roundPt(pEnd)],
        rawPoints: cleanRaw,
        fittedKind: "line",
      };
    }
  }

  const denseCount = clamp(Math.round(len / 2.2), 8, 64);
  const uniform = resampleUniform(trimmed, denseCount);
  const smoothPasses = level === "light" ? 3 : level === "strong" ? 7 : 5;
  const smoothed = taubinSmooth(uniform, smoothPasses);

  const anchorStep = level === "light" ? 9 : level === "strong" ? 16 : 12;
  const targetAnchors = clamp(Math.round(len / anchorStep) + 1, 4, 14);
  const anchors = resampleUniform(smoothed, targetAnchors);
  const finalAnchors = taubinSmooth(anchors, 2).map(roundPt);

  return { mode: "freehand", points: finalAnchors, rawPoints: cleanRaw, fittedKind: "smooth" };
}

export function smoothExistingCurve(curve: CustomShapeCurve): CustomShapeCurve {
  if (!curve?.points || curve.points.length < 3) return curve;
  if (curve.mode === "bezier" && curve.points.length === 4) {
    const [p0, p1, p2, p3] = curve.points as [Point2D, Point2D, Point2D, Point2D];
    const ideal1: Point2D = [lerp(p0[0], p3[0], 1 / 3), lerp(p0[1], p3[1], 1 / 3)];
    const ideal2: Point2D = [lerp(p0[0], p3[0], 2 / 3), lerp(p0[1], p3[1], 2 / 3)];
    return {
      ...curve,
      points: [
        roundPt(p0),
        roundPt([lerp(p1[0], ideal1[0], 0.18), lerp(p1[1], ideal1[1], 0.18)]),
        roundPt([lerp(p2[0], ideal2[0], 0.18), lerp(p2[1], ideal2[1], 0.18)]),
        roundPt(p3),
      ],
    };
  }
  const smoothed = taubinSmooth(curve.points, 3).map(roundPt);
  return { ...curve, points: smoothed };
}

export function fitCurveToBezier(curve: CustomShapeCurve): CustomShapeCurve {
  if (!curve?.points || curve.points.length < 2) return curve;
  if (curve.mode === "bezier" && curve.points.length === 4) return curve;
  const fit = fitCubicBezier(curve.points);
  return { ...curve, mode: "bezier", points: fit.points.map(roundPt), fittedKind: "bezier" };
}

export function summarizeCurveGeometry(curve: CustomShapeCurve, frameCount = 24, fps = 24) {
  const fStart = curve?.frameStart ?? 0;
  const fEnd = Math.max(fStart + 1, curve?.frameEnd ?? Math.min(frameCount - 1, fStart + 10));
  const peakF = clamp(curve?.peakFrame ?? Math.round((fStart + fEnd) * 0.5), fStart, fEnd);
  const dur = Math.max(0.1, frameCount / Math.max(1, fps));
  const tStart = Number(((fStart / Math.max(1, frameCount)) * dur).toFixed(3));
  const tEnd = Number((((fEnd + 1) / Math.max(1, frameCount)) * dur).toFixed(3));
  const tPeak = Number((((peakF + 0.5) / Math.max(1, frameCount)) * dur).toFixed(3));

  if (curve?.mode === "ellipse") {
    const cx = Number(clamp(curve.cx ?? 64, 1, 127).toFixed(1));
    const cy = Number(clamp(curve.cy ?? 64, 1, 127).toFixed(1));
    const rx = Number(clamp(curve.rx ?? 24, 2, 62).toFixed(1));
    const ry = Number(clamp(curve.ry ?? 14, 2, 62).toFixed(1));
    const rotRad = Number(curve.rotation || 0);
    const rotationDeg = Math.round((rotRad * 180) / Math.PI);
    const isCircle = Math.abs(rx - ry) <= Math.max(1.5, Math.max(rx, ry) * 0.08);
    return {
      index: curve.index || 1,
      kind: "region" as const,
      mode: "ellipse" as const,
      cx,
      cy,
      rx,
      ry,
      rotationDeg,
      isCircle,
      frameStart: fStart,
      frameEnd: fEnd,
      peakFrame: peakF,
      tStart,
      tEnd,
      tPeak,
      note: String(curve.note || "").trim(),
    };
  }

  const pts = curve?.points || [];
  let startPt: Point2D = [64, 64];
  let endPt: Point2D = [64, 64];
  let lengthPx = 0;
  let keyPoints: Point2D[] = [];
  if (pts.length >= 2) {
    startPt = roundPt(pts[0]!);
    endPt = roundPt(pts[pts.length - 1]!);
    if (curve.mode === "bezier" && pts.length === 4) {
      const [p0, p1, p2, p3] = pts as [Point2D, Point2D, Point2D, Point2D];
      let prev = p0;
      for (let i = 1; i <= 20; i++) {
        const t = i / 20;
        const mt = 1 - t;
        const x = mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0];
        const y = mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1];
        lengthPx += Math.hypot(x - prev[0], y - prev[1]);
        prev = [x, y];
      }
      keyPoints = pts.map(roundPt);
    } else {
      const smoothPts = sampleCatmullRom(pts, 5);
      const arc = buildPolylineArc(smoothPts);
      lengthPx = arc.length;
      const sampleN = Math.min(10, Math.max(4, pts.length));
      keyPoints = resampleUniform(smoothPts, sampleN).map(roundPt);
    }
  }
  const dx = endPt[0] - startPt[0];
  const dy = endPt[1] - startPt[1];
  const dl = Math.max(1e-4, Math.hypot(dx, dy));
  return {
    index: curve.index || 1,
    kind: "trajectory" as const,
    mode: curve.mode || "freehand",
    points: keyPoints,
    frameStart: fStart,
    frameEnd: fEnd,
    peakFrame: peakF,
    tStart,
    tEnd,
    tPeak,
    startPt,
    endPt,
    lengthPx: Number(lengthPx.toFixed(1)),
    dir: [Number((dx / dl).toFixed(2)), Number((dy / dl).toFixed(2))] as Point2D,
    angleDeg: Math.round((Math.atan2(dy, dx) * 180) / Math.PI),
    note: String(curve.note || "").trim(),
  };
}

export function simplifyAndSmoothStroke(rawPts: Point2D[], minStep = 3.2): Point2D[] {
  if (!Array.isArray(rawPts) || rawPts.length < 2) return rawPts || [];
  const resampled: Point2D[] = [rawPts[0]!];
  let last = rawPts[0]!;
  for (let i = 1; i < rawPts.length; i++) {
    const p = rawPts[i]!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minStep || i === rawPts.length - 1) {
      resampled.push(p);
      last = p;
    }
  }
  if (resampled.length <= 2) {
    return resampled.map(p => [Number(p[0].toFixed(1)), Number(p[1].toFixed(1))]);
  }
  const out: Point2D[] = [resampled[0]!];
  for (let i = 0; i < resampled.length - 1; i++) {
    const a = resampled[i]!;
    const b = resampled[i + 1]!;
    out.push([lerp(a[0], b[0], 0.25), lerp(a[1], b[1], 0.25)]);
    out.push([lerp(a[0], b[0], 0.75), lerp(a[1], b[1], 0.75)]);
  }
  out.push(resampled[resampled.length - 1]!);
  const maxPts = 40;
  let finalPts = out;
  if (out.length > maxPts) {
    finalPts = [];
    for (let k = 0; k < maxPts; k++) {
      const idx = Math.round((k / (maxPts - 1)) * (out.length - 1));
      finalPts.push(out[idx]!);
    }
  }
  return finalPts.map(p => [Number(p[0].toFixed(1)), Number(p[1].toFixed(1))]);
}

function buildPolylineArc(points: Point2D[]) {
  const n = points.length;
  const dists = new Float32Array(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    acc += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
    dists[i] = acc;
  }
  const total = Math.max(1e-4, acc);
  const at = (s: number) => {
    const target = clamp(s, 0, 1) * total;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (dists[mid]! <= target) lo = mid;
      else hi = mid;
    }
    const segLen = Math.max(1e-4, dists[lo + 1]! - dists[lo]!);
    const f = clamp((target - dists[lo]!) / segLen, 0, 1);
    const a = points[lo]!;
    const b = points[lo + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.max(1e-4, Math.hypot(dx, dy));
    return { x: lerp(a[0], b[0], f), y: lerp(a[1], b[1], f), tx: dx / l, ty: dy / l };
  };
  return { length: total, at };
}

function sampleTexture(
  tex: VfxTextureAsset | null,
  k: number,
  v01: number,
  tl: VfxTimelineResult,
  seed: number,
  frame: number,
  cross: number,
  vNorm: number,
): number {
  if (!tex || typeof tex.sample !== "function") return 0;
  if (tex.sample.length >= 2) {
    return tex.sample(k, v01, {
      life: tl.life ?? 0.5,
      frame,
      seed,
      u: k,
      v: v01,
      dist: Math.abs(vNorm),
    });
  }
  return tex.sample({
    s: k,
    v: v01,
    rel: k,
    cross,
    life: tl.life ?? 0.5,
    erode: tl.erode ?? 0,
    reveal: tl.reveal ?? 1,
    seed,
    frame,
    u: k,
    dist: Math.abs(vNorm),
  });
}

function rasterizeFreehandCurve(
  surf: IndexSurfaceLike,
  curve: CustomShapeCurve,
  tex: VfxTextureAsset | null,
  tl: VfxTimelineResult,
  seed: number,
  frame: number,
): VfxTelemetry | null {
  const rawPts = curve.points;
  if (!rawPts || rawPts.length < 2) return null;
  const pts = rawPts.length >= 3 ? sampleCatmullRom(rawPts, 5) : rawPts;
  const arc = buildPolylineArc(pts);
  const head = clamp(tl.head ?? 1, 0, 1);
  const tail = clamp(tl.tail ?? 0, 0, head);
  if (head - tail < 0.01) return null;

  const peakW = clamp(curve.widthPeak ?? 12, 2, 28);
  const samples = Math.max(16, Math.ceil((head - tail) * arc.length * 1.4));

  for (let i = 0; i <= samples; i++) {
    const k = i / samples;
    const s = lerp(tail, head, k);
    const { x, y, tx, ty } = arc.at(s);
    const nx = -ty;
    const ny = tx;
    const widthProfile = Math.sin(clamp(s, 0, 1) * Math.PI) * 0.85 + 0.15;
    const halfW = Math.max(1, peakW * 0.5 * widthProfile * (0.35 + 0.65 * k));
    const wSteps = Math.max(1, Math.ceil(halfW * 1.5));

    for (let j = -wSteps; j <= wSteps; j++) {
      const vNorm = j / Math.max(1, wSteps);
      const v01 = (vNorm + 1) * 0.5;
      const px = x + nx * halfW * vNorm;
      const py = y + ny * halfW * vNorm;
      let lv = 0;
      if (tex && typeof tex.sample === "function") {
        const val = sampleTexture(tex, k, v01, tl, seed, frame, halfW * 2, vNorm);
        if (val > 0) lv = Math.round(clamp(val * (1 - (tl.erode || 0) * 0.7), 1, 6));
      } else {
        const core = 1 - Math.abs(vNorm);
        const n = fbm2(k * 6 - frame * 0.3, vNorm * 2.5, seed, 2);
        const d = core * (0.5 + 0.5 * k) - (tl.erode || 0) * n * 0.7;
        if (d > 0.14) lv = Math.round(clamp(1 + d * 5.2, 1, 6));
      }
      if (lv > 0) surf.put(px, py, lv, tx, ty, k, 0);
    }
  }

  const hp = arc.at(head);
  surf.addLight(hp.x, hp.y, peakW * 1.2, 0.45 * (1 - (tl.erode || 0)));
  surf.addDarkRim(2);
  return {
    headX: hp.x,
    headY: hp.y,
    dirX: hp.tx,
    dirY: hp.ty,
    speed: clamp(arc.length / 80, 0.3, 1),
    area: clamp(peakW / 20, 0.2, 1),
  };
}

function rasterizeEllipseRegion(
  surf: IndexSurfaceLike,
  curve: CustomShapeCurve,
  tex: VfxTextureAsset | null,
  tl: VfxTimelineResult,
  seed: number,
  frame: number,
): VfxTelemetry {
  const cx = curve.cx ?? 64;
  const cy = curve.cy ?? 64;
  const rx = Math.max(2, curve.rx ?? 24);
  const ry = Math.max(2, curve.ry ?? 14);
  const rot = Number(curve.rotation || 0);
  const life = clamp(tl.life ?? 0.5, 0, 1);
  const scale = 0.72 + 0.34 * Math.sin(life * Math.PI * 0.85);
  const pts = sampleEllipsePoints(cx, cy, rx * scale, ry * scale, rot, 56);
  const arc = buildPolylineArc(pts);
  const peakW = clamp((curve.widthPeak ?? 10) * 0.65, 2, 18);
  const samples = Math.max(28, Math.ceil(arc.length * 1.4));
  const erode = tl.erode || 0;

  for (let i = 0; i <= samples; i++) {
    const k = i / samples;
    const { x, y, tx, ty } = arc.at(k);
    const nx = -ty;
    const ny = tx;
    const halfW = Math.max(1, peakW * 0.5 * (1 - erode * 0.45));
    const wSteps = Math.max(1, Math.ceil(halfW * 1.4));
    for (let j = -wSteps; j <= wSteps; j++) {
      const vNorm = j / Math.max(1, wSteps);
      const v01 = (vNorm + 1) * 0.5;
      const px = x + nx * halfW * vNorm;
      const py = y + ny * halfW * vNorm;
      let lv = 0;
      if (tex && typeof tex.sample === "function") {
        const val = sampleTexture(tex, k, v01, tl, seed, frame, halfW * 2, vNorm);
        if (val > 0) lv = Math.round(clamp(val * (1 - erode * 0.65), 1, 6));
      } else {
        const core = 1 - Math.abs(vNorm);
        const n = fbm2(k * 8 - frame * 0.25, vNorm * 2.2, seed, 2);
        const d = core - erode * n * 0.7;
        if (d > 0.14) lv = Math.round(clamp(1 + d * 5.2, 1, 6));
      }
      if (lv > 0) surf.put(px, py, lv, tx, ty, k, 0);
    }
  }
  surf.addLight(cx, cy, Math.max(rx, ry) * 0.9, 0.35 * (1 - erode));
  surf.addDarkRim(2);
  return {
    headX: cx,
    headY: cy,
    dirX: Math.cos(rot),
    dirY: Math.sin(rot),
    speed: 0.5,
    area: clamp((rx + ry) / 60, 0.2, 1),
  };
}

export function renderCustomShapeFrame(
  surf: IndexSurfaceLike,
  layer: Partial<CompiledLayer> & Record<string, unknown>,
  registry: VfxAssetRegistry,
  frame: number,
): VfxTelemetry | null {
  const curves = (layer.curves || layer.customShape?.curves || []) as CustomShapeCurve[];
  if (!curves.length) return null;

  let hitAny = false;
  let lastTele: VfxTelemetry | null = null;
  let maxImpact = 0;

  for (let idx = 0; idx < curves.length; idx++) {
    const c = curves[idx]!;
    const fStart = c.frameStart ?? 0;
    const fEnd = Math.max(fStart + 1, c.frameEnd ?? 12);
    if (frame < fStart || frame > fEnd) continue;

    const span = Math.max(1, fEnd - fStart + 1);
    const life = (frame - fStart + 0.55) / span;
    const peakF = clamp(c.peakFrame ?? Math.round((fStart + fEnd) * 0.5), fStart, fEnd);
    const revealFrac = clamp((peakF - fStart + 0.55) / span, 0.1, 0.92);
    const tex = registry.get("texture", c.brushId || "crescent_blade") || registry.get("texture", "crescent_blade")!;
    const tl = tex.timeline(life, revealFrac);
    const seed = (layer.seed || 501) + idx * 43;

    let t: VfxTelemetry | null = null;
    if (c.mode === "ellipse") {
      t = rasterizeEllipseRegion(surf, c, tex, { ...tl, life }, seed, frame);
    } else if (c.mode === "bezier" && c.points?.length === 4) {
      const geom = {
        mode: "center" as const,
        center: c.points,
        width: { start: 0.1, peak: c.widthPeak ?? 13, end: 0.12, peakAt: 0.55 },
        bias: 0.28,
        flip: true,
      };
      const rb = buildRibbon(geom);
      t = rasterizeRibbon(surf, rb, tex, tl, { seed, zSplit: { enabled: false } });
    } else {
      t = rasterizeFreehandCurve(surf, c, tex, { ...tl, life }, seed, frame);
    }

    if (t) {
      hitAny = true;
      lastTele = t;
      const imp = frame === peakF ? 1 : frame === peakF + 1 ? 0.6 : 0;
      if (imp > maxImpact) maxImpact = imp;
    }
  }

  if (!hitAny || !lastTele) return null;
  return { ...lastTele, impact: maxImpact };
}
