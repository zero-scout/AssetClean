import { decodePng, encodePngFast, fitReplacement, type Rgba, type SkinFrame } from "@cocos-ui-studio/psd-import";
import { sha256Hex as sha256HexFallback } from "../engines/hash";
import { crc32, MAX_ARCHIVE_BYTES, MAX_IMAGE_BYTES, SkinLimitError } from "./skin-archive";
import type { Replacement, SkinProject } from "./skin-project";

export const IMAGE_PATH = /\.(png|jpe?g|webp)$/i;
export const MAX_PIXELS = 64 * 1024 * 1024;
export type ImageBudget = { pixels: number; bytes?: number };

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256HexFallback(bytes);
  const digest = await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

export function checkSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("图片宽高无效。");
  if (width > 8192 || height > 8192 || width * height > 16 * 1024 * 1024) {
    throw new SkinLimitError(`图片 ${width}×${height} 超限，请将单边缩至 8192 以内、单张不超过 1677 万像素。`);
  }
}

export function imageFormat(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  return ext === "jpeg" ? "jpg" : ext;
}

/** 在交给解码器之前核实尺寸，不能依赖扩展名、MIME 或清单的宽高。 */
function inspect(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (offset: number) => String.fromCharCode(...data.subarray(offset, offset + 4));
  if (data.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && tag(12) === "IHDR") {
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    checkSize(width, height);
    let browser = data[28] === 1;
    let chunks = 0;
    for (let at = 8; at + 12 <= data.length;) {
      if (++chunks > 65536) throw new SkinLimitError("PNG 数据块过多，请重新导出图片。");
      const length = view.getUint32(at);
      const type = tag(at + 4);
      const end = at + 8 + length;
      if (end + 4 > data.length || crc32(data.subarray(at + 4, end)) !== view.getUint32(end)) throw new Error(`PNG ${type} 校验失败。`);
      if (type === "IHDR" && (at !== 8 || length !== 13)) throw new Error("PNG 文件头无效。");
      if (type === "acTL") throw new Error("请使用静态 PNG 图片。");
      if (type === "tRNS" && data[25] !== 3) browser = true;
      if (type === "IEND") return { width, height, format: "png", browser };
      at = end + 4;
    }
    throw new Error("PNG 文件不完整。");
  }
  if (data[0] === 255 && data[1] === 216) {
    let at = 2;
    while (at + 9 <= data.length && data[at] === 255) {
      while (data[at] === 255) at++;
      const marker = data[at++]!;
      if (marker === 0xda || marker === 0xd9 || at + 7 > data.length) break;
      const length = view.getUint16(at);
      if (length < 2 || at + length > data.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: view.getUint16(at + 5), height: view.getUint16(at + 3), format: "jpg", browser: true };
      }
      at += length;
    }
  }
  if (data.length >= 26 && tag(0) === "RIFF" && tag(8) === "WEBP") {
    let canvas: { width: number; height: number } | undefined;
    for (let at = 12; at + 8 <= data.length;) {
      const type = tag(at);
      const n = view.getUint32(at + 4, true);
      const start = at + 8;
      if (start + n > data.length) break;
      if (type === "VP8X" && n >= 10) {
        if (data[start]! & 2) throw new Error("请使用静态 WebP 图片。");
        const u24 = (i: number) => view.getUint16(i, true) + 65536 * data[i + 2]!;
        canvas = { width: u24(start + 4) + 1, height: u24(start + 7) + 1 };
        checkSize(canvas.width, canvas.height);
      }
      if ((type === "VP8L" && n >= 5) || (type === "VP8 " && n >= 10)) {
        const bits = view.getUint32(start + 1, true);
        const width = type === "VP8L" ? (bits & 16383) + 1 : view.getUint16(start + 6, true) & 16383;
        const height = type === "VP8L" ? ((bits >>> 14) & 16383) + 1 : view.getUint16(start + 8, true) & 16383;
        if (canvas && (width !== canvas.width || height !== canvas.height)) throw new Error("WebP 尺寸不一致。");
        return { width, height, format: "webp", browser: true };
      }
      at = start + n + n % 2;
    }
  }
  throw new Error("图片损坏或格式不支持，请选择 PNG、JPG 或 WebP。");
}

export async function decodeBytes(data: Uint8Array, path: string, batch: ImageBudget, signal?: AbortSignal): Promise<Rgba> {
  signal?.throwIfAborted();
  batch.bytes = (batch.bytes ?? 0) + data.byteLength;
  if (data.byteLength > MAX_IMAGE_BYTES || batch.bytes > MAX_ARCHIVE_BYTES) throw new SkinLimitError("单图不能超过 64 MiB，素材合计不超过 256 MiB。");
  const { width, height, format, browser } = inspect(data);
  if (path && imageFormat(path) !== format) throw new Error(`文件后缀与实际 ${format.toUpperCase()} 格式不符，请修正扩展名。`);
  checkSize(width, height);
  batch.pixels += width * height;
  if (batch.pixels > MAX_PIXELS) throw new SkinLimitError("累计图片像素超限，请将素材拆分为多批。");
  if (!browser) {
    const pixels = await decodePng(data);
    signal?.throwIfAborted();
    return pixels;
  }
  const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: format === "jpg" ? "image/jpeg" : `image/${format}` });
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const canvas = document.createElement("canvas");
  try {
    signal?.throwIfAborted();
    // 部分 JPEG 带 EXIF 方向，浏览器会交换宽和高。
    if (bitmap.width * bitmap.height !== width * height) throw new Error("解码后的像素数与文件头不一致。");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("浏览器不支持读取图片像素。");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return { width: canvas.width, height: canvas.height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) };
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export async function decodeImage(blob: Blob, bytes?: Uint8Array): Promise<Rgba> {
  if (blob.size > MAX_IMAGE_BYTES) throw new SkinLimitError("单图不能超过 64 MiB。");
  return decodeBytes(bytes ?? new Uint8Array(await blob.arrayBuffer()), "", { pixels: 0 });
}

export async function fitSkinFile(project: SkinProject, frame: SkinFrame, file: File, signal?: AbortSignal, batch: ImageBudget = { pixels: 0 }): Promise<Replacement> {
  signal?.throwIfAborted();
  if (!frame.writable || !project.originals.has(frame.imageUuid)) throw new Error(`缺少可替换的原图：${frame.url}`);
  if (file.size > MAX_IMAGE_BYTES) throw new SkinLimitError("单图不能超过 64 MiB。");
  const raw = await decodeBytes(new Uint8Array(await file.arrayBuffer()), file.name, batch, signal);
  const fitted = fitReplacement(frame, raw);
  const target = project.source === "images" ? imageFormat(frame.url) : "png";
  const warnings = fitted.warning ? [fitted.warning] : [];
  if (imageFormat(file.name) !== target) warnings.push(`导出时将转换成 ${target?.toUpperCase()}。`);
  if (target === "jpg" && fitted.image.data.some((v, i) => i % 4 === 3 && v < 255)) {
    throw new Error("JPG 无法保留透明像素，请先给新图加上背景。");
  }
  if (!frame.whole && (frame.size.width !== frame.sprite.rect.width || frame.size.height !== frame.sprite.rect.height)) {
    warnings.push("图集子图仅更新原帧区域，超出原裁边的部分将被裁掉。");
  }
  const fileName = file.webkitRelativePath && file.webkitRelativePath.length <= 4096 ? file.webkitRelativePath : file.name;
  return { image: fitted.image, fileName, ...(warnings.length ? { warning: warnings.join(" ") } : {}) };
}

/** 浏览器不支持目标编码时 toBlob 可能静默退回 PNG，必须复核实际字节。 */
export async function encodeAsset(image: Rgba, path: string): Promise<Uint8Array> {
  const format = imageFormat(path);
  if (format === "png") return encodePngFast(image);
  if (format !== "jpg" && format !== "webp") throw new Error(`无法导出此格式：${path}`);
  if (format === "jpg" && image.data.some((v, i) => i % 4 === 3 && v < 255)) throw new Error("JPG 无法保留透明像素。");
  const mime = format === "jpg" ? "image/jpeg" : "image/webp";
  const canvas = document.createElement("canvas");
  try {
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器无法编码图片。");
    const pixels = new Uint8ClampedArray(image.data.buffer as ArrayBuffer, image.data.byteOffset, image.data.byteLength);
    context.putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, mime, 0.95));
    if (!blob || blob.type !== mime) throw new Error(`浏览器不支持 ${format.toUpperCase()} 编码。`);
    const data = new Uint8Array(await blob.arrayBuffer());
    const actual = inspect(data);
    if (actual.format !== format || actual.width !== image.width || actual.height !== image.height) throw new Error("导出图片的格式或尺寸不正确。");
    return data;
  } finally {
    canvas.width = canvas.height = 0;
  }
}
