import { openStudio, editionLabel } from "../../state/boot";
import "./pricing.css";
import { useEffect, useState } from "react";
import { fetchBilling, useAccount, type AddonSku, type Billing, type PaidPlanId, type PayPeriod, type PlanId, type PlanInfo, type WaitlistTopic } from "../../account/api";
import { CheckoutDialog } from "../../account/checkout";
import { DEV_TAG } from "../../account/PlanFeatures";
import { aiChatOf, aiDailyPointsOf, aiPointsOf, entitlementListText, expiryNotice, formatDate, formatMessages, formatPrice, formatProjects, formatQuota, formatVersions, hasAiChat, hasAiPoints, periodUnit, upcomingLines, useReleaseMode, usePlans } from "../../account/plans";
import { RedeemDialog } from "../../account/redeem";
import { WaitlistButton } from "../../account/WaitlistButton";
import { routePath } from "../../router";
import { LoginDialog } from "../../account/LoginDialog";
import { Icon, type IconName } from "../Icon";
import { Intro, PageHero, siteHref } from "./layout";
import { CardGrid, Faq, type PageProps } from "./page-parts";

/* ==========================================================================
   5. Apple Store 级新版定价与永久点数包（严格对齐 apple-5-pricing.png + 真实 usePlans()）
   ========================================================================== */

type TierMeta = {
  id: PlanId;
  enName: string;
  zhName: string;
  tag?: string;
  highlight?: boolean;
  lead: string;
  topic?: WaitlistTopic;
};

const TIER_LIST: TierMeta[] = [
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
    lead: "主力创作、优先队列与特效锻造",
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

/** 公测对外仅展示已实装上线能力；内测如需预览未上线规划项可切为 true */
const SHOW_UPCOMING_COMPARE_ROWS = false;

const COMPARE_ROWS: Array<[string, [string, string, string, string], boolean?]> = [
  ["本机项目数量与 13 合一本地工具箱", ["不限 · 免费", "不限 · 免费", "不限 · 免费", "不限 · 免费"]],
  ["PSD / PNG / Figma / 五大引擎双向导出", ["yes", "yes", "yes", "yes"]],
  ["无损换皮回流（PS + 网页 SkinStudio）", ["yes", "yes", "yes", "yes"]],
  ["五大引擎原生插件与本机 8 工具 MCP", ["yes", "yes", "yes", "yes"]],
  ["商用导出授权与并发任务队列", ["个人体验 · 1 并发", "商用 · 3 并发", "商用 · 5 并发优先", "团队商用 · 10 并发最高"]],
  ["像素技能特效工坊（容量 / 深度编排）", ["20 资产 · 快速", "100 资产 · 进阶", "300 资产 · 深度与编辑", "1,500 资产 · 团队共享"]],
  ["云端邀请共享与图层节点批注", ["yes", "yes", "yes", "yes"]],
  ...(SHOW_UPCOMING_COMPARE_ROWS
    ? [
      ["双引擎 3D / 图生视频 / 背景配乐", ["no", "按加油包解锁", "yes", "yes"], true] as [string, [string, string, string, string], boolean],
      ["多人同屏实时游标协作", ["no", "no", "no", "yes"], true] as [string, [string, string, string, string], boolean],
    ]
    : []),
];

/** 保持对外导出签名与 beta-drill-fixes.test.ts 契约一致 */
export function buildPricingInfoCards(aiShown: boolean, chatShown: boolean): Array<{ icon: IconName; title: string; body: string }> {
  return [
    ...(aiShown || chatShown
      ? [{ icon: "sparkle" as const, title: "关于 AI 点数与对话条数", body: "采用三池机制：每日刷新点优先扣除，其次每 30 天发放的周期点数，最后扣除永不过期加油包点数；失败任务 100% 自动退点。AI 对话单独按条计费，不占创作点数。" }]
      : []),
    { icon: "plug" as const, title: "五大引擎插件与本地 MCP 永久免费", body: "Cocos 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal Engine 5.3+ 插件及本机 8 工具 MCP 全部免费下载，无席位或项目数限制。" },
    { icon: "users" as const, title: "单次买断无续费 · 支持对公采购", body: "所有月/季/年卡均为单次买断，绝无隐藏自动扣款；支持兑换码（CDK）与企业对公转账开票，欢迎联系我们。" },
  ];
}

/** 保持对外导出签名与 beta-drill-fixes.test.ts 契约一致 */
export function buildPricingFaq(aiShown: boolean, chatShown: boolean, online: boolean): Array<[string, string]> {
  const entitlementText = entitlementListText(aiShown, chatShown);
  const anyAi = aiShown || chatShown;
  return [
    ["不付费可以直接用哪些功能？", "完整本地工作流永久免费：无限本地项目、PSD / PNG / Figma 互导、五大引擎原生导出与插件 MCP、无损换皮、13 合一本地工具箱、像素特效本地工坊与 32+ 预设音效全部免费开放。"],
    ["时长卡会自动续费吗？到期后数据还在吗？", "绝无隐藏自动续费！月卡（30 天）、季卡（90 天）和年卡（365 天）均为单次买断。到期后账号回到免费版，已保存的云端项目与永久点数包全部保留，仅在超出免费空间上限时限制上传新文件。"],
    ["开通独立版、专业版或团队版后，立即生效的是什么？", anyAi
      ? `开通后立即生效的是${entitlementText.list}${entitlementText.count}及对应并发优先队列；季卡/年卡周期点数按每 30 天周期稳定发放。`
      : "开通后立即生效的是云端空间、每个项目的历史版本数、云端项目数与对应并发优先队列。"],
    ["新人 ¥9.9 7 天专业体验卡和永久点数加油包有什么区别？", "新人体验卡每账号限购 1 次，¥9.9 含 50 点 + 7 天专业版优先队列与全权限，7 天内升级季卡/年卡支持 ¥9.9 全额抵扣；永久点数加油包（100 / 500 / 2,000 点）永不过期且不强制先买会员，适合临时赶工或按量使用。"],
    ["如何购买或使用兑换码开通？", online
      ? "登录账号后点击本页任意时长卡、新人体验卡或加油包即可在线结算；已有兑换码（CDK）可点下方「使用兑换码」立即到账。"
      : "登录后点击本页「使用兑换码」输入 CDK 即可立即开通对应套餐或永久点数包；在线支付通道配置完成后将同步在此页开放。"],
    ...(anyAi
      ? [["表中的“AI 点数”和“AI 对话条数”是什么？", "创作点数用于 AI 生图、换皮、AI 抠图、换色、按钮三态（每张 1 点）、拆图层（费用以本站面板为准）、翻译（每 100 条 1 点）、配音（每 60 字 1 点）和音效（每 3 秒 1 点），失败自动退点。每日刷新点次日清零，周期点每 30 天发放，加油包点数永不过期。AI 对话单独按条计费，不占用点数。"] as [string, string]]
      : []),
    ["在引擎里用 MCP 连接 Claude Code / Cursor 要收费吗？", "完全免费。MCP 只运行在你本机 127.0.0.1，连接你自己的 AI 客户端，不经过我们的服务器，也不消耗点数。"],
  ];
}

type CheckoutRequest =
  | { kind: "plan"; plan: PaidPlanId; period: PayPeriod; price: number }
  | { kind: "trial" | "pack"; sku: AddonSku; title: string; price: number; points: number; bonusProDays?: number };

export function PricingPage({ onEnter, go }: PageProps) {
  const [cycle, setCycle] = useState<PayPeriod>("quarter");
  const { user } = useAccount();
  const catalog = usePlans();
  const mode = useReleaseMode();
  const [login, setLogin] = useState(false);
  const [redeem, setRedeem] = useState(false);
  const [wantRedeem, setWantRedeem] = useState(false);
  const [billing, setBilling] = useState<Billing>();

  const userId = user?.id;
  const userPlan = user?.plan;
  const refreshBilling = () => {
    fetchBilling().then(setBilling, () => undefined);
  };
  useEffect(() => {
    if (userId === undefined) setBilling(undefined);
    else refreshBilling();
  }, [userId, userPlan]);

  useEffect(() => {
    if (!wantRedeem || login) return;
    if (user) setRedeem(true);
    setWantRedeem(false);
  }, [wantRedeem, login, user]);

  const startRedeem = () => {
    if (user) setRedeem(true);
    else {
      setWantRedeem(true);
      setLogin(true);
    }
  };

  const online = catalog.purchase.online;
  const [order, setOrder] = useState<CheckoutRequest>();
  const [wantBuy, setWantBuy] = useState<CheckoutRequest>();

  useEffect(() => {
    if (!wantBuy || login) return;
    if (user) setOrder(wantBuy);
    setWantBuy(undefined);
  }, [wantBuy, login, user]);

  if (mode === "pending") {
    return <PageHero title="当前版本" accent="与权益" body="正在核验当前版本和可用额度，请保持网络连接。">
      <button type="button" className="btn btn-primary" onClick={onEnter}>进入工作台</button>
    </PageHero>;
  }

  if (mode === "beta" && openStudio) {
    return <PageHero badge={editionLabel} title="本地工具" accent="免费使用"
      body="无需登录即可编辑、保存和导出本地项目。云端项目与协作需要登录。AI 服务以当前站点和账号的实际配置为准，提交前会显示所需点数。">
      <button className="btn btn-primary" onClick={onEnter}>进入工作台 <Icon name="arrowRight" size={15} /></button>
    </PageHero>;
  }

  if (mode === "beta") {
    return (
      <>
        <PageHero
          badge="限时内测"
          title="内测阶段"
          accent="凭资格开放"
          body="本轮封闭内测须先获得资格。免费申请与一次性付费资格权益相同，统一至本轮结束。"
        >
          <a className="btn btn-primary" href={routePath({ page: "workbench", tab: "dashboard" })} onClick={(event) => { event.preventDefault(); onEnter(); }}>
            进入工作台 <Icon name="arrowRight" size={15} />
          </a>
          <a className="btn btn-ghost" href={siteHref("contact")} onClick={(event) => { event.preventDefault(); go("contact"); }}>
            提交内测反馈
          </a>
        </PageHero>
        <section className="site-sec">
          <div className="site-inner">
            <div className="faq-list">
              <article className="faq-item">
                <h3>内测阶段哪些能力免费开放？</h3>
                <p>PSD 导入导出、五大游戏引擎插件与原生资产导出、无损换皮、技能特效工坊、序列帧工坊与预设音效库均在本地浏览器运行，在内测期间不额外扣点。</p>
              </article>
              <article className="faq-item">
                <h3>云端 AI 生图与换皮怎么使用？</h3>
                <p>获得内测资格后，可使用内测 AI 体验额度（每日自动刷新）；编辑器内也支持免 Key 直连你自己的外部 Agent（MCP）或填入自定义 API Key。</p>
              </article>
              <article className="faq-item">
                <h3>在哪里看剩余额度？</h3>
                <p>在工作台的个人资料中查看。AI 点数先用每日额度，再用月度额度。每日额度按北京时间零点刷新，月度额度和对话条数在每月 1 日重置。</p>
              </article>
            </div>
          </div>
        </section>
      </>
    );
  }

  const startBuy = (req: CheckoutRequest) => {
    if (user) setOrder(req);
    else {
      setWantBuy(req);
      setLogin(true);
    }
  };

  const infoOf = (id: PlanId): PlanInfo | undefined => catalog.plans.find((plan) => plan.id === id);
  const aiShown = hasAiPoints(catalog.plans);
  const chatShown = hasAiChat(catalog.plans);
  const periodEnd = billing?.periodEnd ?? null;
  const upcoming = upcomingLines(billing);
  const expired = billing?.plan === "free" ? expiryNotice(billing) : undefined;
  const trialEligible = billing?.trialEligible !== false;

  const pricingCards = buildPricingInfoCards(aiShown, chatShown);
  const pricingFaq = buildPricingFaq(aiShown, chatShown, online);

  const quotaRow = (label: string, pick: (info: PlanInfo) => string): [string, [string, string, string, string]] => {
    const vals = (["free", "indie", "pro", "team"] as const).map((id) => {
      const info = infoOf(id);
      return info ? pick(info) : "—";
    }) as [string, string, string, string];
    return [label, vals];
  };

  const compareRows: Array<[string, [string, string, string, string], boolean?]> = [
    ...COMPARE_ROWS.slice(0, 5),
    quotaRow("云端存储空间", (info) => formatQuota(info.entitlements.storageBytes)),
    quotaRow("单项目历史版本", (info) => formatVersions(info.entitlements.maxVersions)),
    quotaRow("云端项目上限", (info) => formatProjects(info.entitlements.maxProjects)),
    ...(aiShown
      ? [
        quotaRow("每 30 天周期点数 + 每日刷新", (info) => {
          const monthly = aiPointsOf(info) ?? 0;
          const daily = aiDailyPointsOf(info) ?? 0;
          return daily > 0 ? `${monthly} 点 + 日 ${daily} 点` : `${monthly} 点 / 月`;
        }),
      ]
      : []),
    ...(chatShown ? [quotaRow("AI 对话助手（每月）", (info) => formatMessages(aiChatOf(info) ?? 0))] : []),
    ...COMPARE_ROWS.slice(5),
  ];

  const trial = catalog.trial;
  const packs = catalog.packs;
  const cycleNoun = cycle === "month" ? "月卡" : cycle === "quarter" ? "季卡" : "年卡";

  const formatSubPriceLine = (tier: TierMeta, info?: PlanInfo): string => {
    if (tier.id === "free") return "离线可用 · 无需绑卡";
    const amount = info?.price[cycle];
    if (typeof amount !== "number" || amount <= 0) return "单次买断";
    if (cycle === "quarter") {
      const perMo = amount / 3;
      const eq = Number.isInteger(perMo) ? String(perMo) : perMo.toFixed(1);
      return tier.id === "team" ? `折合 ¥${eq}/月 · 5 席位` : `折合 ¥${eq}/月`;
    }
    if (cycle === "year") {
      const perMo = (amount / 12).toFixed(1);
      return tier.id === "team" ? `折合 ¥${perMo}/月 · 5 席位` : `折合 ¥${perMo}/月 · 省 37%`;
    }
    return tier.id === "team" ? "30 天买断 · 5 席位" : "30 天单次买断";
  };

  const buildTierMetrics = (tier: TierMeta, info?: PlanInfo): Array<{ value: string; unit?: string }> => {
    const storage = info ? formatQuota(info.entitlements.storageBytes) : "—";
    const versions = info ? formatVersions(info.entitlements.maxVersions) : "—";
    const conc = info?.entitlements.concurrency ?? (tier.id === "free" ? 1 : tier.id === "indie" ? 3 : tier.id === "pro" ? 5 : 10);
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

  const buildTierBullets = (tier: TierMeta, info?: PlanInfo): string[] => {
    const dailyPts = aiDailyPointsOf(info) ?? 0;
    const chat = aiChatOf(info) ?? 0;

    if (tier.id === "free") {
      return [
        "五大引擎双向导出与 MCP",
        "13 合一本地工具与无损换皮",
        "无限本机项目 · 离线运行",
      ];
    }
    if (tier.id === "indie") {
      return [
        "含免费版全部核心能力",
        aiShown ? `商用授权 · 每日刷新 +${dailyPts} 点` : "全套本地工具与商用授权",
        "100 资产像素特效进阶编排",
      ];
    }
    if (tier.id === "pro") {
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

  const handleAddonAction = (req: Extract<CheckoutRequest, { kind: "trial" | "pack" }>) => {
    if (online && req.price > 0) {
      startBuy(req);
    } else if (catalog.purchase.redeem) {
      startRedeem();
    } else {
      go("contact");
    }
  };

  return (
    <>
      {/* 1. Apple Store 级定价区（零嵌套卡片，纯白与柔灰直接分明） */}
      <section className="cu-pricing-section">
        <header className="cu-pricing-hero">
          <h1>本地核心永久免费。按需买断云端与 AI。</h1>
          <p>单次买断时长，绝无隐藏自动续费；加油包点数永不过期。</p>
          <div className="cu-period-pill" role="tablist" aria-label="切换时长周期">
            <button type="button" role="tab" aria-selected={cycle === "month"} className={cycle === "month" ? "on" : ""} onClick={() => setCycle("month")}>
              月卡
            </button>
            <button type="button" role="tab" aria-selected={cycle === "quarter"} className={cycle === "quarter" ? "on" : ""} onClick={() => setCycle("quarter")}>
              季卡 · <em className="tone-blue">省 16%</em>
            </button>
            <button type="button" role="tab" aria-selected={cycle === "year"} className={cycle === "year" ? "on" : ""} onClick={() => setCycle("year")}>
              年卡 · <em className="tone-ai">6.3 折</em>
            </button>
          </div>
        </header>

        <div className="cu-tier-grid">
          {TIER_LIST.map((tier) => {
            const info = infoOf(tier.id);
            const mine = Boolean(user && user.plan === tier.id);
            const amount = tier.id === "free" ? 0 : info?.price[cycle] ?? null;
            const metrics = buildTierMetrics(tier, info);
            const bullets = buildTierBullets(tier, info);

            return (
              <div key={tier.id} className={`cu-tier-card ${tier.highlight ? "is-pro" : ""}`}>
                <div className="cu-tier-top">
                  <strong>{tier.enName} {tier.zhName}</strong>
                  {mine ? (
                    <em className="cu-badge-cur">当前</em>
                  ) : tier.tag ? (
                    <em className="cu-badge-pro">{tier.tag}</em>
                  ) : null}
                </div>
                <p className="cu-tier-lead">{tier.lead}</p>

                <div className="cu-tier-price-block">
                  <div className="cu-tier-price">
                    <b>{tier.id === "free" ? "¥0" : formatPrice(amount)}</b>
                    <span>{tier.id === "free" ? "/ 永久" : `/ ${periodUnit(cycle)}`}</span>
                  </div>
                  <small className="cu-tier-sub">{formatSubPriceLine(tier, info)}</small>
                </div>

                <div className="cu-tier-metrics" aria-label="核心配额">
                  {metrics.map((m, idx) => (
                    <span key={idx} className="cu-tier-metric">
                      <b>{m.value}</b>
                      {m.unit && <em>{m.unit}</em>}
                    </span>
                  ))}
                </div>

                {mine && tier.id !== "free" && periodEnd !== null && (
                  <div className="plx-until">有效期至 {formatDate(periodEnd)}</div>
                )}
                {mine && tier.id !== "free" && upcoming.length > 0 && (
                  <div className="plx-lines">{upcoming.map((line) => <span key={line}>{line}</span>)}</div>
                )}
                {mine && tier.id === "free" && expired && (
                  <div className="plx-lines"><span className="warn">{expired.text}</span></div>
                )}

                <div className="cu-tier-cta">
                  {tier.id === "free" ? (
                    <button type="button" className="btn btn-soft wide cu-pill-btn" onClick={onEnter}>免费开始使用</button>
                  ) : (() => {
                    const paidId = tier.id as PaidPlanId;
                    const btnClass = tier.highlight ? "btn btn-primary wide cu-pill-btn" : "btn cu-btn-outline wide cu-pill-btn";
                    if (online && typeof amount === "number" && amount > 0) {
                      return (
                        <button
                          type="button"
                          className={btnClass}
                          onClick={() => startBuy({ kind: "plan", plan: paidId, period: cycle, price: amount })}
                        >
                          买断 {tier.enName} {cycleNoun}
                        </button>
                      );
                    }
                    if (catalog.purchase.redeem) {
                      return (
                        <button type="button" className={btnClass} onClick={startRedeem}>
                          兑换码开通 {tier.enName}
                        </button>
                      );
                    }
                    return (
                      <WaitlistButton
                        topic={tier.topic!}
                        label={`买断 ${tier.enName} ${cycleNoun}`}
                        className={btnClass}
                      />
                    );
                  })()}
                </div>

                <ul className="cu-tier-list">
                  {bullets.map((line) => (
                    <li key={line}>
                      <Icon name="check" size={14} />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>

        {/* 2. 新人体验卡与永久点数加油包（低噪克制，去重“永不过期”） */}
        <div className="cu-packs-block">
          <div className="cu-packs-head">
            <div>
              <h2>体验卡与永久点数包</h2>
              <span>无需会员 · 点数永不过期 · 失败自动退点</span>
            </div>
            <div className="cu-packs-meta">
              <span>含商用授权 · 支持对公开票</span>
              {catalog.purchase.redeem && (
                <button type="button" className="link-btn" onClick={startRedeem}>
                  <Icon name="key" size={13} />
                  使用兑换码
                </button>
              )}
            </div>
          </div>

          <div className="cu-packs-grid">
            <button
              type="button"
              className={`cu-pack-card is-trial ${!trialEligible ? "is-used" : ""}`}
              disabled={!trialEligible}
              onClick={() => handleAddonAction({
                kind: "trial",
                sku: trial.id,
                title: trial.name,
                price: trial.price ?? 0,
                points: trial.points,
                bonusProDays: trial.proDays,
              })}
            >
              <div className="cu-pack-top">
                <strong>新人 7 天体验卡</strong>
                <em className="cu-pack-chip ai">{trialEligible ? `限购 ${trial.limitPerUser} 次` : "已领取"}</em>
              </div>
              <div className="cu-pack-price">
                <b className="tone-ai">{formatPrice(trial.price)}</b>
                <span>{trial.points} 点 + {trial.proDays} 天 Pro</span>
              </div>
              <div className="cu-pack-foot">
                <span>7 天内升季/年卡全额抵扣</span>
                <em className="tone-ai">立即体验 →</em>
              </div>
            </button>

            {packs.map((pack) => {
              const packPrice = pack.price ?? 0;
              const unitCost = pack.points > 0 && packPrice > 0 ? `约 ¥${(packPrice / pack.points).toFixed(2)}/点` : "";
              const labelMap: Record<string, string> = {
                "pack-100": "轻量包 · 100 点",
                "pack-500": "主力包 · 500 点",
                "pack-2000": "重度包 · 2,000 点",
              };
              const chip = pack.recommended ? { text: "推荐", blue: true } : null;
              const ctaMap: Record<string, string> = {
                "pack-100": "购买 →",
                "pack-500": "购买 →",
                "pack-2000": "购买 →",
              };
              const footNote = pack.bonusProDays > 0
                ? `赠 ${pack.bonusProDays} 天 Pro 优先队列`
                : "随时叠加 · 含商用授权";

              return (
                <button
                  key={pack.id}
                  type="button"
                  className="cu-pack-card"
                  onClick={() => handleAddonAction({
                    kind: "pack",
                    sku: pack.id,
                    title: labelMap[pack.id] ?? pack.name,
                    price: packPrice,
                    points: pack.points,
                    bonusProDays: pack.bonusProDays,
                  })}
                >
                  <div className="cu-pack-top">
                    <strong>{labelMap[pack.id] ?? pack.name}</strong>
                    {chip && <em className={`cu-pack-chip ${chip.blue ? "blue" : ""}`}>{chip.text}</em>}
                  </div>
                  <div className="cu-pack-price">
                    <b>{formatPrice(pack.price)}</b>
                    <span>{unitCost}</span>
                  </div>
                  <div className="cu-pack-foot">
                    <span>{footNote}</span>
                    <em className="tone-blue">{ctaMap[pack.id] ?? "立即购买 →"}</em>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. 紧凑企业定制条 */}
      <section className="v3-ent-strip">
        <div>
          <strong>大型工作室与企业版 · 按需定制</strong>
          <span>多项目共享算力池、无限团队席位、内网私有化部署评估、专属技术对接与对公转账开票（1 个工作日内响应）。</span>
        </div>
        <button type="button" className="btn btn-ghost cu-pill-btn" onClick={() => go("contact")}>
          联系商务咨询
          <Icon name="arrowRight" size={15} />
        </button>
      </section>

      {login && <LoginDialog onClose={() => setLogin(false)} />}
      {redeem && <RedeemDialog onClose={() => setRedeem(false)} onRedeemed={refreshBilling} />}
      {order && (
        order.kind === "plan" ? (
          <CheckoutDialog plan={order.plan} period={order.period} price={order.price} onClose={() => setOrder(undefined)} />
        ) : (
          <CheckoutDialog
            kind={order.kind}
            sku={order.sku}
            title={order.title}
            price={order.price}
            points={order.points}
            bonusProDays={order.bonusProDays}
            onClose={() => setOrder(undefined)}
          />
        )
      )}

      {/* 4. 四档权益明细对比 */}
      <section className="v3-section">
        <Intro title="四档权益明细对比" body="免费版即享完整本地工作流，按团队算力与云端协作需求自由选择。" />
        <div className="mkt-plan-table">
          <div className="mkt-plan-row head">
            <span />
            {TIER_LIST.map((tier) => <b key={tier.id}>{tier.zhName}</b>)}
          </div>
          {compareRows.map(([label, cells, dev]) => (
            <div key={label} className="mkt-plan-row">
              <span>{label}{dev && <span className="soon-tag">{DEV_TAG}</span>}</span>
              {cells.map((cell, index) => (
                <em key={index} className={cell}>
                  {cell === "yes" ? <Icon name="check" size={15} /> : cell === "no" ? "—" : cell}
                </em>
              ))}
            </div>
          ))}
        </div>
      </section>

      <CardGrid columns={pricingCards.length} items={pricingCards} />

      <section className="v3-section">
        <Intro title="关于定价与点数的常见问题" />
        <Faq items={pricingFaq} />
      </section>
    </>
  );
}
