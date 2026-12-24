import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseMailbox, type MailConfig } from "./mail.ts";
import type { SmtpSecure } from "./smtp.ts";
import { loadTurnstileConfig, type TurnstileConfig } from "./turnstile.ts";

export type Config = {
  host: string;
  port: number;
  /** SQLite 文件路径；":memory:" 用于测试 */
  dbFile: string;
  /** 前端构建产物目录；null 表示只提供接口 */
  staticDir: string | null;
  /** 除“和请求的 Host 相同”之外，额外允许发起写请求的 Origin */
  allowedOrigins: string[];
  /** 给会话 Cookie 加 Secure（部署在 HTTPS 后面时必须打开） */
  secureCookies: boolean;
  /** 给 HTML 响应加 Content-Security-Policy（CSP=0 关闭） */
  csp: boolean;
  /** 在反向代理后面时，从 X-Forwarded-For 取可信跳点客户端地址 */
  trustProxy: boolean;
  /** 可信反向代理层数（默认 1，即取 X-Forwarded-For 最右端跳点；前置 CDN+Caddy 时可配 2） */
  trustProxyHops?: number;
  /** 云端项目的文件（图片等）存放目录 */
  blobDir: string;
  /** 单个文件大小上限 */
  maxBlobBytes: number;
  /** 每个账号的云端空间上限 */
  userQuotaBytes: number;
  mail: MailConfig;
  /** 邮件里链接的站点地址（不带结尾斜杠），例如 https://example.com；没配时从请求推断（只限本机和 ALLOWED_ORIGINS） */
  publicUrl: string | null;
  /** 邮件里显示的产品名 */
  brandName: string;
  /** 管理员邮箱（小写）。没配置时运营后台整体不可用 */
  adminEmails?: string[];
  turnstile?: TurnstileConfig;
  betaMode: true;
};

const MB = 1024 * 1024;

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const flag = (value: string | undefined): boolean => value === "1" || value?.toLowerCase() === "true";

function loadMailConfig(env: NodeJS.ProcessEnv, dataDir: string, brandName: string): MailConfig {
  const outboxDir = resolve(dataDir, "outbox");
  const host = (env.SMTP_HOST ?? "").trim();
  const mailFrom = (env.MAIL_FROM ?? "").trim();
  const parseFrom = (value: string) => {
    try {
      return parseMailbox(value);
    } catch (error) {
      throw new Error(`MAIL_FROM 不是有效的发件人（应为 "${brandName} <no-reply@example.com>" 这种写法）：${(error as Error).message}`);
    }
  };
  if (!host) return { smtp: null, from: parseFrom(mailFrom || `${brandName} <no-reply@localhost>`), outboxDir };
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f]/.test(host)) throw new Error(`SMTP_HOST 不是有效的主机名：${env.SMTP_HOST}`);
  const portText = (env.SMTP_PORT ?? "").trim();
  const secureText = (env.SMTP_SECURE ?? "").trim().toLowerCase();
  if (secureText !== "" && !["tls", "starttls", "none"].includes(secureText)) throw new Error(`SMTP_SECURE 只能是 tls、starttls 或 none：${env.SMTP_SECURE}`);
  const port = portText === "" ? (secureText === "tls" ? 465 : secureText === "none" ? 25 : 587) : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`SMTP_PORT 不是有效的端口号：${env.SMTP_PORT}`);
  const secure = (secureText || (port === 465 ? "tls" : "starttls")) as SmtpSecure;
  const user = env.SMTP_USER ? env.SMTP_USER : null;
  const pass = env.SMTP_PASS ? env.SMTP_PASS : null;
  if ((user === null) !== (pass === null)) throw new Error("SMTP_USER 和 SMTP_PASS 要同时设置，或者都不设置");
  // 发件人没写时，尝试用登录账号（很多服务的账号就是发信地址）；都不行就要求显式设置
  const from = mailFrom ? parseFrom(mailFrom) : user && user.includes("@") ? parseFrom(`${brandName} <${user}>`) : null;
  if (!from) throw new Error('设置了 SMTP_HOST 就要同时设置 MAIL_FROM，例如 MAIL_FROM="AssetClean AI <no-reply@example.com>"');
  return { smtp: { host, port, secure, user, pass }, from, outboxDir };
}

/** 环境变量见 apps/server/README.md。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT 不是有效的端口号：${env.PORT}`);
  const dist = resolve(serverRoot, "../studio/dist");
  const staticDir = env.STATIC_DIR !== undefined
    ? (env.STATIC_DIR === "" ? null : resolve(env.STATIC_DIR))
    : existsSync(resolve(dist, "index.html")) ? dist : null;
  const dataDir = resolve(env.DATA_DIR ?? resolve(serverRoot, "community-data"));
  const megabytes = (name: string, fallback: number): number => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} 要是大于 0 的数字（单位 MB）：${env[name]}`);
    return Math.floor(value * MB);
  };
  const brandName = (env.BRAND_NAME ?? "AssetClean AI").trim();
  // eslint-disable-next-line no-control-regex
  if (brandName.length < 1 || brandName.length > 40 || /[\u0000-\u001f\u007f]/.test(brandName)) throw new Error("BRAND_NAME 要在 1 到 40 个字符之间，且不能含换行");
  let publicUrl: string | null = null;
  if (env.PUBLIC_URL?.trim()) {
    let url: URL;
    try {
      url = new URL(env.PUBLIC_URL.trim());
    } catch {
      throw new Error(`PUBLIC_URL 不是有效的网址：${env.PUBLIC_URL}`);
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.search || url.hash || url.username) throw new Error(`PUBLIC_URL 要写成 https://example.com 这样的站点地址：${env.PUBLIC_URL}`);
    publicUrl = url.origin + url.pathname.replace(/\/+$/, "");
  }
  const host = env.HOST ?? "127.0.0.1";
  const trustProxyRaw = (env.TRUST_PROXY ?? "").trim().toLowerCase();
  let trustProxy = false;
  let trustProxyHops = 1;
  if (trustProxyRaw === "true") {
    trustProxy = true;
  } else if (/^\d+$/.test(trustProxyRaw)) {
    const hops = Number(trustProxyRaw);
    if (hops > 0) {
      if (hops > 10) throw new Error(`TRUST_PROXY 跳数不能超过 10：${env.TRUST_PROXY}`);
      trustProxy = true;
      trustProxyHops = hops;
    }
  }
  return {
    host,
    port,
    dbFile: env.DB_FILE ?? resolve(dataDir, "community.db"),
    blobDir: resolve(env.BLOB_DIR ?? resolve(dataDir, "blobs")),
    maxBlobBytes: megabytes("MAX_BLOB_MB", 50),
    userQuotaBytes: megabytes("USER_QUOTA_MB", 1024),
    staticDir,
    allowedOrigins: (env.ALLOWED_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean),
    secureCookies: flag(env.COOKIE_SECURE),
    trustProxy,
    trustProxyHops,
    mail: loadMailConfig(env, dataDir, brandName),
    publicUrl,
    brandName,
    adminEmails: [],
    csp: true,
    betaMode: true,
    ...(loadTurnstileConfig(env) ? { turnstile: loadTurnstileConfig(env)! } : {}),
  };
}
