import { Suspense, lazy } from "react";
import type { CheckoutDialogProps } from "./CheckoutDialog";

export type { CheckoutDialogProps } from "./CheckoutDialog";

/* 结算确认对话框的按需加载入口：不打开就不下载（官网套餐页和工作台套餐对话框共用）。 */
const Loaded = lazy(() => import("./CheckoutDialog"));

export function CheckoutDialog(props: CheckoutDialogProps) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
