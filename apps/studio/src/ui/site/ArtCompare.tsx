import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import "./showcase-motion.css";
import { Icon } from "../Icon";

type Props = {
  className: string;
  left: string;
  right: string;
  before: ReactNode;
  after: ReactNode;
  captions?: boolean;
  value?: number;
  onChange?: (value: number) => void;
};

/** 原图比例。触摸时保留纵向滚动和双指缩放，键盘也可以完整查看任一侧。 */
export function ArtCompare({ className, left, right, before, after, value, onChange, captions = true }: Props) {
  const [position, setPosition] = useState(50);
  const split = value ?? position;
  const change = (next: number) => (onChange ?? setPosition)(Math.min(100, Math.max(0, next)));
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    change((event.clientX - rect.left) / rect.width * 100);
  };
  const step = (event: KeyboardEvent) => {
    switch (event.key) {
      case "Home": change(0); break;
      case "End": change(100); break;
      case "ArrowDown":
      case "ArrowLeft": change(split - 5); break;
      case "ArrowUp":
      case "ArrowRight": change(split + 5); break;
      default: return;
    }
    event.preventDefault();
  };
  return (
    <div className={className} role="slider" tabIndex={0}
      aria-label={`对比${left}与${right}`} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(split)} aria-valuetext={`${left} ${Math.round(split)}%，${right} ${100 - Math.round(split)}%`}
      onKeyDown={step}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        move(event);
      }}
      onPointerMove={event => {
        if (event.isPrimary && event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
      }}
    >
      {after}
      <div className="drs-old" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>{before}</div>
      <div className="drs-handle" style={{ left: `${split}%` }} />
      <span className="drs-knob" style={{ left: `clamp(20px, ${split}%, 100% - 20px)` }}><Icon name="swap" size={16} /></span>
      {captions && <>
        <span className="drs-tag left">{left}</span>
        <span className="drs-tag right">{right}</span>
      </>}
    </div>
  );
}
