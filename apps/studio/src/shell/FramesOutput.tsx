import { useEffect, useMemo, useRef, useState } from "react";
import { problemText } from "../editor/ai/common";
import { createId, type AnimationLoopMode, type StudioAnimation, type StudioAnimationFrame } from "../model";
import { atlasPlist, packAtlas } from "../tools/atlas";
import { downloadFiles, type OutFile } from "../tools/download";
import { canvasToBlob, toPngBlob } from "../tools/image";
import { buildCocosAnimClipJson, playbackSequence } from "../tools/spritesheet";
import { Icon } from "../ui/Icon";
import type { FrameEntry } from "./frames-source";
import type { FramesStudioContext } from "./FramesStudio";

export type PreviewBackdrop = "checker" | "dark" | "light";

export function FramesPreviewPlayer({
  frames,
  fps,
  loop,
  backdrop,
  onBackdrop,
}: {
  frames: FrameEntry[];
  fps: number;
  loop: AnimationLoopMode;
  backdrop: PreviewBackdrop;
  onBackdrop: (val: PreviewBackdrop) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(true);
  const [step, setStep] = useState(0);

  const sequence = useMemo(() => playbackSequence(frames.length, loop), [frames.length, loop]);
  const safeStep = sequence.length > 0 ? step % sequence.length : 0;
  const activeIdx = sequence[safeStep] ?? 0;
  const current = frames[activeIdx];

  useEffect(() => {
    setStep(0);
    setPlaying(true);
  }, [frames.length, loop]);

  useEffect(() => {
    if (!playing || sequence.length <= 1) return;
    const timer = window.setInterval(() => {
      setStep((prev) => {
        if (loop === "once" && prev >= sequence.length - 1) {
          setPlaying(false);
          return prev;
        }
        return (prev + 1) % sequence.length;
      });
    }, 1000 / Math.max(1, fps));
    return () => window.clearInterval(timer);
  }, [playing, sequence.length, fps, loop]);

  useEffect(() => {
    const canvas = ref.current;
    const pixels = current?.pixels;
    if (!canvas || !pixels) return;
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    const context = canvas.getContext("2d")!;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
  }, [current]);

  if (frames.length === 0) {
    return <div className="fs-player fs-backdrop-checker empty">暂无启用帧（请至少保留一帧）</div>;
  }

  return (
    <div className="fs-player-wrap">
      <div className={`fs-player fs-backdrop-${backdrop}`}>
        <canvas ref={ref} />
        <span className="fs-player-counter">第 {activeIdx + 1} / {frames.length} 帧</span>
      </div>
      <div className="fs-controls">
        <div className="fs-ctrl-left">
          <button
            type="button"
            className="icon-btn tiny"
            title="上一帧"
            aria-label="上一帧"
            onClick={() => {
              setPlaying(false);
              setStep((prev) => (prev - 1 + sequence.length) % Math.max(1, sequence.length));
            }}
          >
            <Icon name="chevronRight" size={12} className="flip" />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => {
              if (!playing && loop === "once" && safeStep >= sequence.length - 1) setStep(0);
              setPlaying((value) => !value);
            }}
          >
            {playing ? <span className="fs-pause-icon" aria-hidden="true" /> : <Icon name="play" size={12} />}
            {playing ? "暂停" : "播放"}
          </button>
          <button
            type="button"
            className="icon-btn tiny"
            title="下一帧"
            aria-label="下一帧"
            onClick={() => {
              setPlaying(false);
              setStep((prev) => (prev + 1) % Math.max(1, sequence.length));
            }}
          >
            <Icon name="chevronRight" size={12} />
          </button>
        </div>
        <div className="fs-ctrl-right">
          {([["checker", "棋盘"], ["dark", "深底"], ["light", "浅底"]] as Array<[PreviewBackdrop, string]>).map(([val, label]) => (
            <button key={val} type="button" className={`fs-bg-pill ${backdrop === val ? "on" : ""}`} onClick={() => onBackdrop(val)}>{label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function FramesExport({ activeFrames, animName, fps, loop, ctx, busy, setExportBusy, onStatus, onError }: {
  activeFrames: FrameEntry[];
  animName: string;
  fps: number;
  loop: AnimationLoopMode;
  ctx: Pick<FramesStudioContext, "addAnimation" | "onClose">;
  busy: boolean;
  setExportBusy: (busy: boolean) => void;
  onStatus: (message: string) => void;
  onError: (message?: string) => void;
}) {
  const buildAtlasPackage = async (): Promise<OutFile[]> => {
    const stem = animName.trim() || "sprite_anim";
    const inputs = activeFrames.map((frame, index) => ({
      name: `${stem}_${String(index + 1).padStart(3, "0")}`,
      pixels: frame.pixels,
      trim: true,
    }));
    const atlas = packAtlas(inputs, 4096, 2);
    const pngName = `${stem}.png`;
    const plist = atlasPlist(atlas, pngName);
    const animJson = buildCocosAnimClipJson(stem, fps, loop, inputs.map((item) => item.name));
    return [
      { name: pngName, data: await canvasToBlob(atlas.canvas) },
      { name: `${stem}.plist`, data: plist },
      { name: `${stem}.anim.json`, data: animJson },
    ];
  };

  const downloadAtlasZip = async () => {
    if (activeFrames.length === 0) return;
    setExportBusy(true);
    onError(undefined);
    try {
      const stem = animName.trim() || "sprite_anim";
      const files = await buildAtlasPackage();
      await downloadFiles(files, `${stem}_atlas.zip`);
      onStatus(`已导出 ${stem}_atlas.zip（含 .png + .plist + .anim.json）`);
    } catch (problem) {
      onError(problemText(problem, "导出图集失败"));
    } finally {
      setExportBusy(false);
    }
  };

  const downloadPngZip = async () => {
    if (activeFrames.length === 0) return;
    setExportBusy(true);
    onError(undefined);
    try {
      const stem = animName.trim() || "sprite_anim";
      const files: OutFile[] = await Promise.all(
        activeFrames.map(async (frame, index) => ({
          name: `${stem}_${String(index + 1).padStart(3, "0")}.png`,
          data: await toPngBlob(frame.pixels),
        })),
      );
      await downloadFiles(files, `${stem}_frames.zip`);
      onStatus(`已导出 ${files.length} 张 PNG 序列帧`);
    } catch (problem) {
      onError(problemText(problem, "导出 PNG 序列失败"));
    } finally {
      setExportBusy(false);
    }
  };

  const commitToProject = async (placeOnCanvas: boolean) => {
    if (activeFrames.length === 0 || !ctx.addAnimation) return;
    setExportBusy(true);
    onError(undefined);
    try {
      const stem = animName.trim() || "sprite_anim";
      const studioFrames: StudioAnimationFrame[] = await Promise.all(
        activeFrames.map(async (frame, index) => {
          const blob = await toPngBlob(frame.pixels);
          return {
            id: frame.id,
            name: `${stem}_${String(index + 1).padStart(3, "0")}.png`,
            width: frame.pixels.width,
            height: frame.pixels.height,
            blob,
            previewUrl: URL.createObjectURL(blob),
          };
        }),
      );
      const atlas = packAtlas(
        activeFrames.map((frame, index) => ({
          name: `${stem}_${String(index + 1).padStart(3, "0")}`,
          pixels: frame.pixels,
          trim: true,
        })),
        4096,
        2,
      );
      const anim: StudioAnimation = {
        id: createId("anim"),
        name: stem,
        fps,
        loop,
        width: studioFrames[0]!.width,
        height: studioFrames[0]!.height,
        frames: studioFrames,
        plist: atlasPlist(atlas, `${stem}.png`),
        createdAt: Date.now(),
      };
      ctx.addAnimation(anim, placeOnCanvas);
      if (placeOnCanvas) {
        ctx.onClose?.();
      } else {
        onStatus(`已存入项目动画库「${stem}」（${studioFrames.length} 帧）`);
      }
    } catch (problem) {
      onError(problemText(problem, "写入项目动画库失败"));
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <div className="fs-commit-bar">
      {ctx.addAnimation && (
        <>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy || activeFrames.length === 0} onClick={() => void commitToProject(false)}>
            <Icon name="plus" size={13} />存入项目动画
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || activeFrames.length === 0} onClick={() => void commitToProject(true)}>
            <Icon name="play" size={13} />加入画布并播放
          </button>
        </>
      )}
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy || activeFrames.length === 0} onClick={() => void downloadAtlasZip()}>
        <Icon name="download" size={13} />图集 + .plist + .anim.json
      </button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy || activeFrames.length === 0} onClick={() => void downloadPngZip()}>
        <Icon name="download" size={13} />PNG 序列 (.zip)
      </button>
    </div>
  );
}
