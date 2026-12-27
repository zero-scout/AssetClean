import { useCallback, useMemo, useSyncExternalStore } from "react";
import { DOC_IDS, ENGINE_IDS } from "./seo/ids";
import { LEARN_SUBS } from "./ui/site/learn-slugs";
import { STUDIO_TOOLS, type StudioTool } from "./studio-tools";
export type { StudioTool } from "./studio-tools";

/**
 * 网址（普通路径，用浏览器 History API；服务器对未知路径回退到同一个页面）：
 *   /                       官网首页
 *   /<页面>[/<分区>]         官网其他页面（studio、reskin、engines[/cocos|cocos2x|unity|godot]、matting、tools、learn[/naming|faq]、pricing、docs[/<章节>]、changelog、contact、privacy、terms）
 *   /workbench[/<分页>]      工作台（dashboard、local、cloud、shared[/<邀请码>]、requests、templates、trash、learn、settings）
 *   /editor/<项目 id>        编辑器（刷新会从本机项目库重新打开）
 *   /studio/<工坊>           独立工坊（terrain、vfx、frames、skin、sfx）；/studio 本身为官网页面
 *   /admin[/<分页>]          运营后台（overview、users、orders、ai、codes、messages、waitlist、audit；只有管理员看得到）
 *   /account/verify#<令牌>   邮件里的“验证邮箱”链接；/account/reset#<令牌> 是“重置密码”链接
 *                           令牌放在片段里（不进服务器和代理的访问日志），读到后立刻从地址栏去掉，只留在内存里
 *                         /workbench/settings?order=<订单号> 是支付完成后回来的地址：查询串不参与路径识别，由设置页读出后用 takeQueryParam / takeQueryParams 去掉
 * 其他路径是 { page: "notfound" }。
 * 旧网址（#/pricing、#/account/verify/<令牌> 等哈希路由）在页面加载时换成新路径，不留历史记录。
 */
export type WorkbenchTab = "dashboard" | "local" | "cloud" | "shared" | "tools" | "ai" | "requests" | "templates" | "trash" | "learn" | "settings";
export type AdminTab = "overview" | "users" | "orders" | "ai" | "codes" | "messages" | "waitlist" | "audit";
export type SitePage = "home" | "studio" | "reskin" | "engines" | "matting" | "tools" | "learn" | "pricing" | "docs" | "changelog" | "contact" | "privacy" | "terms";
export type Route =
  | { page: "game" }
  | { page: "site"; name: SitePage; sub?: string }
  | { page: "workbench"; tab: WorkbenchTab; /** 邀请链接里的邀请码：/workbench/shared/<邀请码> */ join?: string }
  | { page: "editor"; id: string }
  | { page: "studio"; tool: StudioTool }
  | { page: "admin"; tab: AdminTab }
  | { page: "account"; kind: AccountLink; /** 邮件链接里的令牌；没有（或已经失效）时是空字符串 */ token: string }
  | { page: "notfound" };
/** 邮件里的链接：验证邮箱、重置密码 */
export type AccountLink = "verify" | "reset";

export const SITE_PAGES: SitePage[] = ["home", "studio", "reskin", "engines", "matting", "tools", "learn", "pricing", "docs", "changelog", "contact", "privacy", "terms"];

export const ADMIN_TABS: AdminTab[] = ["overview", "users", "orders", "ai", "codes", "messages", "waitlist", "audit"];

const TABS: WorkbenchTab[] = ["dashboard", "local", "cloud", "shared", "tools", "ai", "requests", "templates", "trash", "learn", "settings"];

/** 有分区的官网页面：允许的第二段。其余官网页面不带第二段。（/docs 本身就是第一章“快速上手”） */
const SUBS: Partial<Record<SitePage, readonly string[]>> = { engines: ENGINE_IDS, learn: LEARN_SUBS, docs: DOC_IDS.filter((id) => id !== "start") };

/** 路径（/pricing、/docs/cli）→ 页面。令牌只对账号页有意义，由调用方传入。 */
export function parseRoute(path: string, token = ""): Route {
  const parts = path.replace(/[?#].*$/, "").split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  if (parts.length === 0 || (parts.length === 1 && parts[0] === "index.html")) return { page: "site", name: "home" };
  const [first, second, third] = parts;
  if (first === "game" && parts.length === 1) return { page: "game" };
  if (first === "studio" && parts.length === 2 && STUDIO_TOOLS.includes(second as StudioTool)) {
    return { page: "studio", tool: second as StudioTool };
  }
  if (first === "workbench") {
    if (parts.length === 1) return { page: "workbench", tab: "dashboard" };
    if (!TABS.includes(second as WorkbenchTab)) return { page: "notfound" };
    if (second === "shared") return parts.length <= 3 ? { page: "workbench", tab: "shared", ...(third ? { join: third } : {}) } : { page: "notfound" };
    return parts.length === 2 ? { page: "workbench", tab: second as WorkbenchTab } : { page: "notfound" };
  }
  if (first === "admin") {
    if (parts.length === 1) return { page: "admin", tab: "overview" };
    return parts.length === 2 && ADMIN_TABS.includes(second as AdminTab) ? { page: "admin", tab: second as AdminTab } : { page: "notfound" };
  }
  if (first === "editor") return parts.length === 2 ? { page: "editor", id: second! } : { page: "notfound" };
  if (first === "account") return parts.length === 2 && (second === "verify" || second === "reset") ? { page: "account", kind: second, token } : { page: "notfound" };
  // 旧网址 /mcp 就是现在的 Cocos 3.x 插件页
  if (first === "mcp" && parts.length === 1) return { page: "site", name: "engines", sub: "cocos" };
  if (SITE_PAGES.includes(first as SitePage) && first !== "home") {
    const name = first as SitePage;
    if (parts.length === 1) return { page: "site", name };
    return parts.length === 2 && SUBS[name]?.includes(second!) ? { page: "site", name, sub: second } : { page: "notfound" };
  }
  return { page: "notfound" };
}

export function routePath(route: Route): string {
  if (route.page === "game") return "/game";
  if (route.page === "workbench") {
    if (route.tab === "dashboard") return "/workbench";
    return route.tab === "shared" && route.join ? `/workbench/shared/${encodeURIComponent(route.join)}` : `/workbench/${route.tab}`;
  }
  if (route.page === "admin") return route.tab === "overview" ? "/admin" : `/admin/${route.tab}`;
  if (route.page === "editor") return `/editor/${encodeURIComponent(route.id)}`;
  if (route.page === "studio") return `/studio/${route.tool}`;
  if (route.page === "account") return `/account/${route.kind}`;
  if (route.page === "notfound") return "/404";
  if (route.name === "home") return "/";
  return route.sub && route.sub !== "start" ? `/${route.name}/${encodeURIComponent(route.sub)}` : `/${route.name}`;
}

/* ---------- 地址栏 ---------- */

/** 邮件链接里的令牌：读到后立刻从地址栏去掉，只留在这里 */
let accountToken: { kind: AccountLink; token: string } | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

type HistoryEntry = {
  index: number;
  /** 到进入第一间工坊前的历史项相隔几步；用于从跨工坊工作流返回原画布。 */
  studioDepth?: number;
  editorId?: string;
  framesMode?: "video";
};
let entry: HistoryEntry = { index: 0 };
let acceptedPath = "/";
let acceptedUrl = "/";
let browserLeaveCheck: (() => Promise<boolean>) | undefined;

export function guardBrowserNavigation(check: () => Promise<boolean>) {
  browserLeaveCheck = check;
  return () => { if (browserLeaveCheck === check) browserLeaveCheck = undefined; };
}

export function studioEntry() {
  return entry;
}

function acceptLocation() {
  normalizeLocation();
  entry = window.history.state;
  acceptedPath = window.location.pathname;
  acceptedUrl = acceptedPath + window.location.search + window.location.hash;
  notify();
}

const REFERRAL_STORAGE_KEY = "ac-referral-code";

export function getSavedReferralCode(): string {
  try {
    return window.sessionStorage.getItem(REFERRAL_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function clearSavedReferralCode(): void {
  try {
    window.sessionStorage.removeItem(REFERRAL_STORAGE_KEY);
  } catch {
    // 隐私模式下忽略
  }
}

/**
 * 整理当前地址（页面加载、前进后退、手改片段时都跑一遍）：
 *   1. 旧哈希路由 #/pricing → /pricing；#/account/verify/<令牌> → /account/verify#<令牌>（下一步再读走令牌）；
 *   2. /account/verify|reset 的片段 #<令牌> 读进内存，并用 replaceState 去掉；
 *   3. 邀请链接查询串 ?ref=<邀请码> 存进 sessionStorage 后从地址栏去掉。
 * 都用 replaceState：不留历史记录，也不会闪出旧页面。
 */
function normalizeLocation(): void {
  const { pathname, search, hash } = window.location;
  if (hash.startsWith("#/")) {
    const legacy = hash.slice(1);
    const account = /^\/account\/(verify|reset)\/(.+)$/.exec(legacy);
    window.history.replaceState(window.history.state, "", account ? `/account/${account[1]}${search}#${account[2]}` : legacy + search);
    normalizeLocation();
    return;
  }
  const ref = new URLSearchParams(search).get("ref")?.trim();
  if (ref && ref.length <= 24) {
    try {
      window.sessionStorage.setItem(REFERRAL_STORAGE_KEY, ref.toUpperCase());
    } catch {
      // 忽略
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("ref");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }
  const cleanSearch = window.location.search;
  if (import.meta.env.DEV && pathname !== "/studio/skin" && new URLSearchParams(cleanSearch).get("skin")) {
    window.history.replaceState(window.history.state, "", "/studio/skin" + cleanSearch + hash);
    return;
  }
  if (pathname === "/mcp") {
    // 旧网址 /mcp：换成 Cocos 3.x 插件页的正式路径
    window.history.replaceState(window.history.state, "", `/engines/cocos${cleanSearch}${hash}`);
    return;
  }
  const kind = /^\/account\/(verify|reset)\/?$/.exec(pathname)?.[1] as AccountLink | undefined;
  if (kind && hash.length > 1) {
    let token = hash.slice(1);
    try {
      token = decodeURIComponent(token);
    } catch {
      // 不是合法的转义就按原样用
    }
    accountToken = { kind, token };
    window.history.replaceState(window.history.state, "", pathname + cleanSearch);
  } else if (!kind) {
    // 离开账号页以后令牌不再保留
    accountToken = undefined;
  }
}

/** 在渲染之前调用一次（main.tsx）：整理旧网址、接上前进后退和站内链接的点击。 */
export function initRouting(): void {
  if (typeof window.history.state?.index !== "number") window.history.replaceState({ index: 0 }, "");
  acceptLocation();
  let traversal = 0;
  const onLocationChange = async () => {
    const ticket = ++traversal;
    const targetIndex = window.history.state?.index;
    if (browserLeaveCheck && window.location.pathname !== acceptedPath) {
      const allowed = await browserLeaveCheck();
      if (ticket !== traversal) return;
      if (!allowed) {
        if (typeof targetIndex === "number" && targetIndex !== entry.index) window.history.go(entry.index - targetIndex);
        else window.history.replaceState(entry, "", acceptedUrl);
        return;
      }
    }
    // 浏览器原生片段链接也可能创建没有 state 的历史项。
    if (typeof targetIndex !== "number") window.history.replaceState({ ...entry, index: entry.index + 1 }, "");
    acceptLocation();
  };
  window.addEventListener("popstate", onLocationChange);
  window.addEventListener("hashchange", onLocationChange);
  document.addEventListener("click", interceptLinkClick);
}

/** 站内普通链接（<a href="/pricing">）走前端路由，不整页刷新；Ctrl / Cmd / Shift / Alt / 中键、新窗口、下载、外站链接都交给浏览器。 */
function interceptLinkClick(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download") || anchor.hasAttribute("data-reload")) return;
  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin || /^\/(?:terms|privacy)\/?$/.test(url.pathname) || /^\/beta(?:\/|$)/.test(url.pathname) || /^\/(api|assets)\//.test(url.pathname) || /\.[a-z0-9]+$/i.test(url.pathname)) return;
  // 同一页的片段跳转（#锚点）不拦截
  if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return;
  event.preventDefault();
  const target = url.pathname + url.search + url.hash;
  if (browserLeaveCheck && url.pathname !== acceptedPath) void browserLeaveCheck().then((allow) => { if (allow) go(target); });
  else go(target);
}

function go(target: string, replace = false, framesMode?: "video"): void {
  if (target === window.location.pathname + window.location.search + window.location.hash) return;
  // Enter and leave the dedicated WebAssembly document with its own CSP.
  const changingGameDocument = (parseRoute(window.location.pathname).page === "game") !== (parseRoute(target).page === "game");
  if (changingGameDocument || /^\/(?:privacy|terms)\/?(?:[?#]|$)/.test(target)) {
    if (replace) window.location.replace(target);
    else window.location.assign(target);
    return;
  }
  const next: HistoryEntry = { index: entry.index + (replace ? 0 : 1) };
  if (parseRoute(target).page === "studio") {
    const from = parseRoute(acceptedPath);
    next.studioDepth = (from.page === "studio" ? entry.studioDepth ?? 0 : 0) + (replace ? 0 : 1);
    next.editorId = from.page === "editor" ? from.id : entry.editorId;
    next.framesMode = framesMode;
  }
  if (replace) window.history.replaceState(next, "", target);
  else window.history.pushState(next, "", target);
  acceptLocation();
}

export function navigateToStudio(tool: StudioTool, framesMode?: "video"): void {
  go(routePath({ page: "studio", tool }), false, framesMode);
}

/** 不在组件里时（比如菜单回调）也能换页面；语义同 useRoute 的 navigate。 */
export function navigateTo(route: Route, options?: { replace?: boolean; hash?: string }): void {
  const rawHash = options?.hash?.trim();
  const hash = rawHash ? (rawHash.startsWith("#") ? rawHash : `#${rawHash}`) : "";
  const path = routePath(route) + hash;
  if (path === window.location.pathname + window.location.search + window.location.hash) return;
  go(path, options?.replace);
}

/** 一次性读出并从地址栏去掉多个查询参数（其余参数和片段保持不变，只触发一次 replaceState）；只返回原本存在的键。 */
export function takeQueryParams(names: readonly string[]): Record<string, string> {
  const url = new URL(window.location.href);
  const taken: Record<string, string> = {};
  let changed = false;
  for (const name of names) {
    const value = url.searchParams.get(name);
    if (value === null) continue;
    taken[name] = value;
    url.searchParams.delete(name);
    changed = true;
  }
  if (changed) {
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    acceptedUrl = window.location.pathname + window.location.search + window.location.hash;
  }
  return taken;
}

/** 读出一个查询参数并把它从地址栏去掉（其余参数和片段保持不变，不留历史记录）；没有就返回 undefined。 */
export function takeQueryParam(name: string): string | undefined {
  const taken = takeQueryParams([name]);
  return Object.prototype.hasOwnProperty.call(taken, name) ? taken[name] : undefined;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// 快照是字符串（路径 + 账号链接令牌），没变就不重新渲染
const snapshot = () => acceptedPath + (accountToken ? `?${accountToken.kind}=${accountToken.token}` : "");

export function useRoute(): [Route, (route: Route, options?: { replace?: boolean }) => void] {
  const key = useSyncExternalStore(subscribe, snapshot);
  const navigate = useCallback((route: Route, options?: { replace?: boolean }) => navigateTo(route, options), []);
  // 只有网址变了才换新对象，依赖它的 effect 不会每次渲染都跑
  const route = useMemo(() => {
    const parsed = parseRoute(acceptedPath);
    // 令牌属于哪种链接要对上（验证邮箱的令牌不能当重置密码用）
    return parsed.page === "account" && accountToken?.kind === parsed.kind ? { ...parsed, token: accountToken.token } : parsed;
  }, [key]);
  return [route, navigate];
}
