import { useEffect, useSyncExternalStore } from "react";
import { boot } from "../state/boot";
import {
  fetchPlans,
  useAccount,
  type AiFeatures,
  type Billing,
  type BillingHistoryItem,
  type CreditPackInfo,
  type PayPeriod,
  type PlanId,
  type PlanInfo,
  type PurchaseOptions,
  type TrialOfferInfo,
} from "./api";

const GB = 1024 * 1024 * 1024;
export const DEFAULT_PLANS: PlanInfo[] = [{
  id: "free", name: "社区版", entitlements: { storageBytes: GB, maxVersions: 30, maxProjects: 200 },
  price: { month: null, quarter: null, year: null, currency: "CNY" },
}];
export const DEFAULT_PACKS: CreditPackInfo[] = [];
export const DEFAULT_TRIAL: TrialOfferInfo = {
  id:"trial-pro-7d", name:"不可用", price:null, priceCents:null, currency:"CNY",
  points:0, proDays:0, limitPerUser:0, upgradeCreditNote:"",
};

export type Catalog = {
  plans: PlanInfo[];
  packs: CreditPackInfo[];
  trial: TrialOfferInfo;
  features?: AiFeatures;
  purchase: PurchaseOptions;
  /** true = 服务端开启了内测模式（隐藏充值、套餐、订单等商业化入口） */
  betaMode?: boolean;
  /** true = 来自服务器，false = 默认目录 */
  live: boolean;
};

const FALLBACK: Catalog = {
  plans: DEFAULT_PLANS,
  packs: DEFAULT_PACKS,
  trial: DEFAULT_TRIAL,
  purchase: { redeem: false, online: false, provider: null },
  live: false,
};
let catalog: Catalog = FALLBACK;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

const validCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const validPrice = (value: number | null) => value === null || (Number.isFinite(value) && value >= 0);

function validPlan({ name, price, entitlements }: PlanInfo) {
  return typeof name === "string" && name.trim() && price?.currency === "CNY" &&
    validPrice(price.month) && validPrice(price.quarter) && validPrice(price.year) &&
    entitlements && [entitlements.storageBytes, entitlements.maxVersions, entitlements.maxProjects].every(validCount);
}

export function loadPlans(): Promise<void> {
  loading ??= fetchPlans().then(result => {
    const [plan] = result.plans;
    if (result.betaMode !== true || result.plans.length !== 1 || plan?.id !== "free" || !validPlan(plan) ||
        result.purchase?.redeem !== false || result.purchase.online !== false) {
      throw new Error("Invalid community catalog");
    }
    catalog = { ...FALLBACK, plans: [plan], features: result.features, betaMode: true, live: true };
    for (const listener of listeners) listener();
  }).catch(() => { loading = undefined; });
  return loading;
}

/** 套餐、体验卡与加油包目录：先给默认值，读到服务器的再换成真实的。 */
export function usePlans(): Catalog {
  useEffect(() => {
    void loadPlans();
  }, []);
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => catalog, () => catalog);
}

/** 首帧同步读 HTML；浏览器只在两个接口均确认且有有效公测目录时展示商业入口。 */
export function useReleaseMode(): "pending" | "beta" | "standard" {
  const { features } = useAccount();
  const plans = usePlans();
  if (boot.release === "beta" || features.betaMode || plans.betaMode) return "beta";
  if (boot.release === "public" && features.betaMode === false && plans.live) return "standard";
  return "pending";
}

/** 仅用于限制商业入口，目录未确认前沿用受限界面。 */
export function useBetaMode(): boolean {
  return useReleaseMode() !== "standard";
}

export function planName(id: PlanId, plans: PlanInfo[] = catalog.plans): string {
  return plans.find((plan) => plan.id === id)?.name ?? DEFAULT_PLANS.find((plan) => plan.id === id)?.name ?? "社区版";
}

/* ---------- 格式化 ---------- */

/** 云端空间：1 GB、10 GB、20 GB、512 MB。 */
export function formatQuota(bytes: number): string {
  if (bytes >= GB) {
    const value = bytes / GB;
    return `${Number.isInteger(value) ? value : value.toFixed(1)} GB`;
  }
  const mb = bytes / 1024 / 1024;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export const formatVersions = (count: number) => `${count} 版`;
export const formatProjects = (count: number) => `${count} 个`;
export const formatPoints = (count: number) => `${count} 点`;
export const formatMessages = (count: number) => `${count} 条`;

/**
 * 这一档每月赠送的 AI 点数（AI 创作类功能共用）。老后端没有这个字段（或不是数字）时是 undefined，界面不显示这一项，
 * 免得写出一个并不存在的数字。
 */
export function aiPointsOf(info: PlanInfo | undefined): number | undefined {
  const value = info?.entitlements.aiMonthlyPoints;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 这一档每日刷新的 AI 点数（当日清零不累计）。 */
export function aiDailyPointsOf(info: PlanInfo | undefined): number | undefined {
  const value = info?.entitlements.aiDailyPoints;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 目录里有没有任何一档开通了 AI 点数（全是缺失或 0 就当作后端没开通 AI，相关文案不出现）。 */
export const hasAiPoints = (plans: PlanInfo[]): boolean => plans.some((plan) => (aiPointsOf(plan) ?? 0) > 0);

/** 这一档每月的 AI 对话条数；老后端没有这个字段时是 undefined，界面不显示这一项。 */
export function aiChatOf(info: PlanInfo | undefined): number | undefined {
  const value = info?.entitlements.aiChatMonthly;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 目录里有没有任何一档开通了 AI 对话条数（全是缺失或 0 就当作后端没有对话，相关文案不出现）。 */
export const hasAiChat = (plans: PlanInfo[]): boolean => plans.some((plan) => (aiChatOf(plan) ?? 0) > 0);

/** 服务端是否开通了任何按点数计费的 AI 能力（套餐目录含月度 AI 点数，或服务端 features 任一点数能力为 true）。 */
export function catalogHasAiPoints(info: Pick<Catalog, "plans" | "features">): boolean {
  if (hasAiPoints(info.plans)) return true;
  const f = info.features;
  return Boolean(f?.generate || f?.matting || f?.edit || f?.translate || f?.layers || f?.audio || f?.vfxForge);
}

/** 服务端是否开通了任何 AI 能力（点数能力或对话能力）。 */
export function catalogHasAnyAi(info: Pick<Catalog, "plans" | "features">): boolean {
  return catalogHasAiPoints(info) || hasAiChat(info.plans) || Boolean(info.features?.chat);
}

/** 额度告知文字里的几项：云端空间、历史版本数、云端项目数，加上有的话的每月/每日 AI 点数、每月 AI 对话条数。 */
export function entitlementListText(aiShown: boolean, chatShown: boolean): { count: string; list: string } {
  const items = ["云端空间", "每个项目的历史版本数", "云端项目数", ...(aiShown ? ["每月与每日 AI 点数"] : []), ...(chatShown ? ["每月 AI 对话条数"] : [])];
  const count = ["三", "四", "五"][items.length - 3] ?? "几";
  const head = items.slice(0, -1).join("、");
  return { count: `${count}项额度`, list: `${head}和${items.at(-1)}` };
}

/** 价格：元，整数不带小数，一位小数保留一位（如 ¥9.9 / ¥19.9）；没有就是“即将公布”。 */
export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined) return "即将公布";
  if (Number.isInteger(value)) return `¥${value}`;
  const fixed = value.toFixed(2).replace(/0$/, "");
  return `¥${fixed}`;
}

/** 金额：接口里是分，界面显示成元。整数元不带小数：3900 → ¥39，990 → ¥9.9，3955 → ¥39.55。 */
export function formatCents(cents: number): string {
  return formatPrice(cents / 100);
}

/** 周期：1 个月 / 3 个月 / 12 个月。 */
export const periodMonths = (period: PayPeriod): number => (period === "year" ? 12 : period === "quarter" ? 3 : 1);
export const periodText = (period: PayPeriod): string => `${periodMonths(period)} 个月`;
export const periodUnit = (period: PayPeriod): string => (period === "year" ? "年" : period === "quarter" ? "季" : "月");
export const periodLabel = (period: PayPeriod): string => (period === "year" ? "年卡（365天）" : period === "quarter" ? "季卡（90天）" : "月卡（30天）");

/** 服务器给的时间可能是秒也可能是毫秒，统一成毫秒。 */
export const toMillis = (time: number): number => (time < 1e12 ? time * 1000 : time);

/** YYYY-MM-DD（本地时区）。 */
export function formatDate(time: number): string {
  const date = new Date(toMillis(time));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const SOURCE_LABEL: Record<BillingHistoryItem["source"], string> = { redeem: "兑换码", admin: "人工开通", payment: "在线支付" };

const PLAN_RANK: Record<PlanId, number> = { free: 0, indie: 1, pro: 2, team: 3 };

/**
 * 到期提示：当前是付费档且 7 天内到期；当前是免费版但最近有套餐到期（lastExpired）。
 * 到期后 periodEnd 是 null，所以“已到期”只能看 lastExpired，不能再拿 periodEnd 和当前时间比。
 */
export function expiryNotice(billing: Pick<Billing, "plan" | "periodEnd" | "lastExpired"> | undefined, now = Date.now()): { tone: "warn" | "err"; text: string } | undefined {
  if (!billing) return undefined;
  if (billing.plan === "free") {
    if (!billing.lastExpired) return undefined;
    return { tone: "warn", text: `${planName(billing.lastExpired.plan)}已于 ${formatDate(billing.lastExpired.periodEnd)} 到期，数据保留；超出免费空间时不能再上传新文件。重新购买或兑换即可恢复。` };
  }
  if (billing.periodEnd === null || billing.periodEnd === undefined) return undefined;
  const end = toMillis(billing.periodEnd);
  if (end > now && end - now <= 7 * 24 * 60 * 60 * 1000) return { tone: "warn", text: `套餐将在 ${formatDate(end)} 到期。到期后云端数据仍然保留，但云端空间超出免费版上限时不能再上传新文件。` };
  return undefined;
}

/** 已排好的后续套餐：“团队版到期后回到专业版，有效期至 2028-11-12”。 */
export function upcomingLines(billing: Pick<Billing, "plan" | "upcoming"> | undefined): string[] {
  if (!billing?.upcoming?.length) return [];
  const lines: string[] = [];
  let before = billing.plan;
  for (const item of billing.upcoming) {
    const verb = PLAN_RANK[item.plan] < PLAN_RANK[before] ? "回到" : "切换为";
    lines.push(`${planName(before)}到期后${verb}${planName(item.plan)}${item.periodEnd === null ? "" : `，有效期至 ${formatDate(item.periodEnd)}`}`);
    before = item.plan;
  }
  return lines;
}
