import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { Icon } from "../ui/Icon";
import {
  getOutputPort, graphNodeLabel, JS_ASSET_KINDS, NODE_TYPE_LABELS, nextUid, type AttachPointerDrag, type GraphNode,
  type MutateVfxDoc, type PortType, type SpawnVfxNode, type VfxFileDoc, type VfxNotify, type VfxWorkspaceAssets,
} from "./composable-graph";
import { clamp } from "./sdk";
import type { CustomShapePreset } from "./SketchStudioModal";
import type { VfxTenantAssetRecord } from "./tenant-fs";

const PORT_COLORS: Record<PortType, string> = {
  texture: "var(--palette-slate-4)",
  palette: "var(--wire-palette)",
  element: "var(--palette-amber-2)",
  trait: "var(--wire-trait)",
};

function getAcceptedInputPorts(nodeType: string): PortType[] {
  if (nodeType === "ribbon" || nodeType === "projectile" || nodeType === "beam") {
    return ["texture", "palette", "element", "trait"];
  }
  if (nodeType === "custom_shape" || nodeType === "body" || nodeType === "emitter") {
    return ["palette", "element", "trait"];
  }
  if (nodeType === "trait") return ["element"];
  if (nodeType === "element") return ["palette"];
  return [];
}

const wireBezier = (p0: { x: number; y: number }, p1: { x: number; y: number }) => {
  const dx = Math.max(48, Math.abs(p1.x - p0.x) * 0.48);
  return `M ${p0.x} ${p0.y} C ${p0.x + dx} ${p0.y}, ${p1.x - dx} ${p1.y}, ${p1.x} ${p1.y}`;
};

interface VfxNodeCanvasProps {
  worldRef: RefObject<HTMLDivElement | null>;
  doc: VfxFileDoc;
  mutateDoc: MutateVfxDoc;
  assets: VfxWorkspaceAssets;
  selectedNodeId: string | null;
  setSelectedNodeId: (id: string) => void;
  spawnNode: SpawnVfxNode;
  pushUndoSnapshot: () => void;
  attachWindowPointerDrag: AttachPointerDrag;
  notify: VfxNotify;
  busyLabel: string | null;
  guideOpen: boolean;
  openForge: (x: number, y: number, asset?: VfxTenantAssetRecord) => void;
  openSketch: (shape: CustomShapePreset, boundNodeId: string) => void;
  revertAsset: (asset: VfxTenantAssetRecord) => void;
  children: ReactNode;
}

export function VfxNodeCanvas({
  worldRef, doc, mutateDoc, assets, selectedNodeId, setSelectedNodeId, spawnNode, pushUndoSnapshot,
  attachWindowPointerDrag, notify, busyLabel, guideOpen, openForge, openSketch, revertAsset, children,
}: VfxNodeCanvasProps) {
  const { tenantAssets, registry } = assets;
  // Canvas camera & dragging
  const [cam, setCam] = useState({ x: 0, y: 0, scale: 1 });
  const viewportRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [draftWire, setDraftWire] = useState<{ fromId: string; port: PortType; startX: number; startY: number; curX: number; curY: number } | null>(null);
  const draftWireRef = useRef(draftWire);
  draftWireRef.current = draftWire;

  const portElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const [portTick, setPortTick] = useState(0);

  const fit = useCallback(() => {
    const view = viewportRef.current;
    const nodes = Array.from(worldRef.current?.querySelectorAll<HTMLElement>(".avfx-node") ?? []);
    if (!view || !nodes.length || !view.clientWidth || !view.clientHeight) return;
    const x = Math.min(...nodes.map(n => n.offsetLeft));
    const y = Math.min(...nodes.map(n => n.offsetTop));
    const w = Math.max(...nodes.map(n => n.offsetLeft + n.offsetWidth)) - x;
    const h = Math.max(...nodes.map(n => n.offsetTop + n.offsetHeight)) - y;
    const height = toolbarRef.current?.offsetTop || view.clientHeight;
    const scale = clamp(Math.min((view.clientWidth - 48) / w, (height - 48) / h), 0.1, 1);
    setCam({ scale, x: (view.clientWidth - w * scale) / 2 - x * scale, y: (height - h * scale) / 2 - y * scale });
  }, [worldRef]);

  // 只在切换文件、增减节点或改变视口时适配。拖拽节点与调整参数不重置取景。
  const layoutKey = doc.graph.nodes.map(n => n.id).join("|");
  useLayoutEffect(() => {
    const view = viewportRef.current;
    if (!view) return;
    const observer = new ResizeObserver(fit);
    observer.observe(view);
    fit();
    return () => observer.disconnect();
  }, [doc.id, layoutKey, fit]);

  const zoomAt = useCallback((factor: number, focusX?: number, focusY?: number) => {
    const view = viewportRef.current;
    if (!view) return;
    const x = focusX ?? view.clientWidth / 2;
    const y = focusY ?? (toolbarRef.current?.offsetTop || view.clientHeight) / 2;
    setCam(c => {
      const scale = clamp(c.scale * factor, 0.1, 1.8);
      return { scale, x: x - (x - c.x) * scale / c.scale, y: y - (y - c.y) * scale / c.scale };
    });
  }, []);

  useEffect(() => {
    const view = viewportRef.current;
    if (!view) return;
    const wheel = (e: WheelEvent) => {
      if (!e.deltaY) return;
      e.preventDefault();
      const rect = view.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.08 : 1 / 1.08, e.clientX - rect.left, e.clientY - rect.top);
    };
    view.addEventListener("wheel", wheel, { passive: false });
    return () => view.removeEventListener("wheel", wheel);
  }, [zoomAt]);

  // Wire dragging & port coordinates
  const registerPort = (nodeId: string, port: PortType, dir: "in" | "out") => (el: HTMLElement | null) => {
    const key = `${nodeId}:${port}:${dir}`;
    if (el) portElsRef.current.set(key, el);
    else portElsRef.current.delete(key);
  };

  useEffect(() => {
    setPortTick((t) => t + 1);
  }, [doc.graph.nodes, doc.graph.wires, cam]);

  const getPortWorldPos = (nodeId: string, port: PortType, dir: "in" | "out") => {
    const el = portElsRef.current.get(`${nodeId}:${port}:${dir}`);
    const world = worldRef.current;
    if (!el || !world) return null;
    const wr = world.getBoundingClientRect();
    const dr = el.getBoundingClientRect();
    return {
      x: (dr.left + dr.width * 0.5 - wr.left) / cam.scale,
      y: (dr.top + dr.height * 0.5 - wr.top) / cam.scale,
    };
  };

  const screenToWorld = (cx: number, cy: number) => {
    const vr = viewportRef.current?.getBoundingClientRect();
    if (!vr) return { x: 200, y: 140 };
    return {
      x: (cx - vr.left - cam.x) / cam.scale,
      y: (cy - vr.top - cam.y) / cam.scale,
    };
  };

  const startWireDrag = (fromId: string, port: PortType, e: ReactPointerEvent<HTMLElement>) => {
    e.stopPropagation();
    const p0 = getPortWorldPos(fromId, port, "out");
    if (!p0) return;
    setDraftWire({ fromId, port, startX: p0.x, startY: p0.y, curX: p0.x, curY: p0.y });
    const onMove = (ev: PointerEvent) => {
      const wp = screenToWorld(ev.clientX, ev.clientY);
      setDraftWire((prev) => (prev ? { ...prev, curX: wp.x, curY: wp.y } : null));
    };
    const onUp = (ev: PointerEvent) => {
      const dw = draftWireRef.current;
      setDraftWire(null);
      if (!dw || ev.type === "pointercancel") return;
      const hits = document.elementsFromPoint(ev.clientX, ev.clientY);
      const hitPort = hits.find(
        (h) =>
          h instanceof HTMLElement &&
          h.dataset.portDir === "in" &&
          h.dataset.portType === dw.port &&
          h.dataset.nodeId !== dw.fromId,
      ) as HTMLElement | undefined;
      const targetId = hitPort?.dataset.nodeId;
      if (!targetId) return;
      mutateDoc((prev) => {
        const filtered =
          dw.port === "trait"
            ? prev.graph.wires.filter((w) => !(w.from === dw.fromId && w.to === targetId && w.port === "trait"))
            : prev.graph.wires.filter((w) => !(w.to === targetId && w.port === dw.port));
        return {
          ...prev,
          graph: {
            ...prev.graph,
            wires: [...filtered, { id: nextUid("w"), from: dw.fromId, to: targetId, port: dw.port }],
          },
        };
      });
      notify("ok", "已连接节点");
    };
    attachWindowPointerDrag(onMove, onUp);
  };

  const startNodeDrag = (node: GraphNode, e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.stopPropagation();
    setSelectedNodeId(node.id);
    const startW = screenToWorld(e.clientX, e.clientY);
    const ox = node.x;
    const oy = node.y;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      const curW = screenToWorld(ev.clientX, ev.clientY);
      const nx = Math.round(ox + (curW.x - startW.x));
      const ny = Math.round(oy + (curW.y - startW.y));
      if (!moved) {
        if (nx === ox && ny === oy) return;
        moved = true;
        pushUndoSnapshot();
      }
      mutateDoc(
        (prev) => ({
          ...prev,
          graph: {
            ...prev.graph,
            nodes: prev.graph.nodes.map((n) => (n.id === node.id ? { ...n, x: nx, y: ny } : n)),
          },
        }),
        false,
      );
    };
    attachWindowPointerDrag(onMove, () => undefined);
  };

  const startCanvasPan = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest(".avfx-node, .avfx-canvas-hud, .avfx-canvas-pill")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const ox = cam.x;
    const oy = cam.y;
    const onMove = (ev: PointerEvent) => {
      setCam((prev) => ({ ...prev, x: ox + (ev.clientX - sx), y: oy + (ev.clientY - sy) }));
    };
    attachWindowPointerDrag(onMove, () => undefined);
  };

  return (
    <main
      ref={viewportRef}
      className="avfx-canvas-vp"
      data-vfx-tour="vfx-graph"
      onPointerDown={startCanvasPan}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/avfx-node")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        const raw = e.dataTransfer.getData("application/avfx-node");
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw) as { kind: string; assetId: string };
          const wp = screenToWorld(e.clientX, e.clientY);
          spawnNode(parsed.kind, parsed.assetId, wp.x - 110, wp.y - 36);
        } catch {
          // ignore
        }
      }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest(".avfx-node")) return;
        e.preventDefault();
        openForge(e.clientX, e.clientY);
      }}
    >
      <div
        ref={worldRef}
        className="avfx-canvas-world"
        style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.scale})` }}
      >
        <svg className="avfx-wires-svg" data-port-tick={portTick}>
          {doc.graph.wires.map((w) => {
            const p0 = getPortWorldPos(w.from, w.port, "out");
            const p1 = getPortWorldPos(w.to, w.port, "in");
            if (!p0 || !p1) return null;
            const fn = doc.graph.nodes.find((n) => n.id === w.from);
            const tn = doc.graph.nodes.find((n) => n.id === w.to);
            const isBypassed = Boolean(fn?.bypass || tn?.bypass);
            return (
              <path
                key={w.id}
                d={wireBezier(p0, p1)}
                className={`avfx-wire-path ${w.port === "element" ? "avfx-wire-elem" : ""} ${isBypassed ? "bypassed" : ""}`}
                stroke={PORT_COLORS[w.port] || "var(--palette-slate-5)"}
                onClick={() => {
                  mutateDoc((prev) => ({
                    ...prev,
                    graph: { ...prev.graph, wires: prev.graph.wires.filter((x) => x.id !== w.id) },
                  }));
                  notify("info", "已断开连线");
                }}
              />
            );
          })}
          {draftWire && (
            <path
              d={wireBezier({ x: draftWire.startX, y: draftWire.startY }, { x: draftWire.curX, y: draftWire.curY })}
              className="avfx-wire-draft"
              stroke={PORT_COLORS[draftWire.port]}
            />
          )}
        </svg>

        <div className="avfx-nodes-layer">
          {doc.graph.nodes.map((node) => {
            const inPorts = getAcceptedInputPorts(node.type);
            const outPort = getOutputPort(node.type);
            const assetId = typeof node.data?.assetId === "string" ? node.data.assetId : "";
            const aiRec = tenantAssets.find(
              (a) =>
                JS_ASSET_KINDS.has(a.kind) &&
                ((node.type === a.kind && a.slug === assetId) ||
                  (node.type === "ribbon" && a.kind === "texture" && a.slug === node.data?.brushId)),
            );
            const label = graphNodeLabel(node, registry);

            return (
              <div
                key={node.id}
                className={`avfx-node ${selectedNodeId === node.id ? "selected" : ""} ${node.bypass ? "bypassed" : ""}`}
                style={{ left: node.x, top: node.y }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelectedNodeId(node.id);
                }}
              >
                <div className="avfx-node-head" onPointerDown={(e) => startNodeDrag(node, e)}>
                  <div className="avfx-node-title">
                    <strong title={label}>{label}</strong>
                    <span className="avfx-node-kind">{NODE_TYPE_LABELS[node.type] || node.type}</span>
                  </div>
                  <div className="avfx-node-acts">
                    {aiRec && (
                      <button
                        type="button"
                        className="avfx-nbtn ai"
                        title="AI @section 局部修改"
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          openForge(r.left, r.bottom + 8, aiRec);
                        }}
                      >
                        <Icon name="sparkle" size={14} />
                      </button>
                    )}
                    {aiRec?.hasPrev && (
                      <button
                        type="button"
                        className="avfx-nbtn"
                        title="0点回退上一版"
                        onClick={() => revertAsset(aiRec)}
                      >
                        <Icon name="undo" size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className={`avfx-nbtn ${node.bypass ? "on" : ""}`}
                      title={node.bypass ? "恢复节点" : "旁路屏蔽"}
                      aria-label={node.bypass ? "恢复节点" : "暂时停用节点"}
                      aria-pressed={Boolean(node.bypass)}
                      onClick={() =>
                        mutateDoc((prev) => ({
                          ...prev,
                          graph: {
                            ...prev.graph,
                            nodes: prev.graph.nodes.map((n) => (n.id === node.id ? { ...n, bypass: !n.bypass } : n)),
                          },
                        }))
                      }
                    >
                      <Icon name={node.bypass ? "eyeOff" : "eye"} size={14} />
                    </button>
                    <button
                      type="button"
                      className="avfx-nbtn del"
                      title="删除节点"
                      onClick={() =>
                        mutateDoc((prev) => ({
                          ...prev,
                          graph: {
                            nodes: prev.graph.nodes.filter((n) => n.id !== node.id),
                            wires: prev.graph.wires.filter((w) => w.from !== node.id && w.to !== node.id),
                          },
                        }))
                      }
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                </div>

                <div className="avfx-node-body">
                  {inPorts.map((port) => {
                    const wired = doc.graph.wires.some((w) => w.to === node.id && w.port === port);
                    return (
                      <div key={port} className="avfx-port-row">
                        <span
                          ref={registerPort(node.id, port, "in")}
                          data-node-id={node.id}
                          data-port-type={port}
                          data-port-dir="in"
                          className={`avfx-port-dot left ${port === "element" ? "diamond" : ""} ${wired ? "wired" : ""}`}
                          style={{ color: PORT_COLORS[port] }}
                        />
                        <span>
                          {port === "texture"
                            ? "笔触纹理"
                            : port === "palette"
                              ? "7阶色板"
                              : port === "element"
                                ? "元素粒子"
                                : "动态修饰"}
                        </span>
                        <span className="avfx-port-status">{wired ? "已接入" : "输入"}</span>
                      </div>
                    );
                  })}

                  {outPort && (
                    <div className="avfx-port-row">
                      <span className="avfx-port-status">输出</span>
                      <span>{NODE_TYPE_LABELS[outPort]}</span>
                      <span
                        ref={registerPort(node.id, outPort, "out")}
                        data-node-id={node.id}
                        data-port-type={outPort}
                        data-port-dir="out"
                        className={`avfx-port-dot right ${outPort === "element" ? "diamond" : ""}`}
                        style={{ color: PORT_COLORS[outPort] }}
                        onPointerDown={(e) => startWireDrag(node.id, outPort, e)}
                        title="拖动连接到目标节点输入口"
                      />
                    </div>
                  )}

                  {node.type === "custom_shape" && (
                    <button
                      type="button"
                      className="avfx-btn sm accent"
                      onClick={() =>
                        openSketch({
                          id: String(node.data?.shapeId || ""),
                          name: String(node.data?.name || "自定义形态"),
                          fps: Number(node.data?.fps || 24),
                          frameCount: Number(node.data?.frameCount || 24),
                          curves: (node.data?.curves as CustomShapePreset["curves"]) || [],
                        }, node.id)
                      }
                    >
                      打开多曲线画板
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {busyLabel && (
        <div className="avfx-canvas-toast info" role="status">
          <span>{busyLabel}</span>
        </div>
      )}

      {children}

      <div className="avfx-canvas-tools" ref={toolbarRef}>
        {!guideOpen && (
          <button type="button" className="avfx-canvas-pill" onClick={() => openForge(360, 200)}>
            <Icon name="sparkle" size={14} />
            <span>AI 锻造特效节点</span>
          </button>
        )}
        <div className="avfx-canvas-hud">
          <button type="button" className="avfx-icon-btn" onClick={() => zoomAt(1 / 1.2)} aria-label="缩小画布" disabled={cam.scale <= 0.1}>−</button>
          <span>{Math.round(cam.scale * 100)}%</span>
          <button type="button" className="avfx-icon-btn" onClick={() => zoomAt(1.2)} aria-label="放大画布" disabled={cam.scale >= 1.8}>+</button>
          <button type="button" className="avfx-icon-btn" onClick={fit} aria-label="适应全部节点" title="适应全部节点"><Icon name="fit" size={15} /></button>
        </div>
      </div>
    </main>
  );
}
