import type { PixelData } from "ag-psd";

/** 8 位 RGBA 像素，非预乘。 */
export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 把 ag-psd 的 8/16/32 位像素统一成 8 位 RGBA。 */
export function toRgba8(pixels: PixelData | undefined): Rgba | undefined {
  if (!pixels || pixels.width <= 0 || pixels.height <= 0) return undefined;
  const { width, height, data } = pixels;
  const length = width * height * 4;
  if (data.length < length) return undefined;
  const out = new Uint8Array(length);
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
    out.set(data.subarray(0, length));
  } else if (data instanceof Uint16Array) {
    for (let i = 0; i < length; i += 1) out[i] = (data[i] ?? 0) >> 8;
  } else {
    for (let i = 0; i < length; i += 1) out[i] = Math.max(0, Math.min(255, Math.round((data[i] ?? 0) * 255)));
  }
  return { width, height, data: out };
}

/** 非透明像素的包围盒；全透明返回 undefined。 */
export function alphaBounds(image: Rgba, threshold = 0): PixelRect | undefined {
  const { width, height, data } = image;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((data[(y * width + x) * 4 + 3] ?? 0) > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return undefined;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** 截取 rect；超出原图的部分补透明。 */
export function crop(image: Rgba, rect: PixelRect): Rgba {
  const width = Math.max(0, Math.round(rect.width));
  const height = Math.max(0, Math.round(rect.height));
  const out = new Uint8Array(width * height * 4);
  if (width === 0 || height === 0) return { width, height, data: out };
  if (Number.isInteger(rect.x) && Number.isInteger(rect.y)) {
    const rx = rect.x;
    const ry = rect.y;
    const xStart = Math.max(0, -rx);
    const xEnd = Math.min(width, image.width - rx);
    const copyBytes = (xEnd - xStart) * 4;
    if (copyBytes <= 0) return { width, height, data: out };
    const yStart = Math.max(0, -ry);
    const yEnd = Math.min(height, image.height - ry);
    for (let y = yStart; y < yEnd; y += 1) {
      const from = ((ry + y) * image.width + (rx + xStart)) * 4;
      out.set(image.data.subarray(from, from + copyBytes), (y * width + xStart) * 4);
    }
    return { width, height, data: out };
  }
  const src = image.data;
  for (let y = 0; y < height; y += 1) {
    const sy = y + rect.y;
    if (sy < 0 || sy >= image.height) continue;
    for (let x = 0; x < width; x += 1) {
      const sx = x + rect.x;
      if (sx < 0 || sx >= image.width) continue;
      const from = (sy * image.width + sx) * 4;
      const to = (y * width + x) * 4;
      out[to] = src[from]!;
      out[to + 1] = src[from + 1]!;
      out[to + 2] = src[from + 2]!;
      out[to + 3] = src[from + 3]!;
    }
  }
  return { width, height, data: out };
}

/** 像素指纹：同尺寸同像素 → 同指纹（用于去重，不依赖 PNG 编码结果）。 */
export function pixelKey(image: Rgba): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  const { data } = image;
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i] ?? 0;
    a = Math.imul(a ^ byte, 0x01000193) >>> 0;
    b = Math.imul(b ^ byte, 0x85ebca6b) >>> 0;
  }
  return `${image.width}x${image.height}:${a.toString(16)}${b.toString(16)}`;
}
