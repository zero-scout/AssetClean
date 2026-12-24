import { flushSync } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type DragEvent, type MouseEvent, type ReactNode, type SetStateAction } from "react";
import { deliveryProject } from "../engines/board";
import { findNode, flattenNodes, safeFileStem, syncProjectScenes, type StudioProject, type UiNode } from "../model";
import { routePath, type Route, type StudioTool } from "../router";
import { downloadProjectPackage } from "../project-package";
import { downloadBlob } from "../tools/download";
import { CANVAS_CONTEXT_ITEMS, NODE_CONTEXT_ITEMS, type Checked, type CommandId, type Handlers, type MenuEntry } from "../shell/commands";
import { useCommandContext } from "../shell/command-context";
import { AboutDialog, ShortcutsDialog } from "../shell/Dialogs";
import { ImportCodeDialog } from "../shell/ImportCodeDialog";
import { LanguageDialog } from "../shell/LanguageDialog";
import { getTargetEngineMeta, useTargetEngine } from "../shell/prefs";
import { EditorTour, type TourFocusZone } from "../onboarding/EditorTour";
import { chooseOnboardingEngine, markChecklistDone, requestEditorTour } from "../onboarding/onboarding";
import "../onboarding/onboarding.css";
import "./workspace.css";
import "../ui/compact-workspace.css";
import { ProfilerDialog } from "../shell/ProfilerDialog";
import { BusyOverlay, EmptyState, LocalBadge, WorkspaceNav, zoomPercent, type Notice } from "../ui/chrome";
import { InlineNotice } from "@ui";
import { t, useLocale } from "../ui/i18n";
import { Icon } from "../ui/Icon";
import { useTheme } from "../ui/theme";
import { useBetaMode } from "../account/plans";
import { useCloud } from "../cloud/sync";
import { ShareDialog } from "../cloud/ShareDialog";
import { PluginDialog, TOOL_CONFIGS, ToolDialog } from "../shell/tools";
import type { ToolContext } from "../shell/toolPanels";
import { HistoryDialog } from "./HistoryDialog";
import { PlansDialog } from "../account/plan-dialog";
import { AI_TOOLS, AigcPanel, AiTab, NotesTab } from "./aigc";
import { useAccount } from "../account/api";
import { bridgeScope, readStoredTokens } from "./ai/bridge-session";
import type { AiContext, TranslatePreview } from "./ai/context";
import { projectScopeId } from "./ai/nodes";
import "../shell/shell.css";
import { ContextMenu } from "./ContextMenu";
import { extractClipboardImageFiles, isExternalAssetDrag, processCanvasDrop, readNavigatorClipboardImages } from "./canvas-drop";
import { useHistory } from "./history";
import { CanvasPanel, ExportPanel, InteractPanel, MultiPanel } from "./panels";
import { EditorCanvas } from "./EditorCanvas";
import { useCanvasViewport } from "./useCanvasViewport";
import { EditorSidebar, shapeFile, useEditorAssets, type AssetTab, type LeftPanel } from "./EditorSidebar";
import { EditorToolbar } from "./EditorToolbar";
import { Inspector } from "./Inspector";
import { moveSubtree, subtreeFrames } from "./tree";
import { boundsOf, computeEffectiveLocked, topLevel, useEditorDocument } from "./useEditorDocument";

export { EditorUnifiedMenu } from "./EditorToolbar";

type RightTab = "design" | "interact" | "export" | "notes" | "ai";
type DialogName = "shortcuts" | "about" | null;
export type SaveState = "saving" | "saved" | "unsaved" | "error";

export type EditorProps = {
  project: StudioProject;
  suppressSampleTour?: boolean;
  setProject: Dispatch<SetStateAction<StudioProject | undefined>>;
  warnings: string[];
  notice: Notice;
  onNotice: (notice: Notice) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  saveState: SaveState;
  autosave: boolean;
  onImport: () => void;
  onImportPackage: () => void;
  onDropProjectFile?: (file: File) => void;
  onImportEngine?: (kind: "unity" | "godot" | "cocos2" | "cocos3" | "unreal" | "fairygui") => void;
  onImportFigma?: () => void;
  onOpenStudio: (tool: StudioTool, framesMode?: "video") => void;
  renderStudio?: (context: ToolContext) => ReactNode;
  onLeave: (route: Extract<Route, { page: "workbench" | "admin" }>) => void;
  onNewProject: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onToggleAutosave: () => void;
  /** 本机项目库里的 id（历史版本按它存） */
  projectId?: string;
  /** 顶栏里保存状态旁边的云端状态 */
  cloudSlot?: ReactNode;
};

export function Editor(props: EditorProps) {
  const { project, setProject, warnings, notice, onNotice, busy, onBusy, saveState, autosave, onImport, onImportPackage, onDropProjectFile, onOpenStudio, renderStudio, onLeave, onNewProject, onSave, onSaveAs, onToggleAutosave, projectId, cloudSlot } = props;
  const cloudInfo = useCloud(projectId);
  const inStudio = !!renderStudio;
  const betaMode = useBetaMode();
  const { open: openGlobalPalette, setEditorHandlers } = useCommandContext();
  const [tool, setTool] = useState<"select" | "hand">("select");
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [pane, setPane] = useState<"canvas" | "left" | "right">("canvas");
  const [leftPanel, setLeftPanel] = useState<LeftPanel>("layers");
  const [assetTab, setAssetTab] = useState<AssetTab>("all");
  const [rightTab, selectRightTab] = useState<RightTab>("design");
  const [rightOpen, setRightOpen] = useState(true);
  const visiblePane = (pane === "left" && !leftPanel) || (pane === "right" && !rightOpen) ? "canvas" : pane;
  const setRightTab = useCallback((tab: RightTab) => {
    setRightOpen(true);
    setPane("right");
    selectRightTab(tab);
  }, []);
  const toggleAi = () => setRightTab(rightOpen && rightTab === "ai" ? "design" : "ai");
  const { user, ready } = useAccount();
  const bridgeKey = bridgeScope(projectId ?? project.root.id, user?.id);
  const [aiMounted, setAiMounted] = useState(false);
  useEffect(() => {
    if (rightTab === "ai" || (ready && readStoredTokens(bridgeKey))) setAiMounted(true);
  }, [rightTab, ready, bridgeKey]);
  const [aigc, setAigc] = useState<CommandId | null>(null);
  const [reskinStyle, setReskinStyle] = useState<string>();
  // AI 翻译的预览语言：画布上的文本节点显示这种语言的译文（只影响显示）
  const [preview, setPreview] = useState<TranslatePreview>(null);
  const [toolDialog, setToolDialog] = useState<CommandId | null>(null);
  const [panelDialog, setPanelDialog] = useState<"plugins" | "share" | "plans" | "history" | "profiler" | "importCode" | "language" | null>(null);
  const [unifiedMenuOpen, setUnifiedMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportedCount, setExportedCount] = useState(0);
  const [toolOpenedCount, setToolOpenedCount] = useState(0);
  const [inspectorTouchedCount, setInspectorTouchedCount] = useState(0);
  const [tourFocusZone, setTourFocusZone] = useState<TourFocusZone>(null);
  const [tourActive, setTourActive] = useState(false);
  const [targetEngine] = useTargetEngine();
  const engineMeta = getTargetEngineMeta(targetEngine);
  const engineMetaRef = useRef(engineMeta);
  engineMetaRef.current = engineMeta;
  const [locale] = useLocale();
  const [dialog, setDialog] = useState<DialogName>(null);
  const [rulers, setRulers] = useState(true);
  const [pixelGrid, setPixelGrid] = useState(false);
  const [snapPixel, setSnapPixel] = useState(true);
  const [showDots, setShowDots] = useState(true);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [theme, toggleTheme] = useTheme();
  const history = useHistory(project, setProject);
  const liveProject = useRef<StudioProject | undefined>(project);
  useLayoutEffect(() => {
    liveProject.current = project;
    return () => { liveProject.current = undefined; };
  }, [project]);
  const searchRef = useRef<HTMLInputElement>(null);
  // 关掉翻译面板（或切到别的工具）就恢复原文
  useEffect(() => {
    if (aigc !== "ai.translate") setPreview(null);
    if (aigc !== "ai.reskin") setReskinStyle(undefined);
  }, [aigc]);

  const doc = useEditorDocument({
    project, setProject, onNotice, checkpoint: history.checkpoint,
    onCodeImported: () => setPanelDialog(null),
    onNodeCreated: () => { setRightTab("design"); setPane("canvas"); },
    onInspectorEdit: () => setInspectorTouchedCount((n) => n + 1),
  });
  const { selected, selection, selectionRef, setSelectedId, setSelection, multi, topLevelTargets, canvasNodes,
    activeScene, scenes, annotations, unresolvedAnnoTotal, lockedSet, lockedEffectiveIds,
    isFreeform, frameMeta, setCanvasMode, addFrame, updateFrameMeta,
    addAnnotation, toggleAnnotationResolved, deleteAnnotation, selectAnnotationNode, insertImportedCode,
    addScene, updateSelected, updateRoot, cleanUnusedAssets, renameProject,
    copySelected, paste, duplicateSelected, deleteSelected, selectAll, groupSelected, ungroupSelected,
    createComponentFromSelection, detachComponentSelection, toggleLockIds, distributeSelected,
    reorderSelected, toggleVisibleSelected, alignSelected, target, targets } = doc;
  const [framePickerOpen, setFramePickerOpen] = useState(false);
  const [exportFrameId, setExportFrameId] = useState("");
  const selectedIdRef = useRef<string | undefined>(selected?.id);
  selectedIdRef.current = selected?.id;
  const getViewportCenterRef = useRef<() => { x: number; y: number }>(() => ({
    x: Math.round(project.canvas.width / 2),
    y: Math.round(project.canvas.height / 2),
  }));
  const assets = useEditorAssets({
    project, setProject, onNotice, checkpoint: history.checkpoint, setSelectedId, setSelection,
    selectedIdRef,
    getViewportCenter: () => getViewportCenterRef.current(),
    onAnimationPlaced: () => { setRightTab("design"); setPane("canvas"); },
    onAnimationSaved: () => { setLeftPanel("assets"); setAssetTab("animation"); },
  });
  const { assetsById, animations, nodeAnimations, animPlaying, setAnimPlaying, bindNodeAnimation,
    updateAnimationMeta, exportAnimationAtlas, imageCount, addImages, addAnimation, addAudio } = assets;
  const preferInternalPasteRef = useRef(false);
  const addImagesRef = useRef(addImages);
  addImagesRef.current = addImages;
  const pasteRef = useRef(paste);
  pasteRef.current = paste;
  const getContentBounds = useCallback(() => {
    const topVisible = project.root.children.filter((node) => node.visible);
    return topVisible.length > 0 ? boundsOf(topVisible) : undefined;
  }, [project.root.children]);
  const viewport = useCanvasViewport(project.canvas.width, project.canvas.height, {
    isFreeform,
    sceneKey: `${projectId ?? project.root.id}/${activeScene?.id ?? ""}`,
    getContentBounds,
  });
  getViewportCenterRef.current = viewport.getViewportWorldCenter;
  const { zoom, zoomRef, zoomAt, fit } = viewport;
  const topFrames = useMemo(
    () => project.root.children.filter((node) => Boolean(frameMeta[node.id])),
    [project.root.children, frameMeta],
  );
  const exportTarget = () => deliveryProject(project, exportFrameId, selected?.id === project.root.id ? undefined : selected?.id);

  const annotationNodes = useMemo(() => {
    if (rightTab !== "notes") return [];
    return scenes.flatMap((scene) => flattenNodes(scene.root).slice(1));
  }, [rightTab, scenes]);

  const openMenu = useCallback((event: MouseEvent, nodeId?: string) => {
    event.preventDefault();
    event.stopPropagation();
    if (nodeId && !selectionRef.current.includes(nodeId)) setSelectedId(nodeId);
    setMenu({ x: event.clientX, y: event.clientY, items: nodeId ? NODE_CONTEXT_ITEMS : CANVAS_CONTEXT_ITEMS });
  }, [setSelectedId]);

  function togglePanel(panel: Exclude<LeftPanel, null>) {
    setPane("left");
    setLeftPanel(current => current === panel && !window.matchMedia("(max-width: 899px)").matches ? null : panel);
  }

  function openToolDialog(id: CommandId) {
    markChecklistDone("toolTried");
    setToolOpenedCount((n) => n + 1);
    if (id === "tool.skillVfx") onOpenStudio("vfx");
    else if (id === "tool.video2frames") onOpenStudio("frames");
    else if (id === "tool.sfxLibrary") onOpenStudio("sfx");
    else if (id === "tool.terrain") onOpenStudio("terrain");
    else setToolDialog(id);
  }

  function openAigcTool(id: CommandId) {
    markChecklistDone("toolTried");
    setToolOpenedCount((n) => n + 1);
    setAigc(id);
  }

  async function exportProject() {
    onBusy(true);
    try {
      await downloadProjectPackage(await exportTarget());
      markChecklistDone("exportedOnce");
      setExportedCount((n) => n + 1);
      onNotice({ tone: "success", message: "已下载项目包：包含 manifest.json、uiir.json 和 assets/。" });
    } catch (error) {
      onNotice({ tone: "error", message: error instanceof Error ? `导出失败：${error.message}` : "导出失败。" });
    } finally {
      onBusy(false);
    }
  }

  async function exportEngine(kind: "unity" | "godot" | "cocos2" | "unreal" | "fairygui") {
    onBusy(true);
    try {
      const target = await exportTarget();
      const engines = await import("../engines");
      if (kind === "unity") {
        await engines.downloadUnityPackage(target);
        onNotice({ tone: "success", message: "已下载 Unity UGUI 包：含 .prefab、Sprite 贴图与九宫格 .meta。" });
      } else if (kind === "godot") {
        await engines.downloadGodotPackage(target);
        onNotice({ tone: "success", message: "已下载 Godot 4 包：含 .tscn 场景（Control / NinePatchRect / Button）与贴图资源。" });
      } else if (kind === "unreal") {
        await engines.downloadUnrealPackage(target);
        onNotice({ tone: "success", message: "已下载 Unreal Engine (UMG) 包：含 umg-spec.json、UMG T3D、归一化九宫格与贴图资源，可在 UE 插件或 MCP 中一键生成 WBP。" });
      } else if (kind === "fairygui") {
        await engines.downloadFairyGuiPackage(target);
        onNotice({ tone: "success", message: "已下载 FairyGUI 包：含 package.xml、组件 XML、九宫格与图片资源。" });
      } else {
        await engines.downloadCocos2Package(target);
        onNotice({ tone: "success", message: "已下载 Cocos Creator 2.x 包：含 2.4 .prefab 与 .png.meta 九宫格信息。" });
      }
      markChecklistDone("exportedOnce");
      setExportedCount((n) => n + 1);
    } catch (error) {
      onNotice({ tone: "error", message: error instanceof Error ? `导出引擎包失败：${error.message}` : "导出引擎包失败。" });
    } finally {
      onBusy(false);
    }
  }

  async function exportPsd() {
    onBusy(true);
    try {
      const { downloadPsd } = await import("../engines");
      await downloadPsd(await exportTarget());
      markChecklistDone("exportedOnce");
      setExportedCount((n) => n + 1);
      onNotice({ tone: "success", message: "已导出分层 Photoshop PSD 文件。" });
    } catch (error) {
      onNotice({ tone: "error", message: error instanceof Error ? `导出 PSD 失败：${error.message}` : "导出 PSD 失败。" });
    } finally {
      onBusy(false);
    }
  }

  async function exportSlice(node: UiNode | undefined, format: "png" | "webp" | "jpg", scale: number) {
    onBusy(true);
    try {
      const { renderNodeSlice } = await import("../workbench/thumbnail");
      const blob = await renderNodeSlice(project, node, { format, scale });
      const stem = safeFileStem(node ? node.name : project.name);
      downloadBlob(blob, `${stem}${scale > 1 ? `@${scale}x` : ""}.${format}`);
      onNotice({ tone: "success", message: `已导出「${node ? node.name : project.name}」${format.toUpperCase()}（${scale}×）。` });
    } catch (error) {
      onNotice({ tone: "error", message: error instanceof Error ? `导出切图失败：${error.message}` : "导出切图失败。" });
    } finally {
      onBusy(false);
    }
  }

  // ---------- 功能表：接上的功能在这里登记，其余按钮先不响应 ----------
  const handlers: Handlers = {
    "file.new": onNewProject,
    "file.newScene": addScene,
    "file.open": () => onLeave({ page: "workbench", tab: "local" }),
    "file.save": onSave,
    "file.saveAs": onSaveAs,
    "file.autosave": onToggleAutosave,
    "file.importPsd": onImport,
    "file.openSkin": () => onOpenStudio("skin"),
    "file.importPackage": onImportPackage,
    "file.importCode": () => setPanelDialog("importCode"),
    "import.cocos3": () => props.onImportEngine?.("cocos3"),
    "import.cocos2": () => props.onImportEngine?.("cocos2"),
    "import.unity": () => props.onImportEngine?.("unity"),
    "import.godot": () => props.onImportEngine?.("godot"),
    "import.unreal": () => props.onImportEngine?.("unreal"),
    "import.fairygui": () => props.onImportEngine?.("fairygui"),
    "import.figma": () => props.onImportFigma?.(),
    "file.exportCocos3": () => void exportProject(),
    "export.cocos2": () => void exportEngine("cocos2"),
    "export.unity": () => void exportEngine("unity"),
    "export.godot": () => void exportEngine("godot"),
    "export.unreal": () => void exportEngine("unreal"),
    "export.fairygui": () => void exportEngine("fairygui"),
    "export.psd": () => void exportPsd(),
    "export.png": () => void exportSlice(target(), "png", 1),
    "file.home": () => onLeave({ page: "workbench", tab: "dashboard" }),
    "edit.undo": history.undo,
    "edit.redo": history.redo,
    "edit.copy": () => {
      copySelected();
      if (targets().length > 0) preferInternalPasteRef.current = true;
    },
    "edit.paste": () => {
      if (preferInternalPasteRef.current) {
        paste();
        return;
      }
      void readNavigatorClipboardImages().then((files) => {
        if (files.length > 0) void addImagesRef.current(files, { sourceLabel: "paste" });
        else paste();
      });
    },
    "edit.duplicate": duplicateSelected,
    "edit.delete": deleteSelected,
    "edit.selectAll": selectAll,
    "object.group": groupSelected,
    "object.ungroup": ungroupSelected,
    "object.component": createComponentFromSelection,
    "object.detach": detachComponentSelection,
    "object.lock": () => toggleLockIds(targets().map((node) => node.id)),
    "object.distributeH": () => distributeSelected("x"),
    "object.distributeV": () => distributeSelected("y"),
    "object.bringFront": () => reorderSelected("front"),
    "object.sendBack": () => reorderSelected("back"),
    "object.toggleVisible": toggleVisibleSelected,
    "object.alignLeft": () => alignSelected("left"),
    "object.alignCenter": () => alignSelected("center"),
    "object.alignRight": () => alignSelected("right"),
    "object.alignTop": () => alignSelected("top"),
    "object.alignMiddle": () => alignSelected("middle"),
    "object.alignBottom": () => alignSelected("bottom"),
    "view.rulers": () => setRulers((value) => !value),
    "view.pixelGrid": () => setPixelGrid((value) => !value),
    "view.snapPixel": () => setSnapPixel((value) => !value),
    "view.dots": () => setShowDots((value) => !value),
    "view.profiler": () => setPanelDialog("profiler"),
    "view.resetPanels": () => {
      setLeftPanel("layers");
      setRightTab("design");
      setRulers(true);
      setShowDots(true);
      setPixelGrid(false);
      setSnapPixel(true);
      setAigc(null);
      fit();
      onNotice({ tone: "success", message: "已还原全部面板与画布视图。" });
    },
    "edit.find": () => {
      setPane("left");
      setLeftPanel("layers");
      requestAnimationFrame(() => searchRef.current?.focus());
    },
    "view.fit": fit,
    "view.actual": () => zoomAt(1),
    "view.zoomIn": () => zoomAt(zoomRef.current * 1.25),
    "view.zoomOut": () => zoomAt(zoomRef.current / 1.25),
    "view.layers": () => togglePanel("layers"),
    "view.assets": () => togglePanel("assets"),
    "view.ai": toggleAi,
    "view.notes": () => setRightTab("notes"),
    "file.share": () => setPanelDialog("share"),
    "file.history": () => setPanelDialog("history"),
    "insert.rect": () => void shapeFile("rect").then((file) => addImages([file], { viewportCenter: viewport.getViewportWorldCenter() })),
    "insert.ellipse": () => void shapeFile("ellipse").then((file) => addImages([file], { viewportCenter: viewport.getViewportWorldCenter() })),
    "plugin.manage": () => setPanelDialog("plugins"),
    ...Object.fromEntries(AI_TOOLS.map((tool) => [tool.id, () => openAigcTool(tool.id)])),
    ...Object.fromEntries((Object.keys(TOOL_CONFIGS) as CommandId[]).map((id) => [id, () => openToolDialog(id)])),
    "view.theme": toggleTheme,
    "view.language": () => setPanelDialog("language"),
    "view.palette": () => { setAigc(null); openGlobalPalette(); },
    "view.shortcuts": () => { setAigc(null); setDialog("shortcuts"); },
    "help.docs": () => window.open(routePath({ page: "site", name: "docs" }), "_blank", "noopener"),
    "help.psdRules": () => window.open(routePath({ page: "site", name: "learn", sub: "naming" }), "_blank", "noopener"),
    "help.mcp": () => window.open(routePath({ page: "site", name: "engines" }), "_blank", "noopener"),
    "help.changelog": () => window.open(routePath({ page: "site", name: "changelog" }), "_blank", "noopener"),
    "help.contact": () => window.open(routePath({ page: "site", name: "contact" }), "_blank", "noopener"),
    "help.about": () => setDialog("about"),
  };
  const checked: Checked = {
    "file.autosave": autosave,
    "object.lock": topLevelTargets.length > 0 && topLevelTargets.every((node) => lockedEffectiveIds.has(node.id)),
    "view.layers": leftPanel === "layers",
    "view.assets": leftPanel === "assets",
    "view.ai": rightOpen && rightTab === "ai",
    "view.notes": rightOpen && rightTab === "notes",
    "view.theme": theme === "dark",
    "view.rulers": rulers,
    "view.pixelGrid": pixelGrid,
    "view.snapPixel": snapPixel,
    "view.dots": showDots,
  };
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  useEffect(() => {
    const registered: Handlers = {};
    for (const id of Object.keys(handlersRef.current) as (keyof Handlers)[]) {
      registered[id] = () => handlersRef.current[id]?.();
    }
    setEditorHandlers(registered);
    return () => setEditorHandlers({});
  }, [setEditorHandlers]);

  // ---------- 快捷键 ----------
  useEffect(() => {
    if (inStudio) return;
    // 表单控件使用原生键盘交互，避免滑杆调值或开关切换误改选中图层。
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT" ||
        target instanceof HTMLInputElement);
    const canvasBlocked = () => document.querySelector('.ui-number-scrubber[data-scrubbing], [aria-modal="true"], [role="menu"]');
    const run = (event: KeyboardEvent, id: keyof Handlers) => {
      event.preventDefault();
      handlersRef.current[id]?.();
    };
    let pasteHandled = false;
    let pasteFallbackTimer: number | undefined;
    const clearPasteTimer = () => {
      if (pasteFallbackTimer !== undefined) {
        window.clearTimeout(pasteFallbackTimer);
        pasteFallbackTimer = undefined;
      }
    };
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || canvasBlocked()) return;
      if (event.target instanceof HTMLInputElement && event.target.closest(".ui-number-scrubber")) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      // 这几个在输入框里也能用
      if (mod && event.altKey && key === "k") return run(event, "object.component");
      if (mod && event.shiftKey && key === "k") return run(event, "file.importCode");
      if (mod && key === "s") return run(event, event.shiftKey ? "file.saveAs" : "file.save");
      if (mod && key === "o") return run(event, "file.open");
      if (mod && event.shiftKey && key === "e") return run(event, engineMetaRef.current.exportCommand);
      if (mod && event.code === "Slash") return run(event, "view.shortcuts");
      if (mod && key === "f") return run(event, "edit.find");
      if (event.altKey && key === "n") return run(event, "file.new");
      // 输入框里打字、或者开着对话框时，画布快捷键（删除、方向键……）都不响应
      if (typing(event.target)) return;
      if (event.code === "Space" && event.target instanceof Element && event.target.closest('button, [role="button"], [role="menuitem"], [role="switch"]')) return;
      if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) setSpaceHeld(true);
        return;
      }
      if (mod && ((key === "z" && event.shiftKey) || key === "y")) return run(event, "edit.redo");
      if (mod && key === "z") return run(event, "edit.undo");
      if (mod && key === "c") return run(event, "edit.copy");
      if (mod && !event.altKey && key === "v") {
        // 不拦截原生 paste 事件，以便读取 QQ / 微信 / 系统剪贴板里的截图；若无原生 paste（如合成按键）再回退内部节点粘贴。
        pasteHandled = false;
        clearPasteTimer();
        pasteFallbackTimer = window.setTimeout(() => {
          pasteFallbackTimer = undefined;
          if (!pasteHandled && !canvasBlocked()) pasteRef.current();
        }, 0);
        return;
      }
      if (mod && key === "d") return run(event, "edit.duplicate");
      if (mod && key === "a") return run(event, "edit.selectAll");
      if (mod && key === "g") return run(event, event.shiftKey ? "object.ungroup" : "object.group");
      if (mod && event.shiftKey && key === "h") return run(event, "object.toggleVisible");
      if (mod && event.shiftKey && key === "l") return run(event, "object.lock");
      if (mod && (event.key === "=" || event.key === "+")) return run(event, "view.zoomIn");
      if (mod && event.key === "-") return run(event, "view.zoomOut");
      if (mod || event.altKey) return;
      if (event.key === "?") return run(event, "view.shortcuts");
      if (event.key === "Delete" || event.key === "Backspace") return run(event, "edit.delete");
      if (event.key === "]") return run(event, "object.bringFront");
      if (event.key === "[") return run(event, "object.sendBack");
      if (event.shiftKey && event.code === "KeyR") return run(event, "view.rulers");
      if (event.shiftKey && event.code === "Digit1") {
        run(event, "view.fit");
      } else if (event.shiftKey && event.code === "Digit0") {
        run(event, "view.actual");
      } else if (key === "v") {
        setTool("select");
      } else if (key === "h") {
        setTool("hand");
      } else if (key === "f") {
        event.preventDefault();
        setFramePickerOpen((v) => !v);
      } else if (key === "r" || key === "o") {
        run(event, key === "r" ? "insert.rect" : "insert.ellipse");
      } else if (key === "i" || key === "j" || key === "k" || key === "q") {
        run(event, ({ i: "ai.image", j: "ai.video", k: "ai.3d", q: "ai.quick" } as const)[key]);
      } else if (event.key === "Escape") {
        setFramePickerOpen(false);
        setAigc((current) => {
          if (current) return null;
          setSelection([]);
          return null;
        });
      } else if (event.key.startsWith("Arrow") && selectionRef.current.length > 0) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        const ids = selectionRef.current;
        setProject((current) => {
          if (!current) return current;
          const eff = computeEffectiveLocked(current.root, new Set(current.lockedIds ?? []));
          const nodes = topLevel(current.root, ids).filter((node) => !eff.has(node.id));
          return nodes.length ? { ...current, root: nodes.reduce((tree, node) => moveSubtree(tree, subtreeFrames(findNode(tree, node.id)!), dx, dy), current.root) } : current;
        });
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    const onPaste = (event: ClipboardEvent) => {
      pasteHandled = true;
      clearPasteTimer();
      if (event.defaultPrevented || typing(event.target) || canvasBlocked()) return;
      const files = extractClipboardImageFiles(event.clipboardData);
      if (files.length > 0 && !preferInternalPasteRef.current) {
        event.preventDefault();
        void addImagesRef.current(files, { sourceLabel: "paste", viewportCenter: getViewportCenterRef.current() });
        return;
      }
      event.preventDefault();
      pasteRef.current();
    };
    const blur = () => {
      setSpaceHeld(false);
      // 切到 QQ / 微信等外部窗口复制截图再切回时，优先响应外部剪贴板图片
      preferInternalPasteRef.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("paste", onPaste);
    window.addEventListener("blur", blur);
    return () => {
      clearPasteTimer();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", blur);
    };
  }, [setProject, inStudio]);

  const aiContext: AiContext = {
    project,
    selection,
    // 一次调用 = 一个撤销步骤
    commit: (update) => {
      history.checkpoint();
      setProject((current) => (current ? update(current) : current));
    },
    commitCanvas: (base, next) => {
      if (liveProject.current !== base) return false;
      history.checkpoint();
      flushSync(() => setProject(current => current === base ? next : current));
      return liveProject.current === next;
    },
    addImages: (files) => void addImages(files),
    addAudio,
    select: setSelection,
    notify: onNotice,
    preview,
    setPreview,
    reskinStyle,
    openReskin: (style) => {
      setReskinStyle(style);
      openAigcTool("ai.reskin");
    },
    openFramesStudio: () => {
      setAigc(null);
      onOpenStudio("frames", "video");
    },
    fitBounds: bounds => {
      setPane("canvas");
      viewport.fitBounds(bounds);
    },
  };

  const btnClaimNode = useMemo(() => canvasNodes.find((node) => node.name === "btn_claim"), [canvasNodes]);
  const toolContext: ToolContext = { localProjectId: projectId, project, selection, updateRoot, addImages: (files) => void addImages(files), addAnimation, addAudio };

  const handleWorkspaceDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (inStudio || event.defaultPrevented || !isExternalAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  const handleWorkspaceDrop = (event: DragEvent<HTMLDivElement>) => {
    if (inStudio || event.defaultPrevented || !isExternalAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    void processCanvasDrop({
      dataTransfer: event.dataTransfer,
      origin: typeof window !== "undefined" ? window.location.origin : undefined,
      addImages,
      addAudio,
      onDropProjectFile,
      onNotice,
    });
  };

  return (
    <>
    <div
      inert={inStudio}
      className={`studio editor-mode ${tourActive ? "has-active-tour" : ""} ${tourFocusZone ? `tour-focus-${tourFocusZone}` : ""}`}
      onDragOver={handleWorkspaceDragOver}
      onDrop={handleWorkspaceDrop}
    >
      <EditorToolbar
        onLeave={onLeave}
        onSave={onSave}
        saveState={saveState}
        warnings={warnings}
        cloudSlot={cloudSlot}
        busy={busy}
        projectName={project.name}
        renameProject={renameProject}
        handlers={handlers}
        checked={checked}
        history={history}
        engineMeta={engineMeta}
        aiOpen={rightOpen && rightTab === "ai"}
        onToggleAi={toggleAi}
        exportMenuOpen={exportMenuOpen}
        setExportMenuOpen={setExportMenuOpen}
        onMenuOpenChange={setUnifiedMenuOpen}
        onShare={() => setPanelDialog("share")}
        onPlans={() => setPanelDialog("plans")}
        onShortcuts={() => setDialog("shortcuts")}
      />

      <div data-pane={visiblePane} className={`workspace ${leftPanel ? "" : "no-left"} ${rightOpen ? "" : "no-right"}`}>
        <EditorSidebar
          doc={doc}
          assets={assets}
          project={project}
          leftPanel={leftPanel}
          setLeftPanel={setLeftPanel}
          assetTab={assetTab}
          setAssetTab={setAssetTab}
          engineMeta={engineMeta}
          searchRef={searchRef}
          openMenu={openMenu}
          openToolDialog={openToolDialog}
          setToolDialog={setToolDialog}
          handlers={handlers}
        />

        <EditorCanvas
          doc={doc}
          assets={assets}
          project={project}
          setProject={setProject}
          onNotice={onNotice}
          checkpoint={history.checkpoint}
          viewport={viewport}
          preview={preview}
          rulers={rulers}
          showDots={showDots}
          pixelGrid={pixelGrid}
          snapPixel={snapPixel}
          panMode={tool === "hand" || spaceHeld}
          tool={tool}
          setTool={setTool}
          framePickerOpen={framePickerOpen}
          setFramePickerOpen={setFramePickerOpen}
          aigcOpen={Boolean(aigc)}
          onToggleAigc={() => (aigc ? setAigc(null) : openAigcTool("ai.image"))}
          leftPanelOpen={Boolean(leftPanel)}
          onShowLayers={() => setLeftPanel("layers")}
          onOpenNotes={() => setRightTab("notes")}
          onDropProjectFile={onDropProjectFile}
          openMenu={openMenu}
          handlers={handlers}
        >
          <EditorTour
            suppressSampleTour={props.suppressSampleTour}
            projectName={project.name}
            selectedNodeName={selected?.name}
            hasBtnClaim={Boolean(btnClaimNode)}
            targetEngineLabel={engineMeta.label}
            exportedCount={exportedCount}
            toolOpenedCount={toolOpenedCount}
            inspectorTouchedCount={inspectorTouchedCount}
            maskPaused={Boolean(inStudio || unifiedMenuOpen || exportMenuOpen || menu || aigc || toolDialog || panelDialog || dialog || busy)}
            cardHidden={Boolean(inStudio || toolDialog || panelDialog || dialog || aigc)}
            onSelectBtnClaim={btnClaimNode ? () => { setLeftPanel("layers"); setSelectedId(btnClaimNode.id); } : undefined}
            onFocusZoneChange={setTourFocusZone}
            onActiveChange={setTourActive}
          />
          {aigc && <AigcPanel toolId={aigc} onTool={setAigc} onClose={() => setAigc(null)} onOpenAi={() => onLeave({ page: "workbench", tab: "ai" })} ctx={aiContext} />}
          {busy && <BusyOverlay label="正在处理…" />}
        </EditorCanvas>

        <aside hidden={!rightOpen} className="panel right-panel" data-tour-target="inspector">
          <div className="ed-right-tabs-bar">
            <div className="panel-tabs four" role="tablist">
              {([["design", "属性"], ["interact", "交互"], ["export", "导出"], ["ai", "AI"]] as Array<[RightTab, string]>).map(([id, label]) => (
                <button key={id} role="tab" aria-selected={rightTab === id} className={`${rightTab === id ? "on" : ""} ${id === "ai" ? "tab-ai" : ""}`} onClick={() => setRightTab(id)}>
                  {id === "ai" && <Icon name="sparkle" size={13} />}
                  {t(label, locale)}
                </button>
              ))}
            </div>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === "notes"}
              className={`ed-notes-tab-btn ${rightTab === "notes" ? "on" : ""}`}
              onClick={() => setRightTab("notes")}
              title="图层批注与笔记"
              aria-label="图层批注与笔记"
            >
              <Icon name="note" size={14} />
              {unresolvedAnnoTotal > 0 && <span className="count">{unresolvedAnnoTotal}</span>}
            </button>
          </div>
          {aiMounted && (
            <div style={rightTab === "ai" ? { display: "contents" } : { display: "none" }}>
              <AiTab onSettings={() => onLeave({ page: "workbench", tab: "settings" })} onPlans={() => setPanelDialog("plans")} ctx={aiContext} projectKey={projectId ?? project.root.id} />
            </div>
          )}
          {rightTab === "ai" ? null : rightTab === "notes" ? (
            <NotesTab
              projectKey={projectId ?? projectScopeId(project)}
              annotations={annotations}
              nodes={annotationNodes}
              selectedNode={selected && selected.id !== project.root.id ? selected : undefined}
              onAddAnnotation={addAnnotation}
              onToggleResolved={toggleAnnotationResolved}
              onDeleteAnnotation={deleteAnnotation}
              onSelectNode={selectAnnotationNode}
            />
          ) : multi && rightTab === "design" ? (
            <MultiPanel nodes={topLevelTargets} handlers={handlers} />
          ) : rightTab === "export" ? (
            <ExportPanel
              node={selected && selected.id !== project.root.id ? selected : undefined}
              handlers={handlers}
              targetEngine={targetEngine}
              onTargetEngine={chooseOnboardingEngine}
              frames={topFrames}
              exportFrameId={exportFrameId}
              onSelectExportFrame={setExportFrameId}
              onExportSlice={(format, scale) => void exportSlice(selected && selected.id !== project.root.id ? selected : undefined, format, scale)}
            />
          ) : selected && selected.id !== project.root.id ? (
            rightTab === "design" ? (
              <Inspector
                key={selected.id}
                node={selected}
                assetsById={assetsById}
                targetEngineLabel={engineMeta.label}
                locked={lockedSet.has(selected.id)}
                lockedByAncestor={!lockedSet.has(selected.id) && lockedEffectiveIds.has(selected.id)}
                onToggleLock={() => toggleLockIds([selected.id])}
                onUpdate={updateSelected}
                frameMeta={frameMeta[selected.id]}
                onUpdateFrameMeta={(patch) => updateFrameMeta(selected.id, patch)}
                onBeginEdit={history.beginTransaction}
                onEndEdit={history.endTransaction}
                handlers={handlers}
                animations={animations}
                boundAnimationId={nodeAnimations[selected.id]}
                animPlaying={animPlaying}
                onToggleAnimPlay={() => setAnimPlaying((value) => !value)}
                onBindAnimation={(animId) => bindNodeAnimation(selected.id, animId)}
                onUpdateAnimation={updateAnimationMeta}
                onExportAnimation={(anim) => void exportAnimationAtlas(anim)}
                onOpenFramesStudio={() => openToolDialog("tool.video2frames")}
              />
            ) : (
              <InteractPanel key={selected.id} node={selected} />
            )
          ) : rightTab === "design" ? (
            <CanvasPanel
              project={project}
              setProject={setProject}
              sceneName={activeScene?.name}
              targetEngine={targetEngine}
              onTargetEngine={chooseOnboardingEngine}
              onSetCanvasMode={setCanvasMode}
              onAddFrame={(width, height, label) => {
                const added = addFrame(width, height, label, viewport.getViewportWorldCenter());
                viewport.fitBounds(added.bounds);
              }}
              onBeginEdit={history.beginTransaction}
              onEndEdit={history.endTransaction}
              onResizeCanvas={(width, height) => {
                history.checkpoint();
                setProject((current) => {
                  if (!current) return current;
                  const canvas = { ...current.canvas, width, height };
                  const root = { ...current.root, frame: { ...current.root.frame, x: 0, y: 0, width, height } };
                  const next: StudioProject = { ...current, canvas, root };
                  return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
                });
              }}
              imageCount={imageCount}
              nodeCount={canvasNodes.length}
              handlers={handlers}
            />
          ) : (
            <EmptyState icon="zap" title="先选一个节点" detail="点画布上的元素或左边的图层，再给它加点击事件、动效和音效。" />
          )}
          {rightTab === "design" && (
            <section className="inspector-assistant" aria-label="AI 助手">
              <button type="button" onClick={() => setRightTab("ai")}>
                <Icon name="sparkle" size={16} />AI 助手<Icon name="arrowRight" size={15} />
              </button>
              <div>
                <button type="button" onClick={() => setRightTab("ai")}>打开对话</button>
                <button type="button" onClick={() => openAigcTool("ai.image")}>生成素材</button>
              </div>
            </section>
          )}
        </aside>
      </div>

      <footer className="statusbar ed-statusbar">
        {cloudInfo?.link ? <LocalBadge cloud /> : <LocalBadge />}
        <InlineNotice notice={notice} duration={notice.tone === "error" ? 0 : 5200} />
        <span className="sb-spacer" />
        {multi && (
          <>
            <span className="sb-item sb-accent">已选 {selection.length}</span>
            <span className="sb-sep" aria-hidden="true">·</span>
          </>
        )}
        <span className="sb-item">{t("节点", locale)} {canvasNodes.length}</span>
        <span className="sb-sep" aria-hidden="true">·</span>
        <span className="sb-item">{zoomPercent(zoom)}%</span>
        <span className="sb-sep" aria-hidden="true">·</span>
        <button type="button" className="sb-tour-btn" onClick={() => { setRightOpen(true); setLeftPanel("layers"); requestEditorTour(); }} title="重新播放 4 步交互新手引导">
          <Icon name="sparkle" size={12} />新手引导
        </button>
        <button type="button" className="sb-tour-btn toggle-inspector" aria-expanded={rightOpen} onClick={() => setRightOpen(open => !open)}>
          <Icon name={rightOpen ? "arrowRight" : "arrowLeft"} size={13} />{rightOpen ? "收起右栏" : "展开右栏"}
        </button>
      </footer>

      <WorkspaceNav tabs={[
        ["frame", "画布", visiblePane === "canvas", () => setPane("canvas")],
        ["layers", "图层", visiblePane === "left", () => { setLeftPanel(leftPanel ?? "layers"); setPane("left"); }],
        ["cube", "属性", visiblePane === "right" && rightTab !== "ai" && rightTab !== "export", () => setRightTab("design")],
        ["sparkle", "AI 对话", visiblePane === "right" && rightTab === "ai", () => setRightTab("ai")],
        ["download", "导出", visiblePane === "right" && rightTab === "export", () => setRightTab("export")],
      ]} />
      {dialog === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === "about" && <AboutDialog onClose={() => setDialog(null)} />}
      {toolDialog && <ToolDialog id={toolDialog} onClose={() => setToolDialog(null)} context={toolContext} />}
      {panelDialog === "importCode" && <ImportCodeDialog availableAssets={project.assets} onInsert={insertImportedCode} onClose={() => setPanelDialog(null)} />}
      {panelDialog === "language" && <LanguageDialog onClose={() => setPanelDialog(null)} />}
      {panelDialog === "plugins" && <PluginDialog onClose={() => setPanelDialog(null)} />}
      {panelDialog === "profiler" && (
        <ProfilerDialog
          project={project}
          onSelectNode={(id) => setSelectedId(id)}
          onCleanUnused={cleanUnusedAssets}
          onClose={() => setPanelDialog(null)}
        />
      )}
      {panelDialog === "share" && <ShareDialog projectId={projectId} projectName={project.name} onClose={() => setPanelDialog(null)} />}
      {!betaMode && panelDialog === "plans" && <PlansDialog onClose={() => setPanelDialog(null)} />}
      {panelDialog === "history" && (
        <HistoryDialog
          key={projectId}
          projectId={projectId}
          onClose={() => setPanelDialog(null)}
          onRestore={(restored, label) => {
            if (liveProject.current !== project) throw new Error("画布已变化，请核对后重新选择要恢复的版本。");
            history.checkpoint();
            assets.retainPreviewUrls();
            setProject(restored);
            setSelection([]);
            setPanelDialog(null);
            onNotice({ tone: "success", message: `已恢复到 ${label} 的版本。按 Ctrl+Z 可以退回。` });
          }}
        />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} handlers={handlers} checked={checked} onClose={() => setMenu(null)} />}
    </div>
    {renderStudio?.(toolContext)}
    </>
  );
}
