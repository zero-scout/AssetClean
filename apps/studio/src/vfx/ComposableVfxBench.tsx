import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { useAccount } from "../account/api";
import type { StudioAnimation, StudioAudio } from "../model";
import { Icon } from "../ui/Icon";
import type { VfxEditAssetTarget, VfxForgeTargetKind } from "./AiNodeForgePopover";
import { createGraphNode, getOutputPort, nextNodePosition, NODE_TYPE_LABELS, readVfxAssets } from "./composable-graph";
import type { CustomPaletteDef } from "./PaletteEditorModal";
import { useVfxWorkspace } from "./useVfxWorkspace";
import type { CustomShapePreset, SketchBlueprintContext, SketchWorkMode } from "./SketchStudioModal";
import type { TenantVfxStore, VfxTenantAssetRecord } from "./tenant-fs";
import { VfxGuideTour, type VfxGuideStep } from "./VfxGuideTour";
import { VfxLibraryHeader, VfxNodePalette, VfxTemplateDrawer, type VfxLayerTabId, type VfxLibraryPane } from "./VfxLibrary";
import { VfxNodeCanvas } from "./VfxNodeCanvas";
import { VfxParamPanel } from "./VfxParamPanel";
import { VfxStageViewport } from "./VfxStageViewport";
import "./vfx-composable.css";

export { buildWhiteBoxProject, computeVfxRenderDocKey } from "./VfxStageViewport";
export {
  RAW_ENGLISH_TEMPLATE_CATEGORIES, VFX_LAYER_TABS, VFX_SHAPE_SUBGROUPS, VFX_TEMPLATE_CATEGORIES,
  classifyShapeSubgroup, getTemplateChineseBadge, groupBuiltinTemplates, groupShapeCatalogItems,
  mapTemplateToChineseCategory, searchLayerCatalog,
  type VfxLayerTabId, type VfxLayerTabMeta, type VfxShapeSubgroupId, type VfxShapeSubgroupMeta,
  type VfxTemplateCategoryId, type VfxTemplateCategoryMeta,
} from "./VfxLibrary";

// 子模态框按需懒加载，显著减小 VFX 工坊首屏分包体积（AUDIT-P2-15）
const SketchStudioModal = lazy(() => import("./SketchStudioModal").then((m) => ({ default: m.SketchStudioModal })));
const PaletteEditorModal = lazy(() => import("./PaletteEditorModal").then((m) => ({ default: m.PaletteEditorModal })));
const AiNodeForgePopover = lazy(() => import("./AiNodeForgePopover").then((m) => ({ default: m.AiNodeForgePopover })));

const EMPTY_ASSETS: VfxTenantAssetRecord[] = [];

export interface ComposableVfxBenchProps {
  localProjectId?: string;
  canLeaveRef?: Ref<() => Promise<boolean>>;
  addAnimation?: (anim: StudioAnimation, placeOnCanvas?: boolean) => void;
  addAudio?: (file: File, meta?: { name?: string; kind?: StudioAudio["kind"]; durationSec?: number }) => void;
  onToast: (tone: "info" | "warn" | "ok", text: string) => void;
  onSubModalOpenChange?: (open: boolean) => void;
  guideOpen?: boolean;
  guideReplaySignal?: number;
  onGuideClose?: () => void;
  /** Optional portal slot inside SkillVfxForge's main topbar for single-row consolidation. */
  toolbarSlot?: HTMLElement | null;
}

export function ComposableVfxBench({
  localProjectId,
  canLeaveRef,
  addAnimation,
  addAudio,
  onToast,
  onSubModalOpenChange,
  guideOpen = false,
  guideReplaySignal,
  onGuideClose,
  toolbarSlot = null,
}: ComposableVfxBenchProps) {
  const { user } = useAccount();
  const [guideStep, setGuideStep] = useState(0);

  useEffect(() => {
    if (guideOpen) setGuideStep(0);
  }, [guideOpen, guideReplaySignal]);

  const {
    storeRef, cloudProjectInfo, scopeMode, bootstrap, activePath, doc, saveState,
    loading, selectedNodeId, setSelectedNodeId, undoStack, redoStack, refreshWorkspace, switchScope,
    pushUndoSnapshot, mutateDoc, handleUndo, handleRedo, handleOpenFile, createFile, handleDelete, save,
  } = useVfxWorkspace(localProjectId, onToast, canLeaveRef);
  const tenantAssets = bootstrap?.assets ?? EMPTY_ASSETS;
  const [leftPane, setLeftPane] = useState<VfxLibraryPane>("library");
  const [activeLayerTab, setActiveLayerTab] = useState<VfxLayerTabId>("shapes");
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);

  const auditionRef = useRef<() => void>(null);
  const [whitebox, setWhitebox] = useState(false);
  const [sfxDrawerOpen, setSfxDrawerOpen] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const worldRef = useRef<HTMLDivElement>(null);

  // Modals & Popovers
  const [paletteModal, setPaletteModal] = useState<{ open: boolean; existing: CustomPaletteDef | null }>({
    open: false,
    existing: null,
  });
  const [sketchModal, setSketchModal] = useState<{
    open: boolean;
    workMode: SketchWorkMode;
    shape: CustomShapePreset | null;
    boundNodeId: string | null;
    linkedAsset: { id: string; name: string; hasBackup?: boolean } | null;
  }>({
    open: false,
    workMode: "ai",
    shape: null,
    boundNodeId: null,
    linkedAsset: null,
  });
  const [aiPopover, setAiPopover] = useState<{
    open: boolean;
    x: number;
    y: number;
    editAsset: VfxEditAssetTarget | null;
  }>({
    open: false,
    x: 260,
    y: 180,
    editAsset: null,
  });

  const hasSubModalOpen = paletteModal.open || sketchModal.open || aiPopover.open || sfxDrawerOpen;
  useEffect(() => {
    onSubModalOpenChange?.(hasSubModalOpen || scopeMenuOpen);
    return () => onSubModalOpenChange?.(false);
  }, [hasSubModalOpen, scopeMenuOpen, onSubModalOpenChange]);

  const notify = onToast;
  const canWrite = bootstrap?.scope.writable === true;
  const readOnlyHint = () => notify("warn", "当前特效库为只读，可在个人云或本机库中编辑。");

  const assets = useMemo(() => readVfxAssets(tenantAssets), [tenantAssets]);

  const openSketch = (shape: CustomShapePreset | null, boundNodeId: string | null = null) => {
    if (!canWrite) return readOnlyHint();
    setSketchModal({ open: true, workMode: "brush", shape, boundNodeId, linkedAsset: null });
  };
  const openForge = (x: number, y: number, asset?: VfxTenantAssetRecord) => {
    if (!canWrite) return readOnlyHint();
    setAiPopover({
      open: true,
      x,
      y,
      editAsset: asset ? { id: asset.id, kind: asset.kind as VfxForgeTargetKind, name: asset.name, hasBackup: asset.hasPrev } : null,
    });
  };

  // 统一登记挂载在 window 上的拖拽/连线/平移指针监听，确保 pointercancel 与组件卸载时必定解绑（AUDIT-P2-14）
  const activePointerCleanupRef = useRef<Set<() => void>>(new Set());
  const attachWindowPointerDrag = useCallback((onMove: (ev: PointerEvent) => void, onEnd: (ev: PointerEvent) => void) => {
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
      activePointerCleanupRef.current.delete(cleanup);
    };
    const handleEnd = (ev: PointerEvent) => {
      cleanup();
      onEnd(ev);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    activePointerCleanupRef.current.add(cleanup);
  }, []);
  useEffect(() => {
    const cleanups = activePointerCleanupRef.current;
    return () => {
      for (const fn of [...cleanups]) fn();
      cleanups.clear();
    };
  }, []);

  const spawnNode = useCallback(
    (type: string, assetId: string, x?: number, y?: number) => {
      if (x === undefined || y === undefined) {
        const nodes = Array.from(worldRef.current?.querySelectorAll<HTMLElement>(".avfx-node") ?? []);
        ({ x, y } = nextNodePosition(nodes.map(el => ({
          x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight,
          source: !!el.querySelector('[data-port-dir="out"]'),
        })), !!getOutputPort(type)));
      }
      const node = createGraphNode(type, assetId, assets, x, y);
      mutateDoc((prev) => ({
        ...prev,
        graph: { ...prev.graph, nodes: [...prev.graph.nodes, node] },
      }));
      setSelectedNodeId(node.id);
      return node;
    },
    [assets, mutateDoc],
  );

  const handleSyncLocalToCloud = async () => {
    if (!user) {
      notify("warn", "请先登录后再同步本机特效到云端");
      return;
    }
    const target: "personal" | "project" = scopeMode === "project" && cloudProjectInfo?.cloudProjectId ? "project" : "personal";
    setBusyLabel("正在同步本机特效库到云端…");
    try {
      if (!await storeRef.current!.flushPendingSaves()) return;
      const res = await storeRef.current!.syncLocalToCloud(target, cloudProjectInfo?.cloudProjectId);
      const skipped = res.skipped ? `，${res.skipped} 个同名条目未覆盖` : "";
      notify(res.skipped ? "warn" : "ok", `已同步 ${res.syncedFiles} 个工程与 ${res.syncedAssets} 个自定义资产到${target === "project" ? "项目团队库" : "个人云端库"}${skipped}`);
      if (scopeMode !== "local") await refreshWorkspace();
    } catch (err) {
      notify("warn", err instanceof Error ? err.message : "同步失败");
    } finally {
      setBusyLabel(null);
    }
  };

  const applyForgeResult = async (res: Awaited<ReturnType<TenantVfxStore["generateAiNodeWithVerify"]>>, spawnPos?: { x: number; y: number }) => {
    await refreshWorkspace();
    if (res.isJson) {
      if (res.asset.kind === "palette") {
        if (!res.edited) spawnNode("palette", res.asset.slug, spawnPos?.x, spawnPos?.y);
        notify("ok", `已生成 7 阶色板「${res.asset.name}」`);
      } else if (res.asset.kind === "projectile_cfg") {
        const node = spawnNode("projectile", String(res.data?.shape || "orb"), spawnPos?.x, spawnPos?.y);
        if (node && res.data) {
          mutateDoc((prev) => ({
            ...prev,
            graph: {
              ...prev.graph,
              nodes: prev.graph.nodes.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, ...res.data } } : n)),
            },
          }));
        }
        notify("ok", `已生成投射物「${res.asset.name}」`);
      } else if (res.asset.kind === "emitter_cfg") {
        const node = spawnNode("emitter", String(res.data?.pattern || "orbit"), spawnPos?.x, spawnPos?.y);
        if (node && res.data) {
          mutateDoc((prev) => ({
            ...prev,
            graph: {
              ...prev.graph,
              nodes: prev.graph.nodes.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, ...res.data } } : n)),
            },
          }));
        }
        notify("ok", `已生成循环状态「${res.asset.name}」`);
      }
      return;
    }

    if (!res.edited) {
      const nodeType = res.asset.kind === "texture" ? "ribbon" : res.asset.kind;
      spawnNode(nodeType, res.asset.slug, spawnPos?.x, spawnPos?.y);
    }
    if (res.edited) {
      const sec = res.locatedSections?.length ? `（${res.locatedSections.slice(0, 3).join(", ")}）` : "";
      notify("ok", `已修改「${res.asset.name}」并通过沙箱 3 帧验证${sec}`);
    } else {
      notify("ok", `已锻造「${res.asset.name}」并通过隔离沙箱 3 帧验证`);
    }
  };

  const selectedNode = doc.graph.nodes.find((n) => n.id === selectedNodeId) ?? null;

  const consolidatedToolbar = (
    <div className="avfx-topbar-inline" inert={loading}>
      <div className="avfx-file-pill" title={activePath}>
        <span className={`avfx-save-dot ${saveState}`} />
        <span>{doc.name || activePath}</span>
      </div>

      <div className="avfx-topbar-group">
        <button
          type="button"
          className="avfx-btn sm avfx-tb-icon"
          disabled={!canWrite || !undoStack.length}
          onClick={handleUndo}
          title="撤销"
          aria-label="撤销"
        >
          <Icon name="undo" size={13} />
        </button>
        <button
          type="button"
          className="avfx-btn sm avfx-tb-icon"
          disabled={!canWrite || !redoStack.length}
          onClick={handleRedo}
          title="重做"
          aria-label="重做"
        >
          <Icon name="redo" size={13} />
        </button>
        <button
          type="button"
          className="avfx-btn sm avfx-tb-icon"
          disabled={!bootstrap?.scope.writable || saveState === "saving"}
          onClick={() => void save()}
          title="立即保存"
          aria-label="保存"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 4h11l3 3v13H5Z" />
            <path d="M8 4v6h7V4" />
            <path d="M8 20v-6h8v6" />
          </svg>
        </button>
        <span className="avfx-tb-sep" aria-hidden="true" />
        <button
          type="button"
          data-vfx-tour="vfx-whitebox"
          className={`avfx-btn sm ${whitebox ? "active" : ""}`}
          onClick={() => setWhitebox((w) => !w)}
          title="白模 0..6 阶灰阶审视"
          aria-label="白模 0..6 阶灰阶审视"
          aria-pressed={whitebox}
        >
          <Icon name="cube" size={12} />
          <span>白模</span>
        </button>
        <button
          type="button"
          className="avfx-btn sm accent"
          disabled={!canWrite}
          onClick={() =>
            setSketchModal({
              open: true,
              workMode: "ai",
              shape: null,
              boundNodeId: null,
              linkedAsset: null,
            })
          }
          title="打开多曲线手绘特效画板"
          aria-label="多曲线画板"
        >
          <Icon name="edit" size={12} />
          <span>画板</span>
        </button>
        <button
          type="button"
          className="avfx-btn sm"
          onClick={() => openForge(340, 170)}
          title="AI 锻造特效节点"
          aria-label="AI 锻造节点"
        >
          <Icon name="sparkle" size={12} />
          <span>AI 锻造</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="avfx-bench">
      {/* Single-row topbar consolidation via portal into SkillVfxForge header (fallback inline bar if standalone) */}
      {toolbarSlot ? createPortal(consolidatedToolbar, toolbarSlot) : <div className="avfx-subbar">{consolidatedToolbar}</div>}

      {/* Main 3-Column Workspace */}
      <div className="avfx-workspace" inert={loading} aria-busy={loading}>
        {/* Left Sidebar */}
        <aside className="avfx-left" data-vfx-tour="vfx-templates">
          <VfxLibraryHeader
            leftPane={leftPane}
            setLeftPane={setLeftPane}
            scopeMode={scopeMode}
            scopeMenuOpen={scopeMenuOpen}
            setScopeMenuOpen={setScopeMenuOpen}
            projectLibrary={!cloudProjectInfo ? "unlinked" : cloudProjectInfo.projectLibraryAvailable === false ? "unavailable" : "available"}
            canWrite={canWrite}
            busy={Boolean(busyLabel)}
            switchScope={switchScope}
            onSync={handleSyncLocalToCloud}
          />
          <VfxTemplateDrawer
            active={leftPane === "files"}
            activePath={activePath}
            files={bootstrap?.files ?? []}
            canWrite={canWrite}
            onCreate={() => createFile()}
            onOpen={handleOpenFile}
            onLoadTemplate={createFile}
            onDelete={(path) => void handleDelete(path)}
          />
          <VfxNodePalette
            active={leftPane === "library"}
            activeLayerTab={activeLayerTab}
            setActiveLayerTab={setActiveLayerTab}
            assets={assets}
            hiddenNodes={bootstrap?.catalog.hidden ?? []}
            spawnNode={spawnNode}
            openPalette={(existing) => canWrite ? setPaletteModal({ open: true, existing }) : readOnlyHint()}
            openSketch={openSketch}
            openForge={openForge}
          />
        </aside>

        <VfxNodeCanvas
          worldRef={worldRef}
          doc={doc}
          mutateDoc={mutateDoc}
          assets={assets}
          selectedNodeId={selectedNodeId}
          setSelectedNodeId={setSelectedNodeId}
          spawnNode={spawnNode}
          pushUndoSnapshot={pushUndoSnapshot}
          attachWindowPointerDrag={attachWindowPointerDrag}
          notify={notify}
          busyLabel={busyLabel}
          guideOpen={guideOpen}
          openForge={openForge}
          openSketch={openSketch}
          revertAsset={(asset) => {
            void storeRef.current?.revertAsset(asset.id).then(() => {
              void refreshWorkspace();
              notify("ok", `已回退「${asset.name}」`);
            });
          }}
        >
          {guideOpen && onGuideClose && (
            <VfxGuideTour
              open={guideOpen}
              modeLabel="组合式特效"
              stepIndex={guideStep}
              onStepChange={setGuideStep}
              onClose={onGuideClose}
              maskPaused={hasSubModalOpen || scopeMenuOpen}
              measureDeps={[leftPane, activeLayerTab, whitebox, selectedNodeId, guideStep]}
              steps={
                [
                  {
                    id: "templates",
                    short: "挑内置模板",
                    title: "先挑 1 套内置模板，零门槛开局",
                    desc: "切到左侧「模板」，15 套中文分类模板点一下即可直接载入并在右侧 128×128 舞台实时预览。",
                    primary: { selector: '[data-vfx-tour="vfx-templates"]', pad: 4, radius: 12 },
                    secondary: { selector: '[data-vfx-tour="vfx-stage"]', pad: 4, radius: 12 },
                    actionLabel: "切换到模板库",
                    onAction: () => {
                      setLeftPane("files");
                      notify("info", "已切到左侧「模板」，按 5 大中文分类点任意模板即可直接加载。");
                    },
                  },
                  {
                    id: "layers-graph",
                    short: "4 层加节点",
                    title: "按 4 层分类加节点与连线",
                    desc: "按「色板 / 修饰 / 元素 → 连入主体」拖线组合；左侧 4 色胶囊直达各层，点节点右侧调参，点连线断开。",
                    primary: { selector: '[data-vfx-tour="vfx-graph"]', pad: 4, radius: 12 },
                    secondary: { selector: '[data-vfx-tour="vfx-layers"], [data-vfx-tour="vfx-templates"]', pad: 4, radius: 12 },
                    actionLabel: leftPane === "library" ? "选中主体调参数" : "切回 4 层节点库",
                    onAction: () => {
                      if (leftPane !== "library") {
                        setLeftPane("library");
                        notify("info", "已切回节点库，可按形态、修饰、元素或色板筛选。");
                        return;
                      }
                      const primary = doc.graph.nodes.find((n) =>
                        ["body", "ribbon", "projectile", "beam", "emitter", "custom_shape"].includes(n.type),
                      ) ?? doc.graph.nodes[0];
                      if (primary) {
                        setSelectedNodeId(primary.id);
                        const label = String(primary.data?.name || NODE_TYPE_LABELS[primary.type] || primary.type);
                        notify("ok", `已选中「${label}」，可在右侧调整节点属性。`);
                      }
                    },
                  },
                  {
                    id: "palette-whitebox",
                    short: "色板与白模",
                    title: "切换色板与检查白模",
                    desc: "点顶部「白模」查看七阶灰度下的轮廓。打开「色板」分类，替换整套像素配色。",
                    primary: { selector: '[data-vfx-tour="vfx-whitebox"]', pad: 6, radius: 10 },
                    secondary: { selector: '[data-vfx-tour="vfx-stage"]', pad: 4, radius: 12 },
                    actionLabel: whitebox ? "切回彩色并看色板" : "切换白模 / 打开色板",
                    onAction: () => {
                      setWhitebox((w) => !w);
                      setLeftPane("library");
                      setActiveLayerTab("palettes");
                    },
                  },
                  {
                    id: "export",
                    short: "试听并导出",
                    title: "试听 DSP 音效并一键导出",
                    desc: "点击右下角波形同步试听立体声 DSP，或换用预设音效库；满意后一键写入当前项目或打包多引擎资源包。",
                    primary: { selector: '[data-vfx-tour="vfx-export"]', pad: 4, radius: 12 },
                    secondary: { selector: '[data-vfx-tour="vfx-stage"]', pad: 4, radius: 12 },
                    actionLabel: "试听同步音效",
                    onAction: () => auditionRef.current?.(),
                  },
                ] satisfies VfxGuideStep[]
              }
            />
          )}
        </VfxNodeCanvas>

        <VfxStageViewport
          key={JSON.stringify([scopeMode, activePath])}
          doc={doc}
          mutateDoc={mutateDoc}
          activePath={activePath}
          assets={assets}
          whitebox={whitebox}
          notify={notify}
          busyLabel={busyLabel}
          setBusyLabel={setBusyLabel}
          sfxDrawerOpen={sfxDrawerOpen}
          setSfxDrawerOpen={setSfxDrawerOpen}
          addAnimation={addAnimation}
          addAudio={addAudio}
          auditionRef={auditionRef}
        >
          <VfxParamPanel
            selectedNode={selectedNode}
            registry={assets.registry}
            mutateDoc={mutateDoc}
            pushUndoSnapshot={pushUndoSnapshot}
            attachWindowPointerDrag={attachWindowPointerDrag}
          />
        </VfxStageViewport>
      </div>

      {/* Palette Editor Modal */}
      {paletteModal.open && (
        <Suspense fallback={null}>
          <PaletteEditorModal
            open={paletteModal.open}
            existingPalette={paletteModal.existing}
            onClose={() => setPaletteModal({ open: false, existing: null })}
            onSave={async (pal) => {
              await storeRef.current?.saveAsset({
                slug: pal.id,
                kind: "palette",
                name: pal.name,
                description: pal.description,
                payload: { name: pal.name, description: pal.description, colors: pal.colors },
              });
              await refreshWorkspace();
              notify("ok", `已保存自定义 7 阶色板「${pal.name}」`);
            }}
          />
        </Suspense>
      )}

      {/* Multi-Curve Sketch Studio Modal */}
      {sketchModal.open && (
        <Suspense fallback={null}>
          <SketchStudioModal
            open={sketchModal.open}
            registry={assets.registry}
            initialWorkMode={sketchModal.workMode}
            initialShape={sketchModal.shape}
            boundNodeId={sketchModal.boundNodeId}
            linkedAsset={sketchModal.linkedAsset}
            onClose={() => setSketchModal((prev) => ({ ...prev, open: false }))}
            onToast={(msg) => notify("info", msg)}
            onSavePreset={async (shape, boundId) => {
              await storeRef.current?.saveAsset({
                slug: shape.id,
                kind: "custom_shape",
                name: shape.name,
                payload: shape,
              });
              await refreshWorkspace();
              if (boundId) {
                mutateDoc((prev) => ({
                  ...prev,
                  graph: {
                    ...prev.graph,
                    nodes: prev.graph.nodes.map((n) =>
                      n.id === boundId
                        ? {
                            ...n,
                            data: {
                              ...n.data,
                              shapeId: shape.id,
                              name: shape.name,
                              fps: shape.fps,
                              frameCount: shape.frameCount,
                              curves: shape.curves,
                            },
                          }
                        : n,
                    ),
                  },
                }));
              } else {
                spawnNode("custom_shape", shape.id);
              }
              notify("ok", `已保存自定义形态「${shape.name}」`);
            }}
            onForgeBody={async (input: {
              prompt: string;
              mode: "fast" | "deep";
              customAudio: boolean;
              editAssetId?: string;
              sketchContext: SketchBlueprintContext;
            }) => {
              const res = await storeRef.current!.generateAiNodeWithVerify({
                targetKind: "body",
                prompt: input.prompt,
                mode: input.mode,
                customAudio: input.customAudio,
                ...(input.editAssetId ? { editAssetId: input.editAssetId } : {}),
                sketchContext: input.sketchContext,
              });
              await applyForgeResult(res);
              return { id: res.asset.slug, name: res.asset.name, hasBackup: res.asset.hasPrev };
            }}
            onRevertBody={async (assetSlug) => {
              const rec = tenantAssets.find((a) => a.slug === assetSlug || a.id === assetSlug);
              if (!rec) return;
              const updated = await storeRef.current!.revertAsset(rec.id);
              await refreshWorkspace();
              notify("ok", `已 0 点回退「${updated.name}」`);
              return { hasBackup: updated.hasPrev };
            }}
          />
        </Suspense>
      )}

      {/* Right-Click AI Node Forge Popover */}
      {aiPopover.open && (
        <Suspense fallback={null}>
          <AiNodeForgePopover
            open={aiPopover.open}
            anchorPos={{ x: aiPopover.x, y: aiPopover.y }}
            editAsset={aiPopover.editAsset}
            onClose={() => setAiPopover((prev) => ({ ...prev, open: false }))}
            onSubmitForge={async (input) => {
              const res = await storeRef.current!.generateAiNodeWithVerify(input);
              await applyForgeResult(res);
              return { locatedSections: res.locatedSections };
            }}
            onRevertAsset={async (assetId) => {
              const updated = await storeRef.current!.revertAsset(assetId);
              await refreshWorkspace();
              notify("ok", `已 0 点回退「${updated.name}」`);
            }}
          />
        </Suspense>
      )}

    </div>
  );
}

export default ComposableVfxBench;
