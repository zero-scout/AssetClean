import type { Pixels } from "../tools/image";
import { sliceSpriteSheet, type SpriteSheetCleanup } from "../tools/spritesheet";
import {
  ELEMENT_DEFS,
  VFX_SIZE,
  type ElementId,
  type ElementNodeState,
  type Rgb,
  type SkillBodyRecipe,
  type TraitId,
  type TraitNodeState,
} from "./types";

/**
 * 128×128 像素技能特效渲染引擎 + 增量特性/元素合成烘焙管线（纯 TypeScript，零 DOM 依赖）。
 *
 * 设计约束：
 * 1. 主体基础帧（bakeBodyFrames）按 SkillBodyRecipe 生成后即缓存，挂载/断开特性或元素时绝不重算主体帧。
 * 2. 增量烘焙（bakeCompositeFrames）基于只读副本在 TypedArray 上原位叠层，12 帧 × 128×128 通常耗时 3–18ms。
 */

const BAYER2 = [0, 2, 3, 1];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return [
    clampByte(a[0] + (b[0] - a[0]) * k),
    clampByte(a[1] + (b[1] - a[1]) * k),
    clampByte(a[2] + (b[2] - a[2]) * k),
  ];
}

/** 2×2 像素块绘制（支持加色混合与覆盖混合，形成硬朗像素风颗粒感）。 */
function plotPixel(
  data: Uint8ClampedArray,
  size: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number,
  additive = false,
) {
  const px = x | 0;
  const py = y | 0;
  if (px < 0 || py < 0 || px >= size || py >= size || a <= 0) return;
  const idx = (py * size + px) * 4;
  if (additive) {
    const f = a / 255;
    data[idx] = clampByte(data[idx]! + r * f);
    data[idx + 1] = clampByte(data[idx + 1]! + g * f);
    data[idx + 2] = clampByte(data[idx + 2]! + b * f);
    data[idx + 3] = clampByte(Math.max(data[idx + 3]!, a));
  } else {
    const srcA = a / 255;
    const dstA = data[idx + 3]! / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0.001) return;
    data[idx] = clampByte((r * srcA + data[idx]! * dstA * (1 - srcA)) / outA);
    data[idx + 1] = clampByte((g * srcA + data[idx + 1]! * dstA * (1 - srcA)) / outA);
    data[idx + 2] = clampByte((b * srcA + data[idx + 2]! * dstA * (1 - srcA)) / outA);
    data[idx + 3] = clampByte(outA * 255);
  }
}

function plotBlock(
  data: Uint8ClampedArray,
  size: number,
  gx: number,
  gy: number,
  step: number,
  r: number,
  g: number,
  b: number,
  a: number,
  additive = false,
) {
  const bx = Math.floor(gx / step) * step;
  const by = Math.floor(gy / step) * step;
  for (let dy = 0; dy < step; dy += 1) {
    for (let dx = 0; dx < step; dx += 1) {
      plotPixel(data, size, bx + dx, by + dy, r, g, b, a, additive);
    }
  }
}

/** 绘制像素斜切斩弧（新月几何场，带核心高亮 + 中调主色 + 边缘轮廓与 Bayer 点阵过渡）。 */
function drawSlashArc(
  data: Uint8ClampedArray,
  size: number,
  opts: {
    cx: number;
    cy: number;
    radius: number;
    angleStart: number;
    angleEnd: number;
    progress: number; // 0..1
    thickness: number;
    squashY: number;
    tilt: number;
    palette: SkillBodyRecipe["palette"];
  },
) {
  const p = opts.progress;
  if (p <= 0 || p >= 1) return;
  const alphaEnv = p < 0.16 ? 0.45 + (p / 0.16) * 0.55 : Math.pow(1 - (p - 0.16) / 0.84, 1.3);
  const headAngle = opts.angleStart + (opts.angleEnd - opts.angleStart) * Math.min(1, 0.18 + p * 1.2);
  const tailAngle = opts.angleStart + (opts.angleEnd - opts.angleStart) * Math.max(0, p * 1.32 - 0.68);
  const cosTilt = Math.cos(opts.tilt);
  const sinTilt = Math.sin(opts.tilt);
  const step = 2;

  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const dx0 = x - opts.cx;
      const dy0 = y - opts.cy;
      const rx = dx0 * cosTilt + dy0 * sinTilt;
      const ry = (-dx0 * sinTilt + dy0 * cosTilt) / Math.max(0.2, opts.squashY);
      const dist = Math.hypot(rx, ry);
      const ang = Math.atan2(ry, rx);

      // 规范角度至 [angleStart - PI, angleStart + 3*PI]
      let a = ang;
      while (a < opts.angleStart - Math.PI) a += Math.PI * 2;
      while (a > opts.angleStart + Math.PI * 2) a -= Math.PI * 2;

      const minA = Math.min(tailAngle, headAngle);
      const maxA = Math.max(tailAngle, headAngle);
      if (a < minA || a > maxA) continue;

      const span = Math.max(0.05, maxA - minA);
      const along = headAngle >= tailAngle ? (a - minA) / span : (maxA - a) / span; // 1 = 刀锋前沿
      const taper = Math.sin(along * Math.PI) * (0.45 + 0.55 * along);
      const localThick = opts.thickness * taper * (0.65 + 0.35 * alphaEnv);
      const radialErr = Math.abs(dist - opts.radius);
      if (radialErr > localThick) continue;

      const norm = 1 - radialErr / Math.max(1, localThick);
      const energy = norm * (0.45 + 0.55 * along) * alphaEnv;
      const bayer = BAYER2[(((y / step) & 1) << 1) | ((x / step) & 1)]! / 4;
      if (energy < 0.14 + bayer * 0.14) continue;

      let rgb: Rgb;
      if (energy > 0.72) rgb = opts.palette.core;
      else if (energy > 0.42) rgb = lerpRgb(opts.palette.mid, opts.palette.core, (energy - 0.42) / 0.3);
      else rgb = lerpRgb(opts.palette.edge, opts.palette.mid, energy / 0.42);

      plotBlock(data, size, x, y, step, rgb[0], rgb[1], rgb[2], clampByte(Math.min(1, energy * 1.45) * 255), true);
    }
  }
}

/** 绘制像素直线裂口 / 光束 / 突刺。 */
function drawPixelSegment(
  data: Uint8ClampedArray,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  rgb: Rgb,
  alpha: number,
  step = 2,
  additive = true,
) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const samples = Math.max(4, Math.ceil(dist / step));
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    const taper = Math.sin(t * Math.PI);
    const r = Math.max(1, width * (0.35 + 0.65 * taper));
    for (let oy = -r; oy <= r; oy += step) {
      for (let ox = -r; ox <= r; ox += step) {
        if (ox * ox + oy * oy <= r * r) {
          plotBlock(data, size, cx + ox, cy + oy, step, rgb[0], rgb[1], rgb[2], alpha, additive);
        }
      }
    }
  }
}

/** 绘制像素冲击圆环。 */
function drawPixelRing(
  data: Uint8ClampedArray,
  size: number,
  cx: number,
  cy: number,
  radius: number,
  thickness: number,
  squashY: number,
  rgb: Rgb,
  alpha: number,
  step = 2,
) {
  const rMax = radius + thickness;
  const rMin = Math.max(0, radius - thickness);
  const yStart = Math.max(0, Math.floor((cy - rMax * squashY) / step) * step);
  const yEnd = Math.min(size - 1, Math.ceil((cy + rMax * squashY) / step) * step);
  const xStart = Math.max(0, Math.floor((cx - rMax) / step) * step);
  const xEnd = Math.min(size - 1, Math.ceil((cx + rMax) / step) * step);
  for (let y = yStart; y <= yEnd; y += step) {
    for (let x = xStart; x <= xEnd; x += step) {
      const dx = x - cx;
      const dy = (y - cy) / Math.max(0.2, squashY);
      const d = Math.hypot(dx, dy);
      if (d >= rMin && d <= rMax) {
        const edge = 1 - Math.abs(d - radius) / Math.max(1, thickness);
        plotBlock(data, size, x, y, step, rgb[0], rgb[1], rgb[2], clampByte(alpha * edge), true);
      }
    }
  }
}

/** 绘制单帧主体物理几何场像素画面（128×128）。 */
function renderArchetypeFrame(recipe: SkillBodyRecipe, frameIndex: number): Pixels {
  const size = VFX_SIZE;
  const data = new Uint8ClampedArray(size * size * 4);
  const total = Math.max(4, recipe.frameCount);
  // 帧中点采样，保证首帧（F1）与末帧都有清晰画面，不会出现空白起手帧
  const t = (frameIndex + 0.5) / total;
  const pal = recipe.palette;
  const rand = mulberry32(recipe.seed ^ (frameIndex * 2654435761));
  const cx = size * 0.5;
  const cy = size * 0.5;

  switch (recipe.archetype) {
    case "dimensional-slash": {
      // 第一斩：左上→右下高速斜切
      drawSlashArc(data, size, {
        cx: cx - 4,
        cy: cy + 4,
        radius: 44,
        angleStart: -2.55,
        angleEnd: 0.45,
        progress: (t - 0.0) / 0.45,
        thickness: 12,
        squashY: 0.52,
        tilt: -0.42,
        palette: pal,
      });
      // 第二斩：右上→左下反向交叉切
      drawSlashArc(data, size, {
        cx: cx + 4,
        cy: cy - 2,
        radius: 48,
        angleStart: 2.6,
        angleEnd: -0.55,
        progress: (t - 0.18) / 0.46,
        thickness: 13,
        squashY: 0.56,
        tilt: 0.48,
        palette: pal,
      });
      // 第三斩：终结横贯宽幅斩
      drawSlashArc(data, size, {
        cx,
        cy,
        radius: 52,
        angleStart: -2.8,
        angleEnd: 0.85,
        progress: (t - 0.36) / 0.52,
        thickness: 16,
        squashY: 0.46,
        tilt: -0.14,
        palette: pal,
      });
      // 空间裂口重击（在 impactFrame 裂开并发散碎片）
      const impT = (frameIndex - (recipe.impactFrame - 1)) / Math.max(2, total - recipe.impactFrame);
      if (impT > 0 && impT < 1.1) {
        const riftEnv = impT < 0.25 ? impT / 0.25 : Math.max(0, 1 - (impT - 0.25) / 0.85);
        const riftLen = 54 * (0.4 + 0.6 * Math.min(1, impT * 2.2));
        drawPixelSegment(data, size, cx - riftLen, cy + 16, cx + riftLen, cy - 16, 7 * riftEnv, pal.accent, clampByte(220 * riftEnv));
        drawPixelSegment(data, size, cx - riftLen * 0.92, cy + 14, cx + riftLen * 0.92, cy - 14, 3.5 * riftEnv, pal.core, clampByte(255 * riftEnv));
        drawPixelRing(data, size, cx, cy, 12 + impT * 46, 5 * riftEnv, 0.58, pal.mid, clampByte(210 * riftEnv));
        // 空间碎玻璃微粒
        for (let i = 0; i < 18; i += 1) {
          const ang = (i / 18) * Math.PI * 2 + rand() * 0.35;
          const dist = 8 + impT * (28 + rand() * 30);
          const px = cx + Math.cos(ang) * dist;
          const py = cy + Math.sin(ang) * dist * 0.72;
          const rgb = i % 3 === 0 ? pal.core : i % 2 === 0 ? pal.accent : pal.mid;
          plotBlock(data, size, px, py, 2, rgb[0], rgb[1], rgb[2], clampByte(240 * riftEnv), true);
        }
      }
      break;
    }

    case "heavy-cleave": {
      drawSlashArc(data, size, {
        cx: cx - 6,
        cy: cy + 8,
        radius: 50,
        angleStart: -2.4,
        angleEnd: 1.0,
        progress: t * 1.15,
        thickness: 22,
        squashY: 0.76,
        tilt: -0.25,
        palette: pal,
      });
      const impT = (frameIndex - recipe.impactFrame + 1) / Math.max(2, total - recipe.impactFrame + 1);
      if (impT > 0) {
        const env = Math.max(0, 1 - impT);
        drawPixelRing(data, size, cx + 6, cy + 22, 10 + impT * 48, 8 * env, 0.36, pal.accent, clampByte(240 * env));
        drawPixelSegment(data, size, cx - 34, cy + 22, cx + 44, cy + 22, 6 * env, pal.core, clampByte(255 * env));
      }
      break;
    }

    case "energy-beam": {
      const chargePhase = Math.min(1, t / 0.42);
      if (t < 0.48) {
        const orbR = 6 + chargePhase * 16;
        drawPixelRing(data, size, 26, cy, 28 - chargePhase * 18, 4, 1, pal.accent, clampByte(220 * chargePhase));
        drawPixelSegment(data, size, 24, cy, 28, cy, orbR, pal.mid, 230);
        drawPixelSegment(data, size, 25, cy, 27, cy, orbR * 0.55, pal.core, 255);
      }
      if (t >= 0.36) {
        const beamT = (t - 0.36) / 0.64;
        const env = beamT < 0.2 ? beamT / 0.2 : Math.pow(1 - (beamT - 0.2) / 0.8, 1.2);
        const halfH = 18 * env + Math.sin(frameIndex * 2.1) * 2;
        const reach = Math.min(size - 6, 26 + beamT * 260);
        drawPixelSegment(data, size, 24, cy, reach, cy, halfH, pal.edge, clampByte(210 * env));
        drawPixelSegment(data, size, 24, cy, reach, cy, halfH * 0.68, pal.mid, clampByte(240 * env));
        drawPixelSegment(data, size, 24, cy, reach, cy, halfH * 0.34, pal.core, clampByte(255 * env));
        drawPixelRing(data, size, 28 + beamT * 52, cy, 14 + beamT * 14, 4 * env, 1.5, pal.accent, clampByte(230 * env));
      }
      break;
    }

    case "meteor-impact": {
      const impNorm = recipe.impactFrame / Math.max(1, total - 1);
      if (t <= impNorm + 0.08) {
        const fall = Math.min(1, t / Math.max(0.1, impNorm));
        const mx = 22 + fall * (cx - 22);
        const my = 16 + fall * (cy + 14 - 16);
        drawPixelSegment(data, size, mx - 26, my - 26, mx, my, 12, pal.edge, 210);
        drawPixelSegment(data, size, mx - 16, my - 16, mx, my, 8, pal.mid, 240);
        drawPixelSegment(data, size, mx - 4, my - 4, mx + 2, my + 2, 10, pal.core, 255);
      }
      if (t >= impNorm - 0.05) {
        const boom = Math.min(1, Math.max(0, (t - impNorm + 0.05) / (1 - impNorm + 0.05)));
        const env = Math.pow(1 - boom, 0.9);
        drawPixelRing(data, size, cx, cy + 16, 8 + boom * 52, 9 * env, 0.42, pal.mid, clampByte(245 * env));
        drawPixelRing(data, size, cx, cy + 14, 6 + boom * 40, 6 * env, 0.85, pal.accent, clampByte(230 * env));
        drawPixelSegment(data, size, cx, cy + 16, cx, cy + 16 - boom * 58, 16 * env, pal.core, clampByte(250 * env));
        for (let i = 0; i < 20; i += 1) {
          const ang = -Math.PI + (i / 19) * Math.PI;
          const dist = 10 + boom * (24 + rand() * 34);
          const px = cx + Math.cos(ang) * dist;
          const py = cy + 16 + Math.sin(ang) * dist * 0.85 + boom * boom * 16;
          plotBlock(data, size, px, py, 2, pal.accent[0], pal.accent[1], pal.accent[2], clampByte(255 * env), true);
        }
      }
      break;
    }

    case "cyclone-flurry": {
      for (let s = 0; s < 4; s += 1) {
        const phase = (t * 1.45 - s * 0.16) % 1;
        if (phase > 0 && phase < 0.85) {
          drawSlashArc(data, size, {
            cx,
            cy: cy + (s - 1.5) * 9,
            radius: 30 + s * 6,
            angleStart: -Math.PI + s * 1.3 + t * 4,
            angleEnd: Math.PI * 0.5 + s * 1.3 + t * 4,
            progress: phase / 0.85,
            thickness: 9,
            squashY: 0.44,
            tilt: (s % 2 === 0 ? -1 : 1) * 0.35,
            palette: pal,
          });
        }
      }
      break;
    }

    case "arcane-circle": {
      const env = t < 0.2 ? t / 0.2 : t > 0.8 ? (1 - t) / 0.2 : 1;
      const rOuter = 18 + Math.min(1, t * 1.6) * 36;
      const rInner = rOuter * 0.68;
      drawPixelRing(data, size, cx, cy + 10, rOuter, 4, 0.52, pal.mid, clampByte(245 * env));
      drawPixelRing(data, size, cx, cy + 10, rInner, 3, 0.52, pal.accent, clampByte(230 * env));
      // 旋转六芒星符文顶点连线
      const rot = t * Math.PI * 1.2;
      for (let i = 0; i < 6; i += 1) {
        const a1 = rot + (i * Math.PI) / 3;
        const a2 = rot + ((i + 2) * Math.PI) / 3;
        drawPixelSegment(
          data,
          size,
          cx + Math.cos(a1) * rOuter * 0.86,
          cy + 10 + Math.sin(a1) * rOuter * 0.86 * 0.52,
          cx + Math.cos(a2) * rOuter * 0.86,
          cy + 10 + Math.sin(a2) * rOuter * 0.86 * 0.52,
          2,
          pal.core,
          clampByte(220 * env),
        );
      }
      if (frameIndex >= recipe.impactFrame - 1) {
        const pEnv = Math.max(0, 1 - (frameIndex - recipe.impactFrame + 1) / Math.max(2, total - recipe.impactFrame + 1));
        drawPixelSegment(data, size, cx, cy + 12, cx, 10, 18 * pEnv, pal.mid, clampByte(210 * pEnv));
        drawPixelSegment(data, size, cx, cy + 12, cx, 12, 8 * pEnv, pal.core, clampByte(255 * pEnv));
      }
      break;
    }

    case "thunder-thrust": {
      const dash = Math.min(1, t * 1.45);
      const env = t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.3);
      const headX = 14 + dash * 98;
      drawPixelSegment(data, size, Math.max(8, headX - 68), cy, headX, cy, 11 * env, pal.edge, clampByte(210 * env));
      drawPixelSegment(data, size, Math.max(10, headX - 54), cy, headX, cy, 6 * env, pal.mid, clampByte(245 * env));
      drawPixelSegment(data, size, Math.max(14, headX - 38), cy, headX, cy, 3 * env, pal.core, clampByte(255 * env));
      // 锯齿分支电光
      let lx = Math.max(12, headX - 52);
      let ly = cy;
      for (let seg = 0; seg < 6; seg += 1) {
        const nx = lx + 11;
        const ny = cy + (rand() - 0.5) * 26 * env;
        drawPixelSegment(data, size, lx, ly, nx, ny, 2, pal.accent, clampByte(240 * env));
        lx = nx;
        ly = ny;
      }
      if (frameIndex >= recipe.impactFrame - 1) {
        const imp = (frameIndex - recipe.impactFrame + 1) / Math.max(2, total - recipe.impactFrame + 1);
        drawPixelRing(data, size, Math.min(106, headX), cy, 8 + imp * 34, 5 * (1 - imp), 1.35, pal.core, clampByte(250 * (1 - imp)));
      }
      break;
    }

    case "aegis-burst": {
      const grow = Math.min(1, t * 1.35);
      const env = t < 0.75 ? 1 : Math.max(0, (1 - t) / 0.25);
      const rad = 14 + grow * 40;
      drawPixelRing(data, size, cx, cy, rad, 7 * env, 1, pal.mid, clampByte(235 * env));
      drawPixelRing(data, size, cx, cy, rad * 0.78, 3 * env, 1, pal.core, clampByte(255 * env));
      for (let i = 0; i < 6; i += 1) {
        const a1 = (i * Math.PI) / 3 + t * 0.4;
        const a2 = ((i + 1) * Math.PI) / 3 + t * 0.4;
        drawPixelSegment(
          data,
          size,
          cx + Math.cos(a1) * rad * 0.9,
          cy + Math.sin(a1) * rad * 0.9,
          cx + Math.cos(a2) * rad * 0.9,
          cy + Math.sin(a2) * rad * 0.9,
          3,
          pal.accent,
          clampByte(245 * env),
        );
      }
      break;
    }
  }

  return { width: size, height: size, data };
}

/** 烘焙技能主体基础序列帧（仅在生成/修改主体时调用一次，缓存复用）。 */
export function bakeBodyFrames(recipe: SkillBodyRecipe): Pixels[] {
  const count = Math.max(4, Math.min(24, Math.round(recipe.frameCount || 12)));
  const frames: Pixels[] = [];
  for (let i = 0; i < count; i += 1) {
    frames.push(renderArchetypeFrame(recipe, i));
  }
  return frames;
}

/** 检测导入图片是单帧还是规则网格雪碧图，以及是否需要黑底转透明（已含透明通道的图片绝不执行 blackToAlpha）。 */
export function detectImportedSheetSpec(pixels: Pixels): { cols: number; rows: number; cleanup: SpriteSheetCleanup } {
  const { width, height, data } = pixels;

  // 1) 判断是否已带透明通道或纯黑底
  const sampleStep = Math.max(1, Math.floor(Math.min(width, height) / 32));
  let sampled = 0;
  let transparentCount = 0;
  for (let y = 0; y < height; y += sampleStep) {
    for (let x = 0; x < width; x += sampleStep) {
      sampled += 1;
      if (data[(y * width + x) * 4 + 3]! < 24) transparentCount += 1;
    }
  }
  const hasTransparency = sampled > 0 && transparentCount / sampled >= 0.02;

  let cleanup: SpriteSheetCleanup = "none";
  if (!hasTransparency && width > 0 && height > 0) {
    const corners = [
      0,
      (width - 1) * 4,
      (height - 1) * width * 4,
      ((height - 1) * width + (width - 1)) * 4,
    ];
    let darkCorners = 0;
    for (const idx of corners) {
      const r = data[idx]!;
      const g = data[idx + 1]!;
      const b = data[idx + 2]!;
      const a = data[idx + 3]!;
      if (a >= 240 && r + g + b <= 42) darkCorners += 1;
    }
    if (darkCorners >= 3) cleanup = "black";
  }

  const isBgPixel = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4;
    if (data[i + 3]! < 24) return true;
    if (cleanup === "black" && data[i]! + data[i + 1]! + data[i + 2]! <= 42) return true;
    return false;
  };

  // 检测某组网格切缝是否足够干净（切缝上非背景像素远少于整体内容，避免把单个居中大图硬切碎）
  const hasCleanSeams = (cols: number, rows: number): boolean => {
    if (cols <= 1 && rows <= 1) return true;
    const cellW = width / cols;
    const cellH = height / rows;
    let seamTotal = 0;
    let seamOpaque = 0;
    for (let c = 1; c < cols; c += 1) {
      const sx = Math.min(width - 1, Math.max(0, Math.round(c * cellW)));
      for (let y = 0; y < height; y += 2) {
        seamTotal += 1;
        if (!isBgPixel(sx, y)) seamOpaque += 1;
      }
    }
    for (let r = 1; r < rows; r += 1) {
      const sy = Math.min(height - 1, Math.max(0, Math.round(r * cellH)));
      for (let x = 0; x < width; x += 2) {
        seamTotal += 1;
        if (!isBgPixel(x, sy)) seamOpaque += 1;
      }
    }
    if (seamTotal === 0) return true;
    return seamOpaque / seamTotal <= 0.12;
  };

  // 2) 横条 / 竖条序列帧
  if (width >= height * 1.8 && height >= 16) {
    const cols = Math.max(2, Math.min(16, Math.round(width / height)));
    return { cols, rows: 1, cleanup };
  }
  if (height >= width * 1.8 && width >= 16) {
    const rows = Math.max(2, Math.min(16, Math.round(height / width)));
    return { cols: 1, rows, cleanup };
  }

  // 3) 非正方形精确 128×128 网格（例如本工坊导出的 512×384 = 4×3）
  if (width !== height && width % VFX_SIZE === 0 && height % VFX_SIZE === 0) {
    const cols = width / VFX_SIZE;
    const rows = height / VFX_SIZE;
    if (cols >= 1 && cols <= 8 && rows >= 1 && rows <= 8) {
      return { cols, rows, cleanup };
    }
  }

  // 4) 大尺寸方形/近方形图片：仅当网格切缝确实干净时才拆网格，否则按单帧保留完整主体
  if (width >= 256 && height >= 256) {
    const candidates: Array<[number, number]> =
      width === height
        ? [[4, 4], [3, 3], [2, 2]]
        : [
            [4, Math.max(2, Math.round((height / width) * 4))],
            [3, Math.max(2, Math.round((height / width) * 3))],
            [2, Math.max(2, Math.round((height / width) * 2))],
          ];
    for (const [cols, rows] of candidates) {
      if (width / cols >= 32 && height / rows >= 32 && hasCleanSeams(cols, rows)) {
        return { cols, rows, cleanup };
      }
    }
  }

  return { cols: 1, rows: 1, cleanup };
}

/** 智能切片并最近邻规范化为 128×128 像素序列帧。 */
export function importSpriteSheetFrames(pixels: Pixels): { frames: Pixels[]; cols: number; rows: number; cleanup: SpriteSheetCleanup } {
  const spec = detectImportedSheetSpec(pixels);
  const sliced = sliceSpriteSheet(pixels, {
    cols: spec.cols,
    rows: spec.rows,
    cleanup: spec.cleanup,
    skipEmpty: true,
  });
  const rawFrames = sliced.length > 0 ? sliced : [pixels];
  return {
    frames: normalizeFramesToVfxSize(rawFrames),
    ...spec,
  };
}

/** 把用户导入的任意尺寸序列帧最近邻缩放到 128×128（保持像素锐利不模糊）。 */
export function normalizeFramesToVfxSize(frames: Pixels[]): Pixels[] {
  const size = VFX_SIZE;
  return frames.map((src) => {
    if (src.width === size && src.height === size) {
      return { width: size, height: size, data: new Uint8ClampedArray(src.data) };
    }
    const out = new Uint8ClampedArray(size * size * 4);
    const scale = Math.min(size / Math.max(1, src.width), size / Math.max(1, src.height));
    const dstW = Math.max(1, Math.round(src.width * scale));
    const dstH = Math.max(1, Math.round(src.height * scale));
    const offX = Math.floor((size - dstW) / 2);
    const offY = Math.floor((size - dstH) / 2);
    for (let y = 0; y < dstH; y += 1) {
      const sy = Math.min(src.height - 1, Math.floor((y / dstH) * src.height));
      for (let x = 0; x < dstW; x += 1) {
        const sx = Math.min(src.width - 1, Math.floor((x / dstW) * src.width));
        const si = (sy * src.width + sx) * 4;
        const di = ((offY + y) * size + (offX + x)) * 4;
        out[di] = src.data[si]!;
        out[di + 1] = src.data[si + 1]!;
        out[di + 2] = src.data[si + 2]!;
        out[di + 3] = src.data[si + 3]!;
      }
    }
    return { width: size, height: size, data: out };
  });
}

/* ==========================================================================
   增量特性视觉后处理（支持元素注入调制材质与物理场）
   ========================================================================== */

/** 特性 1：残影拖尾（点阵残影粒子 + 3 帧拖尾队列；火注入转为向上热浮力炽焰火星）。 */
function applyAfterimagePass(
  frames: Pixels[],
  baseFrames: Pixels[],
  intensity: number,
  elementId: ElementId | null,
  seed: number,
): number {
  const size = VFX_SIZE;
  const el = elementId ? ELEMENT_DEFS[elementId] : null;
  let ops = 0;

  for (let f = 0; f < frames.length; f += 1) {
    const dst = frames[f]!.data;
    const rand = mulberry32(seed ^ (f * 374761393) ^ 0x51a7);
    const maxLag = Math.min(3, f);

    for (let lag = 1; lag <= maxLag; lag += 1) {
      const prev = baseFrames[f - lag]!.data;
      const decay = (0.56 / lag) * intensity;
      // 物理位移：火元素具有明显的向上热浮力，冰元素缓慢下沉，雷元素高频抖动，暗元素向心收缩
      const shiftX = elementId === "lightning" ? ((lag & 1) === 0 ? 4 : -4) : -lag * 3;
      const shiftY = elementId === "fire" ? -lag * 6 : elementId === "ice" ? lag * 3 : elementId === "dark" ? 0 : lag;

      for (let y = 0; y < size; y += 2) {
        const dy = elementId === "dark" ? Math.round(y + (64 - y) * 0.08 * lag) : y + shiftY;
        if (dy < 0 || dy >= size) continue;
        for (let x = 0; x < size; x += 2) {
          const si = (y * size + x) * 4;
          const sa = prev[si + 3]!;
          if (sa < 28) continue;
          // 点阵抽样掩码，形成清晰的像素点阵残影质感
          const mask = ((x >> 1) + (y >> 1) + lag) & 1;
          if (lag >= 2 && mask === 1) continue;

          const dx = elementId === "dark" ? Math.round(x + (64 - x) * 0.08 * lag) : x + shiftX;
          if (dx < 0 || dx >= size) continue;

          let r = prev[si]!;
          let g = prev[si + 1]!;
          let b = prev[si + 2]!;
          if (el) {
            const tint = lag === 1 ? el.accentRgb : el.rgb;
            const mix = 0.68 + 0.1 * lag;
            r = clampByte(r * (1 - mix) + tint[0] * mix);
            g = clampByte(g * (1 - mix) + tint[1] * mix);
            b = clampByte(b * (1 - mix) + tint[2] * mix);
          } else {
            // 默认青蓝电光点阵残影
            r = clampByte(r * 0.45 + 64 * 0.55);
            g = clampByte(g * 0.55 + 195 * 0.45);
            b = clampByte(b * 0.6 + 255 * 0.4);
          }
          const a = clampByte(sa * decay);
          plotBlock(dst, size, dx, dy, 2, r, g, b, a, true);
          ops += 4;

          // 火元素注入：额外从高亮像素喷射向上飘升的火星粒子
          if (elementId === "fire" && sa > 160 && rand() < 0.055 * intensity) {
            const sparkX = dx + (rand() - 0.5) * 14;
            const sparkY = dy - 4 - rand() * (14 * lag);
            const c = rand() > 0.4 ? el!.accentRgb : el!.rgb;
            plotBlock(dst, size, sparkX, sparkY, 2, c[0], c[1], c[2], clampByte(245 * decay * 1.4), true);
            ops += 4;
          } else if (elementId === "ice" && sa > 160 && rand() < 0.045 * intensity) {
            const flakeX = dx + (rand() - 0.5) * 14;
            const flakeY = dy + 3 + rand() * (10 * lag);
            plotBlock(dst, size, flakeX, flakeY, 2, 224, 248, 255, clampByte(220 * decay * 1.3), true);
            ops += 4;
          } else if (elementId === "lightning" && sa > 170 && rand() < 0.04 * intensity) {
            const jx = dx + (rand() - 0.5) * 18;
            const jy = dy + (rand() - 0.5) * 18;
            plotBlock(dst, size, jx, jy, 2, 192, 242, 255, 235, true);
            ops += 4;
          }
        }
      }
    }
  }
  return ops;
}

/** 特性 2：空间故障撕裂（像素横向切片错位 + RGB 色差撕裂 + 扫描空洞）。 */
function applyGlitchPass(
  frames: Pixels[],
  intensity: number,
  impactFrame: number,
  elementId: ElementId | null,
  seed: number,
): number {
  const size = VFX_SIZE;
  const el = elementId ? ELEMENT_DEFS[elementId] : null;
  let ops = 0;

  for (let f = 0; f < frames.length; f += 1) {
    const src = new Uint8ClampedArray(frames[f]!.data);
    const dst = frames[f]!.data;
    const rand = mulberry32(seed ^ (f * 668265263) ^ 0x91e1);
    const peakBoost = Math.abs(f - impactFrame) <= 1 ? 1.55 : 0.85;
    const chroma = Math.max(2, Math.round(4 * intensity * peakBoost));

    // 生成 6~10 条横向错位切片带
    const bands = new Int16Array(size);
    const dropouts = new Uint8Array(size);
    let y = 0;
    while (y < size) {
      const h = 4 + ((rand() * 8) | 0);
      const trigger = rand() < 0.38 * intensity * peakBoost;
      const shift = trigger ? Math.round((rand() * 2 - 1) * 14 * intensity * peakBoost) : 0;
      const drop = trigger && rand() < 0.22;
      for (let k = y; k < Math.min(size, y + h); k += 1) {
        bands[k] = shift;
        dropouts[k] = drop ? 1 : 0;
      }
      y += h;
    }

    for (let row = 0; row < size; row += 2) {
      const shift = bands[row]!;
      const drop = dropouts[row] === 1;
      const rowBase = row * size;
      const nextRowBase = (row + 1) * size;
      for (let x = 0; x < size; x += 2) {
        const di0 = (rowBase + x) * 4;
        if (drop) {
          const di1 = (nextRowBase + x) * 4;
          if (elementId === "dark" && src[di0 + 3]! > 36) {
            // 暗元素虚空裂隙：空间切口呈纯黑虚空裂纹 + 暗紫反转扫描带
            const edgeBand = ((row >> 1) & 1) === 0;
            const cr = edgeBand ? 18 : 124;
            const cg = edgeBand ? 8 : 58;
            const cb = edgeBand ? 28 : 237;
            const ca = clampByte(Math.min(255, src[di0 + 3]! * 0.92));
            dst[di0] = cr; dst[di0 + 1] = cg; dst[di0 + 2] = cb; dst[di0 + 3] = ca;
            dst[di0 + 4] = cr; dst[di0 + 5] = cg; dst[di0 + 6] = cb; dst[di0 + 7] = ca;
            dst[di1] = cr; dst[di1 + 1] = cg; dst[di1 + 2] = cb; dst[di1 + 3] = ca;
            dst[di1 + 4] = cr; dst[di1 + 5] = cg; dst[di1 + 6] = cb; dst[di1 + 7] = ca;
          } else {
            const a0 = clampByte(src[di0 + 3]! * 0.25);
            dst[di0 + 3] = a0;
            dst[di0 + 7] = a0;
            dst[di1 + 3] = a0;
            dst[di1 + 7] = a0;
          }
          ops += 4;
          continue;
        }
        const sx = Math.max(0, Math.min(size - 2, x - shift));
        const rx = Math.max(0, Math.min(size - 2, sx - chroma));
        const bx = Math.max(0, Math.min(size - 2, sx + chroma));
        const siC = (rowBase + sx) * 4;
        const siR = (rowBase + rx) * 4;
        const siB = (rowBase + bx) * 4;
        const a = Math.max(src[siC + 3]!, (src[siR + 3]! * 0.72) | 0, (src[siB + 3]! * 0.72) | 0);
        if (a === 0) {
          dst[di0 + 3] = 0;
          dst[di0 + 7] = 0;
          const di1 = (nextRowBase + x) * 4;
          dst[di1 + 3] = 0;
          dst[di1 + 7] = 0;
          continue;
        }
        let r = src[siR]!;
        let g = src[siC + 1]!;
        let b = src[siB + 2]!;
        if (el && shift !== 0) {
          r = clampByte(r * 0.55 + el.rgb[0] * 0.45);
          g = clampByte(g * 0.55 + el.rgb[1] * 0.45);
          b = clampByte(b * 0.55 + el.rgb[2] * 0.45);
        }
        const di1 = (nextRowBase + x) * 4;
        dst[di0] = r; dst[di0 + 1] = g; dst[di0 + 2] = b; dst[di0 + 3] = a;
        dst[di0 + 4] = r; dst[di0 + 5] = g; dst[di0 + 6] = b; dst[di0 + 7] = a;
        dst[di1] = r; dst[di1 + 1] = g; dst[di1 + 2] = b; dst[di1 + 3] = a;
        dst[di1 + 4] = r; dst[di1 + 5] = g; dst[di1 + 6] = b; dst[di1 + 7] = a;
        ops += 4;
      }
    }

    // 雷元素注入故障：在撕裂层之间拉出锯齿高压电弧
    if (elementId === "lightning") {
      const arcY = 26 + ((rand() * 76) | 0);
      drawPixelSegment(dst, size, 12, arcY, 116, arcY + (rand() - 0.5) * 18, 2, el!.accentRgb, 235, 2, true);
    }
  }
  return ops;
}

/** 特性 4：极光星芒（炽白核心提亮 + 十字星芒闪点 + 极光虹边）。 */
function applyStarburstPass(
  frames: Pixels[],
  intensity: number,
  impactFrame: number,
  elementId: ElementId | null,
  seed: number,
): number {
  const size = VFX_SIZE;
  const el = elementId ? ELEMENT_DEFS[elementId] : null;
  let ops = 0;

  for (let f = 0; f < frames.length; f += 1) {
    const dst = frames[f]!.data;
    const rand = mulberry32(seed ^ (f * 1597334677) ^ 0x77aa);
    const hotspots: Array<{ x: number; y: number; lum: number }> = [];

    for (let y = 0; y < size; y += 2) {
      for (let x = 0; x < size; x += 2) {
        const idx = (y * size + x) * 4;
        const a = dst[idx + 3]!;
        if (a < 64) continue;
        const lum = dst[idx]! * 0.299 + dst[idx + 1]! * 0.587 + dst[idx + 2]! * 0.114;
        if (lum > 185) {
          // 炽白核心过载提亮
          const boost = 42 * intensity;
          for (let dy = 0; dy < 2; dy += 1) {
            for (let dx = 0; dx < 2; dx += 1) {
              const p = ((y + dy) * size + (x + dx)) * 4;
              dst[p] = clampByte(dst[p]! + boost);
              dst[p + 1] = clampByte(dst[p + 1]! + boost);
              dst[p + 2] = clampByte(dst[p + 2]! + boost);
            }
          }
          if (lum > 215 && rand() < 0.032 * intensity) {
            hotspots.push({ x, y, lum });
          }
          ops += 4;
        }
      }
    }

    // 至少在命中帧中心附近保证几颗标志性十字星芒
    const maxStars = f === impactFrame ? 7 : 4;
    if (hotspots.length === 0 && f >= Math.max(0, impactFrame - 2) && f <= impactFrame + 2) {
      hotspots.push({ x: 64 + ((rand() - 0.5) * 28) | 0, y: 64 + ((rand() - 0.5) * 28) | 0, lum: 255 });
    }
    const chosen = hotspots.slice(0, maxStars);
    for (let s = 0; s < chosen.length; s += 1) {
      const h = chosen[s]!;
      const arm = Math.round((8 + (s % 3) * 5) * intensity * (f === impactFrame ? 1.35 : 1));
      const tint: Rgb = el ? el.accentRgb : s % 2 === 0 ? [255, 240, 168] : [165, 243, 252];
      // 十字星芒主轴（白核 + 极光晕臂）
      for (let d = -arm; d <= arm; d += 2) {
        const fall = 1 - Math.abs(d) / Math.max(1, arm + 2);
        const col = Math.abs(d) <= 4 ? ([255, 255, 255] as Rgb) : tint;
        const alpha = clampByte(255 * fall);
        plotBlock(dst, size, h.x + d, h.y, 2, col[0], col[1], col[2], alpha, true);
        plotBlock(dst, size, h.x, h.y + d, 2, col[0], col[1], col[2], alpha, true);
        ops += 8;
      }
      // 斜向短星芒
      const diag = Math.round(arm * 0.45);
      for (let d = -diag; d <= diag; d += 2) {
        const fall = 1 - Math.abs(d) / Math.max(1, diag + 2);
        const alpha = clampByte(190 * fall);
        plotBlock(dst, size, h.x + d, h.y + d, 2, tint[0], tint[1], tint[2], alpha, true);
        plotBlock(dst, size, h.x + d, h.y - d, 2, tint[0], tint[1], tint[2], alpha, true);
        ops += 8;
      }
    }
  }
  return ops;
}

/** 特性 3：黑白冲击帧（命中帧高反差黑白二值化 + 放射速度线 + 镜头瞬震）。 */
function applyHitstopPass(
  frames: Pixels[],
  intensity: number,
  impactFrame: number,
  elementId: ElementId | null,
): number {
  const size = VFX_SIZE;
  const el = elementId ? ELEMENT_DEFS[elementId] : null;
  const targetFrames = impactFrame + 1 < frames.length ? [impactFrame, impactFrame + 1] : [impactFrame];
  let ops = 0;

  for (let idxPos = 0; idxPos < targetFrames.length; idxPos += 1) {
    const f = targetFrames[idxPos]!;
    if (f < 0 || f >= frames.length) continue;
    const isInvert = idxPos === 0;
    const dst = frames[f]!.data;
    const src = new Uint8ClampedArray(dst);
    const shakeX = isInvert ? Math.round(3 * intensity) : -Math.round(2 * intensity);
    const shakeY = isInvert ? -Math.round(2 * intensity) : Math.round(2 * intensity);

    for (let y = 0; y < size; y += 1) {
      const sy = Math.max(0, Math.min(size - 1, y - shakeY));
      for (let x = 0; x < size; x += 1) {
        const sx = Math.max(0, Math.min(size - 1, x - shakeX));
        const si = (sy * size + sx) * 4;
        const di = (y * size + x) * 4;
        const a = src[si + 3]!;
        if (a < 20) {
          dst[di + 3] = 0;
          continue;
        }
        const lum = src[si]! * 0.299 + src[si + 1]! * 0.587 + src[si + 2]! * 0.114;
        const hi = lum > 135;
        if (isInvert) {
          // 帧 1：经典动漫反相高反差冲击帧（极黑内廓 + 刺白边缘）
          if (hi) {
            dst[di] = el ? clampByte(el.rgb[0] * 0.12) : 10;
            dst[di + 1] = el ? clampByte(el.rgb[1] * 0.12) : 10;
            dst[di + 2] = el ? clampByte(el.rgb[2] * 0.12) : 14;
          } else {
            dst[di] = 255;
            dst[di + 1] = 255;
            dst[di + 2] = 255;
          }
          dst[di + 3] = 255;
        } else {
          // 帧 2：强高反差炽白重击帧
          if (hi) {
            dst[di] = 255;
            dst[di + 1] = 255;
            dst[di + 2] = 255;
          } else if (el) {
            dst[di] = el.rgb[0];
            dst[di + 1] = el.rgb[1];
            dst[di + 2] = el.rgb[2];
          } else {
            dst[di] = 16;
            dst[di + 1] = 16;
            dst[di + 2] = 20;
          }
          dst[di + 3] = clampByte(Math.min(255, a * 1.3));
        }
        ops += 1;
      }
    }

    // 放射状冲击速度线
    const rays = isInvert ? 16 : 12;
    const rayCol: Rgb = el ? (isInvert ? [255, 255, 255] : el.accentRgb) : [255, 255, 255];
    for (let r = 0; r < rays; r += 1) {
      const ang = (r / rays) * Math.PI * 2 + (isInvert ? 0.12 : 0.3);
      const r0 = 24 + (r % 3) * 8;
      const r1 = 62;
      drawPixelSegment(
        dst,
        size,
        64 + Math.cos(ang) * r0,
        64 + Math.sin(ang) * r0,
        64 + Math.cos(ang) * r1,
        64 + Math.sin(ang) * r1,
        1.5,
        rayCol,
        clampByte(235 * intensity),
        2,
        true,
      );
      ops += 24;
    }
  }
  return ops;
}

/**
 * 增量视觉烘焙：不重算主体基础帧，仅对只读 baseFrames 的克隆副本按已连接的特性（及注入元素）增量叠加渲染。
 */
export function bakeCompositeFrames(
  baseFrames: Pixels[],
  recipe: SkillBodyRecipe,
  activeTraits: TraitNodeState[],
  elements: Record<ElementId, ElementNodeState>,
): { frames: Pixels[]; visualMs: number; pixelOps: number } {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  // 深拷贝基础帧，确保 cached baseFrames 只读不被污染
  const frames: Pixels[] = baseFrames.map((frame) => ({
    width: frame.width,
    height: frame.height,
    data: new Uint8ClampedArray(frame.data),
  }));

  let pixelOps = 0;
  const byId = new Map<TraitId, TraitNodeState>(activeTraits.map((t) => [t.id, t]));

  const scaleIntensity = (trait: TraitNodeState): number => {
    const elBoost = trait.injectedElement ? 0.75 + 0.35 * (elements[trait.injectedElement]?.intensity ?? 0.85) : 1;
    return Math.max(0.15, Math.min(1.2, trait.intensity * elBoost));
  };

  // 固定分层管线顺序：残影拖尾 → 空间故障撕裂 → 极光星芒 → 黑白冲击帧（顶层定格冲击）
  const afterimage = byId.get("afterimage");
  if (afterimage) {
    pixelOps += applyAfterimagePass(frames, baseFrames, scaleIntensity(afterimage), afterimage.injectedElement, recipe.seed);
  }

  const glitch = byId.get("glitch");
  if (glitch) {
    pixelOps += applyGlitchPass(frames, scaleIntensity(glitch), recipe.impactFrame, glitch.injectedElement, recipe.seed);
  }

  const starburst = byId.get("starburst");
  if (starburst) {
    pixelOps += applyStarburstPass(frames, scaleIntensity(starburst), recipe.impactFrame, starburst.injectedElement, recipe.seed);
  }

  const hitstop = byId.get("hitstop");
  if (hitstop) {
    pixelOps += applyHitstopPass(frames, scaleIntensity(hitstop), recipe.impactFrame, hitstop.injectedElement);
  }

  const end = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    frames,
    visualMs: Math.max(0.1, Number((end - start).toFixed(2))),
    pixelOps,
  };
}

/** 渲染特性卡片内置的 48×48 像素迷你预览图（注入元素后实时变色变材质）。 */
export function renderTraitPreviewPixels(traitId: TraitId, elementId: ElementId | null): Pixels {
  const size = 48;
  const data = new Uint8ClampedArray(size * size * 4);
  const el = elementId ? ELEMENT_DEFS[elementId] : null;

  if (traitId === "afterimage") {
    const col: Rgb = el ? el.rgb : [56, 189, 248];
    const acc: Rgb = el ? el.accentRgb : [224, 247, 255];
    for (let k = 2; k >= 0; k -= 1) {
      const ox = 16 + k * 7;
      const oy = elementId === "fire" ? 30 - k * 6 : 24 + (k - 1) * 3;
      const a = k === 0 ? 255 : k === 1 ? 155 : 85;
      drawPixelSegment(data, size, ox - 8, oy + 8, ox + 8, oy - 8, 4, k === 0 ? acc : col, a, 2, true);
    }
    if (elementId === "fire") {
      plotBlock(data, size, 16, 10, 2, 255, 224, 112, 240, true);
      plotBlock(data, size, 26, 6, 2, 255, 110, 42, 230, true);
      plotBlock(data, size, 34, 12, 2, 255, 224, 112, 220, true);
    }
  } else if (traitId === "glitch") {
    const col: Rgb = el ? el.rgb : [232, 121, 249];
    const acc: Rgb = el ? el.accentRgb : [56, 189, 248];
    for (let row = 8; row < 40; row += 6) {
      const shift = ((row / 6) & 1) === 0 ? 5 : -5;
      drawPixelSegment(data, size, 10 + shift, row, 36 + shift, row, 2, col, 230, 2, true);
      drawPixelSegment(data, size, 12 - shift, row + 2, 34 - shift, row + 2, 1.5, acc, 190, 2, true);
    }
  } else if (traitId === "hitstop") {
    const acc: Rgb = el ? el.rgb : [255, 255, 255];
    for (let i = 0; i < 10; i += 1) {
      const ang = (i / 10) * Math.PI * 2;
      drawPixelSegment(data, size, 24 + Math.cos(ang) * 7, 24 + Math.sin(ang) * 7, 24 + Math.cos(ang) * 21, 24 + Math.sin(ang) * 21, 1.5, i % 2 === 0 ? [255, 255, 255] : acc, 245, 2, true);
    }
    drawPixelSegment(data, size, 18, 24, 30, 24, 5, [12, 12, 16], 255, 2, false);
    drawPixelRing(data, size, 24, 24, 9, 2, 1, [255, 255, 255], 255, 2);
  } else {
    const tint: Rgb = el ? el.accentRgb : [251, 191, 36];
    for (let d = -18; d <= 18; d += 2) {
      const fall = 1 - Math.abs(d) / 20;
      const c: Rgb = Math.abs(d) <= 4 ? [255, 255, 255] : tint;
      plotBlock(data, size, 24 + d, 24, 2, c[0], c[1], c[2], clampByte(255 * fall), true);
      plotBlock(data, size, 24, 24 + d, 2, c[0], c[1], c[2], clampByte(255 * fall), true);
    }
    for (let d = -8; d <= 8; d += 2) {
      plotBlock(data, size, 24 + d, 24 + d, 2, tint[0], tint[1], tint[2], 180, true);
      plotBlock(data, size, 24 + d, 24 - d, 2, tint[0], tint[1], tint[2], 180, true);
    }
  }

  return { width: size, height: size, data };
}
