import { createBilling, billingRoutes } from "./billing.ts";
import { computeRoutes, type ComputePlugin, createCompute } from "./compute.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";
import { accountRoutes } from "./account.ts";
import { createAgentBridge } from "./agent-bridge.ts";
import { apiKeyRoutes } from "./api-keys.ts";
import { openDatabase, writeTransaction } from "./db.ts";
import { HttpError, RateLimiter, clientIp, parseCookies, readJson, responseAbortSignal, sendJson } from "./http.ts";
import { createMailer, type Mailer } from "./mail.ts";
import { createProjects } from "./projects.ts";
import { PasswordAbortedError, dummyHash, hashPassword, newPublicSessionId, newSessionToken, sessionIdOf, verifyPassword } from "./security.ts";
import { sharingRoutes } from "./sharing.ts";
import { serveStatic } from "./static.ts";
import { createTurnstileVerifier, type TurnstileVerifier } from "./turnstile.ts";
import type { Ctx, Deps, Handler, PublicUser, Route } from "./types.ts";
import { parseContact, parseDisplayName, parseEmail, parsePassword, parseWaitlistTopic } from "./validate.ts";
import { vfxRoutes } from "./vfx-routes.ts";

export type { PublicUser } from "./types.ts";

export const SESSION_COOKIE = "ac_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export type App = {
  server: Server;
  db: DatabaseSync;
  /** 立即清理超宽限期的孤儿 Blob（测试用） */
  collectOrphans(): Promise<number>;
  listen(): Promise<AddressInfo>;
  close(): Promise<void>;
};

type UserRow = { id: number; email: string; password_hash: string; display_name: string | null; email_verified_at: number | null; disabled_at: number | null };

export type AppOptions = {
  compute?: ComputePlugin;
  /** Optional local integration-test observer. Only the declared route pattern and response status leave this module. */
  observeRoute?: (method: string, pattern: string, status?: number) => void;
  now?: () => number;
  /** 注入发信器（测试里用来断言“发了什么信”）；不传就按 config.mail 创建 */
  mailer?: Mailer;
  /** 注入 Turnstile 人机验证函数（测试里替换真实网络请求）；不传则按 config.turnstile 创建 */
  verifyTurnstile?: TurnstileVerifier;
};

export function createApp(config: Config, options: AppOptions = {}): App {
  const now = options.now ?? Date.now;
  const mailer = options.mailer ?? createMailer(config.mail, { now });
  const db = openDatabase(config.dbFile);
  const limiter = new RateLimiter(now);
  const billing = createBilling(config);
  const ai = createCompute(options.compute);
  const verifyTurnstile = options.verifyTurnstile ?? createTurnstileVerifier(config.turnstile);

  const q = {
    userByEmail: db.prepare("SELECT id, email, password_hash, display_name, email_verified_at, disabled_at FROM users WHERE email = ?"),
    userById: db.prepare("SELECT id, email, password_hash, display_name, email_verified_at, disabled_at FROM users WHERE id = ?"),
    insertUser: db.prepare("INSERT INTO users (email, password_hash, display_name, created_at, last_login_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?)"),
    touchLogin: db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?"),
    insertSession: db.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent, public_id) VALUES (?, ?, ?, ?, ?, ?)"),
    sessionUser: db.prepare("SELECT u.id, u.email, u.display_name, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ? AND u.disabled_at IS NULL"),
    deleteSession: db.prepare("DELETE FROM sessions WHERE id = ?"),
    deleteExpired: db.prepare("DELETE FROM sessions WHERE expires_at <= ?"),
    insertContact: db.prepare("INSERT INTO contact_messages (user_id, topic, name, contact, message, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
    insertWaitlist: db.prepare("INSERT OR IGNORE INTO waitlist (email, topic, user_id, created_at) VALUES (?, ?, ?, ?)"),

  };

  const adminEmails = new Set((config.adminEmails ?? []).map((item) => item.toLowerCase()));
  const isAdmin = (email: string, emailVerified: boolean): boolean => adminEmails.has(email.toLowerCase()) && (!mailer.enabled || emailVerified);

  const toPublic = (row: { id: number; email: string; display_name: string | null; email_verified_at: number | null }): PublicUser => ({ id: Number(row.id), email: row.email, displayName: row.display_name, emailVerified: row.email_verified_at !== null, plan: billing.effective(Number(row.id)).plan, admin: isAdmin(row.email, row.email_verified_at !== null) });

  function currentUser(req: IncomingMessage): PublicUser | null {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token || token.length > 128) return null;
    const row = q.sessionUser.get(sessionIdOf(token), now()) as unknown as { id: number; email: string; display_name: string | null; email_verified_at: number | null } | undefined;
    return row ? toPublic(row) : null;
  }

  // 身份发现接口始终返回当前状态。业务请求另核对发起操作的账号，避免旧页面误操作新会话。
  function actionUser(req: IncomingMessage): PublicUser | null {
    const user = currentUser(req);
    const expected = req.headers["x-expected-account"];
    if (user && expected !== undefined && expected !== String(user.id)) {
      throw new HttpError(403, "登录账号已变化，请切回原账号后重试", { code: "account_changed" });
    }
    return user;
  }

  const cookie = (value: string, maxAgeSeconds: number): string =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${config.secureCookies ? "; Secure" : ""}`;

  function startSession(ctx: Ctx, userId: number): void {
    q.deleteExpired.run(now());
    const { token, id } = newSessionToken();
    const agent = String(ctx.req.headers["user-agent"] ?? "").slice(0, 200);
    q.insertSession.run(id, userId, now(), now() + SESSION_MS, agent, newPublicSessionId());
    ctx.res.setHeader("Set-Cookie", cookie(token, SESSION_MS / 1000));
  }

  const tooMany = (): never => {
    throw new HttpError(429, "操作太频繁，请稍后再试");
  };

  const deps: Deps = {
    config,
    db,
    limiter,
    now,
    mailer,
    billing,
    ai,
    verifyTurnstile,
    requireUser(req) {
      const user = actionUser(req);
      if (!user) throw new HttpError(401, "请先登录");
      return user;
    },
    requireVerified(user) {
      if (mailer.enabled && !user.emailVerified) throw new HttpError(403, "请先验证邮箱", { code: "email_unverified" });
    },
    isAdmin,
    requireAdmin(req) {
      // 没配置管理员时后台整体不存在，连“请先登录”都不提示
      if (adminEmails.size === 0) throw new HttpError(404, "接口不存在");
      const user = deps.requireUser(req);
      if (!user.admin) throw new HttpError(404, "接口不存在");
      return user;
    },
  };

  const account = accountRoutes(deps, {
    startSession,
    clearCookie: () => cookie("", 0),
    currentSessionId(req) {
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      return token && token.length <= 128 ? sessionIdOf(token) : null;
    },
  });

  // 路径固定的接口
  const routes: Record<string, Partial<Record<string, Handler>>> = {
    "/api/beta/status": { GET: ({res}: Ctx) => sendJson(res,200,{closed:false,channel:"community"}) },
    "/api/health": {
      GET: ({ res }) => sendJson(res, 200, { ok: true }),
    },

    // 未登录也返回 200，前端启动时静默查一次，不会在控制台留红色报错
    "/api/auth/me": {
      GET: ({ req, res }) =>
        sendJson(res, 200, {
          user: currentUser(req),
          features: {
            mail: mailer.enabled,
            ...(config.turnstile ? { turnstileSiteKey: config.turnstile.siteKey } : {}),
            ...(config.betaMode ? { betaMode: true } : {}),
          },
        }),
    },

    "/api/auth/register": {
      POST: async (ctx) => {
        const body = await readJson(ctx.req);
        const email = parseEmail(body.email);
        const password = parsePassword(body.password);
        const displayName = parseDisplayName(body.displayName);
        const withCode = body.code !== undefined && body.code !== "";
        if (mailer.enabled && !withCode) throw new HttpError(400,"请先验证注册邮箱");
        if (withCode && !mailer.enabled) throw new HttpError(400, "当前未开通邮件服务");
        await verifyTurnstile(body.turnstileToken, ctx.ip);
        if (withCode) {
          if (!limiter.take(`register-code-verify:${ctx.ip}`, 30, HOUR)) tooMany();
        } else if (!limiter.take(`register:${ctx.ip}`, 10, HOUR)) tooMany();
        const consume = withCode ? account.checkRegisterCode(email, body.code) : null;
        if (q.userByEmail.get(email)) throw new HttpError(409, "这个邮箱已经注册过了，请直接登录");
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
          // 哈希计算期间可能已经有另一个请求注册了同一邮箱。
          if (q.userByEmail.get(email)) throw new HttpError(409, "这个邮箱已经注册过了，请直接登录");
          consume?.();
          const time = now();
          const userId = Number(q.insertUser.run(email, hash, displayName, time, time, withCode ? time : null).lastInsertRowid);
          return userId;
        });
        startSession(ctx, userId);
        // 验证邮件放进队列就返回，发不出去也不影响注册
        if (!withCode) account.sendVerification(userId, email, ctx.req);
        sendJson(ctx.res, 201, { user: { id: userId, email, displayName, emailVerified: withCode, plan: "free", admin: isAdmin(email, withCode) } satisfies PublicUser });
      },
    },

    "/api/auth/login": {
      POST: async (ctx) => {
        const body = await readJson(ctx.req);
        const email = parseEmail(body.email);
        const password = typeof body.password === "string" ? body.password.slice(0, 129) : "";
        if (!limiter.take(`login-ip:${ctx.ip}`, 30, 15 * MINUTE)) tooMany();
        const failKey = `login-fail:${email}`;
        // 同步预占尝试配额再做异步 scrypt，防止并发批次绕过 5 次 / 15 分钟锁定
        const stamp = limiter.takeStamp(failKey, 5, 15 * MINUTE);
        if (stamp === null) throw new HttpError(429, "尝试次数太多，请 15 分钟后再试");
        const row = q.userByEmail.get(email) as unknown as UserRow | undefined;
        const abort = responseAbortSignal(ctx.res);
        let ok: boolean;
        try {
          // 邮箱不存在也算一遍哈希，避免从耗时判断账号是否存在
          ok = await verifyPassword(row?.password_hash ?? (await dummyHash()), password, abort.signal);
        } catch (error) {
          limiter.releaseStamp(failKey, stamp);
          if (error instanceof PasswordAbortedError) return;
          throw error;
        } finally {
          abort.cleanup();
        }
        if (!row || !ok || password.length === 0 || password.length > 128) {
          throw new HttpError(401, "邮箱或密码不正确");
        }
        // 在单一写事务内重读用户行并原子校验密码哈希、停用与存在状态后再落会话，消除 scrypt 期间 TOCTOU（BETA-P1-04 / BETA-P1-05 / BETA-P2-06）
        const { fresh, token } = writeTransaction(db, () => {
          const current = q.userById.get(row.id) as unknown as UserRow | undefined;
          if (!current || current.password_hash !== row.password_hash) {
            throw new HttpError(401, "邮箱或密码不正确");
          }
          // 只在密码仍有效时才提示停用，不泄露账号是否存在
          if (current.disabled_at !== null) {
            throw new HttpError(403, "账号已停用，请联系我们");
          }
          const time = now();
          q.touchLogin.run(time, current.id);
          q.deleteExpired.run(time);
          const { token: newToken, id: sessionId } = newSessionToken();
          const agent = String(ctx.req.headers["user-agent"] ?? "").slice(0, 200);
          q.insertSession.run(sessionId, current.id, time, time + SESSION_MS, agent, newPublicSessionId());
          return { fresh: current, token: newToken };
        });
        limiter.clear(failKey);
        ctx.res.setHeader("Set-Cookie", cookie(token, SESSION_MS / 1000));
        sendJson(ctx.res, 200, { user: toPublic(fresh) });
      },
    },

    "/api/auth/logout": {
      POST: (ctx) => {
        if (ctx.req.headers["x-expected-account"] !== undefined) actionUser(ctx.req);
        const token = parseCookies(ctx.req.headers.cookie)[SESSION_COOKIE];
        if (token && token.length <= 128) q.deleteSession.run(sessionIdOf(token));
        sendJson(ctx.res, 200, { ok: true }, { "Set-Cookie": cookie("", 0) });
      },
    },

    "/api/contact": {
      POST: async (ctx) => {
        const user = actionUser(ctx.req);
        const rawBody = await readJson(ctx.req);
        const input = parseContact(rawBody);
        const contact = input.contact ?? user?.email ?? null;
        if (!contact) throw new HttpError(400, "请留下邮箱或微信号，方便我们回复");
        await verifyTurnstile(rawBody.turnstileToken, ctx.ip);
        if (!limiter.take(`contact:${ctx.ip}`, 5, HOUR)) tooMany();
        q.insertContact.run(user?.id ?? null, input.topic, input.name, contact, input.message, now());
        sendJson(ctx.res, 201, { ok: true });
      },
    },

    "/api/waitlist": {
      POST: async (ctx) => {
        const user = actionUser(ctx.req);
        const body = await readJson(ctx.req);
        const topic = parseWaitlistTopic(body.topic);
        const email = body.email === undefined || body.email === "" ? (user?.email ?? parseEmail(body.email)) : parseEmail(body.email);
        if (!limiter.take(`waitlist:${ctx.ip}`, 10, HOUR)) tooMany();
        // 重复登记不报错也不提示，免得被用来探测某个邮箱在不在名单里
        q.insertWaitlist.run(email, topic, user?.id ?? null, now());
        sendJson(ctx.res, 200, { ok: true });
      },
    },
  };

  const projects = createProjects(deps);
  const agentBridge = createAgentBridge({ now, limiter });
  const dynamicRoutes: Route[] = [
    ...projects.routes, ...agentBridge.routes, ...sharingRoutes(deps), ...billingRoutes(deps),
    ...computeRoutes(deps), ...vfxRoutes(deps), ...apiKeyRoutes(deps), ...account.routes,
  ];

  const observe = options.observeRoute;
  if (observe) {
    for (const [path, handlers] of Object.entries(routes)) {
      for (const method of Object.keys(handlers)) observe(method, path);
    }
    for (const route of dynamicRoutes) observe(route.method, route.pattern.source);
  }

  /** 写请求必须同源：带了 Origin 就要和 Host 一致（开启 secureCookies 时要求 https:），或在白名单里。 */
  function checkOrigin(req: IncomingMessage): void {
    const origin = req.headers.origin;
    if (!origin) return;
    if (config.allowedOrigins.includes(origin)) return;
    let parsed: URL | null = null;
    try {
      parsed = new URL(origin);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.host !== req.headers.host) throw new HttpError(403, "请求来源不被允许");
    if (config.secureCookies && parsed.protocol !== "https:") throw new HttpError(403, "请求来源不被允许");
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string, ip: string): Promise<void> {
    const method = req.method ?? "GET";
    let handler: Handler | undefined;
    let params: string[] = [];
    let external = false;
    let pattern: string | undefined;

    const fixed = routes[path];
    if (fixed) {
      handler = fixed[method] ?? (method === "HEAD" ? fixed.GET : undefined);
      if (handler && observe && fixed[method]) pattern = path;
    }
    if (!handler) {
      for (const candidate of dynamicRoutes) {
        if (candidate.method !== method) continue;
        const match = candidate.pattern.exec(path);
        if (!match) continue;
        handler = candidate.handler;
        if (observe) pattern = candidate.pattern.source;
        params = match.slice(1);
        external = candidate.external === true;
        break;
      }
    }

    if (!handler) {
      const allowed = new Set<string>();
      if (fixed) {
        for (const name of Object.keys(fixed)) allowed.add(name);
      }
      for (const candidate of dynamicRoutes) {
        if (candidate.pattern.test(path)) allowed.add(candidate.method);
      }
      if (allowed.size === 0) {
        // 后台下不存在的路径同样先过管理员检查，免得从 401 / 404 的差别看出后台在不在
        if (path.startsWith("/api/admin/")) deps.requireAdmin(req);
        throw new HttpError(404, "接口不存在");
      }
      // 后台路径换了请求方式也先过管理员检查：不是管理员的人看到的只能是 401 / 404，分辨不出这条路径存在
      if (path.startsWith("/api/admin/")) deps.requireAdmin(req);
      res.setHeader("Allow", [...allowed].join(", "));
      throw new HttpError(405, "不支持这种请求方式");
    }
    if (observe && pattern) {
      const route = pattern;
      res.once("finish", () => observe(method, route, res.statusCode));
    }
    // 支付回调是支付商的服务器发来的，不带 Cookie，靠签名认证；不做同源检查
    if (method !== "GET" && method !== "HEAD" && !external) checkOrigin(req);
    await handler({ req, res, ip }, params);
  }

  const server = createServer(async (req, res) => {
    try {
      if (config.secureCookies) res.setHeader("Strict-Transport-Security", "max-age=15552000");
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (path === "/api" || path.startsWith("/api/")) {
        await handleApi(req, res, path, clientIp(req, config.trustProxy, config.trustProxyHops));
      } else if (config.staticDir) {
        await serveStatic(config.staticDir, req, res, path, {
          privateMode: true, csp: config.csp, hsts: config.secureCookies, publicUrl: config.publicUrl,
          allowedOrigins: config.allowedOrigins, secureCookies: config.secureCookies,
          boot: { version: 1, channel: "community", release: "beta", mailEnabled: mailer.enabled, turnstileEnabled: !!config.turnstile },
        });
      } else {
        throw new HttpError(404, "没有找到页面（后端没有配置前端文件目录）");
      }
    } catch (error) {
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        const headers: Record<string, string> = {};
        const allow = res.getHeader("Allow");
        if (allow) headers.Allow = String(allow);
        if (error.status === 413) {
          const size = Number(req.headers["content-length"]);
          // 配额可在请求体到齐前判定。直接关连接会把客户端尚在写入的上传重置，吞掉 413。
          if (error.extra?.code === "quota" && size > 0 && size <= config.maxBlobBytes) req.resume();
          else headers.Connection = "close";
        }
        sendJson(res, error.status, { error: error.message, ...error.extra }, headers);
      } else {
        console.error(error);
        sendJson(res, 500, { error: "服务器出错了，请稍后再试" });
      }
    }
  });
  // Keep-Alive 超时略大于上游代理常见复用窗口，headersTimeout 略大于 keepAliveTimeout，避免连接半关闭瞬间偶发 502
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  // 要留够时间给大文件上传（每个文件最大 50 MB，慢网络下可能要几分钟）
  server.requestTimeout = 10 * MINUTE;

  return {
    server,
    db,
    collectOrphans: projects.collectOrphans,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => resolve(server.address() as AddressInfo));
      }),
    close: () =>
      new Promise((resolve) => {
        agentBridge.close();
        limiter.close();
        server.close(() => {
          void Promise.all([mailer.close(), ai.close(), projects.close()]).then(() => {
            db.close();
            resolve();
          });
        });
        server.closeAllConnections();
      }),
  };
}
