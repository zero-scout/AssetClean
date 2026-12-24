import { decodeWav, DEFAULT_SAMPLE_RATE, type StereoPcm } from "./wav";

/**
 * 浏览器端 Web Audio 播放器与音频解码器。
 * 统一复用单个 AudioContext，支持即时播放、停止、音量控制、进度回调，以及将 站点音频服务 MP3 或本地上传音频解码为 StereoPcm。
 */

let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  const Ctor =
    typeof window !== "undefined"
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!Ctor) throw new Error("当前浏览器不支持 Web Audio 播放");
  if (!sharedCtx || sharedCtx.state === "closed") {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === "suspended") {
    void sharedCtx.resume().catch(() => undefined);
  }
  return sharedCtx;
}

export interface PlaybackHandle {
  stop: () => void;
}

/** 在提交描述的用户手势中激活声音，云端结果返回后仍可试听。 */
export function prepareAudioPlayback(): void {
  if (typeof window.AudioContext === "function" || "webkitAudioContext" in window) {
    try {
      getAudioContext();
    } catch {
      // The preview still renders. The player reports any audio error at playback.
    }
  }
}

export function playStereoPcm(
  pcm: Pick<StereoPcm, "sampleRate" | "left" | "right" | "durationSec">,
  options: {
    volume?: number;
    loop?: boolean;
    onProgress?: (ratio: number) => void;
    onEnded?: () => void;
  } = {},
): PlaybackHandle {
  const ctx = getAudioContext();
  const len = Math.min(pcm.left.length, pcm.right.length);
  if (len === 0) {
    options.onEnded?.();
    return { stop: () => undefined };
  }

  const audioBuffer = ctx.createBuffer(2, len, pcm.sampleRate || DEFAULT_SAMPLE_RATE);
  audioBuffer.getChannelData(0).set(pcm.left.subarray(0, len));
  audioBuffer.getChannelData(1).set(pcm.right.subarray(0, len));

  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  source.loop = Boolean(options.loop);

  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, Math.min(1.5, options.volume ?? 0.9));

  source.connect(gain);
  gain.connect(ctx.destination);

  let stopped = false;
  let rafId = 0;
  const startTime = ctx.currentTime;
  const dur = Math.max(0.01, audioBuffer.duration);

  const tick = () => {
    if (stopped) return;
    const elapsed = ctx.currentTime - startTime;
    const ratio = source.loop ? (elapsed % dur) / dur : Math.min(1, elapsed / dur);
    options.onProgress?.(ratio);
    if (source.loop || elapsed < dur) {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  source.onended = () => {
    if (stopped) return;
    stopped = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    options.onProgress?.(0);
    options.onEnded?.();
  };

  source.start(0);
  if (options.onProgress) {
    rafId = window.requestAnimationFrame(tick);
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      try {
        source.stop();
        source.disconnect();
        gain.disconnect();
      } catch {
        // 已经停止
      }
      options.onProgress?.(0);
    },
  };
}

/** 将任意浏览器支持的音频 Blob（MP3 / WAV / OGG / WebM）解码为 StereoPcm。 */
export async function decodeAudioBlobToPcm(blob: Blob): Promise<StereoPcm> {
  const arr = await blob.arrayBuffer();
  const bytes = new Uint8Array(arr);

  // 先尝试无 DOM 纯 WAV 快速解码
  if (
    bytes.byteLength >= 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    try {
      return decodeWav(bytes);
    } catch {
      // 非 16-bit PCM WAV 时交给 Web Audio 解码
    }
  }

  const ctx = getAudioContext();
  const decoded = await ctx.decodeAudioData(arr.slice(0));
  const left = new Float32Array(decoded.getChannelData(0));
  const right = decoded.numberOfChannels > 1 ? new Float32Array(decoded.getChannelData(1)) : new Float32Array(left);
  return {
    sampleRate: decoded.sampleRate,
    left,
    right,
    durationSec: decoded.duration,
  };
}
