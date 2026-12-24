import { useEffect, useRef } from "react";

/**
 * 官网背景：鼠标划过的地方浮出 0 和 1，跟着从鼠标往外扩散的波纹轻轻起伏，停下后慢慢淡掉。
 * 字符排在点阵的空隙里，不和点重叠。触屏不出现；系统开了“减少动态效果”时不画。
 * 鼠标不动时不占用动画帧。
 */
export function BinaryField({ spacing = 22 }: { spacing?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const RADIUS = 96; // 每次移动点亮的半径
    const FADE = 0.45; // 淡出的时间常数（秒）
    let width = 0;
    let height = 0;
    let cols = 0;
    let rows = 0;
    let energy = new Float32Array(0);
    let glyph = new Uint8Array(0);
    let frame = 0;
    let running = false;
    let last = 0;
    let color = "217, 119, 87";
    let peak = 0.5;
    let font = "12px monospace";
    const pointer = { x: -9999, y: -9999, has: false };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      cols = Math.ceil(width / spacing) + 1;
      rows = Math.ceil(height / spacing) + 1;
      energy = new Float32Array(cols * rows);
      glyph = Uint8Array.from({ length: cols * rows }, () => (Math.random() < 0.5 ? 0 : 1));
    };

    // 颜色跟主题走（styles.css 的 --dot-accent-rgb / --dot-alpha）
    const readTheme = () => {
      const style = getComputedStyle(canvas);
      color = style.getPropertyValue("--dot-accent-rgb").trim() || color;
      // 只做背景点缀，浅色最多 0.32、深色最多 0.36
      peak = Math.min(0.36, (Number(style.getPropertyValue("--dot-alpha")) || 0.5) * 0.64);
      font = `500 11px ${style.getPropertyValue("--mono").trim() || "monospace"}`;
    };

    // 在 (x, y) 附近点亮
    const deposit = (x: number, y: number) => {
      const c0 = Math.max(0, Math.floor((x - RADIUS) / spacing));
      const c1 = Math.min(cols - 1, Math.ceil((x + RADIUS) / spacing));
      const r0 = Math.max(0, Math.floor((y - RADIUS) / spacing));
      const r1 = Math.min(rows - 1, Math.ceil((y + RADIUS) / spacing));
      for (let r = r0; r <= r1; r += 1) {
        for (let c = c0; c <= c1; c += 1) {
          const dx = c * spacing - x;
          const dy = r * spacing - y;
          const d = Math.sqrt(dx * dx + dy * dy) / RADIUS;
          if (d >= 1) continue;
          const value = (1 - d) ** 1.6;
          const index = r * cols + c;
          if (value > energy[index]!) energy[index] = value;
        }
      }
    };

    const draw = (time: number) => {
      const dt = last ? Math.min(0.05, (time - last) / 1000) : 1 / 60;
      last = time;
      const seconds = time / 1000;
      const decay = Math.exp(-dt / FADE);
      context.clearRect(0, 0, width, height);
      context.font = font;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = `rgb(${color})`;
      let alive = false;
      for (let index = 0; index < energy.length; index += 1) {
        let value = energy[index]!;
        if (value < 0.015) {
          if (value) energy[index] = 0;
          continue;
        }
        alive = true;
        value *= decay;
        energy[index] = value;
        const c = index % cols;
        const r = (index - c) / cols;
        const x = c * spacing;
        const y = r * spacing;
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        // 从鼠标往外一圈圈扩散：亮度和上下位置都跟着波走
        const wave = Math.sin(Math.sqrt(dx * dx + dy * dy) * 0.075 - seconds * 5.5);
        const lift = (Math.sin(c * 0.55 + seconds * 3.1) * 1.6 + wave * 2.4) * value;
        if (Math.random() < value * 0.03) glyph[index] = glyph[index] ? 0 : 1;
        context.globalAlpha = Math.min(1, value * (0.68 + 0.32 * wave)) * peak;
        context.fillText(glyph[index] ? "1" : "0", x, y + lift);
      }
      context.globalAlpha = 1;
      if (alive) {
        frame = requestAnimationFrame(draw);
      } else {
        running = false;
        last = 0;
        context.clearRect(0, 0, width, height);
      }
    };

    const start = () => {
      if (running) return;
      running = true;
      readTheme();
      frame = requestAnimationFrame(draw);
    };

    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      // 移动得快时沿路径补点，免得断成一个个圈
      if (pointer.has) {
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        const steps = Math.min(24, Math.floor(Math.sqrt(dx * dx + dy * dy) / (spacing * 1.5)));
        for (let step = 1; step <= steps; step += 1) deposit(pointer.x + (dx * step) / (steps + 1), pointer.y + (dy * step) / (steps + 1));
      }
      pointer.x = x;
      pointer.y = y;
      pointer.has = true;
      deposit(x, y);
      start();
    };
    const leave = () => {
      pointer.has = false;
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, [spacing]);

  return <canvas ref={ref} className="binary-field" aria-hidden="true" />;
}
