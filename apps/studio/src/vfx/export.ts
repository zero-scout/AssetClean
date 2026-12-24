import { encodeWav, type ImmutableDryAudio, type StereoPcm } from "../audio/wav";
import { createId, safeFileStem, type StudioAnimation, type StudioAnimationFrame } from "../model";
import { atlasPlist, packAtlas } from "../tools/atlas";
import type { OutFile } from "../tools/download";
import { canvasToBlob, toPngBlob, type Pixels } from "../tools/image";
import { buildCocosAnimClipJson } from "../tools/spritesheet";
import { deriveSignalChain, getActiveTraits } from "./graph";
import type { ForgeGraphState, SkillBodyRecipe } from "./types";

/**
 * 把多帧 128×128 序列帧拼合成规则网格雪碧图（Sprite Sheet Pixels，纯像素拷贝，无 DOM 依赖）。
 */
export function composeSpriteSheetPixels(frames: Pixels[], colsOverride?: number): Pixels {
  if (frames.length === 0) {
    return { width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4) };
  }
  const cellW = frames[0]!.width;
  const cellH = frames[0]!.height;
  const cols = Math.max(1, colsOverride ?? Math.min(4, frames.length));
  const rows = Math.max(1, Math.ceil(frames.length / cols));
  const width = cols * cellW;
  const height = rows * cellH;
  const data = new Uint8ClampedArray(width * height * 4);

  const dstStride = width * 4;
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const dstX = col * cellW;
    const dstY = row * cellH;
    const copyW = Math.min(cellW, frame.width);
    const copyH = Math.min(cellH, frame.height);
    if (cols === 1 && copyW === frame.width && frame.width === width) {
      const totalBytes = copyH * dstStride;
      const srcSlice = totalBytes === frame.data.length ? frame.data : frame.data.subarray(0, totalBytes);
      data.set(srcSlice, dstY * dstStride);
      continue;
    }
    const srcStride = frame.width * 4;
    const rowBytes = copyW * 4;
    const dstColOff = dstX * 4;
    for (let y = 0; y < copyH; y += 1) {
      const srcStart = y * srcStride;
      const dstStart = (dstY + y) * dstStride + dstColOff;
      data.set(frame.data.subarray(srcStart, srcStart + rowBytes), dstStart);
    }
  }

  return { width, height, data };
}

/** 构造导出配方 JSON（方便存档与工程管线复现三层组合）。 */
export function buildSkillRecipeJson(
  recipe: SkillBodyRecipe,
  dryAudio: ImmutableDryAudio,
  graph: ForgeGraphState,
): string {
  const active = getActiveTraits(graph);
  const payload = {
    format: "assetclean/skill-vfx-recipe",
    version: 1,
    body: recipe,
    dryAudio: {
      id: dryAudio.id,
      name: dryAudio.name,
      source: dryAudio.source,
      durationSec: Number(dryAudio.durationSec.toFixed(3)),
      sampleRate: dryAudio.sampleRate,
      impactTimeSec: Number(dryAudio.impactTimeSec.toFixed(3)),
      fingerprint: dryAudio.fingerprint,
      description: dryAudio.description,
    },
    activeTraits: active.map((t) => ({
      id: t.id,
      intensity: t.intensity,
      injectedElement: t.injectedElement,
      elementIntensity: t.injectedElement ? graph.elements[t.injectedElement].intensity : null,
    })),
    signalChain: deriveSignalChain(recipe, dryAudio, graph),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** 构造可直接写入项目「资源 › 动画」或画布播放的 StudioAnimation。 */
export async function buildStudioAnimationFromVfx(
  recipe: SkillBodyRecipe,
  frames: Pixels[],
): Promise<StudioAnimation> {
  const stem = safeFileStem(recipe.name) || "skill_vfx";
  const studioFrames: StudioAnimationFrame[] = await Promise.all(
    frames.map(async (frame, index) => {
      const blob = await toPngBlob(frame);
      return {
        id: createId("frame"),
        name: `${stem}_${String(index + 1).padStart(3, "0")}.png`,
        width: frame.width,
        height: frame.height,
        blob,
        previewUrl: URL.createObjectURL(blob),
      };
    }),
  );
  const atlas = packAtlas(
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
    name: recipe.name,
    fps: recipe.fps,
    loop: "loop",
    width: frames[0]?.width ?? 128,
    height: frames[0]?.height ?? 128,
    frames: studioFrames,
    plist: atlasPlist(atlas, `${stem}_atlas.png`),
    createdAt: Date.now(),
  };
}

/** 把合成好的 StereoPcm 封装为 WAV File，可直接写入项目「资源 › 声音」。 */
export function buildWavFileFromPcm(name: string, pcm: StereoPcm): File {
  const stem = safeFileStem(name) || "skill_sfx";
  const wav = encodeWav(pcm);
  return new File([wav as BlobPart], `${stem}.wav`, { type: "audio/wav" });
}

/** 打包完整技能素材包（128×128 精灵图 + Cocos 图集/plist/anim.json + 合成 WAV + 原始干声 WAV + 节点配方 JSON）。 */
export async function buildVfxBundleFiles(
  recipe: SkillBodyRecipe,
  frames: Pixels[],
  audioPcm: StereoPcm,
  dryAudio: ImmutableDryAudio,
  graph: ForgeGraphState,
): Promise<OutFile[]> {
  const stem = safeFileStem(recipe.name) || "skill_vfx";
  const sheetPixels = composeSpriteSheetPixels(frames, 4);
  const sheetBlobPromise = toPngBlob(sheetPixels);

  const inputs = frames.map((frame, index) => ({
    name: `${stem}_${String(index + 1).padStart(3, "0")}`,
    pixels: frame,
    trim: true,
  }));
  const atlas = packAtlas(inputs, 2048, 2);
  const atlasPngName = `${stem}_atlas.png`;
  const [sheetBlob, atlasBlob] = await Promise.all([sheetBlobPromise, canvasToBlob(atlas.canvas)]);
  const plist = atlasPlist(atlas, atlasPngName);
  const animJson = buildCocosAnimClipJson(stem, recipe.fps, "loop", inputs.map((item) => item.name));

  const sfxWav = new Blob([encodeWav(audioPcm) as BlobPart], { type: "audio/wav" });
  const dryWav = new Blob([encodeWav(dryAudio) as BlobPart], { type: "audio/wav" });
  const recipeJson = buildSkillRecipeJson(recipe, dryAudio, graph);

  return [
    { name: `${stem}_spritesheet_128x128.png`, data: sheetBlob },
    { name: atlasPngName, data: atlasBlob },
    { name: `${stem}.plist`, data: plist },
    { name: `${stem}.anim.json`, data: animJson },
    { name: `${stem}_sfx.wav`, data: sfxWav },
    { name: `${stem}_dry.wav`, data: dryWav },
    { name: `${stem}_recipe.json`, data: recipeJson },
  ];
}
