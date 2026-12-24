import "./studio-media.css";
import { useInViewport, usePrefersReducedMotion } from "./useShowcaseMotion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { playStereoPcm, prepareAudioPlayback, type PlaybackHandle } from "../../audio/playback";
import { synthesizePresetSfx } from "../../audio/sfx-library";
import { extractWaveformPeaks } from "../../audio/wav";
import { bakeBodyFrames, bakeCompositeFrames } from "../../vfx/pixel-engine";
import { buildLocalSkillRecipe, SKILL_QUICK_SAMPLES } from "../../vfx/recipes";
import { VFX_SIZE, type ElementId, type ElementNodeState, type TraitNodeState } from "../../vfx/types";
import { Icon, type IconName } from "../Icon";

/* ==========================================================================
   /studio 懒加载真实引擎演示：
   1. StudioFramesLiveDemo — 真实 12 帧 128×128 像素精灵图序列 + 8/12/24 FPS 播放
   2. StudioSfxLiveDemo    — 直连 sfx-library.ts + Web Audio 真出声游戏音效试听
   ========================================================================== */

const DEFAULT_ELEMENTS: Record<ElementId, ElementNodeState> = {
  fire: { id: "fire", intensity: 0.9, x: 0, y: 0 },
  ice: { id: "ice", intensity: 0.9, x: 0, y: 0 },
  lightning: { id: "lightning", intensity: 0.92, x: 0, y: 0 },
  dark: { id: "dark", intensity: 0.88, x: 0, y: 0 },
};

const FRAME_SKILLS = [
  { idx: 0, label: "次元斩击", el: "fire" as ElementId },
  { idx: 1, label: "霸王裂地斩", el: "fire" as ElementId },
  { idx: 2, label: "星轨光束炮", el: "ice" as ElementId },
  { idx: 3, label: "天穹星陨", el: "lightning" as ElementId },
];

function FrameThumb({ data, size }: { data: Uint8ClampedArray; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(size, size);
    img.data.set(data);
    ctx.putImageData(img, 0, 0);
  }, [data, size]);
  return <canvas ref={ref} width={size} height={size} className="cu-sf-thumb-canvas" aria-hidden="true" />;
}

export function StudioFramesLiveDemo() {
  const [presetIdx, setPresetIdx] = useState(0);
  const [fps, setFps] = useState<8 | 12 | 24>(12);
  const [playing, setPlaying] = useState(true);
  const [frameIdx, setFrameIdx] = useState(5);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const visible = useInViewport(mainCanvasRef, "0px");
  const reduced = usePrefersReducedMotion();

  const preset = FRAME_SKILLS[presetIdx] ?? FRAME_SKILLS[0]!;
  const sample = SKILL_QUICK_SAMPLES[preset.idx] ?? SKILL_QUICK_SAMPLES[0]!;
  const recipe = useMemo(() => buildLocalSkillRecipe(sample.name), [sample.name]);
  const baseFrames = useMemo(() => bakeBodyFrames(recipe), [recipe]);
  const activeTraits = useMemo<TraitNodeState[]>(
    () => [
      { id: "afterimage", generated: true, enabled: true, intensity: 0.88, connectedToBody: true, injectedElement: preset.el, x: 0, y: 0 },
      { id: "starburst", generated: true, enabled: true, intensity: 0.85, connectedToBody: true, injectedElement: null, x: 0, y: 0 },
    ],
    [preset.el],
  );
  const baked = useMemo(
    () => bakeCompositeFrames(baseFrames, recipe, activeTraits, DEFAULT_ELEMENTS),
    [baseFrames, recipe, activeTraits],
  );

  useEffect(() => {
    if (reduced) setPlaying(false);
  }, [reduced]);

  useEffect(() => {
    if (!visible || !playing || baked.frames.length === 0) return;
    let rafId = 0;
    const interval = 1000 / fps;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= interval) {
        last = now - ((now - last) % interval);
        setFrameIdx((prev) => (prev + 1) % baked.frames.length);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [visible, playing, fps, baked.frames.length]);

  useEffect(() => {
    const canvas = mainCanvasRef.current;
    const frame = baked.frames[frameIdx % Math.max(1, baked.frames.length)];
    if (!canvas || !frame) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(VFX_SIZE, VFX_SIZE);
    img.data.set(frame.data);
    ctx.putImageData(img, 0, 0);
  }, [baked.frames, frameIdx]);

  const currentFrame = (frameIdx % Math.max(1, baked.frames.length)) + 1;

  return (
    <div className="cu-studio-frames">
      <div className="cu-sf-top">
        <div className="cu-sf-stage">
          <canvas
            ref={mainCanvasRef}
            width={VFX_SIZE}
            height={VFX_SIZE}
            className="cu-sf-main-canvas"
            aria-label={`${preset.label} 128×128 序列帧实机预览`}
          />
          <div className="cu-sf-stage-meta">
            <span>第 {String(currentFrame).padStart(2, "0")} / {baked.frames.length} 帧 · 128×128 px</span>
            <button type="button" className="cu-vfx-play-toggle" onClick={() => setPlaying((v) => !v)}>
              {playing ? "暂停" : "播放"}
            </button>
          </div>
        </div>

        <div className="cu-sf-info">
          <div className="cu-sf-copy">
            <strong>本地序列帧工坊 + 128×128 像素特效，一键直出精灵图</strong>
            <p>
              已上线：支持视频/雪碧图本地抽帧、绿幕与黑底自动去背（FramesStudio）、128×128 像素技能特效 15ms 实时烘焙，以及视频首帧反推提示词，一键打包导出精灵图与 .plist 动画配置。
            </p>
          </div>

          <div className="cu-sf-row">
            <span className="cu-sf-label">技能序列示例</span>
            <div className="cu-sf-pills">
              {FRAME_SKILLS.map((item, idx) => (
                <button
                  key={item.label}
                  type="button"
                  className={idx === presetIdx ? "on" : ""}
                  onClick={() => {
                    setPresetIdx(idx);
                    setFrameIdx(0);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="cu-sf-row">
            <span className="cu-sf-label">预览播放帧率</span>
            <div className="cu-sf-pills">
              {([8, 12, 24] as const).map((rate) => (
                <button key={rate} type="button" className={fps === rate ? "on" : ""} onClick={() => setFps(rate)}>
                  {rate} FPS
                </button>
              ))}
            </div>
          </div>

          <div className="cu-sf-foot">
            <span className="cu-sf-out"><Icon name="assets" size={14} />直出 PNG 精灵图 + 五引擎动画配置 · 烘焙耗时 {baked.visualMs.toFixed(1)}ms</span>
            <a className="btn btn-primary btn-sm cu-pill-btn" href="/studio/frames">打开序列帧工坊 →</a>
          </div>
        </div>
      </div>

      {/* 真实 12 帧逐帧缩略条：点击任意一帧立即定格检查 */}
      <div className="cu-sf-strip" role="listbox" aria-label="12 帧真实像素序列缩略图">
        {baked.frames.map((frame, idx) => {
          const on = idx === frameIdx % baked.frames.length;
          return (
            <button
              key={`${preset.label}-${idx}`}
              type="button"
              role="option"
              aria-selected={on}
              className={`cu-sf-cell ${on ? "on" : ""}`}
              onClick={() => {
                setPlaying(false);
                setFrameIdx(idx);
              }}
              title={`定格查看第 ${idx + 1} 帧`}
            >
              <FrameThumb data={frame.data} size={VFX_SIZE} />
              <span>{String(idx + 1).padStart(2, "0")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- 真实可发声 32+ 程序化 WAV 游戏音效试听台 ---------- */

const LIVE_SFX_ITEMS: Array<{
  id: string;
  presetId: string;
  name: string;
  category: string;
  icon: IconName;
  note: string;
}> = [
  { id: "ui-click", presetId: "ui-click", name: "按钮清脆点击", category: "UI 交互", icon: "cursor", note: "紧凑低延迟敲击，适合确认、菜单切换与页签点击" },
  { id: "pixel-coin", presetId: "pixel-coin", name: "金币入袋连响", category: "像素奖励", icon: "gift", note: "经典 B5→E6 阶跃双音，签到领奖与商店购买常用" },
  { id: "dimensional-slash", presetId: "dimensional-slash", name: "次元三连破空斩", category: "技能干声", icon: "sparkle", note: "刀光挥砍 + 空间裂口瞬态重击，支持叠加元素 DSP" },
  { id: "ui-chest", presetId: "ui-chest", name: "宝箱开启金光", category: "开箱奖励", icon: "zap", note: "锁扣弹开 + 亮晶五声音阶绽放，开箱结算必备" },
];

export function StudioSfxLiveDemo() {
  const [selectedId, setSelectedId] = useState(LIVE_SFX_ITEMS[0]!.id);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [pitch, setPitch] = useState(0);
  const playbackRef = useRef<PlaybackHandle | null>(null);

  const current = LIVE_SFX_ITEMS.find((item) => item.id === selectedId) ?? LIVE_SFX_ITEMS[0]!;

  const bakedPcm = useMemo(() => {
    const dry = synthesizePresetSfx(current.presetId, { pitchSemitones: pitch, speed: 1, seed: 42 });
    const rawPeaks = extractWaveformPeaks(dry, 36);
    const bars: number[] = [];
    for (let i = 0; i < rawPeaks.length; i += 1) {
      bars.push(Math.max(10, Math.min(100, Math.round(rawPeaks[i]! * 100))));
    }
    return { dry, bars };
  }, [current.presetId, pitch]);

  useEffect(() => {
    return () => {
      playbackRef.current?.stop();
      playbackRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    playbackRef.current?.stop();
    playbackRef.current = null;
    setPlayingId(null);
    setProgress(0);
  }, []);

  const playPreset = useCallback(
    (presetId: string, itemId: string, nextPitch = pitch) => {
      prepareAudioPlayback();
      stop();
      const dry = synthesizePresetSfx(presetId, { pitchSemitones: nextPitch, speed: 1, seed: 42 });
      setSelectedId(itemId);
      setPlayingId(itemId);
      setProgress(0);
      playbackRef.current = playStereoPcm(dry, {
        volume: 0.85,
        onProgress: (ratio) => setProgress(ratio),
        onEnded: () => {
          setPlayingId(null);
          setProgress(0);
          playbackRef.current = null;
        },
      });
    },
    [pitch, stop],
  );

  return (
    <div className="cu-studio-sfx">
      <div className="cu-sfx-list" role="listbox" aria-label="选择并试听真实游戏音效">
        {LIVE_SFX_ITEMS.map((item) => {
          const active = item.id === selectedId;
          const isPlaying = playingId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              className={`cu-sfx-card ${active ? "on" : ""}`}
              onClick={() => playPreset(item.presetId, item.id)}
            >
              <span className="cu-sfx-ic"><Icon name={isPlaying ? "check" : item.icon} size={16} /></span>
              <span className="cu-sfx-meta">
                <strong>{item.name}</strong>
                <span>{item.note}</span>
              </span>
              <em className="cu-sfx-cat">{isPlaying ? "播放中" : item.category}</em>
            </button>
          );
        })}
      </div>

      <div className="cu-sfx-player">
        <div className="cu-sfx-player-head">
          <div>
            <strong>{current.name}</strong>
            <span>浏览器本地实时合成 16-bit 立体声 WAV · {bakedPcm.dry.durationSec.toFixed(2)}s</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm cu-pill-btn"
            onClick={() => (playingId ? stop() : playPreset(current.presetId, current.id))}
          >
            <Icon name={playingId ? "close" : "play"} size={13} />
            {playingId ? "停止" : "试听真音效"}
          </button>
        </div>

        <div className="cu-sfx-wave" aria-hidden="true">
          {bakedPcm.bars.map((h, i) => {
            const passed = Boolean(playingId) && i / bakedPcm.bars.length <= progress;
            return <i key={i} style={{ height: `${h}%`, opacity: passed ? 1 : 0.45 }} />;
          })}
        </div>

        <div className="cu-sfx-controls">
          <span className="cu-sfx-pitch-label">实时变调试听</span>
          <div className="cu-split-presets">
            {([-4, 0, 4] as const).map((semi) => (
              <button
                key={semi}
                type="button"
                className={pitch === semi ? "on" : ""}
                onClick={() => {
                  setPitch(semi);
                  playPreset(current.presetId, current.id, semi);
                }}
              >
                {semi === 0 ? "原调" : semi > 0 ? `+${semi} 半音` : `${semi} 半音`}
              </button>
            ))}
          </div>
          <span className="cu-sfx-foot-note">工作台内置 32+ 免费预设 WAV + 编辑器 AI 配音/音效生成</span>
          <a className="btn btn-ghost btn-sm cu-pill-btn" href="/studio/sfx">打开完整音效库 →</a>
        </div>
      </div>
    </div>
  );
}

/* ---------- /studio 动态画廊专用：紧凑型真 128×128 序列帧 + 6 帧胶片扫帧窗口 ---------- */

const FILM_FRAME_INDICES = [0, 2, 4, 6, 8, 10] as const;

export function StudioFilmVfxCanvas() {
  const [presetIdx, setPresetIdx] = useState(0);
  const [frameIdx, setFrameIdx] = useState(0);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const visible = useInViewport(mainCanvasRef, "0px");
  const reduced = usePrefersReducedMotion();

  const preset = FRAME_SKILLS[presetIdx] ?? FRAME_SKILLS[0]!;
  const sample = SKILL_QUICK_SAMPLES[preset.idx] ?? SKILL_QUICK_SAMPLES[0]!;
  const recipe = useMemo(() => buildLocalSkillRecipe(sample.name), [sample.name]);
  const baseFrames = useMemo(() => bakeBodyFrames(recipe), [recipe]);
  const activeTraits = useMemo<TraitNodeState[]>(
    () => [
      { id: "afterimage", generated: true, enabled: true, intensity: 0.88, connectedToBody: true, injectedElement: preset.el, x: 0, y: 0 },
      { id: "starburst", generated: true, enabled: true, intensity: 0.85, connectedToBody: true, injectedElement: null, x: 0, y: 0 },
    ],
    [preset.el],
  );
  const baked = useMemo(
    () => bakeCompositeFrames(baseFrames, recipe, activeTraits, DEFAULT_ELEMENTS),
    [baseFrames, recipe, activeTraits],
  );

  useEffect(() => {
    if (reduced || !visible || baked.frames.length === 0) return;
    let rafId = 0;
    const interval = 1000 / 12;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= interval) {
        last = now - ((now - last) % interval);
        setFrameIdx((prev) => (prev + 1) % baked.frames.length);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [reduced, visible, baked.frames.length]);

  useEffect(() => {
    const canvas = mainCanvasRef.current;
    const frame = baked.frames[frameIdx % Math.max(1, baked.frames.length)];
    if (!canvas || !frame) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(VFX_SIZE, VFX_SIZE);
    img.data.set(frame.data);
    ctx.putImageData(img, 0, 0);
  }, [baked.frames, frameIdx]);

  const currentFrame = (frameIdx % Math.max(1, baked.frames.length)) + 1;

  return (
    <div className="st-media-dark">
      <div className="st-dark-head">
        <span className="st-dark-title">
          <Icon name="film" size={15} />
          序列帧 &amp; 像素特效 · 12 FPS
        </span>
        <div className="st-dark-tabs" role="tablist" aria-label="切换像素技能序列示例">
          {FRAME_SKILLS.map((item, idx) => (
            <button
              key={item.label}
              type="button"
              role="tab"
              aria-selected={idx === presetIdx}
              className={`st-dark-tab ${idx === presetIdx ? "on" : ""}`}
              onClick={() => {
                setPresetIdx(idx);
                setFrameIdx(0);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="st-vfx-stage-box">
        <canvas
          ref={mainCanvasRef}
          width={VFX_SIZE}
          height={VFX_SIZE}
          className="st-vfx-canvas"
          aria-label={`${preset.label} 128×128 序列帧实时预览`}
        />
        <span className="st-vfx-badge">序列帧 · {String(currentFrame).padStart(2, "0")} / {baked.frames.length}f · 128×128</span>
      </div>

      <div className="st-filmstrip-wrap">
        <div className="st-filmstrip-grid" role="listbox" aria-label="6 关键帧胶片扫描条">
          {FILM_FRAME_INDICES.map((targetIdx, slot) => {
            const frame = baked.frames[targetIdx % Math.max(1, baked.frames.length)];
            return (
              <button
                key={`${preset.label}-${targetIdx}`}
                type="button"
                role="option"
                aria-selected={slot === Math.floor((frameIdx % Math.max(1, baked.frames.length)) / 2)}
                className={`st-film-cell ${slot === Math.floor((frameIdx % Math.max(1, baked.frames.length)) / 2) ? "on" : ""}`}
                onClick={() => setFrameIdx(targetIdx)}
              >
                {frame && <FrameThumb data={frame.data} size={VFX_SIZE} />}
                <span>{String(slot + 1).padStart(2, "0")}</span>
              </button>
            );
          })}
          <div className="st-film-sweep" aria-hidden="true" />
        </div>
      </div>

      <div className="st-dark-foot">
        <div className="st-status-row">
          <span>
            <i className="st-pulse-dot" aria-hidden="true" />
            本地实时烘焙完成（{baked.visualMs.toFixed(1)}ms）· 支持精灵图 + .plist
          </span>
          <span>00:0{(frameIdx % 2) + 1} / 00:02</span>
        </div>
        <div className="st-track-bar" aria-hidden="true">
          <div className="st-track-fill" />
        </div>
      </div>
    </div>
  );
}
