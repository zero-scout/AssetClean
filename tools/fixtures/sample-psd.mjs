#!/usr/bin/env node
// 生成测试用 PSD：一个棋牌大厅风格的签到弹窗，覆盖一期所有命名规则。
//
//   node tools/fixtures/sample-psd.mjs <输出.psd> [v1|v2]
//
// v2 模拟美术改稿：标题改字、面板换色、删掉一枚金币、新增一个图标、开始按钮换色。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writePsd } from "ag-psd";

const W = 1280;
const H = 720;

// ---------- 像素绘制 ----------

function image(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function put(img, x, y, [r, g, b, a = 255]) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  img.data[i] = r;
  img.data[i + 1] = g;
  img.data[i + 2] = b;
  img.data[i + 3] = a;
}

function roundRect(width, height, radius, fill, border, borderWidth = 0) {
  const img = image(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = Math.max(radius - x - 0.5, x + 0.5 - (width - radius), 0);
      const dy = Math.max(radius - y - 0.5, y + 0.5 - (height - radius), 0);
      const dist = Math.hypot(dx, dy);
      if (dist > radius) continue;
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
      const inBorder = borderWidth > 0 && (edge < borderWidth || dist > radius - borderWidth);
      put(img, x, y, inBorder ? border : fill);
    }
  }
  return img;
}

function circle(size, fill, ring) {
  const img = image(size, size);
  const r = size / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r);
      if (d <= r) put(img, x, y, d > r - 4 && ring ? ring : fill);
    }
  }
  return img;
}

function gradient(width, height, top, bottom) {
  const img = image(width, height);
  for (let y = 0; y < height; y += 1) {
    const t = y / (height - 1);
    const color = top.map((value, index) => Math.round(value + (bottom[index] - value) * t));
    for (let x = 0; x < width; x += 1) put(img, x, y, color);
  }
  return img;
}

// 5x7 点阵，用来画数字字形和文字图层的预览像素
const DIGITS = {
  0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  x: ["00000", "00000", "10001", "01010", "00100", "01010", "10001"],
};

function glyph(char, scale, color) {
  const rows = DIGITS[char];
  const img = image(5 * scale, 7 * scale);
  rows.forEach((row, y) => [...row].forEach((bit, x) => {
    if (bit !== "1") return;
    for (let sy = 0; sy < scale; sy += 1) for (let sx = 0; sx < scale; sx += 1) put(img, x * scale + sx, y * scale + sy, color);
  }));
  return img;
}

/** 文字图层的预览像素：用色块代替真实字形，只要位置和尺寸对就行。 */
function textPreview(width, height, color) {
  const img = image(width, height);
  const charWidth = Math.max(4, Math.round(height * 0.8));
  for (let x0 = 0; x0 + charWidth <= width; x0 += charWidth + 4) {
    for (let y = Math.round(height * 0.15); y < Math.round(height * 0.85); y += 1) {
      for (let x = x0; x < x0 + charWidth; x += 1) put(img, x, y, color);
    }
  }
  return img;
}

function cross(size, color) {
  const img = image(size, size);
  for (let i = 0; i < size; i += 1) {
    for (let t = -3; t <= 3; t += 1) {
      put(img, i, i + t, color);
      put(img, i, size - 1 - i + t, color);
    }
  }
  return img;
}

function overlay(base, top, x, y) {
  for (let ty = 0; ty < top.height; ty += 1) {
    for (let tx = 0; tx < top.width; tx += 1) {
      const i = (ty * top.width + tx) * 4;
      if (top.data[i + 3] > 0) put(base, x + tx, y + ty, [top.data[i], top.data[i + 1], top.data[i + 2], top.data[i + 3]]);
    }
  }
  return base;
}

// ---------- 图层 ----------

function raster(name, img, left, top, extra = {}) {
  return { name, left, top, right: left + img.width, bottom: top + img.height, imageData: img, ...extra };
}

function textLayer(name, text, left, top, width, height, { fontSize, color, align = "center", stroke, hidden = false }) {
  const layer = raster(name, textPreview(width, height, [...color, 255]), left, top, { hidden });
  layer.text = {
    text,
    transform: [1, 0, 0, 1, left + width / 2, top + height * 0.8],
    style: { font: { name: "MicrosoftYaHei" }, fontSize, fillColor: { r: color[0], g: color[1], b: color[2] } },
    paragraphStyle: { justification: align },
  };
  if (stroke) {
    layer.effects = {
      stroke: [{ enabled: true, present: true, size: { units: "Pixels", value: stroke.width }, position: "outside", fillType: "color", color: { r: stroke.color[0], g: stroke.color[1], b: stroke.color[2] }, opacity: 1 }],
    };
  }
  return layer;
}

export function buildSamplePsd(variant = "v1") {
  const v2 = variant === "v2";
  const panelFill = v2 ? [70, 40, 110, 255] : [48, 62, 120, 255];
  const panelBorder = v2 ? [255, 196, 90, 255] : [230, 190, 110, 255];
  const startColor = v2 ? [230, 120, 40, 255] : [46, 170, 90, 255];
  const gold = [255, 205, 60, 255];

  const popupX = 340;
  const popupY = 160;
  const popup = {
    name: "popup",
    opened: true,
    children: [
      raster("sp_panel #24", roundRect(600, 400, 28, panelFill, panelBorder, 6), popupX, popupY),
      textLayer("title", v2 ? "七日签到" : "每日签到", popupX + 180, popupY + 24, 240, 44, { fontSize: 36, color: [255, 233, 168], stroke: { width: 3, color: [107, 58, 0] } }),
      raster("coin", circle(64, gold, [200, 140, 20, 255]), popupX + 120, popupY + 120),
      ...(v2 ? [] : [raster("coin", circle(64, gold, [200, 140, 20, 255]), popupX + 416, popupY + 120)]),
      ...(v2 ? [raster("icon_new", roundRect(56, 56, 12, [90, 200, 255, 255]), popupX + 416, popupY + 124)] : []),
      {
        name: "btn_close",
        opened: true,
        children: [
          raster("normal", overlay(circle(56, [210, 60, 60, 255]), cross(28, [255, 255, 255, 255]), 14, 14), popupX + 560, popupY - 16),
          raster("pressed", overlay(circle(56, [150, 40, 40, 255]), cross(28, [230, 230, 230, 255]), 14, 14), popupX + 560, popupY - 16),
        ],
      },
      {
        name: "btn_start",
        opened: true,
        children: [
          raster("normal", roundRect(240, 72, 20, startColor, [255, 255, 255, 255], 3), popupX + 180, popupY + 300),
          textLayer("lbl_start", "开始游戏", popupX + 220, popupY + 316, 160, 40, { fontSize: 28, color: [255, 255, 255] }),
        ],
      },
      textLayer("gold_num @fnt=gold", "x12345", popupX + 220, popupY + 210, 160, 40, { fontSize: 32, color: [255, 205, 60] }),
      textLayer("tips", "这一层是隐藏的提示", popupX + 150, popupY + 260, 300, 24, { fontSize: 18, color: [200, 200, 200], hidden: true }),
      raster("keep_badge", circle(20, [255, 40, 40, 255]), popupX + 590, popupY - 12, { hidden: true }),
    ],
  };

  const fontGroup = {
    name: "fnt_gold",
    hidden: true,
    children: [..."0123456789x"].map((char, index) => raster(char, glyph(char, 4, gold), 40 + index * 26, 640 + (char === "x" ? 0 : 0))),
  };

  const background = gradient(W, H, [24, 30, 52], [60, 34, 70]);
  const composite = overlay(overlay(gradient(W, H, [24, 30, 52], [60, 34, 70]), roundRect(600, 400, 28, panelFill, panelBorder, 6), popupX, popupY), circle(64, gold), popupX + 120, popupY + 120);

  return {
    width: W,
    height: H,
    imageData: composite,
    imageResources: { resolutionInfo: { horizontalResolution: 72, horizontalResolutionUnit: "PPI", widthUnit: "Inches", verticalResolution: 72, verticalResolutionUnit: "PPI", heightUnit: "Inches" } },
    children: [
      raster("bg", background, 0, 0),
      raster("ref_guide", roundRect(200, 200, 0, [255, 0, 255, 120]), 20, 20),
      textLayer("// 设计说明", "注释", 20, 240, 80, 20, { fontSize: 16, color: [255, 255, 255] }),
      popup,
      fontGroup,
    ],
  };
}

export function writeSamplePsd(file, variant = "v1") {
  const bytes = writePsd(buildSamplePsd(variant), { generateThumbnail: false, noBackground: true });
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, variant = "v1"] = process.argv.slice(2);
  if (!file) {
    console.error("用法：node tools/fixtures/sample-psd.mjs <输出.psd> [v1|v2]");
    process.exit(2);
  }
  writeSamplePsd(file, variant);
  console.log(`已写入 ${file}（${variant}）`);
}
