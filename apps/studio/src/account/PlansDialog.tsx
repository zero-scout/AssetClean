import { useEffect, useState } from "react";
import { useAccount, type AddonSku, type PaidPlanId, type PayPeriod, type PlanId, type PlanInfo, type WaitlistTopic } from "./api";
import { CheckoutDialog } from "./checkout";
import { LoginDialog } from "./LoginDialog";
import { aiChatOf, aiDailyPointsOf, aiPointsOf, formatPrice, formatQuota, formatVersions, hasAiChat, hasAiPoints, periodUnit, usePlans } from "./plans";
import { RedeemDialog } from "./redeem";
import { WaitlistButton } from "./WaitlistButton";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";
import "./plans-dialog.css";

type DialogPlanMeta = {
  id: PlanId;
  enName: string;
  zhName: string;
  lead: string;
  tag?: string;
  highlight?: boolean;
  topic?: WaitlistTopic;
};

const DIALOG_PLANS: DialogPlanMeta[] = [
  {
    id: "free",
    enName: "Free",
    zhName: "免费版",
    lead: "本地永久免费，离线可用",
  },
  {
    id: "indie",
    enName: "Indie",
    zhName: "独立版",
    lead: "独立开发与高频迭代",
    topic: "plan-indie",
  },
  {
    id: "pro",
    enName: "Pro",
    zhName: "专业版",
    tag: "推荐",
    highlight: true,
    lead: "高频主力创作与更多 AI 额度",
    topic: "plan-pro",
  },
  {
    id: "team",
    enName: "Team",
    zhName: "团队版",
    lead: "3～5 人工作室协作",
    topic: "plan-team",
  },
];

export function proPlanLead(aiOn: boolean): string {
  return aiOn ? "高频主力创作与更多 AI 额度" : "高频主力创作与高优先队列";
}

type PendingPurchase =
  | { kind: "plan"; plan: PaidPlanId; period: PayPeriod; price: number }
  | { kind: "trial" | "pack"; sku: AddonSku; price: number; title: string; points: number; bonusProDays?: number };

type MetricPill = { value: string; unit?: string };

/** 方案 A 套餐与永久点数弹窗：顶部双 Tab 分离会员时长卡与点数加油包，大留白、强字阶、单主角。 */
export default function PlansDialog({ onClose }: { onClose: () => void }) {
  const { user } = useAccount();
  const catalog = usePlans();
  const mine: PlanId = user?.plan ?? "free";
  const online = catalog.purchase.online;
  const aiShown = hasAiPoints(catalog.plans);
  const chatShown = hasAiChat(catalog.plans);
  const aiOn = aiShown || chatShown;
  const [view, setView] = useState<"plans" | "packs">("plans");
  const [sub, setSub] = useState<"login" | "redeem" | "checkout" | null>(null);
  const [wantRedeem, setWantRedeem] = useState(false);
  // 默认选中季卡（主推省 16%）
  const [period, setPeriod] = useState<PayPeriod>("quarter");
  const [wantBuy, setWantBuy] = useState<PendingPurchase>();
  const [buy, setBuy] = useState<PendingPurchase>();

  useEffect(() => {
    if (!wantRedeem || sub === "login") return;
    if (user) setSub("redeem");
    setWantRedeem(false);
  }, [wantRedeem, sub, user]);

  useEffect(() => {
    if (!wantBuy || sub === "login") return;
    if (user) {
      setBuy(wantBuy);
      setSub("checkout");
    }
    setWantBuy(undefined);
  }, [wantBuy, sub, user]);

  const onRedeem = () => {
    if (user) setSub("redeem");
    else {
      setWantRedeem(true);
      setSub("login");
    }
  };

  const onBuy = (purchase: PendingPurchase) => {
    if (user) {
      setBuy(purchase);
      setSub("checkout");
    } else {
      setWantBuy(purchase);
      setSub("login");
    }
  };

  if (sub === "login") return <LoginDialog onClose={() => setSub(null)} />;
  if (sub === "redeem") return <RedeemDialog onClose={onClose} />;
  if (sub === "checkout" && buy) {
    if (buy.kind === "plan") {
      return <CheckoutDialog kind="plan" plan={buy.plan} period={buy.period} price={buy.price} onClose={() => setSub(null)} />;
    }
    return (
      <CheckoutDialog
        kind={buy.kind}
        sku={buy.sku}
        title={buy.title}
        price={buy.price}
        points={buy.points}
        bonusProDays={buy.bonusProDays}
        onClose={() => setSub(null)}
      />
    );
  }

  const cycleNoun = period === "month" ? "月卡" : period === "quarter" ? "季卡" : "年卡";

  const formatSubLine = (plan: DialogPlanMeta, info?: PlanInfo): string => {
    if (plan.id === "free") return "离线可用 · 无需绑卡";
    const amount = info?.price[period];
    if (typeof amount !== "number" || amount <= 0) return "单次买断";
    if (period === "quarter") {
      const perMo = amount / 3;
      const eq = Number.isInteger(perMo) ? String(perMo) : perMo.toFixed(1);
      return plan.id === "team" ? `折合 ¥${eq}/月 · 5 席位` : `折合 ¥${eq}/月`;
    }
    if (period === "year") {
      const perMo = (amount / 12).toFixed(1);
      return plan.id === "team" ? `折合 ¥${perMo}/月 · 5 席位` : `折合 ¥${perMo}/月 · 省 37%`;
    }
    return plan.id === "team" ? "30 天买断 · 5 席位" : "30 天单次买断";
  };

  const buildMetrics = (plan: DialogPlanMeta, info?: PlanInfo): MetricPill[] => {
    const storage = info ? formatQuota(info.entitlements.storageBytes) : "—";
    const versions = info ? formatVersions(info.entitlements.maxVersions) : "—";
    const conc = info?.entitlements.concurrency ?? (plan.id === "free" ? 1 : plan.id === "indie" ? 3 : plan.id === "pro" ? 5 : 10);
    const monthlyPts = aiPointsOf(info) ?? 0;
    if (aiShown) {
      return [
        { value: `${monthlyPts} 点`, unit: "/月" },
        { value: storage },
        { value: `${conc} 并发` },
      ];
    }
    return [
      { value: storage },
      { value: versions },
      { value: `${conc} 并发` },
    ];
  };

  const buildBullets = (plan: DialogPlanMeta, info?: PlanInfo): string[] => {
    const dailyPts = aiDailyPointsOf(info) ?? 0;
    const chat = aiChatOf(info) ?? 0;

    if (plan.id === "free") {
      return [
        "五大引擎双向导出与 MCP",
        "13 合一本地工具与无损换皮",
        "无限本机项目 · 离线运行",
      ];
    }
    if (plan.id === "indie") {
      return [
        "含免费版全部核心能力",
        aiShown ? `商用授权 · 每日刷新 +${dailyPts} 点` : "全套本地工具与商用授权",
        "100 资产像素特效进阶编排",
      ];
    }
    if (plan.id === "pro") {
      return [
        "含独立版全部权益",
        aiShown ? `优先队列插队 · 每日 +${dailyPts} 点` : "优先队列插队与商用授权",
        "特效深度锻造与局部编辑",
      ];
    }
    return [
      "含专业版全部权益 · 5 席位",
      aiShown ? `最高优先队列 · 每日 +${dailyPts} 点` : "最高优先队列与团队共享",
      "1,500 共享特效库 · 对公开票",
    ];
  };

  const canAcquireAddon = online || catalog.purchase.redeem;

  const handleAddon = (purchase: Extract<PendingPurchase, { kind: "trial" | "pack" }>) => {
    if (online && purchase.price > 0) {
      onBuy(purchase);
    } else if (catalog.purchase.redeem) {
      onRedeem();
    }
  };

  return (
    <Dialog title="套餐与永久点数" icon="crown" onClose={onClose} width={1040}>
      <div className="wb-plans-modal-bar">
        <div className="wb-plans-view-tabs" role="tablist" aria-label="切换套餐与点数包">
          <button
            type="button"
            role="tab"
            aria-selected={view === "plans"}
            className={view === "plans" ? "on" : ""}
            onClick={() => setView("plans")}
          >
            会员套餐
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "packs"}
            className={view === "packs" ? "on" : ""}
            onClick={() => setView("packs")}
          >
            体验卡与点数包
          </button>
        </div>

        <div className="wb-plans-modal-controls">
          {view === "plans" && (
            <div className="pay-cycle-pill" role="tablist" aria-label="计费周期">
              <button type="button" role="tab" aria-selected={period === "month"} className={period === "month" ? "on" : ""} onClick={() => setPeriod("month")}>
                月卡
              </button>
              <button type="button" role="tab" aria-selected={period === "quarter"} className={period === "quarter" ? "on" : ""} onClick={() => setPeriod("quarter")}>
                季卡 <em className="pay-save-blue">省16%</em>
              </button>
              <button type="button" role="tab" aria-selected={period === "year"} className={period === "year" ? "on" : ""} onClick={() => setPeriod("year")}>
                年卡 <em className="pay-save-warm">6.3折</em>
              </button>
            </div>
          )}
          {catalog.purchase.redeem && (
            <button type="button" className="btn btn-ghost btn-sm wb-plans-redeem-btn" onClick={onRedeem}>
              <Icon name="key" size={13} />
              兑换码
            </button>
          )}
        </div>
      </div>

      {view === "plans" ? (
        <>
          <div className="wb-plans wb-plans-four">
            {DIALOG_PLANS.map((plan) => {
              const info = catalog.plans.find((item) => item.id === plan.id);
              const current = plan.id === mine;
              const shownPrice = info?.price[period];
              const amount = online ? info?.price[period] : null;
              const isPaid = plan.id === "indie" || plan.id === "pro" || plan.id === "team";
              const metrics = buildMetrics(plan, info);
              const bullets = buildBullets(plan, info);

              return (
                <article key={plan.id} className={`wb-plan ${plan.highlight ? "highlight" : ""}`}>
                  <div className="wb-plan-top">
                    <strong>{plan.enName} {plan.zhName}</strong>
                    {current ? (
                      <span className="wb-plan-badge cur">当前</span>
                    ) : plan.tag ? (
                      <span className="wb-plan-badge pro">{plan.tag}</span>
                    ) : null}
                  </div>
                  <p className="wb-plan-lead-copy">{plan.id === "pro" ? proPlanLead(aiOn) : plan.lead}</p>

                  <div className="wb-plan-price-wrap">
                    <div className="wb-plan-price">
                      <b>{plan.id === "free" ? "¥0" : formatPrice(shownPrice)}</b>
                      <small>{plan.id === "free" ? "/ 永久" : `/ ${periodUnit(period)}`}</small>
                    </div>
                    <div className="wb-plan-subprice">{formatSubLine(plan, info)}</div>
                  </div>

                  <div className="wb-plan-metrics" aria-label="核心配额">
                    {metrics.map((m, idx) => (
                      <span key={idx} className="wb-plan-metric-item">
                        <b>{m.value}</b>
                        {m.unit && <em>{m.unit}</em>}
                      </span>
                    ))}
                  </div>

                  <div className="wb-plan-action-slot">
                    {plan.id === "free" ? (
                      <button type="button" className="btn btn-soft wide wb-plan-cta-pill" disabled={current} onClick={onClose}>
                        {current ? "当前使用中" : "继续使用免费版"}
                      </button>
                    ) : typeof amount === "number" && amount > 0 && isPaid ? (
                      <button
                        type="button"
                        className={`btn ${plan.highlight ? "btn-primary" : "btn-outline"} wide wb-plan-cta-pill`}
                        onClick={() => onBuy({ kind: "plan", plan: plan.id as PaidPlanId, period, price: amount })}
                      >
                        买断 {plan.enName} {cycleNoun}
                      </button>
                    ) : catalog.purchase.redeem ? (
                      <button type="button" className={`btn ${plan.highlight ? "btn-primary" : "btn-outline"} wide wb-plan-cta-pill`} onClick={onRedeem}>
                        兑换码开通 {plan.enName}
                      </button>
                    ) : (
                      <WaitlistButton
                        topic={plan.topic!}
                        label={`买断 ${plan.enName} ${cycleNoun}`}
                        doneLabel="已登记通知"
                        className={`btn ${plan.highlight ? "btn-primary" : "btn-outline"} wide wb-plan-cta-pill`}
                      />
                    )}
                  </div>

                  <ul className="wb-plan-bullets">
                    {bullets.map((line) => (
                      <li key={line}>
                        <Icon name="check" size={14} />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>

          <footer className="wb-plans-modal-foot">
            <span>单次买断绝无自动续费 · 任务失败自动退点 · 支持对公开票</span>
            <button type="button" className="wb-plans-switch-link" onClick={() => setView("packs")}>
              按量使用？查看 ¥9.9 体验卡与永久点数包 →
            </button>
          </footer>
        </>
      ) : (
        <>
          <div className="wb-plans-packs-panel">
            {/* 新人 7 天体验卡：独立宽幅横卡，充分留白 */}
            <div className="trial-hero-card">
              <div className="trial-hero-info">
                <div className="trial-hero-title">
                  <strong>{catalog.trial.name}</strong>
                  <span className="wb-plan-badge warm">限购 {catalog.trial.limitPerUser} 次</span>
                </div>
                <p>7 天内升级季卡或年卡，体验卡金额全额抵扣</p>
              </div>
              <div className="trial-hero-metrics">
                <b>{catalog.trial.points} 点</b>
                <span>+ {catalog.trial.proDays} 天 Pro 队列</span>
              </div>
              <div className="trial-hero-action">
                <strong className="trial-hero-price">{formatPrice(catalog.trial.price)}</strong>
                <button
                  type="button"
                  className="btn btn-primary wb-plan-cta-pill trial-cta-btn"
                  disabled={!canAcquireAddon}
                  onClick={() =>
                    handleAddon({
                      kind: "trial",
                      sku: catalog.trial.id,
                      title: catalog.trial.name,
                      price: catalog.trial.price ?? 0,
                      points: catalog.trial.points,
                      bonusProDays: catalog.trial.proDays,
                    })
                  }
                >
                  {online ? "立即体验" : catalog.purchase.redeem ? "兑换体验卡" : "公测开放"}
                </button>
              </div>
            </div>

            {/* 3 档永久点数加油包：三列宽敞呼吸卡 */}
            <div className="packs-three-grid">
              {catalog.packs.map((pack) => {
                const packPrice = typeof pack.price === "number" && pack.price > 0 ? pack.price : null;
                const unitPrice = packPrice !== null && pack.points > 0 ? `约 ¥${(packPrice / pack.points).toFixed(2)} / 点` : "全功能通用";
                const tierTitle: Record<string, string> = {
                  "pack-100": "轻量包",
                  "pack-500": "主力包",
                  "pack-2000": "重度包",
                };
                return (
                  <article key={pack.id} className={`pack-tile ${pack.recommended ? "featured" : ""}`}>
                    <div className="pack-tile-top">
                      <span>{tierTitle[pack.id] ?? pack.name}</span>
                      {pack.recommended && <span className="wb-plan-badge pro">推荐</span>}
                    </div>
                    <div className="pack-tile-points">
                      <b>{pack.points.toLocaleString()}</b>
                      <small>永久点数</small>
                    </div>
                    <div className="pack-tile-price">
                      <strong>{formatPrice(pack.price)}</strong>
                      <span>{unitPrice}</span>
                    </div>
                    <p className="pack-tile-perk">
                      {pack.bonusProDays > 0 ? `额外赠 ${pack.bonusProDays} 天 Pro 优先队列` : "含完整商用授权 · 随时叠加"}
                    </p>
                    <button
                      type="button"
                      className={`btn ${pack.recommended ? "btn-primary" : "btn-outline"} wide wb-plan-cta-pill`}
                      disabled={!canAcquireAddon}
                      onClick={() =>
                        handleAddon({
                          kind: "pack",
                          sku: pack.id,
                          title: pack.name,
                          price: packPrice ?? 0,
                          points: pack.points,
                          bonusProDays: pack.bonusProDays,
                        })
                      }
                    >
                      {online ? `购买 ${pack.points.toLocaleString()} 点` : catalog.purchase.redeem ? "兑换码充值" : "公测开放"}
                    </button>
                  </article>
                );
              })}
            </div>
          </div>

          <footer className="wb-plans-modal-foot">
            <span>无需会员 · 余额永不过期 · 任务失败自动退点 · 含商用授权</span>
            <button type="button" className="wb-plans-switch-link" onClick={() => setView("plans")}>
              ← 返回对比 4 档会员套餐
            </button>
          </footer>
        </>
      )}
    </Dialog>
  );
}
