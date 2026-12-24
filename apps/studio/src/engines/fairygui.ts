import {
  UIIR_FORMAT,
  UIIR_VERSION,
  assertValidProject,
  deserializeProject,
  serializeProject,
  type UiAsset,
  type UiButtonStates,
  type UiNode,
  type UiProject,
  type UiSlice,
  type UiTextStyle,
} from "@cocos-ui-studio/uiir";
import { resolveExportProject, toUiProject, type StudioAsset, type StudioProject } from "../model";
import { prepareEngineProject } from "./textures";
import { zipEntryCompressionOptions, type ImportedProject } from "../project-package";
import { downloadBlob } from "../tools/download";
import { safeEngineName, sha256Hex } from "./hash";
import {
  escapeXml,
  findXmlChild,
  findXmlChildren,
  looksLikeZipBytes,
  normalizeZipPath,
  parseHexColor,
  parseXml,
  rasterizeShapePng,
  readPngDimensions,
  type XmlNode,
} from "./xml";

const MAX_ZIP_ENTRIES = 5000;
const MAX_XML_BYTES = 16 * 1024 * 1024;

export interface FairyGuiResourceInfo {
  id: string;
  name: string;
  relativePath: string;
  mimeType: string;
  blob?: Blob;
  width?: number;
  height?: number;
  slice?: UiSlice;
}

export interface FairyGuiComponentInfo {
  id: string;
  name: string;
  path: string;
  exported: boolean;
  xml: string;
}

export interface FairyGuiPackageMeta {
  packageId: string;
  publishName?: string;
  images: Array<{ id: string; name: string; path: string; scale?: string; scale9grid?: string }>;
  components: Array<{ id: string; name: string; path: string; exported: boolean }>;
}

export interface FairyGuiParseResult {
  uiir: UiProject;
  assets: StudioAsset[];
  warnings: string[];
}

export interface FairyGuiSerializeResult {
  packageId: string;
  mainComponentName: string;
  files: Array<{ path: string; content: string }>;
  assetEntries: Array<{ archivePath: string; asset: StudioAsset }>;
  warnings: string[];
}

function parsePair(raw: string | undefined, def0 = 0, def1 = 0): [number, number] {
  if (!raw) return [def0, def1];
  const parts = raw.split(",").map((p) => Number(p.trim()));
  const a = parts[0] !== undefined && Number.isFinite(parts[0]) ? parts[0] : def0;
  const b = parts[1] !== undefined && Number.isFinite(parts[1]) ? parts[1] : def1;
  return [a, b];
}

function joinPkgRel(pkgRoot: string, subPath: string, name: string): string {
  const cleanSub = subPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const cleanName = name.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = [pkgRoot, cleanSub, cleanName].filter(Boolean);
  return parts.join("/");
}

function mimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/png";
}

function makeAssetId(prefix: string, used: Set<string>): string {
  const clean = safeEngineName(prefix, "asset").toLowerCase();
  let candidate = clean.startsWith("fgui_") ? clean : `fgui_${clean}`;
  let idx = 2;
  while (used.has(candidate)) {
    candidate = `fgui_${clean}_${idx}`;
    idx += 1;
  }
  used.add(candidate);
  return candidate;
}

function makeNodeId(seed: string, idx: number): string {
  return `fg_${sha256Hex(`${seed}:${idx}`).slice(0, 12)}`;
}

function packageIds(project: UiProject) {
  const safeName = safeEngineName(project.name, "AssetCleanUI");
  const pkgId = sha256Hex(`fgui-pkg:${project.name}:${project.root.id}`).slice(0, 8);
  const mainCmpId = sha256Hex(`fgui-main:${safeName}`).slice(0, 8);
  return { safeName, pkgId, mainCmpId };
}

// 图片和按钮组件沿用原有编号。显示节点只按自身身份匹配，调序后旧辅助数据不会串用字库。
function nativeIds() {
  let btnSeq = 0;
  const used = new Set<string>();
  const unique = (prefix: string, seed: string) => {
    const base = prefix + sha256Hex(seed).slice(0, 6);
    let id = base;
    for (let i = 2; used.has(id); i++) id = base + "_" + i;
    used.add(id);
    return id;
  };
  const item = (node: UiNode) => {
    const id = (node.kind === "container" ? "grp_" : "n_") + sha256Hex(node.id).slice(0, 16);
    const button = node.kind === "button" ? unique("btn_", `${node.id}:${btnSeq++}`) : undefined;
    return { id, button };
  };
  return { item, image: (id: string) => unique("img_", id) };
}

function safeFileNameOnly(raw: string, fallback: string): string {
  const leaf = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = leaf.replace(/[^\w.\-\u4e00-\u9fa5]/g, "_").replace(/^\.+/, "");
  return cleaned || fallback;
}

function ensureSafeRelPath(fileName: string, usedRelPaths: Set<string>): string {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : ".png";
  let candidate = `assets/${fileName}`;
  let i = 2;
  while (usedRelPaths.has(candidate)) {
    candidate = `assets/${stem}_${i}${ext}`;
    i += 1;
  }
  usedRelPaths.add(candidate);
  return candidate;
}

/** Parse FairyGUI `package.xml` into package id, image descriptors, and component descriptors. */
export function parseFairyGuiPackageXml(packageXml: string): FairyGuiPackageMeta {
  const doc = parseXml(packageXml);
  if (!doc || doc.tag !== "packageDescription") {
    throw new Error("无效的 FairyGUI package.xml：缺少 <packageDescription> 根节点");
  }
  const packageId = doc.attrs.id ?? "";
  const publish = findXmlChild(doc, "publish");
  const resources = findXmlChild(doc, "resources");
  const images: FairyGuiPackageMeta["images"] = [];
  const components: FairyGuiPackageMeta["components"] = [];

  if (resources) {
    for (const child of resources.children) {
      if (child.tag === "image" && child.attrs.id && child.attrs.name) {
        images.push({
          id: child.attrs.id,
          name: child.attrs.name,
          path: child.attrs.path ?? "/",
          ...(child.attrs.scale ? { scale: child.attrs.scale } : {}),
          ...(child.attrs.scale9grid ? { scale9grid: child.attrs.scale9grid } : {}),
        });
      } else if (child.tag === "component" && child.attrs.id && child.attrs.name) {
        components.push({
          id: child.attrs.id,
          name: child.attrs.name,
          path: child.attrs.path ?? "/",
          exported: child.attrs.exported === "true",
        });
      }
    }
  }

  return {
    packageId,
    ...(publish?.attrs.name ? { publishName: publish.attrs.name } : {}),
    images,
    components,
  };
}

function resolveResource(
  refId: string | undefined,
  fileNameAttr: string | undefined,
  urlAttr: string | undefined,
  byKey: Map<string, FairyGuiResourceInfo>,
): FairyGuiResourceInfo | undefined {
  if (refId && byKey.has(refId)) return byKey.get(refId);
  if (urlAttr && urlAttr.startsWith("ui://")) {
    const rest = urlAttr.slice(5);
    const slash = rest.indexOf("/");
    if (slash >= 0) {
      const itemId = rest.slice(slash + 1);
      if (byKey.has(itemId)) return byKey.get(itemId);
    } else if (rest.length > 8) {
      const maybeId = rest.slice(8);
      if (byKey.has(maybeId)) return byKey.get(maybeId);
    }
  }
  if (fileNameAttr) {
    const norm = fileNameAttr.replace(/\\/g, "/").replace(/^\/+/, "");
    if (byKey.has(norm)) return byKey.get(norm);
    const leaf = norm.split("/").pop();
    if (leaf && byKey.has(leaf)) return byKey.get(leaf);
  }
  return undefined;
}

function buildTextNode(
  item: XmlNode,
  ox: number,
  oy: number,
  seq: number,
  rich: boolean,
): UiNode {
  const [x, y] = parsePair(item.attrs.xy, 0, 0);
  const fontSize = Math.max(1, Math.round(Number(item.attrs.fontSize) || 24));
  const [w, h] = parsePair(item.attrs.size, Math.max(80, fontSize * 4), Math.max(24, Math.round(fontSize * 1.4)));
  const [px, py] = parsePair(item.attrs.pivot, 0, 0);
  const anchor = item.attrs.anchor === "true";
  const left = Math.round(ox + x - (anchor ? px * w : 0));
  const top = Math.round(oy + y - (anchor ? py * h : 0));

  const parsedColor = parseHexColor(item.attrs.color, "#ffffff");
  const hAlign = item.attrs.align === "center" || item.attrs.align === "right" ? item.attrs.align : "left";
  const vAlign = item.attrs.vAlign === "middle" ? "center" : item.attrs.vAlign === "bottom" ? "bottom" : "top";

  const leading = Number(item.attrs.leading);
  const strokeSize = Number(item.attrs.strokeSize);
  const strokeParsed = item.attrs.strokeColor ? parseHexColor(item.attrs.strokeColor, "#000000") : undefined;
  const shadowParsed = item.attrs.shadowColor ? parseHexColor(item.attrs.shadowColor, "#000000") : undefined;
  const [sx, sy] = parsePair(item.attrs.shadowOffset, 1, 1);

  const textStyle: UiTextStyle = {
    fontSize,
    color: parsedColor.hex,
    horizontalAlign: hAlign,
    verticalAlign: vAlign,
    ...(item.attrs.font ? { fontFamily: item.attrs.font } : {}),
    ...(item.attrs.bold === "true" ? { bold: true } : {}),
    ...(item.attrs.italic === "true" ? { italic: true } : {}),
    ...(Number.isFinite(leading) && leading > 0 ? { lineHeight: Math.round(fontSize + leading) } : {}),
    ...(strokeParsed && Number.isFinite(strokeSize) && strokeSize > 0
      ? { outline: { color: strokeParsed.hex, width: strokeSize } }
      : {}),
    ...(shadowParsed
      ? { shadow: { color: shadowParsed.hex, offsetX: sx, offsetY: sy, blur: 0 } }
      : {}),
  };

  let rawText = item.attrs.text ?? item.text ?? "";
  if (rich) {
    rawText = rawText.replace(/\[\/?[a-zA-Z]+(?:=[^\]]*)?\]/g, "");
  }

  return {
    id: makeNodeId(item.attrs.id || item.attrs.name || "text", seq),
    name: item.attrs.name || "Text",
    kind: "text",
    frame: { x: left, y: top, width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) },
    visible: item.attrs.visible !== "false",
    opacity: item.attrs.alpha !== undefined ? Math.max(0, Math.min(1, Number(item.attrs.alpha) || 0)) : 1,
    source: "manual",
    text: rawText,
    textStyle,
    children: [],
  };
}

function parseGearButtonPages(item: XmlNode): Set<string> | undefined {
  const gear = item.children.find((c) => c.tag === "gearDisplay" && (!c.attrs.controller || c.attrs.controller === "button"));
  if (!gear || !gear.attrs.pages) return undefined;
  return new Set(gear.attrs.pages.split(",").map((s) => s.trim()).filter(Boolean));
}

function mapControllerPages(compXml: XmlNode): Map<string, string> {
  const map = new Map<string, string>();
  const ctrl = findXmlChildren(compXml, "controller").find((c) => c.attrs.name === "button") ?? findXmlChild(compXml, "controller");
  if (!ctrl?.attrs.pages) return map;
  const parts = ctrl.attrs.pages.split(",");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    map.set(parts[i]!.trim(), parts[i + 1]!.trim().toLowerCase());
  }
  return map;
}

/**
 * Parse a FairyGUI component XML into UIIR + hydrated StudioAssets.
 */
export async function parseFairyGuiComponentXmlToUiir(
  componentXml: string,
  resourcesByKey: Map<string, FairyGuiResourceInfo> = new Map(),
  subComponentsByKey: Map<string, FairyGuiComponentInfo> = new Map(),
  fallbackName = "FairyGUI",
  origin?: StudioProject,
): Promise<FairyGuiParseResult> {
  const rootXml = parseXml(componentXml);
  if (!rootXml || rootXml.tag !== "component") {
    throw new Error("无效的 FairyGUI 组件 XML：缺少 <component> 根节点");
  }

  const warnings: string[] = [];
  const [canvasW, canvasH] = parsePair(rootXml.attrs.size, 1280, 720);
  const width = Math.max(16, Math.round(canvasW));
  const height = Math.max(16, Math.round(canvasH));

  const registeredAssets = new Map<string, StudioAsset>();
  const usedAssetIds = new Set<string>();
  const usedRelPaths = new Set<string>();
  const resourceToAssetId = new Map<FairyGuiResourceInfo, string>();
  const canBlob = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  let nodeSeq = 0;

  const ensureResourceAsset = async (info: FairyGuiResourceInfo, original?: UiAsset): Promise<string> => {
    const existing = resourceToAssetId.get(info);
    if (existing) return existing;

    const id = original?.id ?? makeAssetId(info.id || info.name, usedAssetIds);
    const fileName = safeFileNameOnly(info.name, `${id}.png`);
    const relativePath = original?.relativePath ?? ensureSafeRelPath(fileName, usedRelPaths);
    let w = info.width;
    let h = info.height;
    let contentHash: string | undefined;
    if (info.blob) {
      const bytes = new Uint8Array(await info.blob.arrayBuffer());
      contentHash = sha256Hex(bytes);
      if (!w || !h) {
        const dims = readPngDimensions(bytes);
        if (dims) {
          w = dims.width;
          h = dims.height;
        }
      }
    }

    const validSlice =
      info.slice && w && h && info.slice.left + info.slice.right < w && info.slice.top + info.slice.bottom < h
        ? info.slice
        : undefined;

    const asset: StudioAsset = {
      id,
      fileName,
      relativePath,
      mimeType: info.mimeType || mimeFromName(fileName),
      ...(w && w > 0 ? { width: w } : {}),
      ...(h && h > 0 ? { height: h } : {}),
      source: "manual",
      kind: "image",
      ...(contentHash ? { contentHash } : {}),
      ...(validSlice ? { slice: validSlice } : {}),
      ...(info.blob ? { blob: info.blob } : {}),
      ...(canBlob && info.blob ? { previewUrl: URL.createObjectURL(info.blob) } : {}),
    };

    registeredAssets.set(id, asset);
    resourceToAssetId.set(info, id);
    return id;
  };

  const originalNodes = new Map<string, { node: UiNode; button?: string }>();
  if (origin) {
    const ids = nativeIds();
    const visit = (node: UiNode) => {
      const { id, button } = ids.item(node);
      originalNodes.set(id, { node, button });
      if (node.kind === "container") node.children.forEach(visit);
    };
    origin.root.children.forEach(visit);
    for (const asset of origin.assets) {
      if (asset.kind === "bitmap-font") {
        if (!asset.blob || !asset.textureBlob) {
          warnings.push(`位图字体「${asset.fileName}」缺少字库或图集，按普通文本导入`);
          continue;
        }
        registeredAssets.set(asset.id, asset);
        usedRelPaths.add(asset.texturePath!);
      } else {
        const key = ids.image(asset.id);
        const info = resourcesByKey.get(key);
        if (info?.id !== key) continue;
        await ensureResourceAsset(info, asset);
      }
      usedAssetIds.add(asset.id);
      usedRelPaths.add(asset.relativePath);
    }
  }

  const registerShapeAsset = async (
    name: string,
    shape: { kind: "rect" | "ellipse"; width: number; height: number; fill: string; lineColor?: string; lineSize: number; radius: number },
  ): Promise<string> => {
    const fillParsed = parseHexColor(shape.fill, "#ffffff");
    const lineParsed = shape.lineColor ? parseHexColor(shape.lineColor, "#000000") : undefined;
    const png = await rasterizeShapePng({
      kind: shape.kind,
      width: shape.width,
      height: shape.height,
      fill: { r: fillParsed.r, g: fillParsed.g, b: fillParsed.b, a: fillParsed.alpha },
      ...(lineParsed && shape.lineSize > 0
        ? { stroke: { r: lineParsed.r, g: lineParsed.g, b: lineParsed.b, a: lineParsed.alpha, width: shape.lineSize } }
        : {}),
      radius: shape.radius,
    });
    const id = makeAssetId(name, usedAssetIds);
    const fileName = safeFileNameOnly(`${name}_${id}.png`, `${id}.png`);
    const relativePath = ensureSafeRelPath(fileName, usedRelPaths);
    const blob = new Blob([png.bytes as Uint8Array<ArrayBuffer>], { type: "image/png" });
    registeredAssets.set(id, {
      id,
      fileName,
      relativePath,
      mimeType: "image/png",
      width: png.width,
      height: png.height,
      source: "manual",
      kind: "image",
      contentHash: sha256Hex(png.bytes),
      blob,
      ...(canBlob ? { previewUrl: URL.createObjectURL(blob) } : {}),
    });
    return id;
  };

  const buildButtonFromSub = async (
    outer: XmlNode,
    subXml: XmlNode,
    ox: number,
    oy: number,
    seq: number,
  ): Promise<UiNode> => {
    const [x, y] = parsePair(outer.attrs.xy, 0, 0);
    const [subW, subH] = parsePair(subXml.attrs.size, 180, 64);
    const [w, h] = parsePair(outer.attrs.size, subW, subH);
    const [px, py] = parsePair(outer.attrs.pivot, 0, 0);
    const anchor = outer.attrs.anchor === "true";
    const left = Math.round(ox + x - (anchor ? px * w : 0));
    const top = Math.round(oy + y - (anchor ? py * h : 0));

    const pageNames = mapControllerPages(subXml);
    const display = findXmlChild(subXml, "displayList");
    let normalAssetId: string | undefined;
    const states: UiButtonStates = {};
    let titleNode: UiNode | undefined;

    if (display) {
      for (const child of display.children) {
        if ((child.tag === "text" || child.tag === "richtext") && (!titleNode || child.attrs.name === "title")) {
          titleNode = buildTextNode(child, left, top, ++nodeSeq, child.tag === "richtext");
        }
        if (child.tag !== "image" && child.tag !== "loader") continue;
        const res = resolveResource(child.attrs.src, child.attrs.fileName, child.attrs.url, resourcesByKey);
        if (!res) continue;
        const assetId = await ensureResourceAsset(res);
        const pages = parseGearButtonPages(child);
        if (!pages) {
          normalAssetId ??= assetId;
          continue;
        }
        for (const pIdx of pages) {
          const role = pageNames.get(pIdx) ?? (pIdx === "0" ? "up" : pIdx === "1" ? "down" : pIdx === "2" ? "over" : pIdx === "3" ? "disabled" : "");
          if (role === "up" || pIdx === "0") normalAssetId ??= assetId;
          if (role === "down" || pIdx === "1") states.pressedAssetId ??= assetId;
          if (role === "over" || role === "selectedover" || pIdx === "2") states.hoverAssetId ??= assetId;
          if (role === "disabled" || pIdx === "4" || pIdx === "5") states.disabledAssetId ??= assetId;
        }
      }
    }

    if (!normalAssetId) {
      normalAssetId = states.hoverAssetId ?? states.pressedAssetId ?? states.disabledAssetId;
    }

    const outerBtnCfg = findXmlChild(outer, "Button");
    const outerTitle = outerBtnCfg?.attrs.title;
    const labelText = outerTitle ?? titleNode?.text;
    const hasStates = Boolean(states.pressedAssetId || states.hoverAssetId || states.disabledAssetId);

    return {
      id: makeNodeId(outer.attrs.id || outer.attrs.name || "button", seq),
      name: outer.attrs.name || "Button",
      kind: "button",
      frame: { x: left, y: top, width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) },
      visible: outer.attrs.visible !== "false",
      opacity: outer.attrs.alpha !== undefined ? Math.max(0, Math.min(1, Number(outer.attrs.alpha) || 0)) : 1,
      source: "manual",
      ...(normalAssetId ? { assetId: normalAssetId } : {}),
      ...(hasStates ? { buttonStates: states } : {}),
      ...(labelText !== undefined ? { text: labelText } : {}),
      ...(titleNode?.textStyle
        ? { textStyle: titleNode.textStyle }
        : labelText !== undefined
          ? { textStyle: { fontSize: 24, color: "#ffffff", horizontalAlign: "center", verticalAlign: "center" } }
          : {}),
      children: [],
    };
  };

  const parseDisplayList = async (
    compXml: XmlNode,
    ox: number,
    oy: number,
    visited: Set<string>,
  ): Promise<UiNode[]> => {
    const display = findXmlChild(compXml, "displayList");
    if (!display) return [];

    // Pre-collect advanced groups by FairyGUI group id
    const groups = new Map<string, { item: XmlNode; children: UiNode[] }>();
    for (const item of display.children) {
      if (item.tag === "group" && item.attrs.id && item.attrs.advanced === "true") {
        groups.set(item.attrs.id, { item, children: [] });
      }
    }

    const output: UiNode[] = [];
    const emittedGroups = new Set<string>();

    const attachNode = (node: UiNode, item: XmlNode) => {
      const match = compXml === rootXml && item.attrs.id ? originalNodes.get(item.attrs.id) : undefined;
      if (match && match.node.kind === node.kind && (!match.button || match.button === item.attrs.src)) {
        originalNodes.delete(item.attrs.id);
        node.id = match.node.id;
        const font = match.node.textStyle?.fontAssetId;
        if (node.textStyle && font && node.textStyle.fontFamily === match.node.textStyle?.fontFamily && registeredAssets.get(font)?.kind === "bitmap-font") {
          node.textStyle.fontAssetId = font;
        }
      }
      const groupId = item.attrs.group !== item.attrs.id ? item.attrs.group : undefined;
      if (groupId && groups.has(groupId)) {
        const g = groups.get(groupId)!;
        g.children.push(node);
        if (!emittedGroups.has(groupId)) {
          emittedGroups.add(groupId);
          const [gx, gy] = parsePair(g.item.attrs.xy, 0, 0);
          const [gw, gh] = parsePair(g.item.attrs.size, 100, 100);
          const groupNode: UiNode = {
            id: makeNodeId(g.item.attrs.id || "group", ++nodeSeq),
            name: g.item.attrs.name || "Group",
            kind: "container",
            frame: { x: Math.round(ox + gx), y: Math.round(oy + gy), width: Math.max(0, Math.round(gw)), height: Math.max(0, Math.round(gh)) },
            visible: g.item.attrs.visible !== "false",
            opacity: g.item.attrs.alpha !== undefined ? Math.max(0, Math.min(1, Number(g.item.attrs.alpha) || 0)) : 1,
            source: "manual",
            children: g.children,
          };
          attachNode(groupNode, g.item);
        }
        return;
      }
      output.push(node);
    };

    for (const item of display.children) {
      if (item.tag === "group") {
        // Empty advanced groups that had no children yet still get preserved once
        if (item.attrs.advanced === "true" && item.attrs.id && !emittedGroups.has(item.attrs.id)) {
          emittedGroups.add(item.attrs.id);
          const g = groups.get(item.attrs.id)!;
          const [gx, gy] = parsePair(item.attrs.xy, 0, 0);
          const [gw, gh] = parsePair(item.attrs.size, 100, 100);
          attachNode({
            id: makeNodeId(item.attrs.id || "group", ++nodeSeq),
            name: item.attrs.name || "Group",
            kind: "container",
            frame: { x: Math.round(ox + gx), y: Math.round(oy + gy), width: Math.max(0, Math.round(gw)), height: Math.max(0, Math.round(gh)) },
            visible: item.attrs.visible !== "false",
            opacity: item.attrs.alpha !== undefined ? Math.max(0, Math.min(1, Number(item.attrs.alpha) || 0)) : 1,
            source: "manual",
            children: g.children,
          }, item);
        }
        continue;
      }

      const visible = item.attrs.visible !== "false";
      const opacity = item.attrs.alpha !== undefined ? Math.max(0, Math.min(1, Number(item.attrs.alpha) || 0)) : 1;

      if (item.tag === "image" || item.tag === "loader") {
        const res = resolveResource(item.attrs.src, item.attrs.fileName, item.attrs.url, resourcesByKey);
        const [x, y] = parsePair(item.attrs.xy, 0, 0);
        const [w, h] = parsePair(item.attrs.size, res?.width ?? 100, res?.height ?? 100);
        const [px, py] = parsePair(item.attrs.pivot, 0, 0);
        const anchor = item.attrs.anchor === "true";
        const left = Math.round(ox + x - (anchor ? px * w : 0));
        const top = Math.round(oy + y - (anchor ? py * h : 0));

        const assetId = res ? await ensureResourceAsset(res) : undefined;
        if (!res && (item.attrs.src || item.attrs.url || item.attrs.fileName)) {
          warnings.push(`节点「${item.attrs.name || item.tag}」引用的贴图未在包内找到：${item.attrs.fileName || item.attrs.url || item.attrs.src}`);
        }
        attachNode(
          {
            id: makeNodeId(item.attrs.id || item.attrs.name || item.tag, ++nodeSeq),
            name: item.attrs.name || (item.tag === "loader" ? "Loader" : "Image"),
            kind: assetId ? "image" : "container",
            frame: { x: left, y: top, width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) },
            visible,
            opacity,
            source: "manual",
            ...(assetId ? { assetId } : {}),
            children: [],
          },
          item,
        );
        continue;
      }

      if (item.tag === "text" || item.tag === "richtext") {
        attachNode(buildTextNode(item, ox, oy, ++nodeSeq, item.tag === "richtext"), item);
        continue;
      }

      if (item.tag === "graph") {
        const [x, y] = parsePair(item.attrs.xy, 0, 0);
        const [w, h] = parsePair(item.attrs.size, 100, 100);
        const [px, py] = parsePair(item.attrs.pivot, 0, 0);
        const anchor = item.attrs.anchor === "true";
        const left = Math.round(ox + x - (anchor ? px * w : 0));
        const top = Math.round(oy + y - (anchor ? py * h : 0));
        const gType = (item.attrs.type ?? "").toLowerCase();
        const isShape = gType === "rect" || gType === "eclipse" || gType === "ellipse";
        const rw = Math.max(1, Math.round(w));
        const rh = Math.max(1, Math.round(h));

        if (isShape && rw > 0 && rh > 0) {
          const lineSize = Number(item.attrs.lineSize ?? "1");
          const assetId = await registerShapeAsset(item.attrs.name || "graph", {
            kind: gType === "eclipse" || gType === "ellipse" ? "ellipse" : "rect",
            width: rw,
            height: rh,
            fill: item.attrs.fillColor ?? "#ffffffff",
            ...(item.attrs.lineColor ? { lineColor: item.attrs.lineColor } : {}),
            lineSize: Number.isFinite(lineSize) ? lineSize : 1,
            radius: Number(item.attrs.corner ?? "0") || 0,
          });
          attachNode(
            {
              id: makeNodeId(item.attrs.id || item.attrs.name || "graph", ++nodeSeq),
              name: item.attrs.name || "Graph",
              kind: "image",
              frame: { x: left, y: top, width: rw, height: rh },
              visible,
              opacity,
              source: "manual",
              assetId,
              children: [],
            },
            item,
          );
        } else {
          attachNode(
            {
              id: makeNodeId(item.attrs.id || item.attrs.name || "graph", ++nodeSeq),
              name: item.attrs.name || "Graph",
              kind: "container",
              frame: { x: left, y: top, width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) },
              visible,
              opacity,
              source: "manual",
              children: [],
            },
            item,
          );
        }
        continue;
      }

      if (item.tag === "component") {
        const subInfo =
          (item.attrs.src ? subComponentsByKey.get(item.attrs.src) : undefined) ??
          (item.attrs.fileName ? subComponentsByKey.get(item.attrs.fileName.replace(/\\/g, "/").replace(/^\/+/, "")) : undefined);

        const [x, y] = parsePair(item.attrs.xy, 0, 0);
        const subRoot = subInfo ? parseXml(subInfo.xml) : null;
        const [subW, subH] = subRoot ? parsePair(subRoot.attrs.size, 180, 64) : [180, 64];
        const [w, h] = parsePair(item.attrs.size, subW, subH);
        const [px, py] = parsePair(item.attrs.pivot, 0, 0);
        const anchor = item.attrs.anchor === "true";
        const left = Math.round(ox + x - (anchor ? px * w : 0));
        const top = Math.round(oy + y - (anchor ? py * h : 0));

        if (!subInfo || !subRoot) {
          if (item.attrs.src || item.attrs.fileName) {
            warnings.push(`子组件「${item.attrs.name || item.attrs.fileName || item.attrs.src}」未找到，已保留空容器节点`);
          }
          const btnCfg = findXmlChild(item, "Button");
          attachNode(
            {
              id: makeNodeId(item.attrs.id || item.attrs.name || "comp", ++nodeSeq),
              name: item.attrs.name || "Component",
              kind: btnCfg || /^btn_/i.test(item.attrs.name || "") ? "button" : "container",
              frame: { x: left, y: top, width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) },
              visible,
              opacity,
              source: "manual",
              ...(btnCfg?.attrs.title ? { text: btnCfg.attrs.title } : {}),
              children: [],
            },
            item,
          );
          continue;
        }

        const ext = (subRoot.attrs.extention ?? subRoot.attrs.extension ?? "").toLowerCase();
        const isButton = ext === "button" || Boolean(findXmlChild(item, "Button")) || Boolean(findXmlChild(subRoot, "Button"));
        if (isButton) {
          attachNode(await buildButtonFromSub(item, subRoot, ox, oy, ++nodeSeq), item);
          continue;
        }

        const cycleKey = subInfo.id || subInfo.name;
        if (visited.has(cycleKey)) {
          warnings.push(`检测到嵌套组件循环引用：${subInfo.name}`);
          continue;
        }
        const nextVisited = new Set(visited);
        nextVisited.add(cycleKey);
        const nestedChildren = await parseDisplayList(subRoot, left, top, nextVisited);
        attachNode(
          {
            id: makeNodeId(item.attrs.id || item.attrs.name || "comp", ++nodeSeq),
            name: item.attrs.name || subInfo.name.replace(/\.xml$/i, ""),
            kind: "container",
            frame: { x: left, y: top, width: Math.max(0, Math.round(w)), height: Math.max(0, Math.round(h)) },
            visible,
            opacity,
            source: "manual",
            children: nestedChildren,
          },
          item,
        );
      }
    }

    return output;
  };

  const children = await parseDisplayList(rootXml, 0, 0, new Set());
  const projectName = origin && safeEngineName(origin.name) === fallbackName
    ? origin.name : safeEngineName(fallbackName.replace(/\.(xml|zip)$/i, ""), "FairyGUIProject");

  const root: UiNode = {
    id: origin?.root.id ?? `fg_root_${sha256Hex(projectName).slice(0, 10)}`,
    name: "Canvas",
    kind: "container",
    frame: { x: 0, y: 0, width, height },
    visible: true,
    opacity: 1,
    source: "manual",
    children,
  };

  const studioAssets = [...registeredAssets.values()];
  const uiir: UiProject = {
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: { width, height, backgroundColor: "#1f2937" },
    assets: studioAssets.map(({ blob, textureBlob, previewUrl, ...asset }) => asset),
    root,
  };
  assertValidProject(uiir);

  return { uiir, assets: studioAssets, warnings };
}

function findEntryCaseInsensitive(
  entries: Map<string, Uint8Array>,
  lowerEntries: Map<string, Uint8Array>,
  target: string,
): Uint8Array | undefined {
  const clean = target.replace(/\\/g, "/").replace(/^\/+/, "");
  return entries.get(clean) ?? lowerEntries.get(clean.toLowerCase());
}

// 只用同源 UIIR 恢复标识和工作台字库，组件内容、贴图与九宫格均来自原生包。
function readOrigin(files: Map<string, Uint8Array>, pkgRoot: string, packageId: string, componentId: string): StudioProject | undefined {
  const prefix = joinPkgRel(pkgRoot, "", ".assetclean/");
  const bytes = files.get(prefix + "uiir.json");
  if (!bytes || bytes.length > MAX_XML_BYTES) return;
  let source: StudioProject;
  try {
    source = deserializeProject(new TextDecoder().decode(bytes));
  } catch {
    return;
  }
  const { pkgId, mainCmpId } = packageIds(source);
  if (pkgId !== packageId || mainCmpId !== componentId) return;
  for (const asset of source.assets) {
    if (asset.kind !== "bitmap-font") continue;
    const fnt = files.get(prefix + asset.relativePath);
    const atlas = files.get(prefix + asset.texturePath);
    if (!fnt || !atlas) continue;
    asset.contentHash = sha256Hex(fnt);
    asset.textureHash = sha256Hex(atlas);
    asset.blob = new Blob([fnt as BlobPart], { type: asset.mimeType });
    asset.textureBlob = new Blob([atlas as BlobPart], { type: "image/png" });
  }
  return source;
}

/**
 * Import a FairyGUI `.zip` editor package (`package.xml` + `.xml` + images) or standalone `.xml` file.
 */
export async function importFairyGuiArchive(
  input: Blob | ArrayBuffer | Uint8Array,
  fileName = "FairyGUI.zip",
): Promise<ImportedProject> {
  const buf = input instanceof Blob ? new Uint8Array(await input.arrayBuffer()) : input instanceof ArrayBuffer ? new Uint8Array(input) : input;

  if (!looksLikeZipBytes(buf)) {
    const xmlText = new TextDecoder("utf-8").decode(buf);
    const parsed = await parseFairyGuiComponentXmlToUiir(xmlText, new Map(), new Map(), fileName);
    return {
      name: parsed.uiir.name,
      source: "blank",
      warnings: [...parsed.warnings, "单独导入组件 .xml 不包含图片资源；打包导出 FairyGUI 整个目录为 .zip 可恢复贴图和按钮状态"],
      project: { ...parsed.uiir, assets: parsed.assets },
    };
  }

  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  const fileBytes = new Map<string, Uint8Array>();
  const lowerFileBytes = new Map<string, Uint8Array>();
  let entryCount = 0;

  for (const [rawPath, obj] of Object.entries(zip.files)) {
    if (obj.dir) continue;
    entryCount += 1;
    if (entryCount > MAX_ZIP_ENTRIES) throw new Error(`压缩包内文件过多（最多 ${MAX_ZIP_ENTRIES} 个）`);
    const norm = normalizeZipPath(rawPath);
    if (!norm) throw new Error(`压缩包里包含不安全的路径：${rawPath}`);
    const bytes = await obj.async("uint8array");
    if (norm.toLowerCase().endsWith(".xml") && bytes.byteLength > MAX_XML_BYTES) {
      throw new Error(`${norm} 文件过大，拒绝导入`);
    }
    fileBytes.set(norm, bytes);
    const lowerNorm = norm.toLowerCase();
    if (!lowerFileBytes.has(lowerNorm)) lowerFileBytes.set(lowerNorm, bytes);
  }

  const pkgPath = [...fileBytes.keys()].find((p) => p.toLowerCase() === "package.xml" || p.toLowerCase().endsWith("/package.xml"));
  const resourcesByKey = new Map<string, FairyGuiResourceInfo>();
  const subComponentsByKey = new Map<string, FairyGuiComponentInfo>();
  let mainComponent: FairyGuiComponentInfo | undefined;
  let origin: StudioProject | undefined;
  let mainName = safeEngineName(fileName.replace(/\.zip$/i, ""), "FairyGUI");

  if (pkgPath) {
    const pkgRoot = pkgPath.includes("/") ? pkgPath.slice(0, pkgPath.lastIndexOf("/")) : "";
    const pkgMeta = parseFairyGuiPackageXml(new TextDecoder("utf-8").decode(fileBytes.get(pkgPath)!));
    if (pkgMeta.publishName) mainName = pkgMeta.publishName;

    for (const img of pkgMeta.images) {
      const relInPkg = joinPkgRel("", img.path, img.name);
      const hitBytes = findEntryCaseInsensitive(fileBytes, lowerFileBytes, joinPkgRel(pkgRoot, img.path, img.name))
        ?? findEntryCaseInsensitive(fileBytes, lowerFileBytes, img.name);
      let dims: { width: number; height: number } | undefined;
      let blob: Blob | undefined;
      if (hitBytes) {
        dims = readPngDimensions(hitBytes);
        blob = new Blob([hitBytes as Uint8Array<ArrayBuffer>], { type: mimeFromName(img.name) });
      }

      let slice: UiSlice | undefined;
      if (img.scale9grid && dims) {
        const parts = img.scale9grid.split(",").map((s) => Math.round(Number(s.trim())));
        if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
          const [gx, gy, gw, gh] = parts as [number, number, number, number];
          const left = Math.max(0, gx);
          const top = Math.max(0, gy);
          const right = Math.max(0, dims.width - gx - gw);
          const bottom = Math.max(0, dims.height - gy - gh);
          if (left + right < dims.width && top + bottom < dims.height) {
            slice = { left, top, right, bottom };
          }
        }
      }

      const info: FairyGuiResourceInfo = {
        id: img.id,
        name: img.name,
        relativePath: relInPkg,
        mimeType: mimeFromName(img.name),
        ...(blob ? { blob } : {}),
        ...(dims ? { width: dims.width, height: dims.height } : {}),
        ...(slice ? { slice } : {}),
      };
      resourcesByKey.set(img.id, info);
      resourcesByKey.set(relInPkg, info);
      resourcesByKey.set(img.name, info);
    }

    const loadedComponents: Array<FairyGuiComponentInfo & { isButton: boolean }> = [];
    for (const cmp of pkgMeta.components) {
      const relInPkg = joinPkgRel("", cmp.path, cmp.name);
      const hitBytes = findEntryCaseInsensitive(fileBytes, lowerFileBytes, joinPkgRel(pkgRoot, cmp.path, cmp.name))
        ?? findEntryCaseInsensitive(fileBytes, lowerFileBytes, cmp.name);
      if (!hitBytes) continue;
      const xml = new TextDecoder("utf-8").decode(hitBytes);
      const parsedRoot = parseXml(xml);
      const ext = (parsedRoot?.attrs.extention ?? parsedRoot?.attrs.extension ?? "").toLowerCase();
      const info: FairyGuiComponentInfo = {
        id: cmp.id,
        name: cmp.name,
        path: cmp.path,
        exported: cmp.exported,
        xml,
      };
      subComponentsByKey.set(cmp.id, info);
      subComponentsByKey.set(relInPkg, info);
      subComponentsByKey.set(cmp.name, info);
      loadedComponents.push({ ...info, isButton: ext === "button" });
    }

    mainComponent =
      loadedComponents.find((c) => c.exported && !c.isButton)
      ?? loadedComponents.find((c) => !c.isButton)
      ?? loadedComponents[0];
    if (mainComponent) {
      mainName = mainComponent.name.replace(/\.xml$/i, "");
      origin = readOrigin(fileBytes, pkgRoot, pkgMeta.packageId, mainComponent.id);
    }
  } else {
    // Fallback archive without package.xml: register all image assets & pick first non-button XML
    for (const [p, bytes] of fileBytes) {
      if (/\.(png|jpg|jpeg|webp)$/i.test(p)) {
        const dims = readPngDimensions(bytes);
        const leaf = p.split("/").pop()!;
        const info: FairyGuiResourceInfo = {
          id: leaf,
          name: leaf,
          relativePath: p,
          mimeType: mimeFromName(leaf),
          blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeFromName(leaf) }),
          ...(dims ? { width: dims.width, height: dims.height } : {}),
        };
        resourcesByKey.set(p, info);
        resourcesByKey.set(leaf, info);
      } else if (p.toLowerCase().endsWith(".xml")) {
        const xml = new TextDecoder("utf-8").decode(bytes);
        const root = parseXml(xml);
        if (root?.tag === "component") {
          const leaf = p.split("/").pop()!;
          const info: FairyGuiComponentInfo = { id: leaf, name: leaf, path: "/", exported: true, xml };
          subComponentsByKey.set(p, info);
          subComponentsByKey.set(leaf, info);
          if (!mainComponent && (root.attrs.extention ?? "").toLowerCase() !== "button") {
            mainComponent = info;
            mainName = leaf.replace(/\.xml$/i, "");
          }
        }
      }
    }
  }

  if (!mainComponent) {
    throw new Error("FairyGUI 压缩包内未找到可用的组件 .xml 文件");
  }

  const parsed = await parseFairyGuiComponentXmlToUiir(mainComponent.xml, resourcesByKey, subComponentsByKey, mainName, origin);
  return {
    name: parsed.uiir.name,
    source: "blank",
    warnings: parsed.warnings,
    project: { ...parsed.uiir, assets: parsed.assets },
  };
}

/**
 * Serialize a UIIR project into a FairyGUI editor package (`package.xml`, component XMLs, and image manifest).
 */
export function serializeFairyGuiPackage(rawProject: StudioProject): FairyGuiSerializeResult {
  const project = resolveExportProject(rawProject);
  const uiir = toUiProject(project);
  assertValidProject(uiir);

  const { safeName, pkgId, mainCmpId } = packageIds(uiir);
  const ids = nativeIds();
  const warnings: string[] = [];

  const imageMeta = new Map<string, { id: string; archiveName: string; fileName: string; archivePath: string; slice?: UiSlice; width?: number; height?: number }>();
  const usedNames = new Set<string>();
  const assetEntries: Array<{ archivePath: string; asset: StudioAsset }> = [];

  for (const asset of project.assets) {
    if (asset.kind === "bitmap-font") {
      warnings.push(`位图字体「${asset.fileName}」仅供工作台回导，FairyGUI 使用普通文本`);
      continue;
    }
    let fileName = safeFileNameOnly(asset.fileName, "sprite.png");
    const lower = fileName.toLowerCase();
    let idx = 2;
    while (usedNames.has(fileName.toLowerCase())) {
      const dot = lower.lastIndexOf(".");
      fileName = dot > 0 ? `${fileName.slice(0, dot)}_${idx}${fileName.slice(dot)}` : `${fileName}_${idx}`;
      idx += 1;
    }
    usedNames.add(fileName.toLowerCase());
    const id = ids.image(asset.id);
    const archivePath = `images/${fileName}`;
    imageMeta.set(asset.id, {
      id,
      archiveName: fileName,
      fileName,
      archivePath,
      slice: asset.slice,
      width: asset.width,
      height: asset.height,
    });
    assetEntries.push({ archivePath, asset });
  }

  const componentFiles: Array<{ path: string; content: string; id: string; name: string; relPath: string }> = [];

  const formatTextAttrs = (node: UiNode): string => {
    const s = node.textStyle;
    const fontSize = Math.round(s?.fontSize ?? 24);
    const color = s?.color ?? "#ffffff";
    const align = s?.horizontalAlign === "center" || s?.horizontalAlign === "right" ? s.horizontalAlign : "left";
    const vAlign = s?.verticalAlign === "center" ? "middle" : s?.verticalAlign === "bottom" ? "bottom" : "top";
    const extras: string[] = [];
    if (s?.fontFamily) extras.push(`font="${escapeXml(s.fontFamily)}"`);
    if (s?.bold) extras.push(`bold="true"`);
    if (s?.italic) extras.push(`italic="true"`);
    if (s?.lineHeight && s.lineHeight > fontSize) extras.push(`leading="${Math.round(s.lineHeight - fontSize)}"`);
    if (s?.outline && s.outline.width > 0) {
      extras.push(`strokeColor="${escapeXml(s.outline.color)}" strokeSize="${Number(s.outline.width.toFixed(2))}"`);
    }
    if (s?.shadow) {
      extras.push(`shadowColor="${escapeXml(s.shadow.color)}" shadowOffset="${Math.round(s.shadow.offsetX)},${Math.round(s.shadow.offsetY)}"`);
    }
    return `fontSize="${fontSize}" color="${escapeXml(color)}" align="${align}" vAlign="${vAlign}"${extras.length ? ` ${extras.join(" ")}` : ""} text="${escapeXml(node.text ?? "")}"`;
  };

  const serializeNodeList = (nodes: UiNode[], groupId?: string): string[] => {
    const lines: string[] = [];
    for (const node of nodes) {
      const { id: nId, button } = ids.item(node);
      const x = Math.round(node.frame.x);
      const y = Math.round(node.frame.y);
      const w = Math.round(node.frame.width);
      const h = Math.round(node.frame.height);
      const common = `id="${nId}" name="${escapeXml(node.name)}" xy="${x},${y}" size="${w},${h}"${groupId ? ` group="${groupId}"` : ""}${!node.visible ? ' visible="false"' : ""}${node.opacity < 0.999 ? ` alpha="${Number(node.opacity.toFixed(3))}"` : ""}`;

      if (node.kind === "text") {
        lines.push(`    <text ${common} ${formatTextAttrs(node)}/>`);
        continue;
      }

      if (node.kind === "image") {
        const meta = node.assetId ? imageMeta.get(node.assetId) : undefined;
        if (meta) {
          lines.push(`    <image ${common} src="${meta.id}" fileName="${escapeXml(meta.archivePath)}"/>`);
        } else {
          lines.push(`    <graph ${common} type="rect" fillColor="#00ffffff"/>`);
        }
        continue;
      }

      if (node.kind === "button") {
        const cmpId = button!;
        const cmpFile = `${safeEngineName(node.name, "Button")}_${cmpId}.xml`;
        const cmpRel = `components/${cmpFile}`;
        const btnDisplay: string[] = [];
        const states: Array<{ assetId?: string; page: string }> = [
          { assetId: node.assetId, page: "0" },
          { assetId: node.buttonStates?.pressedAssetId, page: "1" },
          { assetId: node.buttonStates?.hoverAssetId, page: "2" },
          { assetId: node.buttonStates?.disabledAssetId, page: "3" },
        ];
        let bi = 0;
        for (const st of states) {
          const meta = st.assetId ? imageMeta.get(st.assetId) : undefined;
          if (!meta) continue;
          btnDisplay.push(
            `    <image id="b${bi++}" name="bg_${st.page}" src="${meta.id}" fileName="${escapeXml(meta.archivePath)}" xy="0,0" size="${w},${h}">\n` +
            `      <gearDisplay controller="button" pages="${st.page}"/>\n` +
            `    </image>`,
          );
        }
        if (node.text !== undefined) {
          btnDisplay.push(`    <text id="b${bi++}" name="title" xy="0,0" size="${w},${h}" ${formatTextAttrs(node)}/>`);
        }
        const btnXml =
          `<?xml version="1.0" encoding="utf-8"?>\n` +
          `<component size="${w},${h}" extention="Button">\n` +
          `  <controller name="button" pages="0,up,1,down,2,over,3,disabled" selected="0"/>\n` +
          `  <displayList>\n` +
          `${btnDisplay.join("\n")}\n` +
          `  </displayList>\n` +
          `  <Button/>\n` +
          `</component>\n`;
        componentFiles.push({ path: cmpRel, relPath: cmpRel, content: btnXml, id: cmpId, name: cmpFile });
        const titleAttr = node.text !== undefined ? `\n      <Button title="${escapeXml(node.text)}"/>` : "";
        lines.push(
          `    <component ${common} src="${cmpId}" fileName="${escapeXml(cmpRel)}">${titleAttr ? `${titleAttr}\n    ` : ""}</component>`,
        );
        continue;
      }

      // Container -> advanced FairyGUI <group> holding children positioned canvas-absolute
      const gid = nId;
      lines.push(`    <group id="${gid}" name="${escapeXml(node.name)}" xy="${x},${y}" size="${w},${h}"${groupId ? ` group="${groupId}"` : ""}${!node.visible ? ' visible="false"' : ""}${node.opacity < 0.999 ? ` alpha="${Number(node.opacity.toFixed(3))}"` : ""} advanced="true"/>`);
      if (node.children.length > 0) {
        lines.push(...serializeNodeList(node.children, gid));
      }
    }
    return lines;
  };

  const mainDisplayLines = serializeNodeList(uiir.root.children);
  const mainFileName = `${safeName}.xml`;
  const mainXml =
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<component size="${Math.round(uiir.canvas.width)},${Math.round(uiir.canvas.height)}">\n` +
    `  <displayList>\n` +
    `${mainDisplayLines.join("\n")}\n` +
    `  </displayList>\n` +
    `</component>\n`;

  const resLines: string[] = [];
  for (const meta of imageMeta.values()) {
    let sliceAttr = "";
    if (meta.slice && meta.width && meta.height) {
      const gx = meta.slice.left;
      const gy = meta.slice.top;
      const gw = Math.max(1, meta.width - meta.slice.left - meta.slice.right);
      const gh = Math.max(1, meta.height - meta.slice.top - meta.slice.bottom);
      sliceAttr = ` scale="9grid" scale9grid="${gx},${gy},${gw},${gh}"`;
    } else if (meta.slice) {
      warnings.push(`图片 ${meta.fileName} 缺少原始尺寸，已跳过 scale9grid 导出`);
    }
    resLines.push(`    <image id="${meta.id}" name="${escapeXml(meta.fileName)}" path="/images/"${sliceAttr}/>`);
  }
  resLines.push(`    <component id="${mainCmpId}" name="${escapeXml(mainFileName)}" path="/" exported="true"/>`);
  for (const cmp of componentFiles) {
    resLines.push(`    <component id="${cmp.id}" name="${escapeXml(cmp.name)}" path="/components/"/>`);
  }

  const packageXml =
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<packageDescription id="${pkgId}">\n` +
    `  <resources>\n` +
    `${resLines.join("\n")}\n` +
    `  </resources>\n` +
    `  <publish name="${escapeXml(safeName)}"/>\n` +
    `</packageDescription>\n`;

  const files = [
    { path: "package.xml", content: packageXml },
    { path: mainFileName, content: mainXml },
    ...componentFiles.map((c) => ({ path: c.path, content: c.content })),
  ];

  return {
    packageId: pkgId,
    mainComponentName: mainFileName,
    files,
    assetEntries,
    warnings,
  };
}

export async function buildFairyGuiZipBlob(rawProject: StudioProject): Promise<Blob> {
  const project = await prepareEngineProject(rawProject);
  const missing = project.assets.flatMap(a => [
    ...(!a.blob ? [a.relativePath] : []),
    ...(a.texturePath && !a.textureBlob ? [a.texturePath] : []),
  ]);
  if (missing.length > 0) {
    throw new Error(`项目缺少资源文件：${missing.join("、")}`);
  }
  const encoded = serializeFairyGuiPackage(project);
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();

  for (const f of encoded.files) {
    zip.file(f.path, f.content, zipEntryCompressionOptions(f.path));
  }
  for (const entry of encoded.assetEntries) {
    if (entry.asset.blob) {
      zip.file(entry.archivePath, await entry.asset.blob.arrayBuffer(), zipEntryCompressionOptions(entry.archivePath));
    }
  }
  zip.file(".assetclean/uiir.json", serializeProject(toUiProject(project)), zipEntryCompressionOptions("uiir.json"));
  for (const asset of project.assets) {
    if (asset.kind !== "bitmap-font") continue;
    zip.file(".assetclean/" + asset.relativePath, await asset.blob!.arrayBuffer(), zipEntryCompressionOptions(asset.relativePath));
    zip.file(".assetclean/" + asset.texturePath, await asset.textureBlob!.arrayBuffer(), zipEntryCompressionOptions(asset.texturePath!));
  }

  return zip.generateAsync({ type: "blob" });
}

export async function downloadFairyGuiPackage(project: StudioProject): Promise<void> {
  const blob = await buildFairyGuiZipBlob(project);
  downloadBlob(blob, `${safeEngineName(project.name, "AssetCleanUI")}-fairygui.zip`);
}
