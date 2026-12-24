import type { ComputePlugin } from "../src/compute.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type App } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import type { MailMessage, Mailer } from "../src/mail.ts";
import type { TurnstileVerifier } from "../src/turnstile.ts";

/** 假的发信器：不真发，只把“发了什么信”记下来。enabled 对应 features.mail。 */
export type FakeMailer = Mailer & { sent: MailMessage[]; enabled: boolean };

export function fakeMailer(enabled = false): FakeMailer {
  const sent: MailMessage[] = [];
  return { enabled, sent, send: (message) => void sent.push(message), drain: async () => undefined, close: async () => undefined };
}

/** 从邮件里取出链接末尾的令牌 */
export const tokenIn = (message: MailMessage): string => message.links[0]!.split("#").pop()!;

export type Started = {
  mail: FakeMailer;
  app: App;
  base: string;
  address: AddressInfo;
  blobDir: string;
  config: Config;
  /** 发 JSON 请求；cookie 传入上一次拿到的会话 */
  call(method: string, path: string, body?: unknown, options?: { cookie?: string; headers?: Record<string, string> }): Promise<{ status: number; body: any; cookie: string | undefined; headers: Headers }>;
  close(): Promise<void>;
};

export async function start(overrides: Partial<Config> = {}, now?: () => number, options: { mail?: boolean | FakeMailer; compute?: ComputePlugin; verifyTurnstile?: TurnstileVerifier } = {}): Promise<Started> {
  const mail = typeof options.mail === "object" ? options.mail : fakeMailer(options.mail === true);
  const blobDir = mkdtempSync(join(tmpdir(), "assetclean-blobs-"));
  const config: Config = { betaMode: true, host: "127.0.0.1", port: 0, dbFile: ":memory:", staticDir: null, allowedOrigins: [], secureCookies: false, trustProxy: false, csp: true, blobDir, maxBlobBytes: 1024 * 1024, userQuotaBytes: 4 * 1024 * 1024, mail: { smtp: null, from: { name: "AssetClean AI", address: "no-reply@localhost" }, outboxDir: join(blobDir, "outbox") }, publicUrl: null, brandName: "AssetClean AI", ...overrides };
  const app = createApp(config, { now, mailer: mail, compute: options.compute, verifyTurnstile: options.verifyTurnstile });
  const address = await app.listen();
  const base = `http://127.0.0.1:${address.port}`;
  return {
    mail,
    app,
    base,
    address,
    blobDir,
    config,
    async call(method, path, body, options = {}) {
      const response = await fetch(base + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(options.cookie ? { Cookie: options.cookie } : {}),
          ...options.headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      const setCookie = response.headers.getSetCookie()[0];
      return { status: response.status, body: text ? JSON.parse(text) : null, cookie: setCookie?.split(";")[0], headers: response.headers };
    },
    async close() {
      await app.close();
      rmSync(config.blobDir, { recursive: true, force: true });
    },
  };
}

export const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export async function signUp(s: Started, email: string): Promise<string> {
  const response = await s.call("POST", "/api/auth/register", { email, password: "correct horse battery" });
  assert.equal(response.status, 201);
  return response.cookie!;
}

export async function upload(s: Started, cookie: string | undefined, data: Buffer, hash = sha(data), type = "application/octet-stream", project?: string) {
  const response = await fetch(`${s.base}/api/blobs/${hash}${project ? `?project=${project}` : ""}`, { method: "PUT", headers: { "Content-Type": type, ...(cookie ? { Cookie: cookie } : {}) }, body: data });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

export async function uploadFile(s: Started, cookie: string, text: string, project?: string) {
  const data = Buffer.from(text);
  const result = await upload(s, cookie, data, sha(data), "application/octet-stream", project);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return { hash: sha(data), size: data.length };
}

export function projectBody(files: Array<{ hash: string; size: number }>, overrides: Record<string, unknown> = {}) {
  return {
    name: "签到弹窗",
    meta: { width: 1280, height: 720, nodeCount: 5, source: "psd" },
    doc: { project: { name: "签到弹窗", n: 1 }, files },
    files,
    thumbnail: files[0]?.hash ?? null,
    ...overrides,
  };
}

export async function download(s: Started, cookie: string | undefined, projectId: string, hash: string) {
  const response = await fetch(`${s.base}/api/projects/${projectId}/files/${hash}`, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: response.status, text: await response.text(), headers: response.headers };
}
