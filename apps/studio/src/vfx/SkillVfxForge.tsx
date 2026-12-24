import { Activity, Suspense, lazy, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ChangeEvent, type Ref } from "react";
import { InlineNotice, type ToastMessage } from "@ui";
import { applyAiQuota, applyChatQuota, useAiQuota } from "../account/ai";
import { aiAudioUrl, fetchAiJob, fetchAiResult, useAccount } from "../account/api";
import { decodeAudioBlobToPcm, prepareAudioPlayback } from "../audio/playback";
import type { PickedDryMeta } from "../audio/PresetSfxBrowser";
import { computeSkillMicroPitch, synthesizeSkillDryAudio } from "../audio/sfx-library";
import { createImmutableDryAudio, type ImmutableDryAudio } from "../audio/wav";
import { createAiAudio, createAiSkillRecipe } from "../editor/ai/client";
import { featureOn, problemText } from "../editor/ai/common";
import { safeFileStem, type StudioAnimation, type StudioAudio } from "../model";
import { MicroTip } from "../onboarding/MicroTip";
import { StudioShell, type StudioPageProps } from "../shell/StudioShell";
import { loadPixels, type Pixels } from "../tools/image";
import { Icon } from "../ui/Icon";
import { ModalPortal } from "../ui/primitives/ModalPortal";
import { useDialogFocus } from "../ui/primitives/focus";
import { createDefaultGraphState, createFullComboGraphState } from "./graph";
import { bakeBodyFrames, importSpriteSheetFrames } from "./pixel-engine";
import { applyAiSkillRecipe, buildLocalSkillRecipe, localSkillConnections, SKILL_QUICK_SAMPLES, type AiRecipePayload } from "./recipes";
import { destroyVfxSandbox } from "./sandbox-client";
import { TimelineExports, saveTimelinePreset, type DrySourceMeta } from "./TimelineExports";
import { TimelineGraph } from "./TimelineGraph";
import { TimelineInspector } from "./TimelineInspector";
import { renderTimelineSkill } from "./timeline-render";
import { TRAIT_ORDER, VFX_SIZE, type SkillBodyRecipe } from "./types";
import { useTimelineBake } from "./useTimelineBake";
import { useTimelinePlayback } from "./useTimelinePlayback";
import { isVfxGuideDone, markVfxGuideDone, VfxGuideTour, type VfxGuideStep } from "./VfxGuideTour";
import "./vfx-forge.css";

// 按需懒加载组合式 4 层工坊，降低初始分包体积（AUDIT-P2-15）
const ComposableVfxBench = lazy(() => import("./ComposableVfxBench"));
const PresetSfxBrowser = lazy(() => import("../audio/PresetSfxBrowser"));

export interface SkillVfxForgeProps {
  onClose: () => void;
  page?: StudioPageProps;
  canLeaveRef?: Ref<() => Promise<boolean>>;
  localProjectId?: string;
  addAnimation?: (anim: StudioAnimation, placeOnCanvas?: boolean) => void;
  addAudio?: (file: File, meta?: { name?: string; kind?: StudioAudio["kind"]; durationSec?: number }) => void;
  addImages?: (files: File[]) => void;
}

type StageBackdrop = "dark" | "checker" | "grid";
export type ForgeNotice = { tone: "info" | "warn" | "ok"; text: string };

const MAX_UPLOAD_DRY_SEC = 8;
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function buildTimelineGuideSteps(onSample: () => void, onCombo: () => void, onPlay: () => void): VfxGuideStep[] {
  return [
    {
      id: "prompt",
      short: "选技能或写一句",
      title: "选快速技能或写一句话生成招式",
      desc: "点下方「快速技能」秒换招式，或在顶部输入框描述节奏点「生成」。",
      primary: { selector: '[data-vfx-tour="timeline-prompt"]', pad: 5, radius: 10 },
      secondary: { selector: '[data-vfx-tour="timeline-quick"]', pad: 4, radius: 10 },
      actionLabel: "试试「星轨光束炮」",
      onAction: onSample,
    },
    {
      id: "combo",
      short: "特性与元素连线",
      title: "生成特性并拖入元素粒子",
      desc: "点特性卡「生成」连入主体 ○ 口，再拖元素进菱形口 ◇，或一键叠满三层。",
      primary: {
        resolve: (vw, vh) => {
          const wrap = document.querySelector(".vf-graph-wrap");
          const traits = Array.from(document.querySelectorAll('[data-vfx-tour="timeline-trait"]'));
          if (!wrap || traits.length === 0) return null;
          const clip = wrap.getBoundingClientRect();
          let minL = Infinity;
          let minT = Infinity;
          let maxR = -Infinity;
          let maxB = -Infinity;
          for (const el of traits) {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            minL = Math.min(minL, r.left);
            minT = Math.min(minT, r.top);
            maxR = Math.max(maxR, r.right);
            maxB = Math.max(maxB, r.bottom);
          }
          if (!Number.isFinite(minL)) return null;
          const left = Math.max(clip.left + 4, minL - 6, 0);
          const top = Math.max(clip.top + 4, minT - 6, 0);
          const right = Math.min(clip.right - 4, maxR + 6, vw);
          const bottom = Math.min(clip.bottom - 4, maxB + 6, vh);
          if (right - left < 24 || bottom - top < 24) return null;
          return {
            left: Math.floor(left),
            top: Math.floor(top),
            width: Math.ceil(right - left),
            height: Math.ceil(bottom - top),
            radius: 12,
          };
        },
      },
      secondary: {
        selector: '[data-vfx-tour="timeline-body"]',
        clipSelector: ".vf-graph-wrap",
        pad: 6,
        radius: 12,
      },
      actionLabel: "帮我点「一键三层」演示",
      onAction: onCombo,
    },
    {
      id: "export",
      short: "波形与导出",
      title: "试听波形并导出完整技能包",
      desc: "点右侧变色波形试听合成音效，满意后一键写入项目或导出技能包。",
      primary: { selector: '[data-vfx-tour="timeline-export"]', pad: 4, radius: 12 },
      secondary: {
        selector: '[data-vfx-tour="timeline-body"]',
        clipSelector: ".vf-graph-wrap",
        pad: 6,
        radius: 12,
      },
      actionLabel: "同步试听音效",
      onAction: onPlay,
    },
  ];
}

export function VfxStudioPage({ canLeaveRef, ...page }: StudioPageProps & Pick<SkillVfxForgeProps, "canLeaveRef">) {
  return <SkillVfxForge {...page.context} onClose={page.onBack} page={page} canLeaveRef={canLeaveRef} />;
}

export function SkillVfxForge({ onClose, canLeaveRef, localProjectId, addAnimation, addAudio, addImages, page }: SkillVfxForgeProps) {
  const { user } = useAccount();
  const quota = useAiQuota(true);

  const [forgeMode, setForgeMode] = useState<"composable" | "timeline">("composable");
  const [composableToolbarSlot, setComposableToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [guideOpen, setGuideOpen] = useState<boolean>(() => !isVfxGuideDone("composable"));
  const [timelineGuideStep, setTimelineGuideStep] = useState(0);
  const replaySignal = page?.guideReplaySignal ?? 0;
  const lastReplaySignal = useRef(replaySignal);
  useEffect(() => {
    if (lastReplaySignal.current === replaySignal) return;
    lastReplaySignal.current = replaySignal;
    setTimelineGuideStep(0);
    setGuideOpen(true);
  }, [replaySignal]);

  const [desktop, setDesktop] = useState(() => typeof window === "undefined" || !window.matchMedia || window.matchMedia("(min-width: 900px)").matches);
  useEffect(() => {
    if (!window.matchMedia) return;
    const media = window.matchMedia("(min-width: 900px)");
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const [skillInput, setSkillInput] = useState("");
  const [previewGenerated, setPreviewGenerated] = useState(false);
  const initialRecipe = useMemo(() => buildLocalSkillRecipe("次元斩击"), []);
  const [compactTab, setCompactTab] = useState<"graph" | "library" | "output">("output");
  const [recipe, setRecipe] = useState<SkillBodyRecipe>(initialRecipe);
  // 主体基础帧缓存：只有生成/替换主体时更新，连接特性/元素绝对不重算！
  const [baseFrames, setBaseFrames] = useState<Pixels[]>(() => bakeBodyFrames(initialRecipe));
  // 不可变原始干声：一旦生成即锁定，挂任何特性和元素绝不修改原干声 PCM
  const [dryAudio, setDryAudio] = useState<ImmutableDryAudio>(() =>
    synthesizeSkillDryAudio({
      skillName: initialRecipe.name,
      presetId: initialRecipe.dryPresetId,
      description: initialRecipe.dryDescription,
      seed: initialRecipe.seed,
      impactRatio: initialRecipe.impactFrame / Math.max(1, initialRecipe.frameCount - 1),
    }),
  );
  const [dryMeta, setDryMeta] = useState<DrySourceMeta>(() => ({
    basePresetId: initialRecipe.dryPresetId,
    pitchSemitones: computeSkillMicroPitch(initialRecipe.seed),
    speed: 1,
    drySeed: initialRecipe.seed,
    impactRatio: initialRecipe.impactFrame / Math.max(1, initialRecipe.frameCount - 1),
    isExternal: false,
  }));

  const [notice, setNotice] = useState<ToastMessage>();
  const showNotice = useCallback((tone: ForgeNotice["tone"], text: string) => {
    if (text) setNotice({ tone: tone === "warn" ? "error" : tone === "ok" ? "success" : "info", message: text });
  }, []);
  const setToast = useCallback(({ tone, text }: ForgeNotice) => showNotice(tone, text), [showNotice]);
  const bake = useTimelineBake(recipe, baseFrames, dryAudio);
  const { graph, setGraph, visualBake, audioBake, activeTraits } = bake;
  const playback = useTimelinePlayback(forgeMode === "timeline", recipe, visualBake.frames, dryAudio, bake.flushAudioBake, setToast);
  const { playing, stageCanvasRef, frameBadgeRef, frameSliderRef, stopAudio, triggerPlay } = playback;

  const benchLeave = useRef<(() => Promise<boolean>) | null>(null);
  const canLeave = useCallback(() => benchLeave.current?.() ?? Promise.resolve(true), []);
  useImperativeHandle(canLeaveRef, () => canLeave, [canLeave]);
  const requestClose = async () => {
    if (await canLeave()) onClose();
  };
  const switchForgeMode = async (nextMode: "composable" | "timeline") => {
    if (nextMode === forgeMode || !await canLeave()) return;
    if (nextMode === "composable") {
      playback.pause();
    }
    setForgeMode(nextMode);
    setTimelineGuideStep(0);
    setGuideOpen(!isVfxGuideDone(nextMode));
  };

  const closeActiveGuide = () => {
    markVfxGuideDone(forgeMode);
    setGuideOpen(false);
  };

  const [backdrop, setBackdrop] = useState<StageBackdrop>("dark");
  const [sfxDrawerOpen, setSfxDrawerOpen] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);

  const sheetInputRef = useRef<HTMLInputElement>(null);
  const dryUploadRef = useRef<HTMLInputElement>(null);
  const aliveRef = useRef(true);

  // Esc 关闭工坊（如果抽屉、组合式子模态框或新手引导打开则优先拦截，绝不误毁整个工坊）
  const [benchSubModalOpen, setBenchSubModalOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => {
    if (benchSubModalOpen) return;
    if (sfxDrawerOpen) setSfxDrawerOpen(false);
    else if (guideOpen) closeActiveGuide();
    else void requestClose();
  }, !page, requestClose);
  const drawerRef = useRef<HTMLDivElement>(null);
  useDialogFocus(drawerRef, () => setSfxDrawerOpen(false), sfxDrawerOpen);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      // 关闭工坊时销毁常驻隐藏沙箱 iframe，避免残留资源（AUDIT-P2-14）
      destroyVfxSandbox();
    };
  }, []);

  // Play the committed recipe and graph together, after the render updates the DSP inputs.
  useEffect(() => {
    if (!previewGenerated) return;
    setPreviewGenerated(false);
    triggerPlay("wet", true);
  }, [previewGenerated, triggerPlay]);

  // ---------- 工作流动作：生成主体 / AI 配方 / 批量生成特性 / 一键完全体 ----------
  const installRecipe = (nextRecipe: SkillBodyRecipe) => {
    stopAudio();
    const impactRatio = nextRecipe.impactFrame / Math.max(1, nextRecipe.frameCount - 1);
    const timeline = nextRecipe.timeline?.length ? renderTimelineSkill(nextRecipe) : null;
    const nextDry = timeline?.dryAudio ?? synthesizeSkillDryAudio({
      skillName: nextRecipe.name,
      presetId: nextRecipe.dryPresetId,
      description: nextRecipe.dryDescription,
      seed: nextRecipe.seed,
      impactRatio,
    });
    setRecipe(nextRecipe);
    setBaseFrames(timeline?.frames ?? bakeBodyFrames(nextRecipe));
    setDryAudio(nextDry);
    setDryMeta({
      basePresetId: nextRecipe.dryPresetId,
      pitchSemitones: computeSkillMicroPitch(nextRecipe.seed),
      speed: 1,
      drySeed: nextRecipe.seed,
      impactRatio,
      isExternal: false,
      ...(timeline ? { timelineRecipe: nextRecipe } : {}),
    });
    playback.rewind(true);
  };

  const handleGenerateTraits = () => {
    setGraph((prev) => ({
      ...prev,
      traits: {
        afterimage: { ...prev.traits.afterimage, generated: true },
        glitch: { ...prev.traits.glitch, generated: true },
        hitstop: { ...prev.traits.hitstop, generated: true },
        starburst: { ...prev.traits.starburst, generated: true },
      },
    }));
    setToast({
      tone: "ok",
      text: "已批量生成 4 个经典特性！拖动特性右侧圆口连入主体，或将上方元素拖入特性菱形口（◇）。",
    });
  };

  const handleOneClickFullCombo = () => {
    setGraph(createFullComboGraphState());
    setToast({
      tone: "ok",
      text: "已连线三层完全体：4 特性汇入主体 + 火元素注入残影拖尾 →【炽焰回声】（主体干声零改动）",
    });
  };

  const handleResetWires = () => {
    setGraph((prev) => ({
      ...prev,
      traits: {
        afterimage: { ...prev.traits.afterimage, connectedToBody: false, injectedElement: null },
        glitch: { ...prev.traits.glitch, connectedToBody: false, injectedElement: null },
        hitstop: { ...prev.traits.hitstop, connectedToBody: false, injectedElement: null },
        starburst: { ...prev.traits.starburst, connectedToBody: false, injectedElement: null },
      },
    }));
    setToast({ tone: "info", text: "已断开全部连线，回到纯主体干声基准态。" });
  };

  const handleResetLayout = () => {
    const def = createDefaultGraphState();
    setGraph((prev) => ({
      bodyPos: def.bodyPos,
      elements: {
        fire: { ...prev.elements.fire, x: def.elements.fire.x, y: def.elements.fire.y },
        ice: { ...prev.elements.ice, x: def.elements.ice.x, y: def.elements.ice.y },
        lightning: { ...prev.elements.lightning, x: def.elements.lightning.x, y: def.elements.lightning.y },
        dark: { ...prev.elements.dark, x: def.elements.dark.x, y: def.elements.dark.y },
      },
      traits: {
        afterimage: { ...prev.traits.afterimage, x: def.traits.afterimage.x, y: def.traits.afterimage.y },
        glitch: { ...prev.traits.glitch, x: def.traits.glitch.x, y: def.traits.glitch.y },
        hitstop: { ...prev.traits.hitstop, x: def.traits.hitstop.x, y: def.traits.hitstop.y },
        starburst: { ...prev.traits.starburst, x: def.traits.starburst.x, y: def.traits.starburst.y },
      },
    }));
  };

  // ---------- 后端 AI 配方生成与 AI 干声 ----------
  const canAiRecipe = false; // SDK v1 supports chat, not generated skill recipes.
  const canAiAudio = Boolean(user && quota && featureOn(quota, "audio"));

  const applyConnections = (aiPayload: Pick<AiRecipePayload, "recommendedTraits" | "recommendedElement">) => {
    setGraph((prev) => {
      const nextTraits = { ...prev.traits };
      for (const id of TRAIT_ORDER) {
        nextTraits[id] = { ...nextTraits[id], generated: true, enabled: true, connectedToBody: false, injectedElement: null };
      }
      for (const rec of aiPayload.recommendedTraits ?? []) {
        if (nextTraits[rec.id]) {
          nextTraits[rec.id] = {
            ...nextTraits[rec.id],
            generated: true,
            enabled: true,
            connectedToBody: true,
            intensity: rec.intensity ?? nextTraits[rec.id].intensity,
          };
        }
      }
      if (aiPayload.recommendedElement && nextTraits[aiPayload.recommendedElement.traitId]) {
        const tid = aiPayload.recommendedElement.traitId;
        nextTraits[tid] = {
          ...nextTraits[tid],
          generated: true,
          enabled: true,
          connectedToBody: true,
          injectedElement: aiPayload.recommendedElement.elementId,
        };
      }
      return { ...prev, traits: nextTraits };
    });
  };

  const generating = useRef(false);
  const generateFromDescription = async () => {
    const description = skillInput.trim();
    if (!description || busyLabel || generating.current) return;
    generating.current = true;
    prepareAudioPlayback();
    let cloudProblem = "";
    try {
      if (canAiRecipe && user) {
        setBusyLabel("正在设计技能配方…");
        try {
          const { recipe: payload, chat } = await createAiSkillRecipe(description, "128x128 像素风动作游戏技能");
          applyChatQuota(user.id, chat);
          if (!aliveRef.current) return;
          installRecipe(applyAiSkillRecipe(payload, description));
          applyConnections(payload);
          setToast({ tone: "ok", text: "已生成 AI 配方，拖动连线可以继续调整。" });
          setPreviewGenerated(true);
          return;
        } catch (err) {
          if (!aliveRef.current) return;
          cloudProblem = problemText(err, "云端配方暂不可用");
        }
      }
      installRecipe(buildLocalSkillRecipe(description));
      applyConnections(localSkillConnections(description));
      setToast({ tone: cloudProblem ? "warn" : "info", text: cloudProblem
        ? `${cloudProblem}。本次使用本地配方。`
        : "已使用本地配方生成，可继续调整节点。" });
      setPreviewGenerated(true);
    } catch (err) {
      if (aliveRef.current) setToast({ tone: "warn", text: problemText(err, "技能生成失败") });
    } finally {
      generating.current = false;
      if (aliveRef.current) setBusyLabel(null);
    }
  };

  const handleAiDryAudio = async () => {
    if (!canAiAudio) {
      setToast({
        tone: "info",
        text: user
          ? "服务端暂未开通 站点音频服务 声音接口，可通过「换预设干声」选用 32+ 内置预设音效。"
          : "请先登录并开通 AI 声音后使用云端 AI 干声；当前可直接使用「换预设干声」或上传本地 WAV。",
      });
      return;
    }
    setBusyLabel("AI 正在生成原始干声…");
    try {
      const { job, quota: nextQuota } = await createAiAudio({
        type: "sfx",
        prompt: recipe.sfxPrompt.slice(0, 280),
        durationSec: 2,
      });
      if (user) applyAiQuota(user.id, nextQuota);
      let current = job;
      for (let i = 0; i < 45; i += 1) {
        if (!aliveRef.current) return;
        if (current.status === "done" || current.status === "failed") break;
        await wait(1200);
        if (!aliveRef.current) return;
        current = (await fetchAiJob(current.id)).job;
      }
      if (!aliveRef.current) return;
      if (current.status !== "done") throw new Error(current.error || "AI 干声生成失败");
      const res = await fetchAiResult(aiAudioUrl(current.id));
      if (!res.ok) throw new Error(`拉取 AI 干声失败 (${res.status})`);
      const blob = await res.blob();
      const pcm = await decodeAudioBlobToPcm(blob);
      if (!aliveRef.current) return;
      stopAudio();
      const impactRatio = recipe.impactFrame / Math.max(1, recipe.frameCount - 1);
      const locked = createImmutableDryAudio({
        id: `ai:${current.id}`,
        name: `${recipe.name} · AI 干声`,
        source: "ai",
        sampleRate: pcm.sampleRate,
        left: pcm.left,
        right: pcm.right,
        impactTimeSec: pcm.durationSec * impactRatio,
        description: `站点音频服务 AI 干声（${recipe.dryDescription}）`,
      });
      setDryAudio(locked);
      setDryMeta({
        basePresetId: recipe.dryPresetId,
        pitchSemitones: 0,
        speed: 1,
        impactRatio,
        isExternal: true,
      });
      setToast({ tone: "ok", text: `AI 干声已解码并锁定（不可变指纹 #${locked.fingerprint.slice(0, 6)}），已自动重跑 DSP 管线！` });
    } catch (err) {
      if (aliveRef.current) setToast({ tone: "warn", text: problemText(err, "AI 干声生成失败") });
    } finally {
      if (aliveRef.current) setBusyLabel(null);
    }
  };

  // ---------- 本地雪碧图导入 & 自定义干声上传 ----------
  const handleImportSheet = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusyLabel("正在智能识别并规范到 128×128…");
    try {
      const pixels = await loadPixels(file);
      const imported = importSpriteSheetFrames(pixels);
      if (!aliveRef.current) return;
      const stem = safeFileStem(file.name);
      setBaseFrames(imported.frames);
      setRecipe(({ timeline: _timeline, description: _description, ...prev }) => ({
        ...prev,
        name: stem,
        frameCount: imported.frames.length,
        impactFrame: Math.min(imported.frames.length - 1, Math.floor(imported.frames.length * 0.5)),
        source: "imported",
      }));
      setSkillInput(stem);
      playback.rewind();
      setToast({
        tone: "ok",
        text: `已导入「${file.name}」（${imported.cols}×${imported.rows} · ${imported.cleanup === "black" ? "黑底转透明" : "保留原透明通道"}）规范为 ${imported.frames.length} 帧 128×128 主体！`,
      });
    } catch (err) {
      if (aliveRef.current) setToast({ tone: "warn", text: err instanceof Error ? err.message : "导入雪碧图失败" });
    } finally {
      if (aliveRef.current) setBusyLabel(null);
    }
  };

  const handleUploadDryAudio = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusyLabel("正在解码自定义干声…");
    try {
      const pcm = await decodeAudioBlobToPcm(file);
      if (!aliveRef.current) return;
      stopAudio();
      const maxSamples = Math.floor(MAX_UPLOAD_DRY_SEC * pcm.sampleRate);
      let left = pcm.left;
      let right = pcm.right;
      let trimmed = false;
      if (left.length > maxSamples) {
        trimmed = true;
        left = new Float32Array(left.subarray(0, maxSamples));
        right = new Float32Array(right.subarray(0, maxSamples));
        const fade = Math.min(Math.floor(0.015 * pcm.sampleRate), left.length);
        for (let i = 0; i < fade; i += 1) {
          const g = (fade - i) / fade;
          left[left.length - fade + i] = left[left.length - fade + i]! * g;
          right[right.length - fade + i] = right[right.length - fade + i]! * g;
        }
      }
      const dur = left.length / pcm.sampleRate;
      const locked = createImmutableDryAudio({
        id: `upload:${Date.now().toString(36)}`,
        name: safeFileStem(file.name),
        source: "upload",
        sampleRate: pcm.sampleRate,
        left,
        right,
        impactTimeSec: dur * 0.45,
        description: `本地上传干声（${file.name}${trimmed ? `，已截取前 ${MAX_UPLOAD_DRY_SEC}s` : ""}）`,
      });
      setDryAudio(locked);
      setDryMeta({
        basePresetId: recipe.dryPresetId,
        pitchSemitones: 0,
        speed: 1,
        impactRatio: 0.45,
        isExternal: true,
      });
      setToast({
        tone: "ok",
        text: `已锁定自定义干声「${file.name}」(#${locked.fingerprint.slice(0, 6)}${trimmed ? `，超长音频已截取前 ${MAX_UPLOAD_DRY_SEC}s` : ""})，挂载特性绝不修改原文件！`,
      });
    } catch (err) {
      if (aliveRef.current) setToast({ tone: "warn", text: err instanceof Error ? err.message : "音频解码失败，请确认是 WAV/MP3/OGG" });
    } finally {
      if (aliveRef.current) setBusyLabel(null);
    }
  };

  const loadSample = (name: string, message: string) => {
    prepareAudioPlayback();
    setSkillInput(name);
    installRecipe(buildLocalSkillRecipe(name));
    setToast({ tone: "ok", text: message });
    setPreviewGenerated(true);
  };

  const traitsReady = TRAIT_ORDER.every((id) => graph.traits[id].generated);

  const guideButton = (
    <button type="button" className={page ? "btn btn-ghost btn-sm studio-guide" : "vf-btn vf-guide-btn"}
      aria-label="打开或重播技能特效工坊新手引导" title="打开或关闭新手引导"
      onClick={() => { if (guideOpen) closeActiveGuide(); else { setTimelineGuideStep(0); setGuideOpen(true); } }}>
      <Icon name="info" size={13} /><span>{guideOpen ? "隐藏引导" : "新手引导"}</span>
    </button>
  );
  const Toolbar = page ? "div" : "header";
  const workspace = (
    <div ref={dialogRef} tabIndex={page ? undefined : -1} className={page ? "vf-page" : "vf-overlay"} onPointerDown={page ? undefined : (e) => e.target === e.currentTarget && void requestClose()}>
      <div className="vf-shell" data-vfx-view={forgeMode === "timeline" && compactTab === "library" ? "graph" : compactTab} role={page ? undefined : "dialog"} aria-modal={page ? undefined : true} aria-label="像素技能特效与音效组合式节点工坊">
        {/* ---------- 顶部栏（精简单行 48px，无两排堆砌） ---------- */}
        <Toolbar className={page ? "vf-controls" : "vf-topbar vf-controls"} role={page ? "toolbar" : undefined} aria-label="特效制作工具">
          {!page && <div className="vf-brand">
            <span className="vf-brand-badge"><Icon name="sparkle" size={15} /></span>
            <h2>技能特效工坊</h2>
          </div>}

          <div className="avfx-seg" role="tablist" aria-label="工坊模式切换">
            <button
              type="button"
              role="tab"
              aria-selected={forgeMode === "composable"}
              className={`avfx-seg-btn ${forgeMode === "composable" ? "active" : ""}`}
              onClick={() => switchForgeMode("composable")}
            >
              组合式 4 层工坊
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={forgeMode === "timeline"}
              className={`avfx-seg-btn ${forgeMode === "timeline" ? "active" : ""}`}
              onClick={() => switchForgeMode("timeline")}
            >
              一句话时间轴工坊
            </button>
          </div>

          {forgeMode === "composable" ? (
            <div ref={setComposableToolbarSlot} className="vf-composable-slot" />
          ) : (
            <>
              <form
                className="vf-skill-box"
                data-vfx-tour="timeline-prompt"
                onSubmit={(event) => { event.preventDefault(); void generateFromDescription(); }}
              >
                <input
                  value={skillInput}
                  onChange={(e) => setSkillInput(e.target.value)}
                  maxLength={240}
                  disabled={Boolean(busyLabel)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) e.preventDefault();
                  }}
                  placeholder="描述特效，如：蓄力半秒，连斩三下，最后爆开"
                  aria-label="描述你想要的特效"
                />
                <button type="submit" className="vf-btn primary sm" disabled={!skillInput.trim() || Boolean(busyLabel)}>
                  <Icon name="sparkle" size={12} />生成
                </button>
              </form>

              <div className="vf-top-actions">
                <button type="button" className="vf-btn accent" onClick={handleGenerateTraits}>
                  <Icon name="layers" size={13} />{traitsReady ? "特性就绪" : "生成特性"}
                </button>
                <button type="button" className="vf-btn fire" onClick={handleOneClickFullCombo} title="一键生成 4 特性全部连入主体，并将火元素注入残影拖尾">
                  <Icon name="zap" size={13} />一键三层
                </button>
                <button type="button" className="vf-btn" onClick={() => setSfxDrawerOpen(true)}>
                  <Icon name="play" size={13} />音效库
                </button>
                <button type="button" className="vf-btn vf-icon-only" onClick={handleResetWires} title="清空全部连线" aria-label="清空全部连线">
                  <Icon name="reset" size={13} />
                </button>
                <button type="button" className="vf-btn vf-icon-only" onClick={handleResetLayout} title="还原节点默认排布" aria-label="还原节点默认排布">
                  <Icon name="template" size={13} />
                </button>
              </div>
            </>
          )}

          {!page && guideButton}
          {!page && <button type="button" className="vf-close" onClick={() => void requestClose()} aria-label="关闭技能特效节点工坊">
            <Icon name="close" size={16} />
          </button>}
        </Toolbar>
        <nav className="vf-mobile-tabs" aria-label="特效工作区">
          {forgeMode === "composable" && <button type="button" aria-pressed={compactTab === "library"} onClick={() => setCompactTab("library")}>模板与节点</button>}
          <button type="button" aria-pressed={compactTab === "graph" || (forgeMode === "timeline" && compactTab === "library")} onClick={() => setCompactTab("graph")}>节点画布</button>
          <button type="button" aria-pressed={compactTab === "output"} onClick={() => setCompactTab("output")}>{forgeMode === "composable" ? "预览与导出" : "时间轴与导出"}</button>
        </nav>

        <Activity mode={forgeMode === "composable" ? "visible" : "hidden"}>
          <Suspense fallback={<div className="vf-loading-bench">正在加载组合式 4 层节点工坊…</div>}>
            <ComposableVfxBench
              key={JSON.stringify([localProjectId, user?.id])}
              canLeaveRef={benchLeave}
              onToast={showNotice}
              localProjectId={localProjectId}
              addAnimation={addAnimation}
              addAudio={addAudio}
              onSubModalOpenChange={setBenchSubModalOpen}
              guideOpen={forgeMode === "composable" && guideOpen && desktop}
              guideReplaySignal={replaySignal}
              onGuideClose={closeActiveGuide}
              toolbarSlot={composableToolbarSlot}
            />
          </Suspense>
        </Activity>
        {forgeMode === "timeline" && (
          <>
            {/* ---------- 快速样例 + 实时反馈栏 ---------- */}
            <div className="vf-subbar" data-vfx-tour="timeline-quick">
              <span className="vf-subbar-label">快速技能：</span>
              {SKILL_QUICK_SAMPLES.map((sample) => (
                <button
                  key={sample.name}
                  type="button"
                  className={`vf-sample-chip ${recipe.name === sample.name ? "on" : ""}`}
                  disabled={Boolean(busyLabel)}
                  onClick={() => loadSample(sample.name, `已载入「${sample.name}」。`)}
                >
                  {sample.name}
                </button>
              ))}
              {busyLabel && (
                <>
                  <span className="vf-subbar-sep" />
                  <div className="vf-toast info" role="status">
                    <Icon name="info" size={13} />
                    <span>{busyLabel}</span>
                  </div>
                </>
              )}
            </div>

            {/* ---------- 主工作区：左侧节点画布 + 右侧状态/波形/导出 ---------- */}
            <div className="vf-main">
              <TimelineGraph recipe={recipe} dryAudio={dryAudio} bake={bake} setToast={setToast}>
                <div className="vf-body-content">
                  <div className="vf-stage-wrap">
                    <div className={`vf-stage-box bg-${backdrop}`}>
                      <canvas ref={stageCanvasRef} className="vf-stage-canvas" width={VFX_SIZE} height={VFX_SIZE} />
                      <div className="vf-stage-badges">
                        <span ref={frameBadgeRef} className="vf-stage-pill" />
                        <span className="vf-stage-pill">{recipe.fps} FPS</span>
                      </div>
                    </div>

                    <div className="vf-stage-controls">
                      <button
                        type="button"
                        className="vf-btn sm primary"
                        onClick={() => triggerPlay("wet", true)}
                        title="同步播放 128×128 特效动画与合成音效"
                      >
                        <Icon name="play" size={11} />同步播放
                      </button>
                      <button
                        type="button"
                        className="vf-btn sm"
                        onClick={playback.togglePlaying}
                        title={playing ? "暂停逐帧查看" : "继续循环播放"}
                      >
                        {playing ? "暂停" : "播放"}
                      </button>
                      <input
                        ref={frameSliderRef}
                        type="range"
                        min={0}
                        max={Math.max(0, visualBake.frames.length - 1)}
                        defaultValue={0}
                        onChange={(event) => playback.seek(Number(event.target.value))}
                        aria-label="帧进度"
                      />
                      <button
                        type="button"
                        className="vf-btn sm"
                        onClick={() => setBackdrop((b) => (b === "dark" ? "checker" : b === "checker" ? "grid" : "dark"))}
                        title="切换舞台背景（黑曜 / 透明棋盘 / 网格）"
                      >
                        {backdrop === "dark" ? "暗底" : backdrop === "checker" ? "棋盘" : "网格"}
                      </button>
                      <button
                        type="button"
                        className="vf-btn sm"
                        onClick={() => sheetInputRef.current?.click()}
                        title="导入自定义雪碧图作为 128×128 技能主体"
                      >
                        <Icon name="upload" size={11} />换图
                      </button>
                    </div>
                  </div>

                  {/* 不可变原始干声锁定区 */}
                  <div className="vf-dry-box">
                    <div className="vf-dry-head">
                      <strong>原始干声骨架</strong>
                      <span className="vf-dry-lock" title={`锁定指纹 ${dryAudio.fingerprint} · 校验${audioBake.dryUnchanged ? "通过（零改动）" : "异常"}`}>
                        <Icon name="lock" size={10} />
                        {audioBake.dryUnchanged ? `不可变 #${dryAudio.fingerprint.slice(0, 6)}` : "校验失败"}
                      </span>
                    </div>
                    <p className="vf-dry-desc">
                      {dryAudio.name} · {dryAudio.durationSec.toFixed(2)}s — {dryAudio.description}
                    </p>
                    <div className="vf-dry-btns">
                      <button type="button" className="vf-btn sm" onClick={() => triggerPlay("dry", false)}>
                        <Icon name="play" size={11} />试听原干声
                      </button>
                      <button type="button" className="vf-btn sm accent" onClick={() => setSfxDrawerOpen(true)}>
                        换预设干声
                      </button>
                      <button type="button" className="vf-btn sm" onClick={() => void handleAiDryAudio()} disabled={Boolean(busyLabel)}>
                        <Icon name="sparkle" size={11} />AI 干声
                      </button>
                      <button type="button" className="vf-btn sm" onClick={() => dryUploadRef.current?.click()}>
                        <Icon name="upload" size={11} />上传音频
                      </button>
                    </div>
                  </div>
                </div>
              </TimelineGraph>
              <TimelineInspector
                recipe={recipe}
                dryAudio={dryAudio}
                bake={bake}
                playback={playback}
                onSavePreset={() => setToast(saveTimelinePreset(recipe, dryAudio, dryMeta, bake))}
              >
                <TimelineExports
                  recipe={recipe}
                  dryAudio={dryAudio}
                  bake={bake}
                  project={{ addAnimation, addAudio, addImages }}
                  busy={Boolean(busyLabel)}
                  setBusyLabel={setBusyLabel}
                  setToast={setToast}
                />
              </TimelineInspector>
            </div>

            {/* 隐藏文件上传控件 */}
            <input ref={sheetInputRef} type="file" accept="image/*" className="visually-hidden" onChange={(e) => void handleImportSheet(e)} />
            <input ref={dryUploadRef} type="file" accept="audio/*" className="visually-hidden" onChange={(e) => void handleUploadDryAudio(e)} />

            {guideOpen && desktop && (
              <VfxGuideTour
                open={guideOpen}
                modeLabel="时间轴特效"
                stepIndex={timelineGuideStep}
                onStepChange={setTimelineGuideStep}
                onClose={closeActiveGuide}
                maskPaused={sfxDrawerOpen}
                measureDeps={[forgeMode, timelineGuideStep, recipe.name, activeTraits.length, Boolean(recipe.timeline?.length)]}
                steps={buildTimelineGuideSteps(
                  () => loadSample("星轨光束炮", "已切换到「星轨光束炮」，接下来点「下一步」叠加特性吧。"),
                  handleOneClickFullCombo,
                  () => triggerPlay("wet", true),
                )}
              />
            )}

            {/* 嵌入预设音效库抽屉（可在工坊内试听 32+ 预设并一键设为不可变干声） */}
            {sfxDrawerOpen && (
              <div className="vf-drawer-overlay" onPointerDown={(e) => e.target === e.currentTarget && setSfxDrawerOpen(false)}>
                <div ref={drawerRef} tabIndex={-1} data-tour-pause="true" className="vf-drawer" role="dialog" aria-modal="true" aria-label="预设音效库">
                  <div className="vf-drawer-head">
                    <h3><Icon name="play" size={15} />预设音效库（试听 · 调音 · 设为工坊干声或入库）</h3>
                    <button type="button" className="icon-btn" onClick={() => setSfxDrawerOpen(false)} aria-label="关闭预设音效库">
                      <Icon name="close" size={16} />
                    </button>
                  </div>
                  <div className="vf-drawer-body">
                    <Suspense fallback={<p role="status">正在打开预设音效库…</p>}><PresetSfxBrowser
                      compact
                      initialCategory="skill-dry"
                      onAddToProject={addAudio}
                      onPickDry={(picked, meta: PickedDryMeta) => {
                        stopAudio();
                        setDryAudio(picked);
                        setDryMeta({
                          basePresetId: meta.basePresetId,
                          pitchSemitones: meta.pitchSemitones,
                          speed: meta.speed,
                          ...(meta.seed !== undefined ? { drySeed: meta.seed } : {}),
                          ...(meta.impactRatio !== undefined ? { impactRatio: meta.impactRatio } : {}),
                          ...(meta.vfxChain?.timelineRecipe ? { timelineRecipe: meta.vfxChain.timelineRecipe } : {}),
                          isExternal: Boolean(meta.vfxChain?.traits.length),
                        });
                        setSfxDrawerOpen(false);
                        setToast({
                          tone: "ok",
                          text: `已从预设音效库挂载「${picked.name}」为不可变干声（#${picked.fingerprint.slice(0, 6)}），已实时重算 DSP 链！`,
                        });
                      }}
                    /></Suspense>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
        <div className="statusbar vf-status">
          {notice && <InlineNotice notice={notice} duration={notice.tone === "error" ? 0 : 5200} />}
          <span>{forgeMode === "composable" ? "拖动节点标题移动 · 从输出端拖到同色输入端建立连接" : "拖动时间轴播放头逐帧检查 · 在预览区试听音效"}</span>
        </div>
      </div>
    </div>
  );
  if (!page) return <ModalPortal>{workspace}</ModalPortal>;
  return (
    <StudioShell {...page} studio="vfx" actions={desktop ? guideButton : undefined}>
      {page.context?.project && desktop && <MicroTip tipId="vfx-forge" title="像素技能特效工坊" body="修改主体、特性或元素节点参数可实时预览；导出可直接写入项目序列帧与 WAV 音效。" lessonHref="/learn/l16-vfx-node-forge" />}
      {workspace}
    </StudioShell>
  );
}

export default SkillVfxForge;
