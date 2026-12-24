import {
  UIIR_FORMAT,
  UIIR_VERSION,
  assertValidProject,
  type NodeKind,
  type UiAsset,
  type UiButtonStates,
  type UiNode,
  type UiProject,
  type UiSlice,
  type UiTextStyle,
} from "@cocos-ui-studio/uiir";

const COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const HASH_RE = /^[0-9a-f]{64}$/;

/**
 * 为导入的资产分配全局唯一且符合 UIIR 契约（`assets/` 前缀、无路径穿越）的相对路径与文件名（AUDIT-P1-17）。
 */
export function allocateUniqueAssetPath(
  rawPathOrName: string,
  usedRelPaths: Set<string>,
  fallbackExt = ".png",
): { relativePath: string; fileName: string } {
  const cleaned = rawPathOrName.replace(/\\/g, "/").replace(/^\/+/, "");
  const rawLeaf = cleaned.split("/").filter((s) => s && s !== "." && s !== "..").pop() || `asset${fallbackExt}`;
  const leaf = rawLeaf.replace(/[\u0000-\u001f]/g, "_");
  const dot = leaf.lastIndexOf(".");
  const stem = dot > 0 ? leaf.slice(0, dot) : leaf;
  const ext = dot > 0 ? leaf.slice(dot) : fallbackExt;

  // 原生插件使用独立的单层字体目录。图集和普通图同名时，条目顺序不能改变任何一方的路径。
  const dir = /(?:^|\/)(?:assets|Sprites)\/fonts\/[^/]+$/i.test(cleaned) ? "assets/fonts/" : "assets/";
  let candidate = `${dir}${stem}${ext}`;
  let idx = 2;
  while (usedRelPaths.has(candidate)) {
    candidate = `${dir}${stem}_${idx}${ext}`;
    idx += 1;
  }
  usedRelPaths.add(candidate);
  return {
    relativePath: candidate,
    fileName: candidate.slice(dir.length),
  };
}

function safeColor(color: string | undefined, fallback: string): string {
  return typeof color === "string" && COLOR_RE.test(color) ? color : fallback;
}

function sanitizeSlice(slice: UiSlice | undefined, width?: number, height?: number): UiSlice | undefined {
  if (!slice) return undefined;
  const top = Math.max(0, Math.round(Number(slice.top) || 0));
  const right = Math.max(0, Math.round(Number(slice.right) || 0));
  const bottom = Math.max(0, Math.round(Number(slice.bottom) || 0));
  const left = Math.max(0, Math.round(Number(slice.left) || 0));
  if (top + right + bottom + left <= 0) return undefined;
  if (width !== undefined && left + right >= width) return undefined;
  if (height !== undefined && top + bottom >= height) return undefined;
  return { top, right, bottom, left };
}

/**
 * 归一化任意引擎反向导入产生的 UIIR 项目（AUDIT-P1-17）：
 * 1. 去重资产 id 与 `assets/` 相对路径，修正非法 slice / bitmap-font 契约字段；
 * 2. 若根节点不是 `container`（或携带了图片/文字字段），自动包裹一层与画布等大的 `container` 根节点；
 * 3. 去重节点 id、钳位透明度与尺寸、剔除失效的资源引用；
 * 4. 最终通过 `assertValidProject` 强制校验。
 */
export function normalizeImportedUiir(uiir: UiProject): UiProject {
  const canvasW = Number.isFinite(uiir.canvas?.width) && uiir.canvas.width > 0 ? uiir.canvas.width : 1280;
  const canvasH = Number.isFinite(uiir.canvas?.height) && uiir.canvas.height > 0 ? uiir.canvas.height : 720;
  const projectName = (uiir.name ?? "").trim() || "ImportedUI";

  const usedAssetIds = new Set<string>();
  const usedRelPaths = new Set<string>();
  const assetKinds = new Map<string, "image" | "bitmap-font">();
  const assetIdMap = new Map<string, string>();
  const assetsOut: UiAsset[] = [];

  for (let i = 0; i < (uiir.assets?.length ?? 0); i += 1) {
    const raw = uiir.assets[i]!;
    const rawId = (raw.id ?? "").trim() || `asset_${i + 1}`;
    if (assetIdMap.has(rawId)) continue;
    let id = rawId;
    let n = 2;
    while (usedAssetIds.has(id)) {
      id = `${rawId}_${n++}`;
    }
    usedAssetIds.add(id);
    assetIdMap.set(rawId, id);

    const kind: "image" | "bitmap-font" = raw.kind === "bitmap-font" ? "bitmap-font" : "image";
    const defaultExt = kind === "bitmap-font" ? ".fnt" : ".png";
    const alloc = allocateUniqueAssetPath(raw.relativePath || raw.fileName || `${id}${defaultExt}`, usedRelPaths, defaultExt);

    const width = typeof raw.width === "number" && Number.isFinite(raw.width) && raw.width > 0 ? raw.width : undefined;
    const height = typeof raw.height === "number" && Number.isFinite(raw.height) && raw.height > 0 ? raw.height : undefined;
    const slice = kind === "image" ? sanitizeSlice(raw.slice, width, height) : undefined;
    const contentHash = typeof raw.contentHash === "string" && HASH_RE.test(raw.contentHash) ? raw.contentHash : undefined;
    const textureHash = kind === "bitmap-font" && typeof raw.textureHash === "string" && HASH_RE.test(raw.textureHash) ? raw.textureHash : undefined;

    let texturePath: string | undefined;
    if (kind === "bitmap-font") {
      const texRaw = raw.texturePath || `${alloc.relativePath.replace(/\.[^.]+$/, "")}.png`;
      texturePath = allocateUniqueAssetPath(texRaw, usedRelPaths, ".png").relativePath;
    }

    const fontSize = kind === "bitmap-font" ? Math.max(1, Number.isFinite(raw.fontSize) && (raw.fontSize ?? 0) > 0 ? raw.fontSize! : 32) : undefined;
    const lineHeight = kind === "bitmap-font" ? Math.max(1, Number.isFinite(raw.lineHeight) && (raw.lineHeight ?? 0) > 0 ? raw.lineHeight! : Math.round((fontSize ?? 32) * 1.2)) : undefined;

    const cleanAsset: UiAsset = {
      id,
      // 编辑器的显示文件名可以重复，二进制仍用唯一的相对路径寻址。
      fileName: raw.fileName?.trim() && !/[/\\\u0000-\u001f]|^\.{1,2}$/.test(raw.fileName) ? raw.fileName : alloc.fileName,
      relativePath: alloc.relativePath,
      mimeType: (raw.mimeType ?? "").trim() || (kind === "bitmap-font" ? "text/plain" : "image/png"),
      source: raw.source === "psd" || raw.source === "png" || raw.source === "manual" ? raw.source : "manual",
      ...(kind === "bitmap-font" ? { kind: "bitmap-font" } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(contentHash ? { contentHash } : {}),
      ...(slice ? { slice } : {}),
      ...(texturePath ? { texturePath } : {}),
      ...(textureHash ? { textureHash } : {}),
      ...(fontSize !== undefined ? { fontSize } : {}),
      ...(lineHeight !== undefined ? { lineHeight } : {}),
    };
    assetsOut.push(cleanAsset);
    assetKinds.set(id, kind);
  }

  const usedNodeIds = new Set<string>();
  const allocNodeId = (preferred: string): string => {
    const base = preferred.trim() || "node";
    let candidate = base;
    let n = 2;
    while (usedNodeIds.has(candidate)) {
      candidate = `${base}_${n++}`;
    }
    usedNodeIds.add(candidate);
    return candidate;
  };

  const resolveImageRef = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    const mapped = assetIdMap.get(id) ?? id;
    return assetKinds.get(mapped) === "image" ? mapped : undefined;
  };

  const resolveFontRef = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    const mapped = assetIdMap.get(id) ?? id;
    return assetKinds.get(mapped) === "bitmap-font" ? mapped : undefined;
  };

  const sanitizeNode = (node: UiNode, isSyntheticRoot = false): UiNode => {
    const kind: NodeKind = isSyntheticRoot
      ? "container"
      : node.kind === "image" || node.kind === "text" || node.kind === "button" || node.kind === "container"
        ? node.kind
        : "container";
    const id = allocNodeId(node.id || "node");
    const name = (node.name ?? "").trim() || id;
    const frame = {
      x: Number.isFinite(node.frame?.x) ? node.frame.x : 0,
      y: Number.isFinite(node.frame?.y) ? node.frame.y : 0,
      width: Number.isFinite(node.frame?.width) && node.frame.width >= 0 ? node.frame.width : 0,
      height: Number.isFinite(node.frame?.height) && node.frame.height >= 0 ? node.frame.height : 0,
    };
    const opacity = Number.isFinite(node.opacity) ? Math.max(0, Math.min(1, node.opacity)) : 1;
    const source = node.source === "psd" || node.source === "png" || node.source === "manual" ? node.source : "manual";

    const assetId = kind === "image" || kind === "button" ? resolveImageRef(node.assetId) : undefined;
    const text = (kind === "text" || kind === "button") && typeof node.text === "string" ? node.text : undefined;

    let textStyle: UiTextStyle | undefined;
    if ((kind === "text" || kind === "button") && node.textStyle) {
      const ts = node.textStyle;
      const fontAssetId = resolveFontRef(ts.fontAssetId);
      const fontSize = Number.isFinite(ts.fontSize) && ts.fontSize > 0 ? ts.fontSize : 24;
      const lineHeight = ts.lineHeight !== undefined && Number.isFinite(ts.lineHeight) && ts.lineHeight > 0 ? ts.lineHeight : undefined;
      const outline = ts.outline && Number.isFinite(ts.outline.width) && ts.outline.width > 0
        ? { color: safeColor(ts.outline.color, "#000000"), width: ts.outline.width }
        : undefined;
      const shadow = ts.shadow
        ? {
            color: safeColor(ts.shadow.color, "#00000080"),
            offsetX: Number.isFinite(ts.shadow.offsetX) ? ts.shadow.offsetX : 0,
            offsetY: Number.isFinite(ts.shadow.offsetY) ? ts.shadow.offsetY : 0,
            blur: Number.isFinite(ts.shadow.blur) && ts.shadow.blur >= 0 ? ts.shadow.blur : 0,
          }
        : undefined;
      textStyle = {
        fontSize,
        color: safeColor(ts.color, "#ffffff"),
        ...(ts.horizontalAlign === "left" || ts.horizontalAlign === "center" || ts.horizontalAlign === "right" ? { horizontalAlign: ts.horizontalAlign } : {}),
        ...(ts.verticalAlign === "top" || ts.verticalAlign === "center" || ts.verticalAlign === "bottom" ? { verticalAlign: ts.verticalAlign } : {}),
        ...(typeof ts.fontFamily === "string" && ts.fontFamily.trim() ? { fontFamily: ts.fontFamily.trim() } : {}),
        ...(typeof ts.bold === "boolean" ? { bold: ts.bold } : {}),
        ...(typeof ts.italic === "boolean" ? { italic: ts.italic } : {}),
        ...(lineHeight !== undefined ? { lineHeight } : {}),
        ...(outline ? { outline } : {}),
        ...(shadow ? { shadow } : {}),
        ...(fontAssetId ? { fontAssetId } : {}),
      };
    }

    let buttonStates: UiButtonStates | undefined;
    if (kind === "button" && node.buttonStates) {
      const pressedAssetId = resolveImageRef(node.buttonStates.pressedAssetId);
      const hoverAssetId = resolveImageRef(node.buttonStates.hoverAssetId);
      const disabledAssetId = resolveImageRef(node.buttonStates.disabledAssetId);
      if (pressedAssetId || hoverAssetId || disabledAssetId) {
        buttonStates = {
          ...(pressedAssetId ? { pressedAssetId } : {}),
          ...(hoverAssetId ? { hoverAssetId } : {}),
          ...(disabledAssetId ? { disabledAssetId } : {}),
        };
      }
    }

    return {
      id,
      name,
      kind,
      frame,
      visible: node.visible !== false,
      opacity,
      source,
      ...(assetId ? { assetId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(textStyle ? { textStyle } : {}),
      ...(buttonStates ? { buttonStates } : {}),
      children: (node.children ?? []).map((child) => sanitizeNode(child)),
    };
  };

  const origRoot = uiir.root;
  const needsWrap =
    origRoot.kind !== "container" ||
    origRoot.assetId !== undefined ||
    origRoot.text !== undefined ||
    origRoot.textStyle !== undefined ||
    origRoot.buttonStates !== undefined;

  let root: UiNode;
  if (needsWrap) {
    const rootId = allocNodeId("root");
    const wrappedChild = sanitizeNode({
      ...origRoot,
      id: origRoot.id === rootId ? `${origRoot.id}_content` : origRoot.id,
    });
    root = {
      id: rootId,
      name: projectName,
      kind: "container",
      frame: { x: 0, y: 0, width: canvasW, height: canvasH },
      visible: true,
      opacity: 1,
      source: "manual",
      children: [wrappedChild],
    };
  } else {
    const cleanRoot = sanitizeNode(origRoot, true);
    root = { ...cleanRoot, frame: { x: 0, y: 0, width: canvasW, height: canvasH } };
  }

  const normalized: UiProject = {
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: {
      width: canvasW,
      height: canvasH,
      backgroundColor: safeColor(uiir.canvas?.backgroundColor, "#1f2937"),
    },
    assets: assetsOut,
    root,
  };
  assertValidProject(normalized);
  return normalized;
}
