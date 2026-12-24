import type { UiNode } from "../model";

export function drawText(ctx: CanvasRenderingContext2D, node: UiNode) {
  const style = node.textStyle;
  const size = style?.fontSize ?? 24;
  const { x, y, width, height } = node.frame;
  const align = style?.horizontalAlign ?? (node.kind === "button" ? "center" : "left");
  ctx.font = `${style?.italic ? "italic " : ""}${style?.bold ? "700 " : "400 "}${size}px "PingFang SC", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  const tx = align === "center" ? x + width / 2 : align === "right" ? x + width : x;
  const lines = node.text!.split("\n");
  const lineHeight = style?.lineHeight ?? size * 1.15;
  const vertical = style?.verticalAlign ?? "center";
  const total = lineHeight * lines.length;
  let ty = (vertical === "top" ? y : vertical === "bottom" ? y + height - total : y + (height - total) / 2) + lineHeight / 2;
  for (const line of lines) {
    if (style?.outline && style.outline.width > 0) {
      ctx.strokeStyle = style.outline.color;
      ctx.lineWidth = style.outline.width * 2;
      ctx.lineJoin = "round";
      ctx.strokeText(line, tx, ty);
    }
    ctx.fillStyle = style?.color ?? (node.kind === "button" ? "#ffffff" : "#111111");
    ctx.fillText(line, tx, ty);
    ty += lineHeight;
  }
}
