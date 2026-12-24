import type { HTMLAttributes } from "react";

export function Surface({ tone = "content", className = "", ...props }: HTMLAttributes<HTMLDivElement> & {
  tone?: "page" | "content" | "control";
}) {
  return <div {...props} className={`ui-surface ui-surface--${tone} ${className}`} />;
}
