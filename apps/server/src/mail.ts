import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { sendSmtp, SmtpError, assertAddress, type SmtpOptions } from "./smtp.ts";

export type Mailbox = { name: string | null; address: string };

export type MailConfig = {
  /** 设置了 SMTP_HOST 才是 smtp；否则把邮件写成 .eml 放进 outboxDir */
  smtp: Omit<SmtpOptions, "timeoutMs"> | null;
  from: Mailbox;
  outboxDir: string;
};

export type MailMessage = { to: string; subject: string; text: string; html: string; links: string[] };

export type Mailer = {
  /** 是否配置了真实发信（SMTP）。为假时邮件只写进 outbox，用户收不到。 */
  enabled: boolean;
  /** 放进队列就返回，不等发送结果 */
  send(message: MailMessage): void;
  /** 等队列里已有的邮件处理完（测试和关闭时用） */
  drain(): Promise<void>;
  close(): Promise<void>;
};

/* ---------- 头部安全 ---------- */

/** 进入邮件头的值不允许出现换行和 NUL，否则可以借此夹带额外的头部或收件人。 */
export function headerSafe(value: string, label: string): string {
  if (/[\r\n\u0000]/.test(value)) throw new SmtpError(`${label}含有换行或控制字符，已拒绝`, true);
  return value;
}

const isAscii = (value: string): boolean => /^[\u0020-\u007e]*$/.test(value);

/** RFC 2047 编码字：=?UTF-8?B?...?=，每个编码字不超过 75 个字符，按字符边界切分。 */
export function encodeWords(value: string): string {
  headerSafe(value, "邮件头");
  if (isAscii(value)) return value;
  const words: string[] = [];
  let chunk = "";
  const flush = () => {
    if (chunk) words.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
    chunk = "";
  };
  for (const char of value) {
    // 编码字总长 = 12 + base64 长度 ≤ 75，所以原文最多 45 字节
    if (Buffer.byteLength(chunk + char) > 45) flush();
    chunk += char;
  }
  flush();
  return words.join("\r\n ");
}

/** 把 "名字 <地址>" 或 "地址" 解析成 Mailbox，不合法就抛错。 */
export function parseMailbox(value: string): Mailbox {
  headerSafe(value, "发件人");
  const match = /^\s*(?:(.*?)\s*)?<([^<>]+)>\s*$/.exec(value);
  const address = (match ? match[2]! : value).trim();
  const name = match ? match[1]!.replace(/^"(.*)"$/, "$1").trim() : "";
  assertAddress(address);
  return { name: name || null, address };
}

function formatMailbox(box: Mailbox): string {
  if (!box.name) return box.address;
  const name = isAscii(box.name) ? `"${box.name.replace(/(["\\])/g, "\\$1")}"` : encodeWords(box.name);
  return `${name} <${box.address}>`;
}

/* ---------- 报文拼装 ---------- */

/** quoted-printable：正文保持可读，也不会出现超长行。 */
export function quotedPrintable(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n|\r/g, "\n").split("\n")) {
    const bytes = Buffer.from(line, "utf8");
    let current = "";
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]!;
      const last = i === bytes.length - 1;
      const hex = `=${byte.toString(16).toUpperCase().padStart(2, "0")}`;
      let token: string;
      if (byte === 0x20 || byte === 0x09) token = last ? hex : String.fromCharCode(byte);
      else if (byte >= 33 && byte <= 126 && byte !== 0x3d) token = String.fromCharCode(byte);
      else token = hex;
      // 每行最多 76 个字符，软换行的“=”也算在内
      if (current.length + token.length > 75) {
        out.push(`${current}=`);
        current = "";
      }
      current += token;
    }
    out.push(current);
  }
  return out.join("\r\n");
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** RFC 5322 日期，统一用 UTC：Thu, 01 Jan 2026 08:00:00 +0000 */
export function rfc5322Date(time: number): string {
  const d = new Date(time);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${WEEKDAYS[d.getUTCDay()]}, ${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

export function buildMime(message: MailMessage, from: Mailbox, time: number): string {
  const to = assertAddress(headerSafe(message.to, "收件人"));
  const domain = from.address.split("@")[1] ?? "localhost";
  const boundary = `=_ac_${randomBytes(12).toString("hex")}`;
  const headers = [
    `From: ${formatMailbox(from)}`,
    `To: ${to}`,
    `Subject: ${encodeWords(message.subject)}`,
    `Date: ${rfc5322Date(time)}`,
    `Message-ID: <${randomBytes(16).toString("hex")}@${domain}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "Auto-Submitted: auto-generated",
  ];
  const part = (type: string, body: string) => [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, "Content-Transfer-Encoding: quoted-printable", "", quotedPrintable(body), ""].join("\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${part("text/plain", message.text)}\r\n${part("text/html", message.html)}\r\n--${boundary}--\r\n`;
}

/* ---------- 发送队列 ---------- */

export type MailerOptions = {
  now?: () => number;
  log?: (line: string) => void;
  /** 每次失败后等多久再试（毫秒）；长度就是最多重试几次。默认共发 3 次（失败后等 5 秒、30 秒） */
  retryDelaysMs?: number[];
};

/** 内存队列：一次发一封，失败按退避重试，最终失败只记日志。重启后队列清空，用户可以重新点“重发”。 */
export function createMailer(config: MailConfig, options: MailerOptions = {}): Mailer {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.log(line));
  const delays = options.retryDelaysMs ?? [5_000, 30_000];
  const queue: Array<{ message: MailMessage; attempt: number }> = [];
  const timers = new Set<NodeJS.Timeout>();
  let running: Promise<void> | null = null;
  let closed = false;

  async function deliver(message: MailMessage): Promise<void> {
    const raw = buildMime(message, config.from, now());
    if (config.smtp) {
      await sendSmtp(config.smtp, { from: config.from.address, to: message.to }, raw);
      return;
    }
    await mkdir(config.outboxDir, { recursive: true, mode: 0o700 });
    const stamp = new Date(now()).toISOString().replace(/[-:T]/g, "").slice(0, 14);
    // 文件名不含收件人和主题，避免任何路径问题
    await writeFile(join(config.outboxDir, `${stamp}-${randomBytes(4).toString("hex")}.eml`), raw, { encoding: "utf8", mode: 0o600, flag: "wx" });
    log("[mail] 未配置 SMTP，邮件已写入本机 outbox");
  }

  async function run(): Promise<void> {
    while (queue.length > 0 && !closed) {
      const item = queue.shift()!;
      try {
        await deliver(item.message);
      } catch (error) {
        // SMTP replies may contain addresses or credentials. Log only the failure category.
        const reason = error instanceof SmtpError ? "SMTP" : "投递异常";
        const permanent = error instanceof SmtpError && error.permanent;
        const delay = delays[item.attempt];
        if (permanent || delay === undefined) {
          log(`[mail] 邮件最终发送失败：${reason}`);
        } else {
          log(`[mail] 邮件发送失败，${Math.round(delay / 1000)} 秒后重试：${reason}`);
          const timer = setTimeout(() => {
            timers.delete(timer);
            if (closed) return;
            queue.push({ message: item.message, attempt: item.attempt + 1 });
            kick();
          }, delay);
          timer.unref();
          timers.add(timer);
        }
      }
    }
  }

  function kick(): void {
    if (running) return;
    running = run().finally(() => {
      running = null;
      if (queue.length > 0 && !closed) kick();
    });
  }

  return {
    enabled: config.smtp !== null,
    send(message) {
      if (closed) return;
      queue.push({ message, attempt: 0 });
      kick();
    },
    async drain() {
      // 重试在等定时器时队列是空的，这里也一并等掉
      while (running || timers.size > 0) {
        if (running) await running;
        else await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    async close() {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      queue.length = 0;
      await running;
    },
  };
}

/* ---------- 链接 ---------- */

export type LinkKind = "verify" | "reset";

/**
 * 邮件里的链接只在这里生成：`<站点>/account/verify#<令牌>`、`<站点>/account/reset#<令牌>`。
 * 令牌必须放在 # 片段里：片段不会发给服务器，也就不会进访问日志和反向代理日志；放进路径或查询串就会泄露。
 */
export function authLink(baseUrl: string, kind: LinkKind, token: string): string {
  return `${baseUrl}/account/${kind}#${token}`;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/;

/**
 * 邮件里链接的站点地址：优先用 PUBLIC_URL。没配时才从请求推断，而且只信任本机地址和 ALLOWED_ORIGINS 里的来源：
 * Host / Origin 是请求方自己填的，不加限制的话，别人可以用自己的域名触发“找回密码”，把带令牌的链接发进受害者的邮箱。
 * 推断不出来返回 null，调用方不发信。
 */
export function resolveBaseUrl(publicUrl: string | null, allowedOrigins: string[], secureCookies: boolean, req: IncomingMessage): string | null {
  if (publicUrl) return publicUrl;
  const candidates: string[] = [];
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin) candidates.push(origin);
  const host = req.headers.host;
  if (typeof host === "string" && host) candidates.push(`${secureCookies ? "https" : "http"}://${host}`);
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      if (allowedOrigins.includes(url.origin) || LOCAL_HOST.test(url.hostname)) return url.origin;
    } catch {
      // 换下一个
    }
  }
  return null;
}
