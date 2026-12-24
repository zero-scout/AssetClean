import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type JSX } from "react";
import { createPortal } from "react-dom";
import { BrandMark } from "../ui/BrandMark";
import { Icon } from "../ui/Icon";
import "./onboarding.css";

export type SpotlightBox = { left: number; top: number; width: number; height: number; radius: number };

export type SpotlightTargetSpec = {
  /** Single CSS selector or comma-separated fallback selectors; picks first visible element with rect > 0 */
  selector?: string;
  /** Optional container CSS selector used to clip the target box */
  clipSelector?: string;
  /** Optional custom resolver taking precedence over selector */
  resolve?: (vw: number, vh: number) => SpotlightBox | null;
  pad?: number;
  radius?: number;
};

export type SpotlightStep = {
  id: string;
  short: string;
  title: string;
  desc?: string;
  badge?: string | null;
  done?: boolean;
  primary?: SpotlightTargetSpec | null;
  secondary?: SpotlightTargetSpec | null;
  quickAction?: { label: string; run: () => void } | null;
};

export type SpotlightTourProps = {
  open: boolean;
  /** 窄屏工作区在导航中为引导留出一行，所有面板继续可操作。 */
  inlineHost?: HTMLElement | null;
  ariaLabel: string;
  kickerPrefix?: string;
  steps: SpotlightStep[];
  stepIndex: number;
  onStepChange: (next: number) => void;
  onClose: () => void;
  finishLabel?: string;
  skipLabel?: string;
  showPrevButton?: boolean;
  maskPaused?: boolean;
  cardHidden?: boolean;
  autoPauseSelectors?: string[];
  zIndex?: number;
  celebrating?: boolean;
  celebration?: {
    kicker: string;
    title: string;
    ctaLabel: string;
    onCta: () => void;
  };
  measureDeps?: ReadonlyArray<unknown>;
};

export type DialogPlacementSide = "bottom" | "top" | "right" | "left" | "center";

export type DialogPlacement = {
  left: number;
  top: number;
  placement: DialogPlacementSide;
  /** Caret center offset in px along the anchored edge (X for top/bottom, Y for left/right) */
  caretOffset: number;
};

type SpotlightGeometry = {
  vw: number;
  vh: number;
  primary: SpotlightBox | null;
  secondary: SpotlightBox | null;
};

const DEFAULT_AUTO_PAUSE_SELECTORS = ["[role='menu']", "[data-tour-pause='true']"] as const;
const DEFAULT_PAD = 6;
const DEFAULT_RADIUS = 12;

const DIALOG_GAP = 22;
const DIALOG_MARGIN = 20;
const DIALOG_TOP_MARGIN = 44; // 为顶部探出的机甲猫立绘头像预留呼吸高度

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** 窄屏引导直接放在工作区。跨断点重挂载时保留正在使用的引导按钮焦点。 */
export function useInlineTourHost(open: boolean, selector: string) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const focus = useRef(-1);
  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) return;
    const sync = () => {
      const next = element.clientWidth && window.matchMedia("(max-width: 899px)").matches ? element : null;
      if (next === host) return;
      focus.current = Array.from(document.querySelectorAll(".ob-tour button")).findIndex(button => button === document.activeElement);
      setHost(next);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, selector, host]);
  useIsomorphicLayoutEffect(() => {
    if (focus.current < 0) return;
    document.querySelectorAll<HTMLButtonElement>(".ob-tour button")[focus.current]?.focus({ preventScroll: true });
    focus.current = -1;
  }, [host]);
  return open ? host : null;
}

export function padAndClamp(rect: DOMRect, pad: number, radius: number, vw: number, vh: number): SpotlightBox | null {
  if (vw <= 0 || vh <= 0) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  const left = Math.max(0, Math.floor(rect.left - pad));
  const top = Math.max(0, Math.floor(rect.top - pad));
  const right = Math.min(vw, Math.ceil(rect.right + pad));
  const bottom = Math.min(vh, Math.ceil(rect.bottom + pad));
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width < 4 || height < 4) return null;
  return { left, top, width, height, radius };
}

export function intersectWithViewport(
  rect: DOMRect,
  clip: DOMRect,
  pad: number,
  radius: number,
  vw: number,
  vh: number,
): SpotlightBox | null {
  if (vw <= 0 || vh <= 0) return null;
  if (rect.width <= 0 || rect.height <= 0 || clip.width <= 0 || clip.height <= 0) return null;
  const left = Math.max(clip.left + 4, rect.left - pad, 0);
  const top = Math.max(clip.top + 4, rect.top - pad, 0);
  const right = Math.min(clip.right - 4, rect.right + pad, vw);
  const bottom = Math.min(clip.bottom - 4, rect.bottom + pad, vh);
  const width = Math.max(0, Math.ceil(right - left));
  const height = Math.max(0, Math.ceil(bottom - top));
  if (width < 24 || height < 24) return null;
  return { left: Math.floor(left), top: Math.floor(top), width, height, radius };
}

function rectIntersectionArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  b: SpotlightBox | null,
): number {
  if (!b || b.width <= 0 || b.height <= 0) return 0;
  const xOverlap = Math.max(0, Math.min(ax + aw, b.left + b.width) - Math.max(ax, b.left));
  const yOverlap = Math.max(0, Math.min(ay + ah, b.top + b.height) - Math.max(ay, b.top));
  return xOverlap * yOverlap;
}

function clampNum(v: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, v));
}

/** 先选能容纳内容的一侧，按目标实测边界限宽或限高，避免卡片和目标相互遮挡。 */
export function dialogSpace(vw: number, vh: number, primary: SpotlightBox, secondary: SpotlightBox | null = null): {
  maxWidth: number; maxHeight: number;
} {
  const other = secondary ?? primary;
  const beside = Math.max(
    Math.min(primary.left, other.left) - DIALOG_MARGIN,
    vw - Math.max(primary.left + primary.width, other.left + other.width) - DIALOG_MARGIN,
    Math.max(primary.left - other.left - other.width, other.left - primary.left - primary.width) - DIALOG_GAP,
  ) - DIALOG_GAP;
  const aboveOrBelow = Math.max(
    Math.min(primary.top, other.top) - DIALOG_TOP_MARGIN,
    vh - Math.max(primary.top + primary.height, other.top + other.height) - DIALOG_MARGIN,
    Math.max(primary.top - other.top - other.height, other.top - primary.top - primary.height) - DIALOG_GAP,
  ) - DIALOG_GAP;
  // 两处高亮占满工作区时，先保证主操作可见。
  if (secondary && beside < 220 && aboveOrBelow < 200) return dialogSpace(vw, vh, primary);
  const side = beside >= 220 && beside >= aboveOrBelow;
  return {
    maxWidth: side ? beside : vw - 2 * DIALOG_MARGIN,
    maxHeight: side ? vh - DIALOG_TOP_MARGIN - DIALOG_MARGIN : Math.max(120, aboveOrBelow),
  };
}

/**
 * RPG 向导对话气泡智能贴身锚定算法：
 * - 自动在高亮目标（primary）的「下 / 右 / 左 / 上」4 个方位中挑选最佳贴身位；
 * - 优先 0 遮挡 primary 与 secondary 亮窗且 100% 留在视口安全区内（顶部额外给探出立绘留空）；
 * - 精确计算对话气泡尖角偏移量，使尖角直指高亮目标中心。
 */
export function computeDialogPlacement(
  vw: number,
  vh: number,
  primary: SpotlightBox | null,
  secondary: SpotlightBox | null,
  cardW: number,
  cardH: number,
): DialogPlacement {
  const safeW = Math.min(cardW, Math.max(0, vw - DIALOG_MARGIN * 2));
  const safeH = Math.max(120, Math.min(cardH, Math.max(120, vh - DIALOG_TOP_MARGIN - DIALOG_MARGIN)));
  const minX = DIALOG_MARGIN;
  const maxX = Math.max(minX, vw - safeW - DIALOG_MARGIN);
  const minY = DIALOG_TOP_MARGIN;
  const maxY = Math.max(minY, vh - safeH - DIALOG_MARGIN);

  if (!primary || vw <= 0 || vh <= 0) {
    return {
      left: Math.round(clampNum((vw - safeW) / 2, minX, maxX)),
      top: Math.round(clampNum(vh - safeH - 36, minY, maxY)),
      placement: "center",
      caretOffset: Math.round(safeW / 2),
    };
  }

  const pCx = primary.left + primary.width / 2;
  const pCy = primary.top + primary.height / 2;
  const pRight = primary.left + primary.width;
  const pBottom = primary.top + primary.height;

  // 对齐参考：宽横条优先放下方/上方，窄竖条优先放右侧/左侧
  const isTall = primary.height > primary.width * 1.15;
  const sideBonus: Record<"bottom" | "right" | "left" | "top", number> = isTall
    ? { right: 0, left: 20, bottom: 50, top: 70 }
    : { bottom: 0, top: 20, right: 45, left: 55 };

  type Candidate = {
    side: DialogPlacementSide;
    left: number;
    top: number;
    fitsCleanly: boolean;
  };

  const candidates: Candidate[] = [
    {
      side: "bottom",
      left: clampNum(pCx - safeW / 2, minX, maxX),
      top: pBottom + DIALOG_GAP,
      fitsCleanly: pBottom + DIALOG_GAP + safeH <= vh - DIALOG_MARGIN,
    },
    {
      side: "right",
      left: pRight + DIALOG_GAP,
      top: clampNum(primary.top + Math.min(primary.height * 0.28, 120), minY, maxY),
      fitsCleanly: pRight + DIALOG_GAP + safeW <= vw - DIALOG_MARGIN,
    },
    {
      side: "left",
      left: primary.left - DIALOG_GAP - safeW,
      top: clampNum(primary.top + Math.min(primary.height * 0.28, 120), minY, maxY),
      fitsCleanly: primary.left - DIALOG_GAP - safeW >= DIALOG_MARGIN,
    },
    {
      side: "top",
      left: clampNum(pCx - safeW / 2, minX, maxX),
      top: primary.top - DIALOG_GAP - safeH,
      fitsCleanly: primary.top - DIALOG_GAP - safeH >= DIALOG_TOP_MARGIN,
    },
  ];

  // 对右侧/左侧/上下候选额外检查避开 secondary 亮窗，并加入双亮窗之外的黄金暗区空位
  if (secondary) {
    const sRight = secondary.left + secondary.width;
    const sBottom = secondary.top + secondary.height;
    const unionTop = Math.min(primary.top, secondary.top);
    const unionBottom = Math.max(pBottom, sBottom);
    const altPositions: Array<{ side: DialogPlacementSide; left: number; top: number; fitsCleanly: boolean }> = [];

    for (const c of candidates) {
      if (!c.fitsCleanly) continue;
      const clL = clampNum(c.left, minX, maxX);
      const clT = clampNum(c.top, minY, maxY);
      if (rectIntersectionArea(clL, clT, safeW, safeH, secondary) > 0) {
        if (c.side === "right" || c.side === "left") {
          const belowSec = sBottom + 16;
          if (belowSec + safeH <= vh - DIALOG_MARGIN) {
            altPositions.push({ side: c.side, left: clL, top: belowSec, fitsCleanly: true });
          }
          const aboveSec = secondary.top - safeH - 16;
          if (aboveSec >= DIALOG_TOP_MARGIN) {
            altPositions.push({ side: c.side, left: clL, top: aboveSec, fitsCleanly: true });
          }
        } else if (c.side === "bottom" || c.side === "top") {
          const rightOfSec = sRight + 16;
          if (rightOfSec + safeW <= vw - DIALOG_MARGIN) {
            altPositions.push({ side: c.side, left: rightOfSec, top: clT, fitsCleanly: true });
          }
          const leftOfSec = secondary.left - safeW - 16;
          if (leftOfSec >= DIALOG_MARGIN) {
            altPositions.push({ side: c.side, left: leftOfSec, top: clT, fitsCleanly: true });
          }
        }
      }
    }

    // 黄金暗区空位：紧靠 secondary 右侧 / 左侧 / 两者下方 / 上方（用于左栏+中画布等双窗并排场景，保证双亮窗 100% 完整可见）
    const rightDark = sRight + 16;
    if (rightDark + safeW <= vw - DIALOG_MARGIN) {
      altPositions.push({
        side: "center",
        left: rightDark,
        top: clampNum(pCy - safeH / 2, minY, maxY),
        fitsCleanly: true,
      });
    }
    const leftDark = secondary.left - safeW - 16;
    if (leftDark >= DIALOG_MARGIN) {
      altPositions.push({
        side: "center",
        left: leftDark,
        top: clampNum(pCy - safeH / 2, minY, maxY),
        fitsCleanly: true,
      });
    }
    const belowUnion = unionBottom + 16;
    if (belowUnion + safeH <= vh - DIALOG_MARGIN) {
      altPositions.push({
        side: "center",
        left: clampNum(pCx - safeW / 2, minX, maxX),
        top: belowUnion,
        fitsCleanly: true,
      });
    }
    const aboveUnion = unionTop - safeH - 16;
    if (aboveUnion >= DIALOG_TOP_MARGIN) {
      altPositions.push({
        side: "center",
        left: clampNum(pCx - safeW / 2, minX, maxX),
        top: aboveUnion,
        fitsCleanly: true,
      });
    }

    // 四角暗区兜底候选：当主/副亮窗并排较宽时，自动落入与主亮窗 0 重叠、与副亮窗最小重叠的角落
    altPositions.push(
      { side: "center", left: maxX, top: minY, fitsCleanly: true },
      { side: "center", left: maxX, top: maxY, fitsCleanly: true },
      { side: "center", left: minX, top: minY, fitsCleanly: true },
      { side: "center", left: minX, top: maxY, fitsCleanly: true },
    );

    for (const alt of altPositions) {
      candidates.push(alt as Candidate);
    }
  }

  let best: {
    left: number;
    top: number;
    placement: DialogPlacementSide;
    primaryOverlap: number;
    score: number;
  } | null = null;

  for (const cand of candidates) {
    const left = clampNum(cand.left, minX, maxX);
    const top = clampNum(cand.top, minY, maxY);
    const ovPrimary = rectIntersectionArea(left, top, safeW, safeH, primary);
    const ovSecondary = rectIntersectionArea(left, top, safeW, safeH, secondary);
    const shiftPenalty = Math.abs(left - cand.left) * 20 + Math.abs(top - cand.top) * 20;
    const fitPenalty = cand.fitsCleanly ? 0 : 80_000;
    const bCx = left + safeW / 2;
    const bCy = top + safeH / 2;
    const distPenalty = Math.hypot(bCx - pCx, bCy - pCy) * 0.12;
    const bonus = cand.side === "center" ? 95 : sideBonus[cand.side];
    const score = ovSecondary * 8 + fitPenalty + shiftPenalty + bonus + distPenalty;

    if (!best || ovPrimary < best.primaryOverlap || (ovPrimary === best.primaryOverlap && score < best.score)) {
      best = {
        left,
        top,
        placement: ovPrimary > 0 && !cand.fitsCleanly ? "center" : cand.side,
        primaryOverlap: ovPrimary,
        score,
      };
    }
  }

  const chosen = best ?? {
    left: clampNum((vw - safeW) / 2, minX, maxX),
    top: clampNum(vh - safeH - 32, minY, maxY),
    placement: "center" as DialogPlacementSide,
  };

  let caretOffset = Math.round(safeW / 2);
  if (chosen.placement === "bottom" || chosen.placement === "top") {
    caretOffset = Math.round(clampNum(pCx - chosen.left, 44, safeW - 44));
  } else if (chosen.placement === "right" || chosen.placement === "left") {
    caretOffset = Math.round(clampNum(pCy - chosen.top, 46, safeH - 46));
  }

  return {
    left: Math.round(chosen.left),
    top: Math.round(chosen.top),
    placement: chosen.placement,
    caretOffset,
  };
}

/**
 * 通用 2D 网格剖分：按所有去重排序后的 X / Y 边界切分视口，
 * 过滤掉位于任意亮窗内的单元格，并按行合并水平相邻的暗区条带。
 * 原生支持单窗、双水平、双垂直、对角及相互重叠的亮窗组合。
 */
export function buildGuardRects(
  vw: number,
  vh: number,
  cutouts: SpotlightBox[],
): Array<{ left: number; top: number; width: number; height: number }> {
  if (vw <= 0 || vh <= 0) return [];

  const normalized: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (const box of cutouts) {
    if (!box || box.width <= 0 || box.height <= 0) continue;
    const x1 = Math.max(0, Math.min(vw, box.left));
    const y1 = Math.max(0, Math.min(vh, box.top));
    const x2 = Math.max(0, Math.min(vw, box.left + box.width));
    const y2 = Math.max(0, Math.min(vh, box.top + box.height));
    if (x2 > x1 && y2 > y1) {
      normalized.push({ x1, y1, x2, y2 });
    }
  }

  if (normalized.length === 0) {
    return [{ left: 0, top: 0, width: vw, height: vh }];
  }

  const xSet = new Set<number>([0, vw]);
  const ySet = new Set<number>([0, vh]);
  for (const box of normalized) {
    xSet.add(box.x1);
    xSet.add(box.x2);
    ySet.add(box.y1);
    ySet.add(box.y2);
  }

  const xs = Array.from(xSet).sort((a, b) => a - b);
  const ys = Array.from(ySet).sort((a, b) => a - b);

  const out: Array<{ left: number; top: number; width: number; height: number }> = [];

  for (let r = 0; r < ys.length - 1; r++) {
    const y1 = ys[r]!;
    const y2 = ys[r + 1]!;
    const height = y2 - y1;
    if (height <= 0) continue;
    const cy = (y1 + y2) / 2;

    let runStart: number | null = null;
    for (let c = 0; c < xs.length - 1; c++) {
      const x1 = xs[c]!;
      const x2 = xs[c + 1]!;
      if (x2 <= x1) continue;
      const cx = (x1 + x2) / 2;

      let insideCutout = false;
      for (let i = 0; i < normalized.length; i++) {
        const b = normalized[i]!;
        if (cx >= b.x1 && cx <= b.x2 && cy >= b.y1 && cy <= b.y2) {
          insideCutout = true;
          break;
        }
      }

      if (!insideCutout) {
        if (runStart === null) runStart = x1;
      } else if (runStart !== null) {
        const width = x1 - runStart;
        if (width > 0) out.push({ left: runStart, top: y1, width, height });
        runStart = null;
      }
    }

    if (runStart !== null) {
      const width = xs[xs.length - 1]! - runStart;
      if (width > 0) out.push({ left: runStart, top: y1, width, height });
    }
  }

  return out;
}

function splitSelectors(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let depthBracket = 0;
  let depthParen = 0;
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      cur += ch;
      if (ch === "\\" && i + 1 < raw.length) {
        cur += raw[++i]!;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      depthBracket += 1;
      cur += ch;
    } else if (ch === "]") {
      depthBracket = Math.max(0, depthBracket - 1);
      cur += ch;
    } else if (ch === "(") {
      depthParen += 1;
      cur += ch;
    } else if (ch === ")") {
      depthParen = Math.max(0, depthParen - 1);
      cur += ch;
    } else if (ch === "," && depthBracket === 0 && depthParen === 0) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function isElementRendered(el: Element): boolean {
  if (el.hasAttribute("hidden")) return false;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function findFirstVisibleElement(selector: string): Element | null {
  if (typeof document === "undefined") return null;
  for (const part of splitSelectors(selector)) {
    try {
      const list = document.querySelectorAll(part);
      for (let i = 0; i < list.length; i++) {
        const el = list[i]!;
        if (!isElementRendered(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return el;
      }
    } catch {
      // 忽略无效选择器片段
    }
  }
  return null;
}

function resolveTarget(spec: SpotlightTargetSpec | null | undefined, vw: number, vh: number): SpotlightBox | null {
  if (!spec || vw <= 0 || vh <= 0) return null;
  if (spec.resolve) {
    return spec.resolve(vw, vh);
  }
  if (!spec.selector) return null;
  const el = findFirstVisibleElement(spec.selector);
  if (!el) return null;
  const pad = spec.pad ?? DEFAULT_PAD;
  const radius = spec.radius ?? DEFAULT_RADIUS;
  const rect = el.getBoundingClientRect();
  if (spec.clipSelector) {
    const clipEl = findFirstVisibleElement(spec.clipSelector);
    if (clipEl) {
      return intersectWithViewport(rect, clipEl.getBoundingClientRect(), pad, radius, vw, vh);
    }
  }
  return padAndClamp(rect, pad, radius, vw, vh);
}

function sameBox(a: SpotlightBox | null, b: SpotlightBox | null): boolean {
  return (
    a === b ||
    (Boolean(a && b) &&
      a!.left === b!.left &&
      a!.top === b!.top &&
      a!.width === b!.width &&
      a!.height === b!.height &&
      a!.radius === b!.radius)
  );
}

function shallowEqualDeps(a: ReadonlyArray<unknown> | undefined, b: ReadonlyArray<unknown> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function hasAutoPauseElement(selectors: readonly string[]): boolean {
  if (typeof document === "undefined" || selectors.length === 0) return false;
  for (let i = 0; i < selectors.length; i++) {
    const raw = selectors[i];
    if (!raw) continue;
    for (const part of splitSelectors(raw)) {
      try {
        const list = document.querySelectorAll(part);
        for (let j = 0; j < list.length; j++) {
          if (isElementRendered(list[j]!)) return true;
        }
      } catch {
        // 忽略无效选择器
      }
    }
  }
  return false;
}

function isOwnTourNode(node: Node | null): boolean {
  if (!node || typeof Element === "undefined") return false;
  const el = node instanceof Element ? node : node.parentElement;
  return Boolean(el && el.closest(".ob-spotlight-guards, .ob-spotlight-svg, .ob-tour"));
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A";
}

/** 渲染亮窗四角 RPG 目标锁定 L 型角标路径 */
function buildCornerPaths(box: SpotlightBox): string {
  const inset = 2;
  const x1 = box.left + inset;
  const y1 = box.top + inset;
  const x2 = box.left + box.width - inset;
  const y2 = box.top + box.height - inset;
  const len = Math.max(10, Math.min(20, Math.floor(Math.min(box.width, box.height) * 0.16)));
  return [
    `M ${x1} ${y1 + len} L ${x1} ${y1} L ${x1 + len} ${y1}`,
    `M ${x2 - len} ${y1} L ${x2} ${y1} L ${x2} ${y1 + len}`,
    `M ${x1} ${y2 - len} L ${x1} ${y2} L ${x1 + len} ${y2}`,
    `M ${x2 - len} ${y2} L ${x2} ${y2} L ${x2} ${y2 - len}`,
  ].join(" ");
}

/**
 * 通用 RPG 聚光灯交互式新手引导引擎：
 * - 全屏 SVG `<mask>` 动态挖空主/副亮窗 + RPG 四角锁定准星，压暗其余界面；
 * - 通用 2D 网格剖分透明防误点保护带，拦截暗区点击并轻闪主高亮框，亮窗区 100% 原生穿透可操作；
 * - 机甲猫 NPC 探出式立绘对话气泡：自动贴身锚定在亮窗正旁（下/右/左/上）并带尖角指向，大字高对比易读；
 * - 支持 `Enter`/`Space` 翻下一句、`Esc` 安全退出与弹出菜单/子弹窗自动暂停。
 */
export function SpotlightTour({
  open,
  inlineHost,
  ariaLabel,
  kickerPrefix = "互动向导",
  steps,
  stepIndex,
  onStepChange,
  onClose,
  finishLabel = "完成引导",
  skipLabel = "跳过引导",
  showPrevButton = false,
  maskPaused = false,
  cardHidden = false,
  autoPauseSelectors,
  zIndex,
  celebrating = false,
  celebration,
  measureDeps,
}: SpotlightTourProps): JSX.Element | null {
  const maskId = useId();
  const [pulseTick, setPulseTick] = useState(0);
  const [domMenuOpen, setDomMenuOpen] = useState(false);
  const [geometry, setGeometry] = useState<SpotlightGeometry>({ vw: 0, vh: 0, primary: null, secondary: null });
  const [cardSize, setCardSize] = useState<{ w: number; h: number }>({ w: 500, h: 248 });
  const cardRef = useRef<HTMLElement | null>(null);

  const safeStepIndex = steps.length > 0 ? Math.max(0, Math.min(steps.length - 1, stepIndex)) : 0;
  const current = steps[safeStepIndex] ?? null;

  const currentStepRef = useRef<SpotlightStep | null>(current);
  currentStepRef.current = current;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const onStepChangeRef = useRef(onStepChange);
  onStepChangeRef.current = onStepChange;

  const stepMetaRef = useRef({ safeStepIndex, total: steps.length, celebrating });
  stepMetaRef.current = { safeStepIndex, total: steps.length, celebrating };

  const autoPauseKey = autoPauseSelectors?.join("\n") ?? "";

  // Esc 捕获阶段拦截（先关闭引导不关底层弹窗）+ RPG Enter/Space 推进下一句
  useEffect(() => {
    if (!open || cardHidden || domMenuOpen || typeof window === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (isEditableTarget(event.target)) return;
        const { safeStepIndex: idx, total, celebrating: isDone } = stepMetaRef.current;
        event.preventDefault();
        if (isDone || idx >= total - 1) {
          onCloseRef.current();
        } else {
          onStepChangeRef.current(idx + 1);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, cardHidden, domMenuOpen]);

  // MutationObserver 监测下拉菜单/子弹窗出现时自动暂停遮罩
  useEffect(() => {
    if (!open || typeof document === "undefined") {
      setDomMenuOpen(false);
      return;
    }
    const mergedSelectors: string[] = [
      ...DEFAULT_AUTO_PAUSE_SELECTORS,
      ...(autoPauseSelectors ?? []),
    ];
    const check = () => {
      setDomMenuOpen(hasAutoPauseElement(mergedSelectors));
    };
    check();
    const mo = new MutationObserver((records) => {
      let relevant = false;
      for (let i = 0; i < records.length; i++) {
        const rec = records[i]!;
        if (!isOwnTourNode(rec.target)) {
          relevant = true;
          break;
        }
      }
      if (relevant) check();
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "hidden", "style", "class", "data-tour-pause"],
    });
    return () => mo.disconnect();
  }, [open, autoPauseKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const measure = useCallback(() => {
    if (typeof window === "undefined") return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const step = currentStepRef.current;
    if (!open || celebrating || !step) {
      setGeometry((prev) =>
        prev.vw === vw && prev.vh === vh && prev.primary === null && prev.secondary === null
          ? prev
          : { vw, vh, primary: null, secondary: null },
      );
      return;
    }
    const primary = resolveTarget(step.primary, vw, vh);
    const secondary = resolveTarget(step.secondary, vw, vh);
    setGeometry((prev) =>
      prev.vw === vw && prev.vh === vh && sameBox(prev.primary, primary) && sameBox(prev.secondary, secondary)
        ? prev
        : { vw, vh, primary, secondary },
    );
  }, [open, celebrating]);

  const currentId = current?.id ?? "";
  const primarySel = current?.primary?.selector ?? "";
  const primaryClipSel = current?.primary?.clipSelector ?? "";
  const secondarySel = current?.secondary?.selector ?? "";
  const secondaryClipSel = current?.secondary?.clipSelector ?? "";

  useIsomorphicLayoutEffect(() => {
    if (!open || celebrating || typeof window === "undefined") {
      setGeometry((prev) =>
        prev.primary === null && prev.secondary === null ? prev : { vw: prev.vw, vh: prev.vh, primary: null, secondary: null },
      );
      return;
    }

    let pendingRaf: number | null = null;
    const scheduleMeasure = () => {
      if (pendingRaf !== null) return;
      pendingRaf = window.requestAnimationFrame(() => {
        pendingRaf = null;
        measure();
      });
    };

    measure();
    const initRaf = window.requestAnimationFrame(measure);
    const t1 = window.setTimeout(measure, 120);
    const t2 = window.setTimeout(measure, 360);

    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, true);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    if (ro && typeof document !== "undefined") {
      ro.observe(document.documentElement);
      const targetsToObserve = [primarySel, primaryClipSel, secondarySel, secondaryClipSel];
      for (const sel of targetsToObserve) {
        if (!sel) continue;
        const el = findFirstVisibleElement(sel);
        if (el) ro.observe(el);
      }
    }

    return () => {
      if (pendingRaf !== null) window.cancelAnimationFrame(pendingRaf);
      window.cancelAnimationFrame(initRaf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure, true);
      ro?.disconnect();
    };
  }, [open, celebrating, safeStepIndex, currentId, primarySel, primaryClipSel, secondarySel, secondaryClipSel, measure, inlineHost]);

  useIsomorphicLayoutEffect(() => {
    if (!inlineHost || !primarySel || cardHidden || domMenuOpen) return;
    const target = findFirstVisibleElement(primarySel);
    if (target && inlineHost.contains(target)) target.scrollIntoView({ block: "nearest" });
  }, [inlineHost, primarySel, cardHidden, domMenuOpen]);

  // 测量 RPG 对话气泡真实尺寸，确保锚定位置与尖角 100% 精准贴合
  useIsomorphicLayoutEffect(() => {
    if (!open || cardHidden || typeof window === "undefined") return;
    const el = cardRef.current;
    if (!el) return;
    const readSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setCardSize((prev) => (Math.abs(prev.w - w) <= 1 && Math.abs(prev.h - h) <= 1 ? prev : { w, h }));
      }
    };
    readSize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(readSize) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [open, cardHidden, domMenuOpen, celebrating, safeStepIndex, currentId, inlineHost]);

  // 响应外部状态变化（如 Tab 切换、载入示例、展开面板）时重新量测亮窗
  const prevMeasureDepsRef = useRef<ReadonlyArray<unknown> | undefined>(measureDeps);
  useIsomorphicLayoutEffect(() => {
    if (!open || celebrating || typeof window === "undefined") {
      prevMeasureDepsRef.current = measureDeps;
      return;
    }
    if (shallowEqualDeps(prevMeasureDepsRef.current, measureDeps)) return;
    prevMeasureDepsRef.current = measureDeps;
    measure();
    const rafId = window.requestAnimationFrame(measure);
    const timer = window.setTimeout(measure, 120);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
    };
  }, [open, celebrating, measureDeps, measure]);

  if (!open || (!current && !(celebrating && celebration))) return null;

  const cutouts: SpotlightBox[] = [];
  if (geometry.primary) cutouts.push(geometry.primary);
  if (geometry.secondary) cutouts.push(geometry.secondary);

  const spotlightVisible =
    !inlineHost && !celebrating && !maskPaused && !cardHidden && !domMenuOpen && geometry.primary !== null;
  const guardRects = spotlightVisible ? buildGuardRects(geometry.vw, geometry.vh, cutouts) : [];

  const zStyle: CSSProperties | undefined =
    typeof zIndex === "number" ? ({ "--ob-spot-z": String(zIndex) } as CSSProperties) : undefined;
  const stepColsStyle: CSSProperties = {
    "--ob-step-cols": String(Math.max(1, Math.min(steps.length, 5))),
  } as CSSProperties;

  const anchoredPlacement: DialogPlacement | null =
    !inlineHost && !celebrating && geometry.vw > 0 && geometry.vh > 0 && geometry.primary
      ? computeDialogPlacement(geometry.vw, geometry.vh, geometry.primary, geometry.secondary, cardSize.w, cardSize.h)
      : null;

  const limits = anchoredPlacement && geometry.primary
    ? dialogSpace(geometry.vw, geometry.vh, geometry.primary, geometry.secondary) : null;
  const compact = inlineHost || (limits && (limits.maxWidth < 556 || limits.maxHeight < 360));
  const tourCardStyle: CSSProperties = {
    ...(zStyle ?? {}),
    ...limits,
    ...(anchoredPlacement
      ? {
          left: `${anchoredPlacement.left}px`,
          top: `${anchoredPlacement.top}px`,
          bottom: "auto",
          transform: "none",
          "--ob-caret-pos": `${anchoredPlacement.caretOffset}px`,
        }
      : {}),
  } as CSSProperties;

  const placementClass = anchoredPlacement ? `is-anchored pos-${anchoredPlacement.placement}` : "pos-center";

  const handleDimClick = () => {
    setPulseTick((n) => n + 1);
  };

  const overlay = (
    <>
      {spotlightVisible && (
        <>
          {/* 防误点透明保护带：拦截暗区点击并轻闪高亮引导框，亮窗区 100% 原生穿透可操作 */}
          <div className="ob-spotlight-guards" style={zStyle} aria-hidden="true">
            {guardRects.map((rect, idx) => (
              <div
                key={idx}
                className="ob-spotlight-guard"
                style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
                onClick={handleDimClick}
              />
            ))}
          </div>

          {/* 视觉聚光灯 SVG 遮罩（pointer-events: none） */}
          <svg
            key={`spotlight-step-${safeStepIndex}`}
            className="ob-spotlight-svg"
            style={zStyle}
            width={geometry.vw}
            height={geometry.vh}
            viewBox={`0 0 ${geometry.vw} ${geometry.vh}`}
            aria-hidden="true"
          >
            <defs>
              <mask id={maskId}>
                <rect x="0" y="0" width={geometry.vw} height={geometry.vh} fill="var(--palette-white)" />
                {geometry.primary && (
                  <rect
                    className="ob-spotlight-cutout"
                    x={geometry.primary.left}
                    y={geometry.primary.top}
                    width={geometry.primary.width}
                    height={geometry.primary.height}
                    rx={geometry.primary.radius}
                    ry={geometry.primary.radius}
                    fill="var(--palette-black)"
                  />
                )}
                {geometry.secondary && (
                  <rect
                    className="ob-spotlight-cutout"
                    x={geometry.secondary.left}
                    y={geometry.secondary.top}
                    width={geometry.secondary.width}
                    height={geometry.secondary.height}
                    rx={geometry.secondary.radius}
                    ry={geometry.secondary.radius}
                    fill="var(--palette-black)"
                  />
                )}
              </mask>
            </defs>

            <rect
              className="ob-spotlight-dim"
              x="0"
              y="0"
              width={geometry.vw}
              height={geometry.vh}
              mask={`url(#${maskId})`}
            />

            {geometry.secondary && (
              <rect
                className="ob-spotlight-secondary-ring"
                x={geometry.secondary.left}
                y={geometry.secondary.top}
                width={geometry.secondary.width}
                height={geometry.secondary.height}
                rx={geometry.secondary.radius}
                ry={geometry.secondary.radius}
              />
            )}

            {geometry.primary && (
              <>
                <rect
                  className="ob-spotlight-glow"
                  x={geometry.primary.left}
                  y={geometry.primary.top}
                  width={geometry.primary.width}
                  height={geometry.primary.height}
                  rx={geometry.primary.radius}
                  ry={geometry.primary.radius}
                />
                <rect
                  key={`ring-${safeStepIndex}-${pulseTick}`}
                  className={`ob-spotlight-ring ${pulseTick > 0 ? "ping" : ""}`}
                  x={geometry.primary.left + 1}
                  y={geometry.primary.top + 1}
                  width={Math.max(0, geometry.primary.width - 2)}
                  height={Math.max(0, geometry.primary.height - 2)}
                  rx={geometry.primary.radius}
                  ry={geometry.primary.radius}
                />
                <path className="ob-spotlight-corners" d={buildCornerPaths(geometry.primary)} />
              </>
            )}
          </svg>
        </>
      )}

      {!cardHidden && !domMenuOpen &&
        (celebrating && celebration ? (
          <aside className={`ob-tour ob-tour-done pos-center${inlineHost ? " is-compact" : ""}`} style={zStyle} role="status" aria-label="新手引导已完成">
            <span className="ob-rpg-corner tl" aria-hidden="true" />
            <span className="ob-rpg-corner tr" aria-hidden="true" />
            <span className="ob-rpg-corner bl" aria-hidden="true" />
            <span className="ob-rpg-corner br" aria-hidden="true" />
            <div className="ob-tour-rpg-top">
              <div className="ob-rpg-portrait is-victory">
                <BrandMark size={56} />
                <span className="ob-rpg-status-dot ok" aria-hidden="true" />
              </div>
              <div className="ob-rpg-nameplate">
                <span className="ob-rpg-speaker ok">任务达成</span>
                <span className="ob-tour-kicker ok">
                  <Icon name="check" size={13} />
                  {celebration.kicker}
                </span>
              </div>
            </div>
            <div className="ob-tour-heading">
              <strong>{celebration.title}</strong>
            </div>
            <div className="ob-tour-foot">
              <span className="ob-rpg-keyhint">Enter / Esc 开始创作</span>
              <div className="ob-tour-actions">
                <button type="button" className="btn btn-primary ob-rpg-next-btn" onClick={celebration.onCta}>
                  <span>{celebration.ctaLabel}</span>
                  <span className="ob-rpg-caret-arrow" aria-hidden="true">▸</span>
                </button>
              </div>
            </div>
          </aside>
        ) : current ? (
          <aside
            ref={cardRef}
            className={`ob-tour ${spotlightVisible ? "is-spotlight" : ""} ${compact ? "is-compact" : ""} ${placementClass}`}
            style={tourCardStyle}
            role="region"
            aria-label={ariaLabel}
          >
            {anchoredPlacement && anchoredPlacement.placement !== "center" && (
              <span className={`ob-rpg-tail tail-${anchoredPlacement.placement}`} aria-hidden="true" />
            )}
            <span className="ob-rpg-corner tl" aria-hidden="true" />
            <span className="ob-rpg-corner tr" aria-hidden="true" />
            <span className="ob-rpg-corner bl" aria-hidden="true" />
            <span className="ob-rpg-corner br" aria-hidden="true" />

            <div className="ob-tour-rpg-top">
              <div className="ob-rpg-portrait">
                <BrandMark size={56} />
                <span className="ob-rpg-status-dot" aria-hidden="true" />
              </div>
              <div className="ob-rpg-nameplate">
                <span className="ob-rpg-speaker">机甲猫向导</span>
                <span className="ob-tour-kicker">
                  {kickerPrefix} · 第 {safeStepIndex + 1} / {steps.length} 步
                </span>
                {current.badge && (
                  <span className="ob-tour-ok-pill">
                    <Icon name="check" size={12} />
                    {current.badge}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="ob-tour-skip"
                onClick={onClose}
                title="按 Esc 也可随时跳过"
              >
                {skipLabel}
              </button>
            </div>

            <div key={`speech-${safeStepIndex}`} className="ob-tour-heading ob-rpg-speech">
              <strong>{current.title}</strong>
              {current.desc && <p className="ob-tour-desc">{current.desc}</p>}
            </div>

            <div className="ob-tour-foot">
              <span className="ob-rpg-keyhint" aria-hidden="true">Enter / 空格继续 · Esc 跳过</span>
              <div className="ob-tour-actions">
                {current.quickAction && (
                  <button
                    type="button"
                    className="btn btn-ghost ob-rpg-skill-btn"
                    onClick={() => {
                      current.quickAction?.run();
                      if (typeof window !== "undefined") {
                        window.requestAnimationFrame(measure);
                        window.setTimeout(measure, 120);
                      }
                    }}
                  >
                    <Icon name="sparkle" size={14} />
                    <span>{current.quickAction.label}</span>
                  </button>
                )}
                {showPrevButton && safeStepIndex > 0 && (
                  <button
                    type="button"
                    className="ob-tour-prev"
                    onClick={() => onStepChange(safeStepIndex - 1)}
                  >
                    上一步
                  </button>
                )}
                {safeStepIndex < steps.length - 1 ? (
                  <button
                    type="button"
                    className="btn btn-primary ob-rpg-next-btn"
                    onClick={() => onStepChange(safeStepIndex + 1)}
                  >
                    <span>下一步</span>
                    <span className="ob-rpg-caret-arrow" aria-hidden="true">▸</span>
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary ob-rpg-next-btn" onClick={onClose}>
                    <span>{finishLabel}</span>
                    <span className="ob-rpg-caret-arrow" aria-hidden="true">▸</span>
                  </button>
                )}
              </div>
            </div>

            <div className="ob-tour-steps" style={stepColsStyle} role="tablist" aria-label="引导步骤">
              {steps.map((item, idx) => {
                const active = idx === safeStepIndex;
                const passed = Boolean(item.done) || idx < safeStepIndex;
                return (
                  <button
                    key={item.id || item.short}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`ob-tour-step-pill ${active ? "on" : passed ? "past" : ""}`}
                    onClick={() => onStepChange(idx)}
                  >
                    <span className="ob-tour-step-dot" aria-hidden="true">
                      {passed && !active ? <Icon name="check" size={11} /> : idx + 1}
                    </span>
                    <span>{item.short}</span>
                  </button>
                );
              })}
            </div>
          </aside>
        ) : null)}
    </>
  );

  return typeof document !== "undefined" ? createPortal(overlay, inlineHost ?? document.body) : overlay;
}
