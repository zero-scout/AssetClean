import { applyAiQuota } from "../account/ai";
import { ApiError, peekUserId, request, type AiQuota, type PlanId } from "../account/api";
import { isCloudLinkVisibleToAccount } from "../cloud/sync";
import { listProjects } from "../workbench/storage";
import { verifyVfxPluginInSandbox } from "./sandbox-client";

export type VfxTenantScopeMode = "local" | "personal" | "project";
export type VfxCloudRole = "owner" | "editor" | "viewer";

export interface VfxPlanLimits {
  maxAssets: number;
  maxFiles: number;
  canDeep: boolean;
  canCustomAudio: boolean;
  canEditAsset: boolean;
  canTeamShare: boolean;
}

export interface VfxWorkspaceFileMeta {
  id: string;
  path: string;
  isFolder: boolean;
  type: "folder" | "file";
  name: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface VfxTenantAssetRecord {
  id: string;
  kind: "body" | "texture" | "trait" | "element" | "palette" | "projectile_cfg" | "emitter_cfg" | "custom_shape";
  slug: string;
  name: string;
  description: string;
  payload: string;
  hasPrev: boolean;
  sketch: unknown;
  meta: Record<string, unknown> | null;
  verified: boolean;
  aiJobId: string | null;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface VfxBootstrapData {
  scope: {
    mode: VfxTenantScopeMode;
    projectId: string | null;
    role: VfxCloudRole;
    ownerPlan: PlanId;
    writable: boolean;
    projectLibraryAvailable?: boolean;
  };
  limits: VfxPlanLimits;
  files: VfxWorkspaceFileMeta[];
  assets: VfxTenantAssetRecord[];
  catalog: { hidden: string[] };
}

export interface CloudProjectLinkInfo {
  cloudProjectId: string;
  projectLibraryAvailable?: boolean;
  role: VfxCloudRole;
}

export interface ForgeVfxRequest {
  targetKind: "body" | "texture" | "trait" | "element" | "palette" | "projectile_cfg" | "emitter_cfg";
  prompt: string;
  mode?: "fast" | "deep";
  customAudio?: boolean;
  editAssetId?: string;
  regenerateWithSketch?: boolean;
  sketchContext?: unknown;
}

export interface ForgeVfxResult {
  ok: true;
  isJson: boolean;
  edited: boolean;
  surgical?: boolean;
  locatedSections?: string[];
  asset: VfxTenantAssetRecord;
  data?: Record<string, unknown>;
  code?: string;
  quota?: AiQuota;
}

const LOCAL_DB_NAME = "assetclean-vfx-local";
const LOCAL_FILES_STORE = "files";
const LOCAL_ASSETS_STORE = "assets";
const LOCAL_META_STORE = "meta";

const LOCAL_DEFAULT_LIMITS: VfxPlanLimits = {
  maxAssets: 500,
  maxFiles: 500,
  canDeep: false,
  canCustomAudio: false,
  canEditAsset: false,
  canTeamShare: false,
};

export interface LocalFileRow extends VfxWorkspaceFileMeta {
  content: string;
}

interface MemVfxStore {
  files: Map<string, LocalFileRow>;
  assets: Map<string, VfxTenantAssetRecord>;
  meta: Map<string, unknown>;
}

/** 按账号隔离本机 VFX IndexedDB 库名，避免同一浏览器切号串库（AUDIT-P1-12）。 */
export function localVfxDbName(accountId: number | null = peekUserId()): string {
  return accountId == null ? LOCAL_DB_NAME : `${LOCAL_DB_NAME}-u${accountId}`;
}

/** 内存回退仓库：无 IndexedDB 环境（如 Node 测试）按账号隔离存储。 */
const memStores = new Map<string, MemVfxStore>();
const localDbPromises = new Map<string, Promise<IDBDatabase>>();

function currentMemStore(name: string): MemVfxStore {
  let store = memStores.get(name);
  if (!store) {
    store = { files: new Map(), assets: new Map(), meta: new Map() };
    memStores.set(name, store);
  }
  return store;
}

function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && "indexedDB" in window && typeof indexedDB?.open === "function";
}

function openLocalDb(name: string): Promise<IDBDatabase> {
  let promise = localDbPromises.get(name);
  if (!promise) {
    promise = new Promise((resolve, reject) => {
      if (!hasIndexedDb()) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LOCAL_FILES_STORE)) db.createObjectStore(LOCAL_FILES_STORE, { keyPath: "path" });
        if (!db.objectStoreNames.contains(LOCAL_ASSETS_STORE)) db.createObjectStore(LOCAL_ASSETS_STORE, { keyPath: "id" });
        if (!db.objectStoreNames.contains(LOCAL_META_STORE)) db.createObjectStore(LOCAL_META_STORE, { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("无法打开本机 VFX 存储"));
    });
    localDbPromises.set(name, promise);
    promise.catch(() => {
      if (localDbPromises.get(name) === promise) localDbPromises.delete(name);
    });
  }
  return promise;
}

async function idbAll<T>(dbName: string, storeName: string): Promise<T[]> {
  if (!hasIndexedDb()) {
    const mem = currentMemStore(dbName);
    if (storeName === LOCAL_FILES_STORE) return [...mem.files.values()] as unknown as T[];
    if (storeName === LOCAL_ASSETS_STORE) return [...mem.assets.values()] as unknown as T[];
    return [];
  }
  const db = await openLocalDb(dbName);
  return new Promise((resolve, reject) => {
    const tr = db.transaction(storeName, "readonly");
    const req = tr.objectStore(storeName).getAll();
    tr.oncomplete = () => resolve((req.result ?? []) as T[]);
    tr.onerror = () => reject(tr.error ?? req.error ?? new Error("读取本机 VFX 数据失败"));
  });
}

async function idbGet<T>(dbName: string, storeName: string, key: string): Promise<T | undefined> {
  if (!hasIndexedDb()) {
    const mem = currentMemStore(dbName);
    if (storeName === LOCAL_FILES_STORE) return mem.files.get(key) as unknown as T | undefined;
    if (storeName === LOCAL_ASSETS_STORE) return mem.assets.get(key) as unknown as T | undefined;
    if (storeName === LOCAL_META_STORE) return mem.meta.get(key) as unknown as T | undefined;
    return undefined;
  }
  const db = await openLocalDb(dbName);
  return new Promise((resolve, reject) => {
    const tr = db.transaction(storeName, "readonly");
    const req = tr.objectStore(storeName).get(key);
    tr.oncomplete = () => resolve(req.result as T | undefined);
    tr.onerror = () => reject(tr.error ?? req.error ?? new Error("读取本机 VFX 条目失败"));
  });
}

async function idbPut<T>(dbName: string, storeName: string, value: T, memKey?: string): Promise<void> {
  if (!hasIndexedDb()) {
    const mem = currentMemStore(dbName);
    if (storeName === LOCAL_FILES_STORE && memKey) mem.files.set(memKey, value as unknown as LocalFileRow);
    else if (storeName === LOCAL_ASSETS_STORE && memKey) mem.assets.set(memKey, value as unknown as VfxTenantAssetRecord);
    else if (storeName === LOCAL_META_STORE && memKey) mem.meta.set(memKey, value);
    return;
  }
  const db = await openLocalDb(dbName);
  return new Promise((resolve, reject) => {
    const tr = db.transaction(storeName, "readwrite");
    tr.objectStore(storeName).put(value);
    tr.oncomplete = () => resolve();
    tr.onerror = () => reject(tr.error ?? new Error("写入本机 VFX 数据失败"));
  });
}

async function idbDelete(dbName: string, storeName: string, key: string): Promise<void> {
  if (!hasIndexedDb()) {
    const mem = currentMemStore(dbName);
    if (storeName === LOCAL_FILES_STORE) mem.files.delete(key);
    else if (storeName === LOCAL_ASSETS_STORE) mem.assets.delete(key);
    else if (storeName === LOCAL_META_STORE) mem.meta.delete(key);
    return;
  }
  const db = await openLocalDb(dbName);
  return new Promise((resolve, reject) => {
    const tr = db.transaction(storeName, "readwrite");
    tr.objectStore(storeName).delete(key);
    tr.oncomplete = () => resolve();
    tr.onerror = () => reject(tr.error ?? new Error("删除本机 VFX 数据失败"));
  });
}

export function clearMemoryVfxStoreForTest(): void {
  memStores.clear();
}

export function normalizeVfxRelPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "").trim();
}

export function computeScopeWritable(mode: VfxTenantScopeMode, role: VfxCloudRole): boolean {
  if (mode === "local" || mode === "personal") return true;
  return role === "owner" || role === "editor";
}

export function chooseDefaultScopeMode(opts: {
  signedIn: boolean;
  cloudProject: CloudProjectLinkInfo | null;
  ownerPlan?: PlanId;
}): VfxTenantScopeMode {
  if (!opts.signedIn) return "local";
  if (opts.cloudProject && opts.ownerPlan === "team") return "project";
  return "personal";
}

export async function resolveCloudProjectLink(localProjectId?: string): Promise<CloudProjectLinkInfo | null> {
  if (!localProjectId || !hasIndexedDb()) return null;
  try {
    const list = await listProjects();
    const hit = list.find((p) => p.id === localProjectId);
    if (!hit?.cloud?.id || !isCloudLinkVisibleToAccount(hit.cloud, peekUserId())) return null;
    return {
      cloudProjectId: hit.cloud.id,
      role: hit.cloud.role ?? "owner",
    };
  } catch {
    return null;
  }
}

type FileVersion = Pick<VfxWorkspaceFileMeta, "id" | "revision">;

// 校验与写入或删除共用同一读写事务，防止旧标签页改掉新版或同名重建的工程。
async function commitLocalFile(dbName: string, path: string, expected: FileVersion | undefined, write?: { name: string; content: string }) {
  const updated = (current?: LocalFileRow): LocalFileRow => {
    if (!write) {
      if (!current || current.isFolder || current.id !== expected?.id || current.revision !== expected.revision) {
        throw new ApiError("本机文件已在别处修改或移除，请重新打开后再删除", 409, { code: "revision_conflict" });
      }
      return current;
    }
    if (current?.id !== expected?.id || current?.revision !== expected?.revision || current?.isFolder) {
      throw new ApiError("本机文件已在别处修改，请另存副本", 409, { code: "revision_conflict" });
    }
    const now = Date.now();
    return {
      id: current?.id ?? "lvf_" + crypto.randomUUID(), path, ...write, isFolder: false, type: "file",
      revision: (current?.revision ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now,
    };
  };
  if (!hasIndexedDb()) {
    const { files } = currentMemStore(dbName);
    const next = updated(files.get(path));
    if (write) files.set(path, next);
    else files.delete(path);
    return next;
  }
  const db = await openLocalDb(dbName);
  return new Promise<LocalFileRow>((resolve, reject) => {
    const tx = db.transaction(LOCAL_FILES_STORE, "readwrite");
    const files = tx.objectStore(LOCAL_FILES_STORE);
    const read = files.get(path);
    let next: LocalFileRow;
    read.onsuccess = () => {
      try {
        next = updated(read.result);
        if (write) files.put(next);
        else files.delete(path);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(tx.error ?? new Error("保存本机特效工程失败"));
  });
}

export type SaveStatusCallback = (path: string, status: "saving" | "saved" | "error", errorMsg?: string, file?: VfxWorkspaceFileMeta) => void;

export class TenantVfxStore {
  // 一个工作区实例从打开到最后一次刷盘始终绑定同一账号。
  private readonly accountId = peekUserId();
  private readonly dbName = localVfxDbName(this.accountId);
  private readonly revisions = new Map<string, FileVersion>();
  private readonly conflicts = new Set<string>();
  private mode: VfxTenantScopeMode;
  private localProjectId?: string;
  private cloudProjectId: string | null = null;
  private role: VfxCloudRole = "owner";
  private ownerPlan: PlanId = "free";
  private drafts = new Map<string, {
    file: Record<string, unknown>;
    onStatus?: SaveStatusCallback;
    timer?: ReturnType<typeof setTimeout>;
  }>();
  private writing = new Map<string, Promise<boolean>>();

  constructor(opts: { mode?: VfxTenantScopeMode; localProjectId?: string; cloudProjectId?: string | null } = {}) {
    this.mode = opts.mode ?? "local";
    this.localProjectId = opts.localProjectId;
    this.cloudProjectId = opts.cloudProjectId ?? null;
  }

  get scopeMode(): VfxTenantScopeMode {
    return this.mode;
  }

  get activeCloudProjectId(): string | null {
    return this.mode === "project" ? this.cloudProjectId : null;
  }

  get currentRole(): VfxCloudRole {
    return this.role;
  }

  get currentOwnerPlan(): PlanId {
    return this.ownerPlan;
  }

  get writable(): boolean {
    return computeScopeWritable(this.mode, this.role);
  }

  setScope(mode: VfxTenantScopeMode, cloudProjectId: string | null = null, role: VfxCloudRole = "owner"): void {
    if (this.hasPendingSaves) throw new Error("请先保存当前特效文件再切换工作区。");
    this.conflicts.clear();
    this.revisions.clear();
    this.mode = mode;
    this.cloudProjectId = cloudProjectId;
    this.role = role;
  }

  async resolveProjectScope(): Promise<CloudProjectLinkInfo | null> {
    const link = await resolveCloudProjectLink(this.localProjectId);
    if (link) {
      this.cloudProjectId = link.cloudProjectId;
      this.role = link.role;
    }
    return link;
  }

  private request<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) {
    if (this.accountId !== peekUserId()) throw new Error("登录账号已变化，请用原账号重新打开特效工程。");
    if (!this.writable && method !== "GET" && path !== "/api/vfx/catalog") {
      throw new Error("当前团队特效库为只读，仅可预览或导出。");
    }
    return request<T>(method, path, body, { expectedAccount: this.accountId ?? 0 });
  }

  private querySuffix(extra: Record<string, string | null | undefined> = {}): string {
    const params = new URLSearchParams();
    if (this.mode === "project" && this.cloudProjectId) {
      params.set("projectId", this.cloudProjectId);
    }
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && v !== "") params.set(k, v);
    }
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  async bootstrap(): Promise<VfxBootstrapData> {
    if (this.mode === "local") {
      const files = (await idbAll<LocalFileRow>(this.dbName, LOCAL_FILES_STORE))
        .map(({ content: _content, ...meta }) => meta)
        .sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.path.localeCompare(b.path));
      const assets = (await idbAll<VfxTenantAssetRecord>(this.dbName, LOCAL_ASSETS_STORE)).sort((a, b) => b.updatedAt - a.updatedAt);
      const catRec = await idbGet<{ key: string; hidden: string[] }>(this.dbName, LOCAL_META_STORE, "catalog");
      return {
        scope: { mode: "local", projectId: null, role: "owner", ownerPlan: "free", writable: true },
        limits: LOCAL_DEFAULT_LIMITS,
        files,
        assets,
        catalog: { hidden: catRec?.hidden ?? [] },
      };
    }

    if (this.mode === "project" && !this.cloudProjectId) {
      await this.resolveProjectScope();
      if (!this.cloudProjectId) {
        throw new Error("当前项目尚未转为云端项目，无法打开项目共享 VFX 库");
      }
    }

    const query = this.querySuffix({ linkedProjectId: this.mode === "personal" ? this.cloudProjectId : null });
    const res = await this.request<Omit<VfxBootstrapData, "scope"> & {
      scope: Omit<VfxBootstrapData["scope"], "writable">;
    }>("GET", `/api/vfx/bootstrap${query}`);

    this.role = res.scope.role;
    this.ownerPlan = res.scope.ownerPlan;
    return {
      scope: {
        ...res.scope,
        writable: computeScopeWritable(res.scope.mode, res.scope.role),
      },
      limits: res.limits,
      files: res.files,
      assets: res.assets,
      catalog: res.catalog,
    };
  }

  async readFile(path: string): Promise<Record<string, unknown>> {
    const norm = normalizeVfxRelPath(path);
    if (this.mode === "local") {
      const row = await idbGet<LocalFileRow>(this.dbName, LOCAL_FILES_STORE, norm);
      if (!row) throw new Error(`找不到本机文件：${norm}`);
      const parsed = JSON.parse(row.content) as Record<string, unknown>;
      this.revisions.set(norm, { id: row.id, revision: row.revision });
      return parsed;
    }
    const res = await this.request<{ file: VfxWorkspaceFileMeta & { content: string } }>(
      "GET",
      `/api/vfx/files${this.querySuffix({ path: norm })}`,
    );
    const parsed = JSON.parse(res.file.content) as Record<string, unknown>;
    this.revisions.set(norm, { id: res.file.id, revision: res.file.revision });
    return parsed;
  }

  async writeFile(path: string, fileObj: Record<string, unknown>, name?: string): Promise<VfxWorkspaceFileMeta> {
    const norm = normalizeVfxRelPath(path);
    const content = JSON.stringify(fileObj, null, 2);
    const fileName = name || (typeof fileObj.name === "string" && fileObj.name.trim()) || norm.split("/").pop() || norm;

    const version = this.revisions.get(norm);
    if (this.mode === "local") {
      const { content: _content, ...meta } = await commitLocalFile(this.dbName, norm, version, { name: fileName, content });
      this.revisions.set(norm, { id: meta.id, revision: meta.revision });
      return meta;
    }

    const res = await this.request<{ file: VfxWorkspaceFileMeta & { content: string } }>("PUT", "/api/vfx/files", {
      path: norm,
      name: fileName,
      content,
      expectedRevision: version?.revision ?? 0,
      expectedFileId: version?.id,
      ...(this.mode === "project" && this.cloudProjectId ? { projectId: this.cloudProjectId } : {}),
    });
    this.revisions.set(norm, { id: res.file.id, revision: res.file.revision });
    const { content: _c, ...meta } = res.file;
    return meta;
  }

  get hasPendingSaves(): boolean {
    return this.drafts.size > 0;
  }

  scheduleSave(path: string, file: Record<string, unknown>, onStatus?: SaveStatusCallback): void {
    const norm = normalizeVfxRelPath(path);
    clearTimeout(this.drafts.get(norm)?.timer);
    const timer = setTimeout(() => void this.flushFile(norm), 1000);
    this.drafts.set(norm, { file, onStatus, timer });
  }

  async flushPendingSaves(): Promise<boolean> {
    const saved = await Promise.all([...this.drafts.keys()].map(path => this.flushFile(path)));
    return saved.every(Boolean) && !this.hasPendingSaves;
  }

  saveNow(path: string, file: Record<string, unknown>, onStatus?: SaveStatusCallback): Promise<boolean> {
    const norm = normalizeVfxRelPath(path);
    clearTimeout(this.drafts.get(norm)?.timer);
    this.drafts.set(norm, { file, onStatus });
    return this.flushFile(norm);
  }

  hasConflict(path: string) {
    return this.conflicts.has(path);
  }

  async saveConflictCopy(path: string, copy: string, file: Record<string, unknown>) {
    const draft = this.drafts.get(path);
    if (!draft || !this.conflicts.has(path) || this.writing.has(path)) return false;
    clearTimeout(draft.timer);
    await this.writeFile(copy, file);
    if (draft !== this.drafts.get(path)) return false;
    this.drafts.delete(path);
    this.conflicts.delete(path);
    return true;
  }

  private flushFile(path: string): Promise<boolean> {
    const active = this.writing.get(path);
    if (active) return active;
    const write = this.drainFile(path).finally(() => this.writing.delete(path));
    this.writing.set(path, write);
    return write;
  }

  // 同一路径只允许一个写请求。期间若有更新，只保存最新快照，失败时保留它供重试。
  private async drainFile(path: string): Promise<boolean> {
    for (;;) {
      const draft = this.drafts.get(path);
      if (!draft) return true;
      clearTimeout(draft.timer);
      draft.onStatus?.(path, "saving");
      let meta: VfxWorkspaceFileMeta;
      try {
        meta = await this.writeFile(path, draft.file);
      } catch (err) {
        if (draft !== this.drafts.get(path)) continue;
        const conflict = err instanceof ApiError && err.code === "revision_conflict";
        if (conflict) this.conflicts.add(path);
        draft.onStatus?.(path, "error", conflict ? "文件版本已变化，点保存可另存副本。" : err instanceof Error ? err.message : String(err));
        return false;
      }
      if (draft !== this.drafts.get(path)) continue;
      this.drafts.delete(path);
      this.conflicts.delete(path);
      draft.onStatus?.(path, "saved", undefined, meta);
      return true;
    }
  }

  async createFolder(path: string): Promise<VfxWorkspaceFileMeta> {
    const norm = normalizeVfxRelPath(path);
    if (this.mode === "local") {
      const now = Date.now();
      const row: LocalFileRow = {
        id: `lfld_${now.toString(36)}`,
        path: norm,
        isFolder: true,
        type: "folder",
        name: norm.split("/").pop() || norm,
        content: "",
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      await idbPut(this.dbName, LOCAL_FILES_STORE, row, norm);
      const { content: _c, ...meta } = row;
      return meta;
    }
    const res = await this.request<{ folder: VfxWorkspaceFileMeta }>("POST", "/api/vfx/folders", {
      path: norm,
      ...(this.mode === "project" && this.cloudProjectId ? { projectId: this.cloudProjectId } : {}),
    });
    return res.folder;
  }

  async moveEntry(fromPath: string, toPath: string): Promise<void> {
    const from = normalizeVfxRelPath(fromPath);
    const to = normalizeVfxRelPath(toPath);
    if (from === to) return;
    if (this.mode === "local") {
      const all = await idbAll<LocalFileRow>(this.dbName, LOCAL_FILES_STORE);
      const now = Date.now();
      for (const item of all) {
        if (item.path === from || item.path.startsWith(`${from}/`)) {
          const nextPath = `${to}${item.path.slice(from.length)}`;
          await idbDelete(this.dbName, LOCAL_FILES_STORE, item.path);
          await idbPut(this.dbName, LOCAL_FILES_STORE,
            {
              ...item,
              path: nextPath,
              name: nextPath.split("/").pop() || item.name,
              updatedAt: now,
            },
            nextPath,
          );
        }
      }
      return;
    }
    await this.request("POST", "/api/vfx/files/move", {
      from,
      to,
      ...(this.mode === "project" && this.cloudProjectId ? { projectId: this.cloudProjectId } : {}),
    });
  }

  async deleteEntry(path: string, listed?: FileVersion): Promise<void> {
    const norm = normalizeVfxRelPath(path);
    if (!await this.flushPendingSaves()) throw new Error("请先保存未完成的编辑再删除文件。");
    const expected = this.revisions.get(norm) ?? listed;
    if (this.mode === "local") {
      if (expected) {
        await commitLocalFile(this.dbName, norm, expected);
        this.revisions.delete(norm);
        return;
      }
      const all = await idbAll<LocalFileRow>(this.dbName, LOCAL_FILES_STORE);
      for (const item of all) {
        if (item.path === norm || item.path.startsWith(`${norm}/`)) {
          await idbDelete(this.dbName, LOCAL_FILES_STORE, item.path);
          this.revisions.delete(item.path);
        }
      }
      return;
    }
    const query = this.querySuffix({
      path: norm, expectedFileId: expected?.id, expectedRevision: expected && String(expected.revision),
    });
    await this.request("DELETE", `/api/vfx/files${query}`);
    this.revisions.delete(norm);
  }

  async saveCatalogHidden(hidden: string[]): Promise<void> {
    if (this.mode === "local") {
      await idbPut(this.dbName, LOCAL_META_STORE, { key: "catalog", hidden }, "catalog");
      return;
    }
    await this.request("PUT", "/api/vfx/catalog", { hidden });
  }

  async saveAsset(input: {
    id?: string;
    slug?: string;
    kind: VfxTenantAssetRecord["kind"];
    name: string;
    description?: string;
    payload: unknown;
    sketch?: unknown;
    meta?: Record<string, unknown>;
  }): Promise<VfxTenantAssetRecord> {
    const payloadStr = typeof input.payload === "string" ? input.payload : JSON.stringify(input.payload);
    if (this.mode === "local") {
      const now = Date.now();
      const id = input.id || `lva_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const existing = await idbGet<VfxTenantAssetRecord>(this.dbName, LOCAL_ASSETS_STORE, id);
      const record: VfxTenantAssetRecord = {
        id,
        kind: input.kind,
        slug: input.slug || existing?.slug || id,
        name: input.name,
        description: input.description ?? "",
        payload: payloadStr,
        hasPrev: Boolean(existing),
        sketch: input.sketch ?? existing?.sketch ?? null,
        meta: input.meta ?? existing?.meta ?? null,
        verified: true,
        aiJobId: null,
        projectId: null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await idbPut(this.dbName, LOCAL_ASSETS_STORE, record, id);
      return record;
    }

    const res = await this.request<{ asset: VfxTenantAssetRecord }>("POST", "/api/vfx/assets", {
      ...(input.id ? { id: input.id } : {}),
      ...(input.slug ? { slug: input.slug } : {}),
      kind: input.kind,
      name: input.name,
      description: input.description ?? "",
      payload: input.payload,
      ...(input.sketch !== undefined ? { sketch: input.sketch } : {}),
      ...(input.meta !== undefined ? { meta: input.meta } : {}),
      ...(this.mode === "project" && this.cloudProjectId ? { projectId: this.cloudProjectId } : {}),
    });
    return res.asset;
  }

  async deleteAsset(id: string): Promise<void> {
    if (this.mode === "local") {
      await idbDelete(this.dbName, LOCAL_ASSETS_STORE, id);
      return;
    }
    await this.request("DELETE", `/api/vfx/assets/${encodeURIComponent(id)}`);
  }

  async revertAsset(id: string): Promise<VfxTenantAssetRecord> {
    if (this.mode === "local") {
      throw new Error("本机离线模式不支持云端版本撤销");
    }
    const res = await this.request<{ asset: VfxTenantAssetRecord }>(
      "POST",
      `/api/vfx/assets/${encodeURIComponent(id)}/revert`,
      {},
    );
    return res.asset;
  }

  /** 将本机 IndexedDB 中的工程与自定义资产（色板/手绘形态等）一键推送到个人云端库或项目共享库。 */
  async syncLocalToCloud(
    targetMode: "personal" | "project",
    targetProjectId?: string | null,
  ): Promise<{ syncedFiles: number; syncedAssets: number; skipped?: number }> {
    const projectId = targetMode === "project" ? targetProjectId ?? this.cloudProjectId : null;
    if (targetMode === "project" && !projectId) {
      throw new Error("请先将当前项目转为云端项目后再同步到团队项目库");
    }

    const localFiles = await idbAll<LocalFileRow>(this.dbName, LOCAL_FILES_STORE);
    const localAssets = await idbAll<VfxTenantAssetRecord>(this.dbName, LOCAL_ASSETS_STORE);
    const target = projectId ? { projectId } : {};
    const query = projectId ? "?projectId=" + encodeURIComponent(projectId) : "";
    const remote = await this.request<Pick<VfxBootstrapData, "files" | "assets">>("GET", "/api/vfx/bootstrap" + query);
    const paths = new Set(remote.files.map(file => file.path));
    const slugs = new Set(remote.assets.map(asset => asset.kind + ":" + asset.slug));
    let syncedFiles = 0;
    let syncedAssets = 0;
    let skipped = 0;

    for (const f of localFiles) {
      if (paths.has(f.path)) {
        if (!f.isFolder) skipped++;
        continue;
      }
      try {
        if (f.isFolder) {
          await this.request("POST", "/api/vfx/folders", { path: f.path, ...target });
        } else {
          await this.request("PUT", "/api/vfx/files", {
            path: f.path, name: f.name, content: f.content, expectedRevision: 0, ...target,
          });
          syncedFiles++;
        }
      } catch (error) {
        // 预检后别的成员仍可创建同名文件。额度、权限和网络错误必须传给调用者。
        if (!(error instanceof ApiError && (error.code === "revision_conflict" || error.code === "path_conflict"))) throw error;
        skipped++;
      }
    }

    for (const a of localAssets) {
      if (slugs.has(a.kind + ":" + a.slug)) {
        skipped++;
        continue;
      }
      try {
        await this.request("POST", "/api/vfx/assets", {
          slug: a.slug, createOnly: true, kind: a.kind, name: a.name, description: a.description, payload: a.payload,
          ...(a.sketch !== null ? { sketch: a.sketch } : {}),
          ...(a.meta !== null ? { meta: a.meta } : {}),
          ...target,
        });
        syncedAssets++;
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "asset_exists")) throw error;
        skipped++;
      }
    }

    return { syncedFiles, syncedAssets, ...(skipped ? { skipped } : {}) };
  }

  /**
   * 完整 SaaS AI 节点锻造闭环：
   * 1. POST /api/ai/vfx-forge
   * 2. 若返回 JS 插件，则送入隔离 <iframe sandbox="allow-scripts"> 跑 3 帧验证
   * 3. POST /api/vfx/assets/:id/verify 上报验收结果（失败自动退点并回滚）
   * 4. applyAiQuota() 刷新界面剩余点数
   */
  async generateAiNodeWithVerify(input: ForgeVfxRequest): Promise<ForgeVfxResult> {
    if (this.mode === "local") {
      throw new Error("AI 节点锻造需要切换到「个人云端库」或「项目团队库」并登录账号");
    }
    const uid = peekUserId();
    const res = await this.request<{
      ok: true;
      isJson: boolean;
      needsVerify: boolean;
      edited: boolean;
      surgical?: boolean;
      locatedSections?: string[];
      asset: VfxTenantAssetRecord;
      data?: Record<string, unknown>;
      code?: string;
      quota?: AiQuota;
    }>("POST", "/api/ai/vfx-forge", {
      targetKind: input.targetKind,
      prompt: input.prompt,
      mode: input.mode ?? "fast",
      customAudio: Boolean(input.customAudio),
      ...(input.editAssetId ? { editAssetId: input.editAssetId } : {}),
      ...(input.regenerateWithSketch ? { regenerateWithSketch: true } : {}),
      ...(input.sketchContext ? { sketchContext: input.sketchContext } : {}),
      ...(this.mode === "project" && this.cloudProjectId ? { projectId: this.cloudProjectId } : {}),
    });

    if (res.quota && uid !== null) applyAiQuota(uid, res.quota);

    if (!res.needsVerify || res.isJson) {
      return {
        ok: true,
        isJson: true,
        edited: res.edited,
        asset: res.asset,
        data: res.data,
        quota: res.quota,
      };
    }

    const jsCode = res.code ?? res.asset.payload;
    const jsKind = res.asset.kind as "body" | "texture" | "trait" | "element";
    const sandboxRes = await verifyVfxPluginInSandbox({
      code: jsCode,
      kind: jsKind,
      customAudio: Boolean(input.customAudio),
    });

    const verifyReply = await this.request<{
      ok: boolean;
      asset: VfxTenantAssetRecord | null;
      quota?: AiQuota;
    }>("POST", `/api/vfx/assets/${encodeURIComponent(res.asset.id)}/verify`, {
      ok: sandboxRes.ok,
      ...(sandboxRes.meta ? { meta: sandboxRes.meta } : {}),
      ...(sandboxRes.error ? { error: sandboxRes.error } : {}),
    });

    const finalQuota = verifyReply.quota ?? res.quota;
    if (finalQuota && uid !== null) applyAiQuota(uid, finalQuota);

    if (!sandboxRes.ok) {
      throw new Error(sandboxRes.error || "沙盒 3 帧渲染验证未通过，点数已自动退回");
    }

    return {
      ok: true,
      isJson: false,
      edited: res.edited,
      surgical: res.surgical,
      locatedSections: res.locatedSections,
      asset: verifyReply.asset ?? res.asset,
      code: jsCode,
      quota: finalQuota,
    };
  }
}
