import { useEffect, useRef, useState } from "react";
import { copyText } from "../shell/clipboard";
import { Dialog } from "../shell/Dialog";
import { Icon, type IconName } from "../ui/Icon";
import { refreshAiQuota } from "./ai";
import { ApiError, cancelOrder, fetchBilling, fetchOrder, peekUserId, type Billing, type OrderInfo, type PlanId } from "./api";
import { clearPendingOrder } from "./pending-order";
import { formatDate, planName } from "./plans";
import "./checkout.css";

/* ==========================================================================
   支付结果居中弹窗：从支付页回来（/workbench/settings?order=<订单号>）或点“查看结果”后，
   在视口正中弹出模态框并每 2 秒轮询一次订单，最多 2 分钟。订单到达终态时清理待确认订单并刷新账单与点数。
   ========================================================================== */

const POLL_MS = 2000;
const POLL_LIMIT_MS = 2 * 60 * 1000;
const RANK: Record<PlanId, number> = { free: 0, indie: 1, pro: 2, team: 3 };

type Phase =
  | { kind: "checking" }
  | { kind: "paid"; text: string }
  | { kind: "timeout" }
  | { kind: "expired" }
  | { kind: "mismatch" }
  | { kind: "revoked" }
  | { kind: "notfound" }
  | { kind: "signin" }
  | { kind: "error"; message: string };

export type PayResultPhase = Phase;

type Tone = "info" | "ok" | "warn" | "err";

const VIEW: Record<
  Phase["kind"],
  { tone: Tone; icon: IconName; title: string; text: string | undefined; order: boolean; retry: boolean; contact: boolean }
> = {
  checking: {
    tone: "info",
    icon: "clock",
    title: "正在确认支付结果，请稍候…",
    text: "付款成功后通常几秒内自动到账，可在此等待或先关闭窗口在后台继续处理。",
    order: true,
    retry: false,
    contact: false,
  },
  paid: {
    tone: "ok",
    icon: "check",
    title: "支付成功",
    text: undefined,
    order: true,
    retry: false,
    contact: false,
  },
  timeout: {
    tone: "warn",
    icon: "clock",
    title: "暂未收到支付结果",
    text: "如果已经扣款，通常几分钟内会自动开通；也可以稍后在“我的订单”里查看，仍未到账请联系我们并提供订单号。",
    order: true,
    retry: true,
    contact: true,
  },
  expired: {
    tone: "warn",
    icon: "info",
    title: "订单已取消或超时",
    text: "未付款请重新下单；如果已经扣款请联系我们并提供订单号。",
    order: true,
    retry: false,
    contact: true,
  },
  mismatch: {
    tone: "err",
    icon: "alert",
    title: "支付金额异常",
    text: "支付金额与订单不符，已转人工处理，请联系我们并提供订单号。",
    order: true,
    retry: false,
    contact: true,
  },
  revoked: {
    tone: "warn",
    icon: "info",
    title: "订单已撤销",
    text: "该订单已被撤销。",
    order: true,
    retry: false,
    contact: false,
  },
  notfound: {
    tone: "warn",
    icon: "info",
    title: "找不到这个订单",
    text: "请核对订单号，或刷新订单列表后再试。",
    order: false,
    retry: false,
    contact: false,
  },
  signin: {
    tone: "warn",
    icon: "lock",
    title: "登录状态已失效",
    text: "请重新登录后再查看支付结果。",
    order: true,
    retry: true,
    contact: false,
  },
  error: {
    tone: "warn",
    icon: "alert",
    title: "暂时没能确认支付结果",
    text: undefined,
    order: true,
    retry: true,
    contact: true,
  },
};

/** 支付成功的文案：支持套餐时长卡、新人 7 天专业体验卡与永久积分加油包。 */
function paidText(
  order: OrderInfo,
  response: { plan?: PlanId; periodEnd?: number | null; itemKind?: "plan" | "trial" | "pack"; grantPoints?: number; bonusDays?: number },
  billing: Billing | undefined,
): string {
  const itemKind = order.itemKind ?? response.itemKind ?? "plan";
  const points = order.grantPoints ?? response.grantPoints ?? 0;
  const bonusDays = order.bonusDays ?? response.bonusDays ?? 0;
  const until = (end: number | null | undefined) => (end === null || end === undefined ? "" : `，有效期至 ${formatDate(end)}`);
  if (itemKind === "trial") {
    const end = response.periodEnd !== undefined ? response.periodEnd : billing?.periodEnd;
    return `已开通新人 ${bonusDays || 7} 天专业体验卡：到账 ${points || 50} 永久点数${until(end)}。`;
  }
  if (itemKind === "pack") {
    const bonus = bonusDays > 0 ? `，并额外赠送 ${bonusDays} 天专业版优先权益` : "";
    return `已购买永久积分加油包：到账 ${points.toLocaleString("zh-CN")} 永久点数${bonus}。`;
  }
  const bought: PlanId = order.plan ?? response.plan ?? "pro";
  const name = planName(bought);
  if (billing && billing.plan !== bought && RANK[billing.plan] > RANK[bought]) {
    // 更高档还在有效期内：这一档排在它到期之后，到期日从后续档位里找
    const later = billing.upcoming?.find((item) => item.plan === bought);
    return `已购买${name}，将在${planName(billing.plan)}到期后生效${until(later?.periodEnd)}。`;
  }
  const end = response.periodEnd !== undefined ? response.periodEnd : billing?.periodEnd;
  return `已开通${name}${until(end)}。`;
}

export type PayResultProps = {
  orderId: string;
  onClose: () => void;
  /** 订单到了终态（paid / expired / 金额不符 / 撤销 / 找不到）：刷新账单和待确认订单 */
  onSettled: () => void;
  /** 仅测试态预览用：省略时正常进入 checking 并轮询订单状态 */
  initialPhase?: PayResultPhase;
};

export function PayResultBar({ orderId, onClose, onSettled, initialPhase }: PayResultProps) {
  const [phase, setPhase] = useState<Phase>(() => initialPhase ?? { kind: "checking" });
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState<string>();
  const settledRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (initialPhase && attempt === 0) return;
    let stopped = false;
    settledRef.current = false;
    const deadline = Date.now() + POLL_LIMIT_MS;
    setPhase({ kind: "checking" });
    setCancelError(undefined);

    const settle = (next: Phase) => {
      if (stopped || settledRef.current) return;
      settledRef.current = true;
      clearPendingOrder(orderId);
      setPhase(next);
      onSettled();
    };

    const tick = async () => {
      try {
        const response = await fetchOrder(orderId);
        if (stopped || settledRef.current) return;
        const status = response.order.status;
        if (status === "paid") {
          // 顺手刷新全局登录状态里的套餐与 AI 点数余额；读不到账单就用响应里的信息
          const billing = await fetchBilling().catch(() => undefined);
          const uid = peekUserId();
          if (uid !== null) void refreshAiQuota(uid, true);
          settle({ kind: "paid", text: paidText(response.order, response, billing) });
          return;
        }
        if (status === "expired") return settle({ kind: "expired" });
        if (status === "amount_mismatch") return settle({ kind: "mismatch" });
        if (status === "revoked") return settle({ kind: "revoked" });
        // pending（以及将来可能出现的其他状态）：继续等
        if (Date.now() >= deadline) setPhase({ kind: "timeout" });
        else timerRef.current = window.setTimeout(() => void tick(), POLL_MS);
      } catch (problem) {
        if (stopped || settledRef.current) return;
        if (problem instanceof ApiError && problem.status === 404) return settle({ kind: "notfound" });
        if (problem instanceof ApiError && problem.status === 401) return setPhase({ kind: "signin" });
        // 网络抖动、服务暂时不可用：到时限之前继续试
        if (Date.now() >= deadline) setPhase({ kind: "error", message: problem instanceof Error ? problem.message : "请稍后再试" });
        else timerRef.current = window.setTimeout(() => void tick(), POLL_MS);
      }
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    };
  }, [orderId, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCancel = () => {
    setCanceling(true);
    setCancelError(undefined);
    void cancelOrder(orderId)
      .then(
        () => {
          settledRef.current = true;
          window.clearTimeout(timerRef.current);
          timerRef.current = undefined;
          clearPendingOrder(orderId);
          setPhase({ kind: "expired" });
          onSettled();
        },
        (problem: unknown) => setCancelError(problem instanceof Error ? problem.message : "取消失败，请稍后再试"),
      )
      .finally(() => setCanceling(false));
  };

  const view = VIEW[phase.kind];
  const desc =
    phase.kind === "paid"
      ? phase.text
      : phase.kind === "error"
        ? `${phase.message}。如果已经扣款，通常几分钟内会自动开通，也可以稍后再查一次。`
        : view.text;

  return (
    <Dialog title="支付结果" onClose={onClose} width={440}>
      <div
        className={`pay-result-modal ${view.tone}`}
        role={view.tone === "err" ? "alert" : "status"}
        aria-live="polite"
      >
        <div className={`pay-result-mark ${view.tone}`} aria-hidden="true">
          {phase.kind === "checking" ? (
            <span className="spinner pay-result-spinner" />
          ) : (
            <Icon name={view.icon} size={24} />
          )}
        </div>

        <div className="pay-result-copy">
          <strong className="pay-result-title">{view.title}</strong>
          {desc && <p className="pay-result-desc">{desc}</p>}
        </div>

        {view.order && (
          <div className="pay-result-order">
            <span className="pay-result-order-label">订单号</span>
            <code className="pay-result-order-code">{orderId}</code>
            <button
              type="button"
              className="link-btn pay-result-copy-btn"
              onClick={() => void copyText(orderId).then((ok) => ok && setCopied(true))}
            >
              {copied ? "已复制" : "复制"}
            </button>
          </div>
        )}

        {cancelError && (
          <p className="pay-result-error" role="alert">
            {cancelError}
          </p>
        )}

        <div className="pay-result-actions">
          {phase.kind === "checking" && (
            <>
              <button type="button" className="btn btn-ghost" disabled={canceling} onClick={handleCancel}>
                {canceling ? "正在取消…" : "取消订单"}
              </button>
              <button type="button" className="btn btn-primary" onClick={onClose}>
                后台等待
              </button>
            </>
          )}

          {phase.kind === "paid" && (
            <button type="button" className="btn btn-primary" onClick={onClose}>
              知道了
            </button>
          )}

          {phase.kind === "timeout" && (
            <>
              <button type="button" className="btn btn-ghost" disabled={canceling} onClick={handleCancel}>
                {canceling ? "正在取消…" : "取消订单"}
              </button>
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setAttempt((value) => value + 1)}>
                再查一次
              </button>
            </>
          )}

          {(phase.kind === "signin" || phase.kind === "error") && (
            <>
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setAttempt((value) => value + 1)}>
                再查一次
              </button>
            </>
          )}

          {(phase.kind === "expired" || phase.kind === "mismatch" || phase.kind === "revoked" || phase.kind === "notfound") && (
            <button type="button" className="btn btn-primary" onClick={onClose}>
              关闭
            </button>
          )}
        </div>

        {view.contact && (
          <div className="pay-result-help">
            <span>仍需协助？</span>
            <a className="link-btn" href="/contact">联系我们</a>
          </div>
        )}
      </div>
    </Dialog>
  );
}

export const PayResultDialog = PayResultBar;
