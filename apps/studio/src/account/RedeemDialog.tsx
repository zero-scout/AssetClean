import { useState, type FormEvent } from "react";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";
import { refreshAiQuota } from "./ai";
import { ApiError, peekUserId, redeemCode } from "./api";
import { formatDate, planName } from "./plans";

/** 兑换码对话框：官网套餐页、工作台套餐对话框、设置页共用（通过 redeem.tsx 按需加载）。支持套餐时长卡、新人体验卡与永久积分加油包。 */
export default function RedeemDialog({ onClose, onRedeemed }: { onClose: () => void; /** 兑换成功后立刻调用（刷新账单等） */ onRedeemed?: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await redeemCode(code.trim());
      const userId = peekUserId();
      if (userId !== null) void refreshAiQuota(userId, true);
      const until = result.periodEnd === null ? "" : `，有效期至 ${formatDate(result.periodEnd)}`;
      if (result.itemKind === "trial") {
        const pts = result.points ?? 50;
        const days = result.bonusDays ?? 7;
        setDone(`已兑换新人 ${days} 天专业体验卡：到账 ${pts} 永久点数${until}。`);
      } else if (result.itemKind === "pack") {
        const pts = result.points ?? 0;
        const bonus = result.bonusDays ? `，并额外获赠 ${result.bonusDays} 天专业版优先权益` : "";
        setDone(`已兑换 ${pts.toLocaleString("zh-CN")} 永久 AI 点数${bonus}。`);
      } else {
        const name = planName(result.plan);
        // 兑换的档和兑换后生效的档不同：兑换的这一档排在后面，等当前档到期后才生效
        setDone(result.effectivePlan === result.plan ? `已开通${name}${until}。` : `已兑换${name}，将在${planName(result.effectivePlan)}到期后生效${until}。`);
      }
      onRedeemed?.();
    } catch (problem) {
      setError(problem instanceof ApiError && problem.status === 429 ? "尝试次数太多，请稍后再试" : problem instanceof ApiError ? problem.message : "兑换失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="使用兑换码" icon="gift" onClose={onClose} width={420}>
      {done ? (
        <div className="login">
          <p className="dialog-note"><Icon name="check" size={14} />{done}</p>
          <button className="btn btn-primary wide" onClick={onClose}>好的</button>
        </div>
      ) : (
        <form className="login" onSubmit={submit}>
          <label className="form-field">
            <span>兑换码（支持套餐卡 / 体验卡 / 积分加油包）</span>
            <input autoFocus required maxLength={40} spellCheck={false} autoComplete="off" autoCapitalize="characters" placeholder="AC-XXXX-XXXX-XXXX" value={code} onChange={(event) => { setCode(event.target.value); setError(undefined); }} />
          </label>
          {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
          <button className="btn btn-primary wide" type="submit" disabled={busy || !code.trim()}>{busy ? "正在兑换…" : "兑换"}</button>
          <p className="dialog-note"><Icon name="shield" size={14} />兑换码不区分大小写，空格和连字符会被忽略；每个兑换码只能使用一次。</p>
        </form>
      )}
    </Dialog>
  );
}
