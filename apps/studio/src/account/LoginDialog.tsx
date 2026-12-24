import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useToast } from "@ui";
import { ApiError, isSigningOut, requestPasswordReset, resetPasswordWithCode, sendRegisterCode, signIn, signOut, signUp, useAccount } from "./api";
import { navigateTo } from "../router";
import { Dialog } from "../shell/Dialog";
import { BrandMark } from "../ui/BrandMark";
import { Icon } from "../ui/Icon";
import { TurnstileWidget } from "../ui/TurnstileWidget";
import { t, useLocale } from "../ui/i18n";

export function useSignOut() {
  const [signingOut, setSigningOut] = useState(false);
  const { show } = useToast();
  async function logout() {
    if (isSigningOut()) return;
    setSigningOut(true);
    try {
      await signOut();
    } catch (error) {
      const message = error instanceof ApiError && error.code === "account_changed"
        ? "登录账号已变化，请刷新页面确认当前账号。"
        : "未能确认退出，请检查网络后重试。";
      show({ id: "logout-error", tone: "error", message });
    } finally {
      setSigningOut(false);
    }
  }
  return { signingOut, logout };
}

export function SignOutButton({ className = "btn btn-ghost btn-sm" }: { className?: string }) {
  const { signingOut, logout } = useSignOut();
  const [locale] = useLocale();
  return (
    <button className={className} disabled={signingOut} onClick={() => void logout()}>
      {signingOut ? "正在退出…" : t("退出登录", locale)}
    </button>
  );
}

type LoginMode = "login" | "signup" | "forgot";

export function sanitizeVerificationCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function isSixDigitCode(value: string): boolean {
  return /^\d{6}$/.test(value.trim());
}

export function isValidEmailInput(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function LoginDialog({ onClose, initialMode = "login" }: { onClose: () => void; initialMode?: LoginMode }) {
  const { features } = useAccount();
  const signupCodeId = useId();
  const [mode, setMode] = useState<LoginMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [codeHint, setCodeHint] = useState<string>();
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showResetTurnstile, setShowResetTurnstile] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 注册成功后（服务器能发信且未通过验证码即时验证时）停在“验证邮件已发送”这一步；找回密码发送验证码后停在第二步输入验证码设新密码
  const [done, setDone] = useState<"registered" | "reset-sent">();
  const aliveRef = useRef(true);
  const flowSeqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const countdownActive = cooldown > 0;
  useEffect(() => {
    if (!countdownActive) return;
    const timer = setInterval(() => {
      setCooldown((seconds) => (seconds <= 1 ? 0 : seconds - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [countdownActive]);

  const resetTurnstile = () => {
    if (!features.turnstileSiteKey) return;
    setTurnstileToken("");
    setTurnstileResetKey((k) => k + 1);
  };

  const switchMode = (next: LoginMode) => {
    flowSeqRef.current += 1;
    setBusy(false);
    setMode(next);
    setCode("");
    setSendingCode(false);
    setCooldown(0);
    setCodeHint(undefined);
    setResetCode("");
    setNewPassword("");
    setConfirmPassword("");
    setShowResetTurnstile(false);
    setTurnstileToken("");
    setTurnstileResetKey((k) => k + 1);
    setError(undefined);
    setDone(undefined);
  };

  const handleSendRegisterCode = async () => {
    const trimmedEmail = email.trim();
    if (!isValidEmailInput(trimmedEmail)) {
      setError("请先输入正确的邮箱地址");
      return;
    }
    if (features.turnstileSiteKey && !turnstileToken) {
      setError("请先完成下方人机安全验证");
      return;
    }
    const seq = flowSeqRef.current;
    setSendingCode(true);
    setError(undefined);
    setCodeHint(undefined);
    try {
      const result = await sendRegisterCode(trimmedEmail, turnstileToken || undefined);
      if (!aliveRef.current || flowSeqRef.current !== seq) return;
      const seconds = typeof result.cooldownSeconds === "number" && result.cooldownSeconds > 0 ? Math.ceil(result.cooldownSeconds) : 60;
      setCooldown(seconds);
      setCodeHint(`验证码已发送至 ${trimmedEmail}，10 分钟内有效，如未收到请检查垃圾箱`);
    } catch (problem) {
      if (!aliveRef.current || flowSeqRef.current !== seq) return;
      if (problem instanceof ApiError && problem.status === 429) {
        const retry =
          typeof problem.data.retryAfterSeconds === "number"
            ? problem.data.retryAfterSeconds
            : typeof problem.data.cooldownSeconds === "number"
              ? problem.data.cooldownSeconds
              : 0;
        if (retry > 0) setCooldown(Math.ceil(retry));
      }
      setError(problem instanceof ApiError ? problem.message : "发送失败，请稍后再试");
    } finally {
      if (aliveRef.current && flowSeqRef.current === seq) {
        setSendingCode(false);
        resetTurnstile();
      }
    }
  };

  const handleResendResetCode = async () => {
    const trimmedEmail = email.trim();
    if (!isValidEmailInput(trimmedEmail)) {
      setError("请输入正确的邮箱地址");
      return;
    }
    if (features.turnstileSiteKey && !turnstileToken) {
      setShowResetTurnstile(true);
      setError("请先完成下方人机安全验证后再重新发送");
      return;
    }
    const seq = flowSeqRef.current;
    setSendingCode(true);
    setError(undefined);
    setCodeHint(undefined);
    try {
      await requestPasswordReset(trimmedEmail, turnstileToken || undefined);
      if (!aliveRef.current || flowSeqRef.current !== seq) return;
      setCooldown(60);
      setShowResetTurnstile(false);
      setCodeHint(`重置验证码已重新发送至 ${trimmedEmail}，10 分钟内有效，如未收到请检查垃圾箱`);
    } catch (problem) {
      if (!aliveRef.current || flowSeqRef.current !== seq) return;
      if (problem instanceof ApiError && problem.status === 429) {
        const retry =
          typeof problem.data.retryAfterSeconds === "number"
            ? problem.data.retryAfterSeconds
            : typeof problem.data.cooldownSeconds === "number"
              ? problem.data.cooldownSeconds
              : 0;
        if (retry > 0) setCooldown(Math.ceil(retry));
      }
      setError(problem instanceof ApiError ? problem.message : "发送失败，请稍后再试");
    } finally {
      if (aliveRef.current && flowSeqRef.current === seq) {
        setSendingCode(false);
        resetTurnstile();
      }
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (mode === "forgot" && !isValidEmailInput(email)) {
      setError("请输入正确的邮箱地址");
      return;
    }
    if (mode === "signup" && features.mail && !isSixDigitCode(code)) {
      setError("请输入 6 位数字邮箱验证码");
      return;
    }
    if (mode === "signup" && password.length < 8) {
      setError("密码至少 8 位");
      return;
    }
    if ((mode === "signup" || mode === "forgot") && features.turnstileSiteKey && !turnstileToken) {
      setError("请先完成下方人机安全验证");
      return;
    }
    const seq = flowSeqRef.current;
    setBusy(true);
    setError(undefined);
    try {
      if (mode === "forgot") {
        await requestPasswordReset(email.trim(), turnstileToken || undefined);
        if (!aliveRef.current || flowSeqRef.current !== seq) return;
        setDone("reset-sent");
        setCooldown(60);
        setResetCode("");
        setNewPassword("");
        setConfirmPassword("");
        setCodeHint(undefined);
        setShowResetTurnstile(false);
        resetTurnstile();
      } else if (mode === "login") {
        await signIn(email.trim(), password);
        if (aliveRef.current && flowSeqRef.current === seq) onClose();
      } else {
        const result = await signUp(
          email.trim(),
          password,
          undefined,
          undefined,
          turnstileToken || undefined,
          features.mail ? code.trim() : undefined,
        );
        if (!aliveRef.current || flowSeqRef.current !== seq) return;
        if (features.mail && !result.user?.emailVerified) setDone("registered");
        else onClose();
      }
    } catch (problem) {
      if (!aliveRef.current || flowSeqRef.current !== seq) return;
      setError(problem instanceof ApiError ? problem.message : "操作失败，请稍后再试");
      if (mode === "signup" || mode === "forgot") resetTurnstile();
    } finally {
      if (aliveRef.current && flowSeqRef.current === seq) setBusy(false);
    }
  };

  const submitResetWithCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!isSixDigitCode(resetCode)) {
      setError("请输入 6 位数字重置验证码");
      return;
    }
    if (newPassword.length < 8) {
      setError("密码至少 8 位");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }
    const seq = flowSeqRef.current;
    setBusy(true);
    setError(undefined);
    try {
      await resetPasswordWithCode(email.trim(), resetCode.trim(), newPassword);
      if (aliveRef.current && flowSeqRef.current === seq) onClose();
    } catch (problem) {
      if (!aliveRef.current || flowSeqRef.current !== seq) return;
      setError(problem instanceof ApiError ? problem.message : "重置失败，请稍后再试");
    } finally {
      if (aliveRef.current && flowSeqRef.current === seq) setBusy(false);
    }
  };

  const title = done === "registered" ? "注册成功" : mode === "forgot" ? "找回密码" : mode === "login" ? "登录" : "注册";
  let body: ReactNode;
  if (done === "registered") {
    body = (
      <div className="login">
        <BrandMark size={44} />
        <p className="login-text"><Icon name="check" size={14} />验证邮件已发送至 {email.trim()}，请在邮件里点击链接完成验证。验证后可使用云端项目与共享。</p>
        <button className="btn btn-primary wide" onClick={onClose}>完成</button>
      </div>
    );
  } else if (mode === "forgot" && !features.mail) {
    body = (
      <div className="login">
        <BrandMark size={44} />
        <p className="login-text">当前未开通邮件服务，请通过“联系我们”提交找回申请。</p>
        <button className="btn btn-primary wide" onClick={() => { navigateTo({ page: "site", name: "contact" }); onClose(); }}>前往联系我们</button>
        <button type="button" className="link-btn" onClick={() => switchMode("login")}>返回登录</button>
      </div>
    );
  } else if (mode === "forgot") {
    body = done === "reset-sent" ? (
      <form className="login" onSubmit={submitResetWithCode}>
        <BrandMark size={44} />
        <p className="login-text">
          <Icon name="check" size={14} />
          <span>如果该邮箱已注册，6 位重置验证码已发送至 {email.trim()}（10 分钟内有效）。也可点击邮件里的链接。</span>
        </p>
        <label className="form-field">
          <span>6 位验证码</span>
          <input
            className="login-code-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            placeholder="6 位数字验证码"
            value={resetCode}
            onChange={(event) => setResetCode(sanitizeVerificationCode(event.target.value))}
          />
        </label>
        <label className="form-field">
          <span>新密码</span>
          <input
            type="password"
            required
            autoComplete="new-password"
            placeholder="至少 8 位"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
        </label>
        <label className="form-field">
          <span>再输入一次</span>
          <input
            type="password"
            required
            autoComplete="new-password"
            placeholder="再次输入新密码"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
          />
        </label>
        {showResetTurnstile && (
          <TurnstileWidget siteKey={features.turnstileSiteKey} action="forgot" resetKey={turnstileResetKey} onToken={setTurnstileToken} />
        )}
        {codeHint && <p className="login-hint" role="status">{codeHint}</p>}
        {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
        <button className="btn btn-primary wide" type="submit" disabled={busy}>{busy ? "请稍候…" : "重置密码并登录"}</button>
        <div className="login-links">
          <button
            type="button"
            className="link-btn"
            disabled={sendingCode || cooldown > 0 || busy}
            onClick={() => void handleResendResetCode()}
          >
            {sendingCode ? "发送中…" : cooldown > 0 ? `${cooldown}s 后重发` : "重新发送验证码"}
          </button>
          <button type="button" className="link-btn" onClick={() => switchMode("login")}>返回登录</button>
        </div>
      </form>
    ) : (
      <form className="login" onSubmit={submit}>
        <BrandMark size={44} />
        <p className="login-text">输入注册时使用的邮箱，我们会发送 6 位重置验证码到你的邮箱。</p>
        <label className="form-field"><span>邮箱</span><input type="email" required autoFocus placeholder="you@studio.com" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <TurnstileWidget siteKey={features.turnstileSiteKey} action="forgot" resetKey={turnstileResetKey} onToken={setTurnstileToken} />
        {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
        <button className="btn btn-primary wide" type="submit" disabled={busy || (Boolean(features.turnstileSiteKey) && !turnstileToken)}>{busy ? "请稍候…" : "发送重置验证码"}</button>
        <button type="button" className="link-btn" onClick={() => switchMode("login")}>返回登录</button>
      </form>
    );
  } else {
    body = (
      <form className="login" onSubmit={submit}>
        <BrandMark size={44} />
        <div className="segmented login-switch">
          <button type="button" className={mode === "login" ? "on" : ""} onClick={() => switchMode("login")}>登录</button>
          <button type="button" className={mode === "signup" ? "on" : ""} onClick={() => switchMode("signup")}>注册</button>
        </div>
        <label className="form-field">
          <span>邮箱</span>
          <input
            type="email"
            required
            placeholder="you@studio.com"
            readOnly={busy || sendingCode}
            autoComplete="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (codeHint) setCodeHint(undefined);
            }}
          />
        </label>
        {mode === "signup" && features.mail && (
          <div className="form-field">
            <label htmlFor={signupCodeId}>邮箱验证码</label>
            <div className="login-code-row">
              <input
                id={signupCodeId}
                className="login-code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="6 位数字验证码"
                value={code}
                onChange={(event) => setCode(sanitizeVerificationCode(event.target.value))}
              />
              <button
                type="button"
                className="btn btn-ghost login-code-btn"
                disabled={sendingCode || cooldown > 0 || busy}
                onClick={() => void handleSendRegisterCode()}
              >
                {sendingCode ? "发送中…" : cooldown > 0 ? `${cooldown}s 后重发` : "发送验证码"}
              </button>
            </div>
            {codeHint && <p className="login-hint" role="status">{codeHint}</p>}
          </div>
        )}
        <label className="form-field"><span>密码</span><input type="password" required placeholder={mode === "login" ? "输入密码" : "至少 8 位"} autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {mode === "signup" && (
          <>
            <TurnstileWidget siteKey={features.turnstileSiteKey} action="signup" resetKey={turnstileResetKey} onToken={setTurnstileToken} />
          </>
        )}
        {mode === "login" && <button type="button" className="link-btn login-forgot" onClick={() => switchMode("forgot")}>忘记密码？</button>}
        {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
        <button className="btn btn-primary wide" type="submit" disabled={busy || sendingCode || (mode === "signup" && Boolean(features.turnstileSiteKey) && !turnstileToken)}>{busy ? "请稍候…" : mode === "login" ? "登录" : "注册并登录"}</button>
        <div className="login-or"><span>或者</span></div>
        <div className="login-alt">
          <button type="button" className="btn btn-ghost" disabled title="第三方登录暂未开放，请使用邮箱登录"><Icon name="users" size={15} />微信登录</button>
          <button type="button" className="btn btn-ghost" disabled title="第三方登录暂未开放，请使用邮箱登录"><Icon name="globe" size={15} />Google 登录</button>
        </div>
        <p className="dialog-note">第三方登录暂未开放，目前请使用邮箱登录 / 注册。</p>
        <p className="dialog-note"><Icon name="shield" size={14} />本地项目保存在当前浏览器中。选择转为云端项目后，设计稿和素材会同步至服务器。</p>
      </form>
    );
  }
  return <Dialog title={title} onClose={onClose} width={420}>{body}</Dialog>;
}
