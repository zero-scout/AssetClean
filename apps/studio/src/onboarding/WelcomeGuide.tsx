import { useEffect, useState } from "react";
import { Icon } from "../ui/Icon";
import {
  CHECKLIST_STEPS,
  checklistProgress,
  chooseOnboardingIntent,
  dismissWelcome,
  hideChecklist,
  shouldShowWelcome,
  useOnboarding,
  type ChecklistKey,
} from "./onboarding";
import "./onboarding.css";

export function WelcomeGuide({
  busy,
  downloadStatus,
  onDownloadPsd,
  onOpenSample,
  onDismiss,
}: {
  busy: boolean;
  downloadStatus: "idle" | "loading" | "done" | "error";
  onDownloadPsd: () => void;
  onOpenSample: () => void;
  onDismiss?: () => void;
  onOpenSkin?: () => void;
  onOpenVfx?: () => void;
  onOpenSfx?: () => void;
  onOpenLearn?: () => void;
}) {
  const onboarding = useOnboarding();
  if (!shouldShowWelcome(onboarding)) return null;

  return (
    <section className="ob-welcome ob-welcome-slim" aria-label="新手快速上手">
      <div className="ob-welcome-main">
        <span className="ob-welcome-tag">快速上手</span>
        <p className="ob-welcome-line">
          打开《星港七日签到》跟着向导练习，或导入自己的 PSD / PNG。
        </p>
        <div className="ob-welcome-ctas">
          <button
            type="button"
            className="btn btn-ghost btn-sm ob-pill-btn"
            disabled={busy || downloadStatus === "loading"}
            onClick={() => {
              chooseOnboardingIntent("psd");
              onDownloadPsd();
            }}
          >
            {downloadStatus === "loading" ? "生成 PSD…" : downloadStatus === "done" ? "已下载 .psd" : "下载示例 .psd"}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm ob-pill-btn"
            disabled={busy}
            onClick={() => {
              chooseOnboardingIntent("psd");
              onOpenSample();
            }}
          >
            体验示例
          </button>
          <button
            type="button"
            className="icon-btn ob-dismiss-icon"
            onClick={() => {
              dismissWelcome();
              onDismiss?.();
            }}
            title="收起欢迎条（可从设置中重播新手引导）"
            aria-label="收起新手欢迎条"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      </div>
    </section>
  );
}

/** 侧栏底部 Apple 风格紧凑新手任务进度卡（4/4 完成后自动庆祝并收起）。 */
export function OnboardingChecklistCard({
  onRunStep,
}: {
  onRunStep: (step: ChecklistKey) => void;
}) {
  const onboarding = useOnboarding();
  const progress = checklistProgress(onboarding);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (progress.allDone) setExpanded(false);
  }, [progress.allDone]);

  if (onboarding.checklistHidden) return null;

  const pct = Math.round((progress.done / progress.total) * 100);

  return (
    <div className={`ob-side-card ${progress.allDone ? "done" : ""}`}>
      <button
        type="button"
        className="ob-side-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <div className="ob-side-title-row">
          <span className="ob-side-title">
            {progress.allDone ? (
              <>
                <Icon name="check" size={13} />
                新手任务已完成
              </>
            ) : (
              "新手任务"
            )}
          </span>
          <span className="ob-side-count">
            {progress.done} / {progress.total}
          </span>
        </div>
        <div className="ob-side-bar" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
        <span className="ob-side-next">
          {progress.allDone
            ? "已掌握核心流程 · 点击可回顾"
            : `下一步：${progress.nextStep?.title ?? ""}`}
        </span>
      </button>

      {expanded && (
        <div className="ob-side-list">
          {CHECKLIST_STEPS.map((step) => {
            const done = onboarding.checklist[step.key];
            return (
              <button
                key={step.key}
                type="button"
                className={`ob-check-item ${done ? "done" : ""}`}
                onClick={() => onRunStep(step.key)}
                title={step.hint}
              >
                <span className="ob-check-dot" aria-hidden="true">
                  {done && <Icon name="check" size={11} />}
                </span>
                <span className="ob-check-label">{step.title}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="ob-hide-link"
            onClick={() => hideChecklist(true)}
          >
            不再显示任务卡
          </button>
        </div>
      )}
    </div>
  );
}
