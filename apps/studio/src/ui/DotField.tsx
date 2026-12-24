import { useEffect, useRef } from "react";

/**
 * 点阵背景：缓慢流动的斜向光带 + 跟随鼠标的光斑（spot=false 时不跟鼠标）。铺满父元素（父元素需要定位）。
 * 系统开了“减少动态效果”时只画一帧静态点阵。
 */
export function DotField({ className, spacing = 22, intensity = 1, spot: followPointer = true }: { className?: string; spacing?: number; intensity?: number; spot?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let width = 0;
    let height = 0;
    let frame = 0;
    const pointer = { x: -9999, y: -9999, targetX: -9999, targetY: -9999 };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (reduce) draw(0);
    };

    // 颜色跟主题走：styles.css 里的 --dot-rgb / --dot-accent-rgb / --dot-alpha
    const palette = () => {
      const style = getComputedStyle(canvas);
      return {
        dot: style.getPropertyValue("--dot-rgb").trim() || "196, 203, 228",
        accent: style.getPropertyValue("--dot-accent-rgb").trim() || "142, 160, 255",
        alpha: Number(style.getPropertyValue("--dot-alpha")) || 1,
      };
    };

    // 按亮度分桶，每桶一条路径一次填充，几千个点也很轻
    const LEVELS = 14;
    function draw(time: number) {
      const colors = palette();
      context!.clearRect(0, 0, width, height);
      pointer.x += (pointer.targetX - pointer.x) * 0.14;
      pointer.y += (pointer.targetY - pointer.y) * 0.14;
      const seconds = time / 1000;
      const neutral: Path2D[] = Array.from({ length: LEVELS }, () => new Path2D());
      const accent: Path2D[] = Array.from({ length: LEVELS }, () => new Path2D());
      for (let y = spacing / 2; y < height; y += spacing) {
        for (let x = spacing / 2; x < width; x += spacing) {
          const wave = Math.sin((x * 0.55 + y) * 0.0065 - seconds * 0.55) * 0.5 + 0.5;
          const band = wave ** 7;
          const dx = x - pointer.x;
          const dy = y - pointer.y;
          const spot = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 240) ** 2;
          const alpha = Math.min(1, (0.05 + band * 0.2 + spot * 0.75) * intensity);
          const level = Math.min(LEVELS - 1, Math.floor(alpha * LEVELS));
          const radius = 0.65 + band * 0.45 + spot * 1.15;
          const path = (spot > 0.04 ? accent : neutral)[level]!;
          path.moveTo(x + radius, y);
          path.arc(x, y, radius, 0, Math.PI * 2);
        }
      }
      for (let level = 0; level < LEVELS; level += 1) {
        const alpha = ((level + 0.5) / LEVELS) * colors.alpha;
        context!.fillStyle = `rgba(${colors.dot}, ${alpha})`;
        context!.fill(neutral[level]!);
        context!.fillStyle = `rgba(${colors.accent}, ${Math.min(1, alpha * 1.25)})`;
        context!.fill(accent[level]!);
      }
      if (!reduce) frame = requestAnimationFrame(draw);
    }

    const move = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.targetX = event.clientX - rect.left;
      pointer.targetY = event.clientY - rect.top;
      if (pointer.x < -9000) {
        pointer.x = pointer.targetX;
        pointer.y = pointer.targetY;
      }
    };
    const leave = () => {
      pointer.targetX = -9999;
      pointer.targetY = -9999;
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    if (!reduce && followPointer) {
      window.addEventListener("pointermove", move);
      document.addEventListener("pointerleave", leave);
    }
    if (!reduce) frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, [spacing, intensity, followPointer]);

  return <canvas ref={ref} className={className ? `dot-field ${className}` : "dot-field"} aria-hidden="true" />;
}
