import { canvasIntent } from "../../../../../packages/uiir/src/canvas-plan";
import { createAiImage, type AiJob } from "../../account/api";
import { appendToRoot, createId, findNode, syncProjectScenes, type StudioAsset, type UiNode } from "../../model";
import { crop, loadPixels, removeSolidBackground, toPngBlob, trimTransparent, type Pixels } from "../../tools/image";
import { createAiEdit } from "./client";
import { assetBlob, imageSizeOf, jobBlob, prepareMattingUpload, prepareUpload, readMattingResult, resizeTo, targetSize } from "./images";
import { effectiveLockedIds, mapTree, newAsset } from "./nodes";
import { commitCanvasResult } from "./canvas-agent";
import type { AiContext } from "./context";
import { currentShop, shopIcons } from "./shop";
import { skinIntent } from "./chat-skin";

export type ArtMode = "generate" | "sheet" | "matting" | "recolor" | "reskin";
export const artNames: Record<ArtMode, string> = {
  generate: "生成图片", sheet: "商品图集", matting: "抠图", recolor: "改色", reskin: "换皮",
};

export function artIntent(text: string, hasShop: boolean): ArtMode | undefined {
  const skin = skinIntent(text, false, hasShop);
  if (skin) return skin === "single" ? "reskin" : undefined;
  if (/怎么|怎样|如何|可以吗|能否|为什么|不要|[？?]|解释|先分析|教程/.test(text) || canvasIntent(text) === "shop") return;
  if (/抠图|去除?背景|去背|抠出/.test(text)) return "matting";
  const single = /(?<![\d十])(?:一|1)\s*(?:张|枚|个|款)|单独|单张|选中|这(?:张|个)|第\s*[一二三四五六七八九十\d]/.test(text);
  if (hasShop && !single && /图标|图集/.test(text) && /商品|商店|商城|道具|图集|整套|一套|所有|全部/.test(text)
    && /重绘|重新生成|换一套|生成|绘制|换成|换皮|画一套/.test(text)) return "sheet";
  if (/改色|换色|(?:图片|图标|素材|这张图|选中图).*(?:换成|改为|变成|改成).{1,8}色/.test(text)) return "recolor";
  if (/(生图|画一张|生成|绘制|画个)/.test(text) && /图片|立绘|背景图|图标|插画|头像|生图/.test(text) && !/商店|商城|界面|画板|布局|HUD|UI/i.test(text)) return "generate";
}

export function artSelection(ctx: AiContext, mode: ArtMode) {
  const shop = currentShop(ctx);
  const target = ctx.selection.length === 1 && findNode(ctx.project.root, ctx.selection[0]!);
  const nodes = mode === "sheet" ? (shop ? shopIcons(shop) : []) :
    mode !== "generate" && target && target.kind === "image" && target.assetId ? [target] : [];
  const image = nodes.length === 1 ? ctx.project.assets.find(a => a.id === nodes[0]!.assetId) : undefined;
  const locked = effectiveLockedIds(ctx.project);
  const names = mode === "sheet" && shop ? nodes.map(n => findProduct(shop, n)) : [];
  return { nodes, names, image, locked: nodes.some(n => locked.has(n.id)) };
}

function findProduct(shop: UiNode, icon: UiNode) {
  const suffix = icon.name.slice(-2);
  const card = shop.children.find(n => n.name === "goods_" + suffix);
  return (card?.children.find(n => n.name === "txt_product_" + suffix)?.text || "道具 " + suffix).slice(0, 24);
}

export function gridSize(count: number) {
  const cols = Math.ceil(Math.sqrt(count));
  return { cols, rows: Math.ceil(count / cols) };
}

export function sheetPrompt(names: string[], style: string) {
  const { cols, rows } = gridSize(names.length);
  return [
    "Create one game item icon sprite sheet, precisely " + cols + " equal columns by " + rows + " equal rows, flat solid pure white background.",
    "Place ONE separate object at each cell center, occupying 65% of the cell. Generous white gutters. No text, numbering, grid lines, frames, shadows, gradients in background or borders.",
    "Same perspective and rendering throughout. Leave unused final cells empty. Items in row-major order: " + names.join(", "),
    "Art direction: " + style,
  ].join(" ");
}

export async function submitArt(mode: ArtMode, prompt: string, selection: ReturnType<typeof artSelection>, signal: AbortSignal, maskOnly: boolean) {
  if (mode === "sheet") return createAiImage(sheetPrompt(selection.names, prompt), false);
  if (mode === "generate") return createAiImage(prompt, false);
  if (!selection.image) throw new Error("请只选中一张图片。");
  const source = await assetBlob(selection.image);
  const data = mode === "matting" && maskOnly ? (await prepareMattingUpload(source)).dataUrl : await prepareUpload(source);
  signal.throwIfAborted();
  if (mode === "matting") return createAiEdit({ task: "matting", mode: "general" }, data, undefined, maskOnly);
  if (mode === "recolor") return createAiEdit({ task: "recolor", color: prompt }, data);
  return createAiEdit({ task: "reskin", style: prompt }, data);
}

/** 先在每条预期分界附近寻找透明间隙，避免轻微偏移导致图标切边。 */
function cuts(clean: Pixels, count: number, vertical: boolean) {
  const { width, height, data } = clean;
  const size = vertical ? width : height;
  const along = vertical ? height : width;
  const step = size / count;
  return Array.from({ length: count + 1 }, (_, i) => {
    if (!i || i === count) return i ? size : 0;
    const center = Math.round(i * step);
    let best = center, least = Infinity;
    for (let x = Math.floor(center - step * 0.19); x <= center + step * 0.19; x++) {
      let ink = 0;
      for (let y = 0; y < along; y++) if (data[4 * (vertical ? y * width + x : x * width + y) + 3]! > 100) ink++;
      const penalty = ink + Math.abs(x - center) / step;
      if (penalty < least) { best = x; least = penalty; }
    }
    if (least > along * 0.025 + 1) throw new Error("图标之间没有清晰的间隙。未替换原图，可下载整图手动切分。");
    return best;
  });
}

export function splitSheet(source: Pixels, count: number): Pixels[] {
  if (count < 1 || count > 12 || !Number.isInteger(count) || Math.min(source.width, source.height) < 64) throw new Error("图集尺寸或商品数无效。");
  const { cols, rows } = gridSize(count);
  const clean = removeSolidBackground(source, 38);
  const xs = cuts(clean, cols, true), ys = cuts(clean, rows, false);
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols), col = i % cols, x = xs[col]!, y = ys[row]!;
    const w = xs[col + 1]! - x, h = ys[row + 1]! - y;
    const cell = crop(clean, x, y, w, h);
    let solid = 0;
    for (let k = 3; k < cell.data.length; k += 4) if (cell.data[k]! > 90) solid++;
    if (solid < w * h * 0.03 || solid > w * h * 0.92) throw new Error("第 " + (i + 1) + " 格缺少独立图标，已保留原图。可下载整图重新切分。");
    const trimmed = trimTransparent(cell).pixels;
    const edge = Math.ceil(Math.max(trimmed.width, trimmed.height) * 1.12);
    const data = new Uint8ClampedArray(edge * edge * 4);
    const dx = Math.floor((edge - trimmed.width) / 2), dy = Math.floor((edge - trimmed.height) / 2);
    for (let line = 0; line < trimmed.height; line++) {
      const from = line * trimmed.width * 4;
      data.set(trimmed.data.subarray(from, from + 4 * trimmed.width), ((dy + line) * edge + dx) * 4);
    }
    return { width: edge, height: edge, data };
  });
}

export async function readArt(job: AiJob, mode: ArtMode, count: number, original: StudioAsset | undefined, maskOnly: boolean) {
  const blob = await jobBlob(job);
  if (mode === "sheet") {
    const frames = splitSheet(await loadPixels(blob), count);
    return Promise.all(frames.map(async frame => ({ blob: await toPngBlob(frame), width: frame.width, height: frame.height })));
  }
  if (mode === "generate") return [{ blob, ...await imageSizeOf(blob) }];
  if (!original) throw new Error("原图已移除，请重新选择。");
  if (mode === "matting" && maskOnly) return [await readMattingResult(blob, await imageSizeOf(await assetBlob(original)))];
  // 改色、换皮沿用原图的尺寸与透明边缘；旧版的重绘抠图使用新的透明通道。
  const sourceSize = original.width && original.height
    ? { width: original.width, height: original.height }
    : await imageSizeOf(await assetBlob(original));
  const size = mode === "matting" ? targetSize(sourceSize, await imageSizeOf(blob), "limit") : sourceSize;
  const result = await resizeTo(blob, size.width, size.height, "image/png", mode === "matting" ? undefined : original);
  return [{ blob: result.blob, width: size.width, height: size.height }];
}

export type ArtResult = { blob: Blob; width: number; height: number; url: string };

export function placeArt(ctx: AiContext, mode: ArtMode, targets: UiNode[], images: ArtResult[]) {
  const base = ctx.project;
  const locked = effectiveLockedIds(base);
  if (images.length !== (mode === "generate" ? 1 : targets.length) || !images.length ||
    targets.some(n => locked.has(n.id) || findNode(base.root, n.id)?.assetId !== n.assetId)) {
    throw new Error("原图层已改变或锁定，未覆盖已有内容。");
  }
  const assets: StudioAsset[] = images.map((img, i) => {
    const id = createId("asset");
    const ext = img.blob.type === "image/webp" ? "webp" : img.blob.type === "image/jpeg" ? "jpg" : "png";
    return newAsset(id, "ai_" + mode + "_" + (i + 1) + "_" + id.slice(-6) + "." + ext, img.blob, URL.createObjectURL(img.blob), img.width, img.height);
  });
  let next = { ...base, assets: [...base.assets, ...assets] };
  let focus: UiNode | undefined;
  if (mode === "generate") {
    const { width, height } = images[0]!;
    const scale = Math.min(1, base.canvas.width / width * 0.6, base.canvas.height / height * 0.6);
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const right = base.root.children.reduce((x, n) => Math.max(x, n.frame.x + n.frame.width), 0);
    const x = base.canvasMode === "freeform" ? right + 64 : Math.round((base.canvas.width - w) / 2);
    const y = Math.round((base.canvas.height - h) / 2);
    focus = { id: createId("node"), name: "sp_ai_art", kind: "image", source: "manual", frame: { x, y, width: w, height: h }, assetId: assets[0]!.id, children: [], visible: true, opacity: 1 };
    next = appendToRoot(next, focus);
  } else {
    const refs = new Map(targets.map((node, index) => [node.id, assets[index]!.id]));
    next.root = mapTree(base.root, node => refs.has(node.id) ? { ...node, assetId: refs.get(node.id) } : node);
  }
  try {
    commitCanvasResult(ctx, base, next.scenes ? { ...next, ...syncProjectScenes(next) } : next);
  } catch (err) {
    assets.forEach(a => a.previewUrl && URL.revokeObjectURL(a.previewUrl));
    throw err;
  }
  if (focus) {
    ctx.select([focus.id]);
    ctx.fitBounds?.(focus.frame);
  }
}
