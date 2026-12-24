import type { MouseEvent, ReactNode } from "react";
import { STUDIO_TITLES, type StudioTool } from "../studio-tools";
import { BrandMark } from "../ui/BrandMark";
import { Icon } from "../ui/Icon";
import { BRAND } from "../ui/brand";
import { ThemeToggle } from "../ui/chrome";
import { IconButton } from "../ui/primitives/Button";
import { useCommandContext } from "./command-context";
import { shortcutLabel } from "./commands";
import type { ToolContext } from "./toolPanels";
import "./studio-shell.css";

export interface StudioPageProps {
  onBack: () => void;
  projectCrumb?: { id: string; name: string };
  onNavigate?: (path: string) => void;
  guideReplaySignal?: number;
  context?: ToolContext;
}

export function StudioShell({ studio, projectCrumb, onBack, onNavigate, actions, children }: StudioPageProps & {
  studio: StudioTool;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const commands = useCommandContext();
  const origin = projectCrumb ? `/editor/${encodeURIComponent(projectCrumb.id)}` : "/workbench/tools";

  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (!onNavigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(event.currentTarget.pathname);
  }

  return (
    <div className="studio-shell" data-studio={studio}>
      <header className="studio-topbar">
        <a className="studio-brand" href="/" onClick={follow} aria-label={`${BRAND.name} 首页`}>
          <BrandMark size={26} /><span>{BRAND.name}</span>
        </a>
        <IconButton size="sm" aria-label="返回上一页" title="返回上一页" onClick={onBack}><Icon name="arrowLeft" size={16} /></IconButton>
        <nav className="studio-crumbs" aria-label="面包屑">
          <a href="/workbench" onClick={follow}>工作台</a>
          <Icon name="chevronRight" size={13} />
          <a href={origin} onClick={follow} title={projectCrumb?.name}>{projectCrumb?.name ?? "工具箱"}</a>
          <Icon name="chevronRight" size={13} />
          <h1 aria-current="page">{STUDIO_TITLES[studio]}</h1>
        </nav>
        {actions && <div className="studio-actions">{actions}</div>}
        <button type="button" className="studio-command" aria-label="搜索或跳转" title="搜索或跳转（Ctrl / ⌘ K）" onClick={commands.open}>
          <Icon name="search" size={15} /><span>搜索或跳转…</span><kbd>{shortcutLabel("Ctrl+K")}</kbd>
        </button>
        <ThemeToggle />
      </header>
      <main className="studio-content" aria-label={STUDIO_TITLES[studio]}>{children}</main>
    </div>
  );
}
