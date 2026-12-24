// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { drawTrainingDummy, type Canvas2DLike } from "../character/dummy";
import { renderSwordsmanFrames, SWORDSMAN_FRAMES } from "../character/swordsman";

export const STAGE_SCENES = [
  { id: "cathedral", name: "暮色圣殿" },
  { id: "plains", name: "黄昏原野" },
  { id: "dungeon", name: "幽暗地牢" },
  { id: "dark", name: "纯黑审视" },
] as const;

export type StageSceneId = (typeof STAGE_SCENES)[number]["id"];

export interface PixelSurface {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function parseCssColor(col: string): [number, number, number, number] {
  const s = col.trim();
  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (h.length === 6) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
        255,
      ];
    }
    if (h.length === 3) {
      return [
        parseInt(h[0]! + h[0]!, 16),
        parseInt(h[1]! + h[1]!, 16),
        parseInt(h[2]! + h[2]!, 16),
        255,
      ];
    }
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const parts = m[1]!.split(",").map(p => Number(p.trim()));
    const a = parts.length >= 4 && Number.isFinite(parts[3]) ? Math.round(Math.max(0, Math.min(1, parts[3]!)) * 255) : 255;
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0, a];
  }
  return [255, 255, 255, 255];
}

function createPixelCanvas2D(width: number, height: number): { ctx: Canvas2DLike & { clearRect(x: number, y: number, w: number, h: number): void }; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(width * height * 4);
  const ctx = {
    fillStyle: "#000000" as string | CanvasGradient | CanvasPattern,
    clearRect(x: number, y: number, w: number, h: number) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * width + xx) * 4;
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
          data[o + 3] = 0;
        }
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const [sr, sg, sb, saByte] = parseCssColor(typeof this.fillStyle === "string" ? this.fillStyle : "#ffffff");
      if (saByte <= 0) return;
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      const sa = saByte / 255;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * width + xx) * 4;
          if (saByte === 255 || data[o + 3] === 0) {
            data[o] = sr;
            data[o + 1] = sg;
            data[o + 2] = sb;
            data[o + 3] = saByte;
          } else {
            const da = data[o + 3]! / 255;
            const oa = sa + da * (1 - sa);
            const inv = 1 / oa;
            data[o] = Math.round((sr * sa + data[o]! * da * (1 - sa)) * inv);
            data[o + 1] = Math.round((sg * sa + data[o + 1]! * da * (1 - sa)) * inv);
            data[o + 2] = Math.round((sb * sa + data[o + 2]! * da * (1 - sa)) * inv);
            data[o + 3] = Math.round(oa * 255);
          }
        }
      }
    },
  };
  return { ctx, data };
}

const R = (
  c: { fillStyle: string | CanvasGradient | CanvasPattern; fillRect(x: number, y: number, w: number, h: number): void },
  x: number,
  y: number,
  w: number,
  h: number,
  col: string,
) => {
  c.fillStyle = col;
  c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
};

export function drawStageBackdrop(
  ctx: { fillStyle: string | CanvasGradient | CanvasPattern; fillRect(x: number, y: number, w: number, h: number): void; clearRect(x: number, y: number, w: number, h: number): void },
  w: number,
  h: number,
  sceneId: string = "cathedral",
  t = 0,
): void {
  ctx.clearRect(0, 0, w, h);
  if (sceneId === "dark") {
    R(ctx, 0, 0, w, h, "#0b0d12");
    for (let y = 0; y < h; y += 8) {
      for (let x = 0; x < w; x += 8) {
        if (((x >> 3) + (y >> 3)) % 2 === 0) R(ctx, x, y, 8, 8, "#0f1218");
      }
    }
    R(ctx, 0, h * 0.78, w, 1, "rgba(255,255,255,0.08)");
    return;
  }

  const gndY = Math.round(h * 0.76);
  if (sceneId === "plains") {
    const sky = ["#181426", "#2a1f3d", "#4a2c4a", "#783f4d", "#a65c4b"];
    const bh = Math.ceil(gndY / sky.length);
    for (let i = 0; i < sky.length; i++) R(ctx, 0, i * bh, w, bh + 1, sky[i]!);
    R(ctx, 0, gndY - 14, w * 0.45, 16, "#241c2c");
    R(ctx, w * 0.35, gndY - 18, w * 0.65, 20, "#1d1726");
    R(ctx, 0, gndY, w, h - gndY, "#171d1a");
    R(ctx, 0, gndY, w, 2, "#3c5439");
    for (let x = 0; x < w; x += 14) {
      R(ctx, x, gndY + 3, 8, 1, "#263626");
      const sway = Math.round(Math.sin(t * 2.5 + x * 0.2));
      R(ctx, x + 2 + sway, gndY - 3, 1, 3, "#4e6e48");
    }
    return;
  }

  if (sceneId === "dungeon") {
    R(ctx, 0, 0, w, gndY, "#101218");
    for (let y = 8; y < gndY; y += 16) {
      const off = y % 32 === 8 ? 0 : 12;
      for (let x = -off; x < w; x += 24) {
        R(ctx, x + 1, y + 1, 22, 14, "#171a23");
        R(ctx, x + 1, y + 1, 22, 1, "#212633");
      }
    }
    const fl = Math.sin(t * 14) * 1.5;
    R(ctx, w * 0.18 - 10, gndY * 0.42 - 10, 24, 24, "rgba(255,140,48,0.10)");
    R(ctx, w * 0.18, gndY * 0.42 + fl, 4, 5, "#ff7b24");
    R(ctx, w * 0.18 + 1, gndY * 0.42 + 1, 2, 3, "#ffe89e");
    R(ctx, 0, gndY, w, h - gndY, "#13161e");
    R(ctx, 0, gndY, w, 2, "#353c4f");
    return;
  }

  const sky = ["#0b0f1e", "#121830", "#1a2342", "#263055", "#383c63"];
  const bh = Math.ceil(gndY / sky.length);
  for (let i = 0; i < sky.length; i++) R(ctx, 0, i * bh, w, bh + 1, sky[i]!);
  for (let i = 0; i < 16; i++) {
    const sx = (i * 47 + 11) % w;
    const sy = (i * 23 + 7) % Math.max(12, gndY - 18);
    const tw = 0.45 + 0.55 * Math.sin(t * 3 + i);
    R(ctx, sx, sy, 1, 1, `rgba(225,236,255,${tw.toFixed(2)})`);
  }
  for (let px = Math.round(w * 0.12); px < w; px += Math.round(w * 0.38)) {
    R(ctx, px, gndY - 56, 12, 56, "#192033");
    R(ctx, px + 2, gndY - 56, 3, 56, "#27314c");
  }
  R(ctx, 0, gndY, w, h - gndY, "#151926");
  R(ctx, 0, gndY, w, 2, "#4a5c82");
  for (let x = 0; x < w; x += 22) {
    R(ctx, x, gndY + 5, 20, 8, "#1c2233");
    R(ctx, x, gndY + 5, 20, 1, "#2b354f");
  }
}

export interface StageRenderOptions {
  width?: number;
  height?: number;
  sceneId?: string;
  anchorType?: string;
  character?: "dummy" | "swordsman" | "none" | string;
  actor?: "dummy" | "swordsman" | "none" | string;
  frameIndex?: number;
  frameCount?: number;
  triggerFrame?: number;
  timeSec?: number;
}

export interface StageBackdropAndCharacterPixels {
  backdrop: PixelSurface;
  character: PixelSurface;
}

const swordsmanCache = new Map<string, Uint8ClampedArray[]>();

function getSwordsmanFrame(w: number, h: number, frameIndex: number): Uint8ClampedArray {
  const key = `${w}x${h}`;
  let frames = swordsmanCache.get(key);
  if (!frames) {
    frames = renderSwordsmanFrames(w, h, SWORDSMAN_FRAMES);
    swordsmanCache.set(key, frames);
  }
  const idx = ((frameIndex % frames.length) + frames.length) % frames.length;
  return frames[idx]!;
}

export function renderStageBackdropAndCharacter(opts: StageRenderOptions): StageBackdropAndCharacterPixels;
export function renderStageBackdropAndCharacter(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts?: StageRenderOptions,
): void;
export function renderStageBackdropAndCharacter(
  ctxOrOpts: CanvasRenderingContext2D | StageRenderOptions,
  w?: number,
  h?: number,
  optsArg?: StageRenderOptions,
): StageBackdropAndCharacterPixels | void {
  if (typeof (ctxOrOpts as CanvasRenderingContext2D).fillRect === "function") {
    const ctx = ctxOrOpts as CanvasRenderingContext2D;
    const cw = w ?? 128;
    const ch = h ?? 128;
    const opts = optsArg || {};
    const sceneId = opts.sceneId || "cathedral";
    const anchorType = opts.anchorType || "weapon";
    const actor = opts.character || opts.actor || "dummy";
    const frameIndex = opts.frameIndex ?? 0;
    const triggerFrame = opts.triggerFrame ?? 6;
    const timeSec = opts.timeSec ?? 0;

    drawStageBackdrop(ctx, cw, ch, sceneId, timeSec);
    if (actor === "none") return;

    if (actor === "swordsman") {
      const sw = 128;
      const sh = 128;
      const pixels = getSwordsmanFrame(sw, sh, frameIndex);
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const o = (y * sw + x) * 4;
          const a = pixels[o + 3]!;
          if (a === 0) continue;
          ctx.fillStyle = `rgba(${pixels[o]},${pixels[o + 1]},${pixels[o + 2]},${(a / 255).toFixed(3)})`;
          ctx.fillRect(
            Math.round((x / sw) * cw),
            Math.round((y / sh) * ch),
            Math.max(1, Math.ceil(cw / sw)),
            Math.max(1, Math.ceil(ch / sh)),
          );
        }
      }
      return;
    }

    if (anchorType === "caster_to_target") {
      const mx = Math.round(cw * 0.14);
      const my = Math.round(ch * 0.5);
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(mx, my, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.38)";
      ctx.fillRect(mx - 1, my - 1, 2, 2);
      drawTrainingDummy(ctx, cw * 0.76, ch * 0.76, frameIndex, triggerFrame);
    } else if (anchorType === "body") {
      drawTrainingDummy(ctx, cw * 0.5, ch * 0.76, frameIndex, -999);
    } else {
      drawTrainingDummy(ctx, cw * 0.5, ch * 0.76, frameIndex, triggerFrame);
    }
    return;
  }

  const opts = (ctxOrOpts as StageRenderOptions) || {};
  const width = opts.width ?? 128;
  const height = opts.height ?? 128;
  const sceneId = opts.sceneId || "cathedral";
  const actor = opts.character || opts.actor || "dummy";
  const frameIndex = opts.frameIndex ?? 0;
  const frameCount = Math.max(1, opts.frameCount ?? 24);
  const triggerFrame = opts.triggerFrame ?? 6;
  const timeSec = opts.timeSec ?? frameIndex / frameCount;

  const bgCanvas = createPixelCanvas2D(width, height);
  drawStageBackdrop(bgCanvas.ctx, width, height, sceneId, timeSec);

  const charCanvas = createPixelCanvas2D(width, height);
  if (actor === "swordsman") {
    const frame = getSwordsmanFrame(width, height, frameIndex);
    charCanvas.data.set(frame);
  } else if (actor === "dummy") {
    const anchorType = opts.anchorType || "target";
    const cx = anchorType === "caster_to_target" ? width * 0.76 : width * 0.5;
    drawTrainingDummy(charCanvas.ctx, cx, height * 0.78, frameIndex, triggerFrame);
  }

  return {
    backdrop: { width, height, data: bgCanvas.data },
    character: { width, height, data: charCanvas.data },
  };
}
