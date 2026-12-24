import JSZip from "jszip";
import {
  SKIN_TEMPLATE_FORMAT, applyReplacements, listSkinFrames, skinNodeViews,
  type Rgba, type SkinFrame, type SkinTemplate, type matchReplacementFiles,
} from "@cocos-ui-studio/psd-import";
import { MAX_ARCHIVE_BYTES, MAX_IMAGE_BYTES, SkinLimitError, SkinPaths, type SkinInput } from "./skin-archive";
import { decodeBytes, encodeAsset, IMAGE_PATH, imageFormat, sha256Hex } from "./skin-images";
import type { Replacement, SkinProject } from "./skin-project";

export const MAX_IMAGES = 2048;

export function fileStem(name: string) {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").slice(0, 120) || "skin";
}

/** 普通图片仅借用帧和引用模型。没有节点坐标，视图用缩略图展示。 */
export async function openImages(folderName: string, entries: SkinInput[], signal?: AbortSignal): Promise<SkinProject> {
  const items = entries.filter(({ path }) => IMAGE_PATH.test(path) && !/(^|\/)(__MACOSX\/|\._)/.test(path));
  if (items.length > MAX_IMAGES) throw new SkinLimitError(`单次最多打开 ${MAX_IMAGES} 张图片，请分批选择。`);
  if (items.reduce((sum, item) => sum + item.size, 0) > MAX_ARCHIVE_BYTES) throw new SkinLimitError("素材超过 256 MiB，请分批选择。");
  const template: SkinTemplate = {
    format: SKIN_TEMPLATE_FORMAT, version: 1, canvas: { width: 1, height: 1 },
    prefab: { name: folderName, uuid: "local-images", url: "普通素材" }, nodes: [], images: [],
  };
  const originals = new Map<string, Rgba>();
  const files = new Map<string, Uint8Array>();
  const hashes = new Map<string, string>();
  const warnings: string[] = [];
  const batch = { pixels: 0 };
  for (const entry of items) {
    signal?.throwIfAborted();
    const path = entry.path;
    if (entry.size > MAX_IMAGE_BYTES) throw new SkinLimitError(`${path} 超过单图 64 MiB 上限。`);
    const bytes = await entry.read();
    let image: Rgba;
    try {
      image = await decodeBytes(bytes, path, batch, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof SkinLimitError) throw new SkinLimitError(`${path}：${error.message}`);
      warnings.push(`跳过 ${path}：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const uuid = "image-" + (originals.size + 1);
    const { width, height } = image;
    const rect = { x: 0, y: 0, width, height };
    files.set(uuid, bytes);
    originals.set(uuid, image);
    hashes.set(uuid, await sha256Hex(bytes));
    template.images.push({ uuid, file: path, url: path, ext: path.slice(path.lastIndexOf(".")).toLowerCase(), width, height });
    template.nodes.push({
      layerPath: path, name: path.split("/").pop()!, fileId: null, depth: 1, active: true, hasChildren: false, opacity: 1, rect,
      sprite: {
        imageUuid: uuid, frameUuid: uuid, rect, originalSize: { width, height }, rotated: false, trim: true,
        color: "#ffffffff", type: "simple", insets: { top: 0, left: 0, bottom: 0, right: 0 }, offset: { x: 0, y: 0 },
      },
    });
  }
  signal?.throwIfAborted();
  if (!originals.size) throw new Error(warnings[0] ?? "没有找到 PNG、JPG 或 WebP 图片，也没有换皮工程或 template.json。请选择其他文件或打开星港示例。");
  const frames = listSkinFrames(template).map((frame) => ({ ...frame, writable: true }));
  return { source: "images", folderName, template, originals, files, hashes, warnings, frames, views: skinNodeViews(template) };
}

const key = (name: string) => name.normalize("NFC").toLowerCase();

/** 先按相对路径消歧，仍相同再按格式。两个候选争用同一目标时不能“先到先得”。 */
export function matchSkinFiles(project: SkinProject, files: File[]): ReturnType<typeof matchReplacementFiles> {
  if (files.length > MAX_IMAGES || files.reduce((sum, file) => sum + file.size, 0) > MAX_ARCHIVE_BYTES) {
    throw new SkinLimitError(`批量换图最多 ${MAX_IMAGES} 张、256 MiB，请分批选择。`);
  }
  const byName = new Map<string, SkinFrame[]>();
  for (const frame of project.frames) {
    if (!frame.writable || !project.originals.has(frame.imageUuid)) continue;
    const name = key(frame.name);
    const group = byName.get(name) ?? [];
    group.push(frame);
    byName.set(name, group);
  }
  const result: ReturnType<typeof matchReplacementFiles> = { matches: [], unmatched: [], ambiguous: [] };
  const proposals = new Map<string, Array<{ file: number; path: string; frame: SkinFrame; score: number }>>();
  files.forEach((file, index) => {
    const path = file.webkitRelativePath || file.name;
    const candidates = byName.get(key(file.name.replace(IMAGE_PATH, "")));
    if (!candidates) {
      result.unmatched.push(path);
      return;
    }
    const dirs = key(path).split("/").slice(0, -1).reverse();
    const scores = candidates.map((frame) => {
      const target = key(frame.url).split("/").slice(0, -1).reverse();
      let matches = 0;
      while (matches < dirs.length && dirs[matches] === target[matches]) matches++;
      // 优先选择去掉外层选中目录后的精确路径。只选了子目录时，用最长相同结尾消歧。
      const exact = file.webkitRelativePath && matches === target.length && matches === dirs.length - 1;
      return (exact ? 1_000_000 : matches * 2) + Number(imageFormat(file.name) === imageFormat(frame.url));
    });
    const best = Math.max(...scores);
    const selected = candidates.filter((_, n) => scores[n] === best);
    if (selected.length !== 1) {
      result.ambiguous.push({ file: path, candidates: selected.slice(0, 10).map((frame) => frame.url) });
      return;
    }
    const frame = selected[0]!;
    const choices = proposals.get(frame.frameUuid) ?? [];
    choices.push({ file: index, path, frame, score: best });
    proposals.set(frame.frameUuid, choices);
  });
  for (const [frameUuid, choices] of proposals) {
    const best = Math.max(...choices.map((item) => item.score));
    const winners = choices.filter((item) => item.score === best);
    for (const item of choices) {
      if (winners.length === 1 && winners[0] === item) result.matches.push({ file: item.file, frameUuid });
      else result.ambiguous.push({ file: item.path, candidates: [item.frame.url + "（多个文件匹配同一张图）"] });
    }
  }
  result.matches.sort((a, b) => a.file - b.file);
  return result;
}

export async function buildAssetZip(project: SkinProject, replacements: Map<string, Replacement>, issues: string[] = []) {
  if (project.source !== "images" && project.source !== "snapshot") throw new Error("仅普通素材和运行时快照可按路径导出。");
  const zip = new JSZip();
  const paths = new SkinPaths();
  paths.add("changes.json");
  const updated = new Map<string, Rgba>();
  // 重开工程时，先前的批量匹配结果会随 warnings 一起还原。普通说明不算作跳过的文件。
  const failures = new Set(issues);
  const warnings: string[] = [];
  for (const line of project.warnings) {
    if (/^(跳过 |未匹配|同名冲突|冲突)| 已跳过[：:]/.test(line)) failures.add(line);
    else warnings.push(line);
  }
  const frames = new Map(project.frames.map((frame) => [frame.frameUuid, frame]));
  for (const [id, item] of replacements) {
    const frame = frames.get(id);
    if (!frame?.writable || !project.originals.has(frame.imageUuid)
      || frame.size.width !== item.image.width || frame.size.height !== item.image.height) throw new Error(`无法核对原图或尺寸：${item.fileName}`);
    if (project.source === "images") {
      if (!frame.whole) throw new Error("图集子图不能覆盖整张原图。");
      updated.set(frame.imageUuid, item.image);
    }
  }
  if (project.source === "snapshot") {
    const applied = applyReplacements(project.template, project.originals, new Map([...replacements].map(([id, item]) => [id, item.image])));
    for (const [id, image] of applied.images) updated.set(id, image);
    warnings.push(...applied.warnings);
  }
  const changed = [];
  let total = 0;
  for (const info of project.template.images) {
    const image = updated.get(info.uuid);
    if (!image) continue;
    const path = info.file;
    paths.add(path);
    if (image.width !== info.width || image.height !== info.height) throw new Error(`${path} 导出尺寸与原图不一致。`);
    const bytes = await encodeAsset(image, path);
    total += bytes.length;
    if (total > MAX_ARCHIVE_BYTES) throw new SkinLimitError("导出素材超过 256 MiB，请分批导出。");
    zip.file(path, bytes, { createFolders: false });
    const edits = [...replacements].filter(([id]) => frames.get(id)?.imageUuid === info.uuid)
      .map(([frameUuid, { fileName, warning }]) => ({ frameUuid, fileName, warning }));
    changed.push({ path, edits, width: image.width, height: image.height, hash: await sha256Hex(bytes), sourceHash: project.hashes.get(info.uuid) });
  }
  if (!changed.length) throw new Error("还没有可导出的修改。");
  const conflict = (line: string) => /^(同名冲突|冲突|歧义|重复)/.test(line);
  const notes = [...failures];
  const manifest = {
    format: "assetclean/skin-assets", version: 1, source: project.source, changed, warnings,
    skipped: notes.filter((line) => !conflict(line)), conflicts: notes.filter(conflict),
  };
  zip.file("changes.json", JSON.stringify(manifest, null, 2));
  return { blob: await zip.generateAsync({ type: "blob" }), fileName: fileStem(project.folderName) + "_普通素材.zip", images: changed.length };
}
