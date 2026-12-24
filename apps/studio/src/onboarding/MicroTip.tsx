import { BrandMark } from "../ui/BrandMark";
import { Icon } from "../ui/Icon";
import { markTipSeen, useOnboarding } from "./onboarding";
import "./onboarding.css";

export type MicroTipProps = {
  tipId: string;
  title: string;
  body: string;
  lessonHref?: string;
  lessonLabel?: string;
  onLessonClick?: () => void;
};

/** 首次进入专业子模块时展示一次，和工作区共用文档流。 */
export function MicroTip({ tipId, title, body, lessonHref, lessonLabel = "查看教程", onLessonClick }: MicroTipProps) {
  const onboarding = useOnboarding();
  if (onboarding.seenTips[tipId]) return null;

  return (
    <aside className="ob-microtip" role="note" aria-label={title}>
      <BrandMark size={26} />
      <div className="ob-microtip-copy">
        <strong>{title}</strong>
        <span>{body}</span>
      </div>
      <div className="ob-microtip-actions">
        {onLessonClick ? (
          <button
            type="button"
            className="ob-microtip-link"
            onClick={() => {
              markTipSeen(tipId);
              onLessonClick();
            }}
          >
            {lessonLabel}
            <Icon name="arrowRight" size={12} />
          </button>
        ) : lessonHref ? (
          <a
            className="ob-microtip-link"
            href={lessonHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${lessonLabel}（新标签页）`}
            onClick={() => markTipSeen(tipId)}
          >
            {lessonLabel}
            <Icon name="arrowRight" size={12} />
          </a>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => markTipSeen(tipId)}
        >
          知道了
        </button>
      </div>
    </aside>
  );
}
