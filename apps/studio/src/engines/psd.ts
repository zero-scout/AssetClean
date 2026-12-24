import { writePsd, type Layer, type LayerEffectsInfo, type Psd } from "ag-psd";
import { alphaBounds, decodePng, nineSlice, resize, type Rgba } from "@cocos-ui-studio/psd-import";
import type { UiSlice } from "@cocos-ui-studio/uiir";
import { resolveExportProject, safeFileStem, type StudioAsset, type StudioProject, type UiNode } from "../model";
import { downloadBlob } from "../tools/download";
import { drawText } from "../tools/draw-text";
import { parseHexColor } from "./xml";

type RectBounds = { left: number; top: number; right: number; bottom: number; width: number; height: number };

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

function toImageData(rgba: Rgba): ImageData {
  const data = rgba.data instanceof Uint8ClampedArray ? rgba.data : new Uint8ClampedArray(rgba.data);
  return { width: rgba.width, height: rgba.height, data, colorSpace: "srgb" } as ImageData;
}

function solidRgba(width: number, height: number, color: [number, number, number, number]): Rgba {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color[0];
    data[i + 1] = color[1];
    data[i + 2] = color[2];
    data[i + 3] = color[3];
  }
  return { width: w, height: h, data };
}

function parseRgb255(color: string | undefined, fallback = "#ffffff"): { r: number; g: number; b: number; alpha: number } {
  const { hex, alpha } = parseHexColor(color, fallback);
  const r = Number.parseInt(hex.slice(1, 3), 16) || 0;
  const g = Number.parseInt(hex.slice(3, 5), 16) || 0;
  const b = Number.parseInt(hex.slice(5, 7), 16) || 0;
  return { r, g, b, alpha };
}

function nodeBounds(frame: UiNode["frame"]): RectBounds {
  const left = Math.round(frame.x);
  const top = Math.round(frame.y);
  const width = Math.max(1, Math.round(frame.width));
  const height = Math.max(1, Math.round(frame.height));
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function formatSliceSuffix(slice?: UiSlice): string {
  if (!slice) return "";
  const { top, right, bottom, left } = slice;
  if (top <= 0 && right <= 0 && bottom <= 0 && left <= 0) return "";
  if (top === right && right === bottom && bottom === left) return ` #${top}`;
  if (top === bottom && left === right) return ` #${top},${right}`;
  return ` #${top},${right},${bottom},${left}`;
}

function withSliceSuffix(name: string, bounds: RectBounds, slice?: UiSlice): string {
  if (!slice) return name;
  // PSD 图层是已经拉伸的显示图。按轴缩小放不下的边距，给回导后的拉伸区至少留 1px。
  const fit = (a: number, b: number, size: number): [number, number] => {
    if (a + b < size) return [a, b];
    const scale = (size - 1) / (a + b);
    return [Math.floor(a * scale), Math.floor(b * scale)];
  };
  const [left, right] = fit(slice.left, slice.right, bounds.width);
  const [top, bottom] = fit(slice.top, slice.bottom, bounds.height);
  return name.replace(/\s*#\s*\d+(?:[ ,，]+\d+)*\s*$/, "") + formatSliceSuffix({ top, right, bottom, left });
}

function ensureButtonName(name: string): string {
  const clean = name.trim() || "button";
  return /^btn[_-]/i.test(clean) ? clean : `btn_${clean}`;
}

async function decodeAssetRgba(asset: StudioAsset | undefined): Promise<Rgba | undefined> {
  if (!asset?.blob || asset.kind === "bitmap-font") return undefined;
  const bytes = new Uint8Array(await asset.blob.arrayBuffer());
  if (isPngBytes(bytes)) {
    return decodePng(bytes);
  }
  if (typeof createImageBitmap === "function" && typeof document !== "undefined") {
    const bitmap = await createImageBitmap(asset.blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, bitmap.width);
      canvas.height = Math.max(1, bitmap.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) return undefined;
      ctx.drawImage(bitmap, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return { width: canvas.width, height: canvas.height, data: new Uint8Array(pixels.data) };
    } finally {
      bitmap.close();
    }
  }
  return undefined;
}

function blendOver(dst: Rgba, src: Rgba, left: number, top: number, opacity: number): void {
  if (opacity <= 0) return;
  const startX = Math.max(0, left);
  const startY = Math.max(0, top);
  const endX = Math.min(dst.width, left + src.width);
  const endY = Math.min(dst.height, top + src.height);
  for (let y = startY; y < endY; y += 1) {
    const sy = y - top;
    for (let x = startX; x < endX; x += 1) {
      const sx = x - left;
      const si = (sy * src.width + sx) * 4;
      const sa = ((src.data[si + 3] ?? 0) / 255) * opacity;
      if (sa <= 0) continue;
      const di = (y * dst.width + x) * 4;
      const da = (dst.data[di + 3] ?? 0) / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c += 1) {
        const sc = src.data[si + c] ?? 0;
        const dc = dst.data[di + c] ?? 0;
        dst.data[di + c] = Math.round((sc * sa + dc * da * (1 - sa)) / outA);
      }
      dst.data[di + 3] = Math.round(outA * 255);
    }
  }
}

function textEffects(node: UiNode): LayerEffectsInfo | undefined {
  const style = node.textStyle;
  if (!style) return undefined;
  const effects: LayerEffectsInfo = {};
  let has = false;
  if (style.outline && style.outline.width > 0) {
    const c = parseRgb255(style.outline.color, "#000000");
    effects.stroke = [
      {
        enabled: true,
        present: true,
        size: { units: "Pixels", value: style.outline.width },
        position: "outside",
        fillType: "color",
        color: { r: c.r, g: c.g, b: c.b },
        opacity: c.alpha,
      },
    ];
    has = true;
  }
  if (style.shadow) {
    const c = parseRgb255(style.shadow.color, "#000000");
    const distance = Math.hypot(style.shadow.offsetX, style.shadow.offsetY);
    const angle = Math.round((Math.atan2(style.shadow.offsetY, -style.shadow.offsetX) * 180) / Math.PI);
    effects.dropShadow = [
      {
        enabled: true,
        present: true,
        color: { r: c.r, g: c.g, b: c.b },
        opacity: c.alpha,
        useGlobalLight: false,
        angle,
        distance: { units: "Pixels", value: Math.round(distance) },
        size: { units: "Pixels", value: Math.max(0, Math.round(style.shadow.blur)) },
      },
    ];
    has = true;
  }
  return has ? effects : undefined;
}

function makeTextLayer(
  name: string,
  node: UiNode,
  bounds: RectBounds,
  hidden: boolean,
  opacity: number,
  composite: Rgba,
  compositeOpacity: number,
): Layer {
  const style = node.textStyle ?? { fontSize: 24, color: "#ffffff", horizontalAlign: "center", verticalAlign: "center" };
  const fontSize = Math.max(1, Math.round(style.fontSize || 24));
  const c = parseRgb255(style.color, "#ffffff");
  const align = style.horizontalAlign ?? "left";
  const tx = align === "center" ? bounds.left + bounds.width / 2 : align === "right" ? bounds.left + bounds.width : bounds.left;
  const ty = bounds.top + Math.max(fontSize, Math.round(bounds.height * 0.5 + fontSize * 0.35));
  const effects = textEffects(node);
  // 保留可编辑文字，同时给只读取合成图或图层缓存的查看器提供实际字形。
  const pixels = solidRgba(bounds.width, bounds.height, [0, 0, 0, 0]);
  if (node.text && typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = bounds.width;
    canvas.height = bounds.height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      drawText(ctx, { ...node, textStyle: style, frame: { x: 0, y: 0, width: bounds.width, height: bounds.height } });
      pixels.data.set(ctx.getImageData(0, 0, bounds.width, bounds.height).data);
      blendOver(composite, pixels, bounds.left, bounds.top, compositeOpacity);
    }
  }
  const layer: Layer = {
    name,
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    imageData: toImageData(pixels),
    hidden,
    opacity: Math.max(0, Math.min(1, opacity)),
    text: {
      text: node.text ?? "",
      transform: [1, 0, 0, 1, tx, ty],
      style: {
        font: { name: style.fontFamily || "MicrosoftYaHei" },
        fontSize,
        fillColor: { r: c.r, g: c.g, b: c.b },
        ...(style.bold ? { fauxBold: true } : {}),
        ...(style.italic ? { fauxItalic: true } : {}),
        ...(style.lineHeight && style.lineHeight > 0 ? { autoLeading: false, leading: style.lineHeight } : {}),
      },
      paragraphStyle: { justification: align },
    },
    ...(effects ? { effects } : {}),
  };
  return layer;
}

/** 将 UIIR 工程导出为带图层组、九宫格后缀、按钮多态和文字样式的 PSD 字节。 */
export async function buildPsdBytes(rawProject: StudioProject): Promise<Uint8Array> {
  const project = resolveExportProject(rawProject);
  const width = Math.max(1, Math.round(project.canvas.width));
  const height = Math.max(1, Math.round(project.canvas.height));
  const bg = parseRgb255(project.canvas.backgroundColor, "#000000");
  const composite = solidRgba(width, height, [bg.r, bg.g, bg.b, 0]);

  const assetById = new Map(project.assets.map((asset) => [asset.id, asset]));
  const decodedCache = new Map<string, Rgba | null>();

  async function resolveRgba(assetId?: string): Promise<{ asset: StudioAsset; rgba: Rgba } | undefined> {
    if (!assetId) return undefined;
    const asset = assetById.get(assetId);
    if (!asset) return undefined;
    if (!decodedCache.has(assetId)) {
      const decoded = await decodeAssetRgba(asset).catch(() => undefined);
      decodedCache.set(assetId, decoded ?? null);
    }
    const rgba = decodedCache.get(assetId);
    return rgba ? { asset, rgba } : undefined;
  }

  async function rasterImageLayer(
    rawName: string,
    assetId: string | undefined,
    bounds: RectBounds,
    opacity: number,
    hidden: boolean,
    compositeThis: boolean,
    compositeOpacity: number,
    includeSliceSuffix = true,
  ): Promise<Layer> {
    const resolved = await resolveRgba(assetId);
    let shown: Rgba;
    let layerName = rawName;
    if (resolved) {
      shown = resolved.asset.slice
        ? nineSlice(resolved.rgba, resolved.asset.slice, bounds.width, bounds.height)
        : resize(resolved.rgba, bounds.width, bounds.height);
      layerName = includeSliceSuffix ? withSliceSuffix(rawName, bounds, resolved.asset.slice) : rawName;
      if (includeSliceSuffix || rawName === "normal") {
        const opaque = alphaBounds(shown);
        if (opaque && (opaque.width !== shown.width || opaque.height !== shown.height)) layerName += " @nocrop";
      }
    } else {
      shown = solidRgba(bounds.width, bounds.height, [201, 100, 66, 255]);
    }
    if (compositeThis) {
      blendOver(composite, shown, bounds.left, bounds.top, compositeOpacity);
    }
    return {
      name: layerName,
      left: bounds.left,
      top: bounds.top,
      right: bounds.left + shown.width,
      bottom: bounds.top + shown.height,
      imageData: toImageData(shown),
      hidden,
      opacity: Math.max(0, Math.min(1, opacity)),
    };
  }

  async function convertNode(node: UiNode, parentVisible: boolean, parentOpacity: number): Promise<Layer> {
    const layer = await makeLayer(node, parentVisible, parentOpacity);
    if (!node.visible && !layer.name?.startsWith("keep_")) layer.name = `keep_${layer.name}`;
    return layer;
  }

  async function makeLayer(node: UiNode, parentVisible: boolean, parentOpacity: number): Promise<Layer> {
    const bounds = nodeBounds(node.frame);
    const selfVisible = node.visible;
    const effectiveVisible = parentVisible && selfVisible;
    const effectiveOpacity = parentOpacity * node.opacity;
    const layerOpacity = Math.max(0, Math.min(1, node.opacity));

    if (node.kind === "button") {
      const baseGroupName = ensureButtonName(node.name);
      const normalAsset = node.assetId ? assetById.get(node.assetId) : undefined;
      const states = node.buttonStates;
      const hasStates = Boolean(states?.pressedAssetId || states?.hoverAssetId || states?.disabledAssetId);
      const hasText = Boolean(node.text && node.text.length > 0);
      const hasChildren = node.children.length > 0;

      if (hasStates || hasChildren || (node.assetId && hasText) || (!node.assetId && hasText)) {
        // 按钮组的九宫格 #边距必须写在 btn_ 组名上（而非 normal 子层上），确保回导时完整恢复九宫格（AUDIT-P2-18）
        const groupName = withSliceSuffix(baseGroupName, bounds, normalAsset?.slice);
        const children: Layer[] = [];
        if (node.assetId) {
          children.push(
            await rasterImageLayer("normal", node.assetId, bounds, 1, false, effectiveVisible, effectiveOpacity, false),
          );
        }
        if (states?.pressedAssetId) {
          children.push(await rasterImageLayer("pressed", states.pressedAssetId, bounds, 1, true, false, 0, false));
        }
        if (states?.hoverAssetId) {
          children.push(await rasterImageLayer("hover", states.hoverAssetId, bounds, 1, true, false, 0, false));
        }
        if (states?.disabledAssetId) {
          children.push(await rasterImageLayer("disabled", states.disabledAssetId, bounds, 1, true, false, 0, false));
        }
        if (hasText) {
          children.push(makeTextLayer("label", node, bounds, false, 1, composite, effectiveVisible ? effectiveOpacity : 0));
        }
        for (const child of node.children) {
          children.push(await convertNode(child, effectiveVisible, effectiveOpacity));
        }
        return {
          name: groupName,
          opened: true,
          hidden: !selfVisible,
          opacity: layerOpacity,
          children,
        };
      }
      return rasterImageLayer(baseGroupName, node.assetId, bounds, layerOpacity, !selfVisible, effectiveVisible, effectiveOpacity);
    }

    if (node.kind === "text") {
      return makeTextLayer(node.name || "label", node, bounds, !selfVisible, layerOpacity, composite, effectiveVisible ? effectiveOpacity : 0);
    }

    if (node.kind === "image") {
      const grouped = node.children.length > 0;
      const layer = await rasterImageLayer(
        node.name || "image",
        node.assetId,
        bounds,
        grouped ? 1 : layerOpacity,
        !grouped && !selfVisible,
        effectiveVisible,
        effectiveOpacity,
      );
      if (!grouped) return layer;
      const children: Layer[] = [layer];
      for (const child of node.children) {
        children.push(await convertNode(child, effectiveVisible, effectiveOpacity));
      }
      return {
        name: node.name || "container",
        opened: true,
        hidden: !selfVisible,
        opacity: layerOpacity,
        children,
      };
    }

    // container
    const children: Layer[] = [];
    for (const child of node.children) {
      children.push(await convertNode(child, effectiveVisible, effectiveOpacity));
    }
    return {
      name: node.name || "container",
      opened: true,
      hidden: !selfVisible,
      opacity: layerOpacity,
      children,
    };
  }

  const rootChildren: Layer[] = [];
  for (const child of project.root.children) {
    rootChildren.push(await convertNode(child, project.root.visible, project.root.opacity));
  }

  const psd: Psd = {
    width,
    height,
    children: rootChildren,
    imageData: toImageData(composite),
    imageResources: {
      resolutionInfo: {
        horizontalResolution: 72,
        horizontalResolutionUnit: "PPI",
        widthUnit: "Inches",
        verticalResolution: 72,
        verticalResolutionUnit: "PPI",
        heightUnit: "Inches",
      },
    },
  };

  const buffer = writePsd(psd, { generateThumbnail: false, noBackground: true, invalidateTextLayers: true });
  return new Uint8Array(buffer);
}

export async function buildPsdBlob(project: StudioProject): Promise<Blob> {
  const bytes = await buildPsdBytes(project);
  return new Blob([bytes as BlobPart], { type: "image/vnd.adobe.photoshop" });
}

export async function downloadPsd(project: StudioProject): Promise<void> {
  const blob = await buildPsdBlob(project);
  downloadBlob(blob, `${safeFileStem(project.name)}.psd`);
}
