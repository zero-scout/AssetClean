import { assertValidProject, deserializeProject, serializeProject } from "@cocos-ui-studio/uiir";
import type JSZip from "jszip";
import type { CanvasMode, ProjectI18n, StudioAnimation, StudioAnimationFrame, StudioAnnotation, StudioAudio, StudioComponentDef, StudioFrameMeta, StudioProject, StudioScene, UiProject } from "./model";
import { safeFileStem, syncProjectScenes, toUiProject } from "./model";
import { flushPendingPngs } from "./pending-png";
import { downloadBlob } from "./tools/download";
import type { ProjectSource } from "./workbench/storage";

const manifest = {
  format: "cocos-ui-studio/project-package",
  version: 1,
  uiirPath: "uiir.json",
  assetsDir: "assets",
};

const BUNDLE_FORMAT = "cocos-ui-studio/projects-bundle";
const STUDIO_META_FORMAT = "cocos-ui-studio/studio-meta";
const MAX_ZIP_ENTRIES = 5000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;

export type ProjectArchiveMeta = {
  source?: ProjectSource;
  warnings?: string[];
};

export type ImportedProject = {
  name: string;
  source: ProjectSource;
  warnings: string[];
  project: StudioProject;
};

type StudioAudioMeta = {
  id: string;
  name: string;
  fileName: string;
  mimeType: string;
  kind?: StudioAudio["kind"];
  durationSec?: number;
  createdAt: number;
  archivePath?: string;
};

type StudioAnimationFrameMeta = {
  id: string;
  name: string;
  width: number;
  height: number;
  archivePath: string;
};

type StudioAnimationMeta = {
  id: string;
  name: string;
  fps: number;
  loop: StudioAnimation["loop"];
  width: number;
  height: number;
  frames: StudioAnimationFrameMeta[];
  plist?: string;
  createdAt: number;
};

type StudioMetaFile = {
  format: typeof STUDIO_META_FORMAT;
  version: 1;
  source?: ProjectSource;
  warnings?: string[];
  i18n?: ProjectI18n;
  audios?: StudioAudioMeta[];
  lockedIds?: string[];
  scenes?: StudioScene[];
  activeSceneId?: string;
  components?: StudioComponentDef[];
  componentInstances?: Record<string, string>;
  annotations?: StudioAnnotation[];
  animations?: StudioAnimationMeta[];
  nodeAnimations?: Record<string, string>;
  canvasMode?: CanvasMode;
  frameMeta?: Record<string, StudioFrameMeta>;
};

const PRECOMPRESSED_ENTRY_RE = /\.(png|jpe?g|webp|gif|mp3|ogg|m4a|woff2|zip)$/i;

/**
 * 已经高熵预压缩的二进制媒体/字体/归档按 STORE 写入 ZIP（零主线程 DEFLATE 浪费），
 * 可压缩文本/JSON/XML/YAML/WAV/FNT 保持 DEFLATE Level 6。
 */
export function zipEntryCompressionOptions(path: string): JSZip.JSZipFileOptions {
  if (PRECOMPRESSED_ENTRY_RE.test(path)) {
    return { compression: "STORE" };
  }
  return { compression: "DEFLATE", compressionOptions: { level: 6 } };
}

function safeSegment(value: string, fallback: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+/, "").trim();
  return cleaned || fallback;
}

function normalizeZipPath(raw: string): string | null {
  const path = raw.replaceAll("\\", "/").replace(/\/+/g, "/");
  if (!path || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return null;
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return path;
}

function prefixDir(prefix: string, relPath: string): string {
  return prefix ? `${prefix}/${relPath}` : relPath;
}

async function readZipText(file: JSZip.JSZipObject, label: string): Promise<string> {
  const bytes = await file.async("uint8array");
  if (bytes.byteLength > MAX_JSON_BYTES) throw new Error(`${label} 体积过大，拒绝导入`);
  return new TextDecoder("utf-8").decode(bytes);
}

async function populateProjectZip(zip: JSZip, prefix: string, project: StudioProject, meta?: ProjectArchiveMeta): Promise<void> {
  await flushPendingPngs(project);
  const uiir = assertExportable(project);
  const addEntry = (relPath: string, data: string | ArrayBuffer) => {
    const fullPath = prefixDir(prefix, relPath);
    zip.file(fullPath, data, zipEntryCompressionOptions(fullPath));
  };
  addEntry("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  addEntry("uiir.json", serializeProject(uiir));
  // 扩展契约要求项目包始终包含 assets/，即使当前没有二进制资源。
  zip.folder(prefixDir(prefix, "assets"));

  for (const asset of project.assets) {
    if (asset.blob) {
      addEntry(asset.relativePath, await asset.blob.arrayBuffer());
    }
    if (asset.texturePath && asset.textureBlob) {
      addEntry(asset.texturePath, await asset.textureBlob.arrayBuffer());
    }
  }

  if (
    meta ||
    project.i18n ||
    (project.audios && project.audios.length > 0) ||
    (project.lockedIds && project.lockedIds.length > 0) ||
    (project.scenes && project.scenes.length > 0) ||
    project.activeSceneId ||
    (project.components && project.components.length > 0) ||
    (project.componentInstances && Object.keys(project.componentInstances).length > 0) ||
    (project.annotations && project.annotations.length > 0) ||
    (project.animations && project.animations.length > 0) ||
    (project.nodeAnimations && Object.keys(project.nodeAnimations).length > 0) ||
    Boolean(project.canvasMode) ||
    Boolean(project.frameMeta && Object.keys(project.frameMeta).length > 0)
  ) {
    const audioEntries: StudioAudioMeta[] = [];
    for (const audio of project.audios ?? []) {
      let archivePath: string | undefined;
      if (audio.blob) {
        archivePath = `audio/${safeSegment(audio.id, "audio")}-${safeSegment(audio.fileName, "sound.mp3")}`;
        addEntry(archivePath, await audio.blob.arrayBuffer());
      }
      audioEntries.push({
        id: audio.id,
        name: audio.name,
        fileName: audio.fileName,
        mimeType: audio.mimeType,
        ...(audio.kind ? { kind: audio.kind } : {}),
        ...(audio.durationSec !== undefined ? { durationSec: audio.durationSec } : {}),
        createdAt: audio.createdAt,
        ...(archivePath ? { archivePath } : {}),
      });
    }
    const animationEntries: StudioAnimationMeta[] = [];
    for (const anim of project.animations ?? []) {
      const animDir = `animations/${safeSegment(anim.id, "anim")}`;
      const frameEntries: StudioAnimationFrameMeta[] = [];
      for (let i = 0; i < anim.frames.length; i += 1) {
        const frame = anim.frames[i]!;
        const frameFile = `${String(i + 1).padStart(3, "0")}-${safeSegment(frame.name, `frame_${i + 1}.png`)}`;
        const archivePath = `${animDir}/${frameFile.endsWith(".png") ? frameFile : `${frameFile}.png`}`;
        addEntry(archivePath, await frame.blob.arrayBuffer());
        frameEntries.push({
          id: frame.id,
          name: frame.name,
          width: frame.width,
          height: frame.height,
          archivePath,
        });
      }
      animationEntries.push({
        id: anim.id,
        name: anim.name,
        fps: anim.fps,
        loop: anim.loop,
        width: anim.width,
        height: anim.height,
        frames: frameEntries,
        ...(anim.plist ? { plist: anim.plist } : {}),
        createdAt: anim.createdAt,
      });
    }
    const syncedScenes = project.scenes && project.scenes.length > 0 ? syncProjectScenes(project) : undefined;
    const studioMeta: StudioMetaFile = {
      format: STUDIO_META_FORMAT,
      version: 1,
      ...(meta?.source ? { source: meta.source } : {}),
      ...(meta?.warnings && meta.warnings.length > 0 ? { warnings: meta.warnings } : {}),
      ...(project.i18n ? { i18n: project.i18n } : {}),
      ...(audioEntries.length > 0 ? { audios: audioEntries } : {}),
      ...(project.lockedIds && project.lockedIds.length > 0 ? { lockedIds: project.lockedIds } : {}),
      ...(syncedScenes ? { scenes: syncedScenes.scenes, activeSceneId: syncedScenes.activeSceneId } : project.activeSceneId ? { activeSceneId: project.activeSceneId } : {}),
      ...(project.components && project.components.length > 0 ? { components: project.components } : {}),
      ...(project.componentInstances && Object.keys(project.componentInstances).length > 0 ? { componentInstances: project.componentInstances } : {}),
      ...(project.annotations && project.annotations.length > 0 ? { annotations: project.annotations } : {}),
      ...(animationEntries.length > 0 ? { animations: animationEntries } : {}),
      ...(project.nodeAnimations && Object.keys(project.nodeAnimations).length > 0 ? { nodeAnimations: project.nodeAnimations } : {}),
      ...(project.canvasMode ? { canvasMode: project.canvasMode } : {}),
      ...(project.frameMeta && Object.keys(project.frameMeta).length > 0 ? { frameMeta: project.frameMeta } : {}),
    };
    addEntry("studio.json", `${JSON.stringify(studioMeta, null, 2)}\n`);
  }
}

export async function buildProjectZipBlob(project: StudioProject, meta?: ProjectArchiveMeta): Promise<Blob> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  await populateProjectZip(zip, "", project, meta);
  return zip.generateAsync({ type: "blob" });
}

export async function downloadProjectPackage(project: StudioProject): Promise<void> {
  const { prepareEngineProject } = await import("./engines/textures");
  const archive = await buildProjectZipBlob(await prepareEngineProject(project));
  downloadBlob(archive, `${safeFileStem(project.name)}-cocos-ui.zip`);
}

export async function downloadProjectArchive(project: StudioProject, meta?: ProjectArchiveMeta): Promise<void> {
  const archive = await buildProjectZipBlob(project, meta);
  downloadBlob(archive, `${safeFileStem(project.name)}.assetclean.zip`);
}

/** 工作目录按创建顺序分配文件，编辑和重排项目后仍写回原文件。先保留 Map-2 这种用户原名。 */
export function workDirArchiveNames(items: readonly { id: string; name: string; createdAt: number }[]): string[] {
  const entries = items.map(({ id, name, createdAt }, index) => {
    let stem = safeFileStem(name.normalize()).replace(/[\x00-\x1f]/g, "-");
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem)) stem = "_" + stem;
    return { id, index, createdAt, stem: stem.slice(0, 80).replace(/[\uD800-\uDBFF]$/, "") };
  });
  entries.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const reserved = new Set(entries.map(({ stem }) => stem.toLowerCase()));
  const next = new Map<string, number>();
  const filenames: string[] = [];
  for (const { stem, index } of entries) {
    const key = stem.toLowerCase();
    let serial = next.get(key) ?? 1;
    let candidate = stem;
    if (serial > 1) {
      do {
        const suffix = `-${serial++}`;
        candidate = stem.slice(0, 80 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
      } while (reserved.has(candidate.toLowerCase()));
      reserved.add(candidate.toLowerCase());
    }
    next.set(key, Math.max(2, serial));
    filenames[index] = candidate + ".assetclean.zip";
  }
  return filenames;
}

export async function buildProjectsBundleBlob(
  items: Array<{ name: string; source: ProjectSource; warnings: string[]; project: StudioProject }>,
): Promise<Blob> {
  if (items.length === 0) throw new Error("没有可导出的项目");
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const entries: Array<{ dir: string; name: string }> = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const dir = `projects/${String(index + 1).padStart(3, "0")}-${safeFileStem(item.name)}`;
    await populateProjectZip(zip, dir, item.project, { source: item.source, warnings: item.warnings });
    entries.push({ dir, name: item.name });
  }
  const bundleManifest = {
    format: BUNDLE_FORMAT,
    version: 1,
    exportedAt: Date.now(),
    entries,
  };
  zip.file("manifest.json", `${JSON.stringify(bundleManifest, null, 2)}\n`, zipEntryCompressionOptions("manifest.json"));
  return zip.generateAsync({ type: "blob" });
}

export async function downloadProjectsBundle(
  items: Array<{ name: string; source: ProjectSource; warnings: string[]; project: StudioProject }>,
): Promise<void> {
  const archive = await buildProjectsBundleBlob(items);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(archive, `assetclean-projects-${stamp}.zip`);
}

async function parseSingleAt(files: Map<string, JSZip.JSZipObject>, prefix: string): Promise<ImportedProject> {
  const pick = (rel: string) => files.get(prefixDir(prefix, rel));
  const manifestObj = pick("manifest.json");
  if (!manifestObj) throw new Error("项目包缺少 manifest.json");
  let parsedManifest: Record<string, unknown>;
  try {
    parsedManifest = JSON.parse(await readZipText(manifestObj, "manifest.json")) as Record<string, unknown>;
  } catch {
    throw new Error("manifest.json 不是有效的 JSON");
  }
  if (parsedManifest.format !== manifest.format || parsedManifest.version !== 1) {
    throw new Error("不支持的项目包格式，需要 cocos-ui-studio/project-package v1");
  }
  const uiirRel = typeof parsedManifest.uiirPath === "string" ? normalizeZipPath(parsedManifest.uiirPath) : null;
  const assetsDir = typeof parsedManifest.assetsDir === "string" ? normalizeZipPath(parsedManifest.assetsDir) : null;
  if (!uiirRel || !assetsDir) throw new Error("manifest.json 里的路径不合法");

  const uiirObj = pick(uiirRel);
  if (!uiirObj) throw new Error(`项目包缺少 ${uiirRel}`);
  const uiir = deserializeProject(await readZipText(uiirObj, uiirRel));

  const readBlob = async (rel: string, mimeType: string, label: string): Promise<Blob> => {
    const norm = normalizeZipPath(rel);
    if (!norm || (!norm.startsWith(`${assetsDir}/`) && !norm.startsWith("audio/") && !norm.startsWith("animations/"))) {
      throw new Error(`${label} 的路径不合法：${rel}`);
    }
    const obj = pick(norm);
    if (!obj) throw new Error(`项目包缺少资源文件：${norm}`);
    const bytes = await obj.async("uint8array");
    return new Blob([bytes as BlobPart], { type: mimeType || "application/octet-stream" });
  };

  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const assets = await Promise.all(
    uiir.assets.map(async (asset) => {
      const normRel = normalizeZipPath(asset.relativePath);
      if (!normRel || !normRel.startsWith(`${assetsDir}/`)) throw new Error(`资源路径必须位于 ${assetsDir}/ 下：${asset.relativePath}`);
      const blob = await readBlob(normRel, asset.mimeType, asset.relativePath);
      const textureBlob = asset.texturePath ? await readBlob(asset.texturePath, "image/png", asset.texturePath) : undefined;
      const preview = asset.kind === "bitmap-font" ? textureBlob : blob;
      return {
        ...asset,
        blob,
        ...(textureBlob ? { textureBlob } : {}),
        ...(canPreview && preview ? { previewUrl: URL.createObjectURL(preview) } : {}),
      };
    }),
  );

  let source: ProjectSource = uiir.root.children.some((child) => child.source === "psd") ? "psd" : "blank";
  let warnings: string[] = [];
  let i18n: ProjectI18n | undefined;
  let audios: StudioAudio[] | undefined;
  let lockedIds: string[] | undefined;
  let scenes: StudioScene[] | undefined;
  let activeSceneId: string | undefined;
  let components: StudioComponentDef[] | undefined;
  let componentInstances: Record<string, string> | undefined;
  let annotations: StudioAnnotation[] | undefined;
  let animations: StudioAnimation[] | undefined;
  let nodeAnimations: Record<string, string> | undefined;
  let canvasMode: CanvasMode | undefined;
  let frameMeta: Record<string, StudioFrameMeta> | undefined;

  const studioObj = pick("studio.json");
  if (studioObj) {
    let rawMeta: Partial<StudioMetaFile>;
    try {
      rawMeta = JSON.parse(await readZipText(studioObj, "studio.json")) as Partial<StudioMetaFile>;
    } catch {
      throw new Error("studio.json 不是有效的 JSON");
    }
    if (rawMeta.format === STUDIO_META_FORMAT && rawMeta.version === 1) {
      if (rawMeta.source === "psd" || rawMeta.source === "png" || rawMeta.source === "blank") source = rawMeta.source;
      if (Array.isArray(rawMeta.warnings)) warnings = rawMeta.warnings.filter((w): w is string => typeof w === "string");
      if (rawMeta.i18n && typeof rawMeta.i18n === "object" && rawMeta.i18n.langs && typeof rawMeta.i18n.langs === "object") {
        i18n = rawMeta.i18n;
      }
      if (Array.isArray(rawMeta.lockedIds)) {
        const list = rawMeta.lockedIds.filter((id): id is string => typeof id === "string" && id.length > 0);
        if (list.length > 0) lockedIds = list;
      }
      if (Array.isArray(rawMeta.scenes)) {
        const valid = rawMeta.scenes.filter(
          (scene): scene is StudioScene =>
            Boolean(scene && typeof scene === "object" && typeof scene.id === "string" && typeof scene.name === "string" && scene.canvas && scene.root),
        );
        if (valid.length > 0) scenes = valid;
      }
      if (typeof rawMeta.activeSceneId === "string" && rawMeta.activeSceneId) {
        activeSceneId = rawMeta.activeSceneId;
      }
      if (Array.isArray(rawMeta.components)) {
        const valid = rawMeta.components.filter(
          (comp): comp is StudioComponentDef =>
            Boolean(comp && typeof comp === "object" && typeof comp.id === "string" && typeof comp.name === "string" && comp.root),
        );
        if (valid.length > 0) components = valid;
      }
      if (rawMeta.componentInstances && typeof rawMeta.componentInstances === "object" && !Array.isArray(rawMeta.componentInstances)) {
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawMeta.componentInstances)) {
          if (k !== "__proto__" && typeof v === "string" && v.length > 0) map[k] = v;
        }
        if (Object.keys(map).length > 0) componentInstances = map;
      }
      if (Array.isArray(rawMeta.annotations)) {
        const valid = rawMeta.annotations.filter(
          (anno): anno is StudioAnnotation =>
            Boolean(anno && typeof anno === "object" && typeof anno.id === "string" && typeof anno.nodeId === "string" && typeof anno.text === "string"),
        );
        if (valid.length > 0) annotations = valid;
      }
      if (Array.isArray(rawMeta.audios) && rawMeta.audios.length > 0) {
        audios = [];
        for (const entry of rawMeta.audios) {
          if (!entry || typeof entry.id !== "string" || typeof entry.fileName !== "string") continue;
          const mimeType = typeof entry.mimeType === "string" ? entry.mimeType : "audio/mpeg";
          let blob: Blob | undefined;
          if (typeof entry.archivePath === "string") {
            const normAudio = normalizeZipPath(entry.archivePath);
            if (!normAudio || !normAudio.startsWith("audio/")) throw new Error(`声音路径不合法：${entry.archivePath}`);
            const audioObj = pick(normAudio);
            if (audioObj) blob = new Blob([await audioObj.async("uint8array") as BlobPart], { type: mimeType });
          }
          audios.push({
            id: entry.id,
            name: typeof entry.name === "string" ? entry.name : entry.fileName,
            fileName: entry.fileName,
            mimeType,
            ...(entry.kind ? { kind: entry.kind } : {}),
            ...(typeof entry.durationSec === "number" ? { durationSec: entry.durationSec } : {}),
            createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Date.now(),
            ...(blob ? { blob } : {}),
            ...(canPreview && blob ? { previewUrl: URL.createObjectURL(blob) } : {}),
          });
        }
      }
      if (rawMeta.nodeAnimations && typeof rawMeta.nodeAnimations === "object" && !Array.isArray(rawMeta.nodeAnimations)) {
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawMeta.nodeAnimations)) {
          if (k !== "__proto__" && typeof v === "string" && v.length > 0) map[k] = v;
        }
        if (Object.keys(map).length > 0) nodeAnimations = map;
      }
      if (rawMeta.canvasMode === "freeform" || rawMeta.canvasMode === "fixed") {
        canvasMode = rawMeta.canvasMode;
      }
      if (rawMeta.frameMeta && typeof rawMeta.frameMeta === "object" && !Array.isArray(rawMeta.frameMeta)) {
        const map: Record<string, StudioFrameMeta> = {};
        for (const [k, v] of Object.entries(rawMeta.frameMeta)) {
          if (k !== "__proto__" && v && typeof v === "object" && typeof v.backgroundColor === "string") {
            map[k] = v;
          }
        }
        if (Object.keys(map).length > 0) frameMeta = map;
      }
      if (Array.isArray(rawMeta.animations) && rawMeta.animations.length > 0) {
        animations = [];
        for (const entry of rawMeta.animations) {
          if (!entry || typeof entry.id !== "string" || typeof entry.name !== "string" || !Array.isArray(entry.frames)) continue;
          const frames: StudioAnimationFrame[] = [];
          for (const frameMeta of entry.frames) {
            if (!frameMeta || typeof frameMeta.id !== "string" || typeof frameMeta.archivePath !== "string") continue;
            const normFrame = normalizeZipPath(frameMeta.archivePath);
            if (!normFrame || !normFrame.startsWith("animations/")) throw new Error(`序列帧路径不合法：${frameMeta.archivePath}`);
            const frameObj = pick(normFrame);
            if (!frameObj) continue;
            const blob = new Blob([await frameObj.async("uint8array") as BlobPart], { type: "image/png" });
            frames.push({
              id: frameMeta.id,
              name: typeof frameMeta.name === "string" ? frameMeta.name : `${frameMeta.id}.png`,
              width: typeof frameMeta.width === "number" ? frameMeta.width : entry.width || 1,
              height: typeof frameMeta.height === "number" ? frameMeta.height : entry.height || 1,
              blob,
              ...(canPreview ? { previewUrl: URL.createObjectURL(blob) } : {}),
            });
          }
          if (frames.length > 0) {
            animations.push({
              id: entry.id,
              name: entry.name,
              fps: typeof entry.fps === "number" && entry.fps > 0 ? entry.fps : 12,
              loop: entry.loop === "pingpong" || entry.loop === "once" ? entry.loop : "loop",
              width: typeof entry.width === "number" ? entry.width : frames[0]!.width,
              height: typeof entry.height === "number" ? entry.height : frames[0]!.height,
              frames,
              ...(typeof entry.plist === "string" && entry.plist ? { plist: entry.plist } : {}),
              createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Date.now(),
            });
          }
        }
      }
    }
  }

  return {
    name: uiir.name,
    source,
    warnings,
    project: {
      ...uiir,
      assets,
      ...(i18n ? { i18n } : {}),
      ...(audios && audios.length > 0 ? { audios } : {}),
      ...(lockedIds ? { lockedIds } : {}),
      ...(scenes ? { scenes } : {}),
      ...(activeSceneId ? { activeSceneId } : {}),
      ...(components ? { components } : {}),
      ...(componentInstances ? { componentInstances } : {}),
      ...(annotations ? { annotations } : {}),
      ...(animations && animations.length > 0 ? { animations } : {}),
      ...(nodeAnimations ? { nodeAnimations } : {}),
      ...(canvasMode ? { canvasMode } : {}),
      ...(frameMeta ? { frameMeta } : {}),
    },
  };
}

export async function parseProjectZip(
  input: Blob | ArrayBuffer | Uint8Array,
): Promise<{ kind: "single"; item: ImportedProject } | { kind: "bundle"; items: ImportedProject[] }> {
  const { default: JSZip } = await import("jszip");
  const buffer = input instanceof Blob ? await input.arrayBuffer() : input;
  const zip = await JSZip.loadAsync(buffer);
  const fileMap = new Map<string, JSZip.JSZipObject>();
  let count = 0;
  for (const [rawName, obj] of Object.entries(zip.files)) {
    if (obj.dir) continue;
    count += 1;
    if (count > MAX_ZIP_ENTRIES) throw new Error(`压缩包内文件过多（最多 ${MAX_ZIP_ENTRIES} 个）`);
    const normalized = normalizeZipPath(rawName);
    if (!normalized) throw new Error(`压缩包里包含不安全的路径：${rawName}`);
    fileMap.set(normalized, obj);
  }

  const rootManifest = fileMap.get("manifest.json");
  if (rootManifest) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(await readZipText(rootManifest, "manifest.json")) as Record<string, unknown>;
    } catch {
      throw new Error("manifest.json 不是有效的 JSON");
    }
    if (parsed.format === BUNDLE_FORMAT && parsed.version === 1) {
      if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) throw new Error("备份文件里没有项目");
      const items: ImportedProject[] = [];
      for (const entry of parsed.entries) {
        const dir = typeof (entry as { dir?: unknown })?.dir === "string" ? normalizeZipPath((entry as { dir: string }).dir) : null;
        if (!dir) throw new Error("备份清单里的项目目录不合法");
        items.push(await parseSingleAt(fileMap, dir));
      }
      return { kind: "bundle", items };
    }
    return { kind: "single", item: await parseSingleAt(fileMap, "") };
  }

  // 支持用户把导出的文件夹直接压进一层根目录的 .zip
  const manifests = [...fileMap.keys()].filter((name) => name.endsWith("/manifest.json") && name.split("/").length === 2);
  if (manifests.length === 1) {
    const prefix = manifests[0]!.slice(0, -"/manifest.json".length);
    return { kind: "single", item: await parseSingleAt(fileMap, prefix) };
  }
  throw new Error("未在压缩包内找到 manifest.json（仅支持本工具导出的项目包或全量备份文件）");
}

/**
 * 二进制文件不属于 UIIR 本体：先使用共享 UIIR 包严格校验 JSON，
 * 再确保项目包里的每一个资源都确实有可写入 ZIP 的 Blob。
 */
function assertExportable(project: StudioProject): UiProject {
  const uiir = toUiProject(project);
  assertValidProject(uiir);

  const missingBlobs = project.assets
    .flatMap((asset) => [
      ...(asset.blob ? [] : [asset.relativePath]),
      ...(asset.texturePath && !asset.textureBlob ? [asset.texturePath] : []),
    ]);
  if (missingBlobs.length > 0) {
    throw new Error(`以下资源缺少浏览器 Blob，拒绝导出：${missingBlobs.join("、")}`);
  }

  const seenPaths = new Set<string>();
  const duplicatePaths = project.assets
    .map((asset) => asset.relativePath)
    .filter((relativePath) => (seenPaths.has(relativePath) ? true : (seenPaths.add(relativePath), false)));
  if (duplicatePaths.length > 0) {
    throw new Error(`资源相对路径重复，拒绝导出：${[...new Set(duplicatePaths)].join("、")}`);
  }
  return uiir;
}
