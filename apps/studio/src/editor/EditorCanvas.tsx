import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode, type SetStateAction } from "react";
import { inheritedAppearance, updateNode, type Rect, type StudioAnimation, type StudioAsset, type StudioFrameMeta, type UiNode } from "../model";
import { DropdownButton, useDismiss } from "../shell/Menu";
import { SHAPE_ITEMS, type Handlers } from "../shell/commands";
import { playbackSequence } from "../tools/spritesheet";
import { ZoomControls } from "../ui/chrome";
import { Icon } from "../ui/Icon";
import { BitmapText } from "./BitmapText";
import { computeDropCanvasAnchor, isExternalAssetDrag, processCanvasDrop } from "./canvas-drop";
import type { EditorProps } from "./Editor";
import { CANVAS_PANEL_PRESETS } from "./panels";
import { Rulers } from "./Rulers";
import type { TranslatePreview } from "./ai/context";
import { fitFontSize } from "./ai/preview";
import { computeQuantizedTransform, prepareSnapTargets, quantizeCoord, snapSorted, type PreparedSnapTargets, type SnapGuide, type SnapResult } from "./snap";
import { moveSubtree, resolveGroupDragTarget, subtreeFrames } from "./tree";
import type { EditorAssets } from "./EditorSidebar";
import { FREEFORM_HALF, placeSelectionCaption, type useCanvasViewport } from "./useCanvasViewport";
import { KINDS, boundsOf, findContainingTopFrame, kindIcon, reparentNodesToFrames, topLevel, type EditorDocument } from "./useEditorDocument";

const CORNERS = ["nw", "ne", "sw", "se"] as const;
type Corner = (typeof CORNERS)[number];

const DRAG_GUIDES_CONTAINER_STYLE: CSSProperties = { position: "absolute", inset: 0, pointerEvents: "none", zIndex: "var(--z-sticky)" };
const GUIDE_INIT_STYLE: CSSProperties = { opacity: 0 };

function safeSetPointerCapture(target: Element, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // 合成事件、触控或窗口失焦时可能抛出 NotFoundError，静默忽略
  }
}

function safeReleasePointerCapture(target: Element, pointerId: number): void {
  try {
    if (typeof target.hasPointerCapture !== "function" || target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // 忽略指针释放边界异常
  }
}

type PendingDragMove = {
  clientX: number;
  clientY: number;
  ctrlOrMeta: boolean;
};
type DragNodeEntry = {
  id: string;
  frame: Rect;
  el: HTMLDivElement | null;
};
type Gesture = {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  frame: Rect;
  corner?: Corner;
  /** 拖动时整棵子树的起始位置（容器的子节点跟着走） */
  start?: Map<string, Rect>;
  /** 扁平兄弟 DOM 节点及其起始坐标（包含容器自身与全部后代 / 多选节点） */
  dragNodes?: DragNodeEntry[];
  /** 拖动时设置了 transform/willChange 的覆盖层元素（选框、多选框、批注钉），松手统一清理 */
  touchedOverlays?: Set<HTMLElement>;
  /** 拖动的顶层选中节点及其初始 frame（用于多选 .sel-outline 同步 GPU 位移） */
  movableTop?: Array<{ id: string; frame: Rect }>;
  /** 是否处于多选拖动 */
  isMulti?: boolean;
  /** 预排序吸附目标：画布边缘、中线和其他节点的边、中线（O(log N) 二分查找） */
  preparedTargets?: PreparedSnapTargets;
  /** rAF 合并：尚未刷新的最新指针事件 */
  pendingMove?: PendingDragMove;
  /** 当前挂起的 requestAnimationFrame ID */
  rafId?: number;
  /** 最近一次生效的吸附位移 */
  lastSnapped?: SnapResult;
  moved?: boolean;
  /** 在多选里点了一下没拖：松手后只选这一个 */
  pickOnRelease?: string;
};

type Pan = { pointerId: number; startX: number; startY: number; left?: number; top?: number };


type CanvasProps = Pick<EditorProps, "project" | "setProject" | "onNotice"> & {
  doc: EditorDocument;
  assets: EditorAssets;
  viewport: ReturnType<typeof useCanvasViewport>;
  checkpoint: () => void;
  preview: TranslatePreview;
  rulers: boolean;
  showDots: boolean;
  pixelGrid: boolean;
  snapPixel: boolean;
  panMode: boolean;
  tool: "hand" | "select";
  setTool: (tool: "hand" | "select") => void;
  framePickerOpen?: boolean;
  setFramePickerOpen?: Dispatch<SetStateAction<boolean>>;
  aigcOpen?: boolean;
  onToggleAigc?: () => void;
  leftPanelOpen: boolean;
  onShowLayers: () => void;
  onOpenNotes: () => void;
  onDropProjectFile?: (file: File) => void;
  openMenu: (event: MouseEvent, nodeId?: string) => void;
  handlers: Handlers;
  children: ReactNode;
};

export function EditorCanvas({
  doc, assets, project, setProject, onNotice, viewport, checkpoint, preview, rulers, showDots, pixelGrid,
  snapPixel, panMode, tool, setTool, framePickerOpen, setFramePickerOpen, aigcOpen, onToggleAigc, leftPanelOpen, onShowLayers, onOpenNotes, onDropProjectFile, openMenu, handlers, children,
}: CanvasProps) {
  const { selection, selectionRef, setSelection, setSelectedId, selected, selectionSet, projectRef,
    multi, multiBounds, topLevelTargets, canvasNodes, lockedEffectiveIds, unresolvedAnnoByNode,
    isFreeform, frameMeta, addFrame, addNode, toggleSelect } = doc;
  const { assetsById, animationsById, nodeAnimations, setAnimPlaying, animPlaying, addImages, addAudio } = assets;
  const { viewportRef, frameRef, hudRef, dockRef, zoom, zoomRef, zoomAt, fit, fitBounds, getViewportWorldCenter } = viewport;
  const { width: canvasWidth, height: canvasHeight } = project.canvas;
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const marqueeStart = useRef<{ pointerId: number; x: number; y: number; additive: boolean; base: string[]; moved: boolean } | null>(null);
  const [panning, setPanning] = useState(false);
  const [droppingAssets, setDroppingAssets] = useState(false);
  const [localFrameMenuOpen, setLocalFrameMenuOpen] = useState(false);
  const frameMenuOpen = framePickerOpen ?? localFrameMenuOpen;
  const setFrameMenuOpen = setFramePickerOpen ?? setLocalFrameMenuOpen;
  const framePopWrapRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const nodeElsRef = useRef(new Map<string, HTMLDivElement>());
  const frameHeaderElsRef = useRef(new Map<string, HTMLDivElement>());
  const selBoxRef = useRef<HTMLDivElement>(null);
  const selGroupRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const boardLabelRef = useRef<HTMLDivElement>(null);
  const multiOutlineElsRef = useRef(new Map<string, HTMLDivElement>());
  const annoPinElsRef = useRef(new Map<string, HTMLButtonElement>());
  const dragGuidesRef = useRef<HTMLDivElement>(null);
  const guideXRef = useRef<HTMLDivElement>(null);
  const guideYRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const pan = useRef<Pan | undefined>(undefined);
  const snapPixelRef = useRef(snapPixel);
  snapPixelRef.current = snapPixel;
  const canvasNodesRef = useRef(canvasNodes);
  canvasNodesRef.current = canvasNodes;
  const lockedEffectiveIdsRef = useRef(lockedEffectiveIds);
  lockedEffectiveIdsRef.current = lockedEffectiveIds;

  const { hiddenByParent, opacity } = useMemo(() => inheritedAppearance(project.root), [project.root]);
  const hiddenByParentRef = useRef(hiddenByParent);
  hiddenByParentRef.current = hiddenByParent;

  // 翻译预览：节点 id → 译文和（需要时缩小后的）字号
  const previewTexts = useMemo(() => {
    const table = preview ? project.i18n?.langs[preview.lang] : undefined;
    if (!preview || !table) return undefined;
    const map = new Map<string, { text: string; fontSize?: number }>();
    for (const node of canvasNodes) {
      const text = table[node.id];
      if (!text || (node.kind !== "text" && node.kind !== "button")) continue;
      const fontSize = preview.fit ? fitFontSize(text, node.textStyle ?? { fontSize: 24 }, node.frame) : undefined;
      map.set(node.id, { text, fontSize });
    }
    return map;
  }, [preview, project.i18n, canvasNodes]);

  const setFrame = useCallback((id: string, frame: Rect) => {
    setProject((current) => (current ? { ...current, root: updateNode(current.root, id, { frame }) } : current));
  }, [setProject]);

  // ---------- 平移（抓手 / 按住空格 / 鼠标中键） ----------
  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (!panMode && event.button !== 1) return;
    const scroller = viewportRef.current;
    if (!scroller) return;
    event.preventDefault();
    event.stopPropagation();
    safeSetPointerCapture(scroller, event.pointerId);
    if (!isFreeform && !viewport.manual) zoomAt(zoom);
    else viewport.enterManual();
    pan.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
    setPanning(true);
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const state = pan.current;
    const viewport = viewportRef.current;
    if (!state || !viewport || state.pointerId !== event.pointerId) return;
    // 第一次手动平移时，父组件先恢复画板中心，再记录滚动基准。
    state.left ??= viewport.scrollLeft;
    state.top ??= viewport.scrollTop;
    viewport.scrollLeft = state.left - (event.clientX - state.startX);
    viewport.scrollTop = state.top - (event.clientY - state.startY);
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    if (pan.current?.pointerId !== event.pointerId) return;
    if (viewportRef.current) safeReleasePointerCapture(viewportRef.current, event.pointerId);
    pan.current = undefined;
    setPanning(false);
  }

  // ---------- 拖动节点（扁平兄弟 DOM GPU translate3d 合成态）、拉角改尺寸 ----------
  const registerNodeEl = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) nodeElsRef.current.set(id, el);
    else nodeElsRef.current.delete(id);
  }, []);

  const updateDragGuides = useCallback((nextGuides: readonly SnapGuide[], currentZoom: number) => {
    let xGuide: SnapGuide | undefined;
    let yGuide: SnapGuide | undefined;
    for (let i = 0; i < nextGuides.length; i += 1) {
      const g = nextGuides[i]!;
      if (g.axis === "x") xGuide = g;
      else yGuide = g;
    }
    const xEl = guideXRef.current;
    if (xEl) {
      if (xGuide) {
        xEl.style.transform = `translate3d(${xGuide.pos * currentZoom}px, 0, 0)`;
        xEl.style.opacity = "1";
      } else {
        xEl.style.opacity = "0";
      }
    }
    const yEl = guideYRef.current;
    if (yEl) {
      if (yGuide) {
        yEl.style.transform = `translate3d(0, ${yGuide.pos * currentZoom}px, 0)`;
        yEl.style.opacity = "1";
      } else {
        yEl.style.opacity = "0";
      }
    }
  }, []);

  const clearDragVisuals = useCallback((state: Gesture) => {
    const dragNodes = state.dragNodes;
    if (dragNodes) {
      for (let i = 0; i < dragNodes.length; i += 1) {
        const el = dragNodes[i]!.el;
        if (el) {
          el.style.transform = "";
          el.style.willChange = "";
        }
      }
    }
    const overlays = state.touchedOverlays;
    if (overlays) {
      for (const el of overlays) {
        el.style.transform = "";
        el.style.willChange = "";
      }
      overlays.clear();
    }
    const xEl = guideXRef.current;
    if (xEl) {
      xEl.style.opacity = "0";
      xEl.style.transform = "";
      xEl.style.willChange = "";
    }
    const yEl = guideYRef.current;
    if (yEl) {
      yEl.style.opacity = "0";
      yEl.style.transform = "";
      yEl.style.willChange = "";
    }
  }, []);

  useEffect(() => {
    return () => {
      const state = gesture.current;
      if (state) {
        if (state.rafId !== undefined) cancelAnimationFrame(state.rafId);
        clearDragVisuals(state);
        gesture.current = undefined;
      }
    };
  }, [clearDragVisuals]);

  const applyDragMove = useCallback((state: Gesture, move: PendingDragMove) => {
    const currentZoom = zoomRef.current;
    const dx = (move.clientX - state.startX) / currentZoom;
    const dy = (move.clientY - state.startY) / currentZoom;
    const start = state.frame;
    const currentSnapPixel = snapPixelRef.current;

    // 按住 Ctrl / ⌘ 拖动不吸附
    const snapped: SnapResult =
      move.ctrlOrMeta || !state.preparedTargets
        ? { dx, dy, guides: [] }
        : snapSorted(start, dx, dy, state.preparedTargets, 6 / currentZoom);
    if (!state.moved && Math.round(snapped.dx) === 0 && Math.round(snapped.dy) === 0) return;
    state.moved = true;
    state.lastSnapped = snapped;

    // 1. 扁平兄弟 DOM 逐节点应用精确量化的 GPU translate3d（零 React 重渲染、零 Layout）
    const dragNodes = state.dragNodes;
    const overlays = state.touchedOverlays;
    if (dragNodes) {
      const nodeEls = nodeElsRef.current;
      const annoPinEls = annoPinElsRef.current;
      const frameHeaderEls = frameHeaderElsRef.current;
      const hasPins = annoPinEls.size > 0;
      const hasHeaders = frameHeaderEls.size > 0;
      for (let i = 0; i < dragNodes.length; i += 1) {
        const entry = dragNodes[i]!;
        const el = entry.el ?? nodeEls.get(entry.id) ?? null;
        const { tx, ty } = computeQuantizedTransform(entry.frame, snapped.dx, snapped.dy, currentSnapPixel);
        if (el) {
          if (!entry.el) {
            entry.el = el;
            el.style.willChange = "transform";
          }
          el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
        }
        if (hasHeaders) {
          const hdrEl = frameHeaderEls.get(entry.id);
          if (hdrEl) {
            if (overlays && !overlays.has(hdrEl)) {
              hdrEl.style.willChange = "transform";
              overlays.add(hdrEl);
            }
            hdrEl.style.transform = `translate3d(${tx * currentZoom}px, ${ty * currentZoom}px, 0) translateY(calc(-100% - 6px))`;
          }
        }
        if (hasPins) {
          const pinEl = annoPinEls.get(entry.id);
          if (pinEl) {
            if (overlays && !overlays.has(pinEl)) {
              pinEl.style.willChange = "transform";
              overlays.add(pinEl);
            }
            pinEl.style.transform = `translate3d(${tx * currentZoom}px, ${ty * currentZoom}px, 0) translate(-50%, -50%)`;
          }
        }
      }
    }

    // 2. 选框 / 多选外框位于 .artboard 外，位移需按 zoom 缩放
    if (state.isMulti) {
      const groupEl = selGroupRef.current;
      if (groupEl) {
        const { tx, ty } = computeQuantizedTransform(start, snapped.dx, snapped.dy, currentSnapPixel);
        if (overlays && !overlays.has(groupEl)) {
          groupEl.style.willChange = "transform";
          overlays.add(groupEl);
        }
        groupEl.style.transform = `translate3d(${tx * currentZoom}px, ${ty * currentZoom}px, 0)`;
      }
      const movableTop = state.movableTop;
      const outlineEls = multiOutlineElsRef.current;
      if (movableTop) {
        for (let i = 0; i < movableTop.length; i += 1) {
          const item = movableTop[i]!;
          const outlineEl = outlineEls.get(item.id);
          if (outlineEl) {
            const { tx, ty } = computeQuantizedTransform(item.frame, snapped.dx, snapped.dy, currentSnapPixel);
            if (overlays && !overlays.has(outlineEl)) {
              outlineEl.style.willChange = "transform";
              overlays.add(outlineEl);
            }
            outlineEl.style.transform = `translate3d(${tx * currentZoom}px, ${ty * currentZoom}px, 0)`;
          }
        }
      }
    } else {
      const selEl = selBoxRef.current;
      if (selEl) {
        const { tx, ty } = computeQuantizedTransform(start, snapped.dx, snapped.dy, currentSnapPixel);
        if (overlays && !overlays.has(selEl)) {
          selEl.style.willChange = "transform";
          overlays.add(selEl);
        }
        selEl.style.transform = `translate3d(${tx * currentZoom}px, ${ty * currentZoom}px, 0)`;
      }
    }

    // 3. 命令式更新吸附参考线（仅改 opacity + translate3d，零 Layout）
    updateDragGuides(snapped.guides, currentZoom);
  }, [updateDragGuides]);

  const startMove = useCallback((clickedNode: UiNode, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (event.shiftKey) {
      toggleSelect(clickedNode.id);
      return;
    }
    const currentProject = projectRef.current;
    const currentSelection = selectionRef.current;
    const currentLocked = lockedEffectiveIdsRef.current;
    // 若点击的节点位于已选中的祖先编组内，整体拖动该编组（双击仍可穿透进入组内单选，见 AUDIT-P2-08）
    const node = resolveGroupDragTarget(currentProject.root, currentSelection, clickedNode);
    // 点到多选里的某一个：整组一起拖；否则只选它
    const ids = currentSelection.includes(node.id) && currentSelection.length > 1 ? currentSelection : [node.id];
    if (ids.length === 1) setSelectedId(node.id);
    if (currentLocked.has(node.id)) return;
    const movableNodes = topLevel(currentProject.root, ids).filter((item) => !currentLocked.has(item.id));
    if (movableNodes.length === 0) return;
    const prev = gesture.current;
    if (prev) {
      if (prev.rafId !== undefined) cancelAnimationFrame(prev.rafId);
      clearDragVisuals(prev);
      gesture.current = undefined;
    }
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    checkpoint();
    const start = new Map<string, Rect>();
    for (const item of movableNodes) {
      for (const [id, frame] of subtreeFrames(item)) start.set(id, frame);
    }
    const dragNodes: DragNodeEntry[] = [];
    const nodeEls = nodeElsRef.current;
    for (const [id, frame] of start) {
      const el = nodeEls.get(id) ?? null;
      if (el) el.style.willChange = "transform";
      dragNodes.push({ id, frame, el });
    }
    if (guideXRef.current) guideXRef.current.style.willChange = "transform";
    if (guideYRef.current) guideYRef.current.style.willChange = "transform";
    const { width: cw, height: ch } = currentProject.canvas;
    const preparedTargets = collectSnapTargets(cw, ch, canvasNodesRef.current, start, hiddenByParentRef.current, currentProject.canvasMode === "freeform");
    gesture.current = {
      id: node.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      frame: movableNodes.length > 1 ? boundsOf(movableNodes) : node.frame,
      start,
      dragNodes,
      touchedOverlays: new Set(),
      movableTop: ids.length > 1 ? movableNodes.map((item) => ({ id: item.id, frame: item.frame })) : undefined,
      isMulti: ids.length > 1,
      preparedTargets,
      pickOnRelease: ids.length > 1 ? node.id : undefined,
    };
  }, [clearDragVisuals, checkpoint, setSelectedId, toggleSelect]);

  const drillSelectNode = useCallback((node: UiNode, event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    setSelectedId(node.id);
  }, [setSelectedId]);

  // ---------- 框选：在空白处按下拖动 ----------
  function canvasPoint(clientX: number, clientY: number) {
    const box = frameRef.current!.getBoundingClientRect();
    return { x: (clientX - box.left) / zoomRef.current, y: (clientY - box.top) / zoomRef.current };
  }

  function startMarquee(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !frameRef.current) return;
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    const point = canvasPoint(event.clientX, event.clientY);
    marqueeStart.current = { pointerId: event.pointerId, ...point, additive: event.shiftKey, base: event.shiftKey ? selection : [], moved: false };
  }

  function moveMarquee(event: PointerEvent<HTMLDivElement>) {
    const start = marqueeStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const point = canvasPoint(event.clientX, event.clientY);
    const rect = { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) };
    if (!start.moved && rect.width * zoomRef.current < 4 && rect.height * zoomRef.current < 4) return;
    start.moved = true;
    setMarquee(rect);
    const picked = pickInRect(project.root, rect);
    setSelection([...new Set([...start.base, ...picked])]);
  }

  function endMarquee(event: PointerEvent<HTMLDivElement>) {
    const start = marqueeStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    marqueeStart.current = null;
    setMarquee(null);
    // 只是点了一下空白：取消选择（按着 Shift 时保留）
    if (!start.moved && !start.additive) setSelection([]);
  }

  function startResize(corner: Corner, event: PointerEvent<HTMLSpanElement>) {
    if (!selected || lockedEffectiveIds.has(selected.id) || event.button !== 0) return;
    event.stopPropagation();
    const prev = gesture.current;
    if (prev) {
      if (prev.rafId !== undefined) cancelAnimationFrame(prev.rafId);
      clearDragVisuals(prev);
      gesture.current = undefined;
    }
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    checkpoint();
    gesture.current = { id: selected.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, frame: selected.frame, corner };
  }

  const moveGesture = useCallback((event: PointerEvent<HTMLElement>) => {
    const state = gesture.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (!state.corner) {
      state.pendingMove = {
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlOrMeta: event.ctrlKey || event.metaKey,
      };
      if (state.rafId === undefined) {
        state.rafId = requestAnimationFrame(() => {
          state.rafId = undefined;
          if (gesture.current !== state) return;
          const pending = state.pendingMove;
          if (!pending) return;
          state.pendingMove = undefined;
          applyDragMove(state, pending);
        });
      }
      return;
    }
    const dx = (event.clientX - state.startX) / zoomRef.current;
    const dy = (event.clientY - state.startY) / zoomRef.current;
    const start = state.frame;
    const currentSnapPixel = snapPixelRef.current;
    let { x, y, width, height } = start;
    if (state.corner.endsWith("w")) {
      width = Math.max(1, start.width - dx);
      x = start.x + start.width - width;
    } else {
      width = Math.max(1, start.width + dx);
    }
    if (state.corner.startsWith("n")) {
      height = Math.max(1, start.height - dy);
      y = start.y + start.height - height;
    } else {
      height = Math.max(1, start.height + dy);
    }
    setFrame(state.id, {
      x: quantizeCoord(x, currentSnapPixel),
      y: quantizeCoord(y, currentSnapPixel),
      width: Math.max(1, quantizeCoord(width, currentSnapPixel)),
      height: Math.max(1, quantizeCoord(height, currentSnapPixel)),
    });
  }, [applyDragMove, setFrame]);

  const endGesture = useCallback((event: PointerEvent<HTMLElement>) => {
    const state = gesture.current;
    if (state?.pointerId !== event.pointerId) return;
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    if (state.rafId !== undefined) {
      cancelAnimationFrame(state.rafId);
      state.rafId = undefined;
    }
    gesture.current = undefined;

    if (!state.corner) {
      // 快甩松手时若最后一次 pointermove 仍在待刷新队列中，同步计算最终吸附位置，不丢最后一像素
      if (state.pendingMove) {
        const finalMove = state.pendingMove;
        state.pendingMove = undefined;
        const currentZoom = zoomRef.current;
        const dx = (finalMove.clientX - state.startX) / currentZoom;
        const dy = (finalMove.clientY - state.startY) / currentZoom;
        const snapped: SnapResult =
          finalMove.ctrlOrMeta || !state.preparedTargets
            ? { dx, dy, guides: [] }
            : snapSorted(state.frame, dx, dy, state.preparedTargets, 6 / currentZoom);
        if (state.moved || Math.round(snapped.dx) !== 0 || Math.round(snapped.dy) !== 0) {
          state.moved = true;
          state.lastSnapped = snapped;
        }
      }

      clearDragVisuals(state);

      if (state.moved && state.lastSnapped) {
        const frames = state.start ?? new Map([[state.id, state.frame]]);
        const finalSnapped = state.lastSnapped;
        const currentSnapPixel = snapPixelRef.current;
        const movedTopIds = state.movableTop ? state.movableTop.map((item) => item.id) : [state.id];
        setProject((current) => {
          if (!current) return current;
          const movedRoot = moveSubtree(current.root, frames, finalSnapped.dx, finalSnapped.dy, currentSnapPixel);
          const nextRoot = current.canvasMode === "freeform"
            ? reparentNodesToFrames(movedRoot, current.frameMeta, movedTopIds)
            : movedRoot;
          return nextRoot === current.root ? current : { ...current, root: nextRoot };
        });
      }
    }

    if (!state.moved && state.pickOnRelease) setSelectedId(state.pickOnRelease);
  }, [clearDragVisuals, setProject, setSelectedId]);

  useEffect(() => {
    const resetDrop = () => {
      dragDepthRef.current = 0;
      setDroppingAssets(false);
    };
    window.addEventListener("dragend", resetDrop);
    window.addEventListener("drop", resetDrop);
    window.addEventListener("blur", resetDrop);
    return () => {
      window.removeEventListener("dragend", resetDrop);
      window.removeEventListener("drop", resetDrop);
      window.removeEventListener("blur", resetDrop);
    };
  }, []);

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!isExternalAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setDroppingAssets(true);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!isExternalAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (dragDepthRef.current === 0) dragDepthRef.current = 1;
    if (!droppingAssets) setDroppingAssets(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!isExternalAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDroppingAssets(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    if (!isExternalAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDroppingAssets(false);
    const frameRect = frameRef.current?.getBoundingClientRect();
    const anchor = frameRect
      ? computeDropCanvasAnchor(event.clientX, event.clientY, frameRect, zoomRef.current)
      : undefined;
    void processCanvasDrop({
      dataTransfer: event.dataTransfer,
      origin: typeof window !== "undefined" ? window.location.origin : undefined,
      anchor,
      addImages,
      addAudio,
      onDropProjectFile,
      onNotice,
    });
  };

  const finishFrame = useDismiss(framePopWrapRef, frameMenuOpen, () => setFrameMenuOpen(false), "menu");

  const frameStyle: CSSProperties = isFreeform
    ? { left: "50%", top: "50%", width: 1, height: 1 }
    : { width: canvasWidth * zoom, height: canvasHeight * zoom, marginLeft: (-canvasWidth * zoom) / 2, marginTop: (-canvasHeight * zoom) / 2 + viewport.offsetY };

  const currentFrame = isFreeform && selected ? findContainingTopFrame(project.root, frameMeta, selected.id) : undefined;
  const selectionBounds = multi ? multiBounds : selected?.visible && selected.id !== project.root.id && !hiddenByParent.has(selected.id) ? selected.frame : undefined;
  const visibleFrames = useMemo(
    () => (isFreeform ? project.root.children.filter((n) => n.visible && Boolean(frameMeta[n.id])) : []),
    [isFreeform, project.root.children, frameMeta],
  );

  // 标注随选框做 GPU 位移，拖动期间不逐帧读布局。仅在提交、缩放、平移或面板改变时重新避让。
  useLayoutEffect(() => {
    const caption = captionRef.current;
    const scroller = viewportRef.current;
    const selectionEl = selGroupRef.current ?? selBoxRef.current;
    if (!caption || !scroller || !selectionEl) return;
    const obstacles = [hudRef.current, dockRef.current, boardLabelRef.current, ...frameHeaderElsRef.current.values()]
      .filter((el): el is HTMLDivElement => el !== null);
    const boards = isFreeform ? visibleFrames.map(node => nodeElsRef.current.get(node.id)) : [frameRef.current];
    const update = () => {
      const box = selectionEl.getBoundingClientRect();
      const point = placeSelectionCaption(box, caption.getBoundingClientRect(), scroller.getBoundingClientRect(),
        obstacles.map(el => el.getBoundingClientRect()), boards.flatMap(el => el ? [el.getBoundingClientRect()] : []));
      caption.style.left = point ? `${point.x - box.left - selectionEl.clientLeft}px` : "0";
      caption.style.top = point ? `${point.y - box.top - selectionEl.clientTop}px` : "0";
      caption.style.visibility = point ? "" : "hidden";
    };
    update();
    const resize = new ResizeObserver(update);
    for (const el of [caption, scroller, ...obstacles]) resize.observe(el);
    scroller.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scroll", update);
    };
  }, [selection, selectionBounds, visibleFrames, isFreeform, frameRef, viewportRef, hudRef, zoom, rulers, viewport.manual, viewport.offsetY]);

  const selectionCaption = selectionBounds && (
    <div ref={captionRef} className="sel-caption">
      {multi ? (
        <span className="sel-name"><Icon name="layers" size={12} />已选 {topLevelTargets.length} 个</span>
      ) : selected && !frameMeta[selected.id] && (
        <span className="sel-name">
          {lockedEffectiveIds.has(selected.id) && <Icon name="lock" size={11} />}
          <Icon name={kindIcon(selected.kind)} size={12} />
          <span>{selected.name}</span>
        </span>
      )}
      <span className="sel-size">{multi ? Math.round(selectionBounds.width) : selectionBounds.width} × {multi ? Math.round(selectionBounds.height) : selectionBounds.height}</span>
    </div>
  );

  // 自由画布的原点只占 1px，参考线要延伸到整个舞台。
  const guides = (
    <div ref={dragGuidesRef} className="drag-guides" style={DRAG_GUIDES_CONTAINER_STYLE} aria-hidden="true">
      <div ref={guideXRef} className="guide x" style={GUIDE_INIT_STYLE} />
      <div ref={guideYRef} className="guide y" style={GUIDE_INIT_STYLE} />
    </div>
  );

  return (
    <section
      className={`canvas-col ${isFreeform ? "is-freeform" : ""} ${rulers ? "with-rulers" : ""} ${showDots ? "" : "no-dots"} ${droppingAssets ? "is-dropping-assets" : ""}`}
      aria-label="UI 画布"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {rulers && <Rulers viewportRef={viewportRef} frameRef={frameRef} zoom={zoom} selection={selectionBounds} />}
      {!leftPanelOpen && (
        <button type="button" className="ed-left-restore" onClick={onShowLayers} title="展开图层与资源面板">
          <Icon name="layers" size={13} />
          <span>图层 / 资源</span>
        </button>
      )}
      <div
        ref={viewportRef}
        data-tour-target="canvas-viewport"
        className={`viewport ${isFreeform ? "is-freeform" : ""} ${panMode ? "pan-mode" : ""} ${panning ? "panning" : ""}`}
        onPointerDownCapture={startPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
        <div
          className="stage"
          style={
            isFreeform
              ? { width: `calc(100% + ${FREEFORM_HALF * 2 * zoom}px)`, height: `calc(100% + ${FREEFORM_HALF * 2 * zoom}px)` }
              : viewport.manual
                ? { width: `calc(100% + ${canvasWidth * zoom}px)`, height: `calc(100% + ${canvasHeight * zoom}px)` }
                : { width: `max(100%, ${canvasWidth * zoom + 64}px)`, height: `max(100%, ${canvasHeight * zoom + 136}px)` }
          }
          onPointerDown={startMarquee}
          onPointerMove={moveMarquee}
          onPointerUp={endMarquee}
          onPointerCancel={endMarquee}
          onContextMenu={(event) => openMenu(event)}
        >
          <div className={`artboard-frame ${isFreeform ? "is-freeform" : ""}`} ref={frameRef} style={frameStyle} data-tour-target="canvas">
            {!isFreeform && (
              <div ref={boardLabelRef} className="artboard-label">
                <span>{project.name}</span>
                <span className="muted">{canvasWidth} × {canvasHeight}</span>
                {previewTexts && preview && <span className="muted">预览语言：{preview.lang}</span>}
              </div>
            )}
            <div
              className={`artboard ${isFreeform ? "is-freeform" : "checker"}`}
              style={
                isFreeform
                  ? ({ width: 0, height: 0, transform: `scale(${zoom})`, "--zoom": zoom } as CSSProperties)
                  : ({ width: canvasWidth, height: canvasHeight, backgroundColor: project.canvas.backgroundColor, transform: `scale(${zoom})`, "--zoom": zoom } as CSSProperties)
              }
            >
              {canvasNodes.map((node) => (
                <CanvasNode
                  key={node.id}
                  node={node}
                  frameMeta={frameMeta[node.id]}
                  selected={selectionSet.has(node.id)}
                  hiddenByParent={hiddenByParent.has(node.id)}
                  opacity={opacity.get(node.id) ?? 1}
                  asset={node.assetId ? assetsById.get(node.assetId) : undefined}
                  fontAsset={node.textStyle?.fontAssetId ? assetsById.get(node.textStyle.fontAssetId) : undefined}
                  animation={nodeAnimations[node.id] ? animationsById.get(nodeAnimations[node.id]!) : undefined}
                  animPlaying={animPlaying}
                  previewText={previewTexts?.get(node.id)?.text}
                  previewSize={previewTexts?.get(node.id)?.fontSize}
                  onRegisterEl={registerNodeEl}
                  onPointerDown={startMove}
                  onDoubleClick={drillSelectNode}
                  onPointerMove={moveGesture}
                  onPointerUp={endGesture}
                  onContextMenu={openMenu}
                />
              ))}
              {!isFreeform && pixelGrid && <div className="pixel-grid" />}
            </div>
            {visibleFrames.map((fNode) => {
              const isSelectedFrame = selectionSet.has(fNode.id);
              const width = fNode.frame.width * zoom;
              const preset = frameMeta[fNode.id]?.presetLabel;
              const shortName = preset && fNode.name.startsWith(`${preset} · `) ? fNode.name.slice(preset.length + 3) : fNode.name;
              return (
                <div
                  key={`fhdr-${fNode.id}`}
                  ref={(el) => {
                    if (el) frameHeaderElsRef.current.set(fNode.id, el);
                    else frameHeaderElsRef.current.delete(fNode.id);
                  }}
                  className={`frame-header-pill ${isSelectedFrame ? "on" : ""}`}
                  style={{ left: fNode.frame.x * zoom, top: fNode.frame.y * zoom, maxWidth: Math.min(340, width) }}
                  onPointerDown={(event) => startMove(fNode, event)}
                  onPointerMove={moveGesture}
                  onPointerUp={endGesture}
                  onPointerCancel={endGesture}
                  onContextMenu={(event) => openMenu(event, fNode.id)}
                  title={`${fNode.name} · ${Math.round(fNode.frame.width)} × ${Math.round(fNode.frame.height)}（拖动移动整块画板）`}
                >
                  {width >= 84 && <Icon name="frame" size={12} />}
                  <span>{width < 180 ? shortName : fNode.name}</span>
                  {width >= 240 && <em>{Math.round(fNode.frame.width)} × {Math.round(fNode.frame.height)}</em>}
                </div>
              );
            })}
            {multi && topLevelTargets.map((node) => (
              <div
                key={`multi-${node.id}`}
                ref={(el) => {
                  if (el) multiOutlineElsRef.current.set(node.id, el);
                  else multiOutlineElsRef.current.delete(node.id);
                }}
                className="sel-outline"
                style={{ left: node.frame.x * zoom, top: node.frame.y * zoom, width: Math.max(1, node.frame.width * zoom), height: Math.max(1, node.frame.height * zoom) }}
              />
            ))}
            {multi && multiBounds && (
              <div
                ref={selGroupRef}
                className="sel-group"
                style={{ left: multiBounds.x * zoom, top: multiBounds.y * zoom, width: Math.max(1, multiBounds.width * zoom), height: Math.max(1, multiBounds.height * zoom) }}
              >
                {selectionCaption}
              </div>
            )}
            {marquee && <div className="marquee" style={{ left: marquee.x * zoom, top: marquee.y * zoom, width: marquee.width * zoom, height: marquee.height * zoom }} />}
            {!multi && selected && selectionBounds && (() => {
              const selectedLocked = lockedEffectiveIds.has(selected.id);
              return (
                <div
                  ref={selBoxRef}
                  className={`sel-box k-${selected.kind} ${selectedLocked ? "locked" : ""}`}
                  data-narrow={selected.frame.width * zoom < 14 || undefined}
                  data-short={selected.frame.height * zoom < 14 || undefined}
                  style={{ left: selected.frame.x * zoom, top: selected.frame.y * zoom, width: Math.max(1, selected.frame.width * zoom), height: Math.max(1, selected.frame.height * zoom) }}
                >
                  {selectionCaption}
                  {!selectedLocked && CORNERS.map((corner) => (
                    <span key={corner} className={`sel-handle ${corner}`} onPointerDown={(event) => startResize(corner, event)} onPointerMove={moveGesture} onPointerUp={endGesture} onPointerCancel={endGesture} />
                  ))}
                </div>
              );
            })()}
            {!isFreeform && guides}
            {canvasNodes.map((node) => {
              const count = node.visible && !hiddenByParent.has(node.id) ? (unresolvedAnnoByNode.get(node.id) ?? 0) : 0;
              if (count === 0) return null;
              return (
                <button
                  key={`anno-${node.id}`}
                  ref={(el) => {
                    if (el) annoPinElsRef.current.set(node.id, el);
                    else annoPinElsRef.current.delete(node.id);
                  }}
                  type="button"
                  className="anno-pin"
                  style={{ left: (node.frame.x + node.frame.width) * zoom, top: node.frame.y * zoom }}
                  title={`查看「${node.name}」的 ${count} 条批注`}
                  aria-label={`查看 ${node.name} 的批注`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedId(node.id);
                    onOpenNotes();
                  }}
                >
                  <Icon name="note" size={11} />
                  <span>{count}</span>
                </button>
              );
            })}
          </div>
          {isFreeform && guides}
        </div>
      </div>

      <div ref={dockRef} className="tool-dock" role="toolbar" aria-label="工具">
        <button className={`dock-btn ${tool === "select" ? "on" : ""}`} onClick={() => setTool("select")} title="选择（V）" aria-label="选择"><Icon name="cursor" size={17} /></button>
        <button className={`dock-btn ${tool === "hand" ? "on" : ""}`} onClick={() => setTool("hand")} title="抓手（H，或按住空格）" aria-label="抓手"><Icon name="hand" size={17} /></button>
        <div className="ed-frame-dock-wrap" ref={framePopWrapRef}>
          <button
            type="button"
            className={`dock-btn ${frameMenuOpen ? "on" : ""}`}
            onClick={() => setFrameMenuOpen((value) => !value)}
            title="放入分辨率画板 Frame（F）"
            aria-label="插入画板"
            aria-expanded={frameMenuOpen}
            aria-haspopup="menu"
          >
            <Icon name="frame" size={17} />
          </button>
          {frameMenuOpen && (
            <div className="menu-pop ed-frame-pop" role="menu" aria-label="选择画板分辨率">
              <div className="ed-frame-pop-head">
                <strong>放入分辨率画板（Frame）</strong>
                <span>在同一无限画布上自由摆放多个界面</span>
              </div>
              <div className="ed-frame-pop-grid">
                {CANVAS_PANEL_PRESETS.map((preset) => (
                  <button
                    key={`${preset.label}-${preset.width}x${preset.height}`}
                    type="button"
                    role="menuitem"
                    className="ed-frame-preset-item"
                    onClick={() => {
                      finishFrame();
                      const added = addFrame(preset.width, preset.height, preset.label, getViewportWorldCenter());
                      fitBounds(added.bounds);
                    }}
                  >
                    <strong>{preset.label}</strong>
                    <span>{preset.width} × {preset.height}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <span className="dock-sep" />
        {KINDS.map((kind) => (
          <button key={kind.value} className="dock-btn" onClick={() => addNode(kind.value, getViewportWorldCenter())} title={`添加${kind.label}`} aria-label={`添加${kind.label}`}><Icon name={kind.icon} size={17} /></button>
        ))}
        <span className="dock-sep" />
        <DropdownButton label="" icon="shape" items={SHAPE_ITEMS} handlers={handlers} direction="up" align="center" className="dock-shape" title="形状（R 矩形，O 椭圆）" />
        {onToggleAigc && (
          <>
            <span className="dock-sep" />
            <button
              type="button"
              className={`dock-btn dock-aigc-btn ${aigcOpen ? "on" : ""}`}
              onClick={onToggleAigc}
              title="AIGC 创作工具（生图 / 换皮 / 抠图 / 拆图层 / 翻译 / 声音）"
              aria-label="打开 AIGC 创作工具"
            >
              <Icon name="sparkle" size={15} />
              <span>AI 工具</span>
            </button>
          </>
        )}
      </div>
      <div ref={hudRef} className="canvas-hud">
        {Object.keys(nodeAnimations).length > 0 && (
          <button
            type="button"
            className={`btn btn-sm anim-hud-btn ${animPlaying ? "on" : ""}`}
            onClick={() => setAnimPlaying((value) => !value)}
            title={animPlaying ? "暂停画布动画" : "播放画布动画"}
            aria-label={animPlaying ? "暂停画布动画" : "播放画布动画"}
          >
            {animPlaying ? <span className="fs-pause-icon" aria-hidden="true" /> : <Icon name="play" size={12} />}
            {animPlaying ? "暂停动画" : "播放动画"}
          </button>
        )}
        {isFreeform && (
          <select className="select fit-target" aria-label="适应范围" value="" onChange={event => {
            const scope = event.target.value;
            if (scope === "all") fit();
            if (scope === "frame" && currentFrame) fitBounds(currentFrame.frame);
            if (scope === "selection" && selectionBounds) fitBounds(selectionBounds);
          }}>
            <option value="" disabled>适应范围</option>
            <option value="all">全部内容</option>
            <option value="frame" disabled={!currentFrame}>当前画板</option>
            <option value="selection" disabled={!selectionBounds}>当前选区</option>
          </select>
        )}
        <ZoomControls zoom={zoom} onZoomOut={() => zoomAt(zoom / 1.25)} onZoomIn={() => zoomAt(zoom * 1.25)} onFit={fit} onActual={() => zoomAt(1)} onZoom={(value) => zoomAt(value)} />
      </div>
      {droppingAssets && (
        <div className="ed-canvas-drop-overlay" aria-hidden="true">
          <div className="ed-canvas-drop-pill">
            <span className="ed-canvas-drop-icon"><Icon name="upload" size={18} /></span>
            <div className="ed-canvas-drop-copy">
              <strong>松手将图片直接置入画布</strong>
              <span>自动按落点对齐 · 支持 PNG / JPG / WebP / GIF / SVG（聊天截图也可 Ctrl+V 粘贴）</span>
            </div>
          </div>
        </div>
      )}
      {children}
    </section>
  );
}

/** 收集并预排序拖动吸附目标（不含正在拖的子树和隐藏的节点）。 */
function collectSnapTargets(
  canvasWidth: number,
  canvasHeight: number,
  nodes: readonly UiNode[],
  skip: ReadonlyMap<string, Rect>,
  hiddenByParent: ReadonlySet<string>,
  isFreeform = false,
): PreparedSnapTargets {
  const xs = isFreeform ? [] : [0, canvasWidth / 2, canvasWidth];
  const ys = isFreeform ? [] : [0, canvasHeight / 2, canvasHeight];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (skip.has(node.id) || !node.visible || hiddenByParent.has(node.id)) continue;
    const { x, y, width, height } = node.frame;
    xs.push(x, x + width / 2, x + width);
    ys.push(y, y + height / 2, y + height);
  }
  return prepareSnapTargets({ xs, ys });
}

/** 框选：完整落在框里的节点；节点没被整个框住时再看它的子节点。 */
function pickInRect(root: UiNode, rect: Rect): string[] {
  const inside = (frame: Rect) => frame.x >= rect.x && frame.y >= rect.y && frame.x + frame.width <= rect.x + rect.width && frame.y + frame.height <= rect.y + rect.height;
  const picked: string[] = [];
  const walk = (node: UiNode) => {
    for (const child of node.children) {
      if (!child.visible) continue;
      if (inside(child.frame)) picked.push(child.id);
      else walk(child);
    }
  };
  walk(root);
  return picked;
}

const CanvasNode = memo(function CanvasNode({ node, frameMeta, selected, hiddenByParent = false, opacity, asset, fontAsset, animation, animPlaying = true, previewText, previewSize, onRegisterEl, onPointerDown, onDoubleClick, onPointerMove, onPointerUp, onContextMenu }: {
  node: UiNode;
  frameMeta?: StudioFrameMeta;
  selected: boolean;
  /** 上级节点隐藏了（画布是拍平画的，要单独告诉它） */
  hiddenByParent?: boolean;
  opacity: number;
  asset?: StudioAsset;
  /** 文字用的位图字体 */
  fontAsset?: StudioAsset;
  /** 节点绑定的序列帧动画 */
  animation?: StudioAnimation;
  animPlaying?: boolean;
  /** 翻译预览：显示这段译文（和缩小后的字号）代替原文，不改节点本身 */
  previewText?: string;
  previewSize?: number;
  onRegisterEl: (id: string, el: HTMLDivElement | null) => void;
  onPointerDown: (node: UiNode, event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (node: UiNode, event: MouseEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: MouseEvent, nodeId: string) => void;
}) {
  const setElRef = useCallback((el: HTMLDivElement | null) => {
    onRegisterEl(node.id, el);
  }, [onRegisterEl, node.id]);
  const [animStep, setAnimStep] = useState(0);
  const animSeq = useMemo(() => playbackSequence(animation?.frames.length ?? 0, animation?.loop ?? "loop"), [animation?.frames.length, animation?.loop]);
  useEffect(() => {
    setAnimStep(0);
  }, [animation?.id, animation?.frames.length, animation?.loop]);
  useEffect(() => {
    if (!animation || !animPlaying || animSeq.length <= 1) return;
    const timer = window.setInterval(() => {
      setAnimStep((prev) => {
        if (animation.loop === "once" && prev >= animSeq.length - 1) return prev;
        return (prev + 1) % animSeq.length;
      });
    }, 1000 / Math.max(1, animation.fps));
    return () => window.clearInterval(timer);
  }, [animation, animPlaying, animSeq.length]);

  const activeAnimFrame = animation && animSeq.length > 0
    ? animation.frames[animSeq[animStep % animSeq.length] ?? 0]
    : undefined;
  const isFrame = Boolean(frameMeta);
  const isEmptyContainer = node.kind === "container" && node.children.length === 0;
  const style: CSSProperties = {
    left: node.frame.x,
    top: node.frame.y,
    width: Math.max(1, node.frame.width),
    height: Math.max(1, node.frame.height),
    opacity,
    display: node.visible && !hiddenByParent ? undefined : "none",
    ...(isFrame && !frameMeta?.transparent ? { backgroundColor: frameMeta?.backgroundColor } : {}),
    // 空容器保留可点选热区，避免取消选中后变成画布死区（AUDIT-P2-08）
    pointerEvents: node.kind === "container" && !selected && !isEmptyContainer ? "none" : "auto",
  };
  const textStyle = node.textStyle ?? { fontSize: 24, color: "#ffffff", horizontalAlign: "center" as const, verticalAlign: "center" as const };
  const animUrl = activeAnimFrame?.previewUrl;
  const assetUrl = animUrl ?? asset?.previewUrl;
  const slice = animUrl ? undefined : asset?.slice;
  const outline = textStyle.outline;
  const placeholderButton = node.kind === "button" && !assetUrl && node.children.length === 0;
  return (
    <div
      ref={setElRef}
      data-node-id={node.id}
      className={`canvas-node ${node.kind} ${isFrame ? `is-frame${frameMeta?.transparent ? " checker" : ""}` : ""} ${isEmptyContainer ? "empty-container" : ""} ${placeholderButton ? "placeholder" : ""} ${selected ? "selected" : ""}`}
      style={style}
      onPointerDown={(event) => onPointerDown(node, event)}
      onDoubleClick={(event) => onDoubleClick?.(node, event)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(event) => onContextMenu(event, node.id)}
    >
      {assetUrl && slice && (
        // 九宫格预览：与 Cocos 的 SLICED 拉伸方式一致
        <div
          className="node-image"
          style={{
            borderStyle: "solid",
            borderColor: "transparent",
            borderWidth: `${slice.top}px ${slice.right}px ${slice.bottom}px ${slice.left}px`,
            borderImage: `url(${assetUrl}) ${slice.top} ${slice.right} ${slice.bottom} ${slice.left} fill / ${slice.top}px ${slice.right}px ${slice.bottom}px ${slice.left}px stretch`,
            boxSizing: "border-box",
          }}
        />
      )}
      {assetUrl && !slice && <img className="node-image" src={assetUrl} alt="" draggable={false} />}
      {placeholderButton && <div className="button-surface" />}
      {node.kind === "text" && fontAsset?.kind === "bitmap-font" && fontAsset.blob ? (
        <BitmapText
          text={previewText ?? node.text ?? ""}
          fontBlob={fontAsset.blob}
          textureUrl={fontAsset.previewUrl}
          width={node.frame.width}
          height={node.frame.height}
          align={textStyle.horizontalAlign}
          verticalAlign={textStyle.verticalAlign}
          fallback={<div className="node-text" style={{ color: textStyle.color, fontSize: previewSize ?? textStyle.fontSize, justifyContent: alignToJustify(textStyle.horizontalAlign), alignItems: alignToItems(textStyle.verticalAlign) }}>{previewText ?? node.text}</div>}
        />
      ) : (node.kind === "text" || (node.kind === "button" && node.text)) && (
        <div
          className="node-text"
          style={{
            color: textStyle.color,
            fontSize: previewSize ?? textStyle.fontSize,
            fontWeight: textStyle.bold ? 700 : undefined,
            fontStyle: textStyle.italic ? "italic" : undefined,
            lineHeight: textStyle.lineHeight ? `${textStyle.lineHeight}px` : undefined,
            justifyContent: alignToJustify(textStyle.horizontalAlign),
            alignItems: alignToItems(textStyle.verticalAlign),
            textAlign: textStyle.horizontalAlign ?? "left",
            WebkitTextStroke: outline ? `${outline.width}px ${outline.color}` : undefined,
            textShadow: textStyle.shadow ? `${textStyle.shadow.offsetX}px ${textStyle.shadow.offsetY}px ${textStyle.shadow.blur}px ${textStyle.shadow.color}` : undefined,
            paintOrder: outline ? "stroke fill" : undefined,
          }}
        >
          {previewText ?? (node.text || (node.kind === "button" ? "按钮" : "文本"))}
        </div>
      )}
    </div>
  );
});

function alignToJustify(align: "left" | "center" | "right" | undefined): string {
  return align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center";
}

function alignToItems(align: "top" | "center" | "bottom" | undefined): string {
  return align === "top" ? "flex-start" : align === "bottom" ? "flex-end" : "center";
}
