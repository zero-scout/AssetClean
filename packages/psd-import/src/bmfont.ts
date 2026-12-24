import type { Rgba } from "./pixels.js";

export interface GlyphInput {
  char: string;
  image: Rgba;
  /** 字形在 PSD 画布里的位置，用来保留美术摆好的基线。 */
  left: number;
  top: number;
}

export interface BitmapFontBuild {
  atlas: Rgba;
  /** BMFont 文本格式（.fnt）。 */
  fnt: string;
  fontSize: number;
  lineHeight: number;
  glyphCount: number;
}

/**
 * 把字形图打成一张图集，并写出 BMFont 文本格式，Cocos Creator 3.8 可直接导入为 cc.BitmapFont。
 * 竖直方向按字形在 PSD 里的 top 对齐（美术通常把数字摆在同一条基线上）。
 */
export function buildBitmapFont(name: string, textureFile: string, glyphs: GlyphInput[], padding = 2): BitmapFontBuild {
  if (glyphs.length === 0) throw new Error(`位图字体 ${name} 没有任何字形`);
  const minTop = Math.min(...glyphs.map((glyph) => glyph.top));
  const maxBottom = Math.max(...glyphs.map((glyph) => glyph.top + glyph.image.height));
  const lineHeight = Math.max(1, maxBottom - minTop);

  // 简单的按行装箱：先按高度排序，宽度取能放下所有字形的最小 2 的幂（至少 64）。
  const order = [...glyphs].sort((a, b) => b.image.height - a.image.height || a.char.localeCompare(b.char));
  const area = order.reduce((sum, glyph) => sum + (glyph.image.width + padding) * (glyph.image.height + padding), 0);
  const widest = Math.max(...order.map((glyph) => glyph.image.width + padding * 2));
  let atlasWidth = 64;
  while (atlasWidth < Math.max(widest, Math.ceil(Math.sqrt(area * 1.15)))) atlasWidth *= 2;

  const placements = new Map<GlyphInput, { x: number; y: number }>();
  let x = padding;
  let y = padding;
  let rowHeight = 0;
  for (const glyph of order) {
    if (x + glyph.image.width + padding > atlasWidth) {
      x = padding;
      y += rowHeight + padding;
      rowHeight = 0;
    }
    placements.set(glyph, { x, y });
    x += glyph.image.width + padding;
    rowHeight = Math.max(rowHeight, glyph.image.height);
  }
  const atlasHeight = y + rowHeight + padding;
  const atlas: Rgba = { width: atlasWidth, height: atlasHeight, data: new Uint8Array(atlasWidth * atlasHeight * 4) };
  for (const glyph of order) {
    const at = placements.get(glyph);
    if (!at) continue;
    for (let row = 0; row < glyph.image.height; row += 1) {
      const from = row * glyph.image.width * 4;
      atlas.data.set(glyph.image.data.subarray(from, from + glyph.image.width * 4), ((at.y + row) * atlasWidth + at.x) * 4);
    }
  }

  const lines = [
    `info face="${name.replace(/"/g, "")}" size=${lineHeight} bold=0 italic=0 charset="" unicode=1 stretchH=100 smooth=1 aa=1 padding=0,0,0,0 spacing=1,1`,
    `common lineHeight=${lineHeight} base=${lineHeight} scaleW=${atlasWidth} scaleH=${atlasHeight} pages=1 packed=0`,
    `page id=0 file="${textureFile}"`,
  ];
  const sorted = [...glyphs].sort((a, b) => (a.char.codePointAt(0) ?? 0) - (b.char.codePointAt(0) ?? 0));
  const hasSpace = sorted.some((glyph) => glyph.char === " ");
  lines.push(`chars count=${sorted.length + (hasSpace ? 0 : 1)}`);
  if (!hasSpace) {
    lines.push(`char id=32 x=0 y=0 width=0 height=0 xoffset=0 yoffset=0 xadvance=${Math.max(1, Math.round(lineHeight * 0.3))} page=0 chnl=15`);
  }
  for (const glyph of sorted) {
    const at = placements.get(glyph);
    if (!at) continue;
    lines.push([
      `char id=${glyph.char.codePointAt(0)}`,
      `x=${at.x}`,
      `y=${at.y}`,
      `width=${glyph.image.width}`,
      `height=${glyph.image.height}`,
      "xoffset=0",
      `yoffset=${glyph.top - minTop}`,
      `xadvance=${glyph.image.width}`,
      "page=0",
      "chnl=15",
    ].join(" "));
  }
  return { atlas, fnt: `${lines.join("\n")}\n`, fontSize: lineHeight, lineHeight, glyphCount: glyphs.length };
}
