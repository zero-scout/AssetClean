import { useEffect, useState } from "react";
import { BRAND } from "./brand";
import { BrandMark } from "./BrandMark";

/** 首次进入 /editor/:id 时的静默阈值：<= 300ms 瞬开零闪烁，> 300ms 才展示带真实进度的轻加载遮罩。 */
export const EDITOR_LOAD_DELAY_MS = 300;

export type EditorLoadProgress = {
  stage: string;
  percent: number;
  loadedAssets?: number;
  totalAssets?: number;
};

export function clampLoadPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function formatEditorLoadDetail(progress: EditorLoadProgress): string | null {
  const total = progress.totalAssets ?? 0;
  if (!Number.isFinite(total) || total <= 0) return null;
  const loaded = Math.max(0, Math.min(total, Math.round(progress.loadedAssets ?? 0)));
  return `已读取 ${loaded} / ${total} 项资源`;
}

export function computeRemainingDelayMs(delayMs: number, startedAt?: number, now = Date.now()): number {
  if (!Number.isFinite(delayMs) || delayMs <= 0) return 0;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return delayMs;
  return Math.max(0, Math.round(delayMs - Math.max(0, now - startedAt)));
}

export function EditorLoadingOverlay({
  progress,
  firstEntry,
  delayMs = EDITOR_LOAD_DELAY_MS,
  startedAt,
  forceVisible = false,
}: {
  progress: EditorLoadProgress;
  firstEntry: boolean;
  delayMs?: number;
  startedAt?: number;
  forceVisible?: boolean;
}) {
  const initialRemaining = forceVisible ? 0 : computeRemainingDelayMs(delayMs, startedAt);
  const [visible, setVisible] = useState(initialRemaining <= 0);
  const [steadyOnMount] = useState(() => !forceVisible && initialRemaining <= 0);

  useEffect(() => {
    const remaining = forceVisible ? 0 : computeRemainingDelayMs(delayMs, startedAt);
    if (remaining <= 0) {
      setVisible(true);
      return;
    }
    setVisible(false);
    const timer = window.setTimeout(() => setVisible(true), remaining);
    return () => window.clearTimeout(timer);
  }, [delayMs, startedAt, forceVisible]);

  if (!visible) {
    return <div className="editor-loading-slot" aria-busy="true" />;
  }

  const pct = clampLoadPercent(progress.percent);
  const detail = formatEditorLoadDetail(progress);

  return (
    <div
      className={`editor-loading-overlay ${firstEntry ? "is-first" : "is-compact"}${steadyOnMount ? " is-steady" : ""}`}
      role="status"
      aria-live="polite"
      aria-label={progress.stage}
    >
      <div className="editor-loading-card">
        {firstEntry ? (
          <div className="editor-loading-head">
            <BrandMark size={36} />
            <div className="editor-loading-titles">
              <strong>{BRAND.name}</strong>
              <span>{progress.stage}</span>
            </div>
            <em className="editor-loading-pct">{pct}%</em>
          </div>
        ) : (
          <div className="editor-loading-head">
            <span className="spinner" aria-hidden="true" />
            <span className="editor-loading-stage">{progress.stage}</span>
            <em className="editor-loading-pct">{pct}%</em>
          </div>
        )}
        <progress className="editor-load-bar" value={pct} max={100} aria-label={progress.stage} />
        {detail && <div className="editor-loading-detail">{detail}</div>}
      </div>
    </div>
  );
}
