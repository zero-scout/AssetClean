import { useLayoutEffect, useRef, type RefObject } from "react";

const dialogs: { element: HTMLElement; returnFocus: HTMLElement[]; closeWorkspace?: () => void }[] = [];

/** 工坊参与全局跳转；确认框和输入弹窗保留自己的快捷键。 */
export function paletteScope() {
  const top = dialogs.at(-1);
  return top ? top.closeWorkspace ?? null : undefined;
}
const selector = 'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex]';

function focusable(dialog: HTMLElement) {
  return [...dialog.querySelectorAll<HTMLElement>(selector)].filter((el) =>
    el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert], [hidden]") &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
}

export function useDialogFocus(ref: RefObject<HTMLElement | null>, onEscape: () => void, enabled = true, closeWorkspace?: () => void) {
  const close = useRef(closeWorkspace);
  close.current = closeWorkspace;
  const isWorkspace = !!closeWorkspace;
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // React 可在子节点提交时执行 autoFocus，提前记下打开弹窗的控件。
  const returnFocus = useRef<HTMLElement[]>([]);
  if (enabled && !ref.current && typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    // 面板里的命令可能在同一次提交中用新弹窗替换面板。
    returnFocus.current = [document.activeElement, ...(dialogs.at(-1)?.returnFocus ?? [])];
  }
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!enabled || !dialog) return;
    const layer = { element: dialog, returnFocus: returnFocus.current, closeWorkspace: isWorkspace ? () => close.current?.() : undefined };
    dialogs.push(layer);
    const target = dialog.querySelector<HTMLElement>("[data-dialog-initial]") ??
      (dialog.contains(document.activeElement) ? document.activeElement as HTMLElement : focusable(dialog)[0]) ?? dialog;
    target.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (dialogs.at(-1) !== layer || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        escape.current();
      } else if (event.key === "Tab") {
        const elements = focusable(dialog);
        const index = elements.indexOf(document.activeElement as HTMLElement);
        if (!elements.length || index === -1 || (event.shiftKey ? index === 0 : index === elements.length - 1)) {
          event.preventDefault();
          (elements[event.shiftKey ? elements.length - 1 : 0] ?? dialog).focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const top = dialogs.at(-1) === layer;
      dialogs.splice(dialogs.indexOf(layer), 1);
      if (top) {
        const parent = dialogs.at(-1)?.element;
        const previous = layer.returnFocus.find((el) => el.isConnected && (!parent || parent.contains(el)));
        (previous ?? parent)?.focus({ preventScroll: true });
      }
    };
  }, [ref, enabled, isWorkspace]);
}
