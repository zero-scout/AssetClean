import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Icon } from "../ui/Icon";
import type { SpawnVfxNode, VfxWorkspaceAssets } from "./composable-graph";
import type { CustomPaletteDef } from "./PaletteEditorModal";
import { BUILTIN_VFX_TEMPLATES, type VfxTemplateEntry } from "./sdk";
import type { CustomShapePreset } from "./SketchStudioModal";
import type { VfxTenantAssetRecord, VfxTenantScopeMode, VfxWorkspaceFileMeta } from "./tenant-fs";

export type VfxTemplateCategoryId =
  | "slash_attack"
  | "projectile_beam"
  | "aoe_burst"
  | "shield_status"
  | "cast_movement";

export interface VfxTemplateCategoryMeta {
  id: VfxTemplateCategoryId;
  label: string;
}

export const VFX_TEMPLATE_CATEGORIES: readonly VfxTemplateCategoryMeta[] = [
  { id: "slash_attack", label: "斩击与攻击" },
  { id: "projectile_beam", label: "弹道与激光" },
  { id: "aoe_burst", label: "范围爆发" },
  { id: "shield_status", label: "护盾与状态" },
  { id: "cast_movement", label: "蓄力与位移" },
] as const;

export const RAW_ENGLISH_TEMPLATE_CATEGORIES = new Set([
  "aoe",
  "attack",
  "cast",
  "impact",
  "movement",
  "projectile",
  "status",
]);

export function mapTemplateToChineseCategory(
  tpl: Pick<VfxTemplateEntry, "category" | "id" | "subtype">,
): VfxTemplateCategoryId {
  const raw = (tpl.category || "").trim().toLowerCase();
  if (raw === "attack") return "slash_attack";
  if (raw === "projectile" || raw === "beam") return "projectile_beam";
  if (raw === "aoe" || raw === "impact") return "aoe_burst";
  if (raw === "status" || raw === "shield") return "shield_status";
  if (raw === "cast" || raw === "movement") return "cast_movement";
  const id = (tpl.id || "").toLowerCase();
  if (id.includes("proj") || id.includes("beam")) return "projectile_beam";
  if (id.includes("aoe") || id.includes("impact")) return "aoe_burst";
  if (id.includes("status") || id.includes("shield")) return "shield_status";
  if (id.includes("cast") || id.includes("move")) return "cast_movement";
  return "slash_attack";
}

export function getTemplateChineseBadge(
  tpl: Pick<VfxTemplateEntry, "category" | "id" | "subtype">,
): string {
  const sub = (tpl.subtype || "").trim();
  if (sub && !RAW_ENGLISH_TEMPLATE_CATEGORIES.has(sub.toLowerCase()) && !/^[a-z0-9_-]+$/i.test(sub)) {
    return sub;
  }
  const catId = mapTemplateToChineseCategory(tpl);
  return VFX_TEMPLATE_CATEGORIES.find((c) => c.id === catId)?.label ?? "特效";
}

export function groupBuiltinTemplates(
  templates: readonly VfxTemplateEntry[],
  query = "",
): Array<{ id: VfxTemplateCategoryId; label: string; items: VfxTemplateEntry[] }> {
  const q = query.trim().toLowerCase();
  const buckets: Record<VfxTemplateCategoryId, VfxTemplateEntry[]> = {
    slash_attack: [],
    projectile_beam: [],
    aoe_burst: [],
    shield_status: [],
    cast_movement: [],
  };
  for (const tpl of templates) {
    const catId = mapTemplateToChineseCategory(tpl);
    const catLabel = VFX_TEMPLATE_CATEGORIES.find((c) => c.id === catId)?.label ?? "";
    const badge = getTemplateChineseBadge(tpl);
    if (q) {
      const hay = `${tpl.name} ${badge} ${catLabel} ${tpl.category || ""} ${tpl.id}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    buckets[catId].push(tpl);
  }
  return VFX_TEMPLATE_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    items: buckets[c.id],
  })).filter((g) => g.items.length > 0);
}

const SCOPE_LABELS: Record<VfxTenantScopeMode, string> = {
  local: "本机库",
  personal: "个人云",
  project: "团队库",
};

export type VfxLibraryPane = "files" | "library";

interface LibraryHeaderProps {
  leftPane: VfxLibraryPane;
  setLeftPane: (pane: VfxLibraryPane) => void;
  scopeMode: VfxTenantScopeMode;
  scopeMenuOpen: boolean;
  setScopeMenuOpen: Dispatch<SetStateAction<boolean>>;
  projectLibrary: "unlinked" | "unavailable" | "available";
  canWrite: boolean;
  busy: boolean;
  switchScope: (mode: VfxTenantScopeMode) => Promise<void>;
  onSync: () => Promise<void>;
}

export function VfxLibraryHeader({
  leftPane, setLeftPane, scopeMode, scopeMenuOpen, setScopeMenuOpen, projectLibrary, canWrite, busy,
  switchScope, onSync,
}: LibraryHeaderProps) {
  const scopeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scopeMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (scopeMenuRef.current && !scopeMenuRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [scopeMenuOpen, setScopeMenuOpen]);

  useEffect(() => {
    if (!scopeMenuOpen) return;
    const closeMenu = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setScopeMenuOpen(false);
    };
    window.addEventListener("keydown", closeMenu, true);
    return () => window.removeEventListener("keydown", closeMenu, true);
  }, [scopeMenuOpen, setScopeMenuOpen]);

  return (
    <div className="avfx-left-head">
      <div className="avfx-sb-switch" role="tablist" aria-label="左侧库切换">
        <button
          type="button"
          role="tab"
          aria-selected={leftPane === "library"}
          className={`avfx-sb-tab ${leftPane === "library" ? "active" : ""}`}
          onClick={() => setLeftPane("library")}
          title="4 层节点库"
        >
          节点库
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={leftPane === "files"}
          className={`avfx-sb-tab ${leftPane === "files" ? "active" : ""}`}
          onClick={() => setLeftPane("files")}
          title={`工程与 ${BUILTIN_VFX_TEMPLATES.length} 套内置模板`}
        >
          模板
        </button>
      </div>

      <div className="avfx-scope-drop" ref={scopeMenuRef}>
        <button
          type="button"
          className={`avfx-scope-pill ${scopeMenuOpen ? "open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={scopeMenuOpen}
          aria-label="切换特效存储库范围"
          onClick={() => setScopeMenuOpen((v) => !v)}
          title="切换本机库 / 个人云 / 项目团队库"
        >
          <span>{SCOPE_LABELS[scopeMode]}</span>
          <Icon name="chevronDown" size={11} />
        </button>
        {scopeMenuOpen && (
          <div className="avfx-scope-menu" role="menu" data-vfx-tour-pause="true">
            {(
              [
                ["local", "本机库", "仅存当前浏览器"],
                ["personal", "个人云", "登录后跨设备同步"],
                ["project", "团队库", projectLibrary === "unlinked" ? "需转为云端项目" : projectLibrary === "unavailable" ? "本项目未开放" : canWrite ? "项目成员共享" : "仅可查看"],
              ] as const
            ).map(([id, label, sub]) => {
              const isDisabled = id === "project" && projectLibrary !== "available";
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={scopeMode === id}
                  className={`avfx-scope-item ${scopeMode === id ? "active" : ""}`}
                  disabled={isDisabled}
                  onClick={() => {
                    setScopeMenuOpen(false);
                    void switchScope(id);
                  }}
                >
                  <span className="avfx-scope-item-main">
                    <strong>{label}</strong>
                    <small>{sub}</small>
                  </span>
                  {scopeMode === id && <Icon name="check" size={12} />}
                </button>
              );
            })}
            <div className="avfx-scope-divider" />
            <button
              type="button"
              role="menuitem"
              className="avfx-scope-item sync"
              disabled={busy || !canWrite}
              onClick={() => {
                setScopeMenuOpen(false);
                void onSync();
              }}
            >
              <Icon name="cloud" size={12} />
              <span>同步本机到云端</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

interface TemplateDrawerProps {
  active: boolean;
  files: VfxWorkspaceFileMeta[];
  canWrite: boolean;
  activePath: string;
  onCreate: () => Promise<void>;
  onOpen: (path: string) => Promise<void>;
  onDelete: (path: string) => void;
  onLoadTemplate: (template: VfxTemplateEntry) => Promise<void>;
}

export function VfxTemplateDrawer({
  active, files, canWrite, activePath, onCreate, onOpen, onDelete, onLoadTemplate,
}: TemplateDrawerProps) {
  const [fileSearch, setFileSearch] = useState("");
  const templateGroups = useMemo(
    () => groupBuiltinTemplates(BUILTIN_VFX_TEMPLATES, fileSearch),
    [fileSearch],
  );

  if (!active) return null;
  return (
    <>
      <div className="avfx-sb-toolbar">
        <input
          type="text"
          className="avfx-input"
          value={fileSearch}
          onChange={(e) => setFileSearch(e.target.value)}
          placeholder="搜索工程或模板分类"
        />
        <button type="button" className="avfx-icon-btn" disabled={!canWrite} onClick={() => void onCreate()} title={canWrite ? "新建空白 .vfx.json" : "只读成员无法新建工程"} aria-label="新建空白特效工程">
          <Icon name="plus" size={13} />
        </button>
      </div>
      <div className="avfx-scroll-pane">
        <div className="avfx-sec-label">
          <span>工作区文件 ({files.filter((f) => !f.isFolder).length})</span>
        </div>
        {files
          .filter((f) => !f.isFolder && (!fileSearch.trim() || f.name.toLowerCase().includes(fileSearch.trim().toLowerCase())))
          .map((f) => (
            <div
              key={f.path}
              className={`avfx-tree-row ${f.path === activePath ? "active" : ""}`}
              onClick={() => void onOpen(f.path)}
            >
              <span className="avfx-tree-name">{f.name}</span>
              <button
                type="button"
                className="avfx-nbtn del"
                disabled={!canWrite}
                title={canWrite ? "删除文件" : "只读成员无法删除工程"}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(f.path);
                }}
              >
                ×
              </button>
            </div>
          ))}

        <div className="avfx-sec-label" style={{ marginTop: 6 }}>
          <span>内置特效模板 ({BUILTIN_VFX_TEMPLATES.length})</span>
        </div>
        {templateGroups.length === 0 ? (
          <div className="avfx-empty-hint">未找到匹配的内置模板</div>
        ) : (
          templateGroups.map((cat) => (
            <div key={cat.id} className="avfx-tpl-group" data-template-category={cat.id}>
              <div className="avfx-subgrp-head">
                <span>{cat.label}</span>
                <span className="avfx-subgrp-count">{cat.items.length}</span>
              </div>
              <div className="avfx-tpl-list">
                {cat.items.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="avfx-tpl-chip"
                    onClick={() => void onLoadTemplate(tpl)}
                  >
                    <span>{tpl.name}</span>
                    <span className="avfx-tag">{getTemplateChineseBadge(tpl)}</span>
                  </button>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}

export type VfxLayerTabId = "shapes" | "traits" | "elements" | "palettes";

export interface VfxLayerTabMeta {
  id: VfxLayerTabId;
  label: string;
  fullLabel: string;
  color: string;
}

export const VFX_LAYER_TABS: readonly VfxLayerTabMeta[] = [
  { id: "shapes", label: "形态", fullLabel: "形态对象", color: "var(--palette-green-2)" },
  { id: "traits", label: "修饰", fullLabel: "动态修饰", color: "var(--palette-blue-2)" },
  { id: "elements", label: "元素", fullLabel: "元素粒子", color: "var(--palette-orange-3)" },
  { id: "palettes", label: "色板", fullLabel: "7阶色板", color: "var(--palette-violet-2)" },
] as const;

export type VfxShapeSubgroupId = "slash_burst" | "projectile_beam" | "shield_loop" | "ribbon_texture";

export interface VfxShapeSubgroupMeta {
  id: VfxShapeSubgroupId;
  label: string;
}

export const VFX_SHAPE_SUBGROUPS: readonly VfxShapeSubgroupMeta[] = [
  { id: "slash_burst", label: "斩击与爆发" },
  { id: "projectile_beam", label: "弹道与激光" },
  { id: "shield_loop", label: "护盾与循环光环" },
  { id: "ribbon_texture", label: "条带笔触纹理" },
] as const;

export function classifyShapeSubgroup(kind: string): VfxShapeSubgroupId {
  if (kind === "projectile" || kind === "beam") return "projectile_beam";
  if (kind === "emitter") return "shield_loop";
  if (kind === "texture") return "ribbon_texture";
  return "slash_burst";
}

export function groupShapeCatalogItems<T extends { kind: string }>(
  items: readonly T[],
): Array<{ id: VfxShapeSubgroupId; label: string; items: T[] }> {
  const buckets: Record<VfxShapeSubgroupId, T[]> = {
    slash_burst: [],
    projectile_beam: [],
    shield_loop: [],
    ribbon_texture: [],
  };
  for (const item of items) {
    buckets[classifyShapeSubgroup(item.kind)].push(item);
  }
  return VFX_SHAPE_SUBGROUPS.map((sg) => ({
    id: sg.id,
    label: sg.label,
    items: buckets[sg.id],
  }));
}

export function searchLayerCatalog<
  T extends { kind: string; assetId: string; name: string; tag: string; desc: string },
>(
  groups: ReadonlyArray<{ id: VfxLayerTabId; label: string; fullLabel: string; color: string; items: readonly T[] }>,
  query: string,
): Array<{ layerId: VfxLayerTabId; layerLabel: string; layerColor: string; item: T }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const results: Array<{ layerId: VfxLayerTabId; layerLabel: string; layerColor: string; item: T }> = [];
  for (const grp of groups) {
    for (const item of grp.items) {
      const hay = `${item.name} ${item.tag} ${item.desc} ${item.assetId} ${grp.label} ${grp.fullLabel}`.toLowerCase();
      if (hay.includes(q)) {
        results.push({
          layerId: grp.id,
          layerLabel: grp.label,
          layerColor: grp.color,
          item,
        });
      }
    }
  }
  return results;
}

type LibCatalogItem = {
  kind: string;
  assetId: string;
  name: string;
  tag: string;
  desc: string;
  swatch?: string[];
  customPalette?: CustomPaletteDef;
  customShape?: CustomShapePreset;
  aiAsset?: VfxTenantAssetRecord;
};

interface VfxNodePaletteProps {
  active: boolean;
  activeLayerTab: VfxLayerTabId;
  setActiveLayerTab: (layer: VfxLayerTabId) => void;
  assets: VfxWorkspaceAssets;
  hiddenNodes: string[];
  spawnNode: SpawnVfxNode;
  openPalette: (existing: CustomPaletteDef | null) => void;
  openSketch: (shape: CustomShapePreset | null) => void;
  openForge: (x: number, y: number, asset: VfxTenantAssetRecord) => void;
}

export function VfxNodePalette({
  active, activeLayerTab, setActiveLayerTab, assets, hiddenNodes, spawnNode,
  openPalette, openSketch, openForge,
}: VfxNodePaletteProps) {
  const { customPalettes, customShapes, registry, tenantAssets } = assets;
  const [libSearch, setLibSearch] = useState("");
  // Catalog items filtered by search & hidden
  const hiddenSet = useMemo(() => new Set(hiddenNodes), [hiddenNodes]);
  const allLayerGroups = useMemo(() => {
    const shapes: LibCatalogItem[] = [
      ...customShapes.map((sh) => ({
        kind: "custom_shape",
        assetId: sh.id,
        name: sh.name,
        tag: "自定义",
        desc: `${sh.curves?.length ?? 0} 条曲线 · ${sh.frameCount ?? 24} 帧`,
        customShape: sh,
      })),
      { kind: "ribbon", assetId: "ribbon", name: "条带斩击", tag: "条带", desc: "沿内置运动曲线扫出动态刀光" },
      ...registry.list("body").map((b) => {
        const rec = tenantAssets.find((a) => a.kind === "body" && a.slug === b.id);
        return {
          kind: "body",
          assetId: b.id,
          name: b.name,
          tag: rec ? "AI" : "主体",
          desc: b.description || "独立爆发主体",
          aiAsset: rec,
        };
      }),
      { kind: "projectile", assetId: "orb", name: "能量法球", tag: "弹道", desc: "抛物线/曲线飞行法球与拖尾" },
      { kind: "projectile", assetId: "arrow", name: "穿刺箭矢", tag: "弹道", desc: "高速直线箭矢与尾羽拖尾" },
      { kind: "projectile", assetId: "bolt", name: "波动能量弹", tag: "弹道", desc: "正弦波动追踪弹道" },
      { kind: "projectile", assetId: "shard", name: "晶刺飞镖", tag: "弹道", desc: "多面体晶刺投射物" },
      { kind: "beam", assetId: "beam", name: "激光射线", tag: "激光", desc: "蓄力瞄准 → 爆发光柱 → 消散" },
      { kind: "emitter", assetId: "shield", name: "球形护盾", tag: "循环", desc: "无缝循环呼吸护盾" },
      { kind: "emitter", assetId: "orbit", name: "环绕光环", tag: "循环", desc: "前后景分层环绕灵球" },
      { kind: "emitter", assetId: "rise", name: "升腾灼烧", tag: "循环", desc: "无缝上升火焰/毒雾微粒" },
      { kind: "emitter", assetId: "frost", name: "寒霜冰晶", tag: "循环", desc: "环绕浮游棱晶" },
      { kind: "emitter", assetId: "heal", name: "治疗星尘", tag: "循环", desc: "底座光圈与上升十字星" },
      ...registry.list("texture").map((t) => {
        const rec = tenantAssets.find((a) => a.kind === "texture" && a.slug === t.id);
        return {
          kind: "texture",
          assetId: t.id,
          name: t.name,
          tag: rec ? "AI" : "笔触",
          desc: t.description || "条带纹理笔触",
          aiAsset: rec,
        };
      }),
    ];
    const traits: LibCatalogItem[] = registry.list("trait").map((t) => {
      const rec = tenantAssets.find((a) => a.kind === "trait" && a.slug === t.id);
      return {
        kind: "trait",
        assetId: t.id,
        name: t.name,
        tag: rec ? "AI" : "修饰",
        desc: t.description || "像素动态修饰",
        aiAsset: rec,
      };
    });
    const elements: LibCatalogItem[] = registry.list("element").map((el) => {
      const rec = tenantAssets.find((a) => a.kind === "element" && a.slug === el.id);
      return {
        kind: "element",
        assetId: el.id,
        name: `${el.name}粒子`,
        tag: rec ? "AI" : "元素",
        desc: el.description || "物理微粒与声学材质",
        aiAsset: rec,
      };
    });
    const palettes: LibCatalogItem[] = registry.list("palette").map((p) => ({
      kind: "palette",
      assetId: p.id,
      name: p.name,
      tag: (p as { custom?: boolean }).custom ? "自定义" : "色板",
      desc: p.description || "7 阶白模自由映射色板",
      swatch: p.colors,
      customPalette: customPalettes.find((cp) => cp.id === p.id),
    }));

    const visibleOnly = (arr: LibCatalogItem[]) =>
      arr.filter((it) => !hiddenSet.has(`${it.kind}:${it.assetId}`));

    const byLayer: Record<VfxLayerTabId, LibCatalogItem[]> = {
      shapes: visibleOnly(shapes),
      traits: visibleOnly(traits),
      elements: visibleOnly(elements),
      palettes: visibleOnly(palettes),
    };

    return VFX_LAYER_TABS.map((meta) => ({
      ...meta,
      items: byLayer[meta.id],
    }));
  }, [customPalettes, customShapes, hiddenSet, registry, tenantAssets]);

  const isLibSearching = libSearch.trim().length > 0;
  const crossLayerSearchResults = useMemo(
    () => (isLibSearching ? searchLayerCatalog(allLayerGroups, libSearch) : []),
    [allLayerGroups, isLibSearching, libSearch],
  );
  const activeLayerGroup = useMemo(
    () => allLayerGroups.find((g) => g.id === activeLayerTab) ?? allLayerGroups[0]!,
    [allLayerGroups, activeLayerTab],
  );
  const shapeSubgroups = useMemo(
    () => groupShapeCatalogItems(allLayerGroups[0]?.items ?? []),
    [allLayerGroups],
  );

  const renderCatalogRow = (
    it: LibCatalogItem,
    layerBadge?: { id: VfxLayerTabId; label: string; color: string },
  ) => {
    const swatch = it.swatch;
    const customPal = it.customPalette;
    const customSh = it.customShape;
    const aiRec = it.aiAsset;
    return (
      <div
        key={`${it.kind}:${it.assetId}`}
        className="avfx-lib-row"
        title={it.desc}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(
            "application/avfx-node",
            JSON.stringify({ kind: it.kind, assetId: it.assetId }),
          );
        }}
        onDoubleClick={(e) => {
          if (!(e.target as Element).closest("button")) spawnNode(it.kind, it.assetId);
        }}
      >
        <span className="avfx-lib-dot" style={{ background: layerBadge?.color ?? activeLayerGroup.color }} />
        <div className="avfx-lib-main">
          <div className="avfx-lib-title">
            <span>{it.name}</span>
            {layerBadge ? (
              <span className={`avfx-layer-match-pill is-${layerBadge.id}`}>
                {layerBadge.label}
              </span>
            ) : (
              <span className={`avfx-tag ${it.tag === "AI" ? "ai" : ""}`}>{it.tag}</span>
            )}
          </div>
          {swatch && (
            <div className="avfx-swatch">
              {swatch.map((hex, i) => (
                <i key={i} style={{ background: hex }} />
              ))}
            </div>
          )}
        </div>
        {customPal && (
          <button
            type="button"
            className="avfx-nbtn"
            title="编辑色板"
            onClick={(e) => {
              e.stopPropagation();
              openPalette(customPal);
            }}
          >
            ✎
          </button>
        )}
        {customSh && (
          <button
            type="button"
            className="avfx-nbtn"
            title="编辑手绘形态"
            onClick={(e) => {
              e.stopPropagation();
              openSketch(customSh);
            }}
          >
            ✎
          </button>
        )}
        {aiRec && (
          <button
            type="button"
            className="avfx-nbtn ai"
            title="AI @section 局部编辑"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              openForge(rect.right + 8, rect.top, aiRec);
            }}
          >
            ✦
          </button>
        )}
        <button
          type="button"
          className="avfx-nbtn"
          title="添加到画布"
          aria-label={`添加 ${it.name}`}
          onClick={(e) => {
            e.stopPropagation();
            spawnNode(it.kind, it.assetId);
          }}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
    );
  };

  if (!active) return null;
  return (
    <div className="avfx-lib-shell" data-vfx-tour="vfx-layers">
      <div className="avfx-sb-toolbar">
        <div className="avfx-search-wrap">
          <input
            type="text"
            className="avfx-input"
            value={libSearch}
            onChange={(e) => setLibSearch(e.target.value)}
            placeholder="搜索节点或色板"
            aria-label="搜索节点库"
          />
          {isLibSearching && (
            <button
              type="button"
              className="avfx-search-clear"
              onClick={() => setLibSearch("")}
              title="清空搜索"
              aria-label="清空搜索"
            >
              ×
            </button>
          )}
        </div>
      </div>

      {/* 4-Layer Colored Top Pill Switcher (0 scrolling to reach all 4 layers) */}
      <div className="avfx-layer-pills" role="tablist" aria-label="4 层节点分类">
        {allLayerGroups.map((grp) => {
          const isActive = !isLibSearching && activeLayerTab === grp.id;
          const matchCount = isLibSearching
            ? crossLayerSearchResults.filter((r) => r.layerId === grp.id).length
            : grp.items.length;
          return (
            <button
              key={grp.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-layer-tab={grp.id}
              className={`avfx-layer-pill is-${grp.id} ${isActive ? "active" : ""}`}
              onClick={() => {
                setActiveLayerTab(grp.id);
                if (isLibSearching) setLibSearch("");
              }}
              title={`${grp.fullLabel} (${grp.items.length})`}
            >
              <span className="avfx-layer-dot" style={{ background: grp.color }} />
              <span className="avfx-layer-name">{grp.label}</span>
              <span className="avfx-layer-count">{matchCount}</span>
            </button>
          );
        })}
      </div>

      <div className="avfx-scroll-pane">
        {isLibSearching ? (
          <>
            <div className="avfx-sec-label">
              <span>跨层搜索结果 ({crossLayerSearchResults.length})</span>
            </div>
            {crossLayerSearchResults.length === 0 ? (
              <div className="avfx-empty-hint">未找到包含「{libSearch.trim()}」的节点</div>
            ) : (
              <div className="avfx-lib-flat">
                {crossLayerSearchResults.map((hit) =>
                  renderCatalogRow(hit.item, {
                    id: hit.layerId,
                    label: hit.layerLabel,
                    color: hit.layerColor,
                  }),
                )}
              </div>
            )}
          </>
        ) : activeLayerGroup.id === "shapes" ? (
          <>
            <button
              type="button"
              className="avfx-btn sm accent avfx-pinned-cta"
              onClick={() => openSketch(null)}
            >
              + 自定义手绘形态
            </button>
            {shapeSubgroups.map((sg) => (
              <div key={sg.id} className="avfx-shape-subgrp" data-shape-subgroup={sg.id}>
                <div className="avfx-subgrp-head">
                  <span>{sg.label}</span>
                  <span className="avfx-subgrp-count">{sg.items.length}</span>
                </div>
                <div className="avfx-lib-flat">
                  {sg.items.map((it) => renderCatalogRow(it))}
                </div>
              </div>
            ))}
          </>
        ) : (
          <>
            {activeLayerGroup.id === "palettes" && (
              <button
                type="button"
                className="avfx-btn sm accent avfx-pinned-cta"
                onClick={() => openPalette(null)}
              >
                + 新建 7 阶色板
              </button>
            )}
            <div className="avfx-lib-flat">
              {activeLayerGroup.items.map((it) => renderCatalogRow(it))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
