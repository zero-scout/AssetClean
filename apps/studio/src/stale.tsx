import { Component, useEffect, useState, type ReactNode } from "react";

export function RouteFallback({ children }: { children?: ReactNode }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 9000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!slow) return children;
  return <p className="boot-retry" role="status">页面加载较慢，可以继续等待或<a href="" data-reload>重新加载</a>。</p>;
}

/* ==========================================================================
   发布新版本之后，已经打开的旧页面去请求已经不存在的分包（懒加载页面）会失败：
   “Failed to fetch dynamically imported module”。处理办法：自动整页刷新一次拿到新版本；
   30 秒内不重复刷新（用 sessionStorage 记时间），刷新后仍然失败就显示一句提示，不留白屏。
   ========================================================================== */

const KEY = "assetclean.reloaded";
const WINDOW_MS = 30_000;

/** 各浏览器对“分包加载失败”的报错文字不同。 */
export function isChunkError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /dynamically imported module|importing a module script failed|error loading dynamically imported|Unable to preload|ChunkLoadError|Loading chunk .* failed/i.test(text);
}

/** 整页刷新一次。30 秒内刷新过（或读不了 sessionStorage）就不刷新，返回 false。 */
export function reloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY));
    if (Number.isFinite(last) && last > 0 && Date.now() - last < WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** 在入口调用一次：Vite 预加载分包失败时刷新；刷新过了就放行，让错误交给下面的 StaleBoundary 显示提示。 */
export function installStaleGuard(): void {
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadOnce()) event.preventDefault();
  });
}

function StaleNotice({ chunk }: { chunk: boolean }) {
  return (
    <div role="alert" style={{ display: "grid", placeItems: "center", minHeight: "100vh", padding: 24, textAlign: "center" }}>
      <div style={{ display: "grid", justifyItems: "center", gap: 12, maxWidth: 360 }}>
        <strong style={{ fontSize: 20 }}>{chunk ? "页面有更新，请刷新" : "页面出了点问题，请刷新"}</strong>
        <p style={{ margin: 0, color: "var(--text-2)", fontSize: 14, lineHeight: 1.7 }}>
          {chunk ? "网站刚刚发布了新版本，当前页面需要刷新后才能继续使用。" : "刷新页面后通常可以恢复。本机项目不会丢失。"}
        </p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>刷新页面</button>
      </div>
    </div>
  );
}

/** 兜住 React.lazy 的加载失败：先自动刷新一次，刷新不了（或刷新后仍失败）显示提示而不是白屏。 */
export class StaleBoundary extends Component<{ children: ReactNode }, { error?: unknown; reloading: boolean }> {
  state: { error?: unknown; reloading: boolean } = { reloading: false };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    // 刷新是副作用，不放在渲染阶段（StrictMode 会把渲染跑两遍）
    if (isChunkError(error) && reloadOnce()) this.setState({ reloading: true });
  }

  render() {
    if (this.state.error === undefined) return this.props.children;
    if (this.state.reloading) return null;
    return <StaleNotice chunk={isChunkError(this.state.error)} />;
  }
}
