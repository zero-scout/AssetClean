import { openStudio, editionLabel } from "../state/boot";
import { Skeleton } from "@ui";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { quotaHasPoints, useAiQuota } from "../account/ai";
import {
  ApiError,
  accountName,
  cancelOrder,
  changePassword,
  deleteAccount,
  fetchBilling,
  isAbortError,
  isSigningOut,
  listSessions,
  onAccountChange,
  onBeforeSignOut,
  peekUserId,
  revokeOtherSessions,
  revokeSession,
  updateProfile,
  useAccount,
  type AccountSession,
  type AddonSku,
  type Billing,
  type BillingOrderItem,
  type OrderStatus,
  type PayPeriod,
  type PlanId,
} from "../account/api";
import { clearPendingOrder, getPendingOrder } from "../account/pending-order";
import { PayResultBar } from "../account/PayResult";
import {
  DEFAULT_PACKS,
  DEFAULT_TRIAL,
  expiryNotice,
  formatCents,
  formatDate,
  formatProjects,
  formatQuota,
  formatVersions,
  planName,
  SOURCE_LABEL,
  toMillis,
  upcomingLines,
  useBetaMode,
  usePlans,
  useReleaseMode,
  type Catalog,
} from "../account/plans";
import { RedeemDialog } from "../account/redeem";
import { formatBytes } from "../cloud/api";
import { deviceLabel, formatLoginTime } from "../account/devices";
import { ResendVerifyButton } from "../account/ResendVerify";
import { unlinkAllLocal } from "../cloud/sync";
import { copyText } from "../shell/clipboard";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";
import { SignOutButton } from "../account/LoginDialog";
import "./account.css";

/* ==========================================================================
   设置 → 个人资料、我的订单、套餐、修改密码、登录设备、注销账号。
   这一块只在打开设置页且已登录时才加载。
   ========================================================================== */

const reason = (problem: unknown, fallback: string) => (problem instanceof ApiError || problem instanceof Error ? problem.message : fallback);

export type BillingState =
  | { state: "loading" }
  | { state: "ready"; data: Billing }
  | { state: "error"; message: string };

export type OrderTitleItem = {
  subject?: string | null;
  itemKind?: "plan" | "trial" | "pack";
  sku?: AddonSku | string | null;
  plan: PlanId;
  months: number;
  period?: PayPeriod | null;
  grantPoints?: number;
  bonusDays?: number;
};

const PACK_FALLBACK_NAMES: Record<string, { name: string; points: number }> = {
  "pack-100": { name: "轻量加油包", points: 100 },
  "pack-500": { name: "主力加油包", points: 500 },
  "pack-2000": { name: "重度加油包", points: 2000 },
};

const ORDER_PERIOD_LABEL: Record<PayPeriod, string> = {
  month: "月卡",
  quarter: "季卡",
  year: "年卡",
};

export const ORDER_STATUS_META: Record<OrderStatus, { label: string; tone: "warn" | "ok" | "muted" | "err" }> = {
  pending: { label: "待支付", tone: "warn" },
  paid: { label: "已支付", tone: "ok" },
  expired: { label: "已取消 / 已超时", tone: "muted" },
  amount_mismatch: { label: "金额异常", tone: "err" },
  revoked: { label: "已撤销", tone: "muted" },
};

/** 订单与开通记录的人类可读商品标题：优先使用后端 subject，杜绝加油包/体验卡显示“免费版 · 0 个月”。 */
export function orderItemTitle(
  item: OrderTitleItem,
  catalog?: Pick<Catalog, "plans" | "packs" | "trial">,
): string {
  const subject = typeof item.subject === "string" ? item.subject.trim() : "";
  if (subject) return subject;

  const sku = typeof item.sku === "string" ? item.sku.trim() : "";
  if (item.itemKind === "trial" || sku === "trial-pro-7d") {
    return catalog?.trial?.name || DEFAULT_TRIAL.name;
  }

  const isPack =
    item.itemKind === "pack" ||
    sku.startsWith("pack-") ||
    ((item.grantPoints ?? 0) > 0 && item.months <= 0);
  if (isPack) {
    const packs = catalog?.packs ?? DEFAULT_PACKS;
    const matched = sku ? packs.find((pack) => pack.id === sku) : undefined;
    const fallback = sku ? PACK_FALLBACK_NAMES[sku] : undefined;
    const baseName = matched?.name || fallback?.name || "积分加油包";
    const points =
      typeof item.grantPoints === "number" && item.grantPoints > 0
        ? item.grantPoints
        : matched?.points ?? fallback?.points ?? 0;
    if (points > 0 && !baseName.includes("点")) {
      return `${baseName}（${points.toLocaleString("zh-CN")} 点）`;
    }
    return baseName;
  }

  const name = planName(item.plan, catalog?.plans);
  if (item.period && ORDER_PERIOD_LABEL[item.period]) {
    return `${name} · ${ORDER_PERIOD_LABEL[item.period]}`;
  }
  if (item.months >= 12 && item.months % 12 === 0) {
    return `${name} · ${item.months / 12} 年`;
  }
  if (item.months > 0) {
    return `${name} · ${item.months} 个月`;
  }
  if ((item.bonusDays ?? 0) > 0) {
    return `${name} · ${item.bonusDays} 天`;
  }
  return name;
}

/** 订单创建时间（YYYY-MM-DD HH:mm，本地时区）。 */
export function formatOrderTime(time: number): string {
  const date = new Date(toMillis(time));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function Note({ tone, children }: { tone: "ok" | "err" | "warn" | "info"; children: string }) {
  return <p className={`acs-note ${tone}`} role={tone === "err" ? "alert" : "status"}>{children}</p>;
}

/** 个人资料、我的订单、套餐、修改密码、登录设备。 */
export function AccountSettings({ onPlans, orderId, onOrder }: { /** 打开套餐对话框（对比各档） */ onPlans: () => void; /** 正在确认支付结果的订单号（从支付页回来，或点了“查看结果”） */ orderId?: string; onOrder: (id: string | undefined) => void }) {
  const { user } = useAccount();
  const catalog = usePlans();
  const betaMode = useBetaMode();
  // 订单到了终态：账单、订单列表、开通记录都重新读一遍
  const [settled, setSettled] = useState(0);
  const [billing, setBilling] = useState<BillingState>({ state: "loading" });
  const [pending, setPending] = useState(getPendingOrder);
  const billingAbortRef = useRef<AbortController | null>(null);
  const userId = user?.id;
  const plan = user?.plan;

  const loadBilling = useCallback(() => {
    billingAbortRef.current?.abort();
    if (isSigningOut() || peekUserId() === null) return;
    const controller = new AbortController();
    billingAbortRef.current = controller;
    fetchBilling(controller.signal).then(
      (data) => {
        if (controller.signal.aborted || isSigningOut()) return;
        setBilling({ state: "ready", data });
      },
      (problem: unknown) => {
        if (controller.signal.aborted || isAbortError(problem) || isSigningOut() || peekUserId() === null) return;
        if (problem instanceof ApiError && problem.status === 401 && isSigningOut()) return;
        setBilling({ state: "error", message: reason(problem, "读取失败，请稍后再试") });
      },
    );
  }, []);

  // 套餐变了（兑换成功、别处开通）就重新读；卸载或退出登录时立即中止在途请求，避免竞态 401 报错闪现
  useEffect(() => {
    if (userId === undefined) return;
    loadBilling();
    const abort = () => billingAbortRef.current?.abort();
    const offBefore = onBeforeSignOut(abort);
    const offChange = onAccountChange((nextUser) => {
      if (!nextUser) abort();
    });
    return () => {
      abort();
      offBefore();
      offChange();
    };
  }, [loadBilling, userId, plan, settled]);

  useEffect(() => setPending(getPendingOrder()), [settled, orderId]);

  const onSettled = useCallback(() => {
    setPending(getPendingOrder());
    setSettled((value) => value + 1);
  }, []);

  const handleReload = useCallback(() => {
    setPending(getPendingOrder());
    loadBilling();
  }, [loadBilling]);

  const handleCanceled = useCallback(
    (canceledId: string) => {
      if (orderId === canceledId) onOrder(undefined);
    },
    [orderId, onOrder],
  );

  return (
    <>
      {!betaMode && orderId && <PayResultBar key={orderId} orderId={orderId} onClose={() => onOrder(undefined)} onSettled={onSettled} />}
      <ProfileCard />
      {!betaMode && (
        <OrdersCard
          billing={billing}
          catalog={catalog}
          checking={orderId}
          fallbackPending={pending}
          onCheck={onOrder}
          onCanceled={handleCanceled}
          onPlans={onPlans}
          onReload={() => {
            if (billing.state === "error") setBilling({ state: "loading" });
            handleReload();
          }}
        />
      )}
      <PlanCard
        billing={billing}
        onPlans={onPlans}
        onReload={() => {
          if (billing.state === "error") setBilling({ state: "loading" });
          handleReload();
        }}
      />
      <PasswordCard />
      <SessionsCard />
    </>
  );
}

function ProfileCard() {
  const { user, features } = useAccount();
  const [name, setName] = useState(user?.displayName ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string }>();
  useEffect(() => {
    setName(user?.displayName ?? "");
  }, [user?.id, user?.displayName]);
  if (!user) return null;
  const trimmed = name.trim();
  // 允许清空：清空后服务器清除昵称，界面显示邮箱前缀
  const changed = trimmed !== (user.displayName ?? "");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed) return;
    setBusy(true);
    setNote(undefined);
    try {
      await updateProfile(trimmed);
      setName(trimmed);
      setNote({ tone: "ok", text: trimmed === "" ? "昵称已清除，现在显示邮箱前缀。" : "昵称已保存。" });
    } catch (problem) {
      setNote({ tone: "err", text: reason(problem, "保存失败，请稍后再试") });
    } finally {
      setBusy(false);
    }
  };
  // 服务器不能发信时没有“验证”这回事，不显示状态，免得误导
  const showVerify = features.mail || user.emailVerified;
  return (
    <section className="settings-card">
      <h3>个人资料</h3>
      <div className="setting-row">
        <div>
          <strong>邮箱</strong>
          <span>{user.email}</span>
        </div>
        <div className="acs-side">
          {showVerify && (user.emailVerified
            ? <span className="acs-badge ok"><Icon name="check" size={12} />已验证</span>
            : <><span className="acs-badge warn">未验证</span><ResendVerifyButton /></>)}
        </div>
      </div>
      <form className="setting-row acs-stack" onSubmit={save}>
        <div>
          <strong>昵称</strong>
          <span>显示在侧栏、共享成员列表和云端版本记录里，当前为“{accountName(user)}”</span>
        </div>
        <div className="acs-inline">
          <input className="acs-input" value={name} maxLength={40} placeholder="留空则显示邮箱前缀" aria-label="昵称" onChange={(event) => { setName(event.target.value); setNote(undefined); }} />
          <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !changed}>{busy ? "正在保存…" : "保存"}</button>
        </div>
      </form>
      {note && <Note tone={note.tone}>{note.text}</Note>}
      <div className="setting-row">
        <div>
          <strong>退出登录</strong>
          <span>只退出这台设备</span>
        </div>
        <SignOutButton />
      </div>
    </section>
  );
}

/** 我的订单卡片：展示服务端数据库中的在线支付订单（老后端优雅降级到 sessionStorage 待确认单号），默认折叠已取消/超时噪音记录。 */
export function OrdersCard({
  billing,
  catalog,
  checking,
  fallbackPending,
  defaultShowExpired = false,
  onCheck,
  onCanceled,
  onPlans,
  onReload,
}: {
  billing: BillingState;
  catalog?: Pick<Catalog, "plans" | "packs" | "trial">;
  checking?: string;
  fallbackPending?: string;
  /** 默认收起已取消/超时订单（仅测试或特定入口可显式展开） */
  defaultShowExpired?: boolean;
  onCheck: (id: string) => void;
  onCanceled?: (id: string) => void;
  onPlans: () => void;
  onReload: () => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const [cancelingId, setCancelingId] = useState<string>();
  const [copiedId, setCopiedId] = useState<string>();
  const [showExpired, setShowExpired] = useState(defaultShowExpired);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string }>();

  useEffect(() => {
    const scrollIfTargeted = () => {
      if (typeof window === "undefined" || window.location.hash !== "#orders") return;
      sectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    };
    scrollIfTargeted();
    if (typeof window !== "undefined") {
      window.addEventListener("hashchange", scrollIfTargeted);
      return () => window.removeEventListener("hashchange", scrollIfTargeted);
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const data = billing.state === "ready" ? billing.data : undefined;
  const orders: BillingOrderItem[] = data
    ? Array.isArray(data.orders)
      ? data.orders
      : fallbackPending
        ? [
            {
              id: fallbackPending,
              outTradeNo: fallbackPending,
              status: "pending",
              amountCents: null,
              currency: "CNY",
              plan: "free",
              months: 0,
              period: null,
              createdAt: 0,
              expiresAt: null,
              paidAt: null,
              subject: "待确认的在线订单",
            },
          ]
        : []
    : [];

  const activeOrders = orders.filter((order) => order.status !== "expired");
  const expiredOrders = orders.filter((order) => order.status === "expired");

  const handleCancel = (orderNo: string) => {
    setCancelingId(orderNo);
    setNote(undefined);
    void cancelOrder(orderNo)
      .then(
        () => {
          clearPendingOrder(orderNo);
          onCanceled?.(orderNo);
          setNote({ tone: "ok", text: `订单 ${orderNo} 已取消。` });
          onReload();
        },
        (problem: unknown) => {
          setNote({ tone: "err", text: reason(problem, "取消订单失败，请稍后再试") });
          onReload();
        },
      )
      .finally(() => setCancelingId(undefined));
  };

  const renderOrderRow = (order: BillingOrderItem) => {
    const orderNo = order.outTradeNo || order.id;
    const status = ORDER_STATUS_META[order.status] ?? { label: order.status, tone: "muted" as const };
    const title = orderItemTitle(order, catalog);
    const amountText = order.amountCents != null ? formatCents(order.amountCents) : null;
    const isCanceling = cancelingId === orderNo;
    return (
      <li key={orderNo} className={order.status === "expired" ? "acs-order-row is-expired" : "acs-order-row"}>
        <div className="acs-order-main">
          <div className="acs-order-head">
            <strong className="acs-order-title">{title}</strong>
            <span className={`acs-badge ${status.tone}`}>{status.label}</span>
          </div>
          <div className="acs-order-meta">
            <span className="acs-order-no">
              订单号 <code className="acs-order-code">{orderNo}</code>
              <button
                type="button"
                className="link-btn acs-order-copy"
                onClick={() => void copyText(orderNo).then((ok) => ok && setCopiedId(orderNo))}
              >
                {copiedId === orderNo ? "已复制" : "复制"}
              </button>
            </span>
            {order.createdAt > 0 && <time className="acs-order-time">{formatOrderTime(order.createdAt)}</time>}
          </div>
        </div>
        <div className="acs-order-side">
          {amountText && <span className="acs-order-amount">{amountText}</span>}
          <div className="acs-order-actions">
            {order.status === "pending" && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={cancelingId !== undefined || checking === orderNo}
                  onClick={() => onCheck(orderNo)}
                >
                  查看结果
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={cancelingId !== undefined}
                  onClick={() => handleCancel(orderNo)}
                >
                  {isCanceling ? "正在取消…" : "取消订单"}
                </button>
              </>
            )}
            {order.status === "expired" && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onPlans}>
                重新下单
              </button>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <section id="orders" ref={sectionRef} className="settings-card">
      <h3>我的订单</h3>
      {billing.state === "loading" && <Skeleton variant="list" count={2} />}
      {billing.state === "error" && (
        <div className="setting-row">
          <div>
            <strong>没能读取订单记录</strong>
            <span>{billing.message}</span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onReload}>重试</button>
        </div>
      )}
      {data && orders.length === 0 && (
        <div className="setting-row">
          <div>
            <strong>暂无在线订单</strong>
            <span>购买会员套餐、体验卡或积分加油包后，订单进度与历史记录会显示在这里</span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onPlans}>看看套餐</button>
        </div>
      )}
      {data && orders.length > 0 && (
        <>
          {activeOrders.length > 0 ? (
            <ul className="acs-orders" aria-label="在线订单列表">
              {activeOrders.map(renderOrderRow)}
            </ul>
          ) : (
            expiredOrders.length > 0 && !showExpired && (
              <div className="setting-row acs-orders-empty-active">
                <div>
                  <strong>暂无进行中或已支付订单</strong>
                  <span>已取消或超时的历史记录已自动收起</span>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onPlans}>看看套餐</button>
              </div>
            )
          )}
          {expiredOrders.length > 0 && (
            <div className={activeOrders.length > 0 ? "acs-orders-expired-wrap has-active" : "acs-orders-expired-wrap"}>
              <button
                type="button"
                className="acs-orders-toggle"
                aria-expanded={showExpired}
                onClick={() => setShowExpired((value) => !value)}
              >
                <Icon name="chevronDown" size={14} className={showExpired ? "acs-orders-chevron open" : "acs-orders-chevron"} />
                <span>{showExpired ? "收起已取消 / 超时订单" : `展开已取消 / 超时订单（${expiredOrders.length}）`}</span>
              </button>
              {showExpired && (
                <ul className="acs-orders acs-orders-expired" aria-label="已取消或超时订单列表">
                  {expiredOrders.map(renderOrderRow)}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      {note && <Note tone={note.tone}>{note.text}</Note>}
    </section>
  );
}

export function PlanCard({ billing, onPlans, onReload }: { billing: BillingState; onPlans: () => void; onReload: () => void }) {
  const { user } = useAccount();
  const catalog = usePlans();
  const mode = useReleaseMode();
  const aiQuota = useAiQuota(true);
  const [redeem, setRedeem] = useState(false);
  if (!user) return null;

  const data = billing.state === "ready" ? billing.data : undefined;
  const current = data?.plan ?? user.plan;
  const notice = expiryNotice(data);
  const upcoming = upcomingLines(data);
  const limits = data?.entitlements ?? catalog.plans.find((item) => item.id === current)?.entitlements;
  const aiPercent = aiQuota && aiQuota.monthly.limit > 0 ? Math.min(100, Math.round((aiQuota.monthly.used / aiQuota.monthly.limit) * 100)) : 0;
  const purchasedPoints = aiQuota?.purchased ?? 0;
  const chat = aiQuota?.chat;
  const chatPercent = chat && chat.limit > 0 ? Math.min(100, Math.round((chat.used / chat.limit) * 100)) : 0;
  const percent = data && data.entitlements.storageBytes > 0 ? Math.min(100, Math.round((data.usage.storageBytes / data.entitlements.storageBytes) * 100)) : 0;

  if (mode !== "standard") {
    const daily = aiQuota?.daily;
    const dailyPercent = daily && daily.limit > 0 ? Math.min(100, Math.round((daily.used / daily.limit) * 100)) : 0;
    return (
      <section className="settings-card">
        <h3>{mode === "beta" && !openStudio ? "内测体验额度" : "使用额度"}</h3>
        {mode === "beta" && <div className="setting-row">
          <div><strong>当前阶段</strong><span>{openStudio ? editionLabel : "封闭内测"} · 本地项目不扣点，云端功能以当前账号可用范围为准。</span></div>
        </div>}
        {billing.state === "loading" && <Skeleton variant="list" count={2} />}
        {billing.state === "error" && (
          <div className="setting-row">
            <div><strong>没能读取云端用量</strong><span>{billing.message}</span></div>
            <button className="btn btn-ghost btn-sm" onClick={onReload}>重试</button>
          </div>
        )}
        {data && (
          <>
            <div className="setting-row">
              <div className="acs-meter">
                <div className="acs-meter-top"><strong>云端空间</strong><span>{formatBytes(data.usage.storageBytes)} / {formatQuota(data.entitlements.storageBytes)}</span></div>
                <div className={`acs-meter-bar ${percent >= 95 ? "full" : ""}`} role="progressbar" aria-label="云端空间用量" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></div>
              </div>
            </div>
            <div className="setting-row">
              <div><strong>云端项目</strong><span>已有 {data.usage.projects} 个，上限 {formatProjects(data.entitlements.maxProjects)}</span></div>
            </div>
          </>
        )}
        {quotaHasPoints(aiQuota) && (
          <>
            {daily && daily.limit > 0 && (
              <div className="setting-row">
                <div className="acs-meter">
                  <div className="acs-meter-top"><strong>今日免费 AI 额度</strong><span>已用 {daily.used} / {daily.limit} 点</span></div>
                  <div className={`acs-meter-bar ${daily.used >= daily.limit ? "full" : ""}`} role="progressbar" aria-label="今日免费 AI 额度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={dailyPercent}><i style={{ width: `${dailyPercent}%` }} /></div>
                  <span className="acs-meter-note">可用额度、扣退与刷新周期以本站部署者的说明为准。</span>
                </div>
              </div>
            )}
            {aiQuota.monthly.limit > 0 ? (
            <div className="setting-row">
              <div className="acs-meter">
                <div className="acs-meter-top"><strong>本月基础 AI 额度</strong><span>已用 {aiQuota.monthly.used} / {aiQuota.monthly.limit} 点</span></div>
                <div className={`acs-meter-bar ${aiQuota.monthly.limit > 0 && aiQuota.monthly.used >= aiQuota.monthly.limit ? "full" : ""}`} role="progressbar" aria-label="本月基础 AI 额度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={aiPercent}><i style={{ width: `${aiPercent}%` }} /></div>
                <span className="acs-meter-note">可用额度、扣退与刷新周期以本站部署者的说明为准。</span>
              </div>
            </div>
            ) : (
              <div className="setting-row"><div><strong>可用 AI 额度</strong><span>{aiQuota.available} 点</span></div></div>
            )}
            {purchasedPoints > 0 && (
              <div className="setting-row">
                <div><strong>{mode === "beta" && !openStudio ? "额外内测加赠额度" : "额外额度"}</strong><span>{purchasedPoints.toLocaleString("zh-CN")} 点，基础额度用完后自动使用</span></div>
              </div>
            )}
          </>
        )}
        {chat?.enabled && (
          <div className="setting-row">
            <div className="acs-meter">
              <div className="acs-meter-top"><strong>AI 对话额度</strong><span>已用 {chat.used} / {chat.limit} 条</span></div>
              <div className={`acs-meter-bar ${chat.limit > 0 && chat.used >= chat.limit ? "full" : ""}`} role="progressbar" aria-label="AI 对话条数" aria-valuemin={0} aria-valuemax={100} aria-valuenow={chatPercent}><i style={{ width: `${chatPercent}%` }} /></div>
              <span className="acs-meter-note">可用额度、扣退与刷新周期以本站部署者的说明为准。</span>
            </div>
          </div>
        )}
      </section>
    );
  }
  return (
    <section className="settings-card">
      <h3>套餐</h3>
      <div className="setting-row">
        <div><strong>当前套餐</strong><span>{planName(current, catalog.plans)}{current === "free" ? " · 本地项目不限数量，云端项目有空间上限" : ""}</span></div>
        <button className="btn btn-ghost btn-sm" onClick={onPlans}><Icon name="crown" size={14} />看看套餐</button>
      </div>
      {current !== "free" && data?.periodEnd != null && (
        <div className="setting-row">
          <div><strong>到期日</strong><span>{formatDate(data.periodEnd)}</span></div>
        </div>
      )}
      {upcoming.map((line) => <Note key={line} tone="info">{line}</Note>)}
      {notice && <Note tone={notice.tone}>{notice.text}</Note>}
      {billing.state === "loading" && <Skeleton variant="list" count={2} />}
      {billing.state === "error" && (
        <div className="setting-row">
          <div><strong>没能读取用量和开通记录</strong><span>{billing.message}</span></div>
          <button className="btn btn-ghost btn-sm" onClick={onReload}>重试</button>
        </div>
      )}
      {data && (
        <>
          <div className="setting-row">
            <div className="acs-meter">
              <div className="acs-meter-top"><strong>云端空间</strong><span>{formatBytes(data.usage.storageBytes)} / {formatQuota(data.entitlements.storageBytes)}</span></div>
              <div className={`acs-meter-bar ${percent >= 95 ? "full" : ""}`} role="progressbar" aria-label="云端空间用量" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></div>
            </div>
          </div>
          <div className="setting-row">
            <div><strong>云端项目</strong><span>已有 {data.usage.projects} 个，上限 {formatProjects(data.entitlements.maxProjects)}</span></div>
          </div>
        </>
      )}
      {limits && (
        <div className="setting-row">
          <div><strong>每个项目的历史版本</strong><span>最多保留 {formatVersions(limits.maxVersions)}</span></div>
        </div>
      )}
      {quotaHasPoints(aiQuota) ? (
        <>
          <div className="setting-row">
            <div className="acs-meter">
              <div className="acs-meter-top"><strong>AI 点数</strong><span>本月已用 {aiQuota.monthly.used} / {aiQuota.monthly.limit}</span></div>
              <div className={`acs-meter-bar ${aiQuota.monthly.limit > 0 && aiQuota.monthly.used >= aiQuota.monthly.limit ? "full" : ""}`} role="progressbar" aria-label="本月 AI 点数用量" aria-valuemin={0} aria-valuemax={100} aria-valuenow={aiPercent}><i style={{ width: `${aiPercent}%` }} /></div>
              <span className="acs-meter-note">可用额度、扣退与刷新周期以本站部署者的说明为准。</span>
            </div>
          </div>
          <div className="setting-row">
            <div><strong>已购永久点数</strong><span>{purchasedPoints.toLocaleString("zh-CN")} 点，永不过期；月度点数用完后使用</span></div>
          </div>
        </>
      ) : purchasedPoints > 0 ? (
        <div className="setting-row">
          <div><strong>已购永久点数</strong><span>{purchasedPoints.toLocaleString("zh-CN")} 点，永不过期</span></div>
        </div>
      ) : null}
      {chat?.enabled && (
        <div className="setting-row">
          <div className="acs-meter">
            <div className="acs-meter-top"><strong>AI 对话</strong><span>已用 {chat.used} / {chat.limit} 条</span></div>
            <div className={`acs-meter-bar ${chat.limit > 0 && chat.used >= chat.limit ? "full" : ""}`} role="progressbar" aria-label="AI 对话条数" aria-valuemin={0} aria-valuemax={100} aria-valuenow={chatPercent}><i style={{ width: `${chatPercent}%` }} /></div>
            <span className="acs-meter-note">可用额度、扣退与刷新周期以本站部署者的说明为准。</span>
          </div>
        </div>
      )}
      <div className="setting-row">
        <div><strong>兑换码</strong><span>{catalog.purchase.online ? "输入兑换码开通专业版或团队版；也可以在“看看套餐”里在线购买" : "输入兑换码开通专业版或团队版；在线支付尚未开放"}</span></div>
        <button className="btn btn-ghost btn-sm" onClick={() => setRedeem(true)}>输入兑换码</button>
      </div>
      {data && (
        <div className="acs-history">
          <strong>开通记录</strong>
          {data.history.length === 0 ? (
            <span className="acs-history-empty">暂无开通记录</span>
          ) : (
            <ul>
              {data.history.map((item) => {
                const title = orderItemTitle(item, catalog);
                const bonusText = item.itemKind === "pack" && (item.bonusDays ?? 0) > 0 ? ` · 赠 ${item.bonusDays} 天专业版` : "";
                return (
                  <li key={item.id}>
                    <time>{formatDate(item.createdAt)}</time>
                    <span className="acs-history-item">{title}{bonusText}</span>
                    <span className="acs-history-source">{SOURCE_LABEL[item.source] ?? item.source}{item.outTradeNo ? ` · 订单 ${item.outTradeNo}` : ""}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {redeem && <RedeemDialog onClose={() => setRedeem(false)} onRedeemed={onReload} />}
    </section>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string }>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next.length < 8) return setNote({ tone: "err", text: "新密码至少 8 位" });
    if (next !== again) return setNote({ tone: "err", text: "两次输入的新密码不一致" });
    if (next === current) return setNote({ tone: "err", text: "新密码不能和当前密码相同" });
    setBusy(true);
    setNote(undefined);
    try {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setAgain("");
      setNote({ tone: "ok", text: "密码已修改，其他设备已退出登录。" });
    } catch (problem) {
      const text = problem instanceof ApiError && problem.status === 401 ? "当前密码不对" : problem instanceof ApiError && problem.status === 429 ? "尝试次数太多，请稍后再试" : reason(problem, "修改失败，请稍后再试");
      setNote({ tone: "err", text });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-card">
      <h3>修改密码</h3>
      <form className="acs-form" onSubmit={submit}>
        <label className="acs-field"><span>当前密码</span><input className="acs-input" type="password" required autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} /></label>
        <label className="acs-field"><span>新密码</span><input className="acs-input" type="password" required autoComplete="new-password" placeholder="至少 8 位" value={next} onChange={(event) => setNext(event.target.value)} /></label>
        <label className="acs-field"><span>确认新密码</span><input className="acs-input" type="password" required autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} /></label>
        {note && <Note tone={note.tone}>{note.text}</Note>}
        <div><button className="btn btn-primary btn-sm" type="submit" disabled={busy}>{busy ? "正在修改…" : "修改密码"}</button></div>
      </form>
    </section>
  );
}

type Sessions = { state: "loading" } | { state: "ready"; list: AccountSession[] } | { state: "error"; message: string };

function SessionsCard() {
  const { user } = useAccount();
  const userId = user?.id;
  const [sessions, setSessions] = useState<Sessions>({ state: "loading" });
  const [working, setWorking] = useState<string>();
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string }>();
  const sessionsAbortRef = useRef<AbortController | null>(null);
  const load = useCallback(() => {
    sessionsAbortRef.current?.abort();
    if (isSigningOut() || peekUserId() === null) return;
    const controller = new AbortController();
    sessionsAbortRef.current = controller;
    listSessions(controller.signal).then(
      (result) => {
        if (controller.signal.aborted || isSigningOut()) return;
        setSessions({ state: "ready", list: result.sessions });
      },
      (problem: unknown) => {
        if (controller.signal.aborted || isAbortError(problem) || isSigningOut() || peekUserId() === null) return;
        setSessions({ state: "error", message: reason(problem, "读取失败，请稍后再试") });
      },
    );
  }, []);
  useEffect(() => {
    if (userId === undefined) return;
    load();
    const abort = () => sessionsAbortRef.current?.abort();
    const offBefore = onBeforeSignOut(abort);
    const offChange = onAccountChange((nextUser) => {
      if (!nextUser) abort();
    });
    return () => {
      abort();
      offBefore();
      offChange();
    };
  }, [load, userId]);

  const act = async (key: string, run: () => Promise<unknown>, done: string) => {
    setWorking(key);
    setNote(undefined);
    try {
      await run();
      setNote({ tone: "ok", text: done });
      load();
    } catch (problem) {
      setNote({ tone: "err", text: reason(problem, "操作失败，请稍后再试") });
    } finally {
      setWorking(undefined);
    }
  };

  const others = sessions.state === "ready" ? sessions.list.filter((item) => !item.current) : [];
  return (
    <section className="settings-card">
      <h3>登录设备</h3>
      {sessions.state === "loading" && <Skeleton variant="list" count={2} />}
      {sessions.state === "error" && (
        <div className="setting-row">
          <div><strong>没能读取登录设备</strong><span>{sessions.message}</span></div>
          <button className="btn btn-ghost btn-sm" onClick={() => { setSessions({ state: "loading" }); load(); }}>重试</button>
        </div>
      )}
      {sessions.state === "ready" && sessions.list.map((item) => (
        <div key={item.id} className="setting-row">
          <div>
            <strong>{deviceLabel(item.userAgent)}{item.current && <span className="acs-badge">当前设备</span>}</strong>
            <span>登录于 {formatLoginTime(item.createdAt)}</span>
          </div>
          {!item.current && (
            <button className="btn btn-ghost btn-sm" disabled={working !== undefined} onClick={() => void act(item.id, () => revokeSession(item.id), "已退出该设备。")}>
              {working === item.id ? "正在退出…" : "退出该设备"}
            </button>
          )}
        </div>
      ))}
      {sessions.state === "ready" && others.length > 0 && (
        <div className="setting-row">
          <div><strong>退出其他全部设备</strong><span>只保留这台设备的登录</span></div>
          <button className="btn btn-ghost btn-sm" disabled={working !== undefined} onClick={() => void act("others", revokeOtherSessions, "其他设备已退出登录。")}>
            {working === "others" ? "正在退出…" : "全部退出"}
          </button>
        </div>
      )}
      {note && <Note tone={note.tone}>{note.text}</Note>}
    </section>
  );
}

/** 设置页最下方的危险区：注销账号。 */
export function AccountDanger({ onDeleted }: { /** 注销完成、本机云端关联清掉之后（刷新项目列表用） */ onDeleted?: () => void }) {
  const { user } = useAccount();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <section className="settings-card acs-danger">
      <h3>危险操作</h3>
      <div className="setting-row">
        <div>
          <strong>注销账号</strong>
          <span>注销会删除账号和所属云端项目，保留本机项目。联系表单的留言需另向部署者申请删除。</span>
        </div>
        <button className="btn btn-ghost btn-sm danger" onClick={() => setOpen(true)}>注销账号</button>
      </div>
      {open && <DeleteDialog email={user.email} onClose={() => setOpen(false)} onDeleted={onDeleted} />}
    </section>
  );
}

function DeleteDialog({ email, onClose, onDeleted }: { email: string; onClose: () => void; onDeleted?: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const deletedAccountId = peekUserId();
    try {
      await deleteAccount(password);
    } catch (problem) {
      setError(problem instanceof ApiError && problem.status === 401 ? "密码不对" : reason(problem, "注销失败，请稍后再试"));
      setBusy(false);
      return;
    }
    // 云端的东西已经没了：仅把被注销账号自己的本机云副本改回“仅本机”，不碰同浏览器其他账号的云端关联
    await unlinkAllLocal(deletedAccountId).catch(() => undefined);
    onDeleted?.();
    onClose();
  };
  return (
    <Dialog title="注销账号" icon="alert" onClose={busy ? () => undefined : onClose} width={460}>
      <form className="acs-delete" onSubmit={submit}>
        <p>将永久注销账号 {email}，以下内容会被删除，无法恢复：</p>
        <ul>
          <li>账号本身和全部登录设备</li>
          <li>你的所有云端项目，以及它们的历史版本和文件</li>
          <li>共享关系：别人对你项目的访问，以及你加入的其他人的项目</li>
        </ul>
        <p>这台电脑浏览器里的本地项目不受影响，会保留为“仅本机”项目。</p>
        <label className="acs-field"><span>输入密码确认</span><input className="acs-input" type="password" required autoFocus autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {error && <Note tone="err">{error}</Note>}
        <div className="acs-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className="btn btn-ghost danger" disabled={busy || password === ""}>{busy ? "正在注销…" : "永久注销"}</button>
        </div>
      </form>
    </Dialog>
  );
}
