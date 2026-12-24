import { useRef, useState } from "react";
import { navigateTo } from "../router";
import { useDismiss } from "../shell/useDismiss";
import { Icon } from "../ui/Icon";

export type SupportButtonVariant = "sidebar" | "inline";

/** 侧栏或内联帮助入口：不再使用覆盖视口右下角的 fixed 悬浮球。 */
export function SupportButton({
  onLearn,
  onOpenSample,
  onReplayOnboarding,
  variant = "sidebar",
}: {
  onLearn: () => void;
  onOpenSample?: () => void;
  onReplayOnboarding?: () => void;
  variant?: SupportButtonVariant;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const hasWorkbenchGuides = Boolean(onOpenSample || onReplayOnboarding);

  return (
    <div className={`support support-${variant}`} ref={ref}>
      {open && (
        <div className="support-card" role="menu" aria-label="帮助与支持">
          <strong>需要帮助？</strong>
          <span className="muted">
            {hasWorkbenchGuides ? "重温引导、体验示例或联系我们。" : "先看看这些，找不到再告诉我们。"}
          </span>
          {onOpenSample && (
            <button type="button" role="menuitem" onClick={() => { setOpen(false); onOpenSample(); }}>
              <Icon name="play" size={15} />打开内置示例项目
            </button>
          )}
          {onReplayOnboarding && (
            <button type="button" role="menuitem" onClick={() => { setOpen(false); onReplayOnboarding(); }}>
              <Icon name="reset" size={15} />重新播放新手引导
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onLearn(); }}>
            <Icon name="book" size={15} />教学中心（26 课）
          </button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); navigateTo({ page: "site", name: "learn", sub: "naming" }); }}>
            <Icon name="layers" size={15} />图层命名规范
          </button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); navigateTo({ page: "site", name: "contact" }); }}>
            <Icon name="note" size={15} />反馈问题 / 加入交流群
          </button>
        </div>
      )}
      {variant === "inline" ? (
        <button
          type="button"
          className={`btn btn-ghost btn-sm support-trigger-inline ${open ? "on" : ""}`}
          onClick={() => setOpen((value) => !value)}
          title="帮助与支持"
          aria-label="帮助与支持"
          aria-expanded={open}
          aria-haspopup="menu"
        >
          <Icon name={open ? "close" : "headset"} size={15} />
          <span>帮助</span>
        </button>
      ) : (
        <button
          type="button"
          className={`icon-btn support-trigger ${open ? "on" : ""}`}
          onClick={() => setOpen((value) => !value)}
          title="帮助与新手引导"
          aria-label="帮助与新手引导"
          aria-expanded={open}
          aria-haspopup="menu"
        >
          <Icon name={open ? "close" : "headset"} size={16} />
        </button>
      )}
    </div>
  );
}
