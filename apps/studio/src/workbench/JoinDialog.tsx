import { useState, type FormEvent } from "react";
import { ApiError, useAccount } from "../account/api";
import { redeemInvite, type Redeemed } from "../cloud/api";
import "../cloud/cloud.css";
import { Dialog } from "../shell/Dialogs";
import { Icon } from "../ui/Icon";

/** 用邀请码加入：需要同意的会变成一条访问申请，不需要的直接成为成员。 */
export function JoinProjectDialog({ initialCode = "", onClose, onLogin, onDone }: {
  initialCode?: string;
  onClose: () => void;
  onLogin: () => void;
  /** 提交成功后（直接加入或发出了申请），用来刷新“共享给我”页面 */
  onDone: () => void;
}) {
  const { user } = useAccount();
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<Redeemed>();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const redeemed = await redeemInvite(code);
      setResult(redeemed);
      onDone();
    } catch (problem) {
      setError(problem instanceof ApiError || problem instanceof Error ? problem.message : "操作失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="加入项目" icon="link" onClose={onClose} width={440}>
      {result ? (
        <div className="join-result">
          {result.status === "joined" ? (
            <p className="dialog-note"><Icon name="check" size={14} />已加入「{result.projectName}」，权限是{result.role === "editor" ? "可编辑" : "仅查看"}。项目在“共享给我”里。</p>
          ) : (
            <p className="dialog-note"><Icon name="check" size={14} />已向「{result.projectName}」的主人提交申请。他同意后，项目会出现在“共享给我”里。</p>
          )}
          <button className="btn btn-primary wide" onClick={onClose}>好的</button>
        </div>
      ) : !user ? (
        <div className="join-result">
          <p className="dialog-note"><Icon name="info" size={14} />加入共享项目需要先登录。</p>
          <button className="btn btn-primary wide" onClick={onLogin}>登录 / 注册</button>
        </div>
      ) : (
        <form className="join-result" onSubmit={submit}>
          <label className="form-field">
            <span>邀请码</span>
            <input autoFocus value={code} onChange={(event) => setCode(event.target.value)} placeholder="比如 AB12-CD34" autoComplete="off" spellCheck={false} />
          </label>
          {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
          <button className="btn btn-primary wide" type="submit" disabled={busy || !code.trim()}>{busy ? "正在提交…" : "加入"}</button>
          <p className="dialog-note"><Icon name="info" size={14} />项目主人可以设成“需要同意”：那样会先发给他一条申请，他同意后你才能打开。</p>
        </form>
      )}
    </Dialog>
  );
}
