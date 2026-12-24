import { deserializeProject, type UiNode, type UiTextStyle } from "@cocos-ui-studio/uiir";
import { assetPath, createId, safeFileStem, type StudioAsset } from "../model";
import { parseFairyGuiComponentXmlToUiir } from "./fairygui";
import { UNREAL_UMG_FORMAT, parseUnrealT3dToUiir, parseUnrealUmgSpecToUiir } from "./unreal";
import { parseHexColor, parseXml, rasterizeShapePng, unescapeXml } from "./xml";

export type CodeImportFormat = "auto" | "html" | "svg" | "fairygui" | "unreal" | "uiir";

export type CodeImportResult = {
  format: Exclude<CodeImportFormat, "auto">;
  name: string;
  nodes: UiNode[];
  assets: StudioAsset[];
  canvas?: { width: number; height: number };
  warnings: string[];
};

export const CODE_SAMPLES: Record<Exclude<CodeImportFormat, "auto" | "fairygui" | "unreal">, { label: string; code: string }> = {
  html: {
    label: "HTML 登录卡片",
    code: `<style>
  .card { width: 420px; padding: 28px; gap: 16px; background: #1e293b; border-radius: 18px; border: 1px solid #475569; }
  .title { font-size: 26px; font-weight: bold; color: #f8fafc; }
  .desc { font-size: 15px; color: #cbd5e1; height: 42px; }
  .actions { display: flex; flex-direction: row; gap: 12px; height: 48px; }
  .btn-primary { width: 176px; height: 48px; background: #d97757; border-radius: 10px; color: #ffffff; font-size: 16px; font-weight: bold; }
  .btn-ghost { width: 176px; height: 48px; background: #334155; border-radius: 10px; color: #e2e8f0; font-size: 15px; }
</style>
<div class="card">
  <h2 class="title">每日签到奖励</h2>
  <p class="desc">连续登录即可领取星港金币与抽卡券。</p>
  <div class="actions">
    <button class="btn-primary">立即领取</button>
    <button class="btn-ghost">稍后再看</button>
  </div>
</div>`,
  },
  svg: {
    label: "SVG 徽章图标",
    code: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#d97706"/>
    </linearGradient>
  </defs>
  <rect x="12" y="12" width="136" height="136" rx="28" fill="url(#g)" stroke="#fef3c7" stroke-width="6"/>
  <polygon points="80,34 94,64 128,68 102,91 109,124 80,107 51,124 58,91 32,68 66,64" fill="#fffbeb"/>
</svg>`,
  },
  uiir: {
    label: "UIIR JSON 片段",
    code: JSON.stringify(
      {
        format: "cocos-ui-studio/uiir",
        version: 2,
        name: "CodeSnippetPanel",
        canvas: { width: 1280, height: 720, backgroundColor: "#1f2937" },
        assets: [],
        root: {
          id: "root_demo",
          name: "Canvas",
          kind: "container",
          frame: { x: 0, y: 0, width: 1280, height: 720 },
          visible: true,
          opacity: 1,
          source: "manual",
          children: [
            {
              id: "node_panel",
              name: "RewardDialog",
              kind: "container",
              frame: { x: 390, y: 210, width: 500, height: 300 },
              visible: true,
              opacity: 1,
              source: "manual",
              children: [
                {
                  id: "node_title",
                  name: "lbl_title",
                  kind: "text",
                  frame: { x: 430, y: 244, width: 420, height: 48 },
                  visible: true,
                  opacity: 1,
                  source: "manual",
                  text: "欢迎来到 Studio",
                  textStyle: { fontSize: 30, color: "#ffffff", horizontalAlign: "center", verticalAlign: "center", bold: true },
                  children: [],
                },
                {
                  id: "node_btn",
                  name: "btn_confirm",
                  kind: "button",
                  frame: { x: 540, y: 410, width: 200, height: 58 },
                  visible: true,
                  opacity: 1,
                  source: "manual",
                  text: "确认",
                  textStyle: { fontSize: 22, color: "#ffffff", horizontalAlign: "center", verticalAlign: "center", bold: true },
                  children: [],
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
  },
};

export function detectCodeFormat(raw: string): Exclude<CodeImportFormat, "auto"> {
  const trimmed = raw.replace(/^\uFEFF/, "").replace(/^(?:\s|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|\/\/[^\n]*\n)*/, "");
  if (trimmed.startsWith("{")) {
    return trimmed.includes(`"${UNREAL_UMG_FORMAT}"`) ? "unreal" : "uiir";
  }
  if (/^Begin\s+Object\s+Class=\/Script\/UMG\./i.test(trimmed)) return "unreal";
  if (/^<svg(?=[\s/>])/i.test(trimmed)) return "svg";
  if (/^<component(?=[\s/>])/i.test(trimmed) && /(?:\bsize\s*=|<displayList(?=[\s/>]))/i.test(trimmed)) return "fairygui";
  return "html";
}

function makePreviewUrl(blob: Blob): string | undefined {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(blob);
  }
  return undefined;
}

/* ==========================================================================
   1. UIIR JSON 导入（重生成节点 ID，避免重复插入冲突）
   ========================================================================== */

function importUiirCode(raw: string, availableAssets: readonly StudioAsset[]): CodeImportResult {
  const project = deserializeProject(raw);
  const availableByPath = new Map(availableAssets.map((asset) => [asset.relativePath, asset]));
  const assetIdMap = new Map<string, string>();
  for (const asset of project.assets) {
    const available = availableByPath.get(asset.relativePath);
    if (!available?.blob || available.mimeType !== asset.mimeType || (available.kind ?? "image") !== (asset.kind ?? "image")) continue;
    if (asset.contentHash && available.contentHash !== asset.contentHash) continue;
    if (asset.texturePath && (!available.textureBlob || available.texturePath !== asset.texturePath)) continue;
    if (asset.textureHash && available.textureHash !== asset.textureHash) continue;
    assetIdMap.set(asset.id, available.id);
  }

  const remapAsset = (id?: string) => id ? assetIdMap.get(id) : undefined;
  const remapNode = ({ assetId, textStyle, buttonStates, children, ...node }: UiNode): UiNode => {
    const mappedAssetId = remapAsset(assetId);
    const pressedAssetId = remapAsset(buttonStates?.pressedAssetId);
    const hoverAssetId = remapAsset(buttonStates?.hoverAssetId);
    const disabledAssetId = remapAsset(buttonStates?.disabledAssetId);
    return {
      ...node,
      id: createId("node"),
      ...(mappedAssetId ? { assetId: mappedAssetId } : {}),
      ...(textStyle ? { textStyle: { ...textStyle, fontAssetId: remapAsset(textStyle.fontAssetId) } } : {}),
      ...(pressedAssetId || hoverAssetId || disabledAssetId ? { buttonStates: { pressedAssetId, hoverAssetId, disabledAssetId } } : {}),
      children: children.map(remapNode),
    };
  };

  return {
    format: "uiir",
    name: project.name,
    nodes: project.root.children.map(remapNode),
    assets: [],
    canvas: { width: project.canvas.width, height: project.canvas.height },
    warnings: assetIdMap.size < project.assets.length
      ? ["部分资源文件不在当前项目中，已保留节点，可重新关联图片或字体"]
      : [],
  };
}

/* ==========================================================================
   2. SVG 导入
   ========================================================================== */

function parseSvgDimensions(raw: string): { width: number; height: number; name?: string } {
  const xml = parseXml(raw);
  const attrs = xml?.tag.toLowerCase() === "svg" ? xml.attrs : {};
  const num = (val?: string): number | undefined => {
    if (!val) return undefined;
    const n = Number.parseFloat(val);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
  };
  let width = num(attrs.width);
  let height = num(attrs.height);
  if ((!width || !height) && attrs.viewBox) {
    const parts = attrs.viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      width ??= Math.max(16, Math.round(parts[2]!));
      height ??= Math.max(16, Math.round(parts[3]!));
    }
  }
  return {
    width: Math.max(16, Math.min(2048, width ?? 240)),
    height: Math.max(16, Math.min(2048, height ?? 240)),
    name: attrs.id || attrs["aria-label"],
  };
}

function importSvgCode(raw: string, fallbackName = "SvgGraphic"): CodeImportResult {
  const dims = parseSvgDimensions(raw);
  const name = safeFileStem(dims.name || fallbackName);
  const assetId = createId("asset");
  const fileName = `${name}.svg`;
  const blob = new Blob([raw], { type: "image/svg+xml" });
  const previewUrl = makePreviewUrl(blob);
  const asset: StudioAsset = {
    id: assetId,
    fileName,
    relativePath: assetPath(fileName, assetId),
    mimeType: "image/svg+xml",
    width: dims.width,
    height: dims.height,
    source: "manual",
    kind: "image",
    blob,
    ...(previewUrl ? { previewUrl } : {}),
  };
  const node: UiNode = {
    id: createId("node"),
    name,
    kind: "image",
    frame: { x: 80, y: 80, width: dims.width, height: dims.height },
    visible: true,
    opacity: 1,
    source: "manual",
    assetId,
    children: [],
  };
  return {
    format: "svg",
    name,
    nodes: [node],
    assets: [asset],
    warnings: [],
  };
}

/* ==========================================================================
   3. HTML + CSS 纯 TS 解析与布局转节点
   ========================================================================== */

type HtmlElement = {
  tag: string;
  attrs: Record<string, string>;
  classes: string[];
  id?: string;
  children: Array<HtmlElement | string>;
};

type CssRule = {
  selector: string;
  specificity: number;
  props: Record<string, string>;
};

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const SKIP_TAGS = new Set(["script", "style", "head", "meta", "link", "title", "noscript"]);
const TEXT_LEAF_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "label", "a", "strong", "b", "em", "small"]);

function parseStyleDeclarations(block: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const decl of block.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const key = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (key && val) props[key] = val;
  }
  return props;
}

function parseCssBlocks(rawHtml: string): CssRule[] {
  const rules: CssRule[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = styleRe.exec(rawHtml)) !== null) {
    const cssText = (match[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = ruleRe.exec(cssText)) !== null) {
      const selectors = (rm[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const props = parseStyleDeclarations(rm[2] ?? "");
      if (Object.keys(props).length === 0) continue;
      for (const selector of selectors) {
        const lastPart = selector.split(/\s+/).at(-1) ?? selector;
        const specificity = lastPart.startsWith("#") ? 100 : lastPart.startsWith(".") ? 10 : lastPart === "*" ? 0 : 1;
        rules.push({ selector: lastPart, specificity, props });
      }
    }
  }
  return rules;
}

function parseHtmlAttrs(raw: string): { attrs: Record<string, string>; selfClosing: boolean } {
  const trimmed = raw.trimEnd();
  const selfClosing = trimmed.endsWith("/");
  const clean = selfClosing ? trimmed.slice(0, -1) : trimmed;
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    const k = match[1]!.toLowerCase();
    const v = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[k] = unescapeXml(v);
  }
  return { attrs, selfClosing };
}

function parseHtmlTree(rawHtml: string): HtmlElement[] {
  let src = rawHtml
    .replace(/^\uFEFF/, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(src);
  if (bodyMatch?.[1]) src = bodyMatch[1];

  const roots: HtmlElement[] = [];
  const stack: HtmlElement[] = [];
  let pos = 0;

  while (pos < src.length) {
    const lt = src.indexOf("<", pos);
    if (lt === -1) {
      const text = unescapeXml(src.slice(pos)).replace(/\s+/g, " ").trim();
      if (text && stack.length > 0) stack[stack.length - 1]!.children.push(text);
      break;
    }
    if (lt > pos) {
      const text = unescapeXml(src.slice(pos, lt)).replace(/\s+/g, " ").trim();
      if (text && stack.length > 0) stack[stack.length - 1]!.children.push(text);
    }
    let gt = -1;
    let quote: string | null = null;
    for (let i = lt + 1; i < src.length; i += 1) {
      const ch = src[i]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = i;
        break;
      }
    }
    if (gt === -1) break;
    const rawTag = src.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!rawTag || rawTag.startsWith("!")) continue;

    if (rawTag.startsWith("/")) {
      const closeTag = rawTag.slice(1).trim().toLowerCase();
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]!.tag === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const m = /^([A-Za-z][\w:-]*)([\s\S]*)$/.exec(rawTag);
    if (!m) continue;
    const tag = m[1]!.toLowerCase();
    const { attrs, selfClosing } = parseHtmlAttrs(m[2] ?? "");
    if (SKIP_TAGS.has(tag)) continue;

    const classes = (attrs.class ?? "").split(/\s+/).filter(Boolean);
    const el: HtmlElement = {
      tag,
      attrs,
      classes,
      ...(attrs.id ? { id: attrs.id } : {}),
      children: [],
    };
    if (stack.length > 0) stack[stack.length - 1]!.children.push(el);
    else roots.push(el);
    if (!selfClosing && !VOID_TAGS.has(tag)) stack.push(el);
  }
  return roots;
}

function resolveElementStyle(el: HtmlElement, rules: CssRule[]): Record<string, string> {
  const matched: Array<{ spec: number; order: number; props: Record<string, string> }> = [];
  rules.forEach((rule, idx) => {
    const sel = rule.selector;
    const hit =
      sel === "*" ||
      (sel.startsWith("#") && el.id === sel.slice(1)) ||
      (sel.startsWith(".") && el.classes.includes(sel.slice(1))) ||
      sel === el.tag;
    if (hit) matched.push({ spec: rule.specificity, order: idx, props: rule.props });
  });
  matched.sort((a, b) => (a.spec - b.spec) || (a.order - b.order));
  const out: Record<string, string> = {};
  for (const item of matched) Object.assign(out, item.props);
  if (el.attrs.style) Object.assign(out, parseStyleDeclarations(el.attrs.style));
  return out;
}

function parsePx(val: string | undefined): number | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (/^-?[0-9.]+(px)?$/i.test(trimmed)) {
    const n = Number.parseFloat(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function parsePadding(raw: string | undefined): { top: number; right: number; bottom: number; left: number } {
  if (!raw) return { top: 0, right: 0, bottom: 0, left: 0 };
  const nums = raw.trim().split(/\s+/).map((part) => parsePx(part) ?? 0);
  if (nums.length === 1) return { top: nums[0]!, right: nums[0]!, bottom: nums[0]!, left: nums[0]! };
  if (nums.length === 2) return { top: nums[0]!, right: nums[1]!, bottom: nums[0]!, left: nums[1]! };
  if (nums.length === 3) return { top: nums[0]!, right: nums[1]!, bottom: nums[2]!, left: nums[1]! };
  return { top: nums[0] ?? 0, right: nums[1] ?? 0, bottom: nums[2] ?? 0, left: nums[3] ?? 0 };
}

function extractColorFromBackground(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "none" || trimmed === "transparent") return undefined;
  const colorMatch = /(rgba?\([^)]+\)|#[0-9a-f]{3,8})/i.exec(trimmed);
  return colorMatch?.[1] ?? trimmed;
}

function extractBorder(raw: string | undefined): { width: number; color: string } | undefined {
  if (!raw || raw.trim() === "none") return undefined;
  const wMatch = /([0-9.]+)px/i.exec(raw);
  const cMatch = /(rgba?\([^)]+\)|#[0-9a-f]{3,8})/i.exec(raw);
  if (!cMatch?.[1]) return undefined;
  return { width: wMatch ? Math.max(1, Number.parseFloat(wMatch[1]!)) : 1, color: cMatch[1] };
}

function collectPlainText(el: HtmlElement): string {
  const parts: string[] = [];
  for (const child of el.children) {
    if (typeof child === "string") parts.push(child);
    else parts.push(collectPlainText(child));
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function dataUrlToBlob(src: string): { blob: Blob; mimeType: string; ext: string } | undefined {
  const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src.trim());
  if (!m) return undefined;
  const mimeType = m[1]!.toLowerCase();
  const base64 = m[2]!.replace(/\s+/g, "");
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const ext = mimeType.includes("jpeg") ? "jpg" : mimeType.includes("webp") ? "webp" : mimeType.includes("svg") ? "svg" : "png";
    return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType }), mimeType, ext };
  } catch {
    return undefined;
  }
}

async function importHtmlCode(raw: string, fallbackName = "HtmlImport"): Promise<CodeImportResult> {
  const rules = parseCssBlocks(raw);
  const roots = parseHtmlTree(raw);
  if (roots.length === 0) {
    throw new Error("未能从 HTML 片段里解析出任何元素");
  }

  const assets: StudioAsset[] = [];
  const warnings: string[] = [];
  let seq = 0;

  const makeBoxAsset = async (
    label: string,
    width: number,
    height: number,
    bgColorRaw: string | undefined,
    borderRaw: string | undefined,
    radius: number,
  ): Promise<string | undefined> => {
    const bgParsed = bgColorRaw ? parseHexColor(bgColorRaw, "#000000") : undefined;
    const border = extractBorder(borderRaw);
    const borderParsed = border ? parseHexColor(border.color, "#94a3b8") : undefined;
    if ((!bgParsed || bgParsed.alpha <= 0) && (!borderParsed || borderParsed.alpha <= 0)) return undefined;

    const { bytes, width: rw, height: rh } = await rasterizeShapePng({
      kind: "rect",
      width,
      height,
      ...(bgParsed && bgParsed.alpha > 0 ? { fill: { r: bgParsed.r, g: bgParsed.g, b: bgParsed.b, a: bgParsed.alpha } } : {}),
      ...(border && borderParsed && borderParsed.alpha > 0
        ? { stroke: { r: borderParsed.r, g: borderParsed.g, b: borderParsed.b, a: borderParsed.alpha, width: border.width } }
        : {}),
      radius,
    });
    const id = createId("asset");
    const fileName = `${safeFileStem(label)}-${++seq}.png`;
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/png" });
    const previewUrl = makePreviewUrl(blob);
    assets.push({
      id,
      fileName,
      relativePath: assetPath(fileName, id),
      mimeType: "image/png",
      width: rw,
      height: rh,
      source: "manual",
      kind: "image",
      blob,
      ...(previewUrl ? { previewUrl } : {}),
    });
    return id;
  };

  type BuiltBox = { node: UiNode };

  const buildElement = async (
    el: HtmlElement,
    originX: number,
    originY: number,
    availWidth: number,
  ): Promise<BuiltBox> => {
    const css = resolveElementStyle(el, rules);
    const visible = css.display !== "none" && css.visibility !== "hidden";
    const opacity = css.opacity !== undefined && Number.isFinite(Number(css.opacity))
      ? Math.max(0, Math.min(1, Number(css.opacity)))
      : 1;
    const pad = parsePadding(css.padding);
    const gap = parsePx(css.gap) ?? 10;
    const isFlex = css.display === "flex" || css.display === "inline-flex";
    const isRow = isFlex && !(css["flex-direction"] ?? "row").startsWith("column");
    const radius = parsePx(css["border-radius"]) ?? (el.tag === "button" || el.classes.some((c) => /^btn/i.test(c)) ? 8 : 0);
    const bgColor = extractColorFromBackground(css["background-color"] ?? css.background);
    const borderSpec = css.border;

    const rawName = el.id || el.classes[0] || el.tag;
    const fontSize = Math.max(12, Math.round(parsePx(css["font-size"]) ?? (el.tag === "h1" ? 32 : el.tag === "h2" ? 26 : el.tag === "h3" ? 22 : 16)));
    const textColor = parseHexColor(css.color, el.tag === "button" ? "#ffffff" : "#f8fafc").hex;
    const bold = css["font-weight"] === "bold" || Number(css["font-weight"]) >= 600 || el.tag.startsWith("h");
    const italic = css["font-style"] === "italic";
    const align = css["text-align"] === "center" || css["text-align"] === "right" ? css["text-align"] : (el.tag === "button" ? "center" : "left");
    const textStyle: UiTextStyle = {
      fontSize,
      color: textColor,
      horizontalAlign: align,
      verticalAlign: "center",
      ...(bold ? { bold: true } : {}),
      ...(italic ? { italic: true } : {}),
    };

    const explicitLeft = parsePx(css.left ?? css.x);
    const explicitTop = parsePx(css.top ?? css.y);
    const x = Math.round(explicitLeft ?? originX);
    const y = Math.round(explicitTop ?? originY);

    const elemChildren = el.children.filter((c): c is HtmlElement => typeof c !== "string");
    const textContent = collectPlainText(el);

    const isButton = el.tag === "button" || el.classes.some((c) => /^btn(-|$)/i.test(c) || c === "button");
    if (isButton) {
      const w = Math.max(48, Math.round(parsePx(css.width) ?? Math.min(availWidth, Math.max(120, textContent.length * fontSize + 40))));
      const h = Math.max(28, Math.round(parsePx(css.height) ?? Math.max(40, fontSize + 22)));
      const assetId = await makeBoxAsset(rawName, w, h, bgColor ?? "#d97757", borderSpec, radius);
      return {
        node: {
          id: createId("node"),
          name: rawName,
          kind: "button",
          frame: { x, y, width: w, height: h },
          visible,
          opacity,
          source: "manual",
          ...(assetId ? { assetId } : {}),
          text: textContent || "按钮",
          textStyle,
          children: [],
        },
      };
    }

    if (el.tag === "img") {
      const w = Math.max(16, Math.round(parsePx(css.width) ?? parsePx(el.attrs.width) ?? 160));
      const h = Math.max(16, Math.round(parsePx(css.height) ?? parsePx(el.attrs.height) ?? 120));
      let assetId: string | undefined;
      const decoded = el.attrs.src ? dataUrlToBlob(el.attrs.src) : undefined;
      if (decoded) {
        const aid = createId("asset");
        const fn = `${safeFileStem(el.attrs.alt || rawName)}.${decoded.ext}`;
        const previewUrl = makePreviewUrl(decoded.blob);
        assets.push({
          id: aid,
          fileName: fn,
          relativePath: assetPath(fn, aid),
          mimeType: decoded.mimeType,
          width: w,
          height: h,
          source: "manual",
          kind: "image",
          blob: decoded.blob,
          ...(previewUrl ? { previewUrl } : {}),
        });
        assetId = aid;
      } else if (el.attrs.src) {
        warnings.push(`<img>「${el.attrs.alt || el.attrs.src}」为外链图片，已保留占位图片框（可稍后替换贴图）`);
      }
      return {
        node: {
          id: createId("node"),
          name: el.attrs.alt || rawName,
          kind: "image",
          frame: { x, y, width: w, height: h },
          visible,
          opacity,
          source: "manual",
          ...(assetId ? { assetId } : {}),
          children: [],
        },
      };
    }

    const isTextLeaf = elemChildren.length === 0 && (TEXT_LEAF_TAGS.has(el.tag) || Boolean(textContent));
    if (isTextLeaf && elemChildren.length === 0 && textContent) {
      const w = Math.max(24, Math.round(parsePx(css.width) ?? Math.max(80, availWidth)));
      const h = Math.max(20, Math.round(parsePx(css.height) ?? Math.max(fontSize * 1.4, 28)));
      const hasCardBg = Boolean(bgColor || borderSpec);
      if (!hasCardBg) {
        return {
          node: {
            id: createId("node"),
            name: rawName,
            kind: "text",
            frame: { x, y, width: w, height: h },
            visible,
            opacity,
            source: "manual",
            text: textContent,
            textStyle,
            children: [],
          },
        };
      }
      const assetId = await makeBoxAsset(`${rawName}_bg`, w, h, bgColor, borderSpec, radius);
      const children: UiNode[] = [];
      if (assetId) {
        children.push({
          id: createId("node"),
          name: `${rawName}_bg`,
          kind: "image",
          frame: { x, y, width: w, height: h },
          visible: true,
          opacity: 1,
          source: "manual",
          assetId,
          children: [],
        });
      }
      children.push({
        id: createId("node"),
        name: `${rawName}_text`,
        kind: "text",
        frame: { x: x + pad.left, y: y + pad.top, width: Math.max(16, w - pad.left - pad.right), height: Math.max(16, h - pad.top - pad.bottom) },
        visible: true,
        opacity: 1,
        source: "manual",
        text: textContent,
        textStyle,
        children: [],
      });
      return {
        node: {
          id: createId("node"),
          name: rawName,
          kind: "container",
          frame: { x, y, width: w, height: h },
          visible,
          opacity,
          source: "manual",
          children,
        },
      };
    }

    // 容器节点：先排版子节点，再按需生成容器背景图
    const ownWidth = Math.max(60, Math.round(parsePx(css.width) ?? availWidth));
    const innerWidth = Math.max(32, ownWidth - pad.left - pad.right);
    let cursorX = x + pad.left;
    let cursorY = y + pad.top;
    let maxRight = cursorX;
    let maxBottom = cursorY;
    const childNodes: UiNode[] = [];

    for (let i = 0; i < elemChildren.length; i += 1) {
      const child = elemChildren[i]!;
      const built = await buildElement(
        child,
        isRow ? cursorX : x + pad.left,
        isRow ? y + pad.top : cursorY,
        isRow ? Math.max(80, Math.floor((innerWidth - gap * Math.max(0, elemChildren.length - 1)) / Math.max(1, elemChildren.length))) : innerWidth,
      );
      childNodes.push(built.node);
      maxRight = Math.max(maxRight, built.node.frame.x + built.node.frame.width);
      maxBottom = Math.max(maxBottom, built.node.frame.y + built.node.frame.height);
      if (isRow) cursorX = built.node.frame.x + built.node.frame.width + gap;
      else cursorY = built.node.frame.y + built.node.frame.height + gap;
    }

    const explicitH = parsePx(css.height);
    const computedH = childNodes.length > 0 ? Math.max(40, maxBottom - y + pad.bottom) : 80;
    const ownHeight = Math.max(24, Math.round(explicitH ?? computedH));

    const bgAssetId = await makeBoxAsset(`${rawName}_bg`, ownWidth, ownHeight, bgColor, borderSpec, radius);
    if (bgAssetId) {
      childNodes.unshift({
        id: createId("node"),
        name: `${rawName}_bg`,
        kind: "image",
        frame: { x, y, width: ownWidth, height: ownHeight },
        visible: true,
        opacity: 1,
        source: "manual",
        assetId: bgAssetId,
        children: [],
      });
    }

    return {
      node: {
        id: createId("node"),
        name: rawName,
        kind: "container",
        frame: { x, y, width: ownWidth, height: ownHeight },
        visible,
        opacity,
        source: "manual",
        children: childNodes,
      },
    };
  };

  const nodes: UiNode[] = [];
  let topY = 80;
  for (const rootEl of roots) {
    const built = await buildElement(rootEl, 80, topY, 440);
    nodes.push(built.node);
    topY = built.node.frame.y + built.node.frame.height + 20;
  }

  return {
    format: "html",
    name: safeFileStem(nodes[0]?.name || fallbackName),
    nodes,
    assets,
    warnings,
  };
}

/**
 * 解析粘贴或导入的 UI 代码（HTML+CSS / SVG / FairyGUI XML / UIIR JSON）为画布节点与资源。
 */
export async function importCodeSnippet(
  raw: string,
  format: CodeImportFormat = "auto",
  fallbackName = "ImportedCode",
  availableAssets: readonly StudioAsset[] = [],
): Promise<CodeImportResult> {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error("请先粘贴或选择要导入的代码");
  const picked = format === "auto" ? detectCodeFormat(trimmed) : format;

  if (picked === "uiir") return importUiirCode(trimmed, availableAssets);
  if (picked === "svg") return importSvgCode(trimmed, fallbackName);
  if (picked === "unreal") {
    const parsed = trimmed.startsWith("{")
      ? parseUnrealUmgSpecToUiir(trimmed, new Map(), fallbackName)
      : parseUnrealT3dToUiir(trimmed, new Map(), fallbackName);
    return {
      format: "unreal",
      name: parsed.uiir.name,
      nodes: parsed.uiir.root.children,
      assets: parsed.uiir.assets.map((a) => ({ ...a })),
      canvas: { width: parsed.uiir.canvas.width, height: parsed.uiir.canvas.height },
      warnings: parsed.warnings,
    };
  }
  if (picked === "fairygui") {
    const parsed = await parseFairyGuiComponentXmlToUiir(trimmed, new Map(), new Map(), fallbackName);
    return {
      format: "fairygui",
      name: parsed.uiir.name,
      nodes: parsed.uiir.root.children,
      assets: parsed.assets,
      canvas: { width: parsed.uiir.canvas.width, height: parsed.uiir.canvas.height },
      warnings: parsed.warnings,
    };
  }
  return importHtmlCode(trimmed, fallbackName);
}
