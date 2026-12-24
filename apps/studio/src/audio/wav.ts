/**
 * 纯前端 PCM / WAV 编解码与不可变干声指纹工具（无浏览器 DOM 依赖，便于 Vitest 单测）。
 */

export interface StereoPcm {
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
  durationSec: number;
}

export type DryAudioSource = "procedural" | "preset" | "ai" | "upload";

/**
 * 不可变原始干声骨架：
 * 一旦生成，原始 left/right 采样与 fingerprint 即锁定；后续无论挂载任何特性或元素，
 * 都只能基于 cloneStereoPcm 的副本跑 DSP，绝对不改动干声本身。
 */
export interface ImmutableDryAudio {
  readonly id: string;
  readonly name: string;
  readonly source: DryAudioSource;
  readonly sampleRate: number;
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly durationSec: number;
  readonly fingerprint: string;
  readonly impactTimeSec: number;
  readonly description: string;
}

export const DEFAULT_SAMPLE_RATE = 44100;

/**
 * 计算立体声 PCM 缓冲区的确定性 64 位十六进制指纹（FNV-1a 双 32 位混合）。
 * 任意一个采样的比特发生变化，指纹都会立即改变，用于严格校验「主体干声不变」。
 */
export function computePcmFingerprint(left: Float32Array, right: Float32Array): string {
  const len = Math.min(left.length, right.length);
  const viewL = new Uint32Array(left.buffer, left.byteOffset, len);
  const viewR = new Uint32Array(right.buffer, right.byteOffset, len);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  // 混合长度，防止空缓冲与同前缀碰撞
  h1 = Math.imul(h1 ^ len, 0x01000193) >>> 0;
  h2 = Math.imul(h2 ^ (len << 1), 0x85ebca6b) >>> 0;
  for (let i = 0; i < len; i += 1) {
    const wl = viewL[i]!;
    const wr = viewR[i]!;
    h1 = Math.imul(h1 ^ wl, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ wr, 0x85ebca6b) >>> 0;
    h1 = ((h1 << 13) | (h1 >>> 19)) ^ h2;
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/** 深拷贝立体声 PCM，保证后续 DSP 管线零副作用。 */
export function cloneStereoPcm(src: Pick<StereoPcm, "sampleRate" | "left" | "right" | "durationSec">): StereoPcm {
  return {
    sampleRate: src.sampleRate,
    left: new Float32Array(src.left),
    right: new Float32Array(src.right),
    durationSec: src.durationSec,
  };
}

/** 构造不可变干声对象（内部拷贝一次 PCM 缓冲，隔离外部引用，并冻结元字段）。 */
export function createImmutableDryAudio(input: {
  id: string;
  name: string;
  source: DryAudioSource;
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
  impactTimeSec: number;
  description: string;
}): ImmutableDryAudio {
  const len = Math.min(input.left.length, input.right.length);
  const left = new Float32Array(input.left.subarray(0, len));
  const right = new Float32Array(input.right.subarray(0, len));
  const sampleRate = Math.max(8000, Math.min(192000, Math.round(input.sampleRate || DEFAULT_SAMPLE_RATE)));
  const durationSec = left.length / sampleRate;
  const fingerprint = computePcmFingerprint(left, right);
  return Object.freeze({
    id: input.id,
    name: input.name,
    source: input.source,
    sampleRate,
    left,
    right,
    durationSec,
    fingerprint,
    impactTimeSec: Math.max(0, Math.min(durationSec, input.impactTimeSec)),
    description: input.description,
  });
}

/** 验证不可变干声是否仍与锁定指纹完全一致。 */
export function verifyDryAudioIntact(dry: ImmutableDryAudio): boolean {
  return computePcmFingerprint(dry.left, dry.right) === dry.fingerprint;
}

/** 软削波限幅器，避免多条 DSP 叠加时出现刺耳硬破音。 */
export function softClip(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  if (sample > 0.98 || sample < -0.98) {
    return Math.tanh(sample * 0.96);
  }
  return sample;
}

/** 编码为标准 16-bit 立体声 PCM RIFF/WAVE 字节数组（Cocos / Unity / Godot / UE 通用）。 */
export function encodeWav(pcm: Pick<StereoPcm, "sampleRate" | "left" | "right">): Uint8Array {
  const sampleRate = Math.max(8000, Math.round(pcm.sampleRate));
  const numFrames = Math.min(pcm.left.length, pcm.right.length);
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    const l = Math.max(-1, Math.min(1, softClip(pcm.left[i]!)));
    const r = Math.max(-1, Math.min(1, softClip(pcm.right[i]!)));
    view.setInt16(offset, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true);
    offset += 2;
    view.setInt16(offset, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/** 解码标准 16-bit PCM WAV（单声道或立体声）为 StereoPcm。 */
export function decodeWav(bytes: Uint8Array): StereoPcm {
  if (bytes.byteLength < 44) throw new Error("WAV 文件头不完整");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) =>
    String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("不是有效的 RIFF/WAVE 文件");

  let pos = 12;
  let fmtFound = false;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataBytes = 0;

  while (pos + 8 <= bytes.byteLength) {
    const id = tag(pos);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.byteLength) {
      fmtFound = true;
      audioFormat = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === "data" && dataOffset < 0) {
      dataOffset = body;
      dataBytes = Math.min(size, bytes.byteLength - body);
    }
    if (fmtFound && dataOffset >= 0) break;
    pos = body + size + (size % 2);
  }

  if (!fmtFound) throw new Error("WAV 缺少 fmt 格式块");
  if (dataOffset < 0) throw new Error("WAV 缺少 data 音频块");
  if (audioFormat !== 1 || bitsPerSample !== 16 || (channels !== 1 && channels !== 2)) {
    throw new Error("仅支持 16-bit PCM 单声道或立体声 WAV");
  }
  if (sampleRate < 3000 || sampleRate > 192000) {
    throw new Error("WAV 采样率超出支持范围");
  }

  const frameSize = channels * 2;
  const numFrames = Math.floor(dataBytes / frameSize);
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);

  let cursor = dataOffset;
  for (let i = 0; i < numFrames; i += 1) {
    const l = view.getInt16(cursor, true) / 32768;
    cursor += 2;
    const r = channels === 2 ? view.getInt16(cursor, true) / 32768 : l;
    if (channels === 2) cursor += 2;
    left[i] = l;
    right[i] = r;
  }

  return {
    sampleRate,
    left,
    right,
    durationSec: numFrames / Math.max(1, sampleRate),
  };
}

/** 抽取波形包络峰值数组（长度 buckets，范围 0..1），用于动态彩色波形可视化。 */
export function extractWaveformPeaks(pcm: Pick<StereoPcm, "left" | "right">, buckets = 96): Float32Array {
  const count = Math.max(8, Math.floor(buckets));
  const out = new Float32Array(count);
  const total = Math.min(pcm.left.length, pcm.right.length);
  if (total === 0) return out;

  const step = total / count;
  let globalMax = 0.0001;
  for (let b = 0; b < count; b += 1) {
    const start = Math.floor(b * step);
    const end = Math.max(start + 1, Math.min(total, Math.floor((b + 1) * step)));
    let peak = 0;
    for (let i = start; i < end; i += 1) {
      const v = Math.max(Math.abs(pcm.left[i]!), Math.abs(pcm.right[i]!));
      if (v > peak) peak = v;
    }
    out[b] = peak;
    if (peak > globalMax) globalMax = peak;
  }

  // 归一化同时保持静默段不放大成噪音
  const scale = globalMax > 0.05 ? 1 / globalMax : 1;
  for (let b = 0; b < count; b += 1) {
    out[b] = Math.min(1, out[b]! * scale);
  }
  return out;
}

/** 计算整段音频的峰值振幅与 RMS 能量，便于单测验证信号非静音且未溢出。 */
export function measurePcmStats(pcm: Pick<StereoPcm, "left" | "right">): { peak: number; rms: number } {
  const n = Math.min(pcm.left.length, pcm.right.length);
  if (n === 0) return { peak: 0, rms: 0 };
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const l = pcm.left[i]!;
    const r = pcm.right[i]!;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    sumSq += (l * l + r * r) * 0.5;
  }
  return { peak, rms: Math.sqrt(sumSq / n) };
}
