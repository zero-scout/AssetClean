import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { clientIp } from "./http.ts";

/** 日志里只留可见字符，避免请求路径里的换行等伪造日志行 */
export function clean(text: string, max = 200): string {
  const safe = Array.from(text, (ch) => { const c = ch.codePointAt(0)!; return c <= 32 || (c >= 127 && c <= 159) || c === 0x2028 || c === 0x2029 ? "%" + c.toString(16).toUpperCase().padStart(2, "0") : ch; }).join("");
  return safe.length > max ? `${safe.slice(0, max)}...` : safe;
}

/**
 * 路径里带秘密的部分不进日志：
 * - 邀请码：`/workbench/shared/<邀请码>` 记成 `/workbench/shared/:code`；
 * - 兜底：有人手工拼了旧格式 `/account/verify/<令牌>`、`/account/reset/<令牌>`，记成 `/account/verify/:token`。
 *   正式的邮件链接把令牌放在 # 片段里，根本不会发到服务器。
 */
export function redactPath(path: string): string {
  return path
    .replace(/^(\/api\/(?:agent-bridge\/(?:browser|agent)|mcp\/canvas)\/)[^/]+/i, "$1:token")
    .replace(/^(\/workbench\/shared\/)[^/]+/, "$1:code")
    .replace(/^(\/account\/(?:verify|reset)\/).+/, "$1:token");
}

export type AccessEntry = { time: Date; method: string; path: string; status: number; ms: number; ip: string; aborted: boolean };

/** 一行一个请求：时间 方法 路径 状态码 耗时 客户端地址。路径不含查询串，不记录 Cookie 和请求体。 */
export function formatAccess(entry: AccessEntry): string {
  const tail = entry.aborted ? " aborted" : "";
  return `${entry.time.toISOString()} ${clean(entry.method, 16)} ${clean(redactPath(entry.path))} ${entry.status} ${Math.round(entry.ms)}ms ${clean(entry.ip, 64)}${tail}`;
}

export type AccessLog = {
  /** 正在处理的请求数 */
  inflight(): number;
};

/** 给 server 挂访问日志监听（不改 app）。/api/health 不记。 */
export function attachAccessLog(server: Server, options: { trustProxy: boolean; trustProxyHops?: number; write?: (line: string) => void; skip?: (path: string) => boolean }): AccessLog {
  const write = options.write ?? ((line: string) => console.log(line));
  const skip = options.skip ?? ((path: string) => path === "/api/health");
  let inflight = 0;
  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    const started = process.hrtime.bigint();
    inflight++;
    let done = false;
    const finish = (aborted: boolean) => {
      if (done) return;
      done = true;
      inflight--;
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (skip(path)) return;
      write(formatAccess({ time: new Date(), method: req.method ?? "-", path, status: res.statusCode, ms: Number(process.hrtime.bigint() - started) / 1e6, ip: clientIp(req, options.trustProxy, options.trustProxyHops), aborted }));
    };
    res.on("finish", () => finish(false));
    res.on("close", () => finish(!res.writableFinished));
  });
  return { inflight: () => inflight };
}

export const stamp = (): string => new Date().toISOString();
