import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Icon } from "../Icon";
import type { Notice } from "../chrome";
import { ArtworkComparison } from "../ArtworkComparison";
import { SkillPreview } from "./SkillPreview";
import "./home-showcase.css";

const features = [
  {
    id: "studio", label: "Studio 画布", hint: "PSD 分层与编辑", icon: "shield",
    title: <>游戏 UI 创作台<br />从<Mark>素材</Mark>到引擎</>,
    body: <>在浏览器里编辑界面，用 AI 换皮。<br />也能抠图、拆帧，制作技能特效和音效。</>,
    primary: ["打开大厅示例", "/workbench?demo=lobby"], secondary: ["了解 Studio", "/studio"],
    note: "PSD 在本机解析，云端 AI 按需调用",
    thumb: <span className="planes"><img src="/starport/voyage/plane-background.webp" alt="" /><img src="/starport/voyage/plane-objects.webp" alt="" /><img src="/starport/voyage/plane-ui.webp" alt="" /></span>,
  },
  {
    id: "skin", label: "换皮工坊", hint: "本地切换预设", icon: "swap",
    title: <>给界面<Mark>换皮</Mark><br />从星港示例开始</>,
    body: <>没有引擎也能换图，保存后可以接着改。<br />在工坊选中原图和风格，确认点数后让 AI 换肤。</>,
    primary: ["打开换皮工坊", "/studio/skin"], secondary: ["AI 创作", "/workbench/ai"],
    note: "拖动看对比，进入工坊可实际换图",
    thumb: <span className="duo"><img src="/starport/voyage/mini-sunny.webp" alt="" /><img src="/starport/voyage/mini-glacier.webp" alt="" /></span>,
  },
  {
    id: "matting", label: "本地抠图", hint: "导出透明 PNG", icon: "image",
    title: <>去掉<Mark>背景</Mark><br />留下游戏素材</>,
    body: <>在本机去除纯色背景，提取黑底光效。<br />复杂背景可另选 AI 精抠。</>,
    primary: ["打开抠图工具", "/matting"], secondary: ["浏览工具箱", "/tools"],
    note: "宝箱为效果对比样例",
    thumb: <span className="box"><img src="/starport/chest.png" alt="" /></span>,
  },
  {
    id: "vfx", label: "特效与音效", hint: "组合技能与声音", icon: "zap",
    title: <>给技能<Mark>特效</Mark><br />配上声音</>,
    body: <>叠加拖尾、火焰和星芒，调好音效时间。<br />导出序列帧和 WAV 音频。</>,
    primary: ["打开特效工坊", "/studio/vfx"], secondary: ["预设音效库", "/studio/sfx"],
    note: "点击试听，查看画面与声音的配合",
    thumb: <span className="spark"><img src="/starport/big_star.png" alt="" /><img src="/starport/lightning.png" alt="" /><img src="/starport/big_star.png" alt="" /></span>,
  },
  {
    id: "frames", label: "序列帧", hint: "视频与雪碧图拆帧", icon: "film",
    title: <>拆出<Mark>序列帧</Mark><br />逐帧预览动作</>,
    body: <>从视频抽帧，或按行列切分雪碧图。<br />检查动作、调整速度，再打包成图集。</>,
    primary: ["打开序列帧工坊", "/studio/frames"], secondary: ["本地工具箱", "/tools"],
    note: "猫船长动作取自 8 × 4 的像素图集",
    thumb: <span className="poses"><Sprite index={1} /><Sprite index={3} /><Sprite index={6} /></span>,
  },
  {
    id: "engines", label: "引擎导出", hint: "原生工程与 MCP", icon: "cube",
    title: <>把游戏界面<br />导入你的<Mark>引擎</Mark></>,
    body: <>导出能在游戏引擎中编辑的原生组件，<br />用 MCP 在本机更新贴图和预制体。</>,
    primary: ["查看 Cocos 接入说明", "/engines/cocos"], secondary: ["配置 MCP", "/docs/mcp"],
    note: "切换查看同一大厅的导出预览与引擎实机画面",
    thumb: <span className="package"><Icon name="cube" className="ic" size={48} /><span><Icon name="arrowRight" size={16} /></span></span>,
  },
] as const;

function Mark({ children }: { children: string }) {
  return <span className="mark">{children}<span aria-hidden="true" /></span>;
}

function LayerPreview() {
  const [combined, setCombined] = useState(false);
  const diagram = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = diagram.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      node.style.setProperty("--scale", String(Math.min(width / 788, height / 630)));
    });
    observer.observe(node.parentElement!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={diagram} role="group" aria-label="星港冒险的场景背景、图像素材、交互控件" className={`exploded${combined ? " combined" : ""}`}>
      <button type="button" className="assembly" aria-pressed={combined} onClick={() => setCombined(!combined)}><Icon name="layers" />{combined ? "分层查看" : "合并预览"}</button>
      <div className="draft"></div>
      <svg className="leads" width="786" height="606" viewBox="0 0 786 606" fill="none">
      <g stroke="var(--muted)" strokeDasharray="4 5" strokeWidth="1"><path d="M73 165v213m458-359v213M687 206v213M229 352v213"/></g></svg>
      {["background", "objects", "ui"].map(layer => (
        <div key={layer} className={`sheet ${layer}`}>
          <img draggable={false} src={`/starport/voyage/plane-${layer}.webp`} alt="" />
        </div>
      ))}
      <svg className="leads" width="786" height="606" viewBox="0 0 786 606" fill="none" stroke="var(--accent)" strokeWidth="1.3">
      <path d="M305 102 258 54H134M292 502l55 56h103M646 286l29-32h75"/>
      <g fill="var(--accent)" stroke="var(--plane)" strokeWidth="1.6"><circle cx="305" cy="102" r="4"/><circle cx="292" cy="502" r="4"/><circle cx="646" cy="286" r="4"/></g></svg>
      <div className="tag ui-tag"><Icon name="button" />交互控件</div>
      <div className="tag sprite-tag"><Icon name="image" />图像素材</div>
      <div className="tag back-tag"><Icon name="layers" />场景背景</div>
    </div>
  );
}

function Sprite({ index, action = 1 }: { index: number; action?: number }) {
  return <span className="sprite captain" style={{ "--frame": index, "--row": action } as CSSProperties} />;
}

const actions = ["待机", "跑动", "跳跃", "攻击"];
const frames = Array.from({ length: 8 }, (_, i) => i);

function FramesPreview() {
  const [action, setAction] = useState(1);
  const [index, setIndex] = useState(3);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setIndex(i => (i + 1) % frames.length), 1000 / 12);
    const hide = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [playing]);
  return (
    <div className="frames">
      <div className="motion-picker" role="group" aria-label="选择动作">
        {actions.map((label, i) => <button type="button" key={label} aria-pressed={action === i} onClick={() => { setAction(i); setIndex(0); }}>{label}</button>)}
      </div>
      <div className="frame-display">
        {[(index + 7) % 8, index, (index + 1) % 8].map((n, i) => <span className={`pose pos${i + 1}`} key={i}><Sprite action={action} index={n} />{["上一帧", actions[action], "下一帧"][i]}</span>)}
      </div>
      <div className="filmstrip">
        {frames.map(n => (
          <button key={n} aria-label={`第 ${n + 1} 帧，${actions[action]}`} aria-pressed={index === n} onClick={() => { setPlaying(false); setIndex(n); }}>
            <Sprite action={action} index={n} />
          </button>
        ))}
      </div>
      <div className="legend between">
        <button className="player-btn" aria-pressed={playing} onClick={() => setPlaying(!playing)}><Icon name="play" />{playing ? "停止播放" : "播放循环"}</button>
        <span className="mono">0{index + 1} / 08</span><span className="mono">40×40 · 12 fps</span>
      </div>
    </div>
  );
}

function EnginePreview() {
  const [runtime, setRuntime] = useState(true);
  return (
    <div className="export-sample">
      <div className="scene">
        <div className="between scene-top">
          <button aria-pressed={runtime} onClick={() => setRuntime(true)}>Cocos 3.8.8 实机</button>
          <button aria-pressed={!runtime} onClick={() => setRuntime(false)}>云海航路 · 导出节点</button>
        </div>
        <div className="engine-preview">
          <img src={runtime ? "/starport/voyage/lobby-creator.webp" : "/starport/voyage/lobby-sunny.webp"}
            alt={runtime ? "云海航路大厅在 Cocos Creator 3.8.8 中的实机渲染" : "云海航路大厅在 Studio 中的导出预览"} />
          <span className="voyage" aria-hidden="true" />
        </div>
        <div className="output between">
          <span className="inline"><Icon name="layers" />1920 × 1080</span>
          <span className="inline"><Icon name="button" />btn_start</span>
          <span className="inline"><Icon name="image" />{runtime ? "Button" : "voyage_primary-primary.png"}</span>
        </div>
      </div>
    </div>
  );
}

function Preview({ id }: { id: (typeof features)[number]["id"] }) {
  switch (id) {
    case "studio": return <LayerPreview />;
    case "skin": return <ArtworkComparison skin />;
    case "matting": return <ArtworkComparison skin={false} />;
    case "vfx": return <SkillPreview />;
    case "frames": return <FramesPreview />;
    case "engines": return <EnginePreview />;
  }
}

export function HomeShowcase({ notice }: { notice?: Notice }) {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  function switchTab(event: KeyboardEvent<HTMLButtonElement>) {
    const count = features.length;
    const target = { ArrowRight: (active + 1) % count, ArrowLeft: (active + count - 1) % count, Home: 0, End: count - 1 };
    if (!(event.key in target)) return;
    event.preventDefault();
    const index = target[event.key as keyof typeof target];
    setActive(index);
    list.current?.querySelectorAll("button")[index]?.focus();
  }
  return (
    <section className="home-band tone-base paper-showcase" aria-label="功能预览">
      {features.map((item, index) => (
        <div key={item.id} role="tabpanel" id={`preview-${item.id}`} aria-labelledby={`tab-${item.id}`} hidden={active !== index}>
          {active === index && <>
            <div className="copy">
              <h1>{item.title}</h1>
              <p>{item.body}</p>
              <div className="actions row">
                <a className="action primary" href={item.primary[1]}>{item.primary[0]}<Icon name="arrowRight" /></a>
                <a className="inline" href={item.secondary[1]}>{item.secondary[0]}<Icon name="arrowRight" /></a>
              </div>
              <div className="note inline"><Icon name={item.icon} />{item.note}</div>
              {notice?.tone === "error" && <div className="hero-error" role="alert">{notice.message}</div>}
            </div>
            <div className="stage"><Preview id={item.id} /></div>
          </>}
        </div>
      ))}
      <div className="switcher" ref={list} role="tablist" aria-label="切换功能预览">
        {features.map((item, i) => (
          <button key={item.id} role="tab" id={`tab-${item.id}`} aria-controls={`preview-${item.id}`}
            aria-selected={active === i} tabIndex={active === i ? 0 : -1} onClick={() => setActive(i)} onKeyDown={switchTab}>
            <span className="mini" aria-hidden="true">{item.thumb}</span><strong>{item.label}</strong><small>{item.hint}</small>
          </button>
        ))}
      </div>
      <section className="engines between">
        <div>支持原生导出</div>
        <div className="inline"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 36 36" fill="currentColor"><path d="M18 1 33 10v16l-15 9L3 26V10Zm0 5-10 6v12l10 6 10-6V12Z" fillRule="evenodd"/><path d="M17 9 10 13v9l7 4zm2 0 7 4v9l-7 4z"/></svg>Cocos Creator</div>
        <div className="inline"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 36 36" fill="currentColor"><path d="M16 2v7L9 13l9 5 9-5-7-4V2l14 8v16l-6-3v-7l-8 5v9l6-4 6 3-14 7L4 29l6-3 6 4v-9l-8-5v7l-6 3V10Z"/></svg>Unity</div>
        <div className="inline"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 36 36" fill="currentColor"><path d="M4 14 1 10l6-5 3 4 4-2 1-5h6l1 5 4 2 3-4 6 5-3 4v12c-4 8-24 8-28 0Z"/><path stroke="var(--bg)" strokeWidth="1.6" fill="none" d="M4 23h5v4h5v-3h8v3h5v-4h5M18 15v5"/><g fill="var(--bg)"><circle cx="11" cy="17" r="3.5"/><circle cx="25" cy="17" r="3.5"/></g><circle cx="12" cy="17" r="2"/><circle cx="24" cy="17" r="2"/></svg>Godot</div>
        <div className="inline"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 36 36" fill="currentColor"><circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M6 18Q9 9 17 6q-3 3-2 6v10l4 2 2-2V12l-1-1 8-4-2 4v11l3-1-7 8-2-3-4 3-7-5 1-2v-7Z"/></svg>Unreal Engine</div>
        <div className="inline"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 36 36" fill="currentColor"><path d="M2 4 33 11 21 17 8 13Zm6 11 14 5-5 5-5-3Zm17 3 9-5-11 16-7 5 4-10Z"/></svg>FairyGUI</div>
      </section>
    </section>
  );
}
