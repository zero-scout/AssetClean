import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ToastProvider } from "@ui";

// 账号菜单与设置页的退出错误通过应用级通知报告，与 App 的挂载方式保持一致。
export function renderAccount(children: ReactNode) {
  return renderToStaticMarkup(createElement(ToastProvider, { children }));
}
