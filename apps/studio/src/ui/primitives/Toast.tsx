import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../Icon";

export type ToastTone = "info" | "success" | "error";
export type ToastAction = { label: string; onAction: () => void | Promise<void> };
export type ToastMessage = {
  id?: string;
  tone: ToastTone;
  message: string;
  action?: ToastAction;
  testId?: string;
  onDismiss?: () => void;
  duration?: number;
};

type ToastEntry = ToastMessage & { id: string; sequence: number };
type ToastApi = { show: (toast: ToastMessage) => string; dismiss: (id: string) => void };
const ToastContext = createContext<ToastApi | undefined>(undefined);
const ICONS: Record<ToastTone, IconName> = { info: "info", success: "check", error: "alert" };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<ToastEntry[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: string) => {
    setEntries((current) => current.filter((entry) => entry.id !== id));
  }, []);

  const show = useCallback((toast: ToastMessage) => {
    const sequence = ++nextId.current;
    const id = toast.id ?? `toast-${sequence}`;
    const entry = { ...toast, id, sequence };
    setEntries((current) => [...current.filter((item) => item.id !== id), entry].slice(-3));
    return id;
  }, []);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastHost entries={entries} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const toast = useContext(ToastContext);
  if (!toast) throw new Error("useToast must be used inside ToastProvider");
  return toast;
}

export function ToastHost({ entries, onDismiss }: { entries: ToastEntry[]; onDismiss: (id: string) => void }) {
  if (typeof document === "undefined" || entries.length === 0) return null;
  return createPortal(
    <div className="ui-toast-host" aria-label="通知">
      {entries.map((entry) => <ToastItem key={entry.sequence} entry={entry} onDismiss={onDismiss} />)}
    </div>,
    document.body,
  );
}

/** 编辑区使用同一套通知交互，但预留状态栏空间，避免遮住可操作的内容。 */
export function InlineNotice({ notice, duration = 0, testId }: { notice: ToastMessage; duration?: number; testId?: string }) {
  const [dismissed, setDismissed] = useState<ToastMessage>();
  const dismiss = useCallback(() => setDismissed(notice), [notice]);
  if (dismissed === notice) return null;
  return <ToastItem key={notice.message} entry={{ ...notice, id: "status", duration, testId }} onDismiss={dismiss} />;
}

function ToastItem({ entry, onDismiss }: { entry: ToastMessage & { id: string }; onDismiss: (id: string) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remaining = useRef(entry.duration ?? 5200);
  useEffect(() => {
    if (paused || entry.duration === 0) return;
    const start = performance.now();
    const timer = window.setTimeout(() => onDismiss(entry.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [entry.duration, entry.id, onDismiss, paused]);

  return (
    <div
      className={`toast ui-toast ${entry.tone}`}
      role={entry.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <span className="toast-icon"><Icon name={ICONS[entry.tone]} size={15} /></span>
      <span className="toast-text" data-testid={entry.testId}>{entry.message}</span>
      {entry.action && <button className="ui-toast-action" type="button" onClick={() => {
        void entry.action?.onAction();
        onDismiss(entry.id);
      }}>{entry.action.label}</button>}
      <button
        className="toast-close"
        type="button"
        onClick={() => {
          entry.onDismiss?.();
          onDismiss(entry.id);
        }}
        title="关闭提示"
        aria-label="关闭提示"
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
