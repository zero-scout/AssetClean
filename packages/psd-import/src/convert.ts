import type { Color, Layer, ParagraphStyle, Psd, TextStyle, UnitsValue } from "ag-psd";
import {
  UIIR_FORMAT,
  UIIR_VERSION,
  assertValidProject,
  type Rect,
  type UiAsset,
  type UiButtonStates,
  type UiNode,
  type UiProject,
  type UiSlice,
  type UiTextStyle,
} from "@cocos-ui-studio/uiir";
import { buildBitmapFont, type GlyphInput } from "./bmfont.js";
import { EFFECT_NAMES, SUPPORTED_BLENDS, applyEffects, applyMasks, clipTo, compositeItems, enabledEffectKeys, ownLayerMasks, trimPlaced, type CompositeItem, type MaskSource, type PlacedImage } from "./effects.js";
import { sha256Hex, stableId } from "./hash.js";
import { glyphChar, parseLayerName, unknownModifiers, type ParsedLayerName } from "./naming.js";
import { alphaBounds, crop, pixelKey, toRgba8, type Rgba } from "./pixels.js";
import { encodePngFast } from "./png.js";

export interface PackageFile {
  relativePath: string;
  bytes: Uint8Array;
  mimeType: string;
}

export interface ConvertStats {
  nodes: number;
  images: number;
  reusedImages: number;
  trimmedImages: number;
  textLayers: number;
  textAsImage: number;
  buttons: number;
  slicedImages: number;
  bitmapFonts: number;
  masksApplied: number;
  effectsBaked: number;
  clippedLayers: number;
  mergedGroups: number;
  mergedLayers: number;
  ignoredLayers: number;
  hiddenSkipped: number;
  emptySkipped: number;
}

export interface PendingPngImage {
  relativePath: string;
  width: number;
  height: number;
  data: Uint8Array;
  assetId: string;
  slot: "blob" | "texture";
}

export interface ConvertResult {
  project: UiProject;
  files: PackageFile[];
  warnings: string[];
  stats: ConvertStats;
  /** 仅在 `deferPngEncode: true` 时返回待后台编码为压缩 PNG 的原始 RGBA 图层/位图字体图集。 */
  pendingPngs?: PendingPngImage[];
}

export interface ConvertOptions {
  /** 项目名；决定 Cocos 里的目录和 Prefab 名。同名再次导入会更新同一个 Prefab。 */
  name?: string;
  /** 隐藏图层也生成节点（默认只有 keep_ 前缀的隐藏层才生成）。 */
  keepHidden?: boolean;
  backgroundColor?: string;
  /**
   * 导入规则：不改 PSD 也能改图层名。键是图层路径（组名/图层名，按 Photoshop 图层面板从上往下数，
   * 同级重名用“名字#2”区分）；值以 @ 开头表示追加修饰（例如 "@merge"），否则整个替换成新名字（例如 "btn_roll"）。
   */
  layerNames?: Record<string, string>;
  /**
   * 延迟 PNG 编码：跳过转换期同步 PNG 压缩，把待编码 RGBA 像素返回到 `pendingPngs`，
   * 供浏览器端先用零压缩存储块 PNG 秒开预览，再在后台 Worker 池完成最终压缩与哈希回填。默认 false。
   */
  deferPngEncode?: boolean;
}

/** 超过这个边长的图片在部分低端机上超出 GPU 最大纹理尺寸。 */
const MAX_TEXTURE_SIDE = 2048;

interface ImageEntry {
  asset: UiAsset;
  /** 原始 RGBA 像素的 SHA-256 哈希，用于去重且立即释放未压缩 Rgba 缓冲（AUDIT-P2-19）。 */
  rawHash: string;
}

type Placed = PlacedImage;

interface LayerContext {
  /** 祖先图层组的蒙版。 */
  masks: MaskSource[];
  /** 剪贴蒙版的基底（已应用蒙版、未加样式）。 */
  clipBase?: Placed;
}

interface Rendered {
  placed?: Placed;
  /** 已应用蒙版、未加样式的像素，作为上方剪贴图层的基底。 */
  base?: Placed;
}

/**
 * PSD（需用 readPsd(buffer, { useImageData: true }) 读取）→ UIIR v2 + 资源文件。
 * 同一份 PSD 每次转换得到同样的节点 id 和资源文件名。
 */
export async function convertPsd(psd: Psd, options: ConvertOptions = {}): Promise<ConvertResult> {
  const converter = new Converter(psd, options);
  return converter.run();
}

/** 参与转换的顶层图层：只有一个画板时去掉这层（画板是 Photoshop 的排版概念，不是界面节点）。 */
export function topLevelLayers(psd: Psd): { layers: Layer[]; artboards: number } {
  const layers = psd.children ?? [];
  const visible = layers.filter((layer) => !layer.hidden);
  const artboards = visible.filter((layer) => layer.artboard && layer.children);
  if (artboards.length === 1 && visible.length === 1) return { layers: artboards[0]?.children ?? [], artboards: 1 };
  return { layers, artboards: artboards.length };
}

export interface LayerOutlineItem {
  /** 导入规则用的图层路径：组名/图层名，同级重名写“名字#2”。 */
  path: string;
  kind: "group" | "text" | "image";
  hidden: boolean;
  /** 图层在画布上的范围（左上原点）；空图层没有。 */
  rect?: Rect;
}

/** 按 Photoshop 图层面板顺序（从上往下）列出图层路径，和导入规则的匹配方式一致。 */
export function outlineLayers(psd: Psd, limit = 500): { items: LayerOutlineItem[]; total: number } {
  const items: LayerOutlineItem[] = [];
  let total = 0;
  const walk = (layers: Layer[], parent: string) => {
    const counts = new Map<string, number>();
    for (const layer of [...layers].reverse()) {
      const raw = (layer.name ?? "").trim();
      const count = (counts.get(raw) ?? 0) + 1;
      counts.set(raw, count);
      const path = `${parent ? `${parent}/` : ""}${raw}${count > 1 ? `#${count}` : ""}`;
      total += 1;
      if (items.length < limit) {
        const width = Math.round((layer.right ?? 0) - (layer.left ?? 0));
        const height = Math.round((layer.bottom ?? 0) - (layer.top ?? 0));
        items.push({
          path,
          kind: layer.children ? "group" : layer.text ? "text" : "image",
          hidden: Boolean(layer.hidden),
          ...(width > 0 && height > 0 ? { rect: { x: Math.round(layer.left ?? 0), y: Math.round(layer.top ?? 0), width, height } } : {}),
        });
      }
      if (layer.children) walk(layer.children, path);
    }
  };
  walk(topLevelLayers(psd).layers, "");
  return { items, total };
}

class Converter {
  private readonly warnings: string[] = [];
  private readonly files: PackageFile[] = [];
  private readonly pendingPngs: PendingPngImage[] = [];
  private readonly pendingBuffers = new Set<ArrayBuffer>();
  private readonly assets: UiAsset[] = [];
  private readonly usedFileNames = new Set<string>();
  private readonly imagesByKey = new Map<string, ImageEntry[]>();
  private readonly fontsByName = new Map<string, UiAsset>();
  private readonly fontGlyphs = new Map<string, Set<number>>();
  private readonly fontGroups = new Set<Layer>();
  private readonly resolution: number;
  private readonly globalAngle: number;
  private readonly skippedEffects = new Map<string, string[]>();
  private readonly buttonCandidates: string[] = [];
  private readonly nameOverrides = new Map<Layer, string>();
  private readonly usedRules = new Set<string>();
  readonly stats: ConvertStats = {
    nodes: 0,
    images: 0,
    reusedImages: 0,
    trimmedImages: 0,
    textLayers: 0,
    textAsImage: 0,
    buttons: 0,
    slicedImages: 0,
    bitmapFonts: 0,
    masksApplied: 0,
    effectsBaked: 0,
    clippedLayers: 0,
    mergedGroups: 0,
    mergedLayers: 0,
    ignoredLayers: 0,
    hiddenSkipped: 0,
    emptySkipped: 0,
  };

  constructor(private readonly psd: Psd, private readonly options: ConvertOptions) {
    this.resolution = psd.imageResources?.resolutionInfo?.horizontalResolution || 72;
    this.globalAngle = psd.imageResources?.globalAngle ?? 120;
  }

  async run(): Promise<ConvertResult> {
    const width = Math.round(this.psd.width);
    const height = Math.round(this.psd.height);
    if (!(width > 0) || !(height > 0)) throw new Error("PSD 缺少可用画布尺寸，无法导入。");
    const name = safeName(this.options.name || "ui-project") || "ui-project";

    const { layers: topLayers, artboards } = topLevelLayers(this.psd);
    if (artboards > 1) {
      this.warnings.push(`PSD 有 ${artboards} 个画板，已各自作为一个容器导入；建议每个画板单独存成一个 PSD，对应一个 Prefab。`);
    }

    this.applyNameRules(topLayers, "");
    const unmatched = Object.keys(this.options.layerNames ?? {}).filter((key) => !this.usedRules.has(key));
    if (unmatched.length > 0) this.warnings.push(`导入规则里这些图层路径没找到：${unmatched.join("、")}（按 Photoshop 图层面板从上往下数，同级重名写“名字#2”）。`);

    await this.collectFonts(topLayers);
    const children = await this.convertLayers(topLayers, "", { masks: [] });

    if (children.length === 0) {
      const composite = toRgba8(this.psd.imageData);
      if (!composite) throw new Error("PSD 可以解析，但没有可导入的图层或合成图。请另存为 PNG 后导入。");
      const assetId = await this.addImage(composite, "psd_composite", { unique: true });
      children.push(this.makeNode("/psd_composite", "PSD 合成图", "image", { x: 0, y: 0, width, height }, { assetId }));
      this.warnings.push("没有读到可用图层，已退回整张合成图。");
    }

    if (this.buttonCandidates.length > 0) {
      this.warnings.push(`这些图层组看起来像按钮，但没有 btn_ 前缀，导入后不会有 Button 组件：${summarize(this.buttonCandidates)}。需要点击的请在组名前加 btn_。`);
    }
    for (const [label, names] of this.skippedEffects) {
      this.warnings.push(`${names.length} 个图层的“${label}”没有还原（Cocos 没有对应效果）：${summarize(names)}。需要的话请在 PS 里栅格化图层样式。`);
    }

    const root: UiNode = {
      id: "root",
      name,
      kind: "container",
      frame: { x: 0, y: 0, width, height },
      visible: true,
      opacity: 1,
      source: "psd",
      children,
    };
    const project: UiProject = {
      format: UIIR_FORMAT,
      version: UIIR_VERSION,
      name,
      canvas: { width, height, backgroundColor: this.options.backgroundColor ?? "#1f2937" },
      assets: this.assets,
      root,
    };
    assertValidProject(project);
    return {
      project,
      files: this.files,
      warnings: this.warnings,
      stats: this.stats,
      ...(this.options.deferPngEncode ? { pendingPngs: this.pendingPngs } : {}),
    };
  }

  // ---------- 位图字体 ----------

  private async collectFonts(layers: Layer[]): Promise<void> {
    for (const layer of layers) {
      const parsed = parseLayerName(this.nameOf(layer));
      if (parsed.ignored) continue;
      if (layer.children && parsed.role === "font") {
        this.fontGroups.add(layer);
        await this.buildFont(layer, parsed);
      } else if (layer.children) {
        await this.collectFonts(layer.children);
      }
    }
  }

  private async buildFont(group: Layer, parsed: ParsedLayerName): Promise<void> {
    let fontName = safeName(parsed.bareName) || "font";
    if (this.fontsByName.has(fontName.toLowerCase())) {
      this.warnings.push(`位图字体“${fontName}”重名，后一个改名为 ${fontName}_2。`);
      fontName = `${fontName}_2`;
    }
    const glyphs: GlyphInput[] = [];
    const seen = new Set<string>();
    for (const layer of group.children ?? []) {
      if (layer.hidden) {
        this.stats.hiddenSkipped += 1;
        continue;
      }
      const childName = parseLayerName(this.nameOf(layer));
      if (childName.ignored) continue;
      const char = glyphChar(childName.displayName);
      if (!char) {
        this.warnings.push(`位图字体“${fontName}”里的图层“${layer.name ?? ""}”不是单个字符，已跳过（可用 0-9、x、space、dot 等）。`);
        continue;
      }
      if (seen.has(char)) {
        this.warnings.push(`位图字体“${fontName}”里字符“${char}”重复，只用第一个。`);
        continue;
      }
      // 美术数字常带渐变/描边/投影，一并烤进字形
      const { placed } = this.renderRaster(layer, childName, { masks: [] }, true);
      if (!placed) {
        this.warnings.push(`位图字体“${fontName}”里的字符“${char}”没有像素，已跳过。`);
        continue;
      }
      seen.add(char);
      glyphs.push({ char, image: placed.image, left: placed.frame.x, top: placed.frame.y });
    }
    if (glyphs.length === 0) {
      this.warnings.push(`位图字体“${fontName}”没有可用字形，未生成。`);
      return;
    }
    const textureFile = `${fontName}.png`;
    const built = buildBitmapFont(fontName, textureFile, glyphs);
    const fnt = new TextEncoder().encode(built.fnt);
    const relativePath = `assets/fonts/${fontName}.fnt`;
    const texturePath = `assets/fonts/${textureFile}`;
    const assetId = stableId("f", relativePath);
    const fntHash = await sha256Hex(fnt);
    let textureHash: string | undefined;
    let png: Uint8Array | undefined;
    if (this.options.deferPngEncode) {
      this.pushPendingPng(texturePath, built.atlas, assetId, "texture");
    } else {
      png = await encodePngFast(built.atlas);
      textureHash = await sha256Hex(png);
    }
    const asset: UiAsset = {
      id: assetId,
      fileName: `${fontName}.fnt`,
      relativePath,
      mimeType: "text/plain",
      source: "psd",
      kind: "bitmap-font",
      contentHash: fntHash,
      texturePath,
      fontSize: built.fontSize,
      lineHeight: built.lineHeight,
      width: built.atlas.width,
      height: built.atlas.height,
      ...(textureHash ? { textureHash } : {}),
    };
    this.assets.push(asset);
    this.files.push({ relativePath, bytes: fnt, mimeType: "text/plain" });
    if (png) {
      this.files.push({ relativePath: texturePath, bytes: png, mimeType: "image/png" });
    }
    this.fontsByName.set(fontName.toLowerCase(), asset);
    const glyphCodes = new Set<number>();
    for (const glyph of glyphs) {
      const code = glyph.char.codePointAt(0);
      if (code !== undefined) glyphCodes.add(code);
    }
    this.fontGlyphs.set(relativePath, glyphCodes);
    this.stats.bitmapFonts += 1;
  }

  // ---------- 图层树 ----------

  private async convertLayers(layers: Layer[], parentPath: string, context: LayerContext): Promise<UiNode[]> {
    const nodes: UiNode[] = [];
    const nameCounts = new Map<string, number>();
    const usedNames = new Set<string>();
    // 同一父节点下的名字唯一，方便代码里 getChildByName。
    const reserveName = (name: string): string => {
      let count = (nameCounts.get(name) ?? 0) + 1;
      let candidate = count === 1 ? name : `${name}_${count}`;
      while (usedNames.has(candidate)) candidate = `${name}_${++count}`;
      nameCounts.set(name, count);
      usedNames.add(candidate);
      return candidate;
    };
    // undefined：还没有基底；null：基底不可用（隐藏、被忽略、是组或文字）
    let clipBase: Placed | null | undefined;
    const mergedNames = new Set<string>();
    for (let index = 0; index < layers.length; index += 1) {
      const layer = layers[index]!;
      if (this.fontGroups.has(layer)) continue;
      const parsed = parseLayerName(this.nameOf(layer));
      const clipped = Boolean(layer.clipping) && clipBase !== undefined;
      const skip = (counter: "ignoredLayers" | "hiddenSkipped" | "emptySkipped") => {
        this.stats[counter] += 1;
        if (!layer.clipping) clipBase = null;
      };
      if (clipped && clipBase === null) {
        // 基底不显示时，剪贴在它上面的图层也不显示
        this.stats.hiddenSkipped += 1;
        continue;
      }
      if (parsed.ignored) {
        skip("ignoredLayers");
        continue;
      }
      const hidden = Boolean(layer.hidden);
      if (hidden && !parsed.keep && !this.options.keepHidden) {
        skip("hiddenSkipped");
        continue;
      }
      if (layer.opacity === 0) {
        skip("emptySkipped");
        continue;
      }
      this.reportNameIssues(parsed);

      // @merge=名字：把相邻、写了同一个名字的图层/组合成一张图
      if (parsed.mergeInto) {
        const key = parsed.mergeInto.toLowerCase();
        let end = index + 1;
        while (end < layers.length && parseLayerName(this.nameOf(layers[end]!)).mergeInto?.toLowerCase() === key) end += 1;
        const run = layers.slice(index, end);
        index = end - 1;
        clipBase = null;
        if (mergedNames.has(key)) {
          this.warnings.push(`“@merge=${parsed.mergeInto}”的图层不相邻（中间隔着别的图层），按图层顺序分成了多张图。`);
        }
        mergedNames.add(key);
        const nodeName = reserveName(parsed.mergeInto);
        const node = await this.convertMergedRun(run, nodeName, `${parentPath}/${nodeName}`, context);
        if (node) nodes.push(node);
        continue;
      }

      const nodeName = reserveName(parsed.displayName);
      const path = `${parentPath}/${nodeName}`;

      const layerContext: LayerContext = { masks: context.masks };
      if (clipped && clipBase) layerContext.clipBase = clipBase;
      const { node, base } = await this.convertLayer(layer, parsed, nodeName, path, layerContext);
      if (!layer.clipping) clipBase = base ?? null;
      if (!node) continue;
      node.visible = !hidden;
      node.opacity = clamp01(layer.opacity ?? 1);
      nodes.push(node);
    }
    return nodes;
  }

  private async convertLayer(layer: Layer, parsed: ParsedLayerName, nodeName: string, path: string, context: LayerContext): Promise<{ node?: UiNode; base?: Placed }> {
    if (layer.children) {
      if (parsed.merge || parsed.asImage) return this.convertMergedGroup(layer, parsed, nodeName, path, context);
      if (layer.clipping && context.clipBase) this.warnings.push(`图层组“${parsed.raw}”是剪贴蒙版，暂不支持对整组裁剪，已按普通组导入。`);
      this.reportGroupIssues(layer, parsed);
      const childContext: LayerContext = { masks: [...context.masks, ...ownMasks(layer)] };
      if (parsed.role === "button") {
        const node = await this.convertButtonGroup(layer, parsed, nodeName, path, childContext);
        return node ? { node } : {};
      }
      const children = await this.convertLayers(layer.children, path, childContext);
      if (children.length === 0) {
        // 空 node_ 占位组无可见子节点时仍保留为空 container，优先保留显式/蒙版/子占位层尺寸（AUDIT-P2-18 / BETA-P2-08）
        if (parsed.role === "container") {
          const frame = this.emptyContainerFrame(layer);
          return { node: this.makeNode(path, nodeName, "container", frame, { children: [] }) };
        }
        this.stats.emptySkipped += 1;
        return {};
      }
      if (parsed.role && parsed.role !== "container") {
        this.warnings.push(`图层组“${parsed.raw}”的 ${parsed.role === "sliced" ? "sp_/#" : `${parsed.role} 前缀`}只对普通图层有效，已按容器处理。`);
      }
      const frame = unionFrames(children);
      // 小尺寸、里面有一段短文字和底图的组，多半是按钮
      const label = children.find((child) => child.kind === "text" && (child.text ?? "").length <= 8);
      if (!parsed.role && label && children.some((child) => child.kind === "image") && frame.width <= 480 && frame.height <= 240) {
        this.buttonCandidates.push(`${parsed.raw}（${label.text}）`);
      }
      return { node: this.makeNode(path, nodeName, "container", frame, { children }) };
    }

    if (layer.text && !parsed.asImage) {
      if (context.clipBase) this.warnings.push(`文字“${parsed.raw}”是剪贴蒙版，Label 无法裁剪，已忽略裁剪；需要的话加 @img 按图片导入。`);
      const node = this.convertText(layer, parsed, nodeName, path);
      return node ? { node } : {};
    }

    if (layer.adjustment) {
      this.warnings.push(`“${parsed.raw}”是调整图层，Cocos 里无法还原，已跳过。`);
      this.stats.emptySkipped += 1;
      return {};
    }
    this.reportBlendMode(layer, parsed);
    const { placed, base } = this.renderRaster(layer, parsed, context, !parsed.noCrop);
    if (!placed) {
      // 空 node_ 占位层无像素时仍应生成空 container 节点，优先保留显式/透明占位层尺寸（AUDIT-P2-18 / BETA-P2-08）
      if (parsed.role === "container") {
        const frame = this.emptyContainerFrame(layer);
        return { node: this.makeNode(path, nodeName, "container", frame, {}), ...(base ? { base } : {}) };
      }
      this.stats.emptySkipped += 1;
      return base ? { base } : {};
    }
    if (layer.text) this.stats.textAsImage += 1;

    if (parsed.role === "container") {
      return { node: this.makeNode(path, nodeName, "container", placed.frame, {}), ...(base ? { base } : {}) };
    }
    if (parsed.role === "label" && !layer.text) {
      this.warnings.push(`“${parsed.raw}”带 lbl_ 前缀但是栅格图层，已按图片导入；要生成 Label 请保留为文字图层。`);
    }
    const slice = this.resolveSlice(parsed, placed.image);
    const assetId = await this.addImage(placed.image, nodeName, { unique: parsed.unique, ...(slice ? { slice } : {}) });
    const kind = parsed.role === "button" ? "button" : "image";
    if (kind === "button") this.stats.buttons += 1;
    return { node: this.makeNode(path, nodeName, kind, placed.frame, { assetId }), ...(base ? { base } : {}) };
  }

  private async convertButtonGroup(layer: Layer, parsed: ParsedLayerName, nodeName: string, path: string, context: LayerContext): Promise<UiNode | undefined> {
    const states = new Map<string, { base: Layer; clipped: Layer[] }>();
    const others: Layer[] = [];
    let activeStateRole: string | null = null;
    for (const child of layer.children ?? []) {
      const childName = parseLayerName(this.nameOf(child));
      if (childName.stateRole && !child.children && !child.text && !states.has(childName.stateRole) && !childName.ignored) {
        states.set(childName.stateRole, { base: child, clipped: [] });
        activeStateRole = childName.stateRole;
      } else if (child.clipping && activeStateRole && states.has(activeStateRole)) {
        // 保留剪贴在按钮状态图层（如 normal）之上的高光/纹理层，随状态图一并合成（AUDIT-P2-18）
        states.get(activeStateRole)!.clipped.push(child);
      } else {
        activeStateRole = null;
        others.push(child);
      }
    }

    const renderButtonState = (entry: { base: Layer; clipped: Layer[] }, trim: boolean): Placed | undefined => {
      const baseParsed = parseLayerName(this.nameOf(entry.base));
      const { placed, base } = this.renderRaster(entry.base, baseParsed, context, trim && !baseParsed.noCrop);
      if (!placed) return undefined;
      const overlays: CompositeItem[] = [{ placed, opacity: clamp01(entry.base.opacity ?? 1), blend: entry.base.blendMode ?? "normal" }];
      const clipBase = base ?? placed;
      for (const clipLayer of entry.clipped) {
        const clipParsed = parseLayerName(this.nameOf(clipLayer));
        if (clipParsed.ignored || clipLayer.hidden || clipLayer.opacity === 0) continue;
        if (clipLayer.children) {
          const sub = this.mergeGroupPixels(clipLayer, clipParsed, { masks: context.masks, clipBase });
          if (sub) overlays.push({ placed: sub, opacity: clamp01(clipLayer.opacity ?? 1), blend: clipLayer.blendMode ?? "normal" });
          continue;
        }
        const rendered = this.renderRaster(clipLayer, clipParsed, { masks: context.masks, clipBase }, trim).placed;
        if (rendered) overlays.push({ placed: rendered, opacity: clamp01(clipLayer.opacity ?? 1), blend: clipLayer.blendMode ?? "normal" });
      }
      if (overlays.length === 1) return placed;
      const combined = compositeItems(overlays);
      return combined && trim ? this.cropToCanvas(combined) : combined;
    };

    const normalEntry = states.get("normal");
    const normal = normalEntry ? renderButtonState(normalEntry, true) : undefined;
    let frame: Rect | undefined;
    let assetId: string | undefined;
    const buttonStates: UiButtonStates = {};
    if (normal) {
      frame = normal.frame;
      const slice = this.resolveSlice(parsed, normal.image);
      assetId = await this.addImage(normal.image, nodeName, { unique: parsed.unique, ...(slice ? { slice } : {}) });
      // 其他状态图按普通态的位置和尺寸裁剪，切换时不会错位。
      for (const role of ["pressed", "hover", "disabled"] as const) {
        const stateEntry = states.get(role);
        if (!stateEntry) continue;
        const state = renderButtonState(stateEntry, false);
        if (!state) continue;
        const image = crop(state.image, { x: frame.x - state.frame.x, y: frame.y - state.frame.y, width: frame.width, height: frame.height });
        if (!alphaBounds(image)) continue;
        const stateAsset = await this.addImage(image, `${nodeName}_${role}`, { unique: parsed.unique, ...(slice ? { slice } : {}) });
        buttonStates[`${role}AssetId`] = stateAsset;
      }
    } else if (states.size > 0) {
      this.warnings.push(`按钮“${parsed.raw}”有状态图层但缺少可用的 normal，状态图已按普通子节点处理。`);
      for (const entry of states.values()) {
        others.push(entry.base, ...entry.clipped);
      }
    }

    const children = await this.convertLayers(sortLikePsd(layer.children ?? [], others), path, context);
    frame ??= children.length > 0 ? unionFrames(children) : undefined;
    if (!frame) {
      this.stats.emptySkipped += 1;
      return undefined;
    }
    this.stats.buttons += 1;
    return this.makeNode(path, nodeName, "button", frame, {
      children,
      ...(assetId ? { assetId } : {}),
      ...(Object.keys(buttonStates).length > 0 ? { buttonStates } : {}),
    });
  }

  private convertText(layer: Layer, parsed: ParsedLayerName, nodeName: string, path: string): UiNode | undefined {
    const data = layer.text;
    if (!data) return undefined;
    this.stats.textLayers += 1;
    const text = (data.text ?? "").replace(/\r\n?/g, "\n");
    // ag-psd 在多段样式（styleRuns）场景下会把共有属性放在 data.style、段特有属性放在 styleRuns[0].style，必须按非 undefined 字段合并（AUDIT-P1-14）。
    const style: TextStyle = mergeDefined(data.style, data.styleRuns?.[0]?.style);
    const paraStyle: ParagraphStyle = mergeDefined(data.paragraphStyle, data.paragraphStyleRuns?.[0]?.style);
    const transform = data.transform ?? [1, 0, 0, 1, 0, 0];
    const scaleY = Math.hypot(transform[2] ?? 0, transform[3] ?? 1) || 1;

    let frame = layerFrame(layer);
    if (!frame || frame.width <= 0 || frame.height <= 0) {
      frame = this.placeRaster(layer, true)?.frame;
    }
    if (!frame) {
      this.warnings.push(`文字图层“${parsed.raw}”没有位置信息，已跳过。`);
      return undefined;
    }
    // 完全落在画布外的文字图层按画布裁剪规则过滤（@nocrop 可保留，见 AUDIT-P2-18）
    if (!parsed.noCrop && (frame.x + frame.width <= 0 || frame.y + frame.height <= 0 || frame.x >= this.psd.width || frame.y >= this.psd.height)) {
      this.stats.emptySkipped += 1;
      return undefined;
    }

    const lineCount = Math.max(1, text.split("\n").length);
    let fontSize = round2((style.fontSize ?? 0) * scaleY);
    if (!(fontSize > 0)) fontSize = Math.max(1, Math.round(frame.height / lineCount));
    const perLine = frame.height / lineCount;
    if (perLine > fontSize * 2.5 || perLine < fontSize * 0.35) {
      this.warnings.push(`文字图层“${parsed.raw}”字号 ${fontSize}px 与图层高度 ${Math.round(frame.height)}px 差距较大，请在 Cocos 里核对。`);
    }

    const textStyle: UiTextStyle = {
      fontSize,
      color: colorToHex(style.fillColor, "#000000"),
      horizontalAlign: justification(paraStyle.justification),
      verticalAlign: "center",
    };
    if (style.font?.name) textStyle.fontFamily = style.font.name;
    if (style.fauxBold) textStyle.bold = true;
    if (style.fauxItalic) textStyle.italic = true;
    if (style.autoLeading === false && style.leading && style.leading > 0) textStyle.lineHeight = round2(style.leading * scaleY);

    const effects = layer.effects && !layer.effects.disabled ? layer.effects : undefined;
    const enabled = <T extends { enabled?: boolean }>(value: T | T[] | undefined): T | undefined =>
      (Array.isArray(value) ? value : value ? [value] : []).find((item) => item.enabled !== false);
    const stroke = enabled(effects?.stroke);
    if (stroke) {
      if (stroke.fillType && stroke.fillType !== "color") {
        this.warnings.push(`文字“${parsed.raw}”的描边是渐变/图案，Cocos 只支持纯色描边，已改用纯色。`);
      }
      const width = this.unitsToPx(stroke.size);
      if (width > 0) textStyle.outline = { color: colorToHex(stroke.color, "#000000", stroke.opacity), width: round2(width) };
    }
    const fill = enabled(effects?.solidFill);
    const fillApplied = Boolean(fill && (fill.opacity ?? 1) >= 0.99);
    if (fill && fillApplied) textStyle.color = colorToHex(fill.color, textStyle.color);
    const shadow = enabled(effects?.dropShadow);
    if (shadow) {
      const distance = this.unitsToPx(shadow.distance);
      const degrees = shadow.useGlobalLight ? this.globalAngle : (shadow.angle ?? this.globalAngle);
      const radians = (degrees * Math.PI) / 180;
      textStyle.shadow = {
        color: colorToHex(shadow.color, "#000000", shadow.opacity),
        offsetX: round2(-Math.cos(radians) * distance),
        offsetY: round2(Math.sin(radians) * distance),
        blur: round2(this.unitsToPx(shadow.size)),
      };
    }
    const unsupported = enabledEffectKeys(effects).filter((key) => !["stroke", "dropShadow", "solidFill"].includes(key) || (key === "solidFill" && !fillApplied));
    if (unsupported.length > 0) {
      this.warnings.push(`文字“${parsed.raw}”带${unsupported.map((key) => EFFECT_NAMES[key] ?? key).join("、")}，Label 不支持；如果是特效字，可以在图层名后加 @img 按图片导入。`);
    }
    if ((data.styleRuns?.length ?? 0) > 1) {
      const sizes = new Set(data.styleRuns?.map((run) => run.style.fontSize ?? style.fontSize));
      const colors = new Set(data.styleRuns?.map((run) => JSON.stringify(run.style.fillColor ?? style.fillColor)));
      if (sizes.size > 1 || colors.size > 1) this.warnings.push(`文字“${parsed.raw}”有多种字号/颜色，只取第一段样式。`);
    }
    if (data.warp?.style && data.warp.style !== "none") this.warnings.push(`文字“${parsed.raw}”有变形，Label 不会还原；可以加 @img 按图片导入。`);

    if (parsed.fontRef) {
      const font = this.fontsByName.get(parsed.fontRef.toLowerCase());
      if (font) {
        textStyle.fontAssetId = font.id;
        textStyle.fontSize = font.fontSize ?? fontSize;
        textStyle.lineHeight = font.lineHeight ?? fontSize;
        textStyle.color = "#ffffff";
        delete textStyle.outline;
        delete textStyle.shadow;
        delete textStyle.bold;
        delete textStyle.italic;
        const missing = [...new Set(Array.from(text))].filter((char) => char !== "\n" && !fontHasChar(this.files, font, char, this.fontGlyphs));
        if (missing.length > 0) this.warnings.push(`文字“${parsed.raw}”里的字符 ${missing.join(" ")} 不在位图字体“${parsed.fontRef}”里。`);
      } else {
        this.warnings.push(`文字“${parsed.raw}”引用的位图字体“${parsed.fontRef}”不存在（需要一个 fnt_${parsed.fontRef} 图层组），已改用系统字体。`);
      }
    }

    return this.makeNode(path, nodeName, "text", frame, { text, textStyle });
  }


  // ---------- 整组合并（@merge） ----------

  private async convertMergedGroup(layer: Layer, parsed: ParsedLayerName, nodeName: string, path: string, context: LayerContext): Promise<{ node?: UiNode; base?: Placed }> {
    const merged = this.mergeGroupPixels(layer, parsed, context);
    const cropped = merged && !parsed.noCrop ? this.cropToCanvas(merged) : merged;
    if (!cropped) {
      this.stats.emptySkipped += 1;
      return merged ? { base: merged } : {};
    }
    this.stats.mergedGroups += 1;
    const slice = this.resolveSlice(parsed, cropped.image);
    const assetId = await this.addImage(cropped.image, nodeName, { unique: parsed.unique, ...(slice ? { slice } : {}) });
    const kind = parsed.role === "button" ? "button" : "image";
    if (kind === "button") this.stats.buttons += 1;
    return { node: this.makeNode(path, nodeName, kind, cropped.frame, { assetId }), ...(merged ? { base: merged } : {}) };
  }

  /** @merge=名字：一串相邻的图层/组合成一张图。 */
  private async convertMergedRun(run: Layer[], nodeName: string, path: string, context: LayerContext): Promise<UiNode | undefined> {
    const items: CompositeItem[] = [];
    const blends = new Set<string>();
    this.collectMerge(run, context, 1, items, blends, nodeName);
    if (blends.size > 0) this.warnings.push(`合并“${nodeName}”时，混合模式 ${[...blends].join("、")} 按正常模式处理。`);
    const composite = compositeItems(items);
    const cropped = composite ? this.cropToCanvas(composite) : undefined;
    if (!cropped) {
      this.stats.emptySkipped += 1;
      return undefined;
    }
    this.stats.mergedGroups += 1;
    this.stats.mergedLayers += items.length;
    const assetId = await this.addImage(cropped.image, nodeName, {});
    return this.makeNode(path, nodeName, "image", cropped.frame, { assetId });
  }

  /** 把组里所有可见图层（含蒙版、样式、剪贴蒙版、混合模式）合成一张图，再加上组自己的样式。 */
  private mergeGroupPixels(group: Layer, parsed: ParsedLayerName, context: LayerContext): Placed | undefined {
    const items: CompositeItem[] = [];
    const blends = new Set<string>();
    this.collectMerge(group.children ?? [], { masks: [...context.masks, ...ownMasks(group)] }, 1, items, blends, parsed.raw);
    if (blends.size > 0) this.warnings.push(`合并“${parsed.raw}”时，混合模式 ${[...blends].join("、")} 按正常模式处理。`);
    const composite = compositeItems(items);
    if (!composite) return undefined;
    this.stats.mergedLayers += items.length;
    const fx = applyEffects(composite, group.effects, { resolution: this.resolution, globalAngle: this.globalAngle });
    if (fx.applied.length > 0) this.stats.effectsBaked += 1;
    for (const key of fx.skipped) {
      const label = EFFECT_NAMES[key] ?? key;
      const list = this.skippedEffects.get(label) ?? [];
      list.push(parsed.raw);
      this.skippedEffects.set(label, list);
    }
    let result: Placed | undefined = { image: fx.image, frame: fx.frame };
    // @merge 组本身作为剪贴蒙版时，按上下文 clipBase 执行像素裁剪（AUDIT-P2-18）
    if (result && context.clipBase) {
      result = clipTo(result, context.clipBase);
      this.stats.clippedLayers += 1;
    }
    return result;
  }

  private collectMerge(layers: Layer[], context: LayerContext, opacity: number, items: CompositeItem[], blends: Set<string>, groupName: string): void {
    let clipBase: Placed | null | undefined;
    for (let index = 0; index < layers.length; index += 1) {
      const layer = layers[index]!;
      if (this.fontGroups.has(layer)) continue;
      const parsed = parseLayerName(this.nameOf(layer));
      const clipped = Boolean(layer.clipping) && clipBase !== undefined;
      if (clipped && clipBase === null) continue;
      if (parsed.ignored || layer.hidden || layer.opacity === 0) {
        if (!layer.clipping) clipBase = null;
        continue;
      }
      const layerOpacity = opacity * clamp01(layer.opacity ?? 1);
      if (layer.children) {
        const subContext: LayerContext = { masks: context.masks, ...(clipped && clipBase ? { clipBase } : {}) };
        if (!layer.clipping) clipBase = null;
        // 子组带样式或作为剪贴蒙版时先单独合成再加样式/裁剪；否则直接展开
        if (enabledEffectKeys(layer.effects).length > 0 || (clipped && subContext.clipBase)) {
          const sub = this.mergeGroupPixels(layer, parsed, subContext);
          if (sub) items.push({ placed: sub, opacity: layerOpacity, blend: layer.blendMode ?? "normal" });
        } else {
          this.collectMerge(layer.children, { masks: [...context.masks, ...ownMasks(layer)] }, layerOpacity, items, blends, groupName);
        }
        continue;
      }
      if (layer.adjustment) {
        this.warnings.push(`合并“${groupName}”时跳过了调整图层“${parsed.raw}”（无法还原）。`);
        if (!layer.clipping) clipBase = null;
        continue;
      }
      const layerContext: LayerContext = { masks: context.masks };
      if (clipped && clipBase) layerContext.clipBase = clipBase;
      const { placed, base } = this.renderRaster(layer, parsed, layerContext, true);
      if (!layer.clipping) clipBase = base ?? null;
      if (!placed) continue;
      const blend = layer.blendMode ?? "normal";
      if (!SUPPORTED_BLENDS.includes(blend)) blends.add(blend);
      items.push({ placed, opacity: layerOpacity, blend });
    }
  }

  // ---------- 导入规则 ----------

  private nameOf(layer: Layer): string | undefined {
    return this.nameOverrides.get(layer) ?? layer.name;
  }

  /** 按 Photoshop 图层面板顺序（从上往下）给每个图层算路径，匹配导入规则。 */
  private applyNameRules(layers: Layer[], parent: string): void {
    const rules = this.options.layerNames;
    if (!rules) return;
    const keys = Object.keys(rules);
    if (keys.length === 0) return;
    // 键里的 * 匹配一段路径里的任意字符，例如 "游戏/游戏方块*" 匹配全部 20 个方块；精确路径优先（仅编译一次）
    const globs = keys
      .filter((key) => key.includes("*"))
      .map((key) => ({ key, pattern: globToRegex(key) }));
    this.applyNameRulesWalk(layers, parent, rules, globs);
  }

  private applyNameRulesWalk(
    layers: Layer[],
    parent: string,
    rules: Record<string, string>,
    globs: Array<{ key: string; pattern: RegExp }>,
  ): void {
    const counts = new Map<string, number>();
    for (const layer of [...layers].reverse()) {
      const raw = (layer.name ?? "").trim();
      const count = (counts.get(raw) ?? 0) + 1;
      counts.set(raw, count);
      const path = `${parent ? `${parent}/` : ""}${raw}${count > 1 ? `#${count}` : ""}`;
      const key = rules[path] !== undefined ? path : globs.find((glob) => glob.pattern.test(path))?.key;
      const rule = key !== undefined ? rules[key] : undefined;
      if (key !== undefined && rule !== undefined) {
        this.usedRules.add(key);
        const value = rule.trim();
        this.nameOverrides.set(layer, value.startsWith("@") ? `${raw} ${value}` : value);
      }
      if (layer.children) this.applyNameRulesWalk(layer.children, path, rules, globs);
    }
  }

  // ---------- 像素流水线 ----------

  /** 取像素 → 应用蒙版 → 烘焙样式 → 剪贴蒙版。 */
  private renderRaster(layer: Layer, parsed: ParsedLayerName, context: LayerContext, trim: boolean): Rendered {
    const raw = this.placeRaster(layer, trim);
    if (!raw) return {};
    const masks = [...context.masks, ...ownMasks(layer)];
    const masked = masks.length > 0 ? applyMasks(raw, masks) : raw;
    if (masks.length > 0) this.stats.masksApplied += 1;
    if (!masked) return {};

    const fx = applyEffects(masked, layer.effects, {
      resolution: this.resolution,
      globalAngle: this.globalAngle,
      ...(layer.fillOpacity !== undefined ? { fillOpacity: layer.fillOpacity } : {}),
    });
    if (fx.applied.length > 0) this.stats.effectsBaked += 1;
    for (const key of fx.skipped) {
      const label = EFFECT_NAMES[key] ?? key;
      const list = this.skippedEffects.get(label) ?? [];
      list.push(parsed.raw);
      this.skippedEffects.set(label, list);
    }

    let placed: Placed | undefined;
    if (fx.empty) {
      placed = undefined;
    } else if (fx.trimmed || masks.length > 0 || trim || parsed.noCrop) {
      placed = { image: fx.image, frame: fx.frame };
    } else {
      placed = trimPlaced({ image: fx.image, frame: fx.frame });
    }
    if (placed && context.clipBase) {
      placed = clipTo(placed, context.clipBase);
      this.stats.clippedLayers += 1;
    }
    // 画布外的像素在 Photoshop 里也看不见，裁掉以减小贴图（@nocrop 保留）
    if (placed && trim) placed = this.cropToCanvas(placed);
    return { ...(placed ? { placed } : {}), base: masked };
  }

  private cropToCanvas(placed: Placed): Placed | undefined {
    const width = Math.round(this.psd.width);
    const height = Math.round(this.psd.height);
    const { frame } = placed;
    const left = Math.max(0, frame.x);
    const top = Math.max(0, frame.y);
    const right = Math.min(width, frame.x + frame.width);
    const bottom = Math.min(height, frame.y + frame.height);
    if (right <= left || bottom <= top) return undefined;
    if (left === frame.x && top === frame.y && right === frame.x + frame.width && bottom === frame.y + frame.height) return placed;
    const image = crop(placed.image, { x: left - frame.x, y: top - frame.y, width: right - left, height: bottom - top });
    return trimPlaced({ image, frame: { x: left, y: top, width: right - left, height: bottom - top } });
  }

  /** 取图层原始像素并放到画布坐标；trim=true 时裁掉透明边。 */
  private placeRaster(layer: Layer, trim: boolean): Placed | undefined {
    const pixels = toRgba8(layer.imageData);
    if (!pixels) return undefined;
    const left = Math.round(layer.left ?? 0);
    const top = Math.round(layer.top ?? 0);
    const bounds = alphaBounds(pixels);
    if (!bounds) return undefined;
    if (!trim || (bounds.x === 0 && bounds.y === 0 && bounds.width === pixels.width && bounds.height === pixels.height)) {
      return { image: pixels, frame: { x: left, y: top, width: pixels.width, height: pixels.height } };
    }
    this.stats.trimmedImages += 1;
    return {
      image: crop(pixels, bounds),
      frame: { x: left + bounds.x, y: top + bounds.y, width: bounds.width, height: bounds.height },
    };
  }

  // ---------- 工具 ----------

  private makeNode(path: string, name: string, kind: UiNode["kind"], frame: Rect, extra: Partial<UiNode>): UiNode {
    this.stats.nodes += 1;
    return {
      id: stableId("n", path),
      name,
      kind,
      frame: roundFrame(frame),
      visible: true,
      opacity: 1,
      source: "psd",
      ...extra,
      children: extra.children ?? [],
    };
  }

  private emptyContainerFrame(layer: Layer): Rect {
    const found = this.inferEmptyLayerBounds(layer);
    if (found) return found;
    return { x: Math.round(layer.left ?? 0), y: Math.round(layer.top ?? 0), width: 100, height: 100 };
  }

  private inferEmptyLayerBounds(layer: Layer): Rect | undefined {
    const raw = layerFrame(layer);
    if (raw && raw.width > 0 && raw.height > 0) return raw;
    if (layer.imageData && layer.imageData.width > 0 && layer.imageData.height > 0) {
      return { x: layer.left ?? 0, y: layer.top ?? 0, width: layer.imageData.width, height: layer.imageData.height };
    }
    if (layer.canvas && layer.canvas.width > 0 && layer.canvas.height > 0) {
      return { x: layer.left ?? 0, y: layer.top ?? 0, width: layer.canvas.width, height: layer.canvas.height };
    }
    const artRect = layer.artboard?.rect;
    if (
      artRect &&
      typeof artRect.left === "number" &&
      typeof artRect.top === "number" &&
      typeof artRect.right === "number" &&
      typeof artRect.bottom === "number"
    ) {
      const width = artRect.right - artRect.left;
      const height = artRect.bottom - artRect.top;
      if (width > 0 && height > 0) return { x: artRect.left, y: artRect.top, width, height };
    }
    for (const mask of [layer.realMask, layer.mask]) {
      if (!mask || mask.disabled) continue;
      if (
        typeof mask.left === "number" &&
        typeof mask.top === "number" &&
        typeof mask.right === "number" &&
        typeof mask.bottom === "number"
      ) {
        const width = mask.right - mask.left;
        const height = mask.bottom - mask.top;
        if (width > 0 && height > 0) return { x: mask.left, y: mask.top, width, height };
      }
      if (mask.imageData && mask.imageData.width > 0 && mask.imageData.height > 0) {
        return { x: mask.left ?? layer.left ?? 0, y: mask.top ?? layer.top ?? 0, width: mask.imageData.width, height: mask.imageData.height };
      }
    }
    if (layer.children && layer.children.length > 0) {
      const childRects: Rect[] = [];
      for (const child of layer.children) {
        const rect = this.inferEmptyLayerBounds(child);
        if (rect && rect.width > 0 && rect.height > 0) childRects.push(rect);
      }
      if (childRects.length > 0) return unionRects(childRects);
    }
    return undefined;
  }

  private resolveSlice(parsed: ParsedLayerName, image: Rgba): UiSlice | undefined {
    if (parsed.sliceError) {
      this.warnings.push(`“${parsed.raw}”：${parsed.sliceError}，已按普通图片处理。`);
      return undefined;
    }
    // 美术常用 sp_ 作为普通图片（Sprite）前缀，未写 #边距时静默按普通图片导入，不产生干扰告警
    if (parsed.role === "sliced" && !parsed.slice) {
      return undefined;
    }
    const slice = parsed.slice;
    if (!slice) return undefined;
    if (slice.left + slice.right >= image.width || slice.top + slice.bottom >= image.height) {
      this.warnings.push(`“${parsed.raw}”的九宫格边距超过图片尺寸 ${image.width}x${image.height}，已按普通图片处理。`);
      return undefined;
    }
    return slice;
  }

  private async addImage(image: Rgba, nameHint: string, options: { unique?: boolean; slice?: UiSlice }): Promise<string> {
    if (image.width > MAX_TEXTURE_SIDE || image.height > MAX_TEXTURE_SIDE) {
      this.warnings.push(`“${nameHint}”导出后是 ${image.width}×${image.height}，超过 ${MAX_TEXTURE_SIDE}，部分低端机可能显示不出来；建议拆成几块。`);
    }
    const sliceKey = options.slice ? JSON.stringify(options.slice) : "";
    const key = `${pixelKey(image)}|${sliceKey}`;
    const rawHash = options.unique ? "" : await sha256Hex(image.data);
    if (!options.unique) {
      const match = this.imagesByKey.get(key)?.find((entry) => entry.rawHash === rawHash);
      if (match) {
        this.stats.reusedImages += 1;
        return match.asset.id;
      }
    }
    const fileName = this.uniqueFileName(`${safeName(nameHint) || "layer"}.png`);
    const relativePath = `assets/${fileName}`;
    const assetId = stableId("a", relativePath);
    let contentHash: string | undefined;
    if (this.options.deferPngEncode) {
      this.pushPendingPng(relativePath, image, assetId, "blob");
    } else {
      const png = await encodePngFast(image);
      contentHash = await sha256Hex(png);
      this.files.push({ relativePath, bytes: png, mimeType: "image/png" });
    }
    const asset: UiAsset = {
      id: assetId,
      fileName,
      relativePath,
      mimeType: "image/png",
      width: image.width,
      height: image.height,
      source: "psd",
      ...(options.slice ? { slice: { ...options.slice } } : {}),
      ...(contentHash ? { contentHash } : {}),
    };
    if (options.slice) {
      this.stats.slicedImages += 1;
    }
    this.assets.push(asset);
    this.stats.images += 1;
    if (!options.unique) {
      const list = this.imagesByKey.get(key) ?? [];
      list.push({ asset, rawHash });
      this.imagesByKey.set(key, list);
    }
    return asset.id;
  }

  private pushPendingPng(relativePath: string, image: Rgba, assetId: string, slot: "blob" | "texture"): void {
    let data = image.data;
    const buf = data.buffer;
    if (!(buf instanceof ArrayBuffer) || data.byteOffset !== 0 || data.byteLength !== buf.byteLength || this.pendingBuffers.has(buf)) {
      data = data.slice();
    }
    this.pendingBuffers.add(data.buffer as ArrayBuffer);
    this.pendingPngs.push({
      relativePath,
      width: image.width,
      height: image.height,
      data,
      assetId,
      slot,
    });
  }

  private uniqueFileName(fileName: string): string {
    const dot = fileName.lastIndexOf(".");
    const stem = fileName.slice(0, dot);
    const ext = fileName.slice(dot);
    let candidate = fileName;
    for (let index = 2; this.usedFileNames.has(candidate.toLowerCase()); index += 1) candidate = `${stem}_${index}${ext}`;
    this.usedFileNames.add(candidate.toLowerCase());
    return candidate;
  }

  private unitsToPx(value: UnitsValue | undefined): number {
    if (!value || !Number.isFinite(value.value)) return 0;
    if (value.units === "Points") return (value.value * this.resolution) / 72;
    return value.value;
  }

  private reportNameIssues(parsed: ParsedLayerName): void {
    if (parsed.unsupportedPrefix) {
      this.warnings.push(`“${parsed.raw}”的 ${parsed.unsupportedPrefix}_ 前缀暂不支持，已按普通节点处理。`);
    }
    if (parsed.reference) {
      this.warnings.push(`“${parsed.raw}”的 =${parsed.reference} 引用暂不支持，已照常导出图片。`);
    }
    const unknown = unknownModifiers(parsed);
    if (unknown.length > 0) this.warnings.push(`“${parsed.raw}”的修饰 ${unknown.map((item) => `@${item}`).join(" ")} 暂不支持，已忽略。`);
  }

  private reportBlendMode(layer: Layer, parsed: ParsedLayerName): void {
    if (layer.blendMode && layer.blendMode !== "normal" && layer.blendMode !== "pass through") {
      this.warnings.push(`“${parsed.raw}”的混合模式是 ${layer.blendMode}，Cocos 里会按正常模式显示（颜色会偏亮或偏暗）。`);
    }
  }

  private reportGroupIssues(layer: Layer, parsed: ParsedLayerName): void {
    const keys = enabledEffectKeys(layer.effects);
    if (keys.length > 0) {
      this.warnings.push(`图层组“${parsed.raw}”上的${keys.map((key) => EFFECT_NAMES[key] ?? key).join("、")}暂不支持（只支持普通图层上的样式）。`);
    }
    if (layer.blendMode && layer.blendMode !== "normal" && layer.blendMode !== "pass through") {
      this.warnings.push(`图层组“${parsed.raw}”的混合模式是 ${layer.blendMode}，Cocos 里会按正常模式显示。`);
    }
  }
}

function ownMasks(layer: Layer): MaskSource[] {
  return ownLayerMasks(layer);
}

function mergeDefined<T extends object>(base?: T, override?: T): T {
  const out: Record<string, unknown> = {};
  if (base) {
    for (const [k, v] of Object.entries(base)) {
      if (v !== undefined) out[k] = v;
    }
  }
  if (override) {
    for (const [k, v] of Object.entries(override)) {
      if (v !== undefined) out[k] = v;
    }
  }
  return out as T;
}

function summarize(names: string[]): string {
  const unique = [...new Set(names)];
  return unique.length <= 5 ? unique.join("、") : `${unique.slice(0, 5).join("、")} 等`;
}

function globToRegex(key: string): RegExp {
  return new RegExp(`^${key.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
}

function fontHasChar(files: PackageFile[], font: UiAsset, char: string, cache?: Map<string, Set<number>>): boolean {
  if (char === " ") return true;
  const code = char.codePointAt(0);
  if (code === undefined) return false;
  let glyphCodes = cache?.get(font.relativePath);
  if (!glyphCodes) {
    const file = files.find((item) => item.relativePath === font.relativePath);
    if (!file) return false;
    glyphCodes = new Set<number>();
    const text = new TextDecoder().decode(file.bytes);
    for (const match of text.matchAll(/char id=(\d+) /g)) {
      glyphCodes.add(Number(match[1]));
    }
    cache?.set(font.relativePath, glyphCodes);
  }
  return glyphCodes.has(code);
}

function sortLikePsd(all: Layer[], subset: Layer[]): Layer[] {
  const keep = new Set(subset);
  return all.filter((layer) => keep.has(layer));
}

function layerFrame(layer: Layer): Rect | undefined {
  const { left, top, right, bottom } = layer;
  if ([left, top, right, bottom].some((value) => typeof value !== "number")) return undefined;
  return { x: left as number, y: top as number, width: Math.max(0, (right as number) - (left as number)), height: Math.max(0, (bottom as number) - (top as number)) };
}

function unionRects(rects: Rect[]): Rect {
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function unionFrames(nodes: UiNode[]): Rect {
  const left = Math.min(...nodes.map((node) => node.frame.x));
  const top = Math.min(...nodes.map((node) => node.frame.y));
  const right = Math.max(...nodes.map((node) => node.frame.x + node.frame.width));
  const bottom = Math.max(...nodes.map((node) => node.frame.y + node.frame.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function roundFrame(frame: Rect): Rect {
  return { x: round2(frame.x), y: round2(frame.y), width: Math.max(0, round2(frame.width)), height: Math.max(0, round2(frame.height)) };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

function justification(value: string | undefined): "left" | "center" | "right" {
  if (!value) return "left";
  if (value.includes("center")) return "center";
  if (value.includes("right")) return "right";
  return "left";
}

/** 文件名：保留中文等字符，去掉 Windows 不允许的字符和空白。 */
export function safeName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^[._]+|[._]+$/g, "")
    .slice(0, 60);
}

function colorToHex(color: Color | undefined, fallback: string, opacity?: number): string {
  if (!color) return fallback;
  let r: number | undefined;
  let g: number | undefined;
  let b: number | undefined;
  if ("r" in color && "g" in color && "b" in color) {
    r = color.r;
    g = color.g;
    b = color.b;
  } else if ("fr" in color && "fg" in color && "fb" in color) {
    r = color.fr * 255;
    g = color.fg * 255;
    b = color.fb * 255;
  }
  if (r === undefined || g === undefined || b === undefined) return fallback;
  const hex = [r, g, b].map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0")).join("");
  if (opacity !== undefined && opacity < 1) {
    return `#${hex}${Math.round(clamp01(opacity) * 255).toString(16).padStart(2, "0")}`;
  }
  return `#${hex}`;
}
