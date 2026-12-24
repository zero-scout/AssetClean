import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

/**
 * 画布上的位图字体预览：按 .fnt（BMFont 文本格式）里每个字的位置从字形图集上切图，
 * 排法和 Cocos 的 Label 一样（行高取 lineHeight，按 xadvance 往后排）。读不到字体时显示 fallback。
 */

type Glyph = { x: number; y: number; width: number; height: number; xoffset: number; yoffset: number; xadvance: number };
export type BitmapFont = { lineHeight: number; glyphs: Map<number, Glyph> };

export function parseFnt(text: string): BitmapFont {
  const glyphs = new Map<number, Glyph>();
  let lineHeight = 0;
  for (const line of text.split(/\r?\n/)) {
    const tag = line.trim().split(/\s+/, 1)[0];
    if (tag !== "common" && tag !== "char") continue;
    const values = new Map([...line.matchAll(/(\w+)=("[^"]*"|\S+)/g)].map((match) => [match[1]!, match[2]!]));
    const num = (key: string) => Number(values.get(key) ?? 0) || 0;
    if (tag === "common") lineHeight = num("lineHeight");
    else glyphs.set(num("id"), { x: num("x"), y: num("y"), width: num("width"), height: num("height"), xoffset: num("xoffset"), yoffset: num("yoffset"), xadvance: num("xadvance") });
  }
  return { lineHeight, glyphs };
}

const cache = new WeakMap<Blob, Promise<BitmapFont>>();

function useBitmapFont(blob: Blob | undefined) {
  const [font, setFont] = useState<BitmapFont>();
  useEffect(() => {
    setFont(undefined);
    if (!blob) return;
    let alive = true;
    let pending = cache.get(blob);
    if (!pending) {
      pending = blob.text().then(parseFnt);
      cache.set(blob, pending);
    }
    pending.then((value) => { if (alive) setFont(value); }, () => undefined);
    return () => { alive = false; };
  }, [blob]);
  return font;
}

export function BitmapText({ text, fontBlob, textureUrl, width, height, align = "left", verticalAlign = "center", fallback }: {
  text: string;
  fontBlob?: Blob;
  textureUrl?: string;
  width: number;
  height: number;
  align?: "left" | "center" | "right";
  verticalAlign?: "top" | "center" | "bottom";
  fallback: ReactNode;
}) {
  const font = useBitmapFont(fontBlob);
  if (!font || !textureUrl || font.glyphs.size === 0) return <>{fallback}</>;
  const lines = text.split("\n");
  const lineHeight = font.lineHeight || height;
  const total = lines.length * lineHeight;
  const top = verticalAlign === "top" ? 0 : verticalAlign === "bottom" ? height - total : (height - total) / 2;
  return (
    <div className="node-bmfont" role="img" aria-label={text}>
      {lines.flatMap((line, row) => {
        const glyphs = Array.from(line).map((char) => font.glyphs.get(char.codePointAt(0) ?? 0));
        const lineWidth = glyphs.reduce((sum, glyph) => sum + (glyph?.xadvance ?? 0), 0);
        let pen = align === "center" ? (width - lineWidth) / 2 : align === "right" ? width - lineWidth : 0;
        return glyphs.map((glyph, index) => {
          const x = pen;
          pen += glyph?.xadvance ?? 0;
          if (!glyph || glyph.width === 0 || glyph.height === 0) return null;
          const style: CSSProperties = {
            left: x + glyph.xoffset,
            top: top + row * lineHeight + glyph.yoffset,
            width: glyph.width,
            height: glyph.height,
            backgroundImage: `url(${textureUrl})`,
            backgroundPosition: `${-glyph.x}px ${-glyph.y}px`,
          };
          return <span key={`${row}-${index}`} style={style} />;
        });
      })}
    </div>
  );
}
