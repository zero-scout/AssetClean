import { ModalPortal } from "../ui/primitives/ModalPortal";
import { useDialogFocus } from "../ui/primitives/focus";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { downloadBlob } from "../tools/download";
import { Icon } from "../ui/Icon";
import {
  ArcCurve,
  CURVE_COLORS,
  clamp,
  correctFreehandStroke,
  fitCurveToBezier,
  lerp,
  renderClipFrame,
  sampleCatmullRom,
  sampleEllipsePoints,
  smoothExistingCurve,
  stabilizePoint,
  summarizeCurveGeometry,
} from "./sdk";

export type SketchCorrectLevel = "off" | "light" | "standard" | "strong";
export type SketchWorkMode = "ai" | "brush";
export type SketchTool = "freehand" | "pen" | "ellipse" | "select";
export type SketchPreviewLayer = "blueprint" | "overlay" | "ai";

export interface SketchCurve {
  id: string;
  index: number;
  color: string;
  mode: "freehand" | "bezier" | "ellipse";
  fittedKind?: string;
  points?: Array<[number, number]>;
  rawPoints?: Array<[number, number]>;
  cx?: number;
  cy?: number;
  rx?: number;
  ry?: number;
  rotation?: number;
  frameStart: number;
  frameEnd: number;
  peakFrame: number;
  widthPeak?: number;
  brushId?: string;
  note?: string;
}

export interface CustomShapePreset {
  id: string;
  name: string;
  fps: number;
  frameCount: number;
  globalPrompt?: string;
  curves: SketchCurve[];
}

export interface SketchBlueprintContext {
  name: string;
  globalPrompt: string;
  fps: number;
  frameCount: number;
  curves: ReturnType<typeof summarizeCurveGeometry>[];
  rawSketch: {
    name: string;
    globalPrompt: string;
    fps: number;
    frameCount: number;
    curves: SketchCurve[];
  };
}

export interface SketchStudioModalProps {
  open: boolean;
  registry: ReturnType<typeof import("./sdk").createRegistry>;
  initialWorkMode?: SketchWorkMode;
  initialShape?: CustomShapePreset | null;
  boundNodeId?: string | null;
  linkedAsset?: { id: string; name: string; hasBackup?: boolean } | null;
  onClose: () => void;
  onSavePreset: (shape: CustomShapePreset, boundNodeId: string | null) => Promise<void> | void;
  onForgeBody: (input: {
    prompt: string;
    mode: "fast" | "deep";
    customAudio: boolean;
    editAssetId?: string;
    sketchContext: SketchBlueprintContext;
  }) => Promise<{ id: string; name: string; hasBackup?: boolean } | void>;
  onRevertBody?: (assetId: string) => Promise<{ hasBackup?: boolean } | void>;
  onAuditionBody?: (bodyId: string, frameCount: number, fps: number) => void;
  onToast?: (msg: string) => void;
}

const CORRECT_LABELS: Record<SketchCorrectLevel, string> = {
  off: "关闭",
  light: "轻度",
  standard: "标准",
  strong: "强力",
};

const FITTED_LABELS: Record<string, string> = {
  line: "直线拉直",
  bezier: "贝塞尔",
  smooth: "平滑轨迹",
  ellipse: "范围轮廓",
  raw: "原始笔迹",
};

/** 构造供 AI Body Forge 与 JSON 导出的结构化蓝图上下文。 */
export function buildSketchBlueprintContext(input: {
  name: string;
  globalPrompt: string;
  fps: number;
  frameCount: number;
  curves: SketchCurve[];
}): SketchBlueprintContext {
  const cleanName = input.name.trim() || "自定义特效主体";
  const cleanPrompt = input.globalPrompt.trim();
  const renumbered = input.curves.map((c, idx) => ({
    ...c,
    index: idx + 1,
    color: c.color || CURVE_COLORS[idx % CURVE_COLORS.length]!,
  }));
  const summarized = renumbered.map((c) => summarizeCurveGeometry(c, input.frameCount, input.fps));
  return {
    name: cleanName,
    globalPrompt: cleanPrompt,
    fps: input.fps,
    frameCount: input.frameCount,
    curves: summarized,
    rawSketch: {
      name: cleanName,
      globalPrompt: cleanPrompt,
      fps: input.fps,
      frameCount: input.frameCount,
      curves: JSON.parse(JSON.stringify(renumbered)) as SketchCurve[],
    },
  };
}

/** 序列化多曲线蓝图为稳定 JSON 字符串。 */
export function serializeSketchBlueprint(ctx: SketchBlueprintContext): string {
  return JSON.stringify(
    {
      format: "vfx-sketch-blueprint/1",
      ...ctx,
    },
    null,
    2,
  );
}

/** 反序列化并校验多曲线蓝图 JSON。 */
export function deserializeSketchBlueprint(raw: string): SketchBlueprintContext {
  const parsed = JSON.parse(raw) as Partial<SketchBlueprintContext>;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("无效的多曲线蓝图 JSON");
  }
  const src = parsed.rawSketch ?? parsed;
  const curves = Array.isArray(src.curves) ? src.curves : [];
  return buildSketchBlueprintContext({
    name: typeof src.name === "string" ? src.name : "自定义形态",
    globalPrompt: typeof src.globalPrompt === "string" ? src.globalPrompt : "",
    fps: typeof src.fps === "number" && src.fps > 0 ? src.fps : 24,
    frameCount: typeof src.frameCount === "number" && src.frameCount >= 4 ? src.frameCount : 24,
    curves: curves as SketchCurve[],
  });
}

type DraftShape =
  | { mode: "freehand"; rawPoints: Array<[number, number]>; points: Array<[number, number]>; smoothPt: [number, number] }
  | { mode: "pen"; p0: [number, number]; p1: [number, number] }
  | { mode: "ellipse"; cx: number; cy: number; rx: number; ry: number };

type DragState =
  | { kind: "handle"; curveId: string; idx: number; orig: Array<[number, number]> }
  | { kind: "ellipse_center" | "ellipse_rx" | "ellipse_ry" | "ellipse_rot"; curveId: string }
  | { kind: "tl_move" | "tl_left" | "tl_right"; curveId: string; origStart: number; origEnd: number; startX: number; laneW: number };

let curveIdSeq = 1;

export function SketchStudioModal({
  open,
  registry,
  initialWorkMode = "ai",
  initialShape,
  boundNodeId = null,
  linkedAsset: initialLinkedAsset = null,
  onClose,
  onSavePreset,
  onForgeBody,
  onRevertBody,
  onAuditionBody,
  onToast,
}: SketchStudioModalProps) {
  const [workMode, setWorkMode] = useState<SketchWorkMode>(initialWorkMode);
  const [tool, setTool] = useState<SketchTool>("freehand");
  const [autoCorrect, setAutoCorrect] = useState<SketchCorrectLevel>("standard");
  const [aiMode, setAiMode] = useState<"fast" | "deep">("fast");
  const [customAudio, setCustomAudio] = useState(false);
  const [previewLayer, setPreviewLayer] = useState<SketchPreviewLayer>("overlay");

  const [shapeName, setShapeName] = useState("自定义形态");
  const [globalPrompt, setGlobalPrompt] = useState("");
  const [editPrompt, setEditPrompt] = useState("");
  const [fps] = useState(24);
  const [frameCount, setFrameCount] = useState(24);
  const [curFrame, setCurFrame] = useState(6);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  const [curves, setCurves] = useState<SketchCurve[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [linkedAsset, setLinkedAsset] = useState<{ id: string; name: string; hasBackup?: boolean } | null>(null);
  const [draft, setDraft] = useState<DraftShape | null>(null);

  const [undoStack, setUndoStack] = useState<Array<{ curves: SketchCurve[]; selectedId: string | null }>>([]);
  const [redoStack, setRedoStack] = useState<Array<{ curves: SketchCurve[]; selectedId: string | null }>>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageFrameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const draftRef = useRef<DraftShape | null>(null);
  draftRef.current = draft;
  const curvesRef = useRef(curves);
  curvesRef.current = curves;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  useEffect(() => {
    if (!open) return;
    const hasLinked = Boolean(initialLinkedAsset?.id);
    setWorkMode(initialWorkMode || (hasLinked ? "ai" : initialShape ? "brush" : "ai"));
    setLinkedAsset(initialLinkedAsset ? { ...initialLinkedAsset } : null);
    setShapeName(initialShape?.name || initialLinkedAsset?.name || "自定义形态");
    setGlobalPrompt(initialShape?.globalPrompt || "");
    setEditPrompt("");
    setFrameCount(initialShape?.frameCount || 24);
    const nextCurves = Array.isArray(initialShape?.curves)
      ? (JSON.parse(JSON.stringify(initialShape.curves)) as SketchCurve[])
      : [];
    setCurves(nextCurves);
    setSelectedId(nextCurves[0]?.id || null);
    setCurFrame(nextCurves[0]?.peakFrame ?? Math.min(6, (initialShape?.frameCount || 24) - 1));
    setUndoStack([]);
    setRedoStack([]);
    setPlaying(false);
    setTool("freehand");
    setPreviewLayer(hasLinked ? "overlay" : "blueprint");
    setStatus(null);
    setBusy(false);
  }, [open, initialWorkMode, initialShape, initialLinkedAsset]);

  const pushHistory = useCallback(() => {
    setUndoStack((prev) => [
      ...prev.slice(-49),
      { curves: JSON.parse(JSON.stringify(curvesRef.current)) as SketchCurve[], selectedId: selectedIdRef.current },
    ]);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    if (busy) return;
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const snap = prev[prev.length - 1]!;
      setRedoStack((r) => [
        ...r,
        { curves: JSON.parse(JSON.stringify(curvesRef.current)) as SketchCurve[], selectedId: selectedIdRef.current },
      ]);
      setCurves(snap.curves);
      setSelectedId(snap.selectedId);
      return prev.slice(0, -1);
    });
  }, [busy]);

  const handleRedo = useCallback(() => {
    if (busy) return;
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const snap = prev[prev.length - 1]!;
      setUndoStack((u) => [
        ...u,
        { curves: JSON.parse(JSON.stringify(curvesRef.current)) as SketchCurve[], selectedId: selectedIdRef.current },
      ]);
      setCurves(snap.curves);
      setSelectedId(snap.selectedId);
      return prev.slice(0, -1);
    });
  }, [busy]);

  useEffect(() => {
    if (!open || !playing) return;
    const timer = window.setInterval(() => {
      setCurFrame((f) => (f + 1) % Math.max(1, frameCount));
    }, Math.round(1000 / fps));
    return () => window.clearInterval(timer);
  }, [open, playing, frameCount, fps]);

  // Render 128x128 pixel canvas (Preset Brush preview OR AI body preview)
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, 128, 128);

    let layer: Record<string, unknown> | null = null;
    if (workMode === "brush") {
      if (!curves.length) return;
      layer = {
        id: "sk_layer",
        kind: "custom_shape",
        hidden: false,
        seed: 501,
        paletteId: "mono",
        curves,
        traits: [],
      };
    } else if (workMode === "ai" && linkedAsset?.id && previewLayer !== "blueprint") {
      if (!registry.get("body", linkedAsset.id)) return;
      layer = {
        id: "sk_ai_body",
        kind: "body",
        bodyId: linkedAsset.id,
        hidden: false,
        seed: 501,
        paletteId: "mono",
        traits: [],
      };
    } else {
      return;
    }

    try {
      const proj = {
        id: "sk_preview",
        name: shapeName,
        stage: { width: 128, height: 128 },
        clip: { frameCount, fps },
        layers: [layer],
      };
      const { front, back } = renderClipFrame(proj as never, registry, curFrame);
      const out = new Uint8ClampedArray(128 * 128 * 4);
      out.set(back);
      for (let i = 0; i < out.length; i += 4) {
        const sa = (front[i + 3] ?? 0) / 255;
        if (sa <= 0) continue;
        const da = (out[i + 3] ?? 0) / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) continue;
        out[i] = ((front[i] ?? 0) * sa + (out[i] ?? 0) * da * (1 - sa)) / oa;
        out[i + 1] = ((front[i + 1] ?? 0) * sa + (out[i + 1] ?? 0) * da * (1 - sa)) / oa;
        out[i + 2] = ((front[i + 2] ?? 0) * sa + (out[i + 2] ?? 0) * da * (1 - sa)) / oa;
        out[i + 3] = oa * 255;
      }
      ctx.putImageData(new ImageData(out, 128, 128), 0, 0);
    } catch {
      // ignore single frame preview error
    }
  }, [open, workMode, curves, linkedAsset, previewLayer, registry, shapeName, frameCount, fps, curFrame]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (!dialogRef.current?.contains(e.target as Node)) return;
      if (busy) return;
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if (mod && key === "y") {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedIdRef.current) {
        e.preventDefault();
        pushHistory();
        const delId = selectedIdRef.current;
        const next = curvesRef.current
          .filter((c) => c.id !== delId)
          .map((c, idx) => ({ ...c, index: idx + 1 }));
        setCurves(next);
        setSelectedId(next[0]?.id ?? null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, busy, onClose, handleUndo, handleRedo, pushHistory]);

  const clientToStage = (cx: number, cy: number): [number, number] => {
    const r = stageFrameRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return [64, 64];
    return [
      clamp(((cx - r.left) / r.width) * 128, 2, 126),
      clamp(((cy - r.top) / r.height) * 128, 2, 126),
    ];
  };

  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (drag.kind === "tl_move" || drag.kind === "tl_left" || drag.kind === "tl_right") {
          const df = Math.round(((e.clientX - drag.startX) / Math.max(1, drag.laneW)) * frameCount);
          setCurves((prev) =>
            prev.map((c) => {
              if (c.id !== drag.curveId) return c;
              let fs = drag.origStart;
              let fe = drag.origEnd;
              if (drag.kind === "tl_move") {
                const len = drag.origEnd - drag.origStart;
                fs = clamp(drag.origStart + df, 0, frameCount - 1 - len);
                fe = fs + len;
              } else if (drag.kind === "tl_left") {
                fs = clamp(drag.origStart + df, 0, drag.origEnd - 1);
              } else {
                fe = clamp(drag.origEnd + df, drag.origStart + 1, frameCount - 1);
              }
              return { ...c, frameStart: fs, frameEnd: fe, peakFrame: Math.round((fs + fe) * 0.5) };
            }),
          );
          return;
        }

        const [sx, sy] = clientToStage(e.clientX, e.clientY);
        if (drag.kind.startsWith("ellipse_")) {
          setCurves((prev) =>
            prev.map((c) => {
              if (c.id !== drag.curveId || c.mode !== "ellipse") return c;
              const cx = c.cx ?? 64;
              const cy = c.cy ?? 64;
              const dx = sx - cx;
              const dy = sy - cy;
              const rot = Number(c.rotation || 0);
              const cosR = Math.cos(rot);
              const sinR = Math.sin(rot);
              if (drag.kind === "ellipse_center") {
                return { ...c, cx: Number(sx.toFixed(1)), cy: Number(sy.toFixed(1)) };
              }
              if (drag.kind === "ellipse_rx") {
                const localX = Number(clamp(Math.abs(dx * cosR + dy * sinR), 3, 62).toFixed(1));
                return { ...c, rx: localX, ...(e.shiftKey ? { ry: localX } : {}) };
              }
              if (drag.kind === "ellipse_ry") {
                const localY = Number(clamp(Math.abs(-dx * sinR + dy * cosR), 3, 62).toFixed(1));
                return { ...c, ry: localY, ...(e.shiftKey ? { rx: localY } : {}) };
              }
              let ang = Math.atan2(dy, dx) + Math.PI * 0.5;
              if (e.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
              while (ang > Math.PI) ang -= Math.PI * 2;
              while (ang < -Math.PI) ang += Math.PI * 2;
              return { ...c, rotation: Number(ang.toFixed(4)) };
            }),
          );
          return;
        }
        if (drag.kind === "handle") {
          setCurves((prev) =>
            prev.map((c) => {
              if (c.id !== drag.curveId || !c.points) return c;
              const nextPts = c.points.map((p) => [...p] as [number, number]);
              const origPt = drag.orig[drag.idx]!;
              const dx = sx - origPt[0];
              const dy = sy - origPt[1];
              nextPts[drag.idx] = [Number(sx.toFixed(1)), Number(sy.toFixed(1))];
              if (c.mode === "bezier") {
                if (drag.idx === 0 && drag.orig[1]) {
                  nextPts[1] = [Number((drag.orig[1][0] + dx).toFixed(1)), Number((drag.orig[1][1] + dy).toFixed(1))];
                }
                if (drag.idx === 3 && drag.orig[2]) {
                  nextPts[2] = [Number((drag.orig[2][0] + dx).toFixed(1)), Number((drag.orig[2][1] + dy).toFixed(1))];
                }
              }
              return { ...c, points: nextPts };
            }),
          );
          return;
        }
      }

      const d = draftRef.current;
      if (!d) return;
      const [sx, sy] = clientToStage(e.clientX, e.clientY);
      if (d.mode === "freehand") {
        const lastRaw = d.rawPoints[d.rawPoints.length - 1]!;
        if (Math.hypot(sx - lastRaw[0], sy - lastRaw[1]) >= 1.6) {
          const alpha = autoCorrect === "off" ? 1 : autoCorrect === "light" ? 0.56 : autoCorrect === "strong" ? 0.28 : 0.4;
          const nextSmooth = stabilizePoint(d.smoothPt, [sx, sy], alpha) as [number, number];
          setDraft({
            mode: "freehand",
            rawPoints: [...d.rawPoints, [sx, sy]],
            points: [...d.points, nextSmooth],
            smoothPt: nextSmooth,
          });
        }
      } else if (d.mode === "pen") {
        setDraft({ mode: "pen", p0: d.p0, p1: [sx, sy] });
      } else if (d.mode === "ellipse") {
        const dx = Math.abs(sx - d.cx);
        const dy = Math.abs(sy - d.cy);
        if (e.shiftKey) {
          const r = clamp(Math.hypot(dx, dy), 2, 62);
          setDraft({ mode: "ellipse", cx: d.cx, cy: d.cy, rx: r, ry: r });
        } else {
          setDraft({ mode: "ellipse", cx: d.cx, cy: d.cy, rx: clamp(dx, 2, 62), ry: clamp(dy, 2, 62) });
        }
      }
    };

    const onUp = () => {
      if (dragRef.current) {
        dragRef.current = null;
        return;
      }
      const d = draftRef.current;
      if (!d) return;
      setDraft(null);

      const list = curvesRef.current;
      const nextIndex = list.length + 1;
      const color = CURVE_COLORS[(nextIndex - 1) % CURVE_COLORS.length]!;
      const prevEnd = list.length > 0 ? list[list.length - 1]!.frameStart + 3 : 1;
      const fStart = clamp(prevEnd, 0, Math.max(0, frameCount - 8));
      const fEnd = clamp(fStart + 10, fStart + 2, frameCount - 1);
      const peakFrame = Math.round((fStart + fEnd) * 0.5);
      let created: SketchCurve | null = null;

      if (d.mode === "freehand" && d.rawPoints.length >= 2) {
        const corrected = correctFreehandStroke(d.rawPoints, { level: autoCorrect });
        if (corrected.points.length >= 2) {
          created = {
            id: `c_${Date.now().toString(36)}_${curveIdSeq++}`,
            index: nextIndex,
            color,
            mode: "freehand",
            fittedKind: corrected.fittedKind,
            points: corrected.points as Array<[number, number]>,
            rawPoints: corrected.rawPoints as Array<[number, number]>,
            frameStart: fStart,
            frameEnd: fEnd,
            peakFrame,
            widthPeak: 12,
            brushId: "crescent_blade",
            note: "",
          };
        }
      } else if (d.mode === "pen") {
        const dist = Math.hypot(d.p1[0] - d.p0[0], d.p1[1] - d.p0[1]);
        if (dist >= 8) {
          const mx = (d.p0[0] + d.p1[0]) / 2;
          const my = (d.p0[1] + d.p1[1]) / 2;
          const nx = -(d.p1[1] - d.p0[1]) / dist;
          const ny = (d.p1[0] - d.p0[0]) / dist;
          const bow = dist * 0.34;
          const roundP = (p: [number, number]): [number, number] => [Number(p[0].toFixed(1)), Number(p[1].toFixed(1))];
          created = {
            id: `c_${Date.now().toString(36)}_${curveIdSeq++}`,
            index: nextIndex,
            color,
            mode: "bezier",
            fittedKind: "bezier",
            points: [
              roundP(d.p0),
              roundP([lerp(d.p0[0], mx, 0.55) + nx * bow, lerp(d.p0[1], my, 0.55) + ny * bow]),
              roundP([lerp(d.p1[0], mx, 0.55) + nx * bow, lerp(d.p1[1], my, 0.55) + ny * bow]),
              roundP(d.p1),
            ],
            frameStart: fStart,
            frameEnd: fEnd,
            peakFrame,
            widthPeak: 13,
            brushId: "crescent_blade",
            note: "",
          };
        }
      } else if (d.mode === "ellipse" && Math.max(d.rx, d.ry) >= 4) {
        created = {
          id: `c_${Date.now().toString(36)}_${curveIdSeq++}`,
          index: nextIndex,
          color,
          mode: "ellipse",
          fittedKind: "ellipse",
          cx: Number(d.cx.toFixed(1)),
          cy: Number(d.cy.toFixed(1)),
          rx: Number(Math.max(3, d.rx).toFixed(1)),
          ry: Number(Math.max(3, d.ry).toFixed(1)),
          rotation: 0,
          frameStart: fStart,
          frameEnd: fEnd,
          peakFrame,
          widthPeak: 10,
          brushId: "crescent_blade",
          note: "",
        };
      }

      if (created) {
        pushHistory();
        setCurves((prev) => [...prev, created!]);
        setSelectedId(created.id);
        setCurFrame(created.peakFrame);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [open, frameCount, autoCorrect, pushHistory]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => { if (!busy) onClose(); }, open);
  if (!open) return null;

  const selected = curves.find((c) => c.id === selectedId) ?? null;
  const brushes = registry.list("texture");

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    const [sx, sy] = clientToStage(e.clientX, e.clientY);
    if (tool === "freehand") {
      setDraft({ mode: "freehand", rawPoints: [[sx, sy]], points: [[sx, sy]], smoothPt: [sx, sy] });
    } else if (tool === "pen") {
      setDraft({ mode: "pen", p0: [sx, sy], p1: [sx, sy] });
    } else if (tool === "ellipse") {
      setDraft({ mode: "ellipse", cx: sx, cy: sy, rx: 0, ry: 0 });
    }
  };

  const handleAiForge = async (opts: { regenerate?: boolean; surgical?: boolean }) => {
    if (busy) return;
    if (!curves.length && !opts.surgical) {
      setStatus({ text: "请先在左侧画板绘制至少一条曲线或椭圆范围", error: true });
      return;
    }
    const sketchContext = buildSketchBlueprintContext({ name: shapeName, globalPrompt, fps, frameCount, curves });
    const prompt = opts.surgical
      ? editPrompt.trim()
      : sketchContext.globalPrompt ||
        sketchContext.curves.map((c) => `曲线#${c.index}:${(c as { note?: string }).note || "能量轨迹"}`).join("；") ||
        sketchContext.name;
    if (!prompt) {
      setStatus({ text: "请输入修改意见或整体描述", error: true });
      return;
    }

    setBusy(true);
    setStatus({ text: `[${aiMode === "deep" ? "深度" : "快速"}] 正在通过云端锻造并在隔离沙箱验证 3 帧...` });
    try {
      const res = await onForgeBody({
        prompt,
        mode: aiMode,
        customAudio,
        ...((opts.surgical || opts.regenerate) && linkedAsset?.id ? { editAssetId: linkedAsset.id } : {}),
        sketchContext,
      });
      if (res?.id) {
        setLinkedAsset({ id: res.id, name: res.name, hasBackup: res.hasBackup });
        setPreviewLayer("overlay");
      }
      if (opts.surgical) setEditPrompt("");
      setStatus(null);
      if (customAudio && res?.id) onAuditionBody?.(res.id, frameCount, fps);
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "AI 锻造失败", error: true });
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async () => {
    if (busy || !linkedAsset?.id || !onRevertBody) return;
    setBusy(true);
    setStatus({ text: "正在 0 点数回退至上一版本..." });
    try {
      const res = await onRevertBody(linkedAsset.id);
      setLinkedAsset((prev) => (prev ? { ...prev, hasBackup: Boolean(res?.hasBackup) } : null));
      setStatus(null);
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "撤销失败", error: true });
    } finally {
      setBusy(false);
    }
  };

  const handleSavePreset = async () => {
    if (!curves.length) {
      onToast?.("请先在画板中绘制至少一条曲线");
      return;
    }
    setBusy(true);
    try {
      await onSavePreset(
        {
          id: initialShape?.id || `cshape_${Date.now().toString(36)}`,
          name: shapeName.trim() || "自定义形态",
          fps,
          frameCount,
          globalPrompt: globalPrompt.trim(),
          curves: JSON.parse(JSON.stringify(curves)) as SketchCurve[],
        },
        boundNodeId,
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleExportBlueprint = () => {
    if (!curves.length) {
      onToast?.("请先在画板中绘制曲线");
      return;
    }
    const ctx = buildSketchBlueprintContext({ name: shapeName, globalPrompt, fps, frameCount, curves });
    const json = serializeSketchBlueprint(ctx);
    downloadBlob(new Blob([json], { type: "application/json" }), `${ctx.name}_blueprint.json`);
    onToast?.("已导出多曲线结构化蓝图 JSON");
  };

  const hideBlueprint = workMode === "ai" && Boolean(linkedAsset?.id) && previewLayer === "ai" && !draft;

  return (
    <ModalPortal><div className="avfx-modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={dialogRef} tabIndex={-1} data-tour-pause="true" className="avfx-sk-dialog" role="dialog" aria-modal="true" aria-label="多曲线手绘特效画板">
        <div className="avfx-sk-head">
          <div className="avfx-sk-head-grp">
            <span className="avfx-sk-badge">多曲线画板</span>
            <input
              type="text"
              className="avfx-input"
              style={{ width: 132 }}
              value={shapeName}
              onChange={(e) => setShapeName(e.target.value)}
              placeholder="主体名称..."
            />
            <div className="avfx-seg">
              <button
                type="button"
                className={`avfx-seg-btn ${workMode === "ai" ? "active" : ""}`}
                disabled={busy}
                onClick={() => setWorkMode("ai")}
              >
                AI 主体锻造
              </button>
              <button
                type="button"
                className={`avfx-seg-btn ${workMode === "brush" ? "active" : ""}`}
                disabled={busy}
                onClick={() => setWorkMode("brush")}
              >
                预设笔触（免费离线）
              </button>
            </div>
          </div>

          <div className="avfx-sk-head-grp">
            <div className="avfx-seg">
              {([
                ["freehand", "自由手绘"],
                ["pen", "钢笔贝塞尔"],
                ["ellipse", "圆/椭圆"],
                ["select", "选择调整"],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`avfx-seg-btn ${tool === id ? "active" : ""}`}
                  onClick={() => setTool(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: "var(--text-sm)", color: "var(--text-3)" }}>
              <span>纠正</span>
              <select
                className="avfx-select"
                style={{ width: 68, height: 24, fontSize: "var(--text-sm)" }}
                value={autoCorrect}
                onChange={(e) => setAutoCorrect(e.target.value as SketchCorrectLevel)}
              >
                {(Object.keys(CORRECT_LABELS) as SketchCorrectLevel[]).map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {CORRECT_LABELS[lvl]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="avfx-sk-head-grp">
            <select
              className="avfx-select"
              style={{ width: 74, height: 24, fontSize: "var(--text-sm)" }}
              value={frameCount}
              onChange={(e) => {
                const nf = parseInt(e.target.value, 10) || 24;
                setFrameCount(nf);
                setCurFrame((f) => clamp(f, 0, nf - 1));
              }}
            >
              {[20, 24, 32, 40].map((n) => (
                <option key={n} value={n}>
                  {n} 帧
                </option>
              ))}
            </select>
            <button type="button" className="avfx-btn sm" disabled={undoStack.length === 0 || busy} onClick={handleUndo}>
              撤销
            </button>
            <button
              type="button"
              className="avfx-btn sm"
              disabled={!curves.length || busy}
              onClick={() => {
                pushHistory();
                setCurves([]);
                setSelectedId(null);
              }}
            >
              清空
            </button>
            <button type="button" className="avfx-btn sm" disabled={busy} onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="avfx-sk-main">
          {/* Left Stage */}
          <div className="avfx-sk-stage-col">
            <div style={{ width: "min(392px, 100%)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: "var(--text-sm)", color: "var(--text-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {workMode === "brush"
                  ? "预设笔触模式 · 实时渲染当前帧像素效果"
                  : linkedAsset?.id
                    ? `已关联 AI 主体 · ${linkedAsset.name}`
                    : "矢量蓝图模式 · 绘制轨迹并写入意图备注"}
              </span>
              {workMode === "ai" && linkedAsset?.id && (
                <div className="avfx-seg">
                  {([
                    ["blueprint", "仅蓝图"],
                    ["overlay", "叠加对照"],
                    ["ai", "AI 成品"],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`avfx-seg-btn ${previewLayer === id ? "active" : ""}`}
                      onClick={() => setPreviewLayer(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div ref={stageFrameRef} className="avfx-sk-stage-frame" onPointerDown={handleStagePointerDown}>
              <canvas ref={canvasRef} width={128} height={128} />
              <svg viewBox="0 0 128 128">
                {!hideBlueprint &&
                  curves.map((c) => {
                    const isSel = c.id === selectedId;
                    const isActiveFrame = curFrame >= c.frameStart && curFrame <= c.frameEnd;

                    if (c.mode === "ellipse") {
                      const cx = c.cx ?? 64;
                      const cy = c.cy ?? 64;
                      const rx = c.rx ?? 24;
                      const ry = c.ry ?? 14;
                      const rot = Number(c.rotation || 0);
                      const cosR = Math.cos(rot);
                      const sinR = Math.sin(rot);
                      const pts = sampleEllipsePoints(cx, cy, rx, ry, rot, 56);
                      const d = `${pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ")} Z`;
                      const toWorld = (lx: number, ly: number): [number, number] => [cx + lx * cosR - ly * sinR, cy + lx * sinR + ly * cosR];
                      const [ex, ey] = toWorld(rx, 0);
                      const [sx, sy] = toWorld(0, ry);
                      const [tx, ty] = toWorld(0, -ry);
                      const [rxH, ryH] = toWorld(0, -ry - 9);
                      return (
                        <g key={c.id}>
                          <path
                            d={d}
                            fill={c.color}
                            fillOpacity={isSel ? 0.1 : isActiveFrame ? 0.07 : 0.03}
                            stroke={c.color}
                            strokeWidth={isSel ? 1.25 : isActiveFrame ? 1 : 0.7}
                            strokeDasharray={isSel ? "3.2 1.6" : "2.4 1.8"}
                            opacity={isSel ? 0.98 : isActiveFrame ? 0.85 : 0.45}
                            style={{ cursor: tool === "select" ? "pointer" : undefined }}
                            onPointerDown={(e) => {
                              if (tool === "select") {
                                e.stopPropagation();
                                setSelectedId(c.id);
                              }
                            }}
                          />
                          <circle
                            cx={cx}
                            cy={cy}
                            r={3.4}
                            fill={c.color}
                            stroke="var(--sketch-ink)"
                            strokeWidth={0.6}
                            style={{ cursor: isSel ? "move" : undefined }}
                            onPointerDown={(e) => {
                              if (!isSel) return;
                              e.stopPropagation();
                              pushHistory();
                              dragRef.current = { kind: "ellipse_center", curveId: c.id };
                            }}
                          />
                          <text x={cx} y={cy + 1.2} textAnchor="middle" fill="var(--sketch-ink)" fontSize={3.4} fontWeight={700} fontFamily="monospace" style={{ pointerEvents: "none" }}>
                            {c.index}
                          </text>
                          {isSel && (
                            <>
                              <line x1={cx} y1={cy} x2={ex} y2={ey} stroke="var(--palette-white)" strokeOpacity={0.22} strokeWidth={0.45} />
                              <line x1={cx} y1={cy} x2={sx} y2={sy} stroke="var(--palette-white)" strokeOpacity={0.22} strokeWidth={0.45} />
                              <line x1={tx} y1={ty} x2={rxH} y2={ryH} stroke="var(--palette-white)" strokeOpacity={0.45} strokeWidth={0.5} strokeDasharray="1.2 1.2" />
                              <rect
                                x={ex - 1.7}
                                y={ey - 1.7}
                                width={3.4}
                                height={3.4}
                                rx={0.6}
                                fill="var(--sketch-ink)"
                                stroke="var(--sketch-edge)"
                                strokeWidth={0.6}
                                style={{ cursor: "ew-resize" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  pushHistory();
                                  dragRef.current = { kind: "ellipse_rx", curveId: c.id };
                                }}
                              />
                              <rect
                                x={sx - 1.7}
                                y={sy - 1.7}
                                width={3.4}
                                height={3.4}
                                rx={0.6}
                                fill="var(--sketch-ink)"
                                stroke="var(--sketch-edge)"
                                strokeWidth={0.6}
                                style={{ cursor: "ns-resize" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  pushHistory();
                                  dragRef.current = { kind: "ellipse_ry", curveId: c.id };
                                }}
                              />
                              <circle
                                cx={rxH}
                                cy={ryH}
                                r={2.1}
                                fill={c.color}
                                stroke="var(--palette-white)"
                                strokeWidth={0.65}
                                style={{ cursor: "grab" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  pushHistory();
                                  dragRef.current = { kind: "ellipse_rot", curveId: c.id };
                                }}
                              />
                            </>
                          )}
                        </g>
                      );
                    }

                    let samplePts = c.points || [];
                    if (c.mode === "bezier" && samplePts.length === 4) {
                      const arc = new ArcCurve(samplePts);
                      samplePts = Array.from({ length: 37 }, (_, i) => {
                        const p = arc.at(i / 36);
                        return [p.x, p.y] as [number, number];
                      });
                    } else if (c.mode === "freehand" && samplePts.length >= 3) {
                      samplePts = sampleCatmullRom(samplePts, 6) as Array<[number, number]>;
                    }
                    if (samplePts.length < 2) return null;
                    const d = samplePts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
                    const sp = samplePts[0]!;
                    const span = Math.max(1, c.frameEnd - c.frameStart);
                    const prog = clamp((curFrame - c.frameStart) / span, 0, 1);
                    const pp = samplePts[Math.min(samplePts.length - 1, Math.round(prog * (samplePts.length - 1)))]!;
                    return (
                      <g key={c.id}>
                        <path
                          d={d}
                          fill="none"
                          stroke={c.color}
                          strokeWidth={isSel ? 1.25 : isActiveFrame ? 1 : 0.7}
                          opacity={isSel ? 0.98 : isActiveFrame ? 0.85 : 0.45}
                          style={{ cursor: tool === "select" ? "pointer" : undefined }}
                          onPointerDown={(e) => {
                            if (tool === "select") {
                              e.stopPropagation();
                              setSelectedId(c.id);
                            }
                          }}
                        />
                        {workMode === "ai" && isActiveFrame && (
                          <circle cx={pp[0]} cy={pp[1]} r={2.3} fill="var(--palette-white)" stroke={c.color} strokeWidth={0.9} opacity={0.95} />
                        )}
                        <circle cx={sp[0]} cy={sp[1]} r={3.4} fill={c.color} stroke="var(--sketch-ink)" strokeWidth={0.6} />
                        <text x={sp[0]} y={sp[1] + 1.2} textAnchor="middle" fill="var(--sketch-ink)" fontSize={3.4} fontWeight={700} fontFamily="monospace">
                          {c.index}
                        </text>
                        {isSel && c.mode === "bezier" && c.points?.length === 4 && (
                          <>
                            <line x1={c.points[0]![0]} y1={c.points[0]![1]} x2={c.points[1]![0]} y2={c.points[1]![1]} stroke="var(--palette-white)" strokeOpacity={0.32} strokeWidth={0.45} />
                            <line x1={c.points[3]![0]} y1={c.points[3]![1]} x2={c.points[2]![0]} y2={c.points[2]![1]} stroke="var(--palette-white)" strokeOpacity={0.32} strokeWidth={0.45} />
                            {c.points.map((p, idx) => (
                              <circle
                                key={idx}
                                cx={p[0]}
                                cy={p[1]}
                                r={idx === 0 || idx === 3 ? 2.2 : 1.5}
                                fill={idx === 0 || idx === 3 ? c.color : "var(--sketch-ink)"}
                                stroke="var(--sketch-edge)"
                                strokeWidth={0.55}
                                style={{ cursor: "grab" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  pushHistory();
                                  dragRef.current = { kind: "handle", curveId: c.id, idx, orig: c.points!.map((pt) => [...pt]) };
                                }}
                              />
                            ))}
                          </>
                        )}
                        {isSel && c.mode === "freehand" && tool === "select" && c.points && c.points.length >= 2 && (
                          <>
                            {c.points.map((p, idx) => (
                              <circle
                                key={idx}
                                cx={p[0]}
                                cy={p[1]}
                                r={idx === 0 || idx === c.points!.length - 1 ? 2 : 1.45}
                                fill={idx === 0 || idx === c.points!.length - 1 ? c.color : "var(--sketch-ink)"}
                                stroke="var(--sketch-edge)"
                                strokeWidth={0.5}
                                style={{ cursor: "grab" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  pushHistory();
                                  dragRef.current = { kind: "handle", curveId: c.id, idx, orig: c.points!.map((pt) => [...pt]) };
                                }}
                              />
                            ))}
                          </>
                        )}
                      </g>
                    );
                  })}

                {draft && draft.mode === "freehand" && draft.points.length >= 2 && (
                  <path
                    d={draft.points.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke={CURVE_COLORS[curves.length % CURVE_COLORS.length]}
                    strokeWidth={1.15}
                    strokeDasharray="2 1"
                  />
                )}
                {draft && draft.mode === "pen" && (
                  <line
                    x1={draft.p0[0]}
                    y1={draft.p0[1]}
                    x2={draft.p1[0]}
                    y2={draft.p1[1]}
                    stroke={CURVE_COLORS[curves.length % CURVE_COLORS.length]}
                    strokeWidth={0.9}
                    strokeDasharray="2 1.5"
                  />
                )}
                {draft && draft.mode === "ellipse" && (
                  <>
                    {Math.max(draft.rx, draft.ry) >= 2 && (
                      <path
                        d={`${sampleEllipsePoints(draft.cx, draft.cy, Math.max(2, draft.rx), Math.max(2, draft.ry), 0, 48).map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ")} Z`}
                        fill={CURVE_COLORS[curves.length % CURVE_COLORS.length]}
                        fillOpacity={0.08}
                        stroke={CURVE_COLORS[curves.length % CURVE_COLORS.length]}
                        strokeWidth={1}
                        strokeDasharray="2.4 1.6"
                      />
                    )}
                    <line x1={draft.cx - 3} y1={draft.cy} x2={draft.cx + 3} y2={draft.cy} stroke={CURVE_COLORS[curves.length % CURVE_COLORS.length]} strokeWidth={0.7} />
                    <line x1={draft.cx} y1={draft.cy - 3} x2={draft.cx} y2={draft.cy + 3} stroke={CURVE_COLORS[curves.length % CURVE_COLORS.length]} strokeWidth={0.7} />
                  </>
                )}
              </svg>
            </div>

            <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)" }}>
              {tool === "freehand"
                ? `自由手绘（纠正：${CORRECT_LABELS[autoCorrect]}）：按住画轨迹，松手自动稳笔拟合`
                : tool === "pen"
                  ? "钢笔贝塞尔：从起点拖向终点生成 4 点贝塞尔，可拖动控制手柄"
                  : tool === "ellipse"
                    ? "圆/椭圆：从圆心拖出范围（Shift 锁正圆），选中可旋转"
                    : "选择调整：点击曲线或范围，拖动控制点与旋转手柄"}
            </div>
          </div>

          {/* Right Inspector */}
          <div className="avfx-sk-inspector">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-3)" }}>
              <span>曲线列表 ({curves.length})</span>
              <span className="avfx-tag">{workMode === "ai" ? "AI 主体" : "预设笔触"}</span>
            </div>

            <div className="avfx-sk-curve-list">
              {curves.map((c) => {
                const lbl = c.mode === "ellipse" ? "范围" : c.mode === "bezier" ? "贝塞尔" : "轨迹";
                const sub =
                  workMode === "ai" && c.note?.trim()
                    ? c.note.trim()
                    : `${lbl} · ${c.frameStart}-${c.frameEnd}帧`;
                return (
                  <div
                    key={c.id}
                    className={`avfx-sk-curve-row ${c.id === selectedId ? "active" : ""}`}
                    onClick={() => setSelectedId(c.id)}
                  >
                    <span className="avfx-sk-cnum" style={{ background: c.color }}>
                      #{c.index}
                    </span>
                    <span style={{ flex: 1, fontSize: "var(--text-sm)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {sub}
                    </span>
                    <button
                      type="button"
                      className="avfx-nbtn del"
                      onClick={(e) => {
                        e.stopPropagation();
                        pushHistory();
                        const next = curves.filter((x) => x.id !== c.id).map((x, idx) => ({ ...x, index: idx + 1 }));
                        setCurves(next);
                        if (selectedId === c.id) setSelectedId(next[0]?.id ?? null);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>

            {selected ? (
              <div style={{ borderTop: "1px solid var(--avfx-border)", paddingTop: 9, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", fontWeight: 600 }}>
                  <span className="avfx-sk-cnum" style={{ background: selected.color }}>
                    #{selected.index}
                  </span>
                  <span>{selected.mode === "ellipse" ? "范围属性" : "轨迹属性"}</span>
                </div>

                {selected.mode === "ellipse" ? (
                  <>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="avfx-tag">椭圆/圆形</span>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          className="avfx-btn xs"
                          onClick={() => {
                            pushHistory();
                            const r = Number((((selected.rx ?? 24) + (selected.ry ?? 14)) * 0.5).toFixed(1));
                            setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, rx: r, ry: r } : c)));
                          }}
                        >
                          锁定正圆
                        </button>
                        <button
                          type="button"
                          className="avfx-btn xs"
                          onClick={() => {
                            pushHistory();
                            setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, rotation: 0 } : c)));
                          }}
                        >
                          角度归零
                        </button>
                      </div>
                    </div>
                    <div className="avfx-field-row">
                      <span>旋转角度 ({Math.round(((selected.rotation || 0) * 180) / Math.PI)}°)</span>
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={1}
                        value={Math.round(((selected.rotation || 0) * 180) / Math.PI)}
                        onChange={(e) => {
                          const rad = Number(((parseInt(e.target.value, 10) * Math.PI) / 180).toFixed(4));
                          setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, rotation: rad } : c)));
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <span className="avfx-tag">{FITTED_LABELS[selected.fittedKind || ""] || "平滑轨迹"}</span>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="avfx-btn xs"
                        onClick={() => {
                          pushHistory();
                          const updated = smoothExistingCurve(selected);
                          setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, points: updated.points as Array<[number, number]> } : c)));
                        }}
                      >
                        再顺滑
                      </button>
                      {selected.mode !== "bezier" && (
                        <button
                          type="button"
                          className="avfx-btn xs"
                          onClick={() => {
                            pushHistory();
                            const updated = fitCurveToBezier(selected);
                            setCurves((prev) =>
                              prev.map((c) =>
                                c.id === selected.id
                                  ? { ...c, mode: "bezier", fittedKind: "bezier", points: updated.points as Array<[number, number]> }
                                  : c,
                              ),
                            );
                          }}
                        >
                          转贝塞尔
                        </button>
                      )}
                      {selected.rawPoints && selected.rawPoints.length >= 2 && (
                        <button
                          type="button"
                          className="avfx-btn xs"
                          onClick={() => {
                            pushHistory();
                            setCurves((prev) =>
                              prev.map((c) =>
                                c.id === selected.id
                                  ? { ...c, mode: "freehand", fittedKind: "raw", points: JSON.parse(JSON.stringify(c.rawPoints)) as Array<[number, number]> }
                                  : c,
                              ),
                            );
                          }}
                        >
                          还原原笔迹
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {workMode === "brush" ? (
                  <>
                    <div className="avfx-field-row">
                      <span>预设笔触</span>
                      <select
                        className="avfx-select"
                        value={selected.brushId || "crescent_blade"}
                        onChange={(e) => {
                          const v = e.target.value;
                          setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, brushId: v } : c)));
                        }}
                      >
                        {brushes.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="avfx-field-row">
                      <span>峰宽 ({selected.widthPeak ?? 12}px)</span>
                      <input
                        type="range"
                        min={3}
                        max={28}
                        step={1}
                        value={selected.widthPeak ?? 12}
                        onChange={(e) => {
                          const w = parseInt(e.target.value, 10) || 12;
                          setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, widthPeak: w } : c)));
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <textarea
                    className="avfx-textarea"
                    rows={3}
                    value={selected.note || ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCurves((prev) => prev.map((c) => (c.id === selected.id ? { ...c, note: val } : c)));
                    }}
                    placeholder={`描述 #${selected.index} 的视觉与动态意图，例如：飞剑沿此方向汇聚 / 地面金色法阵展开...`}
                  />
                )}
              </div>
            ) : (
              <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)", padding: "8px 2px" }}>
                在左侧画板绘制曲线或椭圆范围，或点击上方列表选择曲线进行配置。
              </div>
            )}

            {workMode === "ai" && (
              <div style={{ marginTop: "auto", borderTop: "1px solid var(--avfx-border)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span className="avfx-tag">{customAudio ? "body-design + audio" : "body-design"}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <div className="avfx-seg">
                      <button type="button" className={`avfx-seg-btn ${aiMode === "fast" ? "active" : ""}`} disabled={busy} onClick={() => setAiMode("fast")}>
                        快速
                      </button>
                      <button type="button" className={`avfx-seg-btn ${aiMode === "deep" ? "active" : ""}`} disabled={busy} onClick={() => setAiMode("deep")}>
                        深度
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`avfx-btn sm ${customAudio ? "active" : ""}`}
                      disabled={busy}
                      onClick={() => setCustomAudio((v) => !v)}
                    >
                      定制音效
                    </button>
                  </div>
                </div>

                <input
                  type="text"
                  className="avfx-input"
                  value={globalPrompt}
                  onChange={(e) => setGlobalPrompt(e.target.value)}
                  placeholder="整体主体描述（可选），如：万剑归宗剑阵爆发..."
                />

                {linkedAsset?.id ? (
                  <>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "var(--text-sm)", color: "var(--ok)" }}>
                      <span>已关联：{linkedAsset.name}</span>
                      {linkedAsset.hasBackup && onRevertBody && (
                        <button type="button" className="avfx-btn xs" disabled={busy} onClick={() => void handleRevert()}>
                          1键撤销
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      className="avfx-input"
                      value={editPrompt}
                      onChange={(e) => setEditPrompt(e.target.value)}
                      placeholder="输入 @section 局部修改意见（如：飞剑更密集）..."
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleAiForge({ surgical: true });
                        }
                      }}
                    />
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="avfx-btn sm primary"
                        style={{ flex: 1 }}
                        disabled={busy}
                        onClick={() => void handleAiForge({ surgical: true })}
                      >
                        应用修改
                      </button>
                      <button
                        type="button"
                        className="avfx-btn sm"
                        disabled={busy}
                        onClick={() => void handleAiForge({ regenerate: true })}
                      >
                        按曲线重生成
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    className="avfx-btn sm primary"
                    disabled={busy}
                    onClick={() => void handleAiForge({})}
                  >
                    {busy ? "AI 锻造中…" : "AI 生成特效主体"}
                  </button>
                )}

                {status && (
                  <div className={`avfx-gp-status ${status.error ? "error" : ""}`} role="status">
                    <span>{status.text}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Multi-Track Timeline */}
        <div className="avfx-sk-timeline">
          <div className="avfx-sk-tl-bar">
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button type="button" className="avfx-btn sm" onClick={() => setPlaying((p) => !p)}>
                {playing ? "暂停" : "播放"}
              </button>
              <button
                type="button"
                className="avfx-btn sm"
                onClick={() => {
                  setPlaying(false);
                  setCurFrame((f) => (f - 1 + frameCount) % frameCount);
                }}
              >
                上一帧
              </button>
              <button
                type="button"
                className="avfx-btn sm"
                onClick={() => {
                  setPlaying(false);
                  setCurFrame((f) => (f + 1) % frameCount);
                }}
              >
                下一帧
              </button>
              {workMode === "ai" && linkedAsset?.id && onAuditionBody && (
                <button type="button" className="avfx-btn sm" onClick={() => onAuditionBody(linkedAsset.id, frameCount, fps)}>
                  试听音效
                </button>
              )}
              <span style={{ fontFamily: "monospace", fontSize: "var(--text-sm)", color: "var(--text-3)" }}>
                帧 {String(curFrame + 1).padStart(2, "0")} / {String(frameCount).padStart(2, "0")}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {workMode === "ai" ? (
                <button type="button" className="avfx-btn sm" onClick={handleExportBlueprint}>
                  导出蓝图 JSON
                </button>
              ) : (
                <button type="button" className="avfx-btn sm primary" disabled={busy} onClick={() => void handleSavePreset()}>
                  保存为形态预设
                </button>
              )}
            </div>
          </div>

          <div className="avfx-sk-tracks">
            {curves.length === 0 ? (
              <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)", textAlign: "center", padding: "18px 0" }}>
                绘制曲线后，此处将显示每条曲线的时间帧轨道，拖动可编排先后关系
              </div>
            ) : (
              curves.map((c) => (
                <div key={c.id} className="avfx-sk-tl-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 5, fontFamily: "monospace", fontSize: "var(--text-sm)", color: "var(--text-3)" }}>
                    <span className="avfx-sk-cnum" style={{ background: c.color }}>
                      #{c.index}
                    </span>
                    <span>
                      {c.frameStart}-{c.frameEnd}f
                    </span>
                  </div>
                  <div
                    className="avfx-sk-tl-lane"
                    onPointerDown={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setPlaying(false);
                      setCurFrame(clamp(Math.floor(((e.clientX - rect.left) / Math.max(1, rect.width)) * frameCount), 0, frameCount - 1));
                    }}
                  >
                    <div
                      className="avfx-sk-tl-span"
                      style={{
                        left: `${(c.frameStart / frameCount) * 100}%`,
                        width: `${((c.frameEnd - c.frameStart + 1) / frameCount) * 100}%`,
                        background: `${c.color}40`,
                        borderColor: c.color,
                      }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedId(c.id);
                        pushHistory();
                        const lane = e.currentTarget.parentElement;
                        const laneW = lane?.getBoundingClientRect().width || 400;
                        dragRef.current = {
                          kind: "tl_move",
                          curveId: c.id,
                          origStart: c.frameStart,
                          origEnd: c.frameEnd,
                          startX: e.clientX,
                          laneW,
                        };
                      }}
                    >
                      <div
                        className="avfx-sk-tl-h left"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedId(c.id);
                          pushHistory();
                          const lane = e.currentTarget.parentElement?.parentElement;
                          const laneW = lane?.getBoundingClientRect().width || 400;
                          dragRef.current = {
                            kind: "tl_left",
                            curveId: c.id,
                            origStart: c.frameStart,
                            origEnd: c.frameEnd,
                            startX: e.clientX,
                            laneW,
                          };
                        }}
                      />
                      <div
                        className="avfx-sk-tl-h right"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedId(c.id);
                          pushHistory();
                          const lane = e.currentTarget.parentElement?.parentElement;
                          const laneW = lane?.getBoundingClientRect().width || 400;
                          dragRef.current = {
                            kind: "tl_right",
                            curveId: c.id,
                            origStart: c.frameStart,
                            origEnd: c.frameEnd,
                            startX: e.clientX,
                            laneW,
                          };
                        }}
                      />
                    </div>
                    <div className="avfx-sk-tl-playhead" style={{ left: `${((curFrame + 0.5) / frameCount) * 100}%` }} />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div></ModalPortal>
  );
}

export default SketchStudioModal;
