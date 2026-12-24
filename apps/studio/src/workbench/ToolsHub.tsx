import { Suspense, lazy, useRef, useState } from "react";
import type { CommandId } from "../shell/commands";
import type { StudioTool } from "../router";
import { TOOL_CONFIGS, ToolDialog } from "../shell/tools";
import { Dialog, Skeleton } from "@ui";
import { Icon, type IconName } from "../ui/Icon";
import type { ProjectSummary } from "./storage";
import { LocalToolMotif, StudioTileMotif, type SemanticTone, type StudioMotifKind } from "./WorkbenchMotifs";

const LocalModelDialog = lazy(() => import("../media/LocalModelDialog"));
const VideoReversePromptCard = lazy(() => import("../shell/VideoReversePromptCard"));

export type HubToolCardItem = {
  id: CommandId;
  title: string;
  subtitle: string;
  icon?: IconName;
  tone?: SemanticTone;
};

export const HERO_WORKSHOPS: Array<{
  id: CommandId;
  tool: StudioTool;
  title: string;
  subtitle: string;
  icon: IconName;
  cta: string;
  tone: SemanticTone;
  motif: StudioMotifKind;
}> = [
  {
    id: "tool.terrain",
    tool: "terrain",
    title: "像素地形工坊",
    subtitle: "画地形、摆景物、试走",
    icon: "terrain",
    cta: "开始绘制",
    tone: "ok",
    motif: "terrain",
  },
  {
    id: "tool.skillVfx",
    tool: "vfx",
    title: "技能特效工坊",
    subtitle: "像素动画与同步音效直出",
    icon: "sparkle",
    cta: "进入工坊",
    tone: "ai",
    motif: "vfx",
  },
  {
    id: "tool.video2frames",
    tool: "frames",
    title: "序列帧工坊",
    subtitle: "视频抠像拆帧与雪碧图切分",
    icon: "film",
    cta: "打开拆帧",
    tone: "accent",
    motif: "frames",
  },
  {
    id: "tool.sfxLibrary",
    tool: "sfx",
    title: "预设音效库",
    subtitle: "32+ 干声调音无损导出",
    icon: "headset",
    cta: "试听音效",
    tone: "warn",
    motif: "sfx",
  },
  {
    id: "file.openSkin",
    tool: "skin",
    title: "换皮工坊",
    subtitle: "选原图，换风格，下载新图",
    icon: "swap",
    cta: "打开工坊",
    tone: "ok",
    motif: "skin",
  },
];

export const IMAGE_PACK_TOOLS: HubToolCardItem[] = [
  { id: "tool.matting", title: "抠图去背", subtitle: "纯色与黑底一键透明", tone: "accent" },
  { id: "tool.bmfont", title: "位图字体", subtitle: "单字图拼合 .fnt", tone: "warn" },
  { id: "tool.atlas", title: "图集打包", subtitle: "合图并导出 .plist", tone: "ok" },
  { id: "tool.nineSlice", title: "九宫格", subtitle: "自动测算 #边距 拉伸", tone: "accent" },
];

export const COMPRESS_PRESET_TOOLS: HubToolCardItem[] = [
  { id: "tool.compress", title: "图像压缩", subtitle: "批量转 WebP 无损瘦身", tone: "ok" },
  { id: "tool.stylePresets", title: "风格预设", subtitle: "保存配色画风一键复用", tone: "ai" },
  { id: "tool.voicePresets", title: "声音预设", subtitle: "沉淀角色声线与配音词", tone: "warn" },
];

const aliases: Record<string, string> = {
  "tool.terrain": "地形 地图 树木 景物 桥 村庄 格子 地图编辑器 tilemap tileset terrain tiled godot unity cocos",
  "tool.skillVfx": "技能 特效 粒子 魔法 动效 vfx effect",
  "tool.video2frames": "精灵图 序列帧 动图 动画 拆帧 绿幕 sprite mp4 gif video frames",
  "tool.sfxLibrary": "音效 声音 wav sfx sound",
  "file.openSkin": "游戏换皮 换图 ai换肤 改风格 重新上色 prefab cocos reskin skin",
  "tool.matting": "去背景 去除背景 图片 去底 透明 抠像 扣图 cutout background",
  "tool.bmfont": "文字 字库 数字 字体 fnt font",
  "tool.atlas": "拼图 合图 打包 贴图 plist atlas sprite",
  "tool.nineSlice": "9宫格 九切 9slice 9-slice slice 拉伸",
  "tool.compress": "批量 图片 压缩 格式 转换 webp png jpg jpeg",
  "tool.stylePresets": "配色 颜色 色板 风格 style",
  "tool.voicePresets": "配音 声线 角色 音色 voice",
};
const categories = [["all", "全部"], ["studio", "工坊"], ["image", "图像处理"], ["preset", "预设"], ["canvas", "画布"]] as const;
type Category = typeof categories[number][0];

export function searchTools(query: string, category: Category) {
  const words = query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  const includes = (text: string) => words.every(word => text.toLowerCase().includes(word));
  const match = (item: HubToolCardItem) => includes([item.title, item.subtitle, aliases[item.id]].join(" "));
  const show = (type: Category) => category === "all" || category === type;
  const shops = show("studio") ? HERO_WORKSHOPS.filter(match) : [];
  const images = show("image") ? IMAGE_PACK_TOOLS.filter(match) : [];
  const presets = COMPRESS_PRESET_TOOLS.filter(item => show(item.id === "tool.compress" ? "image" : "preset") && match(item));
  const canvas = show("canvas") && includes("画布 节点 图层 批量改图层名 重命名 多语言 文本 翻译 国际化 i18n");
  const game = show("studio") && includes("3d 游戏工作台 图生模型 场景 glb game blender 试玩");
  const model = show("image") && includes("3d 转图标 模型 八方向图集 8方向 透明png glb blender 道具 icon 多角度");
  return { shops, images, presets, canvas, game, model, count: shops.length + images.length + presets.length + Number(canvas) + Number(game) + Number(model) };
}

export function ToolsHub({
  recentProjects,
  onOpenProject,
  onOpenSample,
  onOpenStudio,
}: {
  recentProjects: ProjectSummary[];
  onOpenProject: (id: string) => void;
  onOpenSample: () => void;
  onOpenStudio: (tool: StudioTool, framesMode?: "video") => void;
}) {
  const [activeTool, setActiveTool] = useState<CommandId | null>(null);
  const [showByov, setShowByov] = useState(false);
  const [localModel, setLocalModel] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const { shops, images, presets, canvas, game, model, count } = searchTools(query, category);
  const filtering = !!query.trim() || category !== "all";
  function reset() {
    setQuery("");
    setCategory("all");
    searchRef.current?.focus();
  }

  const latestProject = recentProjects[0];

  const renderToolCard = (item: HubToolCardItem) => {
    const cfg = TOOL_CONFIGS[item.id];
    if (!cfg) return null;
    const iconName = item.icon ?? cfg.icon;
    return (
      <button
        key={item.id}
        type="button"
        className="hub-tool-card"
        data-tool-id={item.id}
        data-tone={item.tone ?? "accent"}
        onClick={() => setActiveTool(item.id)}
      >
        <div className="hub-tool-top">
          <span className="hub-ic sm"><Icon name={iconName} size={16} /></span>
          <Icon name="arrowRight" size={14} className="hub-card-arrow" />
        </div>
        <div className="hub-card-motif" aria-hidden="true">
          <LocalToolMotif id={item.id} />
        </div>
        <strong>{item.title}</strong>
        <span className="hub-card-sub">{item.subtitle}</span>
      </button>
    );
  };

  return (
    <div className="wb-page hub-page" data-hub="tools">
      <header className="hub-head">
        <div className="hub-head-main">
          <h1>工具箱</h1>
          <p>按任务找工坊和工具。使用云端 AI 前请核对上传内容。</p>
        </div>
        <div className="hub-head-acts">
          <button
            type="button"
            className="btn btn-ghost btn-sm wb-hub-pill-btn"
            aria-expanded={showByov}
            onClick={() => setShowByov((v) => !v)}
          >
            <Icon name="film" size={14} />
            {showByov ? "收起 3 步向导" : "静图变序列帧（3 步零算力）"}
          </button>
        </div>
      </header>

      <div className="hub-find" role="search" aria-label="查找工具">
        <div className="hub-query">
          <Icon name="search" size={17} />
          <input ref={searchRef} type="search" aria-label="搜索工具" placeholder="搜索工具，如换肤、地图、抠图"
            maxLength={80} value={query}
            onChange={event => { setQuery(event.target.value); setShowByov(false); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") { event.stopPropagation(); reset(); }
              if (event.key === "Enter" && count === 1) {
                // Opening a dialog moves focus to its close button. Keep this
                // Enter from also activating that newly focused button.
                event.preventDefault();
                event.stopPropagation();
                if (shops[0]) onOpenStudio(shops[0].tool);
                else if (game) window.location.assign("/game");
                else if (model) setLocalModel(true);
                else if (canvas) onOpenSample();
                else if (images[0] || presets[0]) setActiveTool((images[0] ?? presets[0]).id);
              }
            }} />
          {query && <button type="button" aria-label="清除搜索" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
            <Icon name="close" size={15} />
          </button>}
        </div>
        <div role="group" className="hub-filters" aria-label="工具类别">
          {categories.map(([id, name]) => <button type="button" key={id} aria-pressed={category === id}
            onClick={() => { setCategory(id); setShowByov(false); }}>{name}</button>)}
        </div>
      </div>
      {filtering && <div className="hub-matches" role="status">
        <span>{count ? "找到 " + count + " 个入口" : "没有匹配的工具，试试“换肤”“地图”或“去背景”。"}</span>
        <button type="button" className="link-btn" onClick={reset}>显示全部</button>
      </div>}

      {showByov && (
        <section className="hub-byov-panel" aria-label="静图变序列帧向导">
          <Suspense fallback={<Skeleton variant="list" count={3} />}>
            <VideoReversePromptCard onOpenFramesStudio={() => onOpenStudio("frames", "video")} />
          </Suspense>
        </section>
      )}

      {/* 独立工坊 */}
      {!!shops.length && <section className="hub-sec" data-hub-row="workshops">
        <div className="hub-sec-head">
          <h2>独立工坊</h2>
          <span>无需先建项目，选一个工坊直接开始</span>
        </div>
        <div className={filtering ? "hub-filtered-grid" : "hub-workshops"}>
          {shops.map((shop) => (
            <button
              key={shop.id}
              type="button"
              className="hub-hero-card"
              data-tool-id={shop.id}
              data-tone={shop.tone}
              onClick={() => onOpenStudio(shop.tool)}
            >
              <div className="hub-tool-top">
                <span className="hub-ic"><Icon name={shop.icon} size={18} /></span>
                <span className="hub-hero-cta">
                  {shop.cta}
                  <Icon name="arrowRight" size={13} />
                </span>
              </div>
              <div className="hub-hero-motif" aria-hidden="true">
                <StudioTileMotif kind={shop.motif} />
              </div>
              <strong>{shop.title}</strong>
              <p>{shop.subtitle}</p>
            </button>
          ))}
        </div>
      </section>}
      {(game || model) && <div className="hub-models">
        {game && <a href="/game" className="hub-game-link">
          <Icon name="cube" size={18} />
          <strong>3D 游戏工作台</strong><span>搭建场景、导入 GLB、运行试玩</span>
          <Icon name="arrowRight" size={16} />
        </a>}
        {model && <button type="button" className="hub-game-link" onClick={() => setLocalModel(true)}>
          <Icon name="frame" size={18} />
          <strong>3D 转图标</strong><span>本地导出透明 PNG 和八方向图集</span>
          <Icon name="arrowRight" size={16} />
        </button>}
      </div>}
      {localModel && <Suspense fallback={<Dialog title="3D 转图标" onClose={() => setLocalModel(false)}><Skeleton variant="list" count={2} /></Dialog>}>
        <LocalModelDialog onClose={() => setLocalModel(false)} />
      </Suspense>}

      {/* Row 2：图像与打包工具（4 列对称 / 2×2） */}
      {!!images.length && <section className="hub-sec" data-hub-row="image-pack">
        <div className="hub-sec-head">
          <h2>图像与打包工具</h2>
          <span>拖入文件即处理，永久免费</span>
        </div>
        <div className={filtering ? "hub-filtered-grid" : "hub-grid-4"}>
          {images.map(renderToolCard)}
        </div>
      </section>}

      {/* Row 3：压缩与预设库（3 列对称） */}
      {!!presets.length && <section className="hub-sec" data-hub-row="compress-presets">
        <div className="hub-sec-head">
          <h2>{category === "image" ? "图像压缩" : category === "preset" ? "预设库" : "压缩与预设库"}</h2>
          {!filtering && <span>减小素材体积，复用配色和声音</span>}
        </div>
        <div className={filtering ? "hub-filtered-grid" : "hub-grid-3"}>
          {presets.map(renderToolCard)}
        </div>
      </section>}

      {/* 画布专属工具入口（单行轻量提示） */}
      {canvas && <section className="hub-canvas-strip" aria-label="画布专属工具">
        <div className="hub-canvas-copy">
          <span className="hub-ic sm"><Icon name="layers" size={15} /></span>
          <div>
            <strong>批量改图层名 · 多语言文本表</strong>
            <span>作用于 UI 节点树，打开任意画布后在顶部工具箱运行</span>
          </div>
        </div>
        <div className="hub-canvas-acts">
          {latestProject ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenProject(latestProject.id)}>
              继续「{latestProject.name.slice(0, 12)}」
            </button>
          ) : null}
          <button type="button" className="btn btn-primary btn-sm wb-hub-pill-btn" onClick={onOpenSample}>
            打开示例项目
          </button>
        </div>
      </section>}

      {activeTool && (
        <Suspense fallback={<Dialog title={TOOL_CONFIGS[activeTool]?.title ?? "工具箱"} onClose={() => setActiveTool(null)} size="lg"><Skeleton variant="list" /></Dialog>}>
          <ToolDialog
            id={activeTool}
            onClose={() => setActiveTool(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
