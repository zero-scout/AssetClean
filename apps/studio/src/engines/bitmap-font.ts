import type { UiProject } from "@cocos-ui-studio/uiir";
import type JSZip from "jszip";
import type { StudioAsset } from "../model";
import { sha256Hex } from "./hash";
import { readPngDimensions, unescapeXml } from "./xml";

// 只定位单页 BMFont 的 file 值，不重新序列化字库或更改字形记录。
function bitmapPage(text: string) {
  if (/^\uFEFF?BMF|[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(text)) return;
  const xml = text.trimStart().startsWith("<");
  const records = xml
    ? /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(page|common)(?=[\s/>])[^<>]*>/g
    : /^[ \t\uFEFF]*(page|common)\b[^\r\n]*/gm;
  let page: { file: string; rewrite: (name: string) => string } | undefined;
  for (const record of text.matchAll(records)) {
    if (!record[1]) continue;
    let id: string | undefined;
    let file: string | undefined;
    let start = 0;
    for (const attr of record[0].matchAll(/\s([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
      const value = attr[3] ?? attr[4] ?? attr[5];
      if (record[1] === "common") {
        if (attr[1] === "pages" && value !== "1") return;
      } else if (attr[1] === "id") {
        if (id !== undefined) return;
        id = value;
      } else if (attr[1] === "file") {
        if (file !== undefined) return;
        file = value;
        start = record.index + attr.index + attr[0].lastIndexOf(value);
      }
    }
    if (record[1] !== "page") continue;
    if (page || id !== "0" || !file) return;
    const end = start + file.length;
    page = {
      file: xml ? unescapeXml(file) : file,
      rewrite: name => text.slice(0, start) + name + text.slice(end),
    };
  }
  return page;
}

export function rewriteBitmapFontPage(text: string, textureFile: string): string | undefined {
  return bitmapPage(text)?.rewrite(textureFile);
}

/** 描述与图集必须一起改名，且交付副本的内容哈希必须与实际字节一致。 */
export async function relocateBitmapFont(asset: StudioAsset, key: string): Promise<StudioAsset> {
  const page = key + ".png";
  const text = asset.blob && rewriteBitmapFontPage(await asset.blob.text(), page);
  if (!text) throw new Error(`无法安全重命名字库「${asset.fileName}」，需要带单页 PNG 引用的文本或 XML 字库。`);
  return {
    ...asset, fileName: key + ".fnt", relativePath: `assets/fonts/${key}.fnt`,
    texturePath: "assets/fonts/" + page, contentHash: sha256Hex(text),
    blob: new Blob([text], { type: asset.mimeType }),
  };
}

export async function restoreBitmapFonts(
  uiir: UiProject,
  blobsByRel: Map<string, { blob: Blob; width?: number; height?: number }>,
  files: Map<string, JSZip.JSZipObject>,
  sources: Map<string, string>,
  warnings: string[],
): Promise<void> {
  if (!sources.size) return;
  const used = new Set([...blobsByRel.keys()].map(path => path.toLowerCase()));
  for (const asset of uiir.assets) {
    used.add(asset.relativePath.toLowerCase());
    if (asset.texturePath && !sources.has(asset.relativePath)) used.add(asset.texturePath.toLowerCase());
  }
  for (const font of uiir.assets) {
    const source = sources.get(font.relativePath);
    if (font.kind !== "bitmap-font" || !source) continue;
    const blob = blobsByRel.get(font.relativePath)?.blob;
    const page = blob && blob.size <= 16 * 1024 * 1024 ? bitmapPage(await blob.text()) : undefined;
    const file = page?.file.replaceAll("\\", "/").replace(/^\.\//, "");
    const leaf = file?.split("/").at(-1);
    const dir = font.relativePath.slice(0, font.relativePath.lastIndexOf("/") + 1);
    const stem = leaf && /^[\w-][\w.-]*\.png$/i.test(leaf) ? leaf.slice(0, -4) : "glyph";
    let name = stem + ".png";
    for (let n = 2; used.has((dir + name).toLowerCase()); n++) name = stem + "_" + n + ".png";
    // 即使缺图也不能让 hydrateAssetsWithBlobs 绑定规范化时推测的同名普通图片。
    font.texturePath = dir + name;
    used.add(font.texturePath.toLowerCase());
    delete font.textureHash;
    if (!page || !file || !/\.png$/i.test(file) || /[:\u0000-\u001f]/.test(file) || file.split("/").some(p => !p || p === "." || p === "..")) {
      warnings.push("位图字体 " + font.fileName + " 缺少可识别的单页 PNG 引用或路径不安全");
      continue;
    }
    const base = source.slice(0, source.lastIndexOf("/") + 1);
    const path = base + file;
    let entry = files.get(path);
    if (!entry) {
      const lower = path.toLowerCase();
      const matches = [...files.keys()].filter(key => key.startsWith(base) && key.toLowerCase() === lower);
      if (matches.length === 1) entry = files.get(matches[0]);
    }
    const bytes = entry && await entry.async("uint8array");
    const dims = bytes && readPngDimensions(bytes);
    if (!bytes || !dims) {
      warnings.push("位图字体 " + font.fileName + " 的图集缺失、大小写匹配不唯一或 PNG 无效：" + file);
      continue;
    }
    const text = page.rewrite(name);
    font.contentHash = sha256Hex(text);
    font.textureHash = sha256Hex(bytes);
    blobsByRel.set(font.relativePath, { blob: new Blob([text], { type: "text/plain" }) });
    blobsByRel.set(font.texturePath, { blob: new Blob([bytes as BlobPart], { type: "image/png" }), ...dims });
  }
}
