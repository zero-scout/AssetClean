import { useState } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";
import { TurnstileWidget } from "../ui/TurnstileWidget";
import { ApiError, sendVerifyEmail, useAccount } from "./api";

/** “重新发送验证邮件”：按钮 + 发送后的反馈（开启 Turnstile 时自动弹出安全验证框，不破坏横幅排版）。 */
export function ResendVerifyButton({ className = "link-btn", label = "重新发送验证邮件" }: { className?: string; label?: string }) {
  const { features } = useAccount();
  const siteKey = features.turnstileSiteKey;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string }>();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [token, setToken] = useState("");
  const [resetKey, setResetKey] = useState(0);

  const send = async (turnstileToken?: string) => {
    setBusy(true);
    setNote(undefined);
    try {
      await sendVerifyEmail(turnstileToken);
      setNote({ tone: "ok", text: "验证邮件已发送，请查收邮箱。" });
      setDialogOpen(false);
    } catch (problem) {
      setNote({
        tone: "err",
        text:
          problem instanceof ApiError && problem.status === 429
            ? "发送太频繁，请稍后再试。"
            : problem instanceof ApiError
              ? problem.message
              : "发送失败，请稍后再试。",
      });
      if (siteKey) {
        setToken("");
        setResetKey((k) => k + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClick = () => {
    if (siteKey) {
      setNote(undefined);
      setToken("");
      setResetKey((k) => k + 1);
      setDialogOpen(true);
      return;
    }
    void send();
  };

  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={handleClick}>{busy ? "正在发送…" : label}</button>
      {note && !dialogOpen && <span className={`resend-note ${note.tone}`} role={note.tone === "err" ? "alert" : "status"}>{note.text}</span>}
      {dialogOpen && siteKey && typeof document !== "undefined" && createPortal(
        <Dialog title="重新发送验证邮件" onClose={() => setDialogOpen(false)} width={380}>
          <div className="login">
            <p className="login-text">请完成下方人机安全验证后重新发送邮箱验证链接。</p>
            <TurnstileWidget siteKey={siteKey} action="verify_send" resetKey={resetKey} onToken={setToken} />
            {note?.tone === "err" && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{note.text}</div>}
            <button type="button" className="btn btn-primary wide" disabled={busy || !token} onClick={() => void send(token)}>
              {busy ? "正在发送…" : "发送验证邮件"}
            </button>
          </div>
        </Dialog>,
        document.body,
      )}
    </>
  );
}
