import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { safeFileStem, type StudioAudio } from "../model";
import { downloadBlob } from "../tools/download";
import { Icon } from "../ui/Icon";
import { playStereoPcm, type PlaybackHandle } from "./playback";
import {
  getSfxPreset,
  loadCustomSfxPresets,
  loadFavoriteSfxIds,
  saveCustomSfxPresets,
  saveFavoriteSfxIds,
  SFX_CATEGORIES,
  SFX_PRESETS,
  synthesizePresetSfx,
  type CustomSfxPreset,
  type SfxCategory,
  type SfxPresetDef,
} from "./sfx-library";
import { createImmutableDryAudio, encodeWav, extractWaveformPeaks, type ImmutableDryAudio } from "./wav";
import { bakeAudioChain } from "../vfx/audio-dsp";
import { createDefaultGraphState } from "../vfx/graph";
import { renderTimelineDryAudio } from "../vfx/timeline-render";
import { ELEMENT_DEFS, ELEMENT_ORDER, type TraitNodeState } from "../vfx/types";
import "./sfx-library.css";
import { StudioShell, type StudioPageProps } from "../shell/StudioShell";

type FilterTab = "all" | "fav" | "custom" | SfxCategory;

export interface PickedDryMeta {
  basePresetId: string;
  pitchSemitones: number;
  speed: number;
  seed?: number;
  impactRatio?: number;
  vfxChain?: CustomSfxPreset["vfxChain"];
}

export interface PresetSfxBrowserProps {
  /** 在编辑器内打开时传入：支持一键放进「资源 › 声音」 */
  onAddToProject?: (file: File, meta?: { name?: string; kind?: StudioAudio["kind"]; durationSec?: number }) => void;
  /** 在技能特效工坊内打开时传入：支持一键挂载为当前主体不可变干声 */
  onPickDry?: (dry: ImmutableDryAudio, meta: PickedDryMeta) => void;
  /** 默认筛选分类 */
  initialCategory?: FilterTab;
  compact?: boolean;
}

const CAT_LABEL = new Map<SfxCategory, string>(SFX_CATEGORIES.map((c) => [c.id, c.label]));

/** 按完整参数（含 pitch / speed / drySeed / impactRatio / elementIntensities / vfxChain）忠实重放预设音频。 */
export function renderSfxPresetAudio(
  presetId: string,
  options: {
    pitchSemitones?: number;
    speed?: number;
    overrideName?: string;
    sampleRate?: number;
    vfxChain?: CustomSfxPreset["vfxChain"];
  } = {},
): ImmutableDryAudio {
  const { pitchSemitones = 0, speed = 1, overrideName, sampleRate, vfxChain } = options;
  const timelineRecipe = vfxChain?.timelineRecipe;
  const rawDry = timelineRecipe ? renderTimelineDryAudio(timelineRecipe, sampleRate) : synthesizePresetSfx(presetId, {
    pitchSemitones,
    speed,
    ...(vfxChain?.drySeed !== undefined ? { seed: vfxChain.drySeed } : {}),
    ...(sampleRate !== undefined ? { sampleRate } : {}),
  });
  const dry =
    !timelineRecipe && vfxChain?.impactRatio !== undefined
      ? createImmutableDryAudio({
          id: rawDry.id,
          name: rawDry.name,
          source: rawDry.source,
          sampleRate: rawDry.sampleRate,
          left: rawDry.left,
          right: rawDry.right,
          impactTimeSec: rawDry.durationSec * vfxChain.impactRatio,
          description: rawDry.description,
        })
      : rawDry;

  if (vfxChain && vfxChain.traits.length > 0) {
    const defaults = createDefaultGraphState({ generatedTraits: true });
    if (vfxChain.elementIntensities) {
      for (const eid of ELEMENT_ORDER) {
        const val = vfxChain.elementIntensities[eid];
        if (typeof val === "number" && Number.isFinite(val)) {
          defaults.elements[eid] = { ...defaults.elements[eid], intensity: val };
        }
      }
    }
    const activeTraits: TraitNodeState[] = vfxChain.traits.map((t) => ({
      ...defaults.traits[t.id],
      generated: true,
      enabled: true,
      connectedToBody: true,
      intensity: t.intensity,
      injectedElement: t.elementId,
    }));
    const baked = bakeAudioChain(dry, activeTraits, defaults.elements, vfxChain.seed);
    return createImmutableDryAudio({
      id: `custom-baked:${presetId}:${vfxChain.seed}`,
      name: overrideName ?? dry.name,
      source: "preset",
      sampleRate: baked.pcm.sampleRate,
      left: baked.pcm.left,
      right: baked.pcm.right,
      impactTimeSec: dry.impactTimeSec,
      description: dry.description,
    });
  }
  if (!overrideName) return dry;
  return Object.freeze({ ...dry, name: overrideName });
}

/** 静态缓存各预设默认参数与自定义链的小波形，带完整键字段与 LRU 容量上限（AUDIT-P2-14）。 */
const DEFAULT_PEAKS_CACHE_LIMIT = 128;
const DEFAULT_PEAKS_CACHE = new Map<string, Float32Array>();

function getCachedPeaks(key: string): Float32Array | undefined {
  const hit = DEFAULT_PEAKS_CACHE.get(key);
  if (!hit) return undefined;
  // LRU: 移至队尾
  DEFAULT_PEAKS_CACHE.delete(key);
  DEFAULT_PEAKS_CACHE.set(key, hit);
  return hit;
}

function setCachedPeaks(key: string, peaks: Float32Array): void {
  if (DEFAULT_PEAKS_CACHE.has(key)) DEFAULT_PEAKS_CACHE.delete(key);
  DEFAULT_PEAKS_CACHE.set(key, peaks);
  while (DEFAULT_PEAKS_CACHE.size > DEFAULT_PEAKS_CACHE_LIMIT) {
    const oldest = DEFAULT_PEAKS_CACHE.keys().next().value;
    if (oldest === undefined) break;
    DEFAULT_PEAKS_CACHE.delete(oldest);
  }
}

export function buildCustomPeaksCacheKey(item: CustomSfxPreset, baseId: string): string {
  const chain = item.vfxChain;
  const chainSig = chain
    ? JSON.stringify({
        seed: chain.seed,
        drySeed: chain.drySeed ?? null,
        impactRatio: chain.impactRatio ?? null,
        timelineRecipe: chain.timelineRecipe ?? null,
        elementIntensities: chain.elementIntensities ?? null,
        traits: chain.traits.map((t) => [t.id, t.intensity, t.elementId ?? null]),
      })
    : "plain";
  return `custom:${item.id}:${baseId}:${item.pitchSemitones}:${item.speed}:${chainSig}`;
}

function getPresetPreviewPeaks(presetId: string): Float32Array {
  let cached = getCachedPeaks(presetId);
  if (!cached) {
    // 预览波形用 16kHz 轻量合成，速度 < 1ms，形态与 44.1kHz 一致
    const preview = synthesizePresetSfx(presetId, { sampleRate: 16000 });
    cached = extractWaveformPeaks(preview, 44);
    setCachedPeaks(presetId, cached);
  }
  return cached;
}

function getCustomPreviewPeaks(item: CustomSfxPreset, baseId: string): Float32Array {
  const key = buildCustomPeaksCacheKey(item, baseId);
  let cached = getCachedPeaks(key);
  if (!cached) {
    const preview = renderSfxPresetAudio(baseId, {
      pitchSemitones: item.pitchSemitones,
      speed: item.speed,
      sampleRate: 16000,
      vfxChain: item.vfxChain,
    });
    cached = extractWaveformPeaks(preview, 44);
    setCachedPeaks(key, cached);
  }
  return cached;
}

function MiniWave({
  peaks,
  color,
  progressRef,
  playing,
  onClick,
}: {
  peaks: Float32Array;
  color: string;
  progressRef: RefObject<((value: number) => void) | null>;
  playing: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [progress, setProgress] = useState(0);
  // 播放进度仅刷新正在试听的波形，避免每帧重新渲染整张音效列表。
  useEffect(() => {
    if (!playing) return;
    progressRef.current = setProgress;
    return () => { if (progressRef.current === setProgress) progressRef.current = null; };
  }, [playing, progressRef]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const barW = w / peaks.length;
    const mid = h / 2;
    for (let i = 0; i < peaks.length; i += 1) {
      const amp = Math.max(0.08, peaks[i]!);
      const bh = Math.max(2, amp * (h - 6));
      const ratio = i / peaks.length;
      ctx.fillStyle = playing && ratio <= progress ? color : `${color}70`;
      ctx.fillRect(i * barW + 0.6, mid - bh / 2, Math.max(1.5, barW - 1.4), bh);
    }
    if (playing && progress > 0) {
      ctx.fillStyle = color;
      ctx.fillRect(progress * w - 1, 0, 2, h);
    }
  }, [peaks, color, progress, playing]);

  return (
    <div className="sfxlib-wave-box" onClick={onClick} title="点击试听">
      <canvas ref={ref} className="sfxlib-wave-canvas" width={220} height={30} />
    </div>
  );
}

export function PresetSfxBrowser({
  onAddToProject,
  onPickDry,
  initialCategory = "all",
  compact = false,
}: PresetSfxBrowserProps) {
  const [filter, setFilter] = useState<FilterTab>(initialCategory);
  const [query, setQuery] = useState("");
  const [pitch, setPitch] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [favorites, setFavorites] = useState<string[]>(() => loadFavoriteSfxIds());
  const [customs, setCustoms] = useState<CustomSfxPreset[]>(() => loadCustomSfxPresets());
  const [playingId, setPlayingId] = useState<string | null>(null);
  const progressRef = useRef<((value: number) => void) | null>(null);
  const [status, setStatus] = useState<string>();
  const playbackRef = useRef<PlaybackHandle | null>(null);

  const stopPreview = useCallback(() => {
    playbackRef.current?.stop();
    playbackRef.current = null;
    setPlayingId(null);
  }, []);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) stopPreview(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      playbackRef.current?.stop();
    };
  }, [stopPreview]);

  useEffect(stopPreview, [stopPreview, query, filter, pitch, speed]);

  const favSet = useMemo(() => new Set(favorites.filter((id) => Boolean(getSfxPreset(id)))), [favorites]);

  const toggleFav = (id: string) => {
    if (filter === "fav" && playingId === id) stopPreview();
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [id, ...prev];
      saveFavoriteSfxIds(next);
      return next;
    });
  };

  const deleteCustom = (id: string) => {
    if (playingId === `custom:${id}`) stopPreview();
    setCustoms((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveCustomSfxPresets(next);
      return next;
    });
  };

  const saveAsCustom = (def: SfxPresetDef) => {
    const suffix = pitch === 0 && speed === 1 ? "副本" : `${pitch >= 0 ? `+${pitch}` : pitch}st ${speed.toFixed(1)}x`;
    const entry: CustomSfxPreset = {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${def.name} (${suffix})`,
      basePresetId: def.id,
      category: def.category,
      pitchSemitones: pitch,
      speed,
      description: def.description,
      createdAt: Date.now(),
    };
    const next = [entry, ...customs];
    setCustoms(next);
    saveCustomSfxPresets(next);
    setStatus(`已将「${entry.name}」保存到“我的预设”`);
  };

  const renderAudio = (
    presetId: string,
    customPitch = pitch,
    customSpeed = speed,
    overrideName?: string,
    vfxChain?: CustomSfxPreset["vfxChain"],
  ): ImmutableDryAudio =>
    renderSfxPresetAudio(presetId, {
      pitchSemitones: customPitch,
      speed: customSpeed,
      overrideName,
      vfxChain,
    });

  const handlePlay = (
    cardId: string,
    presetId: string,
    customPitch = pitch,
    customSpeed = speed,
    vfxChain?: CustomSfxPreset["vfxChain"],
  ) => {
    if (playingId === cardId) return stopPreview();
    stopPreview();
    const audio = renderAudio(presetId, customPitch, customSpeed, undefined, vfxChain);
    setPlayingId(cardId);
    progressRef.current?.(0);
    try {
      playbackRef.current = playStereoPcm(audio, {
        onProgress: value => progressRef.current?.(value),
        onEnded: () => {
          setPlayingId((cur) => (cur === cardId ? null : cur));
          progressRef.current?.(0);
        },
      });
    } catch (err) {
      setPlayingId(null);
      setStatus(err instanceof Error ? err.message : "浏览器无法播放音频");
    }
  };

  const handleDownload = (
    name: string,
    presetId: string,
    customPitch = pitch,
    customSpeed = speed,
    vfxChain?: CustomSfxPreset["vfxChain"],
  ) => {
    const audio = renderAudio(presetId, customPitch, customSpeed, name, vfxChain);
    const wav = encodeWav(audio);
    const blob = new Blob([wav as BlobPart], { type: "audio/wav" });
    const stem = safeFileStem(name) || presetId;
    downloadBlob(blob, `${stem}.wav`);
    setStatus(`已下载 ${stem}.wav（${(audio.sampleRate / 1000).toFixed(1)}kHz 16-bit 立体声）`);
  };

  const handleAddToProject = (
    name: string,
    presetId: string,
    customPitch = pitch,
    customSpeed = speed,
    vfxChain?: CustomSfxPreset["vfxChain"],
  ) => {
    if (!onAddToProject) return;
    const audio = renderAudio(presetId, customPitch, customSpeed, name, vfxChain);
    const wav = encodeWav(audio);
    const stem = safeFileStem(name) || presetId;
    const file = new File([wav as BlobPart], `${stem}.wav`, { type: "audio/wav" });
    onAddToProject(file, { name, kind: "sfx", durationSec: Number(audio.durationSec.toFixed(2)) });
    setStatus(`已将「${name}」写入项目「资源 › 声音」`);
  };

  const handlePickDry = (
    name: string,
    presetId: string,
    customPitch = pitch,
    customSpeed = speed,
    vfxChain?: CustomSfxPreset["vfxChain"],
  ) => {
    if (!onPickDry) return;
    const audio = renderAudio(presetId, customPitch, customSpeed, name, vfxChain);
    onPickDry(audio, {
      basePresetId: presetId,
      pitchSemitones: customPitch,
      speed: customSpeed,
      ...(vfxChain?.drySeed !== undefined ? { seed: vfxChain.drySeed } : {}),
      ...(vfxChain?.impactRatio !== undefined ? { impactRatio: vfxChain.impactRatio } : {}),
      ...(vfxChain ? { vfxChain } : {}),
    });
    setStatus(`已挂载「${name}」为当前主体不可变干声（指纹 #${audio.fingerprint.slice(0, 8)}）`);
  };

  const needle = query.trim().toLowerCase();

  const visibleBuiltins = useMemo(() => {
    if (filter === "custom") return [];
    return SFX_PRESETS.filter((item) => {
      if (filter === "fav" && !favSet.has(item.id)) return false;
      if (filter !== "all" && filter !== "fav" && item.category !== filter) return false;
      if (!needle) return true;
      return (
        item.name.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.tags.some((tag) => tag.toLowerCase().includes(needle))
      );
    });
  }, [filter, favSet, needle]);

  const visibleCustoms = useMemo(() => {
    if (filter !== "all" && filter !== "custom") return [];
    return customs.filter((item) => {
      if (!needle) return true;
      return item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle);
    });
  }, [filter, customs, needle]);

  return (
    <div className={`sfxlib ${compact ? "compact" : ""}`}>
      <div className="sfxlib-top">
        <label className="sfxlib-search">
          <Icon name="search" size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索音效，如金币、次元斩"
            aria-label="搜索预设音效"
          />
          {query && (
            <button type="button" className="icon-btn tiny" onClick={() => setQuery("")} aria-label="清空搜索">
              <Icon name="close" size={12} />
            </button>
          )}
        </label>
        <div className="sfxlib-controls">
          <label className="sfxlib-ctrl">
            <span>音高</span>
            <input type="range" min={-12} max={12} step={1} value={pitch} onChange={(e) => setPitch(Number(e.target.value))} />
            <strong>{pitch > 0 ? `+${pitch}` : pitch} st</strong>
          </label>
          <label className="sfxlib-ctrl">
            <span>倍速</span>
            <input type="range" min={0.6} max={1.6} step={0.1} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
            <strong>{speed.toFixed(1)}×</strong>
          </label>
          {(pitch !== 0 || speed !== 1) && (
            <button type="button" className="sfxlib-btn" onClick={() => { setPitch(0); setSpeed(1); }}>
              <Icon name="reset" size={12} />重置
            </button>
          )}
        </div>
      </div>

      <div className="sfxlib-cats" role="tablist" aria-label="预设音效分类">
        <button type="button" role="tab" aria-selected={filter === "all"} className={`sfxlib-cat ${filter === "all" ? "on" : ""}`} onClick={() => setFilter("all")}>
          全部<em>{SFX_PRESETS.length + customs.length}</em>
        </button>
        <button type="button" role="tab" aria-selected={filter === "fav"} className={`sfxlib-cat ${filter === "fav" ? "on" : ""}`} onClick={() => setFilter("fav")}>
          ★ 收藏<em>{favSet.size}</em>
        </button>
        {SFX_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={filter === cat.id}
            className={`sfxlib-cat ${filter === cat.id ? "on" : ""}`}
            onClick={() => setFilter(cat.id)}
          >
            {cat.label}
            <em>{SFX_PRESETS.filter((p) => p.category === cat.id).length}</em>
          </button>
        ))}
        <button type="button" role="tab" aria-selected={filter === "custom"} className={`sfxlib-cat ${filter === "custom" ? "on" : ""}`} onClick={() => setFilter("custom")}>
          我的预设<em>{customs.length}</em>
        </button>
      </div>

      {status && (
        <div className="sfxlib-status" role="status">
          <Icon name="check" size={13} />
          <span>{status}</span>
        </div>
      )}

      <div className="sfxlib-grid">
        {visibleCustoms.map((item) => {
          const base = SFX_PRESETS.find((p) => p.id === item.basePresetId) ?? SFX_PRESETS[0]!;
          const cardId = `custom:${item.id}`;
          const isPlaying = playingId === cardId;
          const peaks = getCustomPreviewPeaks(item, base.id);
          const firstElem = item.vfxChain?.traits.find((t) => t.elementId)?.elementId;
          const waveColor = firstElem ? ELEMENT_DEFS[firstElem].color : base.accentColor;
          return (
            <article key={cardId} className={`sfxlib-card ${isPlaying ? "playing" : ""}`}>
              <div className="sfxlib-card-head">
                <button
                  type="button"
                  className="sfxlib-play"
                  onClick={() => handlePlay(cardId, base.id, item.pitchSemitones, item.speed, item.vfxChain)}
                  aria-label={isPlaying ? `停止 ${item.name}` : `试听 ${item.name}`}
                >
                  <Icon name={isPlaying ? "close" : "play"} size={12} />
                </button>
                <div className="sfxlib-title-wrap">
                  <span className="sfxlib-title" title={item.name}>{item.name}</span>
                  <span className="sfxlib-sub">
                    {item.vfxChain?.traits.length ? `工坊合成 · ${item.vfxChain.traits.length} 特性链` : `我的预设 · ${item.pitchSemitones >= 0 ? `+${item.pitchSemitones}` : item.pitchSemitones}st · ${item.speed.toFixed(1)}×`}
                  </span>
                </div>
                <button type="button" className="sfxlib-fav" onClick={() => deleteCustom(item.id)} title="删除自定义预设" aria-label={`删除 ${item.name}`}>
                  <Icon name="trash" size={12} />
                </button>
              </div>
              <MiniWave
                peaks={peaks}
                color={waveColor}
                progressRef={progressRef}
                playing={isPlaying}
                onClick={() => handlePlay(cardId, base.id, item.pitchSemitones, item.speed, item.vfxChain)}
              />
              <p className="sfxlib-desc">{item.description}</p>
              <div className="sfxlib-foot">
                <span className="sfxlib-tag">{CAT_LABEL.get(item.category) ?? "自定义"}</span>
                <div className="sfxlib-actions">
                  {onPickDry && (
                    <button type="button" className="sfxlib-btn primary" onClick={() => handlePickDry(item.name, base.id, item.pitchSemitones, item.speed, item.vfxChain)}>
                      设为干声
                    </button>
                  )}
                  {onAddToProject && (
                    <button type="button" className="sfxlib-btn" onClick={() => handleAddToProject(item.name, base.id, item.pitchSemitones, item.speed, item.vfxChain)}>
                      <Icon name="plus" size={11} />入库
                    </button>
                  )}
                  <button type="button" className="sfxlib-btn" onClick={() => handleDownload(item.name, base.id, item.pitchSemitones, item.speed, item.vfxChain)} title="下载 WAV">
                    <Icon name="download" size={11} />WAV
                  </button>
                </div>
              </div>
            </article>
          );
        })}

        {visibleBuiltins.map((def) => {
          const isPlaying = playingId === def.id;
          const isFav = favSet.has(def.id);
          const peaks = getPresetPreviewPeaks(def.id);
          const durText = Math.max(0.12, def.durationSec / speed).toFixed(2);
          return (
            <article key={def.id} className={`sfxlib-card ${isPlaying ? "playing" : ""}`}>
              <div className="sfxlib-card-head">
                <button
                  type="button"
                  className="sfxlib-play"
                  onClick={() => handlePlay(def.id, def.id)}
                  aria-label={isPlaying ? `停止 ${def.name}` : `试听 ${def.name}`}
                >
                  <Icon name={isPlaying ? "close" : "play"} size={12} />
                </button>
                <div className="sfxlib-title-wrap">
                  <span className="sfxlib-title" title={def.name}>{def.name}</span>
                  <span className="sfxlib-sub">{CAT_LABEL.get(def.category)} · {durText}s</span>
                </div>
                <button
                  type="button"
                  className={`sfxlib-fav ${isFav ? "on" : ""}`}
                  onClick={() => toggleFav(def.id)}
                  title={isFav ? "取消收藏" : "收藏此音效"}
                  aria-label={isFav ? `取消收藏 ${def.name}` : `收藏 ${def.name}`}
                >
                  {isFav ? "★" : "☆"}
                </button>
              </div>
              <MiniWave
                peaks={peaks}
                color={def.accentColor}
                progressRef={progressRef}
                playing={isPlaying}
                onClick={() => handlePlay(def.id, def.id)}
              />
              <div className="sfxlib-foot">
                <span className="sfxlib-desc-inline" title={def.description}>{def.description}</span>
                <div className="sfxlib-actions">
                  {(pitch !== 0 || speed !== 1) && (
                    <button type="button" className="sfxlib-btn" onClick={() => saveAsCustom(def)} title="将当前变调/变速版本另存为我的预设">
                      另存
                    </button>
                  )}
                  {onPickDry && (
                    <button type="button" className="sfxlib-btn primary" onClick={() => handlePickDry(def.name, def.id)}>
                      设为干声
                    </button>
                  )}
                  {onAddToProject && (
                    <button type="button" className="sfxlib-btn" onClick={() => handleAddToProject(def.name, def.id)} title="放入当前项目「资源 › 声音」">
                      <Icon name="plus" size={11} />入库
                    </button>
                  )}
                  <button type="button" className="sfxlib-btn" onClick={() => handleDownload(def.name, def.id)} title="下载 16-bit WAV">
                    <Icon name="download" size={11} />WAV
                  </button>
                </div>
              </div>
            </article>
          );
        })}

        {visibleBuiltins.length === 0 && visibleCustoms.length === 0 && (
          <div className="sfxlib-empty">
            {filter === "fav"
              ? "还没有收藏的预设音效，点卡片右上角 ☆ 即可收藏。"
              : filter === "custom"
                ? "还没有自定义预设：调节上方音高或倍速后点卡片上的“另存”，或在节点工坊保存组合音效。"
                : `没有找到匹配“${query}”的预设音效。`}
          </div>
        )}
      </div>
    </div>
  );
}

export function SfxStudioPage(props: StudioPageProps) {
  return (
    <StudioShell {...props} studio="sfx">
      <div className="sfx-page"><PresetSfxBrowser onAddToProject={props.context?.addAudio} /></div>
    </StudioShell>
  );
}

export default PresetSfxBrowser;
