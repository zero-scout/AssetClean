import { inheritedAppearance, resolveExportProject, type StudioAsset, type StudioProject, type UiNode } from "../model";
import { drawText } from "../tools/draw-text";

/**
 * 项目卡片的缩略图：按图层顺序把图片、九宫格、文字画到一张小图上，
 * 和画布上看到的样子大致一样（不追求像素级一致）。
 */
const MAX_WIDTH = 480;
const MAX_BITMAP_CACHE = 48;

type BitmapEntry = {
  promise: Promise<ImageBitmap | undefined>;
  refs: number;
  evicted: boolean;
};

// 同一个 Blob 只解码一次（自动保存很频繁，图片本身不变），上限 48 张并在淘汰且无绘制引用时显式释放 GPU 纹理
const bitmaps = new Map<Blob, BitmapEntry>();

function disposeEntry(entry: BitmapEntry): void {
  void entry.promise.then((bitmap) => {
    try {
      bitmap?.close();
    } catch {
      // ignore already-closed bitmaps
    }
  });
}

function acquireBitmap(blob: Blob): BitmapEntry {
  let entry = bitmaps.get(blob);
  if (entry) {
    // 命中时移至 Map 末尾刷新 LRU 热度
    bitmaps.delete(blob);
    bitmaps.set(blob, entry);
    entry.refs += 1;
    return entry;
  }
  let promise: Promise<ImageBitmap | undefined>;
  try {
    promise = Promise.resolve(createImageBitmap(blob)).catch(() => undefined);
  } catch {
    promise = Promise.resolve(undefined);
  }
  entry = { promise, refs: 1, evicted: false };
  // 在 await 之前同步写入缓存，防止同帧多节点共享同一 Blob 时重复解码
  bitmaps.set(blob, entry);
  while (bitmaps.size > MAX_BITMAP_CACHE) {
    const oldest = bitmaps.entries().next().value;
    if (!oldest) break;
    const [oldBlob, oldEntry] = oldest;
    if (oldBlob === blob) break;
    bitmaps.delete(oldBlob);
    oldEntry.evicted = true;
    if (oldEntry.refs === 0) disposeEntry(oldEntry);
  }
  return entry;
}

function releaseBitmap(entry: BitmapEntry): void {
  entry.refs -= 1;
  if (entry.refs === 0 && entry.evicted) disposeEntry(entry);
}

export async function renderThumbnail(project: StudioProject): Promise<Blob | undefined> {
  if (typeof createImageBitmap !== "function") return undefined;
  if (project.canvasMode === "freeform" && project.root.children.length === 0) {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 270;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
    for (let y = 14; y < canvas.height; y += 18) {
      for (let x = 14; x < canvas.width; x += 18) {
        ctx.fillRect(x, y, 2, 2);
      }
    }
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? undefined), "image/webp", 0.85));
  }
  const view = project.canvasMode === "freeform" ? resolveExportProject(project) : project;
  const { width, height } = view.canvas;
  if (!width || !height) return undefined;
  const scale = Math.min(1, MAX_WIDTH / width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;

  ctx.fillStyle = /^#[0-9a-fA-F]{3,8}$/.test(view.canvas.backgroundColor) ? view.canvas.backgroundColor : "#1f2937";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);

  await paintNodes(ctx, view, view.root.children);

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? undefined), "image/webp", 0.85));
}

export async function renderNodeSlice(
  project: StudioProject,
  targetNode?: UiNode,
  options: { format?: "png" | "webp" | "jpg"; scale?: number } = {},
): Promise<Blob> {
  const format = options.format ?? "png";
  const rawScale = Number(options.scale ?? 1);
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? Math.min(3, rawScale) : 1;
  const frame = targetNode ? targetNode.frame : { x: 0, y: 0, width: project.canvas.width, height: project.canvas.height };
  const width = Math.max(1, Math.min(8192, Math.round(frame.width * scale)));
  const height = Math.max(1, Math.min(8192, Math.round(frame.height * scale)));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持 2D 画布导出");

  if (format === "jpg" || !targetNode) {
    ctx.fillStyle = /^#[0-9a-fA-F]{3,8}$/.test(project.canvas.backgroundColor) ? project.canvas.backgroundColor : "#1f2937";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.scale(width / Math.max(1, frame.width), height / Math.max(1, frame.height));
  ctx.translate(-frame.x, -frame.y);

  const roots = targetNode ? [targetNode] : project.root.children;
  await paintNodes(ctx, project, roots);

  const mime = format === "webp" ? "image/webp" : format === "jpg" ? "image/jpeg" : "image/png";
  const quality = format === "png" ? undefined : 0.92;
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("生成切图失败"))), mime, quality));
}

async function paintNodes(ctx: CanvasRenderingContext2D, project: StudioProject, roots: UiNode[]): Promise<void> {
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const { hiddenByParent, opacity } = inheritedAppearance(project.root);
  const nodes: UiNode[] = [];
  const walk = (list: UiNode[]) => {
    for (const child of list) {
      if (!child.visible || hiddenByParent.has(child.id) || opacity.get(child.id) === 0) continue;
      nodes.push(child);
      walk(child.children);
    }
  };
  walk(roots);
  const images = new Map<string, ImageBitmap>();
  const acquired: BitmapEntry[] = [];
  try {
    if (typeof createImageBitmap === "function") {
      const uniqueAssets = new Map<string, StudioAsset>();
      for (const node of nodes) {
        const asset = node.assetId ? assets.get(node.assetId) : undefined;
        if (asset?.blob && (asset.kind ?? "image") === "image" && !uniqueAssets.has(asset.id)) {
          uniqueAssets.set(asset.id, asset);
        }
      }
      await Promise.all(
        [...uniqueAssets.values()].map(async (asset) => {
          const entry = acquireBitmap(asset.blob!);
          acquired.push(entry);
          const bitmap = await entry.promise;
          if (bitmap) images.set(asset.id, bitmap);
        }),
      );
    }

    for (const node of nodes) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, opacity.get(node.id) ?? 1));
      const asset = node.assetId ? assets.get(node.assetId) : undefined;
      const bitmap = asset ? images.get(asset.id) : undefined;
      if (bitmap && asset) drawImage(ctx, bitmap, asset, node);
      else if (node.kind === "button" && node.children.length === 0) drawPlaceholderButton(ctx, node);
      if (node.text && (node.kind === "text" || node.kind === "button")) drawText(ctx, node);
      ctx.restore();
    }
  } finally {
    for (const entry of acquired) releaseBitmap(entry);
  }
}

function drawImage(ctx: CanvasRenderingContext2D, bitmap: ImageBitmap, asset: StudioAsset, node: UiNode) {
  const { x, y, width, height } = node.frame;
  const slice = asset.slice;
  if (!slice || (width === bitmap.width && height === bitmap.height)) {
    ctx.drawImage(bitmap, x, y, width, height);
    return;
  }
  // 九宫格：四角不拉伸，边和中间拉伸
  const sw = [slice.left, bitmap.width - slice.left - slice.right, slice.right];
  const sh = [slice.top, bitmap.height - slice.top - slice.bottom, slice.bottom];
  const dw = [slice.left, Math.max(0, width - slice.left - slice.right), slice.right];
  const dh = [slice.top, Math.max(0, height - slice.top - slice.bottom), slice.bottom];
  let sy = 0;
  let dy = y;
  for (let row = 0; row < 3; row += 1) {
    let sx = 0;
    let dx = x;
    for (let col = 0; col < 3; col += 1) {
      if (sw[col]! > 0 && sh[row]! > 0 && dw[col]! > 0 && dh[row]! > 0) ctx.drawImage(bitmap, sx, sy, sw[col]!, sh[row]!, dx, dy, dw[col]!, dh[row]!);
      sx += sw[col]!;
      dx += dw[col]!;
    }
    sy += sh[row]!;
    dy += dh[row]!;
  }
}

function drawPlaceholderButton(ctx: CanvasRenderingContext2D, node: UiNode) {
  const { x, y, width, height } = node.frame;
  const gradient = ctx.createLinearGradient(0, y, 0, y + height);
  gradient.addColorStop(0, "#e08a6c");
  gradient.addColorStop(1, "#c96442");
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, Math.min(8, height / 2));
  ctx.fill();
}
