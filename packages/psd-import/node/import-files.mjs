// PSD → 项目包的文件读写（Node 专用）：命令行 bin/psd2package.mjs 和 Cocos 扩展（面板、MCP 的 import_psd）共用。
// 扩展里没有 node_modules，`npm run build:extension` 会把它和 skin-files.mjs 一起打包成
// extensions/cocos-ui-importer/dist/psd-core.cjs。

import fs from "node:fs";
import path from "node:path";
import { convertPsd, outlineLayers, packageFiles, readPsdBytes } from "../dist/index.js";

/** PSD 旁边的同名规则文件：设计稿.psd → 设计稿.rules.json。 */
export function sidecarRulesFile(psdFile) {
  const input = path.resolve(psdFile);
  return path.join(path.dirname(input), `${path.basename(input, path.extname(input))}.rules.json`);
}

/** 规则文件：{ "layers": { "图层路径": "@merge" 或 "新名字" } }，也接受直接写成映射。 */
export function readRulesFile(file) {
  let rules;
  try {
    rules = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`读不了导入规则文件 ${file}：${error.message}`);
  }
  const layers = rules && typeof rules === "object" ? (rules.layers ?? rules) : null;
  if (!layers || typeof layers !== "object" || Array.isArray(layers)) throw new Error(`导入规则文件格式不对：${file}`);
  return layers;
}

/**
 * 读 PSD 并转换（只在内存里，不写文件）。
 * options.name 项目名（默认 PSD 文件名）；options.keepHidden 隐藏图层也生成节点；
 * options.rulesFile 规则文件（不传时自动用 PSD 旁边的 .rules.json，传 false 不用）；
 * options.layerNames 额外规则，同一个图层以它为准；
 * options.outline 同时列出 PSD 的图层路径（写导入规则用），值是最多列多少个。
 */
export async function convertPsdFile(psdFile, options = {}) {
  const psdPath = path.resolve(String(psdFile || ""));
  if (path.extname(psdPath).toLowerCase() !== ".psd" || !fs.existsSync(psdPath)) throw new Error(`找不到 PSD 文件：${psdPath}`);
  const name = options.name || path.basename(psdPath, path.extname(psdPath));
  const sidecar = sidecarRulesFile(psdPath);
  const rulesFile = options.rulesFile === false
    ? null
    : options.rulesFile ? path.resolve(options.rulesFile) : (fs.existsSync(sidecar) ? sidecar : null);
  let layerNames = rulesFile ? readRulesFile(rulesFile) : undefined;
  if (options.layerNames && Object.keys(options.layerNames).length > 0) layerNames = { ...(layerNames || {}), ...options.layerNames };
  const convertOptions = { name, ...(options.keepHidden ? { keepHidden: true } : {}), ...(layerNames ? { layerNames } : {}) };
  const psd = readPsdBytes(fs.readFileSync(psdPath));
  const layers = options.outline ? outlineLayers(psd, Number(options.outline) || 500) : undefined;
  const result = await convertPsd(psd, convertOptions);
  return { psdPath, name, rulesFile, ruleCount: layerNames ? Object.keys(layerNames).length : 0, result, ...(layers ? { layers } : {}) };
}

/** 把转换结果写成项目包目录（manifest.json、uiir.json、assets/）；assets/ 先清空，免得留下旧图。 */
export function writePackage(result, outDir) {
  const target = path.resolve(outDir);
  fs.rmSync(path.join(target, "assets"), { recursive: true, force: true });
  fs.mkdirSync(path.join(target, "assets"), { recursive: true });
  for (const file of packageFiles(result.project, result.files)) {
    const filePath = path.join(target, ...file.relativePath.split("/"));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, file.bytes);
  }
  return target;
}
