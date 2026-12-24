import { useLayoutEffect, useMemo, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

type PopoverProps = {
  open: boolean;
  label: string;
  anchorRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
};

export function Popover({ open, label, anchorRef, onClose, children }: PopoverProps & { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const owner = useMemo(() => open && typeof document !== "undefined"
    ? (anchorRef?.current ?? document.activeElement)?.closest<HTMLElement>('[aria-modal="true"]')
    : null, [open, anchorRef]);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const opener = anchorRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    // 模态框内保留 DOM 焦点顺序，并通过浏览器浮层避开父级的 overflow 和滤镜。
    if (owner) panel.showPopover?.();
    const position = () => {
      if (!opener) return;
      const rect = opener.getBoundingClientRect();
      const gap = 6;
      const above = rect.bottom + gap + panel.offsetHeight > window.innerHeight && rect.top >= panel.offsetHeight + gap;
      // 只写入由视口几何计算的像素坐标。
      panel.style.left = Math.max(gap, Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - gap)) + "px";
      panel.style.top = Math.max(gap, Math.min(above ? rect.top - panel.offsetHeight - gap : rect.bottom + gap, window.innerHeight - panel.offsetHeight - gap)) + "px";
    };
    position();
    const selected = panel.querySelector<HTMLElement>('button:enabled[role="menuitemradio"][aria-checked="true"]');
    (selected ?? panel.querySelector<HTMLElement>("button:enabled, input:enabled, a[href], [tabindex='0']") ?? panel).focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !opener?.contains(event.target)) close.current();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside, true);
    panel.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside, true);
      panel.removeEventListener("keydown", escape);
      if (opener?.isConnected && (panel.contains(document.activeElement) || document.activeElement === document.body)) opener.focus({ preventScroll: true });
    };
  }, [open, anchorRef, owner]);
  if (!open) return null;
  const panel = <div ref={ref} popover={owner ? "manual" : undefined} className="ui-popover" role="group" aria-label={label} tabIndex={-1} data-tour-pause="true">{children}</div>;
  return typeof document === "undefined" ? panel : createPortal(panel, owner ?? document.body);
}

export type MenuItem = { id: string; label: ReactNode; shortcut?: string; disabled?: boolean; checked?: boolean; danger?: boolean; onSelect: () => void };

export function Menu({ items, ...props }: PopoverProps & { items: MenuItem[] }) {
  function closeMenu() {
    props.anchorRef?.current?.focus({ preventScroll: true });
    props.onClose();
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (event.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (index + buttons.length - 1) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else if (event.key === "Tab") { closeMenu(); return; }
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  }
  return (
    <Popover {...props}>
      <div className="ui-menu" role="menu" aria-label={props.label} onKeyDown={navigate}>
        {items.map((item) => (
          <button key={item.id} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked}
            tabIndex={-1} disabled={item.disabled} className={item.danger ? "ui-menu-item danger" : "ui-menu-item"}
            onClick={() => { closeMenu(); item.onSelect(); }}>
            <span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        ))}
      </div>
    </Popover>
  );
}
