import { useCallback, useRef } from "react";
import { graphNodeLabel, NODE_TYPE_LABELS, type AttachPointerDrag, type GraphNode, type MutateVfxDoc } from "./composable-graph";
import type { VfxAssetRegistry } from "./sdk";

interface VfxParamPanelProps {
  selectedNode: GraphNode | null;
  registry: VfxAssetRegistry;
  mutateDoc: MutateVfxDoc;
  pushUndoSnapshot: () => void;
  attachWindowPointerDrag: AttachPointerDrag;
}

export function VfxParamPanel({
  selectedNode, registry, mutateDoc, pushUndoSnapshot, attachWindowPointerDrag,
}: VfxParamPanelProps) {
  // 滑条拖动/键盘微调合批撤销：按下时不立即压栈，首次值变化时才记快照；松手或失焦结束会话；键盘方向键按 450ms 合批
  const sliderUndoRef = useRef({ pointerActive: false, captured: false, lastKeyTime: 0, keyId: "" });

  const beginSliderPointerSession = useCallback(
    (keyId: string) => {
      sliderUndoRef.current = { pointerActive: true, captured: false, lastKeyTime: 0, keyId };
      attachWindowPointerDrag(
        () => undefined,
        () => {
          sliderUndoRef.current.pointerActive = false;
          sliderUndoRef.current.captured = false;
        },
      );
    },
    [attachWindowPointerDrag],
  );
  const captureSliderUndoIfNeeded = useCallback(
    (keyId: string) => {
      const session = sliderUndoRef.current;
      if (session.pointerActive) {
        if (!session.captured) {
          session.captured = true;
          pushUndoSnapshot();
        }
        return;
      }
      const now = performance.now();
      if (session.keyId !== keyId || now - session.lastKeyTime > 450) {
        pushUndoSnapshot();
      }
      session.keyId = keyId;
      session.lastKeyTime = now;
    },
    [pushUndoSnapshot],
  );

  if (!selectedNode) return null;
  return (
    <section className="avfx-card">
      <div className="avfx-card-head">
        <h3>节点属性</h3>
        <span className="avfx-tag">{NODE_TYPE_LABELS[selectedNode.type] || selectedNode.type}</span>
      </div>
      <div className="avfx-field-row">
        <span>名称</span>
        <input
          type="text"
          className="avfx-input"
          aria-label="节点名称"
          placeholder={graphNodeLabel(selectedNode, registry)}
          value={String(selectedNode.data?.name ?? "")}
          onChange={(e) => {
            const val = e.target.value;
            mutateDoc((prev) => ({
              ...prev,
              graph: {
                ...prev.graph,
                nodes: prev.graph.nodes.map((n) =>
                  n.id === selectedNode.id ? { ...n, data: { ...n.data, name: val } } : n,
                ),
              },
            }));
          }}
        />
      </div>

      {selectedNode.type === "palette" && (
        <div className="avfx-field-row">
          <span>快速换色板</span>
          <select
            className="avfx-select"
            value={String(selectedNode.data?.assetId || "azure")}
            onChange={(e) => {
              const val = e.target.value;
              mutateDoc((prev) => ({
                ...prev,
                graph: {
                  ...prev.graph,
                  nodes: prev.graph.nodes.map((n) =>
                    n.id === selectedNode.id ? { ...n, data: { ...n.data, assetId: val } } : n,
                  ),
                },
              }));
            }}
          >
            {registry.list("palette").map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {selectedNode.type === "ribbon" && (
        <div className="avfx-field-row">
          <span>预设笔触</span>
          <select
            className="avfx-select"
            value={String(selectedNode.data?.brushId || "crescent_blade")}
            onChange={(e) => {
              const val = e.target.value;
              mutateDoc((prev) => ({
                ...prev,
                graph: {
                  ...prev.graph,
                  nodes: prev.graph.nodes.map((n) =>
                    n.id === selectedNode.id ? { ...n, data: { ...n.data, brushId: val } } : n,
                  ),
                },
              }));
            }}
          >
            {registry.list("texture").map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {selectedNode.type === "trait" &&
        (() => {
          const def = registry.get("trait", String(selectedNode.data?.assetId || ""));
          const specs = (def && typeof def === "object" && "params" in def ? def.params : null) as
            | Record<string, { label?: string; min?: number; max?: number; step?: number; value?: number }>
            | null;
          if (!specs) return null;
          const curParams = (selectedNode.data?.params as Record<string, number> | undefined) ?? {};
          return Object.entries(specs).map(([k, spec]) => {
            const val = curParams[k] ?? spec.value ?? 1;
            return (
              <div key={k} className="avfx-field-row">
                <span>
                  {spec.label || k} ({val})
                </span>
                <input
                  type="range"
                  min={spec.min ?? 0}
                  max={spec.max ?? 2}
                  step={spec.step ?? 0.05}
                  value={val}
                  onPointerDown={() => beginSliderPointerSession(`${selectedNode.id}:${k}`)}
                  onBlur={() => {
                    sliderUndoRef.current.pointerActive = false;
                    sliderUndoRef.current.captured = false;
                    sliderUndoRef.current.lastKeyTime = 0;
                  }}
                  onChange={(e) => {
                    const nv = parseFloat(e.target.value);
                    captureSliderUndoIfNeeded(`${selectedNode.id}:${k}`);
                    mutateDoc(
                      (prev) => ({
                        ...prev,
                        graph: {
                          ...prev.graph,
                          nodes: prev.graph.nodes.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, data: { ...n.data, params: { ...(n.data?.params as object), [k]: nv } } }
                              : n,
                          ),
                        },
                      }),
                      false,
                    );
                  }}
                />
              </div>
            );
          });
        })()}
    </section>
  );
}
