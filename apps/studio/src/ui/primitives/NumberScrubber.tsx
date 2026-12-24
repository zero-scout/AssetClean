import { useEffect, useRef, useState, type PointerEvent } from "react";

type NumberLimits = { min?: number; max?: number; integer?: boolean };
export type NumberScrubberProps = NumberLimits & {
  prefix: string;
  label?: string;
  value: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  onBeginEdit?: () => void;
  onEndEdit?: () => void;
};

function constrain(value: number, { min = -Infinity, max = Infinity, integer }: NumberLimits) {
  const bounded = Math.max(min, Math.min(max, value));
  return integer ? Math.round(bounded) : Number(bounded.toFixed(8));
}

export function parseNumberDraft(draft: string, fallback: number, limits: NumberLimits): number {
  const value = Number(draft);
  return draft.trim() && Number.isFinite(value) ? constrain(value, limits) : fallback;
}

type DragPosition = { x: number; value: number };
type ScrubGesture = DragPosition & {
  id: number;
  target: HTMLSpanElement;
  displayed: number;
  moved: boolean;
  editing: boolean;
  end?: () => void;
};

/** 每四个 CSS 像素为一步。增量计算使中途换修饰键也能从手指当前位置继续。 */
export function advanceScrub(position: DragPosition, x: number, step: number, shift: boolean, alt: boolean, limits: NumberLimits): DragPosition {
  const ticks = Math.trunc((x - position.x) / 4);
  const delta = ticks * step * (shift ? 10 : 1) * (alt ? 0.1 : 1);
  // 整数字段同样保留 Alt 的亚像素余量，显示和写入模型时再取整。
  return { x: position.x + ticks * 4, value: constrain(position.value + delta, { ...limits, integer: false }) };
}

export function NumberScrubber({ prefix, label = prefix, value, step = 1, disabled, onChange, onBeginEdit, onEndEdit, ...limits }: NumberScrubberProps) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<ScrubGesture | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);

  function finishDrag() {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.target.hasPointerCapture(current.id)) current.target.releasePointerCapture(current.id);
    setScrubbing(false);
    if (current.editing) current.end?.();
  }

  useEffect(() => {
    if (!scrubbing) return;
    window.addEventListener("blur", finishDrag);
    return () => {
      window.removeEventListener("blur", finishDrag);
      const current = drag.current;
      drag.current = null;
      if (current?.editing) current.end?.();
    };
  }, [scrubbing]);

  function move(event: PointerEvent<HTMLSpanElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const next = advanceScrub(current, event.clientX, step, event.shiftKey, event.altKey, limits);
    if (next.x === current.x) return;
    current.moved = true;
    Object.assign(current, next);
    const display = constrain(next.value, limits);
    if (display !== current.displayed) {
      if (!current.editing) {
        onBeginEdit?.();
        current.editing = true;
      }
      current.displayed = display;
      onChange(display);
    }
  }

  return (
    <label className="ui-number-scrubber" data-scrubbing={scrubbing || undefined}>
      <span className="ui-scrub-label" tabIndex={-1}
        title="左右拖动调节，Shift 加速，Alt 微调"
        onClick={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (disabled || drag.current || event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          const start = parseNumberDraft(input.current?.value ?? "", value, limits);
          const target = event.currentTarget;
          target.focus({ preventScroll: true });
          target.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, value: start, displayed: start, id: event.pointerId, target, moved: false, editing: false, end: onEndEdit };
          setScrubbing(true);
        }}
        onPointerMove={move}
        onPointerUp={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          move(event);
          const moved = drag.current.moved;
          finishDrag();
          if (!moved) { input.current?.focus(); input.current?.select(); }
          else event.currentTarget.blur();
        }}
        onPointerCancel={finishDrag} onLostPointerCapture={finishDrag} onBlur={finishDrag}
      >{prefix}</span>
      <input ref={input} type="number" aria-label={label} min={limits.min} max={limits.max}
        step={limits.integer ? 1 : "any"} disabled={disabled} value={draft ?? value}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={(event) => {
          if (draft === null) return;
          const next = parseNumberDraft(event.currentTarget.value, value, limits);
          setDraft(null);
          if (next === value) return;
          onBeginEdit?.();
          onChange(next);
          onEndEdit?.();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            if (event.key === "Escape") event.currentTarget.value = String(value);
            event.currentTarget.blur();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const current = parseNumberDraft(event.currentTarget.value, value, limits);
            const direction = event.key === "ArrowUp" ? 1 : -1;
            const delta = step * (event.shiftKey ? 10 : 1) * (event.altKey && !limits.integer ? 0.1 : 1);
            setDraft(String(constrain(current + direction * delta, limits)));
          }
        }} />
    </label>
  );
}
