import { assetPath, createNode, findNode, flattenNodes, safeFileStem, syncProjectScenes, type Rect, type StudioAsset, type StudioProject, type UiNode } from "../../model";
import { appendChild, insertBeside } from "../tree";
import { aspectSupported, aspectText } from "./images";

/* ==========================================================================
   AI 工具对项目的改动：都是纯函数（拿到当前项目、返回新项目），交给编辑器的 commit，一次调用 = 一个撤销步骤。
   图片 Blob 和预览地址、新资源的 id 都在调用前准备好，这里不产生随机数也没有副作用。
   ========================================================================== */

/** 一个资源被哪些节点用到（跨全部场景与可复用组件，含按钮状态图和位图字体）。非当前激活场景与组件使用带前缀的引用键，避免换皮误判独占覆盖。 */
export function assetUsers(project: StudioProject): Map<string, Set<string>> {
  const users = new Map<string, Set<string>>();
  const addRef = (assetId: string | undefined, refKey: string) => {
    if (!assetId) return;
    const set = users.get(assetId) ?? new Set<string>();
    set.add(refKey);
    users.set(assetId, set);
  };
  const { scenes, activeSceneId } = syncProjectScenes(project);
  for (const scene of scenes) {
    const isCurrent = scene.id === activeSceneId;
    for (const node of flattenNodes(scene.root)) {
      const refKey = isCurrent ? node.id : `scene:${scene.id}:${node.id}`;
      const ids = [node.assetId, node.textStyle?.fontAssetId, node.buttonStates?.pressedAssetId, node.buttonStates?.hoverAssetId, node.buttonStates?.disabledAssetId];
      for (const id of ids) addRef(id, refKey);
    }
  }
  for (const comp of project.components ?? []) {
    for (const node of flattenNodes(comp.root)) {
      const refKey = `component:${comp.id}:${node.id}`;
      const ids = [node.assetId, node.textStyle?.fontAssetId, node.buttonStates?.pressedAssetId, node.buttonStates?.hoverAssetId, node.buttonStates?.disabledAssetId];
      for (const id of ids) addRef(id, refKey);
    }
  }
  return users;
}

/** 项目的稳定作用域标识（跨多场景切换保持不变，仅在切换不同项目时变化）。 */
export function projectScopeId(project: StudioProject): string {
  return syncProjectScenes(project).scenes[0]!.root.id;
}

function withSyncedScenes(project: StudioProject): StudioProject {
  return project.scenes ? { ...project, ...syncProjectScenes(project) } : project;
}

/** 汇总项目全部场景与可复用组件内现存的所有节点 ID。 */
export function allProjectNodeIds(project: StudioProject): Set<string> {
  const ids = new Set<string>();
  for (const scene of syncProjectScenes(project).scenes) {
    for (const node of flattenNodes(scene.root)) ids.add(node.id);
  }
  for (const comp of project.components ?? []) {
    for (const node of flattenNodes(comp.root)) ids.add(node.id);
  }
  return ids;
}

/** 范围内（整个场景，或选中节点和它们的子节点）会显示出来的节点：自己和上级都没隐藏。 */
export function visibleNodes(project: StudioProject, scope: string[] | null): UiNode[] {
  const result: UiNode[] = [];
  const seen = new Set<string>();
  const wanted = scope ? new Set(scope) : null;
  const walk = (node: UiNode, hidden: boolean, inScope: boolean) => {
    for (const child of node.children) {
      const childHidden = hidden || !child.visible;
      const childInScope = inScope || !wanted || wanted.has(child.id);
      if (childInScope && !childHidden && !seen.has(child.id)) {
        seen.add(child.id);
        result.push(child);
      }
      walk(child, childHidden, childInScope);
    }
  };
  walk(project.root, false, !wanted);
  return result;
}

export type ImageUnit = {
  assetId: string;
  /** 给人看的名字（第一个用到它的节点名） */
  name: string;
  nodeIds: string[];
  /** 原图的像素尺寸 */
  width: number;
  height: number;
  mime: string;
};
export type SkippedImage = { name: string; reason: string };

/** 计算项目所有场景与当前根下被锁定（含祖先锁定继承）的节点 ID 集合（AUDIT-P2-09）。 */
export function effectiveLockedIds(project: StudioProject): Set<string> {
  const explicit = new Set(project.lockedIds ?? []);
  const out = new Set<string>();
  if (explicit.size === 0) return out;
  const walk = (node: UiNode, ancestorLocked: boolean) => {
    const locked = ancestorLocked || explicit.has(node.id);
    if (locked) out.add(node.id);
    for (const child of node.children) walk(child, locked);
  };
  for (const scene of syncProjectScenes(project).scenes) {
    walk(scene.root, false);
  }
  return out;
}

/**
 * 范围内所有带图片资源的节点（图片、按钮），相同资源合成一张；
 * 已锁定节点、长宽比超出 2:3 到 3:2、图片数据不可用的放进 skipped，并写明原因。
 */
export function collectImageUnits(project: StudioProject, scope: string[] | null): { units: ImageUnit[]; skipped: SkippedImage[] } {
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const lockedIds = effectiveLockedIds(project);
  const byAsset = new Map<string, ImageUnit>();
  const skipped: SkippedImage[] = [];
  const skippedAssets = new Set<string>();
  for (const node of visibleNodes(project, scope)) {
    if ((node.kind !== "image" && node.kind !== "button") || !node.assetId) continue;
    const asset = assets.get(node.assetId);
    if (!asset || asset.kind === "bitmap-font") continue;
    if (lockedIds.has(node.id)) {
      skipped.push({ name: node.name || asset.fileName, reason: "图层已锁定" });
      continue;
    }
    const existing = byAsset.get(asset.id);
    if (existing) {
      existing.nodeIds.push(node.id);
      continue;
    }
    if (skippedAssets.has(asset.id)) continue;
    const width = asset.width ?? Math.round(node.frame.width);
    const height = asset.height ?? Math.round(node.frame.height);
    const name = node.name || asset.fileName;
    if (!asset.blob && !asset.previewUrl) {
      skipped.push({ name, reason: "图片数据不可用" });
      skippedAssets.add(asset.id);
    } else if (!aspectSupported(width, height)) {
      skipped.push({ name, reason: `长宽比 ${aspectText(width, height)}，超出 2:3 到 3:2` });
      skippedAssets.add(asset.id);
    } else {
      byAsset.set(asset.id, { assetId: asset.id, name, nodeIds: [node.id], width, height, mime: asset.mimeType });
    }
  }
  return { units: [...byAsset.values()], skipped };
}

export function mapTree(node: UiNode, fn: (node: UiNode) => UiNode): UiNode {
  const children = node.children.map((child) => mapTree(child, fn));
  const changed = children.some((child, index) => child !== node.children[index]);
  return fn(changed ? { ...node, children } : node);
}

function withoutHash(asset: StudioAsset): StudioAsset {
  const { contentHash: _hash, ...rest } = asset;
  return rest;
}

/** 新旧文件名：保持原来的扩展名，名字后面加后缀。 */
function suffixed(fileName: string, suffix: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? `${fileName.slice(0, dot)}${suffix}${fileName.slice(dot)}` : `${fileName}${suffix}`;
}

export type Replacement = {
  assetId: string;
  /** 要换图的节点 */
  nodeIds: string[];
  blob: Blob;
  previewUrl: string;
  mime: string;
  width: number;
  height: number;
  /** 资源被范围外的节点共用时，改成这个新资源给范围内的节点用（调用前生成好 id） */
  newId: string;
  suffix: string;
};

/**
 * 换皮写回：资源只被范围内的节点用到，就在原资源上换图（id、文件名、路径不变，Cocos 里再次导入对得上）；
 * 范围外还有节点在用，就另存一个新资源给范围内的节点，范围外的不动。节点的位置、尺寸、锚点一概不碰。
 */
export function replaceInPlace(project: StudioProject, replacements: Replacement[]): StudioProject {
  const lockedIds = effectiveLockedIds(project);
  const users = assetUsers(project);
  let assets = project.assets;
  const remap = new Map<string, string>();
  for (const r of replacements) {
    const allowedNodeIds = r.nodeIds.filter((id) => !lockedIds.has(id));
    if (allowedNodeIds.length === 0) continue;
    const old = assets.find((asset) => asset.id === r.assetId);
    if (!old) continue;
    const all = users.get(r.assetId) ?? new Set<string>();
    const exclusive = [...all].every((id) => allowedNodeIds.includes(id));
    if (exclusive) {
      assets = assets.map((asset) => (asset.id === r.assetId ? { ...withoutHash(asset), blob: r.blob, previewUrl: r.previewUrl, mimeType: r.mime, width: r.width, height: r.height } : asset));
    } else {
      const fileName = suffixed(old.fileName, r.suffix);
      assets = [...assets, { ...withoutHash(old), id: r.newId, fileName, relativePath: assetPath(fileName, r.newId), blob: r.blob, previewUrl: r.previewUrl, mimeType: r.mime, width: r.width, height: r.height, source: "manual" }];
      for (const nodeId of allowedNodeIds) remap.set(nodeId, r.newId);
    }
  }
  if (remap.size === 0) return { ...project, assets };
  const nextRoot = mapTree(project.root, (node) => (remap.has(node.id) ? { ...node, assetId: remap.get(node.id)! } : node));
  return withSyncedScenes({ ...project, assets, root: nextRoot });
}

/** 新资源：从一张图片 Blob 生成（名字、尺寸、预览地址都已知）。 */
export function newAsset(id: string, fileName: string, blob: Blob, previewUrl: string, width: number, height: number): StudioAsset {
  return { id, fileName, relativePath: assetPath(fileName, id), mimeType: blob.type || "image/png", width, height, source: "manual", blob, previewUrl };
}

/** 把一个节点的图换成新资源（抠图、放大）：节点的位置和尺寸不变；已锁定节点不改写；旧资源没人用了就从资源列表里去掉。 */
export function swapNodeAsset(project: StudioProject, nodeId: string, asset: StudioAsset): StudioProject {
  if (effectiveLockedIds(project).has(nodeId)) return project;
  const node = findNode(project.root, nodeId);
  if (!node) return project;
  const old = node.assetId;
  const rawNext: StudioProject = { ...project, assets: [...project.assets, asset], root: mapTree(project.root, (item) => (item.id === nodeId ? { ...item, assetId: asset.id } : item)) };
  const next = withSyncedScenes(rawNext);
  if (old && !assetUsers(next).has(old)) return { ...next, assets: next.assets.filter((item) => item.id !== old) };
  return next;
}

/** 给按钮写入状态图（按下 / 悬停 / 禁用）；已锁定节点不改写。 */
export function setButtonStates(project: StudioProject, nodeId: string, states: { pressed?: StudioAsset; hover?: StudioAsset; disabled?: StudioAsset }): StudioProject {
  if (effectiveLockedIds(project).has(nodeId)) return project;
  const node = findNode(project.root, nodeId);
  if (!node || node.kind !== "button") return project;
  const added = [states.pressed, states.hover, states.disabled].filter((asset): asset is StudioAsset => !!asset);
  const buttonStates = {
    ...node.buttonStates,
    ...(states.pressed ? { pressedAssetId: states.pressed.id } : {}),
    ...(states.hover ? { hoverAssetId: states.hover.id } : {}),
    ...(states.disabled ? { disabledAssetId: states.disabled.id } : {}),
  };
  return withSyncedScenes({ ...project, assets: [...project.assets, ...added], root: mapTree(project.root, (item) => (item.id === nodeId ? { ...item, buttonStates } : item)) });
}

export type LayerSpec = { name: string; asset: StudioAsset; frame: Rect };

/**
 * 拆图层写回：在原图旁边放一个以原图命名的新分组，里面是裁出来的图片节点，位置和尺寸与原图上的位置对应。
 * 原图在画布上（originId）就保持不动（可选隐藏；若原图已锁定则不隐藏）；原图是上传的（origin.node），就一起放进画布。
 */
export function addLayerGroup(
  project: StudioProject,
  spec: { groupId: string; groupName: string; frame: Rect; layers: Array<LayerSpec & { nodeId: string }>; originId?: string; upload?: { node: UiNode; asset: StudioAsset }; hideOrigin: boolean },
): StudioProject {
  const lockedIds = effectiveLockedIds(project);
  const children: UiNode[] = spec.layers.map((layer) => ({ ...createNode("image"), id: layer.nodeId, name: layer.name, assetId: layer.asset.id, frame: layer.frame }));
  const group: UiNode = { ...createNode("container"), id: spec.groupId, name: spec.groupName, frame: spec.frame, children };
  const assets = [...project.assets, ...(spec.upload ? [spec.upload.asset] : []), ...spec.layers.map((layer) => layer.asset)];
  let root = project.root;
  if (spec.upload) {
    const origin = { ...spec.upload.node, visible: !spec.hideOrigin };
    root = appendChild(root, root.id, origin);
    root = appendChild(root, root.id, group);
  } else if (spec.originId && findNode(root, spec.originId)) {
    if (spec.hideOrigin && !lockedIds.has(spec.originId)) root = mapTree(root, (node) => (node.id === spec.originId ? { ...node, visible: false } : node));
    root = insertBeside(root, spec.originId, group, "after");
  } else {
    root = appendChild(root, root.id, group);
  }
  return withSyncedScenes({ ...project, assets, root });
}

/** 译文写进项目的多语言文本表：接收所有场景与组件中仍存在的节点（防止翻译轮询期间切换场景丢弃译文）；已有的同语言译文按节点合并。 */
export function mergeTranslations(project: StudioProject, langs: Record<string, Record<string, string>>): StudioProject {
  const ids = allProjectNodeIds(project);
  const table: Record<string, Record<string, string>> = { ...(project.i18n?.langs ?? {}) };
  for (const [lang, texts] of Object.entries(langs)) {
    const kept = Object.fromEntries(Object.entries(texts).filter(([id, text]) => ids.has(id) && typeof text === "string" && text !== ""));
    if (Object.keys(kept).length === 0) continue;
    table[lang] = { ...(table[lang] ?? {}), ...kept };
  }
  return { ...project, i18n: { langs: table } };
}

/** 重名加序号：name、name_2、name_3。 */
export function uniqueNames(names: string[]): string[] {
  const used = new Map<string, number>();
  return names.map((raw) => {
    const name = safeFileStem(raw) || "layer";
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return count > 1 ? `${name}_${count}` : name;
  });
}
