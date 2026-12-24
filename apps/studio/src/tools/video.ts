import { batchCleanFrames, type Pixels } from "./image";
import { parseMp4VideoTrack } from "./mp4-demux";

/**
 * 视频转序列帧（纯本地不上传）：
 * 1. 标准 MP4 优先走零依赖 ISO-BMFF 解复用 + WebCodecs VideoDecoder 单遍顺序解码（消灭 O(N×GOP) 随机 seek），
 *    并结合同源 Web Worker 池并行完成黑底转透明 / 绿幕抠像；
 * 2. 分片 MP4、WebM、旋转视频或不支持 WebCodecs 的环境自动无损回退至 <video> 逐帧定位 + Worker 并行清理。
 */

export const MAX_FRAMES = 240;
export type VideoCleanupMode = "none" | "black" | "solid";
export type VideoFrameCleanup = VideoCleanupMode;

export interface VideoToFramesOptions {
  fps: number;
  scale: number;
  blackToAlpha?: boolean;
  cleanup?: VideoCleanupMode;
  tolerance?: number;
  despill?: boolean;
  startSec?: number;
  endSec?: number;
  signal?: AbortSignal;
}

function createAbortError(): Error {
  const err = new Error("操作已取消");
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function once(target: EventTarget, event: string, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const ok = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("浏览器读不了这个视频，换成 WebM 或 H.264 的 MP4 试试")); };
    const onAbort = () => { cleanup(); reject(createAbortError()); };
    const cleanup = () => {
      target.removeEventListener(event, ok);
      target.removeEventListener("error", fail);
      signal?.removeEventListener("abort", onAbort);
    };
    target.addEventListener(event, ok);
    target.addEventListener("error", fail);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface VideoMeta {
  duration: number;
  width: number;
  height: number;
}

async function openVideo(file: Blob, signal?: AbortSignal): Promise<{ video: HTMLVideoElement; duration: number; close: () => void }> {
  if (signal?.aborted) throw createAbortError();
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  const cleanupVideo = () => {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch {
      // ignore
    }
    URL.revokeObjectURL(url);
  };
  try {
    await once(video, "loadeddata", signal);
    // 有的 WebM 没写时长：跳到很后面让浏览器算出来
    if (!Number.isFinite(video.duration)) {
      video.currentTime = 1e7;
      await once(video, "seeked", signal);
    }
    return { video, duration: video.duration, close: cleanupVideo };
  } catch (err) {
    cleanupVideo();
    throw err;
  }
}

export async function probeVideoMeta(file: Blob, signal?: AbortSignal): Promise<VideoMeta> {
  const { video, duration, close } = await openVideo(file, signal);
  try {
    return { duration, width: video.videoWidth, height: video.videoHeight };
  } finally {
    close();
  }
}

function createReadbackContext(width: number, height: number): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  if (typeof OffscreenCanvas !== "undefined") {
    const offscreen = new OffscreenCanvas(width, height);
    const ctx = offscreen.getContext("2d", { willReadFrequently: true });
    if (ctx) return ctx;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true })!;
}

async function tryExtractWithWebCodecs(
  file: Blob,
  options: VideoToFramesOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<{ frames: Pixels[]; duration: number; width: number; height: number } | null> {
  const { signal } = options;
  if (signal?.aborted) throw createAbortError();
  if (typeof VideoDecoder !== "function" || typeof EncodedVideoChunk !== "function") {
    return null;
  }

  const buffer = await file.arrayBuffer();
  if (signal?.aborted) throw createAbortError();

  const track = parseMp4VideoTrack(buffer);
  if (!track || track.samples.length === 0 || track.durationSec <= 0) {
    return null;
  }

  const config: VideoDecoderConfig = {
    codec: track.codec,
    codedWidth: track.width,
    codedHeight: track.height,
    ...(track.description ? { description: track.description } : {}),
    optimizeForLatency: false,
  };

  let supported = false;
  try {
    const check = await VideoDecoder.isConfigSupported(config);
    supported = Boolean(check?.supported);
  } catch {
    return null;
  }
  if (signal?.aborted) throw createAbortError();
  if (!supported) return null;

  const duration = track.durationSec;
  const start = Math.max(0, Math.min(duration, options.startSec ?? 0));
  const rawEnd = options.endSec !== undefined && options.endSec > start ? options.endSec : duration;
  const end = Math.max(start + 0.01, Math.min(duration, rawEnd));
  const span = Math.max(0.01, end - start);
  const width = Math.max(1, Math.round(track.width * options.scale));
  const height = Math.max(1, Math.round(track.height * options.scale));
  const total = Math.min(MAX_FRAMES, Math.max(1, Math.floor(span * options.fps)));
  const cleanupMode: VideoCleanupMode = options.cleanup ?? (options.blackToAlpha ? "black" : "none");

  const targetsUs = new Float64Array(total);
  for (let index = 0; index < total; index += 1) {
    const targetSec = Math.min(end - 0.001, start + (index + 0.5) / options.fps);
    targetsUs[index] = targetSec * 1e6;
  }
  const minTargetUs = targetsUs[0]!;
  const maxTargetUs = targetsUs[total - 1]!;

  // 从不晚于 startSec 的最近关键帧起单遍顺序解码，完全消除随机 GOP 回溯
  const samples = track.samples;
  let decodeStartIdx = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    if (sample.isKey && sample.timestampUs <= minTargetUs) {
      decodeStartIdx = i;
    }
  }
  if (!samples[decodeStartIdx]!.isKey) {
    let firstKey = -1;
    for (let i = decodeStartIdx; i >= 0; i -= 1) {
      if (samples[i]!.isKey) {
        firstKey = i;
        break;
      }
    }
    if (firstKey < 0) return null;
    decodeStartIdx = firstKey;
  }

  let lastNeeded = decodeStartIdx;
  let firstAfter = -1;
  for (let i = decodeStartIdx; i < samples.length; i += 1) {
    if (samples[i]!.timestampUs <= maxTargetUs) {
      lastNeeded = i;
    } else if (firstAfter === -1) {
      firstAfter = i;
    }
  }
  const decodeEndIdx = Math.min(
    samples.length - 1,
    Math.max(lastNeeded, firstAfter === -1 ? samples.length - 1 : firstAfter),
  );

  const ctx = createReadbackContext(width, height);
  const rawFrames: Pixels[] = [];
  let nextTargetIdx = 0;
  const held: { frame: VideoFrame | null } = { frame: null };
  let decodeError: Error | null = null;
  let wakeDrain: (() => void) | null = null;
  let lastReportedProgress = 0;

  const emitProgress = (done: number) => {
    if (!onProgress) return;
    const clamped = Math.max(0, Math.min(total, done));
    if (clamped > lastReportedProgress) {
      lastReportedProgress = clamped;
      onProgress(clamped, total);
    }
  };

  const captureHeldFrame = (frame: VideoFrame, count: number) => {
    if (count <= 0) return;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(frame, 0, 0, width, height);
    const image = ctx.getImageData(0, 0, width, height);
    const baseData = image.data;
    rawFrames.push({ width, height, data: baseData });
    for (let k = 1; k < count; k += 1) {
      rawFrames.push({ width, height, data: new Uint8ClampedArray(baseData) });
    }
    if (cleanupMode === "none") {
      emitProgress(rawFrames.length);
    } else {
      emitProgress(Math.min(total - 1, Math.floor(rawFrames.length * 0.5)));
    }
  };

  const decoder = new VideoDecoder({
    output: (frame: VideoFrame) => {
      try {
        if (decodeError || signal?.aborted) {
          frame.close();
          wakeDrain?.();
          return;
        }
        const curTs = frame.timestamp;
        if (held.frame) {
          let matched = 0;
          while (nextTargetIdx < total && targetsUs[nextTargetIdx]! < curTs) {
            matched += 1;
            nextTargetIdx += 1;
          }
          const toRelease = held.frame;
          held.frame = null;
          try {
            if (matched > 0) captureHeldFrame(toRelease, matched);
          } finally {
            toRelease.close();
          }
        }
        if (nextTargetIdx >= total) {
          frame.close();
        } else {
          held.frame = frame;
        }
      } catch (err) {
        try {
          frame.close();
        } catch {
          // ignore
        }
        decodeError = err instanceof Error ? err : new Error(String(err));
      } finally {
        if (decoder.decodeQueueSize < 8 || decodeError) {
          wakeDrain?.();
        }
      }
    },
    error: (err: DOMException) => {
      decodeError = err instanceof Error ? err : new Error(String(err));
      wakeDrain?.();
    },
  });

  const waitForDrain = () =>
    new Promise<void>((resolve) => {
      if (decoder.state !== "configured" || decoder.decodeQueueSize < 8 || decodeError || signal?.aborted) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        wakeDrain = null;
        decoder.removeEventListener("dequeue", done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      wakeDrain = done;
      decoder.addEventListener("dequeue", done, { once: true });
      signal?.addEventListener("abort", done, { once: true });
    });

  const bytes = new Uint8Array(buffer);
  try {
    decoder.configure(config);
    for (let i = decodeStartIdx; i <= decodeEndIdx; i += 1) {
      if (signal?.aborted) throw createAbortError();
      if (decodeError) throw decodeError;
      if (nextTargetIdx >= total) break;
      if (decoder.decodeQueueSize >= 16) {
        await waitForDrain();
        if (signal?.aborted) throw createAbortError();
        if (decodeError) throw decodeError;
      }
      const sample = samples[i]!;
      decoder.decode(
        new EncodedVideoChunk({
          type: sample.isKey ? "key" : "delta",
          timestamp: sample.timestampUs,
          duration: sample.durationUs,
          data: bytes.subarray(sample.offset, sample.offset + sample.size),
        }),
      );
    }
    if (signal?.aborted) throw createAbortError();
    if (decodeError) throw decodeError;
    await decoder.flush();
    if (signal?.aborted) throw createAbortError();
    if (decodeError) throw decodeError;
    if (held.frame && nextTargetIdx < total) {
      const remaining = total - nextTargetIdx;
      nextTargetIdx = total;
      const toRelease = held.frame;
      held.frame = null;
      try {
        captureHeldFrame(toRelease, remaining);
      } finally {
        toRelease.close();
      }
    }
  } finally {
    wakeDrain = null;
    if (held.frame) {
      try {
        held.frame.close();
      } catch {
        // ignore
      }
      held.frame = null;
    }
    if (decoder.state !== "closed") {
      try {
        decoder.close();
      } catch {
        // ignore
      }
    }
  }

  if (rawFrames.length !== total) return null;

  if (cleanupMode === "none") {
    emitProgress(total);
    return { frames: rawFrames, duration: span, width: height === 0 ? 1 : width, height };
  }

  const cleanBase = lastReportedProgress;
  const cleanSpan = Math.max(1, total - cleanBase);
  const cleaned = await batchCleanFrames(
    rawFrames,
    cleanupMode,
    {
      tolerance: options.tolerance ?? 32,
      despill: options.despill ?? true,
      signal,
    },
    onProgress
      ? (done, tot) => {
          const mapped = done >= tot ? total : cleanBase + Math.floor((done / tot) * cleanSpan);
          emitProgress(mapped);
        }
      : undefined,
  );
  emitProgress(total);
  return { frames: cleaned, duration: span, width: height === 0 ? 1 : width, height };
}

export async function videoToFrames(
  file: Blob,
  options: VideoToFramesOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<{ frames: Pixels[]; duration: number; width: number; height: number }> {
  const { signal } = options;
  if (signal?.aborted) throw createAbortError();

  try {
    const webCodecsResult = await tryExtractWithWebCodecs(file, options, onProgress);
    if (webCodecsResult) return webCodecsResult;
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw createAbortError();
    // WebCodecs 解码不支持或出错时，自动回退至 <video> 精确 seek 提取路径（绝不使用易丢帧的倍速 rVFC）
  }

  const { video, duration, close } = await openVideo(file, signal);
  try {
    const start = Math.max(0, Math.min(duration, options.startSec ?? 0));
    const rawEnd = options.endSec !== undefined && options.endSec > start ? options.endSec : duration;
    const end = Math.max(start + 0.01, Math.min(duration, rawEnd));
    const span = Math.max(0.01, end - start);
    const width = Math.max(1, Math.round(video.videoWidth * options.scale));
    const height = Math.max(1, Math.round(video.videoHeight * options.scale));
    const total = Math.min(MAX_FRAMES, Math.max(1, Math.floor(span * options.fps)));
    const cleanupMode: VideoCleanupMode = options.cleanup ?? (options.blackToAlpha ? "black" : "none");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const rawFrames: Pixels[] = [];
    let lastReportedProgress = 0;
    const emitProgress = (done: number) => {
      if (!onProgress) return;
      const clamped = Math.max(0, Math.min(total, done));
      if (clamped > lastReportedProgress) {
        lastReportedProgress = clamped;
        onProgress(clamped, total);
      }
    };

    for (let index = 0; index < total; index += 1) {
      if (signal?.aborted) throw createAbortError();
      // 取每一帧的中间时刻，避开解码边界；若已被钳位到同一时刻则直接复用解码帧避免 seeked 挂起
      const targetTime = Math.min(end - 0.001, start + (index + 0.5) / options.fps);
      if (Math.abs(video.currentTime - targetTime) > 1e-4) {
        video.currentTime = targetTime;
        await once(video, "seeked", signal);
      }
      if (signal?.aborted) throw createAbortError();
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(video, 0, 0, width, height);
      const image = ctx.getImageData(0, 0, width, height);
      rawFrames.push({ width, height, data: image.data });
      if (cleanupMode === "none") {
        emitProgress(index + 1);
      } else {
        emitProgress(Math.min(total - 1, Math.floor((index + 1) * 0.5)));
      }
    }

    if (cleanupMode === "none") {
      return { frames: rawFrames, duration: span, width: height === 0 ? 1 : width, height };
    }

    const cleanBase = lastReportedProgress;
    const cleanSpan = Math.max(1, total - cleanBase);
    const cleaned = await batchCleanFrames(
      rawFrames,
      cleanupMode,
      {
        tolerance: options.tolerance ?? 32,
        despill: options.despill ?? true,
        signal,
      },
      onProgress
        ? (done, tot) => {
            const mapped = done >= tot ? total : cleanBase + Math.floor((done / tot) * cleanSpan);
            emitProgress(mapped);
          }
        : undefined,
    );
    emitProgress(total);
    return { frames: cleaned, duration: span, width: height === 0 ? 1 : width, height };
  } finally {
    close();
  }
}
