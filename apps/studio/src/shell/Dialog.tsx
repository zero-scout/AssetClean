import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../ui/Icon";
import { useDialogFocus } from "../ui/primitives/focus";

export function Dialog({ title, icon, onClose, children, footer, allowCommands = false, width = 480 }: {
  title: string;
  icon?: IconName;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  allowCommands?: boolean;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, onClose, true, allowCommands ? onClose : undefined);
  const overlay = (
    <div className="dialog-overlay" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialogRef} className="dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-tour-pause="true" style={{ width }}>
        <header className="dialog-head">
          {icon && <span className="dialog-icon"><Icon name={icon} size={17} /></span>}
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭" data-dialog-close=""><Icon name="close" size={16} /></button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer className="dialog-foot">{footer}</footer>}
      </div>
    </div>
  );
  // 统一挂载到 document.body，避免被带 backdrop-filter / transform 的父容器（如 .site-nav）截断 position: fixed 遮罩
  return typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay;
}
