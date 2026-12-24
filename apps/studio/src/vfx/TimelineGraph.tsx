import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ImmutableDryAudio } from "../audio/wav";
import { applyConnection, deriveGraphEdges, derivePortLayoutSignature, deriveWaveformColors, disconnectEdge, traitElementComboInfo, validateConnection, type PortKind, type PortRef } from "./graph";
import { renderTraitPreviewPixels } from "./pixel-engine";
import type { ForgeNotice } from "./SkillVfxForge";
import { ELEMENT_DEFS, ELEMENT_ORDER, TRAIT_DEFS, TRAIT_ORDER, type ElementId, type SkillBodyRecipe, type TraitId } from "./types";
import type { TimelineBake } from "./useTimelineBake";

type Point = { x: number; y: number };

type DraftWire = {
  from: PortRef;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  color: string;
  snapTo: PortRef | null;
  invalidHover: { port: PortRef; point: Point; reason: string } | null;
};

type NodeDrag = {
  kind: "element" | "trait" | "body";
  id: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
};

const NODE_BOUNDS: Record<NodeDrag["kind"], { w: number; h: number }> = {
  element: { w: 162, h: 112 },
  trait: { w: 288, h: 112 },
  body: { w: 372, h: 480 },
};

const SNAP_RADIUS = 44;

function portKey(ref: PortRef): string {
  return `${ref.kind}:${ref.nodeId}`;
}

function wirePath(from: Point, to: Point, vertical: boolean): string {
  if (vertical) {
    const dy = Math.max(46, Math.abs(to.y - from.y) * 0.52);
    return `M ${from.x} ${from.y} C ${from.x} ${from.y + dy}, ${to.x} ${to.y - dy}, ${to.x} ${to.y}`;
  }
  const dx = Math.max(64, Math.abs(to.x - from.x) * 0.5);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}

function wireMidpoint(from: Point, to: Point): Point {
  return { x: (from.x + to.x) * 0.5, y: (from.y + to.y) * 0.5 };
}

/** 特性卡片 48×48 像素迷你预览画布。 */
function TraitMiniCanvas({ traitId, elementId }: { traitId: TraitId; elementId: ElementId | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const pixels = renderTraitPreviewPixels(traitId, elementId);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
  }, [traitId, elementId]);
  return <canvas ref={ref} className="vf-trait-thumb" width={48} height={48} />;
}

export function TimelineGraph({ bake, recipe, dryAudio, setToast, children }: {
  bake: Pick<TimelineBake, "graph" | "graphRef" | "setGraph" | "updateSliderGraph" | "flushAudioBake" | "activeTraits">;
  recipe: SkillBodyRecipe;
  dryAudio: ImmutableDryAudio;
  setToast: (notice: ForgeNotice) => void;
  children: ReactNode;
}) {
  const { graph, graphRef, setGraph, updateSliderGraph, flushAudioBake, activeTraits } = bake;

  const stageRef = useRef<HTMLDivElement>(null);
  const portElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const [portCoords, setPortCoords] = useState<Record<string, Point>>({});
  const [draftWire, setDraftWire] = useState<DraftWire | null>(null);
  const draftWireRef = useRef<DraftWire | null>(null);
  draftWireRef.current = draftWire;
  const portCoordsRef = useRef(portCoords);
  portCoordsRef.current = portCoords;
  const nodeDragRef = useRef<NodeDrag | null>(null);

  const waveformColors = useMemo(() => deriveWaveformColors(graph), [graph]);
  const edges = useMemo(() => deriveGraphEdges(graph), [graph]);
  const portLayoutSignature = derivePortLayoutSignature(graph);

  // ---------- 测量所有端口在 .vf-graph-stage 内的精确中心坐标 ----------
  const measurePorts = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const sRect = stage.getBoundingClientRect();
    const next: Record<string, Point> = {};
    for (const [key, el] of portElsRef.current.entries()) {
      const r = el.getBoundingClientRect();
      next[key] = {
        x: r.left - sRect.left + r.width * 0.5,
        y: r.top - sRect.top + r.height * 0.5,
      };
    }
    setPortCoords((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (prevKeys.length === nextKeys.length) {
        let same = true;
        for (const k of nextKeys) {
          const a = prev[k];
          const b = next[k]!;
          if (!a || Math.abs(a.x - b.x) > 0.25 || Math.abs(a.y - b.y) > 0.25) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    measurePorts();
  }, [portLayoutSignature, recipe, dryAudio, measurePorts]);

  useEffect(() => {
    window.addEventListener("resize", measurePorts);
    const stage = stageRef.current;
    const ro = typeof ResizeObserver !== "undefined" && stage ? new ResizeObserver(() => measurePorts()) : null;
    if (ro && stage) ro.observe(stage);
    return () => {
      window.removeEventListener("resize", measurePorts);
      ro?.disconnect();
    };
  }, [measurePorts]);

  const registerPort = useCallback(
    (kind: PortKind, nodeId: string) => (el: HTMLElement | null) => {
      const key = portKey({ kind, nodeId });
      if (el) portElsRef.current.set(key, el);
      else portElsRef.current.delete(key);
    },
    [],
  );

  // ---------- 拖线交互（虚线预览 + 磁吸吸附 + 非法拓扑拦截） ----------
  const startPortDrag = (from: PortRef, color: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    measurePorts();
    const sRect = stage.getBoundingClientRect();
    const pRect = event.currentTarget.getBoundingClientRect();
    const startX = pRect.left - sRect.left + pRect.width * 0.5;
    const startY = pRect.top - sRect.top + pRect.height * 0.5;
    setDraftWire({
      from,
      startX,
      startY,
      curX: startX,
      curY: startY,
      color,
      snapTo: null,
      invalidHover: null,
    });
  };

  const draggingWire = Boolean(draftWire);
  useEffect(() => {
    if (!draggingWire) return;
    const onMove = (event: PointerEvent) => {
      const stage = stageRef.current;
      if (!stage) return;
      const sRect = stage.getBoundingClientRect();
      const curX = event.clientX - sRect.left;
      const curY = event.clientY - sRect.top;
      const currentGraph = graphRef.current;
      const coords = portCoordsRef.current;

      setDraftWire((prev) => {
        if (!prev) return null;
        let bestSnap: { port: PortRef; point: Point; dist: number } | null = null;
        let bestBad: { port: PortRef; point: Point; reason: string; dist: number } | null = null;

        for (const [key, pt] of Object.entries(coords)) {
          const [kind, nodeId] = key.split(":") as [PortKind, string];
          if (kind === prev.from.kind && nodeId === prev.from.nodeId) continue;
          const dist = Math.hypot(curX - pt.x, curY - pt.y);
          if (dist > SNAP_RADIUS) continue;
          const candidate: PortRef = { kind, nodeId };
          const check = validateConnection(prev.from, candidate, currentGraph);
          if (check.valid) {
            if (!bestSnap || dist < bestSnap.dist) bestSnap = { port: candidate, point: pt, dist };
          } else if (check.code === "element_cannot_connect_body" || check.code === "trait_not_generated") {
            if (!bestBad || dist < bestBad.dist) bestBad = { port: candidate, point: pt, reason: check.reason, dist };
          }
        }

        return {
          ...prev,
          curX: bestSnap ? bestSnap.point.x : curX,
          curY: bestSnap ? bestSnap.point.y : curY,
          snapTo: bestSnap ? bestSnap.port : null,
          invalidHover: !bestSnap && bestBad ? { port: bestBad.port, point: bestBad.point, reason: bestBad.reason } : null,
        };
      });
    };

    const onUp = () => {
      const current = draftWireRef.current;
      draftWireRef.current = null;
      setDraftWire(null);
      if (!current) return;
      if (current.snapTo) {
        const applied = applyConnection(current.from, current.snapTo, graphRef.current);
        if (applied.ok) {
          setGraph(applied.next);
          setToast({ tone: "ok", text: applied.summary });
        } else {
          setToast({ tone: "warn", text: applied.validation.reason });
        }
      } else if (current.invalidHover) {
        setToast({ tone: "warn", text: current.invalidHover.reason });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [draggingWire, graphRef, setGraph, setToast]);

  // ---------- 节点卡片拖拽移动 ----------
  const startNodeDrag = (
    kind: NodeDrag["kind"],
    id: string,
    origX: number,
    origY: number,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if ((event.target as HTMLElement).closest("button, input")) return;
    event.preventDefault();
    nodeDragRef.current = {
      kind,
      id,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origX,
      origY,
    };
  };

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = nodeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startClientX;
      const dy = event.clientY - drag.startClientY;
      const stageW = stageRef.current?.clientWidth || 980;
      const stageH = stageRef.current?.clientHeight || 700;
      const bounds = NODE_BOUNDS[drag.kind];
      const maxX = Math.max(8, stageW - bounds.w - 8);
      const maxY = Math.max(8, stageH - bounds.h - 8);
      const nx = Math.max(8, Math.min(maxX, Math.round(drag.origX + dx)));
      const ny = Math.max(8, Math.min(maxY, Math.round(drag.origY + dy)));
      setGraph((prev) => {
        if (drag.kind === "body") return { ...prev, bodyPos: { x: nx, y: ny } };
        if (drag.kind === "element") {
          const eid = drag.id as ElementId;
          return { ...prev, elements: { ...prev.elements, [eid]: { ...prev.elements[eid], x: nx, y: ny } } };
        }
        const tid = drag.id as TraitId;
        return { ...prev, traits: { ...prev.traits, [tid]: { ...prev.traits[tid], x: nx, y: ny } } };
      });
    };
    const onUp = (event: PointerEvent) => {
      if (nodeDragRef.current && event.pointerId === nodeDragRef.current.pointerId) {
        nodeDragRef.current = null;
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [setGraph]);

  // 校验某个端口在当前拖线状态下是否应高亮为合法/非法提示
  const portClass = (kind: PortKind, nodeId: string, connected: boolean) => {
    const shape = kind === "element-out" || kind === "trait-in-diamond" ? "diamond" : "circle";
    const classes = ["vf-port", shape];
    if (connected) classes.push("connected");
    if (draftWire) {
      const ref: PortRef = { kind, nodeId };
      if (draftWire.snapTo && portKey(draftWire.snapTo) === portKey(ref)) {
        classes.push("snap-ok");
      } else if (draftWire.invalidHover && portKey(draftWire.invalidHover.port) === portKey(ref)) {
        classes.push("snap-bad");
      } else if (validateConnection(draftWire.from, ref, graph).valid) {
        classes.push("hint-valid");
      }
    }
    return classes.join(" ");
  };

  return (
    <div className="vf-graph-wrap">
      <div className="vf-graph-stage" ref={stageRef}>
        <span className="vf-zone-tag" style={{ left: 24, top: 4 }}>① 元素粒子（向下拖进特性卡 ◇ 口）</span>
        <span className="vf-zone-tag" style={{ left: 132, top: 158 }}>② 视觉与音效特性（点「生成」后向右连进主体 ○ 口）</span>
        <span className="vf-zone-tag vf-zone-tag-body" style={{ left: 556, top: 170 }}>③ 技能主体与实时预览</span>

        {/* ---------- SVG 发光弧线层 ---------- */}
        <svg className="vf-wires" aria-hidden="true">
          <defs>
            <filter id="vf-glow-filter" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            {edges.map((edge) =>
              edge.secondaryColor ? (
                <linearGradient key={`grad-${edge.id}`} id={`vf-grad-${edge.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`} x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor={edge.color} />
                  <stop offset="100%" stopColor={edge.secondaryColor} />
                </linearGradient>
              ) : null,
            )}
          </defs>

          {edges.map((edge) => {
            const fromKey = edge.kind === "element-to-trait" ? `element-out:${edge.fromId}` : `trait-out:${edge.fromId}`;
            const toKey = edge.kind === "element-to-trait" ? `trait-in-diamond:${edge.toId}` : "body-in:body";
            const p1 = portCoords[fromKey];
            const p2 = portCoords[toKey];
            if (!p1 || !p2) return null;
            const vertical = edge.kind === "element-to-trait";
            const d = wirePath(p1, p2, vertical);
            const mid = wireMidpoint(p1, p2);
            const stroke = edge.secondaryColor
              ? `url(#vf-grad-${edge.id.replace(/[^a-zA-Z0-9_-]/g, "_")})`
              : edge.color;
            return (
              <g key={edge.id}>
                <path d={d} className="vf-wire-glow" stroke={edge.color} strokeWidth={8} filter="url(#vf-glow-filter)" />
                <path d={d} className="vf-wire-core" stroke={stroke} strokeWidth={2.8} />
                <path d={d} className="vf-wire-pulse" stroke="var(--palette-white)" strokeOpacity={0.75} strokeWidth={1.6} />
                <path
                  d={d}
                  className="vf-wire-hit"
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  onClick={() => {
                    setGraph((prev) => disconnectEdge(edge.id, prev));
                    setToast({ tone: "info", text: "已断开连线并完成增量烘焙。" });
                  }}
                />
                <g
                  className="vf-wire-del"
                  transform={`translate(${mid.x}, ${mid.y})`}
                  onClick={() => {
                    setGraph((prev) => disconnectEdge(edge.id, prev));
                    setToast({ tone: "info", text: "已断开连线并完成增量烘焙。" });
                  }}
                >
                  <title>点击断开此连线</title>
                  <circle r={8.5} />
                  <text>×</text>
                </g>
              </g>
            );
          })}

          {draftWire && (
            <g>
              <path
                d={wirePath(
                  { x: draftWire.startX, y: draftWire.startY },
                  { x: draftWire.curX, y: draftWire.curY },
                  draftWire.from.kind === "element-out" || draftWire.from.kind === "trait-in-diamond",
                )}
                className="vf-wire-draft"
                stroke={draftWire.invalidHover ? "var(--palette-red-3)" : draftWire.snapTo ? "var(--wire-valid)" : draftWire.color}
                strokeWidth={2.5}
              />
              {draftWire.snapTo && (
                <circle cx={draftWire.curX} cy={draftWire.curY} r={11} fill="none" stroke="var(--wire-valid)" strokeWidth={2} />
              )}
            </g>
          )}
        </svg>

        {/* ---------- 上方：4 个元素原子节点 ---------- */}
        {ELEMENT_ORDER.map((eid) => {
          const def = ELEMENT_DEFS[eid];
          const state = graph.elements[eid];
          const usedCount = TRAIT_ORDER.filter((tid) => graph.traits[tid].injectedElement === eid).length;
          return (
            <div
              key={eid}
              className="vf-node vf-elem-node"
              data-vfx-tour="timeline-element"
              style={{
                left: state.x,
                top: state.y,
                borderColor: usedCount > 0 ? def.color : undefined,
                ["--vf-color" as string]: def.color,
              }}
            >
              <div
                className="vf-node-head"
                onPointerDown={(e) => startNodeDrag("element", eid, state.x, state.y, e)}
              >
                <span className="vf-node-dot" style={{ background: def.color, boxShadow: `0 0 8px ${def.color}` }} />
                <span className="vf-node-title">{def.name}</span>
                <span className="vf-node-badge">{usedCount > 0 ? `注入×${usedCount}` : "原子"}</span>
              </div>
              <div className="vf-elem-body">
                <p className="vf-elem-desc">{def.visualDesc}</p>
                <label className="vf-elem-slider">
                  <span>强度</span>
                  <input
                    type="range"
                    min={0.3}
                    max={1}
                    step={0.05}
                    value={state.intensity}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      updateSliderGraph((prev) => ({
                        ...prev,
                        elements: { ...prev.elements, [eid]: { ...prev.elements[eid], intensity: val } },
                      }));
                    }}
                    onPointerUp={() => { flushAudioBake(); }}
                    onPointerCancel={() => { flushAudioBake(); }}
                    onKeyUp={() => { flushAudioBake(); }}
                    onBlur={() => { flushAudioBake(); }}
                  />
                </label>
              </div>
              <button
                ref={registerPort("element-out", eid)}
                type="button"
                className={`${portClass("element-out", eid, usedCount > 0)} vf-port-elem-out`}
                style={{ color: def.color }}
                title={`拖动「${def.name}」到左侧任意特性卡的菱形口（◇）进行注入`}
                aria-label={`${def.name}输出端口`}
                onPointerDown={(e) => startPortDrag({ kind: "element-out", nodeId: eid }, def.color, e)}
              />
            </div>
          );
        })}

        {/* ---------- 左侧纵列：4 个特性节点 ---------- */}
        {TRAIT_ORDER.map((tid) => {
          const def = TRAIT_DEFS[tid];
          const state = graph.traits[tid];
          const elDef = state.injectedElement ? ELEMENT_DEFS[state.injectedElement] : null;
          const combo = traitElementComboInfo(tid, state.injectedElement);
          const activeColor = elDef ? elDef.color : def.color;

          return (
            <div
              key={tid}
              className={`vf-node vf-trait-node ${state.generated ? "" : "unbuilt"} ${state.connectedToBody ? "connected" : ""}`}
              data-vfx-tour="timeline-trait"
              style={{
                left: state.x,
                top: state.y,
                ["--vf-color" as string]: activeColor,
              }}
            >
              {/* 顶部菱形元素注入口 */}
              <button
                ref={registerPort("trait-in-diamond", tid)}
                type="button"
                className={`${portClass("trait-in-diamond", tid, Boolean(elDef))} vf-port-trait-diamond`}
                style={{ color: elDef?.color }}
                title={
                  elDef
                    ? `已注入 ${elDef.name}（点击断开元素注入）`
                    : `元素注入菱形口（◇）：从上方拖动元素到此注入「${def.name}」`
                }
                aria-label={`${def.name}元素注入菱形口`}
                onClick={() => {
                  if (state.injectedElement) {
                    setGraph((prev) => ({
                      ...prev,
                      traits: { ...prev.traits, [tid]: { ...prev.traits[tid], injectedElement: null } },
                    }));
                    setToast({ tone: "info", text: `已移除「${def.name}」的元素注入。` });
                  }
                }}
                onPointerDown={(e) => startPortDrag({ kind: "trait-in-diamond", nodeId: tid }, activeColor, e)}
              />

              <div
                className="vf-node-head"
                onPointerDown={(e) => startNodeDrag("trait", tid, state.x, state.y, e)}
              >
                <span className="vf-node-dot" style={{ background: activeColor, boxShadow: `0 0 8px ${activeColor}` }} />
                <span className="vf-node-title">{combo.title}</span>
                {elDef && (
                  <span className="vf-injected-pill" style={{ background: elDef.color }}>
                    ◇ {elDef.symbol}
                  </span>
                )}
                {!state.generated ? (
                  <button
                    type="button"
                    className="vf-btn sm"
                    style={{ marginLeft: "auto" }}
                    onClick={() =>
                      setGraph((prev) => ({
                        ...prev,
                        traits: { ...prev.traits, [tid]: { ...prev.traits[tid], generated: true } },
                      }))
                    }
                  >
                    生成
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`vf-btn sm ${state.connectedToBody ? "accent" : ""}`}
                    style={{ marginLeft: "auto" }}
                    onClick={() => {
                      setGraph((prev) => ({
                        ...prev,
                        traits: {
                          ...prev.traits,
                          [tid]: { ...prev.traits[tid], connectedToBody: !prev.traits[tid].connectedToBody },
                        },
                      }));
                      setToast({
                        tone: "ok",
                        text: state.connectedToBody
                          ? `已从主体断开「${combo.title}」`
                          : `已连线接入「${combo.title}」到主体输入口`,
                      });
                    }}
                    title="快捷连线/断开（也可直接拖动右侧圆口连向主体）"
                  >
                    {state.connectedToBody ? "已连入" : "连入主体"}
                  </button>
                )}
              </div>

              <div className="vf-trait-content">
                <TraitMiniCanvas traitId={tid} elementId={state.injectedElement} />
                <div className="vf-trait-info">
                  <p>{state.generated ? combo.dsp : "待生成 · 点右上角「生成」解锁"}</p>
                  <div className="vf-trait-controls">
                    <input
                      type="range"
                      min={0.2}
                      max={1}
                      step={0.05}
                      disabled={!state.generated}
                      value={state.intensity}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        updateSliderGraph((prev) => ({
                          ...prev,
                          traits: { ...prev.traits, [tid]: { ...prev.traits[tid], intensity: val } },
                        }));
                      }}
                      onPointerUp={() => { flushAudioBake(); }}
                      onPointerCancel={() => { flushAudioBake(); }}
                      onKeyUp={() => { flushAudioBake(); }}
                      onBlur={() => { flushAudioBake(); }}
                    />
                    <span>{Math.round(state.intensity * 100)}%</span>
                  </div>
                </div>
              </div>

              {/* 右侧圆形特性输出口 */}
              <button
                ref={registerPort("trait-out", tid)}
                type="button"
                className={`${portClass("trait-out", tid, state.connectedToBody)} vf-port-trait-out`}
                style={{ color: activeColor }}
                title={`拖动连入右侧主体卡左侧的统一输入口`}
                aria-label={`${def.name}输出端口`}
                onPointerDown={(e) => startPortDrag({ kind: "trait-out", nodeId: tid }, activeColor, e)}
              />
            </div>
          );
        })}

        {/* ---------- 右侧：主体节点卡片（含统一汇聚输入口 + 128×128 舞台 + 不可变干声条） ---------- */}
        <div
          className="vf-node vf-body-node"
          data-vfx-tour="timeline-body"
          style={{ left: graph.bodyPos.x, top: graph.bodyPos.y }}
        >
          {/* 左侧唯一汇聚输入口：所有特性连线汇聚于此；元素拖来会被拦截并红闪告警 */}
          <button
            ref={registerPort("body-in", "body")}
            type="button"
            className={`${portClass("body-in", "body", activeTraits.length > 0)} vf-port-body-in`}
            style={{ color: activeTraits.length > 0 ? waveformColors[0] : undefined }}
            title="主体统一特性输入口（所有特性线汇入此口；元素不可直连此口）"
            aria-label="主体特性输入口"
            onPointerDown={(e) => startPortDrag({ kind: "body-in", nodeId: "body" }, "var(--palette-sky-1)", e)}
          />

          <div
            className="vf-node-head"
            onPointerDown={(e) => startNodeDrag("body", "body", graph.bodyPos.x, graph.bodyPos.y, e)}
          >
            <span className="vf-node-dot" style={{ background: "var(--wire-body)", boxShadow: "0 0 8px var(--wire-body)" }} />
            <span className="vf-node-title">主体 · {recipe.name}</span>
            <span className="vf-node-badge">128×128 · {recipe.frameCount}F</span>
          </div>

          {children}
        </div>

        {/* 统一非旋转非法拖线悬浮告警（按真实校验原因显示在对应端口上方，并限制在画布边界内防裁切） */}
        {draftWire?.invalidHover && (() => {
          const stageW = stageRef.current?.clientWidth || 980;
          const halfGuard = Math.min(172, Math.max(80, stageW * 0.5 - 12));
          const clampedX = Math.max(halfGuard, Math.min(stageW - halfGuard, draftWire.invalidHover.point.x));
          return (
            <span
              className="vf-port-tip"
              style={{
                left: clampedX,
                top: Math.max(40, draftWire.invalidHover.point.y - 16),
              }}
            >
              ✕ {draftWire.invalidHover.reason}
            </span>
          );
        })()}
      </div>
    </div>
  );
}
