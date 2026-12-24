import type { Rect, UiTextStyle } from "../../model";

/* 翻译预览用：估算译文在节点里排版后的宽度，超出节点宽度就按比例缩小字号（最小 60%）。只影响画布上的预览。 */

let measure: CanvasRenderingContext2D | null | undefined;
let family: string | undefined;

/** 预览用的字号；不需要缩小（或量不出来）返回 undefined，表示用原字号。 */
export function fitFontSize(text: string, style: Pick<UiTextStyle, "fontSize" | "bold" | "italic">, frame: Rect): number | undefined {
  const size = style.fontSize;
  if (!(size > 0) || frame.width <= 0) return undefined;
  if (measure === undefined) measure = document.createElement("canvas").getContext("2d");
  if (!measure) return undefined;
  family ??= getComputedStyle(document.body).fontFamily || "sans-serif";
  measure.font = `${style.italic ? "italic " : ""}${style.bold ? 700 : 400} ${size}px ${family}`;
  let width = 0;
  for (const line of text.split(/\r?\n/)) width = Math.max(width, measure.measureText(line).width);
  if (width <= frame.width) return undefined;
  return size * Math.max(0.6, frame.width / width);
}
