import { useSyncExternalStore } from "react";
import { ApiError, currentUserId, peekAccountReady, peekUserId } from "../account/api";
import { flattenNodes, syncProjectScenes, toUiProject, type CanvasMode, type ProjectI18n, type StudioAnimation, type StudioAnimationFrame, type StudioAnnotation, type StudioAsset, type StudioAudio, type StudioComponentDef, type StudioFrameMeta, type StudioProject, type StudioScene, type UiProject } from "../model";
import { revokeProjectUrls } from "../project-lifecycle";
import { flushPendingPngs } from "../pending-png";
import { confirmCloudSave, hashBlob, linkUploadedProject, listProjects, loadProject, loadProjectMeta, loadThumbnail, lookupLocalBlobs, newProjectId, rememberBlobHash, restoreProject, saveProject, setCloudLink, snapshotProject, type CloudLink, type ProjectSource } from "../workbench/storage";
import { captureDownload, checkBlobs, createCloudProject, fetchCloudFile, getCloudProject, getCloudSummary, getCloudVersion, putBlob, saveCloudProject, type CloudFile, type CloudProject, type CloudRole, type SaveBody } from "./api";

/* ==========================================================================
   本机 ⇄ 云端同步

   本机（浏览器里的项目库）始终是工作副本：每次改动先存本机，再在后台推到云端。
   本机记着“上次同步时云端的版本号”；云端的版本号变了而本机也有没同步的改动，就是冲突，
   由用户选用哪一边（两边的旧内容都还留在各自的历史版本里）。
   ========================================================================== */

export type CloudAudioMeta = {
  id: string;
  name: string;
  fileName: string;
  mimeType: string;
  kind?: StudioAudio["kind"];
  durationSec?: number;
  createdAt: number;
  hash: string;
  size: number;
};

export type CloudAnimationFrameMeta = {
  id: string;
  name: string;
  width: number;
  height: number;
  hash: string;
  size: number;
};

export type CloudAnimationMeta = {
  id: string;
  name: string;
  fps: number;
  loop: StudioAnimation["loop"];
  width: number;
  height: number;
  frames: CloudAnimationFrameMeta[];
  plist?: string;
  createdAt: number;
};

/** 项目内容：服务器原样存取，不解读 */
export type CloudDoc = {
  /** 不含图片本体的项目内容（多语言文本表 i18n、批注、场景、组件、帧动画绑定随云端副本一起存，服务器不解读） */
  project: UiProject & {
    i18n?: ProjectI18n;
    lockedIds?: string[];
    scenes?: StudioScene[];
    activeSceneId?: string;
    components?: StudioComponentDef[];
    componentInstances?: Record<string, string>;
    annotations?: StudioAnnotation[];
    nodeAnimations?: Record<string, string>;
    canvasMode?: CanvasMode;
    frameMeta?: Record<string, StudioFrameMeta>;
  };
  /** 项目里每个资源的图片文件（按内容哈希存在云端） */
  files: Array<{ assetId: string; slot: "blob" | "texture"; hash: string; size: number; type: string }>;
  /** 项目里的声音资源元信息 */
  audios?: CloudAudioMeta[];
  /** 项目里的序列帧动画资源元信息 */
  animations?: CloudAnimationMeta[];
  warnings: string[];
  source: ProjectSource;
};

export type Progress = (done: number, total: number) => void;

/* ---------- 打包 / 解包 ---------- */

export { hashBlob };

/** 最多同时跑 size 个任务，按原顺序返回结果。 */
async function pool<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

async function pack(project: StudioProject, meta: { source: ProjectSource; warnings: string[] }, thumbnail?: Blob) {
  await flushPendingPngs(project, rememberBlobHash);
  const slots: Array<{ asset: StudioAsset; slot: "blob" | "texture"; blob: Blob }> = [];
  for (const asset of project.assets) {
    if (asset.blob) slots.push({ asset, slot: "blob", blob: asset.blob });
    if (asset.textureBlob) slots.push({ asset, slot: "texture", blob: asset.textureBlob });
  }
  const audioSlots = (project.audios ?? []).filter((audio): audio is StudioAudio & { blob: Blob } => Boolean(audio.blob));
  const animFrameSlots: Array<{ animId: string; frame: StudioAnimationFrame }> = [];
  for (const anim of project.animations ?? []) {
    for (const frame of anim.frames) animFrameSlots.push({ animId: anim.id, frame });
  }
  const [hashes, audioHashes, animHashes] = await Promise.all([
    pool(slots, 6, (item) => hashBlob(item.blob)),
    pool(audioSlots, 6, (item) => hashBlob(item.blob)),
    pool(animFrameSlots, 6, (item) => hashBlob(item.frame.blob)),
  ]);
  const blobs = new Map<string, Blob>();
  const entries: CloudDoc["files"] = slots.map((item, index) => {
    const hash = hashes[index]!;
    blobs.set(hash, item.blob);
    return { assetId: item.asset.id, slot: item.slot, hash, size: item.blob.size, type: item.blob.type || item.asset.mimeType };
  });
  const audios: CloudAudioMeta[] = audioSlots.map((audio, index) => {
    const hash = audioHashes[index]!;
    blobs.set(hash, audio.blob);
    return {
      id: audio.id,
      name: audio.name,
      fileName: audio.fileName,
      mimeType: audio.mimeType || audio.blob.type || "audio/mpeg",
      ...(audio.kind ? { kind: audio.kind } : {}),
      ...(audio.durationSec !== undefined ? { durationSec: audio.durationSec } : {}),
      createdAt: audio.createdAt,
      hash,
      size: audio.blob.size,
    };
  });
  const frameHashById = new Map<string, string>();
  animFrameSlots.forEach((slot, index) => {
    const hash = animHashes[index]!;
    blobs.set(hash, slot.frame.blob);
    frameHashById.set(`${slot.animId}:${slot.frame.id}`, hash);
  });
  const animations: CloudAnimationMeta[] = (project.animations ?? []).map((anim) => ({
    id: anim.id,
    name: anim.name,
    fps: anim.fps,
    loop: anim.loop,
    width: anim.width,
    height: anim.height,
    frames: anim.frames.map((frame) => ({
      id: frame.id,
      name: frame.name,
      width: frame.width,
      height: frame.height,
      hash: frameHashById.get(`${anim.id}:${frame.id}`)!,
      size: frame.blob.size,
    })),
    ...(anim.plist ? { plist: anim.plist } : {}),
    createdAt: anim.createdAt,
  }));
  let thumb: string | null = null;
  if (thumbnail) {
    thumb = await hashBlob(thumbnail);
    blobs.set(thumb, thumbnail);
  }
  const files: CloudFile[] = [...blobs].map(([hash, blob]) => ({ hash, size: blob.size }));
  const syncedScenes = project.scenes?.length ? syncProjectScenes(project) : undefined;
  const doc: CloudDoc = {
    project: {
      ...toUiProject(project),
      ...(project.i18n ? { i18n: project.i18n } : {}),
      ...(project.lockedIds?.length ? { lockedIds: project.lockedIds } : {}),
      ...(syncedScenes ? { scenes: syncedScenes.scenes, activeSceneId: syncedScenes.activeSceneId } : project.activeSceneId ? { activeSceneId: project.activeSceneId } : {}),
      ...(project.components?.length ? { components: project.components } : {}),
      ...(project.componentInstances && Object.keys(project.componentInstances).length > 0 ? { componentInstances: project.componentInstances } : {}),
      ...(project.annotations?.length ? { annotations: project.annotations } : {}),
      ...(project.nodeAnimations && Object.keys(project.nodeAnimations).length > 0 ? { nodeAnimations: project.nodeAnimations } : {}),
      ...(project.canvasMode ? { canvasMode: project.canvasMode } : {}),
      ...(project.frameMeta && Object.keys(project.frameMeta).length > 0 ? { frameMeta: project.frameMeta } : {}),
    },
    files: entries,
    ...(audios.length > 0 ? { audios } : {}),
    ...(animations.length > 0 ? { animations } : {}),
    warnings: meta.warnings,
    source: meta.source,
  };
  return { doc, files, blobs, thumb };
}

type PushArgs = {
  expectedAccount: number | null;
  project: StudioProject;
  source: ProjectSource;
  warnings: string[];
  thumbnail?: Blob;
  /** 已经关联云端项目就更新它，没有就新建 */
  link?: CloudLink;
  /** 更新时以哪个云端版本号为基准（默认用 link 里记的） */
  baseRevision?: number;
  snapshot: "auto" | "force";
  onProgress?: Progress;
  onSubmit?: (accountId: number) => void;
};

async function push(args: PushArgs): Promise<CloudProject> {
  const { project, expectedAccount } = args;
  if (expectedAccount === null) throw new ApiError("请先登录", 401);
  if (args.link && belongsToOther(args.link, expectedAccount)) throw new ApiError("请使用项目关联的账号", 403);
  const packed = await pack(project, args, args.thumbnail);
  // 往已有的云端项目里传文件时带上项目 id：共享项目里，文件放进主人的空间
  const { missing } = await checkBlobs([...packed.blobs.keys()], expectedAccount, args.link?.id);
  let done = 0;
  args.onProgress?.(0, missing.length);
  await pool(missing, 3, async (hash) => {
    await putBlob(hash, packed.blobs.get(hash)!, expectedAccount, args.link?.id);
    args.onProgress?.(++done, missing.length);
  });
  const totalNodeCount = syncProjectScenes(project).scenes.reduce((sum, scene) => sum + flattenNodes(scene.root).length - 1, 0);
  const body: SaveBody = {
    name: project.name,
    meta: { width: project.canvas.width, height: project.canvas.height, nodeCount: totalNodeCount, source: args.source },
    doc: packed.doc,
    files: packed.files,
    thumbnail: packed.thumb,
    snapshot: args.snapshot,
  };
  args.onSubmit?.(expectedAccount);
  const result = args.link ? await saveCloudProject(args.link.id, args.baseRevision ?? args.link.revision, body, expectedAccount) : await createCloudProject(body, expectedAccount);
  return result.project;
}

type Download = ReturnType<typeof captureDownload>;

async function startDownload(localId?: string): Promise<Download> {
  const download = peekAccountReady() ? captureDownload() : captureDownload(await currentUserId());
  // 切号时编辑器可能仍开着原账号的协作副本。
  if (localId) download.check(getCloud(localId)?.link?.accountId);
  return download;
}

/** 把云端的项目内容和文件还原成编辑器用的项目；命中本机已有相同 SHA-256 的文件时直接复用，不再重下。 */
export async function unpack(cloudId: string, rawDoc: unknown, name: string | undefined, onProgress?: Progress, reusableBlobs?: Map<string, Blob>, download = captureDownload()): Promise<{ project: StudioProject; warnings: string[]; source: ProjectSource }> {
  download.check();
  const doc = rawDoc as Partial<CloudDoc> | null;
  if (!doc || typeof doc !== "object" || !doc.project || !Array.isArray(doc.files)) throw new Error("云端的项目内容格式不对，打不开");
  const types = new Map<string, string>();
  for (const file of doc.files) if (!types.has(file.hash)) types.set(file.hash, file.type);
  for (const audio of doc.audios ?? []) if (!types.has(audio.hash)) types.set(audio.hash, audio.mimeType);
  for (const anim of doc.animations ?? []) {
    for (const frame of anim.frames) if (!types.has(frame.hash)) types.set(frame.hash, "image/png");
  }
  const hashes = [...types.keys()];
  const blobs = new Map<string, Blob>();
  const missing: string[] = [];
  let done = 0;
  onProgress?.(0, hashes.length);
  for (const hash of hashes) {
    const candidate = reusableBlobs?.get(hash);
    if (candidate && (await hashBlob(candidate)) === hash) {
      download.check();
      const mimeType = types.get(hash);
      const matchedBlob = mimeType && candidate.type !== mimeType ? new Blob([candidate], { type: mimeType }) : candidate;
      if (matchedBlob !== candidate) rememberBlobHash(matchedBlob, hash);
      blobs.set(hash, matchedBlob);
      onProgress?.(++done, hashes.length);
    } else {
      missing.push(hash);
    }
  }
  await pool(missing, 4, async (hash) => {
    const blob = await download.read(() => fetchCloudFile(cloudId, hash, types.get(hash)));
    download.check();
    blobs.set(hash, blob);
    onProgress?.(++done, hashes.length);
  });
  download.check();
  const fileMap = new Map<string, CloudDoc["files"][number]>();
  for (const file of doc.files) {
    const key = `${file.assetId}\0${file.slot}`;
    if (!fileMap.has(key)) fileMap.set(key, file);
  }
  const find = (assetId: string, slot: "blob" | "texture") => {
    const entry = fileMap.get(`${assetId}\0${slot}`);
    return entry ? blobs.get(entry.hash) : undefined;
  };
  const assets: StudioAsset[] = doc.project.assets.map((asset) => {
    const blob = find(asset.id, "blob");
    const textureBlob = find(asset.id, "texture");
    return { ...asset, ...(blob ? { blob } : {}), ...(textureBlob ? { textureBlob } : {}) };
  });
  const audios: StudioAudio[] | undefined = Array.isArray(doc.audios) && doc.audios.length > 0
    ? doc.audios.map((entry) => {
      const blob = blobs.get(entry.hash);
      return {
        id: entry.id,
        name: entry.name,
        fileName: entry.fileName,
        mimeType: entry.mimeType,
        ...(entry.kind ? { kind: entry.kind } : {}),
        ...(entry.durationSec !== undefined ? { durationSec: entry.durationSec } : {}),
        createdAt: entry.createdAt,
        ...(blob ? { blob } : {}),
      };
    })
    : undefined;
  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const animations: StudioAnimation[] | undefined = Array.isArray(doc.animations) && doc.animations.length > 0
    ? doc.animations
      .map((anim) => {
        const frames = anim.frames
          .map((frame): StudioAnimationFrame | undefined => {
            const blob = blobs.get(frame.hash);
            if (!blob) return undefined;
            return {
              id: frame.id,
              name: frame.name,
              width: frame.width,
              height: frame.height,
              blob,
              ...(canPreview ? { previewUrl: URL.createObjectURL(blob) } : {}),
            };
          })
          .filter((frame): frame is StudioAnimationFrame => Boolean(frame));
        return frames.length > 0
          ? {
            id: anim.id,
            name: anim.name,
            fps: anim.fps,
            loop: anim.loop,
            width: anim.width,
            height: anim.height,
            frames,
            ...(anim.plist ? { plist: anim.plist } : {}),
            createdAt: anim.createdAt,
          }
          : undefined;
      })
      .filter((anim): anim is StudioAnimation => Boolean(anim))
    : undefined;
  const title = name ?? doc.project.name;
  return {
    project: {
      ...doc.project,
      name: title,
      root: { ...doc.project.root, name: title },
      assets,
      ...(audios ? { audios } : {}),
      ...(animations && animations.length > 0 ? { animations } : {}),
    },
    warnings: Array.isArray(doc.warnings) ? doc.warnings : [],
    source: doc.source ?? "psd",
  };
}

function extractDocBlobHashes(rawDoc: unknown): string[] {
  const doc = rawDoc as Partial<CloudDoc> | null;
  if (!doc || typeof doc !== "object") return [];
  const hashes = new Set<string>();
  if (Array.isArray(doc.files)) {
    for (const file of doc.files) {
      if (typeof file?.hash === "string" && file.hash) hashes.add(file.hash);
    }
  }
  if (Array.isArray(doc.audios)) {
    for (const audio of doc.audios) {
      if (typeof audio?.hash === "string" && audio.hash) hashes.add(audio.hash);
    }
  }
  if (Array.isArray(doc.animations)) {
    for (const anim of doc.animations) {
      if (!Array.isArray(anim?.frames)) continue;
      for (const frame of anim.frames) {
        if (typeof frame?.hash === "string" && frame.hash) hashes.add(frame.hash);
      }
    }
  }
  return [...hashes];
}

async function buildReusableBlobMap(doc: unknown, localId: string | undefined, download: Download) {
  download.check();
  const hashes = extractDocBlobHashes(doc);
  if (hashes.length === 0 || typeof indexedDB === "undefined") return;
  // 缓存不可用时允许退回网络下载，但不能吞掉切号错误。
  try {
    return await lookupLocalBlobs(hashes, localId, download.accountId);
  } catch (error) {
    if (error instanceof ApiError && error.code === "account_changed") throw error;
  }
}

/** 取云端项目当前版本。 */
export async function pullProject(cloudId: string, onProgress?: Progress, localId?: string, account?: Download) {
  const download = account ?? await startDownload(localId);
  const { project: cloud, doc } = await download.read(() => getCloudProject(cloudId));
  const reusable = await buildReusableBlobMap(doc, localId, download);
  const unpacked = await unpack(cloudId, doc, cloud.name, onProgress, reusable, download);
  download.check();
  return { cloud, ...unpacked };
}

/** 为历史版本恢复后的内存项目补齐所有图片、位图字体贴图、音频与帧动画的 `previewUrl`。 */
export function hydrateProjectPreviewUrls(project: StudioProject): StudioProject {
  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  if (!canPreview) return project;
  const assets: StudioAsset[] = project.assets.map((asset) => {
    if (asset.previewUrl) return asset;
    const sourceBlob = asset.kind === "bitmap-font" ? asset.textureBlob : asset.blob;
    return sourceBlob ? { ...asset, previewUrl: URL.createObjectURL(sourceBlob) } : asset;
  });
  const audios: StudioAudio[] | undefined = project.audios?.map((audio) =>
    !audio.previewUrl && audio.blob ? { ...audio, previewUrl: URL.createObjectURL(audio.blob) } : audio,
  );
  const animations: StudioAnimation[] | undefined = project.animations?.map((anim) => ({
    ...anim,
    frames: anim.frames.map((frame) =>
      !frame.previewUrl && frame.blob ? { ...frame, previewUrl: URL.createObjectURL(frame.blob) } : frame,
    ),
  }));
  return {
    ...project,
    assets,
    ...(audios ? { audios } : {}),
    ...(animations ? { animations } : {}),
  };
}

/** 取云端某个历史版本（恢复用）。 */
export async function pullVersion(cloudId: string, versionId: number, onProgress?: Progress, localId?: string) {
  const download = await startDownload(localId);
  const { version, doc } = await download.read(() => getCloudVersion(cloudId, versionId));
  const reusable = await buildReusableBlobMap(doc, localId, download);
  const unpacked = await unpack(cloudId, doc, undefined, onProgress, reusable, download);
  download.check();
  return { version, ...unpacked, project: hydrateProjectPreviewUrls(unpacked.project) };
}

/* ---------- 状态 ---------- */

export type SyncState = "synced" | "pending" | "syncing" | "offline" | "signedout" | "conflict" | "error" | "readonly" | "otheraccount";
export type SyncStatus = { state: SyncState; message?: string; cloudRevision?: number };
export type CloudInfo = { link: CloudLink | null; status: SyncStatus };

const infos = new Map<string, CloudInfo>();
const listeners = new Set<() => void>();

function setInfo(localId: string, info: CloudInfo): void {
  infos.set(localId, info);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** 这个本机项目的云端关联和同步状态；没读过就是 undefined。 */
export function useCloud(localId?: string): CloudInfo | undefined {
  return useSyncExternalStore(subscribe, () => (localId ? infos.get(localId) : undefined));
}

export function getCloud(localId: string): CloudInfo | undefined {
  return infos.get(localId);
}

const OTHER_ACCOUNT: SyncStatus = { state: "otheraccount", message: "已关联到另一个账号（登录原账号后继续同步，或解除关联）" };

/** 这个关联是另一个账号建立的（旧数据没记账号 id 的不算）。当前没登录也不算：那是“登录后同步”。 */
const belongsToOther = (link: CloudLink, userId: number | null) => userId !== null && link.accountId !== undefined && link.accountId !== userId;

/**
 * 判断某个本机记录在当前登录态下是否可见：
 * - 纯本机项目（没有 cloud 关联）：始终可见；
 * - 退出登录（accountId === null）：隐藏全部云端同步副本（含历史未记 accountId 的云端副本），仅展示纯本机项目；
 * - 带 accountId 的云端副本：仅在登录了对应账号时可见；
 * - 历史遗留未记录 accountId 的云端副本：登录后向后兼容可见（并在下次同步时自动补写 accountId）。
 */
export function isCloudLinkVisibleToAccount(link: CloudLink | undefined, accountId: number | null): boolean {
  if (!link) return true;
  if (accountId === null) return false;
  if (link.accountId === undefined) return true;
  return link.accountId === accountId;
}

/** 按当前账号过滤本机项目列表，隐藏其他账号或已退出账号的云端缓存副本。 */
export function filterProjectsForAccount<T extends { cloud?: CloudLink }>(items: T[], accountId: number | null): T[] {
  return items.filter((item) => isCloudLinkVisibleToAccount(item.cloud, accountId));
}

/** 判断本机副本是否属于指定云端项目与当前账号（用于同浏览器多账号协作副本隔离）。 */
export function matchesLocalCloudCopy(link: CloudLink | undefined, cloudId: string, accountId: number | null): boolean {
  if (!link || link.id !== cloudId) return false;
  if (accountId !== null) return link.accountId === accountId;
  return link.accountId === undefined;
}

async function accountMismatch(link: CloudLink): Promise<boolean> {
  return belongsToOther(link, await currentUserId());
}

function statusOf(link: CloudLink): SyncStatus {
  if (link.role === "viewer") return { state: "readonly" };
  return { state: link.dirty ? "pending" : "synced" };
}

/** 打开项目时调用：把本机记的云端关联读进来（O(1) 点查 project_meta，不扫全库）。 */
export async function readCloudLink(localId: string, download?: Download): Promise<CloudLink | null> {
  const meta = await loadProjectMeta(localId);
  download?.check();
  const link = meta?.cloud ?? null;
  setInfo(localId, { link, status: link ? statusOf(link) : { state: "synced" } });
  return link;
}

/* ---------- 后台同步队列 ---------- */

type Pending = { savedAt: number; project: StudioProject; source: ProjectSource; warnings: string[]; snapshot: "auto" | "force" };
type RunningSave = { link: CloudLink; savedAt: number; submittedBy?: number };
type Job = { pending?: Pending; timer?: number; running?: RunningSave; retryDelay: number; blocked: boolean };

const jobs = new Map<string, Job>();
const DEBOUNCE = 4000;
const RETRY_FIRST = 15_000;
const RETRY_MAX = 5 * 60_000;

function job(localId: string): Job {
  let item = jobs.get(localId);
  if (!item) {
    item = { retryDelay: RETRY_FIRST, blocked: false };
    jobs.set(localId, item);
  }
  return item;
}

function schedule(localId: string, delay: number): void {
  const item = job(localId);
  window.clearTimeout(item.timer);
  item.timer = window.setTimeout(() => {
    item.timer = undefined;
    void run(localId);
  }, delay);
}

/** 本机保存成功后调用。没关联云端的项目什么也不做。 */
export function queueSync(localId: string, pending: Pending, immediately = false): void {
  const info = infos.get(localId);
  // 只读成员的改动只留在本机，不推送
  if (!info?.link || info.link.role === "viewer") return;
  const item = job(localId);
  // 关联的是另一个账号：不推送、不报错，只记下状态；改动留在本机，登录原账号后再同步
  if (belongsToOther(info.link, peekUserId())) {
    item.pending = { ...pending, snapshot: item.pending?.snapshot === "force" ? "force" : pending.snapshot };
    item.blocked = true;
    setInfo(localId, { link: info.link, status: OTHER_ACCOUNT });
    return;
  }
  item.pending = { ...pending, snapshot: item.pending?.snapshot === "force" ? "force" : pending.snapshot };
  if (item.blocked) return;
  if (info.status.state !== "syncing") setInfo(localId, { ...info, status: { state: "pending" } });
  schedule(localId, immediately ? 0 : DEBOUNCE);
}

async function run(localId: string): Promise<void> {
  const item = job(localId);
  const link = infos.get(localId)?.link;
  if (item.running || item.blocked || !item.pending || !link) return;
  const pending = item.pending;
  const current = () => jobs.get(localId) === item && !item.blocked && infos.get(localId)?.link?.id === link.id;
  let completed = false;
  item.pending = undefined;
  const running: RunningSave = { link, savedAt: pending.savedAt };
  item.running = running;
  setInfo(localId, { link, status: { state: "syncing" } });
  try {
    // 登录状态可能还没读完（刷新后马上同步）：等读完再对账号
    const userId = await currentUserId();
    if (!current()) return;
    if (belongsToOther(link, userId)) {
      item.pending = pending;
      item.blocked = true;
      setInfo(localId, { link, status: OTHER_ACCOUNT });
      return;
    }
    const stored = await loadProjectMeta(localId);
    if (!current()) return;
    if (!stored?.cloud || stored.cloud.id !== link.id || stored.cloud.accountId !== link.accountId ||
        stored.cloud.revision !== link.revision || stored.updatedAt !== pending.savedAt) {
      // 其他标签页已经解绑或保存，不用过期的内存副本发起新请求。
      if (item.pending) {
        completed = true;
      } else {
        jobs.delete(localId);
        await readCloudLink(localId);
      }
      return;
    }
    const thumbnail = await loadThumbnail(localId);
    if (!current()) return;
    const saved = await push({
      ...pending, link, thumbnail, expectedAccount: userId,
      onSubmit: (accountId) => { running.submittedBy = accountId; },
    });
    if (!current()) return;
    const newer = item.pending !== undefined;
    // 保留权限和主人的名字：只更新版本号、时间和是否还有没同步的改动；旧数据没有账号 id 的在这里补记
    const next: CloudLink = { ...link, revision: saved.revision, syncedAt: Date.now(), dirty: newer, ...(link.accountId === undefined && userId !== null ? { accountId: userId } : {}) };
    const confirmed = await confirmCloudSave(localId, link, next, pending.savedAt);
    if (!current()) return;
    if (!confirmed) {
      jobs.delete(localId);
      await readCloudLink(localId);
      return;
    }
    completed = true;
    item.retryDelay = RETRY_FIRST;
    setInfo(localId, { link: confirmed, status: statusOf(confirmed) });
  } catch (error) {
    if (!current()) return;
    item.pending ??= pending;
    const failed = describeFailure(error);
    if (failed.conflict) {
      item.blocked = true;
      item.pending = undefined;
    } else if (failed.retry) {
      schedule(localId, item.retryDelay);
      item.retryDelay = Math.min(item.retryDelay * 2, RETRY_MAX);
    }
    setInfo(localId, { link, status: failed.status });
  } finally {
    item.running = undefined;
    // 只有上一轮成功且出现了更新的编辑才立即补发。失败由退避计时器或用户重试处理。
    if (completed && current() && item.pending && item.timer === undefined) schedule(localId, 0);
  }
}

function describeFailure(error: unknown): { status: SyncStatus; retry: boolean; conflict: boolean } {
  if (error instanceof ApiError) {
    if (error.code === "conflict") return { status: { state: "conflict", cloudRevision: Number(error.data.revision) || undefined, message: error.message }, retry: false, conflict: true };
    if (error.status === 401) return { status: { state: "signedout", message: "登录后继续同步到云端" }, retry: false, conflict: false };
    if (error.unavailable) return { status: { state: "offline", message: error.message }, retry: true, conflict: false };
    if (error.status === 404) return { status: { state: "error", message: "你已经不在这个项目里了，或者云端的项目被删了。可以在顶栏的云端状态里解除关联" }, retry: false, conflict: false };
    return { status: { state: "error", message: error.message }, retry: false, conflict: false };
  }
  return { status: { state: "error", message: error instanceof Error ? error.message : String(error) }, retry: false, conflict: false };
}

/** 从本机项目库取出最新内容再同步（重试、改名、打开时发现有没同步的改动）。 */
export async function syncStored(localId: string, immediately = true): Promise<void> {
  if (!infos.get(localId)) await readCloudLink(localId);
  if (!infos.get(localId)?.link) return;
  const loaded = await loadProject(localId);
  if (!loaded) return;
  revokeProjectUrls(loaded.project);
  const item = job(localId);
  item.blocked = false;
  queueSync(localId, { savedAt: loaded.updatedAt, project: loaded.project, source: loaded.source, warnings: loaded.warnings, snapshot: "auto" }, immediately);
}

if (typeof window !== "undefined") {
  // 网络恢复后，离线时没同步上的项目再试一次
  window.addEventListener("online", () => {
    for (const [localId, info] of infos) if (info.status.state === "offline") void syncStored(localId);
  });
}

/* ---------- 上传 / 打开 / 解除 ---------- */

/** 登录账号变了（退出再登录、换账号）：重新核对这个项目的云端关联属于谁。 */
export async function recheckAccount(localId: string): Promise<void> {
  const info = infos.get(localId);
  if (!info?.link) return;
  if (await accountMismatch(info.link)) {
    const item = job(localId);
    item.blocked = true;
    window.clearTimeout(item.timer);
    item.timer = undefined;
    setInfo(localId, { link: info.link, status: OTHER_ACCOUNT });
    return;
  }
  if (info.status.state === "otheraccount" || info.status.state === "signedout") await retrySync(localId);
}

/** 把本机项目转成云端项目。 */
export async function uploadLocalProject(localId: string, onProgress?: Progress): Promise<CloudProject> {
  const accountId = await currentUserId();
  const meta = await loadProjectMeta(localId);
  if (!meta || meta.cloud || accountId === null) throw new Error("请登录并确认项目尚未关联云端");
  const loaded = await loadProject(localId);
  if (!loaded) throw new Error("找不到这个本机项目");
  try {
    const saved = await push({ expectedAccount: accountId, project: loaded.project, source: loaded.source, warnings: loaded.warnings, thumbnail: await loadThumbnail(localId), snapshot: "force", onProgress });
    if (accountId !== await currentUserId()) throw new Error("登录账号已变化，请在原账号的云端项目中核对");
    const link = await linkUploadedProject(localId, { id: saved.id, revision: saved.revision, syncedAt: Date.now(), dirty: false, accountId }, loaded.updatedAt);
    setInfo(localId, { link, status: statusOf(link) });
    if (link.dirty) await syncStored(localId);
    return saved;
  } finally {
    revokeProjectUrls(loaded.project);
  }
}

/** 不再同步（云端那份保留）。 */
export async function unlinkLocal(localId: string, expected?: CloudLink): Promise<void> {
  const item = jobs.get(localId);
  if (item) {
    window.clearTimeout(item.timer);
    jobs.delete(localId);
  }
  await setCloudLink(localId, undefined, expected);
  if (expected) { await readCloudLink(localId); return; }
  setInfo(localId, { link: null, status: { state: "synced" } });
}

/** 判断在目标账号注销/退出云项目时，该本机云副本是否应被解绑（绝不误伤同浏览器其他账号的云端副本，AUDIT-P1-12）。 */
export function shouldUnlinkForAccount(link: CloudLink | undefined, accountId: number | null): boolean {
  if (!link) return false;
  if (accountId === null) return link.accountId === undefined;
  return link.accountId === undefined || link.accountId === accountId;
}

/**
 * 账号注销之后：云端的项目和文件都没了，仅把属于被注销账号的本机云副本改回“只在本机”，
 * 绝不解除同浏览器其他账号的云端关联，避免误伤其他账号的同步状态与隐私隔离（AUDIT-P1-12）。
 */
export async function unlinkAllLocal(accountId?: number | null): Promise<void> {
  const targetAccountId = accountId !== undefined ? accountId : await currentUserId();
  for (const item of await listProjects()) {
    if (shouldUnlinkForAccount(item.cloud, targetAccountId)) await unlinkLocal(item.id);
  }
  // 没有关联却还有排队任务的（理论上不会有）也一并清掉
  for (const [localId, item] of jobs) {
    window.clearTimeout(item.timer);
    jobs.delete(localId);
  }
}

/** 云端项目被删了 / 退出共享项目：仅解除当前账号在本机上关联它的副本。 */
export async function unlinkByCloudId(cloudId: string): Promise<void> {
  const accountId = await currentUserId();
  for (const item of await listProjects()) {
    if (item.cloud?.id === cloudId && shouldUnlinkForAccount(item.cloud, accountId)) {
      await unlinkLocal(item.id);
    }
  }
}

/** 打开一个云端项目：按 (cloudId, accountId) 查找当前账号的本机副本，避免同浏览器换号协作撞上原账号副本锁死同步。 */
export async function ensureLocalCopy(cloud: CloudProject, onProgress?: Progress, shared?: { role: Exclude<CloudRole, "owner">; ownerName: string }): Promise<string> {
  const download = await startDownload();
  const { accountId } = download;
  if (accountId === null) throw new ApiError("请先登录", 401);
  const existing = (await listProjects()).find((item) => matchesLocalCloudCopy(item.cloud, cloud.id, accountId));
  download.check();
  if (existing) {
    if (existing.deletedAt) await restoreProject(existing.id);
    download.check();
    if (existing.cloud) {
      const nextRole = shared?.role;
      const nextOwner = shared?.ownerName;
      if (existing.cloud.role !== nextRole || existing.cloud.ownerName !== nextOwner) {
        const { role: _oldRole, ownerName: _oldOwner, ...rest } = existing.cloud;
        const updated: CloudLink = {
          ...rest,
          ...(nextRole ? { role: nextRole } : {}),
          ...(nextOwner ? { ownerName: nextOwner } : {}),
        };
        await confirmCloudSave(existing.id, existing.cloud, updated, existing.updatedAt);
        await readCloudLink(existing.id, download);
      }
    }
    download.check();
    return existing.id;
  }
  const pulled = await pullProject(cloud.id, onProgress, undefined, download);
  const localId = newProjectId();
  const link: CloudLink = { id: cloud.id, revision: pulled.cloud.revision, syncedAt: Date.now(), dirty: false, accountId, ...(shared ? { role: shared.role, ownerName: shared.ownerName } : {}) };
  try {
    download.check();
    await saveProject(localId, pulled.project, {
      source: pulled.source, warnings: pulled.warnings, createdAt: cloud.createdAt,
      snapshot: "force", snapshotLabel: "来自云端", cloud: link, beforeCommit: download.check,
    });
  } finally {
    revokeProjectUrls(pulled.project);
  }
  download.check();
  setInfo(localId, { link, status: statusOf(link) });
  return localId;
}

/* ---------- 打开项目时对账 / 解决冲突 ---------- */

export type Reconcile = "none" | "ok" | "pulled" | "conflict" | "gone" | "offline" | "signedout" | "otheraccount";

/** 读取结束再按本次事务的关联信息验收，避免大项目读取期间切换了账号。 */
export async function loadEditorProject(localId: string, outcome: Reconcile, onProgress?: Progress) {
  if (outcome === "otheraccount" || outcome === "signedout") {
    throw new ApiError("请登录项目关联的账号后重新打开。", 403, { code: "account_changed" });
  }
  const known = peekAccountReady() ? captureDownload() : undefined;
  const loaded = await loadProject(localId, onProgress);
  if (!loaded?.cloud) return loaded;
  try {
    const download = known ?? await startDownload();
    download.check(loaded.cloud.accountId);
    if (download.accountId === null) throw new ApiError("请先登录", 401);
    return loaded;
  } catch (error) {
    revokeProjectUrls(loaded.project);
    throw error;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new ApiError("连接云端超时", 0)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 打开本机项目之前调用：和云端的版本号对一下。
 * 云端更新了而本机没有未同步的改动 → 直接换成云端的；两边都有改动 → 冲突；连不上 → 先用本机的，之后再同步。
 * 只读成员：云端是唯一的真相，版本号对不上就直接换成云端的（本机的改动先留一版历史）。
 */
export async function reconcileOnOpen(localId: string, onProgress?: Progress): Promise<Reconcile> {
  const known = peekAccountReady() ? captureDownload() : undefined;
  const before = getCloud(localId);
  const local = await loadProjectMeta(localId);
  const link = local?.cloud ?? null;
  if (getCloud(localId) === before) setInfo(localId, { link, status: link ? statusOf(link) : { state: "synced" } });
  if (!link || !local) return "none";
  const download = known ?? await startDownload();
  try {
    download.check();
    if (!belongsToOther(link, download.accountId)) return await reconcileCloud(localId, link, local.updatedAt, download, onProgress);
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "account_changed")) throw error;
    job(localId).blocked = true;
    setInfo(localId, { link: getCloud(localId)?.link ?? null, status: { state: "otheraccount", message: error.message } });
    return "otheraccount";
  }
  // 关联的是另一个账号：不去问服务器（换了账号问出来是 404，会被当成“项目没了”而误解除关联）
  job(localId).blocked = true;
  setInfo(localId, { link, status: OTHER_ACCOUNT });
  return "otheraccount";
}

async function reconcileCloud(localId: string, link: CloudLink, updatedAt: number, download: Download, onProgress?: Progress): Promise<Reconcile> {
  let remote: { project: CloudProject; role: CloudRole };
  try {
    remote = await withTimeout(getCloudSummary(link.id), 5000);
  } catch (error) {
    download.check();
    if (error instanceof ApiError && error.code === "account_changed") throw error;
    if (error instanceof ApiError && error.status === 404) {
      // 项目被删了，或者我已经被移出了这个项目：改回只在本机保存
      await unlinkLocal(localId, link);
      return "gone";
    }
    const failed = describeFailure(error);
    // 在途保存自行处理回执和退避，不能因摘要暂不可用再排一次相同的提交。
    if (failed.retry && (jobs.get(localId)?.running || getCloud(localId)?.link !== link)) return "offline";
    setInfo(localId, { link, status: failed.status });
    if (failed.retry && link.dirty) window.setTimeout(() => void syncStored(localId, false), RETRY_FIRST);
    return error instanceof ApiError && error.status === 401 ? "signedout" : "offline";
  }

  download.check();
  // 本机读取或摘要请求期间，保存回执可能已确认了更高版本。旧摘要不能把它退回或再次推送。
  const latest = getCloud(localId)?.link;
  if (latest && latest.id === link.id && latest.revision > link.revision &&
      (latest.accountId === link.accountId || (link.accountId === undefined && latest.accountId === download.accountId))) {
    if (remote.project.revision < latest.revision) return "ok";
    link = latest;
  }
  // 权限变了（比如从可编辑降成只读）：先记下来
  const nextRole = remote.role === "owner" ? undefined : remote.role;
  let current = link;
  if (nextRole !== link.role) {
    const { role: _old, ...rest } = link;
    current = nextRole ? { ...rest, role: nextRole } : rest;
    const changed = await confirmCloudSave(localId, link, current, updatedAt);
    download.check();
    if (!changed) { await readCloudLink(localId, download); return "none"; }
    current = changed;
    setInfo(localId, { link: current, status: statusOf(current) });
  }

  // 已在保存这一版时不重复排队。仅同账号已发出的 PUT 可能生成紧邻的下一版。
  // 原请求的回执会确认版本或报告 409，打开项目无需等待回执。
  const item = jobs.get(localId);
  const running = item?.running;
  const saving = running && !item.blocked && current.dirty && current.role !== "viewer" &&
    running.link.id === current.id && running.link.revision === current.revision &&
    running.link.accountId === current.accountId && running.link.role === current.role &&
    (item.pending?.savedAt ?? running.savedAt) >= updatedAt;
  if (saving && (remote.project.revision === current.revision ||
      (running.submittedBy === download.accountId && remote.project.revision === current.revision + 1))) {
    setInfo(localId, { link: current, status: { state: "syncing" } });
    return "ok";
  }
  if (remote.project.revision === current.revision) {
    if (item?.blocked && getCloud(localId)?.status.state === "conflict") return "conflict";
    if (current.dirty && current.role !== "viewer") void syncStored(localId, false);
    return "ok";
  }
  if (current.role === "viewer") {
    await snapshotProject(localId, "同步前的本机版本");
    await replaceWithCloud(localId, current, updatedAt, download, onProgress);
    return "pulled";
  }
  if (current.dirty) {
    job(localId).blocked = true;
    setInfo(localId, { link: current, status: { state: "conflict", cloudRevision: remote.project.revision, message: "云端和本机都有新的改动" } });
    return "conflict";
  }
  await replaceWithCloud(localId, current, updatedAt, download, onProgress);
  return "pulled";
}

async function replaceWithCloud(localId: string, base: CloudLink, updatedAt: number, download: Download, onProgress?: Progress): Promise<void> {
  const pulled = await pullProject(base.id, onProgress, localId, download);
  const link: CloudLink = { ...base, revision: pulled.cloud.revision, syncedAt: Date.now(), dirty: false, ...(download.accountId !== null ? { accountId: download.accountId } : {}) };
  try {
    download.check();
    await saveProject(localId, pulled.project, {
      source: pulled.source, warnings: pulled.warnings, snapshot: "force", snapshotLabel: "云端的新版本",
      cloud: link, expectedLocal: { link: base, updatedAt }, beforeCommit: download.check,
    });
  } finally {
    revokeProjectUrls(pulled.project);
  }
  const item = job(localId);
  item.pending = undefined;
  window.clearTimeout(item.timer);
  item.timer = undefined;
  try {
    download.check();
  } catch (error) {
    // 事务提交后才收到换号通知时，保留已落盘的修订号，但不再向画布交付结果。
    item.blocked = true;
    setInfo(localId, { link, status: OTHER_ACCOUNT });
    throw error;
  }
  item.blocked = false;
  setInfo(localId, { link, status: statusOf(link) });
}

/** 冲突时选用哪一边。两边被丢掉的内容都还在各自的历史版本里。 */
export async function resolveConflict(localId: string, choice: "cloud" | "local", onProgress?: Progress): Promise<void> {
  const link = infos.get(localId)?.link;
  if (!link) throw new Error("这个项目没有关联云端");
  if (choice === "cloud") {
    const download = await startDownload(localId);
    const local = await loadProjectMeta(localId);
    download.check(local?.cloud?.accountId);
    if (!local) throw new Error("找不到本机项目");
    await snapshotProject(localId, "同步前的本机版本");
    await replaceWithCloud(localId, link, local.updatedAt, download, onProgress);
    return;
  }
  const userId = await currentUserId();
  const remote = await getCloudSummary(link.id);
  const loaded = await loadProject(localId);
  if (!loaded) throw new Error("找不到这个本机项目");
  try {
    const saved = await push({ expectedAccount: userId, project: loaded.project, source: loaded.source, warnings: loaded.warnings, thumbnail: await loadThumbnail(localId), link, baseRevision: remote.project.revision, snapshot: "force", onProgress });
    const next: CloudLink = { ...link, revision: saved.revision, syncedAt: Date.now(), dirty: false, ...(link.accountId === undefined && userId !== null ? { accountId: userId } : {}) };
    const confirmed = await confirmCloudSave(localId, link, next, loaded.updatedAt);
    if (!confirmed) {
      await readCloudLink(localId);
      return;
    }
    const item = job(localId);
    item.blocked = false;
    item.pending = undefined;
    setInfo(localId, { link: confirmed, status: statusOf(confirmed) });
    if (confirmed.dirty) await syncStored(localId);
  } finally {
    revokeProjectUrls(loaded.project);
  }
}

/** 点“重试”：把本机最新内容再推一次。 */
export function retrySync(localId: string): Promise<void> {
  const info = infos.get(localId);
  if (info?.link) setInfo(localId, { ...info, status: { state: "pending" } });
  return syncStored(localId);
}
