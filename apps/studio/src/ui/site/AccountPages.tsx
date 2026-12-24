import "./account-pages.css";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, resetPassword, resetPasswordWithCode, useAccount, verifyEmail, verifyEmailWithCode } from "../../account/api";
import { ResendVerifyButton } from "../../account/ResendVerify";
import type { AccountLink } from "../../router";
import { isSixDigitCode, isValidEmailInput, LoginDialog, sanitizeVerificationCode } from "../../account/LoginDialog";
import { Icon, type IconName } from "../Icon";
import { SiteFooter, SiteNav, type Go } from "./layout";


/* ==========================================================================
   邮件里的两个链接：验证邮箱、重置密码。
   外壳沿用官网的顶栏和页脚，中间一张居中的卡片。
   ========================================================================== */

type Props = { kind: AccountLink; token: string; go: Go; onEnter: () => void };

export function AccountPage({ kind, token, go, onEnter }: Props) {
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [kind]);
  return (
    <div className="site">
      <div className="site-backdrop" aria-hidden="true" />
      <SiteNav current={null} go={go} onEnter={onEnter} />
      <main className="site-main page-account">
        {kind === "verify" ? <VerifyCard token={token} onEnter={onEnter} /> : <ResetCard token={token} onEnter={onEnter} />}
      </main>
      <SiteFooter go={go} onEnter={onEnter} />
    </div>
  );
}

function Card({ icon, tone, title, children }: { icon: IconName; tone?: "ok" | "err"; title: string; children: ReactNode }) {
  return (
    <section className="acct-card">
      <span className={`acct-mark ${tone ?? ""}`}><Icon name={icon} size={22} /></span>
      <h1>{title}</h1>
      {children}
    </section>
  );
}

/* 验证令牌只能用一次：开发模式下 effect 会跑两遍，同一个令牌只发一次请求 */
const attempts = new Map<string, Promise<void>>();

type VerifyState = { step: "working" } | { step: "done" } | { step: "invalid" } | { step: "failed"; message: string };

export function VerifyCard({ token, onEnter }: { token: string; onEnter: () => void }) {
  const { user, ready } = useAccount();
  const [state, setState] = useState<VerifyState>(() => (token ? { step: "working" } : { step: "invalid" }));
  const [login, setLogin] = useState(false);
  const [tick, setTick] = useState(0);
  const [code, setCode] = useState("");
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeError, setCodeError] = useState<string>();

  useEffect(() => {
    let alive = true;
    // 没有令牌（链接被截断、令牌已经从地址栏读走后刷新）：直接显示“链接无效”
    if (!token) {
      setState({ step: "invalid" });
      return;
    }
    // 等首次会话确认后再用一次性链接，否则返回的账号会被误判为中途切换。
    if (!ready) return;
    setState({ step: "working" });
    const key = `${token}#${tick}`;
    let attempt = attempts.get(key);
    if (!attempt) {
      attempt = verifyEmail(token);
      attempts.set(key, attempt);
    }
    attempt.then(
      () => alive && setState({ step: "done" }),
      (problem: unknown) => {
        if (!alive) return;
        setState(problem instanceof ApiError && problem.status === 400 ? { step: "invalid" } : { step: "failed", message: problem instanceof ApiError ? problem.message : "验证失败，请稍后再试。" });
      },
    );
    return () => {
      alive = false;
    };
  }, [token, tick, ready]);

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!isSixDigitCode(code)) {
      setCodeError("请输入 6 位数字邮箱验证码");
      return;
    }
    setCodeBusy(true);
    setCodeError(undefined);
    try {
      await verifyEmailWithCode(code.trim());
      setState({ step: "done" });
    } catch (problem) {
      setCodeError(problem instanceof ApiError ? problem.message : "验证失败，请稍后再试。");
    } finally {
      setCodeBusy(false);
    }
  };

  if (state.step === "working") {
    return (
      <section className="acct-card" role="status">
        <span className="acct-mark"><span className="spinner" /></span>
        <h1>正在验证…</h1>
        <p>正在确认邮箱，请稍候。</p>
      </section>
    );
  }
  if (state.step === "done" || (state.step === "invalid" && ready && user?.emailVerified)) {
    return (
      <Card icon="check" tone="ok" title="邮箱已验证">
        <p>现在可以使用云端项目与共享了。</p>
        <button className="btn btn-primary wide" onClick={onEnter}>进入工作台<Icon name="arrowRight" size={15} /></button>
      </Card>
    );
  }
  if (state.step === "failed") {
    return (
      <Card icon="alert" tone="err" title="暂时无法验证">
        <p>{state.message}</p>
        <button className="btn btn-primary wide" onClick={() => setTick((value) => value + 1)}>重试</button>
      </Card>
    );
  }
  return (
    <Card icon="alert" tone="err" title="链接无效或已过期">
      {!ready ? <p>验证链接无效，或者已经超过有效期。</p> : user ? (
        <>
          <p>如果邮箱客户端截断了验证链接，可直接输入邮件里的 6 位验证码：</p>
          <form className="acct-form" onSubmit={submitCode}>
            <label className="form-field">
              <span>6 位邮箱验证码</span>
              <input
                className="login-code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="6 位数字验证码"
                value={code}
                onChange={(event) => setCode(sanitizeVerificationCode(event.target.value))}
              />
            </label>
            {codeError && <div className="acct-problem" role="alert"><Icon name="alert" size={14} />{codeError}</div>}
            <button className="btn btn-primary wide" type="submit" disabled={codeBusy}>{codeBusy ? "正在验证…" : "验证邮箱"}</button>
          </form>
          <div className="login-or"><span>或者</span></div>
          <p className="acct-sub">没收到邮件？可以给 {user.email} 重新发送一封验证邮件。</p>
          <div className="acct-actions"><ResendVerifyButton className="btn btn-ghost wide" /></div>
        </>
      ) : (
        <>
          <p>验证链接无效，或者已经超过有效期。登录后可直接输入邮件里的 6 位验证码，或重新发送验证邮件。</p>
          <button className="btn btn-primary wide" onClick={() => setLogin(true)}>登录</button>
        </>
      )}
      {login && <LoginDialog onClose={() => setLogin(false)} />}
    </Card>
  );
}

export function ResetCard({ token, onEnter }: { token: string; onEnter: () => void }) {
  const [resetEmail, setResetEmail] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [step, setStep] = useState<"form" | "done" | "invalid">(token ? "form" : "invalid");
  const [forgot, setForgot] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    setStep(token ? "form" : "invalid");
    setError(undefined);
  }, [token]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 8) return setError("密码至少 8 位");
    if (password !== again) return setError("两次输入的密码不一致");
    setBusy(true);
    setError(undefined);
    try {
      await resetPassword(token, password);
      setStep("done");
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 400) setStep("invalid");
      else setError(problem instanceof ApiError ? problem.message : "重置失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  const submitWithCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!isValidEmailInput(resetEmail)) return setError("请输入正确的邮箱地址");
    if (!isSixDigitCode(resetCode)) return setError("请输入 6 位数字重置验证码");
    if (password.length < 8) return setError("密码至少 8 位");
    if (password !== again) return setError("两次输入的密码不一致");
    setBusy(true);
    setError(undefined);
    try {
      await resetPasswordWithCode(resetEmail.trim(), resetCode.trim(), password);
      setStep("done");
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "重置失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  if (step === "done") {
    return (
      <Card icon="check" tone="ok" title="密码已重置">
        <p>新密码已生效，你已经登录。</p>
        <button className="btn btn-primary wide" onClick={onEnter}>进入工作台<Icon name="arrowRight" size={15} /></button>
      </Card>
    );
  }
  if (step === "invalid") {
    return (
      <Card icon="alert" tone="err" title="链接无效或已过期">
        <p>如果邮箱客户端截断了重置链接，可直接输入邮箱、邮件里的 6 位重置验证码和新密码完成重置：</p>
        <form className="acct-form" onSubmit={submitWithCode}>
          <label className="form-field">
            <span>邮箱</span>
            <input
              type="email"
              required
              autoComplete="email"
              placeholder="you@studio.com"
              value={resetEmail}
              onChange={(event) => setResetEmail(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>6 位重置验证码</span>
            <input
              className="login-code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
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
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>再输入一次</span>
            <input
              type="password"
              required
              autoComplete="new-password"
              placeholder="再次输入新密码"
              value={again}
              onChange={(event) => setAgain(event.target.value)}
            />
          </label>
          {error && <div className="acct-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
          <button className="btn btn-primary wide" type="submit" disabled={busy}>{busy ? "请稍候…" : "重置密码并登录"}</button>
        </form>
        <div className="login-or"><span>或者</span></div>
        <button type="button" className="btn btn-ghost wide" onClick={() => setForgot(true)}>重新申请</button>
        {forgot && <LoginDialog initialMode="forgot" onClose={() => setForgot(false)} />}
      </Card>
    );
  }
  return (
    <section className="acct-card">
      <span className="acct-mark"><Icon name="key" size={22} /></span>
      <h1>设置新密码</h1>
      <p>输入新密码，完成后会直接登录。</p>
      <form className="acct-form" onSubmit={submit}>
        <label className="form-field"><span>新密码</span><input ref={first} type="password" required autoComplete="new-password" placeholder="至少 8 位" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        <label className="form-field"><span>再输入一次</span><input type="password" required autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} /></label>
        {error && <div className="acct-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
        <button className="btn btn-primary wide" type="submit" disabled={busy}>{busy ? "请稍候…" : "重置密码"}</button>
      </form>
    </section>
  );
}
