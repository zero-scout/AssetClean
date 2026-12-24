import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { createAccess, type Role } from "./access.ts";
import type { Billing } from "./billing.ts";
import { writeTransaction } from "./db.ts";
import { HttpError, readJson, sendJson } from "./http.ts";
import type { PlanId } from "./plans.ts";
import {
  normalizeVfxImports,
  staticVfxSafetyCheck,
  validateEmitterCfgJson,
  validatePaletteJson,
  validateProjectileCfgJson,
} from "./vfx-safety.ts";
import { verifyVfxPluginOnServer } from "./vfx-verifier.ts";
import type { Deps, Route } from "./types.ts";

const MINUTE = 60 * 1000;
const MAX_VFX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_VFX_ASSET_BYTES = 128 * 1024;
const MAX_VFX_META_BYTES = 16 * 1024;
const MAX_ASSET_VERIFY_WAITERS = 32;
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const SLUG_RE = /^[A-Za-z0-9_-]{2,64}$/;
const ASSET_ID_RE = /^va_[0-9a-f]{24}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE_GLOBAL = /[\u0000-\u001f\u007f-\u009f]/g;

export const VFX_JS_KINDS = ["body", "texture", "trait", "element"] as const;
export const VFX_JSON_KINDS = ["palette", "projectile_cfg", "emitter_cfg", "custom_shape"] as const;
export const VFX_ASSET_KINDS = [...VFX_JS_KINDS, ...VFX_JSON_KINDS] as const;
export type VfxAssetKind = (typeof VFX_ASSET_KINDS)[number];

export type VfxPlanLimits = {
  maxAssets: number;
  maxFiles: number;
  canDeep: boolean;
  canCustomAudio: boolean;
  canEditAsset: boolean;
  canTeamShare: boolean;
};

export const VFX_PLAN_LIMITS: Record<PlanId, VfxPlanLimits> = {
  free: { maxAssets: 300, maxFiles: 500, canDeep: false, canCustomAudio: true, canEditAsset: true, canTeamShare: true },
};

export type VfxScope = {
  ownerId: number;
  projectId: string | null;
  role: Role;
  ownerPlan: PlanId;
  limits: VfxPlanLimits;
};

export type VfxFileRow = {
  id: string;
  user_id: number;
  project_id: string | null;
  path: string;
  is_folder: number;
  name: string;
  content: string;
  revision: number;
  updated_by: number | null;
  created_at: number;
  updated_at: number;
};

export type VfxAssetRow = {
  id: string;
  user_id: number;
  project_id: string | null;
  kind: string;
  slug: string;
  name: string;
  description: string;
  payload: string;
  prev_payload: string | null;
  prev_verified: number;
  sketch_json: string | null;
  meta_json: string | null;
  verified: number;
  ai_job_id: string | null;
  created_at: number;
  updated_at: number;
};

function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function serializeWorkspaceFileMeta(row: VfxFileRow) {
  const isFolder = Number(row.is_folder) === 1;
  return {
    id: row.id,
    path: row.path,
    isFolder,
    type: isFolder ? ("folder" as const) : ("file" as const),
    name: row.name,
    revision: Number(row.revision),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function serializeTenantAsset(row: VfxAssetRow) {
  return {
    id: row.id,
    kind: row.kind,
    slug: row.slug,
    name: row.name,
    description: row.description,
    payload: row.payload,
    hasPrev: row.prev_payload !== null,
    sketch: parseJsonSafe(row.sketch_json),
    meta: parseJsonSafe(row.meta_json),
    verified: Number(row.verified) === 1,
    aiJobId: row.ai_job_id,
    projectId: row.project_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function resolveVfxScope(
  db: DatabaseSync,
  billing: Pick<Billing, "effective">,
  userId: number,
  rawProjectId: unknown,
  need: Role,
): VfxScope {
  const projectId = typeof rawProjectId === "string" ? rawProjectId.trim() : "";
  if (rawProjectId !== undefined && rawProjectId !== null && typeof rawProjectId !== "string") {
    throw new HttpError(400, "项目 id 不正确");
  }
  if (projectId !== "") {
    if (!PROJECT_ID_RE.test(projectId)) throw new HttpError(400, "项目 id 不正确");
    const access = createAccess(db);
    const { ownerId, role } = access(projectId, userId, need);
    const ownerPlan = billing.effective(ownerId).plan;
    if (!VFX_PLAN_LIMITS[ownerPlan].canTeamShare) {
      throw new HttpError(403, "本项目未开放团队特效库，请使用个人云或本机库", { code: "team_plan_required" });
    }
    return { ownerId, projectId, role, ownerPlan, limits: VFX_PLAN_LIMITS[ownerPlan] };
  }
  const ownerPlan = billing.effective(userId).plan;
  return { ownerId: userId, projectId: null, role: "owner", ownerPlan, limits: VFX_PLAN_LIMITS[ownerPlan] };
}

export function countScopeAssets(db: DatabaseSync, scope: VfxScope): number {
  const row = scope.projectId
    ? (db.prepare("SELECT COUNT(*) AS n FROM vfx_tenant_assets WHERE project_id = ?").get(scope.projectId) as unknown as { n: number })
    : (db.prepare("SELECT COUNT(*) AS n FROM vfx_tenant_assets WHERE user_id = ? AND project_id IS NULL").get(scope.ownerId) as unknown as { n: number });
  return Number(row.n);
}

export function countScopeFiles(db: DatabaseSync, scope: VfxScope): number {
  const row = scope.projectId
    ? (db.prepare("SELECT COUNT(*) AS n FROM vfx_workspace_files WHERE project_id = ?").get(scope.projectId) as unknown as { n: number })
    : (db.prepare("SELECT COUNT(*) AS n FROM vfx_workspace_files WHERE user_id = ? AND project_id IS NULL").get(scope.ownerId) as unknown as { n: number });
  return Number(row.n);
}

function normalizeVfxPath(raw: unknown): { path: string; name: string } {
  if (typeof raw !== "string") throw new HttpError(400, "文件路径必须是字符串");
  const normalized = raw.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "").trim();
  if (!normalized || normalized.length > 240 || CONTROL_RE.test(normalized)) {
    throw new HttpError(400, "文件路径格式不正确");
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
      throw new HttpError(400, "文件路径包含不允许的目录段");
    }
  }
  return { path: normalized, name: segments[segments.length - 1]! };
}

const subtreeRange = (prefix: string): [string, string] => [`${prefix}/`, `${prefix}0`];
const searchParams = (req: IncomingMessage): URLSearchParams => new URL(req.url ?? "/", "http://localhost").searchParams;

function isJsKind(kind: string): kind is (typeof VFX_JS_KINDS)[number] {
  return (VFX_JS_KINDS as readonly string[]).includes(kind);
}

function isAssetKind(kind: unknown): kind is VfxAssetKind {
  return typeof kind === "string" && (VFX_ASSET_KINDS as readonly string[]).includes(kind);
}

function containsControlChars(value: unknown, depth = 0): boolean {
  if (depth > 16) throw new HttpError(400, "资产元数据嵌套层级过深");
  if (typeof value === "string") return CONTROL_RE.test(value);
  if (Array.isArray(value)) return value.some((item) => containsControlChars(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if (CONTROL_RE.test(k) || containsControlChars(v, depth + 1)) return true;
    }
  }
  return false;
}

function stripControlCharsDeep(value: unknown, depth = 0): unknown {
  if (depth > 16) return null;
  if (typeof value === "string") return value.replace(CONTROL_RE_GLOBAL, "");
  if (Array.isArray(value)) return value.map((item) => stripControlCharsDeep(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    const out = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(value)) {
      const cleanKey = k.replace(CONTROL_RE_GLOBAL, "");
      if (!cleanKey || cleanKey === "__proto__" || cleanKey === "constructor" || cleanKey === "prototype") continue;
      out[cleanKey] = stripControlCharsDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}

function parseClientSketch(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  let candidate: unknown = raw;
  if (typeof candidate === "string") {
    if (Buffer.byteLength(candidate) > 65536) throw new HttpError(413, "草图数据过大");
    try {
      candidate = JSON.parse(candidate);
    } catch {
      throw new HttpError(400, "草图数据不是有效的 JSON");
    }
  }
  if (typeof candidate !== "object" || candidate === null) {
    throw new HttpError(400, "草图数据必须是 JSON 对象或数组");
  }
  if (containsControlChars(candidate)) {
    throw new HttpError(400, "草图数据包含无效控制字符");
  }
  const sketchJson = JSON.stringify(candidate);
  if (Buffer.byteLength(sketchJson) > 65536) {
    throw new HttpError(413, "草图数据过大");
  }
  return sketchJson;
}

function parseClientMeta(raw: unknown, allowJsonString: boolean): { metaObj: Record<string, unknown>; metaJson: string } | null {
  if (raw === undefined || raw === null) return null;
  let candidate: unknown = raw;
  if (allowJsonString && typeof candidate === "string") {
    if (Buffer.byteLength(candidate) > MAX_VFX_META_BYTES) throw new HttpError(413, "资产元数据过大");
    try {
      candidate = JSON.parse(candidate);
    } catch {
      throw new HttpError(400, "资产元数据不是有效的 JSON");
    }
  }
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    throw new HttpError(400, "资产元数据必须是 JSON 对象");
  }
  if (containsControlChars(candidate)) {
    throw new HttpError(400, "资产元数据包含无效控制字符");
  }
  const src = candidate as Record<string, unknown>;
  if (src.name !== undefined && typeof src.name !== "string") {
    throw new HttpError(400, "资产元数据名称必须是字符串");
  }
  if (src.description !== undefined && typeof src.description !== "string") {
    throw new HttpError(400, "资产元数据描述必须是字符串");
  }
  const metaObj: Record<string, unknown> = { ...src };
  if (typeof metaObj.name === "string") metaObj.name = metaObj.name.trim().slice(0, 80);
  if (typeof metaObj.description === "string") metaObj.description = metaObj.description.trim().slice(0, 240);
  const metaJson = JSON.stringify(metaObj);
  if (Buffer.byteLength(metaJson) > MAX_VFX_META_BYTES) {
    throw new HttpError(413, "资产元数据过大");
  }
  return { metaObj, metaJson };
}

function buildSanitizedServerMeta(
  storedMeta: Record<string, unknown> | null,
  serverMeta: Record<string, unknown> | undefined,
  fallbackName: string,
  fallbackDesc: string,
): { metaJson: string; name: string; description: string } {
  const cleanStored = storedMeta && typeof storedMeta === "object" && !Array.isArray(storedMeta)
    ? (stripControlCharsDeep(storedMeta) as Record<string, unknown>)
    : {};
  const cleanServer = serverMeta && typeof serverMeta === "object" && !Array.isArray(serverMeta)
    ? (stripControlCharsDeep(serverMeta) as Record<string, unknown>)
    : {};
  const rawName = typeof cleanServer.name === "string" && cleanServer.name.trim() ? cleanServer.name.trim().slice(0, 80) : fallbackName;
  const rawDesc = typeof cleanServer.description === "string" && cleanServer.description.trim()
    ? cleanServer.description.trim().slice(0, 240)
    : fallbackDesc;
  const merged: Record<string, unknown> = {
    ...cleanStored,
    ...cleanServer,
    name: rawName,
    description: rawDesc,
  };
  let metaJson = JSON.stringify(merged);
  if (Buffer.byteLength(metaJson) > MAX_VFX_META_BYTES) {
    metaJson = JSON.stringify({
      id: typeof cleanServer.id === "string" ? cleanServer.id.slice(0, 80) : undefined,
      type: typeof cleanServer.type === "string" ? cleanServer.type.slice(0, 32) : undefined,
      name: rawName,
      description: rawDesc,
      hasCustomAudio: Boolean(cleanServer.hasCustomAudio),
      maxPixels: typeof cleanServer.maxPixels === "number" ? cleanServer.maxPixels : undefined,
    });
  }
  return { metaJson, name: rawName, description: rawDesc };
}

function sameAssetSnapshot(a: VfxAssetRow, b: VfxAssetRow): boolean {
  return (
    Number(a.updated_at) === Number(b.updated_at) &&
    a.payload === b.payload &&
    (a.prev_payload ?? null) === (b.prev_payload ?? null) &&
    Number(a.verified) === Number(b.verified) &&
    Number(a.prev_verified) === Number(b.prev_verified) &&
    (a.ai_job_id ?? null) === (b.ai_job_id ?? null)
  );
}

export function vfxRoutes(deps: Deps): Route[] {
  const { db, billing, limiter, now } = deps;

  const q = {
    listFilesPersonal: db.prepare("SELECT * FROM vfx_workspace_files WHERE user_id = ? AND project_id IS NULL ORDER BY is_folder DESC, path ASC"),
    listFilesProject: db.prepare("SELECT * FROM vfx_workspace_files WHERE project_id = ? ORDER BY is_folder DESC, path ASC"),
    getFilePersonal: db.prepare("SELECT * FROM vfx_workspace_files WHERE user_id = ? AND project_id IS NULL AND path = ?"),
    getFileProject: db.prepare("SELECT * FROM vfx_workspace_files WHERE project_id = ? AND path = ?"),
    listChildrenPersonal: db.prepare("SELECT * FROM vfx_workspace_files WHERE user_id = ? AND project_id IS NULL AND path >= ? AND path < ?"),
    listChildrenProject: db.prepare("SELECT * FROM vfx_workspace_files WHERE project_id = ? AND path >= ? AND path < ?"),
    insertFile: db.prepare(
      "INSERT INTO vfx_workspace_files (id, user_id, project_id, path, is_folder, name, content, revision, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
    ),
    updateFileContent: db.prepare(
      "UPDATE vfx_workspace_files SET name = ?, content = ?, revision = revision + 1, updated_by = ?, updated_at = ? WHERE id = ?",
    ),
    moveFile: db.prepare(
      "UPDATE vfx_workspace_files SET path = ?, name = ?, revision = revision + 1, updated_by = ?, updated_at = ? WHERE id = ?",
    ),
    deleteFilePersonal: db.prepare("DELETE FROM vfx_workspace_files WHERE user_id = ? AND project_id IS NULL AND path = ?"),
    deleteFileProject: db.prepare("DELETE FROM vfx_workspace_files WHERE project_id = ? AND path = ?"),
    deleteTreePersonal: db.prepare("DELETE FROM vfx_workspace_files WHERE user_id = ? AND project_id IS NULL AND (path = ? OR (path >= ? AND path < ?))"),
    deleteTreeProject: db.prepare("DELETE FROM vfx_workspace_files WHERE project_id = ? AND (path = ? OR (path >= ? AND path < ?))"),

    listAssetsPersonal: db.prepare("SELECT * FROM vfx_tenant_assets WHERE user_id = ? AND project_id IS NULL ORDER BY updated_at DESC, rowid DESC"),
    listAssetsProject: db.prepare("SELECT * FROM vfx_tenant_assets WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC"),
    assetById: db.prepare("SELECT * FROM vfx_tenant_assets WHERE id = ?"),
    assetBySlugPersonal: db.prepare("SELECT * FROM vfx_tenant_assets WHERE user_id = ? AND project_id IS NULL AND kind = ? AND slug = ?"),
    assetBySlugProject: db.prepare("SELECT * FROM vfx_tenant_assets WHERE project_id = ? AND kind = ? AND slug = ?"),
    insertAsset: db.prepare(
      "INSERT INTO vfx_tenant_assets (id, user_id, project_id, kind, slug, name, description, payload, prev_payload, prev_verified, sketch_json, meta_json, verified, ai_job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)",
    ),
    updateAsset: db.prepare(
      "UPDATE vfx_tenant_assets SET name = ?, description = ?, payload = ?, prev_payload = ?, prev_verified = ?, sketch_json = ?, meta_json = ?, verified = ?, ai_job_id = ?, updated_at = ? WHERE id = ?",
    ),
    deleteAsset: db.prepare("DELETE FROM vfx_tenant_assets WHERE id = ?"),
    revertAsset: db.prepare(
      "UPDATE vfx_tenant_assets SET payload = ?, prev_payload = ?, verified = ?, prev_verified = ?, ai_job_id = NULL, updated_at = ? WHERE id = ?",
    ),
    markVerified: db.prepare(
      "UPDATE vfx_tenant_assets SET verified = 1, meta_json = ?, name = ?, description = ?, updated_at = ? WHERE id = ?",
    ),
    rollbackVerify: db.prepare(
      "UPDATE vfx_tenant_assets SET payload = ?, prev_payload = NULL, verified = ?, prev_verified = 0, ai_job_id = NULL, updated_at = ? WHERE id = ?",
    ),

    getCatalog: db.prepare("SELECT hidden_json FROM vfx_catalog_prefs WHERE user_id = ?"),
    upsertCatalog: db.prepare(
      "INSERT INTO vfx_catalog_prefs (user_id, hidden_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET hidden_json = excluded.hidden_json, updated_at = excluded.updated_at",
    ),
  };

  const limitWrites = (userId: number): void => {
    if (!limiter.take(`vfx-write:${userId}`, 240, MINUTE)) {
      throw new HttpError(429, "操作太频繁，请稍后再试");
    }
  };

  const assetVerifyLocks = new Map<string, { tail: Promise<void>; waiters: number }>();
  async function withAssetVerifyLock<T>(assetId: string, fn: () => Promise<T>): Promise<T> {
    const existing = assetVerifyLocks.get(assetId);
    if (existing && existing.waiters >= MAX_ASSET_VERIFY_WAITERS) {
      throw new HttpError(429, "该特效资产正在校验中，请稍后再试");
    }
    const prev = existing?.tail ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entry = existing
      ? { tail: prev.then(() => gate), waiters: existing.waiters + 1 }
      : { tail: gate, waiters: 1 };
    assetVerifyLocks.set(assetId, entry);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      const cur = assetVerifyLocks.get(assetId);
      if (cur) {
        cur.waiters -= 1;
        if (cur.waiters <= 0) assetVerifyLocks.delete(assetId);
      }
    }
  }

  const getFile = (scope: VfxScope, path: string): VfxFileRow | undefined =>
    (scope.projectId ? q.getFileProject.get(scope.projectId, path) : q.getFilePersonal.get(scope.ownerId, path)) as unknown as VfxFileRow | undefined;

  const listChildren = (scope: VfxScope, prefix: string): VfxFileRow[] => {
    const [low, high] = subtreeRange(prefix);
    return (scope.projectId
      ? q.listChildrenProject.all(scope.projectId, low, high)
      : q.listChildrenPersonal.all(scope.ownerId, low, high)) as unknown as VfxFileRow[];
  };

  /** 校验祖先路径不是同名文件，并自动补建缺失的祖先文件夹行。 */
  function ensureAncestorFolders(scope: VfxScope, fullPath: string, actorUserId: number, extraNewRows: number, time: number): void {
    const segments = fullPath.split("/");
    if (segments.length <= 1) {
      if (extraNewRows > 0 && countScopeFiles(db, scope) + extraNewRows > scope.limits.maxFiles) {
        throw new HttpError(409, `云端特效工程文件数量已达当前上限（${scope.limits.maxFiles} 个）`, { code: "vfx_file_limit" });
      }
      return;
    }
    const missing: Array<{ path: string; name: string }> = [];
    for (let i = 0; i < segments.length - 1; i++) {
      const ancPath = segments.slice(0, i + 1).join("/");
      const anc = getFile(scope, ancPath);
      if (anc) {
        if (Number(anc.is_folder) !== 1) {
          throw new HttpError(409, `父级路径已被同名文件占用：${ancPath}`, { code: "path_conflict" });
        }
      } else {
        missing.push({ path: ancPath, name: segments[i]! });
      }
    }
    if (countScopeFiles(db, scope) + missing.length + extraNewRows > scope.limits.maxFiles) {
      throw new HttpError(409, `云端特效工程文件数量已达当前上限（${scope.limits.maxFiles} 个）`, { code: "vfx_file_limit" });
    }
    for (const folder of missing) {
      const id = `vf_${randomBytes(12).toString("hex")}`;
      q.insertFile.run(id, scope.ownerId, scope.projectId, folder.path, 1, folder.name, "", actorUserId, time, time);
    }
  }

  const listFiles = (scope: VfxScope): VfxFileRow[] =>
    (scope.projectId ? q.listFilesProject.all(scope.projectId) : q.listFilesPersonal.all(scope.ownerId)) as unknown as VfxFileRow[];

  const listAssets = (scope: VfxScope): VfxAssetRow[] =>
    (scope.projectId ? q.listAssetsProject.all(scope.projectId) : q.listAssetsPersonal.all(scope.ownerId)) as unknown as VfxAssetRow[];

  /** 校验资产访问权：个人资产必须归当前用户，项目资产必须通过团队版与角色校验；越权跨租户一律 404。 */
  function openAssetForWrite(id: string, userId: number): { row: VfxAssetRow; scope: VfxScope } {
    if (!ASSET_ID_RE.test(id)) throw new HttpError(404, "找不到这个特效资产");
    const row = q.assetById.get(id) as unknown as VfxAssetRow | undefined;
    if (!row) throw new HttpError(404, "找不到这个特效资产");
    if (row.project_id === null) {
      if (Number(row.user_id) !== userId) throw new HttpError(404, "找不到这个特效资产");
      return { row, scope: resolveVfxScope(db, billing, userId, null, "owner") };
    }
    const scope = resolveVfxScope(db, billing, userId, row.project_id, "editor");
    return { row, scope };
  }

  const route = (method: Route["method"], pattern: RegExp, handler: Route["handler"]): Route => ({ method, pattern, handler });

  return [
    /* ---------- 工作台初始化 ---------- */
    route("GET", /^\/api\/vfx\/bootstrap$/, ({ req, res }) => {
      const user = deps.requireUser(req);
      const params = searchParams(req);
      const scope = resolveVfxScope(db, billing, user.id, params.get("projectId"), "viewer");
      // 个人库只附带当前关联项目的可用性，不返回其他项目的信息或文件。
      const linked = params.get("linkedProjectId");
      let projectLibraryAvailable: boolean | undefined;
      if (!scope.projectId && linked) {
        try {
          resolveVfxScope(db, billing, user.id, linked, "viewer");
          projectLibraryAvailable = true;
        } catch (error) {
          if (!(error instanceof HttpError && [400, 403, 404].includes(error.status))) throw error;
          projectLibraryAvailable = false;
        }
      }
      const files = listFiles(scope).map(serializeWorkspaceFileMeta);
      const assets = listAssets(scope).map(serializeTenantAsset);
      const catRow = q.getCatalog.get(user.id) as unknown as { hidden_json: string } | undefined;
      const hidden = catRow ? ((parseJsonSafe(catRow.hidden_json) as string[] | null) ?? []) : [];
      sendJson(res, 200, {
        scope: {
          mode: scope.projectId ? "project" : "personal",
          projectId: scope.projectId,
          role: scope.role,
          ownerPlan: scope.ownerPlan,
          projectLibraryAvailable,
        },
        limits: scope.limits,
        files,
        assets,
        catalog: { hidden },
      });
    }),

    /* ---------- 工程文件树 ---------- */
    route("GET", /^\/api\/vfx\/files$/, ({ req, res }) => {
      const user = deps.requireUser(req);
      const params = searchParams(req);
      const scope = resolveVfxScope(db, billing, user.id, params.get("projectId"), "viewer");
      const rawPath = params.get("path");
      if (rawPath !== null && rawPath !== "") {
        const { path } = normalizeVfxPath(rawPath);
        const row = getFile(scope, path);
        if (!row) throw new HttpError(404, "找不到这个特效工程文件");
        sendJson(res, 200, {
          file: {
            ...serializeWorkspaceFileMeta(row),
            content: Number(row.is_folder) === 1 ? "" : row.content,
          },
        });
        return;
      }
      sendJson(res, 200, { files: listFiles(scope).map(serializeWorkspaceFileMeta) });
    }),

    route("PUT", /^\/api\/vfx\/files$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const body = await readJson(req, MAX_VFX_FILE_BYTES);
      const params = searchParams(req);
      const scope = resolveVfxScope(db, billing, user.id, body.projectId ?? params.get("projectId"), "editor");
      const { path, name: defaultName } = normalizeVfxPath(body.path ?? params.get("path"));
      let content: string;
      if (typeof body.content === "string") {
        content = body.content;
      } else if (typeof body.content === "object" && body.content !== null) {
        content = JSON.stringify(body.content, null, 2);
      } else {
        throw new HttpError(400, "文件内容格式不正确");
      }
      if (Buffer.byteLength(content) > MAX_VFX_FILE_BYTES) throw new HttpError(413, "文件体积超出限制");
      const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : defaultName;
      if (CONTROL_RE.test(name)) throw new HttpError(400, "文件名包含无效字符");
      limitWrites(user.id);

      const time = now();
      const saved = writeTransaction(db, () => {
        const existing = getFile(scope, path);
        if (existing) {
          if (Number(existing.is_folder) === 1) throw new HttpError(409, "同名文件夹已存在", { code: "path_conflict" });
          if ((body.expectedRevision !== undefined && Number(body.expectedRevision) !== Number(existing.revision)) ||
              (body.expectedFileId !== undefined && body.expectedFileId !== existing.id)) {
            throw new HttpError(409, "文件已在别处被修改，请刷新", { code: "revision_conflict" });
          }
          q.updateFileContent.run(name, content, user.id, time, existing.id);
          return getFile(scope, path)!;
        }
        if (body.expectedFileId !== undefined || (body.expectedRevision !== undefined && body.expectedRevision !== 0)) {
          throw new HttpError(409, "文件已被移动或删除，请另存副本", { code: "revision_conflict" });
        }
        if (listChildren(scope, path).length > 0) {
          throw new HttpError(409, "同名文件夹已存在", { code: "path_conflict" });
        }
        ensureAncestorFolders(scope, path, user.id, 1, time);
        const id = `vf_${randomBytes(12).toString("hex")}`;
        q.insertFile.run(id, scope.ownerId, scope.projectId, path, 0, name, content, user.id, time, time);
        return getFile(scope, path)!;
      });
      sendJson(res, 200, { file: { ...serializeWorkspaceFileMeta(saved), content: saved.content } });
    }),

    route("POST", /^\/api\/vfx\/folders$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const body = await readJson(req);
      const scope = resolveVfxScope(db, billing, user.id, body.projectId, "editor");
      const { path, name } = normalizeVfxPath(body.path);
      limitWrites(user.id);

      const time = now();
      const { folder, created } = writeTransaction(db, () => {
        const existing = getFile(scope, path);
        if (existing) {
          if (Number(existing.is_folder) !== 1) throw new HttpError(409, "同名文件已存在", { code: "path_conflict" });
          return { folder: existing, created: false };
        }
        ensureAncestorFolders(scope, path, user.id, 1, time);
        const id = `vf_${randomBytes(12).toString("hex")}`;
        q.insertFile.run(id, scope.ownerId, scope.projectId, path, 1, name, "", user.id, time, time);
        return { folder: getFile(scope, path)!, created: true };
      });
      sendJson(res, created ? 201 : 200, { folder: serializeWorkspaceFileMeta(folder) });
    }),

    route("POST", /^\/api\/vfx\/files\/move$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const body = await readJson(req);
      const scope = resolveVfxScope(db, billing, user.id, body.projectId, "editor");
      const from = normalizeVfxPath(body.from);
      const to = normalizeVfxPath(body.to);
      if (from.path === to.path) {
        sendJson(res, 200, { ok: true, from: from.path, to: to.path });
        return;
      }
      if (to.path.startsWith(`${from.path}/`)) throw new HttpError(400, "不能将目录移动到其自身子目录中");
      limitWrites(user.id);

      const time = now();
      writeTransaction(db, () => {
        const src = getFile(scope, from.path);
        const children = listChildren(scope, from.path);
        if (!src && children.length === 0) throw new HttpError(404, "找不到源文件或目录");
        if (getFile(scope, to.path) || listChildren(scope, to.path).length > 0) throw new HttpError(409, "目标路径已存在");

        const isFolderMove = (src && Number(src.is_folder) === 1) || (!src && children.length > 0);
        ensureAncestorFolders(scope, to.path, user.id, !src && isFolderMove ? 1 : 0, time);

        if (isFolderMove) {
          if (src) {
            q.moveFile.run(to.path, to.name, user.id, time, src.id);
          } else {
            const folderId = `vf_${randomBytes(12).toString("hex")}`;
            q.insertFile.run(folderId, scope.ownerId, scope.projectId, to.path, 1, to.name, "", user.id, time, time);
          }
          for (const child of children) {
            const suffix = child.path.slice(from.path.length);
            const nextPath = `${to.path}${suffix}`;
            if (getFile(scope, nextPath)) throw new HttpError(409, `目标路径冲突：${nextPath}`);
            q.moveFile.run(nextPath, child.name, user.id, time, child.id);
          }
        } else {
          q.moveFile.run(to.path, to.name, user.id, time, src!.id);
        }
      });
      sendJson(res, 200, { ok: true, from: from.path, to: to.path });
    }),

    route("DELETE", /^\/api\/vfx\/files$/, ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const params = searchParams(req);
      const scope = resolveVfxScope(db, billing, user.id, params.get("projectId"), "editor");
      const { path } = normalizeVfxPath(params.get("path"));
      limitWrites(user.id);

      writeTransaction(db, () => {
        const target = getFile(scope, path);
        if ((params.has("expectedFileId") && params.get("expectedFileId") !== target?.id) ||
            (params.has("expectedRevision") && (!target || params.get("expectedRevision") !== String(target.revision)))) {
          throw new HttpError(409, "文件已在别处修改或移除，请重新打开后再删除", { code: "revision_conflict" });
        }
        const children = listChildren(scope, path);
        if (!target && children.length === 0) throw new HttpError(404, "找不到这个文件或目录");
        if ((target && Number(target.is_folder) === 1) || (!target && children.length > 0)) {
          const [low, high] = subtreeRange(path);
          if (scope.projectId) q.deleteTreeProject.run(scope.projectId, path, low, high);
          else q.deleteTreePersonal.run(scope.ownerId, path, low, high);
        } else {
          if (scope.projectId) q.deleteFileProject.run(scope.projectId, path);
          else q.deleteFilePersonal.run(scope.ownerId, path);
        }
      });
      sendJson(res, 200, { ok: true });
    }),

    /* ---------- 目录隐藏偏好 ---------- */
    route("PUT", /^\/api\/vfx\/catalog$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      limitWrites(user.id);
      const body = await readJson(req);
      if (!Array.isArray(body.hidden) || body.hidden.length > 500) {
        throw new HttpError(400, "hidden 必须是长度不超过 500 的字符串数组");
      }
      const cleaned: string[] = [];
      const seen = new Set<string>();
      for (const item of body.hidden) {
        if (typeof item !== "string") throw new HttpError(400, "hidden 每一项必须是字符串");
        const val = item.trim();
        if (!val || val.length > 80 || CONTROL_RE.test(val)) throw new HttpError(400, "hidden 存在无效条目");
        if (!seen.has(val)) {
          seen.add(val);
          cleaned.push(val);
        }
      }
      q.upsertCatalog.run(user.id, JSON.stringify(cleaned), now());
      sendJson(res, 200, { hidden: cleaned });
    }),

    /* ---------- 租户自定义资产库 ---------- */
    route("POST", /^\/api\/vfx\/assets$/, async ({ req, res }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const body = await readJson(req, MAX_VFX_ASSET_BYTES);
      const scope = resolveVfxScope(db, billing, user.id, body.projectId, "editor");
      if (!isAssetKind(body.kind)) throw new HttpError(400, "不支持的特效资产类型");
      const kind = body.kind;

      let name = typeof body.name === "string" ? body.name.trim() : "";
      if (name.length > 80 || CONTROL_RE.test(name)) throw new HttpError(400, "资产名称不合法");
      const description = typeof body.description === "string" ? body.description.trim().slice(0, 240) : "";
      if (CONTROL_RE.test(description)) throw new HttpError(400, "资产描述包含无效字符");

      let payloadText: string;
      let verified = 1;
      if (isJsKind(kind)) {
        if (typeof body.payload !== "string") throw new HttpError(400, "JS 插件内容必须是字符串");
        payloadText = normalizeVfxImports(body.payload);
        const check = staticVfxSafetyCheck(payloadText, kind, body.customAudio === true);
        if (!check.ok) {
          throw new HttpError(400, `静态安全校验未通过：${check.issues.join("; ")}`, { code: "vfx_safety_failed", issues: check.issues });
        }
        verified = 0;
        if (!name) name = `自定义${kind}`;
      } else {
        let parsed: unknown = body.payload;
        if (typeof parsed === "string") {
          try {
            parsed = JSON.parse(parsed);
          } catch {
            throw new HttpError(400, "JSON 资产内容无法解析");
          }
        }
        if (containsControlChars(parsed)) {
          throw new HttpError(400, "JSON 资产内容包含无效控制字符");
        }
        try {
          if (kind === "palette") {
            const p = validatePaletteJson(parsed);
            if (!name) name = p.name;
            payloadText = JSON.stringify({ ...p, name, ...(description ? { description } : {}) });
          } else if (kind === "projectile_cfg") {
            const c = validateProjectileCfgJson(parsed);
            if (!name) name = c.name;
            payloadText = JSON.stringify({ ...c, name });
          } else if (kind === "emitter_cfg") {
            const c = validateEmitterCfgJson(parsed);
            if (!name) name = c.name;
            payloadText = JSON.stringify({ ...c, name });
          } else {
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              throw new Error("custom_shape must be a JSON object");
            }
            if (!name) name = "自定义形态";
            payloadText = JSON.stringify(parsed);
          }
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : "资产格式不正确");
        }
      }

      if (name.length > 80 || CONTROL_RE.test(name)) throw new HttpError(400, "资产名称不合法");
      if (Buffer.byteLength(payloadText) > MAX_VFX_ASSET_BYTES) throw new HttpError(413, "资产内容过大");

      const sketchJson = parseClientSketch(body.sketch);
      const parsedMeta = parseClientMeta(body.meta, true);
      const metaJson: string | null = parsedMeta ? parsedMeta.metaJson : null;

      let slug = typeof body.slug === "string" ? body.slug.trim() : "";
      if (slug === "") {
        slug = `u_${kind}_${randomBytes(5).toString("hex")}`;
      } else if (!SLUG_RE.test(slug)) {
        throw new HttpError(400, "资产 slug 只能包含字母、数字、下划线和短横线（2-64位）");
      }

      limitWrites(user.id);
      const time = now();
      const { saved, created } = writeTransaction(db, () => {
        let existing: VfxAssetRow | undefined;
        if (typeof body.id === "string" && body.id.trim()) {
          if (!ASSET_ID_RE.test(body.id.trim())) throw new HttpError(404, "找不到这个特效资产");
          const candidate = q.assetById.get(body.id.trim()) as unknown as VfxAssetRow | undefined;
          if (!candidate) throw new HttpError(404, "找不到这个特效资产");
          if ((candidate.project_id ?? null) !== scope.projectId || Number(candidate.user_id) !== scope.ownerId) {
            throw new HttpError(404, "找不到这个特效资产");
          }
          existing = candidate;
        } else {
          existing = (scope.projectId
            ? q.assetBySlugProject.get(scope.projectId, kind, slug)
            : q.assetBySlugPersonal.get(scope.ownerId, kind, slug)) as unknown as VfxAssetRow | undefined;
        }

        if (existing) {
          if (body.createOnly === true) throw new HttpError(409, "同名特效资产已存在，未覆盖", { code: "asset_exists" });
          if (!scope.limits.canEditAsset) {
            throw new HttpError(403, deps.config.betaMode ? "当前账号无法覆盖已有特效资产，请另存为新资产" : "编辑覆盖已有特效资产需要开通专业版或团队版", { code: "pro_plan_required" });
          }
          q.updateAsset.run(
            name,
            description,
            payloadText,
            existing.payload,
            Number(existing.verified) === 1 ? 1 : 0,
            sketchJson ?? existing.sketch_json,
            metaJson ?? existing.meta_json,
            verified,
            null,
            time,
            existing.id,
          );
          return { saved: q.assetById.get(existing.id) as unknown as VfxAssetRow, created: false };
        }

        if (countScopeAssets(db, scope) >= scope.limits.maxAssets) {
          throw new HttpError(409, `特效资产数量已达当前上限（${scope.limits.maxAssets} 个）`, { code: "vfx_asset_limit" });
        }
        const id = `va_${randomBytes(12).toString("hex")}`;
        q.insertAsset.run(
          id,
          scope.ownerId,
          scope.projectId,
          kind,
          slug,
          name,
          description,
          payloadText,
          null,
          sketchJson,
          metaJson,
          verified,
          null,
          time,
          time,
        );
        return { saved: q.assetById.get(id) as unknown as VfxAssetRow, created: true };
      });
      sendJson(res, created ? 201 : 200, { asset: serializeTenantAsset(saved) });
    }),

    route("DELETE", /^\/api\/vfx\/assets\/([A-Za-z0-9_-]{3,64})$/, ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const { row } = openAssetForWrite(id!, user.id);
      limitWrites(user.id);
      q.deleteAsset.run(row.id);
      sendJson(res, 200, { ok: true });
    }),

    route("POST", /^\/api\/vfx\/assets\/([A-Za-z0-9_-]{3,64})\/revert$/, ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const { row } = openAssetForWrite(id!, user.id);
      if (row.prev_payload === null) throw new HttpError(400, "没有可撤销的历史版本");
      limitWrites(user.id);
      const time = now();
      q.revertAsset.run(
        row.prev_payload,
        row.payload,
        Number(row.prev_verified) === 1 ? 1 : 0,
        Number(row.verified) === 1 ? 1 : 0,
        time,
        row.id,
      );
      const updated = q.assetById.get(row.id) as unknown as VfxAssetRow;
      sendJson(res, 200, { asset: serializeTenantAsset(updated) });
    }),

    route("POST", /^\/api\/vfx\/assets\/([A-Za-z0-9_-]{3,64})\/verify$/, async ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const { row: initialRow } = openAssetForWrite(id!, user.id);
      limitWrites(user.id);
      const body = await readJson(req, MAX_VFX_META_BYTES * 2);
      if (typeof body.ok !== "boolean") throw new HttpError(400, "ok 必须是布尔值");

      if (body.ok) {
        const parsedMeta = parseClientMeta(body.meta, false);
        const updated = await withAssetVerifyLock(initialRow.id, async () => {
          const { row: lockedRow } = openAssetForWrite(initialRow.id, user.id);
          // 已验证通过的资产做幂等直接返回，禁止借 { ok: true, meta } 绕过 canEditAsset 篡改已验证资产元数据与名称
          if (Number(lockedRow.verified) === 1) {
            return lockedRow;
          }
          if (!sameAssetSnapshot(lockedRow, initialRow)) {
            throw new HttpError(409, "该特效资产状态已变更，请重新验证", { code: "asset_conflict" });
          }

          // JS 插件在标记 verified=1 前必须在服务端独立沙盒重放验证，防止恶意/损坏代码借 { ok: true } 绕过校验
          let serverMetaObj: Record<string, unknown> | undefined;
          if (isJsKind(lockedRow.kind)) {
            const storedMeta = parseJsonSafe(lockedRow.meta_json) as Record<string, unknown> | null;
            const customAudio = Boolean(storedMeta?.customAudio);
            const serverCheck = await verifyVfxPluginOnServer({
              code: lockedRow.payload,
              kind: lockedRow.kind,
              customAudio,
            });
            if (serverCheck.busy) {
              throw new HttpError(503, "服务端沙盒校验繁忙，请稍后再试", { code: "verifier_busy" });
            }
            if (!serverCheck.ok) {
              throw new HttpError(422, "服务端沙盒校验未通过，无法标记为已验证", {
                code: "vfx_verify_failed",
                detail: serverCheck.error,
              });
            }
            serverMetaObj = serverCheck.meta as unknown as Record<string, unknown> | undefined;
          }

          return writeTransaction(db, () => {
            const { row: fresh } = openAssetForWrite(initialRow.id, user.id);
            if (Number(fresh.verified) === 1) {
              return fresh;
            }
            if (!sameAssetSnapshot(fresh, lockedRow)) {
              throw new HttpError(409, "该特效资产状态已变更，请重新验证", { code: "asset_conflict" });
            }
            const clientMeta = parsedMeta?.metaObj ?? null;
            if (isJsKind(fresh.kind)) {
              const storedRaw = parseJsonSafe(fresh.meta_json) as Record<string, unknown> | null;
              const sanitized = buildSanitizedServerMeta(storedRaw, serverMetaObj, fresh.name, fresh.description);
              const nextName = typeof clientMeta?.name === "string" && clientMeta.name ? clientMeta.name : sanitized.name;
              const nextDesc = typeof clientMeta?.description === "string" && clientMeta.description ? clientMeta.description : sanitized.description;
              let nextMetaJson = sanitized.metaJson;
              if (nextName !== sanitized.name || nextDesc !== sanitized.description) {
                const baseMeta = (parseJsonSafe(sanitized.metaJson) as Record<string, unknown> | null) ?? {};
                nextMetaJson = JSON.stringify({ ...baseMeta, name: nextName, description: nextDesc });
                if (Buffer.byteLength(nextMetaJson) > MAX_VFX_META_BYTES) {
                  throw new HttpError(413, "资产元数据过大");
                }
              }
              q.markVerified.run(nextMetaJson, nextName, nextDesc, now(), fresh.id);
              return q.assetById.get(fresh.id) as unknown as VfxAssetRow;
            }
            const nextName = typeof clientMeta?.name === "string" && clientMeta.name ? clientMeta.name : fresh.name;
            const nextDesc = typeof clientMeta?.description === "string" && clientMeta.description ? clientMeta.description : fresh.description;
            let nextMetaJson = fresh.meta_json;
            if (parsedMeta) {
              const storedRaw = parseJsonSafe(fresh.meta_json);
              const cleanStored = storedRaw && typeof storedRaw === "object" && !Array.isArray(storedRaw)
                ? (stripControlCharsDeep(storedRaw) as Record<string, unknown>)
                : {};
              const mergedMeta = {
                ...cleanStored,
                ...parsedMeta.metaObj,
                name: nextName,
                description: nextDesc,
              };
              nextMetaJson = JSON.stringify(mergedMeta);
              if (Buffer.byteLength(nextMetaJson) > MAX_VFX_META_BYTES) {
                throw new HttpError(413, "资产元数据过大");
              }
            }
            q.markVerified.run(nextMetaJson, nextName, nextDesc, now(), fresh.id);
            return q.assetById.get(fresh.id) as unknown as VfxAssetRow;
          });
        });
        sendJson(res, 200, { ok: true, asset: serializeTenantAsset(updated), quota: deps.ai.quota(user.id) });
        return;
      }

      if (Number(initialRow.verified) === 1) {
        throw new HttpError(409, "该资产已验证通过，不能重复退点", { code: "already_verified" });
      }
      if (!limiter.take(`vfx-verify-fail:${user.id}`, 30, MINUTE)) {
        throw new HttpError(429, "操作太频繁，请稍后再试");
      }

      const outcome = await withAssetVerifyLock(initialRow.id, async () => {
        const { row: lockedRow } = openAssetForWrite(initialRow.id, user.id);
        if (Number(lockedRow.verified) === 1) {
          throw new HttpError(409, "该资产已验证通过，不能重复退点", { code: "already_verified" });
        }
        if (!sameAssetSnapshot(lockedRow, initialRow)) {
          throw new HttpError(409, "该特效资产状态已变更，请刷新后重试", { code: "asset_conflict" });
        }

        // 服务端独立沙盒重放核验：若生成的 JS 插件在服务端 3 帧渲染与音频验收完全通过，拒绝恶意 { ok: false } 退点套利！
        if (lockedRow.ai_job_id && isJsKind(lockedRow.kind)) {
          const storedMeta = parseJsonSafe(lockedRow.meta_json) as Record<string, unknown> | null;
          const customAudio = Boolean(storedMeta?.customAudio);
          const serverCheck = await verifyVfxPluginOnServer({
            code: lockedRow.payload,
            kind: lockedRow.kind,
            customAudio,
          });
          if (serverCheck.busy) {
            throw new HttpError(503, "服务端沙盒校验繁忙，请稍后再试", { code: "verifier_busy" });
          }
          if (serverCheck.ok) {
            const updated = writeTransaction(db, () => {
              const { row: fresh } = openAssetForWrite(initialRow.id, user.id);
              if (Number(fresh.verified) === 1) return fresh;
              if (!sameAssetSnapshot(fresh, lockedRow)) {
                throw new HttpError(409, "该特效资产状态已变更，请刷新后重试", { code: "asset_conflict" });
              }
              const sanitized = buildSanitizedServerMeta(
                storedMeta,
                serverCheck.meta as unknown as Record<string, unknown> | undefined,
                fresh.name,
                fresh.description,
              );
              q.markVerified.run(sanitized.metaJson, sanitized.name, sanitized.description, now(), fresh.id);
              return q.assetById.get(fresh.id) as unknown as VfxAssetRow;
            });
            throw new HttpError(409, "服务端沙盒验收已通过，不能退点", {
              code: "already_verified",
              asset: serializeTenantAsset(updated),
              quota: deps.ai.quota(user.id),
            });
          }
        }

        return writeTransaction(db, () => {
          const { row: fresh } = openAssetForWrite(initialRow.id, user.id);
          if (Number(fresh.verified) === 1) {
            throw new HttpError(409, "该资产已验证通过，不能重复退点", { code: "already_verified" });
          }
          if (!sameAssetSnapshot(fresh, initialRow)) {
            throw new HttpError(409, "该特效资产状态已变更，请刷新后重试", { code: "asset_conflict" });
          }
          let rolledBackAsset: VfxAssetRow | null = null;
          if (fresh.prev_payload !== null) {
            q.rollbackVerify.run(fresh.prev_payload, Number(fresh.prev_verified) === 1 ? 1 : 0, now(), fresh.id);
            rolledBackAsset = q.assetById.get(fresh.id) as unknown as VfxAssetRow;
          } else {
            q.deleteAsset.run(fresh.id);
          }
          const refunded = false;
          return { rolledBackAsset, refunded };
        });
      });

      sendJson(res, 200, {
        ok: false,
        rolledBack: true,
        refunded: outcome.refunded,
        asset: outcome.rolledBackAsset ? serializeTenantAsset(outcome.rolledBackAsset) : null,
        quota: deps.ai.quota(user.id),
      });
    }),
  ];
}
