import { cropRect, resize, writeFrame } from "./image-ops.js";
import { alphaBounds, type Rgba } from "./pixels.js";
import { encodePng } from "./png.js";
import { isUntrimmed, parentOf, renderSprite, trimmedPosition, type SkinImageResult, type SkinResult, type SkinTemplate, type SkinTemplateNode, type SkinTemplateSprite } from "./skin.js";

/**
 * 网页画布换皮：打开 Cocos 导出的换皮文件夹（template.json + 原图），按 Cocos 里的样子显示，
 * 给某张图换一张新图（或按文件名批量换），预览，再导出换皮包（skin.json + images/，和 PSD 换皮同一种格式）。
 *
 * 替换的单位是“帧”（一个 SpriteFrame）：
 * - 整张图就是一帧（普通 PNG，可能被 Cocos 自动裁了透明边）：新图整张换掉原图；
 * - 图集里的小图：新图按帧的原始尺寸缩放，裁掉透明边后写进图集对应区域，其他小图不动。
 * 用到同一帧的节点会一起变。
 */

export interface SkinFrame {
  frameUuid: string;
  imageUuid: string;
  /** 按文件名匹配用：SpriteFrame 名字（旧模板没有时用原图文件名），不含扩展名。 */
  name: string;
  /** 原图在 Cocos 里的地址（db://…）。 */
  url: string;
  /** 整张原图就是这一帧：替换时整张图换掉。否则是图集里的小图。 */
  whole: boolean;
  /** 新图应有的尺寸：整张图 = 原图尺寸；小图 = 帧的原始尺寸（裁透明边之前）。 */
  size: { width: number; height: number };
  /** 只能写回 PNG 原图。 */
  writable: boolean;
  /** 用到这一帧的节点（layerPath，按渲染顺序）。 */
  nodes: string[];
  sprite: SkinTemplateSprite;
}

export interface SkinNodeView {
  node: SkinTemplateNode;
  /** 考虑了父节点隐藏。 */
  visible: boolean;
  /** 考虑了父节点透明度。 */
  opacity: number;
}

/** 模板里所有用到的帧（每帧一项）。 */
export function listSkinFrames(template: SkinTemplate): SkinFrame[] {
  const images = new Map(template.images.map((image) => [image.uuid, image]));
  const framesByImage = new Map<string, Set<string>>();
  for (const node of template.nodes) {
    const sprite = node.sprite;
    if (!sprite) continue;
    let set = framesByImage.get(sprite.imageUuid);
    if (!set) {
      set = new Set();
      framesByImage.set(sprite.imageUuid, set);
    }
    set.add(sprite.frameUuid);
  }
  const frames = new Map<string, SkinFrame>();
  for (const node of template.nodes) {
    const sprite = node.sprite;
    if (!sprite) continue;
    const existing = frames.get(sprite.frameUuid);
    if (existing) {
      existing.nodes.push(node.layerPath);
      continue;
    }
    const image = images.get(sprite.imageUuid);
    const width = image?.width ?? 0;
    const height = image?.height ?? 0;
    const singleFrameOnImage = (framesByImage.get(sprite.imageUuid)?.size ?? 0) === 1;
    const trimmedPos = trimmedPosition(sprite);
    const rectMatchesStandalone = Math.round(sprite.rect.x) === trimmedPos.x && Math.round(sprite.rect.y) === trimmedPos.y;
    const whole =
      singleFrameOnImage &&
      !sprite.rotated &&
      width > 0 &&
      height > 0 &&
      Math.round(sprite.originalSize.width) === width &&
      Math.round(sprite.originalSize.height) === height &&
      rectMatchesStandalone;
    frames.set(sprite.frameUuid, {
      frameUuid: sprite.frameUuid,
      imageUuid: sprite.imageUuid,
      name: stem(sprite.frameName || (image ? image.url.slice(image.url.lastIndexOf("/") + 1) : sprite.frameUuid)),
      url: image?.url ?? "",
      whole,
      size: whole ? { width, height } : { width: Math.round(sprite.originalSize.width), height: Math.round(sprite.originalSize.height) },
      writable: Boolean(image && image.ext.toLowerCase() === ".png"),
      nodes: [node.layerPath],
      sprite,
    });
  }
  return [...frames.values()];
}

/** 每个节点在画布上是否显示、实际透明度（父节点隐藏时子节点也不显示）。 */
export function skinNodeViews(template: SkinTemplate): SkinNodeView[] {
  const groups = new Map<string, { visible: boolean; opacity: number }>();
  return template.nodes.map((node) => {
    const parent = groups.get(parentOf(node.layerPath, node.hasChildren)) ?? { visible: true, opacity: 1 };
    const state = { visible: parent.visible && node.active, opacity: parent.opacity * node.opacity };
    if (node.hasChildren) groups.set(node.layerPath.slice(0, node.layerPath.lastIndexOf("/")), state);
    return { node, ...state };
  });
}

/** 新图调整成帧要的尺寸；宽高比差得多时提示（会被拉伸）。 */
export function fitReplacement(frame: SkinFrame, image: Rgba): { image: Rgba; warning?: string } {
  const { width, height } = frame.size;
  if (image.width === width && image.height === height) return { image };
  const ratio = image.width / image.height / (width / height);
  const fitted = resize(image, width, height);
  const what = `${frame.name}：新图 ${image.width}×${image.height}，原图 ${width}×${height}`;
  if (Math.abs(ratio - 1) > 0.02) return { image: fitted, warning: `${what}，宽高比不同，已拉伸成原图尺寸。` };
  return { image: fitted, warning: `${what}，已缩放成原图尺寸。` };
}

export interface AppliedReplacements {
  /** 替换后的原图（只含有改动的）。 */
  images: Map<string, Rgba>;
  /** 整张图换掉后，Cocos 会按新图重新裁透明边：预览时用新的帧描述。 */
  sprites: Map<string, SkinTemplateSprite>;
  /** 每张改动的原图写进了哪些帧。 */
  frames: Map<string, string[]>;
  warnings: string[];
}

/**
 * 把替换（帧 UUID → 新图，已经是 fitReplacement 之后的尺寸）应用到原图上。
 * images 是模板里的原图（不会被修改）。
 */
export function applyReplacements(template: SkinTemplate, images: Map<string, Rgba>, replacements: Map<string, Rgba>): AppliedReplacements {
  const frames = new Map(listSkinFrames(template).map((frame) => [frame.frameUuid, frame]));
  const out: AppliedReplacements = { images: new Map(), sprites: new Map(), frames: new Map(), warnings: [] };
  for (const [frameUuid, replacement] of replacements) {
    const frame = frames.get(frameUuid);
    if (!frame) {
      out.warnings.push(`模板里没有这一帧（${frameUuid}），已忽略。`);
      continue;
    }
    if (!frame.writable) {
      out.warnings.push(`${frame.url} 不是 PNG，暂时只能换 PNG，已忽略。`);
      continue;
    }
    const source = images.get(frame.imageUuid);
    if (!source) {
      out.warnings.push(`缺少原图 ${frame.url}，已忽略。`);
      continue;
    }
    if (replacement.width !== frame.size.width || replacement.height !== frame.size.height) {
      throw new Error(`替换图尺寸不对：${frame.name} 应为 ${frame.size.width}×${frame.size.height}（先用 fitReplacement）`);
    }
    out.frames.set(frame.imageUuid, [...(out.frames.get(frame.imageUuid) ?? []), frameUuid]);
    // 二次防线（AUDIT-P1-18）：即便图集中只有 1 帧被当前界面引用且 originalSize 碰巧与图集相等，
    // 只要原图在 rect 外部还存在不透明像素（其它子图），绝不整张覆盖，改走局部子图写回。
    const canOverwriteWhole = frame.whole && (isUntrimmed(frame.sprite) || !hasOpaqueOutsideRect(source, frame.sprite.rect));
    if (canOverwriteWhole) {
      out.images.set(frame.imageUuid, { width: replacement.width, height: replacement.height, data: new Uint8Array(replacement.data) });
      const sprite = retrimmed(frame.sprite, replacement);
      out.sprites.set(frameUuid, sprite);
      if (frame.sprite.type === "sliced" && (sprite.rect.width !== frame.sprite.rect.width || sprite.rect.height !== frame.sprite.rect.height)) {
        out.warnings.push(`${frame.name} 是九宫格图，新图的透明边和原图不一样，Cocos 里的九宫格边距可能要重新调。`);
      }
      continue;
    }
    const target = out.images.get(frame.imageUuid) ?? { width: source.width, height: source.height, data: new Uint8Array(source.data) };
    out.images.set(frame.imageUuid, target);
    // 小图：按原始尺寸画好的新图，裁出原来那块（透明边之内）写进图集
    const at = trimmedPosition(frame.sprite);
    const area = { x: at.x, y: at.y, width: Math.round(frame.sprite.rect.width), height: Math.round(frame.sprite.rect.height) };
    const piece = isUntrimmed(frame.sprite) ? replacement : cropRect(replacement, area);
    const drawn = alphaBounds(replacement);
    if (!isUntrimmed(frame.sprite) && drawn && (drawn.x < area.x || drawn.y < area.y || drawn.x + drawn.width > area.x + area.width || drawn.y + drawn.height > area.y + area.height)) {
      out.warnings.push(`${frame.name} 是图集里的小图，只能写回原来的区域（${area.width}×${area.height}），新图超出的部分被裁掉了。`);
    }
    writeFrame(target, frame.sprite.rect, frame.sprite.rotated, piece);
  }
  return out;
}

/** 整张图换掉后 Cocos 重新裁透明边（自动裁剪）得到的帧描述；原来没裁边的保持不裁。 */
function retrimmed(sprite: SkinTemplateSprite, image: Rgba): SkinTemplateSprite {
  if (isUntrimmed(sprite)) return { ...sprite, rect: { x: 0, y: 0, width: image.width, height: image.height }, offset: { x: 0, y: 0 } };
  const bounds = alphaBounds(image) ?? { x: 0, y: 0, width: image.width, height: image.height };
  return {
    ...sprite,
    rect: bounds,
    originalSize: { width: image.width, height: image.height },
    offset: { x: bounds.x + bounds.width / 2 - image.width / 2, y: image.height / 2 - (bounds.y + bounds.height / 2) },
  };
}

/** 节点在画布上的样子；有替换时用替换后的原图和帧描述。没有图的节点返回 undefined。 */
export function renderSkinNode(node: SkinTemplateNode, images: Map<string, Rgba>, applied?: AppliedReplacements): Rgba | undefined {
  if (!node.sprite) return undefined;
  const source = applied?.images.get(node.sprite.imageUuid) ?? images.get(node.sprite.imageUuid);
  if (!source) return undefined;
  const sprite = applied?.sprites.get(node.sprite.frameUuid) ?? node.sprite;
  return renderSprite(sprite === node.sprite ? node : { ...node, sprite }, source);
}

/** 画布上的替换 → 换皮包内容（和 psdToSkin 同样的结构，写成 skin.json + images/ 后 Cocos 扩展照常应用）。 */
export async function canvasToSkin(template: SkinTemplate, images: Map<string, Rgba>, replacements: Map<string, Rgba>): Promise<SkinResult> {
  const applied = applyReplacements(template, images, replacements);
  const info = new Map(template.images.map((image) => [image.uuid, image]));
  const spriteNodes = template.nodes.filter((node) => node.sprite);
  const results: SkinImageResult[] = [];
  const affectedNodes = new Set<string>();
  for (const [uuid, image] of applied.images) {
    const frames = new Set(applied.frames.get(uuid) ?? []);
    const nodes = spriteNodes.filter((node) => node.sprite!.imageUuid === uuid && frames.has(node.sprite!.frameUuid)).map((node) => node.layerPath);
    nodes.forEach((node) => affectedNodes.add(node));
    results.push({
      uuid,
      url: info.get(uuid)!.url,
      file: `images/${uuid}.png`,
      width: image.width,
      height: image.height,
      bytes: await encodePng(image),
      nodes,
      changedNodes: nodes,
      frames: [...frames],
    });
  }
  return {
    images: results,
    warnings: applied.warnings,
    stats: {
      spriteNodes: spriteNodes.length,
      changedNodes: affectedNodes.size,
      unchangedNodes: spriteNodes.length - affectedNodes.size,
      missingLayers: 0,
      writtenImages: results.length,
      skippedImages: template.images.length - results.length,
    },
  };
}

export interface ReplacementMatch {
  /** 文件在 files 里的序号。 */
  file: number;
  frameUuid: string;
}

/**
 * 按文件名把一批新图对上帧：文件名（不含扩展名，不分大小写）= 帧名字。
 * 同名的帧不止一个时，再看文件所在的文件夹名和原图路径能不能对上；对不上就算“有歧义”，不替换。
 */
export function matchReplacementFiles(frames: SkinFrame[], files: Array<{ name: string; path?: string }>): { matches: ReplacementMatch[]; unmatched: string[]; ambiguous: Array<{ file: string; candidates: string[] }> } {
  const byName = new Map<string, SkinFrame[]>();
  for (const frame of frames) {
    const key = frame.name.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), frame]);
  }
  const matches: ReplacementMatch[] = [];
  const unmatched: string[] = [];
  const ambiguous: Array<{ file: string; candidates: string[] }> = [];
  const taken = new Set<string>();
  files.forEach((file, index) => {
    const candidates = (byName.get(stem(file.name).toLowerCase()) ?? []).filter((frame) => frame.writable);
    let picked: SkinFrame[] = candidates;
    if (candidates.length > 1) {
      // 文件路径里的文件夹（从近到远）和原图地址比：用最长的相同结尾
      const folders = (file.path ?? "").replace(/\\/g, "/").split("/").slice(0, -1).map((part) => part.toLowerCase());
      const score = (frame: SkinFrame) => {
        const parts = frame.url.toLowerCase().split("/").slice(0, -1);
        let same = 0;
        while (same < folders.length && same < parts.length && folders[folders.length - 1 - same] === parts[parts.length - 1 - same]) same += 1;
        return same;
      };
      const best = Math.max(...candidates.map(score));
      picked = best > 0 ? candidates.filter((frame) => score(frame) === best) : candidates;
    }
    if (picked.length === 0) unmatched.push(file.path || file.name);
    else if (picked.length > 1) ambiguous.push({ file: file.path || file.name, candidates: picked.map((frame) => frame.url) });
    else if (taken.has(picked[0]!.frameUuid)) ambiguous.push({ file: file.path || file.name, candidates: [`${picked[0]!.url}（已经有别的文件对上了）`] });
    else {
      taken.add(picked[0]!.frameUuid);
      matches.push({ file: index, frameUuid: picked[0]!.frameUuid });
    }
  });
  return { matches, unmatched, ambiguous };
}

function hasOpaqueOutsideRect(image: Rgba, rect: { x: number; y: number; width: number; height: number }): boolean {
  const x0 = Math.round(rect.x);
  const y0 = Math.round(rect.y);
  const x1 = x0 + Math.round(rect.width);
  const y1 = y0 + Math.round(rect.height);
  for (let y = 0; y < image.height; y += 1) {
    const insideY = y >= y0 && y < y1;
    for (let x = 0; x < image.width; x += 1) {
      if (insideY && x >= x0 && x < x1) continue;
      if ((image.data[(y * image.width + x) * 4 + 3] ?? 0) > 0) return true;
    }
  }
  return false;
}

function stem(name: string): string {
  const base = name.replace(/\\/g, "/").slice(name.replace(/\\/g, "/").lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}
