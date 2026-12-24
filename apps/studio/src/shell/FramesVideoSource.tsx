import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AiContext } from "../editor/ai/context";
import { baseName } from "../tools/image";
import { alignFrames, type FrameAlignAnchor } from "../tools/spritesheet";
import { MAX_FRAMES, probeVideoMeta, videoToFrames, type VideoFrameCleanup, type VideoMeta } from "../tools/video";
import { Icon } from "../ui/Icon";
import { ALIGN_LABEL, buildEntriesAsync, FRAMES_MODE_LABEL, gridInput, isAbortError, revokeFrameEntries, type FrameSourceJob } from "./frames-source";
import type { FramesStudioContext } from "./FramesStudio";
import { VideoReversePromptCard } from "./VideoReversePromptCard";

import { useAccount } from "../account/api";
import { useAiQuota } from "../account/ai";
import { takeMedia } from "../media/transfer";

const FrameMediaDialog = lazy(() => import("../media/FrameMediaDialog"));
const VIDEO_SAMPLE_FPS_PRESETS = [6, 8, 12, 15, 24] as const;

export function FramesVideoSource({ active, job, ctx, cancelVideoTask, onFps, onDemo, onLayoutChange, onMediaTransfer }: {
  active: boolean;
  job: FrameSourceJob;
  ctx: Pick<FramesStudioContext, "project" | "selection">;
  cancelVideoTask: () => void;
  onFps: (fps: number) => void;
  onDemo: () => void;
  onLayoutChange: () => void;
  onMediaTransfer: () => void;
}) {
  // 模式 1：视频拆帧（低频参数默认折叠到「高级微调」）
  const { user } = useAccount();
  const quota = useAiQuota();
  const [media, setMedia] = useState<{ id?: string; incoming?: number }>();
  const videoEnabled = quota?.mediaModels?.some(item => item.kind === "video");
  useEffect(() => {
    if (!user || !active) return;
    const id = takeMedia(user.id, "video");
    if (!id) return;
    onMediaTransfer();
    setMedia({ id, incoming: videoFiles.length || job.busyMode ? undefined : user.id });
  }, [user?.id, active, onMediaTransfer]);
  const [reverseGuideOpen, setReverseGuideOpen] = useState(false);
  const [videoAdvancedOpen, setVideoAdvancedOpen] = useState(false);
  const [videoDragOver, setVideoDragOver] = useState(false);
  const [videoFiles, setVideoFiles] = useState<File[]>([]);
  const [videoMeta, setVideoMeta] = useState<VideoMeta>();
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);
  const [sampleFps, setSampleFps] = useState(12);
  const [videoScale, setVideoScale] = useState(1);
  const [videoCleanup, setVideoCleanup] = useState<VideoFrameCleanup>("black");
  const [videoTolerance, setVideoTolerance] = useState(32);
  const [videoDespill, setVideoDespill] = useState(true);
  const [videoAlign, setVideoAlign] = useState<FrameAlignAnchor>("none");

  const probeAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => probeAbortRef.current?.abort(), []);
  useLayoutEffect(() => {
    if (active) onLayoutChange();
  }, [active, videoFiles.length, videoAdvancedOpen, reverseGuideOpen, onLayoutChange]);

  const pickVideo = async (picked: File[]) => {
    // 切换视频时仅取消视频拆帧自身的在途任务，不影响其它标签页
    cancelVideoTask();
    probeAbortRef.current?.abort();
    setVideoFiles(picked);
    job.select(picked[0] && baseName(picked[0].name));
    setVideoMeta(undefined);
    const file = picked[0];
    if (!file) return;
    const ctrl = new AbortController();
    probeAbortRef.current = ctrl;
    const { signal } = ctrl;
    const timeout = window.setTimeout(() => {
      if (signal.aborted || probeAbortRef.current !== ctrl) return;
      ctrl.abort();
      job.fail("读取视频超时，请更换支持的 MP4 或 WebM 文件再试。");
    }, 25000);
    try {
      const meta = await probeVideoMeta(file, signal);
      if (signal.aborted) return;
      setVideoMeta(meta);
      setStartSec(0);
      setEndSec(Number(meta.duration.toFixed(2)));
    } catch (err) {
      if (isAbortError(err) || signal.aborted) return;
      job.fail("读不出这个视频信息，请确认是浏览器能播放的 MP4 或 WebM");
    } finally {
      window.clearTimeout(timeout);
      if (probeAbortRef.current === ctrl) probeAbortRef.current = null;
    }
  };

  const runVideo = async () => {
    const file = videoFiles[0];
    if (!file) return;
    await job.run("视频拆帧失败", async (signal, progress) => {
      const stem = baseName(file.name);
      const { frames: raw } = await videoToFrames(
        file,
        {
          fps: sampleFps,
          scale: videoScale,
          cleanup: videoCleanup,
          tolerance: videoTolerance,
          despill: videoDespill,
          startSec,
          endSec: endSec > startSec ? endSec : undefined,
          signal,
        },
        (done, total) => progress(`${done} / ${total}`),
      );
      if (signal.aborted) return;
      const aligned = alignFrames(raw, videoAlign);
      const entries = await buildEntriesAsync(aligned, stem, signal);
      if (signal.aborted) {
        revokeFrameEntries(entries);
        return;
      }
      onFps(sampleFps);
      job.publish(entries, aligned.length >= MAX_FRAMES ? `已按 ${sampleFps} FPS 提取 ${aligned.length} 帧（已达单次上限 ${MAX_FRAMES} 帧）` : `已按 ${sampleFps} FPS 提取 ${aligned.length} 帧`, stem);
    });
  };

  const clipDuration = videoMeta
    ? Math.max(0.05, (endSec > startSec ? endSec : videoMeta.duration) - startSec)
    : 0;
  const rawEstimatedVideoFrames = videoMeta ? Math.max(1, Math.floor(clipDuration * sampleFps)) : 0;
  const estimatedVideoFrames = videoMeta ? Math.min(MAX_FRAMES, rawEstimatedVideoFrames) : 0;

  const reverseCardCtx = useMemo<AiContext | undefined>(() => {
    if (!ctx.project) return undefined;
    return {
      project: ctx.project,
      selection: ctx.selection ?? [],
      commit: () => undefined,
      addImages: () => undefined,
      addAudio: () => undefined,
      select: () => undefined,
      notify: () => undefined,
      preview: null,
      setPreview: () => undefined,
    };
  }, [ctx.project, ctx.selection]);

  const videoScaleLabel = videoScale === 1 ? "原尺寸" : videoScale === 0.5 ? "1/2 缩放" : "1/4 缩放";
  const videoAdvSummary = [
    `${sampleFps} FPS`,
    videoScaleLabel,
    videoAlign === "none" ? "原样对齐" : ALIGN_LABEL[videoAlign],
    videoCleanup === "solid" ? `容差 ${videoTolerance}${videoDespill ? " · 去绿边" : ""}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (!active) return null;
  return (
    <div className="fs-panel">
      {videoEnabled && <button type="button" className="btn btn-ghost fs-media-open" disabled={!!job.busyMode}
        onClick={() => setMedia({})}>
        <Icon name="film" size={16} />用 AI 生成视频或查看生成记录
      </button>}
      {media && <Suspense fallback={<span role="status">正在打开视频面板…</span>}>
        <FrameMediaDialog incoming={media.incoming} kind="video" ctx={reverseCardCtx} initialJob={media.id}
          onClose={() => setMedia(undefined)}
          onUse={async file => {
            setVideoCleanup("none");
            await pickVideo([file]);
          }} />
      </Suspense>}
      <div className="fs-reverse-bar">
        <button
          type="button"
          className="fs-reverse-toggle"
          onClick={() => setReverseGuideOpen((v) => !v)}
          aria-expanded={reverseGuideOpen}
        >
          <span className="fs-reverse-copy">
            <Icon name="sparkle" size={13} />
            没有现成视频？反推「绿幕/黑底」提示词去可灵 / 即梦 / Runway 生成
          </span>
          <span className="fs-reverse-state">{reverseGuideOpen ? "收起" : "展开向导"}</span>
        </button>
        {reverseGuideOpen && (
          <div className="fs-reverse-body">
            <VideoReversePromptCard
              ctx={reverseCardCtx}
              compact
              onSelectBgMode={(bg) => setVideoCleanup(bg === "black" ? "black" : "solid")}
            />
          </div>
        )}
      </div>

      {/* 行 2：视频上传区 + 1 键试玩 */}
      <div className="fs-upload-zone" data-frames-tour="frames-upload">
        {videoFiles.length === 0 ? (
          <div
            className={`fs-drop-box${videoDragOver ? " over" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setVideoDragOver(true);
            }}
            onDragLeave={() => setVideoDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setVideoDragOver(false);
              const dropped = [...event.dataTransfer.files];
              if (dropped.length > 0) void pickVideo(dropped.slice(0, 1));
            }}
          >
            <label className="fs-drop-trigger">
              <input
                type="file"
                accept="video/*"
                className="visually-hidden"
                onChange={(event) => {
                  const picked = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (picked.length > 0) void pickVideo(picked);
                }}
              />
              <span className="drop-icon"><Icon name="film" size={19} /></span>
              <strong>选择或拖入动效视频（MP4 / WebM）</strong>
              <span>本机逐帧截取与自动抠底，视频不上传服务器</span>
            </label>

            <div className="fs-demo-row">
              <span className="fs-demo-sep">或手头暂无视频</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm fs-demo-btn"
                disabled={job.busyMode === "sheet"}
                onClick={() => void onDemo()}
              >
                <Icon name="sparkle" size={13} />
                载入示例素材（免找文件）
              </button>
            </div>
          </div>
        ) : (
          <div className="fs-loaded-bar">
            <span className="fs-loaded-ic"><Icon name="film" size={15} /></span>
            <div className="fs-loaded-copy">
              <strong>{videoFiles[0]?.name}</strong>
              <span>
                {videoMeta
                  ? `${videoMeta.width}×${videoMeta.height} · 时长 ${videoMeta.duration.toFixed(2)}s · 预计抽取 ${estimatedVideoFrames} 帧${rawEstimatedVideoFrames > MAX_FRAMES ? `（已限 ${MAX_FRAMES} 帧）` : ""}`
                  : "正在读取视频元数据…"}
              </span>
            </div>
            <div className="fs-loaded-actions">
              <label className="btn btn-ghost btn-xs fs-repick-btn">
                <input
                  type="file"
                  accept="video/*"
                  className="visually-hidden"
                  onChange={(event) => {
                    const picked = [...(event.target.files ?? [])];
                    event.target.value = "";
                    if (picked.length > 0) void pickVideo(picked);
                  }}
                />
                更换视频
              </label>
            </div>
          </div>
        )}
      </div>

      {/* 行 3：核心去背方式 + 默认折叠「高级微调」 */}
      <div className="fs-bg-block" data-frames-tour="frames-bg">
        <div className="fld">
          <span className="fld-label">背景处理（黑底特效 / 绿幕角色一键转透明）</span>
          <div className="segmented">
            {([
              ["none", "不处理"],
              ["solid", "绿幕 · 纯色抠像"],
              ["black", "黑底转透明"],
            ] as Array<[VideoFrameCleanup, string]>).map(([val, text]) => (
              <button key={val} type="button" className={videoCleanup === val ? "on" : ""} onClick={() => setVideoCleanup(val)}>
                {text}
              </button>
            ))}
          </div>
        </div>

        <div className="fs-adv-wrap">
          <button
            type="button"
            className="fs-adv-toggle"
            aria-expanded={videoAdvancedOpen}
            onClick={() => setVideoAdvancedOpen((v) => !v)}
          >
            <span className="fs-adv-title">
              <span>高级微调（已设推荐默认值）</span>
              <small className="fs-adv-summary">{videoAdvSummary}</small>
            </span>
            <Icon name="chevronDown" size={14} className={videoAdvancedOpen ? "fs-adv-chev open" : "fs-adv-chev"} />
          </button>

          {videoAdvancedOpen && (
            <div className="fs-adv-body">
              <div className="fld">
                <span className="fld-label">
                  抽帧采样帧率（每秒截几张）
                  <small>
                    {videoMeta
                      ? `预计 ${estimatedVideoFrames} 帧${rawEstimatedVideoFrames > MAX_FRAMES ? `（上限 ${MAX_FRAMES} 帧）` : ""}`
                      : "待机/跑步推荐 8–12 FPS，技能刀光推荐 12–15 FPS"}
                  </small>
                </span>
                <div className="fs-fps-row">
                  <div className="segmented">
                    {VIDEO_SAMPLE_FPS_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={sampleFps === preset ? "on" : ""}
                        onClick={() => setSampleFps(preset)}
                      >
                        {preset} FPS
                      </button>
                    ))}
                  </div>
                  <input
                    className="fld-input mono fs-fps-custom"
                    type="number"
                    min={1}
                    max={30}
                    value={sampleFps}
                    aria-label="自定义采样帧率"
                    onChange={(e) => setSampleFps(gridInput(e.target.value, 1, 30))}
                  />
                </div>
              </div>

              {videoMeta && (
                <div className="fs-grid-2">
                  <label className="fld">
                    <span className="fld-label">截取开始（秒）</span>
                    <input className="fld-input" type="number" min={0} max={videoMeta.duration} step={0.1} value={startSec} onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))} />
                  </label>
                  <label className="fld">
                    <span className="fld-label">截取结束（秒）</span>
                    <input className="fld-input" type="number" min={0.1} max={videoMeta.duration} step={0.1} value={endSec} onChange={(e) => setEndSec(Math.min(videoMeta.duration, Number(e.target.value) || videoMeta.duration))} />
                  </label>
                </div>
              )}

              <div className="fs-grid-2">
                <div className="fld">
                  <span className="fld-label">缩放比例</span>
                  <div className="segmented">
                    {([[1, "原尺寸"], [0.5, "1/2"], [0.25, "1/4"]] as Array<[number, string]>).map(([val, text]) => (
                      <button key={val} type="button" className={videoScale === val ? "on" : ""} onClick={() => setVideoScale(val)}>{text}</button>
                    ))}
                  </div>
                </div>
                <div className="fld">
                  <span className="fld-label">基准对齐</span>
                  <div className="segmented">
                    {([["none", "原样"], ["center", "居中"], ["bottom", "脚底对齐"]] as Array<[FrameAlignAnchor, string]>).map(([val, text]) => (
                      <button key={val} type="button" className={videoAlign === val ? "on" : ""} onClick={() => setVideoAlign(val)}>{text}</button>
                    ))}
                  </div>
                </div>
              </div>

              <div className={`fs-grid-2${videoCleanup !== "solid" ? " fs-adv-muted" : ""}`}>
                <div className="fld">
                  <span className="fld-label">
                    抠底容差{videoCleanup !== "solid" ? <small>选绿幕抠像生效</small> : null}
                    <b>{videoTolerance}</b>
                  </span>
                  <input
                    className="range"
                    type="range"
                    min={4}
                    max={90}
                    value={videoTolerance}
                    onChange={(e) => setVideoTolerance(Number(e.target.value))}
                    style={{ ["--fill" as string]: `${((videoTolerance - 4) / 86) * 100}%` }}
                  />
                </div>
                <div className="fld fld-row">
                  <div>
                    <span className="fld-label">消除绿幕溢色 (Despill)</span>
                    <small>压制角色半透明边缘残留的荧光绿反光</small>
                  </div>
                  <button
                    type="button"
                    className={`switch ${videoDespill ? "on" : ""}`}
                    role="switch"
                    aria-checked={videoDespill}
                    aria-label="消除绿幕溢色"
                    onClick={() => setVideoDespill((v) => !v)}
                  >
                    <span />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 行 4：蓝色主操作按钮（1280×800 首屏免滚直达） */}
      <div className="tool-run" data-frames-tour="frames-run">
        {job.busyMode === "video" && job.progress ? (
          <span className="tool-run-note">已拆 {job.progress}</span>
        ) : job.busyMode !== null && job.busyMode !== "video" ? (
          <span className="tool-run-note">「{FRAMES_MODE_LABEL[job.busyMode]}」正在后台处理中…</span>
        ) : null}
        <button type="button" className="btn btn-primary" disabled={job.busyMode === "video" || videoFiles.length === 0} onClick={() => void runVideo()}>
          {job.busyMode === "video" ? <span className="dc-spin" /> : <Icon name="zap" size={14} />}
          {job.busyMode === "video" ? "拆帧中…" : "开始拆帧"}
        </button>
      </div>
    </div>
  );
}
