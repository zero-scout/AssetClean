import { useCallback, useEffect, useRef, type RefObject } from "react";

/** 点外面或按 Esc 关闭。命令菜单在执行前先还焦，让随后打开的弹窗记住可返回的入口。 */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void, mode: "popup" | "menu" = "popup") {
  const closeRef = useRef(close);
  closeRef.current = close;
  const finish = useCallback(() => {
    ref.current?.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]')?.focus({ preventScroll: true });
    closeRef.current();
  }, [ref]);

  useEffect(() => {
    if (!open) return;
    const menu = mode === "menu";
    const onOutside = (event: Event) => {
      if (ref.current && !ref.current.contains(event.target as Node)) closeRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // 命令面板监听 document，先把焦点从即将卸载的菜单项退回按钮。
      if (menu && !event.repeat && !event.shiftKey && !event.altKey &&
        (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") return finish();
      if (event.key === "Escape") {
        if (!menu) return closeRef.current();
        event.preventDefault();
        event.stopPropagation();
        finish();
        return;
      }
      if (!menu || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menu"] button:not(:disabled)') ?? []);
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      const last = items.length - 1;
      const next = event.key === "Home" ? 0 : event.key === "End" ? last :
        event.key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? last : index - 1;
      event.preventDefault();
      items[next]?.focus();
    };
    document.addEventListener("pointerdown", onOutside, true);
    if (menu) document.addEventListener("focusin", onOutside);
    window.addEventListener("keydown", onKey, menu);
    return () => {
      document.removeEventListener("pointerdown", onOutside, true);
      if (menu) document.removeEventListener("focusin", onOutside);
      window.removeEventListener("keydown", onKey, menu);
    };
  }, [ref, open, finish, mode]);
  return finish;
}
