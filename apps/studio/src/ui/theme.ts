import { useSyncExternalStore } from "react";

/** 浅色（严格默认：暖白纸面 #FBFAF6）/ 深色（石墨黑 #151719），颜色均定义在 styles/tokens.css。 */
export type Theme = "light" | "dark";

const KEY = "cus-theme";

function initialTheme(): Theme {
  if (typeof document === "undefined") return "light";
  const theme = document.documentElement?.dataset?.theme;
  if (theme === "dark" || theme === "light") return theme;
  // The independent theme script can arrive after the application on a slow connection.
  try { return window.localStorage.getItem(KEY) === "dark" ? "dark" : "light"; }
  catch { return "light"; }
}
let current: Theme = initialTheme();
const listeners = new Set<() => void>();

function apply(theme: Theme) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (root?.dataset) root.dataset.theme = theme;
  root?.classList?.toggle("theme-dark", theme === "dark");
  const color = root && typeof getComputedStyle === "function" ? getComputedStyle(root).getPropertyValue("--bg").trim() : "";
  const meta = document.querySelector?.('meta[name="theme-color"]');
  if (color && meta?.getAttribute("content")?.toLowerCase() !== color.toLowerCase()) meta?.setAttribute("content", color);
  // 强制同步刷新一次样式计算，避免 Chromium 合成层缓存导致切深色后局部面板滞后重绘
  if (root && "offsetHeight" in root) void root.offsetHeight;
}

apply(current);

export function setTheme(theme: Theme) {
  current = theme;
  apply(theme);
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // 存不了就只在这次打开时生效
  }
  listeners.forEach((listener) => listener());
}

export function useTheme(): [Theme, () => void] {
  const theme = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
  return [theme, () => setTheme(theme === "light" ? "dark" : "light")];
}
