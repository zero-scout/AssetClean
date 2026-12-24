import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject, type ReactNode } from "react";
import type { ImmutableDryAudio } from "../audio/wav";
import { Icon } from "../ui/Icon";
import { useTheme } from "../ui/theme";
import { countActiveElementInjections, deriveSignalChain, deriveWaveformColors } from "./graph";
import { timelineStageFrameCount } from "./recipes";
import type { SkillBodyRecipe } from "./types";
import type { TimelineBake } from "./useTimelineBake";
import type { TimelinePlayback, WaveProgressPainter } from "./useTimelinePlayback";

function drawStaticWaveLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  style: CSSStyleDeclaration,
  peaks: Float32Array,
  dryPeaks: Float32Array,
  colors: string[],
  impactRatio: number,
  wetAlpha: number,
): void {
  const mid = h * 0.5;
  ctx.clearRect(0, 0, w, h);

  // 中心基准线
  ctx.strokeStyle = style.getPropertyValue("--wave-axis");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(w, mid);
  ctx.stroke();

  const count = peaks.length;
  const barW = w / Math.max(1, count);

  // 1) 底层不可变干声轮廓
  ctx.fillStyle = style.getPropertyValue("--wave-dry");
  for (let i = 0; i < count; i += 1) {
    const amp = dryPeaks[i] ?? 0;
    const bh = Math.max(1.5, amp * (h - 14));
    ctx.fillRect(i * barW + 0.5, mid - bh * 0.5, Math.max(1.4, barW - 1.2), bh);
  }

  // 2) 顶层随渲染链变色的合成波形
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  if (colors.length <= 1) {
    const color = colors[0] ?? style.getPropertyValue("--palette-ocean-2");
    grad.addColorStop(0, color);
    grad.addColorStop(1, color);
  } else {
    colors.forEach((col, idx) => {
      grad.addColorStop(idx / (colors.length - 1), col);
    });
  }
  ctx.fillStyle = grad;
  ctx.globalAlpha = wetAlpha;
  for (let i = 0; i < count; i += 1) {
    const amp = peaks[i] ?? 0;
    const bh = Math.max(2, amp * (h - 10));
    const x = i * barW + 0.6;
    ctx.fillRect(x, mid - bh * 0.5, Math.max(1.5, barW - 1.3), bh);
  }
  ctx.globalAlpha = 1;

  // 3) 命中帧时间标记线
  const impX = Math.max(2, Math.min(w - 2, impactRatio * w));
  ctx.strokeStyle = style.getPropertyValue("--wave-impact");
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(impX, 3);
  ctx.lineTo(impX, h - 3);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** 随渲染链实时变色的动态音效波形画布（底层显示不可变干声轮廓，顶层绘制特性/元素渐变渲染波形；播放头通过 ref 零重渲染绘制）。 */
const DynamicWaveform = memo(function DynamicWaveform({
  peaks,
  dryPeaks,
  colors,
  impactRatio,
  playing,
  painterRef,
  onClick,
}: {
  peaks: Float32Array;
  dryPeaks: Float32Array;
  colors: string[];
  impactRatio: number;
  playing: boolean;
  painterRef: RefObject<WaveProgressPainter | null>;
  onClick: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const brightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dimCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastStateRef = useRef({ progress: 0, playing: false });
  const [theme] = useTheme();
  const playheadColor = useRef("");

  const paintProgress = useCallback<WaveProgressPainter>((progress, isPlaying) => {
    lastStateRef.current = { progress, playing: isPlaying };
    const canvas = ref.current;
    const bright = brightCanvasRef.current;
    const dim = dimCanvasRef.current;
    if (!canvas || !bright || !dim) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!isPlaying || progress <= 0) {
      ctx.drawImage(bright, 0, 0);
      return;
    }
    const p = Math.max(0, Math.min(1, progress));
    const px = Math.round(p * w);
    if (px > 0) ctx.drawImage(bright, 0, 0, px, h, 0, 0, px, h);
    if (px < w) ctx.drawImage(dim, px, 0, w - px, h, px, 0, w - px, h);
    ctx.fillStyle = playheadColor.current;
    ctx.fillRect(px - 1, 0, 2, h);
  }, []);

  useLayoutEffect(() => {
    painterRef.current = paintProgress;
    return () => {
      if (painterRef.current === paintProgress) painterRef.current = null;
    };
  }, [painterRef, paintProgress]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const w = canvas.width;
    const h = canvas.height;
    if (!brightCanvasRef.current) {
      brightCanvasRef.current = document.createElement("canvas");
      brightCanvasRef.current.width = w;
      brightCanvasRef.current.height = h;
    }
    if (!dimCanvasRef.current) {
      dimCanvasRef.current = document.createElement("canvas");
      dimCanvasRef.current.width = w;
      dimCanvasRef.current.height = h;
    }
    const bCtx = brightCanvasRef.current.getContext("2d");
    const dCtx = dimCanvasRef.current.getContext("2d");
    if (!bCtx || !dCtx) return;
    const style = getComputedStyle(canvas);
    playheadColor.current = style.getPropertyValue("--wave-playhead");
    drawStaticWaveLayer(bCtx, w, h, style, peaks, dryPeaks, colors, impactRatio, 0.92);
    drawStaticWaveLayer(dCtx, w, h, style, peaks, dryPeaks, colors, impactRatio, 0.45);
    const cur = lastStateRef.current;
    paintProgress(playing ? cur.progress : 0, playing && cur.progress > 0);
  }, [peaks, dryPeaks, colors, impactRatio, playing, theme, paintProgress]);

  return (
    <canvas
      ref={ref}
      className="vf-wave-canvas"
      width={340}
      height={76}
      onClick={onClick}
      title="点击同步播放特效与合成音效"
      style={{ cursor: "pointer" }}
    />
  );
});

export function TimelineInspector({ recipe, dryAudio, bake, playback, onSavePreset, children }: {
  recipe: SkillBodyRecipe;
  dryAudio: ImmutableDryAudio;
  bake: Pick<TimelineBake, "graph" | "activeTraits" | "visualBake" | "audioBake" | "audioBakePending">;
  playback: TimelinePlayback;
  onSavePreset: () => void;
  children: ReactNode;
}) {
  const { graph, activeTraits, visualBake, audioBake, audioBakePending } = bake;
  const { timelineRef, wavePainterRef, audioPlaying, volume, setVolume, triggerPlay, stopAudio } = playback;

  const signalChain = useMemo(
    () => deriveSignalChain(recipe, dryAudio, graph),
    [recipe, dryAudio, graph],
  );

  const waveformColors = useMemo(() => deriveWaveformColors(graph), [graph]);
  const activeElementCount = useMemo(() => countActiveElementInjections(graph), [graph]);

  const totalBakeMs = Number((visualBake.visualMs + audioBake.audioMs).toFixed(1));
  const sampleRateLabel = `${(audioBake.pcm.sampleRate / 1000).toFixed(1)}kHz`;

  const timeline = useMemo(() => {
    let start = 0;
    return recipe.timeline?.map(({ kind, durationMs }) => {
      const frameCount = timelineStageFrameCount(durationMs, recipe.fps);
      const stage = { kind, start, frameCount };
      start += frameCount;
      return stage;
    });
  }, [recipe]);

  return (
    <aside className="vf-side" data-vfx-tour="timeline-export">
      {timeline && timeline.length > 0 && (
        <section className="vf-card" aria-label="技能时间轴">
          <div className="vf-card-head">
            <h3><Icon name="film" size={13} />技能时间轴</h3>
            <span className="vf-node-badge">{(recipe.frameCount / recipe.fps).toFixed(2)} 秒</span>
          </div>
          <div className="vf-timeline" ref={timelineRef}>
            {timeline.map(({ kind, start, frameCount }) => (
              <button
                type="button"
                key={start}
                data-start={start}
                data-end={start + frameCount}
                onClick={() => playback.seek(start)}
              >
                <strong>{{ charge: "蓄力", strike: "打击", burst: "爆发" }[kind]}</strong>
                <small>{(start / recipe.fps).toFixed(2)} s</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {/* 1. 实时状态面板 */}
      <section className="vf-card">
        <div className="vf-card-head">
          <h3><Icon name="zap" size={13} />实时烘焙状态</h3>
          <span className="vf-node-badge">增量不重算主体</span>
        </div>
        <div className="vf-metrics">
          <div className="vf-metric">
            <span>已挂载特性</span>
            <strong>{activeTraits.length} / 4</strong>
          </div>
          <div className="vf-metric">
            <span>本次烘焙耗时</span>
            <strong
              className="ok"
              title={audioBakePending ? "视觉已实时更新，音频 DSP 处于防抖窗口；松手或播放/导出时立即同步" : undefined}
            >
              {audioBakePending ? `${visualBake.visualMs} ms…` : `${totalBakeMs} ms`}
            </strong>
          </div>
          <div className="vf-metric">
            <span>注入元素</span>
            <strong>{activeElementCount} 层</strong>
          </div>
        </div>
        <small className="vf-bake-note">
          视觉烘焙 {visualBake.visualMs}ms · 音频 DSP {audioBakePending ? "待同步…" : `${audioBake.audioMs}ms`} · 干声校验 {audioBake.dryUnchanged ? "✓ 未被改动" : "✕ 异常"}
        </small>
      </section>

      {/* 2. 动态彩色音效波形 */}
      <section className="vf-card">
        <div className="vf-card-head">
          <h3><Icon name="play" size={13} />随渲染链变色波形</h3>
          <span className="vf-node-badge">{audioBake.pcm.durationSec.toFixed(2)}s · {sampleRateLabel}</span>
        </div>
        <DynamicWaveform
          peaks={audioBake.peaks}
          dryPeaks={audioBake.dryPeaks}
          colors={waveformColors}
          impactRatio={dryAudio.impactTimeSec / Math.max(0.01, audioBake.pcm.durationSec)}
          playing={audioPlaying !== "none"}
          painterRef={wavePainterRef}
          onClick={() => triggerPlay("wet", true)}
        />
        <div className="vf-wave-bar">
          <button
            type="button"
            className="vf-btn sm primary"
            onClick={() => (audioPlaying === "wet" ? stopAudio() : triggerPlay("wet", true))}
          >
            <Icon name={audioPlaying === "wet" ? "close" : "play"} size={11} />
            {audioPlaying === "wet" ? "停止" : "播合成音+特效"}
          </button>
          <button
            type="button"
            className="vf-btn sm"
            onClick={() => (audioPlaying === "dry" ? stopAudio() : triggerPlay("dry", false))}
          >
            {audioPlaying === "dry" ? "停干声" : "干声对比"}
          </button>
          <button type="button" className="vf-btn sm" onClick={onSavePreset} title="收藏到预设音效库">
            ★ 存预设
          </button>
          <input
            type="range"
            className="vf-wave-vol"
            min={0.1}
            max={1.2}
            step={0.05}
            value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            aria-label="播放音量"
          />
        </div>
      </section>

      {/* 3. 每层视觉 + DSP 信号链说明 */}
      <section className="vf-card">
        <div className="vf-card-head">
          <h3><Icon name="layers" size={13} />分层 DSP 信号链</h3>
          <span className="vf-node-badge">{signalChain.length} 层</span>
        </div>
        <div className="vf-dsp-list">
          {signalChain.map((step) => (
            <div
              key={step.id}
              className="vf-dsp-item"
              style={{ ["--vf-step-color" as string]: step.color }}
            >
              <div className="vf-dsp-top">
                <strong>{step.title}</strong>
                <span>{step.badge}</span>
              </div>
              <p>视觉：{step.visualSummary}</p>
              <p>DSP：{step.dspSummary}</p>
            </div>
          ))}
        </div>
      </section>

      {children}
    </aside>
  );
}
