import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "ai" | "ok" | "warn" | "err";

export function Badge({ tone = "neutral", children, className = "" }: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return <span className={`ui-badge ui-badge--${tone} ${className}`}>{children}</span>;
}

export function StatusDot({ tone = "neutral", label, className = "" }: {
  tone?: BadgeTone;
  label: string;
  className?: string;
}) {
  return <span className={`ui-status ui-status--${tone} ${className}`}><i aria-hidden="true" />{label}</span>;
}
