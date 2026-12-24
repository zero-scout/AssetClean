import { Fragment, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "./primitives/focus";
import { Icon } from "./Icon";
import type { LessonDemoVideo, LessonStepImage } from "./site/lessons-data";
import "./lesson-media.css";

/** 解析正文里的 `行内代码` 与 **重点加粗**，不裸露原始反引号或星号。 */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return <code key={index} className="lr-inline-code">{part.slice(1, -1)}</code>;
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return <strong key={index}>{part.slice(2, -2)}</strong>;
        }
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}

function formatChapterTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Cupertino-White 懒加载实操微视频卡片：
 * - 点击播放或章节前仅渲染 `.webp` 海报图，不挂载 `<video>`，保证首屏 `.mp4` 零网络请求；
 * - 点击播放或任意章节芯片后立即挂载静音 H.264 `<video>` 播放，并支持按章节秒数精准跳转。
 */
export function LessonVideoCard({ video, compact = false }: { video: LessonDemoVideo; compact?: boolean }) {
  const [activated, setActivated] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingSeekRef = useRef<number | null>(null);

  // 切课换视频时重置回零流量海报态
  useEffect(() => {
    setActivated(false);
    setCurrentTime(0);
    setLoadError(false);
    pendingSeekRef.current = null;
  }, [video.src]);

  useEffect(() => {
    if (!activated) return;
    const el = videoRef.current;
    if (!el) return;
    el.muted = true;
    void el.play().catch(() => undefined);
  }, [activated, video.src]);

  const seekAndPlay = (chapter: number) => {
    // Chromium 精确跳到相邻字幕的共用边界时，可能把上一条也留在画面上。
    const seconds = chapter > 0 ? chapter + 0.05 : 0;
    setLoadError(false);
    const el = videoRef.current;
    if (activated && el) {
      const target =
        Number.isFinite(el.duration) && el.duration > 0
          ? Math.min(seconds, Math.max(0, el.duration - 0.25))
          : seconds;
      if (el.readyState >= 1) {
        el.currentTime = target;
        setCurrentTime(target);
      } else {
        pendingSeekRef.current = seconds;
      }
      el.muted = true;
      void el.play().catch(() => undefined);
      return;
    }
    pendingSeekRef.current = seconds;
    setCurrentTime(seconds);
    setActivated(true);
  };

  const applyPendingSeek = () => {
    const el = videoRef.current;
    if (!el) return;
    if (pendingSeekRef.current !== null) {
      const raw = pendingSeekRef.current;
      const target =
        Number.isFinite(el.duration) && el.duration > 0
          ? Math.min(raw, Math.max(0, el.duration - 0.25))
          : raw;
      el.currentTime = target;
      setCurrentTime(target);
      pendingSeekRef.current = null;
    }
    el.muted = true;
    void el.play().catch(() => undefined);
  };

  const activeChapterIndex = (() => {
    if (!activated || !video.chapters || video.chapters.length === 0) return -1;
    let idx = 0;
    for (let i = 0; i < video.chapters.length; i += 1) {
      if (currentTime + 0.3 >= video.chapters[i]!.seconds) idx = i;
    }
    return idx;
  })();

  return (
    <section
      className={`lr-video-card ${compact ? "is-compact" : ""}`}
      aria-label={`实操视频演示：${video.title}`}
    >
      <div className="lr-video-head">
        <strong className="lr-video-title">{video.title}</strong>
        <span className="lr-video-dur">{video.duration}</span>
      </div>

      <div className="lr-video-stage">
        {!activated ? (
          <button
            type="button"
            className="lr-video-facade"
            onClick={() => seekAndPlay(0)}
            aria-label={`播放实操视频：${video.title}`}
          >
            <img
              src={`${video.poster}?v=voyage2`}
              alt={video.title}
              className="lr-video-poster"
              decoding="async"
            />
            <span className="lr-video-scrim" aria-hidden="true" />
            <span className="lr-video-play-pill">
              <span className="lr-video-play-dot">
                <Icon name="play" size={16} />
              </span>
              <span>播放实操演示</span>
            </span>
            <span className="lr-video-badge-corner" aria-hidden="true">静音演示</span>
          </button>
        ) : loadError ? (
          <div className="lr-video-fallback" role="status">
            <img src={`${video.poster}?v=voyage2`} alt={video.title} className="lr-video-poster is-dim" decoding="async" />
            <div className="lr-video-fallback-msg">
              <Icon name="alert" size={16} />
              <span>视频加载失败，可稍后重试或继续按下方图文步骤操作。</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => seekAndPlay(0)}>
                重试播放
              </button>
            </div>
          </div>
        ) : (
          <video
            ref={videoRef}
            className="lr-video-el"
            src={`${video.src}?v=voyage2`}
            poster={`${video.poster}?v=voyage2`}
            autoPlay
            muted
            playsInline
            controls
            loop
            preload="metadata"
            onLoadedMetadata={applyPendingSeek}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onError={() => setLoadError(true)}
          >
            <track kind="captions" src={video.src.replace(/\.mp4$/, ".vtt")} srcLang="zh-CN" label="简体中文" default />
          </video>
        )}
      </div>

      <div className="lr-video-foot">
        <p className="lr-video-caption">{video.caption}</p>
        {video.chapters && video.chapters.length > 0 && (
          <div className="lr-video-chapters" role="group" aria-label="视频章节快速跳转">
            {video.chapters.map((ch, idx) => (
              <button
                key={`${ch.seconds}-${ch.label}`}
                type="button"
                className={`lr-video-chapter ${activeChapterIndex === idx ? "on" : ""}`}
                onClick={() => seekAndPlay(ch.seconds)}
              >
                <code>{formatChapterTime(ch.seconds)}</code>
                <span>{ch.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** 步骤实拍图组件：懒加载、圆角边框与点击放大预览。 */
export function LessonStepFigure({
  image,
  onPreview,
}: {
  image: LessonStepImage;
  onPreview: (img: LessonStepImage) => void;
}) {
  return (
    <figure className="lr-shot-figure">
      <button
        type="button"
        className="lr-shot-btn"
        onClick={() => onPreview(image)}
        aria-label={`放大查看截图：${image.alt}`}
      >
        <img
          src={`${image.src}?v=voyage2`}
          alt={image.alt}
          className="lr-shot-img"
          loading="lazy"
          decoding="async"
        />
        <span className="lr-shot-zoom" aria-hidden="true">
          <Icon name="zoomIn" size={13} />
          点击放大
        </span>
      </button>
      {image.caption && <figcaption className="lr-shot-caption">{image.caption}</figcaption>}
    </figure>
  );
}

/** 截图大图灯箱（Portal 挂载，Esc 或点击遮罩关闭）。 */
export function LessonImageLightbox({
  image,
  onClose,
}: {
  image: LessonStepImage | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, onClose, !!image);

  if (!image || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={dialogRef} tabIndex={-1} data-tour-pause="true"
      className="lr-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={image.alt}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="lr-lightbox-card">
        <div className="lr-lightbox-bar">
          <span>{image.caption ?? image.alt}</span>
          <button type="button" className="lr-lightbox-close" onClick={onClose} aria-label="关闭大图预览">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="lr-lightbox-body">
          <img src={`${image.src}?v=voyage2`} alt={image.alt} className="lr-lightbox-img" decoding="async" />
        </div>
      </div>
    </div>,
    document.body,
  );
}
