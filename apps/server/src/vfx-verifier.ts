import { Worker } from "node:worker_threads";
import { transpileValidatedVfxModule } from "./vfx-safety.ts";

export type ServerVfxVerifyInput = {
  code: string;
  kind: "body" | "texture" | "trait" | "element";
  customAudio?: boolean;
  timeoutMs?: number;
  queueTimeoutMs?: number;
};

export type ServerVfxVerifyMeta = {
  id: string;
  type: string;
  name: string;
  description: string;
  archetype?: string;
  durationSec?: number;
  stage?: string;
  audioKit?: string;
  audio?: unknown;
  params?: unknown;
  hasCustomAudio: boolean;
  audioPeak: number;
  maxPixels: number;
};

export type ServerVfxVerifyResult = {
  ok: boolean;
  meta?: ServerVfxVerifyMeta;
  error?: string;
  busy?: boolean;
};

/** 限制同时存活的 V8 沙盒 Worker 线程数与等待队列上限，防止并发 `{ ok: false }` 耗尽宿主机内存。 */
export const MAX_CONCURRENT_VERIFIERS = 3;
export const MAX_QUEUED_VERIFIERS = 16;

type VerifierWaiter = { grant: () => boolean };
let activeVerifiers = 0;
let peakActiveVerifiers = 0;
const waitingVerifiers: VerifierWaiter[] = [];

export function getVerifierPoolStats(): { active: number; queued: number; peakActive: number } {
  return {
    active: activeVerifiers,
    queued: waitingVerifiers.length,
    peakActive: peakActiveVerifiers,
  };
}

export function resetVerifierPeakForTest(): void {
  peakActiveVerifiers = activeVerifiers;
}

function acquireVerifierSlot(queueTimeoutMs: number): Promise<boolean> {
  if (activeVerifiers < MAX_CONCURRENT_VERIFIERS) {
    activeVerifiers++;
    if (activeVerifiers > peakActiveVerifiers) peakActiveVerifiers = activeVerifiers;
    return Promise.resolve(true);
  }
  if (waitingVerifiers.length >= MAX_QUEUED_VERIFIERS) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let done = false;
    const waiter: VerifierWaiter = {
      grant: () => {
        if (done) return false;
        done = true;
        clearTimeout(qTimer);
        resolve(true);
        return true;
      },
    };
    const qTimer = setTimeout(() => {
      if (done) return;
      done = true;
      const idx = waitingVerifiers.indexOf(waiter);
      if (idx >= 0) waitingVerifiers.splice(idx, 1);
      resolve(false);
    }, queueTimeoutMs);
    qTimer.unref();
    waitingVerifiers.push(waiter);
  });
}

function releaseVerifierSlot(): void {
  while (waitingVerifiers.length > 0) {
    const next = waitingVerifiers.shift()!;
    if (next.grant()) return;
  }
  if (activeVerifiers > 0) {
    activeVerifiers--;
  }
}

const WORKER_SCRIPT = String.raw`
"use strict";
const vm = require("node:vm");
const { parentPort, workerData } = require("node:worker_threads");

const HARNESS_CODE = ${JSON.stringify(String.raw`
(function() {
  "use strict";
  const __jsonStringify = JSON.stringify;
  const __math = (() => {
    const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
    const lerp = (a, b, t) => a + (b - a) * t;
    const smoothstep = (a, b, x) => {
      const t = x !== undefined ? clamp((x - a) / (b - a || 1e-6)) : clamp(a);
      return t * t * (3 - 2 * t);
    };
    const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
    const easeInOutCubic = (t) => {
      t = clamp(t);
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    };
    function mulberry32(seed) {
      let a = seed >>> 0;
      return function () {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    function hash2(ix, iy, seed = 0) {
      let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 982451653)) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      h ^= h >>> 16;
      return (h >>> 0) / 4294967296;
    }
    function noise2(x, y, seed = 0) {
      const ix = Math.floor(x), iy = Math.floor(y);
      const fx = x - ix, fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
      const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
      const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
      return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
    }
    function fbm2(x, y, seed = 0, octaves = 4) {
      let sum = 0, amp = 0.5, freq = 1, norm = 0;
      for (let o = 0; o < octaves; o++) {
        sum += amp * noise2(x * freq, y * freq, seed + o * 17);
        norm += amp;
        amp *= 0.5;
        freq *= 2.03;
      }
      return sum / norm;
    }
    const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
    function hexToRgb(hex) {
      const h = String(hex).replace("#", "");
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    function rgbToHex(rgb) {
      return "#" + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
    }
    function hslToHex(h, s, l) {
      h = ((h % 360) + 360) % 360; s = clamp(s / 100); l = clamp(l / 100);
      const c = (1 - Math.abs(2 * l - 1)) * s;
      const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
      const m = l - c / 2;
      let r = 0, g = 0, b = 0;
      if (h < 60) [r, g, b] = [c, x, 0];
      else if (h < 120) [r, g, b] = [x, c, 0];
      else if (h < 180) [r, g, b] = [0, c, x];
      else if (h < 240) [r, g, b] = [0, x, c];
      else if (h < 300) [r, g, b] = [x, 0, c];
      else [r, g, b] = [c, 0, x];
      return rgbToHex([(r + m) * 255, (g + m) * 255, (b + m) * 255]);
    }
    return { clamp, lerp, smoothstep, easeOutCubic, easeInOutCubic, mulberry32, hash2, noise2, fbm2, BAYER4, hexToRgb, rgbToHex, hslToHex };
  })();

  const __timeline = (() => {
    const { clamp, easeInOutCubic } = __math;
    function standardTimeline(life, revealFrac, o = {}) {
      const reveal = clamp(life / Math.max(0.02, revealFrac));
      const head = 1 - Math.pow(1 - reveal, o.headPow ?? 2.4);
      const hold = o.hold ?? 0.12;
      const tailStart = revealFrac + hold * (1 - revealFrac);
      const erode = clamp((life - tailStart) / Math.max(0.05, 1 - tailStart));
      const tail = Math.min(head - 0.002, easeInOutCubic(erode) * (o.tailReach ?? 1));
      const thin = 1 - (o.thinOut ?? 0.55) * erode;
      return { life, reveal, head, tail: Math.max(0, tail), thin, erode };
    }
    return { standardTimeline };
  })();

  const __bezier = (() => {
    const { clamp } = __math;
    function cubicPoint(p, t) {
      const [p0, p1, p2, p3] = p;
      const mt = 1 - t;
      const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
      return [
        a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
        a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
      ];
    }
    function cubicTangent(p, t) {
      const [p0, p1, p2, p3] = p;
      const mt = 1 - t;
      const a = 3 * mt * mt, b = 6 * mt * t, c = 3 * t * t;
      let x = a * (p1[0] - p0[0]) + b * (p2[0] - p1[0]) + c * (p3[0] - p2[0]);
      let y = a * (p1[1] - p0[1]) + b * (p2[1] - p1[1]) + c * (p3[1] - p2[1]);
      let l = Math.hypot(x, y);
      if (l < 1e-6) {
        x = p3[0] - p0[0];
        y = p3[1] - p0[1];
        l = Math.hypot(x, y) || 1;
      }
      return [x / l, y / l];
    }
    class ArcCurve {
      constructor(points, samples = 96) {
        this.points = points;
        this.samples = samples;
        this.ts = new Float32Array(samples + 1);
        this.ls = new Float32Array(samples + 1);
        let prev = cubicPoint(points, 0), acc = 0;
        for (let i = 0; i <= samples; i++) {
          const t = i / samples;
          const p = cubicPoint(points, t);
          acc += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
          this.ts[i] = t;
          this.ls[i] = acc;
          prev = p;
        }
        this.length = Math.max(1e-6, acc);
      }
      tAt(s) {
        const target = clamp(s) * this.length;
        let lo = 0, hi = this.samples;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (this.ls[mid] < target) lo = mid + 1;
          else hi = mid;
        }
        if (lo === 0) return 0;
        const l0 = this.ls[lo - 1], l1 = this.ls[lo];
        const f = l1 > l0 ? (target - l0) / (l1 - l0) : 0;
        return this.ts[lo - 1] + (this.ts[lo] - this.ts[lo - 1]) * f;
      }
      at(s) {
        const t = this.tAt(s);
        const [x, y] = cubicPoint(this.points, t);
        const [tx, ty] = cubicTangent(this.points, t);
        return { x, y, tx, ty };
      }
      nearest(x, y, steps = 160) {
        let best = 0, bestD = Infinity;
        for (let i = 0; i <= steps; i++) {
          const s = i / steps;
          const p = this.at(s);
          const d = (p.x - x) ** 2 + (p.y - y) ** 2;
          if (d < bestD) { bestD = d; best = s; }
        }
        return { s: best, dist: Math.sqrt(bestD) };
      }
    }
    return { cubicPoint, cubicTangent, ArcCurve };
  })();

  const __surface = (() => {
    const { lerp } = __math;
    const MAX_LEVEL = 6;
    class IndexSurface {
      constructor(w, h) {
        this.w = w;
        this.h = h;
        const n = w * h;
        this.level = new Uint8Array(n);
        this.tint = new Uint8Array(n);
        this.zone = new Uint8Array(n);
        this.flowX = new Float32Array(n);
        this.flowY = new Float32Array(n);
        this.light = new Float32Array(n);
        this.lightTint = new Uint8Array(n);
        this.edgeDist = new Uint8Array(n);
        this.ucoord = new Float32Array(n);
        this._dist = new Float32Array(n);
        this.clear();
      }
      clear() {
        this.level.fill(0);
        this.tint.fill(0);
        this.zone.fill(0);
        this.flowX.fill(0);
        this.flowY.fill(0);
        this.light.fill(0);
        this.lightTint.fill(0);
        this.edgeDist.fill(255);
        this.ucoord.fill(-1);
        this.activeTint = 0;
        this.activeZone = 0;
        this.edgePoints = [];
        this.hotPoints = [];
        this.count = 0;
        this.cx = this.w / 2;
        this.cy = this.h / 2;
      }
      index(x, y) {
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 1 || yi < 1 || xi >= this.w - 1 || yi >= this.h - 1) return -1;
        return yi * this.w + xi;
      }
      put(x, y, lv, fx = 0, fy = 0, u = -1, zone = this.activeZone) {
        const i = this.index(x, y);
        if (i < 0 || lv <= 0) return;
        lv = Math.min(MAX_LEVEL, lv | 0);
        if (lv > this.level[i]) {
          this.level[i] = lv;
          this.tint[i] = this.activeTint;
          this.zone[i] = zone;
          if (fx || fy) { this.flowX[i] = fx; this.flowY[i] = fy; }
          if (u >= 0) this.ucoord[i] = u;
        }
      }
      putBehind(x, y, lv, zone = this.activeZone) {
        const i = this.index(x, y);
        if (i < 0 || lv <= 0 || this.level[i] > 0) return;
        this.level[i] = Math.min(MAX_LEVEL, lv | 0);
        this.tint[i] = this.activeTint;
        this.zone[i] = zone;
      }
      line(x0, y0, x1, y1, lv, zone = this.activeZone) {
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.4));
        for (let k = 0; k <= n; k++) {
          const t = k / n;
          this.put(lerp(x0, x1, t), lerp(y0, y1, t), lv, 0, 0, -1, zone);
        }
      }
      addLight(x, y, r, amount, tint = this.activeTint) {
        const r2 = r * r;
        const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(this.w - 1, Math.ceil(x + r));
        const y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(this.h - 1, Math.ceil(y + r));
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const d2 = (xx - x) * (xx - x) + (yy - y) * (yy - y);
            if (d2 < r2) {
              const i = yy * this.w + xx;
              const add = amount * (1 - d2 / r2);
              if (add > this.light[i] * 0.5) this.lightTint[i] = tint;
              this.light[i] += add;
            }
          }
        }
      }
      disk(cx, cy, r, lv, fx = 0, fy = 0, zone = this.activeZone) {
        const r2 = r * r;
        const x0 = Math.max(1, Math.floor(cx - r)), x1 = Math.min(this.w - 2, Math.ceil(cx + r));
        const y0 = Math.max(1, Math.floor(cy - r)), y1 = Math.min(this.h - 2, Math.ceil(cy + r));
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) this.put(x, y, lv, fx, fy, -1, zone);
          }
        }
      }
      glint(cx, cy, ax, ay, zone = this.activeZone) {
        const ix = Math.round(ax), iy = Math.round(ay);
        for (let d = 1; d <= ix; d++) {
          const lv = d < ix * 0.35 ? 6 : (d < ix * 0.72 ? 5 : 3);
          this.put(cx + d, cy, lv, 0, 0, -1, zone);
          this.put(cx - d, cy, lv, 0, 0, -1, zone);
        }
        for (let d = 1; d <= iy; d++) {
          const lv = d < iy * 0.35 ? 6 : (d < iy * 0.72 ? 5 : 3);
          this.put(cx, cy + d, lv, 0, 0, -1, zone);
          this.put(cx, cy - d, lv, 0, 0, -1, zone);
        }
        if (ix >= 1 || iy >= 1) this.put(cx, cy, 6, 0, 0, -1, zone);
      }
      poly(pts, lvOrFn, fx = 0, fy = 0, zone = this.activeZone) {
        if (!pts || pts.length < 3) return;
        let minY = 1e9, maxY = -1e9;
        for (const p of pts) {
          if (p[1] < minY) minY = p[1];
          if (p[1] > maxY) maxY = p[1];
        }
        const y0 = Math.max(1, Math.floor(minY));
        const y1 = Math.min(this.h - 2, Math.ceil(maxY));
        const isFn = typeof lvOrFn === "function";
        for (let y = y0; y <= y1; y++) {
          const xs = [];
          for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
            if ((yi > y) !== (yj > y)) xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
          }
          xs.sort((a, b) => a - b);
          for (let k = 0; k + 1 < xs.length; k += 2) {
            const x0 = Math.max(1, Math.ceil(xs[k]));
            const x1 = Math.min(this.w - 2, Math.floor(xs[k + 1]));
            for (let x = x0; x <= x1; x++) {
              const lv = isFn ? lvOrFn(x, y) : lvOrFn;
              if (lv > 0) this.put(x, y, lv, fx, fy, -1, zone);
            }
          }
        }
      }
      quadRibbon(p0, p1, p2, wStart, wMid, wEnd, lvEdge = 2, lvMid = 4, lvCore = 6, fx = 0, fy = 0, zone = this.activeZone) {
        const approxLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        const steps = Math.max(16, Math.ceil(approxLen * 1.8));
        for (let i = 0; i <= steps; i++) {
          const u = i / steps, iu = 1 - u;
          const x = iu * iu * p0[0] + 2 * iu * u * p1[0] + u * u * p2[0];
          const y = iu * iu * p0[1] + 2 * iu * u * p1[1] + u * u * p2[1];
          const tx = 2 * iu * (p1[0] - p0[0]) + 2 * u * (p2[0] - p1[0]);
          const ty = 2 * iu * (p1[1] - p0[1]) + 2 * u * (p2[1] - p1[1]);
          const tl = Math.hypot(tx, ty) || 1;
          const nx = -ty / tl, ny = tx / tl;
          const hw = u < 0.5 ? lerp(wStart, wMid, u * 2) : lerp(wMid, wEnd, (u - 0.5) * 2);
          if (hw < 0.45) continue;
          const samples = Math.max(2, Math.ceil(hw * 2.2));
          for (let j = 0; j <= samples; j++) {
            const k = (j / samples) * 2 - 1;
            const ak = Math.abs(k);
            const lv = ak < 0.3 ? lvCore : (ak < 0.68 ? lvMid : lvEdge);
            this.put(x + nx * k * hw, y + ny * k * hw, lv, fx || tx / tl, fy || ty / tl, -1, zone);
          }
        }
      }
      ring(cx, cy, rx, ry, width = 3, lvCore = 6, lvMid = 4, lvEdge = 2, wobbleFn = null, zone = this.activeZone) {
        const perim = Math.PI * (3 * (rx + ry) - Math.sqrt(Math.max(1, (3 * rx + ry) * (rx + 3 * ry))));
        const segs = Math.max(36, Math.ceil(perim * 1.6));
        const steps = Math.max(1, Math.ceil(width * 1.6));
        for (let i = 0; i < segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const ca = Math.cos(a), sa = Math.sin(a);
          const wob = wobbleFn ? wobbleFn(a, ca, sa) : 0;
          const px = cx + ca * (rx + wob * 0.6);
          const py = cy + sa * (ry + wob);
          for (let j = 0; j < steps; j++) {
            const k = j / steps;
            const d = k * width;
            const lv = k < 0.28 ? lvCore : (k < 0.68 ? lvMid : lvEdge);
            this.put(px - ca * d, py - sa * d, lv, ca, sa, -1, zone);
          }
        }
      }
      addDarkRim(minNeighborLv = 2) {
        const { w, h, level, tint, zone } = this;
        const src = level.slice();
        for (let y = 1; y < h - 1; y++) {
          const row = y * w;
          for (let x = 1; x < w - 1; x++) {
            const i = row + x;
            if (src[i] > 0) continue;
            let maxN = 0, nIdx = -1;
            const nb = [i - 1, i + 1, i - w, i + w];
            for (const k of nb) {
              if (src[k] > maxN) { maxN = src[k]; nIdx = k; }
            }
            if (maxN >= minNeighborLv) {
              level[i] = 1;
              tint[i] = tint[nIdx];
              zone[i] = zone[nIdx];
            }
          }
        }
      }
      computeFields(maxBand = 10) {
        const { w, h, level } = this;
        const d = this._dist;
        for (let i = 0; i < w * h; i++) d[i] = level[i] > 0 ? 0 : 1e4;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (d[i] === 0) continue;
            let v = d[i];
            if (x > 0) v = Math.min(v, d[i - 1] + 1);
            if (y > 0) {
              v = Math.min(v, d[i - w] + 1);
              if (x > 0) v = Math.min(v, d[i - w - 1] + 1.414);
              if (x < w - 1) v = Math.min(v, d[i - w + 1] + 1.414);
            }
            d[i] = v;
          }
        }
        for (let y = h - 1; y >= 0; y--) {
          for (let x = w - 1; x >= 0; x--) {
            const i = y * w + x;
            if (d[i] === 0) continue;
            let v = d[i];
            if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
            if (y < h - 1) {
              v = Math.min(v, d[i + w] + 1);
              if (x < w - 1) v = Math.min(v, d[i + w + 1] + 1.414);
              if (x > 0) v = Math.min(v, d[i + w - 1] + 1.414);
            }
            d[i] = v;
          }
        }
        const edge = [], hot = [];
        let sx = 0, sy = 0, count = 0;
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            const dv = d[i];
            this.edgeDist[i] = dv === 0 ? 0 : (dv > maxBand ? 255 : Math.round(dv));
            const lv = level[i];
            if (!lv) continue;
            count++; sx += x; sy += y;
            if (lv === MAX_LEVEL) hot.push([x, y]);
            if (!level[i - 1] || !level[i + 1] || !level[i - w] || !level[i + w]) edge.push([x, y]);
          }
        }
        this.edgePoints = edge;
        this.hotPoints = hot;
        this.count = count;
        if (count) { this.cx = sx / count; this.cy = sy / count; }
      }
      snapshot() {
        return { level: this.level.slice(), tint: this.tint.slice(), zone: this.zone.slice() };
      }
    }
    return { MAX_LEVEL, IndexSurface };
  })();

  const __ribbon = (() => {
    const { ArcCurve } = __bezier;
    const { clamp, fbm2, lerp } = __math;
    function envelope(s, w) {
      const peakAt = clamp(w.peakAt ?? 0.56, 0.08, 0.92);
      const start = clamp(w.start ?? 0.06), end = clamp(w.end ?? 0.12);
      if (s <= peakAt) {
        const u = s / peakAt;
        return lerp(start, 1, Math.pow(Math.sin((u * Math.PI) * 0.5), 0.78));
      }
      const u = (s - peakAt) / (1 - peakAt);
      return lerp(1, end, Math.pow(u, 1.45));
    }
    function buildRibbon(geom) {
      return {
        geom,
        outer: new ArcCurve(geom.center),
        inner: geom.mode === "dual" && geom.inner ? new ArcCurve(geom.inner) : null,
      };
    }
    function edgesAt(rb, s, thin = 1) {
      const g = rb.geom;
      const o = rb.outer.at(s);
      const k = envelope(s, g.width) * thin;
      if (rb.inner) {
        const i = rb.inner.at(s);
        return { ox: o.x, oy: o.y, ix: lerp(o.x, i.x, k), iy: lerp(o.y, i.y, k), tx: o.tx, ty: o.ty, cx: o.x, cy: o.y };
      }
      const sign = g.flip ? -1 : 1;
      const nx = -o.ty * sign, ny = o.tx * sign;
      const W = (g.width.peak ?? 12) * k;
      const b = clamp(g.bias ?? 0.25);
      return {
        ox: o.x + nx * W * b, oy: o.y + ny * W * b,
        ix: o.x - nx * W * (1 - b), iy: o.y - ny * W * (1 - b),
        tx: o.tx, ty: o.ty, cx: o.x, cy: o.y,
      };
    }
    function ribbonOutline(rb, steps = 48) {
      const outer = [], inner = [];
      for (let i = 0; i <= steps; i++) {
        const e = edgesAt(rb, i / steps, 1);
        outer.push([e.ox, e.oy]);
        inner.push([e.ix, e.iy]);
      }
      return { outer, inner };
    }
    function rasterizeRibbon(surf, rb, texture, tl, opts = {}) {
      const span = tl.head - tl.tail;
      if (span < 0.004) return null;
      const len = rb.outer.length;
      const ds = 1 / Math.max(24, len * 3.0);
      const seed = opts.seed ?? 1;
      const z = opts.zSplit;
      let maxCross = 0;
      for (let s = tl.tail; s <= tl.head + 1e-6; s += ds) {
        const rel = clamp((s - tl.tail) / span);
        const tipTaper = Math.pow(Math.sin(Math.min(1, rel * 1.02) * Math.PI), 0.42);
        const tailPinch = rel < 0.22 ? lerp(0.15, 1.0, rel / 0.22) : 1.0;
        const headSharp = rel > 0.88 ? lerp(1.0, 0.22, (rel - 0.88) / 0.12) : 1.0;
        const wob = 0.86 + 0.28 * fbm2(s * 12, tl.life * 2.5, seed + 5);
        const localThin = tl.thin * clamp(tipTaper * 0.45 + tailPinch * headSharp * 0.65, 0.08, 1.15) * wob;
        const e = edgesAt(rb, s, localThin);
        const cross = Math.hypot(e.ox - e.ix, e.oy - e.iy);
        if (cross < 0.4) continue;
        if (cross > maxCross) maxCross = cross;
        const vs = Math.max(3, Math.ceil(cross * 2.4));
        const back = !!(z && z.enabled && (z.backFirst ? s < z.at : s > z.at));
        const zone = back ? 1 : 0;
        for (let k = 0; k <= vs; k++) {
          const v = k / vs;
          let lv = texture.sample({ s, v, rel, cross, life: tl.life, erode: tl.erode, reveal: tl.reveal, seed });
          if (!lv) continue;
          if (back) lv = Math.max(1, lv - 1);
          surf.put(lerp(e.ix, e.ox, v), lerp(e.iy, e.oy, v), lv, e.tx, e.ty, s, zone);
        }
      }
      if (texture.darkRim !== false) surf.addDarkRim(3);
      const h = edgesAt(rb, clamp(tl.head), tl.thin);
      return {
        headX: h.ox, headY: h.oy,
        head: tl.head, tail: tl.tail,
        width: Math.hypot(h.ox - h.ix, h.oy - h.iy),
        maxWidth: maxCross,
        erode: tl.erode,
        length: len,
      };
    }
    return { envelope, buildRibbon, edgesAt, ribbonOutline, rasterizeRibbon };
  })();

  const __sdk = {
    "/sdk/core/math.js": __math,
    "/sdk/core/timeline.js": __timeline,
    "/sdk/core/bezier.js": __bezier,
    "/sdk/core/index-surface.js": __surface,
    "/sdk/core/ribbon.js": __ribbon,
  };

  return function verifyLoadedPlugin(factory, kind, customAudio) {
    const { IndexSurface } = __surface;
    const { mulberry32 } = __math;
    const __exports = {};
    factory(__sdk, __exports);
    const asset = __exports.default;

    if (!asset || typeof asset !== "object") {
      throw new Error("Module must export default an asset object");
    }
    if (!asset.id || typeof asset.id !== "string") throw new Error("Missing string id");
    if (!asset.name || typeof asset.name !== "string") throw new Error("Missing string name");

    const surf = new IndexSurface(128, 128);
    const countNonZero = () => {
      let n = 0;
      for (let i = 0; i < surf.level.length; i++) if (surf.level[i] > 0) n++;
      return n;
    };

    let maxPixels = 0;

    if (kind === "body") {
      if (typeof asset.draw !== "function") throw new Error("body asset must implement draw(surf, t)");
      const dur = Math.max(0.2, Number(asset.durationSec) || 0.8);
      const snapshots = [];
      for (const frac of [0.15, 0.45, 0.78]) {
        surf.clear();
        const tele = asset.draw(surf, dur * frac);
        const px = countNonZero();
        if (px > maxPixels) maxPixels = px;
        snapshots.push(surf.level.slice());
        if (tele && (Number.isNaN(tele.headX) || Number.isNaN(tele.headY))) {
          throw new Error("draw() returned NaN in telemetry");
        }
      }
      if (maxPixels < 24) throw new Error("body draw() produced too few pixels (" + maxPixels + ")");
      let frameDiff = 0;
      for (let i = 0; i < snapshots[0].length; i++) {
        if (snapshots[0][i] !== snapshots[1][i] || snapshots[1][i] !== snapshots[2][i]) frameDiff++;
      }
      if (frameDiff < 12) throw new Error("body draw() is static across frames; must animate over time t");
    } else if (kind === "texture") {
      if (typeof asset.sample !== "function") throw new Error("texture asset must implement sample(ctx)");
      if (typeof asset.timeline !== "function") throw new Error("texture asset must implement timeline(life, revealFrac)");
      const tl = asset.timeline(0.45, 0.5);
      if (!tl || typeof tl !== "object") throw new Error("timeline() must return an object");
      let hits = 0;
      for (let si = 0; si <= 20; si++) {
        for (let vi = 0; vi <= 10; vi++) {
          const lv = asset.sample({
            s: si / 20, v: vi / 10, rel: si / 20, cross: vi / 10,
            life: 0.45, erode: 0.1, reveal: 1, seed: 101,
          });
          if (lv > 0) hits++;
        }
      }
      maxPixels = hits;
      if (hits < 12) throw new Error("texture sample() produced too few lit samples (" + hits + ")");
    } else if (kind === "trait") {
      if (typeof asset.apply !== "function") throw new Error("trait asset must implement apply(surf, ctx, params)");
      if (!["trail", "surface", "deform", "overlay"].includes(asset.stage)) {
        throw new Error("trait stage must be trail|surface|deform|overlay");
      }
      const params = {};
      for (const [k, spec] of Object.entries(asset.params || {})) params[k] = spec && spec.value !== undefined ? spec.value : 1;
      const state = {};
      let maxDiff = 0;
      for (let f = 0; f < 3; f++) {
        surf.clear();
        surf.disk(64, 64, 14, 5, 1, 0);
        surf.computeFields(10);
        const before = surf.level.slice();
        asset.apply(surf, {
          frame: f + 5, life: (f + 1) / 4, impact: f === 1 ? 1 : 0, seed: 101,
          tele: { headX: 74, headY: 64 }, stage: { width: 128, height: 128 },
          element: null, state, rng: mulberry32(101 + f * 79),
        }, params);
        let diff = 0;
        for (let i = 0; i < before.length; i++) if (surf.level[i] !== before[i]) diff++;
        if (diff > maxDiff) maxDiff = diff;
        maxPixels = Math.max(maxPixels, countNonZero());
      }
      if (maxPixels < 16) throw new Error("trait apply() cleared the entire surface");
      if (maxDiff < 12) throw new Error("trait apply() had almost no visual effect");
    } else if (kind === "element") {
      if (typeof asset.decorate !== "function") throw new Error("element asset must implement decorate(surf, pts, ctx)");
      let added = 0;
      for (let f = 0; f < 2; f++) {
        surf.clear();
        surf.disk(64, 64, 14, 5, 1, 0);
        surf.computeFields(10);
        const before = countNonZero();
        asset.decorate(surf, surf.edgePoints, {
          frame: f + 5, life: 0.5, impact: 0.5, seed: 101,
          tele: { headX: 74, headY: 64 }, stage: { width: 128, height: 128 },
          rng: mulberry32(31 + f * 97),
        });
        const after = countNonZero();
        added = Math.max(added, after - before);
        maxPixels = Math.max(maxPixels, after);
      }
      if (added < 4) throw new Error("element decorate() added too few pixels (" + added + ")");
    } else {
      throw new Error("Unsupported sandbox kind: " + kind);
    }

    let audioPeak = 0;
    if (customAudio && typeof asset.audioFx !== "function") {
      throw new Error("customAudio is enabled: asset must implement audioFx(L, R, ctx)");
    }
    if (typeof asset.audioFx === "function") {
      const sr = 44100;
      const durSec = 0.6;
      const n = Math.floor(sr * durSec);
      const L = new Float32Array(n), R = new Float32Array(n);
      const env = new Float32Array(60);
      for (let i = 0; i < env.length; i++) env[i] = Math.sin((i / env.length) * Math.PI);
      asset.audioFx(L, R, {
        sr, durationSec: durSec, impacts: [{ t: 0.25, strength: 0.9, pan: 0 }],
        peakSec: 0.25, env, seed: 9173, rng: mulberry32(9173), params: {},
      });
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(L[i]) || !Number.isFinite(R[i])) {
          throw new Error("audioFx() produced NaN/Infinity at sample " + i);
        }
        const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
        if (a > audioPeak) audioPeak = a;
      }
      if (audioPeak < 0.008) {
        throw new Error("audioFx() produced silence");
      }
    }

    return __jsonStringify({
      id: String(asset.id),
      type: String(kind),
      name: String(asset.name),
      description: typeof asset.description === "string" ? asset.description : "",
      archetype: typeof asset.archetype === "string" ? asset.archetype : undefined,
      durationSec: typeof asset.durationSec === "number" && Number.isFinite(asset.durationSec) ? asset.durationSec : undefined,
      stage: typeof asset.stage === "string" ? asset.stage : undefined,
      audioKit: typeof asset.audioKit === "string" ? asset.audioKit : undefined,
      hasCustomAudio: typeof asset.audioFx === "function",
      audioPeak: Number(audioPeak.toFixed(3)),
      maxPixels,
    });
  };
})()
`)};

try {
  // 严禁将任何宿主 Worker Realm 对象（如宿主的 Math / JSON / Object）传入 vm.createContext，
  // 否则插件可通过 JSON.stringify[k] 拿到不受 VM codeGeneration:false 约束的宿主 Function 构造器！
  const sandbox = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
  });

  new vm.Script(
    "(function(){\n" +
      "  'use strict';\n" +
      "  Object.defineProperty(Math, 'random', {\n" +
      "    value: function() { throw new Error('Math.random is forbidden'); },\n" +
      "    writable: false,\n" +
      "    configurable: false,\n" +
      "  });\n" +
      "  Object.freeze(Math);\n" +
      "  Object.freeze(JSON);\n" +
      "  const fnProtos = [\n" +
      "    Function.prototype,\n" +
      "    Object.getPrototypeOf(async function(){}),\n" +
      "    Object.getPrototypeOf(function*(){}),\n" +
      "    Object.getPrototypeOf(async function*(){}),\n" +
      "  ];\n" +
      "  for (const p of fnProtos) {\n" +
      "    if (p) Object.defineProperty(p, 'constructor', { value: null, writable: false, configurable: false });\n" +
      "  }\n" +
      "})()",
    { filename: "vfx-lockdown.js" }
  ).runInContext(sandbox, { timeout: 300 });

  sandbox.__verify = new vm.Script(HARNESS_CODE, { filename: "vfx-harness.js" }).runInContext(sandbox, { timeout: 600 });
  const factorySrc = "(function(__sdk, __exports) {\n\"use strict\";\n" + workerData.transpiled + "\n})";
  sandbox.__factory = new vm.Script(factorySrc, { filename: "vfx-plugin.js" }).runInContext(sandbox, { timeout: 600 });
  const callSrc = "__verify(__factory, " + JSON.stringify(String(workerData.kind)) + ", " + (workerData.customAudio ? "true" : "false") + ")";
  const metaJson = new vm.Script(callSrc, { filename: "vfx-run.js" }).runInContext(sandbox, { timeout: 1000 });
  parentPort.postMessage({ ok: true, meta: JSON.parse(String(metaJson)) });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err && err.message ? String(err.message) : String(err) });
}
`;

/**
 * 在独立 `worker_threads` + 禁用动态代码生成的 `node:vm` 沙盒中执行 3 帧渲染与音频验收。
 * 超时即通过 `worker.terminate()` 强制销毁线程，绝不阻塞主事件循环。
 */
export async function verifyVfxPluginOnServer(input: ServerVfxVerifyInput): Promise<ServerVfxVerifyResult> {
  let transpiled: string;
  try {
    transpiled = transpileValidatedVfxModule(input.code);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const timeoutMs = Math.max(200, Math.min(5000, input.timeoutMs ?? 1500));
  const queueTimeoutMs = Math.max(100, Math.min(15_000, input.queueTimeoutMs ?? Math.max(timeoutMs * 3, 5000)));
  const acquired = await acquireVerifierSlot(queueTimeoutMs);
  if (!acquired) {
    return {
      ok: false,
      busy: true,
      error: "Server sandbox verifier busy, please retry shortly",
    };
  }

  return new Promise<ServerVfxVerifyResult>((resolve) => {
    let settled = false;
    let worker: Worker;
    try {
      worker = new Worker(WORKER_SCRIPT, {
        eval: true,
        env: {},
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
          codeRangeSizeMb: 16,
        },
        workerData: {
          transpiled,
          kind: input.kind,
          customAudio: Boolean(input.customAudio),
        },
      });
    } catch (err) {
      releaseVerifierSlot();
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }

    const finish = (res: ServerVfxVerifyResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let released = false;
      const doneRelease = () => {
        if (released) return;
        released = true;
        clearTimeout(termGuard);
        releaseVerifierSlot();
        resolve(res);
      };
      const termGuard = setTimeout(doneRelease, 500);
      termGuard.unref();
      void worker.terminate().then(doneRelease, doneRelease);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: `Server sandbox execution timed out (${timeoutMs}ms)` });
    }, timeoutMs);

    worker.on("message", (msg: unknown) => {
      if (msg && typeof msg === "object" && (msg as { ok?: unknown }).ok === true) {
        finish({ ok: true, meta: (msg as { meta: ServerVfxVerifyMeta }).meta });
      } else {
        const errText = msg && typeof msg === "object" && typeof (msg as { error?: unknown }).error === "string"
          ? (msg as { error: string }).error
          : "Server sandbox verification failed";
        finish({ ok: false, error: errText });
      }
    });

    worker.on("error", (err) => {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });

    worker.on("exit", (code) => {
      if (!settled) {
        finish({ ok: false, error: `Server sandbox worker exited unexpectedly (code ${code})` });
      }
    });
  });
}
