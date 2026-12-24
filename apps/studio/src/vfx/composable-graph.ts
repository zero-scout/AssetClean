import type { CustomPaletteDef } from "./PaletteEditorModal";
import type { CustomShapePreset } from "./SketchStudioModal";
import {
  createEmptyVfxProject,
  createRegistry,
  makeDefaultMotion,
  makeDefaultRibbonNode,
  type VfxTemplateEntry,
  type VfxAssetRegistry,
} from "./sdk";
import type { VfxTenantAssetRecord } from "./tenant-fs";

export type PortType = "texture" | "palette" | "element" | "trait";

export interface GraphNode {
  id: string;
  type: string;
  x: number;
  y: number;
  bypass?: boolean;
  data: Record<string, unknown>;
}

interface GraphWire {
  id: string;
  from: string;
  to: string;
  port: PortType;
}

export interface VfxFileDoc {
  format: string;
  id: string;
  name: string;
  pipeline: string;
  playback: { mode: string; frames: number; fps: number };
  anchor: { type: string; offset: number[]; scale: number };
  graph: { nodes: GraphNode[]; wires: GraphWire[] };
  stage: { scene: string; target: string; zoom: number; triggerFrame: number };
  [key: string]: unknown;
}

export type MutateVfxDoc = (update: (previous: VfxFileDoc) => VfxFileDoc, recordHistory?: boolean) => void;
export type SpawnVfxNode = (type: string, assetId: string, x?: number, y?: number) => GraphNode;
export type AttachPointerDrag = (move: (event: PointerEvent) => void, end: (event: PointerEvent) => void) => void;
export type VfxNotify = (tone: "info" | "warn" | "ok", text: string) => void;

export const NODE_TYPE_LABELS: Record<string, string> = {
  custom_shape: "自定义形态",
  ribbon: "条带斩击",
  body: "爆发主体",
  projectile: "弹道飞行",
  beam: "激光射线",
  emitter: "循环状态",
  texture: "条带笔触",
  trait: "动态修饰",
  element: "元素粒子",
  palette: "7阶色板",
};

export const JS_ASSET_KINDS = new Set(["body", "texture", "trait", "element"]);

let nodeUidSeq = 1;
export const nextUid = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(nodeUidSeq++).toString(36)}`;

export function makeDefaultDoc(tpl?: VfxTemplateEntry): VfxFileDoc {
  if (tpl) {
    return JSON.parse(JSON.stringify(tpl.file)) as VfxFileDoc;
  }
  const base = createEmptyVfxProject("默认斩击") as VfxFileDoc;
  if (!base.graph?.nodes?.length) {
    base.graph = {
      nodes: [
        { id: "n_pal_1", type: "palette", x: 60, y: 180, bypass: false, data: { assetId: "azure" } },
        makeDefaultRibbonNode("n_ribbon_1", 340, 120, "主条带斩击") as unknown as GraphNode,
      ],
      wires: [{ id: "w_1", from: "n_pal_1", to: "n_ribbon_1", port: "palette" }],
    };
  }
  return base;
}

export function readVfxAssets(tenantAssets: VfxTenantAssetRecord[]) {
  const customPalettes: CustomPaletteDef[] = [];
  for (const a of tenantAssets) {
    if (a.kind !== "palette") continue;
    try {
      const parsed = JSON.parse(a.payload) as { colors?: string[]; name?: string; description?: string };
      if (Array.isArray(parsed.colors) && parsed.colors.length === 7) {
        customPalettes.push({
          id: a.slug || a.id,
          type: "palette",
          custom: true,
          name: parsed.name || a.name,
          description: parsed.description || a.description || "自定义 7 阶色板",
          colors: parsed.colors,
          aiGenerated: Boolean(a.aiJobId),
        });
      }
    } catch {
      // ignore invalid palette JSON
    }
  }

  const customShapes: CustomShapePreset[] = [];
  for (const a of tenantAssets) {
    if (a.kind !== "custom_shape") continue;
    try {
      const parsed = JSON.parse(a.payload) as CustomShapePreset;
      customShapes.push({
        ...parsed,
        id: parsed.id || a.slug || a.id,
        name: parsed.name || a.name,
      });
    } catch {
      // ignore invalid shape
    }
  }

  const aiMetaAssets: Array<{ record: VfxTenantAssetRecord; meta: Record<string, unknown> }> = [];
  for (const a of tenantAssets) {
    if (!JS_ASSET_KINDS.has(a.kind) || !a.verified) continue;
    aiMetaAssets.push({
      record: a,
      meta: {
        ...(a.meta ?? {}),
        id: a.slug,
        type: a.kind,
        name: a.name,
        description: a.description,
        aiGenerated: true,
      },
    });
  }

  // Registry used for UI catalog & builtin rendering (never executes AI JS strings in main window)
  const placeholders = aiMetaAssets.map(({ meta }) => meta);
  const registry = createRegistry(customPalettes, placeholders as never[]);
  return { tenantAssets, customPalettes, customShapes, aiMetaAssets, registry };
}

export type VfxWorkspaceAssets = ReturnType<typeof readVfxAssets>;

export function getOutputPort(nodeType: string): PortType | null {
  if (nodeType === "texture" || nodeType === "palette" || nodeType === "element" || nodeType === "trait") {
    return nodeType;
  }
  return null;
}

export function graphNodeLabel(node: GraphNode, registry: VfxAssetRegistry): string {
  const { name, assetId } = node.data;
  if (typeof name === "string" && name.trim()) return name;
  const type = getOutputPort(node.type) ?? (node.type === "body" ? "body" : null);
  if (type && typeof assetId === "string" && assetId) {
    const asset = registry.get(type, assetId);
    if (asset && typeof asset === "object" && "name" in asset && typeof asset.name === "string") return asset.name;
    return assetId;
  }
  return NODE_TYPE_LABELS[node.type] || node.type;
}

/** 输入与输出分列，按实际节点尺寸填充最短的列。节点高度取决于端口数量、文字和自定义操作。 */
export function nextNodePosition(nodes: readonly { x: number; y: number; width: number; height: number; source: boolean }[], source: boolean) {
  if (!nodes.length) return { x: 0, y: 0 };
  const gap = 28;
  const left = Math.min(...nodes.map(n => n.x));
  const top = Math.min(...nodes.map(n => n.y));
  const right = Math.max(...nodes.map(n => n.x + n.width));
  const width = Math.max(...nodes.map(n => n.width));
  const outside = { x: source ? left - width - gap : right + gap, y: top };
  const cols = [...new Set(nodes.filter(n => n.source === source).map(n => n.x))].sort((a, b) => a - b);
  if (!cols.length) return outside;
  const slots = cols.map(x => ({
    x,
    y: Math.max(...nodes.filter(n => n.x < x + width + gap && n.x + n.width + gap > x).map(n => n.y + n.height)) + gap,
  }));
  const best = slots.reduce((a, b) => a.y <= b.y ? a : b);
  return best.y - top > right - left ? outside : best;
}

export function createGraphNode(
  type: string,
  assetId: string,
  { customShapes, registry }: VfxWorkspaceAssets,
  x: number,
  y: number,
): GraphNode {
  const id = nextUid("n");
  const nx = Math.round(x);
  const ny = Math.round(y);
  let node: GraphNode;

  if (type === "custom_shape") {
    const sh = customShapes.find((s) => s.id === assetId);
    node = {
      id,
      type: "custom_shape",
      x: nx,
      y: ny,
      bypass: false,
      data: {
        shapeId: sh?.id || assetId,
        name: sh?.name || "自定义形态",
        fps: sh?.fps || 24,
        frameCount: sh?.frameCount || 24,
        curves: sh?.curves ? JSON.parse(JSON.stringify(sh.curves)) : [],
        seed: 501 + nodeUidSeq * 37,
      },
    };
  } else if (type === "ribbon") {
    const base = makeDefaultRibbonNode(id, nx, ny, "条带斩击") as unknown as GraphNode;
    const texDef = assetId && assetId !== "ribbon" ? registry.get("texture", assetId) : null;
    base.data.brushId = texDef ? texDef.id : "crescent_blade";
    if (texDef) base.data.name = texDef.name;
    node = base;
  } else if (type === "projectile") {
    const shape = ["orb", "arrow", "bolt", "shard"].includes(assetId) ? assetId : "orb";
    const path = shape === "arrow" ? "linear" : shape === "bolt" ? "wave" : "arc";
    node = {
      id,
      type: "projectile",
      x: nx,
      y: ny,
      bypass: false,
      data: {
        name: shape === "arrow" ? "穿刺箭弹道" : shape === "bolt" ? "波动能量弹" : shape === "shard" ? "晶刺弹道" : "能量法球",
        shape,
        path,
        easing: "linear",
        start: [18, 66],
        end: [108, 64],
        arcHeight: 16,
        waveAmp: 10,
        waveCycles: 2,
        frameStart: 1,
        frameEnd: 15,
        headRadius: 6,
        trailLen: 0.42,
        seed: 201 + nodeUidSeq * 23,
        motion: makeDefaultMotion("projectile", false),
      },
    };
  } else if (type === "beam") {
    node = {
      id,
      type: "beam",
      x: nx,
      y: ny,
      bypass: false,
      data: {
        name: "激光射线",
        start: [14, 64],
        end: [114, 64],
        width: 14,
        frameStart: 1,
        chargeFrames: 4,
        holdFrames: 8,
        fadeFrames: 5,
        jagged: 0.15,
        pulseFreq: 2.0,
        endFlare: true,
        seed: 307 + nodeUidSeq * 29,
      },
    };
  } else if (type === "emitter") {
    const pattern = ["shield", "orbit", "rise", "frost", "heal"].includes(assetId) ? assetId : "orbit";
    node = {
      id,
      type: "emitter",
      x: nx,
      y: ny,
      bypass: false,
      data: {
        name: pattern === "shield" ? "球形护盾" : pattern === "rise" ? "上升灼烧" : pattern === "frost" ? "寒霜冰晶" : pattern === "heal" ? "治疗星尘" : "环绕光环",
        pattern,
        count: 14,
        radius: 26,
        squash: pattern === "shield" ? 0.94 : pattern === "orbit" ? 0.36 : 0.8,
        cycles: 1,
        size: 2.2,
        center: [64, 68],
        seed: 409 + nodeUidSeq * 31,
        motion: makeDefaultMotion("emitter", false),
      },
    };
  } else if (type === "body") {
    node = {
      id,
      type: "body",
      x: nx,
      y: ny,
      bypass: false,
      data: {
        assetId: assetId || "hit_burst",
        frameStart: 0,
        offsetX: 0,
        offsetY: 0,
        scale: 1,
        seed: 101 + nodeUidSeq * 19,
        motion: makeDefaultMotion("body", false),
      },
    };
  } else if (type === "trait") {
    const def = registry.get("trait", assetId);
    const params: Record<string, number> = {};
    if (def && typeof def === "object" && "params" in def && def.params && typeof def.params === "object") {
      for (const [k, spec] of Object.entries(def.params as Record<string, { value?: number }>)) {
        if (typeof spec?.value === "number") params[k] = spec.value;
      }
    }
    node = { id, type: "trait", x: nx, y: ny, bypass: false, data: { assetId, params } };
  } else {
    node = { id, type, x: nx, y: ny, bypass: false, data: { assetId } };
  }
  return node;
}
