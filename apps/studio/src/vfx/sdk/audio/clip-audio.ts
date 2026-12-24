// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { renderClip, traitParams } from "../core/pipeline";
import type {
  CompiledVfxProject,
  RenderClipAudioResult,
  RenderClipResult,
  VfxAssetRegistry,
  VfxAudioFxFn,
  VfxTelemetry,
} from "../types";
import {
  SR,
  addChestKick,
  addSubCannon,
  addTransientCrack,
  biquadStereo,
  buildWavePeaks,
  clamp,
  cloneStereo,
  createStereo,
  crossoverSplit,
  duckRegion,
  extractEnvelope,
  fbm1,
  lerp,
  masterLimit,
  mulberry32,
  type EnvelopeData,
} from "./dsp_core";
import { addElementImpactHits, addEnvelopeFollowedBed, getElementKit } from "./element_kits";
import { TRAIT_AUDIO_FX } from "./trait_fx";

const TWO_PI = Math.PI * 2;

export interface MaterialSpec {
  name: string;
  fLo: number;
  fHi: number;
  f2Lo: number;
  f2Hi: number;
  q: number;
  gain: number;
  noiseMix: "pink" | "warm" | "brown";
  ringHz?: number;
  ratios?: number[];
  roar?: boolean;
  embers?: boolean;
  buzz?: boolean;
  ticks?: boolean;
  subPulse?: boolean;
  impactStyle: string;
}

export const MATERIALS: Record<string, MaterialSpec> = {
  steel: {
    name: "钢刃",
    fLo: 420,
    fHi: 2800,
    f2Lo: 1500,
    f2Hi: 5200,
    q: 2.8,
    gain: 0.68,
    noiseMix: "pink",
    ringHz: 1180,
    ratios: [1, 2.38, 3.89, 5.42],
    impactStyle: "steel",
  },
  air: {
    name: "气浪水墨",
    fLo: 170,
    fHi: 1120,
    f2Lo: 420,
    f2Hi: 1650,
    q: 1.15,
    gain: 0.72,
    noiseMix: "warm",
    impactStyle: "air",
  },
  arc: {
    name: "高压电弧",
    fLo: 1100,
    fHi: 5400,
    f2Lo: 2600,
    f2Hi: 7400,
    q: 3.1,
    gain: 0.56,
    noiseMix: "pink",
    buzz: true,
    impactStyle: "arc",
  },
  flame: {
    name: "炽焰热浪",
    fLo: 140,
    fHi: 980,
    f2Lo: 520,
    f2Hi: 1900,
    q: 1.05,
    gain: 0.74,
    noiseMix: "brown",
    roar: true,
    embers: true,
    impactStyle: "flame",
  },
  glass: {
    name: "晶刃碎裂",
    fLo: 1600,
    fHi: 5800,
    f2Lo: 3200,
    f2Hi: 8200,
    q: 3.6,
    gain: 0.52,
    noiseMix: "pink",
    ringHz: 2420,
    ratios: [1, 1.57, 2.29, 3.41, 4.78],
    ticks: true,
    impactStyle: "glass",
  },
  gravity: {
    name: "引力奇点",
    fLo: 95,
    fHi: 540,
    f2Lo: 260,
    f2Hi: 920,
    q: 2.2,
    gain: 0.78,
    noiseMix: "brown",
    subPulse: true,
    impactStyle: "gravity",
  },
  blast: {
    name: "核爆冲击",
    fLo: 80,
    fHi: 680,
    f2Lo: 300,
    f2Hi: 1400,
    q: 0.95,
    gain: 0.8,
    noiseMix: "brown",
    roar: true,
    impactStyle: "blast",
  },
};

function makePinkNoise(rng: () => number): () => number {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  return () => {
    const w = rng() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const out = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
    return out;
  };
}

export function addModalRing(
  L: Float32Array,
  R: Float32Array,
  t0: number,
  hz: number,
  ratios: number[],
  dur: number,
  gain: number,
  pan: number,
  decayBase = 7.5,
): void {
  const s0 = Math.floor(t0 * SR);
  const len = Math.floor(dur * SR);
  const start = s0 < 0 ? -s0 : 0;
  const end = Math.min(len, L.length - s0, R.length - s0);
  const m = ratios.length;
  if (start >= end || m === 0) return;

  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4) * 1.41;
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4) * 1.41;

  // Damped complex phasor recurrence: z_{i+1} = z_i * exp((-dec + j*w)/SR)
  // Im(z_i) = amp * exp(-dec * i / SR) * sin(w * i) with zero per-sample Math.sin / Math.exp.
  const re = new Float64Array(m);
  const im = new Float64Array(m);
  const dr = new Float64Array(m);
  const di = new Float64Array(m);
  for (let k = 0; k < m; k++) {
    const amp = 1 / (1 + k * 1.15);
    const dec = decayBase * (1 + k * 0.55);
    const w = (TWO_PI * hz * ratios[k]!) / SR;
    const decayStep = Math.exp(-dec / SR);
    dr[k] = Math.cos(w) * decayStep;
    di[k] = Math.sin(w) * decayStep;
    if (start === 0) {
      re[k] = amp;
      im[k] = 0;
    } else {
      const t = start / SR;
      const e = amp * Math.exp(-t * dec);
      re[k] = Math.cos(w * start) * e;
      im[k] = Math.sin(w * start) * e;
    }
  }

  for (let i = start; i < end; i++) {
    const idx = s0 + i;
    const atk = i < 35 ? i / 35 : 1;
    let v = 0;
    for (let k = 0; k < m; k++) {
      const r0 = re[k]!;
      const i0 = im[k]!;
      v += i0;
      re[k] = r0 * dr[k]! - i0 * di[k]!;
      im[k] = r0 * di[k]! + i0 * dr[k]!;
    }
    const va = v * atk;
    L[idx] = L[idx]! + va * gL;
    R[idx] = R[idx]! + va * gR;
  }
}

function addArcSnap(L: Float32Array, R: Float32Array, t0: number, strength: number, seed: number, pan: number): void {
  const rng = mulberry32(seed);
  const gL = Math.cos(((pan + 1) * Math.PI) / 4) * 1.41;
  const gR = Math.sin(((pan + 1) * Math.PI) / 4) * 1.41;
  const s0 = Math.floor(t0 * SR);
  const len = Math.floor(0.028 * SR);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const idx = s0 + i;
    if (idx < 0 || idx >= L.length) continue;
    const u = i / len;
    const hz = 5800 * Math.pow(0.14, u);
    ph += (TWO_PI * hz) / SR;
    const env = Math.min(1, i / 12) * Math.exp(-u * 6.5);
    const v = (Math.tanh(Math.sin(ph) * 2.5) * 0.65 + (rng() * 2 - 1) * 0.35) * env * 0.62 * strength;
    L[idx] = L[idx]! + v * gL;
    R[idx] = R[idx]! + v * gR;
  }
  for (let c = 0; c < 3; c++) {
    const ct = t0 + 0.025 + c * 0.048 + rng() * 0.022;
    const cs = Math.floor(ct * SR);
    const cl = Math.floor(0.016 * SR);
    const cpan = clamp(pan + (rng() - 0.5) * 0.7, -0.9, 0.9);
    const cgL = Math.cos(((cpan + 1) * Math.PI) / 4) * 1.41;
    const cgR = Math.sin(((cpan + 1) * Math.PI) / 4) * 1.41;
    for (let i = 0; i < cl; i++) {
      const idx = cs + i;
      if (idx < 0 || idx >= L.length) continue;
      const env = Math.exp(-(i / cl) * 7.5);
      const v = (rng() * 2 - 1) * env * 0.34 * strength * (1 - c * 0.22);
      L[idx] = L[idx]! + v * cgL;
      R[idx] = R[idx]! + v * cgR;
    }
  }
}

function fireMaterialImpact(
  L: Float32Array,
  R: Float32Array,
  mat: MaterialSpec,
  tp: number,
  strength: number,
  seed: number,
  pan: number,
  durSec: number,
): void {
  const rng = mulberry32(seed);
  const style = mat.impactStyle || "steel";
  if (style === "steel") {
    addTransientCrack(L, R, tp, 0.016, 0.52 * strength, seed + 11, pan * 0.6);
    addChestKick(L, R, tp, 310, 68, 0.11, 0.56 * strength, 1.8, pan * 0.35);
    addModalRing(L, R, tp + 0.002, (mat.ringHz ?? 1180) * lerp(0.95, 1.06, rng()), mat.ratios ?? [1, 2.38], 0.38, 0.18 * strength, pan, 8.5);
  } else if (style === "air") {
    addChestKick(L, R, tp, 195, 58, 0.15, 0.44 * strength, 1.1, pan * 0.4);
  } else if (style === "arc") {
    addArcSnap(L, R, tp, strength, seed + 31, pan);
  } else if (style === "flame") {
    addChestKick(L, R, tp, 210, 48, 0.24, 0.62 * strength, 1.6, pan * 0.3);
    addSubCannon(L, R, tp + 0.008, 76, 36, 0.34, 0.42 * strength);
  } else if (style === "glass") {
    addTransientCrack(L, R, tp, 0.012, 0.48 * strength, seed + 17, pan * 0.7);
    addChestKick(L, R, tp, 420, 115, 0.07, 0.32 * strength, 1.3, pan * 0.3);
    for (let k = 0; k < 4; k++) {
      const fz = (mat.ringHz ?? 2420) * lerp(0.75, 1.65, rng());
      const sp = clamp(pan + (rng() - 0.5) * 0.85, -0.9, 0.9);
      addModalRing(L, R, tp + k * 0.014, fz, mat.ratios ?? [1, 1.57], 0.26, 0.12 * strength, sp, 11.5);
    }
  } else if (style === "gravity") {
    duckRegion(L, R, Math.max(0, tp - 0.024), tp, 0.12, SR);
    addSubCannon(L, R, tp, 92, 26, 0.62, 0.82 * strength);
    addModalRing(L, R, tp + 0.006, 155, [1, 1.49, 2.02], 0.55, 0.16 * strength, pan * 0.4, 4.8);
  } else if (style === "blast") {
    duckRegion(L, R, Math.max(0, tp - 0.028), tp, 0.08, SR);
    addTransientCrack(L, R, tp, 0.026, 0.68 * strength, seed + 41, pan * 0.35);
    addChestKick(L, R, tp, 340, 44, 0.28, 0.84 * strength, 2.2, pan * 0.2);
    addSubCannon(L, R, tp + 0.004, 68, 24, Math.min(0.78, Math.max(0.35, durSec - tp)), 0.78 * strength);
  }
}

function addEarlySpace(L: Float32Array, R: Float32Array, wetGain = 0.11): void {
  const n = L.length;
  const tapsL = [Math.floor(0.011 * SR), Math.floor(0.023 * SR), Math.floor(0.037 * SR)];
  const tapsR = [Math.floor(0.015 * SR), Math.floor(0.029 * SR), Math.floor(0.043 * SR)];
  const g = [0.52, 0.34, 0.2];
  const rL = new Float32Array(n);
  const rR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sL = 0;
    let sR = 0;
    for (let k = 0; k < 3; k++) {
      if (i >= tapsL[k]!) sL += R[i - tapsL[k]!]! * g[k]!;
      if (i >= tapsR[k]!) sR += L[i - tapsR[k]!]! * g[k]!;
    }
    rL[i] = sL;
    rR[i] = sR;
  }
  const lp = biquadStereo(rL, rR, "lowpass", 3200, 0.7);
  for (let i = 0; i < n; i++) {
    L[i] = L[i]! + lp.L[i]! * wetGain;
    R[i] = R[i]! + lp.R[i]! * wetGain;
  }
}

export interface DryStemResult {
  L: Float32Array;
  R: Float32Array;
  len: number;
  sr: number;
  durationSec: number;
  impacts: Array<{ t: number; strength: number }>;
  peakSec: number;
  env: EnvelopeData;
}

export function buildDryStem(
  render: RenderClipResult,
  project: CompiledVfxProject,
  registry: VfxAssetRegistry,
): DryStemResult {
  const fps = render.fps;
  const clipDur = render.frameCount / fps;
  const durationSec = clipDur + 0.55;
  const b = createStereo(durationSec);
  const impacts: Array<{ t: number; strength: number }> = [];

  const byLayer = new Map<string, VfxTelemetry[]>();
  for (const t of render.telemetry) {
    const id = t.layerId || "";
    if (!byLayer.has(id)) byLayer.set(id, []);
    byLayer.get(id)!.push(t);
  }

  for (const [layerId, list] of byLayer) {
    const layer = project.layers.find(l => l.id === layerId);
    if (!layer || !list.length) continue;
    const isBody = layer.kind === "body";
    const srcAsset = isBody ? registry.get("body", layer.bodyId) : registry.get("texture", layer.textureId);
    const mat = MATERIALS[srcAsset?.audio?.material || ""] || MATERIALS.steel!;
    list.sort((a, c) => (a.frame ?? 0) - (c.frame ?? 0));

    const pts = list.map((t, i) => {
      let rawEnergy = 0;
      if (isBody) {
        rawEnergy = clamp(t.energy ?? 0.35 + (t.impact || 0) * 0.65, 0, 1);
      } else {
        const prevHead = i ? list[i - 1]!.head ?? 0 : 0;
        rawEnergy = Math.max(0, (t.head ?? 0) - prevHead) * (t.length || 45);
      }
      return {
        t: (t.frame ?? 0) / fps,
        adv: rawEnergy,
        pan: clamp(((t.headX ?? render.width * 0.5) / render.width) * 2 - 1, -0.88, 0.88),
        erode: t.erode || 0,
      };
    });

    const maxAdv = isBody ? 1 : Math.max(8, ...pts.map(p => p.adv));
    const rng = mulberry32((layer.seed || 7) * 13 + 5);
    const pink = makePinkNoise(rng);
    const startT = Math.max(0, pts[0]!.t - 0.03);
    const endT = Math.min(durationSec, pts[pts.length - 1]!.t + 1 / fps + 0.24);
    const s0 = Math.floor(startT * SR);
    const s1 = Math.floor(endT * SR);

    let lp1 = 0;
    let bp1 = 0;
    let lp2 = 0;
    let bp2 = 0;
    let brown = 0;
    let env = 0;
    let subPh = 0;
    let buzzPh = 0;
    const q2 = Math.max(1.2, mat.q * 1.15);
    const invQ1 = 1 / mat.q;
    const invQ2 = 1 / q2;
    const noiseMixMode = mat.noiseMix === "brown" ? 0 : mat.noiseMix === "warm" ? 1 : 2;
    const hasRoar = Boolean(mat.roar);
    const hasSubPulse = Boolean(mat.subPulse);
    const hasBuzz = Boolean(mat.buzz);
    const hasEmbers = Boolean(mat.embers);
    const hasTicks = Boolean(mat.ticks);
    const fbmSeed = (layer.seed || 7) + 19;
    const ptsLen = pts.length;
    const lastPt = ptsLen - 1;
    const pts0T = pts[0]!.t;
    const invMaxAdv = 1 / maxAdv;
    const invSR = 1 / SR;
    const piInvSR = Math.PI / SR;
    const twoPiInvSR = TWO_PI / SR;
    const matGain = mat.gain;
    const CONTROL_BLOCK = 32;
    const outL = b.L;
    const outR = b.R;

    // Layout: [0]=k, [1]=inside(0|1), [2]=energy, [3]=target, [4]=fc1, [5]=fc2, [6]=gust, [7]=panL, [8]=panR
    const curM = new Float64Array(9);
    const nxtM = new Float64Array(9);
    const evalMacroAt = (sampleIdx: number, dst: Float64Array) => {
      const t = sampleIdx * invSR;
      const fpos = (t - pts0T) * fps;
      const k = Math.floor(fpos);
      const fr = clamp(fpos - k);
      const a = pts[clamp(k, 0, lastPt)]!;
      const c = pts[clamp(k + 1, 0, lastPt)]!;
      const inside = fpos >= -0.4 && fpos <= ptsLen;
      const energy = inside ? clamp(lerp(a.adv, c.adv, fr) * invMaxAdv) : 0;
      const target = Math.pow(energy, 0.72) * (1 - 0.55 * lerp(a.erode, c.erode, fr));
      const f1 = lerp(mat.fLo, mat.fHi, Math.pow(energy, 0.82));
      const f2 = lerp(mat.f2Lo, mat.f2Hi, Math.pow(energy, 0.75));
      const fc1 = clamp(2 * Math.sin(f1 * piInvSR), 0.008, 1.15);
      const fc2 = clamp(2 * Math.sin(f2 * piInvSR), 0.012, 1.25);
      const gust = hasRoar ? 0.6 + 0.4 * fbm1(t * 6.5, fbmSeed) : 0;
      const pan = lerp(a.pan, c.pan, fr);
      const pa = (pan + 1) * (Math.PI * 0.25);
      dst[0] = k;
      dst[1] = inside ? 1 : 0;
      dst[2] = energy;
      dst[3] = target;
      dst[4] = fc1;
      dst[5] = fc2;
      dst[6] = gust;
      dst[7] = Math.cos(pa) * 1.41;
      dst[8] = Math.sin(pa) * 1.41;
    };

    if (s0 < s1) {
      evalMacroAt(s0, curM);
      for (let i0 = s0; i0 < s1; i0 += CONTROL_BLOCK) {
        const i1 = Math.min(s1, i0 + CONTROL_BLOCK);
        const span = i1 - i0;
        evalMacroAt(i1, nxtM);

        const sameSegment =
          (curM[1] === 0 && nxtM[1] === 0) ||
          (curM[1] === 1 && nxtM[1] === 1 && curM[0] === nxtM[0]);

        if (sameSegment) {
          // 32-sample macro control-rate block with linear interpolation;
          // pink(), bp1/bp2, subPh, buzzPh, and mulberry32 rng() stay strictly at 44.1 kHz.
          const invSpan = 1 / span;
          let energy = curM[2]!;
          const dEnergy = (nxtM[2]! - energy) * invSpan;
          let target = curM[3]!;
          const dTarget = (nxtM[3]! - target) * invSpan;
          let fc1 = curM[4]!;
          const dFc1 = (nxtM[4]! - fc1) * invSpan;
          let fc2 = curM[5]!;
          const dFc2 = (nxtM[5]! - fc2) * invSpan;
          let gust = curM[6]!;
          const dGust = (nxtM[6]! - gust) * invSpan;
          let panL = curM[7]!;
          const dPanL = (nxtM[7]! - panL) * invSpan;
          let panR = curM[8]!;
          const dPanR = (nxtM[8]! - panR) * invSpan;

          for (let i = i0; i < i1; i++) {
            env += (target - env) * (target > env ? 0.018 : 0.0008);

            const pk = pink();
            brown = brown * 0.965 + pk * 0.24;
            const srcN =
              noiseMixMode === 0
                ? brown * 2.4 + pk * 0.35
                : noiseMixMode === 1
                  ? brown * 1.45 + pk * 0.72
                  : pk * 1.15;

            bp1 += fc1 * (srcN - lp1 - bp1 * invQ1);
            lp1 += fc1 * bp1;
            bp2 += fc2 * (pk - lp2 - bp2 * invQ2);
            lp2 += fc2 * bp2;

            let sig = bp1 * 1.35 + bp2 * 0.52;

            if (hasRoar) {
              sig += brown * 2.2 * gust;
            }
            if (hasSubPulse) {
              subPh += (48 + energy * 14) * twoPiInvSR;
              sig += (Math.sin(subPh) * 0.55 + Math.sin(subPh * 1.07) * 0.35) * energy;
            }
            if (hasBuzz) {
              buzzPh += (120 + energy * 65) * twoPiInvSR;
              sig = sig * 0.8 + Math.tanh(Math.sin(buzzPh) * 2.2) * 0.09 * energy;
              if (rng() < 0.0007 * energy) sig += (rng() * 2 - 1) * 1.35;
            }
            if (hasEmbers && rng() < 0.0005 * energy) {
              sig += (rng() * 2 - 1) * 1.25;
            }
            if (hasTicks && rng() < 0.0006 * energy) {
              sig += Math.sin(TWO_PI * (3400 + rng() * 2200) * (i * invSR)) * 0.65;
            }

            const v = sig * env * matGain;
            outL[i] = outL[i]! + v * panL;
            outR[i] = outR[i]! + v * panR;

            energy += dEnergy;
            target += dTarget;
            fc1 += dFc1;
            fc2 += dFc2;
            gust += dGust;
            panL += dPanL;
            panR += dPanR;
          }
        } else {
          // Exact per-sample path on blocks straddling telemetry frame/activity boundaries
          // so discontinuity & PRNG gating remain 100% synchronized.
          for (let i = i0; i < i1; i++) {
            evalMacroAt(i, curM);
            const energy = curM[2]!;
            const target = curM[3]!;
            const fc1 = curM[4]!;
            const fc2 = curM[5]!;
            const gust = curM[6]!;
            const panL = curM[7]!;
            const panR = curM[8]!;

            env += (target - env) * (target > env ? 0.018 : 0.0008);

            const pk = pink();
            brown = brown * 0.965 + pk * 0.24;
            const srcN =
              noiseMixMode === 0
                ? brown * 2.4 + pk * 0.35
                : noiseMixMode === 1
                  ? brown * 1.45 + pk * 0.72
                  : pk * 1.15;

            bp1 += fc1 * (srcN - lp1 - bp1 * invQ1);
            lp1 += fc1 * bp1;
            bp2 += fc2 * (pk - lp2 - bp2 * invQ2);
            lp2 += fc2 * bp2;

            let sig = bp1 * 1.35 + bp2 * 0.52;

            if (hasRoar) {
              sig += brown * 2.2 * gust;
            }
            if (hasSubPulse) {
              subPh += (48 + energy * 14) * twoPiInvSR;
              sig += (Math.sin(subPh) * 0.55 + Math.sin(subPh * 1.07) * 0.35) * energy;
            }
            if (hasBuzz) {
              buzzPh += (120 + energy * 65) * twoPiInvSR;
              sig = sig * 0.8 + Math.tanh(Math.sin(buzzPh) * 2.2) * 0.09 * energy;
              if (rng() < 0.0007 * energy) sig += (rng() * 2 - 1) * 1.35;
            }
            if (hasEmbers && rng() < 0.0005 * energy) {
              sig += (rng() * 2 - 1) * 1.25;
            }
            if (hasTicks && rng() < 0.0006 * energy) {
              sig += Math.sin(TWO_PI * (3400 + rng() * 2200) * (i * invSR)) * 0.65;
            }

            const v = sig * env * matGain;
            outL[i] = outL[i]! + v * panL;
            outR[i] = outR[i]! + v * panR;
          }
        }

        curM.set(nxtM);
      }
    }

    let lastImpactT = -1;
    for (const pt of list) {
      if ((pt.impact || 0) < 0.72) continue;
      const tp = ((pt.frame ?? 0) + 0.12) / fps;
      if (tp - lastImpactT < 0.11) continue;
      lastImpactT = tp;
      const peakW = layer.geometry?.width?.peak || pt.maxWidth || 16;
      const strength = clamp((0.52 + peakW / 42) * clamp(pt.impact ?? 0.7, 0.7, 1.0), 0.45, 1.0);
      const pan = clamp(((pt.headX ?? render.width * 0.5) / render.width) * 2 - 1, -0.82, 0.82);
      fireMaterialImpact(b.L, b.R, mat, tp, strength, (layer.seed || 7) + (pt.frame ?? 0) * 29, pan, durationSec);
      impacts.push({ t: tp, strength });
    }
  }

  addEarlySpace(b.L, b.R, 0.11);
  masterLimit(b.L, b.R, 0.92);
  const peakSec = impacts.length ? impacts.reduce((m, x) => (x.strength > m.strength ? x : m)).t : clipDur * 0.5;
  return { ...b, impacts, peakSec, env: extractEnvelope(b.L, b.R, SR, 441) };
}

export interface WiredAudioTrait {
  instanceId: string;
  traitId: string;
  elementId: string | null;
  params: Record<string, number>;
}

export function composeAudio(dry: DryStemResult, wired: WiredAudioTrait[], elementIds: string[]) {
  const n = dry.len;
  if (!wired.length && !elementIds.length) {
    return { L: new Float32Array(dry.L), R: new Float32Array(dry.R) };
  }

  const { lowL: subL, lowR: subR, highL: midL, highR: midR } = crossoverSplit(dry.L, dry.R, 180, SR);
  const coreL = new Float32Array(midL);
  const coreR = new Float32Array(midR);

  if (elementIds.length) {
    const blend = clamp(0.42 / Math.sqrt(elementIds.length), 0.2, 0.44);
    const tL = new Float32Array(n);
    const tR = new Float32Array(n);
    for (const id of elementIds) {
      const kit = getElementKit(id);
      if (!kit) continue;
      const c = kit.colorAudio(midL, midR, 0.82);
      const w = 1 / elementIds.length;
      for (let i = 0; i < n; i++) {
        tL[i] = tL[i]! + c.L[i]! * w;
        tR[i] = tR[i]! + c.R[i]! * w;
      }
    }
    for (let i = 0; i < n; i++) {
      coreL[i] = lerp(coreL[i]!, tL[i]!, blend);
      coreR[i] = lerp(coreR[i]!, tR[i]!, blend);
    }
  }

  const meta = { env: dry.env, impacts: dry.impacts, peakSec: dry.peakSec, durationSec: dry.durationSec, seed: 9173 };
  const busL = new Float32Array(n);
  const busR = new Float32Array(n);
  let sends = 0;
  wired.forEach((wt, idx) => {
    const fx = TRAIT_AUDIO_FX[wt.traitId];
    if (!fx) return;
    const ctx = {
      midL,
      midR,
      coreL,
      coreR,
      subL,
      subR,
      meta: { ...meta, seed: meta.seed + idx * 131 },
      elemKit: wt.elementId ? getElementKit(wt.elementId) : null,
      params: wt.params || {},
    };
    if (fx.kind === "insert") {
      fx.apply(ctx);
      return;
    }
    const out = fx.apply(ctx);
    if (!out) return;
    sends++;
    const g = out.gain ?? 0.55;
    for (let i = 0; i < n; i++) {
      busL[i] = busL[i]! + out.L[i]! * g;
      busR[i] = busR[i]! + out.R[i]! * g;
    }
  });

  if (elementIds.length) {
    const bed = 0.2 / Math.sqrt(elementIds.length);
    const hit = 0.34 / Math.sqrt(elementIds.length);
    elementIds.forEach((id, idx) => {
      const kit = getElementKit(id);
      if (!kit) return;
      addEnvelopeFollowedBed(busL, busR, kit, dry.env, bed, idx * 0.37);
      addElementImpactHits(busL, busR, kit, dry.impacts, hit, meta.seed + 777 + idx * 53);
    });
  }

  const comp = 1 / Math.sqrt(Math.max(1, sends * 0.72 + elementIds.length * 0.25));
  for (const im of dry.impacts) {
    if (im.strength >= 0.7) duckRegion(busL, busR, im.t, Math.min(dry.durationSec, im.t + 0.032), 0.34, SR);
  }
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = subL[i]! * 1.02 + coreL[i]! * 0.92 + busL[i]! * comp;
    R[i] = subR[i]! * 1.02 + coreR[i]! * 0.92 + busR[i]! * comp;
  }
  masterLimit(L, R, 0.92);
  return { L, R };
}

export const MAX_DRY_STEM_CACHE = 24;

export interface DryStemCacheStats {
  size: number;
  maxSize: number;
  hits: number;
  misses: number;
  bypasses: number;
}

interface DryStemCacheEntry {
  stem: DryStemResult;
  dryPeaks: Float32Array;
}

const dryStemCache = new Map<string, DryStemCacheEntry>();
let dryStemCacheHits = 0;
let dryStemCacheMisses = 0;
let dryStemCacheBypasses = 0;

export function clearDryStemCache(): void {
  dryStemCache.clear();
  dryStemCacheHits = 0;
  dryStemCacheMisses = 0;
  dryStemCacheBypasses = 0;
}

export function getDryStemCacheStats(): DryStemCacheStats {
  return {
    size: dryStemCache.size,
    maxSize: MAX_DRY_STEM_CACHE,
    hits: dryStemCacheHits,
    misses: dryStemCacheMisses,
    bypasses: dryStemCacheBypasses,
  };
}

function cloneDryStem(stem: DryStemResult): DryStemResult {
  const stereo = cloneStereo(stem);
  return {
    ...stereo,
    impacts: stem.impacts.map((im) => ({ t: im.t, strength: im.strength })),
    peakSec: stem.peakSec,
    env: {
      data: new Float32Array(stem.env.data),
      hop: stem.env.hop,
      sr: stem.env.sr,
    },
  };
}

function optNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Compute a canonical cache key for buildDryStem covering every input it reads
 * (durationSec, SR, stage dims, materialKey, seed, layer kind/body/texture/archetype/width.peak,
 * and exact ordered per-frame telemetry). Returns null to bypass caching whenever any active
 * body or texture defines a custom JS audio callback (`synthAudio` or `audioFx`).
 */
export function computeDryStemCacheKey(
  render: RenderClipResult,
  project: CompiledVfxProject,
  registry: VfxAssetRegistry,
): string | null {
  for (const layer of project.layers) {
    if (layer.hidden) continue;
    const isBody = layer.kind === "body";
    const srcAsset = isBody ? registry.get("body", layer.bodyId) : registry.get("texture", layer.textureId);
    const raw = srcAsset as { audioFx?: unknown; synthAudio?: unknown } | null;
    if (typeof raw?.synthAudio === "function" || typeof raw?.audioFx === "function") {
      return null;
    }
  }

  const byLayer = new Map<string, VfxTelemetry[]>();
  for (const t of render.telemetry) {
    const id = t.layerId || "";
    let list = byLayer.get(id);
    if (!list) {
      list = [];
      byLayer.set(id, list);
    }
    list.push(t);
  }

  const fps = render.fps;
  const durationSec = render.frameCount / fps + 0.55;
  const layerSigs: unknown[] = [];

  for (const [layerId, rawList] of byLayer) {
    const layer = project.layers.find((l) => l.id === layerId);
    if (!layer || !rawList.length) continue;
    const isBody = layer.kind === "body";
    const srcAsset = isBody ? registry.get("body", layer.bodyId) : registry.get("texture", layer.textureId);
    const raw = srcAsset as {
      audioFx?: unknown;
      synthAudio?: unknown;
      archetype?: string;
      audioKit?: string;
    } | null;
    if (typeof raw?.synthAudio === "function" || typeof raw?.audioFx === "function") {
      return null;
    }

    const rawMat = srcAsset?.audio?.material || "";
    const materialKey =
      rawMat && Object.prototype.hasOwnProperty.call(MATERIALS, rawMat) ? rawMat : "steel";

    const sorted = [...rawList].sort((a, c) => (a.frame ?? 0) - (c.frame ?? 0));
    const teleSig = sorted.map((t) => {
      const ext = t as VfxTelemetry & { count?: number; cx?: number; cy?: number };
      return [
        t.frame ?? 0,
        optNum(t.energy),
        optNum(t.impact),
        optNum(t.head),
        optNum(t.tail),
        optNum(t.length),
        optNum(t.headX),
        optNum(t.headY),
        optNum(t.erode),
        optNum(t.maxWidth),
        optNum(t.width),
        optNum(t.area),
        optNum(t.speed),
        optNum(t.dirX),
        optNum(t.dirY),
        optNum(ext.count),
        optNum(ext.cx),
        optNum(ext.cy),
      ];
    });

    layerSigs.push([
      layerId,
      layer.kind,
      isBody ? (layer.bodyId ?? "") : (layer.textureId ?? ""),
      raw?.archetype ?? "",
      raw?.audioKit ?? "",
      materialKey,
      layer.seed ?? 0,
      optNum(layer.geometry?.width?.peak),
      teleSig,
    ]);
  }

  return JSON.stringify([SR, fps, render.frameCount, durationSec, render.width, render.height, layerSigs]);
}

function getOrBuildDryStem(
  render: RenderClipResult,
  project: CompiledVfxProject,
  registry: VfxAssetRegistry,
): { dry: DryStemResult; dryPeaks: Float32Array } {
  const key = computeDryStemCacheKey(render, project, registry);
  if (key === null) {
    dryStemCacheBypasses++;
    const dry = buildDryStem(render, project, registry);
    return { dry, dryPeaks: buildWavePeaks(dry.L, dry.R, 160) };
  }

  const cached = dryStemCache.get(key);
  if (cached) {
    // Promote entry to most-recently-used position
    dryStemCache.delete(key);
    dryStemCache.set(key, cached);
    dryStemCacheHits++;
    return {
      dry: cloneDryStem(cached.stem),
      dryPeaks: new Float32Array(cached.dryPeaks),
    };
  }

  dryStemCacheMisses++;
  const computed = buildDryStem(render, project, registry);
  const computedPeaks = buildWavePeaks(computed.L, computed.R, 160);
  if (dryStemCache.size >= MAX_DRY_STEM_CACHE) {
    const oldestKey = dryStemCache.keys().next().value;
    if (oldestKey !== undefined) dryStemCache.delete(oldestKey);
  }
  dryStemCache.set(key, { stem: computed, dryPeaks: computedPeaks });
  return {
    dry: cloneDryStem(computed),
    dryPeaks: new Float32Array(computedPeaks),
  };
}

export function bakeClipAudio(
  render: RenderClipResult,
  project: CompiledVfxProject,
  registry: VfxAssetRegistry,
): RenderClipAudioResult {
  const t0 = performance.now();
  const { dry, dryPeaks } = getOrBuildDryStem(render, project, registry);
  const wired: WiredAudioTrait[] = [];
  const elementIds = new Set<string>();
  const customAudioHooks: Array<{ fn: VfxAudioFxFn; params: Record<string, number>; seedOffset: number }> = [];
  const kitOf = (id: string) => registry.get("element", id)?.audioKit || id;

  for (const layer of project.layers) {
    if (layer.hidden) continue;
    if (layer.kind === "body" && layer.bodyId) {
      const bdef = registry.get("body", layer.bodyId);
      if (typeof bdef?.audioFx === "function") customAudioHooks.push({ fn: bdef.audioFx, params: {}, seedOffset: 17 });
    }
    if ((layer.kind === "ribbon" || layer.kind === "curve") && layer.textureId) {
      const tdef = registry.get("texture", layer.textureId);
      if (typeof tdef?.audioFx === "function") customAudioHooks.push({ fn: tdef.audioFx, params: {}, seedOffset: 29 });
    }
    if (layer.elementId) {
      const edef = registry.get("element", layer.elementId);
      if (typeof edef?.audioFx === "function") customAudioHooks.push({ fn: edef.audioFx, params: {}, seedOffset: 43 });
      elementIds.add(kitOf(layer.elementId));
    }
    for (const slot of layer.traits || []) {
      const def = registry.get("trait", slot.traitId);
      if (!def) continue;
      const elId = slot.elementId || layer.elementId || null;
      if (slot.elementId) elementIds.add(kitOf(slot.elementId));
      const p = traitParams(def, slot);
      if (typeof def.audioFx === "function" && !TRAIT_AUDIO_FX[slot.traitId]) {
        customAudioHooks.push({ fn: def.audioFx, params: p, seedOffset: 67 });
      }
      wired.push({
        instanceId: `${layer.id}:${slot.instanceId}`,
        traitId: slot.traitId,
        elementId: elId ? kitOf(elId) : null,
        params: p,
      });
    }
  }

  const wet = composeAudio(dry, wired, [...elementIds]);

  if (customAudioHooks.length) {
    const n = dry.len;
    const busL = new Float32Array(n);
    const busR = new Float32Array(n);
    let activeHooks = 0;
    customAudioHooks.forEach((h, idx) => {
      const cL = new Float32Array(n);
      const cR = new Float32Array(n);
      const seed = 9173 + idx * 197 + h.seedOffset;
      try {
        h.fn(cL, cR, {
          sr: SR,
          durationSec: dry.durationSec,
          impacts: dry.impacts,
          peakSec: dry.peakSec,
          env: dry.env,
          seed,
          rng: mulberry32(seed),
          params: h.params || {},
        });
        let peak = 0;
        for (let i = 0; i < n; i++) {
          const vl = Number.isFinite(cL[i]) ? clamp(cL[i]!, -2, 2) : 0;
          const vr = Number.isFinite(cR[i]) ? clamp(cR[i]!, -2, 2) : 0;
          cL[i] = vl;
          cR[i] = vr;
          const a = Math.max(Math.abs(vl), Math.abs(vr));
          if (a > peak) peak = a;
        }
        if (peak > 1e-4) {
          masterLimit(cL, cR, 0.85);
          for (let i = 0; i < n; i++) {
            busL[i] = busL[i]! + cL[i]!;
            busR[i] = busR[i]! + cR[i]!;
          }
          activeHooks++;
        }
      } catch {
        // Ignore broken custom audio hook
      }
    });
    if (activeHooks > 0) {
      const g = 0.65 / Math.sqrt(activeHooks);
      for (let i = 0; i < n; i++) {
        wet.L[i] = wet.L[i]! * 0.72 + busL[i]! * g;
        wet.R[i] = wet.R[i]! * 0.72 + busR[i]! * g;
      }
      masterLimit(wet.L, wet.R, 0.92);
    }
  }

  return {
    sampleRate: SR,
    durationSec: dry.durationSec,
    left: wet.L,
    right: wet.R,
    impacts: dry.impacts,
    dryL: dry.L,
    dryR: dry.R,
    wetL: wet.L,
    wetR: wet.R,
    dryPeaks,
    wetPeaks: buildWavePeaks(wet.L, wet.R, 160),
    bakeMs: performance.now() - t0,
  };
}

export function renderClipAudio(
  renderOrProject: RenderClipResult | CompiledVfxProject,
  projectOrRegistry: CompiledVfxProject | VfxAssetRegistry,
  maybeRegistry?: VfxAssetRegistry,
): RenderClipAudioResult {
  if ("frames" in renderOrProject && "telemetry" in renderOrProject) {
    return bakeClipAudio(renderOrProject, projectOrRegistry as CompiledVfxProject, maybeRegistry!);
  }
  const project = renderOrProject as CompiledVfxProject;
  const registry = projectOrRegistry as VfxAssetRegistry;
  const render = renderClip(project, registry);
  return bakeClipAudio(render, project, registry);
}
