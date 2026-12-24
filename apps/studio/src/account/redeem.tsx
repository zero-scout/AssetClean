import { Suspense, lazy } from "react";

/* 兑换码对话框的按需加载入口：不打开就不下载。 */
const Loaded = lazy(() => import("./RedeemDialog"));

export function RedeemDialog({ onClose, onRedeemed }: { onClose: () => void; onRedeemed?: () => void }) {
  return (
    <Suspense fallback={null}>
      <Loaded onClose={onClose} onRedeemed={onRedeemed} />
    </Suspense>
  );
}
