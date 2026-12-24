// 换皮的文件读写（Node 专用）：命令行 bin/skin.mjs 和 Cocos 扩展共用。
// 扩展里没有 node_modules，`npm run build:extension` 会把它（经 node/index.mjs）连同依赖打包成
// extensions/cocos-ui-importer/dist/psd-core.cjs。

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writePsd } from "ag-psd";
import JSZip from "jszip";
import { canvasToSkin, decodePng, fitReplacement, listSkinFrames, psdToSkin, readPsdBytes, templateToPsd, SKIN_PACKAGE_FORMAT, SKIN_TEMPLATE_FORMAT } from "../dist/index.js";

export const TEMPLATE_FILE = "template.json";
export const SKIN_FILE = "skin.json";

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** 文件名里不能用的字符换成下划线。 */
function fileSafe(name) {
  return String(name || "skin").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "skin";
}

/** 读模板目录：template.json + images/ 里的原图（只解码 PNG）。 */
export async function loadSkinTemplate(dir) {
  const file = path.join(dir, TEMPLATE_FILE);
  if (!fs.existsSync(file)) throw new Error(`模板目录里没有 ${TEMPLATE_FILE}：${dir}`);
  const template = JSON.parse(fs.readFileSync(file, "utf8"));
  if (template.format !== SKIN_TEMPLATE_FORMAT || template.version !== 1) throw new Error(`不是受支持的换皮模板：${file}`);
  const images = new Map();
  const hashes = new Map();
  const warnings = [];
  for (const image of template.images) {
    const relative = String(image.file || "").replace(/\\/g, "/");
    if (!relative.startsWith("images/") || relative.split("/").includes("..")) throw new Error(`模板里的图片路径不合法：${image.file}`);
    const imagePath = path.join(dir, ...relative.split("/"));
    // 非 PNG 不解码；生成 PSD 时会按图片提示一次并列出受影响的节点
    if (String(image.ext).toLowerCase() !== ".png") continue;
    if (!fs.existsSync(imagePath)) throw new Error(`模板目录里缺少原图：${relative}`);
    hashes.set(image.uuid, sha256File(imagePath));
    images.set(image.uuid, await decodePng(new Uint8Array(fs.readFileSync(imagePath))));
  }
  return { template, images, hashes, warnings };
}

/** PSD 所在目录（或它的上一级）里找 template.json。 */
export function findTemplateDir(psdFile) {
  let dir = path.dirname(path.resolve(psdFile));
  for (let i = 0; i < 2; i += 1) {
    if (fs.existsSync(path.join(dir, TEMPLATE_FILE))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error(`在 PSD 旁边找不到 ${TEMPLATE_FILE}。请把改好的 PSD 放回当初导出的换皮文件夹里：${path.dirname(path.resolve(psdFile))}`);
}

/** 生成给美术的分层 PSD；默认写到模板目录里，文件名用 Prefab 名。 */
export async function writeSkinPsd(dir, out) {
  const { template, images, warnings } = await loadSkinTemplate(dir);
  const result = templateToPsd(template, images);
  const psdPath = out || path.join(dir, `${fileSafe(template.prefab.name)}.psd`);
  fs.writeFileSync(psdPath, Buffer.from(writePsd(result.psd, { generateThumbnail: false, noBackground: true, invalidateTextLayers: true })));
  return {
    psdPath,
    prefab: template.prefab,
    canvas: template.canvas,
    spriteNodes: template.nodes.filter((node) => node.sprite).length,
    labelNodes: template.nodes.filter((node) => node.label).length,
    images: template.images.length,
    warnings: [...warnings, ...result.warnings],
  };
}

/** 读改好的 PSD，和模板对比，只把改过的原图写进换皮包目录（skin.json + images/）。 */
export async function packSkin(psdFile, dir, out) {
  const { template, images, hashes, warnings } = await loadSkinTemplate(dir);
  const psd = readPsdBytes(fs.readFileSync(psdFile));
  if (psd.width !== template.canvas.width || psd.height !== template.canvas.height) {
    throw new Error(`PSD 画布 ${psd.width}×${psd.height} 和模板 ${template.canvas.width}×${template.canvas.height} 不一致，不要改画布大小。`);
  }
  const result = await psdToSkin(psd, template, images);
  fs.rmSync(path.join(out, "images"), { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "images"), { recursive: true });
  for (const image of result.images) fs.writeFileSync(path.join(out, ...image.file.split("/")), image.bytes);
  const manifest = {
    format: SKIN_PACKAGE_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    psd: path.basename(psdFile),
    prefab: template.prefab,
    images: result.images.map(({ bytes, ...image }) => ({
      ...image,
      // 导出模板时原图的指纹：写回前对比，防止覆盖导出之后别人对这张图的改动
      sourceHash: hashes.get(image.uuid) ?? null,
      hash: crypto.createHash("sha256").update(bytes).digest("hex"),
    })),
    stats: result.stats,
    warnings: [...warnings, ...result.warnings],
  };
  fs.writeFileSync(path.join(out, SKIN_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return { skinDir: path.resolve(out), manifest };
}

/** 换皮包（skin.json）的基本校验：格式、版本、图片路径只能在 images/ 下。 */
export function validateSkinManifest(manifest, where) {
  if (!manifest || manifest.format !== SKIN_PACKAGE_FORMAT || manifest.version !== 1) throw new Error(`不是受支持的换皮包：${where}`);
  if (!manifest.prefab?.uuid || !Array.isArray(manifest.images)) throw new Error(`换皮包内容不完整：${where}`);
  for (const image of manifest.images) {
    const relative = String(image.file || "");
    if (!/^images\/[^/\\]+\.png$/i.test(relative) || relative.includes("..")) throw new Error(`换皮包里的文件路径不合法：${image.file}`);
  }
  return manifest;
}

/**
 * 网页编辑器导出的换皮包（.zip，里面是 skin.json + images/）解到 out 目录。
 * 只取 skin.json 和它列出的图片，别的文件一律不解；路径不合法直接拒绝。
 */
export async function extractSkinZip(zipFile, out) {
  const zip = await JSZip.loadAsync(fs.readFileSync(zipFile));
  // 允许外面多包一层文件夹（有人会把解压后的文件夹再压缩一次）
  const manifestEntry = zip.file(SKIN_FILE) ?? zip.file(/^[^/]+\/skin\.json$/)[0];
  if (!manifestEntry) throw new Error(`压缩包里没有 ${SKIN_FILE}，不是网页编辑器导出的换皮包：${zipFile}`);
  const prefix = manifestEntry.name.slice(0, manifestEntry.name.length - SKIN_FILE.length);
  const manifest = validateSkinManifest(JSON.parse(await manifestEntry.async("string")), zipFile);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "images"), { recursive: true });
  for (const image of manifest.images) {
    const entry = zip.file(`${prefix}${image.file}`);
    if (!entry) throw new Error(`换皮包里缺少文件：${image.file}`);
    fs.writeFileSync(path.join(out, ...image.file.split("/")), await entry.async("nodebuffer"));
  }
  fs.writeFileSync(path.join(out, SKIN_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return { skinDir: path.resolve(out), manifest };
}

/**
 * 不开浏览器模拟网页画布换皮（测试和命令行用）：replacements 是 { 帧 UUID 或帧名字: PNG 文件 }，
 * 新图已经是帧要的尺寸（和网页上一样先 fitReplacement）。写出 skin.json + images/，和网页导出的 zip 内容一致。
 */
export async function packCanvasSkin(dir, replacements, out) {
  const { template, images, hashes } = await loadSkinTemplate(dir);
  const frames = listSkinFrames(template);
  const map = new Map();
  const warnings = [];
  for (const [key, file] of Object.entries(replacements)) {
    const frame = frames.find((item) => item.frameUuid === key) ?? frames.find((item) => item.name.toLowerCase() === key.toLowerCase());
    if (!frame) throw new Error(`模板里没有这张图：${key}`);
    const fitted = fitReplacement(frame, await decodePng(new Uint8Array(fs.readFileSync(file))));
    if (fitted.warning) warnings.push(fitted.warning);
    map.set(frame.frameUuid, fitted.image);
  }
  const result = await canvasToSkin(template, images, map);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "images"), { recursive: true });
  for (const image of result.images) fs.writeFileSync(path.join(out, ...image.file.split("/")), image.bytes);
  const manifest = {
    format: SKIN_PACKAGE_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    source: "canvas",
    prefab: template.prefab,
    images: result.images.map(({ bytes, ...image }) => ({
      ...image,
      sourceHash: hashes.get(image.uuid) ?? null,
      hash: crypto.createHash("sha256").update(bytes).digest("hex"),
    })),
    stats: result.stats,
    warnings: [...warnings, ...result.warnings],
  };
  fs.writeFileSync(path.join(out, SKIN_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return { skinDir: path.resolve(out), manifest };
}

/** 把换皮包目录压成 zip（和网页编辑器导出的一样）。 */
export async function zipSkinDir(dir, zipFile) {
  const zip = new JSZip();
  zip.file(SKIN_FILE, fs.readFileSync(path.join(dir, SKIN_FILE)));
  for (const name of fs.readdirSync(path.join(dir, "images"))) zip.file(`images/${name}`, fs.readFileSync(path.join(dir, "images", name)));
  fs.writeFileSync(zipFile, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  return zipFile;
}
