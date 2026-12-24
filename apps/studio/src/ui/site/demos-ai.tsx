import "./ai-demos.css";
/// <reference types="vite/client" />
import { Suspense, lazy, useState, type CSSProperties } from "react";
import { ArtCompare } from "./ArtCompare";
import { Icon, type IconName } from "../Icon";
import { ArtStage } from "./demos";
import { type PartId } from "./art";

const StudioFramesLiveDemo = lazy(() =>
  import("./StudioFramesLiveDemo").then((mod) => ({ default: mod.StudioFramesLiveDemo })),
);
const StudioSfxLiveDemo = lazy(() =>
  import("./StudioFramesLiveDemo").then((mod) => ({ default: mod.StudioSfxLiveDemo })),
);

/* ==========================================================================
   /studio 单层 6 合一实机互动展台（100% 已上线功能 · 零套娃 · 零假货）：
   1. AI 整套换皮      2. AI 拆图层        3. 多语言翻译
   4. 序列帧与像素特效  5. 真实游戏音效      6. 引擎回流与批注
   ========================================================================== */

const showcaseSrc = (name: string) => `${import.meta.env.BASE_URL}showcase/${name}.webp`;

/* ---------- 1. AI 整套换皮（左原版紫金 ↔ 右冰川晶蓝，真实拖拽分屏） ---------- */

function StudioReskinDemo({ onEnter }: { onEnter?: () => void }) {
  const [split, setSplit] = useState(50);

  return (
    <div className="cu-studio-pane">
      <div className="cu-sp-media-col">
        <ArtCompare className="cu-stage-media cu-ai-compare cu-sp-compare" left="原版皇家紫金" right="AI 冰川晶蓝"
          value={split} onChange={setSplit} captions={false}
          before={<img src={showcaseSrc("shop-cocos")} alt="商店弹窗原版皇家紫金界面" draggable={false} />}
          after={<img src={showcaseSrc("shop-cocos-glacier")} alt="AI 冰川晶蓝主题换皮后的商店弹窗" draggable={false} />}
        />
        <div className="cu-sp-media-foot">
          <span className="cu-ai-legend">
            <strong>左：原版皇家紫金</strong>
            <em>↔</em>
            <strong>右：AI 冰川晶蓝</strong>
          </span>
          <div className="cu-split-presets" role="group" aria-label="快捷切换对比比例">
            <button type="button" className={split >= 92 ? "on" : ""} onClick={() => setSplit(100)}>看原版</button>
            <button type="button" className={split > 8 && split < 92 ? "on" : ""} onClick={() => setSplit(50)}>对半</button>
            <button type="button" className={split <= 8 ? "on" : ""} onClick={() => setSplit(0)}>看换皮</button>
          </div>
        </div>
      </div>

      <div className="cu-sp-info-col">
        <div className="cu-sp-head">
          <strong>AI 整套主题换皮 · 结构坐标零偏移</strong>
          <p>按选定风格（国风 / 冰川 / 暗黑 / Q 版卡通）重绘整套商城切片，原有按钮绑定、九宫格边距与文字位置 100% 保留。</p>
        </div>

        <div className="cu-ai-palette-row">
          <span className="cu-dots-group">
            <i style={{ background: "var(--demo-shop-purple)" }} />
            <i style={{ background: "var(--demo-shop-red)" }} />
            <i style={{ background: "var(--demo-shop-sand)" }} />
            <span>原版紫金</span>
          </span>
          <Icon name="arrowRight" size={13} />
          <span className="cu-dots-group">
            <i style={{ background: "var(--demo-shop-ice)" }} />
            <i style={{ background: "var(--palette-ocean-2)" }} />
            <i style={{ background: "var(--palette-sky-2)" }} />
            <b>冰川晶蓝</b>
          </span>
        </div>

        <div className="cu-ai-metrics">
          <div>
            <span>节点结构</span>
            <strong>100% 保留</strong>
          </div>
          <div>
            <span>九宫格对齐</span>
            <strong>8 处保形</strong>
          </div>
          <div>
            <span>计费标准</span>
            <strong>1 点 / 张</strong>
          </div>
        </div>

        <div className="cu-sp-checks">
          <span><Icon name="check" size={14} />支持挂项目风格预设库，多界面画风不跑偏</span>
          <span><Icon name="check" size={14} />原图无损保留，随时一键撤回或导出引擎包</span>
        </div>

        <div className="cu-sp-cta-row">
          {onEnter ? (
            <button type="button" className="btn btn-primary cu-pill-btn" onClick={onEnter}>
              进入画布亲手体验
            </button>
          ) : (
            <a className="btn btn-primary cu-pill-btn" href="/workbench?demo=sample">
              进入画布亲手体验
            </a>
          )}
          <a className="btn btn-ghost cu-pill-btn" href="/reskin">
            查看无损换皮回流
          </a>
        </div>
      </div>
    </div>
  );
}

/* ---------- 2. AI 拆图层（同一张 shop-cocos 逐像素标定，左图点选 ↔ 右节点树联动） ---------- */

type SplitLayerDef = {
  id: string;
  name: string;
  tag: string;
  icon: IconName;
  box: CSSProperties;
  frameText: string;
  note: string;
  tagBelow?: boolean;
};

const SHOP_SPLIT_LAYERS: SplitLayerDef[] = [
  {
    id: "sp_panel",
    name: "sp_panel #24",
    tag: "9-Slice",
    icon: "slice",
    box: { left: "13.05%", top: "11.53%", width: "73.91%", height: "84.00%" },
    frameText: "167, 83 · 946×637",
    note: "自动识别弹窗外框底板，测算九宫格 #24 四角保形边距。",
    tagBelow: true,
  },
  {
    id: "sp_item_bg",
    name: "sp_item_bg #16",
    tag: "9-Slice ×6",
    icon: "layers",
    box: { left: "17.97%", top: "26.94%", width: "19.84%", height: "29.44%" },
    frameText: "230, 194 · 254×212",
    note: "6 张重复商品卡片底板自动去重，仅导出一张复用到 6 处节点。",
  },
  {
    id: "btn_buy",
    name: "btn_buy",
    tag: "Button ×6",
    icon: "button",
    box: { left: "21.33%", top: "47.78%", width: "13.13%", height: "7.08%" },
    frameText: "273, 344 · 168×51",
    note: "拆出独立购买按钮与金额标签，导入引擎自动挂原生 Button 组件。",
  },
  {
    id: "sp_res_bg",
    name: "sp_res_bg #20",
    tag: "9-Slice + BMFont",
    icon: "font",
    box: { left: "62.11%", top: "17.64%", width: "16.88%", height: "7.22%" },
    frameText: "795, 127 · 216×52",
    note: "货币底板与金币艺术字自动分离，方便程序动态绑定数值。",
  },
  {
    id: "btn_close",
    name: "btn_close",
    tag: "Button",
    icon: "cursor",
    box: { left: "80.78%", top: "11.39%", width: "5.00%", height: "9.58%" },
    frameText: "1034, 82 · 64×69",
    note: "右上角独立关闭按钮透明 PNG，直接绑定弹窗关闭回调。",
    tagBelow: true,
  },
];

function StudioSplitDemo({ onEnter }: { onEnter?: () => void }) {
  const [selectedId, setSelectedId] = useState(SHOP_SPLIT_LAYERS[2]!.id);
  const active = SHOP_SPLIT_LAYERS.find((item) => item.id === selectedId) ?? SHOP_SPLIT_LAYERS[0]!;

  return (
    <div className="cu-studio-pane">
      <div className="cu-sp-media-col">
        <div className="cu-stage-media cu-sp-split-media">
          <img src={showcaseSrc("shop-cocos")} alt="商城单张效果图拆分为独立可编辑图层" loading="lazy" decoding="async" draggable={false} />
          {SHOP_SPLIT_LAYERS.map((layer) => (
            <button
              key={layer.id}
              type="button"
              className={`cu-stage-hotspot ${selectedId === layer.id ? "on" : ""}`}
              style={layer.box}
              aria-label={`选中拆分图层 ${layer.name}`}
              onClick={() => setSelectedId(layer.id)}
            />
          ))}
          <div className={`cu-stage-sel ${active.tagBelow ? "tag-below" : ""} ${parseFloat(String(active.box.left)) > 50 ? "tag-end" : ""}`} style={active.box} aria-hidden="true">
            <span className="cu-stage-sel-tag">{active.name} · {active.tag}</span>
          </div>
        </div>
        <div className="cu-sp-media-foot">
          <span className="cu-sp-coord">坐标还原：{active.frameText}</span>
          <span className="cu-sp-hint">点击画布高亮框或右侧节点树核对拆层精度</span>
        </div>
      </div>

      <div className="cu-sp-info-col">
        <div className="cu-sp-head">
          <strong>单张参考图 → 独立可编辑图层树</strong>
          <p>拿到 AI 概念图或扁平 PNG？一键拆分成弹窗底板、按钮、图标与背景图层，并按 btn_ / sp_ 规范输出坐标与透明切片。</p>
        </div>

        <div className="cu-split-tree" role="listbox" aria-label="拆层结果节点列表">
          {SHOP_SPLIT_LAYERS.map((layer) => {
            const on = layer.id === selectedId;
            return (
              <button
                key={layer.id}
                type="button"
                role="option"
                aria-selected={on}
                className={`cu-split-row ${on ? "on" : ""}`}
                onClick={() => setSelectedId(layer.id)}
              >
                <Icon name={layer.icon} size={14} />
                <span className="cu-split-name">{layer.name}</span>
                <em className="cu-split-tag">{layer.tag}</em>
              </button>
            );
          })}
        </div>

        <p className="cu-split-note">{active.note}</p>

        <div className="cu-sp-cta-row">
          {onEnter ? (
            <button type="button" className="btn btn-primary cu-pill-btn" onClick={onEnter}>
              打开画布体验 AI 拆图层
            </button>
          ) : (
            <a className="btn btn-primary cu-pill-btn" href="/workbench?demo=sample">
              打开画布体验 AI 拆图层
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 3. 多语言翻译（真可切换语种 + 实时开关防爆框自动缩字） ---------- */

type TransLang = "zh" | "en" | "ja";

const TRANS_CONTENT: Record<TransLang, {
  label: string;
  title: string;
  subtitle: string;
  cards: Array<{ day: string; reward: string; state: string }>;
  cta: string;
  overflowHint: string;
}> = {
  zh: {
    label: "简体中文",
    title: "星港七日签到",
    subtitle: "每日登录领取补给 · 今日可领机甲芯片",
    cards: [
      { day: "第 1 天", reward: "金币 ×500", state: "已领取" },
      { day: "第 2 天", reward: "机甲芯片 ×1", state: "今日可领" },
      { day: "第 3 天", reward: "体力 ×60", state: "明日解锁" },
    ],
    cta: "立即领取今日奖励",
    overflowHint: "中文源文案均在按钮与卡片安全边距内。",
  },
  en: {
    label: "English",
    title: "Starport 7-Day Check-In",
    subtitle: "Daily login supply drop · Claim Mech Chip today",
    cards: [
      { day: "DAY 01", reward: "Gold Coins ×500", state: "Claimed" },
      { day: "DAY 02", reward: "Mecha Core Chip ×1", state: "Available Now" },
      { day: "DAY 03", reward: "Stamina Pack ×60", state: "Unlocks Tomorrow" },
    ],
    cta: "Claim Daily Mecha Supply Reward",
    overflowHint: "英文比中文长约 45%：开启「自动缩字」即可一键收敛字号，防止按钮与卡片爆框。",
  },
  ja: {
    label: "日本語",
    title: "スターポート7日間ログイン",
    subtitle: "毎日ログイン補給・本日はメカチップ受取可能",
    cards: [
      { day: "1日目", reward: "ゴールド ×500", state: "受取済" },
      { day: "2日目", reward: "メカコアチップ ×1", state: "本日受取可" },
      { day: "3日目", reward: "スタミナ補給 ×60", state: "明日解放" },
    ],
    cta: "本日のログイン報酬を受け取る",
    overflowHint: "日文按钮与标题偏宽：开启「自动缩字」自动按节点框体测算安全字号。",
  },
};

function StudioTranslateDemo({ onEnter }: { onEnter?: () => void }) {
  const [lang, setLang] = useState<TransLang>("en");
  const [autoFit, setAutoFit] = useState(true);
  const copy = TRANS_CONTENT[lang];
  const isLong = lang !== "zh";
  const tight = isLong && autoFit;
  const overflow = isLong && !autoFit;

  return (
    <div className="cu-studio-pane">
      <div className="cu-sp-media-col">
        <div className={`cu-tr-mock ${tight ? "is-fit" : ""} ${overflow ? "is-overflow" : ""}`}>
          <div className="cu-tr-mock-head">
            <strong className="cu-tr-title">{copy.title}</strong>
            <span className="cu-tr-sub">{copy.subtitle}</span>
          </div>
          <div className="cu-tr-cards">
            {copy.cards.map((card, idx) => (
              <div key={card.day} className={`cu-tr-card ${idx === 1 ? "active" : ""}`}>
                <span className="cu-tr-day">{card.day}</span>
                <b className="cu-tr-reward">{card.reward}</b>
                <em className="cu-tr-state">{card.state}</em>
              </div>
            ))}
          </div>
          <div className="cu-tr-btn-wrap">
            <span className={`cu-tr-cta ${overflow ? "clip-warn" : ""}`}>{copy.cta}</span>
            {overflow && <em className="cu-tr-warn-badge">字宽超出按钮框体</em>}
            {tight && <em className="cu-tr-ok-badge">已自动缩字适配</em>}
          </div>
        </div>
        <div className="cu-sp-media-foot">
          <div className="cu-split-presets" role="group" aria-label="切换画布预览语言">
            {(["zh", "en", "ja"] as const).map((code) => (
              <button key={code} type="button" className={lang === code ? "on" : ""} onClick={() => setLang(code)}>
                {TRANS_CONTENT[code].label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`cu-tr-fit-btn ${autoFit ? "on" : ""}`}
            aria-pressed={autoFit}
            onClick={() => setAutoFit((v) => !v)}
          >
            <Icon name={autoFit ? "check" : "alert"} size={13} />
            防爆框自动缩字：{autoFit ? "已开启" : "已关闭"}
          </button>
        </div>
      </div>

      <div className="cu-sp-info-col">
        <div className="cu-sp-head">
          <strong>出海多语言批量翻译 · 画布实时防爆框</strong>
          <p>一键扫描当前场景全部 Text / Button 文案，支持 14 种游戏出海语种批量翻译，实时切换预览并导出 CSV / JSON 本地化表。</p>
        </div>

        <p className="cu-split-note">{copy.overflowHint}</p>

        <div className="cu-ai-metrics">
          <div>
            <span>支持语种</span>
            <strong>14 种出海语言</strong>
          </div>
          <div>
            <span>计费标准</span>
            <strong>1 点 / 100 条</strong>
          </div>
          <div>
            <span>表格互通</span>
            <strong>CSV / JSON</strong>
          </div>
        </div>

        <div className="cu-sp-cta-row">
          {onEnter ? (
            <button type="button" className="btn btn-primary cu-pill-btn" onClick={onEnter}>
              进入画布体验多语言翻译
            </button>
          ) : (
            <a className="btn btn-primary cu-pill-btn" href="/workbench?demo=sample">
              进入画布体验多语言翻译
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 4. 引擎回流与节点批注（100% 已上线 · 无假实时游标、无文字遮挡） ---------- */

const REVERSE_NODES: Array<{ name: string; part: PartId; comp: string; note: string; author: string }> = [
  { name: "sp_panel #24", part: "sp_panel", comp: "Sprite · 9-Slice", author: "美术", note: "底板圆角已锁定 24px 九宫格，换皮拉伸不变形。" },
  { name: "title", part: "title", comp: "Sprite + Label", author: "策划", note: "英文版开启自动缩字，确保双语标题居中对齐。" },
  { name: "days", part: "days", comp: "Container · ×7", author: "程序", note: "子节点结构与业务脚本绑定已保留，重导不丢引用。" },
  { name: "btn_get", part: "btn_get", comp: "Button", author: "策划", note: "主领取按钮略微放大，强化玩家点击引导。" },
  { name: "btn_close", part: "btn_close", comp: "Button", author: "程序", note: "已绑定通用弹窗关闭回调，换皮只替换切片图。" },
];

function StudioReverseCollabDemo({ onEnter }: { onEnter?: () => void }) {
  const [selectedPart, setSelectedPart] = useState<PartId>("btn_get");
  const current = REVERSE_NODES.find((node) => node.part === selectedPart) ?? REVERSE_NODES[0]!;

  return (
    <div className="cu-studio-pane">
      <div className="cu-sp-media-col">
        <div className="cu-sp-art-stage">
          <ArtStage
            selected={selectedPart}
            label={`${current.name} · ${current.comp}`}
            onPick={(part) => {
              if (REVERSE_NODES.some((n) => n.part === part)) setSelectedPart(part);
            }}
          />
        </div>
        <div className="cu-sp-media-foot">
          <span className="cu-sp-coord">
            <Icon name="note" size={13} />
            <strong>{current.author}批注（{current.name}）：</strong>
            {current.note}
          </span>
        </div>
      </div>

      <div className="cu-sp-info-col">
        <div className="cu-sp-head">
          <strong>引擎反向回流 + 8 位邀请码共享与节点批注</strong>
          <p>支持把 Cocos / Unity / Godot / Unreal 已有界面导出回网页画布精调，并用 8 位邀请码共享给美术与策划逐节点打批注、留版本历史。</p>
        </div>

        <div className="cu-split-tree" role="listbox" aria-label="引擎回流节点与批注列表">
          {REVERSE_NODES.map((node) => {
            const on = node.part === selectedPart;
            return (
              <button
                key={node.name}
                type="button"
                role="option"
                aria-selected={on}
                className={`cu-split-row ${on ? "on" : ""}`}
                onClick={() => setSelectedPart(node.part)}
              >
                <Icon name="cube" size={14} />
                <span className="cu-split-name">{node.name}</span>
                <em className="cu-split-tag">{node.comp}</em>
              </button>
            );
          })}
        </div>

        <div className="cu-sp-checks">
          <span><Icon name="check" size={14} />精准还原九宫格与旋转图集，导出 .zip 安全写回</span>
          <span><Icon name="check" size={14} />支持只读 / 编辑权限分发、节点批注定位与版本回滚</span>
        </div>

        <div className="cu-sp-cta-row">
          {onEnter ? (
            <button type="button" className="btn btn-primary cu-pill-btn" onClick={onEnter}>
              进入工作台体验
            </button>
          ) : (
            <a className="btn btn-primary cu-pill-btn" href="/workbench?demo=sample">
              进入工作台体验
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 单层 6 合一总展台（全量已上线 · 零二级套娃） ---------- */

type AiStageTab = "reskin" | "split" | "translate" | "frames" | "audio" | "reverse";

const AI_STAGE_TABS: Array<{ id: AiStageTab; label: string; icon: IconName; spark?: boolean }> = [
  { id: "reskin", label: "AI 整套换皮", icon: "sparkle", spark: true },
  { id: "split", label: "AI 拆图层", icon: "layers" },
  { id: "translate", label: "多语言翻译", icon: "globe" },
  { id: "frames", label: "序列帧与像素特效", icon: "film" },
  { id: "audio", label: "真实游戏音效", icon: "play" },
  { id: "reverse", label: "引擎回流与批注", icon: "swap" },
];

export function StudioAiStage({ onEnter }: { onEnter: () => void }) {
  const [active, setActive] = useState<AiStageTab>("reskin");

  return (
    <section className="cu-ai-section" id="studio-ai-stage">
      <div className="cu-ai-header">
        <h2>AI 创作与协作，就在同一张画布。</h2>
        <p>以下 6 项高频能力均已实装上线，点击任意标签即可现场实机互动体验。</p>
        <div className="cu-ai-tabs" role="tablist" aria-label="切换 6 项已上线 AI 创作与协作实机演示">
          {AI_STAGE_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active === item.id}
              className={`${active === item.id ? "on" : ""} ${item.spark ? "is-spark" : ""}`}
              onClick={() => setActive(item.id)}
            >
              <Icon name={item.icon} size={13} />
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cu-ai-stage-shell">
        {active === "reskin" && <StudioReskinDemo onEnter={onEnter} />}
        {active === "split" && <StudioSplitDemo onEnter={onEnter} />}
        {active === "translate" && <StudioTranslateDemo onEnter={onEnter} />}
        {active === "frames" && (
          <Suspense fallback={<div className="cu-vfx-loading"><span>正在启动 128×128 像素序列帧引擎…</span></div>}>
            <StudioFramesLiveDemo />
          </Suspense>
        )}
        {active === "audio" && (
          <Suspense fallback={<div className="cu-vfx-loading"><span>正在初始化 Web Audio 音效合成器…</span></div>}>
            <StudioSfxLiveDemo />
          </Suspense>
        )}
        {active === "reverse" && <StudioReverseCollabDemo onEnter={onEnter} />}
      </div>
    </section>
  );
}
