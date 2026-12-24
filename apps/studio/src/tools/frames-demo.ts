import { canvasToBlob, type Pixels } from "./image";

/**
 * 序列帧工坊内置零网络本地示例素材：
 * 程序化绘制 8 帧「弹跳奥术史莱姆」4×2 雪碧图（512×256，单帧 128×128，透明底）。
 * - 100% 离线确定性计算（无随机数、无外链、无网络请求、严格兼容 CSP=1）；
 * - 浏览器端优先使用 Canvas 2D 矢量抗锯齿绘制，Node 单元测试环境自动回退到纯像素光栅化。
 */

export interface FramesDemoSpec {
  id: string;
  stem: string;
  label: string;
  desc: string;
  cols: number;
  rows: number;
  frameWidth: number;
  frameHeight: number;
  frameCount: number;
  fps: number;
}

export const FRAMES_DEMO_SPEC: FramesDemoSpec = {
  id: "demo_slime_jump",
  stem: "demo_slime_jump",
  label: "奥术史莱姆弹跳（8 帧示例）",
  desc: "4×2 规则雪碧图 · 128×128 透明底 · 含蓄力/起跳/滞空/落地完整循环",
  cols: 4,
  rows: 2,
  frameWidth: 128,
  frameHeight: 128,
  frameCount: 8,
  fps: 12,
};

export interface SlimeFramePose {
  frameIndex: number;
  phase: number;
  /** 离地高度（像素，0 为着地） */
  jumpY: number;
  /** 横向挤压/拉伸系数 */
  scaleX: number;
  /** 纵向挤压/拉伸系数 */
  scaleY: number;
  /** 眼睛睁开度（落地挤压时眯眼，滞空时睁大） */
  eyeOpen: number;
  /** 地面投影缩放因子 */
  shadowScale: number;
  /** 环绕奥术星芒相位角（弧度） */
  sparkleAngle: number;
  /** 魔力光晕强度 */
  auraAlpha: number;
  /** 头顶结晶菱形悬浮偏移 */
  crestLift: number;
}

const POSE_KEYFRAMES: ReadonlyArray<Omit<SlimeFramePose, "frameIndex" | "phase" | "sparkleAngle">> = [
  { jumpY: 0, scaleX: 1.02, scaleY: 0.98, eyeOpen: 1.0, shadowScale: 1.0, auraAlpha: 0.24, crestLift: 0 },
  { jumpY: 0, scaleX: 1.24, scaleY: 0.74, eyeOpen: 0.42, shadowScale: 1.16, auraAlpha: 0.34, crestLift: -2 },
  { jumpY: 14, scaleX: 0.8, scaleY: 1.24, eyeOpen: 1.12, shadowScale: 0.76, auraAlpha: 0.44, crestLift: 3 },
  { jumpY: 27, scaleX: 0.88, scaleY: 1.12, eyeOpen: 1.15, shadowScale: 0.58, auraAlpha: 0.5, crestLift: 5 },
  { jumpY: 32, scaleX: 1.04, scaleY: 0.96, eyeOpen: 1.1, shadowScale: 0.52, auraAlpha: 0.54, crestLift: 6 },
  { jumpY: 18, scaleX: 0.84, scaleY: 1.18, eyeOpen: 1.04, shadowScale: 0.72, auraAlpha: 0.42, crestLift: 2 },
  { jumpY: 0, scaleX: 1.28, scaleY: 0.7, eyeOpen: 0.34, shadowScale: 1.2, auraAlpha: 0.36, crestLift: -3 },
  { jumpY: 2, scaleX: 0.94, scaleY: 1.07, eyeOpen: 0.92, shadowScale: 0.94, auraAlpha: 0.28, crestLift: 1 },
];

/** 纯函数：计算第 frameIndex 帧的确定性弹跳姿态参数。 */
export function computeSlimeFramePose(frameIndex: number, frameCount = FRAMES_DEMO_SPEC.frameCount): SlimeFramePose {
  const safeTotal = Math.max(1, Math.floor(frameCount));
  const idx = ((Math.floor(frameIndex) % safeTotal) + safeTotal) % safeTotal;
  const phase = idx / safeTotal;
  const key = POSE_KEYFRAMES[idx % POSE_KEYFRAMES.length]!;
  return {
    frameIndex: idx,
    phase,
    ...key,
    sparkleAngle: phase * Math.PI * 2,
  };
}

/** 使用 Canvas 2D 在指定区域绘制单帧奥术史莱姆（128×128 坐标系缩放适配）。 */
export function renderDemoFrameToCanvas(
  ctx: CanvasRenderingContext2D,
  frameIndex: number,
  offsetX = 0,
  offsetY = 0,
  size = FRAMES_DEMO_SPEC.frameWidth,
): void {
  const pose = computeSlimeFramePose(frameIndex, FRAMES_DEMO_SPEC.frameCount);
  const unit = size / 128;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(unit, unit);

  const cx = 64;
  const groundY = 109;
  const baseY = 107 - pose.jumpY;

  // 1) 地面柔和投影（始终锚定在 groundY，便于脚底对齐并体现腾空感）
  ctx.save();
  ctx.fillStyle = `rgba(30, 27, 75, ${(0.24 * pose.shadowScale).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, groundY, 27 * pose.shadowScale, 6.2 * Math.min(1.08, pose.shadowScale), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 2) 奥术柔光背景光晕
  const auraCenterY = baseY - 24 * pose.scaleY;
  const auraGrad = ctx.createRadialGradient(cx, auraCenterY, 6, cx, auraCenterY, 44);
  auraGrad.addColorStop(0, `rgba(56, 189, 248, ${(pose.auraAlpha * 0.72).toFixed(3)})`);
  auraGrad.addColorStop(0.6, `rgba(99, 102, 241, ${(pose.auraAlpha * 0.28).toFixed(3)})`);
  auraGrad.addColorStop(1, "rgba(56, 189, 248, 0)");
  ctx.fillStyle = auraGrad;
  ctx.beginPath();
  ctx.arc(cx, auraCenterY, 44, 0, Math.PI * 2);
  ctx.fill();

  // 3) 环绕金色奥术星芒（3 颗按相位稳定公转）
  for (let i = 0; i < 3; i += 1) {
    const a = pose.sparkleAngle + (i * Math.PI * 2) / 3;
    const sx = cx + Math.cos(a) * 42;
    const sy = auraCenterY + Math.sin(a) * 20;
    const r = i === 0 ? 5.6 : 4.2;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = i === 1 ? "#fef08a" : "#fbbf24";
    ctx.strokeStyle = "#92400e";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let p = 0; p < 8; p += 1) {
      const pr = p % 2 === 0 ? r : r * 0.38;
      const pa = (p * Math.PI) / 4;
      const px = Math.cos(pa) * pr;
      const py = Math.sin(pa) * pr;
      if (p === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 4) 史莱姆果冻主体（围绕脚底中心做挤压/拉伸）
  ctx.save();
  ctx.translate(cx, baseY);
  ctx.scale(pose.scaleX, pose.scaleY);

  const traceSlimeBody = () => {
    ctx.beginPath();
    ctx.moveTo(-31, -4);
    ctx.bezierCurveTo(-34, -28, -22, -52, 0, -52);
    ctx.bezierCurveTo(22, -52, 34, -28, 31, -4);
    ctx.bezierCurveTo(29, 3, 16, 4, 0, 4);
    ctx.bezierCurveTo(-16, 4, -29, 3, -31, -4);
    ctx.closePath();
  };

  // 主体果冻渐变
  const bodyGrad = ctx.createRadialGradient(-10, -37, 4, 2, -22, 42);
  bodyGrad.addColorStop(0, "#cffafe");
  bodyGrad.addColorStop(0.35, "#38bdf8");
  bodyGrad.addColorStop(0.75, "#0284c7");
  bodyGrad.addColorStop(1, "#1e3a8a");

  traceSlimeBody();
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // 底部反光弯月
  ctx.save();
  traceSlimeBody();
  ctx.clip();
  ctx.fillStyle = "rgba(186, 230, 253, 0.36)";
  ctx.beginPath();
  ctx.ellipse(0, -1, 24, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  // 左上果冻高光胶囊与小点
  ctx.fillStyle = "rgba(255, 255, 255, 0.84)";
  ctx.beginPath();
  ctx.ellipse(-13, -36, 7.5, 4.2, -0.48, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-20, -27, 2.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 深靛蓝清晰外轮廓（深浅底板与棋盘格皆高对比度）
  traceSlimeBody();
  ctx.lineWidth = 3.2;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#1e1b4b";
  ctx.stroke();

  // 5) 表情：腮红 + 眼睛 + 微笑
  ctx.fillStyle = "rgba(251, 113, 133, 0.56)";
  ctx.beginPath();
  ctx.ellipse(-16, -18, 4.6, 2.6, 0, 0, Math.PI * 2);
  ctx.ellipse(16, -18, 4.6, 2.6, 0, 0, Math.PI * 2);
  ctx.fill();

  if (pose.eyeOpen < 0.55) {
    // 蓄力 / 落地眯眼弧线
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 2.8;
    ctx.lineCap = "round";
    for (const ex of [-10, 10]) {
      ctx.beginPath();
      ctx.arc(ex, -23, 4.2, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
    }
  } else {
    const ry = 5.4 * pose.eyeOpen;
    for (const ex of [-10, 10]) {
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.ellipse(ex, -24, 3.8, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(ex - 1.2, -24 - ry * 0.35, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 小微笑
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(0, -18.5, 4.2, Math.PI * 0.16, Math.PI * 0.84);
  ctx.stroke();

  // 6) 额头浮空金色菱晶徽章
  const gemY = -56 - pose.crestLift;
  ctx.fillStyle = "#fbbf24";
  ctx.strokeStyle = "#78350f";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(0, gemY - 7);
  ctx.lineTo(5.5, gemY);
  ctx.lineTo(0, gemY + 7);
  ctx.lineTo(-5.5, gemY);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fffbeb";
  ctx.beginPath();
  ctx.moveTo(0, gemY - 3.6);
  ctx.lineTo(2.4, gemY);
  ctx.lineTo(0, gemY + 3.6);
  ctx.lineTo(-2.4, gemY);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
  ctx.restore();
}

function blendPixel(data: Uint8ClampedArray, width: number, height: number, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= width || y >= height || a <= 0) return;
  const idx = (y * width + x) * 4;
  const sa = Math.min(1, Math.max(0, a));
  const da = (data[idx + 3] ?? 0) / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  data[idx] = Math.round((r * sa + (data[idx] ?? 0) * da * (1 - sa)) / outA);
  data[idx + 1] = Math.round((g * sa + (data[idx + 1] ?? 0) * da * (1 - sa)) / outA);
  data[idx + 2] = Math.round((b * sa + (data[idx + 2] ?? 0) * da * (1 - sa)) / outA);
  data[idx + 3] = Math.round(outA * 255);
}

/**
 * 纯像素光栅化单帧示例（零 DOM 依赖，Node 单元测试与无 Canvas 环境通用，与 Canvas 2D 版共享同一套姿态表）。
 */
export function synthesizeDemoFramePixelsPure(
  frameIndex: number,
  size = FRAMES_DEMO_SPEC.frameWidth,
): Pixels {
  const w = Math.max(16, Math.floor(size));
  const h = w;
  const data = new Uint8ClampedArray(w * h * 4);
  const pose = computeSlimeFramePose(frameIndex, FRAMES_DEMO_SPEC.frameCount);
  const scale = w / 128;

  const cx = 64;
  const groundY = 109;
  const baseY = 107 - pose.jumpY;

  for (let py = 0; py < h; py += 1) {
    const y = py / scale;
    for (let px = 0; px < w; px += 1) {
      const x = px / scale;

      // 地面投影
      const sdx = (x - cx) / (27 * pose.shadowScale);
      const sdy = (y - groundY) / (6.2 * Math.min(1.08, pose.shadowScale));
      const sd2 = sdx * sdx + sdy * sdy;
      if (sd2 <= 1) {
        blendPixel(data, w, h, px, py, 30, 27, 75, 0.24 * pose.shadowScale * (1 - sd2 * 0.45));
      }

      // 主体局部坐标（含挤压/拉伸）
      const lx = (x - cx) / pose.scaleX;
      const ly = (y - baseY) / pose.scaleY;

      // 史莱姆穹顶隐式轮廓（上半圆穹顶 + 微平底）
      const bodyCx = lx / 30;
      const bodyCy = (ly + 24) / 27;
      const domeDist = Math.sqrt(bodyCx * bodyCx + bodyCy * bodyCy);
      if (ly <= 4 && domeDist <= 1.09) {
        if (domeDist >= 0.96 || ly > 2.2) {
          blendPixel(data, w, h, px, py, 30, 27, 75, 1);
        } else {
          // 径向渐变色彩
          const gx = (lx + 10) / 36;
          const gy = (ly + 37) / 36;
          const t = Math.min(1, Math.sqrt(gx * gx + gy * gy));
          const r = Math.round(207 * (1 - t) + 18 * t);
          const g = Math.round(250 * (1 - t) + 112 * t);
          const b = Math.round(254 * (1 - t) + 214 * t);
          blendPixel(data, w, h, px, py, r, g, b, 1);

          // 左上高光
          const hx = (lx + 13) / 7.5;
          const hy = (ly + 36) / 4.2;
          if (hx * hx + hy * hy <= 1) {
            blendPixel(data, w, h, px, py, 255, 255, 255, 0.82);
          }
        }

        // 双眼
        const eyeRy = Math.max(2.2, 5.2 * pose.eyeOpen);
        for (const ex of [-10, 10]) {
          const edx = (lx - ex) / 3.8;
          const edy = (ly + 24) / eyeRy;
          if (edx * edx + edy * edy <= 1) {
            blendPixel(data, w, h, px, py, 15, 23, 42, 1);
          }
        }
      }

      // 额头菱晶徽章
      const gemY = -56 - pose.crestLift;
      const gemDist = Math.abs(lx) / 5.5 + Math.abs(ly - gemY) / 7;
      if (gemDist <= 1.15) {
        if (gemDist > 0.82) blendPixel(data, w, h, px, py, 120, 53, 15, 1);
        else blendPixel(data, w, h, px, py, 251, 191, 36, 1);
      }
    }
  }

  // 3 颗环绕金色奥术星芒
  const auraCenterY = baseY - 24 * pose.scaleY;
  for (let i = 0; i < 3; i += 1) {
    const a = pose.sparkleAngle + (i * Math.PI * 2) / 3;
    const sx = (cx + Math.cos(a) * 42) * scale;
    const sy = (auraCenterY + Math.sin(a) * 20) * scale;
    const rad = Math.max(2, Math.round((i === 0 ? 4.5 : 3.5) * scale));
    for (let dy = -rad; dy <= rad; dy += 1) {
      for (let dx = -rad; dx <= rad; dx += 1) {
        if (Math.abs(dx) + Math.abs(dy) <= rad) {
          blendPixel(data, w, h, Math.round(sx + dx), Math.round(sy + dy), 251, 191, 36, 1);
        }
      }
    }
  }

  return { width: w, height: h, data };
}

function canUseDomCanvas(): boolean {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return false;
  try {
    const testCanvas = document.createElement("canvas");
    return Boolean(testCanvas && typeof testCanvas.getContext === "function" && testCanvas.getContext("2d"));
  } catch {
    return false;
  }
}

/** 合成完整的 4×2 雪碧图 Pixels（浏览器走 Canvas 2D，无 DOM 环境自动走纯像素光栅化）。 */
export function synthesizeDemoSpriteSheetPixels(spec: FramesDemoSpec = FRAMES_DEMO_SPEC): Pixels {
  const sheetW = spec.cols * spec.frameWidth;
  const sheetH = spec.rows * spec.frameHeight;

  if (canUseDomCanvas()) {
    const canvas = document.createElement("canvas");
    canvas.width = sheetW;
    canvas.height = sheetH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.clearRect(0, 0, sheetW, sheetH);
    for (let idx = 0; idx < spec.frameCount; idx += 1) {
      const col = idx % spec.cols;
      const row = Math.floor(idx / spec.cols);
      renderDemoFrameToCanvas(ctx, idx, col * spec.frameWidth, row * spec.frameHeight, spec.frameWidth);
    }
    const img = ctx.getImageData(0, 0, sheetW, sheetH);
    return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
  }

  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let idx = 0; idx < spec.frameCount; idx += 1) {
    const col = idx % spec.cols;
    const row = Math.floor(idx / spec.cols);
    const frame = synthesizeDemoFramePixelsPure(idx, spec.frameWidth);
    const ox = col * spec.frameWidth;
    const oy = row * spec.frameHeight;
    for (let y = 0; y < frame.height; y += 1) {
      const srcStart = y * frame.width * 4;
      const dstStart = ((oy + y) * sheetW + ox) * 4;
      out.set(frame.data.subarray(srcStart, srcStart + frame.width * 4), dstStart);
    }
  }
  return { width: sheetW, height: sheetH, data: out };
}

/** 直接合成 8 张 128×128 序列帧 Pixels。 */
export function synthesizeDemoFramesPixels(spec: FramesDemoSpec = FRAMES_DEMO_SPEC): Pixels[] {
  if (canUseDomCanvas()) {
    const canvas = document.createElement("canvas");
    canvas.width = spec.frameWidth;
    canvas.height = spec.frameHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const frames: Pixels[] = [];
    for (let idx = 0; idx < spec.frameCount; idx += 1) {
      ctx.clearRect(0, 0, spec.frameWidth, spec.frameHeight);
      renderDemoFrameToCanvas(ctx, idx, 0, 0, spec.frameWidth);
      const img = ctx.getImageData(0, 0, spec.frameWidth, spec.frameHeight);
      frames.push({ width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) });
    }
    return frames;
  }

  return Array.from({ length: spec.frameCount }, (_, idx) => synthesizeDemoFramePixelsPure(idx, spec.frameWidth));
}

export interface DemoSpriteSample {
  spec: FramesDemoSpec;
  sheetPixels: Pixels;
  frames: Pixels[];
  sheetBlob: Blob | null;
  sheetFile: File | null;
}

/**
 * 浏览器一键载入完整示例包：
 * 同步渲染 4×2 Canvas 2D 雪碧图 + 8 张 128×128 透明序列帧，并编码为本地 PNG File 供网格预览与二次重切。
 */
export async function createDemoSpriteSample(spec: FramesDemoSpec = FRAMES_DEMO_SPEC): Promise<DemoSpriteSample> {
  const sheetW = spec.cols * spec.frameWidth;
  const sheetH = spec.rows * spec.frameHeight;

  if (canUseDomCanvas()) {
    const canvas = document.createElement("canvas");
    canvas.width = sheetW;
    canvas.height = sheetH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.clearRect(0, 0, sheetW, sheetH);

    const frames: Pixels[] = [];
    for (let idx = 0; idx < spec.frameCount; idx += 1) {
      const col = idx % spec.cols;
      const row = Math.floor(idx / spec.cols);
      const ox = col * spec.frameWidth;
      const oy = row * spec.frameHeight;
      renderDemoFrameToCanvas(ctx, idx, ox, oy, spec.frameWidth);
      const cellImg = ctx.getImageData(ox, oy, spec.frameWidth, spec.frameHeight);
      frames.push({
        width: cellImg.width,
        height: cellImg.height,
        data: new Uint8ClampedArray(cellImg.data),
      });
    }

    const sheetImg = ctx.getImageData(0, 0, sheetW, sheetH);
    const sheetPixels: Pixels = {
      width: sheetImg.width,
      height: sheetImg.height,
      data: new Uint8ClampedArray(sheetImg.data),
    };
    const sheetBlob = await canvasToBlob(canvas, "image/png");
    const sheetFile =
      typeof File !== "undefined"
        ? new File([sheetBlob], `${spec.stem}.png`, { type: "image/png" })
        : null;

    return { spec, sheetPixels, frames, sheetBlob, sheetFile };
  }

  return {
    spec,
    sheetPixels: synthesizeDemoSpriteSheetPixels(spec),
    frames: synthesizeDemoFramesPixels(spec),
    sheetBlob: null,
    sheetFile: null,
  };
}
