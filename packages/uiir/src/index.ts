/**
 * UIIR 是编辑器与引擎适配器之间的唯一数据契约。
 * 坐标始终是左上原点的画布绝对坐标，children 只表达层级，不改变坐标系。
 *
 * v2 在 v1 基础上只增加可选字段（九宫格、位图字体、文字描边、按钮多状态、内容哈希），
 * 所以 v1 项目包仍然有效；新导出的项目统一写成 v2。
 */

export const UIIR_FORMAT = "cocos-ui-studio/uiir" as const;
export const UIIR_VERSION = 2 as const;
export const SUPPORTED_UIIR_VERSIONS = [1, 2] as const;
export type UiirVersion = (typeof SUPPORTED_UIIR_VERSIONS)[number];

export type NodeKind = "container" | "image" | "text" | "button";
export type ImportSource = "psd" | "png" | "manual";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AssetKind = "image" | "bitmap-font";

/** 九宫格边距，单位是资源图片像素，顺序同 CSS。 */
export interface UiSlice {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface UiAsset {
  id: string;
  fileName: string;
  relativePath: string;
  mimeType: string;
  width?: number;
  height?: number;
  source: ImportSource;
  /** 缺省为 image。 */
  kind?: AssetKind;
  /** relativePath 文件内容的 SHA-256（小写十六进制），用于去重和判断是否需要更新。 */
  contentHash?: string;
  /** 仅 image：九宫格边距。 */
  slice?: UiSlice;
  /** 仅 bitmap-font：字形图集 PNG（relativePath 指向 .fnt）。 */
  texturePath?: string;
  /** 仅 bitmap-font：字形图集 PNG 的 SHA-256。 */
  textureHash?: string;
  /** 仅 bitmap-font：原始字号与行高（像素）。 */
  fontSize?: number;
  lineHeight?: number;
}

export interface UiOutline {
  color: string;
  width: number;
}

/** 文字投影。偏移是设计稿方向：x 向右、y 向下。 */
export interface UiTextShadow {
  color: string;
  offsetX: number;
  offsetY: number;
  blur: number;
}

export interface UiTextStyle {
  fontSize: number;
  color: string;
  horizontalAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "center" | "bottom";
  /** 设计稿里的字体名，仅作记录；Cocos 端暂不自动匹配字体文件。 */
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  lineHeight?: number;
  outline?: UiOutline;
  shadow?: UiTextShadow;
  /** 引用 kind=bitmap-font 的资源。 */
  fontAssetId?: string;
}

/** 按钮各状态图；普通态就是节点自己的 assetId。 */
export interface UiButtonStates {
  pressedAssetId?: string;
  hoverAssetId?: string;
  disabledAssetId?: string;
}

export interface UiNode {
  id: string;
  name: string;
  kind: NodeKind;
  frame: Rect;
  visible: boolean;
  opacity: number;
  source: ImportSource;
  assetId?: string;
  text?: string;
  textStyle?: UiTextStyle;
  /** 仅 button：按下/悬停/禁用状态图。 */
  buttonStates?: UiButtonStates;
  children: UiNode[];
}

export interface UiProject {
  format: typeof UIIR_FORMAT;
  version: UiirVersion;
  name: string;
  canvas: {
    width: number;
    height: number;
    backgroundColor: string;
  };
  assets: UiAsset[];
  root: UiNode;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export class UiirValidationError extends Error {
  readonly issues: readonly ValidationIssue[];

  constructor(issues: ValidationIssue[] | string) {
    const normalized = typeof issues === "string" ? [{ path: "$", message: issues }] : issues;
    super(normalized.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
    this.name = "UiirValidationError";
    this.issues = normalized;
  }
}

export interface CreateNodeInput {
  id?: string;
  name: string;
  kind: NodeKind;
  frame: Rect;
  visible?: boolean;
  opacity?: number;
  source?: ImportSource;
  assetId?: string;
  text?: string;
  textStyle?: UiTextStyle;
  buttonStates?: UiButtonStates;
  children?: UiNode[];
}

export interface CreateProjectInput {
  name: string;
  canvas: UiProject["canvas"];
  assets?: UiAsset[];
  root?: UiNode;
  rootId?: string;
  rootSource?: ImportSource;
}

type UnknownRecord = Record<string, unknown>;

let nodeSequence = 0;

function nextNodeId(): string {
  nodeSequence += 1;
  return `node_${nodeSequence}`;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNodeKind(value: unknown): value is NodeKind {
  return value === "container" || value === "image" || value === "text" || value === "button";
}

function isImportSource(value: unknown): value is ImportSource {
  return value === "psd" || value === "png" || value === "manual";
}

function addIssue(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

function hasOnlyKeys(value: UnknownRecord, allowed: readonly string[], path: string, issues: ValidationIssue[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      addIssue(issues, `${path}.${key}`, "不属于 UIIR v1 契约字段");
    }
  }
}

function validateRect(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    addIssue(issues, path, "必须是矩形对象");
    return;
  }
  hasOnlyKeys(value, ["x", "y", "width", "height"], path, issues);
  for (const key of ["x", "y", "width", "height"] as const) {
    if (!isFiniteNumber(value[key])) {
      addIssue(issues, `${path}.${key}`, "必须是有限数字");
    }
  }
  if (isFiniteNumber(value.width) && value.width < 0) {
    addIssue(issues, `${path}.width`, "不能小于 0");
  }
  if (isFiniteNumber(value.height) && value.height < 0) {
    addIssue(issues, `${path}.height`, "不能小于 0");
  }
}

function validateColor(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)) {
    addIssue(issues, path, "必须是 #RRGGBB 或 #RRGGBBAA");
  }
}

const HASH_PATTERN = /^[0-9a-f]{64}$/;

function isSafeAssetPath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("assets/") && value !== "assets/" && !value.includes("\\") && !value.split("/").includes("..");
}

function validateTextStyle(value: unknown, path: string, issues: ValidationIssue[], assetKinds: Map<string, AssetKind>): void {
  if (!isRecord(value)) {
    addIssue(issues, path, "必须是文字样式对象");
    return;
  }
  hasOnlyKeys(value, ["fontSize", "color", "horizontalAlign", "verticalAlign", "fontFamily", "bold", "italic", "lineHeight", "outline", "shadow", "fontAssetId"], path, issues);
  if (value.shadow !== undefined) {
    if (!isRecord(value.shadow)) {
      addIssue(issues, `${path}.shadow`, "必须是投影对象");
    } else {
      hasOnlyKeys(value.shadow, ["color", "offsetX", "offsetY", "blur"], `${path}.shadow`, issues);
      validateColor(value.shadow.color, `${path}.shadow.color`, issues);
      for (const key of ["offsetX", "offsetY", "blur"] as const) {
        if (!isFiniteNumber(value.shadow[key])) addIssue(issues, `${path}.shadow.${key}`, "必须是有限数字");
      }
      if (isFiniteNumber(value.shadow.blur) && value.shadow.blur < 0) addIssue(issues, `${path}.shadow.blur`, "不能小于 0");
    }
  }
  if (!isFiniteNumber(value.fontSize) || value.fontSize <= 0) {
    addIssue(issues, `${path}.fontSize`, "必须是大于 0 的有限数字");
  }
  validateColor(value.color, `${path}.color`, issues);
  if (value.horizontalAlign !== undefined && value.horizontalAlign !== "left" && value.horizontalAlign !== "center" && value.horizontalAlign !== "right") {
    addIssue(issues, `${path}.horizontalAlign`, "必须是 left、center 或 right");
  }
  if (value.verticalAlign !== undefined && value.verticalAlign !== "top" && value.verticalAlign !== "center" && value.verticalAlign !== "bottom") {
    addIssue(issues, `${path}.verticalAlign`, "必须是 top、center 或 bottom");
  }
  if (value.fontFamily !== undefined && !isNonEmptyString(value.fontFamily)) {
    addIssue(issues, `${path}.fontFamily`, "存在时必须是非空字符串");
  }
  for (const key of ["bold", "italic"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "boolean") {
      addIssue(issues, `${path}.${key}`, "存在时必须是布尔值");
    }
  }
  if (value.lineHeight !== undefined && (!isFiniteNumber(value.lineHeight) || value.lineHeight <= 0)) {
    addIssue(issues, `${path}.lineHeight`, "存在时必须是大于 0 的有限数字");
  }
  if (value.outline !== undefined) {
    if (!isRecord(value.outline)) {
      addIssue(issues, `${path}.outline`, "必须是描边对象");
    } else {
      hasOnlyKeys(value.outline, ["color", "width"], `${path}.outline`, issues);
      validateColor(value.outline.color, `${path}.outline.color`, issues);
      if (!isFiniteNumber(value.outline.width) || value.outline.width <= 0) {
        addIssue(issues, `${path}.outline.width`, "必须是大于 0 的有限数字");
      }
    }
  }
  if (value.fontAssetId !== undefined) {
    if (!isNonEmptyString(value.fontAssetId)) {
      addIssue(issues, `${path}.fontAssetId`, "存在时必须是非空字符串");
    } else if (assetKinds.get(value.fontAssetId) !== "bitmap-font") {
      addIssue(issues, `${path}.fontAssetId`, `必须引用 bitmap-font 资源：${value.fontAssetId}`);
    }
  }
}

function validateSlice(value: unknown, path: string, issues: ValidationIssue[], width: unknown, height: unknown): void {
  if (!isRecord(value)) {
    addIssue(issues, path, "必须是九宫格边距对象");
    return;
  }
  hasOnlyKeys(value, ["top", "right", "bottom", "left"], path, issues);
  for (const key of ["top", "right", "bottom", "left"] as const) {
    if (!Number.isInteger(value[key]) || (value[key] as number) < 0) {
      addIssue(issues, `${path}.${key}`, "必须是不小于 0 的整数");
    }
  }
  if (isFiniteNumber(width) && isFiniteNumber(value.left) && isFiniteNumber(value.right) && value.left + value.right >= width) {
    addIssue(issues, path, "左右边距之和必须小于图片宽度");
  }
  if (isFiniteNumber(height) && isFiniteNumber(value.top) && isFiniteNumber(value.bottom) && value.top + value.bottom >= height) {
    addIssue(issues, path, "上下边距之和必须小于图片高度");
  }
}

function validateAsset(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    addIssue(issues, path, "必须是资源对象");
    return;
  }
  hasOnlyKeys(value, ["id", "fileName", "relativePath", "mimeType", "width", "height", "source", "kind", "contentHash", "slice", "texturePath", "textureHash", "fontSize", "lineHeight"], path, issues);
  for (const key of ["id", "fileName", "relativePath", "mimeType"] as const) {
    if (!isNonEmptyString(value[key])) {
      addIssue(issues, `${path}.${key}`, "必须是非空字符串");
    }
  }
  if (typeof value.fileName === "string" && (value.fileName.includes("/") || value.fileName.includes("\\") || value.fileName === "." || value.fileName === "..")) {
    addIssue(issues, `${path}.fileName`, "必须是文件名，不能包含路径");
  }
  if (typeof value.relativePath === "string" && !isSafeAssetPath(value.relativePath)) {
    addIssue(issues, `${path}.relativePath`, "必须是 assets/ 下、不含路径穿越的相对路径");
  }
  for (const key of ["width", "height"] as const) {
    if (value[key] !== undefined && (!isFiniteNumber(value[key]) || value[key] <= 0)) {
      addIssue(issues, `${path}.${key}`, "存在时必须是大于 0 的有限数字");
    }
  }
  if (!isImportSource(value.source)) {
    addIssue(issues, `${path}.source`, "必须是 psd、png 或 manual");
  }
  const kind = value.kind ?? "image";
  if (kind !== "image" && kind !== "bitmap-font") {
    addIssue(issues, `${path}.kind`, "必须是 image 或 bitmap-font");
  }
  for (const key of ["contentHash", "textureHash"] as const) {
    if (value[key] !== undefined && (typeof value[key] !== "string" || !HASH_PATTERN.test(value[key] as string))) {
      addIssue(issues, `${path}.${key}`, "必须是 64 位小写十六进制 SHA-256");
    }
  }
  if (value.slice !== undefined) {
    if (kind !== "image") addIssue(issues, `${path}.slice`, "只有 image 资源可以设置九宫格");
    validateSlice(value.slice, `${path}.slice`, issues, value.width, value.height);
  }
  if (kind === "bitmap-font") {
    if (!isSafeAssetPath(value.texturePath)) {
      addIssue(issues, `${path}.texturePath`, "bitmap-font 必须提供 assets/ 下的图集路径");
    }
    for (const key of ["fontSize", "lineHeight"] as const) {
      if (!isFiniteNumber(value[key]) || value[key] <= 0) {
        addIssue(issues, `${path}.${key}`, "bitmap-font 必须提供大于 0 的数字");
      }
    }
  } else {
    for (const key of ["texturePath", "textureHash", "fontSize", "lineHeight"] as const) {
      if (value[key] !== undefined) addIssue(issues, `${path}.${key}`, "只有 bitmap-font 资源可以设置该字段");
    }
  }
}

function validateImageRef(value: unknown, path: string, issues: ValidationIssue[], assetKinds: Map<string, AssetKind>): void {
  if (!isNonEmptyString(value)) {
    addIssue(issues, path, "存在时必须是非空字符串");
  } else if (!assetKinds.has(value)) {
    addIssue(issues, path, `引用了不存在的资源：${value}`);
  } else if (assetKinds.get(value) !== "image") {
    addIssue(issues, path, `必须引用 image 资源：${value}`);
  }
}

export const MAX_NODE_DEPTH = 64;

function validateNode(value: unknown, path: string, issues: ValidationIssue[], nodeIds: Set<string>, assetKinds: Map<string, AssetKind>, depth = 0): void {
  if (depth > MAX_NODE_DEPTH) {
    addIssue(issues, path, `节点层级不能超过 ${MAX_NODE_DEPTH} 层`);
    return;
  }
  if (!isRecord(value)) {
    addIssue(issues, path, "必须是节点对象");
    return;
  }
  hasOnlyKeys(value, ["id", "name", "kind", "frame", "visible", "opacity", "source", "assetId", "text", "textStyle", "buttonStates", "children"], path, issues);
  if (!isNonEmptyString(value.id)) {
    addIssue(issues, `${path}.id`, "必须是非空字符串");
  } else if (nodeIds.has(value.id)) {
    addIssue(issues, `${path}.id`, `节点 id 重复：${value.id}`);
  } else {
    nodeIds.add(value.id);
  }
  if (!isNonEmptyString(value.name)) {
    addIssue(issues, `${path}.name`, "必须是非空字符串");
  }
  if (!isNodeKind(value.kind)) {
    addIssue(issues, `${path}.kind`, "必须是 container、image、text 或 button");
  }
  validateRect(value.frame, `${path}.frame`, issues);
  if (typeof value.visible !== "boolean") {
    addIssue(issues, `${path}.visible`, "必须是布尔值");
  }
  if (!isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1) {
    addIssue(issues, `${path}.opacity`, "必须是 0 到 1 之间的有限数字");
  }
  if (!isImportSource(value.source)) {
    addIssue(issues, `${path}.source`, "必须是 psd、png 或 manual");
  }
  if (value.assetId !== undefined) {
    validateImageRef(value.assetId, `${path}.assetId`, issues, assetKinds);
    if (value.kind !== "image" && value.kind !== "button") {
      addIssue(issues, `${path}.assetId`, "只允许 image 或 button 节点引用视觉资源");
    }
  }
  if (value.text !== undefined && typeof value.text !== "string") {
    addIssue(issues, `${path}.text`, "存在时必须是字符串");
  }
  if (value.text !== undefined && value.kind !== "text" && value.kind !== "button") {
    addIssue(issues, `${path}.text`, "只允许 text 或 button 节点保存默认文字");
  }
  if (value.textStyle !== undefined) {
    validateTextStyle(value.textStyle, `${path}.textStyle`, issues, assetKinds);
    if (value.kind !== "text" && value.kind !== "button") {
      addIssue(issues, `${path}.textStyle`, "只允许 text 或 button 节点保存文字样式");
    }
  }
  if (value.buttonStates !== undefined) {
    if (value.kind !== "button") addIssue(issues, `${path}.buttonStates`, "只允许 button 节点设置状态图");
    if (!isRecord(value.buttonStates)) {
      addIssue(issues, `${path}.buttonStates`, "必须是按钮状态对象");
    } else {
      hasOnlyKeys(value.buttonStates, ["pressedAssetId", "hoverAssetId", "disabledAssetId"], `${path}.buttonStates`, issues);
      for (const key of ["pressedAssetId", "hoverAssetId", "disabledAssetId"] as const) {
        if (value.buttonStates[key] !== undefined) validateImageRef(value.buttonStates[key], `${path}.buttonStates.${key}`, issues, assetKinds);
      }
    }
  }
  if (!Array.isArray(value.children)) {
    addIssue(issues, `${path}.children`, "必须是数组");
    return;
  }
  value.children.forEach((child, index) => validateNode(child, `${path}.children[${index}]`, issues, nodeIds, assetKinds, depth + 1));
}

/** 返回所有错误；空数组表示符合 UIIR v1。 */
export function validateProject(value: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) {
    return [{ path: "$", message: "必须是项目对象" }];
  }
  hasOnlyKeys(value, ["format", "version", "name", "canvas", "assets", "root"], "$", issues);
  if (value.format !== UIIR_FORMAT) {
    addIssue(issues, "$.format", `必须是 ${UIIR_FORMAT}`);
  }
  if (!SUPPORTED_UIIR_VERSIONS.includes(value.version as UiirVersion)) {
    addIssue(issues, "$.version", `当前仅支持版本 ${SUPPORTED_UIIR_VERSIONS.join("、")}`);
  }
  if (!isNonEmptyString(value.name)) {
    addIssue(issues, "$.name", "必须是非空字符串");
  }
  if (!isRecord(value.canvas)) {
    addIssue(issues, "$.canvas", "必须是画布对象");
  } else {
    hasOnlyKeys(value.canvas, ["width", "height", "backgroundColor"], "$.canvas", issues);
    if (!isFiniteNumber(value.canvas.width) || value.canvas.width <= 0) {
      addIssue(issues, "$.canvas.width", "必须是大于 0 的有限数字");
    }
    if (!isFiniteNumber(value.canvas.height) || value.canvas.height <= 0) {
      addIssue(issues, "$.canvas.height", "必须是大于 0 的有限数字");
    }
    validateColor(value.canvas.backgroundColor, "$.canvas.backgroundColor", issues);
  }
  const assetKinds = new Map<string, AssetKind>();
  const relativePaths = new Set<string>();
  if (!Array.isArray(value.assets)) {
    addIssue(issues, "$.assets", "必须是数组");
  } else {
    value.assets.forEach((asset, index) => {
      validateAsset(asset, `$.assets[${index}]`, issues);
      if (!isRecord(asset)) return;
      if (isNonEmptyString(asset.id)) {
        if (assetKinds.has(asset.id)) {
          addIssue(issues, `$.assets[${index}].id`, `资源 id 重复：${asset.id}`);
        } else {
          assetKinds.set(asset.id, asset.kind === "bitmap-font" ? "bitmap-font" : "image");
        }
      }
      for (const key of ["relativePath", "texturePath"] as const) {
        const file = asset[key];
        if (typeof file !== "string") continue;
        if (relativePaths.has(file)) addIssue(issues, `$.assets[${index}].${key}`, `资源文件路径重复：${file}`);
        relativePaths.add(file);
      }
    });
  }
  const nodeIds = new Set<string>();
  validateNode(value.root, "$.root", issues, nodeIds, assetKinds);
  if (isRecord(value.root) && value.root.kind !== "container") {
    addIssue(issues, "$.root.kind", "根节点必须是 container");
  }
  if (isRecord(value.root) && isRecord(value.root.frame) && isRecord(value.canvas)) {
    const frame = value.root.frame;
    const canvas = value.canvas;
    if (frame.x !== 0 || frame.y !== 0 || frame.width !== canvas.width || frame.height !== canvas.height) {
      addIssue(issues, "$.root.frame", "根节点 frame 必须等于画布 (0, 0, width, height)");
    }
  }
  return issues;
}

export function assertValidProject(value: unknown): asserts value is UiProject {
  const issues = validateProject(value);
  if (issues.length > 0) {
    throw new UiirValidationError(issues);
  }
}

export function createNode(input: CreateNodeInput): UiNode {
  const node: UiNode = {
    id: input.id ?? nextNodeId(),
    name: input.name,
    kind: input.kind,
    frame: { ...input.frame },
    visible: input.visible ?? true,
    opacity: input.opacity ?? 1,
    source: input.source ?? "manual",
    children: input.children ? input.children.map(cloneNode) : []
  };
  if (input.assetId !== undefined) node.assetId = input.assetId;
  if (input.text !== undefined) node.text = input.text;
  if (input.textStyle !== undefined) node.textStyle = cloneTextStyle(input.textStyle);
  if (input.buttonStates !== undefined) node.buttonStates = { ...input.buttonStates };
  return node;
}

function cloneTextStyle(style: UiTextStyle): UiTextStyle {
  const copy: UiTextStyle = { ...style };
  if (style.outline !== undefined) copy.outline = { ...style.outline };
  if (style.shadow !== undefined) copy.shadow = { ...style.shadow };
  return copy;
}

export function createProject(input: CreateProjectInput): UiProject {
  const root = input.root ? cloneNode(input.root) : createNode({
    id: input.rootId ?? "root",
    name: "Root",
    kind: "container",
    frame: { x: 0, y: 0, width: input.canvas.width, height: input.canvas.height },
    source: input.rootSource ?? "manual"
  });
  const project: UiProject = {
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: input.name,
    canvas: { ...input.canvas },
    assets: (input.assets ?? []).map(cloneAsset),
    root
  };
  assertValidProject(project);
  return project;
}

export function findNode(project: UiProject, nodeId: string): UiNode | undefined {
  const visit = (node: UiNode): UiNode | undefined => {
    if (node.id === nodeId) return node;
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    return undefined;
  };
  return visit(project.root);
}

function requireNode(project: UiProject, nodeId: string): UiNode {
  const node = findNode(project, nodeId);
  if (!node) throw new UiirValidationError(`找不到节点：${nodeId}`);
  return node;
}

function cloneNode(node: UiNode): UiNode {
  const copy: UiNode = {
    id: node.id,
    name: node.name,
    kind: node.kind,
    frame: { ...node.frame },
    visible: node.visible,
    opacity: node.opacity,
    source: node.source,
    children: node.children.map(cloneNode)
  };
  if (node.assetId !== undefined) copy.assetId = node.assetId;
  if (node.text !== undefined) copy.text = node.text;
  if (node.textStyle !== undefined) copy.textStyle = cloneTextStyle(node.textStyle);
  if (node.buttonStates !== undefined) copy.buttonStates = { ...node.buttonStates };
  return copy;
}

function cloneAsset(asset: UiAsset): UiAsset {
  const copy: UiAsset = { ...asset };
  if (asset.slice !== undefined) copy.slice = { ...asset.slice };
  return copy;
}

function cloneProject(project: UiProject): UiProject {
  return {
    format: project.format,
    version: project.version,
    name: project.name,
    canvas: { ...project.canvas },
    assets: project.assets.map(cloneAsset),
    root: cloneNode(project.root)
  };
}

function replaceNode(root: UiNode, nodeId: string, mapper: (node: UiNode) => UiNode): UiNode {
  if (root.id === nodeId) return mapper(root);
  return { ...root, frame: { ...root.frame }, children: root.children.map((child) => replaceNode(child, nodeId, mapper)) };
}

function ensureProject(project: UiProject): void {
  assertValidProject(project);
}

/** 返回新项目，不会修改传入的 project。 */
export function updateNodeFrame(project: UiProject, nodeId: string, frame: Rect): UiProject {
  ensureProject(project);
  const node = requireNode(project, nodeId);
  if (node.id === project.root.id && (frame.x !== 0 || frame.y !== 0 || frame.width !== project.canvas.width || frame.height !== project.canvas.height)) {
    throw new UiirValidationError("根节点 frame 必须保持与画布一致");
  }
  const next = cloneProject(project);
  next.root = replaceNode(next.root, nodeId, (current) => ({ ...current, frame: { ...frame }, children: current.children.map(cloneNode) }));
  assertValidProject(next);
  return next;
}

/** 更换语义类型时清除与新类型不兼容的字段，保证结果仍是有效 UIIR。 */
export function setNodeKind(project: UiProject, nodeId: string, kind: NodeKind): UiProject {
  ensureProject(project);
  const node = requireNode(project, nodeId);
  if (node.id === project.root.id && kind !== "container") {
    throw new UiirValidationError("根节点必须保持 container");
  }
  const next = cloneProject(project);
  next.root = replaceNode(next.root, nodeId, (current) => {
    const updated: UiNode = { ...current, kind, frame: { ...current.frame }, children: current.children.map(cloneNode) };
    if (kind !== "image" && kind !== "button") delete updated.assetId;
    if (kind !== "button") delete updated.buttonStates;
    if (kind !== "text" && kind !== "button") {
      delete updated.text;
      delete updated.textStyle;
    }
    return updated;
  });
  assertValidProject(next);
  return next;
}

export function insertChild(project: UiProject, parentId: string, child: UiNode, index?: number): UiProject {
  ensureProject(project);
  const parent = requireNode(project, parentId);
  if (findNode(project, child.id)) {
    throw new UiirValidationError(`节点 id 已存在：${child.id}`);
  }
  if (index !== undefined && (!Number.isInteger(index) || index < 0 || index > parent.children.length)) {
    throw new UiirValidationError("插入位置必须是有效的 children 下标");
  }
  const next = cloneProject(project);
  const clonedChild = cloneNode(child);
  next.root = replaceNode(next.root, parentId, (current) => {
    const children = current.children.map(cloneNode);
    children.splice(index ?? children.length, 0, clonedChild);
    return { ...current, frame: { ...current.frame }, children };
  });
  assertValidProject(next);
  return next;
}

export function removeNode(project: UiProject, nodeId: string): UiProject {
  ensureProject(project);
  if (nodeId === project.root.id) {
    throw new UiirValidationError("不能删除根节点");
  }
  requireNode(project, nodeId);
  const remove = (node: UiNode): UiNode => ({
    ...node,
    frame: { ...node.frame },
    children: node.children.filter((child) => child.id !== nodeId).map(remove)
  });
  const next = cloneProject(project);
  next.root = remove(next.root);
  assertValidProject(next);
  return next;
}

/** 序列化前强制检查 format/version 以及完整树结构。 */
export function serializeProject(project: UiProject): string {
  assertValidProject(project);
  return `${JSON.stringify(project, null, 2)}\n`;
}

/** 反序列化时拒绝 JSON 语法、format、version 与任意 v1 结构错误。 */
export function deserializeProject(serialized: string): UiProject {
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch {
    throw new UiirValidationError("uiir.json 不是合法 JSON");
  }
  assertValidProject(value);
  return value;
}
