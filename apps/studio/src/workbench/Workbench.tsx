import { boot, openStudio } from "../state/boot";
/// <reference types="vite/client" />
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { routePath, takeQueryParams, type StudioTool, type WorkbenchTab } from "../router";
import { STUDIO_TITLES, STUDIO_TOOLS } from "../studio-tools";
import { useDismiss } from "../shell/Menu";
import { shortcutLabel } from "../shell/commands";
import { Dialog } from "../shell/Dialog";
import { ShortcutsDialog } from "../shell/Dialogs";
import type { WorkbenchRequest } from "../shell/global-commands";
import { CANVAS_PRESETS, getTargetEngineMeta, loadPrefs, savePrefs, TARGET_ENGINES, useTargetEngine, type TargetEngineId } from "../shell/prefs";
import { BRAND } from "../ui/brand";
import { BrandMark } from "../ui/BrandMark";
import { LocalBadge, type Notice } from "../ui/chrome";
import { t, useLocale } from "../ui/i18n";
import { Icon, type IconName } from "../ui/Icon";
import { useTheme } from "../ui/theme";
import { useAccount } from "../account/api";
import { quotaHasPoints, useAiQuota } from "../account/ai";
import { planName, useReleaseMode } from "../account/plans";
import { ResendVerifyButton } from "../account/ResendVerify";
import { LoginDialog } from "../account/LoginDialog";
import { listRequests } from "../cloud/api";
import { filterProjectsForAccount, syncStored, unlinkLocal, uploadLocalProject } from "../cloud/sync";
import { revokeProjectUrls } from "../project-lifecycle";
import { WorkshopUpdate } from "./WorkshopUpdate";
import { WelcomeGuide } from "../onboarding/WelcomeGuide";
import { MicroTip } from "../onboarding/MicroTip";
import { chooseOnboardingEngine, markChecklistDone, resetOnboarding } from "../onboarding/onboarding";
import { downloadSamplePsd } from "../onboarding/SampleProject";
import "../onboarding/onboarding.css";
import "./workbench.css";
import "../styles/workspace-shell.css";
import "./workspace-nav.css";
import { LEARN_LESSON_META } from "../ui/site/learn-slugs";
import { CloudTab } from "./CloudTab";
import { AiHub, type CanvasAiEntry } from "./AiHub";
import { LearnCenter } from "./LearnCenter";
import { ToolsHub } from "./ToolsHub";
import { ApiKeysDialog } from "./ApiKeysDialog";
import { JoinProjectDialog } from "./JoinDialog";
import { PlansDialog, SidebarAccount, SupportButton } from "./extras";
import { RequestsTab } from "./RequestsTab";
import { SharedTab } from "./SharedTab";
import { deleteProject, duplicateProject, listProjects, loadAllFullProjects, loadProject, renameProject, restoreProject, storageUsage, trashProject, type ProjectSummary } from "./storage";
import { useConfirm, useToast, SegmentedControl, Skeleton, Menu, EmptyState } from "@ui";
import { relativeTime } from "./time";
import type { Skin } from "./voyageArt";
import { StudioTileMotif, type SemanticTone, type StudioMotifKind } from "./WorkbenchMotifs";

// 设置页的账户部分（改资料、改密码、登录设备、注销）：登录后打开设置页才加载
const AccountSettings = lazy(() => import("./AccountSettings").then((module) => ({ default: module.AccountSettings })));
const AccountDanger = lazy(() => import("./AccountSettings").then((module) => ({ default: module.AccountDanger })));

type Props = {
  tab: WorkbenchTab;
  /** 邀请链接带来的邀请码：打开“加入项目”并填好 */
  joinCode?: string;
  /** 导入备份包或新项目后自增，通知本地列表立即刷新 */
  importKey?: number;
  onTab: (tab: WorkbenchTab) => void;
  onLanding: () => void;
  busy: boolean;
  notice?: Notice;
  onNew: () => void;
  onImport: () => void;
  onImportPackage: () => void;
  onCreateTemplate: (name: string, skin?: Skin) => void;
  onOpenSample: () => void;
  onOpenStudio: (tool: StudioTool, framesMode?: "video") => void;
  onDropFile: (file: File) => void;
  onOpenProject: (id: string) => void;
  onOpenCanvasAi?: CanvasAiEntry;
  onPrefsChange?: () => void;
  onOpenCommands?: () => void;
  workbenchRequest?: WorkbenchRequest;
  onConsumeRequest?: () => void;
};

export const WORKBENCH_PRIMARY_NAV: ReadonlyArray<{ id: WorkbenchTab; label: string; icon: IconName; compact?: string }> = [
  { id: "dashboard", label: "工作台", icon: "home" },
  { id: "local", label: "我的项目", compact: "项目", icon: "folder" },
  { id: "tools", label: "工具箱", icon: "zap" },
  { id: "ai", label: "AI 创作", icon: "sparkle" },
  { id: "templates", label: "界面模板", compact: "模板", icon: "template" },
  { id: "learn", label: "教学中心", compact: "教学", icon: "book" },
];

export const PROJECTS_FAMILY_TABS: ReadonlyArray<WorkbenchTab> = [
  "local",
  "cloud",
  "shared",
  "requests",
  "trash",
];

export function isProjectsFamilyTab(tab: WorkbenchTab): boolean {
  return PROJECTS_FAMILY_TABS.includes(tab);
}

export function resolveActiveNavId(tab: WorkbenchTab): WorkbenchTab | null {
  if (isProjectsFamilyTab(tab)) return "local";
  return WORKBENCH_PRIMARY_NAV.some((item) => item.id === tab) ? tab : null;
}

export function shouldCollapseDashboardIntro(projectCount: number): boolean {
  return projectCount > 0;
}

export function Workbench({
  tab,
  joinCode,
  importKey = 0,
  onTab,
  onLanding,
  busy,
  notice,
  onNew,
  onImport,
  onImportPackage,
  onCreateTemplate,
  onOpenSample,
  onOpenStudio,
  onDropFile,
  onOpenProject,
  onOpenCanvasAi,
  onPrefsChange,
  onOpenCommands,
  workbenchRequest,
  onConsumeRequest,
}: Props) {
  const askConfirm = useConfirm();
  const { show, dismiss } = useToast();
  const [projects, setProjects] = useState<ProjectSummary[]>();
  const [storageError, setStorageError] = useState<string>();
  const loadingProjects = !projects && !storageError;
  const [dragging, setDragging] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [replayWelcome, setReplayWelcome] = useState(false);
  const [dialog, setDialog] = useState<"login" | "plans" | "join" | "updates" | null>(null);
  // 从工作台首页点课程推荐时直接带入 LearnTab 展开阅读
  const [initialLessonSlug, setInitialLessonSlug] = useState<string>();
  // 正在上传到云端的本地项目；cloudKey 变一次，云端项目页就重新读一遍列表
  const [upload, setUpload] = useState<{ id: string; name: string; text: string; error?: string }>();
  const [cloudKey, setCloudKey] = useState(0);
  // 邀请码：从邀请链接来的，或者在“加入项目”里输入的
  const [pendingCode, setPendingCode] = useState(joinCode ?? "");
  const [requestCount, setRequestCount] = useState(0);
  const { user: account, features } = useAccount();
  const mode = useReleaseMode();
  const [targetEngine] = useTargetEngine();
  const engineMeta = getTargetEngineMeta(targetEngine);
  const [locale] = useLocale();
  const depth = useRef(0);
  const shortcutMenu = useRef<HTMLDivElement>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useDismiss(shortcutMenu, shortcutsOpen, () => setShortcutsOpen(false));
  useEffect(() => setShortcutsOpen(false), [tab]);

  const refresh = useCallback(() => {
    listProjects()
      .then((list) => {
        setProjects(list);
        setStorageError(undefined);
      })
      .catch((error: unknown) => setStorageError(error instanceof Error ? error.message : String(error)));
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener("local-project-restored", refresh);
    return () => window.removeEventListener("local-project-restored", refresh);
  }, [refresh, importKey]);

  // 邀请链接：自动打开“加入项目”，然后把网址换成不带邀请码的，刷新就不会再弹
  useEffect(() => {
    if (!joinCode) return;
    setPendingCode(joinCode);
    setDialog("join");
    onTab("shared");
  }, [joinCode]); // eslint-disable-line react-hooks/exhaustive-deps

  // 导航上“访问申请”旁边的待处理数量
  const refreshRequests = useCallback(() => {
    if (!account) {
      setRequestCount(0);
      return;
    }
    listRequests().then((result) => setRequestCount(result.incoming.length), () => undefined);
  }, [account?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => refreshRequests(), [refreshRequests, cloudKey]);

  const visibleProjects = useMemo(() => filterProjectsForAccount(projects ?? [], account?.id ?? null), [projects, account?.id]);
  const thumbs = useMemo(() => new Map(visibleProjects.filter((item) => item.thumbnail).map((item) => [item.id, URL.createObjectURL(item.thumbnail!)])), [visibleProjects]);
  useEffect(() => () => thumbs.forEach((url) => URL.revokeObjectURL(url)), [thumbs]);

  const alive = visibleProjects.filter((item) => !item.deletedAt);
  const trashed = visibleProjects.filter((item) => item.deletedAt);

  const openVfx = () => onOpenStudio("vfx");
  const openSfx = () => onOpenStudio("sfx");
  const openSkin = () => onOpenStudio("skin");


  const handleReplayOnboarding = () => {
    resetOnboarding();
    setReplayWelcome(true);
    onTab("dashboard");
  };

  useEffect(() => {
    if (!workbenchRequest) return;
    if (workbenchRequest.kind === "lesson") setInitialLessonSlug(workbenchRequest.slug);
    else {
      resetOnboarding();
      setReplayWelcome(true);
    }
    onConsumeRequest?.();
  }, [workbenchRequest, onConsumeRequest]);

  const startUpload = (id: string) => {
    if (upload && !upload.error) return;
    setUpload({ id, name: projects?.find((item) => item.id === id)?.name ?? "项目", text: "准备中…" });
    uploadLocalProject(id, (done, total) => setUpload((current) => current && { ...current, text: total > 0 ? `${done}/${total}` : "" })).then(
      () => {
        setUpload(undefined);
        refresh();
        setCloudKey((value) => value + 1);
      },
      (error: unknown) => setUpload((current) => current && { ...current, error: error instanceof Error ? error.message : "上传失败，请稍后再试" }),
    );
  };

  async function restoreLocalProject(id: string) {
    try {
      await restoreProject(id);
      dismiss(`trash-${id}`);
      window.dispatchEvent(new Event("local-project-restored"));
    } catch (error) {
      show({ tone: "error", message: `恢复项目失败：${error instanceof Error ? error.message : String(error)}` });
    }
  }

  const actions = {
    open: onOpenProject,
    rename: (id: string, name: string) => void renameProject(id, name).then(() => {
      refresh();
      void syncStored(id, false);
    }),
    toCloud: startUpload,
    unlink: (id: string) => void unlinkLocal(id).then(() => {
      refresh();
      setCloudKey((value) => value + 1);
    }),
    duplicate: (id: string) => void duplicateProject(id).then(refresh),
    exportFile: async (id: string) => {
      const loaded = await loadProject(id);
      if (!loaded) return;
      try {
        const { downloadProjectArchive } = await import("../project-package");
        await downloadProjectArchive(loaded.project, { source: loaded.source, warnings: loaded.warnings });
        markChecklistDone("exportedOnce");
      } finally {
        revokeProjectUrls(loaded.project);
      }
    },
    trash: async (id: string) => {
      const project = alive.find((item) => item.id === id);
      if (!project) return;
      try {
        await trashProject(id);
        refresh();
        show({
          id: `trash-${id}`,
          tone: "success",
          message: `已移入回收站 · ${project.name}`,
          action: { label: "撤销", onAction: () => restoreLocalProject(id) },
          duration: 8000,
        });
      } catch (error) {
        show({ tone: "error", message: `移入回收站失败：${error instanceof Error ? error.message : String(error)}` });
      }
    },
    restore: restoreLocalProject,
    remove: async (id: string) => {
      const project = trashed.find((item) => item.id === id);
      if (!project || !await askConfirm({
        title: "彻底删除这个项目？",
        message: `「${project.name}」及其本机历史版本会被永久删除，无法恢复。`,
        confirmLabel: "彻底删除",
        variant: "danger",
      })) return;
      try {
        await deleteProject(id);
        dismiss(`trash-${id}`);
        refresh();
      } catch (error) {
        show({ tone: "error", message: `彻底删除失败：${error instanceof Error ? error.message : String(error)}` });
      }
    },
  };

  const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");

  const openLessonInWorkbench = (slug: string) => {
    setInitialLessonSlug(slug);
    onTab("learn");
  };

  const activeNavId = resolveActiveNavId(tab);
  const inProjectsFamily = isProjectsFamilyTab(tab);

  let content: ReactNode;
  if (tab === "dashboard") {
    content = (
      <DashboardTab
        busy={busy}
        notice={notice}
        loading={loadingProjects}
        items={alive}
        thumbs={thumbs}
        actions={actions}
        replayWelcome={replayWelcome}
        onDismissWelcome={() => setReplayWelcome(false)}
        onNew={onNew}
        onImport={onImport}
        onImportPackage={onImportPackage}
        onCreateTemplate={onCreateTemplate}
        onOpenSample={onOpenSample}
        onOpenSkin={openSkin}
        onTab={onTab}
        onJoin={() => { setPendingCode(""); setDialog("join"); }}
        onOpenVfx={openVfx}
        onOpenSfx={openSfx}
        onOpenFrames={() => onOpenStudio("frames")}
        onOpenTerrain={() => onOpenStudio("terrain")}
        onOpenLesson={openLessonInWorkbench}
      />
    );
  } else if (tab === "local") {
    content = (
      <ProjectsTab
        title="本地项目"
        subtitle="本机存储"
        loading={loadingProjects}
        items={alive}
        thumbs={thumbs}
        actions={actions}
        onNew={onNew}
        onImport={onImport}
        onImportPackage={onImportPackage}
        onOpenSample={onOpenSample}
        showTools
      />
    );
  } else if (tab === "cloud") {
    content = (
      <>
        <MicroTip
          tipId="cloud-tab"
          title="本地优先 · 按需上云"
          body="本地项目默认保存在当前浏览器。打开项目卡片的「更多操作」，选择「转成云端项目」即可同步和协作。"
          onLessonClick={() => openLessonInWorkbench("l25-cloud-collab")}
        />
        <CloudTab local={alive} refreshKey={cloudKey} onLogin={() => setDialog("login")} onOpenLocal={onOpenProject} onChanged={refresh} onConvert={startUpload} onLocal={() => onTab("local")} />
      </>
    );
  } else if (tab === "shared") {
    content = <SharedTab local={alive} refreshKey={cloudKey} onJoin={() => { setPendingCode(""); setDialog("join"); }} onLogin={() => setDialog("login")} onOpenLocal={onOpenProject} onChanged={refresh} />;
  } else if (tab === "tools") {
    content = (
      <ToolsHub
        recentProjects={alive}
        onOpenProject={onOpenProject}
        onOpenSample={onOpenSample}
        onOpenStudio={onOpenStudio}
      />
    );
  } else if (tab === "ai") {
    content = (
      <AiHub
        onOpenCanvasAi={onOpenCanvasAi}
        recentProjects={alive}
        onOpenProject={onOpenProject}
        onOpenSample={onOpenSample}
        onLogin={() => setDialog("login")}
        onPlans={() => setDialog("plans")}
        onTab={onTab}
        onOpenFrames={() => onOpenStudio("frames", "video")}
      />
    );
  } else if (tab === "requests") {
    content = <RequestsTab refreshKey={cloudKey} onLogin={() => setDialog("login")} onHandled={refreshRequests} />;
  } else if (tab === "templates") {
    content = <TemplatesTab busy={busy} onPick={onCreateTemplate} onNew={onNew} onImport={onImport} />;
  } else if (tab === "trash") {
    content = <TrashTab loading={loadingProjects} onLocal={() => onTab("local")} items={trashed} thumbs={thumbs} actions={actions} />;
  } else if (tab === "learn") {
    content = (
      <LearnCenter
        initialSlug={initialLessonSlug}
        onConsumeInitialSlug={() => setInitialLessonSlug(undefined)}
        onShortcuts={() => setShortcuts(true)}
        onOpenSample={onOpenSample}
        onOpenStudio={onOpenStudio}
        onReplayOnboarding={handleReplayOnboarding}
        onTab={onTab}
      />
    );
  } else {
    content = (
      <SettingsTab
        onPrefsChange={onPrefsChange}
        onChanged={refresh}
        onLogin={() => setDialog("login")}
        onPlans={() => setDialog("plans")}
        onShortcuts={() => setShortcuts(true)}
        onReplayOnboarding={handleReplayOnboarding}
      />
    );
  }

  const mainContent = inProjectsFamily ? (
    <div className="wb-projects-shell">
      <ProjectsSubnav
        tab={tab}
        localCount={alive.length}
        requestCount={requestCount}
        trashCount={trashed.length}
        onTab={onTab}
      />
      {content}
    </div>
  ) : content;

  return (
    <div
      className="workspace-shell workbench"
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => hasFiles(event) && event.preventDefault()}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        const file = event.dataTransfer.files[0];
        if (file && !busy) onDropFile(file);
      }}
    >
      <aside className="wb-side" aria-label="工作台导航">
        <button className="wb-brand" onClick={onLanding} title={t("回到首页", locale)}>
          <BrandMark size={30} />
          <span className="wb-brand-lockup">
            <span className="brand-name">{BRAND.name}</span>
            <span className="wb-brand-tag">STUDIO</span>
          </span>
        </button>
        {onOpenCommands && <button className="wb-command-trigger" aria-label="搜索或跳转" title="搜索或跳转（Ctrl / ⌘ K）" type="button" onClick={onOpenCommands}><Icon name="search" size={14} /><span>搜索或跳转…</span><kbd>{shortcutLabel("Ctrl+K")}</kbd></button>}
        <nav className="wb-nav" aria-label={t("工作台", locale)}>
          {WORKBENCH_PRIMARY_NAV.map((item) => {
            const active = activeNavId === item.id;
            const title = t(item.label, locale);
            const compact = title === item.label ? item.compact : undefined;
            return (
              <button
                key={item.id}
                type="button"
                className={active ? "wb-nav-item on" : "wb-nav-item"}
                onClick={() => onTab(item.id)}
                aria-current={active ? "page" : undefined}
                aria-label={compact ? title : undefined}
              >
                <Icon name={item.icon} size={16} />
                <span className={compact ? "wb-nav-full" : undefined}>{title}</span>
                {compact && <span className="wb-nav-short" aria-hidden="true">{compact}</span>}
                {item.id === "local" && alive.length > 0 && <span className="count">{alive.length}</span>}
                {item.id === "local" && requestCount > 0 && (
                  <span className="wb-nav-dot" title={`${requestCount} 条待处理访问申请`} aria-label={`${requestCount} 条待处理访问申请`} />
                )}
              </button>
            );
          })}
        </nav>
        <div className="wb-shortcuts" ref={shortcutMenu}>
          <button className="icon-btn" type="button" title="更多入口" aria-label="更多入口" aria-expanded={shortcutsOpen} onClick={() => setShortcutsOpen(!shortcutsOpen)}>
            <Icon name="more" size={18} />
          </button>
          <div className="wb-shortcut-panel" hidden={!shortcutsOpen}>
            <details className="wb-studio-nav">
              <summary><Icon name="assets" size={16} /><span>独立工坊</span><Icon name="chevronRight" size={13} className="wb-studio-chev" /></summary>
              <nav aria-label="独立工坊">
                {STUDIO_TOOLS.map((tool) => <a key={tool} href={routePath({ page: "studio", tool })}>{STUDIO_TITLES[tool]}</a>)}
              </nav>
            </details>
            <div className="wb-side-links" role="navigation" aria-label="快捷入口">
              <button
                type="button"
                className={tab === "cloud" || tab === "shared" ? "wb-side-link is-current" : "wb-side-link"}
                onClick={() => onTab("cloud")}
              >
                <Icon name="cloud" size={15} />
                <span>云端与协作</span>
              </button>
              <button
                type="button"
                className={tab === "trash" ? "wb-side-link is-current" : "wb-side-link"}
                onClick={() => onTab("trash")}
              >
                <Icon name="trash" size={15} />
                <span>回收站</span>
                {trashed.length > 0 && <span className="wb-side-count">{trashed.length}</span>}
              </button>
              <a className="wb-side-link" href={routePath({ page: "site", name: "engines" })}>
                <Icon name="plug" size={15} />
                <span>引擎插件 · MCP</span>
                <Icon name="arrowRight" size={12} className="wb-side-ext" />
              </a>
              {mode === "beta" && (account || openStudio) && (
                <button type="button" className="wb-side-link" aria-haspopup="dialog" onClick={() => {
                  setShortcutsOpen(false);
                  shortcutMenu.current?.querySelector("button")?.focus();
                  setDialog("updates");
                }}>
                  <Icon name="note" size={15} />
                  <span>更新日志</span>
                </button>
              )}
            </div>
            <div className="wb-side-dock" aria-label="工作站状态">
              <button
                type="button"
                className="wb-side-dock-row"
                onClick={() => onTab("settings")}
                title="切换默认目标引擎"
              >
                <span className="wb-side-dock-label">
                  <i className="wb-engine-dot" aria-hidden="true" />
                  <span>目标引擎</span>
                </span>
                <strong className="wb-side-dock-val">{engineMeta.label}</strong>
              </button>
              {mode === "standard" && (
                <button
                  type="button"
                  className="wb-side-dock-row"
                  onClick={() => setDialog("plans")}
                  title="查看套餐与 AI 点数"
                >
                  <span className="wb-side-dock-label">
                    <Icon name="crown" size={13} />
                    <span>{account ? planName(account.plan) : "免费版"}</span>
                  </span>
                  <span className="wb-side-save-pill">Pro 省 20%</span>
                </button>
              )}
            </div>
          </div>
        </div>
        <SidebarAccount
          onLogin={() => setDialog("login")}
          onPlans={() => setDialog("plans")}
          onSettings={() => onTab("settings")}
          support={
            <SupportButton
              variant="sidebar"
              onLearn={() => onTab("learn")}
              onOpenSample={onOpenSample}
              onReplayOnboarding={handleReplayOnboarding}
            />
          }
        />
      </aside>

      <main className="wb-main">
        {account && features.mail && !account.emailVerified && (
          <div className="wb-banner" role="status"><Icon name="alert" size={15} /><span>邮箱尚未验证，验证后可使用云端项目与共享 ·</span><ResendVerifyButton /></div>
        )}
        {notice?.tone === "success" && (
          <div className="wb-banner" role="status"><Icon name="check" size={15} /><span>{notice.message}</span></div>
        )}
        {notice?.tone === "error" && tab !== "dashboard" && (
          <div className="wb-banner" role="alert"><Icon name="alert" size={15} /><span>{notice.message}</span></div>
        )}
        {storageError && (
          <div className="wb-banner" role="alert"><Icon name="alert" size={15} />浏览器不允许本机存储（{storageError}），项目不会自动保存，关掉页面就没了。</div>
        )}
        {upload && (
          <div className="wb-banner" role={upload.error ? "alert" : "status"}>
            {upload.error ? <Icon name="alert" size={15} /> : <span className="spinner tiny" />}
            <span>{upload.error ? `「${upload.name}」上传失败：${upload.error}` : `正在把「${upload.name}」上传到云端… ${upload.text}`}</span>
            {upload.error && <button className="btn btn-ghost btn-sm" onClick={() => setUpload(undefined)}>关闭</button>}
          </div>
        )}
        <div className="wb-content">
          {mainContent}
          {mode !== "pending" && (
            <WorkbenchPromoBar
              betaMode={mode === "beta"}
              onOpenPlans={() => setDialog("plans")}
              onOpenAi={() => onTab("ai")}
              onOpenLesson={openLessonInWorkbench}
              onOpenVfx={openVfx}
            />
          )}
        </div>
      </main>

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <Icon name="upload" size={30} />
            <strong>松开就导入</strong>
            <span>支持 .psd、.png、项目包（.zip）。换皮工程 ZIP 和贴图目录请在「换皮工坊」打开</span>
          </div>
        </div>
      )}
      {mode === "beta" && (account || openStudio) && (dialog === "updates" || (account && tab === "dashboard" && !busy && !joinCode && !dialog && !shortcuts && !workbenchRequest && !replayWelcome)) && (
        <WorkshopUpdate key={account?.id ?? 0} userId={account?.id ?? 0} manual={dialog === "updates"} onClose={() => setDialog(null)} onOpenStudio={onOpenStudio} />
      )}
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
      {dialog === "login" && <LoginDialog onClose={() => setDialog(null)} />}
      {mode === "standard" && dialog === "plans" && <PlansDialog onClose={() => setDialog(null)} />}
      {dialog === "join" && <JoinProjectDialog initialCode={pendingCode} onClose={() => setDialog(null)} onLogin={() => setDialog("login")} onDone={() => { refresh(); setCloudKey((value) => value + 1); }} />}
    </div>
  );
}

/** 项目簇页内导航：左侧分段切换（本地 / 云端 / 共享），右侧收纳「访问申请」与「回收站」。 */
function ProjectsSubnav({
  tab,
  localCount,
  requestCount,
  trashCount,
  onTab,
}: {
  tab: WorkbenchTab;
  localCount: number;
  requestCount: number;
  trashCount: number;
  onTab: (tab: WorkbenchTab) => void;
}) {
  return (
    <div className="wb-projects-bar" role="navigation" aria-label="项目分类">
      <SegmentedControl<WorkbenchTab>
        role="tablist" label="项目来源切换" value={tab} onChange={onTab}
        options={[
          { value: "local", label: <>本地项目{localCount > 0 && <em className="wb-seg-count">{localCount}</em>}</> },
          { value: "cloud", label: "云端项目" },
          { value: "shared", label: "共享给我" },
        ]}
      />
      <div className="wb-projects-aux">
        <button
          type="button"
          className={tab === "requests" ? "wb-aux-link on" : "wb-aux-link"}
          aria-current={tab === "requests" ? "page" : undefined}
          onClick={() => onTab("requests")}
        >
          <Icon name="inbox" size={14} />
          <span>访问申请</span>
          {requestCount > 0 && <span className="wb-aux-badge accent">{requestCount}</span>}
        </button>
        <button
          type="button"
          className={tab === "trash" ? "wb-aux-link on" : "wb-aux-link"}
          aria-current={tab === "trash" ? "page" : undefined}
          onClick={() => onTab("trash")}
        >
          <Icon name="trash" size={14} />
          <span>回收站</span>
          {trashCount > 0 && <span className="wb-aux-badge">{trashCount}</span>}
        </button>
      </div>
    </div>
  );
}

const templatePreview = (name: string, skin: Skin = "sunny") => `${import.meta.env.BASE_URL}starport/voyage/${name}-${skin}.webp`;
const dashboardPreview = (name: string) => `${import.meta.env.BASE_URL}starport/previews/${name}.webp`;
const learnMediaUrl = (file: string) => `${import.meta.env.BASE_URL}learn-media/${file}?v=voyage2`;

/** 跨页面常驻的工作台动态轮播条，切换工作台子页面时不重挂载、不闪烁。 */
function WorkbenchPromoBar({
  betaMode,
  onOpenPlans,
  onOpenAi,
  onOpenLesson,
  onOpenVfx,
}: {
  betaMode: boolean;
  onOpenPlans: () => void;
  onOpenAi: () => void;
  onOpenLesson: (slug: string) => void;
  onOpenVfx: () => void;
}) {
  const [promoIdx, setPromoIdx] = useState(0);
  const [promoPaused, setPromoPaused] = useState(false);

  const promos: ReadonlyArray<{
    id: string;
    tone: "ok" | "accent" | "ai";
    icon: IconName;
    tag: string;
    title: string;
    sub: string;
    highlight: string;
    onClick: () => void;
  }> = [
    betaMode
      ? {
          id: "beta-open",
          tone: "ok",
          icon: "sparkle",
          tag: "AI 额度",
          title: openStudio ? "本机编辑、导出和自动试玩均可直接使用" : "封闭内测 · 已获资格的用户可使用 AI 体验额度",
          sub: boot.channel === "community" ? "可使用自己的对话模型，云端生成由部署方配置" : "解析 PSD 和导出引擎工程不扣 AI 点数，可向开发者反馈体验",
          highlight: "打开 AI 创作",
          onClick: onOpenAi,
        }
      : {
          id: "pro-annual",
          tone: "ok",
          icon: "crown",
          tag: "限时特惠",
          title: "Pro 年付解锁多人云端协作与月度 AI 点数",
          sub: "本地解析与五大引擎导出永久免费",
          highlight: "立省 20%",
          onClick: onOpenPlans,
        },
    {
      id: "mcp-agent",
      tone: "accent",
      icon: "plug",
      tag: "本机 MCP",
      title: "让编程助手读取界面节点",
      sub: "内置本机 8 项 UI 与组件检查工具",
      highlight: "查看指南",
      onClick: () => onOpenLesson("l11-mcp-prompts"),
    },
    {
      id: "vfx-forge",
      tone: "ai",
      icon: "sparkle",
      tag: "特效工坊",
      title: "制作 128×128 技能动画和音效",
      sub: "支持四层节点连线与实时试播导出",
      highlight: "打开工坊",
      onClick: onOpenVfx,
    },
  ];

  useEffect(() => {
    if (promoPaused || typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    const timer = window.setInterval(() => {
      setPromoIdx((i) => (i + 1) % promos.length);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [promoPaused, promos.length]);

  const activePromo = promos[promoIdx] ?? promos[0];

  return (
    <div
      className="wb-global-promo"
      data-tone={activePromo.tone}
      role="region"
      aria-label="工作台精选动态"
      onMouseEnter={() => setPromoPaused(true)}
      onMouseLeave={e => setPromoPaused(e.currentTarget.matches(":focus-within"))}
      onFocus={() => setPromoPaused(true)}
      onBlur={e => setPromoPaused(e.currentTarget.matches(":hover"))}
    >
      <button type="button" className="wb-promo-main" onClick={activePromo.onClick}>
        <span className="wb-promo-icon" aria-hidden="true">
          <Icon name={activePromo.icon} size={16} />
        </span>
        <span className="wb-promo-tag">{activePromo.tag}</span>
        <span className="wb-promo-title">{activePromo.title}</span>
        <span className="wb-promo-sub">{activePromo.sub}</span>
        <span className="wb-promo-cta">
          <strong>{activePromo.highlight}</strong>
          <Icon name="arrowRight" size={13} />
        </span>
      </button>
      <div className="wb-promo-dots" role="group" aria-label="切换精选动态">
        {promos.map((p, idx) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={idx === promoIdx}
            aria-label={`${p.tag}：${p.title}`}
            className={idx === promoIdx ? "on" : ""}
            onClick={() => setPromoIdx(idx)}
          />
        ))}
      </div>
    </div>
  );
}

const DASHBOARD_VIDEOS: ReadonlyArray<{
  slug: string;
  tag: string;
  title: string;
  duration: string;
  poster: string;
  src: string;
  chapters: ReadonlyArray<{ seconds: number; label: string }>;
}> = [
  {
    slug: "l01-sample-tour",
    tag: "快速上手",
    title: "分层 PSD 导入、九宫格与引擎导出",
    duration: "0:22",
    poster: learnMediaUrl("demo-psd-quickstart.webp"),
    src: learnMediaUrl("demo-psd-quickstart.mp4"),
    chapters: [
      { seconds: 0, label: "进入示例画布" },
      { seconds: 6, label: "核对图层与九宫格" },
      { seconds: 14, label: "导出引擎包" },
    ],
  },
  {
    slug: "l06-cocos-3x",
    tag: "引擎与 MCP",
    title: "五大引擎插件与本机 Agent MCP 联动",
    duration: "0:21",
    poster: learnMediaUrl("demo-engines-mcp.webp"),
    src: learnMediaUrl("demo-engines-mcp.mp4"),
    chapters: [
      { seconds: 0, label: "选择引擎插件" },
      { seconds: 7, label: "组件与九宫格映射" },
      { seconds: 14, label: "本机 8 工具接入" },
    ],
  },
  {
    slug: "l16-vfx-node-forge",
    tag: "特效工坊",
    title: "一句话像素技能时间轴与连线音效",
    duration: "0:26",
    poster: learnMediaUrl("demo-vfx-forge.webp"),
    src: learnMediaUrl("demo-vfx-forge.mp4"),
    chapters: [
      { seconds: 0, label: "进入特效工坊" },
      { seconds: 5, label: "4 层节点与色板" },
      { seconds: 15, label: "实时试播与导出" },
    ],
  },
  {
    slug: "l13-web-reskin",
    tag: "无损换皮",
    title: "网页换皮工坊 · 批量换图与对比",
    duration: "0:19",
    poster: learnMediaUrl("demo-skin-studio.webp"),
    src: learnMediaUrl("demo-skin-studio.mp4"),
    chapters: [
      { seconds: 0, label: "打开换皮文件夹" },
      { seconds: 7, label: "批量拖入新切片" },
      { seconds: 14, label: "新旧对比并导出" },
    ],
  },
];

/** 新用户从模板和示例入门，已有项目时优先展示最近使用的工程。 */
export function DashboardTab({
  busy,
  notice,
  loading = false,
  items,
  thumbs,
  actions,
  replayWelcome,
  onDismissWelcome,
  onNew,
  onImport,
  onImportPackage,
  onCreateTemplate,
  onOpenSample,
  onOpenSkin,
  onTab,
  onJoin,
  onOpenVfx,
  onOpenSfx,
  onOpenFrames,
  onOpenTerrain,
  onOpenLesson,
}: {
  busy: boolean;
  notice?: Notice;
  loading?: boolean;
  items: ProjectSummary[];
  thumbs: Map<string, string>;
  actions: Actions;
  replayWelcome?: boolean;
  onDismissWelcome?: () => void;
  onNew: () => void;
  onImport: () => void;
  onImportPackage: () => void;
  onCreateTemplate?: (name: string, skin?: Skin) => void;
  onOpenSample: () => void;
  onOpenSkin: () => void;
  onTab: (tab: WorkbenchTab) => void;
  onJoin: () => void;
  onOpenVfx: () => void;
  onOpenSfx: () => void;
  onOpenFrames: () => void;
  onOpenTerrain?: () => void;
  onOpenLesson: (slug: string) => void;
}) {
  const [targetEngine] = useTargetEngine();
  const engineMeta = getTargetEngineMeta(targetEngine);
  const [engineOpen, setEngineOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [activeVideo, setActiveVideo] = useState<(typeof DASHBOARD_VIDEOS)[number] | null>(null);
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);

  const handleDownloadSamplePsd = async () => {
    if (downloadStatus === "loading") return;
    setDownloadStatus("loading");
    try {
      await downloadSamplePsd();
      setDownloadStatus("done");
    } catch {
      setDownloadStatus("error");
    }
  };

  const pickTemplate = (name: string) => (onCreateTemplate ? onCreateTemplate(name) : onTab("templates"));

  const tools: Array<{
    icon: IconName;
    title: string;
    spec: string;
    onClick: () => void;
    tone: "accent" | "ai" | "warn" | "ok";
    motif: StudioMotifKind;
  }> = [
    { icon: "sparkle", title: "技能特效工坊", spec: "128×128 + WAV", onClick: onOpenVfx, tone: "ai", motif: "vfx" },
    { icon: "film", title: "序列帧工坊", spec: "视频抠像与图集", onClick: onOpenFrames, tone: "accent", motif: "frames" },
    { icon: "headset", title: "预设音效库", spec: "32+ 程序化干声", onClick: onOpenSfx, tone: "warn", motif: "sfx" },
    { icon: "swap", title: "换皮工坊", spec: "选原图，AI 换肤", onClick: onOpenSkin, tone: "ok", motif: "skin" },
  ];

  const starterTemplates = [
    { title: "星港补给商城", meta: "商城列表 · 九宫格组件", badge: "1280×720", img: dashboardPreview("market-sunny"), templateName: "商城" },
    { title: "云海航路大厅", meta: "横屏主界面 · 入口编排", badge: "1920×1080", img: dashboardPreview("lobby-sunny"), templateName: "大厅主界面" },
    { title: "战斗结算弹窗", meta: "胜负两态 · 星级奖励", badge: "720×1280", img: templatePreview("result"), templateName: "结算界面" },
  ] as const;

  const featuredLessons = LEARN_LESSON_META.slice(1, 4);
  const lessonIcons: readonly IconName[] = ["upload", "layers", "slice"];
  const collapseIntro = shouldCollapseDashboardIntro(items.length);
  const showWelcome = Boolean(replayWelcome);
  const lessonGrid = (
    <div className="lesson-grid">
      {featuredLessons.map((lesson, idx) => (
        <button
          key={lesson.slug}
          type="button"
          className="lesson-card"
          onClick={() => onOpenLesson(lesson.slug)}
        >
          <div className="lesson-card-head">
            <span className="lesson-icon"><Icon name={lessonIcons[idx] ?? "book"} size={15} /></span>
            <span className="wb-lesson-no">0{idx + 1}</span>
            <strong>{lesson.title}</strong>
          </div>
          <span className="wb-lesson-go"><Icon name="arrowRight" size={14} /></span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="wb-page wb-dashboard-page">
      <header className="wb-page-head">
        <div className="wb-head-title-row">
          <h1>工作台</h1>
          <div className="dropdown wb-engine-drop">
            <button
              ref={engineRef}
              type="button"
              className={`wb-engine-inline ${engineOpen ? "on" : ""}`}
              aria-haspopup="menu"
              aria-expanded={engineOpen}
              title="切换默认目标导出引擎"
              onClick={() => setEngineOpen((v) => !v)}
            >
              <i className="wb-engine-dot" aria-hidden="true" />
              <span>{engineMeta.label}</span>
              <Icon name="chevronDown" size={12} />
            </button>
            <Menu open={engineOpen} anchorRef={engineRef} onClose={() => setEngineOpen(false)} label="默认目标游戏引擎"
              items={TARGET_ENGINES.map((engine) => ({
                id: engine.id,
                label: <><Icon name={engine.id === targetEngine ? "check" : "cube"} size={14} />{engine.label}</>,
                checked: engine.id === targetEngine,
                onSelect: () => chooseOnboardingEngine(engine.id),
              }))}
            />
          </div>
        </div>
        <div className="wb-page-actions">
          <button type="button" className="link-btn" onClick={onImportPackage} disabled={busy}>
            <Icon name="folder" size={16} />打开项目包
          </button>
          <button type="button" className="link-btn" onClick={onJoin}>
            <Icon name="users" size={16} />加入共享项目
          </button>
          <div className="dropdown wb-more-wrap">
            <button
              ref={moreRef}
              type="button"
              className="btn btn-ghost wb-more-btn"
              aria-label="更多导入与示例操作"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <Icon name="more" size={16} />
            </button>
            <Menu open={moreOpen} anchorRef={moreRef} onClose={() => setMoreOpen(false)} label="更多导入与示例操作" items={[
              { id: "import", label: <><Icon name="download" size={15} />导入项目包（.zip / 引擎包）</>, disabled: busy, onSelect: onImportPackage },
              { id: "join", label: <><Icon name="link" size={15} />加入共享项目</>, onSelect: onJoin },
              { id: "sample", label: <><Icon name="layers" size={15} />{downloadStatus === "loading" ? "正在生成示例 PSD…" : "下载示例 PSD（测试拖入）"}</>, disabled: downloadStatus === "loading", onSelect: handleDownloadSamplePsd },
              { id: "templates", label: <><Icon name="template" size={15} />从界面模板创建</>, onSelect: () => onTab("templates") },
            ]} />
          </div>
        </div>
      </header>

      {showWelcome && (
        <WelcomeGuide
          busy={busy}
          downloadStatus={downloadStatus}
          onDownloadPsd={handleDownloadSamplePsd}
          onOpenSample={onOpenSample}
          onDismiss={onDismissWelcome}
          onOpenSkin={onOpenSkin}
          onOpenVfx={onOpenVfx}
          onOpenSfx={onOpenSfx}
          onOpenLearn={() => onOpenLesson("l13-web-reskin")}
        />
      )}

      {downloadStatus === "error" && (
        <div className="hero-error wb-error" role="alert">
          <span>示例 PSD 生成失败，请检查网络后重试。</span>
          <button type="button" className="link-btn" disabled={busy} onClick={handleDownloadSamplePsd}>重试</button>
        </div>
      )}

      {notice?.tone === "error" && (
        <div className="hero-error wb-error" role="alert"><Icon name="alert" size={16} /><span>{notice.message}</span></div>
      )}

      <section className="wb-primary-pair wb-launch" aria-label="开始创作">
        <button type="button" className="wb-starter-drop wb-import-pill" onClick={onImport} disabled={busy}>
          <span className="wb-starter-drop-cluster wb-psd-stack" aria-hidden="true">PSD</span>
          <strong>导入 PSD / 图片<Icon name="arrowRight" /></strong>
          <span>分层设计稿或 PNG</span>
        </button>
        <button type="button" className="quick-card wb-new-blank-btn" onClick={onNew} disabled={busy}>
          <span className="wb-new-art"><Icon name="plus" size={36} /></span>
          <strong>新建项目<Icon name="arrowRight" /></strong>
          <span>打开空白画布</span>
        </button>
        <button type="button" onClick={() => onTab("templates")} disabled={busy}>
          <span className="wb-template-art">
            <img src={dashboardPreview("lobby-sunny")} alt="" />
            <img src={dashboardPreview("market-glacier")} alt="" />
          </span>
          <strong>从模板创建<Icon name="arrowRight" /></strong>
          <span>选择预设界面</span>
        </button>
        <button type="button" className="wb-starter-card wb-starter-hero" onClick={onOpenSample} disabled={busy}>
          <img className="wb-launch-chest" src={dashboardPreview("chest")} alt="" />
          <strong>打开内置示例<Icon name="arrowRight" /></strong>
          <span>星港七日签到</span>
        </button>
      </section>

      <section className="wb-scenes" aria-label="地图与场景">
        <button type="button" onClick={onOpenTerrain ?? (() => onTab("tools"))} disabled={busy}>
          <img src="/terrain/valley.png" alt="" width="480" height="288" />
          <span><strong>像素地形工坊</strong><small>选模板，铺道路，摆放树木和建筑</small></span>
          <Icon name="arrowRight" size={18} />
        </button>
        <a href="/game">
          <img src="/game-lab/kay/start-space.webp" alt="" width="640" height="400" />
          <span><strong>3D 游戏工作台</strong><small>搭建关卡并试玩，导出离线游戏</small></span>
          <Icon name="arrowRight" size={18} />
        </a>
      </section>

      {!loading && !collapseIntro ? (
        <div className="wb-bento-stage">
          <section className="wb-bento-cell wb-bento-templates">
            <div className="section-row">
              <h2 className="section-title">星港冒险 · 界面模板</h2>
              <button type="button" className="link-btn" onClick={() => onTab("templates")}>全部 6 套模板<Icon name="arrowRight" size={14} /></button>
            </div>
            <div className="wb-template-trio">
              {starterTemplates.map((tpl) => (
                <button key={tpl.title} type="button" className="wb-starter-card" disabled={busy} onClick={() => pickTemplate(tpl.templateName)}>
                  <span className="wb-starter-thumb">
                    <img src={tpl.img} alt={tpl.title} decoding="async" draggable={false} />
                  </span>
                  <span className="wb-starter-meta">
                    <span className="wb-starter-meta-head">
                      <strong>{tpl.title}</strong>
                      <em className="wb-starter-badge">{tpl.badge}</em>
                    </span>
                    <span>{tpl.meta}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="wb-bento-cell wb-bento-studios">
            <div className="section-row">
              <h2 className="section-title">独立工坊</h2>
              <button type="button" className="link-btn" onClick={() => onTab("tools")}>查看全部工具<Icon name="arrowRight" size={14} /></button>
            </div>
            <div className="wb-tool-strip" role="region" aria-label="快捷工具">
              {tools.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  className={`wb-tool-tile ${item.tone}`}
                  onClick={item.onClick}
                  disabled={busy}
                >
                  <div className="wb-tool-motif" aria-hidden="true">
                    <StudioTileMotif kind={item.motif} />
                  </div>
                  <div className="wb-tool-tile-top">
                    <span className="wb-tool-icon"><Icon name={item.icon} size={18} /></span>
                    <div className="wb-tool-tile-copy">
                      <strong className="wb-tool-title">{item.title}</strong>
                      <span className="wb-tool-spec">{item.spec}</span>
                    </div>
                    <Icon name="arrowRight" size={14} className="wb-tool-arrow" />
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="wb-bento-cell wb-bento-guides">
            <div className="section-row">
              <h2 className="section-title">入门指南</h2>
              <button type="button" className="link-btn" onClick={() => onTab("learn")}>全部 {LEARN_LESSON_META.length} 节与手册<Icon name="arrowRight" size={14} /></button>
            </div>
            <div className="wb-guide-rail">
              {lessonGrid}
              <div className="wb-guide-foot">
                <button type="button" className="link-btn" onClick={() => onOpenLesson("l03-naming-and-rules")}><Icon name="layers" size={13} />图层命名速查<Icon name="arrowRight" size={13} /></button>
                <button type="button" className="link-btn" onClick={() => onOpenLesson("l11-mcp-prompts")}><Icon name="plug" size={13} />本机 MCP 指令<Icon name="arrowRight" size={13} /></button>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <>
          <section className="wb-section wb-section-lead" data-recent={items.length}>
            <div className="section-row">
              <h2 className="section-title">最近项目</h2>
              <button className="link-btn" onClick={() => onTab("local")}>全部项目 ({items.length})<Icon name="arrowRight" size={14} /></button>
            </div>
            {loading ? <Skeleton variant="cards" /> : (
              <>
                <ProjectGrid items={items.slice(0, 8)} thumbs={thumbs} actions={actions} />
                <div className="wb-compact-tools" role="region" aria-label="独立工坊与工具箱">
                  <div className="section-row">
                    <h2 className="section-title">常用工坊</h2>
                    <button type="button" className="link-btn" onClick={() => onTab("tools")}>
                      全部工具箱<Icon name="arrowRight" size={14} />
                    </button>
                  </div>
                  <div className="wb-compact-tools-grid">
                    {tools.map((item) => (
                      <button
                        key={item.title}
                        type="button"
                        className="wb-compact-tool-card"
                        data-tone={item.tone}
                        onClick={item.onClick}
                        disabled={busy}
                      >
                        <div className="wb-compact-tool-motif">
                          <StudioTileMotif kind={item.motif} />
                        </div>
                        <div className="wb-compact-tool-copy">
                          <strong>{item.title}</strong>
                          <span>{item.spec}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="wb-video-courses" role="region" aria-label="入门视频教程">
                  <div className="section-row">
                    <h2 className="section-title">入门视频</h2>
                    <button type="button" className="link-btn" onClick={() => onTab("learn")}>
                      全部 {LEARN_LESSON_META.length} 节与手册<Icon name="arrowRight" size={14} />
                    </button>
                  </div>
                  <div className="wb-video-grid">
                    {DASHBOARD_VIDEOS.map((vid) => (
                      <button
                        key={vid.slug}
                        type="button"
                        className="wb-video-card"
                        onClick={() => setActiveVideo(vid)}
                      >
                        <span className="wb-video-stage">
                          <img src={vid.poster} alt={vid.title} loading="lazy" decoding="async" draggable={false} />
                          <span className="wb-video-tag">{vid.tag}</span>
                          <span className="wb-video-play" aria-hidden="true">
                            <Icon name="play" size={15} />
                          </span>
                          <span className="wb-video-dur">{vid.duration}</span>
                        </span>
                        <span className="wb-video-foot">
                          <strong>{vid.title}</strong>
                          <Icon name="arrowRight" size={13} className="wb-video-go" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      )}
      {activeVideo && (
        <Dialog
          title={activeVideo.title}
          icon="play"
          width={760}
          onClose={() => setActiveVideo(null)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setActiveVideo(null)}>
                关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const slug = activeVideo.slug;
                  setActiveVideo(null);
                  onOpenLesson(slug);
                }}
              >
                查看完整图文步骤<Icon name="arrowRight" size={14} />
              </button>
            </>
          }
        >
          <div className="wb-video-modal-body">
            <div className="wb-video-modal-stage">
              <video
                ref={videoPlayerRef}
                src={activeVideo.src}
                poster={activeVideo.poster}
                controls
                autoPlay
                muted
                playsInline
                loop
              />
            </div>
            <div className="wb-video-chapters" role="group" aria-label="视频章节跳转">
              {activeVideo.chapters.map((ch) => {
                const mins = Math.floor(ch.seconds / 60);
                const secs = String(ch.seconds % 60).padStart(2, "0");
                return (
                  <button
                    key={ch.seconds}
                    type="button"
                    className="wb-video-chapter-pill"
                    onClick={() => {
                      const el = videoPlayerRef.current;
                      if (!el) return;
                      el.currentTime = ch.seconds;
                      void el.play().catch(() => undefined);
                    }}
                  >
                    <span>{`${mins}:${secs}`}</span>
                    <strong>{ch.label}</strong>
                  </button>
                );
              })}
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

type Actions = {
  open: (id: string) => void;
  rename: (id: string, name: string) => void;
  /** 转成云端项目（上传） */
  toCloud: (id: string) => void;
  /** 解除云端关联，云端那份保留 */
  unlink: (id: string) => void;
  duplicate: (id: string) => void;
  exportFile: (id: string) => void;
  trash: (id: string) => void;
  restore: (id: string) => void;
  remove: (id: string) => void;
};

export function ProjectsTab({ title, subtitle, loading, items, thumbs, actions, onNew, onImport, onImportPackage, onOpenSample, showTools }: {
  title: string;
  subtitle: string;
  loading: boolean;
  items: ProjectSummary[];
  thumbs: Map<string, string>;
  actions: Actions;
  onNew: () => void;
  onImport: () => void;
  onImportPackage: () => void;
  onOpenSample: () => void;
  showTools: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"updated" | "created" | "name">("updated");
  const needle = query.trim().toLowerCase();
  const shown = items
    .filter((item) => !needle || item.name.toLowerCase().includes(needle))
    .sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name, "zh-CN") : sort === "created" ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt));
  return (
    <div className="wb-page">
      <header className="wb-page-head">
        <div>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>
        <div className="wb-page-actions">
          <button className="btn btn-ghost" onClick={onImport}><Icon name="upload" size={15} />导入 PSD / PNG</button>
          <button className="btn btn-ghost" onClick={onImportPackage}><Icon name="download" size={15} />导入项目文件</button>
          <button className="btn btn-primary" onClick={onNew}><Icon name="plus" size={15} />新建项目</button>
        </div>
      </header>
      {showTools && (
        <div className="wb-toolbar">
          <div className="panel-search wb-search">
            <Icon name="search" size={14} />
            <input placeholder="搜索项目" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索项目" />
          </div>
          <SegmentedControl value={sort} onChange={setSort} label="排序"
            options={[{ value: "updated", label: "最近修改" }, { value: "created", label: "创建时间" }, { value: "name", label: "名称" }]} />
        </div>
      )}
      {loading ? <Skeleton variant="cards" /> : shown.length > 0 ? (
        <ProjectGrid items={shown} thumbs={thumbs} actions={actions} />
      ) : needle ? (
        <div className="wb-empty">
          <span className="empty-icon" data-tone="accent"><Icon name="search" size={22} /></span>
          <strong>没有匹配的项目</strong>
          <p>换个关键词试试，或清空筛选查看全部本地项目。</p>
          <div className="wb-empty-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setQuery("")}>清空搜索</button>
          </div>
        </div>
      ) : (
        <div className="wb-local-zero" role="region" aria-label="本地项目快速起步">
          <div className="wb-starter-drop">
            <button type="button" className="wb-starter-drop-hit" onClick={onImport}>
              <span className="wb-starter-drop-cluster">
                <span className="wb-drop-side is-psd" aria-hidden="true"><Icon name="layers" size={16} /></span>
                <span className="wb-drop-side is-img" aria-hidden="true"><Icon name="image" size={16} /></span>
                <span className="wb-starter-drop-icon"><Icon name="upload" size={20} /></span>
              </span>
              <strong>拖入或导入 PSD / PNG</strong>
              <span className="wb-starter-drop-formats">.psd · .png · .assetclean.zip</span>
            </button>
            <div className="wb-starter-drop-foot">
              <button type="button" className="link-btn" onClick={onNew}><Icon name="plus" size={13} />新建空白项目</button>
              <span aria-hidden="true">·</span>
              <button type="button" className="link-btn" onClick={onImportPackage}><Icon name="download" size={13} />导入项目文件</button>
            </div>
          </div>

          <div className="wb-local-zero-side">
            <button type="button" className="wb-starter-card wb-local-sample" onClick={onOpenSample}>
              <span className="wb-starter-thumb">
                <img src={templatePreview("signin")} alt="星港七日签到画布示例" decoding="async" draggable={false} />
              </span>
              <span className="wb-starter-meta">
                <span className="wb-starter-meta-head">
                  <strong>星港七日签到</strong>
                  <em className="wb-starter-badge">内置示例</em>
                </span>
                <span>1280×720 · 4 步入门</span>
              </span>
            </button>

            <div className="wb-local-perks">
              <div className="wb-local-perk-row">
                <span className="lesson-icon" data-tone="ok"><Icon name="shield" size={15} /></span>
                <div className="wb-local-perk-copy">
                  <strong>默认保存在本机</strong>
                  <span>设计稿与图片存入当前浏览器，清理站点数据前请先备份</span>
                </div>
              </div>
              <div className="wb-local-perk-row">
                <span className="lesson-icon" data-tone="accent"><Icon name="layers" size={15} /></span>
                <div className="wb-local-perk-copy">
                  <strong>图层语义直出引擎</strong>
                  <span>自动保留九宫格、Button 三态、BMFont 与节点 UUID</span>
                </div>
              </div>
              <div className="wb-local-perk-row">
                <span className="lesson-icon" data-tone="ai"><Icon name="cloud" size={15} /></span>
                <div className="wb-local-perk-copy">
                  <strong>按需转成云端协作</strong>
                  <span>卡片右上角菜单随时上云，留最近 30 个历史版本</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ProjectGrid({ items, thumbs, actions }: { items: ProjectSummary[]; thumbs: Map<string, string>; actions: Actions }) {
  return (
    <div className="project-grid">
      {items.map((item) => <ProjectCard key={item.id} item={item} thumb={thumbs.get(item.id)} actions={actions} />)}
    </div>
  );
}

function ProjectCard({ item, thumb, actions }: { item: ProjectSummary; thumb?: string; actions: Actions }) {
  const { user } = useAccount();
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const commit = (value: string) => {
    setEditing(false);
    const name = value.replace(/[<>:"/\\|?*]+/g, "-").trim();
    if (name && name !== item.name) actions.rename(item.id, name);
  };
  return (
    <article className="project-card">
      <button className="project-thumb" onClick={() => actions.open(item.id)} title={`打开「${item.name}」`}>
        {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="thumb-blank"><Icon name="layers" size={20} /></span>}
        {(item.source === "psd" || item.source === "png") && (
          <span className={`source-badge s-${item.source}`}>{item.source === "psd" ? "PSD" : "PNG"}</span>
        )}
        {item.cloud && <span className={`cloud-badge ${item.cloud.dirty ? "dirty" : ""}`}><Icon name="cloud" size={11} />{item.cloud.role === "viewer" ? "共享 · 只读" : item.cloud.role === "editor" ? "共享 · 可编辑" : item.cloud.dirty ? "待同步" : "云端"}</span>}
      </button>
      <div className="project-meta">
        {editing ? (
          <input
            className="project-rename"
            aria-label="重命名项目"
            autoFocus
            defaultValue={item.name}
            onBlur={(event) => commit(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") commit(event.currentTarget.value);
              if (event.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <strong title={item.name} onDoubleClick={() => setEditing(true)}>{item.name}</strong>
        )}
        <div className="project-sub">
          <span className="muted">{relativeTime(item.updatedAt)}</span>
          <span className="project-dim">{item.width}×{item.height}</span>
        </div>
      </div>
      <div className="project-menu">
        <button ref={triggerRef} type="button" className="icon-btn" onClick={() => setMenu(!menu)} aria-label="更多操作" aria-haspopup="menu" aria-expanded={menu}><Icon name="more" size={16} /></button>
        <Menu open={menu} anchorRef={triggerRef} onClose={() => setMenu(false)} label="项目操作" items={[
          { id: "open", label: "打开", onSelect: () => actions.open(item.id) },
          { id: "rename", label: "重命名", onSelect: () => setEditing(true) },
          { id: "duplicate", label: "创建副本", onSelect: () => actions.duplicate(item.id) },
          ...(item.cloud ? [{ id: "unlink", label: "解除云端关联", onSelect: () => actions.unlink(item.id) }] :
            user ? [{ id: "upload", label: "转成云端项目", onSelect: () => actions.toCloud(item.id) }] : []),
          { id: "export", label: "导出项目文件", onSelect: () => void actions.exportFile(item.id) },
          { id: "trash", label: "移到回收站", onSelect: () => actions.trash(item.id) },
        ]} />
      </div>
    </article>
  );
}

function TrashTab({ items, thumbs, actions, onLocal, loading }: { loading: boolean; onLocal: () => void; items: ProjectSummary[]; thumbs: Map<string, string>; actions: Actions }) {
  return (
    <div className="wb-page">
      <header className="wb-page-head">
        <div>
          <h1>回收站</h1>
          <p>已删除项目暂存于此，可随时恢复。</p>
        </div>
      </header>
      {loading ? <Skeleton variant="list" /> : items.length === 0 ? (
        <EmptyState icon="trash" message="回收站是空的。" actionLabel="查看本地项目" onAction={onLocal} />
      ) : (
        <div className="trash-list">
          {items.map((item) => (
            <div key={item.id} className="trash-row">
              <span className="trash-thumb">{thumbs.get(item.id) ? <img src={thumbs.get(item.id)} alt="" /> : <Icon name="layers" size={18} />}</span>
              <div className="trash-meta">
                <strong title={item.name}>{item.name}</strong>
                <span className="muted">{item.width}×{item.height} · 删除于 {relativeTime(item.deletedAt ?? item.updatedAt)}</span>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => actions.restore(item.id)}><Icon name="reset" size={14} />恢复</button>
              <button className="btn btn-ghost btn-sm danger" onClick={() => actions.remove(item.id)}><Icon name="trash" size={14} />彻底删除</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const TEMPLATES: Array<{
  name: string;
  size: string;
  tags: string[];
  icon: IconName;
  tone: SemanticTone;
  showcase: string;
}> = [
  { name: "大厅主界面", size: "1920 × 1080", tags: ["横屏", "入口编排"], icon: "home", tone: "accent", showcase: "lobby" },
  { name: "商城", size: "1280 × 720", tags: ["商品列表", "九宫格"], icon: "assets", tone: "warn", showcase: "market" },
  { name: "结算界面", size: "720 × 1280", tags: ["胜负两态", "星级奖励"], icon: "crown", tone: "ai", showcase: "result" },
  { name: "七日签到弹窗", size: "1280 × 720", tags: ["活动弹窗", "九宫格"], icon: "gift", tone: "ai", showcase: "signin" },
  { name: "背包", size: "1280 × 720", tags: ["格子容器", "道具检视"], icon: "cube", tone: "ok", showcase: "bag" },
  { name: "设置面板", size: "1280 × 720", tags: ["开关滑条", "多分辨率"], icon: "settings", tone: "accent", showcase: "settings" },
];

function TemplatesTab({ busy, onPick, onNew, onImport }: { busy: boolean; onPick: (name: string, skin: Skin) => void; onNew?: () => void; onImport?: () => void }) {
  const [skin, setSkin] = useState<Skin>("sunny");
  return (
    <div className="wb-page wb-templates-page">
      <header className="wb-page-head">
        <div>
          <h1>界面模板</h1>
          <p>《星港冒险》 · 选择皮肤后点击模板，在画布中编辑。</p>
        </div>
        <div className="wb-page-actions">
            <div className="segmented" role="group" aria-label="游戏皮肤">
              {(["sunny", "glacier"] as const).map(key => (
                <button key={key} type="button" className={skin === key ? "on" : ""} aria-pressed={skin === key} onClick={() => setSkin(key)}>{key === "sunny" ? "晨曦星港" : "冰川星港"}</button>
              ))}
            </div>
            {onImport && <button type="button" className="btn btn-ghost" disabled={busy} onClick={onImport}><Icon name="upload" size={15} />导入 PSD / PNG</button>}
            {onNew && <button type="button" className="btn btn-primary" disabled={busy} onClick={onNew}><Icon name="plus" size={15} />新建空白</button>}
        </div>
      </header>
      <div className="template-grid wb-templates-grid">
        {TEMPLATES.map((item) => (
          <button
            key={item.name}
            type="button"
            className="template-card"
            data-tone={item.tone}
            disabled={busy}
            onClick={() => onPick(item.name, skin)}
          >
            <span className="wb-template-stage">
              <img src={templatePreview(item.showcase, skin)} alt={item.name} decoding="async" draggable={false} />
            </span>
            <span className="wb-template-foot">
              <span className="wb-template-ic"><Icon name={item.icon} size={17} /></span>
              <span className="wb-template-copy">
                <span className="wb-template-title-row">
                  <strong>{item.name}</strong>
                  <em className="wb-starter-badge">{item.size}</em>
                </span>
                <span className="wb-template-tags">{item.tags.join(" · ")}</span>
              </span>
              <Icon name="arrowRight" size={14} className="wb-tool-arrow" />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export const PAYMENT_RETURN_CALLBACK_PARAMS = [
  "pid",
  "trade_no",
  "out_trade_no",
  "api_trade_no",
  "type",
  "name",
  "money",
  "trade_status",
  "addtime",
  "endtime",
  "param",
  "buyer",
  "timestamp",
  "sign",
  "sign_type",
] as const;

const PAYMENT_ORDER_ID_PATTERN = /^[A-Za-z0-9]+$/;

/** 读取支付回跳地址里的订单号（优先 order，缺省回退 out_trade_no），并一次性剥离支付网关附带的回调参数。 */
export function takePaymentReturnOrder(): string | undefined {
  const params = new URL(window.location.href).searchParams;
  if (!params.has("order") && !params.has("out_trade_no")) return undefined;
  const taken = takeQueryParams(["order", ...PAYMENT_RETURN_CALLBACK_PARAMS]);
  const id = taken.order?.trim() || taken.out_trade_no?.trim();
  return id && id.length <= 80 && PAYMENT_ORDER_ID_PATTERN.test(id) ? id : undefined;
}

function SettingsTab({
  onPrefsChange,
  onChanged,
  onLogin,
  onPlans,
  onShortcuts,
  onReplayOnboarding,
}: {
  onPrefsChange?: () => void;
  /** 注销账号后本机项目的云端关联变了，工作台重新读一遍项目列表 */
  onChanged: () => void;
  onLogin: () => void;
  onPlans: () => void;
  onShortcuts: () => void;
  onReplayOnboarding: () => void;
}) {
  const [theme, toggleTheme] = useTheme();
  const [locale] = useLocale();
  const [targetEngine] = useTargetEngine();
  const { user, ready } = useAccount();
  const quota = useAiQuota();
  const mode = useReleaseMode();
  // 支付完成后回来的地址带 ?order=<订单号>（或支付商附带的 out_trade_no 及回调参数）：读出后立刻把回调查询串去掉（刷新不会重复确认），确认结果显示在设置页顶部
  const [orderId, setOrderId] = useState<string>();
  useEffect(() => {
    const id = takePaymentReturnOrder();
    if (id) setOrderId(id);
  }, []);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [usage, setUsage] = useState<{ used: number; quota: number }>();
  const [exportingAll, setExportingAll] = useState(false);
  const [exportNote, setExportNote] = useState<{ tone: "ok" | "err"; text: string }>();
  const [workDir, setWorkDir] = useState<{ name: string; getFileHandle(name: string, opts: { create: boolean }): Promise<{ createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }> }> } | null>(null);
  const [dirSyncing, setDirSyncing] = useState(false);
  const [dirNote, setDirNote] = useState<string>();
  const [apiKeysOpen, setApiKeysOpen] = useState(false);
  useEffect(() => {
    storageUsage().then(setUsage).catch(() => undefined);
  }, []);
  const syncToDir = async (dir: NonNullable<typeof workDir>) => {
    setDirSyncing(true);
    setDirNote(undefined);
    try {
      const [allItems, { buildProjectZipBlob, workDirArchiveNames }] = await Promise.all([loadAllFullProjects(), import("../project-package")]);
      const items = filterProjectsForAccount(allItems, user?.id ?? null);
      if (items.length === 0) {
        setDirNote("当前没有可同步的本机项目。");
        return;
      }
      const filenames = workDirArchiveNames(items);
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const blob = await buildProjectZipBlob(item.project, { source: item.source, warnings: item.warnings });
        const fh = await dir.getFileHandle(filenames[i]!, { create: true });
        const writable = await fh.createWritable();
        await writable.write(blob);
        await writable.close();
      }
      setDirNote(`已同步 ${items.length} 个项目到「${dir.name}」。`);
    } catch (error) {
      setDirNote(error instanceof Error ? `同步失败：${error.message}` : "同步失败，请确认目录写入权限。");
    } finally {
      setDirSyncing(false);
    }
  };
  const pickWorkDir = async () => {
    const picker = (window as unknown as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<NonNullable<typeof workDir>> }).showDirectoryPicker;
    if (typeof picker !== "function") {
      setDirNote("当前浏览器不支持直接访问本地目录，可使用下方“导出全部项目”备份。");
      return;
    }
    try {
      const dir = await picker({ mode: "readwrite" });
      setWorkDir(dir);
      await syncToDir(dir);
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") return;
      setDirNote(error instanceof Error ? `未能打开目录：${error.message}` : "未能打开目录。");
    }
  };
  const exportAll = async () => {
    setExportingAll(true);
    setExportNote(undefined);
    try {
      const [allItems, { downloadProjectsBundle }] = await Promise.all([loadAllFullProjects(), import("../project-package")]);
      const items = filterProjectsForAccount(allItems, user?.id ?? null);
      if (items.length === 0) {
        setExportNote({ tone: "err", text: "本机还没有可导出的项目。" });
        return;
      }
      await downloadProjectsBundle(items);
      setExportNote({ tone: "ok", text: `已将 ${items.length} 个本机项目打包导出为备份文件。` });
    } catch (error) {
      setExportNote({ tone: "err", text: error instanceof Error ? error.message : "导出失败，请稍后再试" });
    } finally {
      setExportingAll(false);
    }
  };
  const update = (patch: Parameters<typeof savePrefs>[0]) => {
    setPrefs(savePrefs(patch));
    onPrefsChange?.();
  };
  const presetKey = `${prefs.canvasWidth}x${prefs.canvasHeight}`;
  return (
    <div className="wb-page wb-settings-page">
      <header className="wb-page-head">
        <div>
          <h1>{t("个人资料与设置", locale)}</h1>
          <p>{mode === "standard" ? "个人资料、订单与套餐随云端同步。" : "个人资料随账号同步。"}外观、AI 设置和偏好保存在当前浏览器。</p>
        </div>
      </header>
      <div className="wb-settings-grid">
        <div className="wb-settings-col">
          {!user && ready && mode === "standard" && orderId && (
            <section className="settings-card">
              <h3><span className="wb-setting-sec-ic" data-tone="ok"><Icon name="check" size={13} /></span>支付结果</h3>
              <div className="setting-row">
                <div><strong>请先登录</strong><span>登录后可查看订单 {orderId} 的支付结果</span></div>
                <button className="btn btn-primary btn-sm" onClick={onLogin}>登录</button>
              </div>
            </section>
          )}
          {user ? (
            <Suspense fallback={<section className="settings-card"><h3><span className="wb-setting-sec-ic" data-tone="accent"><Icon name="users" size={13} /></span>个人资料</h3><Skeleton variant="list" count={2} /></section>}>
              <AccountSettings onPlans={onPlans} orderId={orderId} onOrder={setOrderId} />
            </Suspense>
          ) : (
            <section className="settings-card">
              <h3><span className="wb-setting-sec-ic" data-tone="accent"><Icon name="users" size={13} /></span>个人资料</h3>
              <div className="setting-row">
                <div><strong>{ready ? "未登录" : "正在获取账号信息"}</strong><span>云端项目和多人协作需要登录。</span></div>
                <button className="btn btn-primary btn-sm" onClick={onLogin}>登录 / 注册</button>
              </div>
            </section>
          )}
          {!user && mode === "standard" && (
            <section className="settings-card">
              <h3><span className="wb-setting-sec-ic" data-tone="warn"><Icon name="crown" size={13} /></span>套餐</h3>
              <div className="setting-row">
                <div><strong>当前套餐</strong><span>免费版 · 本地项目不限数量，云端项目有空间上限；登录后可查看用量并使用兑换码</span></div>
                <button className="btn btn-ghost btn-sm" onClick={onPlans}><Icon name="crown" size={14} />看看套餐</button>
              </div>
            </section>
          )}
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="warn"><Icon name="sun" size={13} /></span>{t("外观", locale)}</h3>
            <div className="setting-row">
              <div><strong>{t("主题", locale)}</strong><span>浅色使用暖白底，深色使用石墨灰底</span></div>
              <div className="segmented">
                <button className={theme === "light" ? "on" : ""} onClick={() => theme !== "light" && toggleTheme()}><Icon name="sun" size={14} />{t("浅色", locale)}</button>
                <button className={theme === "dark" ? "on" : ""} onClick={() => theme !== "dark" && toggleTheme()}><Icon name="moon" size={14} />{t("深色", locale)}</button>
              </div>
            </div>
          </section>
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="ai"><Icon name="sparkle" size={13} /></span>{t("AI 设置", locale)}</h3>
            <div className="setting-row">
              <div>
                <strong>本站配置的 AI 服务</strong>
                <span>可用服务以 AI 创作页为准。本地解析、抠图和引擎导出不消耗 AI 额度。</span>
              </div>
              {quotaHasPoints(quota) && <span className="ai-mode-pill">剩余 {quota.available} 点</span>}
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-title-row">
                  <strong>自带 API Key（BYOK）</strong>
                  {mode !== "pending" && <span className="ai-tier-badge">{mode === "beta" ? openStudio ? "本地直连" : "内测已开放 · 本地直连" : "Pro / Team 专属 · 即将开放"}</span>}
                </div>
                <span>
                  支持在编辑器 AI 面板填写自定义兼容端点（Key 仅存浏览器本地、服务端零留存，不占平台额度）。
                </span>
              </div>
              {mode === "pending" ? null : mode === "beta" ? (
                <span className="ai-mode-pill ok"><Icon name="check" size={13} />已开放</span>
              ) : user?.plan === "pro" || user?.plan === "team" ? (
                <span className="ai-mode-pill pro"><Icon name="crown" size={13} />当前套餐已包含</span>
              ) : (
                <button type="button" className="btn btn-ghost btn-sm ob-pill-btn" onClick={onPlans}>
                  <Icon name="crown" size={14} />
                  查看 Pro / Team
                </button>
              )}
            </div>
          </section>
        </div>
        <div className="wb-settings-col">
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="accent"><Icon name="cube" size={13} /></span>新建项目与目标引擎</h3>
            <div className="setting-row">
              <div><strong>默认设计分辨率</strong><span>新建空白项目时默认用这个尺寸</span></div>
              <select
                className="select"
                value={CANVAS_PRESETS.some((preset) => `${preset.width}x${preset.height}` === presetKey) ? presetKey : "custom"}
                onChange={(event) => {
                  const [width, height] = event.target.value.split("x").map(Number);
                  if (width && height) update({ canvasWidth: width, canvasHeight: height });
                }}
                aria-label="默认设计分辨率"
              >
                {CANVAS_PRESETS.map((preset) => <option key={preset.label} value={`${preset.width}x${preset.height}`}>{preset.label} · {preset.width}×{preset.height}</option>)}
                <option value="custom" disabled>自定义 · {prefs.canvasWidth}×{prefs.canvasHeight}</option>
              </select>
            </div>
            <div className="setting-row">
              <div><strong>默认目标引擎</strong><span>编辑器顶栏主导出按钮、目录提示与 {shortcutLabel("Ctrl+Shift+E")} 快捷键会跟随此项</span></div>
              <select
                className="select"
                value={targetEngine}
                onChange={(event) => chooseOnboardingEngine(event.target.value as TargetEngineId)}
                aria-label="默认目标引擎"
              >
                {TARGET_ENGINES.map((engine) => (
                  <option key={engine.id} value={engine.id}>{engine.label}</option>
                ))}
              </select>
            </div>
          </section>
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="ok"><Icon name="folder" size={13} /></span>保存</h3>
            <div className="setting-row">
              <div><strong>自动保存到本机</strong><span>改动后马上存进浏览器，刷新、关掉页面都不会丢</span></div>
              <button className={`switch ${prefs.autosave ? "on" : ""}`} role="switch" aria-checked={prefs.autosave} aria-label="自动保存" onClick={() => update({ autosave: !prefs.autosave })}><span /></button>
            </div>
            <div className="setting-row">
              <div><strong>本机存储用量</strong><span>项目和图片都存在浏览器里，清浏览器数据会一起清掉</span></div>
              <span className="chip">{usage ? `${formatBytes(usage.used)} / ${formatBytes(usage.quota)}` : "—"}</span>
            </div>
            <div className="setting-row">
              <div>
                <strong>工作目录</strong>
                <span>选一个本地文件夹，将本机项目导出为 .assetclean.zip 文件，方便备份与 Git 管理{dirNote ? ` · ${dirNote}` : ""}</span>
              </div>
              <div className="wb-setting-acts">
                {workDir && (
                  <button className="btn btn-primary btn-sm" disabled={dirSyncing} onClick={() => void syncToDir(workDir)}>
                    {dirSyncing ? "同步中…" : "立即同步"}
                  </button>
                )}
                <button className="btn btn-ghost btn-sm" disabled={dirSyncing} onClick={() => void pickWorkDir()}>
                  <Icon name="folder" size={14} />{workDir ? workDir.name : "选择文件夹"}
                </button>
              </div>
            </div>
            <div className="setting-row">
              <div><strong>导出全部项目</strong><span>打包成一个 .zip 备份文件，可在任意设备上通过“导入项目”恢复{exportNote ? ` · ${exportNote.text}` : ""}</span></div>
              <button className="btn btn-ghost btn-sm" disabled={exportingAll} onClick={() => void exportAll()}><Icon name="download" size={14} />{exportingAll ? "打包中…" : "导出"}</button>
            </div>
          </section>
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="ai"><Icon name="key" size={13} /></span>{t("开发者", locale)}</h3>
            <div className="setting-row">
              <div><strong>{t("API 密钥", locale)}</strong><span>使用 Bearer API 密钥通过 /api/v1 接口查询项目、校验 UIIR 与接入构建流水线</span></div>
              <button className="btn btn-ghost btn-sm" onClick={() => (user ? setApiKeysOpen(true) : onLogin())}><Icon name="key" size={14} />{user ? t("管理密钥", locale) : t("登录后创建", locale)}</button>
            </div>
            <div className="setting-row">
              <div><strong>{t("命令行", locale)}</strong><span>psd2package 已经能用：不开网页，直接把 PSD 打成项目包</span></div>
              <code className="setting-code">npm run psd2package</code>
            </div>
          </section>
          {apiKeysOpen && <ApiKeysDialog onClose={() => setApiKeysOpen(false)} />}
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="accent"><Icon name="book" size={13} /></span>引导与快捷键</h3>
            <div className="setting-row">
              <div><strong>新手引导</strong><span>重新展示工作台欢迎条、工坊提示与画布 4 步交互引导</span></div>
              <button className="btn btn-ghost btn-sm" onClick={onReplayOnboarding}>重新播放</button>
            </div>
            <div className="setting-row">
              <div><strong>快捷键一览</strong><span>画布、编辑、视图的全部快捷键</span></div>
              <button className="btn btn-ghost btn-sm" onClick={onShortcuts}>查看</button>
            </div>
          </section>
          <section className="settings-card">
            <h3><span className="wb-setting-sec-ic" data-tone="ok"><Icon name="shield" size={13} /></span>关于</h3>
            <div className="setting-row">
              <div><strong>{BRAND.name}</strong><span>版本 {BRAND.version} · 支持 Cocos 3.x / 2.x · Unity UGUI · Godot 4 · Unreal UMG</span></div>
              <LocalBadge />
            </div>
          </section>
          {user && (
            <Suspense fallback={null}>
              <AccountDanger onDeleted={onChanged} />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
