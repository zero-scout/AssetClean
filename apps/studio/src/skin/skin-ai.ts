import { cropRect, extractFrame, resize, trimmedPosition, type Rgba, type SkinFrame } from "@cocos-ui-studio/psd-import";

function place(image: Rgba, width: number, height: number, x: number, y: number): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < image.height; row++) {
    const from = row * image.width * 4;
    data.set(image.data.subarray(from, from + image.width * 4), ((row + y) * width + x) * 4);
  }
  return { width, height, data };
}

/** 只取原始帧。即使 whole 为真，裁边外也可能是图集中未被当前场景引用的邻图。 */
export function skinAiOriginal(frame: SkinFrame, texture: Rgba): Rgba {
  const { rect, rotated } = frame.sprite;
  const { width, height } = frame.size;
  if (!rotated && rect.x === 0 && rect.y === 0 && rect.width === texture.width && rect.height === texture.height
    && width === texture.width && height === texture.height) return texture;
  const piece = extractFrame(texture, rect, rotated);
  if (piece.width === width && piece.height === height) return piece;
  const at = trimmedPosition(frame.sprite);
  return place(piece, width, height, at.x, at.y);
}

/** 与改图服务的三档输出对齐，长背景、窄按钮等居中补透明边，避免被拒绝或拉伸。 */
export function skinAiLayout({ width, height }: Pick<Rgba, "width" | "height">) {
  const cutoff = Math.sqrt(1.5);
  const [a, b, limit] = width > height * cutoff ? [3, 2, 512] : height > width * cutoff ? [2, 3, 512] : [1, 1, 1024];
  const unit = Math.min(limit, Math.ceil(Math.max(width / a, height / b)));
  const w = a * unit, h = b * unit;
  const scale = Math.min(1, w / width, h / height);
  const innerW = Math.max(1, Math.round(width * scale)), innerH = Math.max(1, Math.round(height * scale));
  return { width: w, height: h, x: Math.floor((w - innerW) / 2), y: Math.floor((h - innerH) / 2), innerW, innerH };
}

/** 重新编码时只保留可见像素，不带原文件名、元数据或透明像素中的隐藏颜色。 */
export function skinAiInput(original: Rgba): Rgba {
  const { width, height, x, y, innerW, innerH } = skinAiLayout(original);
  const image = innerW === original.width && innerH === original.height ? original : resize(original, innerW, innerH);
  const input = place(image, width, height, x, y);
  let visible = false;
  for (let i = 0; i < input.data.length; i += 4) {
    if (input.data[i + 3]) visible = true;
    else input.data[i] = input.data[i + 1] = input.data[i + 2] = 0;
  }
  if (!visible) throw new Error("这张图是全透明的，请选择有可见内容的原图。");
  return input;
}

/** 以返回图片的实际尺寸反算内容区域。保留原帧的逐像素透明度，模型漏画的位置回退到原色。 */
export function skinAiResult(original: Rgba, generated: Rgba): Rgba {
  const { width, height, x, y, innerW, innerH } = skinAiLayout(original);
  const sx = generated.width / width, sy = generated.height / height;
  const left = Math.min(generated.width - 1, Math.round(x * sx));
  const top = Math.min(generated.height - 1, Math.round(y * sy));
  const crop = x === 0 && y === 0 && width === innerW && height === innerH ? generated : cropRect(generated, {
    x: left, y: top,
    width: Math.max(1, Math.round((x + innerW) * sx) - left),
    height: Math.max(1, Math.round((y + innerH) * sy) - top),
  });
  const result = resize(crop, original.width, original.height);
  const pixels = result.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = original.data[i + 3];
    if (!alpha) pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
    else if (!pixels[i + 3]) {
      pixels[i] = original.data[i];
      pixels[i + 1] = original.data[i + 1];
      pixels[i + 2] = original.data[i + 2];
    }
    pixels[i + 3] = alpha;
  }
  return result;
}
