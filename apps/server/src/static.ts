import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { brotliCompress, constants as zlib, gzip } from "node:zlib";
import { BYOK_ORIGINS } from "../../../packages/uiir/src/byok-origins.ts";
import { resolveBaseUrl } from "./mail.ts";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export type StaticOptions = {
  /** 预览只读取 preview 内的静态产物，路由表与主站共用。 */
  preview?: boolean;
  privateMode?: boolean;
  /** 给 HTML 响应加 Content-Security-Policy */
  csp?: boolean;
  /** 给 HTML 响应加 Strict-Transport-Security（部署在 HTTPS 后面时） */
  hsts?: boolean;
  /** 站点的公开地址（不带结尾斜杠）。canonical、og:url、og:image、sitemap.xml 里的绝对地址都用它 */
  publicUrl?: string | null;
  /** 没配 publicUrl 时，推断站点地址只信任本机地址和这里列出的来源（同 mail.ts 的 resolveBaseUrl） */
  allowedOrigins?: string[];
  /** 部署在 HTTPS 后面；推断站点地址时决定用 https 还是 http */
  secureCookies?: boolean;
  /** 支付网关的来源（payments 适配器声明的 formActionOrigins），追加进 CSP 的 form-action；没有就不加 */
  formActionOrigins?: string[];
  /** 只允许公开的站点配置，禁止包含登录信息和任何凭据。 */
  boot?: { version: 1; channel?: "public-beta" | "community"; release: "beta" | "public"; mailEnabled: boolean; turnstileEnabled: boolean };
  /** 日志输出，默认 console.log */
  log?: (line: string) => void;
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt; charset=utf-8",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".zip": "application/zip",
};

/** 值得压缩的文本类型；woff2、png、jpg、webp、gif、mp4、webm 等本身已经压过，再压只浪费 CPU。 */
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".xml", ".txt", ".svg"]);
/** 小于这个大小的文件压缩收益很小，头部开销反而更大。 */
const MIN_COMPRESS_BYTES = 1024;
/** 压缩结果缓存的总字节上限，超了从最旧的开始淘汰。 */
const CACHE_LIMIT_BYTES = 64 * 1024 * 1024;

type Encoding = "br" | "gzip";
/** body 为 null 表示压缩后没有变小，应当原样发送。 */
type Compressed = { body: Buffer | null };

const cache = new Map<string, Compressed>();
const inflight = new Map<string, Promise<Compressed>>();
let cacheBytes = 0;

function remember(key: string, value: Compressed): void {
  const size = value.body?.length ?? 0;
  if (size > CACHE_LIMIT_BYTES) return;
  cache.set(key, value);
  cacheBytes += size;
  // Map 按插入顺序遍历：命中时会重新插入，所以最前面的就是最久没用的
  for (const [oldKey, old] of cache) {
    if (cacheBytes <= CACHE_LIMIT_BYTES || oldKey === key) break;
    cache.delete(oldKey);
    cacheBytes -= old.body?.length ?? 0;
  }
}

/**
 * 压缩级别的取舍：
 * - /assets/ 下是带哈希的不可变文件，整个部署周期内只压一次，所以压得狠一点：brotli 10、gzip 9。
 *   实测主脚本（约 740 kB）brotli 10 约 1 秒，比 9 档再小 5%；11 档要 2.5 秒左右，换来的 1.5% 不值得让首个访问者多等。
 *   压缩走 libuv 线程池，不会堵住事件循环。
 * - 其余文件（index.html 等）可能随时被替换，用便宜的 brotli 5、gzip 6，几十毫秒内完成。
 */
function compress(body: Buffer, encoding: Encoding, immutable: boolean): Promise<Buffer> {
  if (encoding === "gzip") return gzipAsync(body, { level: immutable ? 9 : 6 });
  return brotliAsync(body, {
    params: {
      [zlib.BROTLI_PARAM_QUALITY]: immutable ? 10 : 5,
      [zlib.BROTLI_PARAM_LGWIN]: 22,
      [zlib.BROTLI_PARAM_SIZE_HINT]: body.length,
    },
  });
}

/**
 * 取压缩结果；同一个键并发请求时只压一次。
 * 文件的键里带 mtime 和大小，文件一变就自然换成新的；按路径生成的页面变体，键里带 index.html 和 route-meta.json 的 mtime、大小和变体名。
 */
async function compressed(key: string, load: () => Promise<Buffer>, encoding: Encoding, immutable: boolean): Promise<Compressed> {
  key = `${key}|${encoding}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  let pending = inflight.get(key);
  if (!pending) {
    pending = (async () => {
      const original = await load();
      const packed = await compress(original, encoding, immutable);
      const value: Compressed = { body: packed.length < original.length ? packed : null };
      remember(key, value);
      return value;
    })().finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

/** 按 Accept-Encoding 选 br 或 gzip：q 值高的优先，一样高时 br 优先；q=0 表示明确拒绝。 */
function negotiate(header: string | undefined): Encoding | null {
  if (!header) return null;
  const weights = new Map<string, number>();
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    let q = 1;
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param);
      if (match) q = Number(match[1]);
    }
    weights.set(name.trim(), Number.isFinite(q) ? q : 0);
  }
  const weight = (name: string): number => weights.get(name) ?? weights.get("*") ?? 0;
  const br = weight("br");
  const gz = weight("gzip");
  if (br <= 0 && gz <= 0) return null;
  return br >= gz ? "br" : "gzip";
}

const SECURITY_POLICY: ReadonlyArray<readonly [string, string]> = [
  ["default-src", "'self'"],
  ["script-src", "'self'"],
  ["script-src-attr", "'none'"],
  ["style-src", "'self'"],
  // 图集预览用 canvas.toDataURL，所以要 data:；缩略图、预览、抠图结果用 blob:
  ["img-src", "'self' data: blob:"],
  ["media-src", "'self' blob:"],
  // 构建时把几个小字体内联成了 data:
  ["font-src", "'self' data:"],
  // 同源请求与用户在浏览器端直连 Figma REST / 切图 CDN 或自定义兼容大模型接口（BYOK）
  ["connect-src", "'self' https://api.figma.com https://figma-alpha-api.s3.us-west-2.amazonaws.com https://s3-alpha-sig.figma.com " + BYOK_ORIGINS.join(" ")],
  // 允许同源构建产物中的 PSD 解析 Web Worker（仍禁止主页面内的 blob:/data: 或跨站 Worker）
  ["worker-src", "'self'"],
  ["frame-src", "'self'"],
  ["object-src", "'none'"],
  ["base-uri", "'self'"],
  ["form-action", "'self'"],
  ["frame-ancestors", "'none'"],
];

const MAIN_POLICY = SECURITY_POLICY.map(([name, sources]) => `${name} ${sources}`).join("; ");

function sandboxContentSecurityPolicy(nonce: string): string {
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src 'nonce-${nonce}' blob: data:`,
    "script-src-attr 'none'",
    "worker-src blob: data:",
    "connect-src 'none'",
    "img-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}


/* ---------- route-meta.json：前端构建时生成，描述每个官网页面的标题和描述 ---------- */

type RouteInfo = { path: string; title: string; description: string };
type RouteMeta = {
  mtimeMs: number;
  size: number;
  siteName: string | null;
  defaultDescription: string;
  image: string | null;
  routes: RouteInfo[];
  byPath: Map<string, RouteInfo>;
  appPrefixes: string[];
};

const metaCache = new Map<string, { mtimeMs: number; size: number; meta: RouteMeta | null }>();
const warned = new Set<string>();

function warnOnce(key: string, line: string, log: (line: string) => void): void {
  if (warned.has(key)) return;
  warned.add(key);
  log(line);
}

/** 去掉末尾斜杠；根路径仍是 "/" */
function normPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function parseMeta(source: string, mtimeMs: number, size: number): RouteMeta {
  const data = JSON.parse(source) as unknown;
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("顶层不是对象");
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.routes)) throw new Error("缺少 routes 数组");
  const defaultDescription = text(record.defaultDescription) ?? "";
  const routes: RouteInfo[] = [];
  const byPath = new Map<string, RouteInfo>();
  for (const item of record.routes) {
    const entry = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const path = text(entry.path);
    if (path === null || !path.startsWith("/")) continue;
    const info: RouteInfo = { path: normPath(path), title: text(entry.title) ?? "", description: text(entry.description) ?? defaultDescription };
    if (byPath.has(info.path)) continue;
    routes.push(info);
    byPath.set(info.path, info);
  }
  const appPrefixes = (Array.isArray(record.appPrefixes) ? record.appPrefixes : [])
    .filter((item): item is string => typeof item === "string" && item.startsWith("/"))
    .map(normPath)
    .filter((item) => item !== "/");
  return { mtimeMs, size, siteName: text(record.siteName), defaultDescription, image: text(record.image), routes, byPath, appPrefixes };
}

/** 读取并缓存 route-meta.json，按 mtime 和大小失效；文件不存在或解析失败返回 null（只在日志里提示一次）。 */
async function loadMeta(base: string, log: (line: string) => void): Promise<RouteMeta | null> {
  const file = join(base, "route-meta.json");
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    metaCache.delete(file);
    warnOnce(`${file}|missing`, `[static] 没有找到 ${file}：不按页面注入标题和描述，没有路径的页面仍回到 index.html（200），也没有 sitemap.xml 和 robots.txt。前端构建会生成这个文件`, log);
    return null;
  }
  const hit = metaCache.get(file);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.meta;
  let meta: RouteMeta | null = null;
  try {
    meta = parseMeta(await readFile(file, "utf8"), info.mtimeMs, info.size);
  } catch (error) {
    warnOnce(`${file}|bad|${info.mtimeMs}|${info.size}`, `[static] ${file} 无法使用（${error instanceof Error ? error.message : String(error)}），退回旧行为：没有路径的页面回到 index.html（200）`, log);
  }
  metaCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, meta });
  return meta;
}

/* ---------- 改写 index.html 的 <head> ---------- */

const escapeAttr = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 脚本、样式和注释先用占位符换下来，改写标签时碰不到它们。 */
const MASKED = /<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->/gi;
const TITLE_TAG = /<title\b[^>]*>[\s\S]*?<\/title\s*>/gi;
const META_TAG = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const LINK_TAG = /<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

type Plan = {
  title?: string;
  description?: string;
  /** 字符串：写进 canonical 和 og:url；null：把这两个标签删掉；不给：不动 */
  url?: string | null;
  /** 绝对地址，写进 og:image；不给不动 */
  image?: string;
  /** 只在页面里已有 og:site_name 时替换，不新增 */
  siteName?: string | null;
  noindex?: boolean;
};

function rewriteHead(source: string, plan: Plan, boot: StaticOptions["boot"]): string {
  const saved: string[] = [];
  let html = source.replace(MASKED, (piece) => `${saved.push(piece) - 1}`);
  const adds: string[] = [];
  /** 替换第一个满足条件的标签；render 为 null 表示删除；没找到且允许新增时放进 adds */
  const upsert = (re: RegExp, test: (tag: string) => boolean, render: string | null, add = true): void => {
    let seen = false;
    html = html.replace(re, (tag) => {
      if (seen || !test(tag)) return tag;
      seen = true;
      return render ?? "";
    });
    if (!seen && render !== null && add) adds.push(render);
  };
  const named = (key: string) => (tag: string) => [attribute(tag, "name"), attribute(tag, "property")].some((value) => value?.toLowerCase() === key);
  const meta = (attr: "name" | "property", key: string, value: string, add = true) => upsert(META_TAG, named(key), `<meta ${attr}="${key}" content="${escapeAttr(value)}">`, add);
  const canonical = (tag: string) => (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/).includes("canonical");

  if (boot && /<html\b/i.test(html)) {
    html = html.replace(/<html\b([^>]*)>/i, (_, attrs: string) => `<html${attrs} data-release="${boot.release}">`);
    meta("name", "ac-boot-version", String(boot.version));
    meta("name", "ac-release", boot.release);
    if (boot.channel) meta("name", "ac-channel", boot.channel);
    meta("name", "ac-mail-enabled", boot.mailEnabled ? "1" : "0");
    meta("name", "ac-turnstile-enabled", boot.turnstileEnabled ? "1" : "0");
  }
  if (plan.title !== undefined) {
    upsert(TITLE_TAG, () => true, `<title>${escapeText(plan.title)}</title>`);
    meta("property", "og:title", plan.title);
  }
  if (plan.description !== undefined) {
    meta("name", "description", plan.description);
    meta("property", "og:description", plan.description);
  }
  if (typeof plan.url === "string") {
    upsert(LINK_TAG, canonical, `<link rel="canonical" href="${escapeAttr(plan.url)}">`);
    meta("property", "og:url", plan.url);
  } else if (plan.url === null) {
    upsert(LINK_TAG, canonical, null);
    upsert(META_TAG, named("og:url"), null);
  }
  if (plan.image !== undefined) meta("property", "og:image", plan.image);
  if (plan.siteName) meta("property", "og:site_name", plan.siteName, false);
  if (plan.noindex) meta("name", "robots", "noindex");

  if (adds.length > 0) {
    const block = adds.map((tag) => `  ${tag}\n`).join("");
    if (/<\/head\s*>/i.test(html)) html = html.replace(/<\/head\s*>/i, (close) => block + close);
    else html = html.replace(/^(\s*<!doctype[^>]*>)?/i, (doctype) => `${doctype}\n${block}`);
  }
  return html.replace(/(\d+)/g, (_, index: string) => saved[Number(index)]!);
}

/* ---------- sitemap.xml 和 robots.txt ---------- */

const escapeXml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const absolute = (base: string, path: string): string => `${base}${path}`;

function sitemapXml(meta: RouteMeta, base: string): string {
  const lastmod = new Date(meta.mtimeMs).toISOString().slice(0, 10);
  const urls = meta.routes.map((route) => `  <url>\n    <loc>${escapeXml(absolute(base, route.path))}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

function robotsTxt(meta: RouteMeta, base: string | null): string {
  const lines = ["User-agent: *", "Allow: /", "Disallow: /api/"];
  // 前缀本身（精确）和它下面的所有路径；不用单独的 "/workbench"，免得误伤 /workbench-guide 这样的官网页面
  for (const prefix of meta.appPrefixes) lines.push(`Disallow: ${prefix}$`, `Disallow: ${prefix}/`);
  if (base) lines.push("", `Sitemap: ${base}/sitemap.xml`);
  return `${lines.join("\n")}\n`;
}

/* ---------- 响应 ---------- */

/** 按路径改写出来的页面（以及 sitemap / robots）缓存在这里；键里带源文件的 mtime 和大小，源文件一换就自然失效。 */
type CachedPage = { buffer: Buffer; etag: string };
const pages = new Map<string, CachedPage>();
const PAGES_LIMIT = 64;

type PrecompressedFile = { path: string; size: number };
type PrecompressedPair = { br: PrecompressedFile | null; gz: PrecompressedFile | null };
type AssetStatEntry = {
  mtimeMs: number;
  size: number;
  brPath: string | null;
  brSize: number;
  gzPath: string | null;
  gzSize: number;
};

/** 不可变 /assets/* 的 stat 与构建期预压缩 .br/.gz 缓存（有界 LRU），消除热路径重复 stat 系统调用。 */
const ASSET_STAT_LIMIT = 512;
const assetStatCache = new Map<string, AssetStatEntry>();

function weakEtagForFile(size: number, mtimeMs: number): string {
  return `W/"${size}-${Math.trunc(mtimeMs)}"`;
}

function weakEtagForBuffer(buffer: Buffer): string {
  return `W/"${createHash("sha256").update(buffer).digest("hex").slice(0, 16)}"`;
}

function stripWeak(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") || trimmed.startsWith("w/") ? trimmed.slice(2) : trimmed;
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const target = stripWeak(etag);
  for (const part of trimmed.split(",")) {
    if (stripWeak(part) === target) return true;
  }
  return false;
}

type ParsedRange =
  | { kind: "ok"; start: number; end: number }
  | { kind: "unsatisfiable" }
  | { kind: "ignore" };

/**
 * 解析单段 HTTP Range 头（RFC 9110 §14.1.2）。
 * 支持 `bytes=start-end`、`bytes=start-`、`bytes=-suffix`；多段（含 `,`）、未知单位或格式非法返回 ignore（回退 200）；
 * 越界、空文件、suffix=0 或 end < start 返回 unsatisfiable（416）。
 */
function parseSingleByteRange(header: string, total: number): ParsedRange {
  const unitMatch = /^bytes=(.+)$/i.exec(header.trim());
  if (!unitMatch) return { kind: "ignore" };
  const spec = unitMatch[1]!.trim();
  if (!spec || spec.includes(",")) return { kind: "ignore" };
  const rangeMatch = /^(\d*)-(\d*)$/.exec(spec);
  if (!rangeMatch) return { kind: "ignore" };
  const [, startStr, endStr] = rangeMatch;
  if (startStr === "" && endStr === "") return { kind: "ignore" };
  if (total <= 0) return { kind: "unsatisfiable" };

  if (startStr === "") {
    if (/^0+$/.test(endStr!)) return { kind: "unsatisfiable" };
    const suffix = Number(endStr);
    const start = suffix >= total ? 0 : total - suffix;
    return { kind: "ok", start, end: total - 1 };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= total) {
    return { kind: "unsatisfiable" };
  }

  if (endStr === "") {
    return { kind: "ok", start, end: total - 1 };
  }

  const rawEnd = Number(endStr);
  if (Number.isNaN(rawEnd) || rawEnd < start) {
    return { kind: "unsatisfiable" };
  }
  const end = rawEnd >= total ? total - 1 : rawEnd;
  return { kind: "ok", start, end };
}

/** 评估 If-Range（RFC 9110 §13.1.5）：未提供视为匹配；匹配 ETag 或精确到秒的 Last-Modified 才允许 206，否则回退 200 全量。 */
function ifRangeMatches(header: string | string[] | undefined, etag: string, mtimeMs: number): boolean {
  if (header === undefined) return true;
  if (typeof header !== "string") return false;
  const trimmed = header.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('"') || trimmed.startsWith("W/") || trimmed.startsWith("w/")) {
    const stripped = stripWeak(trimmed);
    if (stripped.length < 2 || !stripped.startsWith('"') || !stripped.endsWith('"')) return false;
    return stripped === stripWeak(etag);
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return false;
  return Math.trunc(parsed / 1000) === Math.trunc(mtimeMs / 1000);
}

async function probePrecompressed(siblingPath: string, sourceMtimeMs: number, sourceSize: number): Promise<PrecompressedFile | null> {
  const sibling = await stat(siblingPath).catch(() => null);
  if (!sibling?.isFile()) return null;
  if (sibling.mtimeMs < sourceMtimeMs || sibling.size >= sourceSize) return null;
  return { path: siblingPath, size: sibling.size };
}

async function loadAssetStat(file: string, ext: string): Promise<AssetStatEntry | null> {
  const cached = assetStatCache.get(file);
  if (cached) {
    assetStatCache.delete(file);
    assetStatCache.set(file, cached);
    return cached;
  }
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  let brPath: string | null = null;
  let brSize = 0;
  let gzPath: string | null = null;
  let gzSize = 0;
  if (COMPRESSIBLE.has(ext) && info.size >= MIN_COMPRESS_BYTES) {
    const [br, gz] = await Promise.all([
      probePrecompressed(`${file}.br`, info.mtimeMs, info.size),
      probePrecompressed(`${file}.gz`, info.mtimeMs, info.size),
    ]);
    if (br) {
      brPath = br.path;
      brSize = br.size;
    }
    if (gz) {
      gzPath = gz.path;
      gzSize = gz.size;
    }
  }
  const entry: AssetStatEntry = { mtimeMs: info.mtimeMs, size: info.size, brPath, brSize, gzPath, gzSize };
  if (assetStatCache.size >= ASSET_STAT_LIMIT) {
    const oldest = assetStatCache.keys().next().value;
    if (oldest !== undefined) assetStatCache.delete(oldest);
  }
  assetStatCache.set(file, entry);
  return entry;
}

async function cachedPage(key: string, build: () => Promise<Buffer> | Buffer): Promise<CachedPage> {
  const hit = pages.get(key);
  if (hit) return hit;
  const buffer = await build();
  const entry: CachedPage = { buffer, etag: weakEtagForBuffer(buffer) };
  if (pages.size >= PAGES_LIMIT) pages.clear();
  pages.set(key, entry);
  return entry;
}

type Reply = {
  status: number;
  ext: string;
  cacheControl: string;
  immutable: boolean;
  /** 磁盘上的源文件 */
  file: string | null;
  mtimeMs: number;
  size: number;
  /** 不可变 /assets/* 预探测的同目录 .br/.gz 信息 */
  precompressed?: PrecompressedPair;
  /** 内存里的内容（改写过的页面、sitemap、robots）；没有就从 file 读 */
  data?: { key: string; buffer: Buffer; etag: string };
  extra?: Record<string, string>;
};

async function respond(req: IncomingMessage, res: ServerResponse, options: StaticOptions, reply: Reply): Promise<void> {
  const type = TYPES[reply.ext] ?? "application/octet-stream";
  const isHtml = type.startsWith("text/html");
  const isCompressible = COMPRESSIBLE.has(reply.ext);
  const headers: Record<string, string | number> = {
    // 使用小写字段名。实测本机 Chrome 159 下载插件时，标题式大小写会导致 ZIP 传输提前关闭。
    "content-type": type,
    "X-Content-Type-Options": "nosniff",
    // 带哈希的构建产物可以永久缓存；其余每次都向服务器确认
    "Cache-Control": options.privateMode ? "private, no-store" : reply.cacheControl,
    ...reply.extra,
  };
  if (options.hsts) headers["Strict-Transport-Security"] = "max-age=15552000";
  if (isHtml) {
    const isSandbox = reply.file !== null && basename(reply.file).toLowerCase() === "vfx-sandbox.html";
    headers["X-Frame-Options"] = isSandbox ? "SAMEORIGIN" : "DENY";
    headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
    if (isSandbox && reply.file) {
      // 只给固定模板中的唯一启动脚本授权。响应内的 nonce 不能进入页面缓存、压缩缓存或 ETag。
      const source = await readFile(reply.file, "utf8");
      const marker = '<script type="module" nonce="__AC_VFX_NONCE__">';
      if (!source.includes(marker) || source.indexOf(marker) !== source.lastIndexOf(marker)) return notFound(res);
      const nonce = randomBytes(18).toString("base64");
      const html = Buffer.from(source.replace(marker, `<script type="module" nonce="${nonce}">`));
      const encoding = negotiate(req.headers["accept-encoding"]);
      const body = encoding ? await compress(html, encoding, false) : html;
      if (encoding) headers["Content-Encoding"] = encoding;
      headers["Content-Security-Policy"] = sandboxContentSecurityPolicy(nonce);
      headers["Cache-Control"] = "private, no-store";
      headers["Vary"] = "Cookie, Accept-Encoding";
      headers["Content-Length"] = body.length;
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    } else if (options.csp && reply.file) {
      let policy = MAIN_POLICY;
      // 支付网关和 Turnstile 来源按启用情况动态追加。
      const gateways = options.formActionOrigins ?? [];
      if (gateways.length) policy = policy.replace("form-action 'self'", `form-action 'self' ${gateways.join(" ")}`);
      if (options.boot?.turnstileEnabled) {
        policy = policy
          .replace("script-src 'self'", "script-src 'self' https://challenges.cloudflare.com")
          .replace("frame-src 'self'", "frame-src 'self' https://challenges.cloudflare.com");
      }
      // Only the dedicated game document uses Rapier WebAssembly. JS eval stays disabled.
      if (!options.preview && reply.status === 200 && /^\/game\/?(?:\?|$)/.test(req.url ?? "")) {
        policy = policy.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");
      }
      headers["Content-Security-Policy"] = policy;
    }
  }
  if (isCompressible) {
    // 可压缩类型即使这次没压或命中 304，也要告诉缓存：响应随 Accept-Encoding 变化
    headers["Vary"] = "Accept-Encoding";
  }

  if (options.privateMode) headers["Vary"] = "Cookie, Accept-Encoding";
  let etag: string | null = null;
  if (reply.status === 200) {
    etag = reply.data ? reply.data.etag : weakEtagForFile(reply.size, reply.mtimeMs);
    headers["ETag"] = etag;
    if (!reply.data && reply.file) {
      headers["Last-Modified"] = new Date(reply.mtimeMs).toUTCString();
      if (!isCompressible) headers["Accept-Ranges"] = "bytes";
    }
    if (!options.privateMode && etagMatches(req.headers["if-none-match"], etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }

  const total = reply.data ? reply.data.buffer.length : reply.size;
  let body: Buffer | null = null;
  let streamFile: string | null = null;
  let streamLength = total;
  if (isCompressible) {
    const encoding = total >= MIN_COMPRESS_BYTES ? negotiate(req.headers["accept-encoding"]) : null;
    if (encoding) {
      // 磁盘原文件优先直发构建期预压缩 .br/.gz，零 CPU 且不占内存 LRU 缓存
      if (!reply.data && reply.file) {
        const pre = reply.precompressed
          ? (encoding === "br" ? reply.precompressed.br : reply.precompressed.gz)
          : await probePrecompressed(`${reply.file}.${encoding === "br" ? "br" : "gz"}`, reply.mtimeMs, reply.size);
        if (pre) {
          headers["Content-Encoding"] = encoding;
          streamFile = pre.path;
          streamLength = pre.size;
        }
      }
      if (!streamFile) {
        try {
          const packed = reply.data
            ? await compressed(reply.data.key, async () => reply.data!.buffer, encoding, false)
            : await compressed(`${reply.file}|${reply.mtimeMs}|${reply.size}`, () => readFile(reply.file!), encoding, reply.immutable);
          body = packed.body;
        } catch {
          return notFound(res);
        }
        if (body) headers["Content-Encoding"] = encoding;
      }
    }
  }

  const isUncompressedDiskFile = reply.status === 200 && !reply.data && reply.file !== null && headers["Content-Encoding"] === undefined;
  if (isUncompressedDiskFile) {
    headers["Accept-Ranges"] = "bytes";
    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
    if (req.method === "GET" && rangeHeader && etag && ifRangeMatches(req.headers["if-range"], etag, reply.mtimeMs)) {
      const parsed = parseSingleByteRange(rangeHeader, total);
      if (parsed.kind === "unsatisfiable") {
        const rangeErrorHeaders: Record<string, string | number> = {
          "Content-Range": `bytes */${total}`,
          "Accept-Ranges": "bytes",
          "Content-Length": 0,
          "X-Content-Type-Options": "nosniff",
        };
        if (options.hsts) rangeErrorHeaders["Strict-Transport-Security"] = "max-age=15552000";
        res.writeHead(416, rangeErrorHeaders);
        res.end();
        return;
      }
      if (parsed.kind === "ok") {
        headers["Content-Range"] = `bytes ${parsed.start}-${parsed.end}/${total}`;
        headers["Content-Length"] = parsed.end - parsed.start + 1;
        res.writeHead(206, headers);
        try {
          await pipeline(createReadStream(reply.file!, { start: parsed.start, end: parsed.end }), res);
        } catch {
          res.destroy();
        }
        return;
      }
    }
  }

  headers["Content-Length"] = body?.length ?? streamLength;

  res.writeHead(reply.status, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  if (body) {
    res.end(body);
    return;
  }
  if (reply.data) {
    res.end(reply.data.buffer);
    return;
  }
  try {
    await pipeline(createReadStream(streamFile ?? reply.file!), res);
  } catch {
    res.destroy();
  }
}

function notFound(res: ServerResponse): void {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
  res.end("Not Found");
}

/**
 * 提供前端构建产物。路由是普通路径（/pricing），没有对应文件的无扩展名路径按 route-meta.json 分三类：
 * 官网页面（200，注入该页的标题、描述等）、应用页面（200，noindex）、其他（404，仍返回 index.html 让前端显示“页面不存在”，noindex）。
 * 没有 route-meta.json（或解析失败）时退回旧行为：无扩展名路径一律回 index.html（200）。
 * 另外在静态目录没有同名文件时，生成 /sitemap.xml 和 /robots.txt。
 */
export async function serveStatic(root: string, req: IncomingMessage, res: ServerResponse, pathname: string, options: StaticOptions = {}): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return notFound(res);
  }
  if (rel.includes("\0")) return notFound(res);

  const log = options.log ?? ((line: string) => console.log(line));
  const siteRoot = resolve(root);
  const base = options.preview ? join(siteRoot, "preview") : siteRoot;
  const rootIndex = join(base, "index.html");
  let file = resolve(base, `.${rel.startsWith("/") ? rel : `/${rel}`}`);
  if (file !== base && !file.startsWith(base + sep)) return notFound(res);

  const assetsBase = join(base, "assets") + sep;
  const candidateExt = extname(file).toLowerCase();
  const isImmutableAsset = file.startsWith(assetsBase) && candidateExt !== "";

  let foundFile = false;
  let wasDirectory = false;
  let mtimeMs = 0;
  let size = 0;
  let precompressed: PrecompressedPair | undefined;

  if (isImmutableAsset) {
    const assetEntry = await loadAssetStat(file, candidateExt);
    if (assetEntry) {
      foundFile = true;
      mtimeMs = assetEntry.mtimeMs;
      size = assetEntry.size;
      precompressed = {
        br: assetEntry.brPath ? { path: assetEntry.brPath, size: assetEntry.brSize } : null,
        gz: assetEntry.gzPath ? { path: assetEntry.gzPath, size: assetEntry.gzSize } : null,
      };
    }
  } else {
    let info = await stat(file).catch(() => null);
    wasDirectory = info?.isDirectory() ?? false;
    if (wasDirectory) {
      file = join(file, "index.html");
      info = await stat(file).catch(() => null);
    }
    if (info?.isFile()) {
      foundFile = true;
      mtimeMs = info.mtimeMs;
      size = info.size;
    }
  }

  let meta: RouteMeta | null = null;
  let route: RouteInfo | null = null;
  let status = 200;
  let noindex = false;

  if (!foundFile) {
    if (extname(rel) !== "") {
      if (rel === "/sitemap.xml" || rel === "/robots.txt") return serveGenerated(base, req, res, rel, options, log);
      return notFound(res);
    }
    file = rootIndex;
    const indexInfo = await stat(file).catch(() => null);
    if (!indexInfo?.isFile()) return notFound(res);
    mtimeMs = indexInfo.mtimeMs;
    size = indexInfo.size;
    meta = await loadMeta(siteRoot, log);
    if (meta) {
      const normal = normPath(rel);
      const known = meta.byPath.get(normal);
      if (known) {
        if (rel !== normal) {
          // 只有末尾多了斜杠才会走到这里（/pricing/）：301 到规范地址，保留查询串
          const query = (req.url ?? "").indexOf("?");
          const redirectHeaders: Record<string, string> = {
            Location: known.path + (query >= 0 ? (req.url ?? "").slice(query) : ""),
            "Cache-Control": options.privateMode ? "private, no-store" : "public, max-age=3600",
          };
          if (options.hsts) redirectHeaders["Strict-Transport-Security"] = "max-age=15552000";
          res.writeHead(301, redirectHeaders);
          res.end();
          return;
        }
        route = known;
      } else {
        noindex = true;
        // /studio 下登记的是工坊叶子页；工作台、编辑器等命名空间仍允许子路径。
        const admissionPage = options.preview && /^\/beta(?:\/(?:admin|invite))?$/.test(normal);
        if (!admissionPage && !meta.appPrefixes.some((prefix) => normal === prefix || (!prefix.startsWith("/studio/") && normal.startsWith(`${prefix}/`)))) status = 404;
      }
    }
  } else if (wasDirectory && rel === "/" && file === rootIndex) {
    meta = await loadMeta(siteRoot, log);
    route = meta?.byPath.get("/") ?? null;
  }

  const ext = extname(file).toLowerCase();
  const immutable = file.startsWith(assetsBase);
  const reply: Reply = {
    status,
    ext,
    cacheControl: immutable ? "public, max-age=31536000, immutable" : ext === ".html" ? "no-cache" : "public, max-age=3600",
    immutable,
    file,
    mtimeMs,
    size,
    ...(precompressed ? { precompressed } : {}),
  };
  if (noindex) reply.extra = { "X-Robots-Tag": "noindex" };

  if (file === rootIndex && (options.boot || route || noindex)) {
    const site = options.publicUrl ?? null;
    const key = [file, mtimeMs, size, meta?.mtimeMs, meta?.size, site, route?.path ?? (noindex ? "noindex" : "index"), JSON.stringify(options.boot)].join("|");
    const source = file;
    const current = meta;
    const page = await cachedPage(key, async () => {
      const html = await readFile(source, "utf8");
      let plan: Plan = {};
      if (route && current) {
        const image = current.image ? (/^https?:\/\//i.test(current.image) ? current.image : site ? absolute(site, current.image) : undefined) : undefined;
        // 没配置公开地址时不写 canonical / og:url：相对地址对搜索引擎没有意义，沿用 index.html 里的首页地址反而会让所有页面都指向首页，所以直接删掉
        plan = { title: route.title, description: route.description || current.defaultDescription, url: site ? absolute(site, route.path) : null, image, siteName: current.siteName };
      } else if (noindex) {
        plan = { noindex: true, url: null };
      }
      return Buffer.from(rewriteHead(html, plan, options.boot), "utf8");
    });
    reply.data = { key: `page|${key}`, buffer: page.buffer, etag: page.etag };
  }
  return respond(req, res, options, reply);
}

/** 静态目录里没有同名文件时生成 sitemap.xml 和 robots.txt；没有 route-meta.json 就和以前一样 404。 */
async function serveGenerated(base: string, req: IncomingMessage, res: ServerResponse, rel: string, options: StaticOptions, log: (line: string) => void): Promise<void> {
  const meta = await loadMeta(base, log);
  if (!meta) return notFound(res);
  const site = resolveBaseUrl(options.publicUrl ?? null, options.allowedOrigins ?? [], options.secureCookies ?? false, req);
  const sitemap = rel === "/sitemap.xml";
  if (sitemap && !site) {
    warnOnce("sitemap-no-base", "[static] 没有配置 PUBLIC_URL，且请求来源不是本机地址或 ALLOWED_ORIGINS 里的来源，/sitemap.xml 返回 404；请在 .env 里配置 PUBLIC_URL", log);
    return notFound(res);
  }
  const key = `${base}|${sitemap ? "sitemap" : "robots"}|${meta.mtimeMs}|${meta.size}|${site ?? ""}`;
  const page = await cachedPage(key, () => Buffer.from(sitemap ? sitemapXml(meta, site!) : robotsTxt(meta, site), "utf8"));
  return respond(req, res, options, {
    status: 200,
    ext: sitemap ? ".xml" : ".txt",
    cacheControl: "public, max-age=3600",
    immutable: false,
    file: null,
    mtimeMs: meta.mtimeMs,
    size: page.buffer.length,
    data: { key: `gen|${key}`, buffer: page.buffer, etag: page.etag },
  });
}
