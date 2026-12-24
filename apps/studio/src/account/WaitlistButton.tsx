import { useState, type FormEvent } from "react";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";
import { ApiError, joinWaitlist, useAccount, useJoined, type WaitlistTopic } from "./api";

const TITLES: Record<WaitlistTopic, string> = {
  "plan-indie": "独立版",
  "plan-pro": "专业版",
  "plan-team": "团队版",
  "engine-cocos2x": "Cocos 2.x 版",
  "engine-unity": "Unity 版",
  "engine-godot": "Godot 版",
  "engine-unreal": "Unreal Engine 版",
};

function WaitlistDialog({ topic, onClose }: { topic: WaitlistTopic; onClose: () => void }) {
  const { user } = useAccount();
  const [email, setEmail] = useState(user?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await joinWaitlist(topic, email.trim());
      setDone(true);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "操作失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={`${TITLES[topic]}上线时通知我`} icon="bell" onClose={onClose} width={420}>
      {done ? (
        <div className="login">
          <p className="dialog-note"><Icon name="check" size={14} />已登记。{TITLES[topic]}开放时，我们会发邮件到 {email.trim()}，只通知这一次。</p>
          <button className="btn btn-primary wide" onClick={onClose}>好的</button>
        </div>
      ) : (
        <form className="login" onSubmit={submit}>
          <label className="form-field"><span>邮箱</span><input autoFocus type="email" required placeholder="you@studio.com" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
          <button className="btn btn-primary wide" type="submit" disabled={busy || !email.trim()}>{busy ? "正在提交…" : "登记邮箱"}</button>
          <p className="dialog-note"><Icon name="shield" size={14} />邮箱只用来发这一次上线通知，不会用于其他用途。</p>
        </form>
      )}
    </Dialog>
  );
}

/** “上线时通知我”：点开后填邮箱登记；这个浏览器登记过就显示“已登记”。 */
export function WaitlistButton({ topic, label = "上线时通知我", doneLabel = "已登记，上线后通知你", className = "btn btn-primary", children }: {
  topic: WaitlistTopic;
  label?: string;
  doneLabel?: string;
  className?: string;
  children?: never;
}) {
  const joined = useJoined(topic);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} disabled={joined} onClick={() => setOpen(true)}>
        {joined && <Icon name="check" size={15} />}{joined ? doneLabel : label}
      </button>
      {open && <WaitlistDialog topic={topic} onClose={() => setOpen(false)} />}
    </>
  );
}
