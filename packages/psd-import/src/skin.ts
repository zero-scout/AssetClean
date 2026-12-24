import type { Layer, Psd } from "ag-psd";
import { applyEffects, applyMasks, clipTo, compositeItems, ownLayerMasks, trimPlaced, type CompositeItem, type MaskSource, type PlacedImage } from "./effects.js";
import { cropRect, extractFrame, maxDifference, nineSlice, paste, resize, writeFrame, type Insets } from "./image-ops.js";
import { toRgba8, type PixelRect, type Rgba } from "./pixels.js";
import { encodePng } from "./png.js";

/**
 * 换皮回流：已有的 Cocos Prefab → 分层 PSD 模板 → 美术重画 → 写回原图。
 *
 * 换皮模板由 Cocos 扩展导出（节点位置、每个 Sprite 用哪张图的哪块区域）；
 * 这里负责：模板 → PSD（templateToPsd），改好的 PSD → 换皮包（psdToSkin）。
 * 写回时只改原图像素，节点、脚本、资源 UUID 都不动。
 */

export const SKIN_TEMPLATE_FORMAT = "cocos-ui-studio/skin-template";
export const SKIN_PACKAGE_FORMAT = "cocos-ui-studio/skin-package";

export interface SkinTemplateImage {
  /** ImageAsset 的 UUID（写回目标）。 */
  uuid: string;
  url: string;
  /** 模板目录里的副本，例如 images/<uuid>.png。 */
  file: string;
  width: number;
  height: number;
  /** 原图扩展名；只有 png 能写回。 */
  ext: string;
}

export interface SkinTemplateSprite {
  frameUuid: string;
  imageUuid: string;
  /** SpriteFrame 的名字（网页画布按文件名批量替换时用）；2026-11 之前导出的模板没有。 */
  frameName?: string;
  /** SpriteFrame 在贴图里的区域（像素，左上为原点）。 */
  rect: PixelRect;
  rotated: boolean;
  originalSize: { width: number; height: number };
  /** 裁掉透明边后，帧中心相对原始中心的偏移（y 向上）。 */
  offset: { x: number; y: number };
  insets: Insets;
  type: "simple" | "sliced" | "tiled" | "filled";
  trim: boolean;
  /** Sprite.color，#RRGGBBAA。 */
  color: string;
}

export interface SkinTemplateNode {
  /** PSD 里对应图层的路径（组名/图层名，同级重名已加 #n）。 */
  layerPath: string;
  name: string;
  /** Prefab 里节点的 fileId（便于追查）。 */
  fileId: string | null;
  depth: number;
  hasChildren: boolean;
  active: boolean;
  /** 节点自己的 UIOpacity（0~1）。 */
  opacity: number;
  /** 画布坐标（左上为原点）。 */
  rect: PixelRect;
  sprite?: SkinTemplateSprite;
  label?: { text: string; fontSize: number; color: string; align: "left" | "center" | "right" };
}

export interface SkinTemplate {
  format: typeof SKIN_TEMPLATE_FORMAT;
  version: 1;
  prefab: { url: string; uuid: string; name: string };
  canvas: { width: number; height: number };
  images: SkinTemplateImage[];
  /** 渲染顺序：父节点在前，子节点按顺序在后（后面的在上层）。 */
  nodes: SkinTemplateNode[];
}

export interface SkinImageResult {
  uuid: string;
  url: string;
  file: string;
  width: number;
  height: number;
  bytes: Uint8Array;
  /** 写回后画面会变的全部节点：改动的帧被哪些节点使用（含没改、隐藏的节点）。 */
  nodes: string[];
  /** 美术在 PSD 里实际改了的节点。 */
  changedNodes: string[];
  /** 写进了哪些帧（SpriteFrame UUID），用来查别的资源有没有用到。 */
  frames: string[];
}

export interface SkinResult {
  images: SkinImageResult[];
  warnings: string[];
  stats: { spriteNodes: number; changedNodes: number; unchangedNodes: number; missingLayers: number; writtenImages: number; skippedImages: number };
}

// ---------- 模板 → PSD ----------

/** 按模板把每个 Sprite 节点画成它在界面上的样子，生成分层 PSD 结构（交给 ag-psd writePsd）。 */
export function templateToPsd(template: SkinTemplate, images: Map<string, Rgba>): { psd: Psd; warnings: string[] } {
  const warnings: string[] = [];
  const { width, height } = template.canvas;
  const roots: Layer[] = [];
  const groups = new Map<string, Layer>();
  const composite: CompositeItem[] = [];
  // 组路径 → 累计透明度、是否显示（父节点隐藏时子节点也不显示）
  const groupState = new Map<string, { opacity: number; visible: boolean }>();
  const unusable = new Map<string, string[]>();

  for (const node of template.nodes) {
    const parentPath = parentOf(node.layerPath, node.hasChildren);
    const parentState = (parentPath ? groupState.get(parentPath) : undefined) ?? { opacity: 1, visible: true };
    const target = (parentPath ? groups.get(parentPath)?.children : roots) ?? roots;
    const effectiveOpacity = parentState.opacity * node.opacity;
    const effectiveVisible = parentState.visible && node.active;
    let selfOpacity = node.opacity;
    let layerTarget = target;
    if (node.hasChildren) {
      const groupPath = node.layerPath.slice(0, node.layerPath.lastIndexOf("/"));
      const group: Layer = { name: lastSegment(groupPath), children: [], opened: true, opacity: node.opacity, hidden: !node.active };
      target.push(group);
      groups.set(groupPath, group);
      groupState.set(groupPath, { opacity: effectiveOpacity, visible: effectiveVisible });
      layerTarget = group.children!;
      selfOpacity = 1;
    }
    if (node.sprite) {
      const source = images.get(node.sprite.imageUuid);
      if (!source) {
        unusable.set(node.sprite.imageUuid, [...(unusable.get(node.sprite.imageUuid) ?? []), node.layerPath]);
        continue;
      }
      if (node.sprite.type === "tiled" || node.sprite.type === "filled") {
        warnings.push(`节点“${node.layerPath}”是 ${node.sprite.type} 类型的 Sprite，PSD 里按拉伸显示，写回时会按拉伸反算。`);
      }
      const shown = renderSprite(node, source);
      const rect = roundRect(node.rect);
      // 有子节点时隐藏放在组上，自己的图层保持显示
      layerTarget.push({ name: lastSegment(node.layerPath), left: rect.x, top: rect.y, right: rect.x + shown.width, bottom: rect.y + shown.height, imageData: toPixelData(shown), opacity: selfOpacity, hidden: node.hasChildren ? false : !node.active });
      if (effectiveVisible) composite.push({ placed: { image: shown, frame: { x: rect.x, y: rect.y, width: shown.width, height: shown.height } }, opacity: effectiveOpacity, blend: "normal" });
    } else if (node.label) {
      const rect = roundRect(node.rect);
      const color = hexToRgb(node.label.color);
      layerTarget.push({
        name: lastSegment(node.layerPath),
        left: rect.x,
        top: rect.y,
        right: rect.x + Math.max(1, rect.width),
        bottom: rect.y + Math.max(1, rect.height),
        imageData: toPixelData({ width: Math.max(1, rect.width), height: Math.max(1, rect.height), data: new Uint8Array(Math.max(1, rect.width) * Math.max(1, rect.height) * 4) }),
        hidden: node.hasChildren ? false : !node.active,
        text: {
          text: node.label.text,
          transform: [1, 0, 0, 1, rect.x + (node.label.align === "center" ? rect.width / 2 : node.label.align === "right" ? rect.width : 0), rect.y + rect.height / 2 + node.label.fontSize * 0.35],
          style: { font: { name: "MicrosoftYaHei" }, fontSize: node.label.fontSize, fillColor: { r: color[0], g: color[1], b: color[2] } },
          paragraphStyle: { justification: node.label.align },
        },
      });
    }
  }

  const flattened = compositeItems(composite);
  const canvas: Rgba = { width, height, data: new Uint8Array(width * height * 4) };
  if (flattened) paste(canvas, flattened.image, flattened.frame.x, flattened.frame.y);
  for (const [uuid, nodes] of unusable) {
    const info = template.images.find((image) => image.uuid === uuid);
    const what = info ? `原图 ${info.url}${info.ext.toLowerCase() !== ".png" ? ` 是 ${info.ext}，暂时只能换 PNG` : " 读不出来"}` : `原图（UUID ${uuid}）不在模板里`;
    warnings.push(`${what}：节点${nodes.map((node) => `“${node}”`).join("、")} 不会出现在 PSD 里。`);
  }
  return { psd: { width, height, children: roots, imageData: toPixelData(canvas) } as Psd, warnings };
}

/** 节点在界面上显示的样子（尺寸 = 节点尺寸）。 */
export function renderSprite(node: SkinTemplateNode, source: Rgba): Rgba {
  const sprite = node.sprite!;
  const rect = roundRect(node.rect);
  const frame = extractFrame(source, sprite.rect, sprite.rotated);
  let shown: Rgba;
  if (sprite.type === "sliced") shown = nineSlice(frame, sprite.insets, rect.width, rect.height);
  else if (sprite.trim || isUntrimmed(sprite)) shown = resize(frame, rect.width, rect.height);
  else shown = resize(untrimmed(frame, sprite), rect.width, rect.height);
  return tint(shown, sprite.color);
}

// ---------- 改好的 PSD → 换皮包 ----------

/** 读改好的 PSD（ag-psd useImageData），按模板把每个 Sprite 节点的新画面反算回原图。 */
export async function psdToSkin(psd: Psd, template: SkinTemplate, images: Map<string, Rgba>): Promise<SkinResult> {
  const warnings: string[] = [];
  const stats = { spriteNodes: 0, changedNodes: 0, unchangedNodes: 0, missingLayers: 0, writtenImages: 0, skippedImages: 0 };
  const layers = new Map<string, Layer>();
  indexLayers(psd.children ?? [], "", layers, warnings);

  // 每张原图：起点是原像素，按帧写入改动
  const outputs = new Map<string, { image: Rgba; changed: string[]; frames: Map<string, { node: string; pixels: Rgba }> }>();
  const imageInfo = new Map(template.images.map((image) => [image.uuid, image]));

  for (const node of template.nodes) {
    if (!node.sprite) continue;
    stats.spriteNodes += 1;
    const source = images.get(node.sprite.imageUuid);
    const info = imageInfo.get(node.sprite.imageUuid);
    if (!source || !info) continue;
    const layer = layers.get(node.layerPath);
    if (!layer) {
      stats.missingLayers += 1;
      warnings.push(`PSD 里找不到图层“${node.layerPath}”（被删除或改名了），这个节点保持原图。`);
      continue;
    }
    const rect = roundRect(node.rect);
    // 原本隐藏的节点在 PSD 里也是隐藏图层：读回时忽略图层自身的隐藏状态
    const placed = rasterize(layer, [], true);
    if (!placed) {
      warnings.push(`图层“${node.layerPath}”是空的，没有写回（如果是想删掉这个元素，请在 Cocos 里隐藏节点）。`);
      continue;
    }
    const shown: Rgba = { width: rect.width, height: rect.height, data: new Uint8Array(rect.width * rect.height * 4) };
    paste(shown, cropRect(placed.image, { x: rect.x - placed.frame.x, y: rect.y - placed.frame.y, width: rect.width, height: rect.height }), 0, 0);
    const original = renderSprite(node, source);
    if (maxDifference(shown, original) <= 2) {
      stats.unchangedNodes += 1;
      continue;
    }
    stats.changedNodes += 1;
    if (info.ext.toLowerCase() !== ".png") {
      warnings.push(`节点“${node.layerPath}”改了，但原图 ${info.url} 是 ${info.ext} 格式，暂时只能写回 PNG，已跳过。`);
      continue;
    }
    const frame = toFrame(untint(shown, node.sprite.color), node.sprite);
    const output = outputs.get(node.sprite.imageUuid) ?? { image: { width: source.width, height: source.height, data: new Uint8Array(source.data) }, changed: [] as string[], frames: new Map<string, { node: string; pixels: Rgba }>() };
    outputs.set(node.sprite.imageUuid, output);
    output.changed.push(node.layerPath);
    const existing = output.frames.get(node.sprite.frameUuid);
    if (existing) {
      // 同一帧被多个节点使用：以第一个改动为准
      if (maxDifference(existing.pixels, frame) > 24) {
        warnings.push(`“${existing.node}”和“${node.layerPath}”用的是同一张图，但两处画得不一样，只采用了“${existing.node}”的版本。`);
      }
      continue;
    }
    output.frames.set(node.sprite.frameUuid, { node: node.layerPath, pixels: frame });
    writeFrame(output.image, node.sprite.rect, node.sprite.rotated, frame);
  }

  const results: SkinImageResult[] = [];
  for (const [uuid, output] of outputs) {
    const info = imageInfo.get(uuid)!;
    // 用到同一帧的节点都会跟着变（同一 Prefab 里共用这张图的、隐藏的也算）
    const affected = template.nodes.filter((item) => item.sprite?.imageUuid === uuid && output.frames.has(item.sprite.frameUuid)).map((item) => item.layerPath);
    results.push({
      uuid,
      url: info.url,
      file: `images/${uuid}.png`,
      width: output.image.width,
      height: output.image.height,
      bytes: await encodePng(output.image),
      nodes: affected,
      changedNodes: output.changed,
      frames: [...output.frames.keys()],
    });
  }
  stats.writtenImages = results.length;
  stats.skippedImages = template.images.length - results.length;
  return { images: results, warnings, stats };
}

/** 显示图 → 帧像素（renderSprite 的逆操作）。 */
function toFrame(shown: Rgba, sprite: SkinTemplateSprite): Rgba {
  const { width, height } = sprite.rect;
  if (sprite.type === "sliced") return nineSlice(shown, sprite.insets, width, height);
  if (sprite.trim || isUntrimmed(sprite)) return resize(shown, width, height);
  const full = resize(shown, sprite.originalSize.width, sprite.originalSize.height);
  const at = trimmedPosition(sprite);
  return cropRect(full, { x: at.x, y: at.y, width, height });
}

export function isUntrimmed(sprite: SkinTemplateSprite): boolean {
  return Math.round(sprite.originalSize.width) === Math.round(sprite.rect.width) && Math.round(sprite.originalSize.height) === Math.round(sprite.rect.height);
}

export function trimmedPosition(sprite: SkinTemplateSprite): { x: number; y: number } {
  return {
    x: Math.round((sprite.originalSize.width - sprite.rect.width) / 2 + sprite.offset.x),
    y: Math.round((sprite.originalSize.height - sprite.rect.height) / 2 - sprite.offset.y),
  };
}

function untrimmed(frame: Rgba, sprite: SkinTemplateSprite): Rgba {
  const out: Rgba = { width: Math.round(sprite.originalSize.width), height: Math.round(sprite.originalSize.height), data: new Uint8Array(Math.round(sprite.originalSize.width) * Math.round(sprite.originalSize.height) * 4) };
  const at = trimmedPosition(sprite);
  paste(out, frame, at.x, at.y);
  return out;
}

function tint(image: Rgba, color: string): Rgba {
  const [r, g, b, a] = hexToRgba(color);
  if (r === 255 && g === 255 && b === 255 && a === 255) return image;
  const out = new Uint8Array(image.data);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = Math.round(((out[i] ?? 0) * r) / 255);
    out[i + 1] = Math.round(((out[i + 1] ?? 0) * g) / 255);
    out[i + 2] = Math.round(((out[i + 2] ?? 0) * b) / 255);
    out[i + 3] = Math.round(((out[i + 3] ?? 0) * a) / 255);
  }
  return { width: image.width, height: image.height, data: out };
}

function untint(image: Rgba, color: string): Rgba {
  const [r, g, b, a] = hexToRgba(color);
  if (r === 255 && g === 255 && b === 255 && a === 255) return image;
  const out = new Uint8Array(image.data);
  const inv = (value: number, factor: number) => (factor > 0 ? Math.min(255, Math.round((value * 255) / factor)) : value);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = inv(out[i] ?? 0, r);
    out[i + 1] = inv(out[i + 1] ?? 0, g);
    out[i + 2] = inv(out[i + 2] ?? 0, b);
    out[i + 3] = inv(out[i + 3] ?? 0, a);
  }
  return { width: image.width, height: image.height, data: out };
}

// ---------- PSD 图层 ----------

function indexLayers(layers: Layer[], parent: string, out: Map<string, Layer>, warnings: string[]): void {
  for (const layer of [...layers].reverse()) {
    const path = `${parent ? `${parent}/` : ""}${(layer.name ?? "").trim()}`;
    if (out.has(path)) warnings.push(`PSD 里有重名图层“${path}”，只用最上面那个。`);
    else out.set(path, layer);
    if (layer.children) indexLayers(layer.children, path, out, warnings);
  }
}

/** 一个图层或图层组画成一张图（含蒙版、样式、剪贴蒙版）；隐藏的图层不画。 */
function rasterize(layer: Layer, masks: MaskSource[] = [], ignoreOwnHidden = false): PlacedImage | undefined {
  if (layer.hidden && !ignoreOwnHidden) return undefined;
  const own = ownLayerMasks(layer);
  if (layer.children) {
    const items: CompositeItem[] = [];
    let base: PlacedImage | null | undefined;
    for (const child of layer.children) {
      if (child.hidden) {
        if (!child.clipping) base = null;
        continue;
      }
      let placed = child.children ? rasterize(child, [...masks, ...own]) : rasterLayer(child, [...masks, ...own]);
      if (child.clipping && base !== undefined) {
        placed = base && placed ? clipTo(placed, base) : undefined;
      } else {
        base = child.children ? null : placed ?? null;
      }
      if (placed) items.push({ placed, opacity: child.opacity ?? 1, blend: child.blendMode ?? "normal" });
    }
    const merged = compositeItems(items);
    if (!merged) return undefined;
    const fx = applyEffects(merged, layer.effects, { resolution: 72, globalAngle: 120 });
    return { image: fx.image, frame: fx.frame };
  }
  return rasterLayer(layer, masks);
}

function rasterLayer(layer: Layer, masks: MaskSource[]): PlacedImage | undefined {
  const pixels = toRgba8(layer.imageData);
  if (!pixels) return undefined;
  const own = ownLayerMasks(layer);
  const all = [...masks, ...own];
  let placed: PlacedImage | undefined = { image: pixels, frame: { x: layer.left ?? 0, y: layer.top ?? 0, width: pixels.width, height: pixels.height } };
  if (all.length > 0) placed = applyMasks(placed, all);
  if (!placed) return undefined;
  const fx = applyEffects(placed, layer.effects, { resolution: 72, globalAngle: 120, ...(layer.fillOpacity !== undefined ? { fillOpacity: layer.fillOpacity } : {}) });
  return trimPlaced({ image: fx.image, frame: fx.frame }) ?? undefined;
}

// ---------- 工具 ----------

export function parentOf(layerPath: string, hasChildren: boolean): string {
  const segments = layerPath.split("/");
  // 有子节点的节点：layerPath = 组路径/自身名字，父级再往上一层
  return segments.slice(0, hasChildren ? -2 : -1).join("/");
}

function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function roundRect(rect: PixelRect): PixelRect {
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
}

function toPixelData(image: Rgba): { width: number; height: number; data: Uint8ClampedArray } {
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.byteLength) };
}

function hexToRgba(value: string): [number, number, number, number] {
  const match = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value || "");
  if (!match) return [255, 255, 255, 255];
  const hex = match[1] ?? "ffffff";
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), match[2] ? parseInt(match[2], 16) : 255];
}

function hexToRgb(value: string): [number, number, number] {
  const [r, g, b] = hexToRgba(value);
  return [r, g, b];
}
