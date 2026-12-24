import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { HttpError } from "./http.ts";

// scrypt 参数取 OWASP 给的等价组合之一：N=2^16, r=8, p=2（约 64 MiB 内存）。
const N = 65536;
const R = 8;
const P = 2;
const KEY_LENGTH = 64;
const MAX_MEMORY = 256 * 1024 * 1024;

// 同时最多算 4 个口令哈希，等待队列上限 64，避免恶意洪泛把内存和全站鉴权拖垮。
export const MAX_CONCURRENT_SCRYPT = 4;
export const MAX_WAITING_SCRYPT = 64;
let maxWaiting = MAX_WAITING_SCRYPT;
let active = 0;
type Waiter = { resolve: () => void; reject: (error: Error) => void; signal?: AbortSignal; onAbort?: () => void };
const waiting: Waiter[] = [];

export class PasswordAbortedError extends Error {
  constructor() {
    super("请求已取消");
  }
}

/** 仅用于测试调小等待队列上限，生产保持默认 64。 */
export function setMaxWaitingScryptForTest(limit: number): void {
  maxWaiting = limit;
}

export function scryptQueueStats(): { active: number; waiting: number; maxWaiting: number } {
  return { active, waiting: waiting.length, maxWaiting };
}

async function acquire(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new PasswordAbortedError();
  if (active < MAX_CONCURRENT_SCRYPT) {
    active++;
    return;
  }
  if (waiting.length >= maxWaiting) {
    throw new HttpError(503, "当前验证请求较多，请稍后再试");
  }
  await new Promise<void>((resolve, reject) => {
    const waiter: Waiter = { resolve, reject, ...(signal ? { signal } : {}) };
    if (signal) {
      const onAbort = (): void => {
        const idx = waiting.indexOf(waiter);
        if (idx >= 0) waiting.splice(idx, 1);
        reject(new PasswordAbortedError());
      };
      waiter.onAbort = onAbort;
      signal.addEventListener("abort", onAbort, { once: true });
    }
    waiting.push(waiter);
  });
}

function release(): void {
  while (waiting.length > 0) {
    const next = waiting.shift()!;
    if (next.signal && next.onAbort) {
      next.signal.removeEventListener("abort", next.onAbort);
    }
    if (next.signal?.aborted) continue;
    next.resolve();
    return;
  }
  active--;
}

function derive(password: string, salt: Buffer, n: number, r: number, p: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, length, { N: n, r, p, maxmem: MAX_MEMORY }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string, signal?: AbortSignal): Promise<string> {
  await acquire(signal);
  try {
    if (signal?.aborted) throw new PasswordAbortedError();
    const salt = randomBytes(16);
    const key = await derive(password, salt, N, R, P, KEY_LENGTH);
    return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
  } finally {
    release();
  }
}

export async function verifyPassword(stored: string, password: string, signal?: AbortSignal): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  await acquire(signal);
  try {
    if (signal?.aborted) throw new PasswordAbortedError();
    const actual = await derive(password, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p), expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } finally {
    release();
  }
}

let dummy: Promise<string> | undefined;

/** 邮箱不存在时也跑一遍同样的哈希，让“没有这个账号”和“口令错误”耗时一样。失败时清掉缓存避免永久卡死 503。 */
export function dummyHash(): Promise<string> {
  if (!dummy) {
    dummy = hashPassword("not-a-real-password").catch((error) => {
      dummy = undefined;
      throw error;
    });
  }
  return dummy;
}

export function sessionIdOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newSessionToken(): { token: string; id: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, id: sessionIdOf(token) };
}

/** 会话的公开标识：给“已登录设备”列表用，和令牌、会话 id 都没有关系，知道它也没法冒充会话。 */
export function newPublicSessionId(): string {
  return randomBytes(8).toString("hex");
}
