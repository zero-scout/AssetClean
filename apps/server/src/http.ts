import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
  status: number;
  /** 一并放进响应 JSON 的字段，比如 { code: "conflict", revision: 3 } */
  extra: Record<string, unknown> | undefined;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/**
 * 逐块读请求体。提前退出循环时不销毁请求，这样才能把 413 之类的错误正常回给客户端
 * （默认的 for await 一退出就会把连接掐掉，客户端只看到连接重置）。
 */
export function bodyChunks(req: IncomingMessage): AsyncIterable<Buffer> {
  return req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>;
}

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...BASE_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/** 只收 application/json：浏览器里的跨站表单、<img> 之类发不出这种请求，等于顺手挡掉一类 CSRF。 */
export async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "请求格式不正确");
  if (Number(req.headers["content-length"] ?? 0) > limit) throw new HttpError(413, "提交的内容太长");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of bodyChunks(req)) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "提交的内容太长");
    chunks.push(chunk);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "请求内容不是有效的 JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "请求内容格式不正确");
  return parsed as Record<string, unknown>;
}

/**
 * 读原始请求体（不要求是 JSON，也不解析）。给支付商的回调用：它们发的是表单或 JSON，
 * 验签要按原始字节算，所以交给适配器的必须是没动过的 Buffer。上限默认 64 KB。
 */
export async function readRaw(req: IncomingMessage, limit = 64 * 1024): Promise<Buffer> {
  if (Number(req.headers["content-length"] ?? 0) > limit) throw new HttpError(413, "提交的内容太长");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of bodyChunks(req)) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "提交的内容太长");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at < 1) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function clientIp(req: IncomingMessage, trustProxy: boolean, trustProxyHops = 1): string {
  if (trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const raw = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
    if (raw) {
      const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
      if (parts.length > 0) {
        const hops = Number.isInteger(trustProxyHops) && trustProxyHops > 0 ? trustProxyHops : 1;
        const picked = parts[Math.max(0, parts.length - hops)];
        if (picked) return picked;
      }
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

/**
 * 监听客户端在响应结束前提前断连（注意：不能直接听 req.close，Node 在请求体读完后就会触发 req.close）。
 * 返回 AbortSignal 与清理函数，调用方应在 finally 里执行 cleanup 防止长连接累积监听器。
 */
export function responseAbortSignal(res: ServerResponse): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort();
  };
  res.once("close", onClose);
  return {
    signal: controller.signal,
    cleanup: () => res.off("close", onClose),
  };
}

/** 内存里的滑动窗口限流。重启后清零；多进程部署时每个进程各算各的。 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private now: () => number;
  private timer: NodeJS.Timeout;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.timer = setInterval(() => this.prune(), 10 * 60 * 1000);
    this.timer.unref();
  }

  private recent(key: string, windowMs: number): number[] {
    const t = this.now();
    return (this.hits.get(key) ?? []).filter((time) => t - time < windowMs);
  }

  /** 还没超额度？不记录。 */
  allows(key: string, limit: number, windowMs: number): boolean {
    return this.recent(key, windowMs).length < limit;
  }

  record(key: string): void {
    const list = this.hits.get(key) ?? [];
    list.push(this.now());
    this.hits.set(key, list);
  }

  /** 没超额度就记一次并返回 true，超了返回 false。 */
  take(key: string, limit: number, windowMs: number): boolean {
    if (!this.allows(key, limit, windowMs)) return false;
    this.record(key);
    return true;
  }

  /** 原子预占一次额度并返回该次记录的时间戳；超限时返回 null（供异步密码校验等并发防爆破使用）。 */
  takeStamp(key: string, limit: number, windowMs: number): number | null {
    const kept = this.recent(key, windowMs);
    if (kept.length >= limit) {
      if (kept.length > 0) this.hits.set(key, kept);
      else this.hits.delete(key);
      return null;
    }
    const stamp = this.now();
    kept.push(stamp);
    this.hits.set(key, kept);
    return stamp;
  }

  /** 撤销单次预占（如因队列繁忙 503 或断连未完成校验，不应计入密码错误次数）。 */
  releaseStamp(key: string, stamp: number): void {
    const list = this.hits.get(key);
    if (!list) return;
    const idx = list.lastIndexOf(stamp);
    if (idx < 0) return;
    list.splice(idx, 1);
    if (list.length === 0) this.hits.delete(key);
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  private prune(): void {
    const t = this.now();
    for (const [key, list] of this.hits) {
      const kept = list.filter((time) => t - time < 60 * 60 * 1000);
      if (kept.length) this.hits.set(key, kept);
      else this.hits.delete(key);
    }
  }

  close(): void {
    clearInterval(this.timer);
  }
}
