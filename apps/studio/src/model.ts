import { UIIR_VERSION, type ImportSource, type NodeKind, type Rect, type UiAsset, type UiNode, type UiProject, type UiTextStyle } from "@cocos-ui-studio/uiir";

export type { ImportSource, NodeKind, Rect, UiAsset, UiNode, UiProject, UiTextStyle } from "@cocos-ui-studio/uiir";

export interface StudioAsset extends UiAsset {
  /** 仅在浏览器内存在，导出 UIIR 时会剥离。 */
  blob?: Blob;
  /** 位图字体的图集 PNG（对应 texturePath）。 */
  textureBlob?: Blob;
  previewUrl?: string;
}

/** 多语言文本表：语言名 → 节点 id → 译文。原文始终是节点自己的 text。 */
export interface ProjectI18n {
  langs: Record<string, Record<string, string>>;
}

/** 项目里的声音资源（配音、音效、上传音频；只在工作副本与项目归档中保存，不进 Cocos UIIR v2）。 */
export interface StudioAudio {
  id: string;
  name: string;
  fileName: string;
  mimeType: string;
  kind?: "sfx" | "voice" | "music" | "upload";
  durationSec?: number;
  createdAt: number;
  blob?: Blob;
  previewUrl?: string;
}

export type CanvasMode = "freeform" | "fixed";

export interface StudioFrameMeta {
  backgroundColor: string;
  transparent?: boolean;
  presetLabel?: string;
}

export interface StudioScene {
  id: string;
  name: string;
  canvas: UiProject["canvas"];
  root: UiNode;
  lockedIds?: string[];
  canvasMode?: CanvasMode;
  frameMeta?: Record<string, StudioFrameMeta>;
}

export interface StudioComponentDef {
  id: string;
  name: string;
  root: UiNode;
  createdAt: number;
}

export interface StudioAnnotation {
  id: string;
  nodeId: string;
  author: string;
  text: string;
  resolved?: boolean;
  createdAt: number;
}

export type AnimationLoopMode = "loop" | "pingpong" | "once";

export interface StudioAnimationFrame {
  id: string;
  name: string;
  width: number;
  height: number;
  blob: Blob;
  previewUrl?: string;
}

export interface StudioAnimation {
  id: string;
  name: string;
  fps: number;
  loop: AnimationLoopMode;
  width: number;
  height: number;
  frames: StudioAnimationFrame[];
  plist?: string;
  createdAt: number;
}

export interface StudioProject extends Omit<UiProject, "assets"> {
  assets: StudioAsset[];
  /**
   * 多语言文本表（AI 翻译的结果）。只存在于本机项目库和云端副本里：
   * toUiProject 会把它去掉，所以项目包（uiir.json）和 Cocos 扩展看不到它，老项目没有这个字段也照常打开。
   */
  i18n?: ProjectI18n;
  /** 声音资源：只在工作副本与云端副本保存，导出 UIIR 时剥离。 */
  audios?: StudioAudio[];
  /** 当前场景已锁定的节点 id 列表（仅 Studio 工作副本保存，导出 UIIR 时剥离）。 */
  lockedIds?: string[];
  /** 多场景集合（仅 Studio 工作副本保存，导出 UIIR 时剥离）。 */
  scenes?: StudioScene[];
  /** 当前激活的场景 id。 */
  activeSceneId?: string;
  /** 可复用组件定义库（仅 Studio 工作副本保存，导出 UIIR 时剥离）。 */
  components?: StudioComponentDef[];
  /** 节点 id → StudioComponentDef.id 的实例关联。 */
  componentInstances?: Record<string, string>;
  /** 绑定到具体图层节点的协作批注（仅 Studio 工作副本保存，导出 UIIR 时剥离）。 */
  annotations?: StudioAnnotation[];
  /** 序列帧动画资产库（仅 Studio 工作副本、.assetclean.zip 与云端副本保存，导出 UIIR 时剥离）。 */
  animations?: StudioAnimation[];
  /** 节点 id → StudioAnimation.id 的帧动画绑定（导出 UIIR 时剥离）。 */
  nodeAnimations?: Record<string, string>;
  /** 画布模式：freeform 为无限自由画布，fixed/缺省为传统单画板（导出 UIIR 时剥离）。 */
  canvasMode?: CanvasMode;
  /** 自由画布内画板容器（Frame）的规格与背景（导出 UIIR 时剥离）。 */
  frameMeta?: Record<string, StudioFrameMeta>;
}

export interface PsdImportResult {
  project: StudioProject;
  warnings: string[];
}

export function createId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `${prefix}-${uuid ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`}`;
}

export function createRoot(width: number, height: number): UiNode {
  return {
    id: createId("root"),
    name: "Canvas",
    kind: "container",
    frame: { x: 0, y: 0, width, height },
    visible: true,
    opacity: 1,
    source: "manual",
    children: [],
  };
}

export function createProject(
  name: string,
  width = 1280,
  height = 720,
  options?: { canvasMode?: CanvasMode },
): StudioProject {
  return {
    format: "cocos-ui-studio/uiir",
    version: UIIR_VERSION,
    name,
    canvas: { width, height, backgroundColor: "#1f2937" },
    assets: [],
    root: createRoot(width, height),
    ...(options?.canvasMode ? { canvasMode: options.canvasMode } : {}),
  };
}

export function createFreeformProject(name = "新项目", defaultWidth = 1280, defaultHeight = 720): StudioProject {
  return createProject(name, defaultWidth, defaultHeight, { canvasMode: "freeform" });
}

/** 当前场景的编辑结果保存在项目顶层，切换场景前写回场景列表。 */
export function syncProjectScenes(project: StudioProject): { scenes: StudioScene[]; activeSceneId: string } {
  const current: Omit<StudioScene, "id" | "name"> = {
    canvas: project.canvas,
    root: project.root,
    lockedIds: project.lockedIds,
    ...(project.canvasMode ? { canvasMode: project.canvasMode } : {}),
    ...(project.frameMeta ? { frameMeta: project.frameMeta } : {}),
  };
  const stored = project.scenes;
  if (!stored?.length) {
    const activeSceneId = project.activeSceneId ?? "scene-main";
    return { activeSceneId, scenes: [{ id: activeSceneId, name: "主场景", ...current }] };
  }
  const active = stored.find((scene) => scene.id === project.activeSceneId) ?? stored[0]!;
  return {
    activeSceneId: active.id,
    scenes: stored.map((scene) => (scene === active ? { ...scene, ...current } : scene)),
  };
}

export function createNode(kind: NodeKind, source: ImportSource = "manual"): UiNode {
  const defaults: Record<NodeKind, Pick<UiNode, "name" | "frame" | "text" | "textStyle">> = {
    container: { name: "Container", frame: { x: 80, y: 80, width: 240, height: 160 } },
    image: { name: "Image", frame: { x: 80, y: 80, width: 180, height: 120 } },
    text: {
      name: "Text",
      frame: { x: 80, y: 80, width: 240, height: 48 },
      text: "标题文字",
      textStyle: { fontSize: 28, color: "#ffffff", horizontalAlign: "left", verticalAlign: "center" },
    },
    button: {
      name: "Button",
      frame: { x: 80, y: 80, width: 180, height: 64 },
      text: "按钮",
      textStyle: { fontSize: 24, color: "#ffffff", horizontalAlign: "center", verticalAlign: "center" },
    },
  };
  const preset = defaults[kind];
  return {
    id: createId("node"),
    kind,
    name: preset.name,
    frame: preset.frame,
    visible: true,
    opacity: 1,
    source,
    ...(preset.text ? { text: preset.text } : {}),
    ...(preset.textStyle ? { textStyle: preset.textStyle } : {}),
    children: [],
  };
}

export function findNode(node: UiNode, id: string): UiNode | undefined {
  if (node.id === id) {
    return node;
  }
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export type NodeUpdate = Partial<UiNode> | ((node: UiNode) => Partial<UiNode>);

export const DEFAULT_TEXT_STYLE: UiTextStyle = {
  fontSize: 24,
  color: "#ffffff",
  horizontalAlign: "center",
  verticalAlign: "center",
};

/** 基于节点最新 textStyle 进行函数式合并，避免连续快速点击样式按钮时因闭包陈旧互相覆盖（BETA-P1-07）。 */
export function patchNodeTextStyle(
  node: UiNode,
  updater: (current: UiTextStyle) => UiTextStyle,
): Partial<UiNode> {
  const base: UiTextStyle = node.textStyle ?? { ...DEFAULT_TEXT_STYLE };
  return { textStyle: updater(base) };
}

export function updateNode(node: UiNode, id: string, update: NodeUpdate): UiNode {
  if (node.id === id) {
    const patch = typeof update === "function" ? update(node) : update;
    const next: UiNode = { ...node, ...patch, children: patch.children ?? node.children };
    // 语义切换时传入 undefined 代表显式清理，不能把不合法字段留在 UIIR 内存模型中。
    for (const field of ["assetId", "text", "textStyle"] as const) {
      if (Object.hasOwn(patch, field) && patch[field] === undefined) {
        delete next[field];
      }
    }
    if (next.kind !== "image" && next.kind !== "button") {
      delete next.assetId;
    }
    if (next.kind !== "button") {
      delete next.buttonStates;
    }
    if (next.kind !== "text" && next.kind !== "button") {
      delete next.text;
      delete next.textStyle;
    }
    return next;
  }
  return { ...node, children: node.children.map((child) => updateNode(child, id, update)) };
}

export function appendToRoot(project: StudioProject, node: UiNode): StudioProject {
  return { ...project, root: { ...project.root, children: [...project.root.children, node] } };
}

export function flattenNodes(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(flattenNodes)];
}

/** 平铺渲染与节点切图共享祖先显隐与不透明度，透明图层仍可选中编辑。 */
export function inheritedAppearance(root: UiNode) {
  const hiddenByParent = new Set<string>();
  const opacity = new Map<string, number>();
  const visit = (node: UiNode, hidden: boolean, alpha: number) => {
    if (hidden) hiddenByParent.add(node.id);
    const value = alpha * node.opacity;
    if (value !== 1) opacity.set(node.id, value);
    for (const child of node.children) visit(child, hidden || !node.visible, value);
  };
  visit(root, false, 1);
  return { hiddenByParent, opacity };
}

function shiftNodeTree(node: UiNode, dx: number, dy: number, parentOpacity = 1): UiNode {
  return {
    ...node,
    opacity: parentOpacity * node.opacity,
    frame: {
      ...node.frame,
      x: node.frame.x + dx,
      y: node.frame.y + dy,
    },
    children: node.children.map((child) => shiftNodeTree(child, dx, dy)),
  };
}

export function resolveExportProject(project: StudioProject, preferredFrameId?: string): StudioProject {
  if (project.canvasMode !== "freeform" && !preferredFrameId) {
    return project;
  }
  const meta = project.frameMeta;
  const visibleTopFrames = project.root.children.filter((node) => node.visible && Boolean(meta?.[node.id]));
  const visibleLooseNodes = project.root.children.filter((node) => node.visible && !meta?.[node.id]);

  let targetFrame: UiNode | undefined;
  if (preferredFrameId && meta) {
    targetFrame = project.root.children.find(
      (node) => Boolean(meta[node.id]) && (node.id === preferredFrameId || Boolean(findNode(node, preferredFrameId))),
    );
  } else if (visibleTopFrames.length === 1 && visibleLooseNodes.length === 0) {
    targetFrame = visibleTopFrames[0];
  }

  if (targetFrame) {
    const width = Math.max(16, Math.round(targetFrame.frame.width));
    const height = Math.max(16, Math.round(targetFrame.frame.height));
    const dx = -Math.round(targetFrame.frame.x);
    const dy = -Math.round(targetFrame.frame.y);
    const rawBg = meta?.[targetFrame.id]?.backgroundColor ?? project.canvas.backgroundColor;
    const backgroundColor = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(rawBg) ? rawBg : "#1f2937";
    // 提取画板时会移除外层容器，只将它的透明度合入直接子节点一次。
    const children = targetFrame.children.map((child) => shiftNodeTree(child, dx, dy, targetFrame.opacity));
    return {
      ...project,
      canvasMode: "fixed",
      frameMeta: undefined,
      canvas: {
        width, height,
        backgroundColor: meta?.[targetFrame.id]?.transparent ? backgroundColor.slice(0, 7) + "00" : backgroundColor,
      },
      root: {
        ...project.root,
        name: targetFrame.name || project.root.name,
        frame: { x: 0, y: 0, width, height },
        children,
      },
    };
  }

  const visibleNodes: UiNode[] = [];
  const collectVisible = (list: readonly UiNode[]) => {
    for (const node of list) {
      if (!node.visible) continue;
      visibleNodes.push(node);
      if (node.children.length > 0) collectVisible(node.children);
    }
  };
  collectVisible(project.root.children);
  if (visibleNodes.length === 0) {
    return { ...project, canvasMode: "fixed", frameMeta: undefined };
  }

  const minX = Math.min(...visibleNodes.map((n) => n.frame.x));
  const minY = Math.min(...visibleNodes.map((n) => n.frame.y));
  const maxX = Math.max(...visibleNodes.map((n) => n.frame.x + n.frame.width));
  const maxY = Math.max(...visibleNodes.map((n) => n.frame.y + n.frame.height));
  const dx = -Math.round(minX);
  const dy = -Math.round(minY);
  const width = Math.max(16, Math.round(maxX - minX));
  const height = Math.max(16, Math.round(maxY - minY));
  return {
    ...project,
    canvasMode: "fixed",
    frameMeta: undefined,
    canvas: { ...project.canvas, width, height },
    root: {
      ...project.root,
      frame: { x: 0, y: 0, width, height },
      children: project.root.children.map((child) => shiftNodeTree(child, dx, dy)),
    },
  };
}

export function toUiProject(project: StudioProject): UiProject {
  const {
    i18n: _i18n,
    audios: _audios,
    lockedIds: _lockedIds,
    scenes: _scenes,
    activeSceneId: _activeSceneId,
    components: _components,
    componentInstances: _componentInstances,
    annotations: _annotations,
    animations: _animations,
    nodeAnimations: _nodeAnimations,
    canvasMode: _canvasMode,
    frameMeta: _frameMeta,
    ...rest
  } = project;
  return {
    ...rest,
    assets: project.assets.map(({ blob: _blob, textureBlob: _textureBlob, previewUrl: _previewUrl, ...asset }) => asset),
  };
}

export function safeFileStem(name: string): string {
  const stem = name.replace(/\.[^/.]+$/, "").trim();
  return (stem || "ui-project").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80);
}

export function assetPath(fileName: string, identity: string): string {
  const safeName = fileName.replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+/, "") || "asset.png";
  const safeIdentity = identity.replace(/[^a-zA-Z0-9_-]+/g, "-") || "asset";
  return `assets/${safeIdentity}-${safeName}`;
}
