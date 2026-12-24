import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { problemText } from "../editor/ai/common";
import type { AnimationLoopMode, StudioAnimation, StudioProject } from "../model";
import { SpotlightTour, useInlineTourHost, type SpotlightStep } from "../onboarding/SpotlightTour";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/primitives/Button";
import { LoginDialog } from "../account/LoginDialog";
import { FramesAiSource } from "./FramesAiSource";
import { FramesExport, FramesPreviewPlayer, type PreviewBackdrop } from "./FramesOutput";
import { FramesSheetSource, type FramesSheetHandle } from "./FramesSheetSource";
import { FramesVideoSource } from "./FramesVideoSource";
import { isAbortError, revokeFrameEntries, type FrameEntry, type FrameSourceJob, type FramesMode } from "./frames-source";
import { StudioShell, type StudioPageProps } from "./StudioShell";
import "./shell.css";
import "./frames.css";

export type { FramesMode } from "./frames-source";

export const FRAMES_GUIDE_STORAGE_KEY = "ac_frames_guide_done_v1";

function resolveStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    return null;
  }
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function isFramesGuideDone(): boolean {
  const storage = resolveStorage();
  if (!storage) return false;
  try {
    const val = storage.getItem(FRAMES_GUIDE_STORAGE_KEY);
    return val === "1" || val === "true";
  } catch {
    return false;
  }
}

export function markFramesGuideDone(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.setItem(FRAMES_GUIDE_STORAGE_KEY, "1");
  } catch {
    // 隐私模式静默忽略
  }
}

export function resetFramesGuideDone(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(FRAMES_GUIDE_STORAGE_KEY);
  } catch {
    // 隐私模式静默忽略
  }
}

export interface FramesGuideStepOptions {
  hasFrames: boolean;
  frameCount: number;
  onLoadDemoFromUpload: () => void;
  onLoadDemoForPreview: () => void;
}

/** 序列帧工坊 4 步聚光灯新手引导配置（纯函数，供组件渲染与单元测试共用）。 */
export function buildFramesGuideSteps(options: FramesGuideStepOptions): SpotlightStep[] {
  const viewport = '.studio-shell[data-studio="frames"] .studio-content, .dialog-body';
  return [
    {
      id: "frames-tabs",
      short: "选择来源模式",
      title: "按手头素材选来源：雪碧图、视频拆帧或 AI 生成",
      desc: "已有拼合大图或序列图选「雪碧图 / PNG」，处理视频选「视频拆帧」，需要生成素材选「AI 序列帧」。",
      primary: { selector: '[data-frames-tour="frames-tabs"]', pad: 6, radius: 14 },
    },
    {
      id: "frames-upload",
      short: "导入或试玩",
      title: "拖入素材文件，或 1 键载入内置示例立刻试玩",
      desc: "全程本机离线处理不上传；手头没素材时，直接点按钮秒载 8 帧奥术史莱姆示例。",
      done: options.hasFrames,
      badge: options.hasFrames ? `已就绪 ${options.frameCount} 帧` : null,
      primary: { selector: '[data-frames-tour="frames-upload"]', clipSelector: viewport, pad: 6, radius: 14 },
      quickAction: { label: "载入示例素材试玩", run: options.onLoadDemoFromUpload },
    },
    {
      id: "frames-bg",
      short: "去背与对齐",
      title: "选好去背方式，其余参数已预置推荐默认值",
      desc: "刀光火焰选「黑底转透明」，绿幕/纯色角色选「绿幕抠像」；边距、对齐与去溢色收纳在「高级微调」。",
      primary: { selector: '[data-frames-tour="frames-bg"]', clipSelector: viewport, pad: 6, radius: 14 },
    },
    {
      id: "frames-preview-export",
      short: "筛选与导出",
      title: "预览播放、点选剔除废帧，一键加入画布或导出图集",
      desc: "点击胶片缩略图可剔除/恢复单帧，满意后直接「加入画布」或导出引擎通用 .plist 图集。",
      done: options.hasFrames,
      badge: options.hasFrames ? `可导出 ${options.frameCount} 帧` : null,
      primary: {
        selector: '[data-frames-tour="frames-preview-export"], [data-frames-tour="frames-run"]',
        clipSelector: viewport,
        pad: 6,
        radius: 14,
      },
      quickAction: options.hasFrames
        ? null
        : { label: "载入 8 帧示例预览", run: options.onLoadDemoForPreview },
    },
  ];
}

const FRAMES_TOUR_AUTO_PAUSE_SELECTORS = [
  '.dialog-overlay:not([data-frames-dialog="true"])',
  ".modal-backdrop",
  ".ed-modal-backdrop",
  ".menu-pop",
  '[role="menu"]',
  '[data-tour-pause="true"]',
];

export interface FramesStudioContext {
  project?: StudioProject;
  selection?: string[];
  initialMode?: FramesMode;
  addAnimation?: (anim: StudioAnimation, placeOnCanvas?: boolean) => void;
  onClose?: () => void;
  /** 由弹窗顶栏「新手引导」按钮递增触发重播/切换 */
  guideReplaySignal?: number;
  /** 向外同步引导打开状态，防止弹窗在 Esc 关闭引导时被连带关闭 */
  onGuideOpenChange?: (open: boolean) => void;
}

export function FramesStudioPage({ initialMode, ...page }: StudioPageProps & { initialMode?: FramesMode }) {
  return <FramesStudio ctx={{ ...page.context, initialMode: initialMode ?? page.context?.initialFramesMode, onClose: page.onBack }} page={page} />;
}

export function FramesStudio({ ctx, page }: { ctx: FramesStudioContext; page?: StudioPageProps }) {
  const [mode, setMode] = useState<FramesMode>(ctx.initialMode ?? "sheet");

  // 4 步交互式聚光灯新手引导（首次打开自动触发，完成后记录 ac_frames_guide_done_v1）
  const [guideOpen, setGuideOpen] = useState<boolean>(() => !isFramesGuideDone());
  const [guideStep, setGuideStep] = useState(0);
  const guideHost = useInlineTourHost(guideOpen && Boolean(page), '.studio-shell[data-studio="frames"] .studio-content');
  const replaySignal = page?.guideReplaySignal ?? ctx.guideReplaySignal ?? 0;
  const pageMode = !!page;
  const lastReplaySignalRef = useRef(replaySignal);

  useEffect(() => {
    if (replaySignal === lastReplaySignalRef.current) return;
    lastReplaySignalRef.current = replaySignal;
    if (pageMode) {
      setGuideStep(0);
      setGuideOpen(true);
      return;
    }
    setGuideOpen((open) => {
      if (open) {
        markFramesGuideDone();
        return false;
      }
      setGuideStep(0);
      return true;
    });
  }, [replaySignal, pageMode]);

  const onGuideOpenChangeRef = useRef(ctx.onGuideOpenChange);
  onGuideOpenChangeRef.current = ctx.onGuideOpenChange;
  useEffect(() => {
    onGuideOpenChangeRef.current?.(guideOpen);
    return () => onGuideOpenChangeRef.current?.(false);
  }, [guideOpen]);

  const closeGuide = useCallback(() => {
    markFramesGuideDone();
    setGuideOpen(false);
  }, []);

  // 按页签隔离帧结果、动画名、忙碌态与提示（避免切换 Tab 时残留或误锁其它页签，见 AUDIT-UX-05）
  const [animNameByMode, setAnimNameByMode] = useState<Record<FramesMode, string>>({
    sheet: "sprite_anim",
    video: "video_anim",
    ai: "ai_sprite",
  });
  const [framesByMode, setFramesByMode] = useState<Record<FramesMode, FrameEntry[]>>({
    sheet: [],
    video: [],
    ai: [],
  });
  const [busyMode, setBusyMode] = useState<FramesMode | null>(null);
  const busyModeRef = useRef<FramesMode | null>(null);
  busyModeRef.current = busyMode;
  const [exportBusy, setExportBusy] = useState(false);
  const [progressByMode, setProgressByMode] = useState<Record<FramesMode, string>>({ sheet: "", video: "", ai: "" });
  const [errorByMode, setErrorByMode] = useState<Record<FramesMode, string | undefined>>({ sheet: undefined, video: undefined, ai: undefined });
  const [statusByMode, setStatusByMode] = useState<Record<FramesMode, string | undefined>>({ sheet: undefined, video: undefined, ai: undefined });

  const setProgressFor = (target: FramesMode, text: string) => setProgressByMode((prev) => ({ ...prev, [target]: text }));
  const setErrorFor = (target: FramesMode, text?: string) => setErrorByMode((prev) => ({ ...prev, [target]: text }));
  const setStatusFor = (target: FramesMode, text?: string) => setStatusByMode((prev) => ({ ...prev, [target]: text }));

  const framesByModeRef = useRef(framesByMode);
  framesByModeRef.current = framesByMode;

  const mountedRef = useRef(true);
  const activeTaskAbortRef = useRef<AbortController | null>(null);

  const outputRef = useRef<HTMLDivElement | null>(null);
  const beginTaskSignal = (target: FramesMode): AbortSignal => {
    activeTaskAbortRef.current?.abort();
    const ctrl = new AbortController();
    activeTaskAbortRef.current = ctrl;
    setBusyMode(target);
    setProgressFor(target, "");
    return ctrl.signal;
  };
  const finishTaskSignal = (signal: AbortSignal, target: FramesMode) => {
    if (!mountedRef.current) return;
    if (activeTaskAbortRef.current?.signal === signal) {
      activeTaskAbortRef.current = null;
      setBusyMode((current) => (current === target ? null : current));
      setProgressFor(target, "");
    }
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeTaskAbortRef.current?.abort();
      activeTaskAbortRef.current = null;
      for (const list of Object.values(framesByModeRef.current)) revokeFrameEntries(list);
    };
  }, []);

  const animName = animNameByMode[mode];
  const frames = framesByMode[mode];
  const error = errorByMode[mode];
  const statusMsg = statusByMode[mode];
  const setAnimNameFor = (target: FramesMode, nextName: string) => {
    setAnimNameByMode((prev) => ({ ...prev, [target]: nextName }));
  };
  const setFramesFor = (target: FramesMode, updater: FrameEntry[] | ((prev: FrameEntry[]) => FrameEntry[])) => {
    const oldList = framesByModeRef.current[target];
    const nextList = typeof updater === "function" ? updater(oldList) : updater;
    if (nextList === oldList) return;
    const nextMap = { ...framesByModeRef.current, [target]: nextList };
    framesByModeRef.current = nextMap;
    setFramesByMode(nextMap);
    const keepUrls = new Set(nextList.map((item) => item.thumbUrl));
    for (const item of oldList) {
      if (!keepUrls.has(item.thumbUrl) && item.thumbUrl.startsWith("blob:")) URL.revokeObjectURL(item.thumbUrl);
    }
  };

  function sourceJob(target: FramesMode): FrameSourceJob {
    return {
      busyMode,
      progress: progressByMode[target],
      select(name) {
        setErrorFor(target);
        setStatusFor(target);
        if (name !== undefined) setAnimNameFor(target, name);
      },
      setName: (name) => setAnimNameFor(target, name),
      fail: (error) => setErrorFor(target, error),
      publish(entries, status, name) {
        if (name !== undefined) setAnimNameFor(target, name);
        setFramesFor(target, entries);
        setStatusFor(target, status);
      },
      async run(fallback, work, keepStatus = false) {
        const signal = beginTaskSignal(target);
        setErrorFor(target);
        if (!keepStatus) setStatusFor(target);
        try {
          await work(signal, (text) => setProgressFor(target, text));
        } catch (problem) {
          if (!signal.aborted && !isAbortError(problem)) setErrorFor(target, problemText(problem, fallback));
        } finally {
          finishTaskSignal(signal, target);
        }
      },
    };
  }

  const cancelVideoTask = () => {
    if (busyModeRef.current === "video" && activeTaskAbortRef.current) {
      activeTaskAbortRef.current.abort();
      activeTaskAbortRef.current = null;
      setBusyMode(null);
      setProgressFor("video", "");
    }
  };

  // 共享播放预览控制
  const [fps, setFps] = useState(12);
  const [loop, setLoop] = useState<AnimationLoopMode>("loop");
  const [backdrop, setBackdrop] = useState<PreviewBackdrop>("checker");
  const [loginOpen, setLoginOpen] = useState(false);

  const sheetRef = useRef<FramesSheetHandle>(null);
  const loadDemoSample = (options?: { advanceToStep?: number }) => sheetRef.current?.loadDemoSample(options);
  const onDemoReady = (nextFps: number, advanceToStep?: number) => {
    setMode("sheet");
    setFps(nextFps);
    setLoop("loop");
    if (advanceToStep !== undefined) setGuideStep(advanceToStep);
    else window.requestAnimationFrame(() => outputRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  };
  const [sourceLayout, setSourceLayout] = useState(0);
  // An explicit import already selected the source. Leave the guide available
  // in the header without marking it complete for future visits.
  const onMediaTransfer = useCallback(() => setGuideOpen(false), []);
  const onSourceLayoutChange = useCallback(() => setSourceLayout((revision) => revision + 1), []);

  // 引导到第 4 步（筛选胶片与导出）时，若已有帧结果则平滑滚动到可视区
  useEffect(() => {
    if (!guideOpen || guideStep !== 3) return;
    const timer = window.setTimeout(() => {
      const target = outputRef.current ?? document.querySelector<HTMLElement>('[data-frames-tour="frames-preview-export"]');
      target?.scrollIntoView({ behavior: "auto", block: "nearest" });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [guideOpen, guideStep, frames.length]);

  const activeFrames = useMemo(() => frames.filter((frame) => frame.enabled), [frames]);

  const toggleFrame = (id: string) => {
    setFramesFor(mode, (prev) => prev.map((item) => (item.id === id ? { ...item, enabled: !item.enabled } : item)));
  };

  const reverseFrames = () => {
    setFramesFor(mode, (prev) => [...prev].reverse());
  };

  const enableAllFrames = () => {
    setFramesFor(mode, (prev) => prev.map((item) => ({ ...item, enabled: true })));
  };

  const guideSteps = buildFramesGuideSteps({
    hasFrames: frames.length > 0,
    frameCount: frames.length,
    onLoadDemoFromUpload: () => {
      void loadDemoSample({ advanceToStep: 2 });
    },
    onLoadDemoForPreview: () => {
      void loadDemoSample();
    },
  });

  const showStep4Placeholder = frames.length === 0 && guideOpen && guideStep === 3;

  const workspace = (
    <div className={`frames-studio${guideOpen && frames.length > 0 ? " is-tour-padded" : ""}`}>
      <div className="fs-tabs" role="tablist" aria-label="序列帧制作模式" data-frames-tour="frames-tabs">
        <button type="button" role="tab" aria-selected={mode === "sheet"} className={mode === "sheet" ? "on" : ""} onClick={() => setMode("sheet")}>
          {busyMode === "sheet" ? <span className="dc-spin" aria-label="处理中" /> : <Icon name="image" size={14} />}雪碧图 / PNG
        </button>
        <button type="button" role="tab" aria-selected={mode === "video"} className={mode === "video" ? "on" : ""} onClick={() => setMode("video")}>
          {busyMode === "video" ? <span className="dc-spin" aria-label="处理中" /> : <Icon name="film" size={14} />}视频拆帧
        </button>
        <button type="button" role="tab" aria-selected={mode === "ai"} className={mode === "ai" ? "on" : ""} onClick={() => setMode("ai")}>
          {busyMode === "ai" ? <span className="dc-spin" aria-label="处理中" /> : <Icon name="sparkle" size={14} />}AI 序列帧
        </button>
      </div>

      <FramesSheetSource
        ref={sheetRef}
        active={mode === "sheet"}
        job={sourceJob("sheet")}
        name={animNameByMode.sheet}
        onDemoReady={onDemoReady}
        onMediaTransfer={onMediaTransfer}
        onLayoutChange={onSourceLayoutChange}
      />
      <FramesVideoSource
        active={mode === "video"}
        job={sourceJob("video")}
        ctx={ctx}
        cancelVideoTask={cancelVideoTask}
        onFps={setFps}
        onDemo={loadDemoSample}
        onMediaTransfer={onMediaTransfer}
        onLayoutChange={onSourceLayoutChange}
      />
      <FramesAiSource active={mode === "ai"} job={sourceJob("ai")} onLogin={() => setLoginOpen(true)} />

      {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
      {statusMsg && <div className="fs-status"><Icon name="check" size={13} />{statusMsg}</div>}

      {showStep4Placeholder && (
        <div className="fs-tour-placeholder" data-frames-tour="frames-preview-export">
          <div className="fs-tour-placeholder-copy">
            <strong>预览播放 · 胶片选帧 · 导出图集区</strong>
            <span>切分雪碧图或载入示例后，此处立即呈现实时动画预览、可点选剔除的胶片帧与导出按钮。</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyMode === "sheet"}
            onClick={() => void loadDemoSample()}
          >
            <Icon name="sparkle" size={13} />
            载入 8 帧示例预览
          </button>
        </div>
      )}

      {frames.length > 0 && (
        <div ref={outputRef} className="tool-result fs-output" data-frames-tour="frames-preview-export">
          <div className="fs-out-head">
            <label className="fs-name-field">
              <span>动画名称</span>
              <input className="fld-input mono" value={animName} onChange={(e) => setAnimNameFor(mode, e.target.value)} placeholder="sprite_anim" />
            </label>
            <div className="fs-fps-field">
              <span>帧率 <b>{fps} FPS</b></span>
              <input type="range" className="range" min={1} max={30} value={fps} onChange={(e) => setFps(Number(e.target.value))} style={{ ["--fill" as string]: `${((fps - 1) / 29) * 100}%` }} />
            </div>
            <div className="fs-loop-field">
              <span>循环</span>
              <div className="segmented">
                {([["loop", "循环"], ["pingpong", "往返"], ["once", "单次"]] as Array<[AnimationLoopMode, string]>).map(([val, text]) => (
                  <button key={val} type="button" className={loop === val ? "on" : ""} onClick={() => setLoop(val)}>{text}</button>
                ))}
              </div>
            </div>
          </div>

          <FramesPreviewPlayer frames={activeFrames} fps={fps} loop={loop} backdrop={backdrop} onBackdrop={setBackdrop} />

          <div className="fs-strip-head">
            <span>帧序列胶片（{activeFrames.length} / {frames.length} 启用，点击可剔除或恢复）</span>
            <div className="fs-strip-btns">
              <button type="button" className="btn btn-ghost btn-xs" onClick={reverseFrames}><Icon name="swap" size={12} />反序</button>
              <button type="button" className="btn btn-ghost btn-xs" onClick={enableAllFrames}>全部启用</button>
            </div>
          </div>
          <div className="fs-strip">
            {frames.map((frame, index) => (
              <button
                key={frame.id}
                type="button"
                className={`fs-thumb ${frame.enabled ? "on" : "off"}`}
                onClick={() => toggleFrame(frame.id)}
                title={frame.enabled ? `第 ${index + 1} 帧（点击剔除）` : `第 ${index + 1} 帧（已剔除，点击恢复）`}
              >
                <span className="fs-thumb-idx">#{index + 1}</span>
                <img className="checker" src={frame.thumbUrl} alt={frame.name} />
                <span className="fs-thumb-dim">{frame.pixels.width}×{frame.pixels.height}</span>
              </button>
            ))}
          </div>

          <FramesExport
            activeFrames={activeFrames}
            animName={animName}
            fps={fps}
            loop={loop}
            ctx={ctx}
            busy={exportBusy || busyMode === mode}
            setExportBusy={setExportBusy}
            onError={(message) => setErrorFor(mode, message)}
            onStatus={(message) => setStatusFor(mode, message)}
          />

        </div>
      )}

      <SpotlightTour
        open={guideOpen}
        inlineHost={guideHost}
        ariaLabel="序列帧工坊新手引导"
        kickerPrefix="序列帧工坊引导"
        steps={guideSteps}
        stepIndex={guideStep}
        onStepChange={setGuideStep}
        onClose={closeGuide}
        showPrevButton={true}
        finishLabel="开始使用"
        skipLabel="跳过"

        maskPaused={loginOpen}
        autoPauseSelectors={FRAMES_TOUR_AUTO_PAUSE_SELECTORS}
        measureDeps={[mode, frames.length, sourceLayout]}
      />

      {loginOpen && typeof document !== "undefined" && createPortal(
        <div data-tour-pause="true"><LoginDialog onClose={() => setLoginOpen(false)} /></div>,
        document.body,
      )}
    </div>
  );
  if (!page) return workspace;
  return (
    <StudioShell {...page} studio="frames" actions={
      <Button size="sm" variant="ghost" className="studio-guide" aria-label="打开或重播序列帧工坊新手引导" onClick={() => { setGuideStep(0); setGuideOpen(true); }}>
        <Icon name="info" size={14} /><span>新手引导</span>
      </Button>
    }>
      <div className="fs-page">{workspace}</div>
    </StudioShell>
  );
}
