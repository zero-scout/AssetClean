import { useEffect, useState } from "react";
import { quotaHasPoints, useAiQuota } from "./ai";
import { ApiError, fetchReferral, isAbortError, onAccountChange, onBeforeSignOut, useAccount, type ReferralSummary } from "./api";
import { catalogHasAiPoints, usePlans } from "./plans";
import { copyText } from "../shell/clipboard";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";
import "./invite-dialog.css";

export function inviteDialogCopy(aiPointsOn: boolean): { title: string; lead: string } {
  if (aiPointsOn) {
    return {
      title: "邀请好友得 AI 点数",
      lead: "每成功邀请 1 位好友使用你的邀请码或专属链接完成注册，双方各获赠 20 点 AI 点数（长期有效、不随月清零，单账号最多累计 10 次 / 200 点）。",
    };
  }
  return {
    title: "邀请好友",
    lead: "当前服务器暂未开启 AI 服务。你仍可分享专属邀请码或链接邀请好友注册；邀请关系会被记录，待 AI 服务开启后相关点数权益将自动生效。",
  };
}

export function InviteDialog({ onClose, onLogin, onPlans }: { onClose: () => void; onLogin?: () => void; onPlans?: () => void }) {
  const { user } = useAccount();
  const catalog = usePlans();
  const aiQuota = useAiQuota();
  const aiPointsOn = catalogHasAiPoints(catalog) || quotaHasPoints(aiQuota);
  const copyMeta = inviteDialogCopy(aiPointsOn);

  const [data, setData] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [copyError, setCopyError] = useState<string>();

  useEffect(() => {
    if (!user) {
      setData(null);
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    const offBefore = onBeforeSignOut(abort);
    const offChange = onAccountChange((next) => {
      if (!next) abort();
    });
    setLoading(true);
    setError(undefined);
    fetchReferral(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof ApiError ? err.message : "读取邀请信息失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      abort();
      offBefore();
      offChange();
    };
  }, [user?.id]);

  const inviteUrl = data && typeof window !== "undefined" ? `${window.location.origin}/?ref=${data.code}` : "";

  const copy = async (kind: "code" | "link", text: string) => {
    if (!text) return;
    setCopyError(undefined);
    const ok = await copyText(text);
    if (ok) {
      setCopied(kind);
      window.setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 2000);
    } else {
      setCopied(null);
      setCopyError("复制失败，请手动选中复制");
    }
  };

  return (
    <Dialog
      title={copyMeta.title}
      icon="gift"
      onClose={onClose}
      width={460}
      footer={
        <>
          {onPlans && <button className="btn btn-ghost" onClick={() => { onClose(); onPlans(); }}>查看套餐</button>}
          {!user && onLogin
            ? <button className="btn btn-primary" onClick={() => { onClose(); onLogin(); }}>登录 / 注册</button>
            : <button className="btn btn-primary" onClick={onClose}>完成</button>}
        </>
      }
    >
      <p className="plans-lead">{copyMeta.lead}</p>

      {!user ? (
        <div className="invite-card">
          <Icon name="users" size={20} />
          <div>
            <strong>登录后获取你的专属邀请码</strong>
            <span>系统会为每个账号生成唯一的 8 位邀请码与邀请链接。</span>
          </div>
        </div>
      ) : loading ? (
        <p className="muted">正在生成邀请信息…</p>
      ) : error ? (
        <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>
      ) : data && (
        <div className="invite-box">
          <div className="referral-row">
            <div>
              <span className="invite-label">我的邀请码</span>
              <code className="referral-code">{data.code}</code>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy("code", data.code)}>
              <Icon name={copied === "code" ? "check" : "copy"} size={13} />{copied === "code" ? "已复制" : "复制邀请码"}
            </button>
          </div>
          <div className="referral-row link">
            <input type="text" readOnly value={inviteUrl} aria-label="邀请链接" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void copy("link", inviteUrl)}>
              <Icon name={copied === "link" ? "check" : "copy"} size={13} />{copied === "link" ? "已复制" : "复制邀请链接"}
            </button>
          </div>
          {copied && (
            <p className="dialog-note" role="status"><Icon name="check" size={14} />已复制到剪贴板。</p>
          )}
          {copyError && (
            <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{copyError}</div>
          )}
          <div className="invite-stats">
            <div><span>已成功邀请</span><b>{data.invitedCount} / {data.maxInvites} 人</b></div>
            {aiPointsOn || data.earnedPoints > 0 ? (
              <div><span>累计获赠点数</span><b>+{data.earnedPoints} 点</b></div>
            ) : (
              <div><span>点数权益</span><b>AI 开启后生效</b></div>
            )}
          </div>
          {data.pendingCount > 0 && (
            <p className="dialog-note"><Icon name="info" size={14} />另有 {data.pendingCount} 位好友已提交注册，待对方完成邮箱验证后自动记录。</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
