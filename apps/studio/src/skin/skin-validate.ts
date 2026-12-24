import { SKIN_TEMPLATE_FORMAT, trimmedPosition, type SkinTemplate, type SkinTemplateSprite } from "@cocos-ui-studio/psd-import";
import { checkedPath, SkinLimitError, SkinPaths } from "./skin-archive";
import { MAX_IMAGES } from "./skin-files";
import { checkSize, IMAGE_PATH, imageFormat, MAX_PIXELS } from "./skin-images";
import type { SkinProject } from "./skin-project";

export function isText(input: unknown, limit = 1024): input is string {
  return typeof input === "string" && input.length > 0 && input.length <= limit;
}

export function warningList(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 8192 || input.some((line) => !isText(line, 4096))) throw new Error("清单中的提示信息无效。");
  return input;
}

const coordinate = (value: number) => Number.isFinite(value) && Math.abs(value) <= 1e6;
const color = (value: string) => typeof value === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value);
function sameMapping(a: SkinTemplateSprite, b: SkinTemplateSprite) {
  return a.imageUuid === b.imageUuid && a.rotated === b.rotated
    && a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.width === b.rect.width && a.rect.height === b.rect.height
    && a.originalSize.width === b.originalSize.width && a.originalSize.height === b.originalSize.height
    && a.offset.x === b.offset.x && a.offset.y === b.offset.y;
}

/** 检查布局中所有可能决定分配大小、文件名和写回区域的字段。 */
export function validateTemplate(template: SkinTemplate, source: SkinProject["source"]) {
  if (template?.format !== SKIN_TEMPLATE_FORMAT || template.version !== 1) throw new Error("template.json 格式或版本不支持，请使用版本 1 的换皮模板。");
  const { canvas, images, nodes, prefab } = template;
  if (!Array.isArray(images) || !Array.isArray(nodes) || !isText(prefab?.name) || !isText(prefab.url) || !isText(prefab.uuid)) {
    throw new Error("template.json 缺少有效的来源、图片或节点列表。");
  }
  if (source === "cocos" && (!/\.prefab$/i.test(prefab.url) || "source" in template && template.source !== "cocos")) {
    throw new Error("template.json 没有可核对的 Prefab 来源。");
  }
  checkSize(canvas?.width, canvas?.height);
  if (images.length > MAX_IMAGES || nodes.length > 8192) throw new SkinLimitError("模板中的图片或节点过多，请拆分界面。");
  const byUuid = new Map<string, SkinTemplate["images"][number]>();
  const paths = new SkinPaths();
  let pixels = 0;
  for (const image of images) {
    if (!isText(image?.uuid, 255) || !isText(image.url, 2048) || !isText(image.ext, 6) || !isText(image.file)
      || !IMAGE_PATH.test(image.file) || !/^\.(png|jpe?g|webp)$/i.test(image.ext) || imageFormat(image.file) !== imageFormat(image.ext)) {
      throw new Error(`template.json 原图信息或格式无效：${image?.file ?? "缺少文件名"}`);
    }
    if (byUuid.has(image.uuid)) throw new Error(`重复图片 UUID：${image.uuid}`);
    if (source === "cocos") {
      if (!/^images\/[^/]+$/i.test(image.file) || image.uuid.includes("/")) throw new Error(`Cocos 原图路径无效：${image.file}`);
      checkedPath(`images/${image.uuid}.png`);
    }
    if (source === "images" && image.url !== image.file) throw new Error(`普通素材路径不一致：${image.file}`);
    paths.add(image.file);
    checkSize(image.width, image.height);
    pixels += image.width * image.height;
    if (pixels > MAX_PIXELS) throw new SkinLimitError("模板原图累计像素超限，请分批处理。");
    byUuid.set(image.uuid, image);
  }
  const layers = new Set<string>();
  const frames = new Map<string, SkinTemplateSprite>();
  let framePixels = 0;
  let renderPixels = 0;
  for (const node of nodes) {
    if (!isText(node?.layerPath, 4096) || layers.has(node.layerPath) || typeof node.name !== "string"
      || !Number.isInteger(node.depth) || node.depth < 0 || node.depth > 256
      || typeof node.hasChildren !== "boolean" || typeof node.active !== "boolean"
      || !Number.isFinite(node.opacity) || node.opacity < 0 || node.opacity > 1
      || !coordinate(node.rect?.x) || !coordinate(node.rect.y) || !coordinate(node.rect.width) || !coordinate(node.rect.height)
      || node.rect.width < 0 || node.rect.height < 0) throw new Error(`节点路径重复或布局无效：${node?.layerPath ?? "未知"}`);
    layers.add(node.layerPath);
    const { label, sprite } = node;
    if (label && (typeof label.text !== "string" || label.text.length > 65536 || !color(label.color)
      || !["left", "center", "right"].includes(label.align) || !Number.isFinite(label.fontSize) || label.fontSize < 0 || label.fontSize > 4096)) {
      throw new Error(`文字节点无效：${node.layerPath}`);
    }
    if (!sprite) continue;
    const image = byUuid.get(sprite.imageUuid);
    if (!image) throw new Error(`节点 ${node.layerPath} 引用的图片不存在：${sprite.imageUuid}`);
    const { rect, originalSize, offset, insets } = sprite;
    if (!isText(sprite.frameUuid) || (sprite.frameName !== undefined && typeof sprite.frameName !== "string")
      || typeof sprite.rotated !== "boolean" || typeof sprite.trim !== "boolean" || !color(sprite.color)
      || !["simple", "sliced", "tiled", "filled"].includes(sprite.type)
      || !coordinate(offset?.x) || !coordinate(offset.y) || !insets
      || [insets.left, insets.top, insets.right, insets.bottom].some((v) => !coordinate(v) || v < 0 || v > 8192)
      || !Number.isInteger(rect?.x) || !Number.isInteger(rect.y) || rect.x < 0 || rect.y < 0
      || rect.x + (sprite.rotated ? rect.height : rect.width) > image.width
      || rect.y + (sprite.rotated ? rect.width : rect.height) > image.height) {
      throw new Error(`帧映射无效或超出原图：${node.layerPath} → ${image.file}`);
    }
    checkSize(rect.width, rect.height);
    checkSize(originalSize?.width, originalSize?.height);
    checkSize(Math.max(1, Math.round(node.rect.width)), Math.max(1, Math.round(node.rect.height)));
    const previous = frames.get(sprite.frameUuid);
    if (previous && !sameMapping(previous, sprite)) throw new Error(`共享帧映射冲突：${sprite.frameUuid}`);
    if (!previous) framePixels += originalSize.width * originalSize.height;
    frames.set(sprite.frameUuid, sprite);
    // 未启用 trim 时，每个引用此帧的节点都要先补回透明边，再缩放到节点尺寸。
    const sourcePixels = !sprite.trim && sprite.type !== "sliced" ? originalSize.width * originalSize.height : rect.width * rect.height;
    renderPixels += Math.max(sourcePixels, Math.max(1, Math.round(node.rect.width)) * Math.max(1, Math.round(node.rect.height)));
    if (framePixels > MAX_PIXELS || renderPixels > MAX_PIXELS) throw new SkinLimitError("模板帧或预览累计像素超限，请拆分界面。");
  }
  // 共用同一帧的节点只检查一次，不同帧则必须能独立写入。
  const regions = new Map<string, { x: number; y: number; right: number; bottom: number }[]>();
  for (const sprite of frames.values()) {
    const { rect, originalSize, imageUuid } = sprite;
    const at = trimmedPosition(sprite);
    if (at.x < 0 || at.y < 0 || at.x + rect.width > originalSize.width || at.y + rect.height > originalSize.height) {
      throw new Error(`裁边区域超出帧原始尺寸：${sprite.frameUuid}`);
    }
    const right = rect.x + (sprite.rotated ? rect.height : rect.width);
    const bottom = rect.y + (sprite.rotated ? rect.width : rect.height);
    const used = regions.get(imageUuid) ?? [];
    if (used.some(r => rect.x < r.right && rect.y < r.bottom && right > r.x && bottom > r.y)) {
      throw new Error(`不同帧的写入区域重叠：${sprite.frameUuid} → ${byUuid.get(imageUuid)!.file}`);
    }
    used.push({ x: rect.x, y: rect.y, right, bottom });
    regions.set(imageUuid, used);
  }
}
