import type { AnimationLoopMode } from "../model";
import { blackToAlpha, crop, removeSolidBackground, trimTransparent, type Pixels } from "./image";

export type SpriteSheetCleanup = "none" | "solid" | "black";
export type FrameAlignAnchor = "none" | "center" | "bottom";

export interface SliceSpriteSheetOptions {
  cols: number;
  rows: number;
  margin?: number;
  spacing?: number;
  cleanup?: SpriteSheetCleanup;
  tolerance?: number;
  skipEmpty?: boolean;
}

function hasOpaquePixel(pixels: Pixels): boolean {
  const { data } = pixels;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 0) > 4) return true;
  }
  return false;
}

function cleanupPixels(pixels: Pixels, cleanup: SpriteSheetCleanup, tolerance: number): Pixels {
  if (cleanup === "solid") return removeSolidBackground(pixels, tolerance);
  if (cleanup === "black") return blackToAlpha(pixels);
  return pixels;
}

/**
 * 把一张规则网格排列的雪碧图（cols × rows）按行列顺序切分为序列帧。
 * 支持外边距、帧间距、整图去背景与跳过空白格子。
 */
export function sliceSpriteSheet(source: Pixels, options: SliceSpriteSheetOptions): Pixels[] {
  const cols = Math.max(1, Math.floor(options.cols));
  const rows = Math.max(1, Math.floor(options.rows));
  const margin = Math.max(0, Math.floor(options.margin ?? 0));
  const spacing = Math.max(0, Math.floor(options.spacing ?? 0));
  const cleanup = options.cleanup ?? "none";
  const tolerance = options.tolerance ?? 28;
  const skipEmpty = options.skipEmpty ?? true;

  const cleaned = cleanupPixels(source, cleanup, tolerance);
  const availW = Math.max(cols, cleaned.width - margin * 2 - spacing * (cols - 1));
  const availH = Math.max(rows, cleaned.height - margin * 2 - spacing * (rows - 1));
  const cellW = Math.max(1, Math.floor(availW / cols));
  const cellH = Math.max(1, Math.floor(availH / rows));

  const frames: Pixels[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = margin + col * (cellW + spacing);
      const y = margin + row * (cellH + spacing);
      if (x >= cleaned.width || y >= cleaned.height) continue;
      const w = Math.min(cellW, cleaned.width - x);
      const h = Math.min(cellH, cleaned.height - y);
      if (w <= 0 || h <= 0) continue;
      const cell = crop(cleaned, x, y, w, h);
      if (skipEmpty && !hasOpaquePixel(cell)) continue;
      frames.push(cell);
    }
  }
  return frames;
}

/**
 * 把多帧画面裁掉透明白边后，对齐到统一画布尺寸，防止播放时人物/特效位置抖动。
 * - center: 上下左右居中
 * - bottom: 水平居中 + 底部对齐（适合地面角色行走/攻击）
 */
export function alignFrames(frames: Pixels[], anchor: FrameAlignAnchor): Pixels[] {
  if (anchor === "none" || frames.length <= 1) return frames;
  const trimmed = frames.map((frame) => trimTransparent(frame).pixels);
  const maxW = Math.max(1, ...trimmed.map((frame) => frame.width));
  const maxH = Math.max(1, ...trimmed.map((frame) => frame.height));

  return trimmed.map((frame) => {
    const out = new Uint8ClampedArray(maxW * maxH * 4);
    const offsetX = Math.floor((maxW - frame.width) / 2);
    const offsetY = anchor === "bottom" ? maxH - frame.height : Math.floor((maxH - frame.height) / 2);
    for (let y = 0; y < frame.height; y += 1) {
      const destY = offsetY + y;
      if (destY < 0 || destY >= maxH) continue;
      const srcStart = y * frame.width * 4;
      const dstStart = (destY * maxW + offsetX) * 4;
      out.set(frame.data.subarray(srcStart, srcStart + frame.width * 4), dstStart);
    }
    return { width: maxW, height: maxH, data: out };
  });
}

/** 按循环模式生成播放帧下标序列：pingpong 会平滑折返且不重复首尾端点。 */
export function playbackSequence(length: number, loop: AnimationLoopMode): number[] {
  if (length <= 0) return [];
  const forward = Array.from({ length }, (_, index) => index);
  if (loop !== "pingpong" || length <= 2) return forward;
  const backward: number[] = [];
  for (let i = length - 2; i >= 1; i -= 1) backward.push(i);
  return [...forward, ...backward];
}

/** 按自然数字序整理序列帧文件（run_2.png 排在 run_10.png 前面）。 */
export function naturalSortFiles<T extends { name: string }>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/** 为 AI 图片接口构造规格统一的序列帧网格（cols × rows Sprite Sheet）提示词。 */
export function buildAiSpriteSheetPrompt(
  prompt: string,
  options: { cols: number; rows: number; motion?: string; stylePrompt?: string; transparent?: boolean },
): string {
  const cols = Math.max(1, Math.floor(options.cols));
  const rows = Math.max(1, Math.floor(options.rows));
  const total = cols * rows;
  const parts = [
    `2D game sprite sheet, uniform ${cols}x${rows} grid layout with exactly ${total} animation frames read left-to-right, top-to-bottom`,
    `subject: ${prompt.trim()}`,
    options.motion?.trim() ? `animation motion progression: ${options.motion.trim()}` : "smooth continuous frame-by-frame motion progression from frame 1 to final frame",
    options.stylePrompt?.trim() ? `art style: ${options.stylePrompt.trim()}` : "clean hand-painted game UI/character art style",
    `every cell must keep identical scale, framing, baseline alignment, facing direction, and generous margin inside each cell`,
    options.transparent
      ? "isolated sprite on pure transparent background, no backdrop scenery"
      : "isolated sprite on a clean uniform flat background",
    "strictly no grid divider lines, no cell borders, no numbers, no labels, no text annotations",
  ];
  return parts.join("; ");
}

/** 生成含 curveData 与 _tracks 的 Cocos Creator 动画剪辑 JSON（兼顾 2.x/3.x 元数据参考与帧轨绑定，见 AUDIT-P2-19）。 */
export function buildCocosAnimClipJson(
  name: string,
  fps: number,
  loop: AnimationLoopMode,
  frameNames: readonly string[],
): string {
  const safeFps = Math.max(1, Math.round(fps));
  const wrapMode = loop === "loop" ? 2 : loop === "pingpong" ? 22 : 1;
  const duration = Number((frameNames.length / safeFps).toFixed(4));
  const keyframes = frameNames.map((frameName, index) => ({
    frame: Number((index / safeFps).toFixed(4)),
    value: { __spriteFrameName__: frameName },
  }));
  const clip = {
    __type__: "cc.AnimationClip",
    _name: name,
    sample: safeFps,
    speed: 1,
    wrapMode,
    _duration: duration,
    frameCount: frameNames.length,
    frameNames,
    curveData: {
      comps: {
        "cc.Sprite": {
          spriteFrame: keyframes,
        },
      },
    },
    _tracks: [
      {
        __type__: "cc.animation.ObjectTrack",
        _binding: {
          component: "cc.Sprite",
          property: "spriteFrame",
        },
        _channel: {
          times: keyframes.map((item) => item.frame),
          values: frameNames.map((frameName) => ({ __spriteFrameName__: frameName })),
        },
      },
    ],
  };
  return `${JSON.stringify(clip, null, 2)}\n`;
}
