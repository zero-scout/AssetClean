import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Rect } from "../model";

export const FREEFORM_HALF = 20000;
const clampZoom = (value: number, minimum = 0.05) => Math.min(8, Math.max(minimum, value));

/** 全部使用屏幕坐标，避开控制点、画板标题和悬浮工具。视口放不下时优先保留作品。 */
export function placeSelectionCaption(box: Rect, size: Pick<Rect, "width" | "height">, view: Rect, obstacles: Rect[], boards: Rect[] = []) {
  const { width, height } = size;
  const right = view.x + view.width;
  const bottom = view.y + view.height;
  if (box.x >= right || box.y >= bottom || box.x + box.width <= view.x || box.y + box.height <= view.y) return;
  const x = Math.max(view.x + 4, Math.min(right - width - 4, box.x + (box.width - width) / 2));
  const y = Math.max(view.y + 4, Math.min(bottom - height - 4, box.y + (box.height - height) / 2));
  const free = (p: Pick<Rect, "x" | "y">, areas: Rect[]) =>
    !areas.some(r => p.x < r.x + r.width + 4 && p.x + width > r.x - 4 && p.y < r.y + r.height + 4 && p.y + height > r.y - 4);
  const fits = (p: Pick<Rect, "x" | "y">) => p.x >= view.x && p.x + width <= right && p.y >= view.y &&
    p.y + height <= bottom && free(p, obstacles);
  const adjacent = [
    { x, y: box.y - height - 10 },
    { x, y: box.y + box.height + 10 },
    { x: box.x + box.width + 10, y },
    { x: box.x - width - 10, y },
  ];
  // 缩小后标注可能比图层本身大几倍。优先借用画板四周留白，保持小图标与相邻元素可见。
  const board = boards.find(b => b.width < width * 3 && box.x >= b.x - 1 && box.y >= b.y - 1 &&
    box.x + box.width <= b.x + b.width + 1 && box.y + box.height <= b.y + b.height + 1);
  if (board) {
    const outside = [
      { x, y: board.y + board.height + 10 },
      { x, y: board.y - height - 10 },
      { x: board.x + board.width + 10, y },
      { x: board.x - width - 10, y },
    ];
    const point = [...adjacent, ...outside].find(p => fits(p) && free(p, boards));
    if (point) return point;
  }
  return adjacent.find(fits);
}

// viewport 已扣除侧栏与标尺。上下分别给标签与工具条预留 56 和 80px。
export function fitZoom(width: number, height: number, bounds: Rect, reservedHeight = 136, minimum = 0.05) {
  if (![width, height, bounds.width, bounds.height].every(Number.isFinite)
    || width <= 64 || height <= reservedHeight || bounds.width <= 0 || bounds.height <= 0) return;
  return clampZoom(Math.min(1, (width - 64) / bounds.width, (height - reservedHeight) / bounds.height), minimum);
}

export function fitCanvasContent(width: number, height: number, bounds: Rect, hudBottom: number, dockInset = 68) {
  // 显式取景要容纳所有画板。横屏通知占用高度时，先保证上下两排工具之间可见。
  const short = height < 220;
  const top = short ? hudBottom + 5 : Math.max(56, hudBottom + 36);
  const bottom = short ? dockInset + 5 : Math.max(80, dockInset + 6);
  const zoom = fitZoom(width, height, bounds, top + bottom, 0);
  if (!zoom) return;
  const margin = (height - bounds.height * zoom) / 2;
  return { zoom, offsetY: Math.max(top - margin, Math.min(-12, margin - bottom)) };
}

type Options = { isFreeform: boolean; sceneKey: string; getContentBounds: () => Rect | undefined };
type Anchor = { x: number; y: number; clientX: number; clientY: number };

export function useCanvasViewport(canvasWidth: number, canvasHeight: number, options: Options) {
  const { isFreeform, sceneKey } = options;
  const boundsRef = useRef(options.getContentBounds);
  boundsRef.current = options.getContentBounds;
  const viewportRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ zoom: 1, manual: false, offsetY: 0 });
  const zoomRef = useRef(view.zoom);
  zoomRef.current = view.zoom;
  const anchor = useRef<Anchor | null>(null);
  const manual = useRef(false);
  const pendingBounds = useRef<Rect | undefined>(undefined);
  const raf = useRef(0);

  const enterManual = useCallback(() => {
    cancelAnimationFrame(raf.current);
    pendingBounds.current = undefined;
    manual.current = true;
  }, []);

  const worldPoint = useCallback((clientX?: number, clientY?: number) => {
    const viewport = viewportRef.current?.getBoundingClientRect();
    const frame = frameRef.current?.getBoundingClientRect();
    if (!viewport || !frame) return;
    const x = clientX ?? viewport.left + viewport.width / 2;
    const y = clientY ?? viewport.top + viewport.height / 2;
    return { x: (x - frame.left) / zoomRef.current, y: (y - frame.top) / zoomRef.current, clientX: x, clientY: y };
  }, []);

  const getViewportWorldCenter = useCallback(() => {
    const center = worldPoint();
    return { x: Math.round(center?.x ?? canvasWidth / 2), y: Math.round(center?.y ?? canvasHeight / 2) };
  }, [worldPoint, canvasWidth, canvasHeight]);

  const zoomAt = useCallback((target: number, clientX?: number, clientY?: number) => {
    if (!Number.isFinite(target)) return;
    enterManual();
    anchor.current = worldPoint(clientX, clientY) ?? null;
    setView({ zoom: clampZoom(target, Math.min(0.05, zoomRef.current)), manual: true, offsetY: 0 });
  }, [enterManual, worldPoint]);

  // 在 React 提交新的画板尺寸之后校准一次，避免旧 RAF 覆盖用户刚做的缩放。
  useLayoutEffect(() => {
    const point = anchor.current;
    anchor.current = null;
    const viewport = viewportRef.current;
    const box = frameRef.current?.getBoundingClientRect();
    if (!point || !viewport || !box) return;
    viewport.scrollLeft += box.left + point.x * view.zoom - point.clientX;
    viewport.scrollTop += box.top + point.y * view.zoom - point.clientY;
  }, [view]);

  const schedule = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const viewport = viewportRef.current;
      if (!viewport || viewport.closest("[inert],[hidden]") || getComputedStyle(viewport).visibility !== "visible") return;
      const box = viewport.getBoundingClientRect();
      const all = isFreeform ? boundsRef.current() : { x: 0, y: 0, width: canvasWidth, height: canvasHeight };
      const specific = pendingBounds.current;
      const bounds = specific ?? all ?? { x: -0.5, y: -0.5, width: 1, height: 1 };
      const hudBottom = (hudRef.current?.getBoundingClientRect().bottom ?? box.top) - box.top;
      const dockInset = box.bottom - (dockRef.current?.getBoundingClientRect().top ?? box.bottom);
      const fitted = fitCanvasContent(box.width, box.height, bounds, hudBottom, dockInset);
      if (!fitted) return;
      const offsetY = all || specific ? fitted.offsetY : 0;
      anchor.current = {
        x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
        clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 + offsetY,
      };
      setView({ zoom: fitted.zoom, manual: Boolean(specific), offsetY });
    });
  }, [canvasWidth, canvasHeight, isFreeform]);

  const fit = useCallback(() => {
    pendingBounds.current = undefined;
    manual.current = false;
    schedule();
  }, [schedule]);
  const fitBounds = useCallback((bounds: Rect) => {
    enterManual();
    // 保留目标直到手动平移或缩放。切回画布、通知收起时按实际可用区域重新取景。
    pendingBounds.current = bounds;
    schedule();
  }, [schedule, enterManual]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    fit();
    const onResize = () => { if (!manual.current || pendingBounds.current) schedule(); };
    const resize = new ResizeObserver(onResize);
    resize.observe(el);
    if (hudRef.current) resize.observe(hudRef.current);
    if (dockRef.current) resize.observe(dockRef.current);
    const visibility = new MutationObserver(onResize);
    for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
      visibility.observe(parent, { attributes: true, attributeFilter: ["inert", "hidden", "data-pane"] });
    }
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomAt(zoomRef.current * Math.exp(-event.deltaY * 0.0022), event.clientX, event.clientY);
      } else if (isFreeform || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) {
        enterManual();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf.current);
      resize.disconnect();
      visibility.disconnect();
      el.removeEventListener("wheel", onWheel);
    };
  }, [fit, schedule, sceneKey, isFreeform, enterManual, zoomAt]);

  return { viewportRef, frameRef, hudRef, dockRef, ...view, zoomRef, zoomAt, fit, fitBounds, enterManual, getViewportWorldCenter };
}
