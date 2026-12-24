import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { playStereoPcm, type PlaybackHandle } from "../audio/playback";
import type { ImmutableDryAudio } from "../audio/wav";
import type { Pixels } from "../tools/image";
import type { AudioBakeResult } from "./audio-dsp";
import type { ForgeNotice } from "./SkillVfxForge";
import { VFX_SIZE, type SkillBodyRecipe } from "./types";

function pixelsToImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  const buf =
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
      ? (data as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(data);
  return new ImageData(buf, width, height);
}

export type WaveProgressPainter = (progress: number, isPlaying: boolean) => void;

export function useTimelinePlayback(
  active: boolean, recipe: SkillBodyRecipe, frames: Pixels[], dryAudio: ImmutableDryAudio,
  flushAudioBake: () => AudioBakeResult, setToast: (notice: ForgeNotice) => void,
) {
  // 舞台与播放状态（活跃播放帧号与音频进度存放在 ref，rAF 内零 React 重渲染）
  const [playing, setPlaying] = useState(true);
  const [frameIdx, setFrameIdx] = useState(0);
  const [audioPlaying, setAudioPlaying] = useState<"none" | "wet" | "dry">("none");
  const [volume, setVolume] = useState(0.9);

  const stageCanvasRef = useRef<HTMLCanvasElement>(null);
  const frameBadgeRef = useRef<HTMLSpanElement>(null);
  const frameSliderRef = useRef<HTMLInputElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const wavePainterRef = useRef<WaveProgressPainter | null>(null);
  const liveFrameIdxRef = useRef(0);
  const audioSessionIdRef = useRef(0);
  const lastPaintedForgeRef = useRef<{ imgs: ImageData[]; idx: number } | null>(null);
  const playbackRef = useRef<PlaybackHandle | null>(null);

  useEffect(() => () => {
    audioSessionIdRef.current += 1;
    playbackRef.current?.stop();
    playbackRef.current = null;
  }, []);

  // ---------- 128×128 像素动画主舞台播放（预构建 ImageData + 命令式 rAF 零 React 重渲染） ----------
  const frameImages = useMemo<ImageData[]>(() => {
    if (typeof ImageData === "undefined") return [];
    return frames.map((frame) => pixelsToImageData(frame.data, frame.width, frame.height));
  }, [frames]);

  const frameImagesRef = useRef<ImageData[]>(frameImages);
  frameImagesRef.current = frameImages;
  const recipeImpactFrameRef = useRef(recipe.impactFrame);
  recipeImpactFrameRef.current = recipe.impactFrame;
  const recipeFpsRef = useRef(recipe.fps);
  recipeFpsRef.current = recipe.fps;
  const recipeHasTimelineRef = useRef(Boolean(recipe.timeline?.length));
  recipeHasTimelineRef.current = Boolean(recipe.timeline?.length);

  const paintForgeFrame = useCallback((idx: number) => {
    const imgs = frameImagesRef.current;
    const count = imgs.length;
    const clampedIdx = count > 0 ? Math.max(0, Math.min(count - 1, Math.floor(idx))) : 0;
    liveFrameIdxRef.current = clampedIdx;

    const prev = lastPaintedForgeRef.current;
    if (prev && prev.imgs === imgs && prev.idx === clampedIdx) return;

    const canvas = stageCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const img = imgs[clampedIdx] ?? imgs[0];
        if (img) ctx.putImageData(img, 0, 0);
        else ctx.clearRect(0, 0, VFX_SIZE, VFX_SIZE);
      }
    }
    lastPaintedForgeRef.current = { imgs, idx: clampedIdx };

    const badge = frameBadgeRef.current;
    if (badge) {
      const isImpact = clampedIdx === recipeImpactFrameRef.current;
      badge.textContent = `F${clampedIdx + 1}/${count}${isImpact ? " · 冲击帧" : ""}`;
      badge.classList.toggle("impact", isImpact);
    }

    if (frameSliderRef.current) {
      frameSliderRef.current.value = String(clampedIdx);
    }

    const tlEl = timelineRef.current;
    if (tlEl) {
      const btns = tlEl.children;
      for (let i = 0; i < btns.length; i += 1) {
        const btn = btns[i] as HTMLElement;
        const s = Number(btn.dataset.start);
        const e = Number(btn.dataset.end);
        if (clampedIdx >= s && clampedIdx < e) {
          if (btn.getAttribute("aria-current") !== "step") btn.setAttribute("aria-current", "step");
        } else if (btn.hasAttribute("aria-current")) {
          btn.removeAttribute("aria-current");
        }
      }
    }
  }, []);

  useEffect(() => {
    const count = frames.length;
    liveFrameIdxRef.current = count > 0 ? liveFrameIdxRef.current % count : 0;
    setFrameIdx((idx) => (count > 0 ? idx % count : 0));
  }, [frames.length]);

  useLayoutEffect(() => {
    if (!active) return;
    const count = frameImages.length;
    const targetIdx =
      count > 0
        ? Math.max(0, Math.min(count - 1, playing ? liveFrameIdxRef.current : frameIdx))
        : 0;
    lastPaintedForgeRef.current = null;
    paintForgeFrame(targetIdx);
  }, [active, frameImages, frameIdx, playing, recipe.impactFrame, recipe.timeline, paintForgeFrame]);

  useEffect(() => {
    if (!active || !playing || audioPlaying === "wet" || frameImages.length <= 1) return;
    const frameCount = frameImages.length;
    const frameMs = 1000 / Math.max(1, recipe.fps);
    const startFrame = Math.max(0, Math.min(frameCount - 1, liveFrameIdxRef.current));
    let startMs = performance.now();
    let lastIdx = startFrame;
    let rafId = 0;

    const step = (now: number) => {
      if (now < startMs) startMs = now;
      const steps = Math.floor((now - startMs) / frameMs);
      const nextIdx = (startFrame + steps) % frameCount;
      if (nextIdx !== lastIdx) {
        lastIdx = nextIdx;
        paintForgeFrame(nextIdx);
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active, playing, audioPlaying, frameImages.length, recipe.fps, paintForgeFrame]);

  // ---------- 音频播放控制 ----------
  const stopAudio = useCallback(() => {
    audioSessionIdRef.current += 1;
    const prev = playbackRef.current;
    playbackRef.current = null;
    prev?.stop();
    wavePainterRef.current?.(0, false);
    setAudioPlaying("none");
  }, []);

  const triggerPlay = useCallback(
    (mode: "wet" | "dry", syncVfx = true) => {
      stopAudio();
      const sessionId = ++audioSessionIdRef.current;
      if (syncVfx) {
        liveFrameIdxRef.current = 0;
        setFrameIdx(0);
        setPlaying(true);
        paintForgeFrame(0);
      }
      const targetPcm = mode === "wet" ? flushAudioBake().pcm : dryAudio;
      setAudioPlaying(mode);
      wavePainterRef.current?.(0, true);
      try {
        playbackRef.current = playStereoPcm(targetPcm, {
          volume,
          onProgress: (ratio) => {
            if (audioSessionIdRef.current !== sessionId) return;
            wavePainterRef.current?.(ratio, ratio > 0);
            if (syncVfx && ratio > 0) {
              const totalFrames = frameImagesRef.current.length;
              if (totalFrames > 0) {
                const nextIdx = Math.min(totalFrames - 1, Math.floor(ratio * targetPcm.durationSec * recipeFpsRef.current));
                paintForgeFrame(nextIdx);
              }
            }
          },
          onEnded: () => {
            if (audioSessionIdRef.current !== sessionId) return;
            playbackRef.current = null;
            wavePainterRef.current?.(0, false);
            setAudioPlaying("none");
            if (syncVfx && recipeHasTimelineRef.current) {
              const lastIdx = Math.max(0, frameImagesRef.current.length - 1);
              liveFrameIdxRef.current = lastIdx;
              setFrameIdx(lastIdx);
              setPlaying(false);
              paintForgeFrame(lastIdx);
            } else {
              setFrameIdx(liveFrameIdxRef.current);
            }
          },
        });
      } catch (err) {
        if (audioSessionIdRef.current === sessionId) {
          playbackRef.current = null;
          wavePainterRef.current?.(0, false);
          setAudioPlaying("none");
        }
        setToast({ tone: "warn", text: err instanceof Error ? err.message : "音频播放受限" });
      }
    },
    [dryAudio, flushAudioBake, paintForgeFrame, stopAudio, volume, setToast],
  );

  const pause = () => {
    stopAudio();
    setFrameIdx(liveFrameIdxRef.current);
    setPlaying(false);
  };

  const togglePlaying = () => {
    if (playing) pause();
    else {
      stopAudio();
      setPlaying(true);
    }
  };

  const seek = (frame: number) => {
    stopAudio();
    liveFrameIdxRef.current = frame;
    setPlaying(false);
    setFrameIdx(frame);
    paintForgeFrame(frame);
  };

  const rewind = (resume = false) => {
    liveFrameIdxRef.current = 0;
    setFrameIdx(0);
    if (resume) setPlaying(true);
  };

  return {
    playing, audioPlaying, volume, setVolume, pause, togglePlaying, seek, rewind, triggerPlay, stopAudio,
    stageCanvasRef, frameBadgeRef, frameSliderRef, timelineRef, wavePainterRef,
  };
}

export type TimelinePlayback = ReturnType<typeof useTimelinePlayback>;
