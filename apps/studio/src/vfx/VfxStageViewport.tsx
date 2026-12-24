import { Suspense, lazy, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { playStereoPcm, prepareAudioPlayback, type PlaybackHandle } from "../audio/playback";
import { extractWaveformPeaks, type StereoPcm } from "../audio/wav";
import { safeFileStem } from "../model";
import { downloadFiles } from "../tools/download";
import type { Pixels } from "../tools/image";
import { Icon } from "../ui/Icon";
import { ModalPortal } from "../ui/primitives/ModalPortal";
import { useDialogFocus } from "../ui/primitives/focus";
import { useTheme } from "../ui/theme";
import type { ComposableVfxBenchProps } from "./ComposableVfxBench";
import type { MutateVfxDoc, VfxFileDoc, VfxNotify, VfxWorkspaceAssets } from "./composable-graph";
import { buildWavFileFromPcm } from "./export";
import { buildComposableMultiEngineBundle, buildComposableStudioAnimation, mergeFrontBackAndCharacterFrame } from "./export-composable";
import { bakeVfxClipInSandbox } from "./sandbox-client";
import {
  STAGE_SCENES, WHITE_BOX_PALETTE, clamp, compileVfxGraphToProject, renderClip, renderClipAudio,
  renderStageBackdropAndCharacter, type CachedLayerResult, type CompiledVfxProject, type RenderClipResult,
} from "./sdk";
import type { CustomShapePreset } from "./SketchStudioModal";

const PresetSfxBrowser = lazy(() => import("../audio/PresetSfxBrowser"));

type LayerViewMode = "composite" | "front" | "back";
type CharMode = "none" | "dummy" | "swordsman";

interface StageSource {
  activePath: string;
  project: CompiledVfxProject | Error;
  assets: VfxWorkspaceAssets;
  whitebox: boolean;
}

type RenderedFrames = Omit<RenderClipResult, "telemetry">;
type AudioOverride = { activePath: string; audio: StereoPcm };

interface BakedOutput extends RenderedFrames {
  source: StageSource;
  compositeFrames: Pixels[];
  audioPcm: StereoPcm;
}

export function finishStageBake(source: StageSource, render: RenderedFrames, audio?: StereoPcm): BakedOutput {
  const { project } = source;
  if (project instanceof Error) throw project;
  const { width, height, frameCount, fps, frames } = render;
  const bytes = width * height * 4;
  if (width !== project.stage.width || height !== project.stage.height || bytes <= 0 ||
      frameCount !== project.clip.frameCount || fps !== project.clip.fps || frameCount <= 0 ||
      frames.length !== frameCount || frames.some(f => f.front.length !== bytes || f.back.length !== bytes)) {
    throw new Error("特效帧与当前工程不一致，请重新渲染。");
  }
  if (!audio || !audio.left.length || audio.left.length !== audio.right.length ||
      !Number.isFinite(audio.sampleRate) || audio.sampleRate <= 0 ||
      !Number.isFinite(audio.durationSec) || audio.durationSec <= 0) {
    throw new Error("未能生成完整的双声道音频，请重新渲染。");
  }
  const { sampleRate, left, right, durationSec } = audio;
  return {
    source, width, height, frameCount, fps, frames,
    compositeFrames: frames.map(fr => mergeFrontBackAndCharacterFrame(fr.front, fr.back, width, height)),
    audioPcm: { sampleRate, left, right, durationSec },
  };
}

// 按当次渲染输入的对象身份核对，A → B → A 也不能接收第一次 A 的延迟结果。
export function selectStageDelivery(source: StageSource, result: BakedOutput | null, preset: AudioOverride | null) {
  if (result?.source !== source) return null;
  const audioPcm = preset?.activePath === source.activePath ? preset.audio : result.audioPcm;
  return { baked: result, audioPcm };
}

interface StageBackdropFrame {
  backdrop: { width: number; height: number; data: Uint8ClampedArray };
  character: { width: number; height: number; data: Uint8ClampedArray };
}

const MAX_STAGE_SCENE_CACHE = 8;

function pixelsToImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  const buf =
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
      ? (data as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(data);
  return new ImageData(buf, width, height);
}

const CHAR_MODE_SHORT: Record<CharMode, string> = {
  none: "无角色",
  dummy: "木桩",
  swordsman: "剑士",
};

/**
 * Canonical render-affecting signature of a VfxFileDoc that deliberately strips UI-only
 * graph node (x, y) canvas coordinates and stage preview settings so dragging node cards
 * never triggers pixel/audio/sandbox rebakes.
 */
export function computeVfxRenderDocKey(doc: {
  id?: string;
  name?: string;
  playback?: { frames?: number; fps?: number; [key: string]: unknown };
  stage?: { width?: number; height?: number; [key: string]: unknown };
  graph?: {
    nodes?: Array<{ id: string; type: string; bypass?: boolean; data?: Record<string, unknown> }>;
    wires?: Array<{ id?: string; from: string; to: string; port: string }>;
    edges?: Array<{ id?: string; from: string; to: string; port: string }>;
  };
}): string {
  const rawWires = doc.graph?.wires ?? doc.graph?.edges ?? [];
  const nodes = (doc.graph?.nodes ?? []).map((n) => ({
    id: n.id,
    type: n.type,
    bypass: Boolean(n.bypass),
    data: n.data ?? null,
  }));
  const wires = rawWires.map((w) => {
    const raw = w as Record<string, unknown>;
    return {
      id: w.id ?? "",
      from: String(w.from ?? raw.fromNode ?? ""),
      to: String(w.to ?? raw.toNode ?? ""),
      port: String(w.port ?? raw.toPort ?? raw.fromPort ?? ""),
    };
  });
  return JSON.stringify({
    id: doc.id ?? "",
    name: doc.name ?? "",
    frames: doc.playback?.frames ?? 20,
    fps: doc.playback?.fps ?? 24,
    stageW: doc.stage?.width ?? 128,
    stageH: doc.stage?.height ?? 128,
    nodes,
    wires,
  });
}

/**
 * Strip all palette bindings to monochrome WHITE_BOX_PALETTE while matching
 * renderWhiteBoxFramePixels (export-composable.ts:83-91) so whitebox renders in a single pass.
 */
export function buildWhiteBoxProject(project: CompiledVfxProject): CompiledVfxProject {
  return {
    ...project,
    layers: project.layers.map((l) => ({
      ...l,
      paletteId: WHITE_BOX_PALETTE,
      elementPaletteId: null,
      traits: (l.traits || []).map((t) => ({ ...t, paletteId: null })),
    })),
  };
}

interface VfxStageViewportProps extends Pick<ComposableVfxBenchProps, "addAnimation" | "addAudio"> {
  doc: VfxFileDoc;
  mutateDoc: MutateVfxDoc;
  activePath: string;
  assets: VfxWorkspaceAssets;
  whitebox: boolean;
  notify: VfxNotify;
  busyLabel: string | null;
  setBusyLabel: (label: string | null) => void;
  sfxDrawerOpen: boolean;
  setSfxDrawerOpen: (open: boolean) => void;
  auditionRef: Ref<() => void>;
  children: ReactNode;
}

export function VfxStageViewport({
  doc, mutateDoc, activePath, assets, whitebox, notify, busyLabel, setBusyLabel,
  sfxDrawerOpen, setSfxDrawerOpen, addAnimation, addAudio, auditionRef, children,
}: VfxStageViewportProps) {
  const { customPalettes, customShapes, aiMetaAssets, registry, tenantAssets } = assets;
  const [theme] = useTheme();
  // Stage & audio state (active playback frame/progress stay in refs to avoid 24-60Hz React re-renders)
  const [playing, setPlaying] = useState(() => !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const [frameIdx, setFrameIdx] = useState(0);
  const [charMode, setCharMode] = useState<CharMode>("dummy");
  const [layerView, setLayerView] = useState<LayerViewMode>("composite");
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [overrideDry, setOverrideDry] = useState<AudioOverride | null>(null);

  const stageCanvasRef = useRef<HTMLCanvasElement>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);
  const wavePlayheadRef = useRef<HTMLDivElement>(null);
  const frameLabelRef = useRef<HTMLSpanElement>(null);
  const frameSliderRef = useRef<HTMLInputElement>(null);
  const playbackRef = useRef<PlaybackHandle | null>(null);
  const audioSessionIdRef = useRef(0);
  const liveFrameIdxRef = useRef(0);
  const audioProgressRef = useRef(0);
  const stageSceneCacheRef = useRef<Map<string, StageBackdropFrame[]>>(new Map());
  const lastPaintedStageRef = useRef<{ imgs: ImageData[]; idx: number } | null>(null);

  const drawerRef = useRef<HTMLDivElement>(null);
  useDialogFocus(drawerRef, () => setSfxDrawerOpen(false), sfxDrawerOpen);

  // Compile & Bake (local SDK for builtin/custom_shape/palette, OR isolated sandbox for AI JS plugins!)
  const customShapesMap = useMemo(() => {
    const map = new Map<string, CustomShapePreset>();
    for (const s of customShapes) map.set(s.id, s);
    return map;
  }, [customShapes]);

  const customAssetsSignature = useMemo(
    () =>
      JSON.stringify({
        palettes: customPalettes.map((p) => [p.id, p.colors]),
        shapes: customShapes.map((s) => [s.id, s.fps, s.frameCount, s.curves]),
        ai: aiMetaAssets.map(({ record }) => [record.kind, record.slug, record.updatedAt, record.payload]),
      }),
    [customPalettes, customShapes, aiMetaAssets],
  );

  // Decouple UI-only node (x, y) positions from compiledProject & referencedCustomJsAssets
  const renderDocKey = useMemo(() => computeVfxRenderDocKey(doc), [doc]);

  const compiledProject = useMemo(() => {
    try {
      return compileVfxGraphToProject(doc, customShapesMap as never);
    } catch {
      return new Error("无法编译当前特效。请检查节点参数和连线后再导出。");
    }
    // renderDocKey captures all render-affecting fields of doc while omitting node (x, y) positions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderDocKey, customShapesMap]);

  const referencedCustomJsAssets = useMemo(() => {
    const needed: Array<{ kind: string; id: string; code: string }> = [];
    const seen = new Set<string>();
    const addBySlug = (kind: string, slug: unknown) => {
      if (typeof slug !== "string" || !slug) return;
      const key = `${kind}:${slug}`;
      if (seen.has(key)) return;
      const rec = tenantAssets.find((a) => a.kind === kind && (a.slug === slug || a.id === slug) && a.verified);
      if (rec) {
        seen.add(key);
        needed.push({ kind: rec.kind, id: rec.slug, code: rec.payload });
      }
    };
    for (const n of doc.graph.nodes) {
      if (n.bypass) continue;
      if (n.type === "body" || n.type === "trait" || n.type === "element" || n.type === "texture") {
        addBySlug(n.type, n.data?.assetId);
      } else if (n.type === "ribbon") {
        addBySlug("texture", n.data?.brushId);
      }
    }
    return needed;
    // renderDocKey captures all node types/bypass/data fields without node (x, y) coordinates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderDocKey, tenantAssets]);

  const source = useMemo<StageSource>(
    () => ({ activePath, project: compiledProject, assets, whitebox }),
    [activePath, compiledProject, assets, whitebox],
  );
  const [completed, setCompleted] = useState<BakedOutput | null>(null);
  // 在渲染时就关停上一版预览和交付，不能等防抖计时器或沙箱返回再清空。
  const delivery = useMemo(() => selectStageDelivery(source, completed, overrideDry), [source, completed, overrideDry]);
  const baked = delivery?.baked ?? null;
  const pcm = delivery?.audioPcm;
  const peaks = useMemo(() => pcm ? extractWaveformPeaks(pcm, 52) : null, [pcm]);
  const currentDelivery = useRef(delivery);
  useLayoutEffect(() => {
    currentDelivery.current = delivery;
    return () => { currentDelivery.current = null; };
  }, [delivery]);
  const hasInitialBakeRef = useRef(false);
  const layerCacheRef = useRef<Map<string, CachedLayerResult>>(new Map());
  const layerCacheSigRef = useRef<string>(customAssetsSignature);

  useEffect(() => {
    let cancelled = false;
    const runBake = async () => {
      try {
        if (compiledProject instanceof Error) throw compiledProject;
        const renderProj = whitebox ? buildWhiteBoxProject(compiledProject) : compiledProject;
        let result: BakedOutput;
        if (referencedCustomJsAssets.length === 0) {
          if (layerCacheSigRef.current !== customAssetsSignature) {
            layerCacheRef.current.clear();
            layerCacheSigRef.current = customAssetsSignature;
          }
          const render = renderClip(renderProj as never, registry, layerCacheRef.current);
          result = finishStageBake(source, render, renderClipAudio(render, compiledProject, registry));
        } else {
          const sb = await bakeVfxClipInSandbox({
            project: renderProj as unknown as Record<string, unknown>,
            customPalettes, customShapes, customJsAssets: referencedCustomJsAssets, includeAudio: true,
          });
          if (cancelled) return;
          result = finishStageBake(source, sb, sb.audio);
        }
        hasInitialBakeRef.current = true;
        setCompleted(result);
      } catch (err) {
        if (cancelled) return;
        setCompleted(null);
        const label = referencedCustomJsAssets.length ? "沙箱烘焙失败" : "渲染失败";
        notify("warn", `${label}：${err instanceof Error ? err.message : String(err)}`);
      }
    };
    // 首次立即烘焙，后续高频滑条拖动做 90ms 防抖。
    const timer = window.setTimeout(() => void runBake(), hasInitialBakeRef.current ? 90 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, compiledProject, customAssetsSignature, customPalettes, customShapes, notify, referencedCustomJsAssets, registry, whitebox]);

  // Pre-build per-frame ImageData buffers using cached static stage backdrop + character RGBA buffers
  // so 24/60 FPS playback is a single ctx.putImageData with zero per-frame Uint8ClampedArray allocations.
  const stageSceneId = doc.stage?.scene || "cathedral";
  const stageTriggerFrame = doc.stage?.triggerFrame ?? 6;
  const showStage = !whitebox;

  const stageFrameImages = useMemo<ImageData[]>(() => {
    if (!baked || baked.frameCount <= 0 || typeof ImageData === "undefined") return [];
    const w = baked.width;
    const h = baked.height;
    const count = baked.frameCount;

    if (!showStage) {
      const out: ImageData[] = new Array(count);
      for (let f = 0; f < count; f++) {
        const wb = baked.compositeFrames[f];
        out[f] = wb ? pixelsToImageData(wb.data, wb.width, wb.height) : new ImageData(w, h);
      }
      return out;
    }

    const sceneCacheKey = `${stageSceneId}|${charMode}|${w}x${h}|${count}|${stageTriggerFrame}|1`;
    const sceneCache = stageSceneCacheRef.current;
    let stageFrames = sceneCache.get(sceneCacheKey);
    if (stageFrames) {
      sceneCache.delete(sceneCacheKey);
      sceneCache.set(sceneCacheKey, stageFrames);
    } else {
      stageFrames = new Array(count);
      for (let f = 0; f < count; f++) {
        stageFrames[f] = renderStageBackdropAndCharacter({
          width: w,
          height: h,
          sceneId: stageSceneId,
          character: charMode,
          frameIndex: f,
          frameCount: count,
          triggerFrame: stageTriggerFrame,
        });
      }
      if (sceneCache.size >= MAX_STAGE_SCENE_CACHE) {
        const oldest = sceneCache.keys().next().value;
        if (oldest !== undefined) sceneCache.delete(oldest);
      }
      sceneCache.set(sceneCacheKey, stageFrames);
    }

    const emptyBuf = layerView === "composite" ? null : new Uint8ClampedArray(w * h * 4);
    const out: ImageData[] = new Array(count);
    for (let f = 0; f < count; f++) {
      const fr = baked.frames[f];
      const bgAndChar = stageFrames[f]!;
      if (!fr) {
        out[f] = pixelsToImageData(bgAndChar.backdrop.data, w, h);
        continue;
      }
      const backBuf = layerView === "front" ? emptyBuf! : fr.back;
      const frontBuf = layerView === "back" ? emptyBuf! : fr.front;
      const merged = mergeFrontBackAndCharacterFrame(
        frontBuf,
        backBuf,
        w,
        h,
        charMode === "none" ? undefined : bgAndChar.character,
        bgAndChar.backdrop,
      );
      out[f] = pixelsToImageData(merged.data, merged.width, merged.height);
    }
    return out;
  }, [baked, showStage, charMode, layerView, stageSceneId, stageTriggerFrame]);

  const stageFrameImagesRef = useRef<ImageData[]>(stageFrameImages);
  stageFrameImagesRef.current = stageFrameImages;
  const bakedRef = useRef<BakedOutput | null>(baked);
  bakedRef.current = baked;
  const audioPlayingRef = useRef(audioPlaying);
  audioPlayingRef.current = audioPlaying;

  const paintStageAndHud = useCallback((idx: number, audioProg?: number, isAudioActive?: boolean) => {
    const b = bakedRef.current;
    const imgs = stageFrameImagesRef.current;
    const count = b?.frameCount ?? 0;
    const clampedIdx = count > 0 ? clamp(Math.floor(idx), 0, count - 1) : 0;
    liveFrameIdxRef.current = clampedIdx;

    const prevPainted = lastPaintedStageRef.current;
    const frameChanged = !prevPainted || prevPainted.imgs !== imgs || prevPainted.idx !== clampedIdx;

    if (frameChanged) {
      const canvas = stageCanvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const img = imgs[clampedIdx];
          if (img) {
            ctx.putImageData(img, 0, 0);
          } else {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }
        }
      }
      lastPaintedStageRef.current = { imgs, idx: clampedIdx };

      if (frameLabelRef.current) {
        frameLabelRef.current.textContent = b ? `F${clampedIdx + 1}/${count} · ${b.fps}fps` : "未生成";
      }

      if (frameSliderRef.current) {
        frameSliderRef.current.value = String(clampedIdx);
      }
    }

    if (wavePlayheadRef.current) {
      const useAudio = isAudioActive ?? audioPlayingRef.current;
      const prog =
        audioProg !== undefined
          ? audioProg
          : useAudio
            ? audioProgressRef.current
            : count > 0
              ? (clampedIdx + 0.5) / count
              : 0;
      const clampedProg = clamp(prog, 0, 1);
      wavePlayheadRef.current.style.transform = `translate3d(calc(${clampedProg * 100}% - ${clampedProg * 1.5}px), 0, 0)`;
    }
  }, []);

  // Reset frame position cleanly when switching clips
  useEffect(() => {
    liveFrameIdxRef.current = 0;
    setFrameIdx(0);
    setOverrideDry(null);
  }, [activePath]);

  // Sync imperative canvas & HUD whenever pre-built frames, paused frameIdx, or fps change
  useLayoutEffect(() => {
    const maxIdx = Math.max(0, (baked?.frameCount ?? 1) - 1);
    const targetIdx = playing ? clamp(liveFrameIdxRef.current, 0, maxIdx) : clamp(frameIdx, 0, maxIdx);
    lastPaintedStageRef.current = null;
    paintStageAndHud(targetIdx);
  }, [stageFrameImages, frameIdx, playing, baked, doc.playback.fps, paintStageAndHud]);

  // Single imperative rAF playback loop (zero React re-renders during active 24/60 FPS playback)
  useEffect(() => {
    if (!playing || !baked || baked.frameCount <= 1 || audioPlaying) return;
    const frameCount = baked.frameCount;
    const frameMs = 1000 / Math.max(1, baked.fps);
    const startFrame = clamp(liveFrameIdxRef.current, 0, frameCount - 1);
    let startMs = performance.now();
    let lastIdx = startFrame;
    let rafId = 0;

    const step = (now: number) => {
      const elapsed = now - startMs;
      if (elapsed < 0) startMs = now;
      const steps = Math.floor(Math.max(0, now - startMs) / frameMs);
      const nextIdx = (startFrame + steps) % frameCount;
      if (nextIdx !== lastIdx) {
        lastIdx = nextIdx;
        paintStageAndHud(nextIdx, undefined, false);
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [playing, baked, audioPlaying, paintStageAndHud]);

  // Draw static stereo DSP waveform bars (playhead animates imperatively via GPU transform ref)
  useLayoutEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const mid = h * 0.5;
    ctx.clearRect(0, 0, w, h);
    if (!peaks?.length) return;
    const barW = w / peaks.length;
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue(audioPlaying ? "--wave-playing" : "--wave-idle");
    for (let i = 0; i < peaks.length; i += 1) {
      const bh = Math.max(2, (peaks[i] ?? 0) * (h - 8));
      ctx.fillRect(i * barW + 0.5, mid - bh * 0.5, Math.max(1.5, barW - 1), bh);
    }
  }, [peaks, audioPlaying, theme]);

  useEffect(() => {
    return () => {
      audioSessionIdRef.current += 1;
      playbackRef.current?.stop();
      playbackRef.current = null;
    };
  }, []);

  const stopAudio = useCallback(() => {
    audioSessionIdRef.current += 1;
    const prev = playbackRef.current;
    playbackRef.current = null;
    prev?.stop();
    audioProgressRef.current = 0;
    setAudioPlaying(false);
    setFrameIdx(liveFrameIdxRef.current);
    paintStageAndHud(liveFrameIdxRef.current, undefined, false);
  }, [paintStageAndHud]);

  useLayoutEffect(() => {
    if (playbackRef.current) stopAudio();
  }, [pcm, stopAudio]);

  useEffect(() => {
    const hide = () => {
      if (!document.hidden) return;
      stopAudio();
      setPlaying(false);
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [stopAudio]);

  const triggerAudioPlay = () => {
    if (!pcm) return;
    stopAudio();
    prepareAudioPlayback();
    const sessionId = ++audioSessionIdRef.current;
    liveFrameIdxRef.current = 0;
    audioProgressRef.current = 0;
    setFrameIdx(0);
    setPlaying(true);
    setAudioPlaying(true);
    paintStageAndHud(0, 0, true);
    try {
      playbackRef.current = playStereoPcm(pcm, {
        volume: 0.9,
        onProgress: (r) => {
          if (audioSessionIdRef.current !== sessionId) return;
          audioProgressRef.current = r;
          const b = bakedRef.current;
          if (b && b.frameCount > 0 && r > 0) {
            const nextIdx = Math.min(b.frameCount - 1, Math.floor(r * pcm.durationSec * b.fps));
            paintStageAndHud(nextIdx, r, true);
          } else {
            paintStageAndHud(liveFrameIdxRef.current, r, true);
          }
        },
        onEnded: () => {
          if (audioSessionIdRef.current !== sessionId) return;
          playbackRef.current = null;
          audioProgressRef.current = 0;
          setAudioPlaying(false);
          setFrameIdx(liveFrameIdxRef.current);
          paintStageAndHud(liveFrameIdxRef.current, undefined, false);
        },
      });
    } catch (err) {
      if (audioSessionIdRef.current === sessionId) {
        playbackRef.current = null;
        audioProgressRef.current = 0;
        setAudioPlaying(false);
        paintStageAndHud(liveFrameIdxRef.current, undefined, false);
      }
      notify("warn", err instanceof Error ? err.message : "音频播放受限");
    }
  };

  useImperativeHandle(auditionRef, () => () => {
    setPlaying(true);
    triggerAudioPlay();
  });

  const handleCommitToProject = async () => {
    if (!delivery || (!addAnimation && !addAudio)) return;
    const { baked, audioPcm } = delivery;
    setBusyLabel("正在写入当前项目…");
    try {
      const stem = safeFileStem(doc.name) || "vfx_composable";
      const wavFile = addAudio ? buildWavFileFromPcm(`${stem}_sfx`, audioPcm) : null;
      if (addAnimation) {
        const anim = await buildComposableStudioAnimation(doc.name || "技能特效", baked.fps, baked.compositeFrames);
        if (currentDelivery.current !== delivery) {
          for (const frame of anim.frames) if (frame.previewUrl) URL.revokeObjectURL(frame.previewUrl);
          return;
        }
        addAnimation(anim, true);
      }
      if (addAudio && wavFile) {
        addAudio(wavFile, {
          name: `${doc.name || "技能特效"} (组合音效)`,
          kind: "sfx",
          durationSec: Number(audioPcm.durationSec.toFixed(2)),
        });
      }
      notify("ok", `已将「${doc.name}」的 128×128 序列帧与 DSP 音效写入当前项目`);
    } catch (err) {
      notify("warn", err instanceof Error ? err.message : "写入当前项目失败");
    } finally {
      setBusyLabel(null);
    }
  };

  const handleDownloadMultiEngine = async () => {
    if (!delivery) return;
    const { baked, audioPcm } = delivery;
    setBusyLabel("正在打包多引擎特效包…");
    try {
      const stem = safeFileStem(doc.name) || "vfx_composable";
      const frontPixels: Pixels[] = baked.frames.map((fr) => ({
        width: baked.width,
        height: baked.height,
        data: new Uint8ClampedArray(fr.front),
      }));
      const backPixels: Pixels[] = baked.frames.map((fr) => ({
        width: baked.width,
        height: baked.height,
        data: new Uint8ClampedArray(fr.back),
      }));
      const outFiles = await buildComposableMultiEngineBundle({
        name: doc.name || stem,
        vfxFile: doc,
        compositeFrames: baked.compositeFrames,
        frontFrames: frontPixels,
        backFrames: backPixels,
        audioPcm,
      });
      if (currentDelivery.current !== delivery) return;
      await downloadFiles(outFiles, `${stem}_multi_engine_vfx.zip`);
      notify("ok", `已打包下载 ${stem}_multi_engine_vfx.zip（Cocos / Unity / Godot / Unreal / WAV / .vfx.json）`);
    } catch (err) {
      notify("warn", err instanceof Error ? err.message : "打包导出失败");
    } finally {
      setBusyLabel(null);
    }
  };

  return (
    <>
      <aside className="avfx-right">
        <section className="avfx-card" data-vfx-tour="vfx-stage">
          <div className="avfx-card-head">
            <h3>
              <Icon name="play" size={13} />128×128 实时舞台
            </h3>
            <span ref={frameLabelRef} className="avfx-tag" />
          </div>

          <div className="avfx-stage-box">
            <canvas ref={stageCanvasRef} className="avfx-stage-canvas" width={128} height={128} />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="avfx-btn sm primary"
              disabled={!pcm}
              onClick={() => {
                if (audioPlaying) stopAudio();
                else triggerAudioPlay();
              }}
            >
              {audioPlaying ? "停止" : "同步播"}
            </button>
            <button
              type="button"
              className="avfx-btn sm"
              disabled={!baked}
              onClick={() => {
                const nextPlaying = !playing;
                stopAudio();
                if (!nextPlaying) setFrameIdx(liveFrameIdxRef.current);
                setPlaying(nextPlaying);
              }}
            >
              {playing ? "暂停" : "播放"}
            </button>
            <input
              ref={frameSliderRef}
              type="range"
              disabled={!baked}
              style={{ flex: 1, minWidth: 0 }}
              min={0}
              max={Math.max(0, (baked?.frameCount ?? 1) - 1)}
              defaultValue={0}
              onChange={(e) => {
                const next = Number(e.target.value);
                liveFrameIdxRef.current = next;
                stopAudio();
                setPlaying(false);
                setFrameIdx(next);
                paintStageAndHud(next, undefined, false);
              }}
              aria-label="帧进度"
            />
          </div>

          <details className="avfx-stage-params">
            <summary className="avfx-stage-params-summary">
              <span className="avfx-stage-params-title">
                <Icon name="settings" size={12} />
                <span>舞台参数</span>
              </span>
              <span className="avfx-stage-params-meta">
                {CHAR_MODE_SHORT[charMode]} · {doc.playback?.fps ?? 24}fps
              </span>
              <Icon name="chevronDown" size={12} className="avfx-stage-params-caret" />
            </summary>
            <div className="avfx-stage-params-body">
              <div className="avfx-field-row">
                <span>层级视图</span>
                <div className="avfx-seg">
                  {(
                    [
                      ["composite", "合成"],
                      ["front", "前景"],
                      ["back", "后景"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`avfx-seg-btn ${layerView === id ? "active" : ""}`}
                      onClick={() => setLayerView(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="avfx-field-row">
                <span>角色 Z-穿插</span>
                <select
                  className="avfx-select"
                  value={charMode}
                  onChange={(e) => setCharMode(e.target.value as CharMode)}
                >
                  <option value="none">无角色（纯特效）</option>
                  <option value="dummy">木桩假人</option>
                  <option value="swordsman">剑士角色</option>
                </select>
              </div>

              <div className="avfx-field-row">
                <span>舞台场景</span>
                <select
                  className="avfx-select"
                  value={doc.stage?.scene || "cathedral"}
                  onChange={(e) =>
                    mutateDoc((prev) => ({ ...prev, stage: { ...prev.stage, scene: e.target.value } }))
                  }
                >
                  {STAGE_SCENES.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="avfx-field-row">
                <span>帧率 (FPS)</span>
                <select
                  className="avfx-select"
                  value={doc.playback?.fps ?? 24}
                  onChange={(e) =>
                    mutateDoc((prev) => ({
                      ...prev,
                      playback: { ...prev.playback, fps: parseInt(e.target.value, 10) || 24 },
                    }))
                  }
                >
                  {[12, 18, 24, 30].map((f) => (
                    <option key={f} value={f}>
                      {f} fps
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </details>
        </section>

        {children}

        {/* DSP Waveform + Export CTA grouped cleanly for Step 4 Spotlight */}
        <div className="avfx-right-export-group" data-vfx-tour="vfx-export">
          <section className="avfx-card">
            <div className="avfx-card-head">
              <h3>立体声 DSP 波形</h3>
              <span className="avfx-tag">
                {(pcm?.durationSec ?? 0).toFixed(2)}s
              </span>
            </div>
            <div style={{ position: "relative", overflow: "hidden", borderRadius: 7 }}>
              <canvas
                ref={waveCanvasRef}
                className="avfx-wave-canvas"
                width={296}
                height={48}
                onClick={triggerAudioPlay}
                title="点击试听合成立体声 DSP"
              />
              <div
                ref={wavePlayheadRef}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 1,
                  bottom: 1,
                  left: 0,
                  width: "100%",
                  borderLeft: "1.5px solid var(--wave-playhead)",
                  pointerEvents: "none",
                  willChange: "transform",
                }}
              />
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="avfx-btn sm" style={{ flex: 1 }} disabled={!pcm} onClick={triggerAudioPlay}>
                试听音效
              </button>
              <button type="button" className="avfx-btn sm accent" style={{ flex: 1 }} onClick={() => { stopAudio(); setSfxDrawerOpen(true); }}>
                预设音效库
              </button>
              {overrideDry && (
                <button type="button" className="avfx-btn sm" onClick={() => setOverrideDry(null)}>
                  还原自动DSP
                </button>
              )}
            </div>
          </section>

          {/* Export & Commit */}
          <section className="avfx-card">
            <div className="avfx-card-head">
              <h3>项目入库与多引擎导出</h3>
              <span className="avfx-tag">128×128</span>
            </div>
            <div className="avfx-export-grid">
              {(addAnimation || addAudio) && (
                <button
                  type="button"
                  className="avfx-btn primary avfx-export-full"
                  disabled={!baked || Boolean(busyLabel)}
                  onClick={() => void handleCommitToProject()}
                >
                  <Icon name="plus" size={13} />写入当前项目
                </button>
              )}
              <button
                type="button"
                className={`avfx-btn ${addAnimation || addAudio ? "" : "primary"} avfx-export-full`}
                disabled={!baked || Boolean(busyLabel)}
                onClick={() => void handleDownloadMultiEngine()}
              >
                <Icon name="download" size={13} />多引擎打包下载
              </button>
            </div>
          </section>
        </div>
      </aside>

      {/* PresetSfxBrowser Drawer */}
      {sfxDrawerOpen && (
        <ModalPortal><div className="avfx-modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setSfxDrawerOpen(false)}>
          <div ref={drawerRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="预设音效库" data-tour-pause="true" className="avfx-sk-dialog" style={{ height: "min(680px, 88vh)", width: "min(920px, 94vw)" }}>
            <div className="avfx-pm-head">
              <span>预设音效库（试听 · 挂载干声或写入项目）</span>
              <button type="button" className="avfx-icon-btn" onClick={() => setSfxDrawerOpen(false)}>
                <Icon name="close" size={14} />
              </button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 14 }}>
              <Suspense fallback={<p role="status">正在打开预设音效库…</p>}><PresetSfxBrowser
                compact
                initialCategory="skill-dry"
                onAddToProject={addAudio}
                onPickDry={(picked) => {
                  setOverrideDry({ activePath, audio: picked });
                  setSfxDrawerOpen(false);
                  notify("ok", `已挂载预设音效「${picked.name}」作为预览/导出音效`);
                }}
              /></Suspense>
            </div>
          </div>
        </div></ModalPortal>
      )}
    </>
  );
}
