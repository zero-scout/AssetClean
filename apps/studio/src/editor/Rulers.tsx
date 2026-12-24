import { useEffect, useRef, type RefObject } from "react";
import type { Rect } from "../model";

const SIZE = 24;
const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];

/**
 * 画布标尺（上、左）：刻度跟着缩放和滚动走，原点是画板左上角；选中的节点在标尺上高亮。
 * 颜色读 styles.css 的主题变量，切主题时重画。
 */
export function Rulers({ viewportRef, frameRef, zoom, selection }: {
  viewportRef: RefObject<HTMLDivElement | null>;
  frameRef: RefObject<HTMLDivElement | null>;
  zoom: number;
  selection?: Rect;
}) {
  const topRef = useRef<HTMLCanvasElement>(null);
  const leftRef = useRef<HTMLCanvasElement>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const frame = frameRef.current;
      if (!frame) return;
      const box = frame.getBoundingClientRect();
      const style = getComputedStyle(document.documentElement);
      const theme = {
        bg: style.getPropertyValue("--canvas").trim() || style.getPropertyValue("--bg-2").trim(),
        line: style.getPropertyValue("--line-2").trim(),
        text: style.getPropertyValue("--text-3").trim(),
        band: style.getPropertyValue("--accent-soft").trim(),
        accent: style.getPropertyValue("--accent-strong").trim(),
        font: `${style.getPropertyValue("--text-xs").trim()} ${style.getPropertyValue("--mono")}`,
      };
      if (topRef.current) drawRuler(topRef.current, "x", box.left, zoom, selectionRef.current, theme);
      if (leftRef.current) drawRuler(leftRef.current, "y", box.top, zoom, selectionRef.current, theme);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    schedule();
    viewport.addEventListener("scroll", schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(viewport);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      cancelAnimationFrame(raf);
      viewport.removeEventListener("scroll", schedule);
      resize.disconnect();
      theme.disconnect();
    };
  }, [viewportRef, frameRef, zoom, selection?.x, selection?.y, selection?.width, selection?.height]);

  return (
    <>
      <div className="ruler-corner" aria-hidden="true" />
      <canvas ref={topRef} className="ruler ruler-top" aria-hidden="true" />
      <canvas ref={leftRef} className="ruler ruler-left" aria-hidden="true" />
    </>
  );
}

function drawRuler(
  canvas: HTMLCanvasElement,
  axis: "x" | "y",
  originScreen: number,
  zoom: number,
  selection: Rect | undefined,
  theme: { bg: string; line: string; text: string; band: string; accent: string; font: string },
) {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  const length = axis === "x" ? rect.width : rect.height;
  const origin = originScreen - (axis === "x" ? rect.left : rect.top);
  g.fillStyle = theme.bg;
  g.fillRect(0, 0, rect.width, rect.height);

  // 选中节点的范围
  if (selection) {
    const start = origin + (axis === "x" ? selection.x : selection.y) * zoom;
    const size = (axis === "x" ? selection.width : selection.height) * zoom;
    g.fillStyle = theme.band;
    if (axis === "x") g.fillRect(start, 0, size, SIZE);
    else g.fillRect(0, start, SIZE, size);
  }

  g.font = theme.font;
  const left = Math.floor(-origin / zoom);
  const right = Math.ceil((length - origin) / zoom);
  const spacing = Math.max(56, g.measureText(String(left)).width + 12, g.measureText(String(right)).width + 12);
  const step = STEPS.find((value) => value * zoom >= spacing) ?? STEPS[STEPS.length - 1]!;
  const minor = step / (step % 5 === 0 ? 5 : 2);
  const first = Math.floor(-origin / zoom / minor) * minor;
  g.strokeStyle = theme.line;
  g.fillStyle = theme.text;
  g.lineWidth = 1;
  g.beginPath();
  for (let value = first; origin + value * zoom <= length; value += minor) {
    const pos = Math.round(origin + value * zoom) + 0.5;
    if (pos < 0) continue;
    const major = Math.abs(value / step - Math.round(value / step)) < 1e-6;
    const tick = major ? SIZE * 0.55 : SIZE * 0.25;
    if (axis === "x") {
      g.moveTo(pos, SIZE);
      g.lineTo(pos, SIZE - tick);
    } else {
      g.moveTo(SIZE, pos);
      g.lineTo(SIZE - tick, pos);
    }
    if (major) {
      const label = String(Math.round(value));
      if (axis === "x") {
        g.fillText(label, pos + 3, 10);
      } else {
        g.save();
        g.translate(10, pos - 3);
        g.rotate(-Math.PI / 2);
        g.fillText(label, 0, 0);
        g.restore();
      }
    }
  }
  g.stroke();
  // 贴着画布的那条边
  g.beginPath();
  if (axis === "x") {
    g.moveTo(0, SIZE - 0.5);
    g.lineTo(rect.width, SIZE - 0.5);
  } else {
    g.moveTo(SIZE - 0.5, 0);
    g.lineTo(SIZE - 0.5, rect.height);
  }
  g.stroke();

  // 选中节点两端的数值
  if (selection) {
    g.fillStyle = theme.accent;
    const a = axis === "x" ? selection.x : selection.y;
    const b = a + (axis === "x" ? selection.width : selection.height);
    let end = -Infinity;
    for (const value of [a, b]) {
      const pos = origin + value * zoom;
      const label = String(Math.round(value * 100) / 100);
      const width = g.measureText(label).width;
      const start = axis === "x" ? pos + 3 : pos - 3 - width;
      if (start < end + 8 || start + width < 0 || start > length) continue;
      end = start + width;
      if (axis === "x") g.fillText(label, pos + 3, 20);
      else {
        g.save();
        g.translate(20, pos - 3);
        g.rotate(-Math.PI / 2);
        g.fillText(label, 0, 0);
        g.restore();
      }
    }
  }
}
