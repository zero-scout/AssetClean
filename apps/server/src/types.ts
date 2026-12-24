import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";
import type { RateLimiter } from "./http.ts";
import type { Compute } from "./compute.ts";
import type { Billing } from "./billing.ts";
import type { Mailer } from "./mail.ts";
import type { PlanId } from "./plans.ts";
import type { TurnstileVerifier } from "./turnstile.ts";

export type PublicUser = { id: number; email: string; displayName: string | null; emailVerified: boolean; /** 生效套餐（订阅过期后是 free） */ plan: PlanId; /** 在 ADMIN_EMAILS 里（发信开启时还要邮箱已验证）；只有为真时前端才显示后台入口 */ admin: boolean };

export type Ctx = { req: IncomingMessage; res: ServerResponse; ip: string };
export type Handler = (ctx: Ctx, params: string[]) => Promise<void> | void;
/** 带路径参数的路由：pattern 的捕获组按顺序传给 handler。 */
export type Route = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  pattern: RegExp;
  handler: Handler;
  /** 外部服务器调用的接口（支付回调）：不带 Cookie，靠签名认证，不做同源（Origin）检查 */
  external?: boolean;
};

export type Deps = {
  config: Config;
  db: DatabaseSync;
  limiter: RateLimiter;
  now: () => number;
  mailer: Mailer;
  /** 套餐与权益：所有空间、版本数、项目数上限都从 billing.effective() 取 */
  billing: Billing;
  ai: Compute;
  /** 可选 Cloudflare Turnstile 人机验证器（未配置密钥时为空操作） */
  verifyTurnstile: TurnstileVerifier;
  /** 没登录就抛 401 */
  requireUser(req: IncomingMessage): PublicUser;
  /**
   * 只有服务器配置了真实发信（features.mail）时才生效：邮箱没验证就抛 403 { code: "email_unverified" }。
   * 没配 SMTP 时用户收不到验证信，所以完全不限制。
   */
  requireVerified(user: PublicUser): void;
  /** 这个邮箱是不是管理员：在 ADMIN_EMAILS 里；发信开启时还要求邮箱已验证（防止别人抢注管理员邮箱） */
  isAdmin(email: string, emailVerified: boolean): boolean;
  /**
   * 后台接口的统一入口：没配置 ADMIN_EMAILS 时一律 404；未登录 401；已登录但不是管理员 404“接口不存在”（不暴露后台存在）。
   */
  requireAdmin(req: IncomingMessage): PublicUser;
};
