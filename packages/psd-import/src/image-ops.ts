import type { PixelRect, Rgba } from "./pixels.js";

/**
 * 换皮回流用的图像操作：PNG 解码、缩放、九宫格、图集区域读写。
 * 全部在 8 位非预乘 RGBA 上进行，浏览器和 Node 共用。
 */

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

// ---------- PNG 解码 ----------

/** 解码 PNG（灰度/RGB/调色板/带透明，1~16 位，非隔行）为 8 位 RGBA。 */
export async function decodePng(bytes: Uint8Array): Promise<Rgba> {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((value, index) => bytes[index] === value)) throw new Error("不是 PNG 文件");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    if (offset + length + 12 > bytes.length) throw new Error("PNG 数据块不完整");
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      if (offset !== 8 || length !== 13) throw new Error("PNG 文件头无效");
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      bitDepth = data[8] ?? 8;
      colorType = data[9] ?? 6;
      interlace = data[12] ?? 0;
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") transparency = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (interlace) throw new Error("暂不支持隔行扫描（Adam7）的 PNG，请在图片工具里另存为非隔行");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType as 0 | 2 | 3 | 4 | 6];
  if (!channels) throw new Error(`不支持的 PNG 颜色类型 ${colorType}`);
  if (!width || !height || ![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error("PNG 尺寸或位深无效");
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const raw = await inflate(concat(idat), (stride + 1) * height);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    if (filter > 4) throw new Error("PNG 扫描行的过滤类型无效");
    const row = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : undefined;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? out[x - bpp] ?? 0 : 0;
      const b = prev ? prev[x] ?? 0 : 0;
      const c = prev && x >= bpp ? prev[x - bpp] ?? 0 : 0;
      const value = row[x] ?? 0;
      let result = value;
      if (filter === 1) result = value + a;
      else if (filter === 2) result = value + b;
      else if (filter === 3) result = value + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        result = value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[x] = result & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  const sample = (row: Uint8Array, index: number): number => {
    if (bitDepth === 8) return row[index] ?? 0;
    if (bitDepth === 16) return row[index * 2] ?? 0;
    const perByte = 8 / bitDepth;
    const byte = row[Math.floor(index / perByte)] ?? 0;
    const shift = 8 - bitDepth * ((index % perByte) + 1);
    return (byte >> shift) & ((1 << bitDepth) - 1);
  };
  const scale = bitDepth < 8 ? 255 / ((1 << bitDepth) - 1) : 1;
  for (let y = 0; y < height; y += 1) {
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (colorType === 3) {
        const index = sample(row, x);
        rgba[at] = palette?.[index * 3] ?? 0;
        rgba[at + 1] = palette?.[index * 3 + 1] ?? 0;
        rgba[at + 2] = palette?.[index * 3 + 2] ?? 0;
        rgba[at + 3] = transparency && index < transparency.length ? transparency[index] ?? 255 : 255;
      } else if (colorType === 0 || colorType === 4) {
        const gray = Math.round(sample(row, x * channels) * scale);
        rgba[at] = gray;
        rgba[at + 1] = gray;
        rgba[at + 2] = gray;
        rgba[at + 3] = colorType === 4 ? Math.round(sample(row, x * channels + 1) * scale) : 255;
      } else {
        rgba[at] = sample(row, x * channels);
        rgba[at + 1] = sample(row, x * channels + 1);
        rgba[at + 2] = sample(row, x * channels + 2);
        rgba[at + 3] = colorType === 6 ? sample(row, x * channels + 3) : 255;
      }
    }
  }
  return { width, height, data: rgba };
}

async function inflate(bytes: Uint8Array, expected: number): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate"));
  // 每行恰有一个过滤字节。按实际流量限长，避免小尺寸的 PNG 通过 IDAT 无限扩张。
  let size = 0;
  const validated = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > expected) throw new Error("PNG 解压超过声明的尺寸");
      controller.enqueue(chunk);
    },
    flush() {
      if (size !== expected) throw new Error("PNG 扫描行不完整");
    },
  }));
  return new Uint8Array(await new Response(validated).arrayBuffer());
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// ---------- 缩放 ----------

/** 缩放到 width×height：放大用双线性，缩小用区域平均；在预乘空间里插值，避免透明边发黑。 */
export function resize(image: Rgba, width: number, height: number): Rgba {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w === image.width && h === image.height) return { width: w, height: h, data: new Uint8Array(image.data) };
  const out = new Uint8Array(w * h * 4);
  const src = image.data;
  const srcW = image.width;
  const srcH = image.height;
  const sx = srcW / w;
  const sy = srcH / h;
  if (sx > 1 || sy > 1) {
    // 区域平均
    for (let y = 0; y < h; y += 1) {
      const y0 = y * sy;
      const y1 = Math.min(srcH, (y + 1) * sy);
      const yyStart = Math.floor(y0);
      const yyEnd = Math.ceil(y1);
      const outRow = y * w;
      for (let x = 0; x < w; x += 1) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let weight = 0;
        const x0 = x * sx;
        const x1 = Math.min(srcW, (x + 1) * sx);
        const xxStart = Math.floor(x0);
        const xxEnd = Math.ceil(x1);
        for (let yy = yyStart; yy < yyEnd; yy += 1) {
          const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
          const srcRow = yy * srcW;
          for (let xx = xxStart; xx < xxEnd; xx += 1) {
            const wx = Math.min(xx + 1, x1) - Math.max(xx, x0);
            const ww = wx * wy;
            if (ww <= 0) continue;
            const p = (srcRow + xx) * 4;
            const alpha = (src[p + 3] ?? 0) / 255;
            r += (src[p] ?? 0) * alpha * ww;
            g += (src[p + 1] ?? 0) * alpha * ww;
            b += (src[p + 2] ?? 0) * alpha * ww;
            a += alpha * ww;
            weight += ww;
          }
        }
        const at = (outRow + x) * 4;
        if (a > 0) {
          out[at] = Math.round(r / a);
          out[at + 1] = Math.round(g / a);
          out[at + 2] = Math.round(b / a);
        }
        out[at + 3] = weight > 0 ? Math.round((a / weight) * 255) : 0;
      }
    }
  } else {
    // 双线性（展开 4 标量权重，零临时数组分配）
    const maxSrcX = srcW - 1;
    const maxSrcY = srcH - 1;
    for (let y = 0; y < h; y += 1) {
      const fy = Math.max(0, Math.min(maxSrcY, (y + 0.5) * sy - 0.5));
      const y0 = Math.floor(fy);
      const y1 = Math.min(maxSrcY, y0 + 1);
      const dy = fy - y0;
      const idy = 1 - dy;
      const row0 = y0 * srcW;
      const row1 = y1 * srcW;
      const outRow = y * w;
      for (let x = 0; x < w; x += 1) {
        const fx = Math.max(0, Math.min(maxSrcX, (x + 0.5) * sx - 0.5));
        const x0 = Math.floor(fx);
        const x1 = Math.min(maxSrcX, x0 + 1);
        const dx = fx - x0;
        const idx = 1 - dx;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let weight = 0;

        const w00 = idx * idy;
        if (w00 > 0) {
          const p = (row0 + x0) * 4;
          const alpha = (src[p + 3] ?? 0) / 255;
          r += (src[p] ?? 0) * alpha * w00;
          g += (src[p + 1] ?? 0) * alpha * w00;
          b += (src[p + 2] ?? 0) * alpha * w00;
          a += alpha * w00;
          weight += w00;
        }
        const w10 = dx * idy;
        if (w10 > 0) {
          const p = (row0 + x1) * 4;
          const alpha = (src[p + 3] ?? 0) / 255;
          r += (src[p] ?? 0) * alpha * w10;
          g += (src[p + 1] ?? 0) * alpha * w10;
          b += (src[p + 2] ?? 0) * alpha * w10;
          a += alpha * w10;
          weight += w10;
        }
        const w01 = idx * dy;
        if (w01 > 0) {
          const p = (row1 + x0) * 4;
          const alpha = (src[p + 3] ?? 0) / 255;
          r += (src[p] ?? 0) * alpha * w01;
          g += (src[p + 1] ?? 0) * alpha * w01;
          b += (src[p + 2] ?? 0) * alpha * w01;
          a += alpha * w01;
          weight += w01;
        }
        const w11 = dx * dy;
        if (w11 > 0) {
          const p = (row1 + x1) * 4;
          const alpha = (src[p + 3] ?? 0) / 255;
          r += (src[p] ?? 0) * alpha * w11;
          g += (src[p + 1] ?? 0) * alpha * w11;
          b += (src[p + 2] ?? 0) * alpha * w11;
          a += alpha * w11;
          weight += w11;
        }

        const at = (outRow + x) * 4;
        if (a > 0) {
          out[at] = Math.round(r / a);
          out[at + 1] = Math.round(g / a);
          out[at + 2] = Math.round(b / a);
        }
        out[at + 3] = weight > 0 ? Math.round((a / weight) * 255) : 0;
      }
    }
  }
  return { width: w, height: h, data: out };
}

// ---------- 九宫格 ----------

/**
 * 九宫格拉伸：四角保持原尺寸，四边沿一个方向拉伸，中间两个方向拉伸。
 * 这个映射是对称的：把显示图用同样的边距“拉回”原尺寸，就是反算。
 * 目标尺寸放不下两边边距时，按比例缩小边距（与 Cocos 的处理一致）。
 */
export function nineSlice(image: Rgba, insets: Insets, width: number, height: number): Rgba {
  const W = Math.max(1, Math.round(width));
  const H = Math.max(1, Math.round(height));
  const src = splits(image.width, insets.left, insets.right);
  const srcY = splits(image.height, insets.top, insets.bottom);
  const dst = splits(W, insets.left, insets.right);
  const dstY = splits(H, insets.top, insets.bottom);
  const out: Rgba = { width: W, height: H, data: new Uint8Array(W * H * 4) };
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      const sw = (src[column + 1] ?? 0) - (src[column] ?? 0);
      const sh = (srcY[row + 1] ?? 0) - (srcY[row] ?? 0);
      const dw = (dst[column + 1] ?? 0) - (dst[column] ?? 0);
      const dh = (dstY[row + 1] ?? 0) - (dstY[row] ?? 0);
      if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) continue;
      const piece = resize(cropRect(image, { x: src[column] ?? 0, y: srcY[row] ?? 0, width: sw, height: sh }), dw, dh);
      paste(out, piece, dst[column] ?? 0, dstY[row] ?? 0);
    }
  }
  return out;
}

function splits(size: number, start: number, end: number): number[] {
  let a = Math.max(0, Math.round(start));
  let b = Math.max(0, Math.round(end));
  if (a + b > size) {
    const ratio = size / Math.max(1, a + b);
    a = Math.floor(a * ratio);
    b = size - a;
  }
  return [0, a, size - b, size];
}

// ---------- 区域读写 ----------

export function cropRect(image: Rgba, rect: PixelRect): Rgba {
  const width = Math.max(0, Math.round(rect.width));
  const height = Math.max(0, Math.round(rect.height));
  const out = new Uint8Array(width * height * 4);
  if (width === 0 || height === 0) return { width, height, data: out };
  const rx = Math.round(rect.x);
  const ry = Math.round(rect.y);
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

/** 覆盖式粘贴（不混合）。 */
export function paste(target: Rgba, piece: Rgba, left: number, top: number): void {
  if (Number.isInteger(left) && Number.isInteger(top)) {
    const xStart = Math.max(0, -left);
    const xEnd = Math.min(piece.width, target.width - left);
    const copyBytes = (xEnd - xStart) * 4;
    if (copyBytes <= 0) return;
    const yStart = Math.max(0, -top);
    const yEnd = Math.min(piece.height, target.height - top);
    for (let y = yStart; y < yEnd; y += 1) {
      const from = (y * piece.width + xStart) * 4;
      target.data.set(piece.data.subarray(from, from + copyBytes), ((top + y) * target.width + (left + xStart)) * 4);
    }
    return;
  }
  const src = piece.data;
  const dst = target.data;
  for (let y = 0; y < piece.height; y += 1) {
    const ty = top + y;
    if (ty < 0 || ty >= target.height) continue;
    for (let x = 0; x < piece.width; x += 1) {
      const tx = left + x;
      if (tx < 0 || tx >= target.width) continue;
      const from = (y * piece.width + x) * 4;
      const to = (ty * target.width + tx) * 4;
      dst[to] = src[from]!;
      dst[to + 1] = src[from + 1]!;
      dst[to + 2] = src[from + 2]!;
      dst[to + 3] = src[from + 3]!;
    }
  }
}

/**
 * 从贴图里取出一个 SpriteFrame 的像素。
 * rotated：Cocos 图集把帧顺时针转 90° 存放，占用 rect.height×rect.width 的区域。
 */
export function extractFrame(texture: Rgba, rect: PixelRect, rotated: boolean): Rgba {
  if (!rotated) return cropRect(texture, rect);
  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  const out: Rgba = { width: w, height: h, data: new Uint8Array(w * h * 4) };
  const rx = Math.round(rect.x);
  const ry = Math.round(rect.y);
  const src = texture.data;
  const dst = out.data;
  const texW = texture.width;
  const texH = texture.height;
  for (let y = 0; y < h; y += 1) {
    const tx = rx + (h - 1 - y);
    if (tx < 0 || tx >= texW) continue;
    const dstRow = y * w;
    for (let x = 0; x < w; x += 1) {
      const ty = ry + x;
      if (ty < 0 || ty >= texH) continue;
      const from = (ty * texW + tx) * 4;
      const to = (dstRow + x) * 4;
      dst[to] = src[from]!;
      dst[to + 1] = src[from + 1]!;
      dst[to + 2] = src[from + 2]!;
      dst[to + 3] = src[from + 3]!;
    }
  }
  return out;
}

/** extractFrame 的逆操作：把帧像素写回贴图的对应区域。 */
export function writeFrame(texture: Rgba, rect: PixelRect, rotated: boolean, frame: Rgba): void {
  if (!rotated) {
    paste(texture, frame, Math.round(rect.x), Math.round(rect.y));
    return;
  }
  const rx = Math.round(rect.x);
  const ry = Math.round(rect.y);
  const src = frame.data;
  const dst = texture.data;
  const fw = frame.width;
  const fh = frame.height;
  const texW = texture.width;
  const texH = texture.height;
  for (let y = 0; y < fh; y += 1) {
    const tx = rx + (fh - 1 - y);
    if (tx < 0 || tx >= texW) continue;
    const srcRow = y * fw;
    for (let x = 0; x < fw; x += 1) {
      const ty = ry + x;
      if (ty < 0 || ty >= texH) continue;
      const from = (srcRow + x) * 4;
      const to = (ty * texW + tx) * 4;
      dst[to] = src[from]!;
      dst[to + 1] = src[from + 1]!;
      dst[to + 2] = src[from + 2]!;
      dst[to + 3] = src[from + 3]!;
    }
  }
}

/** 两张同尺寸图的最大通道差（透明像素的颜色忽略）。 */
export function maxDifference(a: Rgba, b: Rgba): number {
  if (a.width !== b.width || a.height !== b.height) return 255;
  let max = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const alphaA = a.data[i + 3] ?? 0;
    const alphaB = b.data[i + 3] ?? 0;
    max = Math.max(max, Math.abs(alphaA - alphaB));
    if (alphaA === 0 && alphaB === 0) continue;
    for (let c = 0; c < 3; c += 1) max = Math.max(max, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
    if (max >= 255) break;
  }
  return max;
}
