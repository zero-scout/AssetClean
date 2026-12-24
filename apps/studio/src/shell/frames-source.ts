import { createId } from "../model";
import { canvasToBlob, type Pixels } from "../tools/image";
import type { FrameAlignAnchor } from "../tools/spritesheet";

export type FramesMode = "video" | "sheet" | "ai";

export function gridInput(value: string, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(Number(value)) || min));
}

export const FRAMES_MODE_LABEL: Record<FramesMode, string> = {
  sheet: "雪碧图 / PNG 序列",
  video: "视频拆帧",
  ai: "AI 生成序列帧",
};

export const ALIGN_LABEL: Record<FrameAlignAnchor, string> = {
  bottom: "脚底居中",
  center: "画面居中",
  none: "不裁切",
};

export interface FrameSourceJob {
  busyMode: FramesMode | null;
  progress: string;
  run: (
    fallback: string,
    work: (signal: AbortSignal, progress: (text: string) => void) => Promise<void>,
    keepStatus?: boolean,
  ) => Promise<void>;
  select: (name?: string) => void;
  setName: (name: string) => void;
  fail: (message: string) => void;
  publish: (entries: FrameEntry[], status: string, name?: string) => void;
}

export type FrameEntry = {
  id: string;
  name: string;
  pixels: Pixels;
  thumbUrl: string;
  enabled: boolean;
};

const THUMB_MAX_SIDE = 128;

export function revokeFrameEntries(entries: FrameEntry[]): void {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  for (const entry of entries) {
    if (entry.thumbUrl.startsWith("blob:")) URL.revokeObjectURL(entry.thumbUrl);
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * 异步构建小尺寸缩略图 ObjectURL（AUDIT-P2-13）：
 * 复用单张离屏缩略图 canvas + 异步 canvasToBlob，不保留 240 份全尺寸 <canvas> 和同步 PNG Base64 字符串。
 */
export async function buildEntriesAsync(frames: Pixels[], stem: string, signal?: AbortSignal): Promise<FrameEntry[]> {
  const srcCanvas = document.createElement("canvas");
  const srcCtx = srcCanvas.getContext("2d")!;
  const thumbCanvas = document.createElement("canvas");
  const thumbCtx = thumbCanvas.getContext("2d")!;
  const entries: FrameEntry[] = [];
  try {
    for (let index = 0; index < frames.length; index += 1) {
      if (signal?.aborted) {
        const err = new Error("操作已取消");
        err.name = "AbortError";
        throw err;
      }
      const pixels = frames[index]!;
      const scale = Math.min(1, THUMB_MAX_SIDE / Math.max(1, pixels.width, pixels.height));
      const tw = Math.max(1, Math.round(pixels.width * scale));
      const th = Math.max(1, Math.round(pixels.height * scale));
      if (srcCanvas.width !== pixels.width || srcCanvas.height !== pixels.height) {
        srcCanvas.width = pixels.width;
        srcCanvas.height = pixels.height;
      }
      srcCtx.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
      thumbCanvas.width = tw;
      thumbCanvas.height = th;
      thumbCtx.clearRect(0, 0, tw, th);
      thumbCtx.drawImage(srcCanvas, 0, 0, tw, th);
      const blob = await canvasToBlob(thumbCanvas, "image/png");
      if (signal?.aborted) {
        const err = new Error("操作已取消");
        err.name = "AbortError";
        throw err;
      }
      const pad = String(index + 1).padStart(3, "0");
      entries.push({
        id: createId("frame"),
        name: `${stem}_${pad}.png`,
        pixels,
        thumbUrl: URL.createObjectURL(blob),
        enabled: true,
      });
    }
    return entries;
  } catch (err) {
    revokeFrameEntries(entries);
    throw err;
  }
}
