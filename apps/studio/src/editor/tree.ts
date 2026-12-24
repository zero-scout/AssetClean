import { createId, flattenNodes, type Rect, type StudioProject, type UiNode } from "../model";

/**
 * 节点树操作（都返回新的树，不改原来的）。
 * 节点的 frame 是相对画布的绝对坐标，所以挪层级、换父节点不改变画面位置。
 */

/** 手动和 AI 新建画板均排在已有原稿右边，节点使用世界坐标，子节点可超出容器。 */
export function nextFrameOrigin({ root, canvas, canvasMode, frameMeta }: Pick<StudioProject, "root" | "canvas" | "canvasMode" | "frameMeta">) {
  if (!root.children.length) return { x: 80, y: 80 };
  let right = canvasMode === "freeform" ? -Infinity : canvas.width;
  let lastFrame: Rect | undefined;
  for (const node of flattenNodes(root)) {
    if (node === root) continue;
    const { frame } = node;
    right = Math.max(right, frame.x + frame.width);
    if (frameMeta?.[node.id] && (!lastFrame || frame.x + frame.width > lastFrame.x + lastFrame.width)) lastFrame = frame;
  }
  return { x: Math.round(right + 80), y: Math.round(lastFrame?.y ?? 0) };
}

export function findParent(root: UiNode, id: string): UiNode | undefined {
  for (const child of root.children) {
    if (child.id === id) return root;
    const found = findParent(child, id);
    if (found) return found;
  }
  return undefined;
}

function mapChildren(children: UiNode[], fn: (child: UiNode) => UiNode): UiNode[] {
  let next: UiNode[] | undefined;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
    const updated = fn(child);
    if (updated !== child) {
      if (!next) next = children.slice(0, i);
      next.push(updated);
    } else if (next) {
      next.push(child);
    }
  }
  return next ?? children;
}

export function removeNode(root: UiNode, id: string): UiNode {
  const { children } = root;
  if (children.length === 0) return root;
  let next: UiNode[] | undefined;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
    if (child.id === id) {
      if (!next) next = children.slice(0, i);
      continue;
    }
    const updated = removeNode(child, id);
    if (updated !== child) {
      if (!next) next = children.slice(0, i);
      next.push(updated);
    } else if (next) {
      next.push(child);
    }
  }
  return next ? { ...root, children: next } : root;
}

/** 把 node 插到 targetId 的前面或后面（同一个父节点里；数组越靠后越在上层）。 */
export function insertBeside(root: UiNode, targetId: string, node: UiNode, place: "before" | "after"): UiNode {
  const { children } = root;
  if (children.length === 0) return root;
  const index = children.findIndex((child) => child.id === targetId);
  if (index >= 0) {
    const next = [...children];
    next.splice(place === "after" ? index + 1 : index, 0, node);
    return { ...root, children: next };
  }
  const next = mapChildren(children, (child) => insertBeside(child, targetId, node, place));
  return next === children ? root : { ...root, children: next };
}

/** 放进 parentId 的子节点最上层。 */
export function appendChild(root: UiNode, parentId: string, node: UiNode): UiNode {
  if (root.id === parentId) return { ...root, children: [...root.children, node] };
  const { children } = root;
  if (children.length === 0) return root;
  const next = mapChildren(children, (child) => appendChild(child, parentId, node));
  return next === children ? root : { ...root, children: next };
}

/** 深拷贝并换新 id（副本、粘贴用），整体偏移 offset。 */
export function cloneSubtree(node: UiNode, offset = 0): UiNode {
  return {
    ...node,
    id: createId("node"),
    source: "manual",
    frame: { ...node.frame, x: node.frame.x + offset, y: node.frame.y + offset },
    children: node.children.map((child) => cloneSubtree(child, offset)),
  };
}

/** 在同一个父节点里调整前后：front 最上层、back 最下层。 */
export function reorder(root: UiNode, id: string, to: "front" | "back"): UiNode {
  const { children } = root;
  if (children.length === 0) return root;
  const index = children.findIndex((child) => child.id === id);
  if (index >= 0) {
    if ((to === "front" && index === children.length - 1) || (to === "back" && index === 0)) {
      return root;
    }
    const next = [...children];
    const [node] = next.splice(index, 1);
    if (to === "front") next.push(node!);
    else next.unshift(node!);
    return { ...root, children: next };
  }
  const next = mapChildren(children, (child) => reorder(child, id, to));
  return next === children ? root : { ...root, children: next };
}

/** id 是否在 ancestorId 这棵子树里（含自己）。 */
export function isInSubtree(root: UiNode, ancestorId: string, id: string): boolean {
  const ancestor = findIn(root, ancestorId);
  return ancestor ? flattenNodes(ancestor).some((node) => node.id === id) : false;
}

function findIn(node: UiNode, id: string): UiNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findIn(child, id);
    if (found) return found;
  }
  return undefined;
}

function quantizeCoord(value: number, snapPixel: boolean): number {
  return snapPixel ? Math.round(value) : Math.round(value * 10) / 10;
}

/** 把整棵子树的 frame 设成 start 里记下的位置再加上偏移（拖动容器时子节点跟着走）。 */
export function moveSubtree(root: UiNode, start: Map<string, Rect>, dx: number, dy: number, snapPixel = true): UiNode {
  if (start.size === 0) return root;
  const frame = start.get(root.id);
  let nextFrame: Rect | undefined;
  if (frame) {
    const x = quantizeCoord(frame.x + dx, snapPixel);
    const y = quantizeCoord(frame.y + dy, snapPixel);
    if (
      !Object.is(x, root.frame.x) ||
      !Object.is(y, root.frame.y) ||
      !Object.is(frame.width, root.frame.width) ||
      !Object.is(frame.height, root.frame.height)
    ) {
      nextFrame = { ...frame, x, y };
    }
  }
  const { children } = root;
  let nextChildren = children;
  if (children.length > 0) {
    let copied: UiNode[] | undefined;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!;
      const updated = moveSubtree(child, start, dx, dy, snapPixel);
      if (updated !== child) {
        if (!copied) copied = children.slice(0, i);
        copied.push(updated);
      } else if (copied) {
        copied.push(child);
      }
    }
    if (copied) nextChildren = copied;
  }
  if (!nextFrame && nextChildren === children) return root;
  return {
    ...root,
    ...(nextFrame ? { frame: nextFrame } : {}),
    children: nextChildren,
  };
}

export function subtreeFrames(node: UiNode): Map<string, Rect> {
  return new Map(flattenNodes(node).map((item) => [item.id, item.frame]));
}

/**
 * 编组整体拖拽解析（AUDIT-P2-08）：
 * 当画布点击命中某个节点，而它的某个祖先容器正处于当前 selection 中时，返回该选中的祖先编组节点，
 * 以便按直觉直接拖动整组而不拆散编组（双击仍可穿透选中具体子节点）。
 */
export function resolveGroupDragTarget(root: UiNode, selection: readonly string[], clicked: UiNode): UiNode {
  if (selection.length === 0) return clicked;
  const selectedSet = new Set(selection);
  let cursor: UiNode | undefined = findParent(root, clicked.id);
  let matchedAncestor: UiNode | undefined;
  while (cursor && cursor.id !== root.id) {
    if (selectedSet.has(cursor.id)) matchedAncestor = cursor;
    cursor = findParent(root, cursor.id);
  }
  return matchedAncestor ?? clicked;
}
