import {
  UIIR_FORMAT,
  UIIR_VERSION,
  type NodeKind,
  type UiAsset,
  type UiButtonStates,
  type UiNode,
  type UiProject,
  type UiSlice,
  type UiTextStyle,
} from "@cocos-ui-studio/uiir";
import { deterministicFileId52, deterministicGuid32, safeEngineName, sha256Hex } from "./hash";
import { normalizeImportedUiir } from "./normalize";

// Verified against com.unity.ugui (Unity 6000.3.25f1 / Unity 2021+)
export const UGUI_IMAGE_GUID = "fe87c0e1cc204ed48ad3b37840f39efc";
export const UGUI_TEXT_GUID = "5f7201a12d95ffc409449d95f23cf332";
export const UGUI_BUTTON_GUID = "4e29b1a8efbd4b44bb3f3716e73f07ff";
export const UGUI_OUTLINE_GUID = "e19747de3f5aca642ab2be37e372fb86";
export const UGUI_SHADOW_GUID = "cfabb0440166ab443bba8876756fdfa9";
const LEGACY_FONT_REF = "{fileID: 10102, guid: 0000000000000000e000000000000000, type: 0}";

export type UnitySerializeOptions = {
  existingPrefabYaml?: string;
  prefabGuid?: string;
  guidOverrides?: Record<string, string>;
};

export type UnitySpriteMeta = {
  assetId: string;
  relativePath: string;
  metaYaml: string;
  guid: string;
};

export type UnitySerializeResult = {
  prefabYaml: string;
  prefabMeta: string;
  prefabGuid: string;
  spriteMetas: UnitySpriteMeta[];
  warnings: string[];
};

export type UnityMetaInfo = {
  relativePath: string;
  assetId?: string;
  fileName?: string;
  width?: number;
  height?: number;
  slice?: UiSlice;
};

export type UnityParseResult = {
  uiir: UiProject;
  referencedGuids: string[];
  assetGuids: Map<string, string>;
  warnings: string[];
};

type YamlDoc = {
  classId: number;
  fileId: number;
  raw: string;
};

function escapeYaml(value: string): string {
  const s = String(value ?? "");
  if (s.length === 0) return '""';
  return `"${s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")}"`;
}

function unquoteYaml(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    let out = "";
    for (let i = 1; i < s.length - 1; i += 1) {
      const ch = s[i]!;
      if (ch === "\\" && i + 1 < s.length - 1) {
        const next = s[++i]!;
        if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else if (next === "t") out += "\t";
        else out += next;
      } else {
        out += ch;
      }
    }
    return out;
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function hexToUnityColor(hex: string | undefined, alpha = 1): { r: number; g: number; b: number; a: number } {
  const raw = String(hex || "#ffffff").trim();
  let r = 255;
  let g = 255;
  let b = 255;
  let a = 255;
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(raw);
  if (m) {
    const body = m[1]!;
    if (body.length === 3) {
      r = parseInt(body[0]! + body[0]!, 16);
      g = parseInt(body[1]! + body[1]!, 16);
      b = parseInt(body[2]! + body[2]!, 16);
    } else {
      r = parseInt(body.slice(0, 2), 16);
      g = parseInt(body.slice(2, 4), 16);
      b = parseInt(body.slice(4, 6), 16);
      if (body.length === 8) a = parseInt(body.slice(6, 8), 16);
    }
  }
  const f = (n: number) => Number((n / 255).toFixed(4));
  return { r: f(r), g: f(g), b: f(b), a: Number(((a / 255) * Math.max(0, Math.min(1, alpha))).toFixed(4)) };
}

function unityColorToHex(expr: string | undefined): { hex: string; alpha: number } {
  if (!expr) return { hex: "#ffffff", alpha: 1 };
  const r = /r:\s*([0-9.eE+-]+)/.exec(expr)?.[1];
  const g = /g:\s*([0-9.eE+-]+)/.exec(expr)?.[1];
  const b = /b:\s*([0-9.eE+-]+)/.exec(expr)?.[1];
  const a = /a:\s*([0-9.eE+-]+)/.exec(expr)?.[1];
  const h = (v: string | undefined) =>
    Math.max(0, Math.min(255, Math.round(Number(v ?? 1) * 255))).toString(16).padStart(2, "0");
  return {
    hex: `#${h(r)}${h(g)}${h(b)}`,
    alpha: a !== undefined ? Math.max(0, Math.min(1, Number(a))) : 1,
  };
}

function fmt(n: number): string {
  return Number.isFinite(n) ? String(Number(n.toFixed(3))) : "0";
}

function fileStem(path: string): string {
  const base = path.split("/").pop() || "sprite";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function buildSpriteMetaYaml(guid: string, relativePath: string, slice?: UiSlice): string {
  const stem = fileStem(relativePath);
  const s = slice ?? { top: 0, right: 0, bottom: 0, left: 0 };
  // Unity spriteBorder is {x: left, y: bottom, z: right, w: top}
  return [
    "fileFormatVersion: 2",
    `guid: ${guid}`,
    "TextureImporter:",
    "  internalIDToNameTable:",
    "  - first:",
    "      213: 21300000",
    `    second: ${escapeYaml(stem)}`,
    "  serializedVersion: 13",
    "  mipmaps:",
    "    mipMapMode: 0",
    "    enableMipMap: 0",
    "  textureType: 8",
    "  textureShape: 1",
    "  spriteMode: 1",
    "  spritePixelsToUnits: 100",
    "  spritePivot: {x: 0.5, y: 0.5}",
    `  spriteBorder: {x: ${fmt(s.left)}, y: ${fmt(s.bottom)}, z: ${fmt(s.right)}, w: ${fmt(s.top)}}`,
    "  spriteGenerateFallbackPhysicsShape: 1",
    "  alphaUsage: 1",
    "  alphaIsTransparency: 1",
    "  sRGBTexture: 1",
    "  npotScale: 0",
    "  isReadable: 0",
    "  userData: ",
    "  assetBundleName: ",
    "  assetBundleVariant: ",
    "",
  ].join("\n");
}

function buildPrefabMetaYaml(guid: string): string {
  return [
    "fileFormatVersion: 2",
    `guid: ${guid}`,
    "PrefabImporter:",
    "  externalObjects: {}",
    "  userData: ",
    "  assetBundleName: ",
    "  assetBundleVariant: ",
    "",
  ].join("\n");
}

function splitYamlDocs(yaml: string): YamlDoc[] {
  const lines = yaml.replace(/\r\n?/g, "\n").split("\n");
  const docs: YamlDoc[] = [];
  let classId = 0;
  let fileId = 0;
  let buf: string[] = [];

  const flush = () => {
    if (fileId !== 0 && buf.length > 0) {
      docs.push({ classId, fileId, raw: buf.join("\n").trimEnd() });
    }
    buf = [];
  };

  for (const line of lines) {
    const hdr = /^--- !u!(\d+)\s+&(-?\d+)/.exec(line.trim());
    if (hdr) {
      flush();
      classId = Number(hdr[1]);
      fileId = Number(hdr[2]);
      buf.push(line);
      continue;
    }
    if (fileId !== 0) buf.push(line);
  }
  flush();
  return docs;
}

function yamlScalar(raw: string, key: string): string | undefined {
  const re = new RegExp(`^  ${key}:(.*)$`, "m");
  const m = re.exec(raw);
  return m ? m[1]!.trim() : undefined;
}

// 仅去掉指定区块的一层缩进，让 yamlScalar 忽略其他区块及更深层的同名字段。
function yamlSection(raw: string, key: string): string | undefined {
  const lines: string[] = [];
  let inside = false;
  for (const line of raw.split("\n")) {
    if (!inside) {
      inside = line.trimEnd() === `  ${key}:`;
      continue;
    }
    if (!line.trim()) continue;
    if (!line.startsWith("    ")) break;
    lines.push(line.slice(2));
  }
  return inside ? lines.join("\n") : undefined;
}

function parseTextStyle(raw: string): UiTextStyle {
  const font = yamlSection(raw, "m_FontData") ?? raw;
  const align = Number(yamlScalar(font, "m_Alignment") ?? 4);
  const fStyle = Number(yamlScalar(font, "m_FontStyle") ?? 0);
  const fontSize = Number(yamlScalar(font, "m_FontSize") ?? 24);
  const lineSpacing = Number(yamlScalar(font, "m_LineSpacing") ?? 1);
  return {
    fontSize,
    color: unityColorToHex(yamlScalar(raw, "m_Color")).hex,
    horizontalAlign: (["left", "center", "right"] as const)[align % 3] ?? "center",
    verticalAlign: (["top", "center", "bottom"] as const)[Math.floor(align / 3)] ?? "center",
    ...(fStyle & 1 ? { bold: true } : {}),
    ...(fStyle & 2 ? { italic: true } : {}),
    ...(lineSpacing !== 1 ? { lineHeight: Math.round(fontSize * lineSpacing) } : {}),
  };
}

function yamlRefFileId(raw: string, key: string): number | undefined {
  const line = yamlScalar(raw, key);
  if (!line) return undefined;
  const m = /fileID:\s*(-?\d+)/.exec(line);
  return m ? Number(m[1]) : undefined;
}

function yamlScriptGuid(raw: string): string | undefined {
  const line = yamlScalar(raw, "m_Script");
  if (!line) return undefined;
  return /guid:\s*([0-9a-fA-F]{32})/.exec(line)?.[1]?.toLowerCase();
}

function yamlFileIdList(raw: string, sectionKey: string, nestedField?: string): number[] {
  const lines = raw.split("\n");
  const out: number[] = [];
  const prefix = `  ${sectionKey}:`;
  let inList = false;
  for (const line of lines) {
    if (!inList) {
      if (line.startsWith(prefix)) {
        if (line.includes("[]")) return [];
        inList = true;
      }
      continue;
    }
    if (/^  [A-Za-z_]/.test(line)) break;
    const target = nestedField ? new RegExp(`${nestedField}:\\s*\\{fileID:\\s*(-?\\d+)`).exec(line) : /-\s*\{fileID:\s*(-?\d+)/.exec(line);
    if (target) out.push(Number(target[1]));
  }
  return out;
}

function replaceYamlRef(raw: string, key: string, newId: number): string {
  const re = new RegExp(`^(  ${key}:)\\s*\\{fileID:\\s*-?\\d+\\}`, "m");
  return raw.replace(re, `$1 {fileID: ${newId}}`);
}

function uguiAlignment(style: UiTextStyle | undefined): number {
  const hMap = { left: 0, center: 1, right: 2 } as const;
  const vMap = { top: 0, center: 1, bottom: 2 } as const;
  const h = style?.horizontalAlign ? hMap[style.horizontalAlign] : 1;
  const v = style?.verticalAlign ? vMap[style.verticalAlign] : 1;
  return v * 3 + h;
}

function uguiFontStyle(style: UiTextStyle | undefined): number {
  const b = style?.bold ? 1 : 0;
  const i = style?.italic ? 2 : 0;
  return b | i;
}

function managedId(nodeId: string, role: string): number {
  return deterministicFileId52("cus-unity", `${nodeId}:${role}`);
}

export function serializeUnityPrefab(uiir: UiProject, options: UnitySerializeOptions = {}): UnitySerializeResult {
  const warnings: string[] = [];
  const prefabGuid = options.prefabGuid ?? deterministicGuid32("assetclean-unity-prefab", uiir.root.id);
  const spriteMetas: UnitySpriteMeta[] = [];
  const guidByAssetId = new Map<string, string>();
  const assetById = new Map<string, UiAsset>();

  for (const asset of uiir.assets) {
    assetById.set(asset.id, asset);
    const kind = asset.kind ?? "image";
    if (kind === "bitmap-font") {
      if (asset.texturePath) {
        const guid = options.guidOverrides?.[asset.id] ?? deterministicGuid32("assetclean-unity-tex", asset.texturePath);
        guidByAssetId.set(asset.id, guid);
        spriteMetas.push({
          assetId: asset.id,
          relativePath: asset.texturePath,
          metaYaml: buildSpriteMetaYaml(guid, asset.texturePath),
          guid,
        });
      }
      continue;
    }
    const guid = options.guidOverrides?.[asset.id] ?? deterministicGuid32("assetclean-unity-tex", asset.relativePath);
    guidByAssetId.set(asset.id, guid);
    spriteMetas.push({
      assetId: asset.id,
      relativePath: asset.relativePath,
      metaYaml: buildSpriteMetaYaml(guid, asset.relativePath, asset.slice),
      guid,
    });
  }

  // Extract user-added components & user-added child GameObjects from existingPrefabYaml
  const preservedUserCompsByGoId = new Map<number, YamlDoc[]>();
  const preservedUserChildrenByParentRtId = new Map<number, YamlDoc[][]>();

  if (options.existingPrefabYaml) {
    // Collect all managed fileIds for the new UIIR only when merging against an existing Prefab
    const allManagedIds = new Set<number>();
    const registerNodeIds = (node: UiNode) => {
      for (const role of ["go", "rt", "cr", "cg", "img", "txt", "btn", "out", "shd", "btnlbl-go", "btnlbl-rt", "btnlbl-cr", "btnlbl-txt", "btnlbl-out", "btnlbl-shd"]) {
        allManagedIds.add(managedId(node.id, role));
      }
      for (const child of node.children) registerNodeIds(child);
    };
    registerNodeIds(uiir.root);

    const docById = new Map<number, YamlDoc>();
    const existingDocs = splitYamlDocs(options.existingPrefabYaml);
    for (const doc of existingDocs) docById.set(doc.fileId, doc);

    const collectSubtreeDocs = (goId: number, visited = new Set<number>()): YamlDoc[] => {
      if (visited.has(goId)) return [];
      visited.add(goId);
      const goDoc = docById.get(goId);
      if (!goDoc) return [];
      const bucket: YamlDoc[] = [goDoc];
      const compIds = yamlFileIdList(goDoc.raw, "m_Component", "component");
      for (const cid of compIds) {
        const compDoc = docById.get(cid);
        if (!compDoc) continue;
        bucket.push(compDoc);
        if (compDoc.classId === 224) {
          for (const childRtId of yamlFileIdList(compDoc.raw, "m_Children")) {
            const childRt = docById.get(childRtId);
            const childGoId = childRt ? yamlRefFileId(childRt.raw, "m_GameObject") : undefined;
            if (childGoId) bucket.push(...collectSubtreeDocs(childGoId, visited));
          }
        }
      }
      return bucket;
    };

    for (const doc of existingDocs) {
      if (doc.classId !== 1 || !allManagedIds.has(doc.fileId)) continue;
      const compIds = yamlFileIdList(doc.raw, "m_Component", "component");
      const userComps: YamlDoc[] = [];
      let rtDoc: YamlDoc | undefined;
      for (const cid of compIds) {
        const comp = docById.get(cid);
        if (!comp) continue;
        if (comp.classId === 224) rtDoc = comp;
        if (!allManagedIds.has(cid)) {
          userComps.push(comp);
        }
      }
      if (userComps.length > 0) preservedUserCompsByGoId.set(doc.fileId, userComps);

      if (rtDoc) {
        const userSubtrees: YamlDoc[][] = [];
        for (const childRtId of yamlFileIdList(rtDoc.raw, "m_Children")) {
          const childRt = docById.get(childRtId);
          const childGoId = childRt ? yamlRefFileId(childRt.raw, "m_GameObject") : undefined;
          if (childGoId && !allManagedIds.has(childGoId)) {
            const subtree = collectSubtreeDocs(childGoId);
            if (subtree.length > 0) userSubtrees.push(subtree);
          }
        }
        if (userSubtrees.length > 0) preservedUserChildrenByParentRtId.set(rtDoc.fileId, userSubtrees);
      }
    }
  }

  const canvasW = uiir.canvas.width || 1280;
  const canvasH = uiir.canvas.height || 720;
  const docsOut: string[] = [];

  const globalCenterOf = (node: UiNode) => ({
    x: node.frame.x + node.frame.width / 2 - canvasW / 2,
    y: canvasH / 2 - node.frame.y - node.frame.height / 2,
  });

  const emitRectTransform = (
    rtId: number,
    goId: number,
    fatherRtId: number,
    childRtIds: number[],
    localX: number,
    localY: number,
    w: number,
    h: number,
    stretch = false,
  ) => {
    const childLines =
      childRtIds.length === 0
        ? ["  m_Children: []"]
        : ["  m_Children:", ...childRtIds.map((cid) => `  - {fileID: ${cid}}`)];
    docsOut.push(
      [
        `--- !u!224 &${rtId}`,
        "RectTransform:",
        "  m_ObjectHideFlags: 0",
        "  m_CorrespondingSourceObject: {fileID: 0}",
        "  m_PrefabInstance: {fileID: 0}",
        "  m_PrefabAsset: {fileID: 0}",
        `  m_GameObject: {fileID: ${goId}}`,
        "  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}",
        `  m_LocalPosition: {x: ${fmt(localX)}, y: ${fmt(localY)}, z: 0}`,
        "  m_LocalScale: {x: 1, y: 1, z: 1}",
        "  m_ConstrainProportionsScale: 0",
        ...childLines,
        `  m_Father: {fileID: ${fatherRtId}}`,
        "  m_LocalEulerAnglesHint: {x: 0, y: 0, z: 0}",
        stretch ? "  m_AnchorMin: {x: 0, y: 0}" : "  m_AnchorMin: {x: 0.5, y: 0.5}",
        stretch ? "  m_AnchorMax: {x: 1, y: 1}" : "  m_AnchorMax: {x: 0.5, y: 0.5}",
        `  m_AnchoredPosition: {x: ${fmt(localX)}, y: ${fmt(localY)}}`,
        stretch ? "  m_SizeDelta: {x: 0, y: 0}" : `  m_SizeDelta: {x: ${fmt(w)}, y: ${fmt(h)}}`,
        "  m_Pivot: {x: 0.5, y: 0.5}",
      ].join("\n"),
    );
  };

  const emitCanvasRenderer = (crId: number, goId: number) => {
    docsOut.push(
      [
        `--- !u!222 &${crId}`,
        "CanvasRenderer:",
        "  m_ObjectHideFlags: 0",
        "  m_CorrespondingSourceObject: {fileID: 0}",
        "  m_PrefabInstance: {fileID: 0}",
        "  m_PrefabAsset: {fileID: 0}",
        `  m_GameObject: {fileID: ${goId}}`,
        "  m_CullTransparentMesh: 1",
      ].join("\n"),
    );
  };

  const emitImage = (imgId: number, goId: number, assetId: string | undefined, colorHex = "#ffffff", raycast = 1) => {
    const guid = assetId ? guidByAssetId.get(assetId) : undefined;
    const asset = assetId ? assetById.get(assetId) : undefined;
    const spriteRef = guid ? `{fileID: 21300000, guid: ${guid}, type: 3}` : "{fileID: 0}";
    const c = hexToUnityColor(colorHex, 1);
    const imgType = asset?.slice ? 1 : 0;
    docsOut.push(
      [
        `--- !u!114 &${imgId}`,
        "MonoBehaviour:",
        "  m_ObjectHideFlags: 0",
        "  m_CorrespondingSourceObject: {fileID: 0}",
        "  m_PrefabInstance: {fileID: 0}",
        "  m_PrefabAsset: {fileID: 0}",
        `  m_GameObject: {fileID: ${goId}}`,
        "  m_Enabled: 1",
        "  m_EditorHideFlags: 0",
        `  m_Script: {fileID: 11500000, guid: ${UGUI_IMAGE_GUID}, type: 3}`,
        "  m_Name: ",
        "  m_EditorClassIdentifier: UnityEngine.UI::UnityEngine.UI.Image",
        `  m_Material: {fileID: 0}`,
        `  m_Color: {r: ${c.r}, g: ${c.g}, b: ${c.b}, a: ${c.a}}`,
        `  m_RaycastTarget: ${raycast}`,
        "  m_RaycastPadding: {x: 0, y: 0, z: 0, w: 0}",
        "  m_Maskable: 1",
        "  m_OnCullStateChanged:",
        "    m_PersistentCalls:",
        "      m_Calls: []",
        `  m_Sprite: ${spriteRef}`,
        `  m_Type: ${imgType}`,
        "  m_PreserveAspect: 0",
        "  m_FillCenter: 1",
        "  m_FillMethod: 4",
        "  m_FillAmount: 1",
        "  m_FillClockwise: 1",
        "  m_FillOrigin: 0",
        "  m_UseSpriteMesh: 0",
        "  m_PixelsPerUnitMultiplier: 1",
      ].join("\n"),
    );
  };

  const emitText = (txtId: number, goId: number, textVal: string, style: UiTextStyle | undefined) => {
    const c = hexToUnityColor(style?.color ?? "#ffffff", 1);
    const size = Math.max(8, Math.round(style?.fontSize ?? 24));
    const lineSpacing = style?.lineHeight && size > 0 ? Number((style.lineHeight / size).toFixed(3)) : 1;
    docsOut.push(
      [
        `--- !u!114 &${txtId}`,
        "MonoBehaviour:",
        "  m_ObjectHideFlags: 0",
        "  m_CorrespondingSourceObject: {fileID: 0}",
        "  m_PrefabInstance: {fileID: 0}",
        "  m_PrefabAsset: {fileID: 0}",
        `  m_GameObject: {fileID: ${goId}}`,
        "  m_Enabled: 1",
        "  m_EditorHideFlags: 0",
        `  m_Script: {fileID: 11500000, guid: ${UGUI_TEXT_GUID}, type: 3}`,
        "  m_Name: ",
        "  m_EditorClassIdentifier: UnityEngine.UI::UnityEngine.UI.Text",
        "  m_Material: {fileID: 0}",
        `  m_Color: {r: ${c.r}, g: ${c.g}, b: ${c.b}, a: ${c.a}}`,
        "  m_RaycastTarget: 0",
        "  m_RaycastPadding: {x: 0, y: 0, z: 0, w: 0}",
        "  m_Maskable: 1",
        "  m_OnCullStateChanged:",
        "    m_PersistentCalls:",
        "      m_Calls: []",
        "  m_FontData:",
        `    m_Font: ${LEGACY_FONT_REF}`,
        `    m_FontSize: ${size}`,
        `    m_FontStyle: ${uguiFontStyle(style)}`,
        "    m_BestFit: 0",
        "    m_MinSize: 10",
        "    m_MaxSize: 40",
        `    m_Alignment: ${uguiAlignment(style)}`,
        "    m_AlignByGeometry: 0",
        "    m_RichText: 1",
        "    m_HorizontalOverflow: 0",
        "    m_VerticalOverflow: 0",
        `    m_LineSpacing: ${lineSpacing}`,
        `  m_Text: ${escapeYaml(textVal)}`,
      ].join("\n"),
    );
  };

  const emitOutlineOrShadow = (
    compId: number,
    goId: number,
    guid: string,
    className: string,
    colorHex: string,
    x: number,
    y: number,
  ) => {
    const c = hexToUnityColor(colorHex, 1);
    docsOut.push(
      [
        `--- !u!114 &${compId}`,
        "MonoBehaviour:",
        "  m_ObjectHideFlags: 0",
        "  m_CorrespondingSourceObject: {fileID: 0}",
        "  m_PrefabInstance: {fileID: 0}",
        "  m_PrefabAsset: {fileID: 0}",
        `  m_GameObject: {fileID: ${goId}}`,
        "  m_Enabled: 1",
        "  m_EditorHideFlags: 0",
        `  m_Script: {fileID: 11500000, guid: ${guid}, type: 3}`,
        "  m_Name: ",
        `  m_EditorClassIdentifier: UnityEngine.UI::UnityEngine.UI.${className}`,
        `  m_EffectColor: {r: ${c.r}, g: ${c.g}, b: ${c.b}, a: ${c.a}}`,
        `  m_EffectDistance: {x: ${fmt(x)}, y: ${fmt(y)}}`,
        "  m_UseGraphicAlpha: 1",
      ].join("\n"),
    );
  };

  const emitNode = (node: UiNode, fatherRtId: number, parentGlobal: { x: number; y: number } | null): number => {
    const goId = managedId(node.id, "go");
    const rtId = managedId(node.id, "rt");
    const gCenter = globalCenterOf(node);
    const localX = parentGlobal ? gCenter.x - parentGlobal.x : 0;
    const localY = parentGlobal ? gCenter.y - parentGlobal.y : 0;

    const compIds: number[] = [rtId];
    const childRtIds: number[] = [];

    if (node.opacity < 1) {
      const cgId = managedId(node.id, "cg");
      compIds.push(cgId);
      docsOut.push(
        [
          `--- !u!225 &${cgId}`,
          "CanvasGroup:",
          "  m_ObjectHideFlags: 0",
          "  m_CorrespondingSourceObject: {fileID: 0}",
          "  m_PrefabInstance: {fileID: 0}",
          "  m_PrefabAsset: {fileID: 0}",
          `  m_GameObject: {fileID: ${goId}}`,
          "  m_Enabled: 1",
          `  m_Alpha: ${fmt(Math.max(0, Math.min(1, node.opacity)))}`,
          "  m_Interactable: 1",
          "  m_BlocksRaycasts: 1",
          "  m_IgnoreParentGroups: 0",
        ].join("\n"),
      );
    }

    if (node.kind === "image") {
      const crId = managedId(node.id, "cr");
      const imgId = managedId(node.id, "img");
      compIds.push(crId, imgId);
      emitCanvasRenderer(crId, goId);
      emitImage(imgId, goId, node.assetId);
    } else if (node.kind === "text") {
      const crId = managedId(node.id, "cr");
      const txtId = managedId(node.id, "txt");
      compIds.push(crId, txtId);
      emitCanvasRenderer(crId, goId);
      emitText(txtId, goId, node.text ?? "", node.textStyle);
      if (node.textStyle?.outline && node.textStyle.outline.width > 0) {
        const outId = managedId(node.id, "out");
        compIds.push(outId);
        emitOutlineOrShadow(outId, goId, UGUI_OUTLINE_GUID, "Outline", node.textStyle.outline.color, node.textStyle.outline.width, -node.textStyle.outline.width);
      }
      if (node.textStyle?.shadow) {
        const shdId = managedId(node.id, "shd");
        compIds.push(shdId);
        emitOutlineOrShadow(shdId, goId, UGUI_SHADOW_GUID, "Shadow", node.textStyle.shadow.color, node.textStyle.shadow.offsetX, -node.textStyle.shadow.offsetY);
      }
    } else if (node.kind === "button") {
      const crId = managedId(node.id, "cr");
      const imgId = managedId(node.id, "img");
      const btnId = managedId(node.id, "btn");
      compIds.push(crId, imgId, btnId);
      emitCanvasRenderer(crId, goId);
      // Always attach an Image targetGraphic so Unity UGUI Button has a clickable graphic
      emitImage(imgId, goId, node.assetId, node.assetId ? "#ffffff" : "#ffffff00", 1);

      const states = node.buttonStates;
      const pGuid = states?.pressedAssetId ? guidByAssetId.get(states.pressedAssetId) : undefined;
      const hGuid = states?.hoverAssetId ? guidByAssetId.get(states.hoverAssetId) : undefined;
      const dGuid = states?.disabledAssetId ? guidByAssetId.get(states.disabledAssetId) : undefined;
      const spriteSwap = Boolean(node.assetId && (pGuid || hGuid || dGuid));
      const spriteLine = (g?: string) => (g ? `{fileID: 21300000, guid: ${g}, type: 3}` : "{fileID: 0}");

      docsOut.push(
        [
          `--- !u!114 &${btnId}`,
          "MonoBehaviour:",
          "  m_ObjectHideFlags: 0",
          "  m_CorrespondingSourceObject: {fileID: 0}",
          "  m_PrefabInstance: {fileID: 0}",
          "  m_PrefabAsset: {fileID: 0}",
          `  m_GameObject: {fileID: ${goId}}`,
          "  m_Enabled: 1",
          "  m_EditorHideFlags: 0",
          `  m_Script: {fileID: 11500000, guid: ${UGUI_BUTTON_GUID}, type: 3}`,
          "  m_Name: ",
          "  m_EditorClassIdentifier: UnityEngine.UI::UnityEngine.UI.Button",
          "  m_Navigation:",
          "    m_Mode: 3",
          "    m_WrapAround: 0",
          "    m_SelectOnUp: {fileID: 0}",
          "    m_SelectOnDown: {fileID: 0}",
          "    m_SelectOnLeft: {fileID: 0}",
          "    m_SelectOnRight: {fileID: 0}",
          `  m_Transition: ${spriteSwap ? 2 : 1}`,
          "  m_Colors:",
          "    m_NormalColor: {r: 1, g: 1, b: 1, a: 1}",
          "    m_HighlightedColor: {r: 0.9607843, g: 0.9607843, b: 0.9607843, a: 1}",
          "    m_PressedColor: {r: 0.78431374, g: 0.78431374, b: 0.78431374, a: 1}",
          "    m_SelectedColor: {r: 0.9607843, g: 0.9607843, b: 0.9607843, a: 1}",
          "    m_DisabledColor: {r: 0.78431374, g: 0.78431374, b: 0.78431374, a: 0.5019608}",
          "    m_ColorMultiplier: 1",
          "    m_FadeDuration: 0.1",
          "  m_SpriteState:",
          `    m_HighlightedSprite: ${spriteLine(hGuid)}`,
          `    m_PressedSprite: ${spriteLine(pGuid)}`,
          "    m_SelectedSprite: {fileID: 0}",
          `    m_DisabledSprite: ${spriteLine(dGuid)}`,
          "  m_AnimationTriggers:",
          "    m_NormalTrigger: Normal",
          "    m_HighlightedTrigger: Highlighted",
          "    m_PressedTrigger: Pressed",
          "    m_SelectedTrigger: Selected",
          "    m_DisabledTrigger: Disabled",
          "  m_Interactable: 1",
          `  m_TargetGraphic: {fileID: ${imgId}}`,
          "  m_OnClick:",
          "    m_PersistentCalls:",
          "      m_Calls: []",
        ].join("\n"),
      );

      if (node.text) {
        const lGoId = managedId(node.id, "btnlbl-go");
        const lRtId = managedId(node.id, "btnlbl-rt");
        const lCrId = managedId(node.id, "btnlbl-cr");
        const lTxtId = managedId(node.id, "btnlbl-txt");
        childRtIds.push(lRtId);
        docsOut.push(
          [
            `--- !u!1 &${lGoId}`,
            "GameObject:",
            "  m_ObjectHideFlags: 0",
            "  m_CorrespondingSourceObject: {fileID: 0}",
            "  m_PrefabInstance: {fileID: 0}",
            "  m_PrefabAsset: {fileID: 0}",
            "  serializedVersion: 6",
            "  m_Component:",
            `  - component: {fileID: ${lRtId}}`,
            `  - component: {fileID: ${lCrId}}`,
            `  - component: {fileID: ${lTxtId}}`,
            "  m_Layer: 5",
            "  m_Name: Label",
            "  m_TagString: Untagged",
            "  m_Icon: {fileID: 0}",
            "  m_NavMeshLayer: 0",
            "  m_StaticEditorFlags: 0",
            "  m_IsActive: 1",
          ].join("\n"),
        );
        emitRectTransform(lRtId, lGoId, rtId, [], 0, 0, 0, 0, true);
        emitCanvasRenderer(lCrId, lGoId);
        emitText(lTxtId, lGoId, node.text, { fontSize: 24, color: "#ffffff", horizontalAlign: "center", verticalAlign: "center", ...node.textStyle });
      }
    }

    // Re-attach user-added components on this managed GameObject
    const preservedComps = preservedUserCompsByGoId.get(goId) ?? [];
    for (const comp of preservedComps) {
      compIds.push(comp.fileId);
      docsOut.push(replaceYamlRef(comp.raw, "m_GameObject", goId));
    }

    for (const child of node.children) {
      childRtIds.push(emitNode(child, rtId, gCenter));
    }

    // Re-attach user-added child GameObject subtrees under this RectTransform
    const preservedSubtrees = preservedUserChildrenByParentRtId.get(rtId) ?? [];
    for (const subtree of preservedSubtrees) {
      const rootChildRt = subtree.find((d) => d.classId === 224 && yamlRefFileId(d.raw, "m_Father") === rtId) ?? subtree.find((d) => d.classId === 224);
      if (rootChildRt) childRtIds.push(rootChildRt.fileId);
      for (const doc of subtree) {
        if (doc === rootChildRt) docsOut.push(replaceYamlRef(doc.raw, "m_Father", rtId));
        else docsOut.push(doc.raw);
      }
    }

    // Emit GameObject and its RectTransform
    const emittedName = parentGlobal === null && (!node.name || node.name === "Canvas") && uiir.name ? uiir.name : (node.name || node.id);
    docsOut.push(
      [
        `--- !u!1 &${goId}`,
        "GameObject:",
        "  m_ObjectHideFlags: 0",
        "  m_CorrespondingSourceObject: {fileID: 0}",
        "  m_PrefabInstance: {fileID: 0}",
        "  m_PrefabAsset: {fileID: 0}",
        "  serializedVersion: 6",
        "  m_Component:",
        ...compIds.map((cid) => `  - component: {fileID: ${cid}}`),
        "  m_Layer: 5",
        `  m_Name: ${escapeYaml(emittedName)}`,
        "  m_TagString: Untagged",
        "  m_Icon: {fileID: 0}",
        "  m_NavMeshLayer: 0",
        "  m_StaticEditorFlags: 0",
        `  m_IsActive: ${node.visible !== false ? 1 : 0}`,
      ].join("\n"),
    );

    emitRectTransform(rtId, goId, fatherRtId, childRtIds, localX, localY, node.frame.width, node.frame.height, false);
    return rtId;
  };

  emitNode(uiir.root, 0, null);

  const prefabYaml = `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n${docsOut.join("\n")}\n`;
  return {
    prefabYaml,
    prefabMeta: buildPrefabMetaYaml(prefabGuid),
    prefabGuid,
    spriteMetas,
    warnings,
  };
}

export function parseUnityPrefabToUiir(
  prefabYaml: string,
  metasByGuid: Map<string, UnityMetaInfo> = new Map(),
  preferredName?: string,
  source?: UiProject,
): UnityParseResult {
  const warnings: string[] = [];
  const docs = splitYamlDocs(prefabYaml);
  const byId = new Map<number, YamlDoc>();
  for (const doc of docs) byId.set(doc.fileId, doc);

  const rts = docs.filter((d) => d.classId === 224 || d.classId === 4);
  const rootRt = rts.find((d) => (yamlRefFileId(d.raw, "m_Father") ?? 0) === 0);
  if (!rootRt) throw new Error("Unity Prefab 缺少根 RectTransform");

  // 只用同源 RectTransform 的 fileID 还原节点标识。客户端改名、挪动和修改组件后仍以 YAML 为准。
  const originals = new Map<number, UiNode>();
  const fonts = new Map<string, UiAsset>();
  if (source && managedId(source.root.id, "rt") === rootRt.fileId) {
    const remember = (node: UiNode) => {
      originals.set(managedId(node.id, "rt"), node);
      node.children.forEach(remember);
    };
    remember(source.root);
    for (const asset of source.assets) if (asset.kind === "bitmap-font") fonts.set(asset.id, asset);
  }

  const referencedGuids = new Set<string>();
  const assetGuids = new Map<string, string>();
  const assetsById = new Map<string, UiAsset>();

  const registerSprite = (spriteLine: string | undefined): string | undefined => {
    if (!spriteLine) return undefined;
    const guid = /guid:\s*([0-9a-fA-F]{32})/.exec(spriteLine)?.[1]?.toLowerCase();
    if (!guid || guid === "00000000000000000000000000000000") return undefined;
    referencedGuids.add(guid);
    const info = metasByGuid.get(guid);
    const relativePath = info?.relativePath ?? `assets/${guid}.png`;
    const assetId = info?.assetId ?? `asset_${sha256Hex(`${guid}:${relativePath}`).slice(0, 10)}`;
    if (!assetsById.has(assetId)) {
      assetGuids.set(assetId, guid);
      assetsById.set(assetId, {
        id: assetId,
        fileName: info?.fileName ?? (relativePath.split("/").pop() || `${assetId}.png`),
        relativePath,
        mimeType: "image/png",
        source: "manual",
        ...(info?.width !== undefined ? { width: info.width } : {}),
        ...(info?.height !== undefined ? { height: info.height } : {}),
        ...(info?.slice ? { slice: info.slice } : {}),
      });
    }
    return assetId;
  };

  const vec2 = (raw: string, key: string, fallbackX = 0, fallbackY = 0) => {
    const line = yamlScalar(raw, key);
    if (!line) return { x: fallbackX, y: fallbackY };
    return {
      x: Number(/x:\s*([0-9.eE+-]+)/.exec(line)?.[1] ?? fallbackX),
      y: Number(/y:\s*([0-9.eE+-]+)/.exec(line)?.[1] ?? fallbackY),
    };
  };

  const rootSize = vec2(rootRt.raw, "m_SizeDelta", 1280, 720);
  const canvasW = rootSize.x > 0 ? rootSize.x : 1280;
  const canvasH = rootSize.y > 0 ? rootSize.y : 720;

  const parseNode = (
    rtDoc: YamlDoc,
    parentGlobal: { x: number; y: number } | null,
    parentSize: { width: number; height: number } | null,
  ): UiNode => {
    const goId = yamlRefFileId(rtDoc.raw, "m_GameObject") ?? 0;
    const goDoc = byId.get(goId);
    const name = goDoc ? unquoteYaml(yamlScalar(goDoc.raw, "m_Name") ?? "Node") : "Node";
    const visible = goDoc ? yamlScalar(goDoc.raw, "m_IsActive") !== "0" : true;

    const anchorMin = vec2(rtDoc.raw, "m_AnchorMin", 0.5, 0.5);
    const anchorMax = vec2(rtDoc.raw, "m_AnchorMax", 0.5, 0.5);
    const pivot = vec2(rtDoc.raw, "m_Pivot", 0.5, 0.5);
    const sizeDelta = vec2(rtDoc.raw, "m_SizeDelta", parentGlobal === null ? canvasW : 100, parentGlobal === null ? canvasH : 100);
    const pos = vec2(rtDoc.raw, "m_AnchoredPosition", 0, 0);

    const pW = parentSize?.width ?? canvasW;
    const pH = parentSize?.height ?? canvasH;
    let w = canvasW;
    let h = canvasH;
    let gCenter = { x: 0, y: 0 };
    let frameX = 0;
    let frameY = 0;
    if (parentGlobal !== null) {
      // 完整 Unity RectTransform 锚框 + 非中心 pivot 换算（AUDIT-P1-17）
      const pLeft = parentGlobal.x - pW / 2;
      const pBottom = parentGlobal.y - pH / 2;
      const anchorLeft = pLeft + anchorMin.x * pW;
      const anchorRight = pLeft + anchorMax.x * pW;
      const anchorBottom = pBottom + anchorMin.y * pH;
      const anchorTop = pBottom + anchorMax.y * pH;
      w = Math.max(0, (anchorRight - anchorLeft) + sizeDelta.x);
      h = Math.max(0, (anchorTop - anchorBottom) + sizeDelta.y);
      const pivotX = anchorLeft + pivot.x * (anchorRight - anchorLeft) + pos.x;
      const pivotY = anchorBottom + pivot.y * (anchorTop - anchorBottom) + pos.y;
      const left = pivotX - pivot.x * w;
      const bottom = pivotY - pivot.y * h;
      gCenter = { x: left + w / 2, y: bottom + h / 2 };
      frameX = canvasW / 2 + left;
      frameY = canvasH / 2 - (bottom + h);
    }

    const compIds = goDoc ? yamlFileIdList(goDoc.raw, "m_Component", "component") : [];
    const comps = compIds.map((id) => byId.get(id)).filter((d): d is YamlDoc => Boolean(d));
    const cg = comps.find((c) => c.classId === 225);
    const opacity = cg ? Math.max(0, Math.min(1, Number(yamlScalar(cg.raw, "m_Alpha") ?? 1))) : 1;

    const imgDoc = comps.find((c) => c.classId === 114 && yamlScriptGuid(c.raw) === UGUI_IMAGE_GUID);
    const txtDoc = comps.find((c) => c.classId === 114 && yamlScriptGuid(c.raw) === UGUI_TEXT_GUID);
    const btnDoc = comps.find((c) => c.classId === 114 && yamlScriptGuid(c.raw) === UGUI_BUTTON_GUID);
    const outDoc = comps.find((c) => c.classId === 114 && yamlScriptGuid(c.raw) === UGUI_OUTLINE_GUID);
    const shdDoc = comps.find((c) => c.classId === 114 && yamlScriptGuid(c.raw) === UGUI_SHADOW_GUID);

    let kind: NodeKind = "container";
    let assetId: string | undefined;
    let text: string | undefined;
    let textStyle: UiTextStyle | undefined;
    let buttonStates: UiButtonStates | undefined;
    let skippedLabelRtId: number | null = null;

    const original = originals.get(rtDoc.fileId);
    const readLabel = (raw: string) => {
      const style = parseTextStyle(raw);
      const fontId = original?.textStyle?.fontAssetId;
      const font = fontId && fonts.get(fontId);
      if (font && yamlScalar(yamlSection(raw, "m_FontData") ?? "", "m_Font") === LEGACY_FONT_REF) {
        // UGUI 使用内置字体回退。原生改选字体后不再恢复原字库。
        assetsById.set(font.id, font);
        style.fontAssetId = font.id;
      }
      return style;
    };

    if (btnDoc) {
      kind = "button";
      assetId = imgDoc ? registerSprite(yamlScalar(imgDoc.raw, "m_Sprite")) : undefined;
      const sprites = yamlSection(btnDoc.raw, "m_SpriteState") ?? "";
      const pId = registerSprite(yamlScalar(sprites, "m_PressedSprite"));
      const hId = registerSprite(yamlScalar(sprites, "m_HighlightedSprite"));
      const dId = registerSprite(yamlScalar(sprites, "m_DisabledSprite"));
      if (pId || hId || dId) {
        buttonStates = {
          ...(pId ? { pressedAssetId: pId } : {}),
          ...(hId ? { hoverAssetId: hId } : {}),
          ...(dId ? { disabledAssetId: dId } : {}),
        };
      }
      // Inspect stretched child Text ("Label") if present
      for (const childRtId of yamlFileIdList(rtDoc.raw, "m_Children")) {
        const kRt = byId.get(childRtId);
        const kGoId = kRt ? yamlRefFileId(kRt.raw, "m_GameObject") : undefined;
        const kGo = kGoId ? byId.get(kGoId) : undefined;
        const kName = kGo ? unquoteYaml(yamlScalar(kGo.raw, "m_Name") ?? "") : "";
        const kComps = kGo ? yamlFileIdList(kGo.raw, "m_Component", "component").map((id) => byId.get(id)).filter((d): d is YamlDoc => Boolean(d)) : [];
        const kTxt = kComps.find((c) => c.classId === 114 && yamlScriptGuid(c.raw) === UGUI_TEXT_GUID);
        if (kTxt && (kName === "Label" || kName === "Text (Legacy)")) {
          skippedLabelRtId = childRtId;
          text = unquoteYaml(yamlScalar(kTxt.raw, "m_Text") ?? "");
          textStyle = readLabel(kTxt.raw);
          break;
        }
      }
    } else if (txtDoc) {
      kind = "text";
      text = unquoteYaml(yamlScalar(txtDoc.raw, "m_Text") ?? "");
      const outDist = outDoc ? vec2(outDoc.raw, "m_EffectDistance", 1, -1) : null;
      const shdDist = shdDoc ? vec2(shdDoc.raw, "m_EffectDistance", 2, -2) : null;
      textStyle = {
        ...readLabel(txtDoc.raw),
        ...(outDoc && outDist ? { outline: { color: unityColorToHex(yamlScalar(outDoc.raw, "m_EffectColor")).hex, width: Math.max(1, Math.abs(outDist.x)) } } : {}),
        ...(shdDoc && shdDist ? { shadow: { color: unityColorToHex(yamlScalar(shdDoc.raw, "m_EffectColor")).hex, offsetX: shdDist.x, offsetY: -shdDist.y, blur: 0 } } : {}),
      };
    } else if (imgDoc) {
      kind = "image";
      assetId = registerSprite(yamlScalar(imgDoc.raw, "m_Sprite"));
    }

    const childNodes: UiNode[] = [];
    for (const childRtId of yamlFileIdList(rtDoc.raw, "m_Children")) {
      if (childRtId === skippedLabelRtId) continue;
      const childRt = byId.get(childRtId);
      if (childRt) childNodes.push(parseNode(childRt, gCenter, { width: w, height: h }));
    }

    const id = original?.id ?? `node_${sha256Hex(`${rtDoc.fileId}:${name}`).slice(0, 10)}`;
    return {
      id,
      name,
      kind,
      frame: { x: frameX, y: frameY, width: w, height: h },
      visible,
      opacity,
      source: "manual",
      ...(assetId ? { assetId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(textStyle ? { textStyle } : {}),
      ...(buttonStates ? { buttonStates } : {}),
      children: childNodes,
    };
  };

  const root = parseNode(rootRt, null, null);
  const resolvedName =
    root.name && root.name !== "Canvas" && root.name !== "GameObject" && root.name !== "Node"
      ? root.name
      : (preferredName || root.name);
  const uiir = normalizeImportedUiir({
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: source && originals.has(rootRt.fileId) ? source.name : safeEngineName(resolvedName, "UnityPrefab"),
    canvas: { width: canvasW, height: canvasH, backgroundColor: "#1f2937" },
    assets: [...assetsById.values()],
    root,
  });
  return {
    uiir,
    referencedGuids: [...referencedGuids],
    assetGuids,
    warnings,
  };
}
