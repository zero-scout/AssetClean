import { useCallback, useMemo, useRef, useState } from "react";
import { accountName, useAccount } from "../account/api";
import type { CodeImportResult } from "../engines/code";
import { createId, createNode, createRoot, findNode, flattenNodes, syncProjectScenes, updateNode, type CanvasMode, type NodeKind, type NodeUpdate, type Rect, type StudioAnnotation, type StudioComponentDef, type StudioFrameMeta, type StudioProject, type StudioScene, type UiNode } from "../model";
import type { IconName } from "../ui/Icon";
import type { EditorProps } from "./Editor";
import { appendChild, cloneSubtree, insertBeside, isInSubtree, moveSubtree, nextFrameOrigin, removeNode, reorder, subtreeFrames } from "./tree";

export const KINDS: Array<{ value: NodeKind; label: string; icon: IconName }> = [
  { value: "image", label: "图片", icon: "image" },
  { value: "text", label: "文本", icon: "text" },
  { value: "button", label: "按钮", icon: "button" },
  { value: "container", label: "容器", icon: "container" },
];
export const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();
export const EMPTY_FRAME_META: Readonly<Record<string, StudioFrameMeta>> = {};

export function findContainingTopFrame(
  root: UiNode,
  frameMeta: Readonly<Record<string, StudioFrameMeta>>,
  nodeId: string,
): UiNode | undefined {
  for (const child of root.children) {
    if (!frameMeta[child.id]) continue;
    if (child.id === nodeId || findNode(child, nodeId)) return child;
  }
  return undefined;
}

export function reparentNodesToFrames(
  root: UiNode,
  frameMeta: Record<string, StudioFrameMeta> | undefined,
  movedTopIds: readonly string[],
): UiNode {
  if (!frameMeta || movedTopIds.length === 0) return root;
  let tree = root;
  for (const id of movedTopIds) {
    if (frameMeta[id]) continue;
    let parent: UiNode | undefined;
    if (tree.children.some((c) => c.id === id)) parent = tree;
    else parent = tree.children.find((top) => Boolean(frameMeta[top.id]) && top.children.some((c) => c.id === id));
    if (!parent) continue;
    const node = parent.children.find((c) => c.id === id);
    if (!node) continue;
    const cx = node.frame.x + node.frame.width / 2;
    const cy = node.frame.y + node.frame.height / 2;
    const targetFrame = [...tree.children]
      .reverse()
      .find(
        (c) =>
          Boolean(frameMeta[c.id]) &&
          c.visible &&
          cx >= c.frame.x &&
          cx <= c.frame.x + c.frame.width &&
          cy >= c.frame.y &&
          cy <= c.frame.y + c.frame.height,
      );
    if (targetFrame && parent.id !== targetFrame.id) {
      tree = appendChild(removeNode(tree, id), targetFrame.id, node);
    } else if (!targetFrame && Boolean(frameMeta[parent.id])) {
      const stripped = removeNode(tree, id);
      tree = { ...stripped, children: [...stripped.children, node] };
    }
  }
  return tree;
}

export type DropZone = "above" | "below" | "inside";

export function kindIcon(kind: NodeKind): IconName {
  return KINDS.find((item) => item.value === kind)?.icon ?? "container";
}

export function useEditorDocument({
  project, setProject, onNotice, checkpoint, onCodeImported, onNodeCreated, onInspectorEdit,
}: Pick<EditorProps, "project" | "setProject" | "onNotice"> & {
  checkpoint: () => void;
  onCodeImported: () => void;
  onNodeCreated: () => void;
  onInspectorEdit: () => void;
}) {
  const { user } = useAccount();
  // 选中的是一组节点；selectedId 是最后选的那个（属性面板、拉角改尺寸用它）
  const [selection, setSelection] = useState<string[]>(() => {
    const id = project.root.children.at(-1)?.id;
    return id ? [id] : [];
  });
  const selectedId = selection.at(-1);
  const setSelectedId = useCallback((id?: string) => {
    setSelection((current) => {
      if (!id) return current.length === 0 ? current : [];
      return current.length === 1 && current[0] === id ? current : [id];
    });
  }, []);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const clipboard = useRef<UiNode[]>([]);
  const pasteCount = useRef(0);
  const projectRef = useRef(project);
  projectRef.current = project;
  const { width: canvasWidth, height: canvasHeight } = project.canvas;
  const isFreeform = project.canvasMode === "freeform";
  const frameMeta = project.frameMeta ?? EMPTY_FRAME_META;
  const selected = useMemo(() => (selectedId ? findNode(project.root, selectedId) : undefined), [project.root, selectedId]);
  const multi = selection.length > 1;
  const selectionSet = useMemo(() => (selection.length > 0 ? new Set(selection) : EMPTY_STRING_SET), [selection]);
  const topLevelTargets = useMemo(() => topLevel(project.root, selection), [project.root, selection]);
  const multiBounds = useMemo(() => (multi ? boundsOf(topLevelTargets) : undefined), [multi, topLevelTargets]);
  // UIIR 的 children 顺序就是渲染顺序：越靠后越在上层（与 Cocos 一致）。
  const canvasNodes = useMemo(() => flattenNodes(project.root).slice(1), [project.root]);
  const { scenes, activeSceneId } = useMemo(() => syncProjectScenes(project), [project]);
  const activeScene = useMemo(() => scenes.find((scene) => scene.id === activeSceneId), [scenes, activeSceneId]);
  const lockedSet = useMemo(
    () => (project.lockedIds && project.lockedIds.length > 0 ? new Set(project.lockedIds) : EMPTY_STRING_SET),
    [project.lockedIds],
  );
  const lockedEffectiveIds = useMemo(
    () => (lockedSet.size === 0 ? EMPTY_STRING_SET : computeEffectiveLocked(project.root, lockedSet)),
    [project.root, lockedSet],
  );
  const annotations = project.annotations ?? [];
  const unresolvedAnnoByNode = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of annotations) {
      if (!item.resolved) map.set(item.nodeId, (map.get(item.nodeId) ?? 0) + 1);
    }
    return map;
  }, [annotations]);
  const unresolvedAnnoTotal = useMemo(
    () => annotations.filter((item) => !item.resolved).length,
    [annotations],
  );

  function addAnnotation(nodeId: string, text: string) {
    const clean = text.trim();
    if (!clean) return;
    const item: StudioAnnotation = {
      id: createId("anno"),
      nodeId,
      author: user ? accountName(user) : "本机用户",
      text: clean,
      resolved: false,
      createdAt: Date.now(),
    };
    checkpoint();
    setProject((current) => (current ? { ...current, annotations: [item, ...(current.annotations ?? [])] } : current));
  }

  function toggleAnnotationResolved(id: string) {
    checkpoint();
    setProject((current) =>
      current
        ? {
            ...current,
            annotations: (current.annotations ?? []).map((item) =>
              item.id === id ? { ...item, resolved: !item.resolved } : item,
            ),
          }
        : current,
    );
  }

  function deleteAnnotation(id: string) {
    checkpoint();
    setProject((current) =>
      current
        ? {
            ...current,
            annotations: (current.annotations ?? []).filter((item) => item.id !== id),
          }
        : current,
    );
  }

  function insertImportedCode(result: CodeImportResult) {
    if (result.nodes.length === 0) {
      onNotice({ tone: "error", message: "代码里没有可插入画布的节点。" });
      return;
    }
    const hydratedAssets = result.assets.map((asset) =>
      !asset.previewUrl && asset.blob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? { ...asset, previewUrl: URL.createObjectURL(asset.blob) }
        : asset,
    );
    checkpoint();
    setProject((current) =>
      current
        ? {
            ...current,
            assets: [...current.assets, ...hydratedAssets],
            root: { ...current.root, children: [...current.root.children, ...result.nodes] },
          }
        : current,
    );
    setSelection(result.nodes.map((node) => node.id));
    onCodeImported();
    const warnSuffix = result.warnings.length > 0 ? `（${result.warnings[0]}）` : "";
    onNotice({ tone: "success", message: `已从 ${result.format.toUpperCase()} 导入 ${result.nodes.length} 个节点到画布${warnSuffix}。` });
  }

  function notifyLocked() {
    onNotice({ tone: "error", message: "选中的节点已锁定，按 Ctrl+Shift+L 解锁。" });
  }

  function switchScene(sceneId: string) {
    if (sceneId === activeSceneId || !scenes.some((scene) => scene.id === sceneId)) return;
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const { scenes: synced } = syncProjectScenes(current);
      const picked = synced.find((item) => item.id === sceneId);
      if (!picked) return current;
      return {
        ...current,
        scenes: synced,
        activeSceneId: picked.id,
        canvas: picked.canvas,
        root: picked.root,
        lockedIds: picked.lockedIds,
        canvasMode: picked.canvasMode,
        frameMeta: picked.frameMeta,
      };
    });
    setSelection([]);
  }

  function selectAnnotationNode(nodeId: string) {
    if (!findNode(project.root, nodeId)) {
      const scene = scenes.find((item) => findNode(item.root, nodeId));
      if (!scene) return;
      switchScene(scene.id);
    }
    setSelectedId(nodeId);
  }

  function addScene() {
    checkpoint();
    const nextScene: StudioScene = {
      id: createId("scene"),
      name: `场景 ${scenes.length + 1}`,
      canvas: { ...project.canvas },
      root: createRoot(project.canvas.width, project.canvas.height),
      ...(project.canvasMode ? { canvasMode: project.canvasMode } : {}),
    };
    setProject((current) => {
      if (!current) return current;
      const { scenes: synced } = syncProjectScenes(current);
      return {
        ...current,
        scenes: [...synced, nextScene],
        activeSceneId: nextScene.id,
        canvas: nextScene.canvas,
        root: nextScene.root,
        lockedIds: undefined,
        canvasMode: nextScene.canvasMode,
        frameMeta: undefined,
      };
    });
    setSelection([]);
    onNotice({ tone: "success", message: `已新建并切换到「${nextScene.name}」。` });
  }

  function renameScene(sceneId: string, rawName: string) {
    const clean = rawName.trim();
    if (!clean) return;
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const { scenes: synced, activeSceneId: currentActiveId } = syncProjectScenes(current);
      const renamed = synced.map((item) => (item.id === sceneId ? { ...item, name: clean } : item));
      return { ...current, scenes: renamed, activeSceneId: currentActiveId };
    });
  }

  function deleteScene(sceneId: string) {
    const removed = scenes.find((item) => item.id === sceneId);
    if (!removed || scenes.length <= 1) return;
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const { scenes: synced, activeSceneId: currentActiveId } = syncProjectScenes(current);
      if (synced.length <= 1) return current;
      const remaining = synced.filter((item) => item.id !== sceneId);
      const nextActive = remaining.find((item) => item.id === currentActiveId) ?? remaining[0]!;
      const deletedScene = synced.find((item) => item.id === sceneId);
      const deletedIds = new Set(deletedScene ? flattenNodes(deletedScene.root).map((item) => item.id) : []);
      const pruned = deletedIds.size > 0 ? pruneDeletedNodeMetadata(current, deletedIds) : {};
      return {
        ...current,
        ...pruned,
        scenes: remaining,
        activeSceneId: nextActive.id,
        canvas: nextActive.canvas,
        root: nextActive.root,
        lockedIds: nextActive.lockedIds,
        canvasMode: nextActive.canvasMode,
        frameMeta: nextActive.frameMeta,
      };
    });
    if (sceneId === activeSceneId) setSelection([]);
    onNotice({ tone: "success", message: `已删除场景「${removed.name}」。` });
  }

  const toggleLockIds = useCallback((ids: string[]) => {
    const root = projectRef.current.root;
    const cleanIds = ids.filter((id) => id !== root.id && Boolean(findNode(root, id)));
    if (cleanIds.length === 0) return;
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const next = new Set(current.lockedIds ?? []);
      const shouldLock = cleanIds.some((id) => !next.has(id));
      for (const id of cleanIds) {
        if (shouldLock) next.add(id);
        else next.delete(id);
      }
      return { ...current, lockedIds: next.size > 0 ? [...next] : undefined };
    });
  }, [checkpoint, setProject]);

  function createComponentFromSelection() {
    const nodes = targets();
    if (nodes.length === 0) return;
    checkpoint();
    if (nodes.length === 1) {
      const sourceNode = nodes[0]!;
      const def: StudioComponentDef = {
        id: createId("comp"),
        name: sourceNode.name || "组件",
        root: cloneSubtree(sourceNode, 0),
        createdAt: Date.now(),
      };
      setProject((current) =>
        current
          ? {
              ...current,
              components: [...(current.components ?? []), def],
              componentInstances: { ...(current.componentInstances ?? {}), [sourceNode.id]: def.id },
            }
          : current,
      );
      onNotice({ tone: "success", message: `已创建组件「${def.name}」，可在左侧「资源 › 组件」复用。` });
      return;
    }
    const group: UiNode = { ...createNode("container"), name: `${nodes[0]!.name || "Group"} 组件`, frame: boundsOf(nodes) };
    setProject((current) => {
      if (!current) return current;
      let tree = insertBeside(current.root, nodes[nodes.length - 1]!.id, group, "after");
      for (const node of nodes) {
        const found = findNode(tree, node.id);
        if (found) tree = appendChild(removeNode(tree, node.id), group.id, found);
      }
      const assembled = findNode(tree, group.id)!;
      const def: StudioComponentDef = {
        id: createId("comp"),
        name: assembled.name,
        root: cloneSubtree(assembled, 0),
        createdAt: Date.now(),
      };
      return {
        ...current,
        root: tree,
        components: [...(current.components ?? []), def],
        componentInstances: { ...(current.componentInstances ?? {}), [group.id]: def.id },
      };
    });
    setSelection([group.id]);
    onNotice({ tone: "success", message: `已将 ${nodes.length} 个节点合并创建为组件「${group.name}」。` });
  }

  function detachComponentSelection() {
    const attached = selection.filter((id) => Boolean(project.componentInstances?.[id]));
    if (attached.length === 0) {
      onNotice({ tone: "error", message: "选中的节点不是组件实例。" });
      return;
    }
    checkpoint();
    setProject((current) => {
      if (!current?.componentInstances) return current;
      const next = { ...current.componentInstances };
      for (const id of attached) delete next[id];
      return { ...current, componentInstances: Object.keys(next).length > 0 ? next : undefined };
    });
    onNotice({ tone: "success", message: `已分离 ${attached.length} 个组件实例。` });
  }

  function instantiateComponent(comp: StudioComponentDef) {
    const clone = cloneSubtree(comp.root, 0);
    const dx = Math.round((canvasWidth - clone.frame.width) / 2 - clone.frame.x);
    const dy = Math.round((canvasHeight - clone.frame.height) / 2 - clone.frame.y);
    const placed = moveSubtree(clone, subtreeFrames(clone), dx, dy);
    checkpoint();
    setProject((current) =>
      current
        ? {
            ...current,
            root: { ...current.root, children: [...current.root.children, placed] },
            componentInstances: { ...(current.componentInstances ?? {}), [placed.id]: comp.id },
          }
        : current,
    );
    setSelectedId(placed.id);
    onNotice({ tone: "success", message: `已在画布中心放置组件「${comp.name}」。` });
  }

  function deleteComponentDef(compId: string) {
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const nextComps = (current.components ?? []).filter((item) => item.id !== compId);
      const nextMap: Record<string, string> = {};
      for (const [nodeId, defId] of Object.entries(current.componentInstances ?? {})) {
        if (defId !== compId) nextMap[nodeId] = defId;
      }
      return {
        ...current,
        components: nextComps.length > 0 ? nextComps : undefined,
        componentInstances: Object.keys(nextMap).length > 0 ? nextMap : undefined,
      };
    });
  }

  function cleanUnusedAssets(assetIds: string[]) {
    if (assetIds.length === 0) return;
    const remove = new Set(assetIds);
    checkpoint();
    setProject((current) => (current ? { ...current, assets: current.assets.filter((asset) => !remove.has(asset.id)) } : current));
    onNotice({ tone: "success", message: `已清理 ${assetIds.length} 个未引用资源。` });
  }

  function updateSelected(update: NodeUpdate) {
    if (!selectedId) return;
    if (lockedEffectiveIds.has(selectedId)) {
      notifyLocked();
      return;
    }
    onInspectorEdit();
    setProject((current) => (current ? { ...current, root: updateNode(current.root, selectedId, update) } : current));
  }

  const updateNodeById = useCallback((id: string, update: Partial<UiNode>) => {
    checkpoint();
    setProject((current) => (current ? { ...current, root: updateNode(current.root, id, update) } : current));
  }, [checkpoint, setProject]);

  function updateRoot(transform: (root: UiNode) => UiNode) {
    checkpoint();
    setProject((current) => (current ? { ...current, root: transform(current.root) } : current));
  }

  /** 选中的是能编辑的节点（不是根节点）就返回它。 */
  function target(): UiNode | undefined {
    return selected && selected.id !== project.root.id ? selected : undefined;
  }

  /** 选中的节点（按图层树里的顺序；祖先也被选中时只算祖先）。 */
  function targets(): UiNode[] {
    return topLevelTargets;
  }

  /** 过滤出未锁定的选中节点；若全部被锁定则提示并返回空数组。 */
  function unlockedTargets(): UiNode[] {
    const all = targets();
    if (all.length === 0) return [];
    const free = all.filter((node) => !lockedEffectiveIds.has(node.id));
    if (free.length === 0) notifyLocked();
    return free;
  }

  const toggleSelect = useCallback((id: string) => {
    setSelection((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }, []);

  function deleteSelected() {
    const nodes = unlockedTargets();
    if (nodes.length === 0) return;
    const deleted = new Set(nodes.flatMap((node) => flattenNodes(node).map((item) => item.id)));
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const root = nodes.reduce((tree, node) => removeNode(tree, node.id), current.root);
      const next: StudioProject = { ...current, root, ...pruneDeletedNodeMetadata(current, deleted) };
      return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    });
    setSelection((current) => current.filter((id) => !deleted.has(id)));
  }

  function duplicateSelected() {
    const nodes = targets();
    if (nodes.length === 0) return;
    const copies = nodes.map((node) => cloneSubtree(node, 20));
    updateRoot((root) => nodes.reduce((tree, node, index) => insertBeside(tree, node.id, copies[index]!, "after"), root));
    setSelection(copies.map((copy) => copy.id));
  }

  function copySelected() {
    const nodes = targets();
    if (nodes.length === 0) return;
    clipboard.current = nodes;
    pasteCount.current = 0;
  }

  function paste() {
    const sources = clipboard.current;
    if (sources.length === 0) return;
    pasteCount.current += 1;
    const copies = sources.map((source) => cloneSubtree(source, 20 * pasteCount.current));
    const anchor = targets().at(-1);
    // 倒着插到锚点后面，粘贴出来的前后顺序和复制时一样
    updateRoot((root) => [...copies].reverse().reduce((tree, copy) => (anchor ? insertBeside(tree, anchor.id, copy, "after") : { ...tree, children: [...tree.children, copy] }), root));
    setSelection(copies.map((copy) => copy.id));
  }

  function reorderSelected(to: "front" | "back") {
    const nodes = unlockedTargets();
    if (nodes.length === 0) return;
    const ordered = to === "front" ? nodes : [...nodes].reverse();
    updateRoot((root) => ordered.reduce((tree, node) => reorder(tree, node.id, to), root));
  }

  function toggleVisibleSelected() {
    const nodes = targets();
    if (nodes.length === 0) return;
    const visible = nodes.some((node) => !node.visible);
    updateRoot((root) => nodes.reduce((tree, node) => updateNode(tree, node.id, { visible }), root));
  }

  /** 对齐：选一个时按画布对齐，选多个时按它们合起来的范围对齐。 */
  function alignSelected(mode: "left" | "center" | "right" | "top" | "middle" | "bottom") {
    const ids = unlockedTargets().map((node) => node.id);
    if (ids.length === 0) return;
    // 在 setProject 里取当前最新的位置：连续点两个对齐按钮也不会互相覆盖
    updateRoot((root) => {
      const nodes = ids.map((id) => findNode(root, id)).filter((node): node is UiNode => Boolean(node));
      let box: Rect = { x: 0, y: 0, width: canvasWidth, height: canvasHeight };
      if (nodes.length > 1) {
        box = boundsOf(nodes);
      } else if (nodes.length === 1) {
        const hostFrame = findContainingTopFrame(root, projectRef.current.frameMeta ?? EMPTY_FRAME_META, nodes[0]!.id);
        if (hostFrame && hostFrame.id !== nodes[0]!.id) box = hostFrame.frame;
      }
      return nodes.reduce((tree, original) => {
        const node = findNode(tree, original.id)!;
        const { x, y, width, height } = node.frame;
        const dx = mode === "left" ? box.x - x : mode === "center" ? Math.round(box.x + (box.width - width) / 2) - x : mode === "right" ? box.x + box.width - width - x : 0;
        const dy = mode === "top" ? box.y - y : mode === "middle" ? Math.round(box.y + (box.height - height) / 2) - y : mode === "bottom" ? box.y + box.height - height - y : 0;
        return dx || dy ? moveSubtree(tree, subtreeFrames(node), dx, dy) : tree;
      }, root);
    });
  }

  /** 等距分布（选 3 个以上）：两头不动，中间的间距拉成一样。 */
  function distributeSelected(axis: "x" | "y") {
    const ids = unlockedTargets().map((node) => node.id);
    if (ids.length < 3) return;
    updateRoot((root) => {
      const nodes = ids.map((id) => findNode(root, id)).filter((node): node is UiNode => Boolean(node));
      const pos = (node: UiNode) => (axis === "x" ? node.frame.x : node.frame.y);
      const size = (node: UiNode) => (axis === "x" ? node.frame.width : node.frame.height);
      const sorted = [...nodes].sort((a, b) => pos(a) - pos(b));
      const first = sorted[0]!;
      const last = sorted[sorted.length - 1]!;
      const span = pos(last) + size(last) - pos(first);
      const gap = (span - sorted.reduce((sum, node) => sum + size(node), 0)) / (sorted.length - 1);
      let cursor = pos(first);
      return sorted.reduce((tree, original) => {
        const node = findNode(tree, original.id)!;
        const delta = Math.round(cursor) - pos(node);
        cursor += size(node) + gap;
        return delta ? moveSubtree(tree, subtreeFrames(node), axis === "x" ? delta : 0, axis === "y" ? delta : 0) : tree;
      }, root);
    });
  }

  /** 编组：选中的节点放进一个新容器，容器大小等于它们合起来的范围。 */
  function groupSelected() {
    const nodes = unlockedTargets();
    if (nodes.length === 0) return;
    const group: UiNode = { ...createNode("container"), name: "Group", frame: boundsOf(nodes) };
    updateRoot((root) => {
      let tree = insertBeside(root, nodes[nodes.length - 1]!.id, group, "after");
      for (const node of nodes) {
        const current = findNode(tree, node.id)!;
        tree = appendChild(removeNode(tree, node.id), group.id, current);
      }
      return tree;
    });
    setSelection([group.id]);
  }

  /** 取消编组：容器里的子节点放回容器原来的位置，容器删掉并清理该容器的关联映射表。 */
  function ungroupSelected() {
    const groups = unlockedTargets().filter((node) => node.kind === "container" && node.children.length > 0);
    if (groups.length === 0) return;
    const childIds = groups.flatMap((group) => group.children.map((child) => child.id));
    const removedGroupIds = new Set(groups.map((group) => group.id));
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const root = groups.reduce((tree, group) => {
        const found = findNode(tree, group.id)!;
        const withChildren = found.children.reduce((next, child) => insertBeside(next, group.id, child, "before"), tree);
        return removeNode(withChildren, group.id);
      }, current.root);
      const next: StudioProject = { ...current, root, ...pruneDeletedNodeMetadata(current, removedGroupIds) };
      return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    });
    setSelection(childIds);
  }

  function selectAll() {
    setSelection(project.root.children.filter((node) => node.visible).map((node) => node.id));
  }

  /** 图层面板里拖动：放到目标的上面 / 下面（同一层），或放进容器里。 */
  const moveLayer = useCallback((dragId: string, targetId: string, zone: DropZone) => {
    const root = projectRef.current.root;
    if (dragId === targetId || isInSubtree(root, dragId, targetId)) return;
    const node = findNode(root, dragId);
    if (!node) return;
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const without = removeNode(current.root, dragId);
      const nextRoot = zone === "inside"
        ? appendChild(without, targetId, node)
        : insertBeside(without, targetId, node, zone === "above" ? "after" : "before");
      return { ...current, root: nextRoot };
    });
  }, [checkpoint, setProject]);

  function renameProject(value: string) {
    const name = value.replace(/[<>:"/\\|?*]+/g, "-").trim();
    if (!name) return;
    setProject((current) => (current ? { ...current, name, root: { ...current.root, name } } : current));
  }

  function setCanvasMode(mode: CanvasMode) {
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const next: StudioProject = { ...current, canvasMode: mode };
      return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    });
  }

  function addFrame(
    width: number,
    height: number,
    presetLabel?: string,
    viewportCenter?: { x: number; y: number },
  ): { id: string; bounds: Rect } {
    const safeW = Math.max(16, Math.min(8192, Math.round(width)));
    const safeH = Math.max(16, Math.min(8192, Math.round(height)));
    const cur = projectRef.current;
    const existingFrames = cur.root.children.filter((n) => Boolean(cur.frameMeta?.[n.id]));
    let { x, y } = nextFrameOrigin(cur);
    if (!cur.root.children.length && viewportCenter && Math.hypot(viewportCenter.x - 400, viewportCenter.y - 350) > 1200) {
      x = Math.round(viewportCenter.x - safeW / 2);
      y = Math.round(viewportCenter.y - safeH / 2);
    }
    const idx = existingFrames.length + 1;
    const baseLabel = presetLabel ? `${presetLabel} · 画板 ${idx}` : `画板 ${idx}`;
    const frameNode: UiNode = {
      ...createNode("container"),
      name: baseLabel,
      frame: { x, y, width: safeW, height: safeH },
    };
    const meta: StudioFrameMeta = {
      backgroundColor: "#1f2937",
      ...(presetLabel ? { presetLabel } : {}),
    };
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const next: StudioProject = {
        ...current,
        canvasMode: "freeform",
        frameMeta: { ...(current.frameMeta ?? {}), [frameNode.id]: meta },
        root: { ...current.root, children: [...current.root.children, frameNode] },
      };
      return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    });
    setSelectedId(frameNode.id);
    onNodeCreated();
    onNotice({ tone: "success", message: `已放入画板「${baseLabel}」（${safeW} × ${safeH}），可将图片与组件直接拖入其中。` });
    return { id: frameNode.id, bounds: boundsOf([...cur.root.children.filter(node => node.visible), frameNode]) };
  }

  function updateFrameMeta(frameId: string, patch: Partial<StudioFrameMeta>) {
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const existing = current.frameMeta?.[frameId] ?? { backgroundColor: "#1f2937" };
      const next: StudioProject = {
        ...current,
        frameMeta: { ...(current.frameMeta ?? {}), [frameId]: { ...existing, ...patch } },
      };
      return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    });
  }

  function addNode(kind: NodeKind, placementCenter?: { x: number; y: number }) {
    const base = createNode(kind);
    const cur = projectRef.current;
    const meta = cur.frameMeta ?? EMPTY_FRAME_META;
    const currentSelectedId = selectionRef.current.at(-1);
    const hostFrame = currentSelectedId ? findContainingTopFrame(cur.root, meta, currentSelectedId) : undefined;
    let node = base;
    if (hostFrame) {
      node = {
        ...base,
        frame: {
          ...base.frame,
          x: Math.round(hostFrame.frame.x + (hostFrame.frame.width - base.frame.width) / 2),
          y: Math.round(hostFrame.frame.y + (hostFrame.frame.height - base.frame.height) / 2),
        },
      };
    } else if (cur.canvasMode === "freeform" && placementCenter) {
      node = {
        ...base,
        frame: {
          ...base.frame,
          x: Math.round(placementCenter.x - base.frame.width / 2),
          y: Math.round(placementCenter.y - base.frame.height / 2),
        },
      };
    }
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const target = hostFrame ? findNode(current.root, hostFrame.id) : undefined;
      if (target) {
        return {
          ...current,
          root: updateNode(current.root, target.id, { children: [...target.children, node] }),
        };
      }
      return { ...current, root: { ...current.root, children: [...current.root.children, node] } };
    });
    setSelectedId(node.id);
    onNodeCreated();
  }

  return {
    selection, selectionRef, selected, selectedId, setSelectedId, setSelection, toggleSelect, multi,
    selectionSet, topLevelTargets, multiBounds, canvasNodes, projectRef, lockedSet, lockedEffectiveIds,
    isFreeform, frameMeta, setCanvasMode, addFrame, updateFrameMeta,
    scenes, activeScene, activeSceneId, annotations, unresolvedAnnoByNode, unresolvedAnnoTotal,
    addAnnotation, toggleAnnotationResolved, deleteAnnotation, selectAnnotationNode, insertImportedCode,
    switchScene, addScene, renameScene, deleteScene, toggleLockIds, createComponentFromSelection,
    detachComponentSelection, instantiateComponent, deleteComponentDef, cleanUnusedAssets, updateSelected,
    updateNodeById, updateRoot, target, targets, deleteSelected, duplicateSelected, copySelected, paste,
    reorderSelected, toggleVisibleSelected, alignSelected, distributeSelected, groupSelected,
    ungroupSelected, selectAll, moveLayer, renameProject, addNode,
  };
}

export type EditorDocument = ReturnType<typeof useEditorDocument>;

function pruneDeletedNodeMetadata(
  current: StudioProject,
  deletedIds: Set<string>,
): Pick<StudioProject, "nodeAnimations" | "lockedIds" | "componentInstances" | "annotations" | "frameMeta"> {
  const nextLocked = current.lockedIds?.filter((id) => !deletedIds.has(id));
  let nextNodeAnims: Record<string, string> | undefined = current.nodeAnimations;
  if (current.nodeAnimations) {
    const entries = Object.entries(current.nodeAnimations).filter(([nodeId]) => !deletedIds.has(nodeId));
    nextNodeAnims = entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  let nextInstances: Record<string, string> | undefined = current.componentInstances;
  if (current.componentInstances) {
    const entries = Object.entries(current.componentInstances).filter(([nodeId]) => !deletedIds.has(nodeId));
    nextInstances = entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  let nextFrameMeta = current.frameMeta;
  if (current.frameMeta) {
    const entries = Object.entries(current.frameMeta).filter(([nodeId]) => !deletedIds.has(nodeId));
    nextFrameMeta = entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  const nextAnnotations = current.annotations?.filter((item) => !deletedIds.has(item.nodeId));
  return {
    nodeAnimations: nextNodeAnims,
    lockedIds: nextLocked && nextLocked.length > 0 ? nextLocked : undefined,
    componentInstances: nextInstances,
    annotations: nextAnnotations && nextAnnotations.length > 0 ? nextAnnotations : undefined,
    ...(current.frameMeta ? { frameMeta: nextFrameMeta } : {}),
  };
}

/** 在 ids 里、但祖先不在 ids 里的节点（按图层树顺序）。 */
export function topLevel(root: UiNode, ids: string[]): UiNode[] {
  const wanted = new Set(ids);
  const result: UiNode[] = [];
  const walk = (node: UiNode) => {
    for (const child of node.children) {
      if (wanted.has(child.id)) result.push(child);
      else walk(child);
    }
  };
  walk(root);
  return result;
}

/** 几个节点合起来的范围。 */
export function boundsOf(nodes: UiNode[]): Rect {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...nodes.map((node) => node.frame.x));
  const top = Math.min(...nodes.map((node) => node.frame.y));
  const right = Math.max(...nodes.map((node) => node.frame.x + node.frame.width));
  const bottom = Math.max(...nodes.map((node) => node.frame.y + node.frame.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function computeEffectiveLocked(root: UiNode, locked: ReadonlySet<string>): Set<string> {
  const effective = new Set<string>();
  const walk = (node: UiNode, inherited: boolean) => {
    const isLocked = inherited || locked.has(node.id);
    if (isLocked && node.id !== root.id) effective.add(node.id);
    for (const child of node.children) walk(child, isLocked);
  };
  walk(root, false);
  return effective;
}
