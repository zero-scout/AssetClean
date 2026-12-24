import { useEffect, useSyncExternalStore } from "react";
import { clearSavedReferralCode } from "../router";
import { boot } from "../state/boot";

/* ==========================================================================
   和后端（apps/server）通话：账号、留言、上线通知。
   后端没部署（或还没启动）时，所有请求都当作“暂时不可用”处理，本地功能不受影响。
   ========================================================================== */

export type PlanId = "free" | "indie" | "pro" | "team";
export type QueuePriority = "normal" | "standard" | "priority" | "highest";
export type CreditPackId = "pack-100" | "pack-500" | "pack-2000";
export type TrialSku = "trial-pro-7d";
export type AddonSku = CreditPackId | TrialSku;

export type AccountUser = { id: number; email: string; displayName: string | null; emailVerified: boolean; plan: PlanId; /** 运营后台管理员；老后端没有这个字段时按 false */ admin: boolean };

/** 服务器能做的事。老后端没有这个字段时按 { mail: false } 处理。 */
export type AccountFeatures = { mail: boolean; turnstileSiteKey?: string; betaMode?: boolean };

export class ApiError extends Error {
  status: number;
  /** 服务器在错误响应里带回的其他字段，比如 { code: "conflict", revision: 3 } */
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
  get code(): string | undefined {
    return typeof this.data.code === "string" ? this.data.code : undefined;
  }
  /** 连不上服务（断网、没启动后端、没部署后端）。 */
  get unavailable(): boolean {
    return this.status === 0 || this.status === 503;
  }
  /** 邮箱还没验证，服务器拒绝了云端项目 / 共享相关的操作。 */
  get unverified(): boolean {
    return this.status === 403 && this.code === "email_unverified";
  }
}

export const UNVERIFIED = "邮箱尚未验证，验证后才能使用云端项目与共享。可以在工作台顶部或“设置 → 账户”里重新发送验证邮件。";

const OFFLINE = "暂时连不上服务，请稍后再试。本地功能不受影响。";

export function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "name" in error && (error as { name?: unknown }).name === "AbortError");
}

function makeAbortError(): Error {
  const err = new Error("请求已取消");
  err.name = "AbortError";
  return err;
}

/** 多标签页共享会话。带上发起操作的账号，避免切号后读写他人数据或扣错额度。 */
export function accountHeaders(existing?: HeadersInit, userId = peekUserId()): Headers {
  const headers = new Headers(existing);
  if (userId !== null && !headers.has("X-Expected-Account")) headers.set("X-Expected-Account", String(userId));
  return headers;
}

/** 发请求并按约定解析：响应必须是 JSON；不是 2xx 就抛 ApiError。被 AbortSignal 取消时保留 AbortError 不误报离线。 */
export async function send<T>(path: string, init: RequestInit): Promise<T> {
  if (init.signal?.aborted) throw makeAbortError();
  const bound = /^\/api\/(account|admin|ai|billing|blobs|contact|invites|keys|projects|referral|requests|shared|vfx|waitlist|auth\/(?:logout|verify))(?:[/?]|$)/.test(path);
  const account = peekUserId();
  let response: Response;
  try {
    if (init.method === "POST" && path.startsWith("/api/ai/") && typeof globalThis.crypto?.randomUUID === "function") {
      const headers = new Headers(init.headers);
      if (!headers.has("Idempotency-Key")) headers.set("Idempotency-Key", crypto.randomUUID());
      init = { ...init, headers };
    }
    if (bound) init = { ...init, headers: accountHeaders(init.headers, account) };
    response = await fetch(path, { credentials: "same-origin", ...init });
  } catch (error) {
    if (init.signal?.aborted || isAbortError(error)) throw makeAbortError();
    throw new ApiError(OFFLINE, 0);
  }
  if (init.signal?.aborted) throw makeAbortError();
  // 没有后端时，静态服务器会把 /api/... 当成页面返回 HTML，这里一并当作“不可用”
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) throw new ApiError(response.status === 413 ? "上传的内容太大" : OFFLINE, response.status === 413 ? 413 : 503);
  const data = (await response.json().catch(() => null)) as ({ error?: unknown } & Record<string, unknown>) | null;
  if (init.signal?.aborted) throw makeAbortError();
  if (!response.ok) {
    // 邮箱未验证：所有云端、共享相关的界面都显示同一句带引导的话，不各写各的
    const unverified = response.status === 403 && data?.code === "email_unverified";
    throw new ApiError(unverified ? UNVERIFIED : typeof data?.error === "string" ? data.error : "操作失败，请稍后再试", response.status, data ?? {});
  }
  if (bound && account !== peekUserId()) {
    throw new ApiError("登录账号已变化，已忽略上一账号的返回结果。", 403, { code: "account_changed" });
  }
  return data as T;
}

export function request<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, options?: { signal?: AbortSignal; expectedAccount?: number }): Promise<T> {
  return send<T>(path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options?.expectedAccount !== undefined ? { "X-Expected-Account": String(options.expectedAccount) } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}

/* ---------- 登录状态（一个很小的全局仓库，组件用 useAccount 订阅） ---------- */

type AccountState = { user: AccountUser | null; ready: boolean; features: AccountFeatures };

const INITIAL_FEATURES: AccountFeatures = { mail: boot.mailEnabled, ...(boot.release === "beta" ? { betaMode: true } : {}) };
let state: AccountState = { user: null, ready: false, features: INITIAL_FEATURES };
const listeners = new Set<() => void>();
const accountChangeListeners = new Set<(user: AccountUser | null) => void>();
const beforeSignOutListeners = new Set<() => void>();
let signingOut = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(next: Partial<AccountState>): void {
  const prevUserId = state.user?.id ?? null;
  state = { ...state, ...next };
  const nextUserId = state.user?.id ?? null;
  if (prevUserId !== nextUserId) {
    for (const listener of accountChangeListeners) listener(state.user);
  }
  emit();
}

/** 订阅登录账号切换或退出登录（用于同步清理 AI 额度与全局上传缓存）。 */
export function onAccountChange(listener: (user: AccountUser | null) => void): () => void {
  accountChangeListeners.add(listener);
  return () => {
    accountChangeListeners.delete(listener);
  };
}

/** 订阅即将发起退出登录事件，用于在会话销毁前中止在途账户接口请求（避免退出竞态 401）。 */
export function onBeforeSignOut(listener: () => void): () => void {
  beforeSignOutListeners.add(listener);
  return () => {
    beforeSignOutListeners.delete(listener);
  };
}

/** 是否正在执行退出登录请求。 */
export function isSigningOut(): boolean {
  return signingOut;
}

/** 当前是否已完成首次登录状态检查。 */
export function peekAccountReady(): boolean {
  return state.ready;
}

/** 服务器返回的用户对象可能是老格式（没有 emailVerified、plan），补成“未验证”“免费版”。 */
function normalizeUser(user: AccountUser | null | undefined): AccountUser | null {
  return user
    ? {
      ...user,
      emailVerified: user.emailVerified === true,
      plan: user.plan === "indie" || user.plan === "pro" || user.plan === "team" ? user.plan : "free",
      admin: user.admin === true,
    }
    : null;
}

type MeResponse = { user: AccountUser | null; features?: Partial<AccountFeatures> };

function applyMe(result: MeResponse, initial: AccountState): void {
  if (initial.features !== state.features) return;
  // 公测接口允许省略 betaMode，但失败或不完整的账号响应不能启用商业入口。
  const confirmed = (result.user === null || Number.isSafeInteger(result.user?.id)) && typeof result.features?.mail === "boolean" &&
    (result.features.betaMode === undefined || typeof result.features.betaMode === "boolean");
  const beta = boot.release === "beta" || result.features?.betaMode === true;
  const turnstileSiteKey = typeof result.features?.turnstileSiteKey === "string" && result.features.turnstileSiteKey.trim()
    ? result.features.turnstileSiteKey.trim()
    : undefined;
  setState({
    // 在途查询只能补充配置，不能覆盖此后完成的登录或退出。
    ...(state === initial ? { user: normalizeUser(result.user) } : {}),
    ready: true,
    features: {
      mail: result.features?.mail === true,
      ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
      ...(beta || confirmed ? { betaMode: beta } : {}),
    },
  });
}

let loading: Promise<void> | undefined;

/** 启动时静默查一次登录状态；后端不可用就当作没登录。 */
export function loadAccount(): Promise<void> {
  const initial = state;
  loading ??= request<MeResponse>("GET", "/api/auth/me", undefined, { signal: AbortSignal.timeout(10_000) })
    .then((result) => applyMe(result, initial))
    .catch(() => {
      loading = undefined;
      if (!state.ready) setState({ ready: true });
    });
  return loading;
}

/** 重新读一次登录状态（比如刚验证完邮箱）。读不到就保持原样。 */
export async function refreshAccount(): Promise<void> {
  try {
    const initial = state;
    applyMe(await request<MeResponse>("GET", "/api/auth/me", undefined, { signal: AbortSignal.timeout(10_000) }), initial);
  } catch {
    // 保持原样
  }
}

/** 当前登录账号的 id（已读到登录状态且已登录时才有）。 */
export function peekUserId(): number | null {
  return state.ready ? state.user?.id ?? null : null;
}

/** 等登录状态读完，再返回当前账号的 id；没登录是 null。 */
export async function currentUserId(): Promise<number | null> {
  await loadAccount();
  return state.user?.id ?? null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAccount(): AccountState {
  useEffect(() => {
    void loadAccount();
  }, []);
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export async function signIn(email: string, password: string): Promise<void> {
  const result = await request<{ user: AccountUser }>("POST", "/api/auth/login", { email, password });
  setState({ user: normalizeUser(result.user), ready: true });
}

export type ReferralSignupInfo = { applied: boolean; bonusPoints: number; pending: boolean };
export type RegisterCodeResult = { ok: true; expiresInSeconds: number; cooldownSeconds: number };

/** 注册前向邮箱发送 6 位数字验证码（409 = 已注册，429 = 冷却中或频率受限）。 */
export function sendRegisterCode(email: string, turnstileToken?: string): Promise<RegisterCodeResult> {
  return request<RegisterCodeResult>("POST", "/api/auth/register/code", {
    email,
    ...(turnstileToken ? { turnstileToken } : {}),
  });
}

export async function signUp(
  email: string,
  password: string,
  displayName?: string,
  _referralCode?: string,
  turnstileToken?: string,
  code?: string,
): Promise<{ user?: AccountUser; referral?: ReferralSignupInfo }> {
  const result = await request<{ user: AccountUser; referral?: ReferralSignupInfo }>("POST", "/api/auth/register", {
    email,
    password,
    ...(displayName ? { displayName } : {}),
    ...(turnstileToken ? { turnstileToken } : {}),
    ...(code ? { code } : {}),
  });
  if (result.referral?.applied) clearSavedReferralCode();
  const user = normalizeUser(result.user);
  setState({ user, ready: true });
  return {
    ...(user ? { user } : {}),
    ...(result.referral ? { referral: result.referral } : {}),
  };
}

/** 退出失败（比如断网）时保持原样：服务器上的会话还在，不能假装已经退出。 */
export async function signOut(): Promise<void> {
  signingOut = true;
  for (const listener of beforeSignOutListeners) {
    try {
      listener();
    } catch {
      // 单个监听器异常不阻断退出登录
    }
  }
  try {
    await request("POST", "/api/auth/logout", {});
    if (state.features.betaMode) location.replace("/");
    setState({ user: null, ready: true });
  } finally {
    signingOut = false;
  }
}

/* ---------- 邮箱验证、找回密码 ---------- */

/** 给当前账号的邮箱发验证邮件（429 = 太频繁）。 */
export async function sendVerifyEmail(turnstileToken?: string): Promise<void> {
  await request("POST", "/api/auth/verify/send", turnstileToken ? { turnstileToken } : {});
}

/** 邮件里的链接：验证成功后，已登录的话顺手更新本机的登录状态。 */
export async function verifyEmail(token: string): Promise<void> {
  const result = await request<{ ok: true; user?: AccountUser }>("POST", "/api/auth/verify", { token });
  if (result.user && state.user) applyCurrentUser(result.user);
  else if (state.user || result.user) await refreshAccount();
}

/** 邮件里的 6 位验证码：为当前登录账号完成邮箱验证并同步登录状态。 */
export async function verifyEmailWithCode(code: string): Promise<void> {
  const result = await request<{ ok: true; user?: AccountUser }>("POST", "/api/auth/verify", { code });
  if (result.user) applyCurrentUser(result.user);
  else if (state.user) await refreshAccount();
}

/** 申请重置邮件。服务器不会透露邮箱有没有注册，成功只表示请求已收到。 */
export async function requestPasswordReset(email: string, turnstileToken?: string): Promise<void> {
  await request("POST", "/api/auth/password/forgot", { email, ...(turnstileToken ? { turnstileToken } : {}) });
}

/** 用邮件里的链接设新密码；成功后直接是登录状态。 */
export async function resetPassword(token: string, password: string): Promise<void> {
  const result = await request<{ user: AccountUser }>("POST", "/api/auth/password/reset", { token, password });
  setState({ user: normalizeUser(result.user), ready: true });
}

/** 用邮件里的 6 位重置验证码设新密码；成功后直接是登录状态。 */
export async function resetPasswordWithCode(email: string, code: string, password: string): Promise<void> {
  const result = await request<{ user: AccountUser }>("POST", "/api/auth/password/reset", { email, code, password });
  setState({ user: normalizeUser(result.user), ready: true });
}

/* ---------- 账户设置 ---------- */

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await request("POST", "/api/account/password", { currentPassword, newPassword });
}

function applyCurrentUser(user: AccountUser) {
  if (user.id !== peekUserId()) throw new ApiError("登录账号已变化，请重新确认当前账号。", 403, { code: "account_changed" });
  setState({ user: normalizeUser(user), ready: true });
}

/** 传空字符串表示清除昵称（界面改为显示邮箱前缀）。 */
export async function updateProfile(displayName: string): Promise<void> {
  const result = await request<{ user: AccountUser }>("PUT", "/api/account/profile", { displayName });
  applyCurrentUser(result.user);
}

export type AccountSession = { id: string; createdAt: number; userAgent: string | null; current: boolean };

export const listSessions = (signal?: AbortSignal) => request<{ sessions: AccountSession[] }>("GET", "/api/account/sessions", undefined, { signal });
export const revokeSession = (id: string) => request<{ ok: true }>("DELETE", `/api/account/sessions/${encodeURIComponent(id)}`);
export const revokeOtherSessions = () => request<{ ok: true }>("POST", "/api/account/sessions/revoke-others", {});

/** 注销账号：服务器删掉账号、云端项目和云端文件并退出登录。本机项目的云端关联由调用方清理。 */
export async function deleteAccount(password: string): Promise<void> {
  await request("POST", "/api/account/delete", { password });
  setState({ user: null, ready: true });
}

/** 界面上显示的名字和头像字。 */
export function accountName(user: AccountUser): string {
  return user.displayName || user.email.split("@")[0] || user.email;
}

export function accountInitial(user: AccountUser): string {
  return Array.from(accountName(user))[0]?.toUpperCase() ?? "?";
}

/* ---------- 套餐与权益 ---------- */

export type Entitlements = {
  storageBytes: number;
  maxVersions: number;
  maxProjects: number;
  /** 每月赠送的 AI 点数（AI 创作类功能共用）。老后端没有这个字段，按“未开通 AI”处理（界面不显示这一项） */
  aiMonthlyPoints?: number;
  /** 每日刷新的 AI 点数（北京时间自然日清零不累计）。老后端没有这个字段 */
  aiDailyPoints?: number;
  /** 每月赠送的 AI 对话条数（对话按条计，不占点数）。老后端没有这个字段，界面不显示这一项 */
  aiChatMonthly?: number;
  /** 并发数上限 */
  concurrency?: number;
  /** 队列优先级 */
  queuePriority?: QueuePriority;
};
export type PlanInfo = { id: PlanId; name: string; entitlements: Entitlements; price: { month: number | null; quarter: number | null; year: number | null; currency: string } };
export type CreditPackInfo = {
  id: CreditPackId;
  name: string;
  points: number;
  price: number | null;
  priceCents: number | null;
  currency: string;
  bonusProDays: number;
  neverExpires: boolean;
  recommended?: boolean;
};
export type TrialOfferInfo = {
  id: TrialSku;
  name: string;
  price: number | null;
  priceCents: number | null;
  currency: string;
  points: number;
  proDays: number;
  limitPerUser: number;
  upgradeCreditNote: string;
};
/** 在线支付的支付商（label 是给用户看的名字）；没配置支付商为 null */
export type PurchaseProvider = { id: string; label: string };
export type PurchaseOptions = { redeem: boolean; online: boolean; provider: PurchaseProvider | null };
export type BillingHistoryItem = {
  id: number | string;
  plan: PlanId;
  months: number;
  source: "redeem" | "admin" | "payment";
  outTradeNo?: string;
  subject?: string;
  itemKind?: "plan" | "trial" | "pack";
  sku?: AddonSku | null;
  grantPoints?: number;
  bonusDays?: number;
  createdAt: number;
};
export type BillingOrderItem = {
  id: string;
  outTradeNo?: string;
  status: OrderStatus;
  amountCents: number | null;
  currency: string;
  plan: PlanId;
  months: number;
  period: PayPeriod | null;
  createdAt: number;
  expiresAt: number | null;
  paidAt: number | null;
  subject?: string;
  itemKind?: "plan" | "trial" | "pack";
  sku?: AddonSku | null;
  grantPoints?: number;
  bonusDays?: number;
};
export type BillingPeriod = { plan: PlanId; periodStart: number; periodEnd: number | null };
export type Billing = {
  plan: PlanId;
  /** 到期时间（毫秒时间戳或秒，由服务器给；见 plans.ts 的 toMillis）；免费版或长期有效为 null */
  periodEnd: number | null;
  /** 当前档到期后依次生效的其他档（老后端没有这个字段） */
  upcoming?: BillingPeriod[];
  /** 当前是免费版且最近有套餐到期时，最近一次到期的是哪一档；其他情况为 null */
  lastExpired?: { plan: PlanId; periodEnd: number } | null;
  /** 当前账号是否还可购买/兑换一次新人 7 天专业体验卡（老后端没有这个字段时按 true） */
  trialEligible?: boolean;
  entitlements: Entitlements;
  usage: { storageBytes: number; projects: number };
  history: BillingHistoryItem[];
  /** 最近的在线支付订单（待支付、已支付、已取消/超时等；老后端没有这个字段） */
  orders?: BillingOrderItem[];
};

export const fetchPlans = () =>
  request<{ plans: PlanInfo[]; packs?: CreditPackInfo[]; trial?: TrialOfferInfo; features?: AiFeatures; purchase: PurchaseOptions; betaMode?: boolean }>("GET", "/api/plans", undefined, { signal: AbortSignal.timeout(10_000) });
/** 读账单。顺手核对全局登录状态里的套餐：管理员调整过、套餐自然到期后两边会不一致，以账单为准。 */
export async function fetchBilling(signal?: AbortSignal): Promise<Billing> {
  const billing = await request<Billing>("GET", "/api/billing", undefined, { signal });
  const known = billing.plan === "free" || billing.plan === "indie" || billing.plan === "pro" || billing.plan === "team";
  if (known && state.user && state.user.plan !== billing.plan) setState({ user: { ...state.user, plan: billing.plan } });
  return billing;
}

export type RedeemResult = {
  plan: PlanId;
  periodEnd: number | null;
  effectivePlan: PlanId;
  itemKind?: "plan" | "trial" | "pack";
  sku?: AddonSku | null;
  points?: number;
  bonusDays?: number;
};

/**
 * 兑换码开通（支持套餐时长卡、新人 7 天体验卡、永久积分加油包）。
 * 成功后把全局登录状态里的用户更新成带生效档的版本。
 */
export async function redeemCode(code: string): Promise<RedeemResult> {
  const result = await request<RedeemResult & { user?: AccountUser }>("POST", "/api/billing/redeem", { code });
  // 老后端没有 effectivePlan：兑换的就是生效的
  const effectivePlan = result.effectivePlan ?? result.plan;
  if (result.user) applyCurrentUser(result.user);
  else if (state.user) setState({ user: normalizeUser({ ...state.user, plan: effectivePlan }), ready: true });
  return {
    plan: result.plan,
    periodEnd: result.periodEnd,
    effectivePlan,
    ...(result.itemKind ? { itemKind: result.itemKind } : {}),
    ...(result.sku !== undefined ? { sku: result.sku } : {}),
    ...(result.points !== undefined ? { points: result.points } : {}),
    ...(result.bonusDays !== undefined ? { bonusDays: result.bonusDays } : {}),
  };
}

/* ---------- 在线购买 ---------- */

export type PaidPlanId = "indie" | "pro" | "team";
export type PayPeriod = "month" | "quarter" | "year";
export type OrderStatus = "pending" | "paid" | "expired" | "amount_mismatch" | "revoked";

/** 去支付的方式：整页跳转，或者动态提交一个表单（由支付商决定）。 */
export type Checkout = { kind: "redirect"; url: string } | { kind: "form"; action: string; method: "POST" | "GET"; fields: Record<string, string> };

export type CheckoutOrder = {
  id: string;
  outTradeNo: string;
  plan: PlanId;
  months: number;
  period: PayPeriod | null;
  amountCents: number;
  currency: string;
  status: OrderStatus;
  expiresAt: number;
  itemKind?: "plan" | "trial" | "pack";
  sku?: AddonSku | null;
  grantPoints?: number;
  bonusDays?: number;
};
export type OrderInfo = {
  id: string;
  plan: PlanId;
  months: number;
  period: PayPeriod | null;
  amountCents: number;
  currency: string;
  status: OrderStatus;
  expiresAt: number | null;
  paidAt: number | null;
  itemKind?: "plan" | "trial" | "pack";
  sku?: AddonSku | null;
  grantPoints?: number;
  bonusDays?: number;
};

/** 套餐下单（需要登录）。成功返回订单和去支付的方式；错误：403 邮箱未验证、400 / 429 / 503 的消息由服务器给出。 */
export const createCheckout = (plan: PaidPlanId, period: PayPeriod, options?: { fresh?: boolean }) =>
  request<{ order: CheckoutOrder; checkout: Checkout }>("POST", "/api/billing/checkout", {
    plan,
    period,
    ...(options?.fresh ? { fresh: true } : {}),
  });

/** 永久积分加油包或新人 7 天专业体验卡下单（需要登录）。 */
export const createPackCheckout = (sku: AddonSku, options?: { fresh?: boolean }) =>
  request<{ order: CheckoutOrder; checkout: Checkout }>("POST", "/api/billing/packs/checkout", {
    sku,
    ...(options?.fresh ? { fresh: true } : {}),
  });

/** 查询当前账号的在线支付订单列表。 */
export const fetchBillingOrders = (signal?: AbortSignal) =>
  request<{ orders: BillingOrderItem[] }>("GET", "/api/billing/orders", undefined, { signal });

/** 查订单（id 就是订单号 outTradeNo）。paid 时可能带着开通的档位、到期时间或到账点数。 */
export const fetchOrder = (id: string) =>
  request<{
    order: OrderInfo;
    plan?: PlanId;
    periodEnd?: number | null;
    itemKind?: "plan" | "trial" | "pack";
    sku?: AddonSku | null;
    grantPoints?: number;
    bonusDays?: number;
  }>("GET", `/api/billing/orders/${encodeURIComponent(id)}`);

/** 取消自己的待支付订单。 */
export const cancelOrder = (id: string) => request<{ order: OrderInfo }>("POST", `/api/billing/orders/${encodeURIComponent(id)}/cancel`, {});

/* ---------- AI 生图 ---------- */

export type AiJobStatus = "queued" | "running" | "done" | "failed";
export type AiJobKind = "generate" | "edit" | "translate" | "layers" | "audio" | "vfx" | "model" | "video" | "vector";
export type AiJob = {
  id: string;
  /** 任务类别。老后端没有这个字段，按 generate 处理 */
  kind?: AiJobKind;
  /** edit 的子任务：reskin | matting | upscale | recolor | button_state；audio 的子类型：sfx | voice | music；其余为 null */
  task?: string | null;
  /** generate 是用户提示词；其余是服务端生成的简短标签 */
  prompt: string;
  transparent: boolean;
  status: AiJobStatus;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  width: number | null;
  height: number | null;
  /** 图片文件已过期被删除，只剩提示词 */
  imageExpired: boolean;
  /** 结果是不是图片 / 音频文件（翻译、拆图层是 none） */
  media?: "image" | "audio" | "none" | "model" | "video" | "vector";
  /** 音频时长（秒）；只有音频任务有，老后端没有这个字段 */
  durationSec?: number | null;
  /** 翻译、拆图层的 JSON 结果，完成后才有 */
  result?: unknown;
  /** 本任务消耗的点数（失败为 0） */
  cost?: number;
};
export type AiFeatures = { videoPrompt?: boolean; generate?: boolean; edit?: boolean; matting?: boolean; layers?: boolean; translate?: boolean; upscale?: boolean; chat?: boolean; audio?: boolean; voice?: boolean; music?: boolean; vfxForge?: boolean };
export type MediaKind = "model" | "video" | "matting" | "upscale" | "vector" | "pixel" | "sprite" | "tileset" | "voice";
export type MediaOffer = {
  id: string; kind: MediaKind; title: string; vendor: string; detail: string; cost: number; paidOnly: boolean; scale?: 2 | 4;
};
export type AiQuota = {
  mediaModels?: MediaOffer[];
  mediaRefundsLeft?: number;
  /** false = 服务端没配置生图（界面保持“壳”的样子） */
  enabled: boolean;
  cost: number;
  size: string;
  /** 每日刷新点数（北京时间自然日清零不累计；老后端没有这个字段） */
  daily?: { limit: number; used: number; remaining: number; resetsAt: number };
  monthly: { limit: number; used: number; remaining: number; resetsAt: number };
  purchased: number;
  available: number;
  budget: { exhausted: boolean };
  /** 各类任务的点数（老后端没有这个字段）；声音三项是单价：音效每 3 秒、配音每 60 字、音乐每 30 秒 */
  costs?: { generate: number; edit: number; layers: number; translate: number; sfxPer3s?: number; voicePer60Chars?: number; musicPer30s?: number; vfxFast?: number; vfxDeep?: number };
  /** 各能力是否已配置可用，未声明的能力按关闭处理 */
  features?: AiFeatures;
  /** 对话条数额度（单独计，不占点数）。老后端没有这个字段，按“没有对话”处理 */
  chat?: ChatQuota;
  /** 适配器返回的可选免费额度 */
  betaFreeImage?: { limit: number; used: number; remaining: number; resetsAt: number };
};
export type ChatQuota = { enabled: boolean; limit: number; used: number; remaining: number; resetsAt: number };
export type AiImageSize = "1024x1024" | "1536x1024" | "1024x1536";

export const fetchAiQuota = (signal?: AbortSignal) => request<AiQuota>("GET", "/api/ai/quota", undefined, { signal });
/** 提交一个生图任务（消耗 1 点）。错误：402 点数不足、429 太频繁或同时进行的任务太多、503 没开通或今日名额已满，消息都由服务器给出。 */
export const createAiImage = (prompt: string, transparent: boolean, extra: { size?: AiImageSize; refs?: string[] } = {}) =>
  request<{ job: AiJob; quota: AiQuota }>("POST", "/api/ai/images", { prompt, transparent, ...(extra.size ? { size: extra.size } : {}), ...(extra.refs && extra.refs.length > 0 ? { refs: extra.refs } : {}) });
export const createAiMedia = (userId: number, offer: MediaOffer, image: string | undefined, prompt: string, extra: string) =>
  request<{ job: AiJob; quota: AiQuota }>("POST", "/api/ai/media", {
    model: offer.id, cost: offer.cost, ...(image ? { image } : {}), ...(prompt ? { prompt } : {}), ...(extra ? { extra } : {}),
  }, { expectedAccount: userId });
export const aiMediaUrl = (id: string) => "/api/ai/jobs/" + encodeURIComponent(id) + "/media";
export const fetchAiJob = (id: string) => request<{ job: AiJob }>("GET", `/api/ai/jobs/${encodeURIComponent(id)}`);
export const listAiJobs = (limit = 20, scope?: "assets") =>
  request<{ jobs: AiJob[] }>("GET", `/api/ai/jobs?limit=${limit}` + (scope ? "&scope=assets" : ""));
/** 生成结果的图片地址（同源，带 Cookie，可以直接给 <img src> 用）。 */
export const aiImageUrl = (id: string) => `/api/ai/jobs/${encodeURIComponent(id)}/image`;
/** 音频结果的地址（同源，带 Cookie，可以直接给 <audio src> 用；MP3）。 */
export const aiAudioUrl = (id: string) => `/api/ai/jobs/${encodeURIComponent(id)}/audio`;

/** 任务结果读取也核对归属。仅在本服务的任务文件路径上发送账号标识。 */
export async function fetchAiResult(url: string, signal?: AbortSignal) {
  if (!/^\/api\/ai\/jobs\/aj_[a-f0-9]{24}\/(?:image|audio|media)$/.test(url)) throw new Error("无效的任务文件地址");
  const response = await fetch(url, { credentials: "same-origin", headers: accountHeaders(), redirect: "error", signal });
  if (response.status === 403) {
    const data = await response.json().catch(() => null);
    if (data?.code === "account_changed") throw new ApiError("登录账号已变化，请用原账号重新打开项目。", 403, data);
  }
  return response;
}

export type VideoPromptActionId = "idle" | "run" | "attack" | "chest" | "vfx" | "custom";
export type VideoPromptBgMode = "green" | "black";
export type VideoReversePromptResult = {
  ok: true;
  action: VideoPromptActionId;
  bgMode: VideoPromptBgMode;
  subjectSummary: string;
  promptZh: string;
  promptEn: string;
  negativeZh: string;
  negativeEn: string;
  loopTip: string;
  chat?: ChatQuota;
};

/** 看图反推可拆帧图生视频中英文提示词（0 生图点数消耗）。 */
export const reverseAiVideoPrompt = (input: {
  image: string;
  action: VideoPromptActionId;
  bgMode: VideoPromptBgMode;
  customHint?: string;
}) => request<VideoReversePromptResult>("POST", "/api/ai/video-prompt", input);

/* ---------- 留言 ---------- */

export type ContactTopic = "product" | "business" | "bug" | "billing" | "team";

export async function sendContact(input: { topic: ContactTopic; name: string; contact: string; message: string; turnstileToken?: string }): Promise<void> {
  await request("POST", "/api/contact", input);
}

/* ---------- 上线通知名单 ---------- */

export type WaitlistTopic = "plan-indie" | "plan-pro" | "plan-team" | "engine-cocos2x" | "engine-unity" | "engine-godot" | "engine-unreal";

const JOINED_KEY = "assetclean.waitlist";

function readJoined(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(JOINED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** 这个浏览器登记过没有（只是为了把按钮显示成“已登记”，名单以服务器为准）。 */
export function useJoined(topic: WaitlistTopic): boolean {
  return useSyncExternalStore(subscribe, () => readJoined().includes(topic));
}

export async function joinWaitlist(topic: WaitlistTopic, email?: string): Promise<void> {
  await request("POST", "/api/waitlist", email ? { topic, email } : { topic });
  try {
    localStorage.setItem(JOINED_KEY, JSON.stringify([...new Set([...readJoined(), topic])]));
  } catch {
    // 隐私模式下写不进去也没关系
  }
  emit();
}

/* ---------- 开发者 API 密钥 & 邀请返点 ---------- */

export type ApiKeySummary = { id: string; name: string; prefix: string; createdAt: number; lastUsedAt: number | null };

export const listApiKeys = () => request<{ keys: ApiKeySummary[] }>("GET", "/api/keys");
export const createApiKey = (name: string) => request<{ key: ApiKeySummary; secret: string }>("POST", "/api/keys", { name });
export const revokeApiKey = (id: string) => request<{ ok: true }>("DELETE", `/api/keys/${encodeURIComponent(id)}`);

export type ReferralSummary = {
  code: string;
  rewardPoints: number;
  maxInvites: number;
  invitedCount: number;
  pendingCount: number;
  earnedPoints: number;
};

export const fetchReferral = (signal?: AbortSignal) => request<ReferralSummary>("GET", "/api/referral", undefined, { signal });
