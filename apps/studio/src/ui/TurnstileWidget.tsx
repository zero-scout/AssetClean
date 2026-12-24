import { useEffect, useRef, useState } from "react";
import "./turnstile.css";

declare global {
  interface Window {
    [name: `assetCleanTurnstileReady${number}`]: (() => void) | undefined;
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          size: "compact" | "normal";
          theme?: "auto" | "light" | "dark";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => boolean;
          "timeout-callback"?: () => void;
          "unsupported-callback"?: () => void;
          retry?: "auto" | "never";
        },
      ) => string;
      remove?: (widgetId: string) => void;
    };
  }
}

const WAIT_MS = 12_000;
let loadAttempt = 0;
let scriptPromise: Promise<void> | null = null;

function ensureTurnstileScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  if (window.turnstile) return Promise.resolve();
  scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const source = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    // 移除超时的 script 不一定会中止浏览器下载。重试用官方 onload 回调区分仍在途的请求。
    const retrying = loadAttempt > 0;
    const ready = `assetCleanTurnstileReady${loadAttempt++}` as const;
    if (retrying) window[ready] = () => finish(!!window.turnstile);
    script.src = retrying ? source + "&onload=" + ready : source;
    script.async = true;
    script.defer = true;
    // 失败的脚本不会再次触发 load。移除它，让下一次手动重试重新加载。
    const timer = window.setTimeout(() => finish(false), WAIT_MS);
    function finish(ok: boolean) {
      window.clearTimeout(timer);
      script.onload = script.onerror = null;
      if (retrying) delete window[ready];
      scriptPromise = null;
      if (ok) return resolve();
      script.remove();
      reject(new Error("Turnstile 加载失败"));
    }
    script.onload = () => {
      // 官方回调可能晚于脚本的 load 事件，重试时等它完成初始化。
      if (!retrying || !window.turnstile) finish(!!window.turnstile);
    };
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export function TurnstileWidget({
  siteKey,
  action,
  resetKey = 0,
  onToken,
}: {
  siteKey?: string;
  action?: string;
  resetKey?: number;
  onToken: (token: string) => void;
}) {
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const hostRef = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [size, setSize] = useState<"compact" | "normal">();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // 标准和自适应组件均至少需要 300px，弹窗内可用空间小于视口。
    const measure = () => {
      // 手机切到邮箱或收起弹窗时布局宽度可能为零，不要因此重建验证。
      const width = host.clientWidth;
      if (width) setSize(width < 300 ? "compact" : "normal");
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      if (!host.clientWidth) setSize("compact");
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [siteKey]);

  useEffect(() => {
    onTokenRef.current("");
    setMessage("");
    if (!siteKey || !size) return;
    let cancelled = false;
    let widgetId: string | null = null;
    // 等待提示不打断仍在进行的验证，迟到的成功回调仍然有效。
    const timer = window.setTimeout(() => {
      if (!cancelled) setMessage("人机验证用时较长。");
    }, WAIT_MS);
    function update(token: string, notice = "") {
      if (cancelled) return;
      window.clearTimeout(timer);
      onTokenRef.current(token);
      setMessage(notice);
    }

    void ensureTurnstileScript()
      .then(() => {
        if (cancelled || !hostRef.current || !window.turnstile) return;
        hostRef.current.innerHTML = "";
        widgetId = window.turnstile.render(hostRef.current, {
          sitekey: siteKey,
          size,
          ...(action ? { action } : {}),
          theme: "auto",
          retry: "never",
          callback: token => update(token),
          "expired-callback": () => update("", "人机验证已过期。"),
          "timeout-callback": () => update("", "人机验证超时。"),
          "unsupported-callback": () => update("", "当前浏览器不支持人机验证。"),
          "error-callback": () => {
            update("", "人机验证未完成。");
            return true;
          },
        });
      })
      .catch(() => update("", "无法加载人机验证。"));

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (widgetId && window.turnstile?.remove) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // ignore
        }
      }
    };
  }, [siteKey, action, resetKey, size, attempt]);

  if (!siteKey) return null;
  return <>
    <div ref={hostRef} className="turnstile-host" />
    {message && <div className="turnstile-help">
      <span role="status">{message}若一直转圈，请切换网络或用系统浏览器打开原链接。</span>
      <button type="button" onClick={() => setAttempt(n => n + 1)}>重新验证</button>
    </div>}
  </>;
}
