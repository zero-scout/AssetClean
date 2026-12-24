import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { playStereoPcm, prepareAudioPlayback, type PlaybackHandle } from "../../audio/playback";
import { synthesizeSkillDryAudio } from "../../audio/sfx-library";
import { bakeAudioChain } from "../../vfx/audio-dsp";
import { bakeBodyFrames, bakeCompositeFrames } from "../../vfx/pixel-engine";
import { buildLocalSkillRecipe, SKILL_QUICK_SAMPLES } from "../../vfx/recipes";
import {
  ELEMENT_DEFS,
  VFX_SIZE,
  type ElementId,
  type ElementNodeState,
  type TraitId,
  type TraitNodeState,
} from "../../vfx/types";
import { Icon } from "../Icon";

const DEMO_SKILLS = SKILL_QUICK_SAMPLES.slice(0, 4);

const ELEMENT_CHOICES: Array<{ id: ElementId | null; label: string; dot: string }> = [
  { id: null, label: "原色", dot: "var(--palette-blue-3)" },
  { id: "fire", label: "火元素", dot: "var(--palette-orange-3)" },
  { id: "ice", label: "冰元素", dot: "var(--palette-sky-1)" },
  { id: "lightning", label: "雷元素", dot: "var(--palette-yellow-1)" },
];

const TRAIT_CHOICES: Array<{ id: TraitId; label: string }> = [
  { id: "afterimage", label: "残影拖尾" },
  { id: "hitstop", label: "打击冲击帧" },
  { id: "starburst", label: "极光星芒" },
];

const DEFAULT_ELEMENTS: Record<ElementId, ElementNodeState> = {
  fire: { id: "fire", intensity: 0.9, x: 0, y: 0 },
  ice: { id: "ice", intensity: 0.9, x: 0, y: 0 },
  lightning: { id: "lightning", intensity: 0.92, x: 0, y: 0 },
  dark: { id: "dark", intensity: 0.88, x: 0, y: 0 },
};

export function HeroVfxLiveDemo() {
  const [skillIdx, setSkillIdx] = useState(0);
  const [elementId, setElementId] = useState<ElementId | null>("fire");
  const [activeTraitIds, setActiveTraitIds] = useState<TraitId[]>(["afterimage", "starburst"]);
  const [playing, setPlaying] = useState(() => {
    if (typeof window === "undefined") return true;
    return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });
  const [frameIndex, setFrameIndex] = useState(0);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioProgress, setAudioProgress] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playbackRef = useRef<PlaybackHandle | null>(null);

  const sample = DEMO_SKILLS[skillIdx] ?? DEMO_SKILLS[0]!;

  const recipe = useMemo(() => buildLocalSkillRecipe(sample.name), [sample.name]);

  const baseFrames = useMemo(() => bakeBodyFrames(recipe), [recipe]);

  const activeTraits = useMemo<TraitNodeState[]>(() => {
    const ids: TraitId[] = activeTraitIds.length > 0 ? activeTraitIds : elementId ? ["afterimage"] : [];
    return ids.map((id, idx) => ({
      id,
      generated: true,
      enabled: true,
      intensity: 0.88,
      connectedToBody: true,
      injectedElement: idx === 0 ? elementId : null,
      x: 0,
      y: 0,
    }));
  }, [activeTraitIds, elementId]);

  const baked = useMemo(
    () => bakeCompositeFrames(baseFrames, recipe, activeTraits, DEFAULT_ELEMENTS),
    [baseFrames, recipe, activeTraits],
  );

  const dryAudio = useMemo(
    () =>
      synthesizeSkillDryAudio({
        skillName: recipe.name,
        presetId: recipe.dryPresetId,
        description: recipe.dryDescription,
        seed: recipe.seed,
        impactRatio: recipe.impactFrame / Math.max(1, recipe.frameCount),
      }),
    [recipe],
  );

  const audioBaked = useMemo(
    () => bakeAudioChain(dryAudio, activeTraits, DEFAULT_ELEMENTS, recipe.seed),
    [dryAudio, activeTraits, recipe.seed],
  );

  // 紧凑波形条（从真实 DSP 峰值重采样到 24 根）
  const waveBars = useMemo(() => {
    const src = audioBaked.peaks;
    const count = 24;
    const bars: number[] = [];
    if (src.length === 0) return Array.from({ length: count }, () => 18);
    const step = src.length / count;
    for (let i = 0; i < count; i += 1) {
      const start = Math.floor(i * step);
      const end = Math.max(start + 1, Math.floor((i + 1) * step));
      let peak = 0;
      for (let j = start; j < end && j < src.length; j += 1) {
        if (src[j]! > peak) peak = src[j]!;
      }
      bars.push(Math.max(12, Math.min(100, Math.round(peak * 100))));
    }
    return bars;
  }, [audioBaked.peaks]);

  // 切换技能时，若暂停则停在最有冲击力的关键帧
  useEffect(() => {
    if (!playing) {
      setFrameIndex(Math.min(recipe.impactFrame, Math.max(0, baked.frames.length - 1)));
    } else {
      setFrameIndex(0);
    }
  }, [recipe.name, recipe.impactFrame, baked.frames.length, playing]);

  // 12–14fps 真实帧动画循环
  useEffect(() => {
    if (!playing || baked.frames.length === 0) return;
    let rafId = 0;
    const frameInterval = 1000 / Math.max(8, recipe.fps);
    let lastTick = performance.now();
    const loop = (now: number) => {
      if (now - lastTick >= frameInterval) {
        lastTick = now - ((now - lastTick) % frameInterval);
        setFrameIndex((prev) => (prev + 1) % baked.frames.length);
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, recipe.fps, baked.frames.length]);

  // 把真实 128×128 RGBA 像素绘制到 Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = baked.frames[frameIndex % Math.max(1, baked.frames.length)];
    if (!canvas || !frame) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(VFX_SIZE, VFX_SIZE);
    img.data.set(frame.data);
    ctx.putImageData(img, 0, 0);
  }, [baked.frames, frameIndex]);

  // 卸载或切换时停止试听
  useEffect(() => {
    return () => {
      playbackRef.current?.stop();
      playbackRef.current = null;
    };
  }, []);

  const stopAudio = useCallback(() => {
    playbackRef.current?.stop();
    playbackRef.current = null;
    setAudioPlaying(false);
    setAudioProgress(0);
  }, []);

  const handlePlayAudio = useCallback(() => {
    prepareAudioPlayback();
    stopAudio();
    setFrameIndex(0);
    setPlaying(true);
    setAudioPlaying(true);
    playbackRef.current = playStereoPcm(audioBaked.pcm, {
      volume: 0.85,
      onProgress: (ratio) => setAudioProgress(ratio),
      onEnded: () => {
        setAudioPlaying(false);
        setAudioProgress(0);
        playbackRef.current = null;
      },
    });
  }, [audioBaked.pcm, stopAudio]);

  const toggleTrait = (id: TraitId) => {
    setActiveTraitIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const accentColor = elementId ? ELEMENT_DEFS[elementId].color : "var(--palette-sky-1)";
  const displayFrame = (frameIndex % Math.max(1, baked.frames.length)) + 1;

  return (
    <div className="cu-vfx-live">
      <div className="cu-vfx-stage-col">
        <div className="cu-vfx-viewport">
          <canvas
            ref={canvasRef}
            width={VFX_SIZE}
            height={VFX_SIZE}
            className="cu-vfx-canvas"
            aria-label={`${sample.name} 128×128 像素技能动画实时预览`}
          />
          <div className="cu-vfx-hud-bottom">
            <span className="cu-vfx-frame-meta">
              第 {String(displayFrame).padStart(2, "0")} / {baked.frames.length} 帧 · {recipe.fps}fps · 烘焙 {baked.visualMs.toFixed(1)}ms
            </span>
            <button
              type="button"
              className="cu-vfx-play-toggle"
              onClick={() => setPlaying((v) => !v)}
              aria-label={playing ? "暂停动画" : "播放动画"}
            >
              {playing ? "暂停" : "播放"}
            </button>
          </div>
        </div>

        <div className="cu-vfx-audio-bar">
          <button
            type="button"
            className={`cu-vfx-sfx-btn ${audioPlaying ? "on" : ""}`}
            onClick={audioPlaying ? stopAudio : handlePlayAudio}
          >
            <Icon name={audioPlaying ? "check" : "play"} size={13} />
            <span>{audioPlaying ? "播放中…" : "试听同步音效"}</span>
          </button>
          <div className="cu-vfx-wave-live" aria-hidden="true">
            {waveBars.map((height, idx) => {
              const passed = audioPlaying && idx / waveBars.length <= audioProgress;
              return (
                <i
                  key={idx}
                  style={{
                    height: `${height}%`,
                    background: passed ? "var(--palette-white)" : accentColor,
                    opacity: passed ? 1 : 0.72,
                  }}
                />
              );
            })}
          </div>
          <span className="cu-vfx-audio-dur">{audioBaked.pcm.durationSec.toFixed(2)}s WAV</span>
        </div>
      </div>

      <div className="cu-vfx-ctrl-col">
        <div className="cu-vfx-copy">
          <span className="cu-vfx-kicker">2D 像素技能动画 + 同步音效工坊</span>
          <h3>选技能、注入元素，实时烘焙精灵图与打击音效</h3>
          <p>
            无需逐帧手绘：浏览器本地 15ms 实时烘焙 128×128 像素帧序列与同步干声 DSP，一键导出精灵图、五大引擎动画与 16-bit 立体声 WAV。
          </p>
        </div>

        <div className="cu-vfx-group">
          <span className="cu-vfx-group-label">技能原型（点击即刻切换动画）</span>
          <div className="cu-vfx-chips">
            {DEMO_SKILLS.map((item, idx) => (
              <button
                key={item.name}
                type="button"
                className={idx === skillIdx ? "on" : ""}
                onClick={() => {
                  stopAudio();
                  setSkillIdx(idx);
                }}
              >
                {item.name}
              </button>
            ))}
          </div>
        </div>

        <div className="cu-vfx-group">
          <span className="cu-vfx-group-label">元素注入（像素着色 + 声学 DSP 联动）</span>
          <div className="cu-vfx-chips">
            {ELEMENT_CHOICES.map((el) => (
              <button
                key={el.label}
                type="button"
                className={elementId === el.id ? "on" : ""}
                onClick={() => {
                  stopAudio();
                  setElementId(el.id);
                }}
              >
                <i className="cu-vfx-dot" style={{ background: el.dot }} aria-hidden="true" />
                {el.label}
              </button>
            ))}
          </div>
        </div>

        <div className="cu-vfx-group">
          <span className="cu-vfx-group-label">特性叠加（可多选实时生效）</span>
          <div className="cu-vfx-chips">
            {TRAIT_CHOICES.map((trait) => {
              const active = activeTraitIds.includes(trait.id);
              return (
                <button
                  key={trait.id}
                  type="button"
                  className={active ? "on" : ""}
                  onClick={() => {
                    stopAudio();
                    toggleTrait(trait.id);
                  }}
                >
                  {trait.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="cu-vfx-foot-cta">
          <span className="cu-vfx-recipe-note">{sample.dryDescription}</span>
          <a className="cu-stage-cta-btn" href="/studio/vfx">打开完整特效工坊 →</a>
        </div>
      </div>
    </div>
  );
}
