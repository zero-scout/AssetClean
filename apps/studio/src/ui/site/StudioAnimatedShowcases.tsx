import { lobbyLayers as IDE_LAYERS } from "./voyageLobby";
import "./workflow.css";
/// <reference types="vite/client" />
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { SitePage } from "../../router";
import { Icon, type IconName } from "../Icon";
import { ArtCompare } from "./ArtCompare";
import { useAutoSteps } from "./useShowcaseMotion";
import "./showcase-motion.css";
import { Words } from "./Words";
import "./studio-showcases.css";

const StudioFilmVfxCanvas = lazy(() =>
  import("./StudioFramesLiveDemo").then((mod) => ({ default: mod.StudioFilmVfxCanvas })),
);



/* ==========================================================================
   1. Studio 画布操作演示
   ========================================================================== */

const IDE_STEP_DURATIONS = [2800, 3000, 3000, 3200] as const;

const IDE_STEPS: ReadonlyArray<{
  no: string;
  title: string;
  desc: string;
  layerIndex: number;
}> = [
  {
    no: "01",
    title: "打开大厅模板",
    desc: "打开云海航路工程，查看可编辑图层",
    layerIndex: 0,
  },
  {
    no: "02",
    title: "自动还原层级",
    desc: "展开背包分组，查看图标与文字层级",
    layerIndex: 3,
  },
  {
    no: "03",
    title: "识别图像组件",
    desc: "单独选中宝箱，查看对应的原生贴图组件",
    layerIndex: 1,
  },
  {
    no: "04",
    title: "直出五大引擎工程",
    desc: "一键导出 Cocos / Unity / Godot / Unreal，保留脚本",
    layerIndex: 0,
  },
];

export function StudioHeroPipelineSection({
  busy,
  onEnter,
  onImport,
}: {
  busy: boolean;
  onEnter: () => void;
  onImport: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  const [selection, setSelection] = useState<number | null>(null);
  const { step, setStep } = useAutoSteps(IDE_STEP_DURATIONS, {
    paused: hovered || selection !== null,
    containerRef: ref,
  });
  const activeStep = IDE_STEPS[step] ?? IDE_STEPS[0]!;
  const activeLayer = IDE_LAYERS[selection ?? activeStep.layerIndex] ?? IDE_LAYERS[0]!;

  return (
    <section className="home-band tone-base home-band-hero" ref={ref} aria-label="AssetClean Studio 全流程拟真展示">
      <div className="home-band-inner st-hero-inner">
        <div className="st-hero-head">
          <h1 className="cu-hero-title">
            <Words>在画布上编辑</Words><span className="studio-title-focus">游戏 UI</span>
          </h1>
          <p className="cu-hero-sub">
            导入 PSD 或 Figma 设计稿，调整图层、按钮和九宫格，再导出到游戏引擎。
          </p>
          <div className="hero-actions center">
            <button type="button" className="btn btn-primary btn-lg cu-pill-btn" onClick={onEnter}>
              打开工作台
            </button>
            <a className="btn btn-soft btn-lg cu-pill-btn" href="/workbench?demo=sample">
              <Icon name="play" size={14} />
              打开签到画布示例
            </a>
            <button type="button" className="btn btn-ghost btn-lg cu-pill-btn" onClick={onImport} disabled={busy}>
              <Icon name="upload" size={15} />
              {busy ? "正在解析…" : "导入本地 PSD / 图片"}
            </button>
          </div>
        </div>

        <div
          className="st-ide-shell"
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => { setHovered(false); setSelection(null); }}
        >
          <div className="st-win-bar">
            <span className="st-win-title">云海航路 · 晨曦大厅</span>
            <span className="st-win-size">1920 × 1080</span>
          </div>

          <div className="st-ide-body">
            <aside className="st-ide-side left" aria-label="还原图层树示例">
              <div className="st-side-head">
                <span><Icon name="layers" size={14} />图层树</span>
                <em>4 个示例节点</em>
              </div>
              <div className="st-tree-list">
                {IDE_LAYERS.map((layer, index) => {
                  const isOn = activeLayer === layer && (step === 1 || step === 2);
                  return (
                    <button
                      key={layer.id}
                      type="button"
                      className={`st-tree-row ${isOn ? "on" : ""}`}
                      aria-pressed={isOn}
                      onClick={() => { setSelection(index); setStep(2); }}
                    >
                      <span className="st-tree-row-l">
                        <Icon name={layer.icon} size={13} />
                        <span>{layer.name}</span>
                      </span>
                      <em className="st-tree-tag">{layer.tag}</em>
                    </button>
                  );
                })}
              </div>
            </aside>

            <figure className="st-canvas-well">
              <div className="st-artboard">
                <img src="/starport/voyage/lobby-sunny.webp" alt="云海航路大厅画板" draggable={false} />
                {(step === 1 || step === 2) && <div className="cu-stage-sel" style={activeLayer.box} aria-hidden="true" />}
              </div>
              <figcaption className="st-canvas-caption">
                {step === 0 ? <><Icon name="layers" size={14} />大厅模板 · 主场景</> :
                 step === 3 ? <><Icon name="cube" size={14} />导出示例 · Cocos Prefab / Unity UGUI</> :
                 <><Icon name={activeLayer.icon} size={14} />{activeLayer.name} · {activeLayer.tag} · {activeLayer.rect.w} × {activeLayer.rect.h}</>}
              </figcaption>
            </figure>

            <aside className="st-ide-side right" aria-label="组件属性检查器">
              <div className="st-side-head">
                <span><Icon name="zap" size={14} />原生组件检查器</span>
                <em>UUID 锁定</em>
              </div>
              <div className="st-insp-card">
                <div className="st-kv-row"><span>节点</span><b>{activeLayer.name}</b></div>
                <div className="st-kv-row"><span>类型</span><b>{activeLayer.kindLabel}</b></div>
                <div className="st-kv-row"><span>坐标</span><b>{activeLayer.rect.x}, {activeLayer.rect.y}</b></div>
                <div className="st-kv-row"><span>尺寸</span><b>{activeLayer.rect.w} × {activeLayer.rect.h}</b></div>
                <div className="st-kv-row"><span>组件</span><b>{activeLayer.engineComp}</b></div>
              </div>
              <p className="st-layer-description">{activeLayer.spec}</p>
            </aside>

          </div>

          <div className="st-ide-steps" role="tablist" aria-label="切换全流程步骤">
            {IDE_STEPS.map((item, index) => (
              <button
                key={item.no}
                type="button"
                role="tab"
                aria-selected={step === index}
                className={`st-ide-step-btn ${step === index ? "on" : ""}`}
                onClick={() => { setSelection(null); setStep(index); }}
              >
                <span className="st-ide-step-top">
                  <span>STEP {item.no}</span>
                  {step === index && <em>进行中</em>}
                </span>
                <strong>{item.title}</strong>
                <span>{item.desc}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const RESKIN_STEPS = [
  ["原始界面", "云海航路大厅，选中开始冒险按钮。"],
  ["风格描述", "示例要求：改成冰川航路的冷蓝色调，保留按钮的尺寸、位置和文字。"],
  ["左右对比", "左侧为云海航路，右侧为冰川航路。拖动分隔线或按方向键对照。"],
  ["换皮结果", "冰川航路 · btn_start · 609 × 139，坐标保持不变。"],
] as const;

export function StudioReskinSection({ onEnter }: { onEnter: () => void }) {
  const [step, setStep] = useState(2);
  const image = (name: string, alt: string) => (
    <img src={`/starport/voyage/lobby-${name}.webp`} alt={alt} loading="lazy" decoding="async" draggable={false} />
  );
  const original = image("sunny", "云海航路大厅");
  const result = image("glacier", "冰川航路大厅");
  return (
    <section className="home-band tone-soft" id="reskin-showcase" aria-label="AI 换皮前后对比">
      <div className="home-band-inner st-split">
        <div className="st-stage-card">
          <div className="st-reskin-well">
            {step === 2 ? (
              <ArtCompare className="cu-stage-media cu-ai-compare" left="云海航路" right="冰川航路" captions={false}
                before={original} after={result} />
            ) : (
              <div className="cu-stage-media">
                {step === 3 ? result : original}
                <div className="cu-stage-sel" style={IDE_LAYERS[0].box} aria-hidden="true" />
              </div>
            )}
            <p className="st-reskin-caption" aria-live="polite">{RESKIN_STEPS[step]![1]}</p>
          </div>
          <div className="st-card-foot">
            <div className="st-dark-tabs" role="group" aria-label="切换换皮演示阶段">
              {RESKIN_STEPS.map(([label], idx) => (
                <button key={label} type="button" aria-pressed={step === idx}
                  className={`st-ft-btn ${step === idx ? "on" : ""}`} onClick={() => setStep(idx)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="st-split-copy">
          <span className="st-kicker is-ai">
            <Icon name="sparkle" size={14} />
            AI 换皮
          </span>
          <h2>
            同一套界面，
            <em>两条航路</em>
          </h2>
          <p>
            左右拖动，对照云海与冰川两版大厅。实际制作时，可先预览 AI 换皮结果，再决定是否替换选中图层的贴图。
          </p>
          <div className="st-checklist">
            <div className="st-check-row"><Icon name="check" size={16} /><span>保留原有图层树、九宫格边距与按钮三态引用</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>支持挂接项目风格预设，多界面换皮画风一致</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>应用后可按 Ctrl+Z 撤销本次修改</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>支持「换皮工作台」按旧 Prefab 增量写回保 UUID</span></div>
          </div>
          <div className="st-copy-actions">
            <button type="button" className="btn btn-primary cu-pill-btn" onClick={onEnter}>打开工作台试换皮</button>
            <a className="btn btn-ghost cu-pill-btn" href="/reskin">了解无损换皮回流 →</a>
          </div>
        </div>
      </div>
    </section>
  );
}

// 选区来自 1280 × 720 签到模板。测试逐项与真实工程的同名图层校对。
export const FLOATING_TOOLS = [
  { id: "slice", label: "九宫格", icon: "slice", detail: "调整面板边距，让换尺寸后的四个角保持原样。", layer: "bg_panel", region: [72, 52, 1136, 616] },
  { id: "split", label: "AI 拆层", icon: "layers", detail: "将奖励区的底板、图标和文字拆成独立图层。", layer: "grid_rewards", region: [114, 197, 1052, 280] },
  { id: "matte", label: "本地抠图", icon: "image", detail: "提取宝箱轮廓，导出带透明通道的 PNG。", layer: "ic_day7", region: [1044, 258, 104, 104] },
  { id: "trans", label: "多语言", icon: "globe", detail: "检查各语言的标题长度，避免译文超出文本框。", layer: "title_text", region: [190, 76, 396, 68] },
  { id: "atlas", label: "图集合批", icon: "assets", detail: "整理奖励格内的贴图，合并重复素材后再打包。", layer: "grid_rewards", region: [114, 197, 1052, 280] },
  { id: "edit", label: "局部重绘", icon: "sparkle", detail: "替换领取按钮的图案，保留位置与尺寸。", layer: "btn_claim", region: [486, 528, 308, 82] },
] as const;

export function StudioFloatingToolbarSection() {
  const [step, setStep] = useState(0);
  const activeTool = FLOATING_TOOLS[step] ?? FLOATING_TOOLS[0]!;
  const [x, y, w, h] = activeTool.region;

  return (
    <section className="home-band tone-base" id="tools-showcase" aria-label="图层工具示例">
      <div className="home-band-inner st-split">
        <div className="st-split-copy">
          <span className="st-kicker">
            <Icon name="zap" size={14} />
            高频本地与 AI 工具
          </span>
          <h2>在签到画板上，<em>逐层检查素材</em></h2>
          <p>点击工具，查看它作用于哪一层。可以从弹窗底板的九宫格开始，再检查奖励图标、标题和领取按钮。</p>
          <div className="st-checklist">
            <div className="st-check-row"><Icon name="check" size={16} /><span>九宫格、纯色抠图和图集打包在浏览器本地完成</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>AI 拆层和重绘使用云端服务，提交前可查看点数</span></div>
          </div>
          <div className="st-copy-actions">
            <a className="btn btn-primary cu-pill-btn" href="/workbench?demo=sample">在画布里试一试</a>
            <a className="btn btn-ghost cu-pill-btn" href="/tools">查看全部 13 项本地工具 →</a>
          </div>
        </div>

        <div className="st-stage-card">
          <div className="st-reskin-well">
            <div className="st-float-toolbar" role="group" aria-label="选择工具查看图层">
              {FLOATING_TOOLS.map((tool, index) => (
                <button key={tool.id} type="button" aria-pressed={step === index}
                  className={`st-ft-btn ${step === index ? "on" : ""}`} onClick={() => setStep(index)}>
                  <Icon name={tool.icon} size={14} />
                  {tool.label}
                </button>
              ))}
            </div>
            <div className="cu-stage-media">
              <img src="/starport/voyage/signin-sunny.webp" alt="星港冒险七日签到画板" loading="lazy" decoding="async" draggable={false} />
              <div className="cu-stage-sel" style={{ left:x/12.8+"%", top:y/7.2+"%", width:w/12.8+"%", height:h/7.2+"%" }} aria-hidden="true">
                {activeTool.id === "slice" && <span className="cu-sel-9slice-grid"><i /><i /><i /><i /></span>}
              </div>
            </div>
            <div className="st-ft-tooltip" role="status">
              <strong>{activeTool.layer} · {w} × {h}</strong>
              <span>{activeTool.detail}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ==========================================================================
   4. 本地序列帧工坊 + 128×128 真像素引擎（6 帧胶片扫帧 + 进度条）
   ========================================================================== */

function FilmVfxFallback() {
  return (
    <div className="st-media-dark">
      <div className="st-dark-head">
        <span className="st-dark-title">
          <Icon name="film" size={15} />
          序列帧 &amp; 像素特效 · 12 FPS
        </span>
      </div>
      <div className="st-vfx-stage-box">
        <span className="st-vfx-badge">正在准备 128×128 本地像素引擎…</span>
      </div>
      <div className="st-filmstrip-wrap">
        <div className="st-filmstrip-grid">
          {["01", "02", "03", "04", "05", "06"].map((num) => (
            <div key={num} className="st-film-cell">
              <span>{num}</span>
            </div>
          ))}
          <div className="st-film-sweep" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

export function StudioFilmstripSection() {
  return (
    <section className="home-band tone-soft" id="frames-showcase" aria-label="序列帧与像素特效展示">
      <div className="home-band-inner st-split is-flipped">
        <div className="st-split-copy">
          <span className="st-kicker">
            <Icon name="film" size={14} />
            序列帧 &amp; 技能特效工坊
          </span>
          <h2>
            本地序列帧与技能特效，
            <em>直接出精灵图与动画配置</em>
          </h2>
          <p>
            右侧（或左侧）展示台由浏览器本地 128×128 像素特效引擎实时烘焙渲染：支持视频逐帧抽取、雪碧图智能拆切、绿幕/黑底去背以及 4 层节点技能特效锻造。
          </p>
          <div className="st-checklist">
            <div className="st-check-row"><Icon name="check" size={16} /><span>12 帧 128×128 像素技能特效 15ms 本地实时烘焙</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>视频抽帧 + 雪碧图切分 + 绿幕/黑底抠图一次做完</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>一键导出 PNG 精灵大图 + .plist + .anim.json</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>特效绑定同步音色与打击点，直接写入工程资源</span></div>
          </div>
          <div className="st-copy-actions">
            <a className="btn btn-primary cu-pill-btn" href="/studio/frames">打开序列帧工坊</a>
            <a className="btn btn-ghost cu-pill-btn" href="/studio/vfx">体验技能特效工坊 →</a>
          </div>
        </div>

        <Suspense fallback={<FilmVfxFallback />}>
          <StudioFilmVfxCanvas />
        </Suspense>
      </div>
    </section>
  );
}

/* ==========================================================================
   5. 多轨游戏音频 DAW + 扫动播放头 + 真实 Web Audio 发声
   ========================================================================== */

const AUDIO_LANES: ReadonlyArray<{
  id: string;
  presetId: string;
  name: string;
  tag: string;
  tone: "accent" | "ai" | "ok";
  bars: readonly number[];
}> = [
  { id: "ui-click", presetId: "ui-click", name: "按钮点击", tag: "UI 交互", tone: "accent", bars: [24, 38, 76, 94, 62, 42, 28, 66, 88, 96, 70, 46, 30, 22, 54, 82, 92, 64, 40, 26, 48, 74, 86, 58, 36, 24, 60, 78, 52, 34, 24, 18] },
  { id: "slash", presetId: "dimensional-slash", name: "次元斩击", tag: "技能干声", tone: "ai", bars: [18, 34, 62, 90, 100, 92, 68, 44, 30, 52, 86, 98, 84, 58, 38, 28, 66, 92, 82, 54, 36, 72, 94, 78, 50, 32, 48, 68, 44, 28, 22, 16] },
  { id: "chest", presetId: "ui-chest", name: "宝箱金光", tag: "开箱奖励", tone: "ok", bars: [32, 48, 68, 82, 94, 100, 90, 76, 62, 74, 88, 98, 86, 72, 58, 68, 84, 96, 88, 70, 56, 48, 64, 78, 68, 54, 44, 38, 32, 26, 22, 18] },
];

export function StudioAudioDawSection() {
  const [selectedLane, setSelectedLane] = useState(AUDIO_LANES[0]!.id);
  const [playingLane, setPlayingLane] = useState<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      stopRef.current?.();
      stopRef.current = null;
    };
  }, []);

  const triggerPlay = useCallback(async (lane: (typeof AUDIO_LANES)[number]) => {
    setSelectedLane(lane.id);
    try {
      stopRef.current?.();
      const [{ synthesizePresetSfx }, { prepareAudioPlayback, playStereoPcm }] = await Promise.all([
        import("../../audio/sfx-library"),
        import("../../audio/playback"),
      ]);
      prepareAudioPlayback();
      const pcm = synthesizePresetSfx(lane.presetId, { pitchSemitones: 0, speed: 1, seed: 42 });
      setPlayingLane(lane.id);
      const handle = playStereoPcm(pcm, {
        volume: 0.85,
        onEnded: () => {
          setPlayingLane(null);
          stopRef.current = null;
        },
      });
      stopRef.current = handle.stop;
    } catch {
      setPlayingLane(null);
    }
  }, []);

  const current = AUDIO_LANES.find((item) => item.id === selectedLane) ?? AUDIO_LANES[0]!;

  return (
    <section className="home-band tone-base" id="audio-showcase" aria-label="游戏音效工坊动态展示">
      <div className="home-band-inner st-split">
        <div className="st-split-copy">
          <span className="st-kicker is-ok">
            <Icon name="headset" size={14} />
            游戏音效与声效工坊
          </span>
          <h2>
            按钮、技能打击与开箱激励音，
            <em>多轨试听一键入库</em>
          </h2>
          <p>
            内置 32+ 程序化立体声 WAV 预设，直接点右侧按钮即可听见实时浏览器合成的真实游戏干声；无需外接录音室，试听、变调并写入工程。
          </p>
          <div className="st-checklist">
            <div className="st-check-row"><Icon name="check" size={16} /><span>UI 点击、金币奖励、技能破空斩与宝箱音效全覆盖</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>纯前端实时 DSP 合成 16-bit 立体声 WAV，秒级响应</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>支持半音升降调与倍速试听，适配各品类游戏质感</span></div>
            <div className="st-check-row"><Icon name="check" size={16} /><span>一键写入项目「资源 › 声音」，随引擎工程共同导出</span></div>
          </div>
          <div className="st-copy-actions">
            <button type="button" className="btn btn-primary cu-pill-btn" onClick={() => void triggerPlay(current)}>
              <Icon name="play" size={14} />
              {playingLane ? "正在试听真实 WAV…" : `试听真音效 · ${current.name}`}
            </button>
            <a className="btn btn-ghost cu-pill-btn" href="/studio/sfx">打开 32+ 预设音效库 →</a>
          </div>
        </div>

        <div className="st-daw-card">
          <div className="st-daw-head">
            <span className="st-daw-clock">
              <Icon name="headset" size={15} />
              <span>0:03 / 0:08 · 多轨声效预览</span>
            </span>
            <div className="st-daw-tags">
              {AUDIO_LANES.map((lane) => (
                <button
                  key={lane.id}
                  type="button"
                  className={`st-daw-tag ${selectedLane === lane.id ? "on" : ""}`}
                  onClick={() => void triggerPlay(lane)}
                >
                  {lane.tag}
                </button>
              ))}
            </div>
          </div>

          <div className="st-daw-ruler" aria-hidden="true">
            <span>0:00</span>
            <span>0:02</span>
            <span>0:04</span>
            <span>0:06</span>
            <span>0:08</span>
          </div>

          <div className="st-daw-lanes">
            <div className="st-daw-playhead" aria-hidden="true" />
            {AUDIO_LANES.map((lane) => (
              <div key={lane.id} className="st-daw-lane">
                <span className="st-daw-lane-name">{lane.name}</span>
                <button
                  type="button"
                  className={`st-daw-clip tone-${lane.tone} ${selectedLane === lane.id ? "on" : ""}`}
                  onClick={() => void triggerPlay(lane)}
                  aria-label={`试听${lane.name}音效`}
                >
                  {lane.bars.map((heightPct, barIdx) => (
                    <span
                      key={barIdx}
                      className="st-daw-bar"
                      style={{ height: `${heightPct}%` }}
                      aria-hidden="true"
                    />
                  ))}
                </button>
              </div>
            ))}
          </div>

          <div className="st-status-row" style={{ color: "var(--text-2)" }}>
            <span>
              <i className="st-pulse-dot" aria-hidden="true" />
              {playingLane ? `正在 Web Audio 播放「${current.name}」` : "点击任意音轨立即发声试听"}
            </span>
            <span>16-bit PCM WAV</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ==========================================================================
   6. 引擎反向回流粒子桥 + 多角色协同评审 + 全链路步进导轨
   ========================================================================== */

const REVERSE_NODES = [
  { name: "sp_panel #24", tag: "9-Slice" },
  { name: "lbl_title", tag: "BMFont" },
  { name: "btn_buy", tag: "Button" },
  { name: "vfx_glow", tag: "Sprite" },
] as const;

const REVERSE_DURATIONS = [1800, 1400, 1400, 2600] as const;

const COLLAB_BEATS: ReadonlyArray<{
  role: string;
  bubble: string;
  time: string;
  action: string;
}> = [
  { role: "Agent 助手", bubble: "自动解析 ShopPopup，补全 btn_buy 按钮组件", time: "10:24", action: "Agent 助手 创建 btn_buy · Button 层级" },
  { role: "美术", bubble: "已更换凛冬冰川底板贴图，高光对齐", time: "10:25", action: "美术 更新 sp_panel 冰川晶蓝切图 v3" },
  { role: "策划", bubble: "英文与日文长度已开启自动缩字，无爆框", time: "10:26", action: "策划 批注：多语言防爆框验收通过" },
  { role: "程序", bubble: "onBuyClick 与节点 UUID 已由本机 MCP 锁定", time: "10:27", action: "程序 校验通过并同步写回 Cocos Prefab" },
];
const COLLAB_DURATIONS = [2000, 2000, 2000, 2400] as const;

const PIPELINE_CARDS: ReadonlyArray<{
  no: string;
  icon: IconName;
  title: string;
  body: string;
  href: string;
}> = [
  { no: "01", icon: "upload", title: "纯本地 PSD / Figma", body: "分层稿离线秒解，自动裁边去重并生成九宫格与字库。", href: "/workbench?demo=sample" },
  { no: "02", icon: "sparkle", title: "四大创意工坊", body: "像素技能特效、序列帧抽帧、程序化音效与换皮同台联动。", href: "/studio/vfx" },
  { no: "03", icon: "plug", title: "五大引擎免费 MCP", body: "连接本机 Agent 助手直接操控 Cocos、Unity、Godot 与 Unreal。", href: "/engines" },
  { no: "04", icon: "layers", title: "CLI 与反向还原", body: "命令行批量出包，也支持把老工程界面拉回画布二次精调。", href: "/docs" },
];
const RAIL_DURATIONS = [2300, 2300, 2300, 2300] as const;

export function StudioReverseAndCollabSection() {
  const revRef = useRef<HTMLElement>(null);
  const [revHovered, setRevHovered] = useState(false);
  const revAuto = useAutoSteps(REVERSE_DURATIONS, { paused: revHovered, containerRef: revRef });

  const collabRef = useRef<HTMLElement>(null);
  const [collabHovered, setCollabHovered] = useState(false);
  const collabAuto = useAutoSteps(COLLAB_DURATIONS, { paused: collabHovered, containerRef: collabRef });
  const collabBeat = COLLAB_BEATS[collabAuto.step] ?? COLLAB_BEATS[0]!;

  return (
    <>
      <section className="home-band tone-soft" id="reverse-showcase" ref={revRef} aria-label="引擎反向回流粒子桥展示">
        <div className="home-band-inner st-split">
          <div className="st-split-copy">
            <span className="st-kicker">
              <Icon name="swap" size={14} />
              引擎反向回流
            </span>
            <h2>
              把引擎里的场景与预制体，
              <em>反向还原为可编辑画布</em>
            </h2>
            <p>
              没有原始 PSD？直接从 Cocos / Unity / Godot / Unreal 导入现有工程节点树，按图层与九宫格拆回画布修改或换皮，导出时完整保留原脚本绑定与资源 UUID。
            </p>
            <div className="st-checklist">
              <div className="st-check-row"><Icon name="check" size={16} /><span>保留 Prefab / Scene 层级与脚本挂载引用</span></div>
              <div className="st-check-row"><Icon name="check" size={16} /><span>精确还原旋转图集切片与 Sprite 九宫格边距</span></div>
              <div className="st-check-row"><Icon name="check" size={16} /><span>支持安全预检：仅替换设计图，不覆盖程序手改节点</span></div>
            </div>
          </div>

          <div
            className="st-reverse-pair"
            onPointerEnter={() => setRevHovered(true)}
            onPointerLeave={() => setRevHovered(false)}
          >
            <div className="st-mini-win">
              <div className="st-mini-win-head">
                <span>Cocos / Unity · MainScene</span>
                <span className="st-tree-tag">.prefab</span>
              </div>
              <div className="st-tree-list">
                {REVERSE_NODES.map((node, index) => (
                  <div key={node.name} className={`st-tree-row ${revAuto.step === index ? "on" : ""}`}>
                    <span className="st-tree-row-l">
                      <Icon name="cube" size={13} />
                      <span>{node.name}</span>
                    </span>
                    <em className="st-tree-tag">{node.tag}</em>
                  </div>
                ))}
              </div>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => revAuto.setStep((revAuto.step + 1) % 4)}>
                拉回画布精调
              </button>
            </div>

            <div className="st-bridge" aria-hidden="true">
              <svg className="st-bridge-svg" viewBox="0 0 88 44">
                <defs>
                  <linearGradient id="st-rev-grad" gradientUnits="userSpaceOnUse" x1="4" y1="22" x2="84" y2="22">
                    <stop offset="0%" stopColor="var(--accent)" />
                    <stop offset="100%" stopColor="var(--ok)" />
                  </linearGradient>
                </defs>
                <path className="st-bridge-path" d="M 4 22 C 28 22, 60 22, 84 22" stroke="url(#st-rev-grad)" />
                <circle r="4" fill="var(--primary)">
                  <animateMotion dur="2s" repeatCount="indefinite" path="M 4 22 C 28 22, 60 22, 84 22" />
                </circle>
                <circle r="3" fill="var(--ok)">
                  <animateMotion dur="2s" begin="1s" repeatCount="indefinite" path="M 4 22 C 28 22, 60 22, 84 22" />
                </circle>
              </svg>
              <span className="st-bridge-pill">还原图层</span>
            </div>

            <div className="st-mini-win">
              <div className="st-mini-win-head">
                <span>AssetClean 画布</span>
                <span className="st-tree-tag">可编辑</span>
              </div>
              <div className="st-tree-list">
                {REVERSE_NODES.map((node, index) => {
                  const reconstructed = revAuto.step >= index || revAuto.step === 3;
                  return (
                    <button
                      key={node.name}
                      type="button"
                      className={`st-tree-row ${revAuto.step === index ? "on" : ""} ${reconstructed ? "" : "is-dim"}`}
                      onClick={() => revAuto.setStep(index)}
                    >
                      <span className="st-tree-row-l">
                        <Icon name="layers" size={13} />
                        <span>{node.name}</span>
                      </span>
                      <em className="st-tree-tag">{reconstructed ? "已还原" : "排队"}</em>
                    </button>
                  );
                })}
              </div>
              <span className={`st-reverse-badge ${revAuto.step >= 3 ? "" : "is-pending"}`}>
                <Icon name="check" size={13} />
                脚本绑定与 UUID 已保留
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="home-band tone-base" id="collab-showcase" ref={collabRef} aria-label="多角色协同与节点批注展示">
        <div className="home-band-inner st-split is-flipped">
          <div className="st-split-copy">
            <span className="st-kicker">
              <Icon name="users" size={14} />
              人机协同与节点批注
            </span>
            <h2>
              AI 提效，
              <em>美术、策划、程序随时介入把关</em>
            </h2>
            <p>
              生成 8 位分享邀请码即可把只读或可编辑画布发给同事，逐个节点打批注、保留历史版本随时回滚——无需来回截图发压缩包。
            </p>
            <div className="st-checklist">
              <div className="st-check-row"><Icon name="check" size={16} /><span>节点级定位批注，点击一条批注直接聚焦对应元素</span></div>
              <div className="st-check-row"><Icon name="check" size={16} /><span>只读评审 / 编辑协作权限按邀请码可控分发</span></div>
              <div className="st-check-row"><Icon name="check" size={16} /><span>每次 AI 换皮或人工改稿均生成历史版本快照，一键回退</span></div>
            </div>
          </div>

          <div
            className="st-collab-card"
            onPointerEnter={() => setCollabHovered(true)}
            onPointerLeave={() => setCollabHovered(false)}
          >
            <div className="st-side-head">
              <span><Icon name="users" size={14} />评审示例 · 多角色协作</span>
              <em>演示项目</em>
            </div>

            <div className="st-collab-stage">
              <div className="st-collab-target">
                <strong>btn_buy · Button</strong>
              </div>


              <div className="st-comment-bubble" key={collabBeat.role}>
                <strong>{collabBeat.role}：</strong>
                <span>{collabBeat.bubble}</span>
              </div>
            </div>

            <div className="st-feed-list" role="tablist" aria-label="实时协作动态">
              {COLLAB_BEATS.map((item, idx) => (
                <button
                  key={item.time}
                  type="button"
                  role="tab"
                  aria-selected={collabAuto.step === idx}
                  className={`st-feed-row ${collabAuto.step === idx ? "on" : ""}`}
                  onClick={() => collabAuto.setStep(idx)}
                >
                  <span>{item.action}</span>
                  <time>{item.time}</time>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

export function StudioCapabilityRailSection() {
  const ref = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  const { step, setStep } = useAutoSteps(RAIL_DURATIONS, { paused: hovered, containerRef: ref });
  const pct = 12.5 + step * 25;

  return (
    <section className="home-band tone-soft" id="capability-rail" ref={ref} aria-label="全链路能力自动步进导轨">
      <div
        className="home-band-inner st-rail-section"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
      >
        <div className="st-hero-head">
          <span className="st-kicker is-ok">
            <Icon name="check" size={14} />
            全链路能力 · 现已上线
          </span>
          <h2 className="cu-hero-title">整套游戏 UI 交付链路，本地与 AI 全线贯通</h2>
          <p className="cu-hero-sub">从个人独立开发者到商业化手游项目组，打开浏览器即可零配置上手全流程生产。</p>
        </div>

        <div className="st-rail-track" aria-hidden="true">
          <span className="st-rail-thumb" style={{ left: `${pct}%` }} />
        </div>

        <div className="st-rail-grid" role="tablist" aria-label="全链路能力模块">
          {PIPELINE_CARDS.map((card, idx) => (
            <button
              key={card.no}
              type="button"
              role="tab"
              aria-selected={step === idx}
              className={`st-rail-card ${step === idx ? "on" : ""}`}
              onClick={() => setStep(idx)}
            >
              <div className="st-rail-card-top">
                <span className="st-rail-ic"><Icon name={card.icon} size={18} /></span>
                <span className="st-live-pill">
                  <i className="st-pulse-dot" aria-hidden="true" />
                  已上线
                </span>
              </div>
              <strong>{card.no} · {card.title}</strong>
              <p>{card.body}</p>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function StudioAllAnimatedShowcases({
  busy,
  onEnter,
  onImport,
  go,
}: {
  busy: boolean;
  onEnter: () => void;
  onImport: () => void;
  go: (page: SitePage, sub?: string) => void;
}) {
  void go;
  return (
    <>
      <StudioHeroPipelineSection busy={busy} onEnter={onEnter} onImport={onImport} />
      <StudioReskinSection onEnter={onEnter} />
      <StudioFloatingToolbarSection />
      <StudioFilmstripSection />
      <StudioAudioDawSection />
      <StudioReverseAndCollabSection />
      <StudioCapabilityRailSection />
    </>
  );
}
