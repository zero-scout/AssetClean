import { useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../Icon";
import { IconButton } from "./Button";
import { useDialogFocus } from "./focus";

export function Dialog({
  title,
  icon,
  onClose,
  children,
  footer,
  size = "md",
  role = "dialog",
  describedBy,
}: {
  title: string;
  icon?: IconName;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "wide";
  role?: "dialog" | "alertdialog";
  describedBy?: string;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, onClose);

  const overlay = (
    <div className="ui-dialog-overlay" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <section
        ref={dialogRef}
        className={`ui-dialog ui-dialog--${size}`}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        data-tour-pause="true"
      >
        <header className="ui-dialog-head">
          {icon && <span className="ui-dialog-icon"><Icon name={icon} size={17} /></span>}
          <h2 id={titleId}>{title}</h2>
          <IconButton aria-label="关闭" title="关闭" onClick={onClose} data-dialog-close="">
            <Icon name="close" size={16} />
          </IconButton>
        </header>
        <div className="ui-dialog-body" tabIndex={-1}>
          {children}
        </div>
        {footer && <footer className="ui-dialog-foot">{footer}</footer>}
      </section>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay;
}
