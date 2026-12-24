import { randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PROJECT_COLS, createAccess, nameOf, summarize, type ProjectRow } from "./access.ts";
import { HttpError, readJson, sendJson } from "./http.ts";
import { resolveBaseUrl } from "./mail.ts";
import { accessRequestMail } from "./mail-templates.ts";
import type { Deps, Route } from "./types.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 邀请码用的字符：去掉 0/O、1/I 这些容易看错的 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
const MAX_ACTIVE_INVITES = 20;
/** 被拒绝以后，隔多久才能再申请 */
const REAPPLY_AFTER = DAY;
/** 被拒绝的申请在“我发出的申请”里留多久 */
const REJECTED_VISIBLE = 7 * DAY;
const SHAREABLE = ["viewer", "editor"] as const;
type MemberRole = (typeof SHAREABLE)[number];

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function memberRole(value: unknown): MemberRole {
  if (typeof value !== "string" || !(SHAREABLE as readonly string[]).includes(value)) throw new HttpError(400, "权限只能是“仅查看”或“可编辑”");
  return value as MemberRole;
}

const generateCode = (): string => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
/** 展示成 ABCD-EFGH，输入时空格、横线、大小写都不挑 */
const prettyCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;
const normalizeCode = (value: unknown): string => (typeof value === "string" ? value.replace(/[\s-]/g, "").toUpperCase() : "");

type InviteRow = { id: number; code: string; role: MemberRole; require_approval: number; created_at: number; expires_at: number | null };
const inviteView = (row: InviteRow) => ({
  id: Number(row.id),
  code: prettyCode(row.code),
  role: row.role,
  requireApproval: Number(row.require_approval) === 1,
  createdAt: Number(row.created_at),
  expiresAt: row.expires_at === null ? null : Number(row.expires_at),
});

/** 共享：邀请码、访问申请、成员管理、“共享给我”。权限判断统一走 access.ts。 */
export function sharingRoutes(deps: Deps): Route[] {
  const { db, limiter, now } = deps;
  const access = createAccess(db);

  const q = {
    inviteCount: db.prepare("SELECT COUNT(*) AS n FROM project_invites WHERE project_id = ? AND (expires_at IS NULL OR expires_at > ?)"),
    insertInvite: db.prepare("INSERT INTO project_invites (project_id, code, role, require_approval, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
    listInvites: db.prepare("SELECT id, code, role, require_approval, created_at, expires_at FROM project_invites WHERE project_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY id DESC"),
    deleteInvite: db.prepare("DELETE FROM project_invites WHERE id = ? AND project_id = ?"),
    inviteByCode: db.prepare("SELECT i.id, i.project_id, i.role, i.require_approval, p.name, p.user_id AS owner_id FROM project_invites i JOIN projects p ON p.id = i.project_id WHERE i.code = ? AND (i.expires_at IS NULL OR i.expires_at > ?)"),
    member: db.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?"),
    addMember: db.prepare("INSERT OR REPLACE INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)"),
    setRole: db.prepare("UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?"),
    removeMember: db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?"),
    members: db.prepare("SELECT m.user_id, m.role, m.created_at, u.email, u.display_name FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at"),
    owner: db.prepare("SELECT u.id, u.email, u.display_name, u.disabled_at FROM projects p JOIN users u ON u.id = p.user_id WHERE p.id = ?"),
    request: db.prepare("SELECT id, status, decided_at FROM access_requests WHERE project_id = ? AND user_id = ?"),
    insertRequest: db.prepare("INSERT INTO access_requests (project_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'pending', ?)"),
    reopenRequest: db.prepare("UPDATE access_requests SET role = ?, status = 'pending', created_at = ?, decided_at = NULL WHERE id = ?"),
    decideRequest: db.prepare("UPDATE access_requests SET status = ?, decided_at = ? WHERE id = ?"),
    incoming: db.prepare("SELECT r.id, r.project_id, p.name AS project_name, r.role, r.created_at, u.email, u.display_name FROM access_requests r JOIN projects p ON p.id = r.project_id JOIN users u ON u.id = r.user_id WHERE p.user_id = ? AND r.status = 'pending' ORDER BY r.id DESC"),
    outgoing: db.prepare("SELECT r.id, p.name AS project_name, r.status, r.created_at, r.decided_at FROM access_requests r JOIN projects p ON p.id = r.project_id WHERE r.user_id = ? AND (r.status = 'pending' OR (r.status = 'rejected' AND r.decided_at > ?)) ORDER BY r.id DESC"),
    pendingRequest: db.prepare("SELECT r.id, r.project_id, r.user_id, r.role FROM access_requests r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.user_id = ? AND r.status = 'pending'"),
    shared: db.prepare(`SELECT ${PROJECT_COLS.split(", ").map((column) => `p.${column}`).join(", ")}, m.role, u.email, u.display_name FROM project_members m JOIN projects p ON p.id = m.project_id JOIN users u ON u.id = p.user_id WHERE m.user_id = ? ORDER BY p.updated_at DESC`),
  };

  const route = (method: Route["method"], pattern: RegExp, handler: Route["handler"]): Route => ({ method, pattern, handler });
  const ID = "([A-Za-z0-9_-]{3,64})";
  const limitWrites = (userId: number) => {
    if (!limiter.take(`proj-write:${userId}`, 300, MINUTE)) throw new HttpError(429, "操作太频繁，请稍后再试");
  };

  return [
    /* ---------- 邀请码（项目主人） ---------- */

    route("GET", new RegExp(`^/api/projects/${ID}/invites$`), ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      access(id!, user.id, "owner");
      sendJson(res, 200, { invites: (q.listInvites.all(id!, now()) as unknown as InviteRow[]).map(inviteView) });
    }),

    route("POST", new RegExp(`^/api/projects/${ID}/invites$`), async ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const body = await readJson(req);
      access(id!, user.id, "owner");
      const role = memberRole(body.role);
      if (body.requireApproval !== undefined && typeof body.requireApproval !== "boolean") throw new HttpError(400, "是否需要同意不正确");
      const requireApproval = body.requireApproval !== false;
      let expiresAt: number | null = null;
      if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
        const days = body.expiresInDays;
        if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, "有效天数要在 1 到 365 之间");
        expiresAt = now() + days * DAY;
      }
      limitWrites(user.id);
      if (Number((q.inviteCount.get(id!, now()) as unknown as { n: number }).n) >= MAX_ACTIVE_INVITES) throw new HttpError(409, `有效的邀请码最多 ${MAX_ACTIVE_INVITES} 个，先撤销几个吧`);
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = generateCode();
        try {
          const result = q.insertInvite.run(id!, code, role, requireApproval ? 1 : 0, user.id, now(), expiresAt);
          sendJson(res, 201, { invite: inviteView({ id: Number(result.lastInsertRowid), code, role, require_approval: requireApproval ? 1 : 0, created_at: now(), expires_at: expiresAt }) });
          return;
        } catch (error) {
          if (!String((error as Error).message).includes("UNIQUE")) throw error;
        }
      }
      throw new HttpError(500, "生成邀请码失败，请重试");
    }),

    route("DELETE", new RegExp(`^/api/projects/${ID}/invites/([0-9]{1,12})$`), ({ req, res }, [id, inviteId]) => {
      const user = deps.requireUser(req);
      access(id!, user.id, "owner");
      if (Number(q.deleteInvite.run(Number(inviteId), id!).changes) !== 1) throw new HttpError(404, "找不到这个邀请码");
      sendJson(res, 200, { ok: true });
    }),

    /* ---------- 用邀请码加入 / 申请 ---------- */

    route("POST", /^\/api\/invites\/redeem$/, async ({ req, res, ip }) => {
      const user = deps.requireUser(req);
      deps.requireVerified(user);
      const body = await readJson(req);
      // 每次尝试都计数（不管对不对），防止有人暴力试邀请码
      if (!limiter.take(`redeem:${user.id}`, 20, HOUR) || !limiter.take(`redeem-ip:${ip}`, 60, HOUR)) throw new HttpError(429, "尝试次数太多，请稍后再试");
      const code = normalizeCode(body.code);
      if (!CODE_RE.test(code)) throw new HttpError(400, "邀请码格式不对，应该是 8 位字母和数字，比如 AB12-CD34");
      const invite = q.inviteByCode.get(code, now()) as unknown as { id: number; project_id: string; role: MemberRole; require_approval: number; name: string; owner_id: number } | undefined;
      if (!invite) throw new HttpError(404, "邀请码无效或已过期");
      if (Number(invite.owner_id) === user.id) throw new HttpError(409, "这是你自己的项目");
      if (q.member.get(invite.project_id, user.id)) throw new HttpError(409, "你已经在这个项目里了", { projectId: invite.project_id });

      const existing = q.request.get(invite.project_id, user.id) as unknown as { id: number; status: string; decided_at: number | null } | undefined;
      const time = now();

      if (Number(invite.require_approval) === 0) {
        transaction(db, () => {
          q.addMember.run(invite.project_id, user.id, invite.role, time);
          if (existing) q.decideRequest.run("approved", time, existing.id);
        });
        sendJson(res, 200, { status: "joined", projectId: invite.project_id, projectName: invite.name, role: invite.role });
        return;
      }

      if (existing?.status === "pending") {
        sendJson(res, 200, { status: "pending", projectName: invite.name });
        return;
      }
      if (existing?.status === "rejected" && time - Number(existing.decided_at ?? 0) < REAPPLY_AFTER) throw new HttpError(403, "你的申请被拒绝过，请联系项目主人");
      if (existing) q.reopenRequest.run(invite.role, time, existing.id);
      else q.insertRequest.run(invite.project_id, user.id, invite.role, time);
      try {
        const owner = q.owner.get(invite.project_id) as unknown as { email: string; disabled_at: number | null } | undefined;
        if (owner && owner.disabled_at === null) {
          const base = resolveBaseUrl(deps.config.publicUrl, deps.config.allowedOrigins, deps.config.secureCookies, req);
          deps.mailer.send({
            to: owner.email,
            ...accessRequestMail(deps.config.brandName, {
              projectName: invite.name,
              requesterName: user.displayName || user.email.split("@")[0] || user.email,
              requesterEmail: user.email,
              role: invite.role,
              link: base ? `${base}/workbench/requests` : null,
            }),
          });
        }
      } catch (error) {
        // 邮件通知是附带的：出错只记日志，不影响提交申请
        console.error("[mail] 生成访问申请通知失败", error);
      }
      sendJson(res, 200, { status: "pending", projectName: invite.name });
    }),

    /* ---------- 访问申请 ---------- */

    route("GET", /^\/api\/requests$/, ({ req, res }) => {
      const user = deps.requireUser(req);
      const incoming = q.incoming.all(user.id) as unknown as Array<{ id: number; project_id: string; project_name: string; role: MemberRole; created_at: number; email: string; display_name: string | null }>;
      const outgoing = q.outgoing.all(user.id, now() - REJECTED_VISIBLE) as unknown as Array<{ id: number; project_name: string; status: string; created_at: number; decided_at: number | null }>;
      sendJson(res, 200, {
        incoming: incoming.map((row) => ({ id: Number(row.id), projectId: row.project_id, projectName: row.project_name, role: row.role, createdAt: Number(row.created_at), requester: { name: nameOf(row), email: row.email } })),
        outgoing: outgoing.map((row) => ({ id: Number(row.id), projectName: row.project_name, status: row.status, createdAt: Number(row.created_at), decidedAt: row.decided_at === null ? null : Number(row.decided_at) })),
      });
    }),

    route("POST", /^\/api\/requests\/([0-9]{1,12})\/approve$/, async ({ req, res }, [requestId]) => {
      const user = deps.requireUser(req);
      const body = await readJson(req);
      limitWrites(user.id);
      const request = q.pendingRequest.get(Number(requestId), user.id) as unknown as { id: number; project_id: string; user_id: number; role: MemberRole } | undefined;
      if (!request) throw new HttpError(404, "找不到这个申请，可能已经处理过了");
      const role = body.role === undefined ? request.role : memberRole(body.role);
      const time = now();
      transaction(db, () => {
        q.addMember.run(request.project_id, request.user_id, role, time);
        q.decideRequest.run("approved", time, request.id);
      });
      sendJson(res, 200, { ok: true });
    }),

    route("POST", /^\/api\/requests\/([0-9]{1,12})\/reject$/, ({ req, res }, [requestId]) => {
      const user = deps.requireUser(req);
      limitWrites(user.id);
      const request = q.pendingRequest.get(Number(requestId), user.id) as unknown as { id: number } | undefined;
      if (!request) throw new HttpError(404, "找不到这个申请，可能已经处理过了");
      q.decideRequest.run("rejected", now(), request.id);
      sendJson(res, 200, { ok: true });
    }),

    /* ---------- 共享给我 ---------- */

    route("GET", /^\/api\/shared$/, ({ req, res }) => {
      const user = deps.requireUser(req);
      const rows = q.shared.all(user.id) as unknown as Array<ProjectRow & { role: MemberRole; email: string; display_name: string | null }>;
      sendJson(res, 200, { projects: rows.map((row) => ({ project: summarize(row), role: row.role, owner: { name: nameOf(row) } })) });
    }),

    /* ---------- 成员 ---------- */

    route("GET", new RegExp(`^/api/projects/${ID}/members$`), ({ req, res }, [id]) => {
      const user = deps.requireUser(req);
      const { role } = access(id!, user.id, "viewer");
      const owner = q.owner.get(id!) as unknown as { id: number; email: string; display_name: string | null };
      const members = q.members.all(id!) as unknown as Array<{ user_id: number; role: MemberRole; created_at: number; email: string; display_name: string | null }>;
      // 邮箱只给项目主人看；成员之间只看名字
      const isOwner = role === "owner";
      sendJson(res, 200, {
        role,
        owner: { name: nameOf(owner), ...(isOwner ? { email: owner.email } : {}) },
        members: members.map((row) => ({ userId: Number(row.user_id), name: nameOf(row), ...(isOwner ? { email: row.email } : {}), role: row.role, joinedAt: Number(row.created_at) })),
      });
    }),

    route("PUT", new RegExp(`^/api/projects/${ID}/members/([0-9]{1,12})$`), async ({ req, res }, [id, userId]) => {
      const user = deps.requireUser(req);
      const body = await readJson(req);
      access(id!, user.id, "owner");
      limitWrites(user.id);
      if (Number(q.setRole.run(memberRole(body.role), id!, Number(userId)).changes) !== 1) throw new HttpError(404, "找不到这个成员");
      sendJson(res, 200, { ok: true });
    }),

    route("DELETE", new RegExp(`^/api/projects/${ID}/members/([0-9]{1,12})$`), ({ req, res }, [id, userId]) => {
      const user = deps.requireUser(req);
      const { role, ownerId } = access(id!, user.id, "viewer");
      const target = Number(userId);
      if (target === ownerId) throw new HttpError(400, "项目主人不能退出，不想要了请删除项目");
      // 主人能移除任何人，成员只能自己退出
      if (target !== user.id && role !== "owner") throw new HttpError(403, "只有项目主人能移除别人");
      if (Number(q.removeMember.run(id!, target).changes) !== 1) throw new HttpError(404, "找不到这个成员");
      sendJson(res, 200, { ok: true });
    }),
  ];
}
