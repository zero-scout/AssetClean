// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import {
  SR,
  biquadStereo,
  clamp,
  combStereo,
  createStereo,
  fbm1,
  lerp,
  masterLimit,
  mixStamp,
  mulberry32,
  type EnvelopeData,
} from "./dsp_core";

const TWO_PI = Math.PI * 2;

export interface ElementAudioKit {
  id: string;
  audioTag: string;
  pitchDrift: number;
  loopL: Float32Array;
  loopR: Float32Array;
  hits: Array<{ L: Float32Array; R: Float32Array; len: number; sr: number }>;
  colorAudio: (L: Float32Array, R: Float32Array, intensity?: number) => { L: Float32Array; R: Float32Array };
}

const kitCache = new Map<string, ElementAudioKit>();

function makeSeamlessLoop(L: Float32Array, R: Float32Array, fadeSamples = 5200) {
  const n = L.length;
  const outLen = n - fadeSamples;
  const oL = new Float32Array(outLen);
  const oR = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    oL[i] = L[i]!;
    oR[i] = R[i]!;
  }
  for (let i = 0; i < fadeSamples; i++) {
    const u = i / fadeSamples;
    const wA = Math.sin(u * Math.PI * 0.5);
    const wB = Math.cos(u * Math.PI * 0.5);
    oL[i] = oL[i]! * wA + L[outLen + i]! * wB;
    oR[i] = oR[i]! * wA + R[outLen + i]! * wB;
  }
  return { L: oL, R: oR };
}

const KIT_BUILDERS: Record<string, () => ElementAudioKit> = {
  fire() {
    const rng = mulberry32(1001);
    const raw = createStereo(2.0);
    let brL = 0;
    let brR = 0;
    for (let i = 0; i < raw.len; i++) {
      const t = i / SR;
      const billow = 0.52 + 0.48 * fbm1(t * 6.2);
      const wnL = rng() * 2 - 1;
      const wnR = rng() * 2 - 1;
      brL = brL * 0.945 + wnL * 0.14;
      brR = brR * 0.945 + wnR * 0.14;
      raw.L[i] = brL * 2.4 * billow;
      raw.R[i] = brR * 2.4 * billow;
    }
    let f = biquadStereo(raw.L, raw.R, "highpass", 320, 0.7);
    f = biquadStereo(f.L, f.R, "lowpass", 2600, 0.75);
    for (let p = 0; p < 54; p++) {
      const pos = Math.floor(rng() * (raw.len - 320));
      const amp = lerp(0.28, 0.78, rng());
      const pan = rng() * 2 - 1;
      const dur = 35 + Math.floor(rng() * 85);
      const popHz = lerp(1600, 3800, rng());
      for (let k = 0; k < dur; k++) {
        const env = Math.exp(-k / (dur * 0.18));
        const cr = (Math.sin((TWO_PI * popHz * k) / SR) * 0.55 + (rng() * 2 - 1) * 0.45) * env * amp;
        f.L[pos + k] = f.L[pos + k]! + cr * (pan < 0 ? 1 : 0.4);
        f.R[pos + k] = f.R[pos + k]! + cr * (pan > 0 ? 1 : 0.4);
      }
    }
    const loop = makeSeamlessLoop(f.L, f.R);

    const hits = [0, 1, 2].map(v => {
      const h = createStereo(0.32);
      const hr = mulberry32(1100 + v * 37);
      for (let i = 0; i < h.len; i++) {
        const u = i / h.len;
        const flare = Math.min(1, i / (SR * 0.008)) * Math.exp(-u * 4.5);
        const pop = hr() < 0.012 * (1 - u) ? (hr() * 2 - 1) * 2.8 : 0;
        h.L[i] = ((hr() * 2 - 1) * 0.8 + pop) * flare;
        h.R[i] = ((hr() * 2 - 1) * 0.8 + pop) * flare;
      }
      const hf = biquadStereo(h.L, h.R, "bandpass", 950 + v * 180, 0.85);
      for (let i = 0; i < h.len; i++) {
        h.L[i] = Math.tanh(hf.L[i]! * 2.4 + h.L[i]! * 0.38);
        h.R[i] = Math.tanh(hf.R[i]! * 2.4 + h.R[i]! * 0.38);
      }
      return h;
    });

    return {
      id: "fire",
      audioTag: "炽焰过载 + 火星爆裂",
      pitchDrift: 1.03,
      loopL: loop.L,
      loopR: loop.R,
      hits,
      colorAudio(L, R, intensity = 1.0) {
        const n = L.length;
        const warm = biquadStereo(L, R, "peaking", 420, 0.9, 5.5 * intensity);
        const outL = new Float32Array(n);
        const outR = new Float32Array(n);
        const drive = 1 + 2.6 * intensity;
        for (let i = 0; i < n; i++) {
          const sL = Math.tanh((warm.L[i]! + 0.06 * intensity) * drive) - Math.tanh(0.06 * intensity * drive);
          const sR = Math.tanh((warm.R[i]! + 0.06 * intensity) * drive) - Math.tanh(0.06 * intensity * drive);
          outL[i] = lerp(L[i]!, sL * 0.82, clamp(intensity * 0.85));
          outR[i] = lerp(R[i]!, sR * 0.82, clamp(intensity * 0.85));
        }
        return { L: outL, R: outR };
      },
    };
  },

  ice() {
    const rng = mulberry32(2002);
    const raw = createStereo(2.0);
    let brL = 0;
    let brR = 0;
    for (let i = 0; i < raw.len; i++) {
      const t = i / SR;
      const shimmer = 0.52 + 0.48 * Math.sin(TWO_PI * 2.1 * t + fbm1(t * 3.5) * 2.5);
      brL = brL * 0.88 + (rng() * 2 - 1) * 0.24;
      brR = brR * 0.88 + (rng() * 2 - 1) * 0.24;
      raw.L[i] = brL * shimmer * 0.42;
      raw.R[i] = brR * shimmer * 0.42;
    }
    const f = biquadStereo(raw.L, raw.R, "bandpass", 3100, 1.8);
    const crystalHz = [2637, 3136, 3951, 4698, 5274, 6271];
    for (let c = 0; c < 42; c++) {
      const pos = Math.floor(rng() * (raw.len - 2600));
      const hz = crystalHz[Math.floor(rng() * crystalHz.length)]! * lerp(0.96, 1.04, rng());
      const pan = rng() * 2 - 1;
      const dur = 1200 + Math.floor(rng() * 1400);
      for (let k = 0; k < dur; k++) {
        const env = Math.min(1, k / 25) * Math.exp(-k / (dur * 0.25));
        const s = (Math.sin((TWO_PI * hz * k) / SR) + 0.4 * Math.sin((TWO_PI * hz * 1.414 * k) / SR)) * env * 0.34;
        f.L[pos + k] = f.L[pos + k]! + s * (pan < 0 ? 1 : 0.4);
        f.R[pos + k] = f.R[pos + k]! + s * (pan > 0 ? 1 : 0.4);
      }
    }
    const loop = makeSeamlessLoop(f.L, f.R);

    const hits = [0, 1, 2].map(v => {
      const h = createStereo(0.32);
      const hr = mulberry32(2200 + v * 53);
      for (let sh = 0; sh < 14; sh++) {
        const delay = Math.floor(hr() * 0.065 * SR);
        const hz = lerp(2100, 7800, hr());
        const dur = Math.floor(lerp(0.035, 0.16, hr()) * SR);
        const pan = hr() * 2 - 1;
        for (let k = 0; k < dur && delay + k < h.len; k++) {
          const env = Math.min(1, k / 12) * Math.exp(-k / (dur * 0.24));
          const sig =
            (Math.sin((TWO_PI * hz * k) / SR) +
              0.55 * Math.sin((TWO_PI * hz * 1.58 * k) / SR) +
              (hr() * 2 - 1) * 0.35 * Math.exp(-k / 45)) *
            env *
            0.42;
          h.L[delay + k] = h.L[delay + k]! + sig * (1 - Math.max(0, pan) * 0.5);
          h.R[delay + k] = h.R[delay + k]! + sig * (1 + Math.min(0, pan) * 0.5);
        }
      }
      const hp = biquadStereo(h.L, h.R, "highpass", 1400, 0.8);
      return { L: hp.L, R: hp.R, len: h.len, sr: SR };
    });

    return {
      id: "ice",
      audioTag: "晶体梳状共振 + 碎冰脆裂",
      pitchDrift: 1.07,
      loopL: loop.L,
      loopR: loop.R,
      hits,
      colorAudio(L, R, intensity = 1.0) {
        const c1 = combStereo(L, R, 3.6, 0.62 * intensity, 0.58 * intensity);
        const c2 = combStereo(c1.L, c1.R, 6.3, 0.48 * intensity, 0.42 * intensity);
        return biquadStereo(c2.L, c2.R, "highshelf", 3400, 0.8, 7.5 * intensity);
      },
    };
  },

  thunder() {
    const rng = mulberry32(3003);
    const raw = createStereo(2.0);
    for (let i = 0; i < raw.len; i++) {
      const t = i / SR;
      const gate = fbm1(t * 28) > 0.36 ? 1 : 0.18;
      const buzz = Math.tanh(
        (Math.sin(TWO_PI * 120 * t) + 0.6 * Math.sin(TWO_PI * 240 * t) + 0.5 * Math.sin(TWO_PI * 660 * t)) * 3.2,
      );
      const staticL = (rng() * 2 - 1) * 0.65;
      const staticR = (rng() * 2 - 1) * 0.65;
      raw.L[i] = (buzz * 0.35 + staticL) * gate;
      raw.R[i] = (buzz * 0.35 + staticR) * gate;
    }
    const f = biquadStereo(raw.L, raw.R, "bandpass", 2600, 1.15);
    for (let z = 0; z < 32; z++) {
      const pos = Math.floor(rng() * (raw.len - 600));
      const pan = rng() * 2 - 1;
      for (let k = 0; k < 280; k++) {
        const env = Math.exp(-k / 42);
        const s = Math.tanh((rng() * 2 - 1) * 3.5) * env * 0.95;
        f.L[pos + k] = f.L[pos + k]! + s * (pan < 0 ? 1 : 0.35);
        f.R[pos + k] = f.R[pos + k]! + s * (pan > 0 ? 1 : 0.35);
      }
    }
    const loop = makeSeamlessLoop(f.L, f.R);

    const hits = [0, 1, 2].map(v => {
      const h = createStereo(0.3);
      const hr = mulberry32(3300 + v * 61);
      for (let i = 0; i < h.len; i++) {
        const t = i / SR;
        const u = i / h.len;
        const crack = Math.exp(-t * 85) * 1.4;
        const arc = Math.exp(-t * 14) * (0.5 + 0.5 * Math.sign(Math.sin(TWO_PI * (95 + v * 15) * t)));
        const z = Math.tanh(
          ((hr() * 2 - 1) * (crack + arc * 0.65) + Math.sin(TWO_PI * (2400 * Math.exp(-u * 3)) * t) * 0.45 * crack) *
            2.5,
        );
        h.L[i] = z;
        h.R[i] = z * (v % 2 === 0 ? 0.92 : 1.0);
      }
      const res = biquadStereo(h.L, h.R, "highpass", 650, 0.75);
      return { L: res.L, R: res.R, len: h.len, sr: SR };
    });

    return {
      id: "thunder",
      audioTag: "高压斩波电弧 + 雷鞭脆击",
      pitchDrift: 1.04,
      loopL: loop.L,
      loopR: loop.R,
      hits,
      colorAudio(L, R, intensity = 1.0) {
        const n = L.length;
        const bite = biquadStereo(L, R, "peaking", 3100, 1.3, 6.5 * intensity);
        const outL = new Float32Array(n);
        const outR = new Float32Array(n);
        let amNoise = 0.5;
        for (let i = 0; i < n; i++) {
          const t = i / SR;
          if ((i & 15) === 0) amNoise = fbm1(t * 24);
          const am = 1 - 0.36 * intensity * (0.5 + 0.5 * Math.sin(TWO_PI * 72 * t + amNoise * 5));
          const cL = clamp(bite.L[i]! * (1 + 2.4 * intensity), -0.82, 0.82) * am;
          const cR = clamp(bite.R[i]! * (1 + 2.4 * intensity), -0.82, 0.82) * am;
          outL[i] = lerp(L[i]!, cL, clamp(intensity * 0.82));
          outR[i] = lerp(R[i]!, cR, clamp(intensity * 0.82));
        }
        return { L: outL, R: outR };
      },
    };
  },

  venom() {
    const rng = mulberry32(4004);
    const raw = createStereo(2.0);
    for (let i = 0; i < raw.len; i++) {
      raw.L[i] = (rng() * 2 - 1) * 0.32;
      raw.R[i] = (rng() * 2 - 1) * 0.32;
    }
    const f = biquadStereo(raw.L, raw.R, "bandpass", 4200, 1.4);
    for (let b = 0; b < 58; b++) {
      const pos = Math.floor(rng() * (raw.len - 2200));
      const f0 = lerp(240, 620, rng());
      const f1 = f0 * lerp(2.1, 3.4, rng());
      const dur = Math.floor(lerp(0.018, 0.048, rng()) * SR);
      const pan = rng() * 2 - 1;
      let ph = 0;
      for (let k = 0; k < dur; k++) {
        const u = k / dur;
        const hz = f0 * Math.pow(f1 / f0, u * u);
        ph += (TWO_PI * hz) / SR;
        const env = Math.sin(u * Math.PI) * 0.52;
        const s = Math.sin(ph) * env;
        f.L[pos + k] = f.L[pos + k]! + s * (1 - Math.max(0, pan) * 0.5);
        f.R[pos + k] = f.R[pos + k]! + s * (1 + Math.min(0, pan) * 0.5);
      }
    }
    const loop = makeSeamlessLoop(f.L, f.R);

    const hits = [0, 1, 2].map(v => {
      const h = createStereo(0.32);
      const hr = mulberry32(4400 + v * 71);
      let lp = 0;
      let bp = 0;
      for (let i = 0; i < h.len; i++) {
        const u = i / h.len;
        const freq = lerp(1900, 420, Math.pow(u, 0.55));
        const fc = clamp(2 * Math.sin((Math.PI * freq) / SR), 0.02, 1.2);
        const wn = hr() * 2 - 1;
        const hp = wn - lp - 0.28 * bp;
        bp += fc * hp;
        lp += fc * bp;
        const env = Math.min(1, i / 120) * Math.exp(-u * 3.8);
        h.L[i] = bp * env * 1.45;
        h.R[i] = bp * env * 1.35;
      }
      for (let bb = 0; bb < 5; bb++) {
        const off = Math.floor(hr() * 0.14 * SR);
        const bf = lerp(340, 740, hr());
        let ph = 0;
        for (let k = 0; k < 1400 && off + k < h.len; k++) {
          const u = k / 1400;
          ph += (TWO_PI * bf * (1 + u * 2.1)) / SR;
          const s = Math.sin(ph) * Math.sin(u * Math.PI) * 0.45;
          h.L[off + k] = h.L[off + k]! + s;
          h.R[off + k] = h.R[off + k]! + s;
        }
      }
      return h;
    });

    return {
      id: "venom",
      audioTag: "酸腐共鸣移相 + 冒泡嘶蚀",
      pitchDrift: 0.91,
      loopL: loop.L,
      loopR: loop.R,
      hits,
      colorAudio(L, R, intensity = 1.0) {
        const n = L.length;
        const outL = new Float32Array(n);
        const outR = new Float32Array(n);
        let lpL = 0;
        let bpL = 0;
        let lpR = 0;
        let bpR = 0;
        for (let i = 0; i < n; i++) {
          const t = i / SR;
          const lfo = 0.5 + 0.5 * Math.sin(TWO_PI * 7.5 * t);
          const freq = lerp(420, 2150, lfo);
          const fc = clamp(2 * Math.sin((Math.PI * freq) / SR), 0.02, 1.2);
          const damp = 0.34;
          const hpL = L[i]! - lpL - damp * bpL;
          bpL += fc * hpL;
          lpL += fc * bpL;
          const hpR = R[i]! - lpR - damp * bpR;
          bpR += fc * hpR;
          lpR += fc * bpR;
          outL[i] = lerp(L[i]!, bpL * 1.35 + L[i]! * 0.32, clamp(intensity * 0.85));
          outR[i] = lerp(R[i]!, bpR * 1.35 + R[i]! * 0.32, clamp(intensity * 0.85));
        }
        return { L: outL, R: outR };
      },
    };
  },

  void() {
    const rng = mulberry32(5005);
    const raw = createStereo(2.0);
    for (let i = 0; i < raw.len; i++) {
      const t = i / SR;
      const mod = Math.sin(TWO_PI * 64 * t + 2.5 * Math.sin(TWO_PI * 1.8 * t));
      const airy = (rng() * 2 - 1) * 0.25 * (0.6 + 0.4 * Math.sin(TWO_PI * 3.1 * t));
      const hollow = Math.sin(TWO_PI * 212 * t) * Math.sin(TWO_PI * 77 * t) * 0.55;
      raw.L[i] = hollow + mod * 0.22 + airy;
      raw.R[i] = hollow * Math.cos(TWO_PI * 1.2 * t) - mod * 0.22 + airy;
    }
    const f = biquadStereo(raw.L, raw.R, "bandpass", 560, 1.2);
    const loop = makeSeamlessLoop(f.L, f.R);

    const hits = [0, 1, 2].map(v => {
      const h = createStereo(0.34);
      let ph = 0;
      for (let i = 0; i < h.len; i++) {
        const t = i / SR;
        const u = i / h.len;
        const freq = lerp(740 + v * 90, 95, Math.pow(u, 0.65));
        ph += (TWO_PI * freq) / SR;
        const ring = Math.sin(TWO_PI * 82 * t);
        const env = Math.pow(Math.sin(u * Math.PI), 0.7) * Math.exp(-u * 2.2);
        const s = Math.tanh((Math.sin(ph) * (0.5 + 0.5 * ring) + 0.35 * Math.sin(ph * 0.5)) * 1.8) * env;
        h.L[i] = s;
        h.R[i] = s * Math.cos(u * Math.PI * 0.7);
      }
      return h;
    });

    return {
      id: "void",
      audioTag: "深渊环形调制 + 降调扭曲",
      pitchDrift: 0.79,
      loopL: loop.L,
      loopR: loop.R,
      hits,
      colorAudio(L, R, intensity = 1.0) {
        const n = L.length;
        const outL = new Float32Array(n);
        const outR = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const t = i / SR;
          const rmL = Math.sin(TWO_PI * (76 + 18 * Math.sin(TWO_PI * 2.1 * t)) * t);
          const rmR = Math.sin(TWO_PI * (81 + 18 * Math.cos(TWO_PI * 2.1 * t)) * t);
          const downIdx = Math.min(n - 1, Math.floor(i * 0.78));
          const vL = L[i]! * (0.45 + 0.65 * rmL) + L[downIdx]! * 0.45;
          const vR = R[i]! * (0.45 + 0.65 * rmR) + R[downIdx]! * 0.45;
          outL[i] = lerp(L[i]!, vL, clamp(intensity * 0.85));
          outR[i] = lerp(R[i]!, vR, clamp(intensity * 0.85));
        }
        return biquadStereo(outL, outR, "peaking", 680, 1.1, -4.5 * intensity);
      },
    };
  },

  holy() {
    const rng = mulberry32(6006);
    const raw = createStereo(2.0);
    const freqs = [587.33, 880.0, 1318.51, 1479.98, 2349.32];
    for (let i = 0; i < raw.len; i++) {
      const t = i / SR;
      let sL = 0;
      let sR = 0;
      for (let k = 0; k < freqs.length; k++) {
        const w = Math.sin(TWO_PI * freqs[k]! * t + k * 0.9) * (0.28 / (k * 0.35 + 1));
        const pan = Math.sin(TWO_PI * (0.8 + k * 0.3) * t);
        sL += w * (0.65 - pan * 0.35);
        sR += w * (0.65 + pan * 0.35);
      }
      const air = (rng() * 2 - 1) * 0.08;
      raw.L[i] = sL + air;
      raw.R[i] = sR + air;
    }
    const f = biquadStereo(raw.L, raw.R, "highpass", 450, 0.7);
    const loop = makeSeamlessLoop(f.L, f.R);

    const hits = [0, 1, 2].map(v => {
      const h = createStereo(0.36);
      const base = [880, 1174.66, 1318.51][v]!;
      const chord = [1, 1.5, 2.0, 2.5];
      for (let i = 0; i < h.len; i++) {
        const t = i / SR;
        const att = Math.min(1, i / 90);
        let sL = 0;
        let sR = 0;
        for (let c = 0; c < chord.length; c++) {
          const env = Math.exp(-t * (6.5 + c * 2.2));
          const tone = Math.sin(TWO_PI * base * chord[c]! * t) * env * (0.42 / (c * 0.3 + 1));
          sL += tone * (c % 2 === 0 ? 1.0 : 0.55);
          sR += tone * (c % 2 === 1 ? 1.0 : 0.55);
        }
        h.L[i] = sL * att;
        h.R[i] = sR * att;
      }
      return h;
    });

    return {
      id: "holy",
      audioTag: "五度/八度圣辉泛音 + 金钟星芒",
      pitchDrift: 1.12,
      loopL: loop.L,
      loopR: loop.R,
      hits,
      colorAudio(L, R, intensity = 1.0) {
        const n = L.length;
        const outL = new Float32Array(n);
        const outR = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const i5 = Math.floor((i * 1.5) % n);
          const i8 = Math.floor((i * 2.0) % n);
          outL[i] = L[i]! * 0.72 + (L[i5]! * 0.3 + R[i8]! * 0.24) * intensity;
          outR[i] = R[i]! * 0.72 + (R[i5]! * 0.3 + L[i8]! * 0.24) * intensity;
        }
        const comb = combStereo(outL, outR, 8.2, 0.45 * intensity, 0.38 * intensity);
        return biquadStereo(comb.L, comb.R, "highshelf", 4000, 0.7, 5.0 * intensity);
      },
    };
  },
};

export function getElementKit(elemId: string | null | undefined): ElementAudioKit | null {
  if (!elemId) return null;
  if (kitCache.has(elemId)) return kitCache.get(elemId)!;
  const builder = KIT_BUILDERS[elemId];
  if (!builder) return null;
  const kit = builder();
  kitCache.set(elemId, kit);
  return kit;
}

export function addEnvelopeFollowedBed(
  dstL: Float32Array,
  dstR: Float32Array,
  kit: ElementAudioKit | null,
  envObj: EnvelopeData,
  gain = 0.35,
  phaseOffsetSec = 0,
): void {
  if (!kit) return;
  const n = dstL.length;
  const loopLen = kit.loopL.length;
  const envData = envObj.data;
  const envLen = envData.length;
  if (n === 0 || loopLen === 0 || envLen === 0) return;

  const hop = Math.max(1, envObj.hop);
  const invHop = 1 / hop;
  let off = Math.floor(phaseOffsetSec * SR) % loopLen;
  if (off < 0) off += loopLen;

  // Precompute Math.pow(e, 0.78) * gain once per envelope bucket instead of per audio sample
  const bucketShape = new Float32Array(envLen);
  for (let b = 0; b < envLen; b++) {
    const eb = envData[b]!;
    bucketShape[b] = eb > 0 ? Math.pow(eb, 0.78) * gain : 0;
  }

  const loopL = kit.loopL;
  const loopR = kit.loopR;
  const lastBucket = envLen - 1;

  let i = 0;
  while (i < n) {
    const f = i * invHop;
    const b0 = f < 0 ? 0 : f >= lastBucket ? lastBucket : f | 0;
    const b1 = b0 < lastBucket ? b0 + 1 : lastBucket;
    const segEnd = b0 < lastBucket ? Math.min(n, Math.max(i + 1, Math.ceil((b0 + 1) * hop))) : n;
    const e0 = envData[b0]!;
    const e1 = envData[b1]!;

    if (e0 < 0.03 && e1 < 0.03) {
      i = segEnd;
      continue;
    }

    const s0 = bucketShape[b0]!;
    const s1 = bucketShape[b1]!;
    const dShape = s1 - s0;
    let li = (i + off) % loopLen;

    if (e0 >= 0.03 && e1 >= 0.03) {
      for (; i < segEnd; i++) {
        const frac = i * invHop - b0;
        const shape = s0 + dShape * frac;
        dstL[i] = dstL[i]! + loopL[li]! * shape;
        dstR[i] = dstR[i]! + loopR[li]! * shape;
        if (++li === loopLen) li = 0;
      }
    } else {
      const dE = e1 - e0;
      for (; i < segEnd; i++) {
        const frac = i * invHop - b0;
        if (e0 + dE * frac >= 0.03) {
          const shape = s0 + dShape * frac;
          dstL[i] = dstL[i]! + loopL[li]! * shape;
          dstR[i] = dstR[i]! + loopR[li]! * shape;
        }
        if (++li === loopLen) li = 0;
      }
    }
  }
}

export function addElementImpactHits(
  dstL: Float32Array,
  dstR: Float32Array,
  kit: ElementAudioKit | null,
  impacts: Array<{ t: number; strength: number }>,
  gain = 0.55,
  seed = 42,
  panBias = 0,
): void {
  if (!kit || !impacts?.length) return;
  const rng = mulberry32(seed);
  for (let idx = 0; idx < impacts.length; idx++) {
    const imp = impacts[idx]!;
    const hit = kit.hits[idx % kit.hits.length]!;
    const pitch = lerp(0.92, 1.09, rng());
    const pan = clamp(panBias + (rng() - 0.5) * 0.45, -0.85, 0.85);
    mixStamp(dstL, dstR, hit.L, hit.R, imp.t, gain * (0.45 + 0.55 * imp.strength), pan, pitch, SR);
  }
}

export function renderElementAudition(elemId: string) {
  const kit = getElementKit(elemId);
  if (!kit) return null;
  const b = createStereo(0.75);
  for (let i = 0; i < b.len; i++) {
    const u = i / b.len;
    const env = Math.min(1, u * 10) * Math.pow(1 - u, 0.85);
    const li = i % kit.loopL.length;
    b.L[i] = b.L[i]! + kit.loopL[li]! * env * 0.78;
    b.R[i] = b.R[i]! + kit.loopR[li]! * env * 0.78;
  }
  mixStamp(b.L, b.R, kit.hits[0]!.L, kit.hits[0]!.R, 0.06, 0.88, 0, 1.0, SR);
  masterLimit(b.L, b.R, 0.9);
  return b;
}
