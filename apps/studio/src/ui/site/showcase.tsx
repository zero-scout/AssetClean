/// <reference types="vite/client" />
import { ArtCompare } from "./ArtCompare";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDialogFocus } from "../primitives/focus";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../Icon";
import { useInView } from "./useInView";

/* ==========================================================================
   实拍图：用原创示例游戏《星港冒险》跑一遍真实流程截下来的（tools/demo-kit）。
   数字都是 2026-11-19 那次实际运行的结果；图在 public/showcase/。
   ========================================================================== */

const shot = (name: string) => `${import.meta.env.BASE_URL}showcase/${name}.webp`;

export type ScreenId = "lobby" | "shop" | "result";

const SCREENS: Array<{ id: ScreenId; label: string; file: string; stats: string; seconds: number; matched: number; written: number }> = [
  { id: "lobby", label: "游戏大厅", file: "lobby", stats: "共 70 个节点、17 个按钮、10 处九宫格、1 套位图字体", seconds: 2.8, matched: 35, written: 29 },
  { id: "shop", label: "商城弹窗", file: "shop", stats: "共 71 个节点、11 个按钮、8 处九宫格，6 张商品底板与购买按钮等重复图片自动去重复用 25 处", seconds: 1.8, matched: 24, written: 17 },
  { id: "result", label: "胜利结算", file: "result", stats: "共 35 个节点、2 个按钮、6 处九宫格、3 处位图字体", seconds: 1.3, matched: 17, written: 14 },
];

type StageId = "psd" | "web" | "cocos" | "skin" | "after";
type Screen = (typeof SCREENS)[number];

const STAGES: Array<{ id: StageId; label: string; icon: IconName; title: (s: Screen) => string; image: (s: Screen) => string; caption: (s: Screen) => string }> = [
  {
    id: "psd", label: "PSD 设计稿", icon: "image",
    title: (s) => `${s.file}.psd`,
    image: (s) => `${s.file}-psd`,
    caption: () => "美术交付的分层 PSD，图层已按规范添加前缀：btn_ 表示按钮、sp_ 表示九宫格、fnt_ 表示位图字体、@merge 表示整组合并。",
  },
  {
    id: "web", label: "导入网页编辑器", icon: "layers",
    title: () => "AssetClean AI · Studio 画布",
    image: (s) => `${s.file}-web`,
    caption: (s) => `将 PSD 导入网页画布，自动识别出 ${s.stats}。左侧是自动生成的节点树，右侧显示导入 Cocos 后将挂载的组件。`,
  },
  {
    id: "cocos", label: "在 Cocos 中生成 Prefab", icon: "cube",
    title: (s) => (s.id === "lobby" ? "Cocos Creator 3.8.8" : `${s.file}.prefab · Cocos 实机画面`),
    image: (s) => (s.id === "lobby" ? "lobby-editor" : `${s.file}-cocos`),
    caption: (s) => (s.id === "lobby"
      ? `导入 Cocos Creator 3.8.8 全程耗时 ${s.seconds} 秒。打开生成的 Prefab：btn_start 已挂载原生 Button 组件，默认态、按下态两张图和点击回调均已配置。`
      : `导入 Cocos Creator 3.8.8 全程耗时 ${s.seconds} 秒。这是 Cocos 摄像机实机渲染的 Prefab 画面，与 PSD 设计稿一致，画面中的金币数字使用的是位图字体。`),
  },
  {
    id: "skin", label: "网页换皮", icon: "swap",
    title: () => "AssetClean AI · 换皮模式",
    image: (s) => `${s.file}-webskin`,
    caption: (s) => `打开从 Cocos 导出的换皮文件夹，一次拖入新皮肤切片，按文件名自动匹配：界面用到的 ${s.matched} 张图全部替换完成。节点位置和文字保持不变，右侧可随时对比新旧两张图。`,
  },
  {
    id: "after", label: "写回引擎后的效果", icon: "check",
    title: (s) => `${s.file}.prefab · 换皮写回后`,
    image: (s) => `${s.file}-cocos-glacier`,
    caption: (s) => `将换皮包写回 Cocos 工程：覆盖 ${s.written} 张原图（两套皮肤中内容相同的图标自动跳过），UUID、Prefab 结构和代码中的组件绑定全部保持不变。`,
  },
];

/* ---------- 点图放大 ---------- */

function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, onClose);
  return createPortal(
    <div ref={dialogRef} tabIndex={-1} aria-modal="true" data-tour-pause="true" className="shot-lightbox" role="dialog" aria-label={alt} onClick={onClose}>
      <img src={src} alt={alt} onClick={(event) => event.stopPropagation()} />
      <button className="shot-close" onClick={onClose} aria-label="关闭大图"><Icon name="close" size={18} /></button>
    </div>,
    document.body,
  );
}

function Zoomable({ src, alt, children }: { src: string; alt: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="shot-zoom" onClick={() => setOpen(true)} aria-label={`点击看大图：${alt}`}>
        {children}
        <span className="shot-zoom-tip"><Icon name="zoomIn" size={14} />点开看高清大图</span>
      </button>
      {open && <Lightbox src={src} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

function ScreenChips({ value, onChange }: { value: ScreenId; onChange: (id: ScreenId) => void }) {
  return (
    <span className="real-screens" role="tablist" aria-label="切换演示界面">
      {SCREENS.map((item) => (
        <button key={item.id} role="tab" aria-selected={item.id === value} className={item.id === value ? "on" : ""} onClick={() => onChange(item.id)}>{item.label}</button>
      ))}
    </span>
  );
}

const RealBadge = () => <span className="real-badge"><i />实机运行截图</span>;

/* ---------- 首页：一份 PSD 走完整条流程 ---------- */

export function RealShowcase() {
  const [screenId, setScreenId] = useState<ScreenId>("lobby");
  const [stage, setStage] = useState(0);
  const [auto, setAuto] = useState(true);
  const [ref, inView] = useInView<HTMLDivElement>();
  const [warmed, setWarmed] = useState(false);
  useEffect(() => {
    if (inView) setWarmed(true);
  }, [inView]);
  useEffect(() => {
    if (!auto || !inView) return;
    const timer = window.setInterval(() => setStage((value) => (value + 1) % STAGES.length), 3800);
    return () => window.clearInterval(timer);
  }, [auto, inView]);
  const screen = SCREENS.find((item) => item.id === screenId)!;
  const current = STAGES[stage]!;
  const pick = (index: number) => { setAuto(false); setWarmed(true); setStage(index); };
  return (
    <div className="real-show" ref={ref}>
      <div className="real-bar">
        <ScreenChips value={screenId} onChange={(id) => { setAuto(false); setWarmed(true); setScreenId(id); }} />
        <RealBadge />
      </div>
      <div className="demo-win real-window">
        <div className="demo-bar">
          <span className="demo-bar-icon" aria-hidden="true"><Icon name="cube" size={13} /></span>
          <span className="demo-title">{current.title(screen)}</span>
          <span className="demo-extra real-step-no">{stage + 1} / {STAGES.length}</span>
        </div>
        <Zoomable src={shot(current.image(screen))} alt={`${screen.label} · ${current.label}`}>
          <span className="real-stage">
            {STAGES.map((item, index) => (
              warmed || index === stage ? (
                <img
                  key={`${screen.id}-${item.id}`}
                  src={shot(item.image(screen))}
                  alt={index === stage ? `${screen.label} · ${item.label}` : ""}
                  className={index === stage ? "on" : ""}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                />
              ) : null
            ))}
          </span>
        </Zoomable>
      </div>
      <ol className="real-steps">
        {STAGES.map((item, index) => (
          <li key={item.id}>
            <button className={`${index === stage ? "on" : ""} ${index === stage && auto && inView ? "running" : ""}`} onClick={() => pick(index)} aria-current={index === stage}>
              <span className="real-step-icon"><Icon name={item.icon} size={14} /></span>
              <span><b>{String(index + 1).padStart(2, "0")}</b>{item.label}</span>
            </button>
          </li>
        ))}
      </ol>
      <p className="real-caption" aria-live="polite">{current.caption(screen)}</p>
    </div>
  );
}

/* ---------- 换皮前后：Cocos 里渲染的两张图拖动对比 ---------- */

export function RealReskinCompare({ note = true }: { note?: boolean }) {
  const [screenId, setScreenId] = useState<ScreenId>("lobby");
  const screen = SCREENS.find((item) => item.id === screenId)!;
  useEffect(() => {
    // 预加载三套实拍对比图，切页签零白屏闪烁
    for (const item of SCREENS) {
      const a = new Image();
      a.src = shot(`${item.file}-cocos`);
      const b = new Image();
      b.src = shot(`${item.file}-cocos-glacier`);
    }
  }, []);
  return (
    <div className="demo-reskin real-reskin">
      <div className="drs-bar">
        <ScreenChips value={screenId} onChange={setScreenId} />
        <span className="drs-uuid"><Icon name="shield" size={12} />UUID 保持不变</span>
      </div>
      <ArtCompare className="drs-compare real-compare" left="暖金原版" right="冰川换皮"
        before={<img src={shot(`${screen.file}-cocos`)} alt={`${screen.label}：原版皮肤，Cocos 实机渲染`} loading="lazy" decoding="async" draggable={false} />}
        after={<img src={shot(`${screen.file}-cocos-glacier`)} alt={`${screen.label}：新皮肤写回工程后，Cocos 实机渲染`} loading="lazy" decoding="async" draggable={false} />}
      />
      {note && <p className="real-note"><RealBadge />左右两张图是在 Cocos Creator 3.8.8 中渲染的同一个 Prefab：只在原位置覆盖了 {screen.written} 张图片，节点层级、坐标和文字保持不变。</p>}
    </div>
  );
}

/* ---------- 单张实拍图（带窗口边框，点击放大） ---------- */

export function RealShot({ image, title, caption, alt }: { image: string; title: string; caption?: ReactNode; alt: string }) {
  return (
    <figure className="real-shot">
      <div className="demo-win real-window">
        <div className="demo-bar">
          <span className="demo-bar-icon" aria-hidden="true"><Icon name="cube" size={13} /></span>
          <span className="demo-title">{title}</span>
          <span className="demo-extra"><RealBadge /></span>
        </div>
        <Zoomable src={shot(image)} alt={alt}>
          <img className="real-shot-img" src={shot(image)} alt={alt} loading="lazy" decoding="async" draggable={false} />
        </Zoomable>
      </div>
      {caption && <figcaption className="real-caption">{caption}</figcaption>}
    </figure>
  );
}

/** 三个界面在网页编辑器里导入后的样子，切换着看。 */
export function RealEditorTabs() {
  const [screenId, setScreenId] = useState<ScreenId>("lobby");
  const screen = SCREENS.find((item) => item.id === screenId)!;
  return (
    <div className="real-show">
      <div className="real-bar">
        <ScreenChips value={screenId} onChange={setScreenId} />
      </div>
      <RealShot key={screen.id} image={`${screen.file}-web`} title={`${screen.file}.psd · 导入网页编辑器`} alt={`${screen.label}导入网页编辑器的实拍画面`} caption={`自动识别结果：${screen.stats}。`} />
    </div>
  );
}
