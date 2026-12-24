import { aiImageUrl, fetchAiResult, type AiJob } from "../../account/api";
import { createId, type StudioAsset } from "../../model";

/* ==========================================================================
   AI 工具用的图片处理：都在浏览器里做（上传前压缩、结果缩放回原尺寸、按框裁切）
   ========================================================================== */

/** 单张图片（解码后）超过这个大小先在浏览器里压缩。服务器一次请求的图片合计上限是 14 MB，参考图最多 3 张，所以取 4 MB。 */
const UPLOAD_LIMIT = 4 * 1024 * 1024;
const MAX_EDGE = 2048;
const SUPPORTED = new Set(["image/png", "image/jpeg", "image/webp"]);

// 换皮可以保留资源 ID。用原始 Blob 区分图像版本，避免把旧蒙版覆盖到新素材。
const versions = new WeakMap<Blob | StudioAsset, string>();
export function imageVersion(asset?: StudioAsset): string | undefined {
  if (!asset) return;
  const source = asset.blob ?? asset;
  const id = versions.get(source) ?? createId("image");
  versions.set(source, id);
  return id;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("浏览器没能生成图片"))), type, quality));
}

export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("没能读取这张图片"));
    reader.readAsDataURL(blob);
  });
}

async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob);
  } catch {
    throw new Error("这张图片读不出来，请换一张 PNG、JPEG 或 WebP");
  }
}

export async function imageSizeOf(blob: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await decode(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

/** 专用抠图用原始文件，超限时明确拒绝，不能走改图的压缩路径。 */
export async function prepareMattingUpload(blob: Blob) {
  if (!SUPPORTED.has(blob.type)) throw new Error("请使用单帧 PNG、JPEG 或 WebP 图片。");
  if (blob.size > 8 * 1024 * 1024) throw new Error("原图超过 8 MB，请选用较小的图片。");
  const size = await imageSizeOf(blob);
  if (Math.max(size.width, size.height) > 8192 || size.width * size.height > 4096 ** 2) {
    throw new Error("原图单边不能超过 8192 像素，总像素不能超过 16,777,216。");
  }
  return { ...size, dataUrl: await readDataUrl(blob) };
}

/** 保留原始 PNG 字节。Canvas 重编码会改变半透明像素的颜色。 */
export async function readMattingResult(blob: Blob, origin: { width: number; height: number }) {
  if (blob.type !== "image/png") throw new Error("抠图结果应为 PNG，未替换原图。");
  const size = await imageSizeOf(blob);
  if (size.width !== origin.width || size.height !== origin.height) throw new Error("抠图结果尺寸与原图不符，未替换原图。");
  return { blob, ...size };
}

function hasTransparency(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return true;
  return false;
}

/**
 * 准备上传的图片：格式支持且不大就原样发；太大或格式不支持就在浏览器里缩到长边 2048 以内，
 * 有透明的存 PNG、没有的存 JPEG，仍然偏大就再缩小一档。返回 data URL。
 */
export async function prepareUpload(blob: Blob): Promise<string> {
  if (SUPPORTED.has(blob.type) && blob.size <= UPLOAD_LIMIT) return readDataUrl(blob);
  const bitmap = await decode(blob);
  try {
    let edge = Math.min(MAX_EDGE, Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const png = hasTransparency(canvas);
      const out = png ? await canvasToBlob(canvas, "image/png") : await canvasToBlob(canvas, "image/jpeg", 0.9);
      if (out.size <= UPLOAD_LIMIT || attempt === 3) {
        if (out.size > UPLOAD_LIMIT) throw new Error("这张图片太大，压缩后仍然超过 4 MB，请先缩小再试");
        return readDataUrl(out);
      }
      edge = Math.round(edge * 0.7);
    }
  } finally {
    bitmap.close();
  }
  throw new Error("这张图片没能压缩");
}

/** 资源的图片数据：优先用内存里的 Blob，没有就从预览地址取。 */
export async function assetBlob(asset: StudioAsset): Promise<Blob> {
  if (asset.blob) return asset.blob;
  if (asset.previewUrl) {
    const response = await fetch(asset.previewUrl);
    if (response.ok) return response.blob();
  }
  throw new Error(`“${asset.fileName}”的图片数据不可用`);
}

/** 取一个任务的结果图（同源，带 Cookie）。 */
export async function jobBlob(job: Pick<AiJob, "id">): Promise<Blob> {
  const response = await fetchAiResult(aiImageUrl(job.id));
  if (!response.ok) throw new Error(response.status === 404 || response.status === 410 ? "图片已经过期，不能再使用。" : "图片没能读取，请稍后再试。");
  const blob = await response.blob();
  return blob.type.startsWith("image/") ? blob : new Blob([blob], { type: "image/png" });
}

/** 长宽比在 2:3 到 3:2 之间才支持（服务器同样的限制）。 */
export function aspectSupported(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const ratio = width / height;
  return ratio >= 2 / 3 - 0.005 && ratio <= 3 / 2 + 0.005;
}

export function aspectText(width: number, height: number): string {
  return width >= height ? `${(width / height).toFixed(1)}:1` : `1:${(height / width).toFixed(1)}`;
}

/** 按原图的格式编码：JPEG / WebP 的原图保持原格式（体积不会变大），其余存 PNG。 */
export async function encodeLike(canvas: HTMLCanvasElement, mime: string): Promise<{ blob: Blob; mime: string }> {
  if (mime === "image/jpeg") {
    const flat = document.createElement("canvas");
    flat.width = canvas.width;
    flat.height = canvas.height;
    const ctx = flat.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(canvas, 0, 0);
    return { blob: await canvasToBlob(flat, "image/jpeg", 0.92), mime };
  }
  if (mime === "image/webp") {
    const blob = await canvasToBlob(canvas, "image/webp", 0.92);
    if (blob.type === "image/webp") return { blob, mime };
  }
  return { blob: await canvasToBlob(canvas, "image/png"), mime: "image/png" };
}

/** 把图缩放（拉伸）到 width × height 像素。 */
export async function resizeTo(source: Blob, width: number, height: number, mime: string, original?: StudioAsset): Promise<{ blob: Blob; mime: string }> {
  const bitmap = await decode(source);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    if (original && mime !== "image/jpeg") {
      // 重绘结果可能带不透明底色。source-atop 保留原图轮廓与半透明边缘，避免重复乘 Alpha。
      const mask = await decode(await assetBlob(original));
      try {
        ctx.drawImage(mask, 0, 0, canvas.width, canvas.height);
      } finally {
        mask.close();
      }
      ctx.globalCompositeOperation = "source-atop";
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await encodeLike(canvas, mime);
  } finally {
    bitmap.close();
  }
}

/**
 * 结果图缩到“与原图同样长宽比”的尺寸：
 * fit = "original" 缩回原图的像素尺寸（换皮、换色、按钮状态：布局和九宫格边距都不变）；
 * fit = "result" 保持结果图的长边、按原图长宽比拉回（放大：画面更清晰，显示尺寸由节点决定）；
 * fit = "limit" 不超过原图的像素尺寸和结果图的长边（抠图：不白白放大）。
 */
export function targetSize(origin: { width: number; height: number }, result: { width: number; height: number }, fit: "original" | "result" | "limit"): { width: number; height: number } {
  if (fit === "original") return { width: origin.width, height: origin.height };
  const longResult = Math.max(result.width, result.height);
  const longOrigin = Math.max(origin.width, origin.height);
  const long = fit === "result" ? longResult : Math.min(longResult, longOrigin);
  const scale = long / longOrigin;
  return { width: Math.max(1, Math.round(origin.width * scale)), height: Math.max(1, Math.round(origin.height * scale)) };
}

/** 按像素矩形把原图裁成 PNG。 */
export async function cropRegions(source: Blob, regions: Array<{ x: number; y: number; width: number; height: number }>): Promise<Blob[]> {
  const bitmap = await decode(source);
  try {
    const out: Blob[] = [];
    for (const region of regions) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, region.width);
      canvas.height = Math.max(1, region.height);
      canvas.getContext("2d")!.drawImage(bitmap, region.x, region.y, region.width, region.height, 0, 0, canvas.width, canvas.height);
      out.push(await canvasToBlob(canvas, "image/png"));
    }
    return out;
  } finally {
    bitmap.close();
  }
}

/** 文件名里不能用的字符换成下划线，去掉扩展名。 */
export function cleanName(name: string, fallback: string): string {
  const stem = name.replace(/\.[^/.]+$/, "").replace(/[\\/:*?"<>|\r\n\t]+/g, "_").trim().slice(0, 60);
  return stem || fallback;
}
