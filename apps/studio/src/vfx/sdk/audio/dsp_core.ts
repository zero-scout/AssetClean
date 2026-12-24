// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

export const SR = 44100;
const TWO_PI = Math.PI * 2;

export interface StereoBuffer {
  L: Float32Array;
  R: Float32Array;
  len: number;
  sr: number;
  durationSec: number;
}

export interface EnvelopeData {
  data: Float32Array;
  hop: number;
  sr: number;
}

export function clamp(v: number, lo = 0, hi = 1): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createStereo(durationSec: number, sr = SR): StereoBuffer {
  const len = Math.max(1, Math.ceil(durationSec * sr));
  return { L: new Float32Array(len), R: new Float32Array(len), len, sr, durationSec };
}

export function cloneStereo(buf: StereoBuffer): StereoBuffer {
  return {
    L: new Float32Array(buf.L),
    R: new Float32Array(buf.R),
    len: buf.len,
    sr: buf.sr,
    durationSec: buf.durationSec,
  };
}

function hash1(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export function fbm1(x: number, _seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let o = 0; o < 4; o++) {
    const i = Math.floor(x * freq);
    const f = x * freq - i;
    const u = f * f * (3 - 2 * f);
    sum += amp * lerp(hash1(i), hash1(i + 1), u);
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

export type BiquadType = "lowpass" | "highpass" | "bandpass" | "peaking" | "highshelf" | "lowshelf";

export function biquadMono(
  input: Float32Array,
  type: BiquadType,
  freqHz: number,
  Q = 0.707,
  gainDb = 0,
  sr = SR,
): Float32Array {
  const n = input.length;
  const out = new Float32Array(n);
  const fc = clamp(freqHz, 20, sr * 0.45);
  const w0 = (TWO_PI * fc) / sr;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = sinw / (2 * Math.max(0.1, Q));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;
  if (type === "lowpass") {
    b0 = (1 - cosw) * 0.5;
    b1 = 1 - cosw;
    b2 = (1 - cosw) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosw;
    a2 = 1 - alpha;
  } else if (type === "highpass") {
    b0 = (1 + cosw) * 0.5;
    b1 = -(1 + cosw);
    b2 = (1 + cosw) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosw;
    a2 = 1 - alpha;
  } else if (type === "bandpass") {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosw;
    a2 = 1 - alpha;
  } else if (type === "peaking") {
    b0 = 1 + alpha * A;
    b1 = -2 * cosw;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw;
    a2 = 1 - alpha / A;
  } else if (type === "highshelf") {
    const sq = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosw + sq);
    b1 = -2 * A * (A - 1 + (A + 1) * cosw);
    b2 = A * (A + 1 + (A - 1) * cosw - sq);
    a0 = A + 1 - (A - 1) * cosw + sq;
    a1 = 2 * (A - 1 - (A + 1) * cosw);
    a2 = A + 1 - (A - 1) * cosw - sq;
  } else if (type === "lowshelf") {
    const sq = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosw + sq);
    b1 = 2 * A * (A - 1 - (A + 1) * cosw);
    b2 = A * (A + 1 - (A - 1) * cosw - sq);
    a0 = A + 1 + (A - 1) * cosw + sq;
    a1 = -2 * (A - 1 + (A + 1) * cosw);
    a2 = A + 1 + (A - 1) * cosw - sq;
  }

  const invA0 = 1 / a0;
  b0 *= invA0;
  b1 *= invA0;
  b2 *= invA0;
  a1 *= invA0;
  a2 *= invA0;

  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < n; i++) {
    const x = input[i]!;
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

export function biquadStereo(
  L: Float32Array,
  R: Float32Array,
  type: BiquadType,
  freqHz: number,
  Q = 0.707,
  gainDb = 0,
  sr = SR,
): { L: Float32Array; R: Float32Array } {
  return {
    L: biquadMono(L, type, freqHz, Q, gainDb, sr),
    R: biquadMono(R, type, freqHz, Q, gainDb, sr),
  };
}

export function crossoverSplit(L: Float32Array, R: Float32Array, cutHz = 180, sr = SR) {
  const n = L.length;
  const lowL = new Float32Array(n);
  const lowR = new Float32Array(n);
  const highL = new Float32Array(n);
  const highR = new Float32Array(n);
  const a = 1 - Math.exp((-TWO_PI * cutHz) / sr);
  let sL1 = 0;
  let sL2 = 0;
  let sR1 = 0;
  let sR2 = 0;
  for (let i = 0; i < n; i++) {
    sL1 += a * (L[i]! - sL1);
    sL2 += a * (sL1 - sL2);
    lowL[i] = sL2;
    highL[i] = L[i]! - sL2;

    sR1 += a * (R[i]! - sR1);
    sR2 += a * (sR1 - sR2);
    lowR[i] = sR2;
    highR[i] = R[i]! - sR2;
  }
  return { lowL, lowR, highL, highR };
}

export function combStereo(L: Float32Array, R: Float32Array, delayMs: number, feedback = 0.55, wet = 0.45, sr = SR) {
  const n = L.length;
  const dL = Math.max(4, Math.round((delayMs * sr) / 1000));
  const dR = Math.max(4, Math.round((delayMs * 1.07 * sr) / 1000));
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  const bufL = new Float32Array(dL);
  const bufR = new Float32Array(dR);
  let pL = 0;
  let pR = 0;
  const dry = 1 - wet * 0.45;
  for (let i = 0; i < n; i++) {
    const tapL = bufL[pL]!;
    bufL[pL] = L[i]! + tapL * feedback;
    pL = (pL + 1) % dL;
    outL[i] = L[i]! * dry + tapL * wet;

    const tapR = bufR[pR]!;
    bufR[pR] = R[i]! + tapR * feedback;
    pR = (pR + 1) % dR;
    outR[i] = R[i]! * dry + tapR * wet;
  }
  return { L: outL, R: outR };
}

export function mixStamp(
  dstL: Float32Array,
  dstR: Float32Array,
  srcL: Float32Array,
  srcR: Float32Array,
  offsetSec: number,
  gain = 1,
  pan = 0,
  pitch = 1,
  sr = SR,
): void {
  const start = Math.round(offsetSec * sr);
  const srcLen = srcL.length;
  const dstLen = dstL.length;
  const p = clamp(pan, -1, 1);
  const gL = gain * Math.cos(((p + 1) * Math.PI) * 0.25) * 1.414;
  const gR = gain * Math.sin(((p + 1) * Math.PI) * 0.25) * 1.414;
  const outSamples = Math.floor(srcLen / pitch);
  for (let i = 0; i < outSamples; i++) {
    const di = start + i;
    if (di < 0) continue;
    if (di >= dstLen) break;
    const pos = i * pitch;
    const idx = pos | 0;
    if (idx >= srcLen - 1) break;
    const frac = pos - idx;
    const sL = srcL[idx]! + (srcL[idx + 1]! - srcL[idx]!) * frac;
    const sR = srcR[idx]! + (srcR[idx + 1]! - srcR[idx]!) * frac;
    dstL[di] = dstL[di]! + sL * gL;
    dstR[di] = dstR[di]! + sR * gR;
  }
}

export function extractEnvelope(L: Float32Array, R: Float32Array, sr = SR, hop = 441): EnvelopeData {
  const frames = Math.max(1, Math.ceil(L.length / hop));
  const env = new Float32Array(frames);
  let peak = 1e-6;
  for (let f = 0; f < frames; f++) {
    const s0 = f * hop;
    const s1 = Math.min(L.length, s0 + hop);
    let sum = 0;
    for (let i = s0; i < s1; i++) {
      const m = (L[i]! + R[i]!) * 0.5;
      sum += m * m;
    }
    const rms = Math.sqrt(sum / Math.max(1, s1 - s0));
    env[f] = rms;
    if (rms > peak) peak = rms;
  }
  let cur = 0;
  for (let f = 0; f < frames; f++) {
    const v = clamp(env[f]! / peak, 0, 1);
    cur = v > cur ? lerp(cur, v, 0.72) : lerp(cur, v, 0.22);
    env[f] = cur;
  }
  return { data: env, hop, sr };
}

export function sampleEnvelope(envObj: EnvelopeData, sampleIdx: number): number {
  const f = sampleIdx / envObj.hop;
  const i0 = clamp(f | 0, 0, envObj.data.length - 1);
  const i1 = Math.min(envObj.data.length - 1, i0 + 1);
  return lerp(envObj.data[i0]!, envObj.data[i1]!, f - i0);
}

export function buildWavePeaks(L: Float32Array, R: Float32Array, bars = 96): Float32Array {
  const peaks = new Float32Array(bars);
  const n = L.length;
  const step = n / bars;
  for (let b = 0; b < bars; b++) {
    const s0 = Math.floor(b * step);
    const s1 = Math.min(n, Math.ceil((b + 1) * step));
    let mx = 0;
    for (let i = s0; i < s1; i += 2) {
      const v = Math.max(Math.abs(L[i]!), Math.abs(R[i]!));
      if (v > mx) mx = v;
    }
    peaks[b] = mx;
  }
  return peaks;
}

export function duckRegion(L: Float32Array, R: Float32Array, startSec: number, endSec: number, depth = 0.88, sr = SR): void {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const s1 = Math.min(L.length, Math.floor(endSec * sr));
  const span = Math.max(1, s1 - s0);
  for (let i = s0; i < s1; i++) {
    const u = (i - s0) / span;
    const dip = Math.sin(u * Math.PI);
    const g = 1 - depth * dip;
    L[i] = L[i]! * g;
    R[i] = R[i]! * g;
  }
}

export function addChestKick(
  L: Float32Array,
  R: Float32Array,
  t0: number,
  fStart = 480,
  fEnd = 46,
  dur = 0.24,
  gain = 0.9,
  drive = 2.4,
  pan = 0,
  sr = SR,
): void {
  const s0 = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  const gL = gain * (1 - Math.max(0, pan) * 0.4);
  const gR = gain * (1 + Math.min(0, pan) * 0.4);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const idx = s0 + i;
    if (idx < 0 || idx >= L.length) continue;
    const t = i / sr;
    const u = i / len;
    const freq = fEnd + (fStart - fEnd) * Math.exp(-t * 34);
    phase += (TWO_PI * freq) / sr;
    const env = Math.min(1, i / (sr * 0.0018)) * Math.exp(-u * 5.2);
    const raw = Math.sin(phase) + 0.25 * Math.sin(phase * 2);
    const sig = Math.tanh(raw * drive) * env;
    L[idx] = L[idx]! + sig * gL;
    R[idx] = R[idx]! + sig * gR;
  }
}

export function addSubCannon(
  L: Float32Array,
  R: Float32Array,
  t0: number,
  fStart = 64,
  fEnd = 28,
  dur = 0.85,
  gain = 0.85,
  sr = SR,
): void {
  const s0 = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const idx = s0 + i;
    if (idx < 0 || idx >= L.length) continue;
    const u = i / len;
    const freq = fEnd + (fStart - fEnd) * Math.exp(-u * 6.5);
    phase += (TWO_PI * freq) / sr;
    const env = Math.min(1, i / (sr * 0.004)) * Math.pow(1 - u, 1.85);
    const sig = Math.tanh(Math.sin(phase) * 1.9) * env * gain;
    L[idx] = L[idx]! + sig;
    R[idx] = R[idx]! + sig;
  }
}

export function addTransientCrack(
  L: Float32Array,
  R: Float32Array,
  t0: number,
  dur = 0.032,
  gain = 0.78,
  seed = 101,
  pan = 0,
  sr = SR,
): void {
  const rng = mulberry32(seed);
  const s0 = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  const gL = gain * (1 - Math.max(0, pan) * 0.45);
  const gR = gain * (1 + Math.min(0, pan) * 0.45);
  let prev = 0;
  for (let i = 0; i < len; i++) {
    const idx = s0 + i;
    if (idx < 0 || idx >= L.length) continue;
    const u = i / len;
    const env = Math.min(1, i / (sr * 0.0005)) * Math.exp(-u * 9.5);
    const wn = rng() * 2 - 1;
    const hp = wn - prev * 0.55;
    prev = wn;
    const sig = Math.tanh(hp * 2.2) * env;
    L[idx] = L[idx]! + sig * gL;
    R[idx] = R[idx]! + sig * gR;
  }
}

export function addSweptWhoosh(
  L: Float32Array,
  R: Float32Array,
  t0: number,
  dur: number,
  f0: number,
  f1: number,
  Q = 2.4,
  gain = 0.55,
  pan0 = 0,
  pan1 = 0,
  seed = 303,
  sr = SR,
): void {
  const rng = mulberry32(seed);
  const s0 = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  let lpL = 0;
  let bpL = 0;
  let lpR = 0;
  let bpR = 0;
  const damp = 1 / Math.max(0.7, Q);
  for (let i = 0; i < len; i++) {
    const idx = s0 + i;
    if (idx < 0 || idx >= L.length) continue;
    const u = i / len;
    const freq = f0 * Math.pow(f1 / Math.max(20, f0), u);
    const fCoeff = clamp(2 * Math.sin((Math.PI * clamp(freq, 40, sr * 0.38)) / sr), 0.005, 1.4);
    const env = Math.sin(u * Math.PI) * Math.pow(Math.sin(Math.min(1, u * 1.15) * Math.PI * 0.5), 0.6);

    const nL = rng() * 2 - 1;
    const hpL = nL - lpL - damp * bpL;
    bpL += fCoeff * hpL;
    lpL += fCoeff * bpL;

    const nR = rng() * 2 - 1;
    const hpR = nR - lpR - damp * bpR;
    bpR += fCoeff * hpR;
    lpR += fCoeff * bpR;

    const p = lerp(pan0, pan1, u);
    const gL = gain * env * Math.cos(((p + 1) * Math.PI) * 0.25) * 1.4;
    const gR = gain * env * Math.sin(((p + 1) * Math.PI) * 0.25) * 1.4;
    L[idx] = L[idx]! + bpL * gL;
    R[idx] = R[idx]! + bpR * gR;
  }
}

export function masterLimit(L: Float32Array, R: Float32Array, ceiling = 0.93): void {
  const n = L.length;
  let xL1 = 0;
  let yL1 = 0;
  let xR1 = 0;
  let yR1 = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const xL = Number.isFinite(L[i]) ? L[i]! : 0;
    const xR = Number.isFinite(R[i]) ? R[i]! : 0;
    const dL = xL - xL1 + 0.996 * yL1;
    xL1 = xL;
    yL1 = dL;
    const dR = xR - xR1 + 0.996 * yR1;
    xR1 = xR;
    yR1 = dR;
    L[i] = dL;
    R[i] = dR;
    const a = Math.max(Math.abs(dL), Math.abs(dR));
    if (a > peak) peak = a;
  }
  const normGain = peak > 1.35 ? 1.35 / peak : peak > 0.05 && peak < 0.55 ? Math.min(1.6, 0.72 / peak) : 1.0;
  const fadeOutSamples = Math.min(640, Math.floor(n * 0.03));
  for (let i = 0; i < n; i++) {
    let f = 1;
    if (i < 120) f = i / 120;
    else if (i > n - fadeOutSamples) f = (n - i) / fadeOutSamples;
    L[i] = Math.tanh(L[i]! * normGain * 1.08) * ceiling * f;
    R[i] = Math.tanh(R[i]! * normGain * 1.08) * ceiling * f;
  }
}

export function encodeStereoWavBlob(L: Float32Array, R: Float32Array, sr = SR): Blob {
  const n = L.length;
  const dataBytes = n * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 2, true);
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 4, true);
  dv.setUint16(32, 4, true);
  dv.setUint16(34, 16, true);
  writeStr(36, "data");
  dv.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < n; i++) {
    const sL = clamp(L[i]!, -1, 1);
    const sR = clamp(R[i]!, -1, 1);
    dv.setInt16(off, sL < 0 ? sL * 32768 : sL * 32767, true);
    dv.setInt16(off + 2, sR < 0 ? sR * 32768 : sR * 32767, true);
    off += 4;
  }
  return new Blob([buf], { type: "audio/wav" });
}
