import { useEffect, useId, useRef, type ReactNode } from "react";
import { BRAND } from "./brand";
import { BrandMark } from "./BrandMark";
import { Icon, type IconName } from "./Icon";
import { useTheme } from "./theme";
import { Button } from "./primitives/Button";
import { useToast } from "./primitives/Toast";

export type Notice = { tone: "info" | "success" | "error"; message: string };

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const label = theme === "light" ? "切换到深色" : "切换到浅色";
  return (
    <button className="icon-btn theme-toggle" onClick={toggle} title={label} aria-label={label}>
      <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
    </button>
  );
}

/** 顶栏：左边标志 + 产品名（点它回首页），中间、右边放各模式自己的内容。 */
export function AppBar({ onHome, children, center, actions }: { onHome?: () => void; children?: ReactNode; center?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="appbar">
      <div className="appbar-left">
        <button className="appbar-brand" onClick={onHome} disabled={!onHome} title={onHome ? "回到首页" : BRAND.name}>
          <BrandMark size={26} />
          <span className="brand-name">{BRAND.name}</span>
        </button>
        {children}
      </div>
      <div className="appbar-center">{center}</div>
      <div className="appbar-actions">
        {actions}
        <ThemeToggle />
      </div>
    </header>
  );
}

/** 浮在画布上的提示，换了新提示会重新出现；testId 给自动化测试读文字用。 */
export function Toast({ notice, testId, duration = 0, onDismiss }: { notice: Notice; testId?: string; duration?: number; onDismiss?: () => void }) {
  const { show, dismiss } = useToast();
  const id = useId();
  const close = useRef(onDismiss);
  close.current = onDismiss;
  useEffect(() => {
    show({ id, ...notice, testId, duration, onDismiss: () => close.current?.() });
    return () => dismiss(id);
  }, [dismiss, duration, id, notice, show, testId]);
  return null;
}

export function BusyOverlay({ label }: { label: string }) {
  return (
    <div className="busy-overlay" role="status">
      <div className="busy-card">
        <span className="spinner" />
        <span>{label}</span>
      </div>
    </div>
  );
}

export function zoomPercent(zoom: number) {
  return zoom < 0.05 ? Math.max(0.1, Math.round(zoom * 1000) / 10) : Math.round(zoom * 100);
}

export function ZoomControls({ zoom, onZoomIn, onZoomOut, onFit, onActual, onZoom }: { zoom: number; onZoomIn?: () => void; onZoomOut?: () => void; onFit?: () => void; onActual?: () => void; onZoom?: (zoom: number) => void }) {
  const small = zoom < 0.05;
  const percent = zoomPercent(zoom);
  return (
    <div className="zoom-controls">
      {onZoomOut && <button className="icon-btn" onClick={onZoomOut} disabled={zoom <= 0.05} title="缩小（Ctrl -）" aria-label="缩小"><Icon name="zoomOut" /></button>}
      {onZoom && <input className="zoom-slider" type="range" min={small ? percent : 5} max={800} step={small ? 0.1 : 1} value={percent} onChange={(event) => onZoom(Number(event.target.value) / 100)} aria-label="缩放" aria-valuetext={percent + "%"} title="拖动缩放" />}
      <button className="zoom-value" onClick={onActual} disabled={!onActual} title={onActual ? "实际大小（Shift 0）" : undefined}>{percent}%</button>
      {onZoomIn && <button className="icon-btn" onClick={onZoomIn} disabled={zoom >= 8} title="放大（Ctrl +）" aria-label="放大"><Icon name="zoomIn" /></button>}
      {onFit && <button className="icon-btn" onClick={onFit} title="适应屏幕（Shift 1）" aria-label="适应屏幕"><Icon name="fit" /></button>}
    </div>
  );
}

/** 窄屏在同一份文档、历史与选区上切换面板，画布保留实际可测的尺寸。 */
export function WorkspaceNav({ tabs }: { tabs: Array<[IconName, string, boolean, () => void]> }) {
  return (
    <nav className="narrow-guard workspace-nav" aria-label="工作区面板">
      {tabs.map(([icon, label, active, pick]) =>
        <Button key={label} variant="ghost" aria-pressed={active} onClick={pick}>
          <Icon name={icon} size={17} />{label}
        </Button>
      )}
    </nav>
  );
}

/** 右侧属性面板里的一组。 */
export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="insp-section">
      <header>
        <h3>{title}</h3>
        {hint && <span className="muted">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

export function EmptyState({ icon, title, detail }: { icon: IconName; title: string; detail: string }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name={icon} size={22} /></span>
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  );
}

export function LocalBadge({ cloud = false }: { cloud?: boolean }) {
  return (
    <span className="local-badge" title={cloud ? "当前项目已关联云端。项目和素材会上传，实际同步状态见顶栏。" : "本机编辑在浏览器内完成。开启云同步或使用在线服务时会发送相关内容。"}>
      <Icon name={cloud ? "cloud" : "shield"} size={13} />{cloud ? "云端项目" : "本地处理"}
    </span>
  );
}
