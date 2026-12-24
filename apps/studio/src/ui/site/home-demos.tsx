import { lobbyLayers as HERO_LAYERS } from "./voyageLobby";
import "./workflow.css";
/// <reference types="vite/client" />
import { Suspense, lazy, useState } from "react";
import type { SitePage } from "../../router";
import { Icon, type IconName } from "../Icon";
import { ArtCompare } from "./ArtCompare";
import { MattingDemo } from "./demos-more";

const HeroVfxLiveDemo = lazy(() =>
  import("./HeroVfxLiveDemo").then((mod) => ({ default: mod.HeroVfxLiveDemo })),
);

/* ==========================================================================
   官网 Cupertino Clean 首页交互组件：
   - 首屏 4 页签零遮挡实机展示台（Studio 画布 / AI 换皮 / 本地抠图 / 技能特效工坊）
   - 四步管线数据
   ========================================================================== */

const showcaseSrc = (name: string) => `${import.meta.env.BASE_URL}starport/voyage/${name}.webp`;

export const PIPELINE_STEPS: Array<{ no: string; icon: IconName; title: string; body: string }> = [
  { no: "01", icon: "upload", title: "导入设计稿或引擎资产", body: "支持 PSD、PNG、Figma、FairyGUI 及已有引擎工程，全部在浏览器本地解析。" },
  { no: "02", icon: "layers", title: "画布精调、AI 创作与工具箱", body: "可视化校对按钮、九宫格与位图字体，就地完成 AI 生图换皮、抠图、像素特效与音效。" },
  { no: "03", icon: "cube", title: "一键导出五大引擎原生包", body: "直出 Cocos 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal UMG；改稿重导保留代码。" },
  { no: "04", icon: "plug", title: "本机 MCP 与无损换皮", body: "连接 Agent 助手直接操作引擎，线上老界面无损换皮且 UUID 不变。" },
];

type HeroTab = "studio" | "ai" | "matting" | "vfx";

type HeroLayer = (typeof HERO_LAYERS)[number];

export function HeroLiveStage({
  busy,
  onImport,
  go,
  onEnter,
}: {
  busy: boolean;
  onImport: () => void;
  go: (page: SitePage, sub?: string) => void;
  onEnter?: () => void;
}) {
  const [tab, setTab] = useState<HeroTab>("studio");
  const [selectedLayer, setSelectedLayer] = useState<HeroLayer["id"]>("btn_start");
  const [aiSplit, setAiSplit] = useState(50);
  const activeLayer = HERO_LAYERS.find(item => item.id === selectedLayer) ?? HERO_LAYERS[0]!;

  const runtimeBadge =
    tab === "studio"
      ? "云海航路 · Studio · 1920×1080"
      : tab === "ai"
        ? "AI 整套风格换皮 · 节点结构 100% 保留"
        : tab === "matting"
          ? "浏览器本机计算 · 原图不上传"
          : "本地像素烘焙引擎 · 128×128 + WAV";

  return (
    <div className="cu-hero-stage-wrap">
      <div className="cu-hero-bezel">
      <div className="cu-hero-frame">
        {/* 外置顶栏：4 页签互斥切换 + 右侧运行态状态标，零遮挡游戏原图 */}
        <div className="cu-stage-topbar">
          <div className="cu-stage-tabs" role="tablist" aria-label="切换首页实机能力预览">
            {([
              ["studio", "Studio 画布", false],
              ["ai", "AI 换皮", true],
              ["matting", "本地抠图", false],
              ["vfx", "技能特效工坊", false],
            ] as const).map(([id, label, hasAiDot]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? "on" : ""}
                onClick={() => {
                  setTab(id);

                }}
              >
                {hasAiDot && <i className="cu-ai-dot" aria-hidden="true" />}
                {label}
              </button>
            ))}
          </div>

          <span className="cu-stage-status">
            <i aria-hidden="true" />
            {runtimeBadge}
          </span>
        </div>

        <div className="cu-hero-stage-body">
          {/* Tab 1: Studio 画布 — 左节点树 + 中间留白大画布 + 右精密属性检查器 */}
          {tab === "studio" && (
            <div className="cu-stage-studio">
              <div className="cu-stage-rail" role="region" aria-label="智能图层识别面板">
                <div className="cu-stage-rail-head">
                  <span><Icon name="layers" size={14} />图层树</span>
                  <em>4 个示例节点</em>
                </div>

                <div className="cu-stage-scene-pill">
                  <span>晨曦大厅</span>
                  <em>1920×1080</em>
                </div>

                <div className="cu-stage-rail-list">
                  {HERO_LAYERS.map((layer) => {
                    const isOn = selectedLayer === layer.id;
                    return (
                      <button
                        key={layer.id}
                        type="button"
                        className={`cu-float-layer-row ${isOn ? "on" : ""}`}
                        onClick={() => setSelectedLayer(layer.id)}
                      >
                        <Icon name={layer.icon} size={13} />
                        <span className="cu-float-layer-name">{layer.name}</span>
                        <em className={`cu-layer-chip tone-${layer.tone}`}>{layer.tag}</em>
                      </button>
                    );
                  })}
                </div>

                <div className="cu-stage-rail-summary">
                  <div>
                    <span>按钮状态</span>
                    <b>4 种</b>
                  </div>
                  <div>
                    <span>直出原生工程</span>
                    <b>5 大引擎</b>
                  </div>
                </div>

                <div className="cu-stage-rail-foot">
                  <button
                    type="button"
                    className="cu-rail-jump"
                    onClick={() => {
                      setTab("ai");

                      setAiSplit(50);
                    }}
                  >
                    <Icon name="sparkle" size={13} />
                    <span>查看 AI 换皮对比 →</span>
                  </button>
                </div>
              </div>

              <div className="cu-stage-workspace">
                <div className="cu-stage-canvas-bar">
                  <span>晨曦大厅 · 主场景画布</span>
                  <em>{activeLayer.name} · {activeLayer.rect.w}×{activeLayer.rect.h}</em>
                </div>

                <div className="cu-stage-artboard">
                  <div className="cu-stage-media">
                    <img
                      src={showcaseSrc("lobby-sunny")}
                      alt="星港冒险 · 云海航路大厅画布"
                      draggable={false}
                    />

                    {/* 画布上直接点击这 4 个 UI 区域也可联动选中 */}
                    {HERO_LAYERS.map((layer) => (
                      <button
                        key={layer.id}
                        type="button"
                        className={`cu-stage-hotspot ${selectedLayer === layer.id ? "on" : ""}`}
                        style={layer.box}
                        aria-label={`选中图层 ${layer.boxLabel}`}
                        onClick={() => setSelectedLayer(layer.id)}
                      />
                    ))}

                    <div
                      className={`cu-stage-sel ${activeLayer.tagBelow ? "tag-below" : ""} ${activeLayer.rect.x > 960 ? "tag-end" : ""}`}
                      style={activeLayer.box}
                      aria-hidden="true"
                    >

                      <span className="cu-stage-sel-tag">{activeLayer.boxLabel}</span>
                    </div>
                  </div>
                </div>

              </div>

              <aside className="cu-stage-inspector" aria-label="实时属性检查器">
                <div className="cu-stage-insp-head">
                  <strong>{activeLayer.name}</strong>
                  <em>UUID 保留</em>
                </div>
                <div className="cu-stage-insp-block">
                  <span className="cu-stage-rail-spec-label">组件语义</span>
                  <div className="cu-stage-kind-grid">
                    {HERO_LAYERS.map((layer) => (
                      <button
                        key={layer.id}
                        type="button"
                        className={selectedLayer === layer.id ? "on" : ""}
                        onClick={() => setSelectedLayer(layer.id)}
                      >
                        {layer.kindLabel}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="cu-stage-insp-block">
                  <span className="cu-stage-rail-spec-label">映射原生组件</span>
                  <div className="cu-stage-comp-pill">
                    <Icon name={activeLayer.icon} size={13} />
                    <span>{activeLayer.engineComp}</span>
                  </div>
                </div>
                <div className="cu-stage-insp-block">
                  <span className="cu-stage-rail-spec-label">像素坐标（1920×1080）</span>
                  <div className="cu-stage-rect-grid">
                    <span><i>X</i><b>{activeLayer.rect.x}</b></span>
                    <span><i>Y</i><b>{activeLayer.rect.y}</b></span>
                    <span><i>W</i><b>{activeLayer.rect.w}</b></span>
                    <span><i>H</i><b>{activeLayer.rect.h}</b></span>
                  </div>
                </div>
                <p className="cu-stage-insp-note">{activeLayer.spec}</p>
              </aside>
            </div>
          )}

          {tab === "ai" && (
            <div className="cu-stage-ai">
              <div className="cu-stage-artboard cu-stage-artboard-wide">
                <ArtCompare className="cu-stage-media cu-ai-compare" left="云海航路" right="冰川航路"
                  value={aiSplit} onChange={setAiSplit} captions={false}
                  before={<img src={showcaseSrc("lobby-sunny")} alt="云海航路主题大厅" draggable={false} />}
                  after={<img src={showcaseSrc("lobby-glacier")} alt="冰川航路主题大厅" draggable={false} />}
                />
              </div>
              <div className="cu-stage-footer">
                <div className="cu-stage-footer-copy">
                  <span className="cu-ai-legend">
                    <strong>左：云海航路</strong>
                    <em>↔</em>
                    <strong>右：冰川航路</strong>
                  </span>
                  <span className="cu-stage-footer-note">拖动分割线实时对比，按钮层级与坐标 100% 保留。</span>
                </div>
                <div className="cu-stage-footer-actions">
                  <div className="cu-split-presets" role="group" aria-label="快捷切换对比比例">
                    <button type="button" className={aiSplit >= 92 ? "on" : ""} onClick={() => setAiSplit(100)}>看原版</button>
                    <button type="button" className={aiSplit > 8 && aiSplit < 92 ? "on" : ""} onClick={() => setAiSplit(50)}>对半</button>
                    <button type="button" className={aiSplit <= 8 ? "on" : ""} onClick={() => setAiSplit(0)}>看换皮</button>
                  </div>
                  <button type="button" className="cu-stage-cta-btn" onClick={() => go("studio")}>
                    体验 Studio 全套动画工作流 →
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tab 3: 本地抠图 — 零遮挡交互对比 + 外置底栏 */}
          {tab === "matting" && (
            <div className="cu-stage-matting">
              <div className="cu-stage-alt cu-stage-artboard cu-stage-artboard-wide">
                <MattingDemo />
              </div>
              <div className="cu-stage-footer">
                <div className="cu-stage-footer-copy">
                  <strong>浏览器本机免费抠图 · 原图不上传服务器</strong>
                  <span className="cu-stage-footer-note">纯色/黑底道具一键去背与边缘净化，支持单张或批量导出透明 PNG。</span>
                </div>
                <div className="cu-stage-footer-actions">
                  {onEnter ? (
                    <button type="button" className="cu-stage-cta-btn" onClick={onEnter}>
                      进入工作台试用 →
                    </button>
                  ) : (
                    <a className="cu-stage-cta-btn" href="/workbench">
                      进入工作台试用 →
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Tab 4: 技能特效工坊 — 懒加载真引擎 128×128 实时像素动画 + DSP 同步音效试听 */}
          {tab === "vfx" && (
            <div className="cu-stage-vfx-shell">
              <Suspense
                fallback={
                  <div className="cu-vfx-loading">
                    <span>正在启动 128×128 像素特效引擎…</span>
                  </div>
                }
              >
                <HeroVfxLiveDemo />
              </Suspense>
            </div>
          )}
        </div>
      </div>
      </div>

      <div className="cu-local-drop-bar">
        <span className="cu-drop-copy">支持直接拖入本地 <code>.psd</code> / <code>.png</code> 离线解析</span>
        <button type="button" className="link-btn cu-drop-link" onClick={onImport} disabled={busy}>
          <Icon name="upload" size={13} />
          {busy ? "正在解析…" : "选择本地文件"}
        </button>
      </div>
    </div>
  );
}
