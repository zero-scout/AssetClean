import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Color, Layer, LayerEffectsInfo, Psd } from "ag-psd";
import { applyEffects, dilateAlpha, type PlacedImage } from "../src/effects.js";
import { sha256Hex, sha256HexSync } from "../src/hash.js";
import { cropRect, extractFrame, maxDifference, paste, resize, writeFrame } from "../src/image-ops.js";
import { convertPsd } from "../src/convert.js";
import { crop, type Rgba } from "../src/pixels.js";

function bruteForceDilate(alpha: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.ceil(radius);
  const offsets: Array<[number, number, number]> = [];
  for (let oy = -r; oy <= r; oy += 1) {
    for (let ox = -r; ox <= r; ox += 1) {
      const dist = Math.hypot(ox, oy);
      if (dist <= radius + 0.5) offsets.push([ox, oy, Math.min(1, radius + 0.5 - dist)]);
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let best = 0;
      for (const [ox, oy, w] of offsets) {
        const sx = x + ox;
        const sy = y + oy;
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        const v = (alpha[sy * width + sx] ?? 0) * w;
        if (v > best) best = v;
      }
      out[y * width + x] = best;
    }
  }
  return out;
}

function refToRgb(color: Color | undefined): [number, number, number] {
  if (!color) return [0, 0, 0];
  if ("r" in color && "g" in color && "b" in color) return [color.r / 255, color.g / 255, color.b / 255];
  if ("fr" in color && "fg" in color && "fb" in color) return [color.fr, color.fg, color.fb];
  return [0, 0, 0];
}

function refInterpolate(stops: { location: number; midpoint: number; value: number[] }[], t: number): number[] {
  if (stops.length === 0) return [0, 0, 0];
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (t <= first.location) return first.value;
  if (t >= last.location) return last.value;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (t < a.location || t > b.location) continue;
    let local = (t - a.location) / Math.max(1e-6, b.location - a.location);
    const mid = Math.min(0.99, Math.max(0.01, b.midpoint ?? a.midpoint ?? 0.5));
    if (Math.abs(mid - 0.5) > 1e-3) local = Math.pow(local, Math.log(0.5) / Math.log(mid));
    return a.value.map((value, index) => value + ((b.value[index] ?? value) - value) * local);
  }
  return last.value;
}

function refGradientOverlay(
  placed: PlacedImage,
  overlay: NonNullable<LayerEffectsInfo["gradientOverlay"]>[number],
): Rgba {
  const { width, height, data } = placed.image;
  const content = new Float32Array(width * height * 4);
  for (let i = 0; i < data.length; i += 1) content[i] = data[i]! / 255;
  const gradient = overlay.gradient!;
  if (gradient.type !== "solid") return { width, height, data: new Uint8Array(data) };
  const radians = ((overlay.angle ?? 90) * Math.PI) / 180;
  const dirX = Math.cos(radians);
  const dirY = -Math.sin(radians);
  const scale = overlay.scale ?? 1;
  const centerX = width / 2 + (overlay.offset?.x ?? 0) * width / 100;
  const centerY = height / 2 + (overlay.offset?.y ?? 0) * height / 100;
  const span = (Math.abs(width * dirX) + Math.abs(height * dirY)) * scale || 1;
  const radius = (Math.hypot(width, height) / 2) * scale || 1;
  const opacity = overlay.opacity ?? 1;
  const style = overlay.type ?? "linear";
  const colors = [...gradient.colorStops].sort((a, b) => a.location - b.location);
  const opacities = [...gradient.opacityStops].sort((a, b) => a.location - b.location);
  const cStops = colors.map((s) => ({ location: s.location, midpoint: s.midpoint, value: refToRgb(s.color) }));
  const oStops = opacities.map((s) => ({ location: s.location, midpoint: s.midpoint, value: [s.opacity] }));

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      if ((content[idx * 4 + 3] ?? 0) === 0) continue;
      const rx = x + 0.5 - centerX;
      const ry = y + 0.5 - centerY;
      let t: number;
      if (style === "radial" || style === "diamond") {
        t = style === "radial" ? Math.hypot(rx, ry) / radius : (Math.abs(rx) + Math.abs(ry)) / radius;
      } else if (style === "reflected") {
        t = Math.abs((rx * dirX + ry * dirY) / (span / 2));
      } else if (style === "angle") {
        t = ((Math.atan2(-ry, rx) - radians) / (Math.PI * 2) + 2) % 1;
      } else {
        t = 0.5 + (rx * dirX + ry * dirY) / span;
      }
      t = Math.min(1, Math.max(0, t));
      if (overlay.reverse) t = 1 - t;
      const rgb = refInterpolate(cStops, t);
      const stopAlpha = oStops.length > 0 ? (refInterpolate(oStops, t)[0] ?? 1) : 1;
      const amount = opacity * stopAlpha;
      const at = idx * 4;
      content[at] = content[at]! * (1 - amount) + rgb[0]! * amount;
      content[at + 1] = content[at + 1]! * (1 - amount) + rgb[1]! * amount;
      content[at + 2] = content[at + 2]! * (1 - amount) + rgb[2]! * amount;
    }
  }
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const a = content[i * 4 + 3]!;
    if (a <= 0) continue;
    out[i * 4] = Math.max(0, Math.min(255, Math.round(content[i * 4]! * 255)));
    out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(content[i * 4 + 1]! * 255)));
    out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(content[i * 4 + 2]! * 255)));
    out[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
  }
  return { width, height, data: out };
}

function makePatternRgba(width: number, height: number): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4;
      data[p] = (x * 17 + y * 5) & 0xff;
      data[p + 1] = (y * 23 + x * 3) & 0xff;
      data[p + 2] = ((x ^ y) * 11) & 0xff;
      data[p + 3] = ((x + y) % 5 === 0) ? 128 : 255;
    }
  }
  return { width, height, data };
}

describe("Wave 1 PSD 导入性能重构等价性回归（Parity）", () => {
  it("流式 sha256HexSync 在全部块边界、非零 byteOffset 切片与大缓冲上 100% 比特匹配 Node crypto SHA-256", async () => {
    const lengths = [0, 1, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129, 1024, 65537, 262144];
    for (const len of lengths) {
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) buf[i] = (i * 131 + 17) & 0xff;
      const expected = createHash("sha256").update(buf).digest("hex");
      expect(sha256HexSync(buf)).toBe(expected);
      if (len <= 1024) {
        expect(await sha256Hex(buf)).toBe(expected);
      }
    }

    // 非零 byteOffset 切片输入（验证流式读取不误用 underlying buffer 偏移 0）
    const backing = new Uint8Array(300);
    for (let i = 0; i < backing.length; i += 1) backing[i] = (i * 37 + 9) & 0xff;
    for (const [start, end] of [[7, 62], [7, 63], [13, 141], [5, 250]] as const) {
      const slice = backing.subarray(start, end);
      const expected = createHash("sha256").update(slice).digest("hex");
      expect(sha256HexSync(slice)).toBe(expected);
    }
  });

  it("dilateAlpha(r=3) 保持严格圆形 L2（非方形 L∞），裁剪 EDT 包围盒与全图暴力参考 maxDiff < 1e-5", () => {
    const w = 80;
    const h = 72;
    const sparse = new Float32Array(w * h);
    for (let y = 30; y < 42; y += 1) {
      for (let x = 32; x < 48; x += 1) sparse[y * w + x] = 1;
    }

    for (const r of [1, 1.5, 2, 2.5, 3, 4, 10]) {
      const got = dilateAlpha(sparse, w, h, r);
      const ref = bruteForceDilate(sparse, w, h, r);
      let maxDiff = 0;
      for (let i = 0; i < got.length; i += 1) {
        const d = Math.abs(got[i]! - ref[i]!);
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeLessThan(1e-5);
    }

    // 显式断言 r=3 为圆形而非方形：角点 (47+3, 41+3) 距离 sqrt(18)=4.2426 > 3.5，必为 0
    const d3 = dilateAlpha(sparse, w, h, 3);
    expect(d3[(41 + 3) * w + (47 + 3)]).toBe(0);
    // 正右方距离 3px 处权重为 3.5 - 3 = 0.5
    expect(d3[35 * w + (47 + 3)]).toBeCloseTo(0.5, 5);

    // 贴边形状（触及画布四边）与多阶半透明混合：验证裁剪边界钳位不丢像素
    const edgeAlpha = new Float32Array(w * h);
    edgeAlpha[0] = 1;
    edgeAlpha[w - 1] = 0.6;
    edgeAlpha[(h - 1) * w] = 0.4;
    edgeAlpha[(h - 1) * w + (w - 1)] = 0.8;
    const edgeGot = dilateAlpha(edgeAlpha, w, h, 3);
    const edgeRef = bruteForceDilate(edgeAlpha, w, h, 3);
    let edgeMax = 0;
    for (let i = 0; i < edgeGot.length; i += 1) edgeMax = Math.max(edgeMax, Math.abs(edgeGot[i]! - edgeRef[i]!));
    expect(edgeMax).toBeLessThan(1e-5);
  });

  it("applyGradientOverlay：1024-LUT 常规渐变 maxDiff <= 1，窄间距/硬切色标回退精确计算 maxDiff === 0", () => {
    const baseImg = makePatternRgba(96, 64);
    const placed: PlacedImage = { image: baseImg, frame: { x: 0, y: 0, width: 96, height: 64 } };
    const opts = { resolution: 72, globalAngle: 90 };

    // 1) 常规线性/径向/菱形/对称/角度渐变 + 乱序 stops + 非 0.5 midpoint + reverse（走 1024-LUT）
    const styles = ["linear", "radial", "diamond", "reflected", "angle"] as const;
    for (const style of styles) {
      const overlay: NonNullable<LayerEffectsInfo["gradientOverlay"]>[number] = {
        enabled: true,
        opacity: 0.85,
        angle: 37,
        scale: 1.1,
        reverse: style === "radial",
        type: style,
        gradient: {
          name: style,
          type: "solid",
          // 刻意乱序
          colorStops: [
            { color: { r: 20, g: 220, b: 120 }, location: 1, midpoint: 0.5 },
            { color: { r: 255, g: 80, b: 20 }, location: 0, midpoint: 0.5 },
            { color: { r: 60, g: 90, b: 255 }, location: 0.45, midpoint: 0.3 },
          ],
          opacityStops: [
            { opacity: 1, location: 1, midpoint: 0.5 },
            { opacity: 0.25, location: 0, midpoint: 0.5 },
          ],
        },
      };
      const got = applyEffects(placed, { gradientOverlay: [overlay] }, opts);
      const ref = refGradientOverlay(placed, overlay);
      expect(maxDifference(got.image, ref)).toBeLessThanOrEqual(1);
    }

    // 2) 硬切色标（minStopGap = 0 < 1/1024）与超窄间距（minStopGap = 0.0002 < 1/1024）必须回退精确路径，maxDiff === 0
    for (const gap of [0, 0.0002]) {
      const hardStep: NonNullable<LayerEffectsInfo["gradientOverlay"]>[number] = {
        enabled: true,
        opacity: 1,
        angle: 0,
        type: "linear",
        gradient: {
          name: "hard",
          type: "solid",
          colorStops: [
            { color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
            { color: { r: 255, g: 0, b: 0 }, location: 0.5, midpoint: 0.5 },
            { color: { r: 0, g: 0, b: 255 }, location: 0.5 + gap, midpoint: 0.5 },
            { color: { r: 0, g: 0, b: 255 }, location: 1, midpoint: 0.5 },
          ],
          opacityStops: [],
        },
      };
      const got = applyEffects(placed, { gradientOverlay: [hardStep] }, opts);
      const ref = refGradientOverlay(placed, hardStep);
      expect(maxDifference(got.image, ref)).toBe(0);
    }

    // 3) 仅 opacityStops 含窄间距也触发精确回退（maxDiff === 0）
    const hardOpacity: NonNullable<LayerEffectsInfo["gradientOverlay"]>[number] = {
      enabled: true,
      opacity: 1,
      angle: 90,
      type: "linear",
      gradient: {
        name: "hard-op",
        type: "solid",
        colorStops: [
          { color: { r: 255, g: 240, b: 40 }, location: 0, midpoint: 0.5 },
          { color: { r: 40, g: 200, b: 255 }, location: 1, midpoint: 0.5 },
        ],
        opacityStops: [
          { opacity: 0.1, location: 0, midpoint: 0.5 },
          { opacity: 0.1, location: 0.4, midpoint: 0.5 },
          { opacity: 1.0, location: 0.4002, midpoint: 0.5 },
          { opacity: 1.0, location: 1, midpoint: 0.5 },
        ],
      },
    };
    const gotOp = applyEffects(placed, { gradientOverlay: [hardOpacity] }, opts);
    const refOp = refGradientOverlay(placed, hardOpacity);
    expect(maxDifference(gotOp.image, refOp)).toBe(0);
  });

  it("image-ops 与 pixels.crop 行拷贝/4标量展开与旋转读写保持 0 误差", () => {
    const src = makePatternRgba(23, 19);
    // 越界裁剪（负坐标 + 右下越界）
    const c1 = crop(src, { x: -4, y: -3, width: 30, height: 25 });
    const c2 = cropRect(src, { x: -4, y: -3, width: 30, height: 25 });
    expect(maxDifference(c1, c2)).toBe(0);
    expect(c1.data[(3 * 30 + 4) * 4]).toBe(src.data[0]);
    expect(c1.data[3]).toBe(0);

    // paste + cropRect 往返
    const canvas: Rgba = { width: 40, height: 35, data: new Uint8Array(40 * 35 * 4) };
    paste(canvas, src, 5, 7);
    expect(maxDifference(cropRect(canvas, { x: 5, y: 7, width: 23, height: 19 }), src)).toBe(0);

    // 旋转帧写回 + 抽取往返
    const atlas: Rgba = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) };
    const rect = { x: 10, y: 12, width: 23, height: 19 };
    writeFrame(atlas, rect, true, src);
    const extracted = extractFrame(atlas, rect, true);
    expect(maxDifference(extracted, src)).toBe(0);

    // 双线性放大（unrolled 4-scalar）与区域平均缩小：不越界且保角点/透明度
    const up = resize(src, 46, 38);
    expect(up.width).toBe(46);
    expect(up.height).toBe(38);
    expect(up.data[0]).toBe(src.data[0]);
    expect(up.data[3]).toBe(src.data[3]);
    const down = resize(src, 11, 9);
    expect(down.width).toBe(11);
    expect(down.height).toBe(9);
  });

  it("convert.ts 预编译通配符规则、缓存位图字码点表与单次 trimPlaced 语义完全一致", async () => {
    const solid = (w: number, h: number, rgba: [number, number, number, number]) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i += 1) data.set(rgba, i * 4);
      return { width: w, height: h, data };
    };
    const psd = {
      width: 200,
      height: 120,
      children: [
        {
          name: "fnt_num",
          children: [
            { name: "0", left: 0, top: 0, right: 12, bottom: 16, imageData: solid(12, 16, [255, 255, 255, 255]) },
            { name: "1", left: 16, top: 0, right: 28, bottom: 16, imageData: solid(12, 16, [255, 255, 255, 255]) },
          ],
        } as unknown as Layer,
        {
          name: "组A",
          children: [
            { name: "tile_1", left: 0, top: 0, right: 20, bottom: 20, imageData: solid(20, 20, [255, 0, 0, 255]) },
            { name: "tile_2", left: 24, top: 0, right: 44, bottom: 20, imageData: solid(20, 20, [0, 255, 0, 255]) },
          ],
        } as unknown as Layer,
        {
          name: "lbl_ok @fnt=num",
          left: 0,
          top: 40,
          right: 80,
          bottom: 60,
          text: { text: "01 10", style: { fontSize: 16 } },
        } as unknown as Layer,
        {
          name: "lbl_miss @fnt=num",
          left: 0,
          top: 70,
          right: 80,
          bottom: 90,
          text: { text: "019", style: { fontSize: 16 } },
        } as unknown as Layer,
      ],
    } as Psd;

    const res = await convertPsd(psd, {
      name: "rules_font",
      layerNames: {
        "组A/tile_*": "@unique",
        "组A/tile_2": "special_tile",
      },
    });
    const group = res.project.root.children.find((n) => n.name === "组A");
    expect(group?.children.map((c) => c.name)).toEqual(["tile_1", "special_tile"]);
    // 仅 lbl_miss 报告缺少字符 9，lbl_ok 无告警
    expect(res.warnings.some((w) => w.includes("lbl_miss") && w.includes("9"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("lbl_ok"))).toBe(false);
  });

  it("boxBlur3 行主序双缓冲在 dropShadow 烘焙中与原逐列参考实现完全 0 误差", () => {
    const refBoxBlurAxis = (input: Float32Array, width: number, height: number, radius: number, horizontal: boolean): Float32Array => {
      const out = new Float32Array(width * height);
      const lines = horizontal ? height : width;
      const length = horizontal ? width : height;
      const size = radius * 2 + 1;
      for (let line = 0; line < lines; line += 1) {
        const at = (i: number) => (horizontal ? line * width + i : i * width + line);
        let sum = 0;
        for (let i = -radius; i <= radius; i += 1) sum += i >= 0 && i < length ? input[at(i)] ?? 0 : 0;
        for (let i = 0; i < length; i += 1) {
          out[at(i)] = sum / size;
          const add = i + radius + 1;
          const remove = i - radius;
          sum += (add < length ? input[at(add)] ?? 0 : 0) - (remove >= 0 ? input[at(remove)] ?? 0 : 0);
        }
      }
      return out;
    };

    const src = makePatternRgba(36, 28);
    const placed: PlacedImage = { image: src, frame: { x: 20, y: 20, width: 36, height: 28 } };
    const shadowSize = 8;
    const shadowDist = 5;
    const got = applyEffects(
      placed,
      {
        dropShadow: [{
          enabled: true,
          color: { r: 20, g: 30, b: 40 },
          opacity: 0.75,
          angle: 120,
          useGlobalLight: false,
          distance: { units: "Pixels", value: shadowDist },
          size: { units: "Pixels", value: shadowSize },
          choke: { units: "Pixels", value: 0 },
        }],
      },
      { resolution: 72, globalAngle: 120 },
    );

    // 独立用原 boxBlurAxis 复现 dropShadow 像素并对比
    const pad = Math.ceil(shadowSize + shadowDist + 2);
    const w = src.width + pad * 2;
    const h = src.height + pad * 2;
    const shape = new Float32Array(w * h);
    for (let y = 0; y < src.height; y += 1) {
      for (let x = 0; x < src.width; x += 1) {
        shape[(y + pad) * w + (x + pad)] = src.data[(y * src.width + x) * 4 + 3]! / 255;
      }
    }
    let cur: Float32Array = shape;
    const blurR = Math.max(1, Math.round(shadowSize / 2));
    for (let p = 0; p < 3; p += 1) {
      cur = refBoxBlurAxis(cur, w, h, blurR, true);
      cur = refBoxBlurAxis(cur, w, h, blurR, false);
    }
    const rad = (120 * Math.PI) / 180;
    const ix = Math.round(-Math.cos(rad) * shadowDist);
    const iy = Math.round(Math.sin(rad) * shadowDist);
    const shifted = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) {
      const sy = y - iy;
      if (sy < 0 || sy >= h) continue;
      for (let x = 0; x < w; x += 1) {
        const sx = x - ix;
        if (sx < 0 || sx >= w) continue;
        shifted[y * w + x] = cur[sy * w + sx]!;
      }
    }
    const res = new Float32Array(w * h * 4);
    const rgb = [20 / 255, 30 / 255, 40 / 255] as const;
    for (let i = 0; i < w * h; i += 1) {
      const a = Math.min(1, shifted[i]! * 0.75);
      if (a <= 0) continue;
      res[i * 4] = rgb[0] * a;
      res[i * 4 + 1] = rgb[1] * a;
      res[i * 4 + 2] = rgb[2] * a;
      res[i * 4 + 3] = a;
    }
    for (let y = 0; y < src.height; y += 1) {
      for (let x = 0; x < src.width; x += 1) {
        const fi = (y * src.width + x) * 4;
        const a = src.data[fi + 3]! / 255;
        if (a <= 0) continue;
        const ti = ((y + pad) * w + (x + pad)) * 4;
        const keep = 1 - a;
        res[ti] = (src.data[fi]! / 255) * a + res[ti]! * keep;
        res[ti + 1] = (src.data[fi + 1]! / 255) * a + res[ti + 1]! * keep;
        res[ti + 2] = (src.data[fi + 2]! / 255) * a + res[ti + 2]! * keep;
        res[ti + 3] = a + res[ti + 3]! * keep;
      }
    }
    const fullOut = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      const a = res[i * 4 + 3]!;
      if (a <= 0) continue;
      fullOut[i * 4] = Math.max(0, Math.min(255, Math.round((res[i * 4]! / a) * 255)));
      fullOut[i * 4 + 1] = Math.max(0, Math.min(255, Math.round((res[i * 4 + 1]! / a) * 255)));
      fullOut[i * 4 + 2] = Math.max(0, Math.min(255, Math.round((res[i * 4 + 2]! / a) * 255)));
      fullOut[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
    }
    // 裁出与 got.frame 相同区域进行 0 误差比对
    const offX = got.frame.x - (placed.frame.x - pad);
    const offY = got.frame.y - (placed.frame.y - pad);
    const refCropped = cropRect({ width: w, height: h, data: fullOut }, { x: offX, y: offY, width: got.image.width, height: got.image.height });
    expect(maxDifference(got.image, refCropped)).toBe(0);
  });
});
