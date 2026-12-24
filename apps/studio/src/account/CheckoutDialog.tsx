import { useEffect, useRef, useState } from "react";
import { Dialog } from "../shell/Dialog";
import { navigateTo } from "../router";
import { Icon } from "../ui/Icon";
import {
  ApiError,
  UNVERIFIED,
  createCheckout,
  createPackCheckout,
  useAccount,
  type AddonSku,
  type Checkout,
  type PaidPlanId,
  type PayPeriod,
} from "./api";
import { setPendingOrder } from "./pending-order";
import { aiChatOf, aiPointsOf, entitlementListText, formatPrice, periodLabel, periodText, planName, usePlans } from "./plans";
import { ResendVerifyButton } from "./ResendVerify";
import "./checkout.css";

/* ==========================================================================
   结算确认对话框：官网套餐页和工作台套餐对话框共用（通过 checkout.tsx 按需加载，不进首屏包）。
   支持三类商品：
   - plan：独立版 / 专业版 / 团队版 时长卡（月 / 季 / 年，一次性买断、绝无隐藏自动续费）；
   - trial：新人 7 天专业体验卡（¥9.9，50 永久点数 + 7 天专业版权益，每账号限 1 次）；
   - pack：永久积分加油包（100 / 500 / 2,000 点永不过期 + 可选赠送专业版优先队列天数）。
   ========================================================================== */

export type CheckoutDialogProps =
  | {
      kind?: "plan";
      plan: PaidPlanId;
      period: PayPeriod;
      /** 这一档这个周期的价格（元） */
      price: number;
      onClose: () => void;
    }
  | {
      kind: "trial" | "pack";
      sku: AddonSku;
      /** 商品标题（缺省自动从 catalog 读取） */
      title?: string;
      /** 应付金额（元；缺省自动从 catalog 读取） */
      price?: number;
      /** 到账永久点数（缺省自动从 catalog 读取） */
      points?: number;
      /** 附赠专业版天数（缺省自动从 catalog 读取） */
      bonusProDays?: number;
      onClose: () => void;
    };

/** 只允许站内相对路径和 http(s) 地址，避免被塞进 javascript: 之类的地址。 */
function safeTarget(url: unknown): url is string {
  return typeof url === "string" && /^(https?:\/\/|\/(?!\/))/i.test(url.trim());
}

/** 离开本页去支付：整页跳转，或者动态提交一个隐藏表单。地址不合规返回 false。 */
function leaveForPayment(checkout: Checkout): boolean {
  if (checkout.kind === "redirect") {
    if (!safeTarget(checkout.url)) return false;
    window.location.assign(checkout.url);
    return true;
  }
  if (checkout.kind === "form") {
    if (!safeTarget(checkout.action)) return false;
    const form = document.createElement("form");
    form.method = checkout.method === "GET" ? "GET" : "POST";
    form.action = checkout.action;
    form.style.display = "none";
    for (const [name, value] of Object.entries(checkout.fields ?? {})) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = String(value);
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    return true;
  }
  return false;
}

function problemText(problem: unknown): string {
  if (problem instanceof ApiError && problem.status === 429) return "操作太频繁，请稍后再试";
  if (problem instanceof ApiError || problem instanceof Error) return problem.message;
  return "下单失败，请稍后再试";
}

export default function CheckoutDialog(props: CheckoutDialogProps) {
  const { onClose } = props;
  const { user, features } = useAccount();
  const catalog = usePlans();
  const addonProps = "sku" in props ? props : null;
  const planProps = "sku" in props ? null : props;
  const isAddon = addonProps !== null;
  const info = planProps ? catalog.plans.find((item) => item.id === planProps.plan) : undefined;
  const aiShown = (aiPointsOf(info) ?? 0) > 0;
  const chatShown = (aiChatOf(info) ?? 0) > 0;
  const entitlementText = entitlementListText(aiShown, chatShown);

  const packInfo = addonProps?.kind === "pack" ? catalog.packs.find((item) => item.id === addonProps.sku) : undefined;
  const trialInfo = addonProps?.kind === "trial" ? catalog.trial : undefined;
  const addonTitle = addonProps ? (addonProps.title ?? trialInfo?.name ?? packInfo?.name ?? "积分商品") : "";
  const addonPoints = addonProps ? (addonProps.points ?? trialInfo?.points ?? packInfo?.points ?? 0) : 0;
  const addonBonusDays = addonProps ? (addonProps.bonusProDays ?? trialInfo?.proDays ?? packInfo?.bonusProDays ?? 0) : 0;
  const displayPrice = addonProps ? (addonProps.price ?? trialInfo?.price ?? packInfo?.price ?? null) : planProps!.price;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [unverified, setUnverified] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // 从支付页按“后退”回来（页面从缓存恢复）时，按钮不能还停在“正在跳转”
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const blocked = (features.mail && !!user && !user.emailVerified) || unverified;
  const name = isAddon ? addonTitle : planName(planProps!.plan, catalog.plans);
  const provider = catalog.purchase.provider?.label;

  const pay = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = addonProps
        ? await createPackCheckout(addonProps.sku, { fresh: true })
        : await createCheckout(planProps!.plan, planProps!.period, { fresh: true });
      // 跳走之前记下订单号：用户直接关掉支付页再回来时，设置页可以找回这笔订单
      setPendingOrder(result.order.outTradeNo || result.order.id);
      if (!leaveForPayment(result.checkout)) throw new Error("支付页地址无效，请稍后再试");
      // 跳转是整页导航，保持“正在跳转”的状态；万一没有真的离开（被浏览器拦截），6 秒后恢复按钮
      window.setTimeout(() => {
        if (alive.current) setBusy(false);
      }, 6000);
    } catch (problem) {
      if (problem instanceof ApiError && problem.unverified) setUnverified(true);
      setError(problemText(problem));
      setBusy(false);
    }
  };

  const toLegal = (page: "terms" | "privacy") => {
    onClose();
    navigateTo({ page: "site", name: page });
  };

  return (
    <Dialog title="确认订单" icon={isAddon ? "sparkle" : "crown"} onClose={busy ? () => undefined : onClose} width={460}>
      <div className="pay">
        <dl className="pay-sum">
          <div><dt>{isAddon ? "商品" : "套餐"}</dt><dd>{name}</dd></div>
          {planProps && <div><dt>时长</dt><dd>{periodLabel(planProps.period)} · {periodText(planProps.period)}</dd></div>}
          {isAddon && addonPoints > 0 && <div><dt>到账点数</dt><dd>{addonPoints.toLocaleString("zh-CN")} 点（永久不过期）</dd></div>}
          {isAddon && addonBonusDays > 0 && <div><dt>附赠权益</dt><dd>{addonBonusDays} 天专业版权益与优先队列</dd></div>}
          {provider && <div><dt>支付服务</dt><dd>{provider}</dd></div>}
          <div className="pay-total"><dt>应付金额</dt><dd>{formatPrice(displayPrice)}</dd></div>
        </dl>
        {addonProps?.kind === "trial" ? (
          <p className="pay-note"><Icon name="clock" size={14} />每账号限购 1 次；支付成功后立即到账 {addonPoints} 点与 {addonBonusDays} 天专业版权益，绝无隐藏自动续费。</p>
        ) : isAddon ? (
          <p className="pay-note"><Icon name="sparkle" size={14} />加油包点数永久不过期，在每日与月度点数用完后自动消耗{addonBonusDays > 0 ? `；附赠的 ${addonBonusDays} 天专业版权益立即生效（已有专业版则顺延）` : ""}。</p>
        ) : (
          <p className="pay-note"><Icon name="clock" size={14} />一次性买断时长，绝无隐藏自动续费。有效期从支付成功起计；已有同档有效期时顺延，已有更高档时排在其后。</p>
        )}
        {blocked ? (
          <div className="pay-problem" role="alert">
            <Icon name="alert" size={14} />
            <div><span>{UNVERIFIED}</span> <ResendVerifyButton /></div>
          </div>
        ) : (
          error && <div className="pay-problem" role="alert"><Icon name="alert" size={14} /><span>{error}</span></div>
        )}
        <p className="pay-fine">
          {isAddon
            ? "点数入账后可用于站内全部按点数计费的 AI 创作能力，任务失败自动退点。"
            : aiShown
              ? `开通后立即生效的是${entitlementText.list}${entitlementText.count}；AI 高清放大、AI 音乐、AI 视频与 3D、多人实时协作等仍在开发中，上线后自动包含。`
              : "开通后立即生效的是云端空间、每个项目的历史版本数和云端项目数三项额度；AI 点数、高级工具、多人实时协作等仍在开发中，上线后自动包含。"}
          相关约定见
          <button type="button" className="link-btn pay-link" onClick={() => toLegal("terms")}>服务条款</button>
          和
          <button type="button" className="link-btn pay-link" onClick={() => toLegal("privacy")}>隐私说明</button>。
        </p>
        <div className="pay-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="btn btn-primary" onClick={() => void pay()} disabled={busy || blocked || displayPrice == null}>{busy ? "正在跳转到支付页…" : "去支付"}</button>
        </div>
      </div>
    </Dialog>
  );
}
