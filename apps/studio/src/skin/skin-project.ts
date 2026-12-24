import JSZip from "jszip";
import {
  SKIN_PACKAGE_FORMAT, canvasToSkin, encodePngFast, listSkinFrames, skinNodeViews,
  type Rgba, type SkinFrame, type SkinNodeView, type SkinTemplate,
} from "@cocos-ui-studio/psd-import";
import {
  checkedPath, droppedFiles, indexSkinFiles, MAX_ARCHIVE_BYTES, MAX_ENTRIES, MAX_IMAGE_BYTES, MAX_MANIFEST_BYTES,
  pickedFiles, SkinLimitError, SkinPaths, type SkinInput,
} from "./skin-archive";
import { fileStem, openImages } from "./skin-files";
import { decodeBytes, IMAGE_PATH, imageFormat, sha256Hex } from "./skin-images";
import { isText, validateTemplate, warningList } from "./skin-validate";

export { buildAssetZip, matchSkinFiles } from "./skin-files";
export { decodeImage, fitSkinFile, sha256Hex } from "./skin-images";

export interface SkinProject {
  source: "cocos" | "sample" | "images" | "snapshot";
  sample?: "lobby" | "shop";
  folderName: string;
  template: SkinTemplate;
  /** 按 image.uuid 保存原图文件与像素。Cocos 校验的是文件字节，不能从像素重新压缩来计算。 */
  files: Map<string, Uint8Array>;
  originals: Map<string, Rgba>;
  hashes: Map<string, string>;
  /** 重开的编辑记录按 frameUuid 存放，不能把合成后的图集当作原图。 */
  replacements?: Map<string, Replacement>;
  frames: SkinFrame[];
  views: SkinNodeView[];
  warnings: string[];
}

export interface Replacement {
  image: Rgba;
  fileName: string;
  warning?: string;
}

export interface SkinOpenOptions {
  signal?: AbortSignal;
  asImages?: boolean;
  chooseTemplate?: (paths: string[]) => Promise<string | undefined>;
  confirmImages?: (reason: string) => Promise<boolean>;
}

export const SKIN_PROJECT_FORMAT = "assetclean/skin-project";
const PROJECT_FILE = "skin-project.json";
interface ProjectManifest {
  format: typeof SKIN_PROJECT_FORMAT;
  version: 1;
  source: SkinProject["source"];
  sample?: SkinProject["sample"];
  folderName: string;
  template: SkinTemplate;
  warnings: string[];
  originals: { uuid: string; file: string; hash: string }[];
  replacements: { frameUuid: string; file: string; hash: string; fileName: string; warning?: string }[];
}

type Reader = (path: string, limit: number) => Promise<Uint8Array>;
const cancelled = () => new DOMException("已取消导入。", "AbortError");

export function loadSkinFolder(files: File[], options: SkinOpenOptions = {}): Promise<SkinProject> {
  return openFiles(pickedFiles(files), options);
}

export async function loadDroppedSkinFolder(transfer: DataTransfer, options: SkinOpenOptions = {}): Promise<SkinProject> {
  return openFiles(await droppedFiles(transfer, options.signal), options);
}

async function openFiles(local: ReturnType<typeof pickedFiles>, options: SkinOpenOptions) {
  const { signal, chooseTemplate, confirmImages } = options;
  const first = local[0];
  const folder = first?.path.includes("/") ? first.path.split("/")[0]! : first?.file.name.replace(/\.zip$/i, "") || "换皮";
  const entries = await indexSkinFiles(local, signal);
  const templates = entries.filter(({ path }) => /(^|\/)(template|skin-project)\.json$/i.test(path));
  const isDelta = entries.some(({ path }) => /(^|\/)skin\.json$/i.test(path));
  const assetRoots = new Set<string>();
  const projectDirs = new Set<string>();
  for (const { path } of entries) {
    const assets = path.match(/^((?:[^/]+\/)?)assets\//i);
    if (assets) {
      assetRoots.add(assets[0]);
      if (/\.(prefab|scene|meta|js|ts)$/i.test(path)) projectDirs.add(assets[1]!);
    }
    const config = path.match(/^((?:[^/]+\/)?)(?:package|project)\.json$/i);
    if (config) projectDirs.add(config[1]!);
  }
  const projects = [...assetRoots].filter(root => projectDirs.has(root.slice(0, -"assets/".length)));
  const projectRoot = projects[0];
  if (projectRoot && !templates.some(({ path }) => !path.includes("/"))) {
    if (projects.length > 1) throw new Error("发现多个 Creator 工程，请单独选择一个工程目录。");
    const assets = entries.filter(({ path }) => path.startsWith(projectRoot));
    const count = assets.filter(({ path }) => IMAGE_PATH.test(path)).length;
    const prefabs = assets.filter(({ path }) => /\.prefab$/i.test(path)).length;
    const reason = `assets/ 中找到 ${count} 张贴图，${prefabs ? `发现 ${prefabs} 个 Prefab，可先用 Cocos 插件导出布局` : "未发现 Prefab"}。按普通素材打开只保留相对路径，无法还原代码生成的界面布局。`;
    if (!count) throw new Error(reason + "请先准备可用的 PNG、JPG、WebP 或试用星港示例。");
    if (!options.asImages && confirmImages && !await confirmImages(reason)) throw cancelled();
    const root = projectRoot.slice(0, -"assets/".length);
    const project = await openImages(folder, assets.map((item) => ({ ...item, path: item.path.slice(root.length) })), signal);
    project.warnings.unshift(reason);
    return project;
  }
  if (isDelta && !templates.length) throw new Error("这是引擎更新包，请在插件中检查或打开原换皮工程。");
  if (options.asImages || !templates.length) return openImages(folder, entries, signal);

  let selected = templates[0]!;
  if (templates.length > 1) {
    const paths = templates.map((item) => item.path);
    if (!chooseTemplate) throw new Error(`发现多个模板，请选择其中一个目录：${paths.slice(0, 5).join("、")}`);
    const choice = await chooseTemplate(paths);
    signal?.throwIfAborted();
    if (!choice) throw cancelled();
    const found = templates.find((item) => item.path === choice);
    if (!found) throw new Error("没有找到所选模板。");
    selected = found;
  }
  const root = selected.path.slice(0, selected.path.lastIndexOf("/") + 1);
  const name = root.split("/").at(-2) || folder;
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const read: Reader = async (path, limit) => {
    signal?.throwIfAborted();
    const file = byPath.get(root + checkedPath(path));
    if (!file) throw new Error(`缺少原图或工程文件 ${root}${path}，请重新选择完整的工程。`);
    if (file.size > limit) throw new SkinLimitError(`${file.path} 超出大小限制。`);
    return file.read();
  };
  const manifest = selected.path.slice(root.length);
  const project = await loadWith(name, manifest, read, signal);
  if (!project.frames.some((frame) => frame.writable) && project.source === "cocos") {
    const images = entries.filter((item) => item.path.startsWith(root) && IMAGE_PATH.test(item.path));
    if (!images.length) throw new Error(`${selected.path} 没有可换节点或贴图，请选择其他目录或打开星港示例。`);
    if (!confirmImages) return project;
    if (!await confirmImages(`${selected.path} 没有可换节点，可将目录内的 ${images.length} 张图按普通素材打开。`)) throw cancelled();
    return openImages(name, images.map((item) => ({ ...item, path: item.path.slice(root.length) })), signal);
  }
  return project;
}

/** 仅供开发环境的同源测试夹具使用。 */
export async function loadSkinFromUrl(base: string, signal?: AbortSignal): Promise<SkinProject> {
  const prefix = new URL(base.replace(/\/?$/, "/"), window.location.href);
  if (prefix.origin !== window.location.origin) throw new Error("只允许同源测试目录。");
  const name = decodeURIComponent(prefix.pathname.split("/").at(-2) || "换皮");
  return loadWith(name, "template.json", async (path, limit) => {
    const response = await fetch(new URL(checkedPath(path).split("/").map(encodeURIComponent).join("/"), prefix), { signal, redirect: "error" });
    if (!response.ok || !response.body) throw new Error(`找不到 ${path}。`);
    let size = 0;
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.length;
        if (size > limit) throw new SkinLimitError(`${path} 超出大小限制。`);
        controller.enqueue(chunk);
      },
    }));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }, signal);
}

function validateManifest(value: ProjectManifest) {
  if (value?.format !== SKIN_PROJECT_FORMAT || value.version !== 1) throw new Error("skin-project.json 格式或版本不支持，请选择版本 1 的换皮工程。");
  if (!isText(value.folderName) || !["images", "sample", "cocos", "snapshot"].includes(value.source)
    || (value.source === "sample" ? value.sample !== "lobby" && value.sample !== "shop" : value.sample !== undefined)
    || !Array.isArray(value.originals) || !Array.isArray(value.replacements)) throw new Error("skin-project.json 的来源或文件清单无效。");
  const paths = new SkinPaths();
  for (const row of [...value.originals, ...value.replacements]) {
    if (!isText(row?.file) || !isText(row.hash) || !/^[0-9a-f]{64}$/.test(row.hash)) throw new Error("工程文件缺少有效的 SHA-256 校验值。");
    paths.add(row.file);
  }
  for (const row of value.replacements) {
    if (!isText(row.fileName, 4096) || row.warning !== undefined && !isText(row.warning, 4096)) {
      throw new Error(`替换记录无效：${row.file}`);
    }
  }
}

async function loadWith(folder: string, path: string, read: Reader, signal?: AbortSignal): Promise<SkinProject> {
  const bytes = await read(path, MAX_MANIFEST_BYTES);
  let json;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`${path} 不是有效的 JSON。`);
  }
  const saved: ProjectManifest | undefined = path.toLowerCase() === PROJECT_FILE ? json : undefined;
  if (path.toLowerCase() === PROJECT_FILE) validateManifest(json);
  const template: SkinTemplate = saved ? saved.template : json;
  const source = saved?.source ?? (json?.source === "snapshot" ? "snapshot" : "cocos");
  validateTemplate(template, source);
  const warnings = warningList(json.warnings);
  const savedFiles = new Map(saved?.originals.map((row) => [row.uuid, row]));
  if (saved && (savedFiles.size !== template.images.length || saved.originals.length !== savedFiles.size)) throw new Error("工程原图清单数量不一致或存在重复映射。");
  const originals = new Map<string, Rgba>();
  const files = new Map<string, Uint8Array>();
  const hashes = new Map<string, string>();
  const batch = { pixels: 0 };
  for (const image of template.images) {
    const row = savedFiles.get(image.uuid);
    if (saved && (!row || !/^originals\/\d+\.(png|jpe?g|webp)$/i.test(row.file) || imageFormat(row.file) !== imageFormat(image.file))) {
      throw new Error(`工程原图映射无效：${image.file}`);
    }
    const file = row?.file ?? image.file;
    const data = await read(file, MAX_IMAGE_BYTES);
    const hash = await sha256Hex(data);
    if (row && row.hash !== hash) throw new Error(`原图 SHA-256 校验失败：${file}`);
    const pixels = await decodeChecked(data, file, image, batch, signal);
    originals.set(image.uuid, pixels);
    files.set(image.uuid, data);
    hashes.set(image.uuid, hash);
  }
  const frames = listSkinFrames(template);
  if (source === "images") {
    if (frames.length !== originals.size || frames.some((frame) => !frame.whole || frame.nodes.length !== 1
      || frame.sprite.rect.width !== frame.size.width || frame.sprite.rect.height !== frame.size.height)) {
      throw new Error("普通素材必须逐张对应原图，不能将图集子图覆盖为整图。");
    }
    for (const frame of frames) frame.writable = true;
  }
  const project: SkinProject = {
    source, folderName: saved?.folderName ?? folder, template, files, originals, hashes,
    frames, views: skinNodeViews(template), warnings,
  };
  if (saved) {
    if (saved.sample) project.sample = saved.sample;
    const byUuid = new Map(frames.map((frame) => [frame.frameUuid, frame]));
    const edits = { pixels: 0 };
    project.replacements = new Map();
    for (const row of saved.replacements) {
      const frame = byUuid.get(row.frameUuid);
      if (!frame?.writable || project.replacements.has(row.frameUuid) || !/^replacements\/\d+\.png$/.test(row.file)) {
        throw new Error(`替换记录无效或重复：${row.file}`);
      }
      const data = await read(row.file, MAX_IMAGE_BYTES);
      if (await sha256Hex(data) !== row.hash) throw new Error(`替换图 SHA-256 校验失败：${row.file}`);
      const image = await decodeChecked(data, row.file, frame.size, edits, signal);
      project.replacements.set(row.frameUuid, { image, fileName: row.fileName, ...(row.warning ? { warning: row.warning } : {}) });
    }
  }
  signal?.throwIfAborted();
  return project;
}

async function decodeChecked(bytes: Uint8Array, path: string, expected: { width: number; height: number }, budget: { pixels: number }, signal?: AbortSignal) {
  try {
    const image = await decodeBytes(bytes, path, budget, signal);
    if (image.width !== expected.width || image.height !== expected.height) throw new Error(`尺寸不符，应为 ${expected.width}×${expected.height}，实际 ${image.width}×${image.height}。`);
    return image;
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`${path}：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 工程 ZIP 自包含布局、原始字节和按帧保存的修改，可多次重开和恢复。 */
export async function buildSkinProjectZip(project: SkinProject, replacements = project.replacements ?? new Map<string, Replacement>()) {
  validateTemplate(project.template, project.source);
  if (project.template.images.length + replacements.size + 1 > MAX_ENTRIES) throw new SkinLimitError("工程文件过多，请拆分素材。");
  const zip = new JSZip();
  const manifest: ProjectManifest = {
    format: SKIN_PROJECT_FORMAT, version: 1, folderName: project.folderName,
    source: project.source, sample: project.sample, template: project.template,
    warnings: warningList(project.warnings.map(line => line.length > 4096 ? line.slice(0, 4095) + "…" : line)),
    originals: [], replacements: [],
  };
  let total = 0;
  const add = async (file: string, data: Uint8Array) => {
    total += data.length;
    if (data.length > MAX_IMAGE_BYTES || total > MAX_ARCHIVE_BYTES) throw new SkinLimitError("工程图片过大，请拆分素材。");
    zip.file(file, data, { createFolders: false });
    return { file, hash: await sha256Hex(data) };
  };
  for (const image of project.template.images) {
    const pixels = project.originals.get(image.uuid);
    if (!pixels) throw new Error(`缺少原图 ${image.file}。`);
    const bytes = project.files.get(image.uuid) ?? (project.source === "sample" ? await encodePngFast(pixels) : undefined);
    if (!bytes) throw new Error(`缺少原始文件 ${image.file}，请重新导入。`);
    const row = await add(`originals/${manifest.originals.length}${image.ext.toLowerCase()}`, bytes);
    if (project.source === "cocos" && project.hashes.get(image.uuid) !== row.hash) throw new Error(`原图已改变：${image.file}`);
    manifest.originals.push({ uuid: image.uuid, ...row });
  }
  for (const [frameUuid, { image, fileName, warning }] of replacements) {
    const frame = project.frames.find((item) => item.frameUuid === frameUuid);
    if (!frame?.writable || frame.size.width !== image.width || frame.size.height !== image.height) throw new Error(`替换图尺寸或映射不正确：${fileName}`);
    const row = await add(`replacements/${manifest.replacements.length}.png`, await encodePngFast(image));
    manifest.replacements.push({ frameUuid, fileName, warning, ...row });
  }
  validateManifest(manifest);
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  if (json.length > MAX_MANIFEST_BYTES || json.length + total > MAX_ARCHIVE_BYTES) throw new SkinLimitError("工程包过大，请拆分素材。");
  zip.file(PROJECT_FILE, json);
  const blob = await zip.generateAsync({ type: "blob" });
  if (blob.size > MAX_ARCHIVE_BYTES) throw new SkinLimitError("工程包超过 256 MiB，请拆分素材。");
  return { blob, fileName: fileStem(project.folderName) + "_换皮工程.zip", images: replacements.size };
}

/** 只有真实 Cocos 模板可生成引擎更新包，保留插件使用的 skin.json v1 差量格式。 */
export async function buildSkinZip(project: SkinProject, replacements: Map<string, Replacement>) {
  if (project.source !== "cocos") throw new Error("仅 Cocos 导出的 Prefab 模板可生成引擎更新包。");
  validateTemplate(project.template, "cocos");
  const images = new Map([...replacements].map(([frameUuid, item]) => [frameUuid, item.image]));
  const result = await canvasToSkin(project.template, project.originals, images);
  if (!result.images.length) throw new Error("没有可写回的图片。");
  const zip = new JSZip();
  const paths = new SkinPaths();
  const entries = [];
  for (const { bytes, ...image } of result.images) {
    const original = project.files.get(image.uuid);
    const sourceHash = project.hashes.get(image.uuid);
    if (!original || !sourceHash || await sha256Hex(original) !== sourceHash) throw new Error(`无法核对原图：${image.url}`);
    paths.add(image.file);
    zip.file(image.file, bytes);
    entries.push({ ...image, sourceHash, hash: await sha256Hex(bytes) });
  }
  const manifest = {
    format: SKIN_PACKAGE_FORMAT, version: 1, createdAt: new Date().toISOString(), source: "canvas",
    prefab: project.template.prefab, images: entries, stats: result.stats,
    warnings: [...[...replacements.values()].flatMap((item) => item.warning ? [item.warning] : []), ...result.warnings],
  };
  zip.file("skin.json", JSON.stringify(manifest, null, 2) + "\n");
  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  return { blob, fileName: fileStem(project.template.prefab.name) + "_画布换皮.zip", images: result.images.length, nodes: result.stats.changedNodes };
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
