import type { UiSlice } from "@cocos-ui-studio/uiir";

/**
 * 图层命名规则。兼容开源 cocos-psd-prefab-2x（MIT）的约定，
 * 美术用 ps-cocos-psd-namer 面板标好的 PSD 可以直接导入：
 *
 *   [keep_][前缀_]名字[ #九宫格][ @修饰 ...][=引用]
 *
 * 前缀：btn_ 按钮、sp_ 九宫格、node_ 空容器、lbl_ 文字、fnt_ 位图字体（本项目扩展）。
 * 忽略：名字以 // 或 ! 开头，或前缀 ref_ / tmp_。
 * 修饰：@unique 不去重、@nocrop 不裁透明边、@fnt=名字 文字使用位图字体、
 *       @img 文字按图片导入、@merge 整个图层组合并成一张图。
 */

export type LayerRole = "button" | "sliced" | "container" | "label" | "font";
export type ButtonStateRole = "normal" | "pressed" | "hover" | "disabled";

export interface ParsedLayerName {
  raw: string;
  /** 去掉 keep_、#…、@…、=… 之后的名字，保留类型前缀，用作节点名。 */
  displayName: string;
  /** 再去掉类型前缀后的名字，用作字体名等。 */
  bareName: string;
  ignored: boolean;
  ignoreReason?: string;
  /** keep_：隐藏图层也生成节点（active=false）。 */
  keep: boolean;
  role?: LayerRole;
  /** 识别到但一期还不支持的前缀，例如 tog、prog、sv。 */
  unsupportedPrefix?: string;
  slice?: UiSlice;
  sliceError?: string;
  modifiers: string[];
  unique: boolean;
  noCrop: boolean;
  /** @img：文字图层按图片导入（特效字、装饰字体）；写在图层组上等同 @merge。 */
  asImage: boolean;
  /** @merge：整个图层组合并成一张图。 */
  merge: boolean;
  /** @merge=名字：相邻的、写了同一个名字的图层/组合成一张图，节点名就是这个名字。 */
  mergeInto?: string;
  fontRef?: string;
  stateRole?: ButtonStateRole;
  reference?: string;
}

const SUPPORTED_PREFIXES: Record<string, LayerRole> = {
  btn: "button",
  sp: "sliced",
  node: "container",
  lbl: "label",
  fnt: "font",
};

const UNSUPPORTED_PREFIXES = ["lay_grid", "lay_h", "lay_v", "lay", "rt", "tog", "prog", "mask", "sv", "edit"];
const IGNORED_PREFIXES = ["ref", "tmp"];
const STATE_NAMES: ButtonStateRole[] = ["normal", "pressed", "hover", "disabled"];
const KNOWN_MODIFIERS = new Set(["unique", "nocrop", "img", "merge"]);

export function parseLayerName(rawName: string | undefined): ParsedLayerName {
  const raw = (rawName ?? "").trim();
  const result: ParsedLayerName = {
    raw,
    displayName: raw,
    bareName: raw,
    ignored: false,
    keep: false,
    modifiers: [],
    unique: false,
    noCrop: false,
    asImage: false,
    merge: false,
  };

  if (raw.startsWith("//") || raw.startsWith("!")) {
    result.ignored = true;
    result.ignoreReason = raw.startsWith("//") ? "注释层（//）" : "显式忽略（!）";
    return result;
  }

  let name = raw;

  // @修饰：可以有多个，空格分隔或紧跟名字
  name = name.replace(/\s*@([^\s@#=]+(?:=[^\s@#]+)?)/g, (_, modifier: string) => {
    result.modifiers.push(modifier.toLowerCase());
    return " ";
  });

  // =引用（一期不支持，只记录）
  // 只认英文资源名，避免把“积分币=投”这类中文命名误判成引用
  name = name.replace(/\s*=\s*([A-Za-z][A-Za-z0-9_\-./]*)\s*$/, (_, reference: string) => {
    result.reference = reference;
    return "";
  });

  // #九宫格：#20 / #20,30 / #10,20,10,20（上,右,下,左，同 CSS）
  const sliceMatch = /\s*#\s*([^#]*)$/.exec(name);
  if (sliceMatch) {
    name = name.slice(0, sliceMatch.index);
    const parsed = parseSlice(sliceMatch[1] ?? "");
    if (typeof parsed === "string") result.sliceError = parsed;
    else result.slice = parsed;
  }

  name = name.replace(/\s+/g, " ").trim();
  let lower = name.toLowerCase();
  if (lower.startsWith("keep_")) {
    result.keep = true;
    name = name.slice(5);
    lower = name.toLowerCase();
  }

  for (const prefix of IGNORED_PREFIXES) {
    if (lower.startsWith(`${prefix}_`)) {
      result.ignored = true;
      result.ignoreReason = `${prefix}_ 前缀`;
    }
  }

  let bare = name;
  const prefixMatch = /^([a-z]+(?:_(?:grid|h|v))?)_/i.exec(name);
  if (prefixMatch) {
    const prefix = (prefixMatch[1] ?? "").toLowerCase();
    const supported = SUPPORTED_PREFIXES[prefix];
    if (supported) {
      result.role = supported;
      bare = name.slice(prefixMatch[0].length);
    } else if (UNSUPPORTED_PREFIXES.includes(prefix)) {
      result.unsupportedPrefix = prefix;
      bare = name.slice(prefixMatch[0].length);
    }
  }

  // 只写了 # 没写 sp_ 也按九宫格处理
  if (!result.role && (result.slice || result.sliceError)) result.role = "sliced";

  for (const modifier of result.modifiers) {
    if (modifier === "unique") result.unique = true;
    else if (modifier === "nocrop") result.noCrop = true;
    else if (modifier === "img") result.asImage = true;
    else if (modifier === "merge") result.merge = true;
    else if (modifier.startsWith("merge=")) { const into = rawModifier(raw, modifier); if (into) result.mergeInto = into; }
    else if (modifier.startsWith("fnt=") || modifier.startsWith("font=")) {
      result.fontRef = modifier.slice(modifier.indexOf("=") + 1);
    }
  }

  const stateName = lower as ButtonStateRole;
  if (STATE_NAMES.includes(stateName)) result.stateRole = stateName;

  result.displayName = name || raw || "Layer";
  result.bareName = bare.trim() || result.displayName;
  return result;
}

/** 修饰统一转成小写匹配，但 @merge=名字 的名字要保留原样（中文、大小写）。 */
function rawModifier(raw: string, lowered: string): string {
  const key = `@${lowered.slice(0, lowered.indexOf("=") + 1)}`;
  const start = raw.toLowerCase().indexOf(key);
  if (start < 0) return lowered.slice(key.length - 1);
  const rest = raw.slice(start + key.length);
  const end = rest.search(/[\s@#]/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

/** 返回解析好的边距，或者错误原因。 */
export function parseSlice(text: string): UiSlice | string {
  const parts = text.split(/[,，\s]+/).filter(Boolean);
  const numbers = parts.map((part) => Number(part));
  if (parts.length === 0 || numbers.some((value) => !Number.isInteger(value) || value < 0)) {
    return `九宫格参数“#${text}”不是非负整数`;
  }
  const [a = 0, b = a, c = a, d = b] = numbers;
  if (numbers.length === 1) return { top: a, right: a, bottom: a, left: a };
  if (numbers.length === 2) return { top: a, right: b, bottom: a, left: b };
  if (numbers.length === 4) return { top: a, right: b, bottom: c, left: d };
  return `九宫格参数“#${text}”只能写 1、2 或 4 个数`;
}

export function unknownModifiers(parsed: ParsedLayerName): string[] {
  return parsed.modifiers.filter((modifier) => !KNOWN_MODIFIERS.has(modifier) && !/^(fnt|font|merge)=/.test(modifier));
}

const GLYPH_ALIASES: Record<string, string> = {
  space: " ",
  dot: ".",
  comma: ",",
  colon: ":",
  slash: "/",
  percent: "%",
  plus: "+",
  minus: "-",
  x: "x",
};

/** fnt_ 组里的子图层名 → 字符；不是单个字符时返回 undefined。 */
export function glyphChar(layerName: string): string | undefined {
  const name = layerName.trim();
  const chars = Array.from(name);
  if (chars.length === 1) return chars[0];
  const alias = GLYPH_ALIASES[name.toLowerCase()];
  if (alias) return alias;
  return undefined;
}
