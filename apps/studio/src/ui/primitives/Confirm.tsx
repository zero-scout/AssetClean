import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export type ConfirmOptions = {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "secondary" | "danger";
};

type ConfirmRequest = { key: number; options: ConfirmOptions; resolve: (confirmed: boolean) => void };
type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | undefined>(undefined);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ConfirmRequest | null>(null);
  const activeRef = useRef<ConfirmRequest | null>(null);
  const sequence = useRef(0);
  const queueRef = useRef<ConfirmRequest[]>([]);

  useEffect(() => () => {
    activeRef.current?.resolve(false);
    for (const item of queueRef.current.splice(0)) item.resolve(false);
    activeRef.current = null;
  }, []);

  const confirm = useCallback<Confirm>((options) => new Promise((resolve) => {
    const request = { key: ++sequence.current, options, resolve };
    if (activeRef.current) queueRef.current.push(request);
    else {
      activeRef.current = request;
      setActive(request);
    }
  }), []);

  const settle = (confirmed: boolean) => {
    const current = activeRef.current;
    if (!current) return;
    current.resolve(confirmed);
    const next = queueRef.current.shift() ?? null;
    activeRef.current = next;
    setActive(next);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {active && (
        <ConfirmDialog
          key={active.key}
          {...active.options}
          onCancel={() => settle(false)}
          onConfirm={() => settle(true)}
        />
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm must be used inside ConfirmProvider");
  return confirm;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "确认",
  cancelLabel = "取消",
  variant = "secondary",
  onCancel,
  onConfirm,
}: ConfirmOptions & { onCancel: () => void; onConfirm: () => void }) {
  const descriptionId = useId();
  return (
    <Dialog
      title={title}
      icon={variant === "danger" ? "alert" : undefined}
      onClose={onCancel}
      size="sm"
      role="alertdialog"
      describedBy={descriptionId}
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel} data-dialog-initial="">{cancelLabel}</Button>
          <Button variant={variant} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      )}
    >
      <p id={descriptionId} className="ui-confirm-message">{message}</p>
    </Dialog>
  );
}
