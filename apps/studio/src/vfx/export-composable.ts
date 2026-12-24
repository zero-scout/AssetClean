// SPDX-License-Identifier: MIT

import { DEFAULT_SAMPLE_RATE, encodeWav, type StereoPcm } from "../audio/wav";
import {
  createId,
  safeFileStem,
  type AnimationLoopMode,
  type StudioAnimation,
  type StudioAnimationFrame,
} from "../model";
import type { AtlasFrame } from "../tools/atlas";
import type { OutFile } from "../tools/download";
import { trimTransparent, type Pixels } from "../tools/image";
import { buildCocosAnimClipJson } from "../tools/spritesheet";
import { composeSpriteSheetPixels } from "./export";
import {
  compileVfxGraphToProject,
  createRegistry,
  renderClipFrame,
  WHITE_BOX_PALETTE,
  type CompiledVfxProject,
  type VfxAssetRegistry,
  type VfxFile,
} from "./sdk/index";

function blendOverPixels(dst: Uint8ClampedArray, src: Uint8ClampedArray): void {
  const len = Math.min(dst.length, src.length);
  for (let i = 0; i < len; i += 4) {
    const sa = src[i + 3]!;
    if (sa === 0) continue;
    if (sa === 255 || dst[i + 3] === 0) {
      dst[i] = src[i]!;
      dst[i + 1] = src[i + 1]!;
      dst[i + 2] = src[i + 2]!;
      dst[i + 3] = sa;
      continue;
    }
    const a = sa / 255;
    const da = dst[i + 3]! / 255;
    const oa = a + da * (1 - a);
    const inv = 1 / oa;
    dst[i] = Math.round((src[i]! * a + dst[i]! * da * (1 - a)) * inv);
    dst[i + 1] = Math.round((src[i + 1]! * a + dst[i + 1]! * da * (1 - a)) * inv);
    dst[i + 2] = Math.round((src[i + 2]! * a + dst[i + 2]! * da * (1 - a)) * inv);
    dst[i + 3] = Math.round(oa * 255);
  }
}

/**
 * 按「底图(可选) -> 后景 -> 角色 -> 前景」顺序合并单帧 RGBA 像素（零 DOM 依赖，Node/Browser 通用）。
 */
export function mergeFrontBackAndCharacterFrame(
  front: Uint8ClampedArray,
  back: Uint8ClampedArray,
  width: number,
  height: number,
  characterPixels?: Uint8ClampedArray | Pixels | null,
  backdropPixels?: Uint8ClampedArray | Pixels | null,
): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  const extract = (v?: Uint8ClampedArray | Pixels | null) =>
    !v ? null : v instanceof Uint8ClampedArray ? v : v.data;
  const bg = extract(backdropPixels);
  const ch = extract(characterPixels);
  if (bg?.length) blendOverPixels(data, bg);
  if (back?.length) blendOverPixels(data, back);
  if (ch?.length) blendOverPixels(data, ch);
  if (front?.length) blendOverPixels(data, front);
  return { width, height, data };
}

/**
 * 以白模（mono 色板）渲染指定帧像素，剥离所有彩色色板绑定，供构图与节奏审视。
 */
export function renderWhiteBoxFramePixels(
  project: CompiledVfxProject | VfxFile,
  registry: VfxAssetRegistry = createRegistry(),
  frameIndex = 0,
): Pixels {
  const compiled =
    "graph" in project ? compileVfxGraphToProject(project, undefined, registry) : project;
  const whiteBoxProject: CompiledVfxProject = {
    ...compiled,
    layers: compiled.layers.map(layer => ({
      ...layer,
      paletteId: WHITE_BOX_PALETTE,
      elementPaletteId: null,
      traits: (layer.traits || []).map(t => ({ ...t, paletteId: null })),
    })),
  };
  const { width, height } = whiteBoxProject.stage;
  const { front, back } = renderClipFrame(whiteBoxProject, registry, frameIndex);
  return mergeFrontBackAndCharacterFrame(front, back, width, height);
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IEND_CRC32 = 0xae426082;

const PNG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Range(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = (PNG_CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  const writeTask = writer
    .write(bytes as Uint8Array<ArrayBuffer>)
    .then(() => writer.close());
  const [buf] = await Promise.all([new Response(cs.readable).arrayBuffer(), writeTask]);
  return new Uint8Array(buf);
}

/**
 * 轻量跨端无 DOM RGBA8 PNG 快速编码器（单遍 Sub 滤波 + 原生 CompressionStream("deflate")，零冗余拼接拷贝）。
 * 与 5 滤波暴力搜索相比提速 ~3–4×，且无损往返 RGBA 像素完全一致（maxDiff === 0）。
 */
export async function encodeSubPng(image: {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}): Promise<Uint8Array> {
  const { width, height, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || data.length !== width * height * 4) {
    throw new Error(`PNG 编码参数错误：${width}x${height}，数据长度 ${data.length}`);
  }

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * stride;
    const dstRow = y * (stride + 1);
    raw[dstRow] = 1; // Filter type 1: Sub
    raw[dstRow + 1] = data[srcRow]!;
    raw[dstRow + 2] = data[srcRow + 1]!;
    raw[dstRow + 3] = data[srcRow + 2]!;
    raw[dstRow + 4] = data[srcRow + 3]!;
    for (let x = 4; x < stride; x += 1) {
      raw[dstRow + 1 + x] = (data[srcRow + x]! - data[srcRow + x - 4]!) & 0xff;
    }
  }

  const compressed = await deflateZlib(raw);
  const idatLen = compressed.byteLength;
  const out = new Uint8Array(57 + idatLen);
  const view = new DataView(out.buffer);

  // PNG Signature (8 bytes)
  out.set(PNG_SIGNATURE, 0);

  // IHDR Chunk (25 bytes @ offset 8)
  view.setUint32(8, 13, false);
  out[12] = 0x49; // I
  out[13] = 0x48; // H
  out[14] = 0x44; // D
  out[15] = 0x52; // R
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  out[24] = 8; // bit depth
  out[25] = 6; // color type: RGBA
  out[26] = 0; // compression
  out[27] = 0; // filter
  out[28] = 0; // interlace
  view.setUint32(29, crc32Range(out, 12, 29), false);

  // IDAT Chunk (12 + idatLen bytes @ offset 33)
  view.setUint32(33, idatLen, false);
  out[37] = 0x49; // I
  out[38] = 0x44; // D
  out[39] = 0x41; // A
  out[40] = 0x54; // T
  out.set(compressed, 41);
  const idatCrcOff = 41 + idatLen;
  view.setUint32(idatCrcOff, crc32Range(out, 37, idatCrcOff), false);

  // IEND Chunk (12 bytes @ offset 45 + idatLen)
  const iendOff = idatCrcOff + 4;
  view.setUint32(iendOff, 0, false);
  out[iendOff + 4] = 0x49; // I
  out[iendOff + 5] = 0x45; // E
  out[iendOff + 6] = 0x4e; // N
  out[iendOff + 7] = 0x44; // D
  view.setUint32(iendOff + 8, IEND_CRC32, false);

  return out;
}

async function encodePixelsToPngBlob(pixels: Pixels): Promise<Blob> {
  const bytes = await encodeSubPng({
    width: Math.max(1, pixels.width),
    height: Math.max(1, pixels.height),
    data: pixels.data,
  });
  return new Blob([bytes as BlobPart], { type: "image/png" });
}

interface PureAtlasResult {
  pixels: Pixels;
  width: number;
  height: number;
  frames: AtlasFrame[];
  usage: number;
}

interface PackItem {
  name: string;
  pixels: Pixels;
  trimX: number;
  trimY: number;
  sourceW: number;
  sourceH: number;
}

function tryPackItems(items: PackItem[], size: number, padding: number) {
  const placed: Array<{ item: PackItem; x: number; y: number }> = [];
  let x = padding;
  let y = padding;
  let rowHeight = 0;
  for (const item of items) {
    const { width: w, height: h } = item.pixels;
    if (w + padding * 2 > size || h + padding * 2 > size) return null;
    if (x + w + padding > size) {
      x = padding;
      y += rowHeight + padding;
      rowHeight = 0;
    }
    if (y + h + padding > size) return null;
    placed.push({ item, x, y });
    x += w + padding;
    rowHeight = Math.max(rowHeight, h);
  }
  return { placed, usedHeight: y + rowHeight + padding };
}

function packPixelsAtlas(
  inputs: Array<{ name: string; pixels: Pixels; trim: boolean }>,
  maxSize = 2048,
  padding = 2,
): PureAtlasResult {
  const items: PackItem[] = inputs.map(input => {
    if (!input.trim) {
      return {
        name: input.name,
        pixels: input.pixels,
        trimX: 0,
        trimY: 0,
        sourceW: input.pixels.width,
        sourceH: input.pixels.height,
      };
    }
    const trimmed = trimTransparent(input.pixels);
    return {
      name: input.name,
      pixels: trimmed.pixels,
      trimX: trimmed.x,
      trimY: trimmed.y,
      sourceW: trimmed.sourceWidth,
      sourceH: trimmed.sourceHeight,
    };
  });

  const sorted = [...items].sort(
    (a, b) => b.pixels.height - a.pixels.height || b.pixels.width - a.pixels.width,
  );
  let size = 64;
  let packed: ReturnType<typeof tryPackItems> = null;
  while (size <= maxSize) {
    packed = tryPackItems(sorted, size, padding);
    if (packed) break;
    size *= 2;
  }
  if (!packed) {
    throw new Error(`${maxSize}×${maxSize} 放不下这些序列帧，请减小帧数或分辨率`);
  }

  let height = 64;
  while (height < packed.usedHeight) height *= 2;
  height = Math.min(height, size);

  const out = new Uint8ClampedArray(size * height * 4);
  let area = 0;
  const frames: AtlasFrame[] = packed.placed.map(({ item, x, y }) => {
    const { width: w, height: h, data: src } = item.pixels;
    for (let row = 0; row < h; row += 1) {
      const srcStart = row * w * 4;
      const dstStart = ((y + row) * size + x) * 4;
      out.set(src.subarray(srcStart, srcStart + w * 4), dstStart);
    }
    area += w * h;
    return {
      name: item.name,
      x,
      y,
      w,
      h,
      offsetX: item.trimX + w / 2 - item.sourceW / 2,
      offsetY: item.sourceH / 2 - (item.trimY + h / 2),
      sourceW: item.sourceW,
      sourceH: item.sourceH,
      trimX: item.trimX,
      trimY: item.trimY,
    };
  });

  // Restore original frame order in metadata while keeping packed rects
  const byName = new Map(frames.map(f => [f.name, f]));
  const orderedFrames = inputs.map(inp => byName.get(inp.name)!);

  return {
    pixels: { width: size, height, data: out },
    width: size,
    height,
    frames: orderedFrames,
    usage: area / (size * height),
  };
}

const xmlEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function buildAtlasPlist(atlas: PureAtlasResult, textureName: string): string {
  const framesXml = atlas.frames
    .map(
      frame => `\t\t<key>${xmlEscape(frame.name)}.png</key>
\t\t<dict>
\t\t\t<key>frame</key>
\t\t\t<string>{{${frame.x},${frame.y}},{${frame.w},${frame.h}}}</string>
\t\t\t<key>offset</key>
\t\t\t<string>{${frame.offsetX},${frame.offsetY}}</string>
\t\t\t<key>rotated</key>
\t\t\t<false/>
\t\t\t<key>sourceColorRect</key>
\t\t\t<string>{{${frame.trimX},${frame.trimY}},{${frame.w},${frame.h}}}</string>
\t\t\t<key>sourceSize</key>
\t\t\t<string>{${frame.sourceW},${frame.sourceH}}</string>
\t\t</dict>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>frames</key>
\t<dict>
${framesXml}
\t</dict>
\t<key>metadata</key>
\t<dict>
\t\t<key>format</key>
\t\t<integer>2</integer>
\t\t<key>realTextureFileName</key>
\t\t<string>${xmlEscape(textureName)}</string>
\t\t<key>size</key>
\t\t<string>{${atlas.width},${atlas.height}}</string>
\t\t<key>textureFileName</key>
\t\t<string>${xmlEscape(textureName)}</string>
\t</dict>
</dict>
</plist>
`;
}

/**
 * 纯内存构建 StudioAnimation（零 DOM Canvas 依赖，兼容浏览器与 Vitest）。
 */
export async function buildComposableStudioAnimation(
  name: string,
  fps: number,
  frames: Pixels[],
  loop: AnimationLoopMode = "loop",
): Promise<StudioAnimation> {
  const stem = safeFileStem(name) || "composable_vfx";
  const safeFps = Math.max(1, Math.round(fps || 24));
  const studioFrames: StudioAnimationFrame[] = await Promise.all(
    frames.map(async (frame, index) => {
      const blob = await encodePixelsToPngBlob(frame);
      const previewUrl = typeof URL?.createObjectURL === "function" ? URL.createObjectURL(blob) : undefined;
      return {
        id: createId("frame"),
        name: `${stem}_${String(index + 1).padStart(3, "0")}.png`,
        width: frame.width,
        height: frame.height,
        blob,
        ...(previewUrl ? { previewUrl } : {}),
      };
    }),
  );

  const atlas = packPixelsAtlas(
    frames.map((frame, index) => ({
      name: `${stem}_${String(index + 1).padStart(3, "0")}`,
      pixels: frame,
      trim: true,
    })),
    2048,
    2,
  );

  return {
    id: createId("anim"),
    name,
    fps: safeFps,
    loop,
    width: frames[0]?.width ?? 128,
    height: frames[0]?.height ?? 128,
    frames: studioFrames,
    plist: buildAtlasPlist(atlas, `${stem}_atlas.png`),
    createdAt: Date.now(),
  };
}

function buildUnitySpriteAnimJson(
  stem: string,
  fps: number,
  loop: AnimationLoopMode,
  sheetW: number,
  sheetH: number,
  cellW: number,
  cellH: number,
  cols: number,
  frameCount: number,
  atlas: PureAtlasResult,
): string {
  const frames = Array.from({ length: frameCount }, (_, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;
    const atlasFrame = atlas.frames[i];
    return {
      index: i,
      name: `${stem}_${String(i + 1).padStart(3, "0")}`,
      timeSec: Number((i / fps).toFixed(4)),
      sheetRect: { x, y, width: cellW, height: cellH },
      uvRect: {
        x: Number((x / sheetW).toFixed(6)),
        y: Number((1 - (y + cellH) / sheetH).toFixed(6)),
        width: Number((cellW / sheetW).toFixed(6)),
        height: Number((cellH / sheetH).toFixed(6)),
      },
      atlasRect: atlasFrame
        ? { x: atlasFrame.x, y: atlasFrame.y, width: atlasFrame.w, height: atlasFrame.h }
        : { x, y, width: cellW, height: cellH },
      pivot: { x: 0.5, y: 0.5 },
    };
  });

  const payload = {
    format: "assetclean/unity-sprite-anim",
    version: 1,
    name: stem,
    sampleRate: fps,
    loopTime: loop !== "once",
    wrapMode: loop === "once" ? "Once" : loop === "pingpong" ? "PingPong" : "Loop",
    durationSec: Number((frameCount / fps).toFixed(4)),
    spritesheetTexture: `${stem}_spritesheet.png`,
    atlasTexture: `${stem}_atlas.png`,
    spriteSize: { width: cellW, height: cellH },
    sheetSize: { width: sheetW, height: sheetH },
    columns: cols,
    rows: Math.max(1, Math.ceil(frameCount / cols)),
    frames,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function buildGodotSpriteFramesTres(
  stem: string,
  fps: number,
  loop: AnimationLoopMode,
  cellW: number,
  cellH: number,
  cols: number,
  frameCount: number,
  resourceDir = "",
): string {
  const safeAnim = stem.replace(/[^a-zA-Z0-9_-]/g, "_") || "vfx";
  const cleanDir = resourceDir.replace(/^res:\/\//i, "").replace(/^\/+/, "").replace(/\/+$/, "");
  const sheetResPath = cleanDir ? `res://${cleanDir}/${stem}_spritesheet.png` : `res://${stem}_spritesheet.png`;
  const loadSteps = 2 + frameCount;
  const subResources: string[] = [];
  const baseRefs: string[] = [];

  for (let i = 0; i < frameCount; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;
    const subId = `AtlasTexture_${i + 1}`;
    subResources.push(
      `[sub_resource type="AtlasTexture" id="${subId}"]\natlas = ExtResource("1_sheet")\nregion = Rect2(${x}, ${y}, ${cellW}, ${cellH})`,
    );
    baseRefs.push(`{\n"duration": 1.0,\n"texture": SubResource("${subId}")\n}`);
  }
  // Godot SpriteFrames 原生仅有 loop 布尔项；pingpong 模式自动追加回播帧序列以保持往返循环（AUDIT-P2-19）
  const frameRefs =
    loop === "pingpong" && frameCount > 2
      ? [...baseRefs, ...baseRefs.slice(1, -1).reverse()]
      : baseRefs;

  return `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]

[ext_resource type="Texture2D" path="${sheetResPath}" id="1_sheet"]

${subResources.join("\n\n")}

[resource]
animations = [{
"frames": [${frameRefs.join(", ")}],
"loop": ${loop !== "once" ? "true" : "false"},
"name": &"${safeAnim}",
"speed": ${fps}.0
}]
`;
}

function buildUnrealFlipbookJson(
  stem: string,
  fps: number,
  loop: AnimationLoopMode,
  sheetW: number,
  sheetH: number,
  cellW: number,
  cellH: number,
  cols: number,
  frameCount: number,
): string {
  const keyFrames = Array.from({ length: frameCount }, (_, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;
    return {
      frameIndex: i,
      spriteName: `${stem}_${String(i + 1).padStart(3, "0")}`,
      frameRun: 1,
      pixelRect: { x, y, width: cellW, height: cellH },
      uvRect: {
        u0: Number((x / sheetW).toFixed(6)),
        v0: Number((y / sheetH).toFixed(6)),
        u1: Number(((x + cellW) / sheetW).toFixed(6)),
        v1: Number(((y + cellH) / sheetH).toFixed(6)),
      },
    };
  });

  const payload = {
    format: "assetclean/unreal-paper2d-flipbook",
    version: 1,
    assetClass: "UPaperFlipbook",
    name: stem,
    framesPerSecond: fps,
    looping: loop !== "once",
    durationSec: Number((frameCount / fps).toFixed(4)),
    sourceTexture: `${stem}_spritesheet.png`,
    atlasTexture: `${stem}_atlas.png`,
    spriteDimension: { x: cellW, y: cellH },
    sheetDimension: { x: sheetW, y: sheetH },
    keyFrames,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export interface ComposableMultiEngineBundleInput {
  name: string;
  vfxFile: VfxFile | Record<string, unknown>;
  compositeFrames: Pixels[];
  frontFrames: Pixels[];
  backFrames: Pixels[];
  audioPcm?: StereoPcm | null;
  /** 可选 Godot 资源目录前缀（如 "vfx" -> "res://vfx/<stem>_spritesheet.png"），默认根目录。 */
  godotResourceDir?: string;
}

/**
 * 打包可组合像素 VFX 多引擎全量交付包（11 个文件：三套雪碧图 + 图集/plist + Cocos/Unity/Godot/Unreal 动画配置 + 音效 WAV + 源 .vfx.json）。
 */
export async function buildComposableMultiEngineBundle(
  input: ComposableMultiEngineBundleInput,
): Promise<OutFile[]> {
  const { name, vfxFile, compositeFrames, frontFrames, backFrames, audioPcm, godotResourceDir } = input;
  const stem = safeFileStem(name || (vfxFile as VfxFile)?.name || "composable_vfx") || "composable_vfx";

  const playback = (vfxFile as Partial<VfxFile>)?.playback;
  const fps = Math.max(1, Math.round(playback?.fps ?? 24));
  const modeStr = playback?.mode;
  const loop: AnimationLoopMode = modeStr === "oneshot" ? "once" : modeStr === "pingpong" ? "pingpong" : "loop";

  const cols = Math.max(1, Math.min(4, compositeFrames.length || 1));
  const compositeSheet = composeSpriteSheetPixels(compositeFrames, cols);
  const frontSheet = composeSpriteSheetPixels(frontFrames, cols);
  const backSheet = composeSpriteSheetPixels(backFrames, cols);

  const atlasInputs = compositeFrames.map((frame, index) => ({
    name: `${stem}_${String(index + 1).padStart(3, "0")}`,
    pixels: frame,
    trim: true,
  }));
  const atlas = packPixelsAtlas(atlasInputs, 2048, 2);
  const atlasPngName = `${stem}_atlas.png`;

  const [compositeBlob, frontBlob, backBlob, atlasBlob] = await Promise.all([
    encodePixelsToPngBlob(compositeSheet),
    encodePixelsToPngBlob(frontSheet),
    encodePixelsToPngBlob(backSheet),
    encodePixelsToPngBlob(atlas.pixels),
  ]);

  const plist = buildAtlasPlist(atlas, atlasPngName);
  const animJson = buildCocosAnimClipJson(
    stem,
    fps,
    loop,
    atlasInputs.map(item => item.name),
  );

  const cellW = compositeFrames[0]?.width ?? 128;
  const cellH = compositeFrames[0]?.height ?? 128;
  const frameCount = compositeFrames.length;

  const unityJson = buildUnitySpriteAnimJson(
    stem,
    fps,
    loop,
    compositeSheet.width,
    compositeSheet.height,
    cellW,
    cellH,
    cols,
    frameCount,
    atlas,
  );
  const godotTres = buildGodotSpriteFramesTres(stem, fps, loop, cellW, cellH, cols, frameCount, godotResourceDir);
  const unrealJson = buildUnrealFlipbookJson(
    stem,
    fps,
    loop,
    compositeSheet.width,
    compositeSheet.height,
    cellW,
    cellH,
    cols,
    frameCount,
  );

  const effectivePcm: StereoPcm =
    audioPcm && audioPcm.left.length > 0
      ? audioPcm
      : {
          sampleRate: DEFAULT_SAMPLE_RATE,
          left: new Float32Array(Math.round(DEFAULT_SAMPLE_RATE * 0.1)),
          right: new Float32Array(Math.round(DEFAULT_SAMPLE_RATE * 0.1)),
          durationSec: 0.1,
        };
  const wavBytes = encodeWav(effectivePcm);
  const wavBlob = new Blob([wavBytes as BlobPart], { type: "audio/wav" });
  const vfxJson = `${JSON.stringify(vfxFile, null, 2)}\n`;

  return [
    { name: `${stem}_spritesheet.png`, data: compositeBlob },
    { name: `${stem}_front_spritesheet.png`, data: frontBlob },
    { name: `${stem}_back_spritesheet.png`, data: backBlob },
    { name: atlasPngName, data: atlasBlob },
    { name: `${stem}.plist`, data: plist },
    { name: `${stem}.anim.json`, data: animJson },
    { name: `${stem}_unity_sprite_anim.json`, data: unityJson },
    { name: `${stem}_godot_spriteframes.tres`, data: godotTres },
    { name: `${stem}_unreal_flipbook.json`, data: unrealJson },
    { name: `${stem}_sfx.wav`, data: wavBlob },
    { name: `${stem}.vfx.json`, data: vfxJson },
  ];
}
