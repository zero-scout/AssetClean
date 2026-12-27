// 声明层序后再加载组件，防止静态依赖中的样式先注册 feature 层。
import "./styles/tokens.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { enterStudio } from "./beta/guard";
import { preloadInitialRoute } from "./route-chunks";
import { initRouting, parseRoute } from "./router";
import { StaleBoundary, installStaleGuard } from "./stale";
import "./ui/theme";
import "./styles/primitives.css";
// 仅打包等宽代码/数值字体（--mono 首位即 JetBrains Mono Variable）；
// 正文与标题字体栈在 tokens.css 中优先命中操作系统原生字体（PingFang SC / Microsoft YaHei / Segoe UI / system-ui）。
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles.css";

const retry = document.getElementById("boot-retry");
if (retry) retry.dataset.started = "1";
try { sessionStorage.removeItem("assetclean.boot-retry"); } catch { /* 本机存储不可用时只提供手动重试。 */ }
installStaleGuard();
// 旧哈希网址换成普通路径、邮件链接里的令牌读进内存——必须在第一次渲染之前
initRouting();

const initialRoute = parseRoute(window.location.pathname);

if (retry && (retry.dataset.missingStyles || document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')?.sheet === null)) {
  retry.dataset.show = "1";
} else void enterStudio().then(async allowed => {
  if (!allowed) return;
  await preloadInitialRoute(initialRoute).catch(() => undefined);
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <StaleBoundary>
        <App />
      </StaleBoundary>
    </StrictMode>,
  );
});
