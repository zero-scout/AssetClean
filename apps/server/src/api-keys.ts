import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { validateProject } from "../../../packages/uiir/src/index.ts";
import { createAccess, PROJECT_COLS, summarize, type ProjectRow } from "./access.ts";
import { HttpError, readJson, sendJson } from "./http.ts";
import type { Deps, PublicUser, Route } from "./types.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const KEY_PREFIX = "ac_live_";
const MAX_ACTIVE_KEYS = 10;
const CONTROL = /[\u0000-\u001f\u007f]/;

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

type ApiKeyRow = {
  id: string;
  user_id: number;
  name: string;
  key_prefix: string;
  created_at: number;
  last_used_at: number | null;
};

type LookupRow = {
  key_id: string;
  user_id: number;
  email: string;
  display_name: string | null;
  email_verified_at: number | null;
  disabled_at: number | null;
};

export type ApiKeySummary = {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
};

function parseKeyName(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "默认密钥";
  if (typeof raw !== "string") throw new HttpError(400, "密钥名称不正确");
  const trimmed = raw.trim();
  if (!trimmed) return "默认密钥";
  if (trimmed.length > 60 || CONTROL.test(trimmed)) throw new HttpError(400, "密钥名称不能超过 60 个字符，且不能包含控制字符");
  return trimmed;
}

function summarizeKey(row: ApiKeyRow): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    createdAt: Number(row.created_at),
    lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validateUiirPayload(raw: unknown): { valid: boolean; version: number | null; nodeCount: number; assetCount: number; errors: string[] } {
  const project = isPlainRecord(raw) && isPlainRecord(raw.project) && !("format" in raw) ? raw.project : raw;
  const value = isPlainRecord(project) ? project : {};
  const issues = validateProject(project);

  let nodeCount = 0;
  const pending: unknown[] = [value.root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!isPlainRecord(node)) continue;
    nodeCount += 1;
    if (Array.isArray(node.children)) {
      for (const child of node.children) pending.push(child);
    }
  }

  return {
    valid: issues.length === 0,
    version: typeof value.version === "number" ? value.version : null,
    nodeCount,
    assetCount: Array.isArray(value.assets) ? value.assets.length : 0,
    errors: issues.slice(0, 50).map(({ path, message }) => `${path}：${message}`),
  };
}

/** 开发者 API 密钥管理（会话登录）与 Bearer 鉴权开放接口（/api/v1/*）。 */
export function apiKeyRoutes(deps: Deps, allowed?: (user: PublicUser) => boolean): Route[] {
  const { db, limiter, now, billing, mailer } = deps;
  const access = createAccess(db);

  const q = {
    listKeys: db.prepare("SELECT id, user_id, name, key_prefix, created_at, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC"),
    countActive: db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL"),
    insertKey: db.prepare("INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
    revokeKey: db.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL"),
    lookupByHash: db.prepare("SELECT k.id AS key_id, u.id AS user_id, u.email, u.display_name, u.email_verified_at, u.disabled_at FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ? AND k.revoked_at IS NULL"),
    touchKey: db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?"),
    listProjects: db.prepare(`SELECT ${PROJECT_COLS} FROM projects WHERE user_id = ? ORDER BY updated_at DESC`),
    getProjectDoc: db.prepare(`SELECT ${PROJECT_COLS}, doc FROM projects WHERE id = ?`),
  };

  function requireApiKeyUser(req: IncomingMessage): { keyId: string; user: PublicUser } {
    const auth = req.headers.authorization;
    if (typeof auth !== "string") throw new HttpError(401, "请提供有效的 API 密钥");
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    const token = match?.[1];
    if (!token || !token.startsWith(KEY_PREFIX) || token.length < 24 || token.length > 160) {
      throw new HttpError(401, "请提供有效的 API 密钥");
    }
    const row = q.lookupByHash.get(sha256(token)) as unknown as LookupRow | undefined;
    if (!row) throw new HttpError(401, "API 密钥无效或已吊销");
    if (row.disabled_at !== null) throw new HttpError(403, "账号已停用，无法使用 API 密钥");
    if (!limiter.take(`v1:${row.key_id}`, 120, MINUTE)) {
      throw new HttpError(429, "API 请求过于频繁，请稍后再试");
    }
    const userId = Number(row.user_id);
    q.touchKey.run(now(), row.key_id);
    const verified = row.email_verified_at !== null;
    const user: PublicUser = {
      id: userId,
      email: row.email,
      displayName: row.display_name,
      emailVerified: verified,
      plan: billing.effective(userId).plan,
      admin: deps.isAdmin(row.email, verified) && (!mailer.enabled || verified),
    };
    if (allowed && !allowed(user)) throw new HttpError(403, "此账号没有内测资格");
    return { keyId: row.key_id, user };
  }

  return [
    // ---------- 密钥管理（会话 Cookie） ----------
    {
      method: "GET",
      pattern: /^\/api\/keys$/,
      handler: ({ req, res }) => {
        const user = deps.requireUser(req);
        const rows = q.listKeys.all(user.id) as unknown as ApiKeyRow[];
        sendJson(res, 200, { keys: rows.map(summarizeKey) });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/keys$/,
      handler: async ({ req, res }) => {
        const user = deps.requireUser(req);
        deps.requireVerified(user);
        if (!limiter.take(`apikey-create:${user.id}`, 20, HOUR)) {
          throw new HttpError(429, "创建密钥过于频繁，请稍后再试");
        }
        const body = await readJson(req);
        const name = parseKeyName(body.name);
        const countRow = q.countActive.get(user.id) as unknown as { n: number };
        if (Number(countRow.n) >= MAX_ACTIVE_KEYS) {
          throw new HttpError(400, `每个账号最多同时保留 ${MAX_ACTIVE_KEYS} 个有效 API 密钥，请先吊销不再使用的密钥`);
        }
        const id = `ak_${randomBytes(6).toString("hex")}`;
        const secret = `${KEY_PREFIX}${randomBytes(24).toString("hex")}`;
        const prefix = `${secret.slice(0, 14)}…`;
        const createdAt = now();
        q.insertKey.run(id, user.id, name, prefix, sha256(secret), createdAt);
        sendJson(res, 201, {
          key: { id, name, prefix, createdAt, lastUsedAt: null } satisfies ApiKeySummary,
          secret,
        });
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/keys\/(ak_[0-9a-f]{12})$/,
      handler: ({ req, res }, [id]) => {
        const user = deps.requireUser(req);
        const result = q.revokeKey.run(now(), id!, user.id);
        if (Number(result.changes) === 0) throw new HttpError(404, "找不到这个 API 密钥");
        sendJson(res, 200, { ok: true });
      },
    },

    // ---------- 开放 API v1（只认 Bearer API 密钥） ----------
    {
      method: "GET",
      pattern: /^\/api\/v1\/me$/,
      external: true,
      handler: ({ req, res }) => {
        const { user } = requireApiKeyUser(req);
        const effective = billing.effective(user.id);
        sendJson(res, 200, {
          user: {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            plan: effective.plan,
          },
          entitlements: effective.entitlements,
          quota: deps.ai.quota(user.id),
        });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/v1\/projects$/,
      external: true,
      handler: ({ req, res }) => {
        const { user } = requireApiKeyUser(req);
        const rows = q.listProjects.all(user.id) as unknown as ProjectRow[];
        sendJson(res, 200, { projects: rows.map(summarize) });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/v1\/projects\/([a-zA-Z0-9_-]{4,64})$/,
      external: true,
      handler: ({ req, res }, [id]) => {
        const { user } = requireApiKeyUser(req);
        access(id!, user.id, "viewer");
        const row = q.getProjectDoc.get(id!) as unknown as (ProjectRow & { doc: string }) | undefined;
        if (!row) throw new HttpError(404, "找不到这个云端项目");
        sendJson(res, 200, {
          project: summarize(row),
          doc: JSON.parse(row.doc) as unknown,
        });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/v1\/uiir\/validate$/,
      external: true,
      handler: async ({ req, res }) => {
        requireApiKeyUser(req);
        const body = await readJson(req, 4 * 1024 * 1024);
        sendJson(res, 200, validateUiirPayload(body));
      },
    },
  ];
}
