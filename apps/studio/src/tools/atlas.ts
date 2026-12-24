import { trimTransparent, type Pixels } from "./image";

/**
 * 图集打包（按高度分行的简单排法，不旋转）+ Cocos 能读的 plist，以及位图字体 .fnt。
 */

export type AtlasInput = { name: string; pixels: Pixels; trim: boolean };
export type AtlasFrame = { name: string; x: number; y: number; w: number; h: number; offsetX: number; offsetY: number; sourceW: number; sourceH: number; trimX: number; trimY: number };
export type Atlas = { canvas: HTMLCanvasElement; width: number; height: number; frames: AtlasFrame[]; usage: number };

type Item = { name: string; pixels: Pixels; trimX: number; trimY: number; sourceW: number; sourceH: number };

function tryPack(items: Item[], size: number, padding: number) {
  const placed: Array<{ item: Item; x: number; y: number }> = [];
  let x = padding;
  let y = padding;
  let rowHeight = 0;
  for (const item of items) {
    const { width: w, height: h } = item.pixels;
    if (w + padding * 2 > size || h + padding * 2 > size) return null;
    if (x + w + padding > size) {
      x = padding;
      y += rowHeight + padding;
      rowHeight = 0;
    }
    if (y + h + padding > size) return null;
    placed.push({ item, x, y });
    x += w + padding;
    rowHeight = Math.max(rowHeight, h);
  }
  return { placed, usedHeight: y + rowHeight + padding };
}

export function deduplicateNames(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((raw) => {
    const base = raw || "frame";
    if (!taken.has(base)) {
      taken.add(base);
      return base;
    }
    let suffix = 2;
    let candidate = `${base}_${suffix}`;
    while (taken.has(candidate)) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    taken.add(candidate);
    return candidate;
  });
}

export function packAtlas(inputs: AtlasInput[], maxSize: number, padding: number): Atlas {
  const uniqueNames = deduplicateNames(inputs.map((input) => input.name));
  const items: Item[] = inputs.map((input, index) => {
    const name = uniqueNames[index]!;
    if (!input.trim) return { name, pixels: input.pixels, trimX: 0, trimY: 0, sourceW: input.pixels.width, sourceH: input.pixels.height };
    const trimmed = trimTransparent(input.pixels);
    return { name, pixels: trimmed.pixels, trimX: trimmed.x, trimY: trimmed.y, sourceW: trimmed.sourceWidth, sourceH: trimmed.sourceHeight };
  });
  // 先排高的，同一行高度接近，空隙少
  items.sort((a, b) => b.pixels.height - a.pixels.height || b.pixels.width - a.pixels.width);
  let size = 64;
  let result: ReturnType<typeof tryPack> = null;
  while (size <= maxSize) {
    result = tryPack(items, size, padding);
    if (result) break;
    size *= 2;
  }
  if (!result) throw new Error(`${maxSize}×${maxSize} 放不下这些图，换大一点的尺寸，或者分成两张图集`);
  // 高度可以收到够用的 2 的幂
  let height = 64;
  while (height < result.usedHeight) height *= 2;
  height = Math.min(height, size);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const out = new Uint8ClampedArray(size * height * 4);
  let area = 0;
  const frames: AtlasFrame[] = result.placed.map(({ item, x, y }) => {
    const { width: w, height: h, data: src } = item.pixels;
    if (w > 0 && h > 0) {
      const rowBytes = w * 4;
      for (let row = 0; row < h; row += 1) {
        const srcStart = row * rowBytes;
        const dstStart = ((y + row) * size + x) * 4;
        out.set(src.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
    }
    area += w * h;
    return {
      name: item.name,
      x, y, w, h,
      // Cocos 的 offset：裁剪后的中心相对原图中心，y 轴向上
      offsetX: item.trimX + w / 2 - item.sourceW / 2,
      offsetY: item.sourceH / 2 - (item.trimY + h / 2),
      sourceW: item.sourceW,
      sourceH: item.sourceH,
      trimX: item.trimX,
      trimY: item.trimY,
    };
  });
  const imageData = typeof ImageData === "function"
    ? new ImageData(out, size, height)
    : ({ data: out, width: size, height } as ImageData);
  ctx.putImageData(imageData, 0, 0);
  return { canvas, width: size, height, frames, usage: area / (size * height) };
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** TexturePacker 的 cocos2d 格式（format 2），Cocos Creator 3.x 直接认成 SpriteAtlas。 */
export function atlasPlist(atlas: Atlas, textureName: string): string {
  const frames = atlas.frames.map((frame) => `\t\t<key>${xml(frame.name)}.png</key>
\t\t<dict>
\t\t\t<key>frame</key>
\t\t\t<string>{{${frame.x},${frame.y}},{${frame.w},${frame.h}}}</string>
\t\t\t<key>offset</key>
\t\t\t<string>{${frame.offsetX},${frame.offsetY}}</string>
\t\t\t<key>rotated</key>
\t\t\t<false/>
\t\t\t<key>sourceColorRect</key>
\t\t\t<string>{{${frame.trimX},${frame.trimY}},{${frame.w},${frame.h}}}</string>
\t\t\t<key>sourceSize</key>
\t\t\t<string>{${frame.sourceW},${frame.sourceH}}</string>
\t\t</dict>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>frames</key>
\t<dict>
${frames}
\t</dict>
\t<key>metadata</key>
\t<dict>
\t\t<key>format</key>
\t\t<integer>2</integer>
\t\t<key>realTextureFileName</key>
\t\t<string>${xml(textureName)}</string>
\t\t<key>size</key>
\t\t<string>{${atlas.width},${atlas.height}}</string>
\t\t<key>textureFileName</key>
\t\t<string>${xml(textureName)}</string>
\t</dict>
</dict>
</plist>
`;
}

/* ---------- 位图字体 ---------- */

const ALIASES: Record<string, string> = { space: " ", dot: ".", comma: ",", colon: ":", slash: "/", percent: "%", plus: "+", minus: "-" };

/** 文件名 → 字符：0.png → 0，plus.png → +；不认识的返回 null。 */
export function glyphChar(fileName: string): string | null {
  const base = fileName.replace(/\.[^.]+$/, "");
  if (ALIASES[base.toLowerCase()]) return ALIASES[base.toLowerCase()]!;
  return [...base].length === 1 ? base : null;
}

export type BmFont = { atlas: Atlas; fnt: string; glyphs: Map<string, AtlasFrame>; lineHeight: number; spacing: number };

/** 过滤 BMFont .fnt 里会破坏引号与行结构的双引号和控制字符（AUDIT-P2-12）。 */
export function sanitizeBmFontFace(face: string): string {
  return face.replace(/["\u0000-\u001f\u007f]/g, "").trim() || "font";
}

/** 每个字一张图 → 一张字形图集 + .fnt（文本格式）。字形不裁边，按底部对齐。 */
export function buildBmFont(face: string, glyphs: Array<{ char: string; pixels: Pixels }>, spacing: number, maxSize: number): BmFont {
  const safeFace = sanitizeBmFontFace(face);
  const lineHeight = Math.max(...glyphs.map((glyph) => glyph.pixels.height));
  const atlas = packAtlas(glyphs.map((glyph) => ({ name: glyph.char, pixels: glyph.pixels, trim: false })), maxSize, 2);
  const byChar = new Map(atlas.frames.map((frame) => [frame.name, frame]));
  const lines = [
    `info face="${safeFace}" size=${lineHeight} bold=0 italic=0 charset="" unicode=1 stretchH=100 smooth=1 aa=1 padding=0,0,0,0 spacing=0,0`,
    `common lineHeight=${lineHeight} base=${lineHeight} scaleW=${atlas.width} scaleH=${atlas.height} pages=1 packed=0`,
    `page id=0 file="${safeFace}.png"`,
    `chars count=${atlas.frames.length}`,
    ...atlas.frames.map((frame) => `char id=${frame.name.codePointAt(0)} x=${frame.x} y=${frame.y} width=${frame.w} height=${frame.h} xoffset=0 yoffset=${lineHeight - frame.h} xadvance=${frame.w + spacing} page=0 chnl=15`),
  ];
  return { atlas, fnt: `${lines.join("\n")}\n`, glyphs: byChar, lineHeight, spacing };
}

/** 用生成的字形拼一行字（预览用）。 */
export function renderBmText(font: BmFont, text: string): HTMLCanvasElement {
  const chars = [...text];
  const width = Math.max(1, chars.reduce((sum, char) => sum + (font.glyphs.get(char)?.w ?? font.lineHeight / 2) + font.spacing, 0));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = font.lineHeight;
  const ctx = canvas.getContext("2d")!;
  let x = 0;
  for (const char of chars) {
    const frame = font.glyphs.get(char);
    if (frame) {
      ctx.drawImage(font.atlas.canvas, frame.x, frame.y, frame.w, frame.h, x, font.lineHeight - frame.h, frame.w, frame.h);
      x += frame.w + font.spacing;
    } else {
      x += font.lineHeight / 2 + font.spacing;
    }
  }
  return canvas;
}
