import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import {
  assetPath, createId, createNode, findNode, flattenNodes, safeFileStem, updateNode,
  type StudioAnimation, type StudioAsset, type StudioAudio, type StudioComponentDef, type StudioFrameMeta, type StudioProject, type UiNode,
} from "../model";
import type { CommandId, Handlers } from "../shell/commands";
import type { TargetEngineMeta } from "../shell/prefs";
import { atlasPlist, packAtlas } from "../tools/atlas";
import { downloadFiles } from "../tools/download";
import { canvasToBlob, loadPixels } from "../tools/image";
import { buildCocosAnimClipJson, playbackSequence } from "../tools/spritesheet";
import { Icon, type IconName } from "../ui/Icon";
import { computePlacedImageFrame, isLikelyImageFile, normalizeImageFileName } from "./canvas-drop";
import { isInSubtree } from "./tree";
import type { EditorProps } from "./Editor";
import { EMPTY_STRING_SET, kindIcon, type DropZone, type EditorDocument } from "./useEditorDocument";

const ASSET_TABS: Array<{ id: AssetTab; label: string; icon: IconName }> = [
  { id: "all", label: "全部", icon: "assets" },
  { id: "image", label: "图片", icon: "image" },
  { id: "font", label: "字体", icon: "font" },
  { id: "animation", label: "动画", icon: "film" },
  { id: "audio", label: "声音", icon: "play" },
  { id: "model3d", label: "3D 模型", icon: "cube" },
  { id: "component", label: "组件", icon: "cube" },
];

export type AssetTab = "all" | "image" | "font" | "animation" | "audio" | "model3d" | "component";
export type LeftPanel = "layers" | "assets" | null;

type DropHint = { id: string; zone: DropZone };
type LayerDnd = {
  onStart: (id: string) => void;
  onOver: (id: string, zone: DropZone) => void;
  onDrop: (id: string, zone: DropZone) => void;
  onEnd: () => void;
  onMenu: (event: MouseEvent, id: string) => void;
};

type SidebarProps = {
  doc: EditorDocument;
  assets: EditorAssets;
  project: StudioProject;
  leftPanel: LeftPanel;
  setLeftPanel: (panel: LeftPanel) => void;
  assetTab: AssetTab;
  setAssetTab: (tab: AssetTab) => void;
  engineMeta: TargetEngineMeta;
  searchRef: RefObject<HTMLInputElement | null>;
  openMenu: (event: MouseEvent, id: string) => void;
  openToolDialog: (id: CommandId) => void;
  setToolDialog: (id: CommandId) => void;
  handlers: Handlers;
};

export function EditorSidebar({
  doc, assets, project, leftPanel, setLeftPanel, assetTab, setAssetTab,
  engineMeta, searchRef, openMenu, openToolDialog, setToolDialog, handlers,
}: SidebarProps) {
  const { selection, selectionSet, selected, setSelectedId, toggleSelect, projectRef, canvasNodes,
    lockedSet, lockedEffectiveIds, frameMeta, scenes, activeSceneId, activeScene, renameScene, switchScene, deleteScene,
    moveLayer, updateNodeById, toggleLockIds, instantiateComponent, deleteComponentDef } = doc;
  const { animations, components, componentInstances, nodeAnimations, imageCount, animPlaying, addImages,
    addAudio, removeAudio, placeAnimationOnCanvas, removeAnimation, exportAnimationAtlas } = assets;
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [sceneFilter, setSceneFilter] = useState("");
  const [editingSceneId, setEditingSceneId] = useState<string | null>(null);
  const [editingSceneName, setEditingSceneName] = useState("");
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const dragLayer = useRef<string | null>(null);
  const { width: canvasWidth, height: canvasHeight } = project.canvas;
  const selectedBranchSet = useMemo(() => {
    if (selectionSet.size === 0) return EMPTY_STRING_SET;
    const branch = new Set<string>();
    const walk = (node: UiNode): boolean => {
      let hit = selectionSet.has(node.id);
      for (let i = 0; i < node.children.length; i += 1) {
        if (walk(node.children[i]!)) hit = true;
      }
      if (hit) branch.add(node.id);
      return hit;
    };
    walk(project.root);
    return branch;
  }, [project.root, selectionSet]);
  const rootChildrenReversed = useMemo(() => [...project.root.children].reverse(), [project.root.children]);
  const usage = useMemo(() => assetUsage(canvasNodes), [canvasNodes]);

  const toggleCollapsed = useCallback((id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectFromTree = useCallback((id: string, additive: boolean) => {
    if (additive) toggleSelect(id);
    else setSelectedId(id);
  }, [setSelectedId, toggleSelect]);

  const handleLayerVisible = useCallback((id: string, visible: boolean) => {
    updateNodeById(id, { visible });
  }, [updateNodeById]);

  const handleLayerToggleLock = useCallback((id: string) => {
    toggleLockIds([id]);
  }, [toggleLockIds]);

  const layerDnd = useMemo<LayerDnd>(() => ({
    onStart: (id) => {
      dragLayer.current = id;
    },
    onOver: (id, zone) => {
      const dragging = dragLayer.current;
      if (!dragging || dragging === id || isInSubtree(projectRef.current.root, dragging, id)) {
        setDropHint((prev) => (prev ? null : prev));
        return;
      }
      setDropHint((prev) => (prev?.id === id && prev.zone === zone ? prev : { id, zone }));
    },
    onDrop: (id, zone) => {
      if (dragLayer.current) moveLayer(dragLayer.current, id, zone);
      dragLayer.current = null;
      setDropHint(null);
    },
    onEnd: () => {
      dragLayer.current = null;
      setDropHint(null);
    },
    onMenu: openMenu,
  }), [moveLayer, openMenu]);

  const needle = filter.trim().toLowerCase();
  const filtered = needle ? canvasNodes.filter((node) => node.name.toLowerCase().includes(needle)) : undefined;
  const sceneNeedle = sceneFilter.trim().toLowerCase();
  const shownScenes = sceneNeedle ? scenes.filter((scene) => scene.name.toLowerCase().includes(sceneNeedle)) : scenes;
  const audios = project.audios ?? [];
  const assetCounts: Record<AssetTab, number> = {
    all: project.assets.length + animations.length + audios.length + components.length,
    image: imageCount,
    font: project.assets.filter((asset) => asset.kind === "bitmap-font").length,
    animation: animations.length,
    audio: audios.length,
    model3d: 0,
    component: components.length,
  };
  const previewAssets = leftPanel === "layers"
    ? project.assets.filter(asset => asset.previewUrl && usage.has(asset.id)).slice(0, 8)
    : [];
  const shownAssets = assetTab === "audio" || assetTab === "component" || assetTab === "animation"
    ? []
    : project.assets.filter((asset) => assetTab === "all" || (assetTab === "image" && (asset.kind ?? "image") === "image") || (assetTab === "font" && asset.kind === "bitmap-font"));
  const shownAnimations = assetTab === "all" || assetTab === "animation" ? animations : [];
  const shownAudios = assetTab === "all" || assetTab === "audio" ? audios : [];
  const shownComponents = assetTab === "component" || (assetTab === "all" && components.length > 0) ? components : [];

  if (!leftPanel) return null;
  return (
    <aside className="panel left-panel" data-tour-target="layers">
      {scenes.length <= 1 ? (
        <div className="scene-compact-row">
          <Icon name="scene" size={14} />
          {editingSceneId === activeScene?.id && activeScene ? (
            <input
              className="scene-rename"
              autoFocus
              value={editingSceneName}
              onChange={(event) => setEditingSceneName(event.target.value)}
              onBlur={() => {
                renameScene(activeScene.id, editingSceneName);
                setEditingSceneId(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  renameScene(activeScene.id, editingSceneName);
                  setEditingSceneId(null);
                } else if (event.key === "Escape") {
                  setEditingSceneId(null);
                }
              }}
              aria-label="重命名场景"
            />
          ) : (
            <span
              className="scene-compact-name"
              title={`${activeScene?.name ?? "主场景"}（双击重命名）`}
              onDoubleClick={() => {
                if (!activeScene) return;
                setEditingSceneId(activeScene.id);
                setEditingSceneName(activeScene.name);
              }}
            >
              {activeScene?.name ?? "主场景"}
            </span>
          )}
          <span className="scene-compact-dim">{project.canvasMode === "freeform" ? "无限画布" : `${canvasWidth}×${canvasHeight}`}</span>
          <button className="icon-btn tiny" title="添加新场景（多界面工程）" aria-label="添加场景" onClick={() => handlers["file.newScene"]?.()}><Icon name="plus" size={13} /></button>
        </div>
      ) : (
      <div className="scene-section">
        <div className="section-bar">
          <span className="section-label"><Icon name="scene" size={14} />场景</span>
          <span className="count">{scenes.length}</span>
          <button className="icon-btn tiny" title="添加场景" aria-label="添加场景" onClick={() => handlers["file.newScene"]?.()}><Icon name="plus" size={13} /></button>
        </div>
        <div className="panel-search scene-search">
          <Icon name="search" size={13} />
          <input placeholder="搜索场景…" value={sceneFilter} onChange={(event) => setSceneFilter(event.target.value)} aria-label="搜索场景" />
        </div>
        <div className="scene-list" role="listbox" aria-label="场景列表">
          {shownScenes.length > 0 ? (
            shownScenes.map((scene) => {
              const active = scene.id === activeSceneId;
              const editing = editingSceneId === scene.id;
              return editing ? (
                <div key={scene.id} className={`scene-row ${active ? "on" : ""}`}>
                  <Icon name="scene" size={14} />
                  <input
                    className="scene-rename"
                    autoFocus
                    value={editingSceneName}
                    onChange={(event) => setEditingSceneName(event.target.value)}
                    onBlur={() => {
                      renameScene(scene.id, editingSceneName);
                      setEditingSceneId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        renameScene(scene.id, editingSceneName);
                        setEditingSceneId(null);
                      } else if (event.key === "Escape") {
                        setEditingSceneId(null);
                      }
                    }}
                    aria-label="重命名场景"
                  />
                </div>
              ) : (
                <div
                  key={scene.id}
                  role="option"
                  aria-selected={active}
                  tabIndex={0}
                  className={`scene-row ${active ? "on" : ""}`}
                  title={`${scene.name}（双击重命名）`}
                  onClick={() => switchScene(scene.id)}
                  onDoubleClick={() => {
                    setEditingSceneId(scene.id);
                    setEditingSceneName(scene.name);
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      switchScene(scene.id);
                    }
                  }}
                >
                  <Icon name="scene" size={14} />
                  <span className="scene-name">{scene.name}</span>
                  <span className="muted">{scene.canvasMode === "freeform" ? "无限画布" : `${scene.canvas.width}×${scene.canvas.height}`}</span>
                  {scenes.length > 1 && (
                    <button
                      type="button"
                      className="icon-btn tiny scene-del"
                      title="删除场景"
                      aria-label={`删除场景 ${scene.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        deleteScene(scene.id);
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  )}
                </div>
              );
            })
          ) : (
            <div className="tree-empty">没有叫“{sceneFilter}”的场景</div>
          )}
        </div>
      </div>
      )}
      <div className="ed-left-tabs-bar">
        <div className="panel-tabs" role="tablist">
          <button role="tab" aria-selected={leftPanel === "layers"} className={leftPanel === "layers" ? "on" : ""} onClick={() => setLeftPanel("layers")}>
            <Icon name="layers" size={15} />图层<span className="count">{canvasNodes.length}</span>
          </button>
          <button role="tab" aria-selected={leftPanel === "assets"} className={leftPanel === "assets" ? "on" : ""} onClick={() => setLeftPanel("assets")}>
            <Icon name="assets" size={15} />资源<span className="count">{assetCounts.all}</span>
          </button>
        </div>
        <button type="button" className="icon-btn tiny ed-left-collapse" title="收起左侧面板" aria-label="收起左侧面板" onClick={() => setLeftPanel(null)}>
          <Icon name="chevronRight" size={13} className="flip" />
        </button>
      </div>
      {leftPanel === "layers" ? (
        <>
          <div className="panel-search">
            <Icon name="search" size={14} />
            <input ref={searchRef} placeholder="搜索图层" title="搜索图层（Ctrl+F）" value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="搜索图层" />
            {filter && <button className="icon-btn tiny" onClick={() => setFilter("")} aria-label="清空"><Icon name="close" size={12} /></button>}
            <button className="icon-btn tiny" onClick={() => setCollapsed(new Set())} title="展开全部图层" aria-label="展开全部图层"><Icon name="chevronDown" size={13} /></button>
            <button className="icon-btn tiny" onClick={() => setCollapsed(new Set(flattenNodes(project.root).filter((node) => node.children.length > 0).map((node) => node.id)))} title="收起全部图层" aria-label="收起全部图层"><Icon name="chevronRight" size={13} /></button>
          </div>
          <div className="tree" role="tree" aria-label="图层">
            {filtered
              ? filtered.length > 0
                ? filtered.map((node) => (
                  <LayerRow
                    key={node.id}
                    node={node}
                    depth={0}
                    selected={selectionSet.has(node.id)}
                    selectedIds={EMPTY_STRING_SET}
                    collapsed={EMPTY_STRING_SET}
                    lockedSet={lockedSet}
                    lockedEffectiveIds={lockedEffectiveIds}
                    componentInstances={componentInstances}
                    nodeAnimations={nodeAnimations}
                    frameMeta={frameMeta}
                    flat
                    dropZone={dropHint?.id === node.id ? dropHint.zone : undefined}
                    dropHint={null}
                    onSelect={selectFromTree}
                    onToggle={toggleCollapsed}
                    onVisible={handleLayerVisible}
                    onToggleLock={handleLayerToggleLock}
                    dnd={layerDnd}
                  />
                ))
                : <div className="tree-empty">没有叫“{filter}”的图层</div>
              : rootChildrenReversed.length > 0
                ? rootChildrenReversed.map((node) => {
                  const hasChildren = node.children.length > 0;
                  return (
                    <LayerRow
                      key={node.id}
                      node={node}
                      depth={0}
                      selected={selectionSet.has(node.id)}
                      selectedIds={hasChildren && selectedBranchSet.has(node.id) ? selectionSet : EMPTY_STRING_SET}
                      collapsed={hasChildren ? collapsed : EMPTY_STRING_SET}
                      lockedSet={lockedSet}
                      lockedEffectiveIds={lockedEffectiveIds}
                      componentInstances={componentInstances}
                      nodeAnimations={nodeAnimations}
                      frameMeta={frameMeta}
                      dropZone={dropHint?.id === node.id ? dropHint.zone : undefined}
                      dropHint={dropHint && hasChildren ? dropHint : null}
                      onSelect={selectFromTree}
                      onToggle={toggleCollapsed}
                      onVisible={handleLayerVisible}
                      onToggleLock={handleLayerToggleLock}
                      dnd={layerDnd}
                    />
                  );
                })
                : <div className="tree-empty">空白画布：可直接把图片拖进画布（或 Ctrl+V 粘贴），也可用底部工具条添加元素</div>}
          </div>
          {previewAssets.length > 0 && (
            <section className="layer-resources" aria-label="当前画布资源">
              <button type="button" onClick={() => { setAssetTab("all"); setLeftPanel("assets"); }}>
                资源 · {assetCounts.all}<Icon name="arrowRight" size={15} />
              </button>
              <div>
                {previewAssets.map(asset => (
                  <button key={asset.id} type="button" title={asset.fileName} onClick={() => {
                    const first = usage.get(asset.id)?.[0];
                    if (first) setSelectedId(first);
                  }}>
                    <img src={asset.previewUrl} alt={asset.fileName} draggable={false} />
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <>
          {project.root.id.startsWith("voyage_canvas_") && (
            <div className="asset-tabs" aria-label="星港换皮">
              {(["sunny", "glacier"] as const).map(skin => (
                <button type="button" key={skin} disabled={assets.switchingSkin}
                  title="替换星港内置贴图与奖励动画，保留布局和文字，可撤销"
                  onClick={() => void assets.switchSkin(skin)}>
                  {skin === "sunny" ? "晨曦星港" : "冰川星港"}
                </button>
              ))}
            </div>
          )}
          <div className="asset-tabs" role="tablist" aria-label="资源分类">
            {ASSET_TABS.map((item) => (
              <button key={item.id} role="tab" aria-selected={assetTab === item.id} className={assetTab === item.id ? "on" : ""} onClick={() => setAssetTab(item.id)}>
                {item.label}{assetCounts[item.id] > 0 && <span className="count">{assetCounts[item.id]}</span>}
              </button>
            ))}
          </div>
          <div className="asset-grid">
            {shownAssets.length === 0 && shownAnimations.length === 0 && shownAudios.length === 0 && shownComponents.length === 0 && (
              <div className="tree-empty asset-empty">
                <Icon name={ASSET_TABS.find((item) => item.id === assetTab)?.icon ?? "assets"} size={20} />
                <span>{assetTab === "model3d" ? "在图生 3D 面板查看模型，下载后可导入游戏场景。" : `还没有${assetTab === "all" ? "" : ASSET_TABS.find((item) => item.id === assetTab)?.label}资源`}</span>
              </div>
            )}
            {shownAnimations.map((anim) => (
              <div key={anim.id} className="asset-card anim-card">
                <button type="button" className="anim-card-main" title={`点击把「${anim.name}」放到画布中央并播放`} onClick={() => placeAnimationOnCanvas(anim)}>
                  <AnimThumb anim={anim} playing={animPlaying} />
                  <span className="asset-name">{anim.name}</span>
                  <span className="asset-meta">{anim.frames.length} 帧 · {anim.fps} FPS · {anim.width}×{anim.height}</span>
                </button>
                <div className="anim-card-actions">
                  <button type="button" className="icon-btn tiny" onClick={() => placeAnimationOnCanvas(anim)} title="加入画布" aria-label={`把 ${anim.name} 加入画布`}><Icon name="plus" size={12} /></button>
                  <button type="button" className="icon-btn tiny" onClick={() => void exportAnimationAtlas(anim)} title="导出图集 (.png+.plist)" aria-label={`导出 ${anim.name} 图集`}><Icon name="download" size={12} /></button>
                  <button type="button" className="icon-btn tiny" onClick={() => removeAnimation(anim.id)} title="删除序列帧" aria-label={`删除 ${anim.name}`}><Icon name="trash" size={12} /></button>
                </div>
                <span className="asset-badge anim">序列帧</span>
              </div>
            ))}
            {shownAssets.map((asset) => {
              const users = usage.get(asset.id) ?? [];
              const active = selected ? users.includes(selected.id) : false;
              return (
                <button key={asset.id} className={`asset-card ${active ? "on" : ""}`} title={`${asset.fileName}${users.length ? `，${users.length} 个节点在用（点一下选中）` : ""}`} onClick={() => users[0] && setSelectedId(users[0])}>
                  <span className="asset-thumb checker">
                    {asset.previewUrl ? <img src={asset.previewUrl} alt="" draggable={false} /> : <Icon name={asset.kind === "bitmap-font" ? "font" : "image"} size={22} />}
                  </span>
                  <span className="asset-name">{asset.fileName}</span>
                  <span className="asset-meta">
                    {asset.width && asset.height ? `${asset.width}×${asset.height}` : asset.kind === "bitmap-font" ? "位图字体" : "—"}
                    {users.length > 0 && ` · ${users.length} 处`}
                  </span>
                  {(asset.slice || asset.kind === "bitmap-font") && <span className="asset-badge">{asset.slice ? "九宫格" : "BMFont"}</span>}
                </button>
              );
            })}
            {shownComponents.map((comp) => (
              <div key={comp.id} className="asset-card comp-card">
                <button type="button" className="comp-card-main" title={`点击将「${comp.name}」实例添加到画布中心`} onClick={() => instantiateComponent(comp)}>
                  <span className="asset-thumb comp-thumb">
                    <Icon name="cube" size={22} />
                  </span>
                  <span className="asset-name">{comp.name}</span>
                  <span className="asset-meta">{Math.round(comp.root.frame.width)}×{Math.round(comp.root.frame.height)} · {Math.max(1, flattenNodes(comp.root).length)} 节点</span>
                </button>
                <button
                  type="button"
                  className="icon-btn tiny comp-del"
                  title="删除组件模板"
                  aria-label={`删除组件 ${comp.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    deleteComponentDef(comp.id);
                  }}
                >
                  <Icon name="trash" size={12} />
                </button>
                <span className="asset-badge comp">组件</span>
              </div>
            ))}
            {shownAudios.map((audio) => (
              <div key={audio.id} className="ed-audio-card">
                <div className="ed-audio-head">
                  <Icon name="play" size={13} />
                  <strong title={audio.fileName}>{audio.name}</strong>
                  <span className="ed-audio-tag">{audio.kind === "voice" ? "配音" : audio.kind === "music" ? "音乐" : audio.kind === "sfx" ? "音效" : "音频"}</span>
                </div>
                {audio.previewUrl ? <audio className="ed-audio-player" controls preload="metadata" src={audio.previewUrl} /> : <span className="muted">音频数据不可用</span>}
                <div className="ed-audio-foot">
                  <span>{audio.durationSec ? `${audio.durationSec < 10 ? audio.durationSec.toFixed(1) : Math.round(audio.durationSec)}s` : audio.fileName}</span>
                  <span className="ed-audio-actions">
                    {audio.previewUrl && <a className="icon-btn tiny" href={audio.previewUrl} download={audio.fileName} title="下载音频" aria-label="下载音频"><Icon name="download" size={13} /></a>}
                    <button className="icon-btn tiny" onClick={() => removeAudio(audio.id)} title="删除声音" aria-label="删除声音"><Icon name="trash" size={13} /></button>
                  </span>
                </div>
              </div>
            ))}
          </div>
          <div className="add-bar">
            <input ref={imageInputRef} className="visually-hidden" type="file" accept="image/*" multiple onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; void addImages(files); }} />
            <input ref={audioInputRef} className="visually-hidden" type="file" accept="audio/*" multiple onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; for (const file of files) addAudio(file); }} />
            {assetTab === "audio"
              ? (
                <>
                  <button className="btn btn-ghost btn-sm wide" onClick={() => openToolDialog("tool.sfxLibrary")}><Icon name="play" size={14} />预设音效库</button>
                  <button className="icon-btn" title="上传本地声音文件" aria-label="上传本地声音文件" onClick={() => audioInputRef.current?.click()}><Icon name="plus" size={15} /></button>
                </>
              )
              : assetTab === "animation"
                ? (
                  <>
                    <button className="btn btn-ghost btn-sm wide" onClick={() => openToolDialog("tool.skillVfx")}><Icon name="sparkle" size={14} />技能特效工坊</button>
                    <button className="icon-btn" title="打开序列帧工坊" aria-label="打开序列帧工坊" onClick={() => openToolDialog("tool.video2frames")}><Icon name="film" size={15} /></button>
                  </>
                )
                : assetTab === "font"
                  ? <button type="button" className="btn btn-ghost btn-sm wide" onClick={() => setToolDialog("tool.bmfont")}><Icon name="font" size={14} />制作位图字体</button>
                  : assetTab === "component"
                    ? <button type="button" className="btn btn-ghost btn-sm wide" disabled={selection.length === 0} title={selection.length === 0 ? "先在画布选中一个节点再创建组件" : "将当前选中节点创建为可复用组件"} onClick={() => handlers["object.component"]?.()}><Icon name="cube" size={14} />从选中建组件</button>
                    : assetTab === "model3d"
                      ? <button type="button" className="btn btn-ghost btn-sm wide" onClick={() => handlers["ai.3d"]?.()}><Icon name="cube" size={14} />图生 3D 与记录</button>
                      : <button className="btn btn-ghost btn-sm wide" onClick={() => imageInputRef.current?.click()}><Icon name="plus" size={14} />添加图片</button>}
            <button className="icon-btn" title={`导出全部资源到 ${engineMeta.label}`} aria-label={`导出全部资源到 ${engineMeta.label}`} onClick={() => handlers[engineMeta.exportCommand]?.()}><Icon name="download" size={15} /></button>
          </div>
        </>
      )}
    </aside>
  );
}

const LayerRow = memo(function LayerRow({
  node,
  depth,
  selected,
  selectedIds,
  collapsed,
  lockedSet,
  lockedEffectiveIds,
  componentInstances,
  nodeAnimations,
  frameMeta,
  flat,
  dropZone,
  dropHint,
  onSelect,
  onToggle,
  onVisible,
  onToggleLock,
  dnd,
}: {
  node: UiNode;
  depth: number;
  selected: boolean;
  selectedIds: ReadonlySet<string>;
  collapsed: ReadonlySet<string>;
  lockedSet: ReadonlySet<string>;
  lockedEffectiveIds: ReadonlySet<string>;
  componentInstances: Readonly<Record<string, string>>;
  nodeAnimations: Readonly<Record<string, string>>;
  frameMeta?: Readonly<Record<string, StudioFrameMeta>>;
  flat?: boolean;
  dropZone?: DropZone;
  dropHint: DropHint | null;
  onSelect: (id: string, additive: boolean) => void;
  onToggle: (id: string) => void;
  onVisible: (id: string, visible: boolean) => void;
  onToggleLock: (id: string) => void;
  dnd: LayerDnd;
}) {
  const hasChildren = !flat && node.children.length > 0;
  const open = hasChildren && !collapsed.has(node.id);
  const locked = lockedEffectiveIds.has(node.id);
  const selfLocked = lockedSet.has(node.id);
  const isComp = Boolean(componentInstances[node.id]);
  const hasAnim = Boolean(nodeAnimations[node.id]);
  const isFrame = Boolean(frameMeta?.[node.id]);
  return (
    <>
      <div
        role="treeitem"
        aria-selected={selected}
        aria-expanded={hasChildren ? open : undefined}
        tabIndex={0}
        className={`tree-row ${selected ? "on" : ""} ${node.visible ? "" : "is-hidden"} ${locked ? "is-locked" : ""} ${dropZone ? `drop-${dropZone}` : ""}`}
        draggable={!flat && !locked}
        onDragStart={(event) => {
          if (locked) return;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-studio-layer", node.id);
          event.dataTransfer.setData("text/plain", node.id);
          dnd.onStart(node.id);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          const box = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientY - box.top) / box.height;
          dnd.onOver(node.id, node.kind === "container" && ratio > 0.3 && ratio < 0.7 ? "inside" : ratio < 0.5 ? "above" : "below");
        }}
        onDrop={(event) => {
          event.preventDefault();
          if (dropZone) dnd.onDrop(node.id, dropZone);
        }}
        onDragEnd={dnd.onEnd}
        onContextMenu={(event) => dnd.onMenu(event, node.id)}
        style={{ paddingLeft: 6 + Math.min(depth, 5) * 10 }}
        aria-level={depth + 1}
        onClick={(event) => onSelect(node.id, event.shiftKey)}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && event.key === "Enter") onSelect(node.id, event.shiftKey);
        }}
        title={node.name}
      >
        {hasChildren ? (
          <button className="tree-caret" onClick={(event) => { event.stopPropagation(); onToggle(node.id); }} aria-label={open ? "收起" : "展开"}>
            <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
          </button>
        ) : (
          <span className="tree-caret" />
        )}
        <span className={`tree-icon k-${node.kind} ${isFrame ? "k-frame" : ""}`}><Icon name={isFrame ? "frame" : kindIcon(node.kind)} size={14} /></span>
        <span className="tree-name">
          {node.name}
          {isFrame && <span className="tree-frame-dim">{Math.round(node.frame.width)}×{Math.round(node.frame.height)}</span>}
        </span>
        {hasAnim && (
          <span className="tree-anim" title="序列帧动画">
            <Icon name="film" size={11} />
          </span>
        )}
        {isComp && (
          <span className="tree-comp" title="组件实例">
            <Icon name="cube" size={11} />
          </span>
        )}
        <button
          className={`tree-lock ${selfLocked ? "on" : ""}`}
          onClick={(event) => { event.stopPropagation(); onToggleLock(node.id); }}
          disabled={locked && !selfLocked}
          title={locked && !selfLocked ? "随上级锁定，请先解锁上级节点" : locked ? "解锁（Ctrl+Shift+L）" : "锁定（Ctrl+Shift+L）"}
          aria-label={locked && !selfLocked ? "随上级锁定" : locked ? "解锁节点" : "锁定节点"}
        >
          <Icon name="lock" size={13} />
        </button>
        <button
          className="tree-eye"
          onClick={(event) => { event.stopPropagation(); onVisible(node.id, !node.visible); }}
          title={node.visible ? "隐藏" : "显示"}
          aria-label={node.visible ? "隐藏" : "显示"}
        >
          <Icon name={node.visible ? "eye" : "eyeOff"} size={14} />
        </button>
      </div>
      {open && [...node.children].reverse().map((child) => {
        const childHasChildren = child.children.length > 0;
        return (
          <LayerRow
            key={child.id}
            node={child}
            depth={depth + 1}
            selected={selectedIds.has(child.id)}
            selectedIds={childHasChildren ? selectedIds : EMPTY_STRING_SET}
            collapsed={childHasChildren ? collapsed : EMPTY_STRING_SET}
            lockedSet={lockedSet}
            lockedEffectiveIds={lockedEffectiveIds}
            componentInstances={componentInstances}
            nodeAnimations={nodeAnimations}
            frameMeta={frameMeta}
            dropZone={dropHint?.id === child.id ? dropHint.zone : undefined}
            dropHint={dropHint && childHasChildren ? dropHint : null}
            onSelect={onSelect}
            onToggle={onToggle}
            onVisible={onVisible}
            onToggleLock={onToggleLock}
            dnd={dnd}
          />
        );
      })}
    </>
  );
});

function AnimThumb({ anim, playing }: { anim: StudioAnimation; playing: boolean }) {
  const [step, setStep] = useState(0);
  const sequence = useMemo(() => playbackSequence(anim.frames.length, anim.loop), [anim.frames.length, anim.loop]);
  useEffect(() => {
    setStep(0);
  }, [anim.id, anim.frames.length, anim.loop]);
  useEffect(() => {
    if (!playing || sequence.length <= 1) return;
    const timer = window.setInterval(() => {
      setStep((prev) => (prev + 1) % sequence.length);
    }, 1000 / Math.max(1, anim.fps));
    return () => window.clearInterval(timer);
  }, [playing, sequence.length, anim.fps]);
  const frameIndex = sequence.length > 0 ? (sequence[step % sequence.length] ?? 0) : 0;
  const frame = anim.frames[frameIndex] ?? anim.frames[0];
  return (
    <span className="asset-thumb checker anim-thumb">
      {frame?.previewUrl ? <img src={frame.previewUrl} alt="" draggable={false} /> : <Icon name="film" size={22} />}
    </span>
  );
}

function assetUsage(nodes: UiNode[]): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  for (const node of nodes) {
    const ids = [node.assetId, node.textStyle?.fontAssetId, node.buttonStates?.pressedAssetId, node.buttonStates?.hoverAssetId, node.buttonStates?.disabledAssetId];
    for (const id of new Set(ids)) {
      if (!id) continue;
      let list = usage.get(id);
      if (!list) {
        list = [];
        usage.set(id, list);
      }
      list.push(node.id);
    }
  }
  return usage;
}

const EMPTY_RECORD: Readonly<Record<string, string>> = {};
const EMPTY_COMPONENTS: StudioComponentDef[] = [];
const EMPTY_ANIMATIONS: StudioAnimation[] = [];

export type AddImagesOptions = {
  anchor?: { x: number; y: number };
  viewportCenter?: { x: number; y: number };
  sourceLabel?: "drop" | "paste" | "picker";
};

export function useEditorAssets({
  project, setProject, onNotice, checkpoint, setSelectedId, setSelection, selectedIdRef, getViewportCenter, onAnimationPlaced, onAnimationSaved,
}: Pick<EditorProps, "project" | "setProject" | "onNotice"> & {
  checkpoint: () => void;
  setSelectedId: (id: string) => void;
  setSelection?: (ids: string[]) => void;
  selectedIdRef?: RefObject<string | undefined>;
  getViewportCenter?: () => { x: number; y: number };
  onAnimationPlaced: () => void;
  onAnimationSaved: () => void;
}) {
  const { width: canvasWidth, height: canvasHeight } = project.canvas;
  const projectRef = useRef(project);
  projectRef.current = project;
  const [animPlaying, setAnimPlaying] = useState(true);
  const assetsById = useMemo(() => new Map(project.assets.map((asset) => [asset.id, asset])), [project.assets]);
  const imageCount = useMemo(
    () => project.assets.filter((asset) => (asset.kind ?? "image") === "image").length,
    [project.assets],
  );
  const components = project.components ?? EMPTY_COMPONENTS;
  const componentInstances = project.componentInstances ?? EMPTY_RECORD;
  const animations = project.animations ?? EMPTY_ANIMATIONS;
  const nodeAnimations = project.nodeAnimations ?? EMPTY_RECORD;
  const animationsById = useMemo(() => new Map(animations.map((anim) => [anim.id, anim])), [animations]);

  // 延迟吊销被删音频/动画的 blob: URL（见 AUDIT-P2-09）：留在撤销栈内时按 Ctrl+Z 仍可正常播放与渲染，关闭编辑器再统一释放
  const pendingRevokeUrlsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const bucket = pendingRevokeUrlsRef.current;
    return () => {
      for (const url of bucket) URL.revokeObjectURL(url);
      bucket.clear();
    };
  }, []);

  /** 资源面板“添加图片”/画布拖入/粘贴：图片放进资源，同时在画布指定落点（或居中/对应画板内）生成图片节点。 */
  async function addImages(files: File[], options?: AddImagesOptions) {
    const curProject = projectRef.current;
    const isFreeform = curProject.canvasMode === "freeform";
    const meta = curProject.frameMeta;
    let targetFrame: UiNode | undefined;
    if (isFreeform && meta) {
      if (options?.anchor) {
        const ax = options.anchor.x;
        const ay = options.anchor.y;
        targetFrame = [...curProject.root.children]
          .reverse()
          .find((n) => Boolean(meta[n.id]) && n.visible && ax >= n.frame.x && ax <= n.frame.x + n.frame.width && ay >= n.frame.y && ay <= n.frame.y + n.frame.height);
      } else {
        const curSel = selectedIdRef?.current;
        if (curSel) {
          targetFrame = curProject.root.children.find((n) => Boolean(meta[n.id]) && (n.id === curSel || Boolean(findNode(n, curSel))));
        }
      }
    }

    const freeformAnchor = isFreeform && !targetFrame ? (options?.anchor ?? options?.viewportCenter ?? getViewportCenter?.()) : undefined;
    const created: Array<{ asset: StudioAsset; node: UiNode }> = [];
    for (const file of files) {
      if (!isLikelyImageFile(file)) continue;
      const { fileName, mimeType } = normalizeImageFileName(file.name, file.type);
      const assetBlob = file.type === mimeType ? file : new File([file], fileName, { type: mimeType, lastModified: file.lastModified });
      const size = await imageSize(assetBlob).catch(() => undefined);
      if (!size || size.width <= 0 || size.height <= 0) continue;
      const id = createId("asset");
      const asset: StudioAsset = {
        id,
        fileName,
        relativePath: assetPath(fileName, id),
        mimeType,
        width: size.width,
        height: size.height,
        source: "manual",
        blob: assetBlob,
        previewUrl: URL.createObjectURL(assetBlob),
      };
      let frame: { x: number; y: number; width: number; height: number };
      if (targetFrame) {
        const localAnchor = options?.anchor
          ? { x: options.anchor.x - targetFrame.frame.x, y: options.anchor.y - targetFrame.frame.y }
          : undefined;
        const localFrame = computePlacedImageFrame(size.width, size.height, targetFrame.frame.width, targetFrame.frame.height, {
          anchor: localAnchor,
          index: created.length,
        });
        frame = {
          x: targetFrame.frame.x + localFrame.x,
          y: targetFrame.frame.y + localFrame.y,
          width: localFrame.width,
          height: localFrame.height,
        };
      } else if (isFreeform) {
        frame = computePlacedImageFrame(size.width, size.height, canvasWidth, canvasHeight, {
          anchor: freeformAnchor,
          index: created.length,
          freeform: true,
        });
      } else {
        frame = computePlacedImageFrame(size.width, size.height, canvasWidth, canvasHeight, {
          anchor: options?.anchor,
          index: created.length,
        });
      }
      const node: UiNode = {
        ...createNode("image"),
        name: safeFileStem(fileName),
        assetId: id,
        frame,
      };
      created.push({ asset, node });
    }
    if (created.length === 0) {
      onNotice({ tone: "error", message: "没有能用的图片（支持 PNG、JPG、WebP、GIF、SVG）。" });
      return;
    }
    checkpoint();
    const targetFrameId = targetFrame?.id;
    setProject((current) => {
      if (!current) return current;
      const newNodes = created.map((item) => item.node);
      const destFrame = targetFrameId ? findNode(current.root, targetFrameId) : undefined;
      const nextRoot = destFrame
        ? updateNode(current.root, destFrame.id, { children: [...destFrame.children, ...newNodes] })
        : { ...current.root, children: [...current.root.children, ...newNodes] };
      return {
        ...current,
        assets: [...current.assets, ...created.map((item) => item.asset)],
        root: nextRoot,
      };
    });
    if (setSelection) setSelection(created.map((item) => item.node.id));
    else setSelectedId(created.at(-1)!.node.id);
    const sourceLabel = options?.sourceLabel ?? "picker";
    const placeTargetLabel = targetFrame ? `画板「${targetFrame.name}」` : "画布";
    const message = sourceLabel === "drop"
      ? `已拖入 ${created.length} 张图片到${placeTargetLabel}（按 Ctrl+Z 可撤销）。`
      : sourceLabel === "paste"
        ? `已粘贴 ${created.length} 张图片到${placeTargetLabel}（按 Ctrl+Z 可撤销）。`
        : targetFrame
          ? `已添加 ${created.length} 张图片到${placeTargetLabel}。`
          : isFreeform
            ? `已添加 ${created.length} 张图片到画布。`
            : `已添加 ${created.length} 张图片，放在画布中间。`;
    onNotice({ tone: "success", message });
  }

  /** 添加声音到项目资源列表（供试听、下载与项目备份）。 */
  function addAudio(file: File, meta?: { name?: string; kind?: StudioAudio["kind"]; durationSec?: number }) {
    const id = createId("audio");
    const displayName = meta?.name?.trim() || safeFileStem(file.name);
    const audio: StudioAudio = {
      id,
      name: displayName,
      fileName: file.name || `${displayName}.mp3`,
      mimeType: file.type || "audio/mpeg",
      kind: meta?.kind ?? "upload",
      ...(meta?.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
      createdAt: Date.now(),
      blob: file,
      previewUrl: URL.createObjectURL(file),
    };
    checkpoint();
    setProject((current) => (current ? { ...current, audios: [audio, ...(current.audios ?? [])] } : current));
    onNotice({ tone: "success", message: `已添加声音「${displayName}」到项目「资源 › 声音」。` });
  }

  function removeAudio(id: string) {
    const item = project.audios?.find((entry) => entry.id === id);
    if (item?.previewUrl?.startsWith("blob:")) pendingRevokeUrlsRef.current.add(item.previewUrl);
    checkpoint();
    setProject((current) => (current ? { ...current, audios: (current.audios ?? []).filter((entry) => entry.id !== id) } : current));
  }

  function buildPlacedAnimNode(anim: StudioAnimation) {
    const first = anim.frames[0];
    if (!first) return undefined;
    const assetId = createId("asset");
    const fileName = `${safeFileStem(anim.name)}_frame0.png`;
    const asset: StudioAsset = {
      id: assetId,
      fileName,
      relativePath: assetPath(fileName, assetId),
      mimeType: "image/png",
      width: first.width,
      height: first.height,
      source: "manual",
      blob: first.blob,
      previewUrl: URL.createObjectURL(first.blob),
    };
    const scale = Math.min(1, (canvasWidth * 0.6) / Math.max(1, first.width), (canvasHeight * 0.6) / Math.max(1, first.height));
    const width = Math.max(1, Math.round(first.width * scale));
    const height = Math.max(1, Math.round(first.height * scale));
    const node: UiNode = {
      ...createNode("image"),
      name: anim.name,
      assetId,
      frame: {
        x: Math.round((canvasWidth - width) / 2),
        y: Math.round((canvasHeight - height) / 2),
        width,
        height,
      },
    };
    return { asset, node };
  }

  function addAnimation(anim: StudioAnimation, placeOnCanvas = false) {
    const placed = placeOnCanvas ? buildPlacedAnimNode(anim) : undefined;
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const nextAnimations = [anim, ...(current.animations ?? [])];
      if (!placed) return { ...current, animations: nextAnimations };
      return {
        ...current,
        animations: nextAnimations,
        assets: [...current.assets, placed.asset],
        root: { ...current.root, children: [...current.root.children, placed.node] },
        nodeAnimations: { ...(current.nodeAnimations ?? {}), [placed.node.id]: anim.id },
      };
    });
    if (placed) {
      setSelectedId(placed.node.id);
      onAnimationPlaced();
      setAnimPlaying(true);
      onNotice({ tone: "success", message: `已创建序列帧「${anim.name}」并放入画布播放。` });
    } else {
      onAnimationSaved();
      onNotice({ tone: "success", message: `已保存序列帧「${anim.name}」到「资源 › 动画」。` });
    }
  }

  function placeAnimationOnCanvas(anim: StudioAnimation) {
    const placed = buildPlacedAnimNode(anim);
    if (!placed) return;
    checkpoint();
    setProject((current) => (current ? {
      ...current,
      assets: [...current.assets, placed.asset],
      root: { ...current.root, children: [...current.root.children, placed.node] },
      nodeAnimations: { ...(current.nodeAnimations ?? {}), [placed.node.id]: anim.id },
    } : current));
    setSelectedId(placed.node.id);
    onAnimationPlaced();
    setAnimPlaying(true);
    onNotice({ tone: "success", message: `已把动画「${anim.name}」放到画布并开始播放。` });
  }

  function updateAnimationMeta(id: string, update: Partial<Pick<StudioAnimation, "name" | "fps" | "loop">>) {
    checkpoint();
    setProject((current) => (current ? {
      ...current,
      animations: (current.animations ?? []).map((item) => (item.id === id ? { ...item, ...update } : item)),
    } : current));
  }

  function removeAnimation(id: string) {
    const item = animationsById.get(id);
    for (const frame of item?.frames ?? []) {
      if (frame.previewUrl?.startsWith("blob:")) pendingRevokeUrlsRef.current.add(frame.previewUrl);
    }
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const nextBindings = { ...(current.nodeAnimations ?? {}) };
      for (const [nid, aid] of Object.entries(nextBindings)) {
        if (aid === id) delete nextBindings[nid];
      }
      return {
        ...current,
        animations: (current.animations ?? []).filter((entry) => entry.id !== id),
        nodeAnimations: Object.keys(nextBindings).length > 0 ? nextBindings : undefined,
      };
    });
  }

  function bindNodeAnimation(nodeId: string, animId: string | undefined) {
    checkpoint();
    setProject((current) => {
      if (!current) return current;
      const nextBindings = { ...(current.nodeAnimations ?? {}) };
      if (animId) nextBindings[nodeId] = animId;
      else delete nextBindings[nodeId];
      return {
        ...current,
        nodeAnimations: Object.keys(nextBindings).length > 0 ? nextBindings : undefined,
      };
    });
    if (animId) setAnimPlaying(true);
  }

  async function exportAnimationAtlas(anim: StudioAnimation) {
    try {
      const stem = safeFileStem(anim.name) || "sprite_anim";
      const pixelsList = await Promise.all(anim.frames.map((frame) => loadPixels(frame.blob)));
      const inputs = pixelsList.map((pixels, index) => ({
        name: `${stem}_${String(index + 1).padStart(3, "0")}`,
        pixels,
        trim: true,
      }));
      const atlas = packAtlas(inputs, 4096, 2);
      const pngName = `${stem}.png`;
      const files = [
        { name: pngName, data: await canvasToBlob(atlas.canvas) },
        { name: `${stem}.plist`, data: atlasPlist(atlas, pngName) },
        { name: `${stem}.anim.json`, data: buildCocosAnimClipJson(stem, anim.fps, anim.loop, inputs.map((i) => i.name)) },
      ];
      await downloadFiles(files, `${stem}_atlas.zip`);
      onNotice({ tone: "success", message: `已导出「${stem}_atlas.zip」（图集 + .plist + .anim.json）。` });
    } catch (problem) {
      onNotice({ tone: "error", message: problem instanceof Error ? problem.message : "导出序列帧图集失败" });
    }
  }

  const skinRequest = useRef(0);
  useEffect(() => () => { skinRequest.current++; }, []);
  const [switchingSkin, setSwitchingSkin] = useState(false);
  async function switchSkin(skin: "sunny" | "glacier") {
    const request = ++skinRequest.current;
    setSwitchingSkin(true);
    try {
      const { reskinVoyage } = await import("../workbench/templates");
      const next = await reskinVoyage(project, skin);
      if (request !== skinRequest.current || project !== projectRef.current) {
        const { revokeProjectUrls } = await import("../project-lifecycle");
        revokeProjectUrls(next, project);
        if (request !== skinRequest.current) return;
        throw new Error("工程已更改，请重新换皮");
      }
      retainPreviewUrls();
      checkpoint();
      setProject(current => current === project ? next : current);
      onNotice({ tone: "success", message: skin === "sunny" ? "已切换到晨曦星港" : "已切换到冰川星港" });
    } catch (error) {
      if (request === skinRequest.current) onNotice({ tone: "error", message: error instanceof Error ? error.message : "切换皮肤失败" });
    } finally {
      setSwitchingSkin(false);
    }
  }

  function retainPreviewUrls() {
    // 历史版本切换保留旧 URL，撤销后可继续预览；卸载时统一清理。
    for (const asset of project.assets) if (asset.previewUrl?.startsWith("blob:")) pendingRevokeUrlsRef.current.add(asset.previewUrl);
    for (const audio of project.audios ?? []) if (audio.previewUrl?.startsWith("blob:")) pendingRevokeUrlsRef.current.add(audio.previewUrl);
    for (const anim of animations) {
      for (const frame of anim.frames) if (frame.previewUrl?.startsWith("blob:")) pendingRevokeUrlsRef.current.add(frame.previewUrl);
    }
  }

  return {
    switchingSkin, switchSkin, assetsById, imageCount, components, componentInstances, animations, nodeAnimations, animationsById,
    animPlaying, setAnimPlaying, addImages, addAudio, removeAudio, addAnimation, placeAnimationOnCanvas,
    updateAnimationMeta, removeAnimation, bindNodeAnimation, exportAnimationAtlas, retainPreviewUrls,
  };
}

export type EditorAssets = ReturnType<typeof useEditorAssets>;

/** 形状工具：画一张圆角矩形 / 椭圆的 PNG，当图片节点放进画布（导入 Cocos 后是 Sprite）。 */
export async function shapeFile(kind: "rect" | "ellipse"): Promise<File> {
  const width = kind === "rect" ? 240 : 180;
  const height = kind === "rect" ? 140 : 180;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#e08a6c");
  gradient.addColorStop(1, "#c96442");
  ctx.fillStyle = gradient;
  ctx.beginPath();
  if (kind === "rect") ctx.roundRect(2, 2, width - 4, height - 4, 18);
  else ctx.ellipse(width / 2, height / 2, width / 2 - 2, height / 2 - 2, 0, 0, Math.PI * 2);
  ctx.fill();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("生成形状失败"))), "image/png"));
  return new File([blob], kind === "rect" ? "rect.png" : "ellipse.png", { type: "image/png" });
}

function imageSize(file: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("读不了这张图"));
    };
    image.src = url;
  });
}
