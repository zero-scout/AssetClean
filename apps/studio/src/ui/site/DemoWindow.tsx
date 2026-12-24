import type { ReactNode } from "react";
import { Icon } from "../Icon";

export function DemoWindow({ title, extra, className, children }: { title: ReactNode; extra?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div className={`demo-win ${className ?? ""}`}>
      <div className="demo-bar">
        <span className="demo-bar-icon" aria-hidden="true"><Icon name="layers" size={13} /></span>
        <span className="demo-title">{title}</span>
        {extra && <span className="demo-extra">{extra}</span>}
      </div>
      {children}
    </div>
  );
}
