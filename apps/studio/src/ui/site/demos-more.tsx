import "./demo-widgets.css";
import { ArtCompare } from "./ArtCompare";
import { useEffect, useState, type ReactElement } from "react";
import { Icon, type IconName } from "../Icon";
import { ChestArt } from "./art";
import { DemoWindow } from "./DemoWindow";
import { useInView } from "./useInView";

/* ==========================================================================
   官网演示（第二批）：MCP 对话、位图字体、抠图、序列帧
   ========================================================================== */

/* ---------- MCP：点一个提示词，看 AI 怎么调工具 ---------- */

type ChatLine = { who: "you" | "ai" | "tool"; text: string; tool?: string };
const SCENARIOS: Array<{ label: string; icon: IconName; lines: ChatLine[] }> = [
  {
    label: "场景 1：将新 PSD 生成 Prefab",
    icon: "upload",
    lines: [
      { who: "you", text: "把 D:/设计/大厅.psd 导入工程并生成 Prefab，项目名为 lobby。请先预览，如果有看起来是按钮但没有加前缀的图层，用规则补上。" },
      { who: "tool", tool: "preview_psd", text: "预览完成：将新建 lobby.prefab；“好友”和“邀请”两个图层疑似按钮，但未加 btn_ 前缀" },
      { who: "ai", text: "我已在 layerNames 规则中将“好友”和“邀请”标为按钮，无需修改 PSD 原文件。确认后我将执行导入。" },
      { who: "you", text: "没问题，直接导吧。" },
      { who: "tool", tool: "import_psd", text: "导入完成，已生成 db://assets/cocos-ui-studio/lobby/lobby.prefab" },
    ],
  },
  {
    label: "场景 2：设计稿更新后增量重导",
    icon: "reset",
    lines: [
      { who: "you", text: "D:/设计/大厅.psd 刚更新了一版，请仍用 lobby 这个项目名重新导入。" },
      { who: "tool", tool: "preview_psd", text: "预览确认：匹配到同名记录，本次将增量更新现有的 lobby.prefab，不会新建" },
      { who: "tool", tool: "import_psd", text: "lobby.prefab 已更新，文件 UUID 保持不变" },
      { who: "ai", text: "有改动的切片图和文字字号已同步更新；此前在 Cocos 中挂载的业务脚本和子节点全部保留。" },
    ],
  },
  {
    label: "场景 3：给已上线的商城界面换皮",
    icon: "swap",
    lines: [
      { who: "you", text: "将工程中的 db://assets/ui/shop.prefab 导出为换皮 PSD，保存到 D:/换皮 目录。" },
      { who: "tool", tool: "export_skin_psd", text: "导出成功，已在 D:/换皮/shop_换皮/shop.psd 生成供美术修改的分层设计稿" },
      { who: "you", text: "新皮肤已在 PSD 中修改完成。请先检查本次会覆盖工程中的哪些图片并列出清单，我确认后再写回。" },
      { who: "tool", tool: "check_skin_psd", text: "检查通过：本次将覆盖 shop_bg.png、btn_buy.png，并写回图集中的子图 coin.png" },
      { who: "you", text: "核对无误，执行写回吧。" },
      { who: "tool", tool: "apply_skin_psd", text: "新皮肤已写回工程，被覆盖的原图已备份至 temp/cocos-ui-studio/skin-backup/" },
    ],
  },
];

export function McpChatDemo() {
  const [scenario, setScenario] = useState(0);
  // 第一句先摆出来，终端不会是空的
  const [shown, setShown] = useState(1);
  const [ref, inView] = useInView<HTMLDivElement>();
  const lines = SCENARIOS[scenario]!.lines;
  useEffect(() => {
    if (!inView || shown >= lines.length) return;
    const next = lines[shown]!;
    const timer = window.setTimeout(() => setShown((value) => value + 1), shown === 0 ? 400 : next.who === "tool" ? 1100 : 800);
    return () => window.clearTimeout(timer);
  }, [inView, shown, lines]);
  const pending = shown < lines.length && lines[shown]?.who === "tool" ? lines[shown] : undefined;
  return (
    <div className="demo-chat" ref={ref}>
      <div className="dc-prompts">
        {SCENARIOS.map((item, index) => (
          <button key={item.label} className={index === scenario ? "on" : ""} onClick={() => { setScenario(index); setShown(1); }}>
            <Icon name={item.icon} size={14} />{item.label}
          </button>
        ))}
      </div>
      <div className="terminal dc-term">
        <div className="terminal-bar"><Icon name="plug" size={13} /><span>claude · ~/my-cocos-game</span><em className="dc-demo">真实调用对话演示</em></div>
        <div className="dc-body">
          {lines.slice(0, shown).map((line, index) => (
            <div key={`${scenario}-${index}`} className={`dc-line ${line.who}`}>
              {line.who === "you" && <span className="t-who you">你（客户端程序）</span>}
              {line.who === "ai" && <span className="t-who ai">AI</span>}
              {line.who === "tool" ? (
                <span className="dc-tool"><code>{line.tool}</code><span className="t-ok"><Icon name="check" size={12} /></span><span>{line.text}</span></span>
              ) : (
                <span>{line.text}</span>
              )}
            </div>
          ))}
          {pending && <div className="dc-line tool pending"><span className="dc-tool"><code>{pending.tool}</code><span className="dc-spin" />正在调用本地 MCP 工具…</span></div>}
          {shown >= lines.length && (
            <button className="dc-replay" onClick={() => setShown(1)}><Icon name="reset" size={12} />重播对话</button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 位图字体：点字形拼一串数字 ---------- */

const GLYPHS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "x", "+", ","];

function GlyphText({ text, size }: { text: string; size: number }) {
  return (
    <svg className="bf-glyphs" viewBox={`0 0 ${Math.max(1, text.length) * size * 0.62 + size * 0.3} ${size * 1.3}`} role="img" aria-label={text}>
      <defs>
        <linearGradient id="bf-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff8c8" />
          <stop offset="0.5" stopColor="#ffd23f" />
          <stop offset="1" stopColor="#f08a0c" />
        </linearGradient>
      </defs>
      <text x={size * 0.15} y={size * 1.02} fontSize={size} fill="url(#bf-fill)" stroke="#5a2e05" strokeWidth={size * 0.12} style={{ fontFamily: '"Arial Black", "Microsoft YaHei", sans-serif', fontWeight: 900, paintOrder: "stroke", strokeLinejoin: "round", letterSpacing: size * -0.02 }}>
        {text}
      </text>
    </svg>
  );
}

export function BmfontDemo() {
  const [text, setText] = useState("x12,345");
  return (
    <div className="demo-bf">
      <div className="bf-preview checker">
        <GlyphText text={text || " "} size={64} />
      </div>
      <div className="bf-sheet">
        <div className="bf-head-row">
          <span className="bf-label">fnt_gold · 单字切片组</span>
          <input
            type="text"
            className="bf-input"
            value={text}
            maxLength={10}
            aria-label="输入位图字体预览字符"
            placeholder="输入 0-9 / x / + / ,"
            onChange={(event) => {
              const filtered = event.target.value.replace(/[^0-9x+,]/gi, "").toLowerCase().slice(0, 10);
              setText(filtered);
            }}
          />
        </div>
        <div className="bf-cells">
          {GLYPHS.map((glyph) => (
            <button key={glyph} type="button" onClick={() => setText((value) => (value + glyph).slice(-10))} title={`敲入字符 ${glyph}`}>
              <GlyphText text={glyph} size={34} />
            </button>
          ))}
          <button type="button" className="bf-back" onClick={() => setText((value) => value.slice(0, -1))} title="退格删掉一个字" aria-label="退格"><Icon name="close" size={14} /></button>
        </div>
        <p className="bf-note">直接输入或点按下方单字切片，工具自动拼合标准 .fnt + .png 位图字库，在各引擎 Label / Text 组件中选择即可使用。</p>
      </div>
    </div>
  );
}

/* ---------- 抠图：左右拖动看前后 ---------- */

export function MattingDemo() {
  return (
    <ArtCompare className="demo-matting" left="原图" right="透明 PNG"
      before={<div className="dmt-layer"><ChestArt background /></div>}
      after={<div className="dmt-layer checker"><ChestArt background={false} /></div>}
    />
  );
}

/* ---------- 视频转序列帧：一枚转动的金币 ---------- */

const FRAME_COUNT = 8;

function CoinFrame({ index }: { index: number }) {
  const t = (index / FRAME_COUNT) * Math.PI * 2;
  const sx = Math.max(0.08, Math.abs(Math.cos(t)));
  const edge = Math.sin(t) * 6;
  return (
    <svg viewBox="-50 -50 100 100" className="fr-coin" aria-hidden="true">
      <defs>
        <radialGradient id={`fr-c${index}`} cx="0.35" cy="0.3" r="0.75">
          <stop offset="0" stopColor="#fff4b8" />
          <stop offset="0.45" stopColor="#ffcf3a" />
          <stop offset="1" stopColor="#ea920c" />
        </radialGradient>
      </defs>
      <ellipse cx={edge} cy={0} rx={36 * sx + 3} ry={36} fill="#b8650a" />
      <ellipse cx={0} cy={0} rx={36 * sx} ry={36} fill={`url(#fr-c${index})`} stroke="#b8650a" strokeWidth={3} />
      {sx > 0.35 && <path d={`M0 -16 L${4.5 * sx} -5 L${16 * sx} -5 L${7 * sx} 2 L${10 * sx} 14 L0 7 L${-10 * sx} 14 L${-7 * sx} 2 L${-16 * sx} -5 L${-4.5 * sx} -5 Z`} fill="#f2a218" stroke="#c4780a" strokeWidth={1.5} />}
      <ellipse cx={-12 * sx} cy={-16} rx={9 * sx} ry={5} fill="#fff" opacity={0.65} />
    </svg>
  );
}

export function FramesDemo() {
  const [fps, setFps] = useState(12);
  const [frame, setFrame] = useState(0);
  const [ref, inView] = useInView<HTMLDivElement>();
  useEffect(() => {
    if (!inView) return;
    const timer = window.setInterval(() => setFrame((value) => (value + 1) % FRAME_COUNT), 1000 / fps);
    return () => window.clearInterval(timer);
  }, [fps, inView]);
  return (
    <div className="demo-frames" ref={ref}>
      <div className="fr-stage checker"><CoinFrame index={frame} /></div>
      <div className="fr-strip">
        {Array.from({ length: FRAME_COUNT }, (_, index) => (
          <button key={index} className={index === frame ? "on" : ""} onClick={() => setFrame(index)} title={`查看第 ${index + 1} 帧`}>
            <CoinFrame index={index} />
            <span>{String(index + 1).padStart(2, "0")}</span>
          </button>
        ))}
      </div>
      <div className="fr-controls">
        <span className="bf-label">预览播放帧率</span>
        <div className="segmented">
          {[8, 12, 24].map((value) => <button key={value} className={value === fps ? "on" : ""} onClick={() => setFps(value)}>{value} 帧/秒</button>)}
        </div>
        <span className="fr-out"><Icon name="assets" size={13} />一键打包输出 coin_spin.plist + .png 图集</span>
      </div>
    </div>
  );
}

/* ---------- 工具箱：一个窗口里切换几个工具 ---------- */

const TOOL_TABS: Array<{ id: string; label: string; icon: IconName; render: () => ReactElement }> = [
  { id: "matting", label: "去背抠图", icon: "image", render: () => <MattingDemo /> },
  { id: "bmfont", label: "位图字体生成", icon: "font", render: () => <BmfontDemo /> },
  { id: "frames", label: "视频拆序列帧", icon: "film", render: () => <FramesDemo /> },
];

export function ToolTabsDemo() {
  const [tab, setTab] = useState(TOOL_TABS[0]!.id);
  const current = TOOL_TABS.find((item) => item.id === tab) ?? TOOL_TABS[0]!;
  return (
    <DemoWindow
      title="编辑器内置工具箱"
      extra={<span className="dt-tabs">{TOOL_TABS.map((item) => <button key={item.id} className={item.id === tab ? "on" : ""} onClick={() => setTab(item.id)}><Icon name={item.icon} size={12} />{item.label}</button>)}</span>}
      className="demo-tools"
    >
      <div className="dt-body" key={current.id}>{current.render()}</div>
    </DemoWindow>
  );
}
