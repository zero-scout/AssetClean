import { describe, expect, it, vi } from "vitest";
import {
  computePcmFingerprint,
  createImmutableDryAudio,
  decodeWav,
  encodeWav,
  extractWaveformPeaks,
  measurePcmStats,
  verifyDryAudioIntact,
} from "../src/audio/wav";
import {
  SFX_CATEGORIES,
  SFX_PRESETS,
  computeSkillMicroPitch,
  synthesizePresetSfx,
  synthesizeSkillDryAudio,
} from "../src/audio/sfx-library";
import { renderSfxPresetAudio } from "../src/audio/PresetSfxBrowser";
import {
  AUDIO_SLIDER_DEBOUNCE_MS,
  bakeAudioChain,
  createDebouncedAudioBaker,
  type AudioBakeRequest,
} from "../src/vfx/audio-dsp";
import { buildSkillRecipeJson, composeSpriteSheetPixels } from "../src/vfx/export";
import {
  applyConnection,
  buildBakeInputFromSignature,
  countActiveElementInjections,
  createDefaultGraphState,
  createFullComboGraphState,
  deriveBakeSignatures,
  deriveGraphEdges,
  derivePortLayoutSignature,
  deriveSignalChain,
  deriveWaveformColors,
  disconnectEdge,
  getActiveTraits,
  traitElementComboInfo,
  validateConnection,
} from "../src/vfx/graph";
import {
  bakeBodyFrames,
  bakeCompositeFrames,
  detectImportedSheetSpec,
  importSpriteSheetFrames,
  normalizeFramesToVfxSize,
  renderTraitPreviewPixels,
} from "../src/vfx/pixel-engine";
import { applyAiSkillRecipe, buildLocalSkillRecipe, SKILL_ARCHETYPES } from "../src/vfx/recipes";
import { ELEMENT_ORDER, TRAIT_ORDER, VFX_SIZE } from "../src/vfx/types";

function countOpaquePixels(data: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! > 0) count += 1;
  }
  return count;
}

function pixelChecksum(data: Uint8ClampedArray): number {
  let h = 2166136261;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data[i]!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function diffPixelCount(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      diff += 1;
    }
  }
  return diff;
}

describe("预设音效库与 WAV / PCM 编解码", () => {
  it("WAV 16-bit 立体声编解码往返精度正确，非法数据抛错，空缓冲不崩溃", () => {
    const sr = 22050;
    const len = 512;
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.6;
      right[i] = Math.cos((2 * Math.PI * 660 * i) / sr) * 0.5;
    }
    const wav = encodeWav({ sampleRate: sr, left, right });
    expect(wav.byteLength).toBe(44 + len * 4);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe("WAVE");

    const decoded = decodeWav(wav);
    expect(decoded.sampleRate).toBe(sr);
    expect(decoded.left.length).toBe(len);
    for (let i = 0; i < len; i += 1) {
      expect(Math.abs(decoded.left[i]! - left[i]!)).toBeLessThan(0.001);
      expect(Math.abs(decoded.right[i]! - right[i]!)).toBeLessThan(0.001);
    }

    // 边界：空缓冲
    const emptyWav = encodeWav({ sampleRate: sr, left: new Float32Array(0), right: new Float32Array(0) });
    const emptyDecoded = decodeWav(emptyWav);
    expect(emptyDecoded.left.length).toBe(0);
    expect(extractWaveformPeaks(emptyDecoded, 32).every((v) => v === 0)).toBe(true);

    // 边界：截断、非法头、缺少 fmt 块、零采样率均抛错
    expect(() => decodeWav(new Uint8Array(10))).toThrow();
    expect(() => decodeWav(new Uint8Array(64))).toThrow();

    const noFmt = new Uint8Array(64);
    const dvNoFmt = new DataView(noFmt.buffer);
    noFmt.set([0x52, 0x49, 0x46, 0x46], 0);
    dvNoFmt.setUint32(4, 56, true);
    noFmt.set([0x57, 0x41, 0x56, 0x45], 8);
    noFmt.set([0x64, 0x61, 0x74, 0x61], 12);
    dvNoFmt.setUint32(16, 40, true);
    expect(() => decodeWav(noFmt)).toThrow(/fmt/);

    // 边界：data 块在 fmt 块之前也能正确解析
    const dataFirst = new Uint8Array(44 + 8);
    const dvDf = new DataView(dataFirst.buffer);
    dataFirst.set([0x52, 0x49, 0x46, 0x46], 0);
    dvDf.setUint32(4, 44, true);
    dataFirst.set([0x57, 0x41, 0x56, 0x45], 8);
    dataFirst.set([0x64, 0x61, 0x74, 0x61], 12);
    dvDf.setUint32(16, 8, true);
    dvDf.setInt16(20, 16384, true);
    dvDf.setInt16(22, -16384, true);
    dvDf.setInt16(24, 8192, true);
    dvDf.setInt16(26, -8192, true);
    dataFirst.set([0x66, 0x6d, 0x74, 0x20], 28);
    dvDf.setUint32(32, 16, true);
    dvDf.setUint16(36, 1, true);
    dvDf.setUint16(38, 2, true);
    dvDf.setUint32(40, 48000, true);
    dvDf.setUint32(44, 48000 * 4, true);
    dvDf.setUint16(48, 4, true);
    dvDf.setUint16(50, 16, true);
    const parsedDf = decodeWav(dataFirst);
    expect(parsedDf.sampleRate).toBe(48000);
    expect(parsedDf.left.length).toBe(2);
    expect(parsedDf.left[0]).toBeCloseTo(0.5, 3);
    expect(parsedDf.right[0]).toBeCloseTo(-0.5, 3);

    // 边界：左右声道长度不一致时 createImmutableDryAudio 自动对齐，不导致 DSP 越界
    const aligned = createImmutableDryAudio({
      id: "mis",
      name: "mis",
      source: "upload",
      sampleRate: 44100,
      left: new Float32Array(120),
      right: new Float32Array(400),
      impactTimeSec: 0,
      description: "mismatch",
    });
    expect(aligned.left.length).toBe(120);
    expect(aligned.right.length).toBe(120);
    expect(() => bakeAudioChain(aligned, [], createDefaultGraphState().elements, 1)).not.toThrow();
  });

  it("computePcmFingerprint 对任意单采样微改动极其敏感", () => {
    const dry = createImmutableDryAudio({
      id: "test-dry",
      name: "test",
      source: "procedural",
      sampleRate: 22050,
      left: new Float32Array([0.1, -0.2, 0.3, -0.4]),
      right: new Float32Array([0.1, -0.2, 0.3, -0.4]),
      impactTimeSec: 0.01,
      description: "test",
    });
    expect(verifyDryAudioIntact(dry)).toBe(true);

    const mutated = new Float32Array(dry.left);
    mutated[2] = mutated[2]! + 0.0001;
    expect(computePcmFingerprint(mutated, dry.right)).not.toBe(dry.fingerprint);
  });

  it("预设音效库覆盖全部 5 大分类且 32 个预设均可合成有效非静音 WAV", () => {
    expect(SFX_PRESETS.length).toBeGreaterThanOrEqual(32);
    const ids = new Set(SFX_PRESETS.map((p) => p.id));
    expect(ids.size).toBe(SFX_PRESETS.length);
    for (const cat of SFX_CATEGORIES) {
      expect(SFX_PRESETS.filter((p) => p.category === cat.id).length).toBeGreaterThanOrEqual(6);
    }

    for (const preset of SFX_PRESETS) {
      // 使用 16kHz 加速 32 个预设全量核验
      const audio = synthesizePresetSfx(preset.id, { sampleRate: 16000 });
      expect(verifyDryAudioIntact(audio)).toBe(true);
      expect(audio.durationSec).toBeGreaterThan(0.1);
      const stats = measurePcmStats(audio);
      expect(stats.peak).toBeGreaterThan(0.15);
      expect(stats.peak).toBeLessThanOrEqual(1.01);
      expect(stats.rms).toBeGreaterThan(0.01);
      expect(Number.isFinite(stats.rms)).toBe(true);

      const wav = encodeWav(audio);
      expect(wav.byteLength).toBeGreaterThan(44);
    }
  });

  it("预设音效变调/变速与越界参数钳位稳定无 NaN", () => {
    const normal = synthesizePresetSfx("dimensional-slash", { sampleRate: 16000, pitchSemitones: 0, speed: 1 });
    const fastHigh = synthesizePresetSfx("dimensional-slash", { sampleRate: 16000, pitchSemitones: 7, speed: 1.5 });
    const extreme = synthesizePresetSfx("ui-click", { sampleRate: 16000, pitchSemitones: 99, speed: 0.01, gain: 99 });
    expect(fastHigh.durationSec).toBeLessThan(normal.durationSec * 0.75);
    expect(fastHigh.fingerprint).not.toBe(normal.fingerprint);
    const stats = measurePcmStats(extreme);
    expect(Number.isFinite(stats.peak)).toBe(true);
    expect(stats.peak).toBeLessThanOrEqual(1.01);
  });
});

describe("节点图拓扑约束与信号链推导", () => {
  it("严格禁止元素直连主体（正反拖线均被拦截）", () => {
    const state = createDefaultGraphState({ generatedTraits: true });
    for (const eid of ELEMENT_ORDER) {
      const forward = validateConnection({ kind: "element-out", nodeId: eid }, { kind: "body-in", nodeId: "body" }, state);
      expect(forward.valid).toBe(false);
      if (!forward.valid) expect(forward.code).toBe("element_cannot_connect_body");

      const reverse = validateConnection({ kind: "body-in", nodeId: "body" }, { kind: "element-out", nodeId: eid }, state);
      expect(reverse.valid).toBe(false);
      if (!reverse.valid) expect(reverse.code).toBe("element_cannot_connect_body");

      const applied = applyConnection({ kind: "element-out", nodeId: eid }, { kind: "body-in", nodeId: "body" }, state);
      expect(applied.ok).toBe(false);
    }
  });

  it("未生成特性时拒绝连线；批量生成后可多特性汇入主体并将元素注入特性菱形口", () => {
    const ungen = createDefaultGraphState({ generatedTraits: false });
    const tryTrait = validateConnection({ kind: "trait-out", nodeId: "afterimage" }, { kind: "body-in", nodeId: "body" }, ungen);
    expect(tryTrait.valid).toBe(false);
    if (!tryTrait.valid) expect(tryTrait.code).toBe("trait_not_generated");

    let graph = createDefaultGraphState({ generatedTraits: true });
    // 连入全部 4 个特性到主体同一输入口
    for (const tid of TRAIT_ORDER) {
      const res = applyConnection({ kind: "trait-out", nodeId: tid }, { kind: "body-in", nodeId: "body" }, graph);
      expect(res.ok).toBe(true);
      if (res.ok) graph = res.next;
    }
    expect(getActiveTraits(graph)).toHaveLength(4);

    // 将火元素注入残影拖尾菱形口 → 升级为炽焰回声
    const injectFire = applyConnection({ kind: "element-out", nodeId: "fire" }, { kind: "trait-in-diamond", nodeId: "afterimage" }, graph);
    expect(injectFire.ok).toBe(true);
    if (injectFire.ok) {
      graph = injectFire.next;
      expect(injectFire.summary).toContain("炽焰回声");
    }
    expect(countActiveElementInjections(graph)).toBe(1);
    expect(traitElementComboInfo("afterimage", "fire").title).toBe("炽焰回声");

    // 重复注入同元素拒绝；切换为冰元素替换成功
    const dup = validateConnection({ kind: "element-out", nodeId: "fire" }, { kind: "trait-in-diamond", nodeId: "afterimage" }, graph);
    expect(dup.valid).toBe(false);
    if (!dup.valid) expect(dup.code).toBe("duplicate");

    const switchIce = applyConnection({ kind: "element-out", nodeId: "ice" }, { kind: "trait-in-diamond", nodeId: "afterimage" }, graph);
    expect(switchIce.ok).toBe(true);
    if (switchIce.ok) graph = switchIce.next;
    expect(graph.traits.afterimage.injectedElement).toBe("ice");

    // 边推导与断线
    const edges = deriveGraphEdges(graph);
    expect(edges.filter((e) => e.kind === "trait-to-body")).toHaveLength(4);
    expect(edges.filter((e) => e.kind === "element-to-trait")).toHaveLength(1);

    graph = disconnectEdge("elem:ice->afterimage", graph);
    expect(graph.traits.afterimage.injectedElement).toBeNull();
    graph = disconnectEdge("trait:glitch", graph);
    expect(getActiveTraits(graph)).toHaveLength(3);
  });

  it("三层完全体信号链与动态波形配色正确派生", () => {
    const recipe = buildLocalSkillRecipe("次元斩击");
    const dry = synthesizeSkillDryAudio({
      skillName: recipe.name,
      presetId: recipe.dryPresetId,
      description: recipe.dryDescription,
      seed: recipe.seed,
    });
    const bare = createDefaultGraphState({ generatedTraits: true });
    expect(deriveSignalChain(recipe, dry, bare)).toHaveLength(1);
    expect(deriveWaveformColors(bare)).toEqual(["#64748b", "#94a3b8"]);

    const full = createFullComboGraphState();
    const chain = deriveSignalChain(recipe, dry, full);
    expect(chain).toHaveLength(5);
    expect(chain[0]!.layer).toBe("dry");
    expect(chain[1]!.layer).toBe("element-trait");
    expect(chain[1]!.title).toBe("炽焰回声");
    expect(deriveWaveformColors(full)).toContain("#ff6b35");
  });
});

describe("128×128 像素特效引擎、增量烘焙与不可变干声 DSP 链", () => {
  it("8 种技能原型均可渲染非空 128×128 序列帧，AI 配方规整健壮", () => {
    for (const arch of SKILL_ARCHETYPES) {
      const recipe = applyAiSkillRecipe(
        {
          archetype: arch,
          frameCount: 10,
          fps: 14,
          impactFrame: 5,
          palette: { core: "#ffffff", mid: "#60a5fa", edge: "#1e3a8a", accent: "#c084fc" },
          dryPresetId: "dimensional-slash",
          dryDescription: "测试干声",
          sfxPrompt: "test dry",
        },
        `测试-${arch}`,
      );
      const frames = bakeBodyFrames(recipe);
      expect(frames).toHaveLength(10);
      expect(frames[0]!.width).toBe(VFX_SIZE);
      expect(frames[0]!.height).toBe(VFX_SIZE);
      const totalOpaque = frames.reduce((sum, f) => sum + countOpaquePixels(f.data), 0);
      expect(totalOpaque).toBeGreaterThan(2000);
      // 首帧（F1）不应为空白帧
      expect(countOpaquePixels(frames[0]!.data)).toBeGreaterThan(50);
    }
  });

  it("增量视觉烘焙不改动缓存主体基础帧，且每个特性与火元素注入均产生真实像素差异", () => {
    const recipe = buildLocalSkillRecipe("次元斩击");
    const baseFrames = bakeBodyFrames(recipe);
    const baseChecksums = baseFrames.map((f) => pixelChecksum(f.data));

    const state = createDefaultGraphState({ generatedTraits: true });
    // 裸主体（0 特性）应与 baseFrames 像素一致
    const bareBake = bakeCompositeFrames(baseFrames, recipe, [], state.elements);
    expect(bareBake.frames.map((f) => pixelChecksum(f.data))).toEqual(baseChecksums);

    // 逐个测试 4 个经典特性
    for (const tid of TRAIT_ORDER) {
      const oneTrait = [{ ...state.traits[tid], connectedToBody: true }];
      const res = bakeCompositeFrames(baseFrames, recipe, oneTrait, state.elements);
      const changed = res.frames.reduce((acc, f, idx) => acc + diffPixelCount(f.data, baseFrames[idx]!.data), 0);
      expect(changed).toBeGreaterThan(200);
    }

    // 对比纯残影 vs 火元素注入残影（炽焰回声：红通道增强 + 热浮力变化）
    const plainAfterimage = bakeCompositeFrames(baseFrames, recipe, [{ ...state.traits.afterimage, connectedToBody: true, injectedElement: null }], state.elements);
    const fireAfterimage = bakeCompositeFrames(baseFrames, recipe, [{ ...state.traits.afterimage, connectedToBody: true, injectedElement: "fire" }], state.elements);
    const fireDiff = fireAfterimage.frames.reduce((acc, f, idx) => acc + diffPixelCount(f.data, plainAfterimage.frames[idx]!.data), 0);
    expect(fireDiff).toBeGreaterThan(400);

    // 三层完全体烘焙后，原始 baseFrames 必须 100% 字节未被污染
    const full = createFullComboGraphState();
    const fullBake = bakeCompositeFrames(baseFrames, recipe, getActiveTraits(full), full.elements);
    expect(fullBake.frames).toHaveLength(recipe.frameCount);
    expect(baseFrames.map((f) => pixelChecksum(f.data))).toEqual(baseChecksums);

    // 特性卡片 48×48 预览图在注入元素前后有明显变化
    const pPlain = renderTraitPreviewPixels("afterimage", null);
    const pFire = renderTraitPreviewPixels("afterimage", "fire");
    expect(diffPixelCount(pPlain.data, pFire.data)).toBeGreaterThan(50);

    // 雪碧图拼接与非 128 尺寸帧规范化
    const sheet = composeSpriteSheetPixels(fullBake.frames, 4);
    expect(sheet.width).toBe(512);
    expect(sheet.height).toBe(384);
    const small = { width: 32, height: 16, data: new Uint8ClampedArray(32 * 16 * 4).fill(255) };
    const normed = normalizeFramesToVfxSize([small]);
    expect(normed[0]!.width).toBe(128);
    expect(normed[0]!.height).toBe(128);
    expect(countOpaquePixels(normed[0]!.data)).toBeGreaterThan(4000);
  });

  it("核心约束：挂载任意特性与元素组合后，主体原始干声 PCM 100% 字节不变", () => {
    const recipe = buildLocalSkillRecipe("次元斩击");
    const dry = synthesizeSkillDryAudio({
      skillName: recipe.name,
      presetId: recipe.dryPresetId,
      description: recipe.dryDescription,
      seed: recipe.seed,
      sampleRate: 22050,
    });
    const origLeft = new Float32Array(dry.left);
    const origRight = new Float32Array(dry.right);
    const origFp = dry.fingerprint;

    const full = createFullComboGraphState();
    const dryOnly = bakeAudioChain(dry, [], full.elements, recipe.seed);
    expect(dryOnly.dryUnchanged).toBe(true);
    expect(dryOnly.pcm.left.length).toBe(dry.left.length);

    // 单个特性逐一验证均有真实声学输出改变，同时干声零改动
    const singleFingerprints = new Set<string>();
    for (const tid of TRAIT_ORDER) {
      const one = bakeAudioChain(dry, [{ ...full.traits[tid], connectedToBody: true, injectedElement: null }], full.elements, recipe.seed);
      expect(one.dryUnchanged).toBe(true);
      expect(verifyDryAudioIntact(dry)).toBe(true);
      const outFp = computePcmFingerprint(one.pcm.left, one.pcm.right);
      expect(outFp).not.toBe(origFp);
      singleFingerprints.add(outFp);
      const stats = measurePcmStats(one.pcm);
      expect(stats.peak).toBeGreaterThan(0.15);
      expect(stats.peak).toBeLessThanOrEqual(1.01);
    }
    expect(singleFingerprints.size).toBe(4);

    // 三层完全体（4 特性 + 火注入残影）验证尾音延长、WAV 合法、干声逐采样比特不变
    const fullAudio = bakeAudioChain(dry, getActiveTraits(full), full.elements, recipe.seed);
    expect(fullAudio.dryUnchanged).toBe(true);
    expect(fullAudio.dryFingerprintBefore).toBe(origFp);
    expect(fullAudio.dryFingerprintAfter).toBe(origFp);
    expect(fullAudio.pcm.durationSec).toBeGreaterThan(dry.durationSec);
    expect(fullAudio.peaks.length).toBe(96);
    expect(fullAudio.dryPeaks.length).toBe(96);

    // 逐采样断言 dry.left / dry.right 零位变化
    for (let i = 0; i < origLeft.length; i += 1) {
      if (dry.left[i] !== origLeft[i] || dry.right[i] !== origRight[i]) {
        throw new Error(`Dry audio sample mutated at index ${i}`);
      }
    }

    // 验证四元素分别注入残影产生不同声学包
    const elemFps = new Set<string>();
    for (const eid of ELEMENT_ORDER) {
      const res = bakeAudioChain(
        dry,
        [{ ...full.traits.afterimage, connectedToBody: true, injectedElement: eid }],
        full.elements,
        recipe.seed,
      );
      expect(res.dryUnchanged).toBe(true);
      elemFps.add(computePcmFingerprint(res.pcm.left, res.pcm.right));
    }
    expect(elemFps.size).toBe(4);

    // 验证导出的 WAV 与配方 JSON 完整合法
    const wav = encodeWav(fullAudio.pcm);
    const decoded = decodeWav(wav);
    expect(decoded.left.length).toBe(fullAudio.pcm.left.length);

    const recipeJson = JSON.parse(buildSkillRecipeJson(recipe, dry, full));
    expect(recipeJson.format).toBe("assetclean/skill-vfx-recipe");
    expect(recipeJson.dryAudio.fingerprint).toBe(origFp);
    expect(recipeJson.activeTraits).toHaveLength(4);
    expect(recipeJson.signalChain).toHaveLength(5);
  });

  it("边界回归：全 16 种特性×元素声学差异、静音区零电弧噪点、单帧冲击帧不重复处理、雪碧图智能切片与预设精确重放", () => {
    const recipe = buildLocalSkillRecipe("次元斩击");
    const dry = synthesizeSkillDryAudio({
      skillName: recipe.name,
      presetId: recipe.dryPresetId,
      description: recipe.dryDescription,
      seed: recipe.seed,
      sampleRate: 16000,
    });
    const st = createDefaultGraphState({ generatedTraits: true });
    // 固定元素强度使 elBoost = 1.0，排除纯增益差，验证 4 特性 × 4 元素均有独立 DSP 分支（含 glitch × dark 虚空裂隙）
    const unitBoostIntensity = (1 - 0.75) / 0.35;
    for (const eid of ELEMENT_ORDER) st.elements[eid].intensity = unitBoostIntensity;

    for (const tid of TRAIT_ORDER) {
      const plain = bakeAudioChain(dry, [{ ...st.traits[tid], connectedToBody: true, injectedElement: null }], st.elements, recipe.seed);
      const plainFp = computePcmFingerprint(plain.pcm.left, plain.pcm.right);
      const fps = new Set<string>([plainFp]);
      for (const eid of ELEMENT_ORDER) {
        const baked = bakeAudioChain(dry, [{ ...st.traits[tid], connectedToBody: true, injectedElement: eid }], st.elements, recipe.seed);
        expect(baked.dryUnchanged).toBe(true);
        const fp = computePcmFingerprint(baked.pcm.left, baked.pcm.right);
        expect(fp).not.toBe(plainFp);
        fps.add(fp);
      }
      expect(fps.size).toBe(5);
    }

    // 静音段 glitch × lightning / ice 不得向死寂区域注入随机噼啪噪音
    const silent = createImmutableDryAudio({
      id: "silent",
      name: "silent",
      source: "upload",
      sampleRate: 22050,
      left: new Float32Array(11025),
      right: new Float32Array(11025),
      impactTimeSec: 0.2,
      description: "silence",
    });
    for (const eid of ["lightning", "ice"] as const) {
      const res = bakeAudioChain(silent, [{ ...st.traits.glitch, connectedToBody: true, injectedElement: eid }], st.elements, 42);
      expect(measurePcmStats(res.pcm).peak).toBe(0);
    }

    // 单帧导入精灵应用黑白冲击帧时，第 0 帧仅执行一次反相处理，与多帧场景的 impactFrame 逐像素完全一致
    const baseFrames = bakeBodyFrames(recipe);
    const multiHit = bakeCompositeFrames(baseFrames, recipe, [{ ...st.traits.hitstop, connectedToBody: true }], st.elements);
    const singleRecipe = { ...recipe, frameCount: 1, impactFrame: 0 };
    const singleBase = [baseFrames[recipe.impactFrame]!];
    const hit1 = bakeCompositeFrames(singleBase, singleRecipe, [{ ...st.traits.hitstop, connectedToBody: true }], st.elements);
    expect(pixelChecksum(hit1.frames[0]!.data)).toBe(pixelChecksum(multiHit.frames[recipe.impactFrame]!.data));

    // 雪碧图智能切片：
    // 1) 工坊导出的 512×384 透明 12 帧雪碧图 → 4×3、保留原透明通道、12 帧
    const exportedSheet = composeSpriteSheetPixels(baseFrames, 4);
    const exportedSpec = detectImportedSheetSpec(exportedSheet);
    expect(exportedSpec).toEqual({ cols: 4, rows: 3, cleanup: "none" });
    expect(importSpriteSheetFrames(exportedSheet).frames).toHaveLength(12);

    // 2) 单个 256×256 居中带暗色描边的透明精灵 → 识别为 1×1 单帧且不破坏暗色描边透明度
    const single256 = { width: 256, height: 256, data: new Uint8ClampedArray(256 * 256 * 4) };
    for (let y = 64; y < 192; y += 1) {
      for (let x = 64; x < 192; x += 1) {
        const idx = (y * 256 + x) * 4;
        single256.data[idx] = 16;
        single256.data[idx + 1] = 16;
        single256.data[idx + 2] = 24;
        single256.data[idx + 3] = 255;
      }
    }
    const singleImp = importSpriteSheetFrames(single256);
    expect(singleImp.cols).toBe(1);
    expect(singleImp.rows).toBe(1);
    expect(singleImp.cleanup).toBe("none");
    expect(singleImp.frames).toHaveLength(1);
    // 暗色描边中心像素保持不透明 (alpha === 255)，未被 blackToAlpha 误透明化
    expect(singleImp.frames[0]!.data[(64 * 128 + 64) * 4 + 3]).toBe(255);

    // 3) 真正的 256×256 2×2 四帧透明雪碧图（中线切缝干净）→ 识别为 2×2、4 帧
    const grid2x2 = { width: 256, height: 256, data: new Uint8ClampedArray(256 * 256 * 4) };
    for (let cellY = 0; cellY < 2; cellY += 1) {
      for (let cellX = 0; cellX < 2; cellX += 1) {
        for (let y = 32; y < 96; y += 1) {
          for (let x = 32; x < 96; x += 1) {
            const idx = ((cellY * 128 + y) * 256 + (cellX * 128 + x)) * 4;
            grid2x2.data[idx] = 255;
            grid2x2.data[idx + 1] = 120;
            grid2x2.data[idx + 2] = 40;
            grid2x2.data[idx + 3] = 255;
          }
        }
      }
    }
    const gridImp = importSpriteSheetFrames(grid2x2);
    expect(gridImp.cols).toBe(2);
    expect(gridImp.rows).toBe(2);
    expect(gridImp.frames).toHaveLength(4);

    // 4) 纯黑底 512×128 四帧光效条 → 4×1 且自动启用黑底转透明
    const blackStrip = { width: 512, height: 128, data: new Uint8ClampedArray(512 * 128 * 4) };
    for (let i = 3; i < blackStrip.data.length; i += 4) blackStrip.data[i] = 255;
    for (let c = 0; c < 4; c += 1) {
      for (let y = 40; y < 88; y += 1) {
        for (let x = 40; x < 88; x += 1) {
          const idx = (y * 512 + c * 128 + x) * 4;
          blackStrip.data[idx] = 255;
          blackStrip.data[idx + 1] = 200;
          blackStrip.data[idx + 2] = 80;
        }
      }
    }
    const stripImp = importSpriteSheetFrames(blackStrip);
    expect(stripImp.cols).toBe(4);
    expect(stripImp.rows).toBe(1);
    expect(stripImp.cleanup).toBe("black");
    expect(stripImp.frames).toHaveLength(4);

    // 预设音效库精确重放：与工坊合成输出逐采样一致（含 pitch / speed / drySeed / elementIntensities）
    const full = createFullComboGraphState();
    full.elements.fire.intensity = 0.45;
    const impactRatio = recipe.impactFrame / Math.max(1, recipe.frameCount - 1);
    const dryExact = synthesizeSkillDryAudio({
      skillName: recipe.name,
      presetId: recipe.dryPresetId,
      description: recipe.dryDescription,
      seed: recipe.seed,
      impactRatio,
      sampleRate: 16000,
    });
    const forgeBaked = bakeAudioChain(dryExact, getActiveTraits(full), full.elements, recipe.seed);
    const replayed = renderSfxPresetAudio(recipe.dryPresetId, {
      pitchSemitones: computeSkillMicroPitch(recipe.seed),
      speed: 1,
      sampleRate: 16000,
      vfxChain: {
        seed: recipe.seed,
        drySeed: recipe.seed,
        impactRatio,
        elementIntensities: { fire: 0.45 },
        traits: getActiveTraits(full).map((t) => ({ id: t.id, intensity: t.intensity, elementId: t.injectedElement })),
      },
    });
    expect(computePcmFingerprint(replayed.left, replayed.right)).toBe(computePcmFingerprint(forgeBaked.pcm.left, forgeBaked.pcm.right));
  });

  it("已接入滑条高频拖动防抖：视觉实时更新、音频合并单次烘焙；连线/断线/切干声/播放 flush 立即得到最新音频", () => {
    vi.useFakeTimers();
    try {
      const recipe = buildLocalSkillRecipe("次元斩击");
      const baseFrames = bakeBodyFrames(recipe);
      const dryA = synthesizeSkillDryAudio({
        skillName: recipe.name,
        presetId: recipe.dryPresetId,
        description: recipe.dryDescription,
        seed: recipe.seed,
        sampleRate: 16000,
      });
      const dryB = synthesizePresetSfx("greatsword-cleave", { sampleRate: 16000 });

      const makeReq = (graph: ReturnType<typeof createFullComboGraphState>, dry = dryA, seed = recipe.seed): AudioBakeRequest => {
        const { topologySignature, fullSignature } = deriveBakeSignatures(graph);
        const input = buildBakeInputFromSignature(fullSignature);
        return {
          dry,
          traits: input.traits,
          elements: input.elements,
          seed,
          topologySignature,
          fullSignature,
        };
      };

      // 1) 签名解耦校验：节点坐标移动与未接入元素滑条变化不改变拓扑与烘焙签名；非法签名容错
      const g0 = createFullComboGraphState();
      const sig0 = deriveBakeSignatures(g0);
      const gMoved = {
        ...g0,
        bodyPos: { x: 640, y: 260 },
        elements: { ...g0.elements, ice: { ...g0.elements.ice, intensity: 0.35, x: 250 } },
        traits: { ...g0.traits, afterimage: { ...g0.traits.afterimage, x: 90 } },
      };
      expect(deriveBakeSignatures(gMoved)).toEqual(sig0);
      expect(buildBakeInputFromSignature("unknown:bad:none:NaN|afterimage:NaN:fire:NaN").traits).toHaveLength(1);

      // 2) 初始化与 StrictMode 重复 render：仅烘焙 1 次
      let bakeCount = 0;
      const baker = createDebouncedAudioBaker({
        delayMs: AUDIO_SLIDER_DEBOUNCE_MS,
        bakeFn: (dry, traits, elements, seed) => {
          bakeCount += 1;
          return bakeAudioChain(dry, traits, elements, seed);
        },
      });
      const onFlushed = vi.fn();

      const req0 = makeReq(g0);
      const initSnap = baker.resolveRender(req0);
      expect(initSnap.pending).toBe(false);
      expect(bakeCount).toBe(1);
      // 模拟 StrictMode 二次 render + mount schedule：零重复烘焙
      expect(baker.resolveRender(req0).pending).toBe(false);
      baker.schedule(req0, onFlushed);
      expect(bakeCount).toBe(1);
      expect(onFlushed).not.toHaveBeenCalled();

      // 3) 连续高频拖动已接入特性滑条 + 已注入火元素滑条：期间 0 次音频 DSP，128×128 视觉实时变化
      let curGraph = g0;
      const visualChecksums = new Set<number>();
      for (let step = 1; step <= 8; step += 1) {
        curGraph = {
          ...curGraph,
          traits: {
            ...curGraph.traits,
            afterimage: { ...curGraph.traits.afterimage, intensity: Number((0.25 + step * 0.08).toFixed(2)) },
          },
          elements: {
            ...curGraph.elements,
            fire: { ...curGraph.elements.fire, intensity: Number((0.35 + step * 0.07).toFixed(2)) },
          },
        };
        const reqStep = makeReq(curGraph);
        // 视觉同步实时烘焙不滞后
        const vis = bakeCompositeFrames(baseFrames, recipe, reqStep.traits, reqStep.elements);
        visualChecksums.add(pixelChecksum(vis.frames[recipe.impactFrame]!.data));

        const snap = baker.resolveRender(reqStep);
        expect(snap.pending).toBe(true);
        baker.schedule(reqStep, onFlushed);
        vi.advanceTimersByTime(20);
      }
      expect(visualChecksums.size).toBeGreaterThan(2);
      expect(bakeCount).toBe(1);
      expect(onFlushed).not.toHaveBeenCalled();

      // 等待防抖到期：合并为单次音频 DSP 烘焙，且 PCM 与直算结果比特一致
      vi.advanceTimersByTime(AUDIO_SLIDER_DEBOUNCE_MS);
      expect(bakeCount).toBe(2);
      expect(onFlushed).toHaveBeenCalledTimes(1);
      const settledReq = makeReq(curGraph);
      const settledSnap = baker.resolveRender(settledReq);
      expect(settledSnap.pending).toBe(false);
      const directSettled = bakeAudioChain(dryA, settledReq.traits, settledReq.elements, recipe.seed);
      expect(computePcmFingerprint(settledSnap.result.pcm.left, settledSnap.result.pcm.right)).toBe(
        computePcmFingerprint(directSettled.pcm.left, directSettled.pcm.right),
      );

      // 4) 拖动滑条后在防抖窗口内立刻点击播放/导出（flush）：立即同步得到最新 PCM，且取消定时器不重复烘焙
      const dragForPlay = {
        ...curGraph,
        traits: {
          ...curGraph.traits,
          glitch: { ...curGraph.traits.glitch, intensity: 0.25 },
        },
      };
      const reqPlay = makeReq(dragForPlay);
      expect(baker.resolveRender(reqPlay).pending).toBe(true);
      baker.schedule(reqPlay, onFlushed);
      expect(bakeCount).toBe(2);

      const flushed = baker.flush(reqPlay);
      expect(flushed.pending).toBe(false);
      expect(bakeCount).toBe(3);
      expect(onFlushed).toHaveBeenCalledTimes(2);
      const directPlay = bakeAudioChain(dryA, reqPlay.traits, reqPlay.elements, recipe.seed);
      expect(computePcmFingerprint(flushed.result.pcm.left, flushed.result.pcm.right)).toBe(
        computePcmFingerprint(directPlay.pcm.left, directPlay.pcm.right),
      );
      // 定时器已取消，时间推进后不再二次烘焙；再次 flush 零开销
      vi.advanceTimersByTime(AUDIO_SLIDER_DEBOUNCE_MS * 2);
      expect(bakeCount).toBe(3);
      expect(baker.flush(reqPlay).result).toBe(flushed.result);
      expect(bakeCount).toBe(3);

      // 5) 滑条拖走又在防抖窗口内拖回原值：自动取消挂起定时器，0 次多余烘焙
      const dragAway = {
        ...dragForPlay,
        traits: { ...dragForPlay.traits, hitstop: { ...dragForPlay.traits.hitstop, intensity: 0.3 } },
      };
      baker.resolveRender(makeReq(dragAway));
      baker.schedule(makeReq(dragAway), onFlushed);
      baker.resolveRender(reqPlay);
      baker.schedule(reqPlay, onFlushed);
      vi.advanceTimersByTime(AUDIO_SLIDER_DEBOUNCE_MS * 2);
      expect(bakeCount).toBe(3);

      // 6) 挂起滑条防抖期间发生断线/连线/切干声：立刻同步烘焙且废止旧滑条定时器
      baker.resolveRender(makeReq(dragAway));
      baker.schedule(makeReq(dragAway), onFlushed);
      expect(bakeCount).toBe(3);

      // 6a) 断线（拓扑变更）→ 立即同步烘焙
      const disconnected = disconnectEdge("trait:glitch", dragAway);
      const reqDisc = makeReq(disconnected);
      const snapDisc = baker.resolveRender(reqDisc);
      expect(snapDisc.pending).toBe(false);
      expect(bakeCount).toBe(4);
      baker.schedule(reqDisc, onFlushed);
      vi.advanceTimersByTime(AUDIO_SLIDER_DEBOUNCE_MS * 2);
      expect(bakeCount).toBe(4);

      // 6b) 切换干声 → 立即同步烘焙
      const reqDryB = makeReq(disconnected, dryB);
      const snapDryB = baker.resolveRender(reqDryB);
      expect(snapDryB.pending).toBe(false);
      expect(bakeCount).toBe(5);
      expect(snapDryB.result.dryFingerprintAfter).toBe(dryB.fingerprint);
      baker.schedule(reqDryB, onFlushed);

      // 6c) 连线（重新接入 glitch）→ 立即同步烘焙
      const reconnected = applyConnection({ kind: "trait-out", nodeId: "glitch" }, { kind: "body-in", nodeId: "body" }, disconnected);
      expect(reconnected.ok).toBe(true);
      if (reconnected.ok) {
        const reqReconn = makeReq(reconnected.next, dryB);
        expect(baker.resolveRender(reqReconn).pending).toBe(false);
        expect(bakeCount).toBe(6);
        baker.schedule(reqReconn, onFlushed);

        // 7) 预提交 flush(freshReq)：在 React 尚未提交最新滑条 render 前即触发播放/松手，也能立即烘焙最新值且后续 render 零重复烘焙
        const preCommitGraph = {
          ...reconnected.next,
          traits: { ...reconnected.next.traits, starburst: { ...reconnected.next.traits.starburst, intensity: 0.35 } },
        };
        const reqPreCommit = makeReq(preCommitGraph, dryB);
        const preFlushed = baker.flush(reqPreCommit);
        expect(preFlushed.pending).toBe(false);
        expect(bakeCount).toBe(7);
        const directPreCommit = bakeAudioChain(dryB, reqPreCommit.traits, reqPreCommit.elements, recipe.seed);
        expect(computePcmFingerprint(preFlushed.result.pcm.left, preFlushed.result.pcm.right)).toBe(
          computePcmFingerprint(directPreCommit.pcm.left, directPreCommit.pcm.right),
        );
        // 后续 React render 与 schedule 命中缓存，零重复烘焙
        expect(baker.resolveRender(reqPreCommit).pending).toBe(false);
        baker.schedule(reqPreCommit, onFlushed);
        vi.advanceTimersByTime(AUDIO_SLIDER_DEBOUNCE_MS * 2);
        expect(bakeCount).toBe(7);

        // 8) 端口布局签名解耦：拖动滑条不改变端口几何签名；移动节点、连线或注入元素立即变化
        const layoutBefore = derivePortLayoutSignature(preCommitGraph);
        const sliderOnly = {
          ...preCommitGraph,
          elements: { ...preCommitGraph.elements, fire: { ...preCommitGraph.elements.fire, intensity: 0.4 } },
          traits: { ...preCommitGraph.traits, afterimage: { ...preCommitGraph.traits.afterimage, intensity: 0.25 } },
        };
        expect(derivePortLayoutSignature(sliderOnly)).toBe(layoutBefore);
        expect(derivePortLayoutSignature({ ...sliderOnly, bodyPos: { x: 600, y: 210 } })).not.toBe(layoutBefore);
        expect(derivePortLayoutSignature(disconnectEdge("trait:glitch", sliderOnly))).not.toBe(layoutBefore);

        // 9) 卸载 dispose() 彻底取消挂起定时器
        const pendingAfterReconn = {
          ...preCommitGraph,
          traits: { ...preCommitGraph.traits, starburst: { ...preCommitGraph.traits.starburst, intensity: 0.55 } },
        };
        const reqPending = makeReq(pendingAfterReconn, dryB);
        baker.resolveRender(reqPending);
        baker.schedule(reqPending, onFlushed);
        baker.dispose();
        const prevCalls = onFlushed.mock.calls.length;
        vi.advanceTimersByTime(AUDIO_SLIDER_DEBOUNCE_MS * 3);
        expect(bakeCount).toBe(7);
        expect(onFlushed.mock.calls.length).toBe(prevCalls);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
