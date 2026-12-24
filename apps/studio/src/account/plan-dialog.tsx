import { Suspense, lazy } from "react";

const Loaded = lazy(() => import("./PlansDialog"));

export function PlansDialog({ onClose }: { onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <Loaded onClose={onClose} />
    </Suspense>
  );
}
