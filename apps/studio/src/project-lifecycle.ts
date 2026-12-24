import type { SaveState } from "./editor/Editor";
import type { StudioProject } from "./model";
import type { Notice } from "./ui/chrome";
import type { ProjectSource } from "./workbench/storage";

export type CurrentProjectInfo = { id: string; source: ProjectSource };

function collectProjectBlobUrls(project: StudioProject | undefined): Set<string> {
  const urls = new Set<string>();
  if (!project) return urls;
  for (const asset of project.assets) {
    if (asset.previewUrl?.startsWith("blob:")) urls.add(asset.previewUrl);
  }
  for (const audio of project.audios ?? []) {
    if (audio.previewUrl?.startsWith("blob:")) urls.add(audio.previewUrl);
  }
  for (const anim of project.animations ?? []) {
    for (const frame of anim.frames) {
      if (frame.previewUrl?.startsWith("blob:")) urls.add(frame.previewUrl);
    }
  }
  return urls;
}

/**
 * 统一回收项目的全部 blob: ObjectURL（覆盖图片/字体资源、声音与序列帧动画每一帧，见 AUDIT-P2-07）。
 * 可传入 keepProject，保留仍被新项目引用的 URL。
 */
export function revokeProjectUrls(project: StudioProject | undefined, keepProject?: StudioProject): void {
  if (!project || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  const keep = keepProject && keepProject !== project ? collectProjectBlobUrls(keepProject) : undefined;
  for (const url of collectProjectBlobUrls(project)) {
    if (!keep?.has(url)) URL.revokeObjectURL(url);
  }
}

export type StoragePersistAdapter = {
  saveProject: (
    id: string,
    project: StudioProject,
    options: { source: ProjectSource; warnings: string[]; snapshot: "auto" | "force" },
  ) => Promise<number | void>;
  duplicateProject: (id: string) => Promise<string | undefined>;
};

// 哈希和缩略图在 IndexedDB 事务外生成，同一项目必须从准备阶段起按请求顺序保存。
const pendingSaves = new Map<string, { target: StudioProject; result: Promise<boolean> }>();

export async function persistProjectToLocal(opts: {
  target: StudioProject;
  info: CurrentProjectInfo;
  projectWarnings: string[];
  snapshot?: "auto" | "force";
  savedRef: { current: StudioProject | undefined };
  setSaveState: (state: SaveState) => void;
  setNotice: (notice: Notice) => void;
  getStorage: () => Promise<Pick<StoragePersistAdapter, "saveProject">>;
  onAfterLocalSave?: (savedAt: number) => void;
  isLatest?: () => boolean;
}): Promise<boolean> {
  const snapshot = opts.snapshot ?? "auto";
  const id = opts.info.id;
  if (opts.isLatest && !opts.isLatest()) return false;
  const pending = pendingSaves.get(id);
  // 离开项目时已在写同一稿，定时自动保存复用该结果，避免让原导航失效。手动快照仍单独排队。
  if (snapshot === "auto" && pending?.target === opts.target) return pending.result;
  const saved = opts.savedRef.current;
  // 写 B 期间撤销回 A 时，不能再用 A 的对象引用推断磁盘仍是 A。
  if (saved !== opts.target) opts.savedRef.current = undefined;
  opts.setSaveState("saving");
  const previous = pending?.result ?? Promise.resolve();
  const result = previous.then(save);
  pendingSaves.set(id, { target: opts.target, result });
  return result;

  async function save(): Promise<boolean> {
    const latest = () => pendingSaves.get(id)?.result === result && (opts.isLatest?.() ?? true);
    try {
      const { saveProject } = await opts.getStorage();
      const savedAt = await saveProject(id, opts.target, { source: opts.info.source, warnings: opts.projectWarnings, snapshot });
      // 旧稿已经落盘也不能据此放行退出，或把它作为当前版本推送到云端。
      if (!latest()) return false;
      opts.savedRef.current = opts.target;
      opts.setSaveState("saved");
      opts.onAfterLocalSave?.(savedAt ?? 0);
      return true;
    } catch (error) {
      if (latest()) {
        opts.savedRef.current = saved;
        opts.setSaveState("error");
        opts.setNotice({ tone: "error", message: `保存到本机失败：${error instanceof Error ? error.message : String(error)}` });
      }
      return false;
    } finally {
      if (pendingSaves.get(id)?.result === result) pendingSaves.delete(id);
    }
  }
}

export async function prepareLeaveOrReplaceProjectGuard(opts: {
  project: StudioProject | undefined;
  current: CurrentProjectInfo | undefined;
  savedProject: StudioProject | undefined;
  autosave: boolean;
  warnings: string[];
  persistFn: (target: StudioProject, info: CurrentProjectInfo, projectWarnings: string[], snapshot?: "auto" | "force") => Promise<boolean>;
  confirmDiscard?: (message: string) => boolean | Promise<boolean>;
}): Promise<boolean> {
  if (!opts.project || !opts.current) return true;
  const id = opts.current.id;
  const pending = pendingSaves.get(id);
  if (!pending && opts.project === opts.savedProject) return true;
  if (pending?.target === opts.project || opts.autosave) {
    let result = pending?.target === opts.project ? pending.result : opts.persistFn(opts.project, opts.current, opts.warnings);
    // 退出刷盘可能被同一稿的手动快照接替。等到实际写入队尾，异稿或最终失败均不能退出。
    while (!(await result)) {
      const next = pendingSaves.get(id);
      if (next?.target !== opts.project || next.result === result) return false;
      result = next.result;
    }
    return true;
  }
  if (pending && !(await pending.result)) return false;
  return Boolean(await opts.confirmDiscard?.("继续后，此次未保存的编辑将会丢失。"));
}

export async function saveProjectAsCopyGuard(opts: {
  project: StudioProject | undefined;
  current: CurrentProjectInfo | undefined;
  warnings: string[];
  persistFn: (target: StudioProject, info: CurrentProjectInfo, projectWarnings: string[], snapshot?: "auto" | "force") => Promise<boolean>;
  setNotice: (notice: Notice) => void;
  navigateToCopy: (copyId: string) => void;
  getStorage: () => Promise<Pick<StoragePersistAdapter, "duplicateProject">>;
}): Promise<boolean> {
  if (!opts.project || !opts.current) return false;
  const saved = await opts.persistFn(opts.project, opts.current, opts.warnings);
  if (!saved) return false;
  try {
    const { duplicateProject } = await opts.getStorage();
    const copyId = await duplicateProject(opts.current.id);
    if (!copyId) {
      opts.setNotice({ tone: "error", message: "另存为副本失败：找不到原项目记录。" });
      return false;
    }
    opts.navigateToCopy(copyId);
    return true;
  } catch (error) {
    opts.setNotice({ tone: "error", message: `另存为副本失败：${error instanceof Error ? error.message : String(error)}` });
    return false;
  }
}
