import { readCanvasPlan, validPlan } from "../../../../../packages/uiir/src/canvas-plan";
import { isShopIcon, resolveShopArt, shopFrame } from "./shop";
import { SKIN_GUIDE } from "./chat-skin";
import { effectiveLockedIds } from "./nodes";
import { rasterizeShapePng } from "../../engines/xml";
import {
  assetPath,
  createId,
  DEFAULT_TEXT_STYLE,
  findNode,
  flattenNodes,
  syncProjectScenes,
  updateNode,
  type NodeKind,
  type Rect,
  type StudioAsset,
  type StudioFrameMeta,
  type StudioProject,
  type UiNode,
} from "../../model";
import { applyNames, previewRename } from "../../tools/project-tools";
import { moveSubtree, nextFrameOrigin, removeNode, subtreeFrames } from "../tree";
import type { AiContext } from "./context";

export type AgentNodeSpec = {
  name: string;
  kind: NodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
  fill?: string;
  strokeColor?: string;
  strokeWidth?: number;
  text?: string;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  align?: "left" | "center" | "right";
  opacity?: number;
  children?: AgentNodeSpec[];
  art?: string;
};

export type CreateFrameAction = {
  type: "create_frame";
  name: string;
  width: number;
  height: number;
  presetLabel?: string;
  backgroundColor?: string;
  nodes: AgentNodeSpec[];
};

export type AddNodesAction = {
  type: "add_nodes";
  parentId?: string;
  parentName?: string;
  nodes: AgentNodeSpec[];
};

export type UpdateSelectedAction = {
  type: "update_selected";
  targetIds?: string[];
  targetNames?: string[];
  name?: string;
  x?: number;
  y?: number;
  text?: string;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  fill?: string;
  strokeColor?: string;
  opacity?: number;
  visible?: boolean;
  dx?: number;
  dy?: number;
  width?: number;
  height?: number;
  delete?: boolean;
};

export type AlignSelectedAction = {
  type: "align_selected";
  mode: "left" | "center" | "right" | "top" | "middle" | "bottom";
};

export type UpdateFrameAction = {
  type: "update_frame";
  width?: number;
  height?: number;
  backgroundColor?: string;
  transparent?: boolean;
  name?: string;
};

export type RenameLayersAction = {
  type: "rename_layers";
};

export type CanvasAgentAction =
  | CreateFrameAction
  | AddNodesAction
  | UpdateSelectedAction
  | AlignSelectedAction
  | UpdateFrameAction
  | RenameLayersAction;

export type AgentPromptCard = {
  id: string;
  title: string;
  sub: string;
  badge: string;
  prompt: string;
};

export const AGENT_PROMPT_CARDS: readonly AgentPromptCard[] = [
  {
    id: "combat-hud",
    title: "赛博机甲战斗 HUD",
    sub: "血盾状态 · BOSS 预警 · 技能栏",
    badge: "1280×720",
    prompt: "生成一套 1280×720 赛博机甲战斗 HUD：左上血量护盾条、顶部 BOSS 警戒血条、右上波次信息、左下方向操控区、右下 4 个带九宫格底框的技能按钮",
  },
  {
    id: "magic-workshop",
    title: "魔幻工坊经营台",
    sub: "资源顶栏 · 配方分类 · 生产订单",
    badge: "1280×720",
    prompt: "生成一套 1280×720 魔幻工坊经营界面：顶部金币钻石体力栏、左侧工坊分类导航、中间 3 张装备锻造配方卡、右侧顾客订单与一键交付按钮",
  },
  {
    id: "adventure-map",
    title: "冒险章节关卡地图",
    sub: "星级进度 · 路径关卡 · 出击详情",
    badge: "1280×720",
    prompt: "生成一套 1280×720 冒险章节关卡地图界面：顶部章节名与星级奖励栏、中央 4 个渐进式关卡节点（含已通关、当前挑战与 BOSS 关）、右侧关卡情报与立即出击按钮",
  },
  {
    id: "portrait-shop",
    title: "竖屏限时特惠商城",
    sub: "750×1334 · 礼包网格 · 底部导航",
    badge: "750×1334",
    prompt: "生成一套 750×1334 竖屏游戏限时特惠商城界面：顶部货币与倒计时横幅、主推典藏礼盒大卡、2×2 礼包网格（含价格与购买按钮）及底部 5 项主导航",
  },
];

type ParsedColor = { r: number; g: number; b: number; a: number; hexRgb: string };

/** 解析 CSS 颜色（支持 #rgb / #rrggbb / #rrggbbaa），避免与 Android #aarrggbb 混淆。 */
export function parseCssHexColor(raw: string | undefined, fallback = "#1E293B"): ParsedColor {
  const clean = (raw ?? "").trim();
  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(clean);
  if (!hexMatch) {
    return clean === fallback ? { r: 30, g: 41, b: 59, a: 1, hexRgb: "#1E293B" } : parseCssHexColor(fallback, "#1E293B");
  }
  const d = hexMatch[1]!;
  if (d.length === 3) {
    const r = Number.parseInt(d[0]! + d[0]!, 16);
    const g = Number.parseInt(d[1]! + d[1]!, 16);
    const b = Number.parseInt(d[2]! + d[2]!, 16);
    return { r, g, b, a: 1, hexRgb: `#${d[0]}${d[0]}${d[1]}${d[1]}${d[2]}${d[2]}`.toUpperCase() };
  }
  const r = Number.parseInt(d.slice(0, 2), 16);
  const g = Number.parseInt(d.slice(2, 4), 16);
  const b = Number.parseInt(d.slice(4, 6), 16);
  const a = d.length === 8 ? Number.parseInt(d.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a, hexRgb: `#${d.slice(0, 6).toUpperCase()}` };
}

type StyledSpriteSpec = {
  fill: string;
  strokeColor?: string;
  strokeWidth?: number;
  radius?: number;
};

async function createStyledUiAsset(spec: StyledSpriteSpec, labelStem: string): Promise<StudioAsset> {
  const fill = parseCssHexColor(spec.fill, "#1E293B");
  const stroke = spec.strokeColor ? parseCssHexColor(spec.strokeColor, "#38BDF8") : undefined;
  const strokeWidth = stroke ? Math.max(1, Math.min(6, Math.round(spec.strokeWidth ?? 2))) : 0;
  const radius = Math.max(0, Math.min(24, Math.round(spec.radius ?? 12)));
  const size = 64;
  const rendered = await rasterizeShapePng({
    kind: "rect",
    width: size,
    height: size,
    fill: { r: fill.r, g: fill.g, b: fill.b, a: fill.a },
    ...(stroke && strokeWidth > 0 ? { stroke: { r: stroke.r, g: stroke.g, b: stroke.b, a: stroke.a, width: strokeWidth } } : {}),
    radius,
  });
  const id = createId("asset");
  const safeStem = (labelStem.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "ui_panel").slice(0, 40);
  const fileName = `${safeStem}.png`;
  const pngBytes = new Uint8Array(rendered.bytes.byteLength);
  pngBytes.set(rendered.bytes);
  const blob = new Blob([pngBytes], { type: "image/png" });
  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const border = Math.max(4, Math.min(20, Math.max(radius, strokeWidth * 2, 14)));
  return {
    id,
    fileName,
    relativePath: assetPath(fileName, id),
    mimeType: "image/png",
    width: rendered.width,
    height: rendered.height,
    source: "manual",
    kind: "image",
    slice: { top: border, right: border, bottom: border, left: border },
    blob,
    ...(canPreview ? { previewUrl: URL.createObjectURL(blob) } : {}),
  };
}

function spriteStyleKey(spec: StyledSpriteSpec): string {
  const fill = spec.fill.trim().toUpperCase();
  const stroke = (spec.strokeColor ?? "").trim().toUpperCase();
  const sw = stroke ? Math.round(spec.strokeWidth ?? 2) : 0;
  const r = Math.round(spec.radius ?? 12);
  return `${fill}|${stroke}|${sw}|${r}`;
}

function clampDim(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
}

function boundsOfTopNodes(nodes: readonly UiNode[]): Rect {
  if (nodes.length === 0) return { x: 80, y: 80, width: 1280, height: 720 };
  const minX = Math.min(...nodes.map((n) => n.frame.x));
  const minY = Math.min(...nodes.map((n) => n.frame.y));
  const maxX = Math.max(...nodes.map((n) => n.frame.x + n.frame.width));
  const maxY = Math.max(...nodes.map((n) => n.frame.y + n.frame.height));
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/** 从 AI 回复文本中提取 ```assetclean-actions ... ``` 或含 actions 数组的 JSON 围栏。 */
export function extractAgentEnvelope(rawReply: string, prompt = "") {
  const plan = readCanvasPlan(rawReply);
  if (plan.kind === "invalid") return { displayText: "上次画布指令不完整，未执行。", actions: [], invalid: true };
  return { displayText: plan.text, actions: plan.kind === "plan" ? sanitizeCanvasActions(plan.actions, prompt) : [], invalid: false };
}

function sanitizeNodeSpec(raw: unknown): AgentNodeSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawKind = obj.kind;
  const kind: NodeKind = rawKind === "image" || rawKind === "text" || rawKind === "button" ? rawKind : "container";
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 60) : `node_${kind}`;
  const x = typeof obj.x === "number" && Number.isFinite(obj.x) ? Math.round(obj.x) : 0;
  const y = typeof obj.y === "number" && Number.isFinite(obj.y) ? Math.round(obj.y) : 0;
  const width = clampDim(obj.width, 8, 8192, kind === "text" ? 180 : 140);
  const height = clampDim(obj.height, 8, 8192, kind === "text" ? 32 : 48);
  const children = Array.isArray(obj.children)
    ? obj.children.map(sanitizeNodeSpec).filter((item): item is AgentNodeSpec => Boolean(item))
    : undefined;
  return {
    name,
    kind,
    x,
    y,
    width,
    height,
    ...(kind === "image" && isShopIcon(obj.icon) ? { art: "sunny:" + obj.icon } : {}),
    ...(typeof obj.radius === "number" ? { radius: obj.radius } : {}),
    ...(typeof obj.fill === "string" ? { fill: obj.fill } : {}),
    ...(typeof obj.strokeColor === "string" ? { strokeColor: obj.strokeColor } : {}),
    ...(typeof obj.strokeWidth === "number" ? { strokeWidth: obj.strokeWidth } : {}),
    ...(typeof obj.text === "string" ? { text: obj.text.slice(0, 400) } : {}),
    ...(typeof obj.fontSize === "number" ? { fontSize: clampDim(obj.fontSize, 10, 120, 16) } : {}),
    ...(typeof obj.color === "string" ? { color: obj.color } : {}),
    ...(typeof obj.bold === "boolean" ? { bold: obj.bold } : {}),
    ...(obj.align === "left" || obj.align === "center" || obj.align === "right" ? { align: obj.align } : {}),
    ...(typeof obj.opacity === "number" && Number.isFinite(obj.opacity) ? { opacity: Math.max(0, Math.min(1, obj.opacity)) } : {}),
    ...(children && children.length > 0 ? { children } : {}),
  };
}

function readStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 50);
  return list.length > 0 ? list : undefined;
}

export function sanitizeCanvasActions(list: unknown[], prompt = ""): CanvasAgentAction[] {
  if (!validPlan({ actions: list })) return [];
  const out: CanvasAgentAction[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (item.type === "create_shop") {
      out.push(shopFrame(item, prompt));
    } else if (item.type === "create_frame") {
      const nodes = Array.isArray(item.nodes)
        ? item.nodes.map(sanitizeNodeSpec).filter((n): n is AgentNodeSpec => Boolean(n))
        : [];
      out.push({
        type: "create_frame",
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 60) : "AI 游戏界面",
        width: clampDim(item.width, 120, 8192, 1280),
        height: clampDim(item.height, 120, 8192, 720),
        ...(typeof item.presetLabel === "string" ? { presetLabel: item.presetLabel.slice(0, 40) } : {}),
        ...(typeof item.backgroundColor === "string" ? { backgroundColor: item.backgroundColor } : {}),
        nodes,
      });
    } else if (item.type === "add_nodes") {
      const nodes = Array.isArray(item.nodes)
        ? item.nodes.map(sanitizeNodeSpec).filter((n): n is AgentNodeSpec => Boolean(n))
        : [];
      if (nodes.length > 0) {
        out.push({
          type: "add_nodes",
          ...(typeof item.parentId === "string" && item.parentId.trim() ? { parentId: item.parentId.trim().slice(0, 80) } : {}),
          ...(typeof item.parentName === "string" && item.parentName.trim() ? { parentName: item.parentName.trim().slice(0, 80) } : {}),
          nodes,
        });
      }
    } else if (item.type === "update_selected" || item.type === "update_nodes") {
      const targetIds = readStringList(item.targetIds);
      const targetNames = readStringList(item.targetNames);
      out.push({
        type: "update_selected",
        ...(targetIds ? { targetIds } : {}),
        ...(targetNames ? { targetNames } : {}),
        ...(typeof item.name === "string" && item.name.trim() ? { name: item.name.trim().slice(0, 60) } : {}),
        ...(typeof item.x === "number" && Number.isFinite(item.x) ? { x: Math.round(item.x) } : {}),
        ...(typeof item.y === "number" && Number.isFinite(item.y) ? { y: Math.round(item.y) } : {}),
        ...(typeof item.text === "string" ? { text: item.text } : {}),
        ...(typeof item.fontSize === "number" ? { fontSize: clampDim(item.fontSize, 8, 160, 18) } : {}),
        ...(typeof item.color === "string" ? { color: item.color } : {}),
        ...(typeof item.bold === "boolean" ? { bold: item.bold } : {}),
        ...(typeof item.fill === "string" ? { fill: item.fill } : {}),
        ...(typeof item.strokeColor === "string" ? { strokeColor: item.strokeColor } : {}),
        ...(typeof item.opacity === "number" ? { opacity: Math.max(0, Math.min(1, item.opacity)) } : {}),
        ...(typeof item.visible === "boolean" ? { visible: item.visible } : {}),
        ...(typeof item.dx === "number" ? { dx: Math.round(item.dx) } : {}),
        ...(typeof item.dy === "number" ? { dy: Math.round(item.dy) } : {}),
        ...(typeof item.width === "number" ? { width: clampDim(item.width, 8, 8192, 120) } : {}),
        ...(typeof item.height === "number" ? { height: clampDim(item.height, 8, 8192, 48) } : {}),
        ...(typeof item.delete === "boolean" ? { delete: item.delete } : {}),
      });
    } else if (item.type === "align_selected") {
      const mode = item.mode;
      if (mode === "left" || mode === "center" || mode === "right" || mode === "top" || mode === "middle" || mode === "bottom") {
        out.push({ type: "align_selected", mode });
      }
    } else if (item.type === "update_frame") {
      out.push({
        type: "update_frame",
        ...(typeof item.width === "number" ? { width: clampDim(item.width, 64, 8192, 1280) } : {}),
        ...(typeof item.height === "number" ? { height: clampDim(item.height, 64, 8192, 720) } : {}),
        ...(typeof item.backgroundColor === "string" ? { backgroundColor: item.backgroundColor } : {}),
        ...(typeof item.transparent === "boolean" ? { transparent: item.transparent } : {}),
        ...(typeof item.name === "string" ? { name: item.name.slice(0, 60) } : {}),
      });
    } else if (item.type === "rename_layers") {
      out.push({ type: "rename_layers" });
    }
  }
  return out;
}

/** 预先生成所有需要用到的九宫格 PNG 资源（按样式去重）。 */
async function collectSpritesForActions(actions: readonly CanvasAgentAction[], project: StudioProject): Promise<{
  assets: StudioAsset[];
  assetIdByStyle: Map<string, string>;
}> {
  const assets: StudioAsset[] = [];
  const assetIdByStyle = new Map<string, string>();

  const ensureStyle = async (spec: StyledSpriteSpec, stem: string) => {
    const key = spriteStyleKey(spec);
    if (assetIdByStyle.has(key)) return;
    const asset = await createStyledUiAsset(spec, stem);
    assets.push(asset);
    assetIdByStyle.set(key, asset.id);
  };

  const art = new Set<string>();
  const walkNode = async (spec: AgentNodeSpec) => {
    if (spec.art) {
      art.add(spec.art);
    } else if (spec.kind === "button") {
      await ensureStyle(
        {
          fill: spec.fill ?? "#2563EB",
          strokeColor: spec.strokeColor ?? "#60A5FA",
          strokeWidth: spec.strokeWidth ?? 1.5,
          radius: spec.radius ?? 10,
        },
        spec.name,
      );
    } else if ((spec.kind === "image" || spec.kind === "container") && spec.fill) {
      await ensureStyle(
        {
          fill: spec.fill,
          ...(spec.strokeColor ? { strokeColor: spec.strokeColor, strokeWidth: spec.strokeWidth ?? 1.5 } : {}),
          radius: spec.radius ?? 10,
        },
        spec.name,
      );
    }
    if (spec.children) {
      for (const child of spec.children) await walkNode(child);
    }
  };

  for (const action of actions) {
    if (action.type === "create_frame" || action.type === "add_nodes") {
      for (const node of action.nodes) await walkNode(node);
    } else if (action.type === "update_selected" && action.fill) {
      await ensureStyle(
        {
          fill: action.fill,
          ...(action.strokeColor ? { strokeColor: action.strokeColor, strokeWidth: 1.5 } : {}),
          radius: 10,
        },
        "ui_recolor",
      );
    }
  }
  if (art.size) {
    const frame = actions.find(action => action.type === "create_frame");
    const resolved = await resolveShopArt(art, project.assets, !!frame && frame.height > frame.width);
    assets.push(...resolved.assets);
    for (const [key, id] of resolved.ids) assetIdByStyle.set(key, id);
  }
  return { assets, assetIdByStyle };
}

function buildUiNodeTree(
  spec: AgentNodeSpec,
  originX: number,
  originY: number,
  assetIdByStyle: ReadonlyMap<string, string>,
): UiNode {
  const worldFrame: Rect = {
    x: originX + spec.x,
    y: originY + spec.y,
    width: spec.width,
    height: spec.height,
  };
  const opacity = spec.opacity ?? 1;
  const childNodes = (spec.children ?? []).map((child) => buildUiNodeTree(child, originX, originY, assetIdByStyle));

  if (spec.kind === "text") {
    return {
      id: createId("node"),
      name: spec.name,
      kind: "text",
      frame: worldFrame,
      visible: true,
      opacity,
      source: "manual",
      text: spec.text ?? spec.name,
      textStyle: {
        ...DEFAULT_TEXT_STYLE,
        fontSize: spec.fontSize ?? 18,
        color: parseCssHexColor(spec.color, "#F8FAFC").hexRgb,
        horizontalAlign: spec.align ?? "left",
        verticalAlign: "center",
        ...(spec.bold !== undefined ? { bold: spec.bold } : {}),
      },
      children: [],
    };
  }

  if (spec.kind === "button") {
    const styleKey = spriteStyleKey({
      fill: spec.fill ?? "#2563EB",
      strokeColor: spec.strokeColor ?? "#60A5FA",
      strokeWidth: spec.strokeWidth ?? 1.5,
      radius: spec.radius ?? 10,
    });
    const assetId = assetIdByStyle.get(spec.art ?? styleKey);
    return {
      id: createId("node"),
      name: spec.name,
      kind: "button",
      frame: worldFrame,
      visible: true,
      opacity,
      source: "manual",
      ...(assetId ? { assetId } : {}),
      text: spec.text ?? "按钮",
      textStyle: {
        ...DEFAULT_TEXT_STYLE,
        fontSize: spec.fontSize ?? 16,
        color: parseCssHexColor(spec.color, "#FFFFFF").hexRgb,
        horizontalAlign: spec.align ?? "center",
        verticalAlign: "center",
        bold: spec.bold ?? true,
      },
      children: childNodes,
    };
  }

  if (spec.kind === "image") {
    const assetId = spec.art ? assetIdByStyle.get(spec.art) : spec.fill
      ? assetIdByStyle.get(
          spriteStyleKey({
            fill: spec.fill,
            ...(spec.strokeColor ? { strokeColor: spec.strokeColor, strokeWidth: spec.strokeWidth ?? 1.5 } : {}),
            radius: spec.radius ?? 10,
          }),
        )
      : undefined;
    return {
      id: createId("node"),
      name: spec.name,
      kind: "image",
      frame: worldFrame,
      visible: true,
      opacity,
      source: "manual",
      ...(assetId ? { assetId } : {}),
      children: childNodes,
    };
  }

  // container 遵守 UIIR v2 契约（不直接携带 assetId/text）：若带 fill，自动放一张铺满的九宫格背景 image 子节点
  const bgNodes: UiNode[] = [];
  if (spec.fill) {
    const bgAssetId = assetIdByStyle.get(
      spriteStyleKey({
        fill: spec.fill,
        ...(spec.strokeColor ? { strokeColor: spec.strokeColor, strokeWidth: spec.strokeWidth ?? 1.5 } : {}),
        radius: spec.radius ?? 10,
      }),
    );
    if (bgAssetId) {
      bgNodes.push({
        id: createId("node"),
        name: `bg_${spec.name.replace(/^panel_|^hud_|^card_/i, "") || "panel"}`,
        kind: "image",
        frame: { ...worldFrame },
        visible: true,
        opacity,
        source: "manual",
        assetId: bgAssetId,
        children: [],
      });
    }
  }
  return {
    id: createId("node"),
    name: spec.name,
    kind: "container",
    frame: worldFrame,
    visible: true,
    opacity,
    source: "manual",
    children: [...bgNodes, ...childNodes],
  };
}

export type AgentExecutionResult = {
  executed: boolean;
  summary: string;
  createdFrameId?: string;
  affectedCount: number;
  project?: StudioProject;
  selection?: string[];
};

export function commitCanvasResult(ctx: AiContext, base: StudioProject, next: StudioProject) {
  if (!ctx.commitCanvas) {
    ctx.commit(() => next);
    return;
  }
  if (!ctx.commitCanvas(base, next)) throw new Error("等待期间项目或场景发生了变化，已保留当前内容。请回到原场景再操作。");
}

/** 在一次历史记录点（Ctrl+Z 一步撤销）内执行 AI 规划的画布动作。 */
export async function applyCanvasAgentActions(
  ctx: AiContext,
  actions: readonly CanvasAgentAction[],
  signal?: AbortSignal,
): Promise<AgentExecutionResult> {
  if (actions.length === 0) {
    return { executed: false, summary: "", affectedCount: 0 };
  }

  const current = ctx.project;
  const locked = effectiveLockedIds(current);
  function assertEditable(node: UiNode) {
    if (locked.size && flattenNodes(node).some(child => locked.has(child.id))) throw new Error("目标或子图层已锁定，未执行修改。");
  }
  signal?.throwIfAborted();
  const { assets, assetIdByStyle } = await collectSpritesForActions(actions, current);
  signal?.throwIfAborted();
  const selectedIdsBefore = ctx.selection.filter((id) => id !== ctx.project.root.id);
  let createdFrameId: string | undefined;
  let fitTargetBounds: Rect | undefined;
  let affectedCount = 0;
  const notes: string[] = [];
  let nextSelection: string[] | undefined;
  let committedProject: StudioProject;

  {
    let next: StudioProject = assets.length > 0
      ? { ...current, assets: [...current.assets, ...assets] }
      : current;

    for (const action of actions) {
      if (action.type === "create_frame") {
        const { x, y } = nextFrameOrigin(next);
        const children = action.nodes.map((spec) => buildUiNodeTree(spec, x, y, assetIdByStyle));
        const frameId = createId("node");
        const frameNode: UiNode = {
          id: frameId,
          name: action.name,
          kind: "container",
          frame: { x, y, width: action.width, height: action.height },
          visible: true,
          opacity: 1,
          source: "manual",
          children,
        };
        const bgHex = parseCssHexColor(action.backgroundColor, "#0F172A").hexRgb;
        const meta: StudioFrameMeta = {
          backgroundColor: bgHex,
          ...(action.presetLabel ? { presetLabel: action.presetLabel } : {}),
        };
        const nextRoot = { ...next.root, children: [...next.root.children, frameNode] };
        const frameMeta = { ...(next.frameMeta ?? {}), [frameId]: meta };
        next = {
          ...next,
          canvasMode: "freeform",
          frameMeta,
          root: nextRoot,
        };
        createdFrameId = frameId;
        nextSelection = [frameId];
        const totalNodes = flattenNodes(frameNode).length - 1;
        affectedCount += Math.max(1, totalNodes);
        fitTargetBounds = frameNode.frame;
        notes.push(`已生成画板「${action.name}」（${action.width}×${action.height}，含 ${totalNodes} 个可编辑图层）`);
      } else if (action.type === "add_nodes") {
        const allNodes = flattenNodes(next.root).filter((n) => n.id !== next.root.id);
        const frames = next.root.children.filter((n) => Boolean(next.frameMeta?.[n.id]));
        let parent: UiNode | undefined;
        if (action.parentId) {
          parent = findNode(next.root, action.parentId);
        } else if (action.parentName) {
          const wanted = action.parentName.toLowerCase();
          const matches = allNodes.filter(n => n.name.toLowerCase() === wanted);
          if (matches.length > 1) throw new Error("目标图层重名，请选中要添加到的容器。");
          parent = matches[0];
        } else if (selectedIdsBefore.length > 0) {
          const firstSelected = findNode(next.root, selectedIdsBefore[0]!);
          if (firstSelected && firstSelected.kind === "container") parent = firstSelected;
          else parent = frames.find((f) => Boolean(findNode(f, selectedIdsBefore[0]!)));
        }
        if (!parent && (action.parentId || action.parentName)) throw new Error("找不到要添加到的目标图层。");
        if (!parent && frames.length > 1) throw new Error("请选择要添加到的画板。");
        if (!parent) parent = frames[0] ?? next.root;
        if (parent.kind !== "container") throw new Error("请选择画板或容器来添加图层。");
        if (locked.has(parent.id)) throw new Error("目标图层已锁定。");

        const originX = parent.id === next.root.id ? 0 : parent.frame.x;
        const originY = parent.id === next.root.id ? 0 : parent.frame.y;
        const builtNodes = action.nodes.map((spec) => buildUiNodeTree(spec, originX, originY, assetIdByStyle));
        const nextRoot =
          parent.id === next.root.id
            ? { ...next.root, children: [...next.root.children, ...builtNodes] }
            : updateNode(next.root, parent.id, { children: [...parent.children, ...builtNodes] });
        next = { ...next, root: nextRoot };
        nextSelection = builtNodes.map((n) => n.id);
        const addedCount = builtNodes.reduce((sum, n) => sum + flattenNodes(n).length, 0);
        affectedCount += addedCount;
        notes.push(`已向「${parent.name}」添加 ${addedCount} 个图层`);
      } else if (action.type === "update_selected") {
        const explicitTarget = Boolean(action.targetIds?.length || action.targetNames?.length);
        let targets: string[];
        if (explicitTarget) {
          const idSet = new Set(action.targetIds ?? []);
          const nameSet = new Set((action.targetNames ?? []).map((s) => s.toLowerCase()));
          const allNodes = flattenNodes(next.root).filter((n) => n.id !== next.root.id);
          for (const name of nameSet) {
            const matches = allNodes.filter(n => n.name.toLowerCase() === name);
            if (matches.length > 1) throw new Error("目标图层重名，请选中要修改的对象。");
            if (!matches.length) throw new Error("未找到指定的目标图层，未执行修改。");
            idSet.add(matches[0]!.id);
          }
          targets = allNodes.filter(n => idSet.has(n.id)).map(n => n.id);
          if (targets.length !== idSet.size) throw new Error("部分目标图层不存在，未执行修改。");
        } else {
          targets = selectedIdsBefore;
        }
        if (!targets.length) throw new Error("没有匹配的图层，请先选中需要修改的对象。");
        let root = next.root;
        let frameMeta = next.frameMeta ? { ...next.frameMeta } : undefined;
        let touched = 0;

        for (const id of targets) {
          const node = findNode(root, id);
          if (!node) throw new Error("目标图层已变化，请重新选中。");
          assertEditable(node);
          touched += 1;
          if (action.delete) {
            root = removeNode(root, id);
            if (frameMeta) delete frameMeta[id];
            nextSelection = (nextSelection ?? selectedIdsBefore).filter(selected => findNode(root, selected));
            continue;
          }
          const moveX = (typeof action.x === "number" ? action.x - node.frame.x : 0) + (action.dx ?? 0);
          const moveY = (typeof action.y === "number" ? action.y - node.frame.y : 0) + (action.dy ?? 0);
          if (moveX !== 0 || moveY !== 0) {
            root = moveSubtree(root, subtreeFrames(node), moveX, moveY);
          }
          const latest = findNode(root, id);
          if (!latest) continue;
          const fillAssetId = action.fill
            ? assetIdByStyle.get(
                spriteStyleKey({
                  fill: action.fill,
                  ...(action.strokeColor ? { strokeColor: action.strokeColor, strokeWidth: 1.5 } : {}),
                  radius: 10,
                }),
              )
            : undefined;

          if (action.fill && latest.kind === "text") throw new Error("文字图层请修改文字颜色，不能直接填充图片。");
          if (frameMeta?.[id] && action.fill) {
            frameMeta[id] = {
              ...frameMeta[id]!,
              backgroundColor: parseCssHexColor(action.fill, frameMeta[id]!.backgroundColor).hexRgb,
            };
          } else if (latest.kind === "container" && fillAssetId) {
            const bgChild = latest.children.find((c) => c.kind === "image" && c.name.startsWith("bg_"));
            if (bgChild) {
              root = updateNode(root, bgChild.id, { assetId: fillAssetId });
            } else {
              const newBg: UiNode = {
                id: createId("node"),
                name: "bg_panel",
                kind: "image",
                frame: { ...latest.frame },
                visible: true,
                opacity: 1,
                source: "manual",
                assetId: fillAssetId,
                children: [],
              };
              root = updateNode(root, id, { children: [newBg, ...latest.children] });
            }
          }

          const hasStyleOrFramePatch =
            action.name !== undefined ||
            action.text !== undefined ||
            action.fontSize !== undefined ||
            action.color !== undefined ||
            action.bold !== undefined ||
            action.opacity !== undefined ||
            action.visible !== undefined ||
            action.width !== undefined ||
            action.height !== undefined ||
            ((latest.kind === "button" || latest.kind === "image") && fillAssetId !== undefined);

          if (!moveX && !moveY && !hasStyleOrFramePatch && !(latest.kind === "container" && action.fill)) {
            throw new Error("目标图层不支持该修改，请重新选中对象。");
          }
          if (hasStyleOrFramePatch) {
            if ((action.text !== undefined || action.fontSize !== undefined || action.color !== undefined || action.bold !== undefined)
              && latest.kind !== "text" && latest.kind !== "button") throw new Error("请选择文本或按钮来修改文字。");
            root = updateNode(root, id, (cur) => {
              const acceptsText = cur.kind === "text" || cur.kind === "button";
              const acceptsAsset = cur.kind === "image" || cur.kind === "button";
              const nextStyle = acceptsText && (action.fontSize !== undefined || action.color !== undefined || action.bold !== undefined)
                ? {
                    ...(cur.textStyle ?? DEFAULT_TEXT_STYLE),
                    ...(action.fontSize !== undefined ? { fontSize: action.fontSize } : {}),
                    ...(action.color !== undefined ? { color: parseCssHexColor(action.color, "#FFFFFF").hexRgb } : {}),
                    ...(action.bold !== undefined ? { bold: action.bold } : {}),
                  }
                : undefined;
              return {
                ...(action.name !== undefined ? { name: action.name } : {}),
                ...(acceptsText && action.text !== undefined ? { text: action.text } : {}),
                ...(nextStyle ? { textStyle: nextStyle } : {}),
                ...(acceptsAsset && fillAssetId ? { assetId: fillAssetId } : {}),
                ...(action.opacity !== undefined ? { opacity: action.opacity } : {}),
                ...(action.visible !== undefined ? { visible: action.visible } : {}),
                ...(action.width !== undefined || action.height !== undefined
                  ? {
                      frame: {
                        ...cur.frame,
                        width: action.width ?? cur.frame.width,
                        height: action.height ?? cur.frame.height,
                      },
                    }
                  : {}),
              };
            });
          }
        }
        next = { ...next, root, ...(frameMeta ? { frameMeta } : {}) };
        affectedCount += touched;
        if (touched > 0) notes.push(`已更新 ${touched} 个${explicitTarget ? "图层" : "选中图层"}属性`);
      } else if (action.type === "align_selected") {
        const picked = selectedIdsBefore
          .map((id) => findNode(next.root, id))
          .filter((n): n is UiNode => Boolean(n));
        if (!picked.length || picked.length !== selectedIdsBefore.length) throw new Error("请先选中要对齐的图层。");
        {
          let root = next.root;
          for (const node of picked) {
            assertEditable(node);
            const box = next.root.children.find(f => !!next.frameMeta?.[f.id] && findNode(f, node.id))?.frame
              ?? { x: 0, y: 0, width: next.canvas.width, height: next.canvas.height };
            const x = action.mode === "left"
              ? box.x + 24
              : action.mode === "center"
                ? Math.round(box.x + (box.width - node.frame.width) / 2)
                : action.mode === "right"
                  ? Math.round(box.x + box.width - node.frame.width - 24)
                  : node.frame.x;
            const y = action.mode === "top"
              ? box.y + 24
              : action.mode === "middle"
                ? Math.round(box.y + (box.height - node.frame.height) / 2)
                : action.mode === "bottom"
                  ? Math.round(box.y + box.height - node.frame.height - 24)
                  : node.frame.y;
            root = moveSubtree(root, subtreeFrames(node), x - node.frame.x, y - node.frame.y);
          }
          next = { ...next, root };
          affectedCount += picked.length;
          notes.push(`已将 ${picked.length} 个图层对齐`);
        }
      } else if (action.type === "update_frame") {
        const frames = next.root.children.filter((n) => Boolean(next.frameMeta?.[n.id]));
        const targetFrame = selectedIdsBefore.length > 0
          ? frames.find((f) => selectedIdsBefore.includes(f.id) || Boolean(findNode(f, selectedIdsBefore[0]!)))
          : frames.length === 1 ? frames[0] : undefined;
        if (frames.length && (!targetFrame || selectedIdsBefore.some(id => !findNode(targetFrame, id)))) {
          throw new Error("请先选中一个要修改的画板。");
        }
        if (targetFrame) {
          assertEditable(targetFrame);
          const nextW = action.width ?? targetFrame.frame.width;
          const nextH = action.height ?? targetFrame.frame.height;
          const root = updateNode(next.root, targetFrame.id, (cur) => ({
            ...(action.name ? { name: action.name } : {}),
            frame: { ...cur.frame, width: nextW, height: nextH },
          }));
          const prevMeta = next.frameMeta?.[targetFrame.id] ?? { backgroundColor: "#1F2937" };
          const frameMeta = {
            ...(next.frameMeta ?? {}),
            [targetFrame.id]: {
              ...prevMeta,
              ...(action.backgroundColor ? { backgroundColor: parseCssHexColor(action.backgroundColor, prevMeta.backgroundColor).hexRgb } : {}),
              ...(action.transparent !== undefined ? { transparent: action.transparent } : {}),
            },
          };
          next = { ...next, root, frameMeta };
          fitTargetBounds = boundsOfTopNodes(root.children.filter((n) => Boolean(frameMeta[n.id])));
          affectedCount += 1;
          notes.push(`已更新画板「${action.name ?? targetFrame.name}」规格`);
        } else {
          const nextW = action.width ?? next.canvas.width;
          const nextH = action.height ?? next.canvas.height;
          next = {
            ...next,
            canvas: {
              width: nextW,
              height: nextH,
              backgroundColor: action.backgroundColor
                ? parseCssHexColor(action.backgroundColor, next.canvas.backgroundColor).hexRgb
                : next.canvas.backgroundColor,
            },
            root: { ...next.root, frame: { ...next.root.frame, width: nextW, height: nextH } },
          };
          affectedCount += 1;
          notes.push(`已更新画布尺寸为 ${nextW}×${nextH}`);
        }
      } else if (action.type === "rename_layers") {
        const changes = previewRename(next.root, ["semantic", "button", "panel", "ref"]).filter(c => !locked.has(c.id));
        if (changes.length > 0) {
          const map = new Map(changes.map((c) => [c.id, c.to]));
          next = { ...next, root: applyNames(next.root, map) };
          affectedCount += changes.length;
          notes.push(`已规范化 ${changes.length} 个图层命名`);
        }
      }
    }

    const finalized = next.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    committedProject = finalized;
  }
  if (!affectedCount) return { executed: false, summary: "", affectedCount: 0 };
  signal?.throwIfAborted();
  commitCanvasResult(ctx, current, committedProject);

  if (nextSelection) ctx.select(nextSelection);
  if (fitTargetBounds) ctx.fitBounds?.(fitTargetBounds);

  const summary = notes.join("；") || (affectedCount > 0 ? `已应用 ${affectedCount} 处画布改动` : "");
  if (summary) {
    ctx.notify({ tone: "success", message: `${summary}（Ctrl+Z 可一步撤销）` });
  }
  const effectiveSelection = nextSelection ?? [...ctx.selection];
  return {
    executed: affectedCount > 0 || Boolean(createdFrameId),
    summary,
    createdFrameId,
    affectedCount,
    project: committedProject,
    selection: effectiveSelection,
  };
}

function parseRequestedResolution(prompt: string): { width: number; height: number } | undefined {
  const match = /(\d{3,4})\s*[xX×*]\s*(\d{3,4})/.exec(prompt);
  if (match) {
    return {
      width: clampDim(Number(match[1]), 240, 4096, 1280),
      height: clampDim(Number(match[2]), 240, 4096, 720),
    };
  }
  if (/竖屏|小游戏/.test(prompt)) return { width: 750, height: 1334 };
  if (/1080p|高清横屏/i.test(prompt)) return { width: 1920, height: 1080 };
  return undefined;
}

const COLOR_WORDS: Array<{ pattern: RegExp; hex: string; name: string }> = [
  { pattern: /金色|金黄|黄金/, hex: "#F59E0B", name: "金色" },
  { pattern: /红色|绯红|朱红|红/, hex: "#EF4444", name: "红色" },
  { pattern: /翠绿|绿色|翡翠|绿/, hex: "#10B981", name: "绿色" },
  { pattern: /天蓝|青色|蓝色|蓝/, hex: "#2563EB", name: "蓝色" },
  { pattern: /紫色|紫罗兰|紫/, hex: "#7C3AED", name: "紫色" },
  { pattern: /橙色|橘色|橙/, hex: "#EA580C", name: "橙色" },
  { pattern: /深蓝|暗黑|深色|黑/, hex: "#0F172A", name: "深色" },
  { pattern: /白色|纯白|白/, hex: "#FFFFFF", name: "白色" },
];

function extractColorFromText(text: string): { hex: string; name: string } | undefined {
  const hexMatch = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/.exec(text);
  if (hexMatch) {
    const parsed = parseCssHexColor(hexMatch[0]);
    return { hex: parsed.hexRgb, name: parsed.hexRgb };
  }
  return COLOR_WORDS.find((entry) => entry.pattern.test(text));
}

/** 无需外部密钥即可在本地执行 UI 生成、选中节点自然语言修改与开发规范问答。 */
export async function runLocalCanvasAgent(
  prompt: string,
  ctx: AiContext,
  signal?: AbortSignal,
): Promise<{ reply: string; execution: AgentExecutionResult }> {
  const trimmed = prompt.trim();
  const dims = parseRequestedResolution(trimmed);
  const isExplicitEdit =
    /(?:文字|文案|文本|标题|名字?)\s*(?:改成|设为|改为|换成)/.test(trimmed) ||
    /字号\s*(?:改成|设为|调成|调大|缩小)?\s*\d+/.test(trimmed) ||
    /对齐|居中|左对齐|右对齐|顶对齐|底对齐|规范.*命名|补齐.*命名|重命名/.test(trimmed) ||
    (/^(?:把|将)?(?:选中|当前)?(?:按钮|文本|文字|容器|面板|画板|背景|它)/.test(trimmed) && /(?:改成|设为|改为|换成|加粗|隐藏|显示)/.test(trimmed));

  // 1) 生成各类游戏界面 Frame（先排除明确的改字/改色/对齐指令，避免“把按钮文字改成进入冒险”误触生成整页）
  if (!isExplicitEdit) {
    if (/HUD|战斗|血条|技能栏/i.test(trimmed)) {
      const size = dims ?? { width: 1280, height: 720 };
      const { buildCombatHudFrameSpec } = await import("./canvas-presets");
      const spec = buildCombatHudFrameSpec(size.width, size.height);
      const execution = await applyCanvasAgentActions(ctx, [spec], signal);
      return {
        reply: `已在无限画布新建 **${spec.name}**（${spec.width}×${spec.height}），包含左上状态血盾条、顶部 BOSS 警示栏、波次时间与右下 4 枚九宫格技能按钮。所有节点均保留独立图层，支持 \`Ctrl+Z\` 撤销与五大引擎原生导出。`,
        execution,
      };
    }
    if (/工坊|经营|锻造|炼金|订单|背包|主城/.test(trimmed)) {
      const size = dims ?? { width: 1280, height: 720 };
      const { buildMagicWorkshopFrameSpec } = await import("./canvas-presets");
      const spec = buildMagicWorkshopFrameSpec(size.width, size.height);
      const execution = await applyCanvasAgentActions(ctx, [spec], signal);
      return {
        reply: `已在无限画布新建 **${spec.name}**（${spec.width}×${spec.height}），包含顶部资源栏、左侧分类导航、中间 3 张配方卡片及右侧一键交付订单栏。`,
        execution,
      };
    }
    if (/地图|关卡|章节|选关/.test(trimmed)) {
      const size = dims ?? { width: 1280, height: 720 };
      const { buildAdventureMapFrameSpec } = await import("./canvas-presets");
      const spec = buildAdventureMapFrameSpec(size.width, size.height);
      const execution = await applyCanvasAgentActions(ctx, [spec], signal);
      return {
        reply: `已在无限画布新建 **${spec.name}**（${spec.width}×${spec.height}），包含章节星数顶栏、4 个渐进式关卡节点（含 BOSS 关）与右侧出击详情抽屉。`,
        execution,
      };
    }
    if (/商城|商店|礼包|充值|特惠|弹窗|界面|画板|UI/i.test(trimmed) && /生成|建|做|加|创建|来一|画/.test(trimmed)) {
      const size = dims ?? (/竖屏/.test(trimmed) ? { width: 750, height: 1334 } : { width: 750, height: 1334 });
      const { buildPortraitShopFrameSpec } = await import("./canvas-presets");
      const spec = buildPortraitShopFrameSpec(size.width, size.height);
      const execution = await applyCanvasAgentActions(ctx, [spec], signal);
      return {
        reply: `已在无限画布新建 **${spec.name}**（${spec.width}×${spec.height}），含特惠主推卡、2×2 礼包网格及底部 5 项主导航按钮。`,
        execution,
      };
    }
  }

  // 2) 自然语言修改画布 / 选中节点 / 对齐 / 命名规范
  const picked = ctx.selection.filter((id) => id !== ctx.project.root.id);
  if (/对齐|居中|左对齐|右对齐|顶对齐|底对齐/.test(trimmed)) {
    if (picked.length === 0) {
      return {
        reply: "请先在画布或左侧图层树选中 1 个或多个图层，再让我帮你对齐。",
        execution: { executed: false, summary: "", affectedCount: 0 },
      };
    }
    const mode: AlignSelectedAction["mode"] = /左/.test(trimmed)
      ? "left"
      : /右/.test(trimmed)
        ? "right"
        : /顶|上/.test(trimmed)
          ? "top"
          : /底|下/.test(trimmed)
            ? "bottom"
            : "center";
    const execution = await applyCanvasAgentActions(ctx, [{ type: "align_selected", mode }], signal);
    return { reply: `已完成选中图层的对齐操作（${execution.summary}）。`, execution };
  }

  if (/规范.*命名|补齐.*命名|重命名/.test(trimmed)) {
    const execution = await applyCanvasAgentActions(ctx, [{ type: "rename_layers" }], signal);
    return {
      reply: execution.executed
        ? `已根据组件语义自动规范化图层名称（${execution.summary}）。`
        : "当前画布中的图层命名已经符合引擎导出规范，无需调整。",
      execution,
    };
  }

  const updatePatch: UpdateSelectedAction = { type: "update_selected" };
  let hasUpdatePatch = false;
  const quotedTextMatch = /(?:文字|文案|文本|标题|名字?)\s*(?:改成|设为|改为|换成)\s*[「"“]([^」"”\n]+)[」"”]/.exec(trimmed);
  const bareTextMatch = quotedTextMatch
    ? null
    : /(?:文字|文案|文本|标题|名字?)\s*(?:改成|设为|改为|换成)\s*([^,，;；。\n]+)/.exec(trimmed);
  const nextText = (quotedTextMatch?.[1] ?? bareTextMatch?.[1])?.trim();
  if (nextText) {
    updatePatch.text = nextText;
    hasUpdatePatch = true;
  }
  const fontSizeMatch = /字号\s*(?:改成|设为|调成|调大到|缩小到)?\s*(\d{1,3})/.exec(trimmed);
  if (fontSizeMatch) {
    updatePatch.fontSize = clampDim(Number(fontSizeMatch[1]), 10, 120, 18);
    hasUpdatePatch = true;
  }
  if (/加粗/.test(trimmed)) {
    updatePatch.bold = true;
    hasUpdatePatch = true;
  }
  if (/隐藏|不可见/.test(trimmed)) {
    updatePatch.visible = false;
    hasUpdatePatch = true;
  } else if (/显示出来|设为显示/.test(trimmed)) {
    updatePatch.visible = true;
    hasUpdatePatch = true;
  }
  const matchedColor = extractColorFromText(trimmed);
  if (matchedColor && /背景|底色|填充|按钮|框|画板|改成|换成|设为/.test(trimmed)) {
    if (/画板/.test(trimmed) && !/文字|字/.test(trimmed)) {
      const execution = await applyCanvasAgentActions(ctx, [{ type: "update_frame", backgroundColor: matchedColor.hex }], signal);
      return { reply: `已将画板背景色调整为 ${matchedColor.name}（${matchedColor.hex}）。`, execution };
    }
    const targetNode = picked[0] ? findNode(ctx.project.root, picked[0]) : undefined;
    const wantsTextColor =
      targetNode?.kind === "text" ||
      /字色|字体颜色|文字颜色|(?:文字|字体)\s*(?:改成|换成|设为)[^,，;；]*(?:金|红|绿|蓝|紫|橙|黑|白|色|#[0-9a-fA-F]{3,6})/.test(trimmed);
    if (wantsTextColor && !/按钮\s*(?:改成|换成|设为)/.test(trimmed)) {
      updatePatch.color = matchedColor.hex;
    } else {
      updatePatch.fill = matchedColor.hex;
    }
    hasUpdatePatch = true;
  }

  if (hasUpdatePatch) {
    if (picked.length === 0) {
      return {
        reply: "请先在画布中点选需要调整的节点（按钮、文本或容器），再告诉我想要修改的颜色或文案。",
        execution: { executed: false, summary: "", affectedCount: 0 },
      };
    }
    const execution = await applyCanvasAgentActions(ctx, [updatePatch], signal);
    return {
      reply: `已按你的要求更新选中图层（${execution.summary}），按 \`Ctrl+Z\` 可随时撤销。`,
      execution,
    };
  }

  if (dims && /画板|分辨率|改成|调整/.test(trimmed)) {
    const execution = await applyCanvasAgentActions(ctx, [{ type: "update_frame", width: dims.width, height: dims.height }], signal);
    return { reply: `已将当前画板尺寸调整为 ${dims.width}×${dims.height}。`, execution };
  }

  // 3) 图层结构分析 & 游戏 UI 开发问答兜底
  const allNodes = flattenNodes(ctx.project.root).filter((n) => n.id !== ctx.project.root.id);
  if (/点评|结构|命名|建议/.test(trimmed)) {
    const counts = { container: 0, button: 0, text: 0, image: 0 };
    for (const n of allNodes) counts[n.kind] += 1;
    const renameCount = previewRename(ctx.project.root, ["semantic", "button", "panel", "ref"]).length;
    const reply = allNodes.length === 0
      ? "当前画布还是空白状态。你可以直接点击上方 **「赛博机甲战斗 HUD」** 等 4 张卡片在自由画布一键生成界面，或拖入本地 `.psd` / `.png`。"
      : `当前共 **${allNodes.length}** 个图层（容器 ${counts.container}、按钮 ${counts.button}、图片 ${counts.image}、文本 ${counts.text}）。\n\n` +
        (renameCount > 0
          ? `发现 **${renameCount}** 个图层可按引擎规范补齐 \`btn_\` / \`panel_\` 前缀：可直接对我说“**规范图层命名**”或点击下方“补齐图层命名”。`
          : "当前所有图层命名都很规范，可直接按顶栏一键导出到目标游戏引擎。") +
        "\n\n若需继续微调，也可以直接发指令，例如：“**把按钮换成金色**” 或 “**居中对齐**”。";
    return { reply, execution: { executed: false, summary: "", affectedCount: 0 } };
  }

  if (/rules\.json/i.test(trimmed)) {
    return {
      reply: "不修改美术 PSD 时，可在 `.psd` 同级目录放置同名 `.rules.json`（如 `lobby.psd.rules.json`），按图层路径映射 `btn_` / `sp_ #20` / `@merge` / `keep_` 规则；导入时会自动叠加生效并支持后续增量更新。",
      execution: { executed: false, summary: "", affectedCount: 0 },
    };
  }
  if (/Unity|Cocos|Godot|Unreal|导出/i.test(trimmed)) {
    return {
      reply: "导出五大引擎前重点检查 3 项：\n1. **九宫格底框**：给可拉伸面板加上 `sp_ #上,右,下,左` 切片，避免放大变形；\n2. **按钮多态**：按钮节点或 `btn_` 组保留独立文字层与 `normal/pressed/hover/disabled`；\n3. **增量重导**：使用顶栏统一项目名导出后，再次导入对应插件会保留既有脚本与 UUID。",
      execution: { executed: false, summary: "", affectedCount: 0 },
    };
  }
  if (/换皮|回流/.test(trimmed)) {
    return {
      reply: SKIN_GUIDE,
      execution: { executed: false, summary: "", affectedCount: 0 },
    };
  }

  return {
    reply:
      "我可以帮你做两件事（支持 **Ctrl+Z** 一步撤销）：\n" +
      "1. **一句话生成界面画板**：试试说“生成赛博机甲战斗 HUD”、“生成竖屏 750×1334 特惠商城”或“生成魔幻工坊界面”；\n" +
      "2. **选中图层对话修改**：选中画布元素后说“把文字改成开始冒险”、“按钮换成金色”、“字号改成 20 并加粗”或“规范图层命名”。\n\n" +
      "如需接入你自己的 DeepSeek / OpenAI / Gemini / Ollama 模型进行开放式生成，点击右上角 **「AI 设置」** 填入 API Key 即可。",
    execution: { executed: false, summary: "", affectedCount: 0 },
  };
}
