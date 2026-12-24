import {
  UIIR_FORMAT,
  UIIR_VERSION,
  assertValidProject,
  type UiAsset,
  type UiNode,
  type UiProject,
  type UiSlice,
  type UiTextStyle,
} from "@cocos-ui-studio/uiir";
import { parseLayerName } from "@cocos-ui-studio/psd-import";
import type { StudioAsset } from "../model";
import type { ImportedProject } from "../project-package";
import { safeEngineName, sha256Hex } from "./hash";
import {
  escapeXml,
  looksLikeZipBytes,
  normalizeZipPath,
  parseHexColor,
  parseXml,
  rasterizeShapePng,
  readPngDimensions,
  type XmlNode,
} from "./xml";

const MAX_ZIP_ENTRIES = 5000;
const MAX_JSON_BYTES = 24 * 1024 * 1024;
const MAX_RENDERED_NODES = 60;
const IMAGE_BATCH_SIZE = 30;

export interface FigmaParsedLink {
  fileKey: string;
  nodeId?: string;
}

export interface FigmaAssetInput {
  blob: Blob;
  width?: number;
  height?: number;
  fileName?: string;
}

export interface FigmaParseResult {
  uiir: UiProject;
  assets: StudioAsset[];
  warnings: string[];
}

export interface FigmaUrlImportOptions {
  url: string;
  token: string;
  scale?: 1 | 2;
  onProgress?: (stage: string) => void;
  fetchImpl?: typeof fetch;
}

type UnknownRec = Record<string, unknown>;
const isRec = (v: unknown): v is UnknownRec => typeof v === "object" && v !== null && !Array.isArray(v);

function figmaColorToHex(raw: unknown): { hex: string; r: number; g: number; b: number; alpha: number } {
  if (!isRec(raw)) return { hex: "#ffffff", r: 255, g: 255, b: 255, alpha: 1 };
  const r = Math.max(0, Math.min(255, Math.round(Number(raw.r ?? 0) * 255)));
  const g = Math.max(0, Math.min(255, Math.round(Number(raw.g ?? 0) * 255)));
  const b = Math.max(0, Math.min(255, Math.round(Number(raw.b ?? 0) * 255)));
  const a = typeof raw.a === "number" ? Math.max(0, Math.min(1, raw.a)) : 1;
  const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  return { hex, r, g, b, alpha: a };
}

/** Parse a Figma file/design URL (or bare fileKey) and normalize its `node-id` query parameter (`12-34` → `12:34`). */
export function parseFigmaUrl(input: string): FigmaParsedLink | null {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return null;

  if (/^[A-Za-z0-9]{15,36}$/.test(trimmed)) {
    return { fileKey: trimmed };
  }

  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  if (!/(^|\.)figma\.com$/i.test(parsed.hostname)) return null;
  const pathMatch = /^\/(?:design|file|proto|board)\/([A-Za-z0-9]{8,40})(?:\/|$)/i.exec(parsed.pathname);
  if (!pathMatch) return null;

  const fileKey = pathMatch[1]!;
  const rawNodeId = parsed.searchParams.get("node-id");
  if (!rawNodeId) return { fileKey };

  const decoded = decodeURIComponent(rawNodeId).trim();
  const nodeId = decoded.includes(":") ? decoded : decoded.replace(/-/g, ":");
  return { fileKey, ...(nodeId ? { nodeId } : {}) };
}

function makeNodeId(seed: string, seq: number): string {
  return `fig_${sha256Hex(`${seed}:${seq}`).slice(0, 12)}`;
}

function safeFileNameOnly(raw: string, fallback: string): string {
  const leaf = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = leaf.replace(/[^\w.\-\u4e00-\u9fa5]/g, "_").replace(/^\.+/, "");
  return cleaned || fallback;
}

function toUiAssetsOnly(assets: StudioAsset[]): UiAsset[] {
  return assets.map((asset) => ({
    id: asset.id,
    fileName: asset.fileName,
    relativePath: asset.relativePath,
    mimeType: asset.mimeType,
    source: asset.source,
    ...(asset.kind ? { kind: asset.kind } : {}),
    ...(asset.width ? { width: asset.width } : {}),
    ...(asset.height ? { height: asset.height } : {}),
    ...(asset.contentHash ? { contentHash: asset.contentHash } : {}),
    ...(asset.slice ? { slice: asset.slice } : {}),
  }));
}

function findNodeById(node: UnknownRec, targetId: string): UnknownRec | undefined {
  if (node.id === targetId) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (isRec(child)) {
        const hit = findNodeById(child, targetId);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

function findDefaultRootFrame(raw: UnknownRec, nodeId?: string): { rootNode: UnknownRec; fileName: string } {
  const fileName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "FigmaUI";

  if (isRec(raw.nodes)) {
    const entries = Object.entries(raw.nodes);
    const chosen = (nodeId && isRec(raw.nodes[nodeId]) ? raw.nodes[nodeId] : entries[0]?.[1]) as UnknownRec | undefined;
    if (isRec(chosen) && isRec(chosen.document)) {
      return { rootNode: chosen.document, fileName: typeof chosen.document.name === "string" ? chosen.document.name : fileName };
    }
  }

  if (isRec(raw.document)) {
    const doc = raw.document;
    if (nodeId) {
      const hit = findNodeById(doc, nodeId);
      if (hit) return { rootNode: hit, fileName: typeof hit.name === "string" ? hit.name : fileName };
    }
    const pages = Array.isArray(doc.children) ? doc.children.filter(isRec) : [];
    for (const page of pages) {
      const top = Array.isArray(page.children) ? page.children.filter(isRec) : [];
      const frame =
        top.find((c) => c.visible !== false && (c.type === "FRAME" || c.type === "COMPONENT" || c.type === "COMPONENT_SET" || c.type === "SECTION"))
        ?? top.find((c) => c.visible !== false)
        ?? top[0];
      if (frame) return { rootNode: frame, fileName: typeof frame.name === "string" && frame.name.trim() ? frame.name.trim() : fileName };
    }
    return { rootNode: doc, fileName };
  }

  return { rootNode: raw, fileName };
}

function getBbox(node: UnknownRec): { x: number; y: number; width: number; height: number } | undefined {
  const box = isRec(node.absoluteBoundingBox) ? node.absoluteBoundingBox : isRec(node.absoluteRenderBounds) ? node.absoluteRenderBounds : undefined;
  if (!box) return undefined;
  const x = Number(box.x);
  const y = Number(box.y);
  const w = Number(box.width);
  const h = Number(box.height);
  if (![x, y, w, h].every(Number.isFinite)) return undefined;
  return { x, y, width: w, height: h };
}

function primarySolidFill(node: UnknownRec): { hex: string; r: number; g: number; b: number; a: number } | undefined {
  if (!Array.isArray(node.fills)) return undefined;
  for (const fill of node.fills) {
    if (!isRec(fill) || fill.visible === false) continue;
    if (fill.type === "SOLID" && isRec(fill.color)) {
      const c = figmaColorToHex(fill.color);
      const fillOpacity = typeof fill.opacity === "number" ? fill.opacity : 1;
      const a = Math.max(0, Math.min(1, c.alpha * fillOpacity));
      if (a > 0) return { hex: c.hex, r: c.r, g: c.g, b: c.b, a };
    }
    if (typeof fill.type === "string" && fill.type.startsWith("GRADIENT_") && Array.isArray(fill.gradientStops)) {
      const stop = fill.gradientStops.find(isRec);
      if (stop && isRec(stop.color)) {
        const c = figmaColorToHex(stop.color);
        if (c.alpha > 0) return { hex: c.hex, r: c.r, g: c.g, b: c.b, a: c.alpha };
      }
    }
  }
  return undefined;
}

function primaryImageRef(node: UnknownRec): string | undefined {
  if (!Array.isArray(node.fills)) return undefined;
  for (const fill of node.fills) {
    if (isRec(fill) && fill.visible !== false && fill.type === "IMAGE" && typeof fill.imageRef === "string") {
      return fill.imageRef;
    }
  }
  return undefined;
}

function primarySolidStroke(node: UnknownRec): { hex: string; r: number; g: number; b: number; a: number; width: number } | undefined {
  if (!Array.isArray(node.strokes)) return undefined;
  const strokeWeight = typeof node.strokeWeight === "number" && node.strokeWeight > 0 ? node.strokeWeight : 1;
  for (const st of node.strokes) {
    if (!isRec(st) || st.visible === false) continue;
    if (st.type === "SOLID" && isRec(st.color)) {
      const c = figmaColorToHex(st.color);
      const op = typeof st.opacity === "number" ? st.opacity : 1;
      const a = Math.max(0, Math.min(1, c.alpha * op));
      if (a > 0) return { hex: c.hex, r: c.r, g: c.g, b: c.b, a, width: strokeWeight };
    }
  }
  return undefined;
}

function extractDropShadow(node: UnknownRec): UiTextStyle["shadow"] | undefined {
  if (!Array.isArray(node.effects)) return undefined;
  for (const eff of node.effects) {
    if (!isRec(eff) || eff.visible === false || eff.type !== "DROP_SHADOW") continue;
    if (!isRec(eff.color)) continue;
    const c = figmaColorToHex(eff.color);
    const off = isRec(eff.offset) ? eff.offset : {};
    return {
      color: c.hex,
      offsetX: Number.isFinite(Number(off.x)) ? Number(off.x) : 0,
      offsetY: Number.isFinite(Number(off.y)) ? Number(off.y) : 2,
      blur: Math.max(0, Number.isFinite(Number(eff.radius)) ? Number(eff.radius) : 2),
    };
  }
  return undefined;
}

function parseNodeSlice(name: string, w?: number, h?: number): UiSlice | undefined {
  const slice = parseLayerName(name).slice;
  if (!slice) return undefined;
  if (w && h && slice.left + slice.right < w && slice.top + slice.bottom < h) {
    return slice;
  }
  return undefined;
}

/**
 * Convert a Figma JSON document (file, `/nodes` payload, or standalone node) to UIIR + StudioAssets.
 */
export async function parseFigmaDocumentToUiir(
  raw: unknown,
  assetsByKey: Map<string, FigmaAssetInput> = new Map(),
  options: { fileName?: string; nodeId?: string } = {},
): Promise<FigmaParseResult> {
  if (!isRec(raw)) throw new Error("Figma JSON 根结构无效");
  const { rootNode, fileName } = findDefaultRootFrame(raw, options.nodeId);
  const warnings: string[] = [];

  const rootBox = getBbox(rootNode);
  const rootX = rootBox?.x ?? 0;
  const rootY = rootBox?.y ?? 0;
  const canvasW = Math.max(16, Math.round(rootBox?.width ?? 1280));
  const canvasH = Math.max(16, Math.round(rootBox?.height ?? 720));
  const rootFill = primarySolidFill(rootNode);
  const bgColor = rootFill?.hex ?? "#1f2937";

  const registeredAssets = new Map<string, StudioAsset>();
  const assetByBlobKey = new Map<string, string>();
  const usedAssetIds = new Set<string>();
  const usedRelPaths = new Set<string>();
  const canBlob = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  let nodeSeq = 0;

  const uniqueRelPath = (fileNameCandidate: string): string => {
    const dot = fileNameCandidate.lastIndexOf(".");
    const stem = dot > 0 ? fileNameCandidate.slice(0, dot) : fileNameCandidate;
    const ext = dot > 0 ? fileNameCandidate.slice(dot) : ".png";
    let rel = `assets/${fileNameCandidate}`;
    let idx = 2;
    while (usedRelPaths.has(rel)) {
      rel = `assets/${stem}_${idx}${ext}`;
      idx += 1;
    }
    usedRelPaths.add(rel);
    return rel;
  };

  const uniqueAssetId = (hint: string): string => {
    const clean = safeEngineName(hint, "fig").toLowerCase().slice(0, 24);
    let id = clean.startsWith("fig_") ? clean : `fig_${clean}`;
    let idx = 2;
    while (usedAssetIds.has(id)) {
      id = `fig_${clean}_${idx}`;
      idx += 1;
    }
    usedAssetIds.add(id);
    return id;
  };

  const registerInputAsset = async (
    input: FigmaAssetInput,
    hintName: string,
    sliceFromName?: string,
  ): Promise<string> => {
    const bytes = new Uint8Array(await input.blob.arrayBuffer());
    const hash = sha256Hex(bytes);
    const cacheKey = `${hash}:${sliceFromName ?? ""}`;
    const existing = assetByBlobKey.get(cacheKey);
    if (existing) return existing;

    const dims = readPngDimensions(bytes);
    const w = input.width ?? dims?.width;
    const h = input.height ?? dims?.height;
    const id = uniqueAssetId(hintName);
    const fileNameClean = safeFileNameOnly(input.fileName ?? `${hintName}.png`, `${id}.png`);
    const relativePath = uniqueRelPath(fileNameClean);
    const slice = sliceFromName ? parseNodeSlice(sliceFromName, w, h) : undefined;

    registeredAssets.set(id, {
      id,
      fileName: fileNameClean,
      relativePath,
      mimeType: input.blob.type || "image/png",
      ...(w && w > 0 ? { width: w } : {}),
      ...(h && h > 0 ? { height: h } : {}),
      source: "manual",
      kind: "image",
      contentHash: hash,
      ...(slice ? { slice } : {}),
      blob: input.blob,
      ...(canBlob ? { previewUrl: URL.createObjectURL(input.blob) } : {}),
    });
    assetByBlobKey.set(cacheKey, id);
    return id;
  };

  const registerRasterShape = async (
    name: string,
    kind: "rect" | "ellipse",
    w: number,
    h: number,
    fill?: { r: number; g: number; b: number; a: number },
    stroke?: { r: number; g: number; b: number; a: number; width: number },
    radius = 0,
    sliceName?: string,
  ): Promise<string> => {
    const png = await rasterizeShapePng({ kind, width: w, height: h, fill, stroke, radius });
    const blob = new Blob([png.bytes as Uint8Array<ArrayBuffer>], { type: "image/png" });
    return registerInputAsset({ blob, width: png.width, height: png.height, fileName: `${safeEngineName(name, "shape")}.png` }, name, sliceName);
  };

  const findAssetForFigmaNode = (node: UnknownRec): FigmaAssetInput | undefined => {
    const id = typeof node.id === "string" ? node.id : undefined;
    const imageRef = primaryImageRef(node);
    const name = typeof node.name === "string" ? node.name : undefined;
    if (id && assetsByKey.has(id)) return assetsByKey.get(id);
    if (imageRef && assetsByKey.has(imageRef)) return assetsByKey.get(imageRef);
    if (name) {
      if (assetsByKey.has(name)) return assetsByKey.get(name);
      const norm = safeEngineName(name).toLowerCase();
      if (assetsByKey.has(norm)) return assetsByKey.get(norm);
    }
    return undefined;
  };

  const convertText = (node: UnknownRec, seq: number): UiNode => {
    const box = getBbox(node);
    const x = box ? Math.round(box.x - rootX) : 0;
    const y = box ? Math.round(box.y - rootY) : 0;
    const w = box ? Math.max(0, Math.round(box.width)) : 120;
    const h = box ? Math.max(0, Math.round(box.height)) : 36;
    const st = isRec(node.style) ? node.style : {};
    const fontSize = Math.max(1, Math.round(Number(st.fontSize) || 24));
    const fill = primarySolidFill(node);
    const stroke = primarySolidStroke(node);
    const shadow = extractDropShadow(node);
    const rawH = String(st.textAlignHorizontal ?? "LEFT").toUpperCase();
    const rawV = String(st.textAlignVertical ?? "TOP").toUpperCase();
    const hAlign: UiTextStyle["horizontalAlign"] = rawH === "CENTER" ? "center" : rawH === "RIGHT" ? "right" : "left";
    const vAlign: UiTextStyle["verticalAlign"] = rawV === "CENTER" ? "center" : rawV === "BOTTOM" ? "bottom" : "top";
    const lh = Number(st.lineHeightPx);
    const fontFamily = typeof st.fontFamily === "string" && st.fontFamily.trim() ? st.fontFamily.trim() : undefined;

    const textStyle: UiTextStyle = {
      fontSize,
      color: fill?.hex ?? "#ffffff",
      horizontalAlign: hAlign,
      verticalAlign: vAlign,
      ...(fontFamily ? { fontFamily } : {}),
      ...(Number(st.fontWeight ?? 400) >= 600 ? { bold: true } : {}),
      ...(st.italic ? { italic: true } : {}),
      ...(Number.isFinite(lh) && lh > 0 ? { lineHeight: Math.round(lh) } : {}),
      ...(stroke ? { outline: { color: stroke.hex, width: stroke.width } } : {}),
      ...(shadow ? { shadow } : {}),
    };

    const name = typeof node.name === "string" && node.name.trim() ? node.name.trim() : "Text";
    return {
      id: makeNodeId(String(node.id ?? name), seq),
      name,
      kind: "text",
      frame: { x, y, width: w, height: h },
      visible: node.visible !== false,
      opacity: typeof node.opacity === "number" ? Math.max(0, Math.min(1, node.opacity)) : 1,
      source: "manual",
      text: String(node.characters ?? ""),
      textStyle,
      children: [],
    };
  };

  const convertNode = async (node: UnknownRec): Promise<UiNode | undefined> => {
    const seq = ++nodeSeq;
    const type = String(node.type ?? "FRAME").toUpperCase();
    const name = typeof node.name === "string" && node.name.trim() ? node.name.trim() : type;
    if (type === "TEXT") return convertText(node, seq);

    const box = getBbox(node);
    const x = box ? Math.round(box.x - rootX) : 0;
    const y = box ? Math.round(box.y - rootY) : 0;
    const w = box ? Math.max(0, Math.round(box.width)) : 100;
    const h = box ? Math.max(0, Math.round(box.height)) : 100;
    const visible = node.visible !== false;
    const opacity = typeof node.opacity === "number" ? Math.max(0, Math.min(1, node.opacity)) : 1;

    const rawChildren = Array.isArray(node.children) ? node.children.filter(isRec) : [];
    const childNodes: UiNode[] = [];
    for (const child of rawChildren) {
      const converted = await convertNode(child);
      if (converted) childNodes.push(converted);
    }

    const matchedInput = findAssetForFigmaNode(node);
    const fill = primarySolidFill(node);
    const stroke = primarySolidStroke(node);
    const radius = typeof node.cornerRadius === "number" && node.cornerRadius > 0 ? node.cornerRadius : 0;
    const isEllipse = type === "ELLIPSE";
    const isContainerType = type === "FRAME" || type === "GROUP" || type === "COMPONENT" || type === "COMPONENT_SET" || type === "INSTANCE" || type === "SECTION";

    let selfAssetId: string | undefined;
    if (matchedInput) {
      selfAssetId = await registerInputAsset(matchedInput, name, name);
    } else if (w > 0 && h > 0 && (fill || stroke || primaryImageRef(node))) {
      selfAssetId = await registerRasterShape(
        name,
        isEllipse ? "ellipse" : "rect",
        w,
        h,
        fill ? { r: fill.r, g: fill.g, b: fill.b, a: fill.a } : primaryImageRef(node) ? { r: 226, g: 232, b: 240, a: 1 } : undefined,
        stroke ? { r: stroke.r, g: stroke.g, b: stroke.b, a: stroke.a, width: stroke.width } : undefined,
        radius,
        name,
      );
      if (primaryImageRef(node)) {
        warnings.push(`节点「${name}」包含外部图片填充，离线 JSON 中未附带位图文件，已用占位矩形替代；使用“链接在线导入”或随包附带 PNG 可保留原图`);
      }
    }

    // Button detection (`btn_` prefix or button naming with label text)
    if (/^(btn_|button_)/i.test(name)) {
      let bgAssetId = selfAssetId;
      let btnText: string | undefined;
      let btnTextStyle: UiTextStyle | undefined;
      const remaining: UiNode[] = [];

      for (const ch of childNodes) {
        if (!bgAssetId && ch.kind === "image" && ch.assetId) {
          bgAssetId = ch.assetId;
          continue;
        }
        if (btnText === undefined && ch.kind === "text") {
          btnText = ch.text;
          btnTextStyle = ch.textStyle;
          continue;
        }
        remaining.push(ch);
      }

      return {
        id: makeNodeId(String(node.id ?? name), seq),
        name,
        kind: "button",
        frame: { x, y, width: w, height: h },
        visible,
        opacity,
        source: "manual",
        ...(bgAssetId ? { assetId: bgAssetId } : {}),
        ...(btnText !== undefined ? { text: btnText } : {}),
        ...(btnTextStyle ? { textStyle: btnTextStyle } : {}),
        children: remaining,
      };
    }

    if (isContainerType && childNodes.length > 0) {
      const childrenWithBg: UiNode[] = selfAssetId
        ? [
            {
              id: makeNodeId(`${name}_bg`, ++nodeSeq),
              name: `${name}_bg`,
              kind: "image",
              frame: { x, y, width: w, height: h },
              visible: true,
              opacity: 1,
              source: "manual",
              assetId: selfAssetId,
              children: [],
            },
            ...childNodes,
          ]
        : childNodes;

      return {
        id: makeNodeId(String(node.id ?? name), seq),
        name,
        kind: "container",
        frame: { x, y, width: w, height: h },
        visible,
        opacity,
        source: "manual",
        children: childrenWithBg,
      };
    }

    return {
      id: makeNodeId(String(node.id ?? name), seq),
      name,
      kind: selfAssetId ? "image" : "container",
      frame: { x, y, width: w, height: h },
      visible,
      opacity,
      source: "manual",
      ...(selfAssetId ? { assetId: selfAssetId } : {}),
      children: childNodes,
    };
  };

  const rootChildrenSource = Array.isArray(rootNode.children) ? rootNode.children.filter(isRec) : [rootNode];
  const children: UiNode[] = [];
  for (const child of rootChildrenSource) {
    const converted = await convertNode(child);
    if (converted) children.push(converted);
  }

  const projectName = safeEngineName(
    (options.fileName ? options.fileName.replace(/\.(json|zip|svg)$/i, "") : "") || fileName,
    "FigmaProject",
  );
  const studioAssets = [...registeredAssets.values()];

  const uiir: UiProject = {
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: { width: canvasW, height: canvasH, backgroundColor: bgColor },
    assets: toUiAssetsOnly(studioAssets),
    root: {
      id: `fig_root_${sha256Hex(projectName).slice(0, 10)}`,
      name: "Canvas",
      kind: "container",
      frame: { x: 0, y: 0, width: canvasW, height: canvasH },
      visible: true,
      opacity: 1,
      source: "manual",
      children,
    },
  };
  assertValidProject(uiir);

  return { uiir, assets: studioAssets, warnings };
}

function decodeBase64Bytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function parseSvgTransform(raw?: string): { tx: number; ty: number } {
  if (!raw) return { tx: 0, ty: 0 };
  const t = /translate\(\s*([+-]?[0-9.]+)(?:[\s,]+([+-]?[0-9.]+))?\s*\)/i.exec(raw);
  if (t) {
    return { tx: Number(t[1]) || 0, ty: t[2] !== undefined ? Number(t[2]) || 0 : 0 };
  }
  const m = /matrix\(\s*([+-]?[0-9.]+)[\s,]+([+-]?[0-9.]+)[\s,]+([+-]?[0-9.]+)[\s,]+([+-]?[0-9.]+)[\s,]+([+-]?[0-9.]+)[\s,]+([+-]?[0-9.]+)\s*\)/i.exec(raw);
  if (m) {
    return { tx: Number(m[5]) || 0, ty: Number(m[6]) || 0 };
  }
  return { tx: 0, ty: 0 };
}

function estimatePathBounds(attr: string | undefined): { x: number; y: number; width: number; height: number } | undefined {
  if (!attr) return undefined;
  const nums = attr.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number).filter(Number.isFinite);
  if (!nums || nums.length < 4) return undefined;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const px = nums[i]!;
    const py = nums[i + 1]!;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  return { x: minX, y: minY, width: w, height: h };
}

function collectSvgText(node: XmlNode): string {
  const parts: string[] = [];
  if (node.text.trim()) parts.push(node.text);
  for (const child of node.children) {
    if (child.tag === "tspan") parts.push(collectSvgText(child));
  }
  return parts.join("").trim();
}

async function rasterizeSvgSnippetInBrowser(
  innerMarkup: string,
  vx: number,
  vy: number,
  vw: number,
  vh: number,
): Promise<Uint8Array | undefined> {
  if (typeof document === "undefined" || typeof Image === "undefined" || typeof URL.createObjectURL !== "function") {
    return undefined;
  }
  const w = Math.max(1, Math.min(512, Math.round(vw)));
  const h = Math.max(1, Math.min(512, Math.round(vh)));
  const svgDoc = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${vx} ${vy} ${vw} ${vh}">${innerMarkup}</svg>`;
  const blobUrl = URL.createObjectURL(new Blob([svgDoc], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = blobUrl;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, w, h);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!pngBlob) return undefined;
    return new Uint8Array(await pngBlob.arrayBuffer());
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/** Parse a Figma-exported `.svg` file into UIIR + PNG/raster StudioAssets. */
export async function parseFigmaSvgToUiir(svgText: string, fileName = "FigmaSVG"): Promise<ImportedProject> {
  const rootSvg = parseXml(svgText);
  if (!rootSvg || rootSvg.tag !== "svg") {
    throw new Error("无效的 SVG 文件：缺少 <svg> 根节点");
  }

  let vbX = 0;
  let vbY = 0;
  let canvasW = Number.parseFloat(rootSvg.attrs.width ?? "") || 0;
  let canvasH = Number.parseFloat(rootSvg.attrs.height ?? "") || 0;
  if (rootSvg.attrs.viewBox) {
    const parts = rootSvg.attrs.viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      vbX = parts[0]!;
      vbY = parts[1]!;
      if (!canvasW) canvasW = parts[2]!;
      if (!canvasH) canvasH = parts[3]!;
    }
  }
  canvasW = Math.max(16, Math.round(canvasW || 1280));
  canvasH = Math.max(16, Math.round(canvasH || 720));

  const registeredAssets: StudioAsset[] = [];
  const usedRelPaths = new Set<string>();
  const usedIds = new Set<string>();
  const canBlob = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const warnings: string[] = [];
  let seq = 0;

  const addBinaryAsset = (name: string, bytes: Uint8Array, mimeType: string, width?: number, height?: number): string => {
    const clean = safeEngineName(name, "svg_img").toLowerCase().slice(0, 24);
    let id = `fig_${clean}`;
    let idx = 2;
    while (usedIds.has(id)) {
      id = `fig_${clean}_${idx}`;
      idx += 1;
    }
    usedIds.add(id);

    const ext = mimeType === "image/jpeg" ? ".jpg" : mimeType === "image/webp" ? ".webp" : ".png";
    const fileStem = safeFileNameOnly(name, id).replace(/\.(png|jpe?g|webp)$/i, "");
    let rel = `assets/${fileStem}${ext}`;
    let rIdx = 2;
    while (usedRelPaths.has(rel)) {
      rel = `assets/${fileStem}_${rIdx}${ext}`;
      rIdx += 1;
    }
    usedRelPaths.add(rel);

    const dims = mimeType === "image/png" ? readPngDimensions(bytes) : undefined;
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType });
    registeredAssets.push({
      id,
      fileName: rel.slice("assets/".length),
      relativePath: rel,
      mimeType,
      width: width ?? dims?.width,
      height: height ?? dims?.height,
      source: "manual",
      kind: "image",
      contentHash: sha256Hex(bytes),
      blob,
      ...(canBlob ? { previewUrl: URL.createObjectURL(blob) } : {}),
    });
    return id;
  };

  const walk = async (el: XmlNode, tx: number, ty: number, parentOpacity: number): Promise<UiNode | undefined> => {
    const { tx: dtx, ty: dty } = parseSvgTransform(el.attrs.transform);
    const nx = tx + dtx;
    const ny = ty + dty;
    const opAttr = el.attrs.opacity !== undefined ? Number.parseFloat(el.attrs.opacity) : 1;
    const opacity = Math.max(0, Math.min(1, parentOpacity * (Number.isFinite(opAttr) ? opAttr : 1)));
    const visible = el.attrs.display !== "none" && el.attrs.visibility !== "hidden";
    const nodeName = el.attrs.id || el.attrs["data-name"] || el.tag;

    if (el.tag === "defs" || el.tag === "clipPath" || el.tag === "mask" || el.tag === "title" || el.tag === "desc") {
      return undefined;
    }

    if (el.tag === "g") {
      const children: UiNode[] = [];
      for (const child of el.children) {
        const res = await walk(child, nx, ny, opacity);
        if (res) children.push(res);
      }
      if (children.length === 0) return undefined;
      let minX = Infinity;
      let minY = Infinity;
      let maxR = -Infinity;
      let maxB = -Infinity;
      for (const c of children) {
        if (c.frame.x < minX) minX = c.frame.x;
        if (c.frame.y < minY) minY = c.frame.y;
        if (c.frame.x + c.frame.width > maxR) maxR = c.frame.x + c.frame.width;
        if (c.frame.y + c.frame.height > maxB) maxB = c.frame.y + c.frame.height;
      }
      return {
        id: makeNodeId(nodeName, ++seq),
        name: nodeName,
        kind: "container",
        frame: { x: minX, y: minY, width: Math.max(1, maxR - minX), height: Math.max(1, maxB - minY) },
        visible,
        opacity,
        source: "manual",
        children,
      };
    }

    if (el.tag === "image") {
      const href = el.attrs.href ?? el.attrs["xlink:href"] ?? "";
      const dataMatch = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(href.trim());
      const x = Math.round(nx - vbX + (Number.parseFloat(el.attrs.x ?? "0") || 0));
      const y = Math.round(ny - vbY + (Number.parseFloat(el.attrs.y ?? "0") || 0));
      const w = Math.max(1, Math.round(Number.parseFloat(el.attrs.width ?? "100") || 100));
      const h = Math.max(1, Math.round(Number.parseFloat(el.attrs.height ?? "100") || 100));
      if (!dataMatch) {
        warnings.push(`SVG 图片节点「${nodeName}」不是内嵌 Base64 位图，已保留占位容器`);
        return { id: makeNodeId(nodeName, ++seq), name: nodeName, kind: "container", frame: { x, y, width: w, height: h }, visible, opacity, source: "manual", children: [] };
      }
      const mime = dataMatch[1]!.toLowerCase() === "image/jpg" ? "image/jpeg" : dataMatch[1]!.toLowerCase();
      const bytes = decodeBase64Bytes(dataMatch[2]!);
      const assetId = addBinaryAsset(nodeName, bytes, mime, w, h);
      return { id: makeNodeId(nodeName, ++seq), name: nodeName, kind: "image", frame: { x, y, width: w, height: h }, visible, opacity, source: "manual", assetId, children: [] };
    }

    if (el.tag === "text") {
      const content = collectSvgText(el);
      if (!content) return undefined;
      const fontSize = Math.max(1, Math.round(Number.parseFloat(el.attrs["font-size"] ?? "24") || 24));
      const rawX = (Number.parseFloat(el.attrs.x ?? "0") || 0) + nx - vbX;
      const rawY = (Number.parseFloat(el.attrs.y ?? String(fontSize)) || fontSize) + ny - vbY;
      const anchor = (el.attrs["text-anchor"] ?? "start").toLowerCase();
      const w = Math.max(16, Math.round(content.length * fontSize * 0.85));
      const h = Math.max(16, Math.round(fontSize * 1.4));
      const left = anchor === "middle" ? Math.round(rawX - w / 2) : anchor === "end" ? Math.round(rawX - w) : Math.round(rawX);
      const top = Math.round(rawY - fontSize * 0.85);
      const color = parseHexColor(el.attrs.fill, "#ffffff");
      const hAlign: UiTextStyle["horizontalAlign"] = anchor === "middle" ? "center" : anchor === "end" ? "right" : "left";
      const weight = el.attrs["font-weight"];
      const bold = weight === "bold" || Number(weight) >= 600;
      return {
        id: makeNodeId(nodeName, ++seq),
        name: nodeName === "text" ? content.slice(0, 16) : nodeName,
        kind: "text",
        frame: { x: left, y: top, width: w, height: h },
        visible,
        opacity,
        source: "manual",
        text: content,
        textStyle: {
          fontSize,
          color: color.hex,
          horizontalAlign: hAlign,
          verticalAlign: "center",
          ...(el.attrs["font-family"] ? { fontFamily: el.attrs["font-family"] } : {}),
          ...(bold ? { bold: true } : {}),
          ...(el.attrs["font-style"] === "italic" ? { italic: true } : {}),
        },
        children: [],
      };
    }

    if (el.tag === "rect" || el.tag === "circle" || el.tag === "ellipse") {
      let x = 0;
      let y = 0;
      let w = 0;
      let h = 0;
      let radius = 0;
      if (el.tag === "rect") {
        x = Math.round(nx - vbX + (Number.parseFloat(el.attrs.x ?? "0") || 0));
        y = Math.round(ny - vbY + (Number.parseFloat(el.attrs.y ?? "0") || 0));
        w = Math.max(1, Math.round(Number.parseFloat(el.attrs.width ?? "0") || 0));
        h = Math.max(1, Math.round(Number.parseFloat(el.attrs.height ?? "0") || 0));
        radius = Number.parseFloat(el.attrs.rx ?? el.attrs.ry ?? "0") || 0;
      } else {
        const cx = nx - vbX + (Number.parseFloat(el.attrs.cx ?? "0") || 0);
        const cy = ny - vbY + (Number.parseFloat(el.attrs.cy ?? "0") || 0);
        const rx = Number.parseFloat(el.attrs.r ?? el.attrs.rx ?? "0") || 0;
        const ry = Number.parseFloat(el.attrs.r ?? el.attrs.ry ?? "0") || 0;
        x = Math.round(cx - rx);
        y = Math.round(cy - ry);
        w = Math.max(1, Math.round(rx * 2));
        h = Math.max(1, Math.round(ry * 2));
      }
      if (w <= 0 || h <= 0) return undefined;

      const fillParsed = el.attrs.fill === "none" ? undefined : parseHexColor(el.attrs.fill ?? "#ffffff", "#ffffff");
      const fillAlphaMult = el.attrs["fill-opacity"] !== undefined ? Number.parseFloat(el.attrs["fill-opacity"]) : 1;
      const strokeParsed = el.attrs.stroke && el.attrs.stroke !== "none" ? parseHexColor(el.attrs.stroke, "#000000") : undefined;
      const strokeW = Number.parseFloat(el.attrs["stroke-width"] ?? "1") || 1;

      const png = await rasterizeShapePng({
        kind: el.tag === "rect" ? "rect" : "ellipse",
        width: w,
        height: h,
        ...(fillParsed && fillParsed.alpha * fillAlphaMult > 0
          ? { fill: { r: fillParsed.r, g: fillParsed.g, b: fillParsed.b, a: fillParsed.alpha * fillAlphaMult } }
          : {}),
        ...(strokeParsed && strokeParsed.alpha > 0
          ? { stroke: { r: strokeParsed.r, g: strokeParsed.g, b: strokeParsed.b, a: strokeParsed.alpha, width: strokeW } }
          : {}),
        radius,
      });
      const assetId = addBinaryAsset(nodeName, png.bytes, "image/png", png.width, png.height);
      return { id: makeNodeId(nodeName, ++seq), name: nodeName, kind: "image", frame: { x, y, width: w, height: h }, visible, opacity, source: "manual", assetId, children: [] };
    }

    if (el.tag === "path" || el.tag === "polygon" || el.tag === "polyline") {
      const b = estimatePathBounds(el.attrs.d ?? el.attrs.points);
      if (!b) return undefined;
      const x = Math.round(nx - vbX + b.x);
      const y = Math.round(ny - vbY + b.y);
      const w = Math.max(1, Math.round(b.width));
      const h = Math.max(1, Math.round(b.height));
      const attrsStr = Object.entries(el.attrs).map(([k, v]) => `${k}="${escapeXml(v)}"`).join(" ");
      const rendered = await rasterizeSvgSnippetInBrowser(`<${el.tag} ${attrsStr}/>`, b.x, b.y, b.width, b.height);
      let bytes = rendered;
      if (!bytes) {
        const fillParsed = el.attrs.fill === "none" ? parseHexColor(el.attrs.stroke ?? "#64748b", "#64748b") : parseHexColor(el.attrs.fill ?? "#64748b", "#64748b");
        const fallback = await rasterizeShapePng({
          kind: "rect",
          width: w,
          height: h,
          fill: { r: fillParsed.r, g: fillParsed.g, b: fillParsed.b, a: Math.max(0.2, fillParsed.alpha) },
        });
        bytes = fallback.bytes;
      }
      const assetId = addBinaryAsset(nodeName, bytes, "image/png", Math.min(512, w), Math.min(512, h));
      return { id: makeNodeId(nodeName, ++seq), name: nodeName, kind: "image", frame: { x, y, width: w, height: h }, visible, opacity, source: "manual", assetId, children: [] };
    }

    return undefined;
  };

  const children: UiNode[] = [];
  for (const el of rootSvg.children) {
    const res = await walk(el, 0, 0, 1);
    if (res) children.push(res);
  }

  const projectName = safeEngineName(fileName.replace(/\.svg$/i, ""), "FigmaSVG");
  const uiir: UiProject = {
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: { width: canvasW, height: canvasH, backgroundColor: "#1f2937" },
    assets: toUiAssetsOnly(registeredAssets),
    root: {
      id: `fig_svg_${sha256Hex(projectName).slice(0, 10)}`,
      name: "Canvas",
      kind: "container",
      frame: { x: 0, y: 0, width: canvasW, height: canvasH },
      visible: true,
      opacity: 1,
      source: "manual",
      children,
    },
  };
  assertValidProject(uiir);

  return {
    name: projectName,
    source: "blank",
    warnings,
    project: { ...uiir, assets: registeredAssets },
  };
}

/** Import a local Figma `.json`, `.svg`, or `.zip` (JSON/SVG + image exports). */
export async function importFigmaFile(
  input: Blob | ArrayBuffer | Uint8Array,
  fileName = "figma.json",
): Promise<ImportedProject> {
  const buf = input instanceof Blob ? new Uint8Array(await input.arrayBuffer()) : input instanceof ArrayBuffer ? new Uint8Array(input) : input;

  if (looksLikeZipBytes(buf)) {
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(buf);
    const jsonFiles: Array<{ path: string; bytes: Uint8Array }> = [];
    const svgFiles: Array<{ path: string; bytes: Uint8Array }> = [];
    const assetsByKey = new Map<string, FigmaAssetInput>();
    let count = 0;

    for (const [rawPath, obj] of Object.entries(zip.files)) {
      if (obj.dir) continue;
      count += 1;
      if (count > MAX_ZIP_ENTRIES) throw new Error(`压缩包内文件过多（最多 ${MAX_ZIP_ENTRIES} 个）`);
      const norm = normalizeZipPath(rawPath);
      if (!norm) throw new Error(`压缩包里包含不安全的路径：${rawPath}`);
      const bytes = await obj.async("uint8array");
      const lower = norm.toLowerCase();

      if (lower.endsWith(".json")) {
        if (bytes.byteLength > MAX_JSON_BYTES) throw new Error(`${norm} JSON 过大，拒绝导入`);
        jsonFiles.push({ path: norm, bytes });
      } else if (lower.endsWith(".svg")) {
        if (bytes.byteLength > MAX_JSON_BYTES) throw new Error(`${norm} SVG 过大，拒绝导入`);
        svgFiles.push({ path: norm, bytes });
      } else if (/\.(png|jpe?g|webp)$/i.test(lower)) {
        const mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : lower.endsWith(".webp") ? "image/webp" : "image/png";
        const leaf = norm.split("/").pop()!;
        const stem = leaf.replace(/\.(png|jpe?g|webp)$/i, "");
        const dims = mime === "image/png" ? readPngDimensions(bytes) : undefined;
        const entry: FigmaAssetInput = {
          blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }),
          fileName: leaf,
          ...(dims ? { width: dims.width, height: dims.height } : {}),
        };
        assetsByKey.set(stem, entry);
        assetsByKey.set(safeEngineName(stem).toLowerCase(), entry);
        assetsByKey.set(leaf, entry);
      }
    }

    if (jsonFiles.length > 0) {
      const target = jsonFiles[0]!;
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder("utf-8").decode(target.bytes));
      } catch {
        throw new Error(`${target.path} 不是合法的 JSON`);
      }
      const parsed = await parseFigmaDocumentToUiir(raw, assetsByKey, { fileName: target.path.split("/").pop() ?? fileName });
      return { name: parsed.uiir.name, source: "blank", warnings: parsed.warnings, project: { ...parsed.uiir, assets: parsed.assets } };
    }

    if (svgFiles.length > 0) {
      const target = svgFiles[0]!;
      return parseFigmaSvgToUiir(new TextDecoder("utf-8").decode(target.bytes), target.path.split("/").pop() ?? fileName);
    }

    throw new Error("压缩包内未找到 Figma .json 或 .svg 文件");
  }

  if (buf.byteLength > MAX_JSON_BYTES) {
    throw new Error("文件过大，请拆分页面或压缩资源后再导入");
  }
  const text = new TextDecoder("utf-8").decode(buf);
  const trimmed = text.trimStart();
  if (fileName.toLowerCase().endsWith(".svg") || trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) {
    return parseFigmaSvgToUiir(text, fileName);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw new Error("未识别的文件内容，请选择 Figma JSON、SVG 或包含两者的 .zip 压缩包");
  }
  const res = await parseFigmaDocumentToUiir(parsedJson, new Map(), { fileName });
  return { name: res.uiir.name, source: "blank", warnings: res.warnings, project: { ...res.uiir, assets: res.assets } };
}

function collectRenderIds(node: UnknownRec, out: Set<string>, isRoot = true): void {
  if (out.size >= MAX_RENDERED_NODES || node.visible === false) return;
  const type = String(node.type ?? "").toUpperCase();
  const id = typeof node.id === "string" ? node.id : undefined;
  const box = getBbox(node);
  const validSize = !box || (box.width > 0 && box.height > 0);

  if (!isRoot && id && validSize) {
    const hasImage = Boolean(primaryImageRef(node));
    const isComplexVector = type === "VECTOR" || type === "BOOLEAN_OPERATION" || type === "STAR" || type === "POLYGON" || type === "LINE";
    const isLeafShape = (type === "RECTANGLE" || type === "ELLIPSE") && (!Array.isArray(node.children) || node.children.length === 0);
    if (hasImage || isComplexVector || isLeafShape) {
      out.add(id);
    }
  }

  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (isRec(child)) collectRenderIds(child, out, false);
    }
  }
}

function describeFigmaHttpError(status: number, body: string): string {
  if (status === 401 || status === 403) return "Figma Token 无效或无权访问该文件，请检查 Personal Access Token 权限";
  if (status === 404) return "找不到该 Figma 文件或节点（请确认链接与文件权限）";
  if (status === 429) return "Figma API 请求过于频繁，请稍后重试";
  return `Figma 接口返回 ${status}${body ? `：${body.slice(0, 120)}` : ""}`;
}

/** Fetch a Figma design file/node live from Figma REST API using the user's Personal Access Token. */
export async function importFigmaFromUrl(options: FigmaUrlImportOptions): Promise<ImportedProject> {
  const link = parseFigmaUrl(options.url);
  if (!link) throw new Error("请输入有效的 Figma 设计链接（如 figma.com/design/...）");

  const token = String(options.token ?? "").trim();
  if (!token) throw new Error("请填写 Figma Personal Access Token");

  const doFetch = options.fetchImpl ?? fetch;
  const scale = options.scale ?? 2;
  const headers = { "X-Figma-Token": token };

  options.onProgress?.("正在读取 Figma 文档结构…");
  const apiUrl = link.nodeId
    ? `https://api.figma.com/v1/files/${link.fileKey}/nodes?ids=${encodeURIComponent(link.nodeId)}`
    : `https://api.figma.com/v1/files/${link.fileKey}?depth=6`;

  let fileRes: Response;
  try {
    fileRes = await doFetch(apiUrl, { headers });
  } catch (err) {
    throw new Error(`连接 Figma 失败（请检查网络或代理设置）：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!fileRes.ok) {
    const errText = await fileRes.text().catch(() => "");
    throw new Error(describeFigmaHttpError(fileRes.status, errText));
  }

  const rawJson = (await fileRes.json()) as unknown;
  const { rootNode } = findDefaultRootFrame(isRec(rawJson) ? rawJson : {}, link.nodeId);

  const renderIds = new Set<string>();
  collectRenderIds(rootNode, renderIds, true);
  const assetsByKey = new Map<string, FigmaAssetInput>();
  const idList = [...renderIds];

  if (idList.length > 0) {
    const total = idList.length;
    let downloaded = 0;
    for (let i = 0; i < idList.length; i += IMAGE_BATCH_SIZE) {
      const batch = idList.slice(i, i + IMAGE_BATCH_SIZE);
      options.onProgress?.(`正在渲染切图（${Math.min(i + batch.length, total)}/${total}）…`);
      const imgApi = `https://api.figma.com/v1/images/${link.fileKey}?ids=${encodeURIComponent(batch.join(","))}&format=png&scale=${scale}`;
      const imgMetaRes = await doFetch(imgApi, { headers });
      if (!imgMetaRes.ok) continue;
      const imgMeta = (await imgMetaRes.json()) as { images?: Record<string, string | null> };
      const entries = Object.entries(imgMeta.images ?? {}).filter((pair): pair is [string, string] => Boolean(pair[1]));
      await Promise.all(
        entries.map(async ([nodeId, cdnUrl]) => {
          try {
            const picRes = await doFetch(cdnUrl);
            if (!picRes.ok) return;
            const blob = await picRes.blob();
            assetsByKey.set(nodeId, { blob, fileName: `${safeEngineName(nodeId, "layer")}.png` });
            downloaded += 1;
            options.onProgress?.(`正在下载切图（${downloaded}/${total}）…`);
          } catch {
            // Skip single image failure and let parseFigmaDocumentToUiir fall back cleanly
          }
        }),
      );
    }
  }

  options.onProgress?.("正在生成画布节点…");
  const parsed = await parseFigmaDocumentToUiir(rawJson, assetsByKey, {
    ...(link.nodeId ? { nodeId: link.nodeId } : {}),
  });
  return {
    name: parsed.uiir.name,
    source: "blank",
    warnings: parsed.warnings,
    project: { ...parsed.uiir, assets: parsed.assets },
  };
}
