import type { Color, Layer, LayerEffectsInfo, LayerMaskData, UnitsValue } from "ag-psd";
import { toRgba8, type PixelRect, type Rgba } from "./pixels.js";

/**
 * 把 Photoshop 的蒙版和常用图层样式“烤”进图片。
 *
 * Cocos 里没有对应的实时效果，所以导出前在像素上算好：
 * - 图层蒙版 / 由矢量生成的蒙版（形状图层靠它裁出形状）；
 * - 颜色叠加、渐变叠加（线性/径向）；
 * - 投影、外发光、内阴影、内发光、描边。
 * 斜面浮雕、光泽、图案叠加不烘焙，只提示。
 * 结果是近似：模糊用三次盒式模糊代替高斯，混合模式统一按“正常”处理。
 */

export interface PlacedImage {
  image: Rgba;
  frame: PixelRect;
}

export interface MaskSource {
  mask: LayerMaskData;
  /** 图层左上角，用于 positionRelativeToLayer。 */
  layerLeft: number;
  layerTop: number;
}

export interface EffectOptions {
  resolution: number;
  globalAngle: number;
  /** 图层的填充不透明度（只影响内容和内部效果，不影响投影/描边）。 */
  fillOpacity?: number;
}

export interface EffectResult extends PlacedImage {
  applied: string[];
  skipped: string[];
  /** 渲染结果是否为全透明（例如 fillOpacity === 0 且无外部效果）。 */
  empty?: boolean;
  /** 渲染结果是否已在 applyEffects 内部完成 trimPlaced。 */
  trimmed?: boolean;
}

type Rgb = [number, number, number];

// ---------- 合并图层组 ----------

export interface CompositeItem {
  placed: PlacedImage;
  opacity: number;
  blend: string;
}

/** 合并图层组时能正确混合的模式；其他模式按“正常”处理。 */
export const SUPPORTED_BLENDS = ["normal", "pass through", "multiply", "screen", "linear dodge", "lighten", "darken"];

function blendChannel(mode: string, source: number, backdrop: number): number {
  switch (mode) {
    case "multiply": return source * backdrop;
    case "screen": return source + backdrop - source * backdrop;
    case "linear dodge": return Math.min(1, source + backdrop);
    case "lighten": return Math.max(source, backdrop);
    case "darken": return Math.min(source, backdrop);
    default: return source;
  }
}

/** 按顺序（先画的在下面）把多张图合成一张；全透明返回 undefined。 */
export function compositeItems(items: CompositeItem[]): PlacedImage | undefined {
  const visible = items.filter((item) => item.opacity > 0 && item.placed.image.width > 0 && item.placed.image.height > 0);
  if (visible.length === 0) return undefined;
  const left = Math.min(...visible.map((item) => item.placed.frame.x));
  const top = Math.min(...visible.map((item) => item.placed.frame.y));
  const right = Math.max(...visible.map((item) => item.placed.frame.x + item.placed.frame.width));
  const bottom = Math.max(...visible.map((item) => item.placed.frame.y + item.placed.frame.height));
  const width = Math.round(right - left);
  const height = Math.round(bottom - top);
  const buffer = new Float32Array(width * height * 4); // 预乘
  for (const item of visible) {
    const { image, frame } = item.placed;
    const offsetX = Math.round(frame.x - left);
    const offsetY = Math.round(frame.y - top);
    const mode = SUPPORTED_BLENDS.includes(item.blend) ? item.blend : "normal";
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const from = (y * image.width + x) * 4;
        const sa = ((image.data[from + 3] ?? 0) / 255) * item.opacity;
        if (sa <= 0) continue;
        const to = ((y + offsetY) * width + x + offsetX) * 4;
        const da = buffer[to + 3] ?? 0;
        for (let c = 0; c < 3; c += 1) {
          const cs = (image.data[from + c] ?? 0) / 255;
          const d = buffer[to + c] ?? 0;
          const cb = da > 0 ? d / da : 0;
          const mixed = mode === "normal" || mode === "pass through" ? cs : blendChannel(mode, cs, cb);
          buffer[to + c] = (1 - da) * cs * sa + (1 - sa) * d + sa * da * mixed;
        }
        buffer[to + 3] = sa + da - sa * da;
      }
    }
  }
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const a = buffer[i * 4 + 3] ?? 0;
    if (a <= 0) continue;
    out[i * 4] = clamp255((buffer[i * 4] ?? 0) / a);
    out[i * 4 + 1] = clamp255((buffer[i * 4 + 1] ?? 0) / a);
    out[i * 4 + 2] = clamp255((buffer[i * 4 + 2] ?? 0) / a);
    out[i * 4 + 3] = clamp255(a);
  }
  return trimPlaced({ image: { width, height, data: out }, frame: { x: left, y: top, width, height } });
}

// ---------- 蒙版 ----------

/** 提取单个图层生效的蒙版：若同时存在 mask 与 realMask，仅优先取已启用的 realMask（避免二次乘算导致半透明边缘变暗，AUDIT-P1-15）。 */
export function ownLayerMasks(layer: Pick<Layer, "mask" | "realMask" | "left" | "top">): MaskSource[] {
  const chosen = layer.realMask && !layer.realMask.disabled
    ? layer.realMask
    : layer.mask && !layer.mask.disabled
      ? layer.mask
      : undefined;
  return chosen ? [{ mask: chosen, layerLeft: layer.left ?? 0, layerTop: layer.top ?? 0 }] : [];
}

/** 依次乘上每个蒙版的灰度；全部遮掉时返回 undefined。 */
export function applyMasks(placed: PlacedImage, masks: MaskSource[]): PlacedImage | undefined {
  let { image } = placed;
  const { frame } = placed;
  let changed = false;
  for (const source of masks) {
    const { mask } = source;
    if (!mask || mask.disabled) continue;
    const pixels = toRgba8(mask.imageData);
    // PSD 文件中 mask.left / mask.top 始终已是文档绝对坐标，positionRelativeToLayer 仅表示移动图层时是否跟随，不应重复叠加 layerLeft/layerTop（AUDIT-P1-15）。
    const maskLeft = mask.left ?? 0;
    const maskTop = mask.top ?? 0;
    const outside = (mask.defaultColor ?? 0) >= 128 ? 255 : 0;
    const density = mask.userMaskDensity ?? 1;
    if (!changed) {
      image = { width: image.width, height: image.height, data: new Uint8Array(image.data) };
      changed = true;
    }
    const { data, width, height } = image;
    for (let y = 0; y < height; y += 1) {
      const my = frame.y + y - maskTop;
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 4 + 3;
        const alpha = data[index] ?? 0;
        if (alpha === 0) continue;
        const mx = frame.x + x - maskLeft;
        let value = outside;
        if (pixels && mx >= 0 && my >= 0 && mx < pixels.width && my < pixels.height) {
          value = pixels.data[(my * pixels.width + mx) * 4] ?? 0;
        }
        if (density < 1) value = 255 - (255 - value) * density;
        data[index] = Math.round((alpha * value) / 255);
      }
    }
  }
  return trimPlaced({ image, frame });
}

/** 剪贴蒙版：只保留落在基底图层不透明区域里的像素。 */
export function clipTo(placed: PlacedImage, base: PlacedImage): PlacedImage | undefined {
  const image = { width: placed.image.width, height: placed.image.height, data: new Uint8Array(placed.image.data) };
  for (let y = 0; y < image.height; y += 1) {
    const by = placed.frame.y + y - base.frame.y;
    for (let x = 0; x < image.width; x += 1) {
      const index = (y * image.width + x) * 4 + 3;
      const bx = placed.frame.x + x - base.frame.x;
      const baseAlpha = bx >= 0 && by >= 0 && bx < base.image.width && by < base.image.height
        ? base.image.data[(by * base.image.width + bx) * 4 + 3] ?? 0
        : 0;
      image.data[index] = Math.round(((image.data[index] ?? 0) * baseAlpha) / 255);
    }
  }
  return trimPlaced({ image, frame: placed.frame });
}

// ---------- 图层样式 ----------

const OUTER_KEYS = ["dropShadow", "outerGlow", "stroke"] as const;
const INNER_KEYS = ["solidFill", "gradientOverlay", "innerShadow", "innerGlow"] as const;
const UNSUPPORTED_KEYS = ["bevel", "satin", "patternOverlay"] as const;

export const EFFECT_NAMES: Record<string, string> = {
  dropShadow: "投影",
  outerGlow: "外发光",
  stroke: "描边",
  solidFill: "颜色叠加",
  gradientOverlay: "渐变叠加",
  innerShadow: "内阴影",
  innerGlow: "内发光",
  bevel: "斜面和浮雕",
  satin: "光泽",
  patternOverlay: "图案叠加",
};

function enabledList<T extends { enabled?: boolean }>(value: T | T[] | undefined): T[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).filter((item) => item && item.enabled !== false);
}

/** 图层上真正开启的样式名（关闭的不算）。 */
export function enabledEffectKeys(effects: LayerEffectsInfo | undefined): string[] {
  if (!effects || effects.disabled) return [];
  return Object.keys(effects).filter((key) => key !== "scale" && key !== "disabled" && enabledList((effects as Record<string, never>)[key]).length > 0);
}

export function applyEffects(placed: PlacedImage, effects: LayerEffectsInfo | undefined, options: EffectOptions): EffectResult {
  const fx = effects && !effects.disabled ? effects : undefined;
  const keys = enabledEffectKeys(fx);
  const fillOpacity = options.fillOpacity ?? 1;
  if (keys.length === 0 && fillOpacity >= 1) return { ...placed, applied: [], skipped: [] };
  const applied: string[] = [];
  const skipped = keys.filter((key) => (UNSUPPORTED_KEYS as readonly string[]).includes(key));

  // 外部效果需要的留白
  const dropShadows = enabledList(fx?.dropShadow);
  const outerGlows = enabledList(fx?.outerGlow);
  const strokes = enabledList(fx?.stroke);
  const outerStrokes = strokes.filter((item) => item.position !== "inside");
  const innerStrokes = strokes.filter((item) => item.position !== "outside");
  const innerShadows = enabledList(fx?.innerShadow);
  const innerGlows = enabledList(fx?.innerGlow).filter((item) => item.source !== "center");

  let pad = 0;
  for (const shadow of dropShadows) {
    pad = Math.max(pad, Math.ceil(px(shadow.size, options) + px(shadow.distance, options) + 2));
  }
  for (const glow of outerGlows) pad = Math.max(pad, Math.ceil(px(glow.size, options) + 2));
  for (const stroke of outerStrokes) pad = Math.max(pad, Math.ceil(px(stroke.size, options) + 1));

  const width = placed.image.width + pad * 2;
  const height = placed.image.height + pad * 2;
  const pixelCount = width * height;
  const content = new Float32Array(pixelCount * 4); // 非预乘 RGBA 0..1
  const source = placed.image.data;
  const inv255 = 1 / 255;
  if (pad === 0) {
    for (let i = 0; i < content.length; i += 1) content[i] = source[i]! * inv255;
  } else {
    const srcW = placed.image.width;
    const srcH = placed.image.height;
    for (let y = 0; y < srcH; y += 1) {
      const srcRow = y * srcW * 4;
      const dstRow = ((y + pad) * width + pad) * 4;
      const rowBytes = srcW * 4;
      for (let i = 0; i < rowBytes; i += 1) {
        content[dstRow + i] = source[srcRow + i]! * inv255;
      }
    }
  }
  const needsShape =
    innerShadows.length > 0 ||
    innerGlows.length > 0 ||
    dropShadows.length > 0 ||
    outerGlows.length > 0 ||
    strokes.length > 0;
  const shape = needsShape ? new Float32Array(pixelCount) : null;
  if (shape) {
    for (let i = 0; i < pixelCount; i += 1) shape[i] = content[i * 4 + 3]!;
  }
  const contentBox = { x: pad, y: pad, width: placed.image.width, height: placed.image.height };

  // 1. 内部效果（叠在内容上，范围不超出内容）
  for (const overlay of enabledList(fx?.gradientOverlay)) {
    applyGradientOverlay(content, width, height, contentBox, overlay, options);
    applied.push("gradientOverlay");
  }
  for (const fill of enabledList(fx?.solidFill)) {
    const rgb = toRgb(fill.color);
    const opacity = fill.opacity ?? 1;
    const keep = 1 - opacity;
    const rr = rgb[0] * opacity;
    const gg = rgb[1] * opacity;
    const bb = rgb[2] * opacity;
    for (let i = 0; i < pixelCount; i += 1) {
      const at = i * 4;
      if (content[at + 3]! === 0) continue;
      content[at] = content[at]! * keep + rr;
      content[at + 1] = content[at + 1]! * keep + gg;
      content[at + 2] = content[at + 2]! * keep + bb;
    }
    applied.push("solidFill");
  }
  for (const shadow of innerShadows) {
    applyInner(content, shape!, width, height, shadow.color, shadow.opacity ?? 0.75, px(shadow.size, options), px(shadow.choke, options), offsetOf(shadow.angle, shadow.useGlobalLight, px(shadow.distance, options), options));
    applied.push("innerShadow");
  }
  for (const glow of innerGlows) {
    applyInner(content, shape!, width, height, glow.color, glow.opacity ?? 0.75, px(glow.size, options), px(glow.choke, options), { dx: 0, dy: 0 });
    applied.push("innerGlow");
  }
  if (fillOpacity < 1) {
    for (let i = 0; i < pixelCount; i += 1) content[i * 4 + 3] = content[i * 4 + 3]! * fillOpacity;
  }

  const out = new Uint8Array(pixelCount * 4);
  const hasCompositeLayers = dropShadows.length > 0 || outerGlows.length > 0 || outerStrokes.length > 0 || innerStrokes.length > 0;
  if (!hasCompositeLayers) {
    // 仅内部效果/填充不透明度：无需分配预乘 result 缓冲与乘除 alpha
    for (let i = 0; i < pixelCount; i += 1) {
      const at = i * 4;
      const a = content[at + 3]!;
      if (a <= 0) continue;
      out[at] = clamp255(content[at]!);
      out[at + 1] = clamp255(content[at + 1]!);
      out[at + 2] = clamp255(content[at + 2]!);
      out[at + 3] = clamp255(a);
    }
  } else {
    // 2. 外部效果（画在内容下面）
    const result = new Float32Array(pixelCount * 4);
    for (const shadow of dropShadows) {
      const offset = offsetOf(shadow.angle, shadow.useGlobalLight, px(shadow.distance, options), options);
      const alpha = spreadBlur(shape!, width, height, px(shadow.size, options), px(shadow.choke, options));
      paintAlpha(result, width, height, shiftAlpha(alpha, width, height, offset.dx, offset.dy), toRgb(shadow.color), shadow.opacity ?? 0.75);
      applied.push("dropShadow");
    }
    for (const glow of outerGlows) {
      if (!glow.color) continue;
      const alpha = spreadBlur(shape!, width, height, px(glow.size, options), px(glow.choke, options));
      paintAlpha(result, width, height, alpha, toRgb(glow.color), glow.opacity ?? 0.75);
      applied.push("outerGlow");
    }
    for (const stroke of outerStrokes) {
      const size = px(stroke.size, options);
      const radius = stroke.position === "center" ? size / 2 : size;
      const alpha = dilate(shape!, width, height, radius);
      paintAlpha(result, width, height, alpha, toRgb(stroke.color), stroke.opacity ?? 1);
      applied.push("stroke");
    }

    // 3. 内容
    for (let i = 0; i < pixelCount; i += 1) {
      const at = i * 4;
      const a = content[at + 3]!;
      if (a <= 0) continue;
      const keep = 1 - a;
      result[at] = content[at]! * a + result[at]! * keep;
      result[at + 1] = content[at + 1]! * a + result[at + 1]! * keep;
      result[at + 2] = content[at + 2]! * a + result[at + 2]! * keep;
      result[at + 3] = a + result[at + 3]! * keep;
    }

    // 4. 内描边 / 居中描边的内侧部分
    for (const stroke of innerStrokes) {
      const size = px(stroke.size, options);
      const inset = stroke.position === "center" ? size / 2 : size;
      const inner = erode(shape!, width, height, inset);
      const ring = new Float32Array(pixelCount);
      for (let i = 0; i < pixelCount; i += 1) {
        const diff = shape![i]! - inner[i]!;
        ring[i] = diff > 0 ? diff : 0;
      }
      paintAlpha(result, width, height, ring, toRgb(stroke.color), stroke.opacity ?? 1, true);
      if (!applied.includes("stroke")) applied.push("stroke");
    }

    for (let i = 0; i < pixelCount; i += 1) {
      const at = i * 4;
      const a = result[at + 3]!;
      if (a <= 0) continue;
      const invA = 1 / a;
      out[at] = clamp255(result[at]! * invA);
      out[at + 1] = clamp255(result[at + 1]! * invA);
      out[at + 2] = clamp255(result[at + 2]! * invA);
      out[at + 3] = clamp255(a);
    }
  }
  const rendered: PlacedImage = {
    image: { width, height, data: out },
    frame: { x: placed.frame.x - pad, y: placed.frame.y - pad, width, height },
  };
  const trimmed = trimPlaced(rendered);
  // 若 fillOpacity === 0 且无外部效果，结果应保持全透明，不得退回原始不透明的 placed（AUDIT-P1-15）。
  if (!trimmed) return { ...rendered, applied: [...new Set(applied)], skipped, empty: true, trimmed: true };
  return { ...trimmed, applied: [...new Set(applied)], skipped, trimmed: true };
}

// ---------- 实现细节 ----------

function px(value: UnitsValue | undefined, options: EffectOptions): number {
  if (!value || !Number.isFinite(value.value)) return 0;
  if (value.units === "Points") return (value.value * options.resolution) / 72;
  return Math.max(0, value.value);
}

function offsetOf(angle: number | undefined, useGlobalLight: boolean | undefined, distance: number, options: EffectOptions): { dx: number; dy: number } {
  const degrees = useGlobalLight ? options.globalAngle : (angle ?? options.globalAngle);
  const radians = (degrees * Math.PI) / 180;
  // 角度是光源方向，阴影投向反方向；屏幕坐标 y 向下
  return { dx: -Math.cos(radians) * distance, dy: Math.sin(radians) * distance };
}

function toRgb(color: Color | undefined): Rgb {
  if (!color) return [0, 0, 0];
  if ("r" in color && "g" in color && "b" in color) return [color.r / 255, color.g / 255, color.b / 255];
  if ("fr" in color && "fg" in color && "fb" in color) return [color.fr, color.fg, color.fb];
  return [0, 0, 0];
}

function mixInto(buffer: Float32Array, index: number, rgb: Rgb, amount: number): void {
  const at = index * 4;
  buffer[at] = (buffer[at] ?? 0) * (1 - amount) + rgb[0] * amount;
  buffer[at + 1] = (buffer[at + 1] ?? 0) * (1 - amount) + rgb[1] * amount;
  buffer[at + 2] = (buffer[at + 2] ?? 0) * (1 - amount) + rgb[2] * amount;
}

/** 预乘缓冲里做 source-over。 */
function over(buffer: Float32Array, index: number, rgb: Rgb, alpha: number): void {
  const at = index * 4;
  const keep = 1 - alpha;
  buffer[at] = rgb[0] * alpha + (buffer[at] ?? 0) * keep;
  buffer[at + 1] = rgb[1] * alpha + (buffer[at + 1] ?? 0) * keep;
  buffer[at + 2] = rgb[2] * alpha + (buffer[at + 2] ?? 0) * keep;
  buffer[at + 3] = alpha + (buffer[at + 3] ?? 0) * keep;
}

function paintAlpha(buffer: Float32Array, width: number, height: number, alpha: Float32Array, rgb: Rgb, opacity: number, onTop = false): void {
  for (let i = 0; i < width * height; i += 1) {
    const a = (alpha[i] ?? 0) * opacity;
    if (a <= 0) continue;
    if (onTop) over(buffer, i, rgb, Math.min(1, a));
    else over(buffer, i, rgb, Math.min(1, a));
  }
}

const GRADIENT_LUT_SIZE = 1024;
const GRADIENT_LUT_MAX_INDEX = GRADIENT_LUT_SIZE - 1;
const GRADIENT_LUT_MIN_GAP = 1 / GRADIENT_LUT_SIZE;
const LN_HALF = Math.log(0.5);

interface PreparedColorStop {
  location: number;
  r: number;
  g: number;
  b: number;
  span: number;
  midExp: number;
}

interface PreparedOpacityStop {
  location: number;
  value: number;
  span: number;
  midExp: number;
}

function prepareColorStops(colorStops: { color: Color; location: number; midpoint: number }[]): PreparedColorStop[] {
  const sorted = [...colorStops].sort((a, b) => a.location - b.location);
  const out: PreparedColorStop[] = new Array(sorted.length);
  for (let i = 0; i < sorted.length; i += 1) {
    const stop = sorted[i]!;
    const rgb = toRgb(stop.color);
    let span = 1;
    let midExp = 1;
    if (i < sorted.length - 1) {
      const next = sorted[i + 1]!;
      span = Math.max(1e-6, next.location - stop.location);
      const mid = Math.min(0.99, Math.max(0.01, next.midpoint ?? stop.midpoint ?? 0.5));
      if (Math.abs(mid - 0.5) > 1e-3) midExp = LN_HALF / Math.log(mid);
    }
    out[i] = { location: stop.location, r: rgb[0], g: rgb[1], b: rgb[2], span, midExp };
  }
  return out;
}

function prepareOpacityStops(opacityStops: { opacity: number; location: number; midpoint: number }[]): PreparedOpacityStop[] {
  const sorted = [...opacityStops].sort((a, b) => a.location - b.location);
  const out: PreparedOpacityStop[] = new Array(sorted.length);
  for (let i = 0; i < sorted.length; i += 1) {
    const stop = sorted[i]!;
    let span = 1;
    let midExp = 1;
    if (i < sorted.length - 1) {
      const next = sorted[i + 1]!;
      span = Math.max(1e-6, next.location - stop.location);
      const mid = Math.min(0.99, Math.max(0.01, next.midpoint ?? stop.midpoint ?? 0.5));
      if (Math.abs(mid - 0.5) > 1e-3) midExp = LN_HALF / Math.log(mid);
    }
    out[i] = { location: stop.location, value: stop.opacity, span, midExp };
  }
  return out;
}

function evalPreparedColor(stops: PreparedColorStop[], t: number, out: Float32Array, offset: number): void {
  const count = stops.length;
  if (count === 0) {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    return;
  }
  const first = stops[0]!;
  if (t <= first.location) {
    out[offset] = first.r;
    out[offset + 1] = first.g;
    out[offset + 2] = first.b;
    return;
  }
  const last = stops[count - 1]!;
  if (t >= last.location) {
    out[offset] = last.r;
    out[offset + 1] = last.g;
    out[offset + 2] = last.b;
    return;
  }
  for (let i = 0; i < count - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (t < a.location || t > b.location) continue;
    let local = (t - a.location) / a.span;
    if (a.midExp !== 1) local = Math.pow(local, a.midExp);
    out[offset] = a.r + (b.r - a.r) * local;
    out[offset + 1] = a.g + (b.g - a.g) * local;
    out[offset + 2] = a.b + (b.b - a.b) * local;
    return;
  }
  out[offset] = last.r;
  out[offset + 1] = last.g;
  out[offset + 2] = last.b;
}

function evalPreparedOpacity(stops: PreparedOpacityStop[], t: number): number {
  const count = stops.length;
  if (count === 0) return 1;
  const first = stops[0]!;
  if (t <= first.location) return first.value;
  const last = stops[count - 1]!;
  if (t >= last.location) return last.value;
  for (let i = 0; i < count - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (t < a.location || t > b.location) continue;
    let local = (t - a.location) / a.span;
    if (a.midExp !== 1) local = Math.pow(local, a.midExp);
    return a.value + (b.value - a.value) * local;
  }
  return last.value;
}

function applyGradientOverlay(
  content: Float32Array,
  width: number,
  height: number,
  box: PixelRect,
  overlay: NonNullable<LayerEffectsInfo["gradientOverlay"]>[number],
  _options: EffectOptions,
): void {
  const gradient = overlay.gradient;
  if (!gradient || gradient.type !== "solid") return;
  const radians = ((overlay.angle ?? 90) * Math.PI) / 180;
  const dirX = Math.cos(radians);
  const dirY = -Math.sin(radians);
  const scale = overlay.scale ?? 1;
  const centerX = box.x + box.width / 2 + (overlay.offset?.x ?? 0) * box.width / 100;
  const centerY = box.y + box.height / 2 + (overlay.offset?.y ?? 0) * box.height / 100;
  const span = (Math.abs(box.width * dirX) + Math.abs(box.height * dirY)) * scale || 1;
  const radius = (Math.hypot(box.width, box.height) / 2) * scale || 1;
  const invSpan = 1 / span;
  const invHalfSpan = 2 / span;
  const invRadius = 1 / radius;
  const invTwoPi = 1 / (Math.PI * 2);
  const opacity = overlay.opacity ?? 1;
  const style = overlay.type ?? "linear";
  const reverse = Boolean(overlay.reverse);

  const colorStops = prepareColorStops(gradient.colorStops);
  const opacityStops = prepareOpacityStops(gradient.opacityStops);

  let minStopGap = Infinity;
  for (let i = 0; i < colorStops.length - 1; i += 1) {
    const gap = colorStops[i + 1]!.location - colorStops[i]!.location;
    if (gap < minStopGap) minStopGap = gap;
  }
  for (let i = 0; i < opacityStops.length - 1; i += 1) {
    const gap = opacityStops[i + 1]!.location - opacityStops[i]!.location;
    if (gap < minStopGap) minStopGap = gap;
  }

  let lut: Float32Array | null = null;
  if (minStopGap >= GRADIENT_LUT_MIN_GAP) {
    lut = new Float32Array(GRADIENT_LUT_SIZE * 4);
    for (let i = 0; i < GRADIENT_LUT_SIZE; i += 1) {
      const sampleT = i / GRADIENT_LUT_MAX_INDEX;
      const base = i * 4;
      evalPreparedColor(colorStops, sampleT, lut, base);
      lut[base + 3] = opacity * evalPreparedOpacity(opacityStops, sampleT);
    }
  }

  if (lut) {
    if (style === "linear" || (style !== "radial" && style !== "diamond" && style !== "reflected" && style !== "angle")) {
      const stepT = dirX * invSpan;
      const baseXTerm = (0.5 - centerX) * dirX;
      for (let y = 0; y < height; y += 1) {
        const baseT = 0.5 + (baseXTerm + (y + 0.5 - centerY) * dirY) * invSpan;
        const row = y * width;
        for (let x = 0; x < width; x += 1) {
          const at = (row + x) * 4;
          if (content[at + 3]! === 0) continue;
          let t = baseT + x * stepT;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          if (reverse) t = 1 - t;
          const base = ((t * GRADIENT_LUT_MAX_INDEX + 0.5) | 0) * 4;
          const amount = lut[base + 3]!;
          const keep = 1 - amount;
          content[at] = content[at]! * keep + lut[base]! * amount;
          content[at + 1] = content[at + 1]! * keep + lut[base + 1]! * amount;
          content[at + 2] = content[at + 2]! * keep + lut[base + 2]! * amount;
        }
      }
      return;
    }

    for (let y = 0; y < height; y += 1) {
      const ry = y + 0.5 - centerY;
      const ryDirY = ry * dirY;
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const at = (row + x) * 4;
        if (content[at + 3]! === 0) continue;
        const rx = x + 0.5 - centerX;
        let t: number;
        if (style === "radial") {
          t = Math.hypot(rx, ry) * invRadius;
        } else if (style === "diamond") {
          t = (Math.abs(rx) + Math.abs(ry)) * invRadius;
        } else if (style === "reflected") {
          t = Math.abs((rx * dirX + ryDirY) * invHalfSpan);
        } else {
          t = ((Math.atan2(-ry, rx) - radians) * invTwoPi + 2) % 1;
        }
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        if (reverse) t = 1 - t;
        const base = ((t * GRADIENT_LUT_MAX_INDEX + 0.5) | 0) * 4;
        const amount = lut[base + 3]!;
        const keep = 1 - amount;
        content[at] = content[at]! * keep + lut[base]! * amount;
        content[at + 1] = content[at + 1]! * keep + lut[base + 1]! * amount;
        content[at + 2] = content[at + 2]! * keep + lut[base + 2]! * amount;
      }
    }
    return;
  }

  const scratch = new Float32Array(3);
  for (let y = 0; y < height; y += 1) {
    const ry = y + 0.5 - centerY;
    const ryDirY = ry * dirY;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const at = (row + x) * 4;
      if (content[at + 3]! === 0) continue;
      const rx = x + 0.5 - centerX;
      let t: number;
      if (style === "radial") {
        t = Math.hypot(rx, ry) * invRadius;
      } else if (style === "diamond") {
        t = (Math.abs(rx) + Math.abs(ry)) * invRadius;
      } else if (style === "reflected") {
        t = Math.abs((rx * dirX + ryDirY) * invHalfSpan);
      } else if (style === "angle") {
        t = ((Math.atan2(-ry, rx) - radians) * invTwoPi + 2) % 1;
      } else {
        t = 0.5 + (rx * dirX + ryDirY) * invSpan;
      }
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      if (reverse) t = 1 - t;
      evalPreparedColor(colorStops, t, scratch, 0);
      const amount = opacity * evalPreparedOpacity(opacityStops, t);
      const keep = 1 - amount;
      content[at] = content[at]! * keep + scratch[0]! * amount;
      content[at + 1] = content[at + 1]! * keep + scratch[1]! * amount;
      content[at + 2] = content[at + 2]! * keep + scratch[2]! * amount;
    }
  }
}

/** 内阴影/内发光：内容边缘向里渐变的颜色。 */
function applyInner(
  content: Float32Array,
  shape: Float32Array,
  width: number,
  height: number,
  color: Color | undefined,
  opacity: number,
  size: number,
  choke: number,
  offset: { dx: number; dy: number },
): void {
  const inverse = new Float32Array(width * height);
  for (let i = 0; i < inverse.length; i += 1) inverse[i] = 1 - (shape[i] ?? 0);
  const spread = spreadBlur(inverse, width, height, size, choke);
  const shifted = shiftAlpha(spread, width, height, offset.dx, offset.dy, 1);
  const rgb = toRgb(color);
  for (let i = 0; i < width * height; i += 1) {
    const a = (shape[i] ?? 0) > 0 ? (shifted[i] ?? 0) * opacity : 0;
    if (a > 0) mixInto(content, i, rgb, Math.min(1, a));
  }
}

/** choke 是 0~100 的百分比：先扩张 size*choke%，再模糊剩下的部分。 */
function spreadBlur(alpha: Float32Array, width: number, height: number, size: number, chokePercent: number): Float32Array {
  const spread = (size * Math.min(100, Math.max(0, chokePercent))) / 100;
  const blurRadius = Math.max(0, size - spread);
  let result = spread >= 0.5 ? dilate(alpha, width, height, spread) : alpha;
  if (blurRadius >= 0.5) result = boxBlur3(result, width, height, blurRadius / 2);
  return result;
}

function shiftAlpha(alpha: Float32Array, width: number, height: number, dx: number, dy: number, fill = 0): Float32Array {
  const ix = Math.round(dx);
  const iy = Math.round(dy);
  if (ix === 0 && iy === 0) return alpha;
  const out = new Float32Array(width * height).fill(fill);
  for (let y = 0; y < height; y += 1) {
    const sy = y - iy;
    if (sy < 0 || sy >= height) continue;
    for (let x = 0; x < width; x += 1) {
      const sx = x - ix;
      if (sx < 0 || sx >= width) continue;
      out[y * width + x] = alpha[sy * width + sx] ?? 0;
    }
  }
  return out;
}

const EDT_INF = 0x1fffffff;
const MAX_EXACT_ALPHA_LEVELS = 32;

/**
 * 1D 整数平方欧氏距离变换（Felzenszwalb-Huttenlocher 抛物线下包络），
 * 针对已按最大膨胀半径截断的列距离平方数组 `colDistSq[rowOffset..rowOffset+width]` 运行，
 * 复杂度严格 O(width)，全空行零除法快速跳过（AUDIT-P2-19）。
 */
function edt1dRow(
  colDistSq: Int32Array,
  colRowOffset: number,
  width: number,
  v: Int32Array,
  z: Float64Array,
  maxDist: number,
  maxDistSq: number,
  innerDistSq: number,
  threshold: number,
  out: Float32Array,
  outRowOffset: number,
): void {
  let k = -1;
  for (let q = 0; q < width; q += 1) {
    const fq = colDistSq[colRowOffset + q]!;
    if (fq >= EDT_INF) continue;
    if (k < 0) {
      k = 0;
      v[0] = q;
      z[0] = -1e12;
      z[1] = 1e12;
      continue;
    }
    const qTerm = fq + q * q;
    while (true) {
      const vk = v[k]!;
      const fvk = colDistSq[colRowOffset + vk]!;
      const s = (qTerm - (fvk + vk * vk)) / (2 * (q - vk));
      if (s <= z[k]!) {
        k -= 1;
        if (k < 0) {
          k = 0;
          v[0] = q;
          z[0] = -1e12;
          z[1] = 1e12;
          break;
        }
      } else {
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = 1e12;
        break;
      }
    }
  }
  if (k < 0) return;

  let cur = 0;
  for (let q = 0; q < width; q += 1) {
    while (z[cur + 1]! < q) cur += 1;
    const outIdx = outRowOffset + q;
    if (out[outIdx]! >= threshold) continue;
    const vk = v[cur]!;
    const diff = q - vk;
    const distSq = diff * diff + colDistSq[colRowOffset + vk]!;
    if (distSq >= maxDistSq) continue;
    const weight = distSq <= innerDistSq ? 1 : maxDist - Math.sqrt(distSq);
    if (weight <= 0) continue;
    const value = threshold * weight;
    if (value > out[outIdx]!) out[outIdx] = value;
  }
}

/** 圆形欧氏膨胀：极小半径（<=1.5px）用精确核卷积，其余半径统一走 O(W·H) 可分离圆形整数距离变换（AUDIT-P2-19）。 */
export function dilateAlpha(alpha: Float32Array, width: number, height: number, radius: number): Float32Array {
  return dilate(alpha, width, height, radius);
}

function dilate(alpha: Float32Array, width: number, height: number, radius: number): Float32Array {
  if (radius < 0.5 || width <= 0 || height <= 0) return alpha;
  const total = width * height;
  if (radius <= 1.5) {
    const r = Math.ceil(radius);
    const offsets: [number, number, number][] = [];
    for (let oy = -r; oy <= r; oy += 1) {
      for (let ox = -r; ox <= r; ox += 1) {
        const distance = Math.hypot(ox, oy);
        if (distance <= radius + 0.5) offsets.push([ox, oy, Math.min(1, radius + 0.5 - distance)]);
      }
    }
    const out = new Float32Array(total);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let best = 0;
        for (const [ox, oy, weight] of offsets) {
          const sx = x + ox;
          const sy = y + oy;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const value = (alpha[sy * width + sx] ?? 0) * weight;
          if (value > best) best = value;
          if (best >= 1) break;
        }
        out[y * width + x] = best;
      }
    }
    return out;
  }

  // 收集非零 alpha 分布与紧包围盒：<= 32 个离散值时逐级精确解（0 误差），平滑渐变时保留精确 maxAlpha 核心 + 32 阶均匀超水平集
  let maxAlpha = 0;
  let minNonZero = Infinity;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  const distinct = new Set<number>();
  let overflowDistinct = false;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let rowHasAlpha = false;
    for (let x = 0; x < width; x += 1) {
      const a = alpha[row + x] ?? 0;
      if (a <= 0) continue;
      if (!rowHasAlpha) {
        rowHasAlpha = true;
        if (y < minY) minY = y;
        maxY = y;
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (a > maxAlpha) maxAlpha = a;
      if (a < minNonZero) minNonZero = a;
      if (!overflowDistinct) {
        distinct.add(a);
        if (distinct.size > MAX_EXACT_ALPHA_LEVELS) overflowDistinct = true;
      }
    }
  }
  if (maxAlpha <= 0 || maxX < 0) return new Float32Array(total);

  let thresholds: number[];
  if (!overflowDistinct) {
    thresholds = [...distinct].sort((a, b) => b - a);
  } else {
    thresholds = [maxAlpha];
    const steps = 32;
    for (let s = steps - 1; s >= 1; s -= 1) {
      const level = (maxAlpha * s) / steps;
      if (level >= minNonZero) thresholds.push(level);
    }
    if (minNonZero < thresholds[thresholds.length - 1]!) {
      thresholds.push(minNonZero);
    }
  }

  const out = new Float32Array(total);
  out.set(alpha);
  const maxDist = radius + 0.5;
  const maxDistSq = maxDist * maxDist;
  const innerDist = Math.max(0, maxDist - 1);
  const innerDistSq = innerDist * innerDist;
  const rLimit = Math.ceil(maxDist);

  // 裁剪 EDT 计算区域到含留白 rLimit 的非零 alpha 包围盒（边界外像素距所有源点严格 > maxDist，输出必为 0，maxDiff === 0）
  const bx0 = Math.max(0, minX - rLimit);
  const by0 = Math.max(0, minY - rLimit);
  const bx1 = Math.min(width - 1, maxX + rLimit);
  const by1 = Math.min(height - 1, maxY + rLimit);
  const bw = bx1 - bx0 + 1;
  const bh = by1 - by0 + 1;

  const colDistSq = new Int32Array(bw * bh);
  const belowDist = new Int32Array(bw);
  const vBuf = new Int32Array(bw);
  const zBuf = new Float64Array(bw + 1);

  let prevSiteCount = -1;
  for (const threshold of thresholds) {
    // 1) 列方向 1D 二值距离变换（按行主序前后两次纯整数扫描，L1 缓存连续，超半径截断为 EDT_INF）
    let siteCount = 0;
    const cap = rLimit + 1;
    const firstSrcRow = by0 * width + bx0;
    for (let lx = 0; lx < bw; lx += 1) {
      if ((alpha[firstSrcRow + lx] ?? 0) >= threshold) {
        colDistSq[lx] = 0;
        siteCount += 1;
      } else {
        colDistSq[lx] = cap;
      }
    }
    for (let ly = 1; ly < bh; ly += 1) {
      const row = ly * bw;
      const prevRow = row - bw;
      const srcRow = (by0 + ly) * width + bx0;
      for (let lx = 0; lx < bw; lx += 1) {
        const idx = row + lx;
        if ((alpha[srcRow + lx] ?? 0) >= threshold) {
          colDistSq[idx] = 0;
          siteCount += 1;
        } else {
          const up = colDistSq[prevRow + lx]!;
          colDistSq[idx] = up <= rLimit ? up + 1 : cap;
        }
      }
    }
    if (siteCount === 0 || siteCount === prevSiteCount) continue;
    prevSiteCount = siteCount;

    const lastRow = (bh - 1) * bw;
    for (let lx = 0; lx < bw; lx += 1) {
      const d = colDistSq[lastRow + lx]!;
      belowDist[lx] = d;
      colDistSq[lastRow + lx] = d <= rLimit ? d * d : EDT_INF;
    }
    for (let ly = bh - 2; ly >= 0; ly -= 1) {
      const row = ly * bw;
      for (let lx = 0; lx < bw; lx += 1) {
        const idx = row + lx;
        const cur = colDistSq[idx]!;
        if (cur === 0) {
          belowDist[lx] = 0;
          continue;
        }
        const down = belowDist[lx]! <= rLimit ? belowDist[lx]! + 1 : cap;
        const best = cur < down ? cur : down;
        belowDist[lx] = best;
        colDistSq[idx] = best <= rLimit ? best * best : EDT_INF;
      }
    }

    // 2) 行方向 1D 抛物线下包络 EDT 并写回精确圆锥权重
    for (let ly = 0; ly < bh; ly += 1) {
      edt1dRow(colDistSq, ly * bw, bw, vBuf, zBuf, maxDist, maxDistSq, innerDistSq, threshold, out, (by0 + ly) * width + bx0);
    }
  }
  return out;
}

function erode(alpha: Float32Array, width: number, height: number, radius: number): Float32Array {
  const inverse = new Float32Array(width * height);
  for (let i = 0; i < inverse.length; i += 1) inverse[i] = 1 - (alpha[i] ?? 0);
  const grown = dilate(inverse, width, height, radius);
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i += 1) out[i] = Math.max(0, 1 - (grown[i] ?? 0));
  return out;
}

/** 三次盒式模糊 ≈ 高斯模糊（双缓冲复用 + 行主序垂直遍历，零逐列 cache-miss）。 */
function boxBlur3(alpha: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const radius = Math.max(1, Math.round(sigma));
  const total = width * height;
  const bufA = new Float32Array(total);
  const bufB = new Float32Array(total);
  const colSums = new Float64Array(width);
  let src = alpha;
  for (let pass = 0; pass < 3; pass += 1) {
    boxBlurHorizontal(src, bufA, width, height, radius);
    boxBlurVertical(bufA, bufB, width, height, radius, colSums);
    src = bufB;
  }
  return bufB;
}

function boxBlurHorizontal(input: Float32Array, out: Float32Array, width: number, height: number, radius: number): void {
  const size = radius * 2 + 1;
  const initEnd = Math.min(width - 1, radius);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= initEnd; x += 1) sum += input[row + x] ?? 0;
    for (let x = 0; x < width; x += 1) {
      out[row + x] = sum / size;
      const add = x + radius + 1;
      const remove = x - radius;
      sum += (add < width ? input[row + add] ?? 0 : 0) - (remove >= 0 ? input[row + remove] ?? 0 : 0);
    }
  }
}

function boxBlurVertical(
  input: Float32Array,
  out: Float32Array,
  width: number,
  height: number,
  radius: number,
  colSums: Float64Array,
): void {
  const size = radius * 2 + 1;
  colSums.fill(0);
  const initEnd = Math.min(height - 1, radius);
  for (let y = 0; y <= initEnd; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) colSums[x] = colSums[x]! + (input[row + x] ?? 0);
  }
  for (let y = 0; y < height; y += 1) {
    const outRow = y * width;
    const addY = y + radius + 1;
    const remY = y - radius;
    const hasAdd = addY < height;
    const hasRem = remY >= 0;
    if (hasAdd && hasRem) {
      const addRow = addY * width;
      const remRow = remY * width;
      for (let x = 0; x < width; x += 1) {
        const s = colSums[x]!;
        out[outRow + x] = s / size;
        colSums[x] = s + ((input[addRow + x] ?? 0) - (input[remRow + x] ?? 0));
      }
    } else if (hasAdd) {
      const addRow = addY * width;
      for (let x = 0; x < width; x += 1) {
        const s = colSums[x]!;
        out[outRow + x] = s / size;
        colSums[x] = s + (input[addRow + x] ?? 0);
      }
    } else if (hasRem) {
      const remRow = remY * width;
      for (let x = 0; x < width; x += 1) {
        const s = colSums[x]!;
        out[outRow + x] = s / size;
        colSums[x] = s - (input[remRow + x] ?? 0);
      }
    } else {
      for (let x = 0; x < width; x += 1) {
        out[outRow + x] = colSums[x]! / size;
      }
    }
  }
}

function clamp255(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 255;
  return (value * 255 + 0.5) | 0;
}

/** 去掉四周全透明的行列；全透明返回 undefined。 */
export function trimPlaced(placed: PlacedImage): PlacedImage | undefined {
  const { image, frame } = placed;
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if ((image.data[(y * image.width + x) * 4 + 3] ?? 0) > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return undefined;
  if (minX === 0 && minY === 0 && maxX === image.width - 1 && maxY === image.height - 1) return placed;
  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const from = ((y + minY) * image.width + minX) * 4;
    data.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }
  return { image: { width, height, data }, frame: { x: frame.x + minX, y: frame.y + minY, width, height } };
}

export { OUTER_KEYS, INNER_KEYS, UNSUPPORTED_KEYS };
