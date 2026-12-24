import type { Pixels } from "../tools/image";

export function pixels(width: number, height = width): Pixels {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** Centre crop + nearest-neighbour sampling. Never invent a blended palette colour. */
export function sampleSquare(source: Pixels, size: number): Pixels {
  const out = pixels(size),
    edge = Math.min(source.width, source.height);
  const x0 = Math.floor((source.width - edge) / 2),
    y0 = Math.floor((source.height - edge) / 2);
  for (let y = 0; y < size; y++) {
    const sy = y0 + Math.floor(((y + 0.5) * edge) / size);
    for (let x = 0; x < size; x++) {
      const sx = x0 + Math.floor(((x + 0.5) * edge) / size);
      const i = (sy * source.width + sx) * 4,
        j = (y * size + x) * 4;
      out.data[j] = source.data[i];
      out.data[j + 1] = source.data[i + 1];
      out.data[j + 2] = source.data[i + 2];
      out.data[j + 3] = source.data[i + 3];
    }
  }
  return out;
}

export function assertOpaque(img: Pixels) {
  for (let i = 3; i < img.data.length; i += 4)
    if (img.data[i] !== 255) throw new Error("地表需要铺满每一格，请换用不含透明像素的图片。");
}

export async function readTexture(blob: Blob, variants = 1): Promise<Pixels[]> {
  if (blob.size > 16 * 1024 * 1024) throw new Error("请使用 16 MB 以内的图片。");
  if (!["image/png", "image/jpeg", "image/webp"].includes(blob.type.toLowerCase()))
    throw new Error("仅支持 PNG、JPEG 或 WebP 图片。");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error("图片解码失败，请重新选择。");
  }
  try {
    const grid = variants === 4 ? 2 : 1;
    const edge = Math.floor(Math.min(bitmap.width, bitmap.height) / grid);
    if (edge < 16 || Math.max(bitmap.width, bitmap.height) > 4096)
      throw new Error("原图短边至少 16 像素，长边不超过 4096 像素。");
    const result: Pixels[] = [];
    const c = document.createElement("canvas");
    // Retain native pixels when possible, but bound memory even for 4K inputs.
    c.width = c.height = Math.min(1024, edge);
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = false;
    for (let i = 0; i < grid * grid; i++) {
      const x = Math.floor((bitmap.width - edge * grid) / 2) + (i % grid) * edge;
      const y = Math.floor((bitmap.height - edge * grid) / 2) + Math.floor(i / grid) * edge;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(bitmap, x, y, edge, edge, 0, 0, c.width, c.height);
      const image = ctx.getImageData(0, 0, c.width, c.height);
      assertOpaque(image);
      result.push(image);
    }
    return result;
  } finally {
    bitmap.close();
  }
}

export function edgeDifference({ width, height, data }: Pixels) {
  let sum = 0;
  const diff = (i: number, j: number) => {
    for (let k = 0; k < 3; k++) sum += Math.abs(data[i * 4 + k] - data[j * 4 + k]);
  };
  for (let x = 0; x < width; x++) diff(x, width * (height - 1) + x);
  for (let y = 0; y < height; y++) diff(y * width, (y + 1) * width - 1);
  return sum / (3 * (width + height));
}

// Each slice compares the right overlap with the left. The path wraps back to
// its first column (±1), so its ends can join when the resulting texture repeats.
function leastCostPath(source: Pixels, overlap: number) {
  const { width: w, height: h, data } = source;
  const energy = new Float64Array(h * overlap);
  for (let y = 0; y < h; y++) {
    for (let x = 1; x < overlap; x++) {
      const left = (y * w + x) * 4,
        right = left + (w - overlap) * 4;
      const dy = (y === 0 ? h - 1 : -1) * w * 4;
      for (let k = 0; k < 3; k++) {
        const delta = data[right + k] - data[left + k];
        const gx = delta - (data[right + k - 4] - data[left + k - 4]);
        const gy = delta - (data[right + k + dy] - data[left + k + dy]);
        energy[y * overlap + x] += delta ** 2 + 0.2 * (gx ** 2 + gy ** 2);
      }
    }
  }

  let best = Infinity;
  const path = new Uint16Array(h),
    parent = new Uint16Array(h * overlap);
  let prev = new Float64Array(overlap),
    next = prev.slice();
  // Exclude zero so the finished leftmost column always neighbours the last column in the source.
  for (let start = 1; start < overlap; start++) {
    prev.fill(Infinity);
    prev[start] = energy[start];
    for (let y = 1; y < h; y++) {
      for (let x = 1; x < overlap; x++) {
        let p = x;
        if (x > 1 && prev[x - 1] < prev[p]) p--;
        if (x < overlap - 1 && prev[x + 1] < prev[p]) p = x + 1;
        const index = y * overlap + x;
        parent[index] = p;
        next[x] = energy[index] + prev[p];
      }
      [prev, next] = [next, prev];
    }
    for (let end = Math.max(1, start - 1); end <= Math.min(overlap - 1, start + 1); end++) {
      if (prev[end] >= best) continue;
      best = prev[end];
      let p = end;
      for (let y = h - 1; y >= 0; y--) {
        path[y] = p;
        p = parent[y * overlap + p];
      }
    }
  }
  return path;
}

/** Hard-cut the source, then transpose for the other axis. */
function cutAxis(source: Pixels, overlap: number) {
  const { width, height, data } = source;
  const path = leastCostPath(source, overlap);
  const out = pixels(height, width - overlap);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < out.height; x++) {
      const i = (y * width + x + (x < path[y] ? out.height : 0)) * 4;
      const dest = (x * height + y) * 4;
      for (let k = 0; k < 4; k++) out.data[dest + k] = data[i + k];
    }
  }
  return { out, path };
}

export function quilt(source: Pixels, size: number, percent: number) {
  if (!Number.isInteger(size) || size < 16 || size > 256 || percent < 10 || percent > 25 || !Number.isFinite(percent))
    throw new Error("裁切尺寸或重叠比例超出范围。");
  const overlap = Math.max(3, Math.round((size * percent) / (100 - percent)));
  const input = sampleSquare(source, size + overlap);
  const horizontal = cutAxis(input, overlap);
  const vertical = cutAxis(horizontal.out, overlap);
  const seams = new Uint8Array(size * size);
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      const row = y < vertical.path[x] ? y + size : y;
      if (x === horizontal.path[row] || y === vertical.path[x]) seams[y * size + x] = 1;
    }
  }
  return { image: vertical.out, seams, overlap };
}

// Offset + black/white mask for manual repair of geometric patterns.
// White marks editable pixels. Leave the outside frame unchanged.
export function crossRepair(source: Pixels, size: number, band: number) {
  const original = sampleSquare(source, size),
    offset = pixels(size),
    mask = pixels(size);
  const half = size >> 1,
    radius = Math.max(1, Math.round((size * band) / 100));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (((y + half) % size) * size + ((x + half) % size)) * 4;
      const j = (y * size + x) * 4;
      const repair =
        x > 0 &&
        y > 0 &&
        x < size - 1 &&
        y < size - 1 &&
        ((x >= half - radius && x < half + radius) || (y >= half - radius && y < half + radius));
      for (let k = 0; k < 4; k++) {
        offset.data[j + k] = original.data[i + k];
        mask.data[j + k] = k === 3 || repair ? 255 : 0;
      }
    }
  }
  return { offset, mask };
}
