import { connect as netConnect, type Socket } from "node:net";
import { hostname } from "node:os";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

export type SmtpSecure = "tls" | "starttls" | "none";

export type SmtpOptions = {
  host: string;
  port: number;
  /** tls：连上就是 TLS（465）；starttls：先明文再升级（587）；none：全程明文，只给本机中继和测试用 */
  secure: SmtpSecure;
  user: string | null;
  pass: string | null;
  /** 每一步等多久（毫秒） */
  timeoutMs?: number;
};

export type SmtpEnvelope = { from: string; to: string };

/** permanent 为真表示对方明确拒绝（5xx 或配置有问题），重试没有意义。 */
export class SmtpError extends Error {
  permanent: boolean;
  constructor(message: string, permanent: boolean) {
    super(message);
    this.permanent = permanent;
  }
}

type Reply = { code: number; lines: string[] };

const MAX_REPLY_BYTES = 64 * 1024;

/** 逐行读 SMTP 应答（支持“250-”开头的多行应答），并带超时。 */
class Channel {
  private socket!: Socket | TLSSocket;
  private buffer = "";
  private lines: string[] = [];
  private waiter: { resolve(reply: Reply): void; reject(error: Error): void } | null = null;
  private failure: Error | null = null;
  private timeoutMs: number;

  constructor(socket: Socket | TLSSocket, timeoutMs: number) {
    this.timeoutMs = timeoutMs;
    this.attach(socket);
  }

  attach(socket: Socket | TLSSocket): void {
    this.socket = socket;
    this.buffer = "";
    socket.setEncoding("utf8");
    socket.setTimeout(this.timeoutMs);
    socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > MAX_REPLY_BYTES) {
        this.fail(new SmtpError("邮件服务器的应答过长", false));
        return;
      }
      let at: number;
      while ((at = this.buffer.indexOf("\n")) >= 0) {
        this.lines.push(this.buffer.slice(0, at).replace(/\r$/, ""));
        this.buffer = this.buffer.slice(at + 1);
      }
      this.settle();
    });
    socket.on("timeout", () => this.fail(new SmtpError("连接邮件服务器超时", false)));
    socket.on("error", (error) => this.fail(new SmtpError(`邮件服务器连接出错：${error.message}`, false)));
    socket.on("close", () => this.fail(new SmtpError("邮件服务器提前断开了连接", false)));
  }

  /** 从当前 socket 摘下监听（升级 TLS 前用），丢掉已缓冲的内容。 */
  detach(): Socket | TLSSocket {
    const socket = this.socket;
    socket.removeAllListeners("data");
    socket.removeAllListeners("timeout");
    socket.removeAllListeners("close");
    socket.setTimeout(0);
    // 升级期间如果出错，错误会在新连接上报；这里只吞掉旧监听的重复触发
    socket.removeAllListeners("error");
    socket.on("error", () => undefined);
    this.lines = [];
    return socket;
  }

  private fail(error: Error): void {
    this.failure ??= error;
    if (this.waiter) {
      const { reject } = this.waiter;
      this.waiter = null;
      reject(this.failure);
    }
  }

  private settle(): void {
    if (!this.waiter) return;
    const last = this.lines.at(-1);
    // 最后一行形如“250 …”或“250”才算应答结束；“250-…”后面还有
    if (last === undefined || !/^\d{3}( |$)/.test(last)) return;
    const lines = this.lines;
    this.lines = [];
    const { resolve } = this.waiter;
    this.waiter = null;
    resolve({ code: Number(last.slice(0, 3)), lines: lines.map((line) => line.slice(4)) });
  }

  read(): Promise<Reply> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
      this.settle();
    });
  }

  write(data: string): void {
    if (this.failure) throw this.failure;
    this.socket.write(data, "utf8");
  }

  destroy(): void {
    this.socket.destroy();
  }
}

/** 点填充：以“.”开头的行前面再补一个“.”，否则正文里单独一个“.”会被当成结束符。 */
export function dotStuff(raw: string): string {
  const lines = raw.replace(/\r\n|\r|\n/g, "\r\n").split("\r\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => (line.startsWith(".") ? `.${line}` : line)).join("\r\n") + "\r\n";
}

// 只收可打印 ASCII，且不含空白、尖括号、引号、反斜杠、逗号、分号；恰好一个 @
const ADDRESS_RE = /^[\u0021-\u007e]+$/;
const ADDRESS_FORBIDDEN = /[<>"\\,;()[\]:]/;

/** 信封地址只允许一个干净的 ASCII 邮箱：不含空白、尖括号、引号和任何控制字符。 */
export function assertAddress(address: string): string {
  const at = address.indexOf("@");
  const valid = ADDRESS_RE.test(address) && !ADDRESS_FORBIDDEN.test(address) && at > 0 && at === address.lastIndexOf("@") && at < address.length - 1;
  if (!valid || address.length > 254) throw new SmtpError(`邮箱地址不合法：${address.replace(/[\r\n]/g, " ").slice(0, 60)}`, true);
  return address;
}

function expect(reply: Reply, ok: number[], step: string): Reply {
  if (ok.includes(reply.code)) return reply;
  throw new SmtpError(`${step}被拒绝：${reply.code} ${reply.lines.join(" ").slice(0, 200)}`, reply.code >= 500);
}

/** 发一封已经拼好的邮件（raw 是含头部的完整 RFC 5322 报文）。一次连接只发一封。 */
export async function sendSmtp(options: SmtpOptions, envelope: SmtpEnvelope, raw: string): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const from = assertAddress(envelope.from);
  const to = assertAddress(envelope.to);
  const secure = options.secure;
  const socket: Socket | TLSSocket = secure === "tls"
    ? tlsConnect({ host: options.host, port: options.port, servername: options.host })
    : netConnect({ host: options.host, port: options.port });
  const channel = new Channel(socket, timeoutMs);
  try {
    expect(await channel.read(), [220], "连接");
    const name = (hostname().replace(/[^A-Za-z0-9.-]/g, "") || "localhost");
    const ehlo = async (): Promise<Reply> => {
      channel.write(`EHLO ${name}\r\n`);
      const reply = await channel.read();
      if (reply.code === 250) return reply;
      // 老服务器不认 EHLO
      channel.write(`HELO ${name}\r\n`);
      return expect(await channel.read(), [250], "HELO");
    };
    let hello = await ehlo();

    if (secure === "starttls") {
      if (!hello.lines.some((line) => /^STARTTLS$/i.test(line.trim()))) throw new SmtpError("邮件服务器不支持 STARTTLS（不会降级为明文发送）", true);
      channel.write("STARTTLS\r\n");
      expect(await channel.read(), [220], "STARTTLS");
      const plain = channel.detach() as Socket;
      const upgraded = tlsConnect({ socket: plain, servername: options.host });
      await new Promise<void>((resolve, reject) => {
        upgraded.setTimeout(timeoutMs, () => reject(new SmtpError("TLS 握手超时", false)));
        upgraded.once("secureConnect", resolve);
        upgraded.once("error", (error) => reject(new SmtpError(`TLS 握手失败：${error.message}`, false)));
      });
      channel.attach(upgraded);
      hello = await ehlo();
    }

    if (options.user !== null && options.pass !== null) {
      const advertised = hello.lines.flatMap((line) => (/^AUTH[ =]/i.test(line) ? line.slice(5).toUpperCase().split(/\s+/) : []));
      if (advertised.includes("PLAIN")) {
        const token = Buffer.from(`\u0000${options.user}\u0000${options.pass}`).toString("base64");
        channel.write(`AUTH PLAIN ${token}\r\n`);
        expect(await channel.read(), [235], "登录");
      } else if (advertised.includes("LOGIN")) {
        channel.write("AUTH LOGIN\r\n");
        expect(await channel.read(), [334], "登录");
        channel.write(`${Buffer.from(options.user).toString("base64")}\r\n`);
        expect(await channel.read(), [334], "登录");
        channel.write(`${Buffer.from(options.pass).toString("base64")}\r\n`);
        expect(await channel.read(), [235], "登录");
      } else {
        throw new SmtpError("邮件服务器没有提供 PLAIN 或 LOGIN 登录方式", true);
      }
    }

    channel.write(`MAIL FROM:<${from}>\r\n`);
    expect(await channel.read(), [250], "发件人");
    channel.write(`RCPT TO:<${to}>\r\n`);
    expect(await channel.read(), [250, 251], "收件人");
    channel.write("DATA\r\n");
    expect(await channel.read(), [354], "DATA");
    channel.write(`${dotStuff(raw)}.\r\n`);
    expect(await channel.read(), [250], "投递");
    channel.write("QUIT\r\n");
    // 有的服务器不回 221 就断开，不算失败
    await channel.read().catch(() => undefined);
  } finally {
    channel.destroy();
  }
}
