import { initializeCanvas, readPsd, type Psd } from "ag-psd";
import { serializeProject, type UiProject } from "@cocos-ui-studio/uiir";
import { convertPsd, type ConvertOptions, type ConvertResult, type PackageFile } from "./convert.js";

export { convertPsd, outlineLayers, safeName, topLevelLayers } from "./convert.js";
export type { ConvertOptions, ConvertResult, ConvertStats, LayerOutlineItem, PackageFile, PendingPngImage } from "./convert.js";
export { parseLayerName, parseSlice, glyphChar } from "./naming.js";
export type { ParsedLayerName, LayerRole, ButtonStateRole } from "./naming.js";
export { encodePng, encodePngFast, encodePngStored, readPngSize } from "./png.js";
export { buildBitmapFont } from "./bmfont.js";
export { sha256Hex, stableId } from "./hash.js";
export { toRgba8, alphaBounds, crop } from "./pixels.js";
export { dilateAlpha } from "./effects.js";
export { decodePng, resize, nineSlice, extractFrame, writeFrame, cropRect, maxDifference } from "./image-ops.js";
export type { Insets } from "./image-ops.js";
export { templateToPsd, psdToSkin, renderSprite, trimmedPosition, SKIN_TEMPLATE_FORMAT, SKIN_PACKAGE_FORMAT } from "./skin.js";
export type { SkinTemplate, SkinTemplateNode, SkinTemplateSprite, SkinTemplateImage, SkinResult, SkinImageResult } from "./skin.js";
export { applyReplacements, canvasToSkin, fitReplacement, listSkinFrames, matchReplacementFiles, renderSkinNode, skinNodeViews } from "./skin-canvas.js";
export type { AppliedReplacements, ReplacementMatch, SkinFrame, SkinNodeView } from "./skin-canvas.js";
export type { Rgba, PixelRect } from "./pixels.js";

export const PROJECT_PACKAGE_MANIFEST = {
  format: "cocos-ui-studio/project-package",
  version: 1,
  uiirPath: "uiir.json",
  assetsDir: "assets",
} as const;

let canvasReady = false;

/** Node 里没有 canvas：只给 ag-psd 一个纯内存的像素缓冲（我们全程用 imageData）。 */
function ensurePixelBuffers(): void {
  if (canvasReady || typeof document !== "undefined") return;
  initializeCanvas(
    () => {
      throw new Error("Node 环境不提供 canvas；PSD 应以 useImageData 方式读取。");
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: "srgb" }) as ImageData,
  );
  canvasReady = true;
}

function toStandaloneBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (!(bytes instanceof Uint8Array)) return bytes;
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** 读 PSD 字节（像素走 imageData），不转换。避免对完整 Uint8Array 做冗余整块拷贝（AUDIT-P2-19）。 */
export function readPsdBytes(bytes: ArrayBuffer | Uint8Array): Psd {
  ensurePixelBuffers();
  return readPsd(toStandaloneBuffer(bytes), { useImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
}

/** 读 PSD 字节并转换；像素走 imageData，不依赖 canvas。 */
export async function convertPsdBytes(bytes: ArrayBuffer | Uint8Array, options: ConvertOptions = {}): Promise<ConvertResult> {
  ensurePixelBuffers();
  const psd = readPsd(toStandaloneBuffer(bytes), { useImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  return convertPsd(psd, options);
}

/** 项目包里的全部文件（manifest.json、uiir.json、assets/…）。 */
export function packageFiles(project: UiProject, files: PackageFile[]): PackageFile[] {
  const encoder = new TextEncoder();
  return [
    { relativePath: "manifest.json", bytes: encoder.encode(`${JSON.stringify(PROJECT_PACKAGE_MANIFEST, null, 2)}\n`), mimeType: "application/json" },
    { relativePath: "uiir.json", bytes: encoder.encode(serializeProject(project)), mimeType: "application/json" },
    ...files,
  ];
}
