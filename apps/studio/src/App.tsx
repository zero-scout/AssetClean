import { Suspense, lazy, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { useAccount } from "./account/api";
import { NotFound } from "./ui/NotFound";
import type { Reconcile } from "./cloud/sync";
import type { SaveState } from "./editor/Editor";
import type { StudioProject } from "./model";
import { guardBrowserNavigation, navigateToStudio, parseRoute, routePath, studioEntry, takeQueryParam, useRoute, type StudioTool, type WorkbenchTab } from "./router";
import { STUDIO_TITLES } from "./studio-tools";
import { applySiteHead, cancelSiteHead, setNoindex } from "./seo/head";
import { loadPrefs, savePrefs } from "./shell/prefs";
import { CommandPalette } from "./shell/CommandPalette";
import type { CommandId, Handlers } from "./shell/commands";
import { paletteScope } from "./ui/primitives/focus";
import { CommandContext } from "./shell/command-context";
import type { ToolContext } from "./shell/toolPanels";
import type { NewProjectOptions } from "./shell/Dialogs";
import { BusyOverlay, type Notice } from "./ui/chrome";
import { BRAND } from "./ui/brand";
import { EditorLoadingOverlay, type EditorLoadProgress } from "./ui/EditorLoadingOverlay";
import { ConfirmProvider, Skeleton, ToastProvider, useConfirm } from "@ui";
import { globalCommands, type WorkbenchRequest } from "./shell/global-commands";
import type { ProjectSummary } from "./workbench/storage";
import { setTheme } from "./ui/theme";
import type { ImportedProject } from "./project-package";
import {
  persistProjectToLocal,
  prepareLeaveOrReplaceProjectGuard,
  revokeProjectUrls,
  saveProjectAsCopyGuard,
  type CurrentProjectInfo,
} from "./project-lifecycle";
import { clearAiPanelCaches } from "./editor/ai/cache-registry";
import { markChecklistDone, requestEditorTour } from "./onboarding/onboarding";
import { AccountPageChunk, EditorChunk, SiteChunk, STUDIO_CHUNKS, WorkbenchChunk } from "./route-chunks";
// 编辑器和工作台各自一个包：访客只看官网时不下载它们
// 本机项目库和项目模型（带 UIIR 校验）只在进编辑器、存项目时才用到
const loadStorage = () => import("./workbench/storage");
const loadModel = () => import("./model");
// 云端同步引擎只有打开项目、保存项目时才用到
const loadSync = () => import("./cloud/sync");
// “新建项目”对话框和编辑器、工作台共用一个包
const GameStudio = lazy(() => import("./scene3d/GameStudio"));
const NewProjectDialog = lazy(() => import("./shell/Dialogs").then((module) => ({ default: module.NewProjectDialog })));
const FigmaImportDialog = lazy(() => import("./shell/FigmaImportDialog").then((module) => ({ default: module.FigmaImportDialog })));

const IMPORTABLE = /\.(psd|png|jpe?g|webp|gif|bmp|avif|zip|prefab|tscn|t3d|xml|svg)$/i;
const IDLE_NOTICE: Notice = { tone: "info", message: "导入分层 PSD、PNG，本工具导出的 .zip 项目包，或 Unity / Godot / Unreal / Cocos / FairyGUI / Figma 文件。" };

export function appendImportWarningsHint(message: string, warningsCount: number): string {
  if (warningsCount <= 0) return message;
  return `${message}（含 ${warningsCount} 条还原提醒，可点顶部「说明」查看）`;
}

type Current = CurrentProjectInfo;
type EngineKindHint = "unity" | "godot" | "cocos2" | "cocos3" | "unreal" | "fairygui";

function EditorReadyMarker({ onReady }: { onReady: () => void }) {
  useEffect(() => {
    onReady();
  }, [onReady]);
  return null;
}

export default function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AppShell />
      </ConfirmProvider>
    </ToastProvider>
  );
}

function AppShell() {
  const askConfirm = useConfirm();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const packageInputRef = useRef<HTMLInputElement>(null);
  const engineInputRef = useRef<HTMLInputElement>(null);
  const engineHintRef = useRef<EngineKindHint>("unity");
  const [route, navigate] = useRoute();
  const [unavailableEditor, setUnavailableEditor] = useState<string>();
  const studioTool = route.page === "studio" ? route.tool : undefined;
  const linkedEditor = studioTool ? studioEntry().editorId : undefined;
  const contextEditorId = linkedEditor === unavailableEditor ? undefined : linkedEditor;
  const routeEditorId = route.page === "editor" ? route.id : contextEditorId;
  const [editorHandlers, setEditorHandlers] = useState<Handlers>({});
  const canvasEntry = useRef<{ id: string; command: CommandId } | undefined>(undefined);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [guideReplay, setGuideReplay] = useState(0);
  const [recentProjects, setRecentProjects] = useState<ProjectSummary[]>([]);
  const [workbenchRequest, setWorkbenchRequest] = useState<WorkbenchRequest>();
  const consumeWorkbenchRequest = useCallback(() => setWorkbenchRequest(undefined), []);
  const studioLeave = useRef<(() => Promise<boolean>) | null>(null);
  const pendingStudioCheck = useRef<Promise<boolean> | null>(null);
  const canLeaveStudio = useCallback(() => {
    if (!studioLeave.current) return Promise.resolve(true);
    return pendingStudioCheck.current ??= studioLeave.current().finally(() => { pendingStudioCheck.current = null; });
  }, []);
  useLayoutEffect(() => {
    if (studioTool === "skin" || studioTool === "vfx" || studioTool === "terrain") return guardBrowserNavigation(canLeaveStudio);
  }, [studioTool, canLeaveStudio]);
  useEffect(() => {
    if (studioTool) markChecklistDone("toolTried");
  }, [studioTool]);
  const [editorMountedOnce, setEditorMountedOnce] = useState(false);
  const [editorLoad, setEditorLoad] = useState<{ projectId: string | null; startedAt: number; progress: EditorLoadProgress }>(() => ({
    projectId: route.page === "editor" ? route.id : null,
    startedAt: Date.now(),
    progress: { stage: "正在准备编辑器画布…", percent: 15 },
  }));
  // 同步记录当前进入 /editor/:id 的起点，防止从工作台闲置 >300ms 后点击项目在首帧闪出过期遮罩
  const editorEntryRef = useRef<{ projectId: string | null; startedAt: number }>({
    projectId: route.page === "editor" ? route.id : null,
    startedAt: Date.now(),
  });
  const openSeqRef = useRef(0);
  const openingProjectRef = useRef(false);
  const editorHistoryIndex = useRef(studioEntry().index);
  const [project, setProject] = useState<StudioProject>();
  const [current, setCurrent] = useState<Current>();
  // The editor registers actions after the project is hydrated. Consume the
  // request once and discard it if navigation switches to another project.
  useEffect(() => {
    const pending = canvasEntry.current;
    if (!pending) return;
    if (route.page !== "editor" || route.id !== pending.id) {
      canvasEntry.current = undefined;
      return;
    }
    const run = editorHandlers[pending.command];
    if (current?.id !== pending.id || !run) return;
    canvasEntry.current = undefined;
    run();
  }, [route, current?.id, editorHandlers]);
  // 每打开一次项目加一：编辑器按它重置选中、缩放
  const [session, setSession] = useState(0);
  const [directToolEntry, setDirectToolEntry] = useState(false);
  const [bundleImportKey, setBundleImportKey] = useState(0);
  const [notice, setNotice] = useState<Notice>(IDLE_NOTICE);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [newDialog, setNewDialog] = useState(false);
  const [figmaDialog, setFigmaDialog] = useState(false);
  const [autosave, setAutosave] = useState(() => loadPrefs().autosave);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const savedRef = useRef<StudioProject | undefined>(undefined);
  const manualSaveRef = useRef<{ id: string; result: Promise<boolean> } | null>(null);
  const latestProjectRef = useRef<{ id: string | undefined; project: StudioProject | undefined }>({
    id: undefined,
    project: undefined,
  });
  latestProjectRef.current = { id: current?.id, project };
  const markEditorMounted = useCallback(() => setEditorMountedOnce(true), []);

  const { user, ready } = useAccount();
  const originWorkspace = useRef<(() => void) | undefined>(undefined);
  const openPalette = useCallback(() => {
    const scope = paletteScope();
    if (scope === null) return;
    originWorkspace.current = scope;
    setPaletteOpen(true);
  }, []);
  const closeOriginWorkspace = () => {
    originWorkspace.current?.();
    originWorkspace.current = undefined;
  };
  useEffect(() => {
    if (!paletteOpen) return;
    let active = true;
    setRecentProjects([]);
    void Promise.all([loadStorage().then(({ listProjects }) => listProjects()), loadSync()])
      .then(([items, { filterProjectsForAccount }]) => {
        if (active) setRecentProjects(filterProjectsForAccount(items, user?.id ?? null)
          .filter((item) => !item.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt));
      }).catch(() => { if (active) setRecentProjects([]); });
    return () => { active = false; };
  }, [paletteOpen, user?.id]);

  const onWorkspaceKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey) return;
    const key = event.key.toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    const search = mod && !event.altKey && key === "k";
    const target = event.target;
    if (search && target instanceof Element && target.closest(".palette")) {
      event.preventDefault();
      setPaletteOpen(false);
      return;
    }
    const open = mod && !event.altKey && key === "o";
    const create = !mod && event.altKey && (key === "n" || event.code === "KeyN");
    if (!search && !open && !create) return;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"))) return;
    const scope = paletteScope();
    if (scope === null) return;
    // 编辑器保留自己的快捷键和离开确认。工作台与工坊复用命令面板的动作。
    if (!search && (busy || (route.page !== "workbench" && route.page !== "studio") || document.querySelector('[role="menu"]'))) return;
    event.preventDefault();
    event.stopPropagation();
    if (search) return openPalette();
    originWorkspace.current = scope;
    if (open) jump("local");
    else newProject();
  });
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => onWorkspaceKey(event);
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // 首页直达大厅，教学入口继续打开签到示例。
  useEffect(() => {
    const demo = takeQueryParam("demo");
    if (demo === "sample") {
      void openSampleProject(true);
    } else if (demo === "lobby") {
      void createFromTemplate("大厅主界面");
    }
  }, [route]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 保存到本机 ----------
  const persist = useCallback(async (target: StudioProject, info: Current, projectWarnings: string[], snapshot: "auto" | "force" = "auto"): Promise<boolean> => {
    return persistProjectToLocal({
      target,
      info,
      projectWarnings,
      snapshot,
      savedRef,
      setSaveState,
      setNotice,
      getStorage: loadStorage,
      isLatest: () => latestProjectRef.current.id === info.id && latestProjectRef.current.project === target,
      onAfterLocalSave: (savedAt) => {
        // 关联了云端的项目：本机存好以后，在后台同步上去（没关联的什么也不做）
        void loadSync().then(({ queueSync }) => queueSync(info.id, { savedAt, project: target, source: info.source, warnings: projectWarnings, snapshot }, snapshot === "force")).catch(() => undefined);
      },
    });
  }, []);

  const isDirty = Boolean(project && current && project !== savedRef.current);
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  useEffect(() => {
    if (!project || !current) return;
    if (project === savedRef.current) {
      setSaveState("saved");
      return;
    }
    if (!autosave) {
      setSaveState("unsaved");
      return;
    }
    setSaveState("saving");
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      // 同一项目先等手动写盘结束。成功后跳过已存稿，失败或有新编辑时仍可补写。
      const manual = manualSaveRef.current;
      if (manual?.id === current.id) await manual.result;
      if (!cancelled && project !== savedRef.current) void persist(project, current, warnings);
    }, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [project, current, warnings, autosave, persist]);

  // 登录账号变了：之前因为没登录停在“登录后同步”的项目接着同步；换了账号的，核对云端关联属于谁（不是当前账号就不同步）
  useEffect(() => {
    if (!user || !current) return;
    const id = current.id;
    void loadSync().then(({ recheckAccount }) => recheckAccount(id)).catch(() => undefined);
  }, [user?.id, current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 网址变了：进出编辑器 ----------
  useLayoutEffect(() => {
    if (current && current.id === routeEditorId) editorHistoryIndex.current = studioEntry().index;
  }, [current?.id, route, routeEditorId]);
  useLayoutEffect(() => {
    // 后退再前进到仍在屏幕上的项目，也要撤销前一次还在等待写盘或载入的导航。
    const seq = ++openSeqRef.current;
    if (openingProjectRef.current) {
      openingProjectRef.current = false;
      setBusy(false);
    }
    if (!routeEditorId) {
      if (project) void requestLeaveEditor();
    } else if (current?.id !== routeEditorId) void openProject(routeEditorId, seq, !!studioTool);
  }, [routeEditorId]); // 工坊沿用同一个项目 id，切换工坊时不重开项目。

  function restoreEditorLocation() {
    if (!current || current.id !== latestProjectRef.current.id) return;
    // 取消历史跳转时回到原记录，不能用 replace 抹掉上一页。
    const delta = editorHistoryIndex.current - studioEntry().index;
    if (delta) window.history.go(delta);
    else navigate({ page: "editor", id: current.id }, { replace: true });
  }

  // 页面标题和搜索引擎信息：官网各页用 seo/routes.ts 的登记表（懒加载）；其余页面各自设标题并标 noindex
  const projectName = project?.name;
  const sitePath = route.page === "site" ? routePath(route) : undefined;
  useEffect(() => {
    if (sitePath) {
      applySiteHead(sitePath);
      return;
    }
    cancelSiteHead();
    setNoindex(true);
  }, [sitePath]);
  const accountKind = route.page === "account" ? route.kind : undefined;
  useEffect(() => {
    if (route.page === "game") document.title = `游戏创作 · ${BRAND.name}`;
    else if (route.page === "workbench") document.title = `工作台 · ${BRAND.name}`;
    else if (studioTool) document.title = `${STUDIO_TITLES[studioTool]} · ${BRAND.name}`;
    else if (route.page === "notfound" || (route.page === "admin" && ready && !user?.admin)) document.title = `页面不存在 · ${BRAND.name}`;
    else if (route.page === "account") document.title = `${accountKind === "verify" ? "验证邮箱" : "重置密码"} · ${BRAND.name}`;
    else if (route.page === "editor" && projectName) document.title = `${projectName} · ${BRAND.name}`;
  }, [route.page, studioTool, accountKind, projectName, ready, user?.admin]);

  function enterEditor(next: StudioProject, info: Current, nextWarnings: string[], message: Notice, alreadySaved = false, stayInStudio = false) {
    const prev = latestProjectRef.current.project;
    if (prev !== project) {
      revokeProjectUrls(next, prev);
      if (current && current.id === latestProjectRef.current.id) {
        setNotice({ tone: "info", message: "读取期间有新编辑，已保留当前画布。请重新打开目标项目。" });
        if (alreadySaved) restoreEditorLocation();
      }
      return;
    }
    markChecklistDone("projectOpened");
    void EditorChunk.preload();
    if (!alreadySaved) {
      const startedAt = Date.now();
      editorEntryRef.current = { projectId: info.id, startedAt };
      setEditorLoad({ projectId: info.id, startedAt, progress: { stage: "正在初始化编辑器工作区…", percent: 78 } });
    }
    if (prev && prev !== next) revokeProjectUrls(prev, next);
    clearAiPanelCaches();
    savedRef.current = alreadySaved ? next : undefined;
    setProject(next);
    setUnavailableEditor(undefined);
    setCurrent(info);
    setDirectToolEntry(canvasEntry.current?.id === info.id);
    setWarnings(nextWarnings);
    setSession((value) => value + 1);
    setNotice(message);
    setSaveState(alreadySaved ? "saved" : "saving");
    // 新建、导入 PSD / PNG 后直接进编辑器不走 openProject（那里会对云端关联），这里把云端关联状态读进来，
    // 顶栏的“上传到云端”才不用刷新页面就出现。已经读过的（打开已有项目）不重复读。
    if (!alreadySaved) void loadSync().then(({ readCloudLink }) => readCloudLink(info.id)).catch(() => undefined);
    if (!stayInStudio) navigate({ page: "editor", id: info.id });
  }

  async function openProject(id: string, seq: number, stayInStudio: boolean) {
    if (project && current && current.id !== id) {
      const allowed = await prepareLeaveOrReplaceProject();
      if (seq !== openSeqRef.current) return;
      if (!allowed || project !== latestProjectRef.current.project) {
        restoreEditorLocation();
        return;
      }
    }
    openingProjectRef.current = true;
    // 与 IndexedDB 读取并行预热编辑器分块，避免读取完项目后再串行触发 Suspense 等待
    void EditorChunk.preload();
    const startedAt = editorEntryRef.current.projectId === id ? editorEntryRef.current.startedAt : Date.now();
    editorEntryRef.current = { projectId: id, startedAt };
    setEditorLoad({ projectId: id, startedAt, progress: { stage: "正在核对云端与本机版本…", percent: 15 } });
    setBusy(true);
    try {
      // 关联了云端的项目：先和云端对一下版本，云端更新了就先换成新的
      const { reconcileOnOpen, loadEditorProject } = await loadSync();
      if (seq !== openSeqRef.current) return;
      const outcome = await reconcileOnOpen(id).catch(() => "offline" as const);
      if (seq !== openSeqRef.current) return;
      setEditorLoad({ projectId: id, startedAt, progress: { stage: "正在读取项目与图层资源…", percent: 35 } });
      const loaded = await loadEditorProject(id, outcome, (loadedAssets, totalAssets) => {
        if (seq !== openSeqRef.current) return;
        const ratio = totalAssets > 0 ? loadedAssets / totalAssets : 1;
        setEditorLoad({
          projectId: id,
          startedAt,
          progress: {
            stage: "正在读取项目与图层资源…",
            percent: Math.round(35 + ratio * 50),
            loadedAssets,
            totalAssets,
          },
        });
      });
      if (seq !== openSeqRef.current) {
        if (loaded) revokeProjectUrls(loaded.project, latestProjectRef.current.project);
        return;
      }
      if (!loaded) throw new Error("这个项目不在本机项目库里了");
      setEditorLoad({ projectId: id, startedAt, progress: { stage: "正在初始化编辑器工作区…", percent: 90 } });
      const hint: Partial<Record<Reconcile, string>> = {
        pulled: "云端有更新的版本，已经换成最新的。",
        conflict: "云端和本机都有新的改动，请点顶栏的云端状态选择用哪一边。",
        gone: "云端的这个项目已经不存在了，或者你已经不在这个项目里了，已改回只在本机保存。",
        offline: "暂时连不上云端，改动先保存在本机，连上以后自动同步。",
      };
      enterEditor(loaded.project, { id, source: loaded.source }, loaded.warnings, { tone: outcome === "conflict" || outcome === "gone" ? "error" : "info", message: hint[outcome] ?? `已打开「${loaded.project.name}」。改动会自动保存到本机。` }, true, stayInStudio);
    } catch (error) {
      if (seq !== openSeqRef.current) return;
      setNotice({ tone: "error", message: `打不开项目：${error instanceof Error ? error.message : String(error)}` });
      if (stayInStudio) setUnavailableEditor(id);
      else if (project && current) restoreEditorLocation();
      else navigate({ page: "workbench", tab: "dashboard" }, { replace: true });
    } finally {
      if (seq === openSeqRef.current) {
        openingProjectRef.current = false;
        setBusy(false);
      }
    }
  }

  /** 选了“用云端的版本”之后：本机项目库里已经换成云端的内容，编辑器重新读一遍。 */
  async function reloadFromStorage() {
    if (!current || !project) return;
    const seq = openSeqRef.current;
    const isCurrent = () => seq === openSeqRef.current && latestProjectRef.current.id === current.id;
    if (!isCurrent()) return;
    let loaded;
    try {
      const { loadEditorProject } = await loadSync();
      loaded = await loadEditorProject(current.id, "pulled");
      if (!loaded) throw new Error("未找到已保存的项目。");
    } catch {
      if (!isCurrent()) return;
      // 云稿已落盘。不能再让仍显示旧稿的编辑器按新修订号上传。
      if (latestProjectRef.current.project === project) {
        clearEditor({ tone: "error", message: "云端版本已存到本机，但载入失败。请重新打开项目，替换前的稿件可在本机历史找回。" });
        navigate({ page: "workbench", tab: "local" }, { replace: true });
      } else {
        setNotice({ tone: "error", message: "云端版本载入失败，画布有新编辑。请先另存为副本，再重新打开项目。" });
      }
      return;
    }
    if (!isCurrent() || latestProjectRef.current.project !== project) {
      revokeProjectUrls(loaded.project, latestProjectRef.current.project);
      if (isCurrent()) setNotice({ tone: "info", message: "读取期间画布有新改动，已保留当前画布。请在历史版本中核对云端内容。" });
      return;
    }
    revokeProjectUrls(project, loaded.project);
    clearAiPanelCaches();
    savedRef.current = loaded.project;
    setProject(loaded.project);
    setWarnings(loaded.warnings);
    setSession((value) => value + 1);
    setSaveState("saved");
    setNotice({ tone: "success", message: "已换成云端的版本。" });
  }

  /** 在离开编辑器或覆盖当前项目之前，同步刷盘（开启自动保存时）或弹出未保存确认框（避免先卸载 Editor 导致撤销栈丢失）。 */
  async function prepareLeaveOrReplaceProject(): Promise<boolean> {
    if (studioLeave.current && !await canLeaveStudio()) return false;
    return prepareLeaveOrReplaceProjectGuard({
      project,
      current,
      savedProject: savedRef.current,
      autosave,
      warnings,
      persistFn: persist,
      confirmDiscard: (message) => askConfirm({
        title: "放弃未保存的更改？",
        message,
        confirmLabel: "放弃更改",
        variant: "danger",
      }),
    });
  }

  async function requestLeaveEditor(action?: () => void) {
    const seq = openSeqRef.current;
    const allowed = await prepareLeaveOrReplaceProject();
    if (seq !== openSeqRef.current) return;
    if (!allowed || project !== latestProjectRef.current.project) {
      if (!action) restoreEditorLocation();
      return;
    }
    clearEditor(IDLE_NOTICE);
    action?.();
  }

  function clearEditor(message: Notice) {
    revokeProjectUrls(latestProjectRef.current.project);
    clearAiPanelCaches();
    savedRef.current = undefined;
    setProject(undefined);
    setCurrent(undefined);
    setWarnings([]);
    setNotice(message);
  }

  useEffect(() => {
    return () => {
      revokeProjectUrls(latestProjectRef.current.project);
    };
  }, []);

  // ---------- 导入 / 新建 ----------
  async function handleFigmaImported(imported: ImportedProject) {
    if (!(await prepareLeaveOrReplaceProject())) {
      revokeProjectUrls(imported.project);
      return;
    }
    setFigmaDialog(false);
    const { newProjectId } = await loadStorage();
    enterEditor(imported.project, { id: newProjectId(), source: imported.source }, imported.warnings, {
      tone: "success",
      message: appendImportWarningsHint(`已从 Figma 导入「${imported.name}」（资源 ${imported.project.assets.length} 个）。`, imported.warnings.length),
    });
  }

  async function importEngineFile(file: File, kind: EngineKindHint | "auto") {
    if (!(await prepareLeaveOrReplaceProject())) return;
    setBusy(true);
    try {
      const [{ importEngineArchive }, { newProjectId }] = await Promise.all([import("./engines"), loadStorage()]);
      const imported = await importEngineArchive(file, kind, file.name);
      const label = { auto: "引擎文件", unity: "Unity UGUI", godot: "Godot 4", cocos2: "Cocos 2.x", cocos3: "Cocos 3.x", unreal: "Unreal Engine (UMG)", fairygui: "FairyGUI" }[kind];
      enterEditor(imported.project, { id: newProjectId(), source: imported.source }, imported.warnings, {
        tone: "success",
        message: appendImportWarningsHint(`已从 ${label} 导入「${imported.name}」（资源 ${imported.project.assets.length} 个）。`, imported.warnings.length),
      });
    } catch (error) {
      setNotice({ tone: "error", message: `导入引擎文件失败：${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setBusy(false);
    }
  }

  async function importPackageFile(file: File) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".prefab") || lower.endsWith(".tscn") || lower.endsWith(".t3d")) {
      // Cocos 与 Unity 共用 .prefab 后缀，通用入口必须按文件内容识别。
      await importEngineFile(file, lower.endsWith(".tscn") ? "godot" : lower.endsWith(".t3d") ? "unreal" : "auto");
      return;
    }
    const seq = openSeqRef.current;
    if (!(await prepareLeaveOrReplaceProject()) || seq !== openSeqRef.current) return;
    setBusy(true);
    try {
      const [{ parseProjectZip }, { newProjectId, saveProject }] = await Promise.all([import("./project-package"), loadStorage()]);
      let result;
      try {
        result = await parseProjectZip(file);
      } catch (zipErr) {
        if (zipErr instanceof Error && zipErr.message.includes("不安全")) throw zipErr;
        // 尝试按多引擎导出的原生压缩包（Unity / Godot / Unreal / Cocos .prefab/.tscn/.t3d）解析
        const { importEngineArchive } = await import("./engines");
        // 通用入口按包内文件识别引擎，避免用户重命名后误按 Unity 解析。
        const imported = await importEngineArchive(file, "auto", file.name);
        enterEditor(imported.project, { id: newProjectId(), source: imported.source }, imported.warnings, {
          tone: "success",
          message: appendImportWarningsHint(`已导入引擎包「${imported.name}」（资源 ${imported.project.assets.length} 个）。`, imported.warnings.length),
        });
        return;
      }
      if (result.kind === "single") {
        enterEditor(result.item.project, { id: newProjectId(), source: result.item.source }, result.item.warnings, {
          tone: "success",
          message: appendImportWarningsHint(`已导入项目包「${result.item.name}」（资源 ${result.item.project.assets.length} 个）。`, result.item.warnings.length),
        });
        return;
      }
      let imported = 0;
      try {
        for (const item of result.items) {
          await saveProject(newProjectId(), item.project, { source: item.source, warnings: item.warnings, snapshot: "force", snapshotLabel: "从备份导入" });
          imported++;
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "写入本机失败";
        throw new Error(`已导入 ${imported}/${result.items.length} 个项目，${reason}`);
      } finally {
        for (const item of result.items) revokeProjectUrls(item.project);
        if (imported) setBundleImportKey((n) => n + 1);
      }
      const message = `已从「${file.name}」导入 ${imported} 个项目到本地项目。`;
      if (seq !== openSeqRef.current || project !== latestProjectRef.current.project) {
        setNotice({ tone: "success", message });
        return;
      }
      clearEditor({ tone: "success", message });
      navigate({ page: "workbench", tab: "local" });
    } catch (error) {
      setNotice({ tone: "error", message: `导入项目包失败：${error instanceof Error ? error.message : "请确认文件是本工具或引擎插件导出的格式"}` });
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File) {
    if (!IMPORTABLE.test(file.name) && !file.type.startsWith("image/")) {
      setNotice({ tone: "error", message: `「${file.name}」不是 PSD、图片（PNG/JPG/WebP）、.zip 项目包或 .prefab/.tscn/.xml/.svg 文件。换皮工程包或贴图目录请在「换皮工坊」打开。` });
      return;
    }
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".svg")) {
      if (!(await prepareLeaveOrReplaceProject())) return;
      setBusy(true);
      try {
        const [{ importFigmaFile }, { newProjectId }] = await Promise.all([import("./engines/figma"), loadStorage()]);
        const imported = await importFigmaFile(file, file.name);
        enterEditor(imported.project, { id: newProjectId(), source: imported.source }, imported.warnings, {
          tone: "success",
          message: appendImportWarningsHint(`已从 Figma 导入「${imported.name}」（资源 ${imported.project.assets.length} 个）。`, imported.warnings.length),
        });
      } catch (error) {
        setNotice({ tone: "error", message: `导入 Figma SVG 失败：${error instanceof Error ? error.message : String(error)}` });
      } finally {
        setBusy(false);
      }
      return;
    }
    if (lower.endsWith(".xml")) {
      await importEngineFile(file, "fairygui");
      return;
    }
    if (lower.endsWith(".zip") || lower.endsWith(".prefab") || lower.endsWith(".tscn") || lower.endsWith(".t3d")) {
      await importPackageFile(file);
      return;
    }
    if (!(await prepareLeaveOrReplaceProject())) return;
    setBusy(true);
    try {
      const isPsd = file.name.toLowerCase().endsWith(".psd");
      // PSD 解析库较大，第一次导入时再加载，首屏更快。
      const { importPng, importPsd } = await import("./psd-import");
      const psd = isPsd ? await importPsd(file) : undefined;
      const result = psd ?? await importPng(file);
      const stats = psd?.stats;
      const { newProjectId } = await loadStorage();
      enterEditor(result.project, { id: newProjectId(), source: isPsd ? "psd" : "png" }, result.warnings, {
        tone: "success",
        message: appendImportWarningsHint(
          stats
            ? `已导入「${file.name}」：节点 ${stats.nodes}，图片 ${stats.images}（去重 ${stats.reusedImages}、九宫格 ${stats.slicedImages}），文字 ${stats.textLayers}，按钮 ${stats.buttons}，位图字体 ${stats.bitmapFonts}。同名项目再次导入会更新同一个界面资源。`
            : `已导入「${file.name}」，可以在画布中拖动、在右侧编辑属性。`,
          result.warnings.length,
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "导入失败：文件可能不是 PSD / PNG，或者已经损坏。";
      setNotice({
        tone: "error",
        message: file.name.toLowerCase().endsWith(".psd")
          ? `这份 PSD 读不出来：${message} 可以在 Photoshop 里把出问题的图层栅格化，或者另存成 PNG 再导入。`
          : message,
      });
    } finally {
      setBusy(false);
    }
  }

  function handleImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void importFile(file);
  }

  async function openSampleProject(startTour = true, command?: CommandId) {
    if (!(await prepareLeaveOrReplaceProject())) return;
    void EditorChunk.preload();
    setBusy(true);
    try {
      const [{ createStarportSampleProject }, { newProjectId }] = await Promise.all([
        import("./onboarding/SampleProject"),
        loadStorage(),
      ]);
      const sample = await createStarportSampleProject();
      if (startTour) requestEditorTour();
      const id = newProjectId();
      if (command) canvasEntry.current = { id, command };
      enterEditor(sample, { id, source: "psd" }, [], {
        tone: "success",
        message: command ? "已打开内置示例《星港七日签到》，可以直接试用所选工具。" : "已打开内置示例《星港七日签到》，可跟着底部 4 步轻引导快速体验。",
      });
    } catch (error) {
      setNotice({ tone: "error", message: `加载示例项目失败：${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setBusy(false);
    }
  }

  async function createFromTemplate(name: string, skin: "sunny" | "glacier" = "sunny") {
    if (!(await prepareLeaveOrReplaceProject())) return;
    void EditorChunk.preload();
    setBusy(true);
    try {
      const [{ createTemplateProject }, { newProjectId }] = await Promise.all([import("./workbench/templates"), loadStorage()]);
      const created = await createTemplateProject(name, skin);
      enterEditor(created, { id: newProjectId(), source: "blank" }, [], {
        tone: "success",
        message: `已从模板「${name}」创建项目，可直接调整图层或导出到 Cocos。`,
      });
    } catch (error) {
      setNotice({ tone: "error", message: `加载模板失败：${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setBusy(false);
    }
  }

  async function quickCreateFreeform() {
    if (!(await prepareLeaveOrReplaceProject())) return;
    setNewDialog(false);
    const prefs = loadPrefs();
    const [{ createFreeformProject }, { newProjectId }] = await Promise.all([loadModel(), loadStorage()]);
    enterEditor(
      createFreeformProject("新项目", prefs.canvasWidth, prefs.canvasHeight),
      { id: newProjectId(), source: "blank" },
      [],
      {
        tone: "info",
        message: "已进入无限自由画布（100% 缩放）。可直接拖入图片，或点底部「# 画板」放入预设分辨率 Frame。",
      },
    );
  }

  async function createBlank(name: string, width: number, height: number, options?: NewProjectOptions) {
    if (!(await prepareLeaveOrReplaceProject())) return;
    setNewDialog(false);
    const [{ createProject, createFreeformProject, createNode }, { newProjectId }] = await Promise.all([
      loadModel(),
      loadStorage(),
    ]);
    const mode = options?.canvasMode ?? "freeform";
    if (mode === "fixed") {
      enterEditor(createProject(name, width, height, { canvasMode: "fixed" }), { id: newProjectId(), source: "blank" }, [], {
        tone: "info",
        message: `已新建「${name}」（${width} × ${height}）。用底部工具条添加图片、文字、按钮，或从“导入”放进设计稿。`,
      });
      return;
    }
    let created = createFreeformProject(name, width, height);
    if (options?.initialFrame) {
      const frameNode = {
        ...createNode("container"),
        name: `${options.initialFrame.label} · 画板 1`,
        frame: { x: 80, y: 80, width: options.initialFrame.width, height: options.initialFrame.height },
      };
      created = {
        ...created,
        frameMeta: {
          [frameNode.id]: { backgroundColor: "#1f2937", presetLabel: options.initialFrame.label },
        },
        root: { ...created.root, children: [frameNode] },
      };
    }
    enterEditor(created, { id: newProjectId(), source: "blank" }, [], {
      tone: "info",
      message: options?.initialFrame
        ? `已新建「${name}」（无限画布 + ${options.initialFrame.width} × ${options.initialFrame.height} 初始画板）。`
        : `已新建「${name}」（无限自由画布，100% 缩放）。可直接拖入图片，或点底部「# 画板」放入预设分辨率 Frame。`,
    });
  }

  async function saveNow() {
    // 手动保存一定留一版历史
    if (!project || !current) return;
    const result = persist(project, current, warnings, "force");
    manualSaveRef.current = { id: current.id, result };
    await result;
    if (manualSaveRef.current?.result === result) manualSaveRef.current = null;
  }

  async function saveAsCopy() {
    await saveProjectAsCopyGuard({
      project,
      current,
      warnings,
      persistFn: persist,
      setNotice,
      navigateToCopy: (copyId) => navigate({ page: "editor", id: copyId }),
      getStorage: loadStorage,
    });
  }

  function toggleAutosave() {
    const next = !autosave;
    savePrefs({ autosave: next });
    setAutosave(next);
  }

  const toWorkbench = (tab: WorkbenchTab = "dashboard") => navigate({ page: "workbench", tab });
  const afterStudioCheck = async (action: () => void) => {
    if (!studioLeave.current || await canLeaveStudio()) action();
  };
  const leaveWorkspace = (action: () => void) =>
    project && current ? requestLeaveEditor(action) : afterStudioCheck(action);

  const openStudio = (tool: StudioTool, framesMode?: "video") => {
    if (tool === studioTool) return;
    void afterStudioCheck(() => {
      closeOriginWorkspace();
      setGuideReplay(0);
      void STUDIO_CHUNKS[tool].preload();
      navigateToStudio(tool, framesMode);
    });
  };
  const backFromStudio = () => {
    const depth = studioEntry().studioDepth;
    if (depth) window.history.go(linkedEditor ? -depth : -1);
    else void afterStudioCheck(() => navigate({ page: "workbench", tab: "dashboard" }, { replace: true }));
  };
  const jump = (tab: WorkbenchTab, request?: WorkbenchRequest) => {
    void leaveWorkspace(() => {
      closeOriginWorkspace();
      setWorkbenchRequest(request);
      toWorkbench(tab);
    });
  };
  const newProject = () => {
    closeOriginWorkspace();
    setNewDialog(true);
  };
  const commands = paletteOpen && globalCommands({
    jump,
    openStudio,
    newProject,
    openSample: () => { closeOriginWorkspace(); void openSampleProject(true); },
    openProject: (id) => {
      if (current?.id === id && project) {
        closeOriginWorkspace();
        if (studioTool) backFromStudio();
        return;
      }
      void leaveWorkspace(() => { closeOriginWorkspace(); navigate({ page: "editor", id }); });
    },
    toggleTheme: () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"),
  }, recentProjects);
  const paletteHandlers: Handlers = { ...(commands && commands.handlers) };
  if (commands && (studioTool === "frames" || studioTool === "vfx")) {
    paletteHandlers["learn.replay"] = () => setGuideReplay((n) => n + 1);
  }
  if (commands && route.page === "editor") {
    paletteHandlers["learn.replay"] = requestEditorTour;
    for (const id of Object.keys(editorHandlers) as (keyof Handlers)[]) {
      paletteHandlers[id] ??= () => { closeOriginWorkspace(); editorHandlers[id]?.(); };
    }
  }
  const palette = commands && <CommandPalette
    handlers={paletteHandlers}
    includeEditor={route.page === "editor" && !!project}
    extraCommands={commands.extraCommands}
    onClose={() => setPaletteOpen(false)}
  />;
  const activeEditorId = routeEditorId ?? current?.id ?? null;
  if (activeEditorId !== editorEntryRef.current.projectId) {
    editorEntryRef.current = { projectId: activeEditorId, startedAt: Date.now() };
  }
  const overlayStartedAt = editorEntryRef.current.startedAt;
  const overlayProgress: EditorLoadProgress =
    editorLoad.projectId === activeEditorId
      ? editorLoad.progress
      : { stage: "正在核对云端与本机版本…", percent: 15 };
  const editorLoadingFallback = (
    <EditorLoadingOverlay
      progress={overlayProgress}
      firstEntry={!editorMountedOnce}
      startedAt={overlayStartedAt}
    />
  );

  function renderStudio(tool: StudioTool, context?: ToolContext) {
    const StudioPage = STUDIO_CHUNKS[tool].Component();
    return (
      <Suspense fallback={<Skeleton variant="list" />}>
        <StudioPage
          onBack={backFromStudio}
          projectCrumb={context && current && project ? { id: current.id, name: project.name } : undefined}
          onNavigate={(path) => {
            const target = parseRoute(path);
            if (target.page === "editor" && target.id === linkedEditor) backFromStudio();
            else void leaveWorkspace(() => navigate(target));
          }}
          context={context}
          initialMode={studioEntry().framesMode}
          guideReplaySignal={guideReplay}
          canLeaveRef={studioLeave}
        />
      </Suspense>
    );
  }

  let page;
  if (routeEditorId || (project && current)) {
    const Editor = project && current ? EditorChunk.Component() : null;
    page = Editor && project && current ? (
      <Suspense fallback={editorLoadingFallback}>
      <EditorReadyMarker onReady={markEditorMounted} />
      <Editor
        key={session}
        suppressSampleTour={directToolEntry}
        project={project}
        setProject={setProject}
        warnings={warnings}
        notice={notice}
        onNotice={setNotice}
        busy={busy}
        onBusy={setBusy}
        saveState={saveState === "saved" && isDirty ? (autosave ? "saving" : "unsaved") : saveState}
        autosave={autosave}
        onImport={() => fileInputRef.current?.click()}
        onImportPackage={() => packageInputRef.current?.click()}
        onDropProjectFile={(file) => void importFile(file)}
        onImportEngine={(kind) => {
          engineHintRef.current = kind;
          if (engineInputRef.current) {
            engineInputRef.current.accept =
              kind === "fairygui"
                ? ".zip,application/zip,.xml,text/xml"
                : kind === "unreal"
                  ? ".zip,application/zip,.t3d,.json,application/json"
                  : kind === "godot"
                    ? ".zip,application/zip,.tscn"
                    : ".zip,application/zip,.prefab";
          }
          engineInputRef.current?.click();
        }}
        onImportFigma={() => setFigmaDialog(true)}
        onOpenStudio={openStudio}
        renderStudio={studioTool ? (context) => renderStudio(studioTool, context) : undefined}
        onLeave={(target) => void requestLeaveEditor(() => navigate(target))}
        onNewProject={() => setNewDialog(true)}
        onSave={() => void saveNow()}
        onSaveAs={() => void saveAsCopy()}
        onToggleAutosave={toggleAutosave}
        projectId={current.id}
        onReloadCloud={reloadFromStorage}
      />
      </Suspense>
    ) : (
      editorLoadingFallback
    );
  } else if (route.page === "game") {
    page = <Suspense fallback={<div className="editor-loading-slot">正在打开游戏画布…</div>}><GameStudio /></Suspense>;
  } else if (route.page === "studio") {
    page = renderStudio(route.tool);
  } else if (route.page === "admin" || route.page === "notfound") {
    page = <NotFound />;
  } else if (route.page === "account") {
    const AccountPage = AccountPageChunk.Component();
    page = (
      <Suspense fallback={<div className="editor-loading-slot" />}>
        <AccountPage kind={route.kind} token={route.token} go={(name, sub) => navigate({ page: "site", name, ...(sub ? { sub } : {}) })} onEnter={() => toWorkbench("dashboard")} />
      </Suspense>
    );
  } else if (route.page === "workbench") {
    const Workbench = WorkbenchChunk.Component();
    page = (
      <Suspense fallback={<Skeleton variant="workbench" count={6} />}>
      <Workbench
        tab={route.tab}
        joinCode={route.join}
        importKey={bundleImportKey}
        onTab={toWorkbench}
        onLanding={() => navigate({ page: "site", name: "home" })}
        busy={busy}
        notice={notice}
        onNew={() => void quickCreateFreeform()}
        onImport={() => fileInputRef.current?.click()}
        onImportPackage={() => packageInputRef.current?.click()}
        onCreateTemplate={(name, skin) => void createFromTemplate(name, skin)}
        onOpenSample={() => void openSampleProject(true)}
        onOpenStudio={openStudio}
        onDropFile={(file) => void importFile(file)}
        onOpenProject={(id) => navigate({ page: "editor", id })}
        onOpenCanvasAi={(command, id) => {
          if (busy) return;
          if (!id) return void openSampleProject(false, command);
          canvasEntry.current = { id, command };
          navigate({ page: "editor", id });
        }}
        onPrefsChange={() => setAutosave(loadPrefs().autosave)}
        onOpenCommands={openPalette}
        workbenchRequest={workbenchRequest}
        onConsumeRequest={consumeWorkbenchRequest}
      />
      </Suspense>
    );
  } else if (route.page === "site") {
    const Site = SiteChunk.Component();
    page = (
      <Suspense fallback={<Skeleton variant="paragraph" />}>
        <Site
          name={route.name}
          sub={route.sub}
          busy={busy}
          notice={notice}
          go={(name, sub) => navigate({ page: "site", name, ...(sub ? { sub } : {}) })}
          onEnter={() => toWorkbench("dashboard")}
          onImport={() => fileInputRef.current?.click()}
          onDropFile={(file) => void importFile(file)}
        />
      </Suspense>
    );
  }

  return (
    <CommandContext.Provider value={{ open: openPalette, setEditorHandlers }}>
      <>
      <input ref={fileInputRef} className="visually-hidden" tabIndex={-1} type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.bmp,image/*,.psd,.zip,application/zip,.prefab,.tscn,.t3d,.xml,.svg" onChange={handleImport} />
      <input
        ref={packageInputRef}
        className="visually-hidden"
        tabIndex={-1}
        type="file"
        accept=".zip,application/zip,.prefab,.tscn,.t3d"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importPackageFile(file);
        }}
      />
      <input
        ref={engineInputRef}
        className="visually-hidden"
        tabIndex={-1}
        type="file"
        accept=".zip,application/zip,.prefab,.tscn,.xml"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importEngineFile(file, engineHintRef.current);
        }}
      />
      {page}
      {busy && route.page !== "editor" && <BusyOverlay label="正在读取…" />}
      {newDialog && (
        <Suspense fallback={null}>
          <NewProjectDialog onClose={() => setNewDialog(false)} onCreate={createBlank} />
        </Suspense>
      )}
      {figmaDialog && (
        <Suspense fallback={null}>
          <FigmaImportDialog onClose={() => setFigmaDialog(false)} onImported={(res) => void handleFigmaImported(res)} />
        </Suspense>
      )}
      {palette}
      </>
    </CommandContext.Provider>
  );
}
