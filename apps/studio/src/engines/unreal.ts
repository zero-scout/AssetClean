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
import { safeUnrealIdentifier, unrealProjectName } from "./hash";
import { normalizeImportedUiir } from "./normalize";

export { safeUnrealIdentifier } from "./hash";

export const UNREAL_UMG_FORMAT = "assetclean/unreal-umg" as const;
export const UNREAL_UMG_VERSION = 1 as const;

export interface UnrealNormalizedMargin {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface UnrealLinearColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface UnrealTextureSpec {
  id: string;
  assetName: string;
  fileName: string;
  relativePath: string;
  packagePath: string;
  mimeType: string;
  kind: "image" | "bitmap-font";
  width?: number;
  height?: number;
  contentHash?: string;
  slice?: UiSlice;
  normalizedMargin?: UnrealNormalizedMargin;
  textureGroup: "TEXTUREGROUP_UI";
  mipGenSettings: "TMGS_NoMipmaps";
  compressionSettings: "TC_UserInterface2D";
  srgb: true;
  texturePath?: string;
  fontSize?: number;
  lineHeight?: number;
}

export interface UnrealBrushSpec {
  assetId: string;
  textureObjectPath: string;
  drawAs: "Image" | "Box";
  imageSize: { x: number; y: number };
  margin?: UnrealNormalizedMargin;
  slice?: UiSlice;
  tintHex: string;
  tintLinear: UnrealLinearColor;
}

export interface UnrealButtonStyleSpec {
  normal?: UnrealBrushSpec;
  hovered?: UnrealBrushSpec;
  pressed?: UnrealBrushSpec;
  disabled?: UnrealBrushSpec;
}

export interface UnrealTextSpec {
  text: string;
  fontSize: number;
  colorHex: string;
  colorLinear: UnrealLinearColor;
  justification: "Left" | "Center" | "Right";
  verticalAlign: "Top" | "Center" | "Bottom";
  typeface: "Regular" | "Bold" | "Italic" | "BoldItalic";
  fontFamily?: string;
  lineHeight?: number;
  outline?: { size: number; colorHex: string; colorLinear: UnrealLinearColor };
  shadow?: { offsetX: number; offsetY: number; blur: number; colorHex: string; colorLinear: UnrealLinearColor };
  fontAssetId?: string;
}

export interface UnrealCanvasSlotSpec {
  anchors: { minX: number; minY: number; maxX: number; maxY: number };
  alignment: { x: number; y: number };
  left: number;
  top: number;
  width: number;
  height: number;
  zOrder: number;
}

export type UnrealWidgetClass = "CanvasPanel" | "Image" | "TextBlock" | "Button";

export interface UnrealWidgetSpec {
  id: string;
  name: string;
  widgetName: string;
  widgetClass: UnrealWidgetClass;
  kind: NodeKind;
  frame: { x: number; y: number; width: number; height: number };
  slot: UnrealCanvasSlotSpec;
  visible: boolean;
  visibility: "Visible" | "SelfHitTestInvisible" | "Collapsed";
  renderOpacity: number;
  assetId?: string;
  brush?: UnrealBrushSpec;
  buttonStyle?: UnrealButtonStyleSpec;
  textSpec?: UnrealTextSpec;
  children: UnrealWidgetSpec[];
}

export interface UnrealUmgSpec {
  format: typeof UNREAL_UMG_FORMAT;
  version: typeof UNREAL_UMG_VERSION;
  engineMinVersion: string;
  projectName: string;
  safeProjectName: string;
  widgetName: string;
  contentRoot: string;
  widgetObjectPath: string;
  canvas: { width: number; height: number; backgroundColor: string };
  assets: UnrealTextureSpec[];
  root: UnrealWidgetSpec;
  warnings: string[];
}

export interface UnrealSerializeResult {
  safeProjectName: string;
  widgetName: string;
  contentRoot: string;
  spec: UnrealUmgSpec;
  specJson: string;
  t3d: string;
  readmeText: string;
  warnings: string[];
}

export interface UnrealAssetLookup {
  relativePath: string;
  fileName: string;
  width?: number;
  height?: number;
  slice?: UiSlice;
  kind?: "image" | "bitmap-font";
  contentHash?: string;
  texturePath?: string;
  fontSize?: number;
  lineHeight?: number;
}

export interface UnrealParseResult {
  uiir: UiProject;
  warnings: string[];
}

const round4 = (n: number): number => Math.round(n * 10000) / 10000;
const round6 = (n: number): number => Math.round(n * 1000000) / 1000000;

/** sRGB channel [0, 1] -> UE FLinearColor linear channel [0, 1]. */
export function srgbChannelToLinear(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.04045 ? clamped / 12.92 : Math.pow((clamped + 0.055) / 1.055, 2.4);
}

/** UE FLinearColor linear channel [0, 1] -> sRGB channel [0, 1]. */
export function linearChannelToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

/** Parse #RRGGBB or #RRGGBBAA into UE FLinearColor. */
export function hexToUnrealLinearColor(hex?: string): UnrealLinearColor {
  const clean = (hex || "#ffffff").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(clean)) {
    return { r: 1, g: 1, b: 1, a: 1 };
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
  return {
    r: round6(srgbChannelToLinear(r)),
    g: round6(srgbChannelToLinear(g)),
    b: round6(srgbChannelToLinear(b)),
    a: round6(a),
  };
}

/** Convert UE FLinearColor back into #RRGGBB or #RRGGBBAA. */
export function unrealLinearColorToHex(color: Partial<UnrealLinearColor>): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  const r = toByte(linearChannelToSrgb(color.r ?? 1));
  const g = toByte(linearChannelToSrgb(color.g ?? 1));
  const b = toByte(linearChannelToSrgb(color.b ?? 1));
  const aVal = color.a ?? 1;
  if (aVal >= 0.996) return `#${r}${g}${b}`;
  return `#${r}${g}${b}${toByte(aVal)}`;
}

/** Normalize pixel 9-slice insets into UE Slate FMargin (0..1 proportions of texture size). */
export function toUnrealBoxMargin(slice: UiSlice, width: number, height: number): UnrealNormalizedMargin {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  let left = Math.max(0, Math.min(0.49, slice.left / w));
  let right = Math.max(0, Math.min(0.49, slice.right / w));
  let top = Math.max(0, Math.min(0.49, slice.top / h));
  let bottom = Math.max(0, Math.min(0.49, slice.bottom / h));
  if (left + right >= 0.99) {
    const scale = 0.98 / (left + right);
    left *= scale;
    right *= scale;
  }
  if (top + bottom >= 0.99) {
    const scale = 0.98 / (top + bottom);
    top *= scale;
    bottom *= scale;
  }
  return {
    left: round6(left),
    top: round6(top),
    right: round6(right),
    bottom: round6(bottom),
  };
}

/** Convert UE Slate FMargin (0..1 proportions) back to pixel UiSlice. */
export function fromUnrealBoxMargin(margin: Partial<UnrealNormalizedMargin>, width: number, height: number): UiSlice | undefined {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  let left = Math.max(0, Math.round((margin.left ?? 0) * w));
  let top = Math.max(0, Math.round((margin.top ?? 0) * h));
  let right = Math.max(0, Math.round((margin.right ?? 0) * w));
  let bottom = Math.max(0, Math.round((margin.bottom ?? 0) * h));
  if (left === 0 && top === 0 && right === 0 && bottom === 0) return undefined;
  if (left + right >= w) {
    const maxSide = Math.max(0, Math.floor((w - 1) / 2));
    left = Math.min(left, maxSide);
    right = Math.min(right, maxSide);
  }
  if (top + bottom >= h) {
    const maxSide = Math.max(0, Math.floor((h - 1) / 2));
    top = Math.min(top, maxSide);
    bottom = Math.min(bottom, maxSide);
  }
  if (left === 0 && top === 0 && right === 0 && bottom === 0) return undefined;
  return { top, right, bottom, left };
}

function uniqueUnrealName(base: string, used: Set<string>): string {
  let candidate = base.slice(0, 56);
  let idx = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base.slice(0, 50)}_${idx}`;
    idx += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function widgetClassForKind(kind: NodeKind): UnrealWidgetClass {
  if (kind === "image") return "Image";
  if (kind === "text") return "TextBlock";
  if (kind === "button") return "Button";
  return "CanvasPanel";
}

function widgetPrefixForKind(kind: NodeKind): string {
  if (kind === "image") return "Img";
  if (kind === "text") return "Txt";
  if (kind === "button") return "Btn";
  return "Panel";
}

function justificationFromAlign(align?: UiTextStyle["horizontalAlign"]): "Left" | "Center" | "Right" {
  if (align === "center") return "Center";
  if (align === "right") return "Right";
  return "Left";
}

function alignFromJustification(j?: string): "left" | "center" | "right" {
  const lower = (j || "").toLowerCase();
  if (lower.includes("center")) return "center";
  if (lower.includes("right")) return "right";
  return "left";
}

function verticalAlignToUe(align?: UiTextStyle["verticalAlign"]): "Top" | "Center" | "Bottom" {
  if (align === "bottom") return "Bottom";
  if (align === "top") return "Top";
  return "Center";
}

function verticalAlignFromUe(align?: string): "top" | "center" | "bottom" {
  const lower = (align || "").toLowerCase();
  if (lower.includes("bottom")) return "bottom";
  if (lower.includes("top")) return "top";
  return "center";
}

function typefaceFromStyle(style?: UiTextStyle): "Regular" | "Bold" | "Italic" | "BoldItalic" {
  if (style?.bold && style?.italic) return "BoldItalic";
  if (style?.bold) return "Bold";
  if (style?.italic) return "Italic";
  return "Regular";
}

function buildBrushSpec(asset: UnrealTextureSpec | undefined): UnrealBrushSpec | undefined {
  if (!asset || asset.kind !== "image") return undefined;
  const w = asset.width ?? 64;
  const h = asset.height ?? 64;
  const isSliced = Boolean(asset.slice && asset.normalizedMargin);
  return {
    assetId: asset.id,
    textureObjectPath: `${asset.packagePath}.${asset.assetName}`,
    drawAs: isSliced ? "Box" : "Image",
    imageSize: { x: w, y: h },
    ...(isSliced && asset.normalizedMargin ? { margin: asset.normalizedMargin, slice: asset.slice } : {}),
    tintHex: "#ffffff",
    tintLinear: { r: 1, g: 1, b: 1, a: 1 },
  };
}

function escapeT3dString(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "")
    .replace(/\n/g, "\\n");
}

function formatT3dBrush(brush: UnrealBrushSpec): string {
  const parts: string[] = [
    `ImageSize=(X=${brush.imageSize.x.toFixed(6)},Y=${brush.imageSize.y.toFixed(6)})`,
    `DrawAs=${brush.drawAs}`,
    `ResourceObject=Texture2D'${brush.textureObjectPath}'`,
  ];
  if (brush.drawAs === "Box" && brush.margin) {
    parts.push(
      `Margin=(Left=${brush.margin.left.toFixed(6)},Top=${brush.margin.top.toFixed(6)},Right=${brush.margin.right.toFixed(6)},Bottom=${brush.margin.bottom.toFixed(6)})`,
    );
  }
  return `(${parts.join(",")})`;
}

/**
 * Generates UE UMG Designer clipboard T3D representation for the widget hierarchy.
 */
export function serializeUnrealT3d(spec: UnrealUmgSpec): string {
  const lines: string[] = [];
  let slotCounter = 0;

  const emitWidget = (widget: UnrealWidgetSpec, parentCanvasName: string | null, indent: string): void => {
    const classPath = `/Script/UMG.${widget.widgetClass}`;
    lines.push(`${indent}Begin Object Class=${classPath} Name="${widget.widgetName}"`);
    lines.push(`${indent}   DisplayLabel="${escapeT3dString(widget.name)}"`);
    if (widget.renderOpacity < 0.999) {
      lines.push(`${indent}   RenderOpacity=${widget.renderOpacity.toFixed(6)}`);
    }
    if (!widget.visible) {
      lines.push(`${indent}   Visibility=Collapsed`);
    }

    const emitButtonLabel = (labelIndent: string, slotParent: { kind: "button" | "canvas"; name: string }): void => {
      const ts = widget.textSpec!;
      const c = ts.colorLinear;
      const lblName = `${widget.widgetName}_Label`;
      lines.push(`${labelIndent}Begin Object Class=/Script/UMG.TextBlock Name="${lblName}"`);
      lines.push(`${labelIndent}   Text=INVTEXT("${escapeT3dString(ts.text)}")`);
      lines.push(
        `${labelIndent}   ColorAndOpacity=(SpecifiedColor=(R=${c.r.toFixed(6)},G=${c.g.toFixed(6)},B=${c.b.toFixed(6)},A=${c.a.toFixed(6)}))`,
      );
      lines.push(`${labelIndent}   Font=(Size=${Math.max(1, Math.round(ts.fontSize))},TypefaceFontName="${ts.typeface}")`);
      lines.push(`${labelIndent}   Justification=${ts.justification}`);
      slotCounter += 1;
      if (slotParent.kind === "button") {
        const bSlot = `ButtonSlot_${slotCounter}`;
        lines.push(`${labelIndent}   Begin Object Class=/Script/UMG.ButtonSlot Name="${bSlot}"`);
        lines.push(`${labelIndent}      HorizontalAlignment=HAlign_Fill`);
        lines.push(`${labelIndent}      VerticalAlignment=VAlign_Fill`);
        lines.push(`${labelIndent}      Parent=Button'"${slotParent.name}"'`);
        lines.push(`${labelIndent}      Content=TextBlock'"${lblName}"'`);
        lines.push(`${labelIndent}   End Object`);
        lines.push(`${labelIndent}   Slot=ButtonSlot'"${bSlot}"'`);
      } else {
        const cSlot = `CanvasPanelSlot_${slotCounter}`;
        lines.push(`${labelIndent}   Begin Object Class=/Script/UMG.CanvasPanelSlot Name="${cSlot}"`);
        lines.push(
          `${labelIndent}      LayoutData=(Offsets=(Left=0.000000,Top=0.000000,Right=0.000000,Bottom=0.000000),Anchors=(Minimum=(X=0.000000,Y=0.000000),Maximum=(X=1.000000,Y=1.000000)),Alignment=(X=0.000000,Y=0.000000))`,
        );
        lines.push(`${labelIndent}      ZOrder=0`);
        lines.push(`${labelIndent}      Parent=CanvasPanel'"${slotParent.name}"'`);
        lines.push(`${labelIndent}      Content=TextBlock'"${lblName}"'`);
        lines.push(`${labelIndent}   End Object`);
        lines.push(`${labelIndent}   Slot=CanvasPanelSlot'"${cSlot}"'`);
      }
      lines.push(`${labelIndent}End Object`);
    };

    if (widget.widgetClass === "Image" && widget.brush) {
      lines.push(`${indent}   Brush=${formatT3dBrush(widget.brush)}`);
    } else if (widget.widgetClass === "TextBlock" && widget.textSpec) {
      const ts = widget.textSpec;
      const c = ts.colorLinear;
      lines.push(`${indent}   Text=INVTEXT("${escapeT3dString(ts.text)}")`);
      lines.push(
        `${indent}   ColorAndOpacity=(SpecifiedColor=(R=${c.r.toFixed(6)},G=${c.g.toFixed(6)},B=${c.b.toFixed(6)},A=${c.a.toFixed(6)}))`,
      );
      const fontParts = [`Size=${Math.max(1, Math.round(ts.fontSize))}`, `TypefaceFontName="${ts.typeface}"`];
      if (ts.outline) {
        const oc = ts.outline.colorLinear;
        fontParts.push(
          `OutlineSettings=(OutlineSize=${Math.max(1, Math.round(ts.outline.size))},OutlineColor=(R=${oc.r.toFixed(6)},G=${oc.g.toFixed(6)},B=${oc.b.toFixed(6)},A=${oc.a.toFixed(6)}))`,
        );
      }
      lines.push(`${indent}   Font=(${fontParts.join(",")})`);
      lines.push(`${indent}   Justification=${ts.justification}`);
      if (ts.shadow) {
        const sc = ts.shadow.colorLinear;
        lines.push(`${indent}   ShadowOffset=(X=${ts.shadow.offsetX.toFixed(6)},Y=${ts.shadow.offsetY.toFixed(6)})`);
        lines.push(
          `${indent}   ShadowColorAndOpacity=(R=${sc.r.toFixed(6)},G=${sc.g.toFixed(6)},B=${sc.b.toFixed(6)},A=${sc.a.toFixed(6)})`,
        );
      }
    } else if (widget.widgetClass === "Button") {
      if (widget.buttonStyle) {
        const styleParts: string[] = [];
        if (widget.buttonStyle.normal) styleParts.push(`Normal=${formatT3dBrush(widget.buttonStyle.normal)}`);
        if (widget.buttonStyle.hovered) styleParts.push(`Hovered=${formatT3dBrush(widget.buttonStyle.hovered)}`);
        if (widget.buttonStyle.pressed) styleParts.push(`Pressed=${formatT3dBrush(widget.buttonStyle.pressed)}`);
        if (widget.buttonStyle.disabled) styleParts.push(`Disabled=${formatT3dBrush(widget.buttonStyle.disabled)}`);
        if (styleParts.length > 0) {
          lines.push(`${indent}   WidgetStyle=(${styleParts.join(",")})`);
        }
      }
    }

    if (parentCanvasName) {
      slotCounter += 1;
      const slotName = `CanvasPanelSlot_${slotCounter}`;
      lines.push(`${indent}   Begin Object Class=/Script/UMG.CanvasPanelSlot Name="${slotName}"`);
      lines.push(
        `${indent}      LayoutData=(Offsets=(Left=${widget.slot.left.toFixed(6)},Top=${widget.slot.top.toFixed(6)},Right=${widget.slot.width.toFixed(6)},Bottom=${widget.slot.height.toFixed(6)}),Anchors=(Minimum=(X=0.000000,Y=0.000000),Maximum=(X=0.000000,Y=0.000000)),Alignment=(X=0.000000,Y=0.000000))`,
      );
      lines.push(`${indent}      ZOrder=${widget.slot.zOrder}`);
      lines.push(`${indent}      Parent=CanvasPanel'"${parentCanvasName}"'`);
      lines.push(`${indent}      Content=${widget.widgetClass}'"${widget.widgetName}"'`);
      lines.push(`${indent}   End Object`);
      lines.push(`${indent}   Slot=CanvasPanelSlot'"${slotName}"'`);
    }

    // UE UButton 继承 UContentWidget 仅允许单一子控件（ButtonSlot）；
    // 有子节点时与 C++ 插件一致包一层内部 CanvasPanel（`${widgetName}_Content`），避免多子挂非法 CanvasPanelSlot（AUDIT-P1-16）。
    if (widget.widgetClass === "Button") {
      if (widget.children.length > 0) {
        const contentName = `${widget.widgetName}_Content`;
        slotCounter += 1;
        const bSlot = `ButtonSlot_${slotCounter}`;
        lines.push(`${indent}   Begin Object Class=/Script/UMG.CanvasPanel Name="${contentName}"`);
        lines.push(`${indent}      Begin Object Class=/Script/UMG.ButtonSlot Name="${bSlot}"`);
        lines.push(`${indent}         HorizontalAlignment=HAlign_Fill`);
        lines.push(`${indent}         VerticalAlignment=VAlign_Fill`);
        lines.push(`${indent}         Parent=Button'"${widget.widgetName}"'`);
        lines.push(`${indent}         Content=CanvasPanel'"${contentName}"'`);
        lines.push(`${indent}      End Object`);
        lines.push(`${indent}      Slot=ButtonSlot'"${bSlot}"'`);
        if (widget.textSpec) {
          emitButtonLabel(`${indent}      `, { kind: "canvas", name: contentName });
        }
        for (const child of widget.children) {
          emitWidget(child, contentName, `${indent}      `);
        }
        lines.push(`${indent}   End Object`);
      } else if (widget.textSpec) {
        emitButtonLabel(`${indent}   `, { kind: "button", name: widget.widgetName });
      }
    } else {
      for (const child of widget.children) {
        emitWidget(child, widget.widgetName, `${indent}   `);
      }
    }

    lines.push(`${indent}End Object`);
  };

  lines.push(`// AssetClean AI Unreal UMG T3D Export · ${spec.widgetName} (${spec.canvas.width}x${spec.canvas.height})`);
  emitWidget(spec.root, null, "");
  return `${lines.join("\n")}\n`;
}

/**
 * Serializes a UIIR v2 project into Unreal Engine 5.3+ UMG specification JSON and clipboard T3D.
 */
export function serializeUnrealUmg(uiir: UiProject): UnrealSerializeResult {
  assertValidProject(uiir);
  const warnings: string[] = [];
  const safeProjectName = unrealProjectName(uiir.name);
  const widgetName = safeUnrealIdentifier(uiir.name, "WBP", `wbp:${uiir.name}`);
  const contentRoot = `/Game/AssetCleanUI/${safeProjectName}`;

  const usedAssetNames = new Set<string>();
  const assetSpecById = new Map<string, UnrealTextureSpec>();
  const assets: UnrealTextureSpec[] = [];

  // 分配同名资源后缀时使用稳定的 ID 顺序，规格本身仍沿用项目顺序。
  const assetNames = new Map<string, string>();
  for (const asset of uiir.assets.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const prefix = asset.kind === "bitmap-font" ? "FNT" : "T";
    assetNames.set(asset.id, uniqueUnrealName(safeUnrealIdentifier(asset.fileName, prefix, asset.id), usedAssetNames));
  }
  for (const asset of uiir.assets) {
    const kind = asset.kind === "bitmap-font" ? "bitmap-font" : "image";
    const assetName = assetNames.get(asset.id)!;
    const subDir = kind === "bitmap-font" ? "Fonts" : "Textures";
    const packagePath = `${contentRoot}/${subDir}/${assetName}`;

    let normalizedMargin: UnrealNormalizedMargin | undefined;
    if (kind === "image" && asset.slice) {
      const w = asset.width ?? 0;
      const h = asset.height ?? 0;
      if (w > 0 && h > 0) {
        normalizedMargin = toUnrealBoxMargin(asset.slice, w, h);
      } else {
        warnings.push(`资源「${asset.fileName}」缺少尺寸信息，UE 插件导入时将按真实纹理像素计算九宫格比例 Margin`);
      }
    }
    if (kind === "bitmap-font") {
      warnings.push(`位图字体「${asset.fileName}」在 UE UMG 中默认以 UTextBlock 字体回退；如需逐字图集请配合 UE Offline Font 或材质字体`);
    }

    const spec: UnrealTextureSpec = {
      id: asset.id,
      assetName,
      fileName: asset.fileName,
      relativePath: asset.relativePath,
      packagePath,
      mimeType: asset.mimeType,
      kind,
      ...(asset.width !== undefined ? { width: asset.width } : {}),
      ...(asset.height !== undefined ? { height: asset.height } : {}),
      ...(asset.contentHash ? { contentHash: asset.contentHash } : {}),
      ...(asset.slice ? { slice: { ...asset.slice } } : {}),
      ...(normalizedMargin ? { normalizedMargin } : {}),
      textureGroup: "TEXTUREGROUP_UI",
      mipGenSettings: "TMGS_NoMipmaps",
      compressionSettings: "TC_UserInterface2D",
      srgb: true,
      ...(asset.texturePath ? { texturePath: asset.texturePath } : {}),
      ...(asset.fontSize !== undefined ? { fontSize: asset.fontSize } : {}),
      ...(asset.lineHeight !== undefined ? { lineHeight: asset.lineHeight } : {}),
    };
    assets.push(spec);
    assetSpecById.set(asset.id, spec);
  }

  const usedWidgetNames = new Set<string>();

  const mapNode = (node: UiNode, parentX: number, parentY: number, zOrder: number, isRoot: boolean): UnrealWidgetSpec => {
    const widgetClass = isRoot ? "CanvasPanel" : widgetClassForKind(node.kind);
    const baseWidgetName = isRoot
      ? "Canvas_Root"
      : safeUnrealIdentifier(node.name, widgetPrefixForKind(node.kind), node.id);
    const widgetNameUnique = uniqueUnrealName(baseWidgetName, usedWidgetNames);

    const localLeft = isRoot ? 0 : round4(node.frame.x - parentX);
    const localTop = isRoot ? 0 : round4(node.frame.y - parentY);

    let brush: UnrealBrushSpec | undefined;
    let buttonStyle: UnrealButtonStyleSpec | undefined;
    let textSpec: UnrealTextSpec | undefined;

    if (node.kind === "image" && node.assetId) {
      brush = buildBrushSpec(assetSpecById.get(node.assetId));
    }

    if (node.kind === "button") {
      const normal = node.assetId ? buildBrushSpec(assetSpecById.get(node.assetId)) : undefined;
      const hovered = node.buttonStates?.hoverAssetId ? buildBrushSpec(assetSpecById.get(node.buttonStates.hoverAssetId)) : normal;
      const pressed = node.buttonStates?.pressedAssetId ? buildBrushSpec(assetSpecById.get(node.buttonStates.pressedAssetId)) : normal;
      const disabled = node.buttonStates?.disabledAssetId ? buildBrushSpec(assetSpecById.get(node.buttonStates.disabledAssetId)) : normal;
      if (normal || hovered || pressed || disabled) {
        buttonStyle = {
          ...(normal ? { normal } : {}),
          ...(hovered ? { hovered } : {}),
          ...(pressed ? { pressed } : {}),
          ...(disabled ? { disabled } : {}),
        };
      }
    }

    if ((node.kind === "text" || node.kind === "button") && (node.text !== undefined || node.kind === "text")) {
      const style = node.textStyle;
      const colorHex = style?.color ?? "#ffffff";
      textSpec = {
        text: node.text ?? "",
        fontSize: style?.fontSize ?? 24,
        colorHex,
        colorLinear: hexToUnrealLinearColor(colorHex),
        justification: justificationFromAlign(style?.horizontalAlign),
        verticalAlign: verticalAlignToUe(style?.verticalAlign),
        typeface: typefaceFromStyle(style),
        ...(style?.fontFamily ? { fontFamily: style.fontFamily } : {}),
        ...(style?.lineHeight !== undefined ? { lineHeight: style.lineHeight } : {}),
        ...(style?.outline
          ? {
              outline: {
                size: style.outline.width,
                colorHex: style.outline.color,
                colorLinear: hexToUnrealLinearColor(style.outline.color),
              },
            }
          : {}),
        ...(style?.shadow
          ? {
              shadow: {
                offsetX: style.shadow.offsetX,
                offsetY: style.shadow.offsetY,
                blur: style.shadow.blur,
                colorHex: style.shadow.color,
                colorLinear: hexToUnrealLinearColor(style.shadow.color),
              },
            }
          : {}),
        ...(style?.fontAssetId ? { fontAssetId: style.fontAssetId } : {}),
      };
    }

    const visibility = !node.visible ? "Collapsed" : node.kind === "button" ? "Visible" : "SelfHitTestInvisible";

    return {
      id: node.id,
      name: node.name,
      widgetName: widgetNameUnique,
      widgetClass,
      kind: isRoot ? "container" : node.kind,
      frame: { ...node.frame },
      slot: {
        anchors: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        alignment: { x: 0, y: 0 },
        left: localLeft,
        top: localTop,
        width: round4(node.frame.width),
        height: round4(node.frame.height),
        zOrder,
      },
      visible: node.visible,
      visibility,
      renderOpacity: round4(node.opacity),
      ...(node.assetId ? { assetId: node.assetId } : {}),
      ...(brush ? { brush } : {}),
      ...(buttonStyle ? { buttonStyle } : {}),
      ...(textSpec ? { textSpec } : {}),
      children: node.children.map((child, idx) => mapNode(child, node.frame.x, node.frame.y, idx, false)),
    };
  };

  const root = mapNode(uiir.root, 0, 0, 0, true);
  const spec: UnrealUmgSpec = {
    format: UNREAL_UMG_FORMAT,
    version: UNREAL_UMG_VERSION,
    engineMinVersion: "5.3",
    projectName: uiir.name,
    safeProjectName,
    widgetName,
    contentRoot,
    widgetObjectPath: `${contentRoot}/${widgetName}.${widgetName}`,
    canvas: { ...uiir.canvas },
    assets,
    root,
    warnings,
  };

  const specJson = `${JSON.stringify(spec, null, 2)}\n`;
  const t3d = serializeUnrealT3d(spec);
  const readmeText = [
    `AssetClean AI · Unreal Engine UMG 导出包`,
    `========================================`,
    `界面名称：${uiir.name}`,
    `目标控件蓝图：${contentRoot}/${widgetName}`,
    `推荐引擎版本：Unreal Engine 5.3+（标准 UMG）`,
    ``,
    `导入方式：`,
    `1. 安装 AssetCleanUI 插件到 UE 工程的 Plugins/AssetCleanUI/ 目录并重启编辑器；`,
    `2. 打开 Tools -> AssetClean UI Studio，选择本 .zip 压缩包或解压后的目录，点击「导入到 UMG」；`,
    `3. 或开启插件面板中的本机 MCP 服务，让 Claude Code / Cursor 直接调用 import_package 导入与增量更新。`,
    ``,
    `包内说明：`,
    `- Content/AssetCleanUI/${safeProjectName}/umg-spec.json : UE UMG 控件树与九宫格比例 Margin 描述`,
    `- Content/AssetCleanUI/${safeProjectName}/${safeProjectName}.umg.t3d : UMG 控件树 T3D 文本（可双向导入 Studio）`,
    `- Content/AssetCleanUI/${safeProjectName}/Textures/ : PNG 原始贴图`,
    `- .assetclean/uiir.json : AssetClean 标准 UIIR v2 中间文件`,
    ``,
  ].join("\n");

  return {
    safeProjectName,
    widgetName,
    contentRoot,
    spec,
    specJson,
    t3d,
    readmeText,
    warnings,
  };
}

/**
 * Parses an AssetClean Unreal UMG spec JSON (`umg-spec.json` exported from Studio or UE plugin) back into UIIR v2.
 */
export function parseUnrealUmgSpecToUiir(
  specJsonOrObj: string | UnrealUmgSpec,
  assetLookup: ReadonlyMap<string, UnrealAssetLookup> = new Map(),
  fallbackName = "UnrealUMG",
): UnrealParseResult {
  let raw: Record<string, unknown>;
  if (typeof specJsonOrObj === "string") {
    try {
      raw = JSON.parse(specJsonOrObj) as Record<string, unknown>;
    } catch {
      throw new Error("umg-spec.json 不是有效的 JSON 文件");
    }
  } else {
    raw = specJsonOrObj as unknown as Record<string, unknown>;
  }

  if (raw.format !== UNREAL_UMG_FORMAT) {
    throw new Error(`不支持的 Unreal UMG 文件格式：${String(raw.format ?? "unknown")}`);
  }

  const warnings: string[] = [];
  const canvasRaw = (raw.canvas && typeof raw.canvas === "object" ? raw.canvas : {}) as Record<string, unknown>;
  const canvasW = Math.max(1, Number(canvasRaw.width ?? 1280) || 1280);
  const canvasH = Math.max(1, Number(canvasRaw.height ?? 720) || 720);
  const bgColor =
    typeof canvasRaw.backgroundColor === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(canvasRaw.backgroundColor)
      ? canvasRaw.backgroundColor
      : "#1f2937";

  const projectName =
    (typeof raw.projectName === "string" && raw.projectName.trim()) ||
    (typeof raw.widgetName === "string" && raw.widgetName.replace(/^WBP_/, "").trim()) ||
    fallbackName;

  const assetsOut: UiAsset[] = [];
  const assetIds = new Set<string>();
  const usedRelPaths = new Set<string>();
  const rawAssets = Array.isArray(raw.assets) ? (raw.assets as Array<Record<string, unknown>>) : [];

  for (let i = 0; i < rawAssets.length; i += 1) {
    const a = rawAssets[i]!;
    const id = typeof a.id === "string" && a.id.trim() ? a.id.trim() : `ue_asset_${i + 1}`;
    if (assetIds.has(id)) continue;

    const kind = a.kind === "bitmap-font" ? "bitmap-font" : "image";
    const fileNameRaw = typeof a.fileName === "string" && a.fileName.trim() ? a.fileName.trim() : `${id}.png`;
    const fileName = fileNameRaw.split(/[\\/]/).pop() || `${id}.png`;
    const origRel = typeof a.relativePath === "string" ? a.relativePath : `assets/${fileName}`;
    const lookup =
      (kind === "bitmap-font" ? assetLookup.get("assets/fonts/" + origRel.split("/").at(-1)) : undefined) ??
      assetLookup.get(origRel) ??
      assetLookup.get(fileName) ??
      assetLookup.get(`assets/${fileName}`) ??
      (typeof a.assetName === "string" ? assetLookup.get(`${a.assetName}.png`) : undefined);

    let relPath = lookup?.relativePath || (origRel.startsWith("assets/") ? origRel : `assets/${fileName}`);
    if (usedRelPaths.has(relPath)) {
      const dot = fileName.lastIndexOf(".");
      const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
      const ext = dot > 0 ? fileName.slice(dot) : ".png";
      let n = 2;
      while (usedRelPaths.has(`assets/${stem}_${n}${ext}`)) n += 1;
      relPath = `assets/${stem}_${n}${ext}`;
    }
    usedRelPaths.add(relPath);

    const width = Number(a.width ?? lookup?.width ?? 0) || undefined;
    const height = Number(a.height ?? lookup?.height ?? 0) || undefined;

    let slice: UiSlice | undefined;
    if (a.slice && typeof a.slice === "object") {
      const sl = a.slice as Record<string, unknown>;
      const t = Math.max(0, Math.round(Number(sl.top ?? 0)));
      const r = Math.max(0, Math.round(Number(sl.right ?? 0)));
      const b = Math.max(0, Math.round(Number(sl.bottom ?? 0)));
      const l = Math.max(0, Math.round(Number(sl.left ?? 0)));
      if (t + r + b + l > 0 && (!width || l + r < width) && (!height || t + b < height)) {
        slice = { top: t, right: r, bottom: b, left: l };
      }
    } else if (a.normalizedMargin && typeof a.normalizedMargin === "object" && width && height) {
      const nm = a.normalizedMargin as Partial<UnrealNormalizedMargin>;
      slice = fromUnrealBoxMargin(nm, width, height);
    }

    const assetOut: UiAsset = {
      id,
      fileName,
      relativePath: relPath,
      mimeType: typeof a.mimeType === "string" && a.mimeType ? a.mimeType : kind === "bitmap-font" ? "text/plain" : "image/png",
      source: "manual",
      ...(kind === "bitmap-font" ? { kind: "bitmap-font" } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(typeof a.contentHash === "string" && /^[0-9a-f]{64}$/.test(a.contentHash) ? { contentHash: a.contentHash } : {}),
      ...(slice && kind === "image" ? { slice } : {}),
      ...(kind === "bitmap-font" && typeof a.texturePath === "string" ? { texturePath: a.texturePath } : {}),
      ...(kind === "bitmap-font" ? { fontSize: Math.max(1, Number(a.fontSize ?? 32)), lineHeight: Math.max(1, Number(a.lineHeight ?? 36)) } : {}),
    };
    assetsOut.push(assetOut);
    assetIds.add(id);
  }

  const imageAssetIds = new Set(assetsOut.filter((a) => !a.kind || a.kind === "image").map((a) => a.id));
  const usedNodeIds = new Set<string>();

  const parseWidget = (w: Record<string, unknown>, parentX: number, parentY: number, isRoot: boolean, index: number): UiNode => {
    const rawId = typeof w.id === "string" && w.id.trim() ? w.id.trim() : isRoot ? "root" : `ue_node_${index + 1}`;
    let id = rawId;
    let suffix = 2;
    while (usedNodeIds.has(id)) {
      id = `${rawId}_${suffix}`;
      suffix += 1;
    }
    usedNodeIds.add(id);

    const name =
      (typeof w.name === "string" && w.name.trim()) ||
      (typeof w.widgetName === "string" && w.widgetName.trim()) ||
      (isRoot ? projectName : id);

    let kind: NodeKind = isRoot ? "container" : "container";
    if (!isRoot) {
      if (w.kind === "image" || w.kind === "text" || w.kind === "button" || w.kind === "container") {
        kind = w.kind;
      } else if (w.widgetClass === "Image") {
        kind = "image";
      } else if (w.widgetClass === "TextBlock") {
        kind = "text";
      } else if (w.widgetClass === "Button") {
        kind = "button";
      }
    }

    const slot = (w.slot && typeof w.slot === "object" ? w.slot : {}) as Record<string, unknown>;
    const frameRaw = (w.frame && typeof w.frame === "object" ? w.frame : {}) as Record<string, unknown>;
    const x = isRoot ? 0 : Number.isFinite(Number(frameRaw.x)) ? Number(frameRaw.x) : parentX + Number(slot.left ?? 0);
    const y = isRoot ? 0 : Number.isFinite(Number(frameRaw.y)) ? Number(frameRaw.y) : parentY + Number(slot.top ?? 0);
    const width = isRoot ? canvasW : Math.max(0, Number(frameRaw.width ?? slot.width ?? 100) || 0);
    const height = isRoot ? canvasH : Math.max(0, Number(frameRaw.height ?? slot.height ?? 100) || 0);

    const visStr = typeof w.visibility === "string" ? w.visibility.toLowerCase() : "";
    const visible = typeof w.visible === "boolean" ? w.visible : visStr !== "collapsed" && visStr !== "hidden";
    const opacity = Math.max(0, Math.min(1, Number(w.renderOpacity ?? 1)));

    const node: UiNode = {
      id,
      name,
      kind,
      frame: { x: round4(x), y: round4(y), width: round4(width), height: round4(height) },
      visible,
      opacity: Number.isFinite(opacity) ? round4(opacity) : 1,
      source: "manual",
      children: [],
    };

    const brushObj = (w.brush && typeof w.brush === "object" ? w.brush : undefined) as Record<string, unknown> | undefined;
    const btnStyle = (w.buttonStyle && typeof w.buttonStyle === "object" ? w.buttonStyle : undefined) as Record<string, unknown> | undefined;

    if (kind === "image") {
      const candidateId =
        (typeof w.assetId === "string" ? w.assetId : undefined) ??
        (typeof brushObj?.assetId === "string" ? brushObj.assetId : undefined);
      if (candidateId && imageAssetIds.has(candidateId)) {
        node.assetId = candidateId;
      }
    } else if (kind === "button") {
      const normalObj = (btnStyle?.normal && typeof btnStyle.normal === "object" ? btnStyle.normal : undefined) as Record<string, unknown> | undefined;
      const hoverObj = (btnStyle?.hovered && typeof btnStyle.hovered === "object" ? btnStyle.hovered : undefined) as Record<string, unknown> | undefined;
      const pressedObj = (btnStyle?.pressed && typeof btnStyle.pressed === "object" ? btnStyle.pressed : undefined) as Record<string, unknown> | undefined;
      const disabledObj = (btnStyle?.disabled && typeof btnStyle.disabled === "object" ? btnStyle.disabled : undefined) as Record<string, unknown> | undefined;

      const normalId =
        (typeof w.assetId === "string" ? w.assetId : undefined) ??
        (typeof normalObj?.assetId === "string" ? normalObj.assetId : undefined);
      if (normalId && imageAssetIds.has(normalId)) {
        node.assetId = normalId;
      }

      const states: UiButtonStates = {};
      const hoverId = typeof hoverObj?.assetId === "string" ? hoverObj.assetId : undefined;
      const pressedId = typeof pressedObj?.assetId === "string" ? pressedObj.assetId : undefined;
      const disabledId = typeof disabledObj?.assetId === "string" ? disabledObj.assetId : undefined;
      if (hoverId && hoverId !== normalId && imageAssetIds.has(hoverId)) states.hoverAssetId = hoverId;
      if (pressedId && pressedId !== normalId && imageAssetIds.has(pressedId)) states.pressedAssetId = pressedId;
      if (disabledId && disabledId !== normalId && imageAssetIds.has(disabledId)) states.disabledAssetId = disabledId;
      if (states.hoverAssetId || states.pressedAssetId || states.disabledAssetId) {
        node.buttonStates = states;
      }
    }

    if ((kind === "text" || kind === "button") && w.textSpec && typeof w.textSpec === "object") {
      const ts = w.textSpec as Record<string, unknown>;
      node.text = typeof ts.text === "string" ? ts.text : "";
      const colorHex =
        typeof ts.colorHex === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(ts.colorHex)
          ? ts.colorHex
          : ts.colorLinear && typeof ts.colorLinear === "object"
            ? unrealLinearColorToHex(ts.colorLinear as Partial<UnrealLinearColor>)
            : "#ffffff";
      const typeface = typeof ts.typeface === "string" ? ts.typeface.toLowerCase() : "";
      const style: UiTextStyle = {
        fontSize: Math.max(1, Number(ts.fontSize ?? 24) || 24),
        color: colorHex,
        horizontalAlign: alignFromJustification(typeof ts.justification === "string" ? ts.justification : undefined),
        verticalAlign: verticalAlignFromUe(typeof ts.verticalAlign === "string" ? ts.verticalAlign : undefined),
        ...(typeface.includes("bold") ? { bold: true } : {}),
        ...(typeface.includes("italic") ? { italic: true } : {}),
        ...(typeof ts.fontFamily === "string" && ts.fontFamily.trim() ? { fontFamily: ts.fontFamily.trim() } : {}),
        ...(Number(ts.lineHeight) > 0 ? { lineHeight: Number(ts.lineHeight) } : {}),
      };
      if (ts.outline && typeof ts.outline === "object") {
        const ol = ts.outline as Record<string, unknown>;
        const olSize = Number(ol.size ?? 0);
        if (olSize > 0) {
          const olColor =
            typeof ol.colorHex === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(ol.colorHex)
              ? ol.colorHex
              : ol.colorLinear && typeof ol.colorLinear === "object"
                ? unrealLinearColorToHex(ol.colorLinear as Partial<UnrealLinearColor>)
                : "#000000";
          style.outline = { color: olColor, width: olSize };
        }
      }
      if (ts.shadow && typeof ts.shadow === "object") {
        const sh = ts.shadow as Record<string, unknown>;
        const shColor =
          typeof sh.colorHex === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(sh.colorHex)
            ? sh.colorHex
            : sh.colorLinear && typeof sh.colorLinear === "object"
              ? unrealLinearColorToHex(sh.colorLinear as Partial<UnrealLinearColor>)
              : "#00000080";
        style.shadow = {
          color: shColor,
          offsetX: Number(sh.offsetX ?? 0) || 0,
          offsetY: Number(sh.offsetY ?? 0) || 0,
          blur: Math.max(0, Number(sh.blur ?? 0) || 0),
        };
      }
      if (typeof ts.fontAssetId === "string" && assetsOut.some((a) => a.id === ts.fontAssetId && a.kind === "bitmap-font")) {
        style.fontAssetId = ts.fontAssetId;
      }
      node.textStyle = style;
    }

    const rawChildren = Array.isArray(w.children) ? (w.children as Array<Record<string, unknown>>) : [];
    node.children = rawChildren.map((child, idx) => parseWidget(child, node.frame.x, node.frame.y, false, idx));
    return node;
  };

  const rootObj = (raw.root && typeof raw.root === "object" ? raw.root : {}) as Record<string, unknown>;
  const root = parseWidget(rootObj, 0, 0, true, 0);

  const uiir = normalizeImportedUiir({
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: { width: canvasW, height: canvasH, backgroundColor: bgColor },
    assets: assetsOut,
    root,
  });
  return { uiir, warnings };
}

/* ==========================================================================
   Unreal Engine UMG T3D Clipboard Text Parser
   ========================================================================== */

interface ParsedT3dObject {
  classPath: string;
  shortClass: string;
  name: string;
  props: Map<string, string>;
  children: ParsedT3dObject[];
}

function unescapeT3dText(raw: string): string {
  return raw.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function extractT3dTextValue(raw: string): string {
  const trimmed = raw.trim();
  // NSLOCTEXT("NS", "Key", "Value") or LOCTEXT("Key", "Value")
  const nsLoc = /^(?:NS)?LOCTEXT\s*\((?:[^"]*"(?:\\.|[^"])*"\s*,\s*){1,2}"((?:\\.|[^"])*)"\s*\)/.exec(trimmed);
  if (nsLoc) return unescapeT3dText(nsLoc[1]!);
  // INVTEXT("Value")
  const inv = /^INVTEXT\s*\(\s*"((?:\\.|[^"])*)"\s*\)/.exec(trimmed);
  if (inv) return unescapeT3dText(inv[1]!);
  // Plain quoted string
  const quoted = /^"((?:\\.|[^"])*)"$/.exec(trimmed);
  if (quoted) return unescapeT3dText(quoted[1]!);
  return trimmed;
}

function parseT3dLinearColor(segment: string): UnrealLinearColor | undefined {
  const r = /\bR=([-0-9.eE]+)/.exec(segment);
  const g = /\bG=([-0-9.eE]+)/.exec(segment);
  const b = /\bB=([-0-9.eE]+)/.exec(segment);
  const a = /\bA=([-0-9.eE]+)/.exec(segment);
  if (!r || !g || !b) return undefined;
  return {
    r: Number(r[1]),
    g: Number(g[1]),
    b: Number(b[1]),
    a: a ? Number(a[1]) : 1,
  };
}

function parseT3dObjects(text: string): ParsedT3dObject[] {
  const roots: ParsedT3dObject[] = [];
  const stack: ParsedT3dObject[] = [];
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;

    const beginMatch = /^Begin\s+Object\b(.*)$/i.exec(line);
    if (beginMatch) {
      const attrs = beginMatch[1]!;
      const classMatch = /\bClass=([^\s]+)/i.exec(attrs);
      const nameMatch = /\bName="([^"]+)"/i.exec(attrs) ?? /\bName=([^\s]+)/i.exec(attrs);
      const classPath = classMatch?.[1] ?? "";
      const shortClass = classPath.split(".").pop() ?? classPath;
      const obj: ParsedT3dObject = {
        classPath,
        shortClass,
        name: nameMatch?.[1] ?? `Widget_${roots.length + stack.length + 1}`,
        props: new Map(),
        children: [],
      };
      if (stack.length > 0) stack[stack.length - 1]!.children.push(obj);
      else roots.push(obj);
      stack.push(obj);
      continue;
    }

    if (/^End\s+Object\b/i.test(line)) {
      stack.pop();
      continue;
    }

    if (stack.length > 0) {
      const eq = line.indexOf("=");
      if (eq > 0) {
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        stack[stack.length - 1]!.props.set(key, val);
      }
    }
  }
  return roots;
}

function findSlotForWidget(obj: ParsedT3dObject): ParsedT3dObject | undefined {
  return obj.children.find((c) => c.shortClass === "CanvasPanelSlot" || c.shortClass.endsWith("Slot"));
}

function extractSlotRect(slot: ParsedT3dObject | undefined, defaultW: number, defaultH: number): { left: number; top: number; width: number; height: number } {
  if (!slot) return { left: 0, top: 0, width: defaultW, height: defaultH };
  const layout = slot.props.get("LayoutData") ?? "";
  const offsetsMatch = /Offsets=\(([^)]*)\)/.exec(layout);
  if (!offsetsMatch) return { left: 0, top: 0, width: defaultW, height: defaultH };
  const body = offsetsMatch[1]!;
  const num = (k: string, fb: number) => {
    const m = new RegExp(`\\b${k}=([-0-9.eE]+)`).exec(body);
    return m ? Number(m[1]) : fb;
  };
  return {
    left: num("Left", 0),
    top: num("Top", 0),
    width: Math.max(1, num("Right", defaultW)),
    height: Math.max(1, num("Bottom", defaultH)),
  };
}

function parseBrushTextureRef(brushText: string | undefined): {
  textureName?: string;
  width?: number;
  height?: number;
  margin?: UnrealNormalizedMargin;
} {
  if (!brushText) return {};
  const texMatch = /ResourceObject=(?:Texture2D)?'([^']+)'/.exec(brushText);
  const textureName = texMatch ? texMatch[1]!.split(/[/.]/).pop() : undefined;
  const sizeMatch = /ImageSize=\(X=([-0-9.eE]+),Y=([-0-9.eE]+)\)/.exec(brushText);
  const width = sizeMatch ? Math.max(1, Math.round(Number(sizeMatch[1]))) : undefined;
  const height = sizeMatch ? Math.max(1, Math.round(Number(sizeMatch[2]))) : undefined;
  const marginMatch = /Margin=\(([^)]*)\)/.exec(brushText);
  let margin: UnrealNormalizedMargin | undefined;
  if (marginMatch && /DrawAs=Box/.test(brushText)) {
    const mBody = marginMatch[1]!;
    const read = (k: string) => {
      const m = new RegExp(`\\b${k}=([-0-9.eE]+)`).exec(mBody);
      return m ? Number(m[1]) : 0;
    };
    margin = { left: read("Left"), top: read("Top"), right: read("Right"), bottom: read("Bottom") };
  }
  return { textureName, width, height, margin };
}

/**
 * Parses Unreal Engine UMG T3D clipboard text (`Begin Object Class=/Script/UMG...`) into UIIR v2.
 */
export function parseUnrealT3dToUiir(
  t3dText: string,
  assetLookup: ReadonlyMap<string, UnrealAssetLookup> = new Map(),
  fallbackName = "UnrealUMG",
): UnrealParseResult {
  const objects = parseT3dObjects(t3dText);
  if (objects.length === 0) {
    throw new Error("未检测到有效的 Unreal UMG T3D 对象（缺少 Begin Object Class=/Script/UMG...）");
  }

  const warnings: string[] = [];
  const headerSizeMatch = /·\s*([A-Za-z0-9_]+)\s*\((\d+)x(\d+)\)/.exec(t3dText);
  const projectName = headerSizeMatch?.[1]?.replace(/^WBP_/, "") || fallbackName;
  let canvasW = headerSizeMatch ? Math.max(1, Number(headerSizeMatch[2])) : 1280;
  let canvasH = headerSizeMatch ? Math.max(1, Number(headerSizeMatch[3])) : 720;

  const assetsOut: UiAsset[] = [];
  const assetIdByKey = new Map<string, string>();
  const usedRelPaths = new Set<string>();

  const registerTexture = (texName: string | undefined, w?: number, h?: number, margin?: UnrealNormalizedMargin): string | undefined => {
    if (!texName) return undefined;
    const key = texName.toLowerCase();
    const existing = assetIdByKey.get(key);
    if (existing) return existing;

    const lookup =
      assetLookup.get(texName) ??
      assetLookup.get(`${texName}.png`) ??
      assetLookup.get(`assets/${texName}.png`);
    const fileName = lookup?.fileName ?? (texName.endsWith(".png") ? texName : `${texName}.png`);
    let relPath = lookup?.relativePath ?? `assets/${fileName}`;
    if (usedRelPaths.has(relPath)) {
      const stem = fileName.replace(/\.[^.]+$/, "");
      let i = 2;
      while (usedRelPaths.has(`assets/${stem}_${i}.png`)) i += 1;
      relPath = `assets/${stem}_${i}.png`;
    }
    usedRelPaths.add(relPath);

    const resolvedW = lookup?.width ?? w;
    const resolvedH = lookup?.height ?? h;
    const slice = lookup?.slice ?? (margin && resolvedW && resolvedH ? fromUnrealBoxMargin(margin, resolvedW, resolvedH) : undefined);
    const id = `ue_tex_${assetsOut.length + 1}`;
    assetsOut.push({
      id,
      fileName: relPath.split("/").pop() || fileName,
      relativePath: relPath,
      mimeType: "image/png",
      source: "manual",
      ...(resolvedW ? { width: resolvedW } : {}),
      ...(resolvedH ? { height: resolvedH } : {}),
      ...(slice ? { slice } : {}),
    });
    assetIdByKey.set(key, id);
    return id;
  };

  let nodeSeq = 0;

  const convertObject = (obj: ParsedT3dObject, parentX: number, parentY: number, isRoot: boolean): UiNode => {
    nodeSeq += 1;
    const id = isRoot ? "root" : `ue_t3d_${nodeSeq}`;
    const displayLabel = obj.props.get("DisplayLabel");
    const name = (displayLabel ? extractT3dTextValue(displayLabel) : obj.name) || id;

    let kind: NodeKind = "container";
    if (!isRoot) {
      if (obj.shortClass === "Image") kind = "image";
      else if (obj.shortClass === "TextBlock" || obj.shortClass === "RichTextBlock") kind = "text";
      else if (obj.shortClass === "Button" || obj.shortClass.includes("Button")) kind = "button";
    }

    const slot = findSlotForWidget(obj);
    const rect = extractSlotRect(slot, isRoot ? canvasW : 160, isRoot ? canvasH : 64);
    const absX = isRoot ? 0 : round4(parentX + rect.left);
    const absY = isRoot ? 0 : round4(parentY + rect.top);
    const width = isRoot ? canvasW : round4(rect.width);
    const height = isRoot ? canvasH : round4(rect.height);

    const vis = (obj.props.get("Visibility") ?? "").toLowerCase();
    const visible = vis !== "collapsed" && vis !== "hidden";
    const opacityRaw = Number(obj.props.get("RenderOpacity") ?? 1);
    const opacity = Number.isFinite(opacityRaw) ? Math.max(0, Math.min(1, round4(opacityRaw))) : 1;

    const node: UiNode = {
      id,
      name,
      kind,
      frame: { x: absX, y: absY, width, height },
      visible,
      opacity,
      source: "manual",
      children: [],
    };

    if (kind === "image") {
      const brush = parseBrushTextureRef(obj.props.get("Brush"));
      const aId = registerTexture(brush.textureName, brush.width, brush.height, brush.margin);
      if (aId) node.assetId = aId;
    }

    const extractTextFromObj = (targetObj: ParsedT3dObject) => {
      const rawText = targetObj.props.get("Text");
      node.text = rawText ? extractT3dTextValue(rawText) : "";
      const fontProp = targetObj.props.get("Font") ?? "";
      const sizeMatch = /\bSize=(\d+)/.exec(fontProp);
      const typefaceMatch = /\bTypefaceFontName="?([A-Za-z]+)"?/.exec(fontProp);
      const colorProp = targetObj.props.get("ColorAndOpacity") ?? "";
      const parsedColor = parseT3dLinearColor(colorProp);
      const typeface = (typefaceMatch?.[1] ?? "").toLowerCase();
      const style: UiTextStyle = {
        fontSize: Math.max(1, sizeMatch ? Number(sizeMatch[1]) : 24),
        color: parsedColor ? unrealLinearColorToHex(parsedColor) : "#ffffff",
        horizontalAlign: alignFromJustification(targetObj.props.get("Justification")),
        verticalAlign: "center",
        ...(typeface.includes("bold") ? { bold: true } : {}),
        ...(typeface.includes("italic") ? { italic: true } : {}),
      };
      const outlineMatch = /OutlineSettings=\(([^)]*(?:\([^)]*\)[^)]*)*)\)/.exec(fontProp);
      if (outlineMatch) {
        const olSize = /\bOutlineSize=(\d+)/.exec(outlineMatch[1]!);
        const olColor = parseT3dLinearColor(outlineMatch[1]!);
        if (olSize && Number(olSize[1]) > 0) {
          style.outline = {
            width: Number(olSize[1]),
            color: olColor ? unrealLinearColorToHex(olColor) : "#000000",
          };
        }
      }
      const shadowOff = targetObj.props.get("ShadowOffset");
      if (shadowOff) {
        const sx = /\bX=([-0-9.eE]+)/.exec(shadowOff);
        const sy = /\bY=([-0-9.eE]+)/.exec(shadowOff);
        const sc = parseT3dLinearColor(targetObj.props.get("ShadowColorAndOpacity") ?? "");
        if (sx || sy) {
          style.shadow = {
            offsetX: sx ? Number(sx[1]) : 0,
            offsetY: sy ? Number(sy[1]) : 0,
            blur: 0,
            color: sc ? unrealLinearColorToHex(sc) : "#00000080",
          };
        }
      }
      node.textStyle = style;
    };

    if (kind === "text") {
      extractTextFromObj(obj);
    }

    const widgetChildren = obj.children.filter((c) => !c.shortClass.endsWith("Slot"));

    if (kind === "button") {
      const ws = obj.props.get("WidgetStyle") ?? "";
      const extractState = (stateKey: string) => {
        const idx = ws.indexOf(`${stateKey}=(`);
        if (idx < 0) return undefined;
        let depth = 0;
        let end = idx;
        for (let i = idx + stateKey.length + 1; i < ws.length; i += 1) {
          if (ws[i] === "(") depth += 1;
          else if (ws[i] === ")") {
            depth -= 1;
            if (depth === 0) {
              end = i + 1;
              break;
            }
          }
        }
        return ws.slice(idx + stateKey.length + 1, end);
      };
      const normalRef = parseBrushTextureRef(extractState("Normal"));
      const hoverRef = parseBrushTextureRef(extractState("Hovered"));
      const pressedRef = parseBrushTextureRef(extractState("Pressed"));
      const disabledRef = parseBrushTextureRef(extractState("Disabled"));
      const normalId = registerTexture(normalRef.textureName, normalRef.width, normalRef.height, normalRef.margin);
      if (normalId) node.assetId = normalId;

      const states: UiButtonStates = {};
      const hoverId = registerTexture(hoverRef.textureName, hoverRef.width, hoverRef.height, hoverRef.margin);
      const pressedId = registerTexture(pressedRef.textureName, pressedRef.width, pressedRef.height, pressedRef.margin);
      const disabledId = registerTexture(disabledRef.textureName, disabledRef.width, disabledRef.height, disabledRef.margin);
      if (hoverId && hoverId !== normalId) states.hoverAssetId = hoverId;
      if (pressedId && pressedId !== normalId) states.pressedAssetId = pressedId;
      if (disabledId && disabledId !== normalId) states.disabledAssetId = disabledId;
      if (states.hoverAssetId || states.pressedAssetId || states.disabledAssetId) {
        node.buttonStates = states;
      }

      // 兼容解包 UButton 内部合成包装 CanvasPanel（`${obj.name}_Content`）与 ButtonSlot 标签（AUDIT-P1-16）
      let effectiveChildren = widgetChildren;
      if (
        widgetChildren.length === 1 &&
        widgetChildren[0]!.shortClass === "CanvasPanel" &&
        widgetChildren[0]!.name === `${obj.name}_Content`
      ) {
        effectiveChildren = widgetChildren[0]!.children.filter((c) => !c.shortClass.endsWith("Slot"));
      }
      const inlineLabel = effectiveChildren.find(
        (c) =>
          c.shortClass === "TextBlock" &&
          (c.name === `${obj.name}_Label` || !findSlotForWidget(c) || findSlotForWidget(c)?.shortClass === "ButtonSlot"),
      );
      if (inlineLabel) {
        extractTextFromObj(inlineLabel);
      }
      const remaining = effectiveChildren.filter((c) => c !== inlineLabel);
      node.children = remaining.map((c) => convertObject(c, absX, absY, false));
    } else {
      node.children = widgetChildren.map((c) => convertObject(c, absX, absY, false));
    }

    return node;
  };

  let root: UiNode;
  if (objects.length === 1 && (objects[0]!.shortClass === "CanvasPanel" || objects[0]!.shortClass === "Overlay")) {
    root = convertObject(objects[0]!, 0, 0, true);
  } else {
    const children = objects.map((o) => convertObject(o, 0, 0, false));
    // Auto-expand canvas if pasted widgets exceed default bounds
    for (const c of children) {
      canvasW = Math.max(canvasW, Math.ceil(c.frame.x + c.frame.width));
      canvasH = Math.max(canvasH, Math.ceil(c.frame.y + c.frame.height));
    }
    root = {
      id: "root",
      name: projectName,
      kind: "container",
      frame: { x: 0, y: 0, width: canvasW, height: canvasH },
      visible: true,
      opacity: 1,
      source: "manual",
      children,
    };
  }

  if (assetsOut.length > 0 && assetLookup.size === 0) {
    warnings.push("单独导入 UMG T3D 文本不包含贴图二进制；导出完整 Unreal .zip 包或从 UE 插件导出回流包可保留贴图预览");
  }

  const uiir = normalizeImportedUiir({
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: { width: canvasW, height: canvasH, backgroundColor: "#1f2937" },
    assets: assetsOut,
    root,
  });
  return { uiir, warnings };
}
