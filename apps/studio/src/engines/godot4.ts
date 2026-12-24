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
import { deterministicGuid32, safeEngineName, sha256Hex } from "./hash";
import { normalizeImportedUiir } from "./normalize";

export type GodotSerializeOptions = {
  /** Base resource folder path in Godot, e.g. `res://` or `res://addons/assetclean_ui/imported/<name>`. */
  resPrefix?: string;
  /** Existing `.tscn` content for incremental merge (preserves user scripts, user child nodes, and signals). */
  existingTscn?: string;
};

export type GodotSerializeResult = {
  tscn: string;
  sceneRelPath: string;
  warnings: string[];
};

export type GodotAssetInfo = {
  relativePath: string;
  width?: number;
  height?: number;
  mimeType?: string;
};

export type GodotParseResult = {
  uiir: UiProject;
  referencedPaths: Map<string, string>;
  warnings: string[];
};

type TscnSection = {
  kind: "header" | "ext_resource" | "sub_resource" | "node" | "connection" | "other";
  attrs: Record<string, string>;
  props: Array<{ key: string; raw: string }>;
  rawBlock: string;
};

function godotNodeName(name: string, fallback = "Node"): string {
  const cleaned = String(name || "").replace(/[.:/@"%\\]/g, "_").trim();
  return cleaned || fallback;
}

function escapeGdString(value: string): string {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "")
    .replace(/\t/g, "\\t");
}

function unescapeGdString(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === "\\" && i + 1 < value.length) {
      const next = value[i + 1]!;
      i += 1;
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "r") out += "\r";
      else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

function hexToGdColor(hex: string | undefined, alpha = 1): string {
  const raw = String(hex || "#ffffff").trim();
  let r = 255;
  let g = 255;
  let b = 255;
  let a = 255;
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(raw);
  if (match) {
    const body = match[1]!;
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
  const f = (n: number) => Number(n.toFixed(4));
  return `Color(${f(r / 255)}, ${f(g / 255)}, ${f(b / 255)}, ${f((a / 255) * Math.max(0, Math.min(1, alpha)))})`;
}

function gdColorToHex(expr: string | undefined): { hex: string; alpha: number } {
  const match = /Color\(\s*([0-9.eE+-]+)\s*,\s*([0-9.eE+-]+)\s*,\s*([0-9.eE+-]+)(?:\s*,\s*([0-9.eE+-]+))?\s*\)/.exec(String(expr || ""));
  if (!match) return { hex: "#ffffff", alpha: 1 };
  const byteHex = (v: string) => Math.max(0, Math.min(255, Math.round(Number(v) * 255))).toString(16).padStart(2, "0");
  const hex = `#${byteHex(match[1]!)}${byteHex(match[2]!)}${byteHex(match[3]!)}`;
  const alpha = match[4] !== undefined ? Math.max(0, Math.min(1, Number(match[4]))) : 1;
  return { hex, alpha };
}

function formatNum(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : "0";
}

function joinResPath(prefix: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/^\/+/, "");
  if (!prefix || prefix === "res://") return `res://${cleanRel}`;
  const cleanPrefix = prefix.replace(/\/+$/, "");
  return `${cleanPrefix}/${cleanRel}`;
}

function parseHeaderAttrs(inside: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_]+)=("([^"\\]|\\.)*"|[^\s\]]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inside)) !== null) {
    const val = m[2]!;
    attrs[m[1]!] = val.startsWith('"') && val.endsWith('"') ? unescapeGdString(val.slice(1, -1)) : val;
  }
  return attrs;
}

function parseTscn(tscn: string): TscnSection[] {
  const lines = tscn.replace(/\r\n?/g, "\n").split("\n");
  const sections: TscnSection[] = [];
  let current: TscnSection | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!current) return;
    current.rawBlock = currentLines.join("\n").trimEnd();
    sections.push(current);
    current = null;
    currentLines = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]") && !trimmed.startsWith("[{")) {
      flush();
      const inner = trimmed.slice(1, -1).trim();
      const spaceIdx = inner.search(/\s/);
      const tag = spaceIdx === -1 ? inner : inner.slice(0, spaceIdx);
      const attrs = spaceIdx === -1 ? {} : parseHeaderAttrs(inner.slice(spaceIdx + 1));
      const kind: TscnSection["kind"] =
        tag === "gd_scene"
          ? "header"
          : tag === "ext_resource"
            ? "ext_resource"
            : tag === "sub_resource"
              ? "sub_resource"
              : tag === "node"
                ? "node"
                : tag === "connection"
                  ? "connection"
                  : "other";
      current = { kind, attrs, props: [], rawBlock: "" };
      currentLines.push(line);
      continue;
    }
    if (!current) continue;
    currentLines.push(line);
    if (!trimmed || trimmed.startsWith(";")) continue;
    const eqIdx = line.indexOf(" = ");
    if (eqIdx > 0) {
      current.props.push({ key: line.slice(0, eqIdx).trim(), raw: line.slice(eqIdx + 3).trim() });
    }
  }
  flush();
  return sections;
}

function propValue(section: TscnSection, key: string): string | undefined {
  return section.props.find((p) => p.key === key)?.raw;
}

function parseGdStringLiteral(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const t = raw.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    return unescapeGdString(t.slice(1, -1));
  }
  return undefined;
}

/** res:// 以工程根为准。未打包工程标记时，只接受能解释场景资源的一个祖先目录。 */
export function godotProjectRoot(scene: string, tscn: string, files: ReadonlyMap<string, unknown>): string {
  const roots = ["", ...Array.from(scene.matchAll(/\//g), (m) => scene.slice(0, m.index! + 1))].reverse();
  const explicit = roots.find((p) => files.has(p + "project.godot") || files.has(p + ".assetclean/manifest.json"));
  if (explicit !== undefined) return explicit;

  const paths = new Set<string>();
  for (const section of parseTscn(tscn)) {
    const path = section.attrs.path;
    if (section.kind === "ext_resource" && path && /\.(png|jpg|jpeg|webp|fnt)$/i.test(path)) {
      paths.add(path.replace(/^res:\/\//, ""));
    }
  }
  // 部分资源可能缺失，避免把不同工程的文件拼成一套。
  const matches = roots.map((root) => ({ root, count: [...paths].filter((path) => files.has(root + path)).length }));
  const nearest = matches.find((m) => m.count > 0);
  if (!nearest) return "";
  if (matches.some((m) => m !== nearest && m.count >= nearest.count)) {
    throw new Error("压缩包含多个可能的 Godot 工程根，请保留 project.godot 后重新打包");
  }
  return nearest.root;
}

function extractExtResourceId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = /ExtResource\(\s*"([^"]+)"\s*\)/.exec(raw);
  return m?.[1];
}

function extractSubResourceId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = /SubResource\(\s*"([^"]+)"\s*\)/.exec(raw);
  return m?.[1];
}

function buildStyleBoxBlock(id: string, extResId: string, slice?: UiSlice): string {
  const lines = [`[sub_resource type="StyleBoxTexture" id="${id}"]`, `texture = ExtResource("${extResId}")`];
  if (slice) {
    if (slice.left > 0) lines.push(`texture_margin_left = ${formatNum(slice.left)}`);
    if (slice.top > 0) lines.push(`texture_margin_top = ${formatNum(slice.top)}`);
    if (slice.right > 0) lines.push(`texture_margin_right = ${formatNum(slice.right)}`);
    if (slice.bottom > 0) lines.push(`texture_margin_bottom = ${formatNum(slice.bottom)}`);
  }
  return lines.join("\n");
}

function collectReferencedResourceIds(props: Array<{ key: string; raw: string }>, extIds: Set<string>, subIds: Set<string>): void {
  for (const prop of props) {
    const extMatches = prop.raw.matchAll(/ExtResource\(\s*"([^"]+)"\s*\)/g);
    for (const m of extMatches) extIds.add(m[1]!);
    const subMatches = prop.raw.matchAll(/SubResource\(\s*"([^"]+)"\s*\)/g);
    for (const m of subMatches) subIds.add(m[1]!);
  }
}

export function serializeGodotScene(uiir: UiProject, options: GodotSerializeOptions = {}): GodotSerializeResult {
  const warnings: string[] = [];
  const resPrefix = options.resPrefix ?? "res://";
  const safeName = safeEngineName(uiir.name, "AssetCleanUI");
  const sceneRelPath = `scenes/${safeName}.tscn`;
  const uidHex = deterministicGuid32("assetclean-godot-uid", uiir.root.id).slice(0, 12);

  // Parse existing `.tscn` if performing incremental merge
  const preservedExtSections = new Map<string, TscnSection>();
  const preservedSubSections = new Map<string, TscnSection>();
  const existingManagedProps = new Map<string, Array<{ key: string; raw: string }>>();
  const preservedUserNodes: Array<{ section: TscnSection; origParent: string | undefined; origNodePath: string }> = [];
  const preservedConnections: TscnSection[] = [];
  const existingExtIds = new Set<string>();
  const existingSubIds = new Set<string>();

  if (options.existingTscn) {
    const parsed = parseTscn(options.existingTscn);
    const oldNodeByPath = new Map<string, TscnSection>();
    const nodeCusIdByPath = new Map<string, string>();
    const extById = new Map<string, TscnSection>();
    const subById = new Map<string, TscnSection>();

    for (const sec of parsed) {
      if (sec.kind === "ext_resource" && sec.attrs.id) {
        extById.set(sec.attrs.id, sec);
        existingExtIds.add(sec.attrs.id);
      } else if (sec.kind === "sub_resource" && sec.attrs.id) {
        subById.set(sec.attrs.id, sec);
        existingSubIds.add(sec.attrs.id);
      } else if (sec.kind === "node") {
        const name = sec.attrs.name || "Node";
        const parent = sec.attrs.parent;
        const nodePath = parent === undefined ? "." : parent === "." ? name : `${parent}/${name}`;
        oldNodeByPath.set(nodePath, sec);
        const cusId = parseGdStringLiteral(propValue(sec, "metadata/cus_id"));
        if (cusId) nodeCusIdByPath.set(nodePath, cusId);
      } else if (sec.kind === "connection") {
        preservedConnections.push(sec);
      }
    }

    const referencedExt = new Set<string>();
    const referencedSub = new Set<string>();

    for (const sec of parsed) {
      if (sec.kind !== "node") continue;
      const isManaged = propValue(sec, "metadata/cus_managed") === "true";
      const cusId = parseGdStringLiteral(propValue(sec, "metadata/cus_id"));
      const name = sec.attrs.name || "Node";
      const parent = sec.attrs.parent;
      const nodePath = parent === undefined ? "." : parent === "." ? name : `${parent}/${name}`;

      if (isManaged && cusId) {
        const extra: Array<{ key: string; raw: string }> = [];
        for (const p of sec.props) {
          if (p.key === "script" || (p.key.startsWith("metadata/") && !p.key.startsWith("metadata/cus_"))) {
            extra.push(p);
          }
        }
        if (extra.length > 0) {
          existingManagedProps.set(cusId, extra);
          collectReferencedResourceIds(extra, referencedExt, referencedSub);
        }
      } else {
        // User-added node: find closest managed ancestor path -> cus_id so it stays attached even if renamed
        preservedUserNodes.push({ section: sec, origParent: parent, origNodePath: nodePath });
        collectReferencedResourceIds(sec.props, referencedExt, referencedSub);
      }
    }

    // Also inspect connections? Connections reference node paths; keep user-referenced resources transitively
    let changed = true;
    while (changed) {
      changed = false;
      for (const sid of [...referencedSub]) {
        const s = subById.get(sid);
        if (s) {
          const beforeExt = referencedExt.size;
          const beforeSub = referencedSub.size;
          collectReferencedResourceIds(s.props, referencedExt, referencedSub);
          if (referencedExt.size > beforeExt || referencedSub.size > beforeSub) changed = true;
        }
      }
    }

    for (const eid of referencedExt) {
      const s = extById.get(eid);
      if (s && s.attrs.type !== "Texture2D" && s.attrs.type !== "FontFile") {
        preservedExtSections.set(eid, s);
      } else if (s) {
        // Keep user scripts or custom textures referenced by user nodes
        preservedExtSections.set(eid, s);
      }
    }
    for (const sid of referencedSub) {
      const s = subById.get(sid);
      if (s) preservedSubSections.set(sid, s);
    }
  }

  // Generate fresh deterministic ext_resources for UIIR assets (avoiding id collisions with preserved user resources)
  const assetById = new Map<string, UiAsset>();
  const extLines: string[] = [];
  const extResIdByAssetId = new Map<string, string>();
  let extCounter = 1;
  const nextExtId = (hint: string) => {
    let candidate = hint;
    while (existingExtIds.has(candidate) || preservedExtSections.has(candidate)) {
      candidate = `${hint}_${extCounter++}`;
    }
    existingExtIds.add(candidate);
    return candidate;
  };

  for (const [, sec] of preservedExtSections) {
    extLines.push(sec.rawBlock);
  }

  for (const asset of uiir.assets) {
    assetById.set(asset.id, asset);
    const kind = asset.kind ?? "image";
    if (kind === "bitmap-font") {
      // Export both texture (for FontFile fallback note) & texturePath if needed
      const path = joinResPath(resPrefix, asset.relativePath);
      const id = nextExtId(`ac_${sha256Hex(asset.id).slice(0, 8)}`);
      extResIdByAssetId.set(asset.id, id);
      extLines.push(`[ext_resource type="FontFile" path="${escapeGdString(path)}" id="${id}"]`);
      continue;
    }
    const path = joinResPath(resPrefix, asset.relativePath);
    const id = nextExtId(`ac_${sha256Hex(asset.id).slice(0, 8)}`);
    extResIdByAssetId.set(asset.id, id);
    extLines.push(`[ext_resource type="Texture2D" path="${escapeGdString(path)}" id="${id}"]`);
  }

  const subLines: string[] = [];
  for (const [, sec] of preservedSubSections) {
    subLines.push(sec.rawBlock);
  }

  const nextSubId = (hint: string) => {
    let candidate = hint;
    let idx = 1;
    while (existingSubIds.has(candidate) || preservedSubSections.has(candidate)) {
      candidate = `${hint}_${idx++}`;
    }
    existingSubIds.add(candidate);
    return candidate;
  };

  const nodeBlocks: string[] = [];
  const emittedPathByCusId = new Map<string, string>();
  const managedPaths = new Set<string>();

  const emitNodeTree = (
    node: UiNode,
    parentNode: UiNode | null,
    parentGdPath: string | null,
    siblingNames: Set<string>,
  ) => {
    const rawName = parentNode === null && (!node.name || node.name === "Canvas") && uiir.name ? uiir.name : node.name;
    const baseName = godotNodeName(rawName, node.id);
    let emittedName = baseName;
    let suffix = 2;
    while (siblingNames.has(emittedName)) {
      emittedName = `${baseName}_${suffix++}`;
    }
    siblingNames.add(emittedName);

    const isRoot = parentNode === null;
    const gdPath = isRoot ? "." : parentGdPath === "." ? emittedName : `${parentGdPath}/${emittedName}`;
    emittedPathByCusId.set(node.id, gdPath);
    managedPaths.add(gdPath);

    const parentX = parentNode ? parentNode.frame.x : 0;
    const parentY = parentNode ? parentNode.frame.y : 0;
    const offL = node.frame.x - parentX;
    const offT = node.frame.y - parentY;
    const offR = offL + node.frame.width;
    const offB = offT + node.frame.height;

    const asset = node.assetId ? assetById.get(node.assetId) : undefined;
    const extId = node.assetId ? extResIdByAssetId.get(node.assetId) : undefined;
    const buttonStates = node.buttonStates;
    const hasStateTextures = Boolean(
      buttonStates?.pressedAssetId || buttonStates?.hoverAssetId || buttonStates?.disabledAssetId,
    );

    let gdType = "Control";
    const bodyProps: string[] = [];
    const fontId = node.textStyle?.fontAssetId && extResIdByAssetId.get(node.textStyle.fontAssetId);
    const fontProp = fontId ? [`theme_override_fonts/font = ExtResource("${fontId}")`] : [];

    if (node.kind === "image") {
      if (asset?.slice) {
        gdType = "NinePatchRect";
        if (extId) bodyProps.push(`texture = ExtResource("${extId}")`);
        if (asset.slice.left > 0) bodyProps.push(`patch_margin_left = ${Math.round(asset.slice.left)}`);
        if (asset.slice.top > 0) bodyProps.push(`patch_margin_top = ${Math.round(asset.slice.top)}`);
        if (asset.slice.right > 0) bodyProps.push(`patch_margin_right = ${Math.round(asset.slice.right)}`);
        if (asset.slice.bottom > 0) bodyProps.push(`patch_margin_bottom = ${Math.round(asset.slice.bottom)}`);
      } else {
        gdType = "TextureRect";
        if (extId) bodyProps.push(`texture = ExtResource("${extId}")`);
        bodyProps.push("expand_mode = 1");
        bodyProps.push("stretch_mode = 0");
      }
    } else if (node.kind === "text") {
      gdType = "Label";
      const style = node.textStyle;
      bodyProps.push(`text = "${escapeGdString(node.text ?? "")}"`);
      bodyProps.push(...fontProp);
      if (style?.fontSize) bodyProps.push(`theme_override_font_sizes/font_size = ${Math.round(style.fontSize)}`);
      if (style?.color) bodyProps.push(`theme_override_colors/font_color = ${hexToGdColor(style.color)}`);
      const hMap = { left: 0, center: 1, right: 2 } as const;
      const vMap = { top: 0, center: 1, bottom: 2 } as const;
      if (style?.horizontalAlign) bodyProps.push(`horizontal_alignment = ${hMap[style.horizontalAlign]}`);
      if (style?.verticalAlign) bodyProps.push(`vertical_alignment = ${vMap[style.verticalAlign]}`);
      if (style?.outline && style.outline.width > 0) {
        bodyProps.push(`theme_override_colors/font_outline_color = ${hexToGdColor(style.outline.color)}`);
        bodyProps.push(`theme_override_constants/outline_size = ${Math.max(1, Math.round(style.outline.width * 2))}`);
      }
      if (style?.shadow) {
        bodyProps.push(`theme_override_colors/font_shadow_color = ${hexToGdColor(style.shadow.color)}`);
        bodyProps.push(`theme_override_constants/shadow_offset_x = ${Math.round(style.shadow.offsetX)}`);
        bodyProps.push(`theme_override_constants/shadow_offset_y = ${Math.round(style.shadow.offsetY)}`);
      }
    } else if (node.kind === "button") {
      const useTextureButton = Boolean(extId) && !asset?.slice && hasStateTextures;
      if (useTextureButton) {
        gdType = "TextureButton";
        bodyProps.push("ignore_texture_size = true");
        bodyProps.push("stretch_mode = 0");
        if (extId) bodyProps.push(`texture_normal = ExtResource("${extId}")`);
        if (buttonStates?.pressedAssetId && extResIdByAssetId.has(buttonStates.pressedAssetId)) {
          bodyProps.push(`texture_pressed = ExtResource("${extResIdByAssetId.get(buttonStates.pressedAssetId)}")`);
        }
        if (buttonStates?.hoverAssetId && extResIdByAssetId.has(buttonStates.hoverAssetId)) {
          bodyProps.push(`texture_hover = ExtResource("${extResIdByAssetId.get(buttonStates.hoverAssetId)}")`);
        }
        if (buttonStates?.disabledAssetId && extResIdByAssetId.has(buttonStates.disabledAssetId)) {
          bodyProps.push(`texture_disabled = ExtResource("${extResIdByAssetId.get(buttonStates.disabledAssetId)}")`);
        }
      } else {
        gdType = "Button";
        if (node.text) bodyProps.push(`text = "${escapeGdString(node.text)}"`);
        if (extId) {
          const styleNormalId = nextSubId(`StyleBoxTexture_${sha256Hex(node.id).slice(0, 8)}`);
          subLines.push(buildStyleBoxBlock(styleNormalId, extId, asset?.slice));
          bodyProps.push(`theme_override_styles/normal = SubResource("${styleNormalId}")`);
          if (buttonStates?.hoverAssetId && extResIdByAssetId.has(buttonStates.hoverAssetId)) {
            const hoverId = nextSubId(`StyleBoxTexture_${sha256Hex(`${node.id}:hover`).slice(0, 8)}`);
            const hoverAsset = assetById.get(buttonStates.hoverAssetId);
            subLines.push(buildStyleBoxBlock(hoverId, extResIdByAssetId.get(buttonStates.hoverAssetId)!, hoverAsset?.slice ?? asset?.slice));
            bodyProps.push(`theme_override_styles/hover = SubResource("${hoverId}")`);
          }
          if (buttonStates?.pressedAssetId && extResIdByAssetId.has(buttonStates.pressedAssetId)) {
            const pressedId = nextSubId(`StyleBoxTexture_${sha256Hex(`${node.id}:pressed`).slice(0, 8)}`);
            const pressedAsset = assetById.get(buttonStates.pressedAssetId);
            subLines.push(buildStyleBoxBlock(pressedId, extResIdByAssetId.get(buttonStates.pressedAssetId)!, pressedAsset?.slice ?? asset?.slice));
            bodyProps.push(`theme_override_styles/pressed = SubResource("${pressedId}")`);
          }
          if (buttonStates?.disabledAssetId && extResIdByAssetId.has(buttonStates.disabledAssetId)) {
            const disabledId = nextSubId(`StyleBoxTexture_${sha256Hex(`${node.id}:disabled`).slice(0, 8)}`);
            const disabledAsset = assetById.get(buttonStates.disabledAssetId);
            subLines.push(buildStyleBoxBlock(disabledId, extResIdByAssetId.get(buttonStates.disabledAssetId)!, disabledAsset?.slice ?? asset?.slice));
            bodyProps.push(`theme_override_styles/disabled = SubResource("${disabledId}")`);
          }
        }
        const style = node.textStyle;
        bodyProps.push(...fontProp);
        if (style?.fontSize) bodyProps.push(`theme_override_font_sizes/font_size = ${Math.round(style.fontSize)}`);
        if (style?.color) bodyProps.push(`theme_override_colors/font_color = ${hexToGdColor(style.color)}`);
      }
    }

    const lines: string[] = [];
    const header = isRoot
      ? `[node name="${escapeGdString(emittedName)}" type="${gdType}"]`
      : `[node name="${escapeGdString(emittedName)}" type="${gdType}" parent="${escapeGdString(parentGdPath!)}"]`;
    lines.push(header);
    if (isRoot) {
      lines.push("layout_mode = 3");
      lines.push("anchors_preset = 0");
      lines.push(`offset_right = ${formatNum(node.frame.width)}`);
      lines.push(`offset_bottom = ${formatNum(node.frame.height)}`);
    } else {
      lines.push("layout_mode = 0");
      lines.push(`offset_left = ${formatNum(offL)}`);
      lines.push(`offset_top = ${formatNum(offT)}`);
      lines.push(`offset_right = ${formatNum(offR)}`);
      lines.push(`offset_bottom = ${formatNum(offB)}`);
      if (node.kind === "container") lines.push("mouse_filter = 2");
    }
    if (!node.visible) lines.push("visible = false");
    if (node.opacity < 1) lines.push(`modulate = Color(1, 1, 1, ${formatNum(Math.max(0, Math.min(1, node.opacity)))})`);
    lines.push(...bodyProps);

    // Re-attach preserved user script & non-cus metadata properties on this managed node
    const preserved = existingManagedProps.get(node.id);
    if (preserved) {
      for (const p of preserved) lines.push(`${p.key} = ${p.raw}`);
    }
    lines.push(`metadata/cus_id = "${escapeGdString(node.id)}"`);
    lines.push("metadata/cus_managed = true");
    nodeBlocks.push(lines.join("\n"));

    // For TextureButton with text label, emit an inner managed Label child so button text renders visually
    const childSiblingNames = new Set<string>();
    if (gdType === "TextureButton" && node.text) {
      let lblName = "__cus_label";
      while (childSiblingNames.has(lblName)) lblName += "_";
      childSiblingNames.add(lblName);
      const lblLines = [
        `[node name="${lblName}" type="Label" parent="${escapeGdString(gdPath)}"]`,
        "layout_mode = 1",
        "anchors_preset = 15",
        "anchor_right = 1.0",
        "anchor_bottom = 1.0",
        "grow_horizontal = 2",
        "grow_vertical = 2",
        `text = "${escapeGdString(node.text)}"`,
        "horizontal_alignment = 1",
        "vertical_alignment = 1",
        ...fontProp,
        ...(node.textStyle?.fontSize ? [`theme_override_font_sizes/font_size = ${Math.round(node.textStyle.fontSize)}`] : []),
        ...(node.textStyle?.color ? [`theme_override_colors/font_color = ${hexToGdColor(node.textStyle.color)}`] : []),
        `metadata/cus_id = "${escapeGdString(`${node.id}:label`)}"`,
        "metadata/cus_managed = true",
      ];
      nodeBlocks.push(lblLines.join("\n"));
    }

    for (const child of node.children) {
      emitNodeTree(child, node, gdPath, childSiblingNames);
    }
  };

  emitNodeTree(uiir.root, null, null, new Set<string>());

  // Keep user-added nodes whose parent path exists (or fall back to root `.` if parent disappeared)
  const keptUserPaths = new Set<string>();
  for (const item of preservedUserNodes) {
    const sec = item.section;
    const origParent = item.origParent;
    if (origParent === undefined) continue;
    const targetParent = managedPaths.has(origParent) || keptUserPaths.has(origParent) ? origParent : ".";
    keptUserPaths.add(item.origNodePath);
    const updatedHeader = sec.rawBlock.split("\n")[0]!.replace(/parent="[^"]*"/, `parent="${escapeGdString(targetParent)}"`);
    const body = sec.rawBlock.split("\n").slice(1);
    nodeBlocks.push([updatedHeader, ...body].join("\n"));
  }

  const loadSteps = 1 + extLines.length + subLines.length;
  const parts: string[] = [`[gd_scene load_steps=${loadSteps} format=3 uid="uid://${uidHex}"]`];
  if (extLines.length > 0) parts.push(extLines.join("\n\n"));
  if (subLines.length > 0) parts.push(subLines.join("\n\n"));
  parts.push(nodeBlocks.join("\n\n"));
  for (const conn of preservedConnections) parts.push(conn.rawBlock);

  return {
    tscn: `${parts.join("\n\n")}\n`,
    sceneRelPath,
    warnings,
  };
}

export function parseGodotSceneToUiir(
  tscn: string,
  assetInfo: Map<string, GodotAssetInfo> = new Map(),
  preferredName?: string,
): GodotParseResult {
  const warnings: string[] = [];
  const sections = parseTscn(tscn);
  const extPaths = new Map<string, { type: string; path: string }>();
  const subStyles = new Map<string, { extId?: string; slice?: UiSlice }>();
  const nodeSections: TscnSection[] = [];

  for (const sec of sections) {
    if (sec.kind === "ext_resource" && sec.attrs.id) {
      extPaths.set(sec.attrs.id, { type: sec.attrs.type || "Texture2D", path: sec.attrs.path || "" });
    } else if (sec.kind === "sub_resource" && sec.attrs.id && sec.attrs.type === "StyleBoxTexture") {
      const texExt = extractExtResourceId(propValue(sec, "texture"));
      const l = Number(propValue(sec, "texture_margin_left") ?? 0);
      const t = Number(propValue(sec, "texture_margin_top") ?? 0);
      const r = Number(propValue(sec, "texture_margin_right") ?? 0);
      const b = Number(propValue(sec, "texture_margin_bottom") ?? 0);
      const slice = l > 0 || t > 0 || r > 0 || b > 0 ? { top: t, right: r, bottom: b, left: l } : undefined;
      subStyles.set(sec.attrs.id, { extId: texExt, slice });
    } else if (sec.kind === "node") {
      nodeSections.push(sec);
    }
  }

  const assetsById = new Map<string, UiAsset>();
  const referencedPaths = new Map<string, string>();
  const assetIdForExt = (extId: string | undefined, slice?: UiSlice): string | undefined => {
    if (!extId) return undefined;
    const ext = extPaths.get(extId);
    if (!ext || !ext.path) return undefined;
    const normPath = ext.path.replace(/^res:\/\//, "").replace(/^.*\/(assets\/)/, "$1");
    const info = assetInfo.get(ext.path) ?? assetInfo.get(normPath);
    const relativePath = info?.relativePath ?? (normPath.startsWith("assets/") ? normPath : `assets/${safeEngineName(ext.path.split("/").pop() || extId, "tex.png")}`);
    const assetId = `asset_${sha256Hex(`${relativePath}:${slice ? `${slice.top},${slice.right},${slice.bottom},${slice.left}` : ""}`).slice(0, 10)}`;
    if (!assetsById.has(assetId)) {
      const fileName = relativePath.split("/").pop() || `${assetId}.png`;
      assetsById.set(assetId, {
        id: assetId,
        fileName,
        relativePath,
        mimeType: info?.mimeType ?? (ext.type === "FontFile" ? "text/plain" : "image/png"),
        source: "manual",
        ...(ext.type === "FontFile" ? { kind: "bitmap-font" as const } : {}),
        ...(info?.width !== undefined ? { width: info.width } : {}),
        ...(info?.height !== undefined ? { height: info.height } : {}),
        ...(slice ? { slice } : {}),
      });
      referencedPaths.set(assetId, ext.path);
    }
    return assetId;
  };

  type BuildEntry = {
    node: UiNode;
    parentPath: string | undefined;
    gdPath: string;
    isSyntheticLabel: boolean;
  };

  const entries: BuildEntry[] = [];
  const entryByGdPath = new Map<string, BuildEntry>();

  for (let i = 0; i < nodeSections.length; i += 1) {
    const sec = nodeSections[i]!;
    const name = sec.attrs.name || `Node${i}`;
    const parentAttr = sec.attrs.parent;
    const gdPath = parentAttr === undefined ? "." : parentAttr === "." ? name : `${parentAttr}/${name}`;
    const gdType = sec.attrs.type || "Control";
    const cusId = parseGdStringLiteral(propValue(sec, "metadata/cus_id"));

    // Skip synthetic TextureButton inner label node if we re-attach its text to parent TextureButton
    const isSyntheticLabel = gdType === "Label" && Boolean(cusId?.endsWith(":label") && name === "__cus_label");

    const parentEntry = parentAttr !== undefined ? entryByGdPath.get(parentAttr) : undefined;
    const parentFrame = parentEntry?.node.frame ?? { x: 0, y: 0, width: 1280, height: 720 };

    const anchorL = Number(propValue(sec, "anchor_left") ?? 0);
    const anchorT = Number(propValue(sec, "anchor_top") ?? 0);
    const anchorR = Number(propValue(sec, "anchor_right") ?? 0);
    const anchorB = Number(propValue(sec, "anchor_bottom") ?? 0);
    const offL = Number(propValue(sec, "offset_left") ?? 0);
    const offT = Number(propValue(sec, "offset_top") ?? 0);
    // Godot 在拉伸锚点（anchor_right > anchor_left 等）下会省略默认的 offset_right = 0.0 / offset_bottom = 0.0
    const defaultOffR = parentAttr === undefined ? (anchorR > anchorL ? 0 : 1280) : anchorR > anchorL ? 0 : offL + 100;
    const defaultOffB = parentAttr === undefined ? (anchorB > anchorT ? 0 : 720) : anchorB > anchorT ? 0 : offT + 100;
    const offR = Number(propValue(sec, "offset_right") ?? defaultOffR);
    const offB = Number(propValue(sec, "offset_bottom") ?? defaultOffB);
    const localL = parentAttr === undefined ? 0 : anchorL * parentFrame.width + offL;
    const localT = parentAttr === undefined ? 0 : anchorT * parentFrame.height + offT;
    const localR = parentAttr === undefined ? offR : anchorR * parentFrame.width + offR;
    const localB = parentAttr === undefined ? offB : anchorB * parentFrame.height + offB;
    const frameX = parentAttr === undefined ? 0 : parentFrame.x + localL;
    const frameY = parentAttr === undefined ? 0 : parentFrame.y + localT;
    const rawRootW = anchorR > anchorL ? anchorR * 1280 + offR - (anchorL * 1280 + offL) : offR - offL;
    const rawRootH = anchorB > anchorT ? anchorB * 720 + offB - (anchorT * 720 + offT) : offB - offT;
    const frameW = parentAttr === undefined ? (rawRootW > 0 ? rawRootW : 1280) : Math.max(0, localR - localL);
    const frameH = parentAttr === undefined ? (rawRootH > 0 ? rawRootH : 720) : Math.max(0, localB - localT);

    const visible = propValue(sec, "visible") !== "false";
    const modulate = gdColorToHex(propValue(sec, "modulate"));
    const id = cusId || `node_${sha256Hex(gdPath).slice(0, 10)}`;

    let kind: NodeKind = "container";
    let assetId: string | undefined;
    let text: string | undefined;
    let textStyle: UiTextStyle | undefined;
    let buttonStates: UiButtonStates | undefined;

    if (gdType === "TextureRect" || gdType === "NinePatchRect") {
      kind = "image";
      const texExt = extractExtResourceId(propValue(sec, "texture"));
      const slice: UiSlice | undefined =
        gdType === "NinePatchRect"
          ? {
              left: Number(propValue(sec, "patch_margin_left") ?? 0),
              top: Number(propValue(sec, "patch_margin_top") ?? 0),
              right: Number(propValue(sec, "patch_margin_right") ?? 0),
              bottom: Number(propValue(sec, "patch_margin_bottom") ?? 0),
            }
          : undefined;
      assetId = assetIdForExt(texExt, slice);
    } else if (gdType === "Label" || gdType === "RichTextLabel") {
      kind = "text";
      text = parseGdStringLiteral(propValue(sec, "text")) ?? "";
      const fontSize = Number(propValue(sec, "theme_override_font_sizes/font_size") ?? 24);
      const fontColor = gdColorToHex(propValue(sec, "theme_override_colors/font_color")).hex;
      const hVal = Number(propValue(sec, "horizontal_alignment") ?? 0);
      const vVal = Number(propValue(sec, "vertical_alignment") ?? 1);
      const hAlign = (["left", "center", "right"] as const)[hVal] ?? "left";
      const vAlign = (["top", "center", "bottom"] as const)[vVal] ?? "center";
      const outlineSize = Number(propValue(sec, "theme_override_constants/outline_size") ?? 0);
      const outlineColor = gdColorToHex(propValue(sec, "theme_override_colors/font_outline_color")).hex;
      const shadowColor = propValue(sec, "theme_override_colors/font_shadow_color");
      const fontExt = extractExtResourceId(propValue(sec, "theme_override_fonts/font"));
      const fontAssetId = assetIdForExt(fontExt);
      textStyle = {
        fontSize,
        color: fontColor,
        horizontalAlign: hAlign,
        verticalAlign: vAlign,
        ...(fontAssetId ? { fontAssetId } : {}),
        ...(outlineSize > 0 ? { outline: { color: outlineColor, width: Math.max(1, outlineSize / 2) } } : {}),
        ...(shadowColor
          ? {
              shadow: {
                color: gdColorToHex(shadowColor).hex,
                offsetX: Number(propValue(sec, "theme_override_constants/shadow_offset_x") ?? 0),
                offsetY: Number(propValue(sec, "theme_override_constants/shadow_offset_y") ?? 2),
                blur: 0,
              },
            }
          : {}),
      };
    } else if (gdType === "Button" || gdType === "TextureButton") {
      kind = "button";
      text = parseGdStringLiteral(propValue(sec, "text"));
      const normStyleId = extractSubResourceId(propValue(sec, "theme_override_styles/normal"));
      const normStyle = normStyleId ? subStyles.get(normStyleId) : undefined;
      const normTexExt = extractExtResourceId(propValue(sec, "texture_normal")) ?? normStyle?.extId;
      assetId = assetIdForExt(normTexExt, normStyle?.slice);

      const pExt = extractExtResourceId(propValue(sec, "texture_pressed")) ?? subStyles.get(extractSubResourceId(propValue(sec, "theme_override_styles/pressed")) || "")?.extId;
      const hExt = extractExtResourceId(propValue(sec, "texture_hover")) ?? subStyles.get(extractSubResourceId(propValue(sec, "theme_override_styles/hover")) || "")?.extId;
      const dExt = extractExtResourceId(propValue(sec, "texture_disabled")) ?? subStyles.get(extractSubResourceId(propValue(sec, "theme_override_styles/disabled")) || "")?.extId;
      const pressedAssetId = assetIdForExt(pExt);
      const hoverAssetId = assetIdForExt(hExt);
      const disabledAssetId = assetIdForExt(dExt);
      if (pressedAssetId || hoverAssetId || disabledAssetId) {
        buttonStates = {
          ...(pressedAssetId ? { pressedAssetId } : {}),
          ...(hoverAssetId ? { hoverAssetId } : {}),
          ...(disabledAssetId ? { disabledAssetId } : {}),
        };
      }
      const btnFontSize = propValue(sec, "theme_override_font_sizes/font_size");
      const btnFontColor = propValue(sec, "theme_override_colors/font_color");
      const fontAssetId = assetIdForExt(extractExtResourceId(propValue(sec, "theme_override_fonts/font")));
      if (text !== undefined || btnFontSize || btnFontColor || fontAssetId) {
        textStyle = {
          fontSize: Number(btnFontSize ?? 24),
          color: btnFontColor ? gdColorToHex(btnFontColor).hex : "#ffffff",
          ...(fontAssetId ? { fontAssetId } : {}),
          horizontalAlign: "center",
          verticalAlign: "center",
        };
      }
    }

    const uiNode: UiNode = {
      id,
      name,
      kind,
      frame: { x: frameX, y: frameY, width: frameW, height: frameH },
      visible,
      opacity: modulate.alpha,
      source: "manual",
      ...(assetId ? { assetId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(textStyle ? { textStyle } : {}),
      ...(buttonStates ? { buttonStates } : {}),
      children: [],
    };

    const entry: BuildEntry = { node: uiNode, parentPath: parentAttr, gdPath, isSyntheticLabel };
    entries.push(entry);
    if (!isSyntheticLabel) {
      entryByGdPath.set(gdPath, entry);
      if (parentEntry && !parentEntry.isSyntheticLabel) {
        parentEntry.node.children.push(uiNode);
      }
    } else if (parentEntry && parentEntry.node.kind === "button") {
      parentEntry.node.text = uiNode.text;
      parentEntry.node.textStyle = uiNode.textStyle;
    }
  }

  const root = entries[0]?.node ?? {
    id: "root",
    name: "Canvas",
    kind: "container",
    frame: { x: 0, y: 0, width: 1280, height: 720 },
    visible: true,
    opacity: 1,
    source: "manual",
    children: [],
  };
  if (entries.length === 0) warnings.push(".tscn 场景中未找到 UI 节点");

  const resolvedName =
    root.name && root.name !== "Canvas" && root.name !== "Control" && root.name !== "Node"
      ? root.name
      : (preferredName || root.name);
  const uiir = normalizeImportedUiir({
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: resolvedName,
    canvas: { width: root.frame.width || 1280, height: root.frame.height || 720, backgroundColor: "#1f2937" },
    assets: [...assetsById.values()],
    root,
  });
  return {
    uiir,
    referencedPaths,
    warnings,
  };
}
