import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { writeTransaction } from "./db.ts";
import { HttpError, readJson, responseAbortSignal, sendJson } from "./http.ts";
import { authLink, resolveBaseUrl, type LinkKind } from "./mail.ts";
import { passwordChangedMail, registerCodeMail, resetPasswordMail, verifyEmailMail } from "./mail-templates.ts";
import { PasswordAbortedError, hashPassword, verifyPassword } from "./security.ts";
import type { Ctx, Deps, PublicUser, Route } from "./types.ts";
import { parseDisplayName, parseEmail, parsePassword } from "./validate.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const EMAIL_CODE_TTL_MS = 10 * MINUTE;
export const EMAIL_CODE_COOLDOWN_MS = 60 * 1000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
type CodeKind = LinkKind | "register";

/** 验证邮箱的链接 48 小时有效，重置密码的链接 1 小时有效 */
export const VERIFY_TTL_MS = 48 * HOUR;
export const RESET_TTL_MS = 1 * HOUR;
/** “忘记密码”接口至少花这么久才回应，让“邮箱存在 / 不存在”两条路径在耗时上分不出来 */
const FORGOT_MIN_MS = 150;

/** 会话相关的能力由 app.ts 提供（Cookie 怎么下发、会话怎么存都在那里）。 */
export type SessionTools = {
  startSession(ctx: Ctx, userId: number): void;
  /** 清除会话 Cookie 的 Set-Cookie 头 */
  clearCookie(): string;
  /** 当前请求所用会话的 id（令牌的 SHA-256）；没有会话返回 null */
  currentSessionId(req: IncomingMessage): string | null;
};

type AccountRow = { id: number; email: string; password_hash: string; display_name: string | null; email_verified_at: number | null; disabled_at: number | null };

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export type AccountApi = {
  routes: Route[];
  checkRegisterCode(email: string, code: unknown): () => void;
  sendVerification(userId: number, email: string, req: IncomingMessage): void;
  /** 删除账号和它名下的全部数据（含磁盘上的文件）。自助注销和后台删除共用 */
  deleteAccount(row: { id: number; email: string }): Promise<void>;
  /** 给账号发一枚一次性重置密码令牌（同类旧令牌作废）。后台生成重置链接用 */
  issueResetToken(userId: number): string;
  /** 后台手工验证邮箱并发放待生效的邀请奖励。 */
  verifyEmail(userId: number): void;
};

export function accountRoutes(deps: Deps, tools: SessionTools): AccountApi {
  const { db, limiter, now, mailer, config } = deps;

  const q = {
    byId: db.prepare("SELECT id, email, password_hash, display_name, email_verified_at, disabled_at FROM users WHERE id = ?"),
    byEmail: db.prepare("SELECT id, email, password_hash, display_name, email_verified_at, disabled_at FROM users WHERE email = ?"),
    pruneCodes: db.prepare("DELETE FROM email_codes WHERE expires_at < ?"),
    clearCodes: db.prepare("DELETE FROM email_codes WHERE email = ? AND kind = ? AND used_at IS NULL"),
    clearAllCodes: db.prepare("DELETE FROM email_codes WHERE email = ? AND used_at IS NULL"),
    deleteCodesByEmail: db.prepare("DELETE FROM email_codes WHERE email = ?"),
    insertCode: db.prepare("INSERT INTO email_codes (email, kind, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"),
    latestCode: db.prepare("SELECT id, code_hash, attempts FROM email_codes WHERE email = ? AND kind = ? AND used_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1"),
    failCode: db.prepare(`UPDATE email_codes SET attempts = attempts + 1, used_at = CASE WHEN attempts + 1 >= ${EMAIL_CODE_MAX_ATTEMPTS} THEN ? ELSE used_at END WHERE id = ? AND used_at IS NULL`),
    consumeCode: db.prepare(`UPDATE email_codes SET used_at = ? WHERE id = ? AND code_hash = ? AND used_at IS NULL AND expires_at > ? AND attempts < ${EMAIL_CODE_MAX_ATTEMPTS} RETURNING id`),
    clearOldTokens: db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND kind = ? AND used_at IS NULL"),
    pruneTokens: db.prepare("DELETE FROM auth_tokens WHERE expires_at < ?"),
    insertToken: db.prepare("INSERT INTO auth_tokens (user_id, kind, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"),
    peekToken: db.prepare("SELECT user_id FROM auth_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?"),
    useToken: db.prepare("UPDATE auth_tokens SET used_at = ? WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id"),
    dropUnusedTokens: db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND kind = ? AND used_at IS NULL"),
    markVerified: db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?"),
    setPassword: db.prepare("UPDATE users SET password_hash = ? WHERE id = ?"),
    setName: db.prepare("UPDATE users SET display_name = ? WHERE id = ?"),
    deleteSessions: db.prepare("DELETE FROM sessions WHERE user_id = ?"),
    deleteOtherSessions: db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?"),
    listSessions: db.prepare("SELECT id, public_id, created_at, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, rowid DESC"),
    deleteSessionByPublic: db.prepare("DELETE FROM sessions WHERE user_id = ? AND public_id = ? RETURNING id"),
    deleteWaitlist: db.prepare("DELETE FROM waitlist WHERE email = ? OR user_id = ?"),
    deleteUser: db.prepare("DELETE FROM users WHERE id = ?"),
  };

  const toPublic = (row: AccountRow): PublicUser => ({ id: Number(row.id), email: row.email, displayName: row.display_name, emailVerified: row.email_verified_at !== null, plan: deps.billing.effective(Number(row.id)).plan, admin: deps.isAdmin(row.email, row.email_verified_at !== null) });
  const account = (id: number): AccountRow => {
    const row = q.byId.get(id) as unknown as AccountRow | undefined;
    if (!row) throw new HttpError(401, "请先登录");
    return row;
  };

  const tooMany = (message = "操作太频繁，请稍后再试"): never => {
    throw new HttpError(429, message);
  };

  /** 发新令牌，同时作废这个账号同类的旧令牌。库里只存 SHA-256。 */
  function issueToken(userId: number, kind: LinkKind): string {
    const token = randomBytes(32).toString("base64url");
    const time = now();
    q.pruneTokens.run(time - 24 * HOUR);
    q.clearOldTokens.run(userId, kind);
    q.insertToken.run(userId, kind, sha256(token), time, time + (kind === "verify" ? VERIFY_TTL_MS : RESET_TTL_MS));
    return token;
  }

  // Caller wraps issuance in a write transaction, including the link token when applicable.
  function issueCode(email: string, kind: CodeKind): string {
    const normalized = email.toLowerCase();
    const time = now();
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    q.pruneCodes.run(time - 24 * HOUR);
    q.clearCodes.run(normalized, kind);
    q.insertCode.run(normalized, kind, sha256(`${kind}:${normalized}:${code}`), time, time + EMAIL_CODE_TTL_MS);
    return code;
  }

  function issueMailCredentials(id: number, email: string, kind: LinkKind) {
    return writeTransaction(db, () => ({ token: issueToken(id, kind), code: issueCode(email, kind) }));
  }

  const invalidCode = (): never => { throw new HttpError(400, "验证码无效或已过期"); };

  // Failed guesses persist immediately. The caller consumes a match inside its account transaction.
  function checkCode(email: string, kind: CodeKind, value: unknown): () => void {
    const normalized = email.toLowerCase();
    const code = typeof value === "string" ? value.trim() : "";
    if (!/^\d{6}$/.test(code)) return invalidCode();
    const row = q.latestCode.get(normalized, kind, now()) as { id: number; code_hash: string; attempts: number } | undefined;
    if (!row || Number(row.attempts) >= EMAIL_CODE_MAX_ATTEMPTS) return invalidCode();
    const hash = sha256(`${kind}:${normalized}:${code}`);
    const actual = Buffer.from(hash, "hex");
    const expected = Buffer.from(row.code_hash, "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      q.failCode.run(now(), row.id);
      return invalidCode();
    }
    return () => {
      const time = now();
      if (!q.consumeCode.get(time, row.id, hash, time)) invalidCode();
    };
  }

  function resolveMailBase(req: IncomingMessage): string | null {
    return resolveBaseUrl(config.publicUrl, config.allowedOrigins, config.secureCookies, req);
  }

  const noBase = (to: string): void => {
    console.error(`[mail] 没有设置 PUBLIC_URL，也无法从请求里确认站点地址，没有给 ${to} 发信。请设置 PUBLIC_URL（例如 https://example.com）。`);
  };

  function sendVerification(userId: number, email: string, req: IncomingMessage): void {
    try {
      const base = resolveMailBase(req);
      if (!base) return noBase(email);
      const { token, code } = issueMailCredentials(userId, email, "verify");
      const link = authLink(base, "verify", token);
      mailer.send({ to: email, ...verifyEmailMail(config.brandName, link, VERIFY_TTL_MS / HOUR, code, EMAIL_CODE_TTL_MS / MINUTE) });
    } catch (error) {
      // 发信是附带的：出了问题只记日志，不能让注册、重发接口失败
      console.error("[mail] 生成验证邮件失败", error);
    }
  }

  const notifyPasswordChanged = (email: string): void => {
    try {
      mailer.send({ to: email, ...passwordChangedMail(config.brandName, new Date(now())) });
    } catch (error) {
      console.error("[mail] 生成密码修改通知失败", error);
    }
  };

  /** 校验当前密码：先同步预占失败计数再做异步 scrypt，防止并发绕过 5 次 / 15 分钟锁定。 */
  async function checkPassword(row: AccountRow, value: unknown, signal?: AbortSignal): Promise<void> {
    const failKey = `pw-fail:${row.id}`;
    const stamp = limiter.takeStamp(failKey, 5, 15 * MINUTE);
    if (stamp === null) throw new HttpError(429, "尝试次数太多，请 15 分钟后再试");
    const password = typeof value === "string" ? value.slice(0, 129) : "";
    let ok: boolean;
    try {
      ok = await verifyPassword(row.password_hash, password, signal);
    } catch (error) {
      // 队列过载（503）或客户端断连未实际比对口令，退回本次尝试配额并向上抛出（绝不静默放行）
      limiter.releaseStamp(failKey, stamp);
      throw error;
    }
    if (!ok || password.length === 0 || password.length > 128) {
      throw new HttpError(400, "当前密码不正确");
    }
    limiter.clear(failKey);
  }

  const invalidLink = (): never => {
    throw new HttpError(400, "链接无效或已过期");
  };

  function markEmailVerified(userId: number): void {
    q.markVerified.run(now(), userId);
  }

  function tokenOf(body: Record<string, unknown>): string {
    const token = body.token;
    if (typeof token !== "string" || token.length < 20 || token.length > 128) return invalidLink();
    return token;
  }

  /** 删除账号：数据库里的东西在一个事务里删，再清磁盘上的文件。 */
  async function removeAccount(row: { id: number; email: string }): Promise<void> {
    await deps.ai.forget(row.id);
    db.exec("BEGIN IMMEDIATE");
    try {
      q.deleteCodesByEmail.run(row.email.toLowerCase());
      q.deleteWaitlist.run(row.email, row.id);
      q.deleteUser.run(row.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    // 磁盘上的文件：文件按用户 id 分目录，这个目录里只有这个账号名下的文件
    //（别人往他的共享项目里传的图也放在他的目录里，项目已经随账号删除，这些图随之没用了）；
    // 他传进别人项目的图在别人的目录里，不动。
    const dir = join(config.blobDir, String(Number(row.id)));
    await rm(dir, { recursive: true, force: true }).catch((error) => console.error(`[account] 注销账号 ${row.id} 后删除文件目录失败：${dir}`, error));
  }

  const route = (method: Route["method"], pattern: RegExp, handler: Route["handler"]): Route => ({ method, pattern, handler });

  const routes: Route[] = [
    route("POST", /^\/api\/auth\/register\/code$/, async (ctx) => {
      if (!mailer.enabled) throw new HttpError(400, "当前未开通邮件服务");
      const body = await readJson(ctx.req);
      const email = parseEmail(body.email);
      await deps.verifyTurnstile(body.turnstileToken, ctx.ip);
      if (!limiter.take(`register-code-ip:${ctx.ip}`, 20, HOUR)) tooMany();
      if (q.byEmail.get(email)) throw new HttpError(409, "这个邮箱已经注册过了，请直接登录");
      if (!limiter.allows(`register-code-cd:${email}`, 1, EMAIL_CODE_COOLDOWN_MS)) tooMany("验证码发送太频繁，请 60 秒后再试");
      if (!limiter.allows(`register-code-hour:${email}`, 6, HOUR)) tooMany("验证码发得太频繁，请一小时后再试");
      limiter.record(`register-code-cd:${email}`);
      limiter.record(`register-code-hour:${email}`);
      const code = writeTransaction(db, () => issueCode(email, "register"));
      mailer.send({ to: email, ...registerCodeMail(config.brandName, code, EMAIL_CODE_TTL_MS / MINUTE) });
      sendJson(ctx.res, 200, { ok: true, expiresInSeconds: EMAIL_CODE_TTL_MS / 1000, cooldownSeconds: EMAIL_CODE_COOLDOWN_MS / 1000 });
    }),

    route("POST", /^\/api\/auth\/verify\/send$/, async (ctx) => {
      const user = deps.requireUser(ctx.req);
      if (user.emailVerified) {
        sendJson(ctx.res, 200, { ok: true });
        return;
      }
      if (config.turnstile) {
        const body = await readJson(ctx.req);
        await deps.verifyTurnstile(body.turnstileToken, ctx.ip);
      }
      if (!limiter.take(`verify-send:${user.id}`, 3, HOUR)) tooMany("验证邮件发得太频繁了，请一小时后再试");
      sendVerification(user.id, user.email, ctx.req);
      sendJson(ctx.res, 200, { ok: true });
    }),

    route("POST", /^\/api\/auth\/verify$/, async (ctx) => {
      const body = await readJson(ctx.req);
      if (!limiter.take(`verify-ip:${ctx.ip}`, 60, HOUR)) tooMany();
      if (body.code !== undefined && body.token === undefined) {
        const user = deps.requireUser(ctx.req);
        const consume = checkCode(user.email, "verify", body.code);
        writeTransaction(db, () => {
          if (account(user.id).disabled_at !== null) throw new HttpError(403, "账号已停用，请联系我们");
          consume();
          markEmailVerified(user.id);
          q.dropUnusedTokens.run(user.id, "verify");
          q.clearCodes.run(user.email.toLowerCase(), "verify");
        });
        sendJson(ctx.res, 200, { ok: true, user: toPublic(account(user.id)) });
        return;
      }
      const token = tokenOf(body);
      const userId = writeTransaction(db, () => {
        const used = q.useToken.get(now(), sha256(token), "verify", now()) as unknown as { user_id: number } | undefined;
        if (!used) return invalidLink();
        const id = Number(used.user_id);
        const row = account(id);
        if (row.disabled_at !== null) throw new HttpError(403, "账号已停用，请联系我们");
        q.clearCodes.run(row.email.toLowerCase(), "verify");
        markEmailVerified(id);
        return id;
      });
      // 当前登录的正是这个账号时顺便带回最新的 user，前端不用再请求一次
      let current: PublicUser | null = null;
      try {
        current = deps.requireUser(ctx.req);
      } catch {
        current = null;
      }
      sendJson(ctx.res, 200, current && current.id === userId ? { ok: true, user: toPublic(account(userId)) } : { ok: true });
    }),

    route("POST", /^\/api\/auth\/password\/forgot$/, async (ctx) => {
      const started = performance.now();
      const body = await readJson(ctx.req);
      const email = parseEmail(body.email);
      await deps.verifyTurnstile(body.turnstileToken, ctx.ip);
      if (!limiter.take(`forgot-ip:${ctx.ip}`, 10, HOUR)) tooMany();
      // 同一个邮箱超额时也返回成功：不能让人从响应里看出这个邮箱有没有被请求过
      const allowed = limiter.take(`forgot:${email}`, 3, HOUR);
      const row = q.byEmail.get(email) as unknown as AccountRow | undefined;
      // 不存在的邮箱也走一遍同样的随机数、哈希和库操作，再补足最短耗时
      if (row && allowed && row.disabled_at === null) {
        const base = resolveMailBase(ctx.req);
        if (base) {
          const { token, code } = issueMailCredentials(Number(row.id), email, "reset");
          const link = authLink(base, "reset", token);
          mailer.send({ to: row.email, ...resetPasswordMail(config.brandName, link, RESET_TTL_MS / MINUTE, code, EMAIL_CODE_TTL_MS / MINUTE) });
        } else {
          noBase(row.email);
        }
      } else sha256(randomBytes(32).toString("base64url"));
      const wait = FORGOT_MIN_MS - (performance.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      sendJson(ctx.res, 200, { ok: true });
    }),

    route("POST", /^\/api\/auth\/password\/reset$/, async (ctx) => {
      const body = await readJson(ctx.req);
      const password = parsePassword(body.password);
      if (!limiter.take(`reset-ip:${ctx.ip}`, 20, HOUR)) tooMany();
      const email = body.code !== undefined && body.token === undefined ? parseEmail(body.email) : null;
      const consume = email === null ? null : checkCode(email, "reset", body.code);
      const tokenHash = email === null ? sha256(tokenOf(body)) : null;
      // 先确认令牌有效再做耗时的哈希，避免被拿来白白消耗 CPU；真正的“用掉”在下面，是原子的
      if (tokenHash !== null && !q.peekToken.get(tokenHash, "reset", now())) invalidLink();
      const abort = responseAbortSignal(ctx.res);
      let hash: string;
      try {
        hash = await hashPassword(password, abort.signal);
      } catch (error) {
        if (error instanceof PasswordAbortedError) return;
        throw error;
      } finally {
        abort.cleanup();
      }
      const userId = writeTransaction(db, () => {
        const used = tokenHash === null ? null : q.useToken.get(now(), tokenHash, "reset", now());
        const fresh = (email === null ? used && q.byId.get(Number(used.user_id)) : q.byEmail.get(email)) as AccountRow | undefined;
        if (!fresh) return email === null ? invalidLink() : invalidCode();
        const id = Number(fresh.id);
        // 已停用的账号不能靠重置密码拿到会话；回滚，令牌不消耗
        if (fresh.disabled_at !== null) throw new HttpError(403, "账号已停用，请联系我们");
        consume?.();
        q.clearCodes.run(fresh.email.toLowerCase(), "reset");
        if (Number(q.setPassword.run(hash, id).changes) !== 1) return invalidLink();
        q.deleteSessions.run(id);
        q.dropUnusedTokens.run(id, "reset");
        // 能收到这封信，就证明邮箱是他的
        markEmailVerified(id);
        return id;
      });
      const row = account(userId);
      limiter.clear(`login-fail:${row.email}`);
      limiter.clear(`pw-fail:${userId}`);
      tools.startSession(ctx, userId);
      notifyPasswordChanged(row.email);
      sendJson(ctx.res, 200, { user: toPublic(row) });
    }),

    route("POST", /^\/api\/account\/password$/, async (ctx) => {
      const user = deps.requireUser(ctx.req);
      if (!limiter.take(`pw-ip:${ctx.ip}`, 20, 15 * MINUTE)) tooMany();
      const body = await readJson(ctx.req);
      const newPassword = parsePassword(body.newPassword);
      const row = account(user.id);
      const abort = responseAbortSignal(ctx.res);
      let hash: string;
      try {
        await checkPassword(row, body.currentPassword, abort.signal);
        if (abort.signal.aborted) return;
        hash = await hashPassword(newPassword, abort.signal);
      } catch (error) {
        if (error instanceof PasswordAbortedError) return;
        throw error;
      } finally {
        abort.cleanup();
      }
      const current = tools.currentSessionId(ctx.req);
      const updatedEmail = writeTransaction(db, () => {
        const fresh = q.byId.get(user.id) as unknown as AccountRow | undefined;
        if (!fresh) throw new HttpError(401, "请先登录");
        if (fresh.disabled_at !== null) throw new HttpError(403, "账号已停用，请联系我们");
        // 异步 scrypt 期间密码已被并发改密或重置覆盖：拒绝用旧密码覆盖新密码（BETA-P1-04 / BETA-P1-05）
        if (fresh.password_hash !== row.password_hash) throw new HttpError(400, "当前密码不正确");
        if (Number(q.setPassword.run(hash, user.id).changes) !== 1) throw new HttpError(401, "请先登录");
        // 退出其他设备，保留当前这个
        if (current) q.deleteOtherSessions.run(user.id, current);
        else q.deleteSessions.run(user.id);
        // 尚未使用的重置链接一并作废
        q.dropUnusedTokens.run(user.id, "reset");
        q.clearAllCodes.run(fresh.email.toLowerCase());
        return fresh.email;
      });
      notifyPasswordChanged(updatedEmail);
      sendJson(ctx.res, 200, { ok: true });
    }),

    route("PUT", /^\/api\/account\/profile$/, async (ctx) => {
      const user = deps.requireUser(ctx.req);
      const body = await readJson(ctx.req);
      if (!("displayName" in body)) throw new HttpError(400, "请填写昵称");
      q.setName.run(parseDisplayName(body.displayName), user.id);
      sendJson(ctx.res, 200, { user: toPublic(account(user.id)) });
    }),

    route("GET", /^\/api\/account\/sessions$/, (ctx) => {
      const user = deps.requireUser(ctx.req);
      const current = tools.currentSessionId(ctx.req);
      const rows = q.listSessions.all(user.id, now()) as unknown as Array<{ id: string; public_id: string; created_at: number; user_agent: string | null }>;
      sendJson(ctx.res, 200, {
        sessions: rows.map((row) => ({ id: row.public_id, createdAt: Number(row.created_at), userAgent: row.user_agent || null, current: row.id === current })),
      });
    }),

    route("POST", /^\/api\/account\/sessions\/revoke-others$/, (ctx) => {
      const user = deps.requireUser(ctx.req);
      const current = tools.currentSessionId(ctx.req);
      if (current) q.deleteOtherSessions.run(user.id, current);
      sendJson(ctx.res, 200, { ok: true });
    }),

    route("DELETE", /^\/api\/account\/sessions\/([0-9a-f]{16})$/, (ctx, [publicId]) => {
      const user = deps.requireUser(ctx.req);
      // 条件里带着 user_id：只能退出自己的会话，别人的 id 一律当作不存在
      const removed = q.deleteSessionByPublic.get(user.id, publicId!) as unknown as { id: string } | undefined;
      if (!removed) throw new HttpError(404, "找不到这个登录设备");
      // 退出的是当前会话时，顺便清掉浏览器里的 Cookie
      const headers: Record<string, string> = removed.id === tools.currentSessionId(ctx.req) ? { "Set-Cookie": tools.clearCookie() } : {};
      sendJson(ctx.res, 200, { ok: true }, headers);
    }),

    route("POST", /^\/api\/account\/delete$/, async (ctx) => {
      const user = deps.requireUser(ctx.req);
      if (!limiter.take(`delete-ip:${ctx.ip}`, 20, 15 * MINUTE)) tooMany();
      const body = await readJson(ctx.req);
      const row = account(user.id);
      const abort = responseAbortSignal(ctx.res);
      try {
        await checkPassword(row, body.password, abort.signal);
        if (abort.signal.aborted) return;
      } catch (error) {
        if (error instanceof PasswordAbortedError) return;
        throw error;
      } finally {
        abort.cleanup();
      }
      await removeAccount(row);
      sendJson(ctx.res, 200, { ok: true }, { "Set-Cookie": tools.clearCookie() });
    }),
  ];

  return {
    routes,
    checkRegisterCode: (email, code) => checkCode(email, "register", code),
    sendVerification,
    deleteAccount: removeAccount,
    issueResetToken: (userId) => writeTransaction(db, () => {
      q.clearCodes.run(account(userId).email.toLowerCase(), "reset");
      return issueToken(userId, "reset");
    }),
    verifyEmail: (userId) => writeTransaction(db, () => markEmailVerified(userId)),
  };
}
