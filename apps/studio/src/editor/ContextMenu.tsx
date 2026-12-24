import { useLayoutEffect, useRef, useState } from "react";
import { MenuList, useDismiss } from "../shell/Menu";
import type { Checked, Handlers, MenuEntry } from "../shell/commands";

/** 右键菜单：开在鼠标位置，靠近窗口边缘时往里收。 */
export function ContextMenu({ x, y, items, handlers, checked, onClose }: {
  x: number;
  y: number;
  items: MenuEntry[];
  handlers: Handlers;
  checked?: Checked;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useDismiss(ref, true, onClose, "menu");
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    setPos({ x: Math.max(8, Math.min(x, window.innerWidth - box.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - box.height - 8)) });
  }, [x, y]);
  return (
    <div ref={ref} className="menu-pop context-menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(event) => event.preventDefault()}>
      <MenuList items={items} handlers={handlers} checked={checked} onDone={onClose} icons />
    </div>
  );
}
