import {
  computePcmFingerprint,
  extractWaveformPeaks,
  type ImmutableDryAudio,
  type StereoPcm,
} from "../audio/wav";
import {
  type ElementId,
  type ElementNodeState,
  type TraitId,
  type TraitNodeState,
} from "./types";

/**
 * 不可变干声 DSP 实时合成引擎（纯 PCM 管线，零 DOM 依赖）。
 *
 * 核心原则：
 * - 主体原始干声 dry.left / dry.right 绝对只读；
 * - 每次烘焙都复制一份新的工作缓冲，再按当前连线的特性及其注入元素叠加 DSP 链；
 * - 烘焙前后校验干声指纹，确保 100% 比特不变。
 */

export interface AudioBakeResult {
  pcm: StereoPcm;
  peaks: Float32Array;
  dryPeaks: Float32Array;
  audioMs: number;
  dryFingerprintBefore: string;
  dryFingerprintAfter: string;
  dryUnchanged: boolean;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fastTanh(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** 特性 1 DSP：残影拖尾（多抽头立体声残影延迟回声 + 元素声学包调制）。 */
function processAfterimageDsp(
  left: Float32Array,
  right: Float32Array,
  sr: number,
  intensity: number,
  elementId: ElementId | null,
  seed: number,
) {
  const len = left.length;
  const srcL = new Float32Array(left);
  const srcR = new Float32Array(right);
  const wetL = new Float32Array(len);
  const wetR = new Float32Array(len);
  const rand = mulberry32(seed ^ 0xa117);

  // 5 抽头非均匀立体声乒乓延迟（ms）
  const tapsMs = [58, 122, 196, 282, 380];
  const baseFeedback = 0.56 * intensity;

  for (let t = 0; t < tapsMs.length; t += 1) {
    const delaySamples = Math.floor((tapsMs[t]! / 1000) * sr);
    const gain = baseFeedback * Math.pow(0.68, t);
    const swap = (t & 1) === 1;
    const tapSrcL = swap ? srcR : srcL;
    const tapSrcR = swap ? srcL : srcR;
    // 随抽头递减的平滑低通系数
    const lpAlpha = Math.max(0.08, 0.52 - t * 0.085);
    let lpL = 0;
    let lpR = 0;

    if (elementId === "fire") {
      // 炽焰回声：暖管饱和过载 + 炽热火星微粒爆裂
      const drive = 2.6 + t * 0.35;
      const sparkProb = 0.008 * intensity;
      for (let i = delaySamples; i < len; i += 1) {
        lpL += lpAlpha * (tapSrcL[i - delaySamples]! - lpL);
        lpR += lpAlpha * (tapSrcR[i - delaySamples]! - lpR);
        if (Math.abs(lpL) < 1e-20) lpL = 0;
        if (Math.abs(lpR) < 1e-20) lpR = 0;
        let inL = fastTanh(lpL * drive) * 0.78;
        let inR = fastTanh(lpR * drive) * 0.78;
        if (Math.abs(inL) + Math.abs(inR) > 0.09 && rand() < sparkProb) {
          const spark = (rand() * 2 - 1) * 0.42 * gain;
          inL += spark;
          inR -= spark * 0.7;
        }
        wetL[i] = wetL[i]! + inL * gain;
        wetR[i] = wetR[i]! + inR * gain;
      }
    } else if (elementId === "ice") {
      // 霜雾幻影：高频晶铃谐振反射（复数相量零 Math.sin）
      const omega = (2 * Math.PI * (2480 + t * 420)) / sr;
      const dc = Math.cos(omega);
      const ds = Math.sin(omega);
      let re = 1;
      let im = 0;
      for (let i = delaySamples; i < len; i += 1) {
        const sL = tapSrcL[i - delaySamples]!;
        const sR = tapSrcR[i - delaySamples]!;
        lpL += lpAlpha * (sL - lpL);
        lpR += lpAlpha * (sR - lpR);
        if (Math.abs(lpL) < 1e-20) lpL = 0;
        if (Math.abs(lpR) < 1e-20) lpR = 0;
        const shimmer = im * 0.16 * (Math.abs(sL) + Math.abs(sR));
        const nr = re * dc - im * ds;
        im = re * ds + im * dc;
        re = nr;
        wetL[i] = wetL[i]! + (sL - lpL * 0.65 + shimmer) * gain;
        wetR[i] = wetR[i]! + (sR - lpR * 0.65 - shimmer * 0.85) * gain;
      }
    } else if (elementId === "lightning") {
      // 雷掣残影：环调电弧嗡鸣 + 静电闪跳
      const omega = (2 * Math.PI * (340 + t * 115)) / sr;
      const dc = Math.cos(omega);
      const ds = Math.sin(omega);
      let re = 1;
      let im = 0;
      for (let i = delaySamples; i < len; i += 1) {
        lpL += lpAlpha * (tapSrcL[i - delaySamples]! - lpL);
        lpR += lpAlpha * (tapSrcR[i - delaySamples]! - lpR);
        if (Math.abs(lpL) < 1e-20) lpL = 0;
        if (Math.abs(lpR) < 1e-20) lpR = 0;
        const mod = im >= 0 ? 1.0 : 0.2;
        const nr = re * dc - im * ds;
        im = re * ds + im * dc;
        re = nr;
        wetL[i] = wetL[i]! + lpL * mod * 1.18 * gain;
        wetR[i] = wetR[i]! + lpR * (1.2 - mod * 0.4) * 1.18 * gain;
      }
    } else if (elementId === "dark") {
      // 幽影回溯：深度低通暗涌 + 次谐波压暗
      const omega = (2 * Math.PI * 52) / sr;
      const dc = Math.cos(omega);
      const ds = Math.sin(omega);
      let re = 1;
      let im = 0;
      for (let i = delaySamples; i < len; i += 1) {
        lpL += lpAlpha * (tapSrcL[i - delaySamples]! - lpL);
        lpR += lpAlpha * (tapSrcR[i - delaySamples]! - lpR);
        if (Math.abs(lpL) < 1e-20) lpL = 0;
        if (Math.abs(lpR) < 1e-20) lpR = 0;
        const nr = re * dc - im * ds;
        im = re * ds + im * dc;
        re = nr;
        wetL[i] = wetL[i]! + lpL * (0.85 + 0.25 * im) * gain;
        wetR[i] = wetR[i]! + lpR * (0.85 + 0.25 * re) * gain;
      }
    } else {
      for (let i = delaySamples; i < len; i += 1) {
        lpL += lpAlpha * (tapSrcL[i - delaySamples]! - lpL);
        lpR += lpAlpha * (tapSrcR[i - delaySamples]! - lpR);
        if (Math.abs(lpL) < 1e-20) lpL = 0;
        if (Math.abs(lpR) < 1e-20) lpR = 0;
        wetL[i] = wetL[i]! + lpL * gain;
        wetR[i] = wetR[i]! + lpR * gain;
      }
    }
  }

  // 火元素附加微弱热浪爆燃声学包
  if (elementId === "fire") {
    let roar = 0;
    for (let i = 0; i < len; i += 1) {
      const env = Math.max(Math.abs(wetL[i]!), Math.abs(wetR[i]!));
      roar += 0.045 * ((rand() * 2 - 1) - roar);
      const fireBed = roar * env * 0.75 * intensity;
      wetL[i] = wetL[i]! + fireBed;
      wetR[i] = wetR[i]! + fireBed * 0.92;
    }
  }

  for (let i = 0; i < len; i += 1) {
    left[i] = left[i]! + wetL[i]!;
    right[i] = right[i]! + wetR[i]!;
  }
}

/** 特性 2 DSP：空间故障撕裂（微切片卡顿 Stutter + 降采样 / 位深压碎 Bitcrusher）。 */
function processGlitchDsp(
  left: Float32Array,
  right: Float32Array,
  sr: number,
  intensity: number,
  impactSample: number,
  elementId: ElementId | null,
  seed: number,
) {
  const len = left.length;
  const srcL = new Float32Array(left);
  const srcR = new Float32Array(right);
  const rand = mulberry32(seed ^ 0x91c4);

  // 1) 微切片卡顿重复（每 22~34ms 概率抓取一小段覆盖重复 2 次，命中点附近更密集）
  const sliceLen = Math.max(256, Math.floor(0.024 * sr));
  const windowHalf = Math.floor(0.24 * sr);
  const darkStep = elementId === "dark" ? 0.72 : 1;
  for (let pos = 0; pos + sliceLen * 2 < len; pos += sliceLen) {
    const nearImpact = Math.abs(pos - impactSample) < windowHalf;
    const prob = (nearImpact ? 0.55 : 0.24) * intensity;
    if (rand() < prob) {
      const hold = Math.max(128, Math.floor(sliceLen * (0.45 + rand() * 0.5)));
      const stereoShift = Math.floor(0.0022 * sr);
      for (let i = 0; i < sliceLen; i += 1) {
        // 暗元素虚空裂隙：切片内以 0.72× 慢速降调读回，形成坍缩感
        const readIdx = pos + (Math.floor(i * darkStep) % hold);
        // 立体声微小错位强化空间撕裂感
        const offsetR = Math.min(len - 1, readIdx + stereoShift);
        left[pos + i] = left[pos + i]! * (1 - 0.72 * intensity) + srcL[readIdx]! * (0.72 * intensity);
        right[pos + i] = right[pos + i]! * (1 - 0.72 * intensity) + srcR[offsetR]! * (0.72 * intensity);
      }
    }
  }

  // 2) 降采样与位深压碎（Sample-rate hold + Bit quantization）
  const decimate = Math.max(2, Math.round(2 + intensity * (elementId === "lightning" ? 7 : 5)));
  const bits = Math.max(4, Math.round(9 - intensity * 4));
  const levels = 1 << bits;
  let heldL = 0;
  let heldR = 0;
  const wetMix = Math.min(0.85, 0.35 + intensity * 0.42);
  const dryMix = 1 - wetMix * 0.55;

  // 暗元素空洞梳状滤波器共振缓冲（~7.8ms 延迟）
  const combDelay = elementId === "dark" ? Math.max(32, Math.floor(0.0078 * sr)) : 0;
  const combBufL = combDelay > 0 ? new Float32Array(combDelay) : null;
  const combBufR = combDelay > 0 ? new Float32Array(combDelay) : null;
  let combPos = 0;
  let darkLpL = 0;
  let darkLpR = 0;

  for (let i = 0; i < len; i += 1) {
    const inL = left[i]!;
    const inR = right[i]!;
    if (i % decimate === 0) {
      heldL = Math.round(inL * levels) / levels;
      heldR = Math.round(inR * levels) / levels;
      const energy = Math.abs(inL) + Math.abs(inR);
      if (elementId === "fire") {
        heldL = fastTanh(heldL * 2.4);
        heldR = fastTanh(heldR * 2.4);
      } else if (elementId === "lightning" && energy > 0.025 && rand() < 0.08 * intensity) {
        const zap = (rand() > 0.5 ? 1 : -1) * 0.35 * intensity * Math.min(1, energy * 2.5);
        heldL += zap;
        heldR -= zap;
      } else if (elementId === "ice" && energy > 0.025 && rand() < 0.05 * intensity) {
        const tick = (rand() * 2 - 1) * 0.25 * intensity * Math.min(1, energy * 2.5);
        heldL += tick;
        heldR += tick;
      }
    }
    let outL = inL * dryMix + heldL * wetMix;
    let outR = inR * dryMix + heldR * wetMix;
    if (combBufL && combBufR) {
      const fb = 0.52 * intensity;
      const cL = combBufL[combPos]!;
      const cR = combBufR[combPos]!;
      darkLpL += 0.28 * (cL - darkLpL);
      darkLpR += 0.28 * (cR - darkLpR);
      if (Math.abs(darkLpL) < 1e-20) darkLpL = 0;
      if (Math.abs(darkLpR) < 1e-20) darkLpR = 0;
      combBufL[combPos] = outL - darkLpR * fb;
      combBufR[combPos] = outR - darkLpL * fb;
      combPos = (combPos + 1) % combDelay;
      outL = outL * 0.78 + darkLpL * 0.56 * intensity;
      outR = outR * 0.78 + darkLpR * 0.56 * intensity;
    }
    left[i] = outL;
    right[i] = outR;
  }
}

/** 特性 3 DSP：黑白冲击帧（撞击前真空抽空 + 超低频重锤 Drop）。 */
function processHitstopDsp(
  left: Float32Array,
  right: Float32Array,
  sr: number,
  intensity: number,
  impactSample: number,
  elementId: ElementId | null,
  seed: number,
) {
  const len = left.length;
  const rand = mulberry32(seed ^ 0x5709);
  const vacStart = Math.max(0, impactSample - Math.floor(0.095 * sr));
  const vacEnd = Math.max(vacStart + 1, impactSample - Math.floor(0.01 * sr));

  // 1) 撞击前短暂真空抽空（音量急剧下潜至 ~14% 并伴随闷暗低通抽吸）
  let lpL = 0;
  let lpR = 0;
  for (let i = vacStart; i < Math.min(len, vacEnd); i += 1) {
    const p = (i - vacStart) / Math.max(1, vacEnd - vacStart);
    const duck = 1 - Math.sin(p * Math.PI) * (0.86 * intensity);
    lpL += 0.07 * (left[i]! - lpL);
    lpR += 0.07 * (right[i]! - lpR);
    left[i] = (left[i]! * (1 - p) + lpL * p) * duck;
    right[i] = (right[i]! * (1 - p) + lpR * p) * duck;
  }

  // 2) 命中瞬间超低频重锤（Sub-bass 98Hz → 36Hz 指数下坠 + 瞬态冲击）
  const dropLen = Math.min(len - impactSample, Math.floor(0.38 * sr));
  if (dropLen > 16) {
    const fStart = elementId === "dark" ? 84 : 112;
    const fEnd = elementId === "dark" ? 30 : 38;
    let phase = 0;
    let noiseLp = 0;
    for (let i = 0; i < dropLen; i += 1) {
      const t = i / dropLen;
      const hz = fEnd + (fStart - fEnd) * Math.exp(-t * 12);
      phase += (2 * Math.PI * hz) / sr;
      const attack = Math.min(1, i / (sr * 0.002));
      const env = Math.exp(-t * 5.4) * attack;
      const sub = Math.sin(phase) * 0.92 + fastTanh(Math.sin(phase * 2) * 1.4) * 0.18;

      let extra = 0;
      if (elementId === "fire") {
        noiseLp += 0.12 * ((rand() * 2 - 1) - noiseLp);
        extra = noiseLp * Math.exp(-t * 7) * 0.55;
      } else if (elementId === "ice") {
        extra = Math.sin(2 * Math.PI * 3400 * (i / sr)) * Math.exp(-t * 24) * 0.35;
      } else if (elementId === "lightning") {
        extra = (rand() * 2 - 1) * Math.exp(-t * 18) * 0.58;
      } else if (elementId === "dark") {
        extra = Math.sin(phase * 0.5) * env * 0.45;
      }

      const hammer = (sub * env + extra) * (0.72 * intensity);
      const idx = impactSample + i;
      left[idx] = left[idx]! * (1 + 0.18 * env) + hammer;
      right[idx] = right[idx]! * (1 + 0.18 * env) + hammer;
    }
  }
}

/** 特性 4 DSP：极光星芒（高频金属清鸣 + 星辉泛音叠加）。 */
function processStarburstDsp(
  left: Float32Array,
  right: Float32Array,
  sr: number,
  intensity: number,
  impactSample: number,
  elementId: ElementId | null,
) {
  const len = left.length;
  // 金属清鸣与星辉泛音谐振频率表
  const freqs =
    elementId === "ice"
      ? [1760, 2637, 3520, 4698, 5274] // 大九度冰晶风铃
      : elementId === "fire"
        ? [1318, 2093, 2960, 4186, 5587] // 炽亮日珥铜铃
        : elementId === "lightning"
          ? [1975, 3135, 4435, 5919, 7040] // 高能电浆谐振
          : elementId === "dark"
            ? [1108, 1661, 2349, 3322, 4435] // 日蚀幽暗金属
            : [1568, 2489, 3729, 4978, 6271]; // 极光金属清鸣

  // 1) 轻度高频提亮（Airy High-Shelf）
  let prevL = 0;
  let prevR = 0;
  const airGain = 0.24 * intensity;
  for (let i = 0; i < len; i += 1) {
    const hiL = left[i]! - prevL;
    const hiR = right[i]! - prevR;
    prevL = left[i]!;
    prevR = right[i]!;
    left[i] = left[i]! + hiL * airGain;
    right[i] = right[i]! + hiR * airGain;
  }

  // 2) 包络跟踪驱动的星辉泛音 + 命中点触发的金属清鸣尾韵（复数相量递推，零内循环 Math.sin）
  let envFollower = 0;
  const shimmerGain = 0.26 * intensity;
  const ringStart = Math.max(0, impactSample - Math.floor(0.03 * sr));
  const ringAttackSamples = Math.max(1, Math.floor(0.008 * sr));
  const ringDecayStep = Math.exp(-5.2 / sr);
  let ringDecay = 1;
  const numPartials = freqs.length;
  const weights = new Float32Array(numPartials);
  const cosStep = new Float32Array(numPartials);
  const sinStep = new Float32Array(numPartials);
  const re = new Float32Array(numPartials);
  const im = new Float32Array(numPartials);
  for (let k = 0; k < numPartials; k += 1) {
    weights[k] = 1 / (1 + k * 0.55);
    const omega = (2 * Math.PI * freqs[k]!) / sr;
    cosStep[k] = Math.cos(omega);
    sinStep[k] = Math.sin(omega);
    re[k] = 1;
    im[k] = 0;
  }

  for (let i = 0; i < len; i += 1) {
    const inst = (Math.abs(left[i]!) + Math.abs(right[i]!)) * 0.5;
    envFollower = inst > envFollower ? envFollower + 0.04 * (inst - envFollower) : envFollower * 0.9992;

    let shL = 0;
    let shR = 0;
    for (let k = 0; k < numPartials; k += 1) {
      const r0 = re[k]!;
      const i0 = im[k]!;
      const s = i0 * weights[k]!;
      if ((k & 1) === 0) shL += s;
      else shR += s;
      re[k] = r0 * cosStep[k]! - i0 * sinStep[k]!;
      im[k] = r0 * sinStep[k]! + i0 * cosStep[k]!;
    }

    // 随信号包络浮现的泛音
    left[i] = left[i]! + (shL * 0.7 + shR * 0.3) * envFollower * shimmerGain;
    right[i] = right[i]! + (shR * 0.7 + shL * 0.3) * envFollower * shimmerGain;

    // 命中帧激发的清亮星芒金属尾音（指数递归衰减，零 Math.exp）
    if (i >= ringStart) {
      const di = i - ringStart;
      const attack = di < ringAttackSamples ? di / ringAttackSamples : 1;
      const ringEnv = ringDecay * attack;
      ringDecay *= ringDecayStep;
      if (ringEnv > 0.002) {
        const bellAmp = ringEnv * 0.14 * intensity;
        left[i] = left[i]! + shL * bellAmp;
        right[i] = right[i]! + shR * bellAmp;
      }
    }
  }
}

const DRY_PEAKS_CACHE_MAX = 32;
const dryPeaksCache = new Map<string, Float32Array>();

function getCachedDryPeaks(
  dry: ImmutableDryAudio,
  liveFingerprint: string,
  totalSamples: number,
): Float32Array {
  const key = `${liveFingerprint}|${totalSamples}`;
  const hit = dryPeaksCache.get(key);
  if (hit) {
    dryPeaksCache.delete(key);
    dryPeaksCache.set(key, hit);
    return hit.slice();
  }
  let computed: Float32Array;
  if (totalSamples === dry.left.length) {
    computed = extractWaveformPeaks(dry, 96);
  } else {
    const alignedDryL = new Float32Array(totalSamples);
    const alignedDryR = new Float32Array(totalSamples);
    alignedDryL.set(dry.left, 0);
    alignedDryR.set(dry.right, 0);
    computed = extractWaveformPeaks({ left: alignedDryL, right: alignedDryR }, 96);
  }
  dryPeaksCache.set(key, computed);
  if (dryPeaksCache.size > DRY_PEAKS_CACHE_MAX) {
    const oldest = dryPeaksCache.keys().next().value;
    if (oldest !== undefined) dryPeaksCache.delete(oldest);
  }
  return computed.slice();
}

/**
 * 增量音频 DSP 实时烘焙：
 * 严格保持 dry 不可变，基于只读 dry 生成完整立体声合成缓冲与动态波形峰值。
 */
export function bakeAudioChain(
  dry: ImmutableDryAudio,
  activeTraits: TraitNodeState[],
  elements: Record<ElementId, ElementNodeState>,
  seed: number,
): AudioBakeResult {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  const dryFingerprintBefore = computePcmFingerprint(dry.left, dry.right);
  const sr = dry.sampleRate;
  const byId = new Map<TraitId, TraitNodeState>(activeTraits.map((t) => [t.id, t]));

  // 有延迟回声或星芒清鸣时自动延长尾音缓冲，不截断余韵
  const needTail = byId.has("afterimage") || byId.has("starburst");
  const tailSamples = needTail ? Math.floor(0.45 * sr) : 0;
  const totalSamples = dry.left.length + tailSamples;
  const workL = new Float32Array(totalSamples);
  const workR = new Float32Array(totalSamples);
  workL.set(dry.left, 0);
  workR.set(dry.right, 0);

  const impactSample = Math.max(0, Math.min(dry.left.length - 1, Math.floor(dry.impactTimeSec * sr)));

  const effectiveIntensity = (trait: TraitNodeState): number => {
    const elBoost = trait.injectedElement ? 0.75 + 0.35 * (elements[trait.injectedElement]?.intensity ?? 0.85) : 1;
    return Math.max(0.15, Math.min(1.2, trait.intensity * elBoost));
  };

  // 按清晰声学管线依次叠加：故障微切片 → 黑白冲击重锤 → 极光星芒泛音 → 残影立体声延迟
  const glitch = byId.get("glitch");
  if (glitch) {
    processGlitchDsp(workL, workR, sr, effectiveIntensity(glitch), impactSample, glitch.injectedElement, seed);
  }

  const hitstop = byId.get("hitstop");
  if (hitstop) {
    processHitstopDsp(workL, workR, sr, effectiveIntensity(hitstop), impactSample, hitstop.injectedElement, seed);
  }

  const starburst = byId.get("starburst");
  if (starburst) {
    processStarburstDsp(workL, workR, sr, effectiveIntensity(starburst), impactSample, starburst.injectedElement);
  }

  const afterimage = byId.get("afterimage");
  if (afterimage) {
    processAfterimageDsp(workL, workR, sr, effectiveIntensity(afterimage), afterimage.injectedElement, seed);
  }

  // 母线软限幅，防止多条 DSP 串联过载爆音（内联快路径与 wav.ts softClip 比特等价）
  for (let i = 0; i < totalSamples; i += 1) {
    const sl = workL[i]!;
    if (!(sl <= 0.98 && sl >= -0.98)) {
      workL[i] = Number.isFinite(sl) ? Math.tanh(sl * 0.96) : 0;
    }
    const srVal = workR[i]!;
    if (!(srVal <= 0.98 && srVal >= -0.98)) {
      workR[i] = Number.isFinite(srVal) ? Math.tanh(srVal * 0.96) : 0;
    }
  }

  const pcm: StereoPcm = {
    sampleRate: sr,
    left: workL,
    right: workR,
    durationSec: totalSamples / sr,
  };

  const peaks = extractWaveformPeaks(pcm, 96);
  const dryPeaks = getCachedDryPeaks(dry, dryFingerprintBefore, totalSamples);

  const dryFingerprintAfter = computePcmFingerprint(dry.left, dry.right);
  const end = typeof performance !== "undefined" ? performance.now() : Date.now();

  return {
    pcm,
    peaks,
    dryPeaks,
    audioMs: Math.max(0.1, Number((end - start).toFixed(2))),
    dryFingerprintBefore,
    dryFingerprintAfter,
    dryUnchanged: dryFingerprintBefore === dryFingerprintAfter && dryFingerprintAfter === dry.fingerprint,
  };
}

/** 仅因已接入特性/元素强度滑条连续拖动触发音频 DSP 烘焙时的轻量防抖时长（ms）。 */
export const AUDIO_SLIDER_DEBOUNCE_MS = 90;

export interface AudioBakeRequest {
  dry: ImmutableDryAudio;
  traits: TraitNodeState[];
  elements: Record<ElementId, ElementNodeState>;
  seed: number;
  topologySignature: string;
  fullSignature: string;
}

export interface AudioBakeSnapshot {
  result: AudioBakeResult;
  immediateKey: string;
  fullKey: string;
  pending: boolean;
}

export interface DebouncedAudioBaker {
  /**
   * 同步解析渲染阶段应展示的音频结果（不启动定时器）：
   * - 首次调用或连线/断线/元素注入变更/切换干声/切换技能种子 → 立即烘焙，返回最新结果；
   * - 仅强度滑条变化 → 暂留上次结果并标记 pending=true，等待防抖定时落盘或 flush 强制同步。
   */
  resolveRender: (req: AudioBakeRequest) => AudioBakeSnapshot;
  /** 副作用阶段调用：仅当强度滑条变化处于 pending 时重置轻量防抖定时器。 */
  schedule: (req: AudioBakeRequest, onFlushed: (snapshot: AudioBakeSnapshot) => void) => void;
  /** 点击播放、导出 WAV/素材包、写入项目或滑条松手时同步刷出最新音频，绝不返回过期 PCM。 */
  flush: (overrideReq?: AudioBakeRequest) => AudioBakeSnapshot;
  /** 卸载时清理挂起定时器与回调引用。 */
  dispose: () => void;
}

function computeAudioRequestKeys(req: AudioBakeRequest): { immediateKey: string; fullKey: string } {
  const immediateKey = `${req.dry.id}|${req.dry.fingerprint}|${req.dry.sampleRate}|${req.dry.impactTimeSec}|${req.seed}|${req.topologySignature}`;
  const fullKey = `${immediateKey}|${req.fullSignature}`;
  return { immediateKey, fullKey };
}

/**
 * 创建带强度滑条防抖与即时刷新的音频 DSP 烘焙调度器：
 * - 连线、断线、切换干声、切换主体时零延迟立即烘焙；
 * - 高频拖动已接入滑条时合并为单次 DSP 烘焙，避免低配机掉帧；
 * - 播放/导出前调用 flush() 立即得到最新烘焙结果。
 */
export function createDebouncedAudioBaker(
  options: {
    delayMs?: number;
    bakeFn?: typeof bakeAudioChain;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  } = {},
): DebouncedAudioBaker {
  const delayMs = Math.max(0, options.delayMs ?? AUDIO_SLIDER_DEBOUNCE_MS);
  const bakeFn = options.bakeFn ?? bakeAudioChain;
  const setTimer = options.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id) => globalThis.clearTimeout(id));

  let bakedResult: AudioBakeResult | null = null;
  let bakedImmediateKey = "";
  let bakedFullKey = "";
  let latestReq: AudioBakeRequest | null = null;
  let latestImmediateKey = "";
  let latestFullKey = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let version = 0;
  let listener: ((snapshot: AudioBakeSnapshot) => void) | null = null;

  const cancelTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const bakeNow = (req: AudioBakeRequest, immediateKey: string, fullKey: string): AudioBakeSnapshot => {
    const result = bakeFn(req.dry, req.traits, req.elements, req.seed);
    bakedResult = result;
    bakedImmediateKey = immediateKey;
    bakedFullKey = fullKey;
    latestReq = req;
    latestImmediateKey = immediateKey;
    latestFullKey = fullKey;
    return { result, immediateKey, fullKey, pending: false };
  };

  const resolveRender = (req: AudioBakeRequest): AudioBakeSnapshot => {
    const { immediateKey, fullKey } = computeAudioRequestKeys(req);
    latestReq = req;
    latestImmediateKey = immediateKey;
    latestFullKey = fullKey;

    if (!bakedResult || bakedImmediateKey !== immediateKey) {
      version += 1;
      return bakeNow(req, immediateKey, fullKey);
    }

    return {
      result: bakedResult,
      immediateKey: bakedImmediateKey,
      fullKey: bakedFullKey,
      pending: bakedFullKey !== fullKey,
    };
  };

  const flush = (overrideReq?: AudioBakeRequest): AudioBakeSnapshot => {
    cancelTimer();
    if (overrideReq) {
      const keys = computeAudioRequestKeys(overrideReq);
      latestReq = overrideReq;
      latestImmediateKey = keys.immediateKey;
      latestFullKey = keys.fullKey;
    }
    if (!latestReq) {
      throw new Error("DebouncedAudioBaker.flush() called before any bake request");
    }
    if (bakedResult && bakedFullKey === latestFullKey) {
      return {
        result: bakedResult,
        immediateKey: bakedImmediateKey,
        fullKey: bakedFullKey,
        pending: false,
      };
    }
    version += 1;
    const snap = bakeNow(latestReq, latestImmediateKey, latestFullKey);
    listener?.(snap);
    return snap;
  };

  const schedule = (req: AudioBakeRequest, onFlushed: (snapshot: AudioBakeSnapshot) => void) => {
    const { immediateKey, fullKey } = computeAudioRequestKeys(req);
    latestReq = req;
    latestImmediateKey = immediateKey;
    latestFullKey = fullKey;
    listener = onFlushed;

    cancelTimer();
    if (!bakedResult || bakedImmediateKey !== immediateKey) {
      version += 1;
      const snap = bakeNow(req, immediateKey, fullKey);
      onFlushed(snap);
      return;
    }
    if (bakedFullKey === fullKey) {
      version += 1;
      return;
    }

    const expectedVersion = ++version;
    timer = setTimer(() => {
      timer = null;
      if (expectedVersion !== version) return;
      if (!latestReq || (bakedResult && bakedFullKey === latestFullKey)) return;
      const snap = bakeNow(latestReq, latestImmediateKey, latestFullKey);
      listener?.(snap);
    }, delayMs);
  };

  const dispose = () => {
    version += 1;
    cancelTimer();
    listener = null;
  };

  return { resolveRender, schedule, flush, dispose };
}
