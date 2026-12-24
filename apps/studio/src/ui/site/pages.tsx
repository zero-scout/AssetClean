import { lazy, Suspense, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useReleaseMode } from "../../account/plans";
import type { PageProps } from "./page-parts";
import { t, useLocale } from "../i18n";
import { Icon, type IconName } from "../Icon";
import { McpConfigDemo } from "./McpConfigDemo";
import { Intro, isPlainLeftClick, siteHref } from "./layout";
import { HomeShowcase } from "./HomeShowcase";
import { TerrainShowcase } from "./TerrainShowcase";

function handleSpaNav(event: ReactMouseEvent<HTMLAnchorElement>, run: () => void): void {
  if (!isPlainLeftClick(event)) return;
  event.preventDefault();
  run();
}

export const HOME_WORKFLOW_STEPS: Array<{ no: string; title: string; body: string }> = [
  { no: "01", title: "导入设计稿", body: "拖入 PSD 或 PNG，在本机解析图层。" },
  { no: "02", title: "编辑画布", body: "检查按钮状态、九宫格边距和文字。" },
  { no: "03", title: "导出工程包", body: "选择目标引擎，导出界面节点和贴图。" },
  { no: "04", title: "同步改稿", body: "通过插件更新贴图，保留节点引用。" },
];

const MCP_PLUGINS: Array<{ sub: string; name: string; id: string }> = [
  { sub: "cocos", name: "Cocos Creator 3.x", id: "3.8.x · 本机 MCP" },
  { sub: "cocos2x", name: "Cocos Creator 2.x", id: "2.4.x · 自包含扩展" },
  { sub: "unity", name: "Unity UGUI", id: "2021+ / Unity 6 · UPM 包 + TMP" },
  { sub: "godot", name: "Godot 4", id: "Control / NinePatchRect · .tscn" },
  { sub: "unreal", name: "Unreal Engine 5.3+", id: "UMG 原生 C++ 插件 · 保留蓝图" },
];

const HOME_LEARN_PICKS: Array<{ slug: string; tag: string; icon: IconName; title: string; body: string }> = [
  { slug: "l01-sample-tour", tag: "L01 · 3 分钟", icon: "play", title: "导出第一个签到界面", body: "用《星港七日签到》练习检查图层、预览和导出。" },
  { slug: "guide-choose-workflow", tag: "专题手册", icon: "zap", title: "选择合适的编辑工具", body: "对照手头的素材，选择本地处理、换皮或 AI 创作。" },
  { slug: "guide-artist-handoff", tag: "美术协作", icon: "copy", title: "整理 PSD 交稿规范", body: "核对图层前缀，复制 Markdown 清单给协作方。" },
];

export const HOME_TOOL_CATEGORIES: Array<{ kind: string; title: string; sub: string }> = [
  {
    kind: "vfx-sfx",
    title: "特效与音效工坊",
    sub: "技能特效工坊 · 预设音效库 · 一键出五大引擎包",
  },
  {
    kind: "frames-matting",
    title: "序列帧与抠图去背",
    sub: "视频拆帧 · 雪碧图切分 · 绿幕/黑底本地秒抠",
  },
  {
    kind: "atlas-font-slice",
    title: "图集、字体与九宫格",
    sub: "图集合并 .plist · 位图字体 .fnt · 自动测算九宫格",
  },
  {
    kind: "compress-presets",
    title: "压缩与画风预设",
    sub: "WebP/JPEG 无损瘦身 · 配色画风与音色沉淀",
  },
];

const HeroLiveStage = lazy(() => import("./home-demos").then(m => ({ default: m.HeroLiveStage })));

export function HomePage({ go, busy, notice, onEnter, onImport }: PageProps) {
  const [locale] = useLocale();
  const mode = useReleaseMode();
  const [showTour, setShowTour] = useState(false);

  return (
    <>
      <HomeShowcase notice={notice} />

      <TerrainShowcase />

      <section className="home-band tone-base home-band-workflow" aria-label={t("四步核心工作流", locale)}>
        <div className="home-band-inner v3-section">
          <div className="pipe-steps">
            {HOME_WORKFLOW_STEPS.map((step) => (
              <div key={step.no} className="pipe-step">
                <span className="pipe-step-no">{step.no}</span>
                <strong>{t(step.title, locale)}</strong>
                <p>{t(step.body, locale)}</p>
              </div>
            ))}
          </div>
          <details className="workflow-tour" onToggle={e => setShowTour(e.currentTarget.open)}>
            <summary>查看画布操作演示 <Icon name="chevronDown" /></summary>
            {showTour && (
              <Suspense fallback={<p role="status">正在载入画布演示…</p>}>
                <HeroLiveStage busy={busy} onImport={onImport} go={go} onEnter={onEnter} />
              </Suspense>
            )}
          </details>
        </div>
      </section>

      <section className="home-band tone-soft">
        <div className="home-band-inner feat">
          <div className="feat-copy">
            <div className="section-kicker"><span>{t("引擎插件 · 本机 MCP", locale)}</span></div>
            <h2>{t("连接编程 Agent 与游戏引擎", locale)}</h2>
            <p>
              {t("安装匹配的引擎插件，在本机预览 PSD、导入工程或更新贴图。增量重导时可以保留脚本引用。", locale)}
            </p>
            <div className="plugin-rows">
              {MCP_PLUGINS.map((plugin) => (
                <button key={plugin.sub} type="button" className="plugin-item ready" onClick={() => go("engines", plugin.sub)}>
                  <span className="mini-icon"><Icon name="cube" size={15} /></span>
                  <span className="plugin-name">
                    <strong>{plugin.name}</strong>
                    <span>{plugin.id}</span>
                  </span>
                  <Icon name="arrowRight" size={14} />
                </button>
              ))}
            </div>
          </div>
          <div className="feat-demo">
            <McpConfigDemo go={go} />
          </div>
        </div>
      </section>

      <section className="home-band tone-base">
        <div className="home-band-inner v3-section">
          <div className="v3-section-bar">
            <Intro
              title={t("本地工具箱", locale)}
              body={t("在浏览器里绘制地形，处理图像、动画和声音。", locale)}
            />
            <a
              className="cu-section-link"
              href={siteHref("tools")}
              onClick={(event) => handleSpaNav(event, () => go("tools"))}
            >
              {t("查看全部 13 项 →", locale)}
            </a>
          </div>
          <div className="cu-tool-cats-grid">
            {HOME_TOOL_CATEGORIES.map((item) => (
              <a
                key={item.title}
                className="cu-tool-cat-card"
                href={siteHref("tools")}
                onClick={(event) => handleSpaNav(event, () => go("tools"))}
              >
                <img className="home-preview" src={`/starport/cards/${item.kind}.webp`} alt="" loading="lazy" width="960" height="300" />
                <strong>{t(item.title, locale)}<Icon name="arrowRight" size={16} /></strong>
                <span>{t(item.sub, locale)}</span>
              </a>
            ))}
          </div>
        </div>
      </section>

      <section className="home-band tone-soft">
        <div className="home-band-inner v3-section">
          <div className="v3-section-bar">
            <Intro
              title={t("教学中心", locale)}
              body={t("从示例开始，或查阅工具用法与交稿规范。", locale)}
            />
            <div className="feat-actions">
              <button type="button" className="btn btn-ghost cu-pill-btn" onClick={() => go("learn", "naming")}>
                <Icon name="layers" size={15} />
                {t("命名速查表", locale)}
              </button>
              <button type="button" className="btn btn-ghost cu-pill-btn" onClick={() => go("learn")}>
                {t("全部 26 节课", locale)}
                <Icon name="arrowRight" size={15} />
              </button>
            </div>
          </div>
          <div className="home-learn-grid">
            {HOME_LEARN_PICKS.map((item) => (
              <button key={item.slug} type="button" className="home-learn-card" onClick={() => go("learn", item.slug)}>
                <img className="home-preview" src={`/starport/cards/${item.slug}.webp`} alt="" loading="lazy" width="960" height="300" />
                <div className="home-learn-top">
                  <span className="mini-icon"><Icon name={item.icon} size={16} /></span>
                  <em>{t(item.tag, locale)}</em>
                </div>
                <strong>{t(item.title, locale)}</strong>
                <span>{t(item.body, locale)}</span>
                <span className="home-learn-more">{t("立即阅读", locale)}<Icon name="arrowRight" size={13} /></span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="home-band tone-base">
        <div className="home-band-inner">
          <div className="cta big">
            <div>
              <h2>{t("导入设计稿，或打开示例", locale)}</h2>
              <p>{t("《星港七日签到》是可编辑的示例工程，包含图层、按钮状态和导出设置。", locale)}</p>
            </div>
            <div className="cta-actions">
              <button type="button" className="btn btn-primary btn-lg cu-pill-btn" onClick={onEnter}>
                {t("打开工作台", locale)}
              </button>
              <a className="btn btn-soft btn-lg cu-pill-btn" href="/workbench?demo=sample">
                <Icon name="play" size={15} />
                {t("打开内置示例", locale)}
              </a>
              {mode === "standard" && (
                <button type="button" className="btn btn-ghost btn-lg cu-pill-btn" onClick={() => go("pricing")}>
                  {t("查看套餐与点数", locale)}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
