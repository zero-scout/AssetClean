import { DemoWindow } from "./DemoWindow";
import "./demo-widgets.css";
import { ArtCompare } from "./ArtCompare";
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Icon, type IconName } from "../Icon";
import { THEMES, partFrame, SignInArt, type ArtTheme, type Palette, type PartId } from "./art";
import { useInView } from "./useInView";

/* ==========================================================================
   官网里能点的演示：编辑器、图层识别、语义、再次导入、换皮、网页换图、九宫格
   ========================================================================== */

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** 自动轮流选中；用户点过以后就停下来，交给用户。 */
function useCycle(count: number, ms = 2800) {
  const [index, setIndex] = useState(0);
  const [auto, setAuto] = useState(() => !reducedMotion());
  const [hover, setHover] = useState(false);
  const [ref, inView] = useInView<HTMLDivElement>();
  useEffect(() => {
    if (!auto || hover || !inView) return;
    const timer = window.setInterval(() => setIndex((value) => (value + 1) % count), ms);
    return () => window.clearInterval(timer);
  }, [auto, hover, inView, count, ms]);
  const pick = useCallback((value: number) => {
    setAuto(false);
    setIndex(value);
  }, []);
  return { index, pick, ref, hoverProps: { onPointerEnter: () => setHover(true), onPointerLeave: () => setHover(false) } };
}

const pct = (frame: { x: number; y: number; w: number; h: number }, width: number): CSSProperties => ({
  left: `${(frame.x / width) * 100}%`,
  top: `${(frame.y / 720) * 100}%`,
  width: `${(frame.w / width) * 100}%`,
  height: `${(frame.h / 720) * 100}%`,
});

/** 游戏界面 + 选中框（选中框画在 HTML 里，缩小后文字也看得清）。 */
export function ArtStage({ theme = "violet", palette, width = 1280, selected, hover, label, onPick, className, children }: {
  theme?: ArtTheme;
  palette?: Partial<Palette>;
  width?: number;
  selected?: PartId;
  hover?: PartId;
  label?: string;
  onPick?: (part: PartId) => void;
  className?: string;
  children?: ReactNode;
}) {
  const frame = selected ? partFrame(selected, width) : undefined;
  const hot = hover && hover !== selected ? partFrame(hover, width) : undefined;
  return (
    <div className={`art-stage ${className ?? ""}`} style={{ aspectRatio: `${width} / 720` }}>
      <SignInArt theme={theme} palette={palette} width={width} onPick={onPick} />
      {hot && <div className="art-hover" style={pct(hot, width)} />}
      {frame && (
        <div className={`art-sel ${selected === "bg" ? "inset" : ""} ${frame.x + frame.w > width * 0.72 ? "tag-right" : ""}`} style={pct(frame, width)}>
          {label && <span className="art-sel-tag">{label}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

/* ---------- 1. 编辑器（首页首屏、Studio 页） ---------- */

type LayerInfo = { id: PartId; name: string; icon: IconName; comp: string; detail: string; kind: string; child?: boolean };
const LAYERS: LayerInfo[] = [
  { id: "btn_close", name: "btn_close", icon: "button", kind: "按钮", comp: "Button · 多状态切图", detail: "图层组里配好了 pressed 按下态图片" },
  { id: "btn_get", name: "btn_get", icon: "button", kind: "按钮", comp: "Button", detail: "按下时自动缩放，附带点击回调" },
  { id: "hud_gold", name: "gold_num @fnt=gold", icon: "font", kind: "文本", comp: "Label · 位图字体", detail: "直接调用 fnt_gold 字形组的切片" },
  { id: "days", name: "days", icon: "container", kind: "容器", comp: "Node", detail: "包含 7 个奖励子节点，按设计稿坐标排列" },
  { id: "btn_day3", name: "btn_day3", icon: "button", kind: "按钮", comp: "Button", detail: "今日可领取的高亮状态，按下时自动缩放", child: true },
  { id: "title", name: "title", icon: "text", kind: "文本", comp: "Label", detail: "粗体 · 带 8px 描边" },
  { id: "sp_panel", name: "sp_panel #24", icon: "slice", kind: "图片", comp: "Sprite · Sliced", detail: "九宫格底板，四边各留 24 像素" },
  { id: "bg", name: "bg", icon: "image", kind: "图片", comp: "Sprite", detail: "整张弹窗大背景图" },
];

export function EditorDemo({ caption = true }: { caption?: boolean }) {
  const cycle = useCycle(LAYERS.length, 2600);
  const [hover, setHover] = useState<PartId>();
  const layer = LAYERS[cycle.index]!;
  const frame = partFrame(layer.id);
  const pickPart = (part: PartId) => cycle.pick(Math.max(0, LAYERS.findIndex((item) => item.id === part)));
  return (
    <div className="demo-editor-wrap" ref={cycle.ref} {...cycle.hoverProps}>
      <DemoWindow title="七日签到.psd" extra={<span className="demo-saved"><Icon name="check" size={11} />已实时存进本机</span>} className="demo-editor">
        <div className="de-body">
          <aside className="de-layers">
            <div className="de-head"><Icon name="layers" size={12} />图层树</div>
            <div className="de-root"><Icon name="container" size={12} />签到弹窗</div>
            {LAYERS.map((item, index) => (
              <button
                key={item.id}
                className={`de-row ${index === cycle.index ? "on" : ""} ${item.child ? "child" : ""}`}
                onClick={() => cycle.pick(index)}
                onPointerEnter={() => setHover(item.id)}
                onPointerLeave={() => setHover(undefined)}
              >
                <Icon name={item.icon} size={12} />
                <span>{item.name}</span>
              </button>
            ))}
          </aside>
          <div className="de-canvas">
            <ArtStage selected={layer.id} hover={hover} label={`${layer.name.split(" ")[0]} · ${layer.comp.split(" ")[0]}`} onPick={pickPart} />
          </div>
          <aside className="de-inspector">
            <div className="de-head"><Icon name="settings" size={12} />节点属性</div>
            <div className="de-node"><span className={`de-kind k-${layer.icon}`}><Icon name={layer.icon} size={13} /></span><strong>{layer.name.split(" ")[0]}</strong></div>
            <div className="de-seg">{["图片", "文本", "按钮", "容器"].map((kind) => <span key={kind} className={kind === layer.kind ? "on" : ""}>{kind}</span>)}</div>
            <div className="de-field"><span>将挂载的 Cocos 组件</span><b>{layer.comp}</b></div>
            <div className="de-field"><span>参数配置</span><b>{layer.detail}</b></div>
            <div className="de-xywh">
              <span>X <b>{frame.x}</b></span><span>Y <b>{frame.y}</b></span>
              <span>W <b>{frame.w}</b></span><span>H <b>{frame.h}</b></span>
            </div>
            <div className="de-export"><Icon name="cube" size={12} />导出到 Cocos 3.8</div>
          </aside>
        </div>
      </DemoWindow>
      {caption && <p className="demo-caption"><Icon name="cursor" size={13} />点击左侧图层树，或直接点击画面中的 UI 元素</p>}
    </div>
  );
}

/* ---------- 2. 图层名 → Cocos 节点 ---------- */

type MapRow = { ps: string; psIcon: IconName; group?: boolean; node?: string; comps: string[]; rule: string; code: string; part?: PartId };
const MAP_ROWS: MapRow[] = [
  { ps: "btn_get", psIcon: "image", node: "btn_get", comps: ["Sprite", "Button"], code: "btn_", rule: "图层名以 btn_ 开头时自动转为按钮：按下时带缩放反馈，并自动挂载点击回调。", part: "btn_get" },
  { ps: "btn_close", psIcon: "folder", group: true, node: "btn_close", comps: ["Button · 多状态切图"], code: "btn_ 图层组", rule: "按钮建为图层组时，组内的 normal、pressed、disabled 会自动绑定为状态图，按默认态尺寸对齐裁切，切换时不跳动。", part: "btn_close" },
  { ps: "sp_panel #24", psIcon: "image", node: "sp_panel", comps: ["Sprite · Sliced"], code: "#24", rule: "加上 #24 即自动设为九宫格，四边各留 24 像素；#20,30 表示上下留 20、左右留 30。", part: "sp_panel" },
  { ps: "gold_num @fnt=gold", psIcon: "text", node: "gold_num", comps: ["Label · BMFont"], code: "@fnt=gold", rule: "文字图层加上 @fnt=gold 后，会使用 fnt_gold 组中的单字切片生成位图字体，金币数字准确还原美术字效果。", part: "hud_gold" },
  { ps: "title", psIcon: "text", node: "title", comps: ["Label"], code: "普通文字图层", rule: "未加标记的文字图层直接转为 Label，字号、颜色、粗斜体、描边和阴影参数一并带入引擎。", part: "title" },
  { ps: "node_reward", psIcon: "folder", group: true, node: "node_reward", comps: ["Node"], code: "node_", rule: "node_ 开头时只保留坐标和宽高，在引擎中生成空节点，供程序挂载特效或动画。" },
  { ps: "ref_效果图", psIcon: "image", comps: [], code: "ref_ · tmp_ · //", rule: "参考图和临时草稿以 ref_、tmp_ 或 // 开头，可保留在 PSD 中，导出时自动过滤，不进入 Cocos。" },
];

export function LayerMapDemo() {
  const cycle = useCycle(MAP_ROWS.length, 3000);
  const row = MAP_ROWS[cycle.index]!;
  return (
    <div className="demo-map" ref={cycle.ref} {...cycle.hoverProps}>
      <div className="dm-cols">
        <div className="dm-panel">
          <div className="dm-head"><span className="dm-app ps">Ps</span>七日签到.psd</div>
          {MAP_ROWS.map((item, index) => (
            <button key={item.ps} className={`dm-row ${index === cycle.index ? "on" : ""}`} onClick={() => cycle.pick(index)}>
              <Icon name="eye" size={12} />
              <span className={`dm-thumb ${item.group ? "group" : ""}`}><Icon name={item.psIcon} size={11} /></span>
              <code>{item.ps}</code>
            </button>
          ))}
        </div>
        <div className="dm-arrows" aria-hidden="true">
          {MAP_ROWS.map((item, index) => <span key={item.ps} className={index === cycle.index ? "on" : ""}><Icon name="arrowRight" size={13} /></span>)}
        </div>
        <div className="dm-panel">
          <div className="dm-head"><span className="dm-app cc"><Icon name="cube" size={11} /></span>signin.prefab</div>
          {MAP_ROWS.map((item, index) => (
            <button key={item.ps} className={`dm-row ${index === cycle.index ? "on" : ""} ${item.node ? "" : "skip"}`} onClick={() => cycle.pick(index)}>
              {item.node ? (
                <>
                  <Icon name="cube" size={12} />
                  <span className="dm-node">{item.node}</span>
                  <span className="dm-comps">{item.comps.map((comp) => <em key={comp}>{comp}</em>)}</span>
                </>
              ) : (
                <span className="dm-skip"><Icon name="eyeOff" size={12} />自动跳过不导</span>
              )}
            </button>
          ))}
        </div>
      </div>
      <div className="dm-rule">
        <div className="dm-rule-text">
          <code>{row.code}</code>
          <p>{row.rule}</p>
        </div>
        <div className="dm-rule-art">
          {row.part ? <ArtStage selected={row.part} /> : <div className="dm-rule-empty"><Icon name={row.node ? "container" : "eyeOff"} size={18} /><span>{row.node ? "只占位置的纯空节点" : "不会出现在最终界面里"}</span></div>}
        </div>
      </div>
    </div>
  );
}

/* ---------- 3. 语义：同一个元素标成不同类型，Cocos 里挂的组件不同 ---------- */

const KINDS: Array<{ id: string; label: string; icon: IconName; comps: Array<[string, string]> }> = [
  { id: "image", label: "图片", icon: "image", comps: [["UITransform", "坐标、宽高、锚点"], ["Sprite", "渲染该切片；带九宫格标记时自动设为 Sliced 模式"]] },
  { id: "text", label: "文本", icon: "text", comps: [["UITransform", "坐标、宽高、锚点"], ["Label", "文本内容、字号、色值、对齐方式"], ["LabelOutline / Shadow", "PSD 文字带有描边或投影样式时自动添加"]] },
  { id: "button", label: "按钮", icon: "button", comps: [["UITransform", "坐标、宽高、锚点"], ["Sprite", "按钮底图渲染"], ["Button", "单张图默认按下缩放；包含状态图层组时自动切换状态图"], ["绑定点击回调事件", "附带示例交互脚本，运行时点击会在控制台输出日志"]] },
  { id: "container", label: "容器", icon: "container", comps: [["UITransform", "坐标、宽高、锚点"], ["Node", "仅用于归纳子节点层级，不挂载多余的渲染组件"]] },
];
const SEMANTIC_PARTS: Array<{ part: PartId; name: string; kind: string }> = [
  { part: "btn_get", name: "btn_get", kind: "button" },
  { part: "title", name: "title", kind: "text" },
  { part: "sp_panel", name: "sp_panel", kind: "image" },
  { part: "days", name: "days", kind: "container" },
  { part: "hud_gold", name: "gold_num", kind: "text" },
];

export function SemanticDemo() {
  const [part, setPart] = useState<PartId>("btn_get");
  const [kinds, setKinds] = useState<Record<string, string>>(() => Object.fromEntries(SEMANTIC_PARTS.map((item) => [item.part, item.kind])));
  const current = SEMANTIC_PARTS.find((item) => item.part === part) ?? SEMANTIC_PARTS[0]!;
  const kind = KINDS.find((item) => item.id === kinds[current.part]) ?? KINDS[0]!;
  return (
    <DemoWindow title="节点属性 · 组件语义" className="demo-semantic">
      <div className="ds-body">
        <div className="ds-canvas">
          <ArtStage
            selected={current.part}
            label={`${current.name} · ${kind.label}`}
            onPick={(picked) => SEMANTIC_PARTS.some((item) => item.part === picked) && setPart(picked)}
          />
          <div className="ds-chips">
            {SEMANTIC_PARTS.map((item) => <button key={item.part} className={item.part === current.part ? "on" : ""} onClick={() => setPart(item.part)}>{item.name}</button>)}
          </div>
        </div>
        <div className="ds-side">
          <span className="ds-label">手动标为</span>
          <div className="ds-seg">
            {KINDS.map((item) => (
              <button key={item.id} className={item.id === kind.id ? "on" : ""} onClick={() => setKinds((value) => ({ ...value, [current.part]: item.id }))}>
                <Icon name={item.icon} size={13} />{item.label}
              </button>
            ))}
          </div>
          <span className="ds-label">导入 Cocos 后自动挂载</span>
          <ul className="ds-comps" key={kind.id}>
            {kind.comps.map(([name, note]) => <li key={name}><strong>{name}</strong><span>{note}</span></li>)}
          </ul>
        </div>
      </div>
    </DemoWindow>
  );
}

/* ---------- 4. 再次导入：更新改过的，保留你加的 ---------- */

type TreeNode = { name: string; depth: number; tag?: "update" | "new" | "kept"; mine?: string; isNew?: boolean };
const TREE: TreeNode[] = [
  { name: "签到弹窗", depth: 0 },
  { name: "bg", depth: 1 },
  { name: "sp_panel", depth: 1 },
  { name: "title", depth: 1, tag: "update" },
  { name: "days", depth: 1 },
  { name: "btn_get", depth: 1, tag: "update" },
  { name: "RewardLogic", depth: 2, tag: "kept", mine: "程序挂的业务脚本" },
  { name: "btn_close", depth: 1 },
  { name: "fx_glow", depth: 1, tag: "kept", mine: "程序加的粒子节点" },
  { name: "tips", depth: 1, tag: "new", isNew: true },
];
const TAGS = { update: "已刷新", new: "新插入", kept: "完好保留" } as const;

export function ReimportDemo() {
  const [phase, setPhase] = useState<"before" | "running" | "after">("before");
  useEffect(() => {
    if (phase !== "running") return;
    const timer = window.setTimeout(() => setPhase("after"), 1300);
    return () => window.clearTimeout(timer);
  }, [phase]);
  const after = phase === "after";
  return (
    <div className="demo-reimport">
      <div className="dr-change">
        <div className="dr-change-head"><span className="dm-app ps">Ps</span>七日签到.psd<em>设计稿更新到第 2 版</em></div>
        <ul>
          <li><Icon name="image" size={13} /><span><code>btn_get</code> 领取按钮换了新底图</span></li>
          <li><Icon name="text" size={13} /><span><code>title</code> 标题字号从 42 改到 48</span></li>
          <li><Icon name="plus" size={13} /><span>PSD 里新加了 <code>tips</code> 底部规则说明文字</span></li>
        </ul>
        <button className="btn btn-primary wide" onClick={() => setPhase(after ? "before" : "running")} disabled={phase === "running"}>
          <Icon name={after ? "reset" : "upload"} size={15} />
          {phase === "running" ? "正在增量刷新…" : after ? "重播一遍" : "用同一个项目名再次导入"}
        </button>
        {phase === "running" && <div className="dr-progress"><i /></div>}
      </div>
      <DemoWindow title="Cocos Creator · signin.prefab" className="dr-tree">
        <div className="dr-nodes">
          {TREE.map((node) => {
            if (node.isNew && !after) return null;
            const tag = after ? node.tag : node.mine ? "kept" : undefined;
            return (
              <div key={node.name} className={`dr-node ${after && node.tag ? `t-${node.tag}` : ""} ${after && !node.tag && node.depth > 0 ? "same" : ""}`} style={{ paddingLeft: 12 + node.depth * 18 }}>
                <Icon name={node.depth === 0 ? "container" : node.name === "RewardLogic" ? "note" : "cube"} size={12} />
                <span className="dr-name">{node.name}</span>
                {node.mine && <span className="dr-mine">{node.mine}</span>}
                {tag && (after || node.mine) && <em className={`dr-tag t-${tag}`}>{after ? TAGS[tag] : "程序加的"}</em>}
              </div>
            );
          })}
        </div>
        <div className={`dr-foot ${after ? "show" : ""}`}>
          {after ? <><Icon name="check" size={13} />更新 2 处 · 新增 1 处 · 保留 2 处 · Prefab 的 UUID 保持不变</> : <><Icon name="info" size={13} />RewardLogic 脚本和 fx_glow 粒子是在 Cocos 中后加的，重新导入后完整保留</>}
        </div>
      </DemoWindow>
    </div>
  );
}

/* ---------- 5. 换皮：前后对比 + 写回哪些图 ---------- */

const RESKIN_TARGETS: ArtTheme[] = ["festival", "ocean", "night"];
const SKIN_FILES: Array<[string, string]> = [
  ["bg.png", "整张背景图"],
  ["sp_panel.png", "九宫格底板，四角保形"],
  ["title_ribbon.png", "整张装饰图"],
  ["card_day.png", "九宫格奖励底框"],
  ["btn_get.png", "主按钮底图"],
  ["btn_close.png", "关闭按钮图标"],
];

export function ReskinDemo({ compact = false }: { compact?: boolean }) {
  const [target, setTarget] = useState<ArtTheme>("festival");
  return (
    <div className={`demo-reskin ${compact ? "compact" : ""}`}>
      <div className="drs-bar">
        <span className="drs-label">切换皮肤主题</span>
        {RESKIN_TARGETS.map((theme) => (
          <button key={theme} className={`drs-chip ${theme === target ? "on" : ""}`} onClick={() => setTarget(theme)}>
            <span className="drs-swatch" style={{ background: `linear-gradient(135deg, ${THEMES[theme].palette.panel[0]}, ${THEMES[theme].palette.rim[1]})` }} />
            {THEMES[theme].label}
          </button>
        ))}
        <span className="drs-uuid"><Icon name="shield" size={12} />UUID 保持不变</span>
      </div>
      <ArtCompare className="drs-compare" left="原版皮肤" right={THEMES[target].label}
        before={<ArtStage theme="violet" />} after={<ArtStage theme={target} className="drs-new" />}
      />
      {!compact && (
        <div className="drs-files">
          {SKIN_FILES.map(([name, kind]) => (
            <div key={name} className="drs-file">
              <span className="drs-thumb" style={{ background: `linear-gradient(135deg, ${THEMES[target].palette.panel[0]}, ${THEMES[target].palette.rim[0]})` }} />
              <div><strong>{name}</strong><span>{kind}</span></div>
              <em><Icon name="check" size={11} />原地写回</em>
            </div>
          ))}
          <div className="drs-file note"><Icon name="text" size={14} /><div><strong>七日签到、第 1 天…</strong><span>文字是 Label 组件，不在换皮范围内</span></div><em className="muted">原封不动</em></div>
        </div>
      )}
    </div>
  );
}

/* ---------- 6. 网页里换图：点部件，挑一张替换 ---------- */

type SwapOption = { label: string; palette: Partial<Palette>; swatch: string };
const SWAPS: Partial<Record<PartId, { name: string; options: SwapOption[] }>> = {
  btn_get: {
    name: "btn_get.png",
    options: [
      { label: "森系绿", palette: {}, swatch: "linear-gradient(#86e86e, #2ea34b)" },
      { label: "流光金", palette: { button: ["#ffe27a", "#f0a018"], buttonDark: "#8f4d06" }, swatch: "linear-gradient(#ffe27a, #f0a018)" },
      { label: "冰川蓝", palette: { button: ["#7ccaff", "#2f7be0"], buttonDark: "#1a3f8a" }, swatch: "linear-gradient(#7ccaff, #2f7be0)" },
      { label: "樱花粉", palette: { button: ["#ffa3c8", "#e2457f"], buttonDark: "#86153f" }, swatch: "linear-gradient(#ffa3c8, #e2457f)" },
    ],
  },
  btn_close: {
    name: "btn_close.png",
    options: [
      { label: "庆典红", palette: {}, swatch: "radial-gradient(circle at 40% 35%, #ff7272, #c62a3b)" },
      { label: "暗铁灰", palette: { close: ["#c9c4d6", "#6e6880"], closeDark: "#2f2b3a" }, swatch: "radial-gradient(circle at 40% 35%, #c9c4d6, #6e6880)" },
      { label: "星夜紫", palette: { close: ["#c59bff", "#7a45d8"], closeDark: "#36186e" }, swatch: "radial-gradient(circle at 40% 35%, #c59bff, #7a45d8)" },
    ],
  },
  sp_panel: {
    name: "sp_panel.png",
    options: [
      { label: "描金边框", palette: {}, swatch: "linear-gradient(#ffe9a8, #dc9a32)" },
      { label: "秘银边框", palette: { rim: ["#ffffff", "#9aa4b8"], rimDark: "#3d4458" }, swatch: "linear-gradient(#ffffff, #9aa4b8)" },
      { label: "玫瑰金框", palette: { rim: ["#ffd9cc", "#d9806a"], rimDark: "#6e2c1e" }, swatch: "linear-gradient(#ffd9cc, #d9806a)" },
    ],
  },
};

export function WebSwapDemo() {
  const [part, setPart] = useState<PartId>("btn_get");
  const [chosen, setChosen] = useState<Partial<Record<PartId, number>>>({});
  const palette = Object.assign({}, ...Object.entries(chosen).map(([id, index]) => SWAPS[id as PartId]?.options[index ?? 0]?.palette ?? {})) as Partial<Palette>;
  const swap = SWAPS[part];
  const changed = Object.values(chosen).filter((index) => index && index > 0).length;
  return (
    <DemoWindow title="网页换皮模式 · signin_换皮" extra={<span className="demo-saved muted">{changed > 0 ? `已替换 ${changed} 张图` : "暂未换图"}</span>} className="demo-swap">
      <div className="dw-body">
        <ArtStage palette={palette} selected={part} label={swap?.name} onPick={(picked) => SWAPS[picked] && setPart(picked)} />
        <div className="dw-tray">
          <div className="dw-parts">
            {(Object.keys(SWAPS) as PartId[]).map((id) => <button key={id} className={id === part ? "on" : ""} onClick={() => setPart(id)}>{SWAPS[id]!.name}</button>)}
          </div>
          <div className="dw-options">
            {swap?.options.map((option, index) => (
              <button key={option.label} className={(chosen[part] ?? 0) === index ? "on" : ""} onClick={() => setChosen((value) => ({ ...value, [part]: index }))}>
                <span className="dw-swatch" style={{ background: option.swatch }} />
                {option.label}{index === 0 && <em>原版切片</em>}
              </button>
            ))}
          </div>
          <div className="dw-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => setChosen({})}><Icon name="reset" size={13} />还原初始皮</button>
            <span className="btn btn-primary btn-sm"><Icon name="download" size={13} />打包导出换皮 .zip</span>
          </div>
        </div>
      </div>
    </DemoWindow>
  );
}

/* ---------- 7. 九宫格：拉宽时四角不变形 ---------- */

export function NineSliceDemo() {
  const [width, setWidth] = useState(420);
  const [mode, setMode] = useState<"slice" | "stretch">("slice");
  const base = 200;
  const height = 150;
  const corner = 30;
  const x = (600 - width) / 2;
  const y = 45;
  const frame = (w: number) => (
    <g>
      <rect x={0} y={6} width={w} height={height} rx={corner} fill="#5a3410" opacity={0.35} />
      <rect x={0} y={0} width={w} height={height} rx={corner} fill="url(#ns-rim)" stroke="#7a4b12" strokeWidth={3} />
      <rect x={11} y={11} width={w - 22} height={height - 22} rx={corner - 9} fill="url(#ns-fill)" stroke="#7a4b12" strokeWidth={2.5} />
      <rect x={6} y={4} width={w - 12} height={height * 0.28} rx={corner - 6} fill="#fff" opacity={0.2} />
      {[[18, 18], [w - 18, 18], [18, height - 18], [w - 18, height - 18]].map(([cx, cy]) => (
        <g key={`${cx}-${cy}`}>
          <circle cx={cx} cy={cy} r={8} fill="url(#ns-gem)" stroke="#7a4b12" strokeWidth={2} />
          <circle cx={(cx ?? 0) - 2.5} cy={(cy ?? 0) - 2.5} r={2.4} fill="#fff" opacity={0.8} />
        </g>
      ))}
    </g>
  );
  return (
    <DemoWindow title="sp_panel.png · 九宫格 #30" className="demo-nine">
      <div className="dn-stage">
        <svg viewBox="0 0 600 240" role="img" aria-label="九宫格拉伸效果对比演示">
          <defs>
            <linearGradient id="ns-rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffe9a8" /><stop offset="1" stopColor="#dc9a32" /></linearGradient>
            <linearGradient id="ns-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7048b8" /><stop offset="1" stopColor="#3a226f" /></linearGradient>
            <radialGradient id="ns-gem" cx="0.4" cy="0.35" r="0.7"><stop offset="0" stopColor="#ffd76e" /><stop offset="1" stopColor="#ff8f3d" /></radialGradient>
          </defs>
          {mode === "slice" ? (
            <g transform={`translate(${x} ${y})`}>
              {frame(width)}
              <g stroke="#ffffff" strokeOpacity={0.85} strokeDasharray="5 5" strokeWidth={1.5}>
                <path d={`M${corner} -14V${height + 14}M${width - corner} -14V${height + 14}M-14 ${corner}H${width + 14}M-14 ${height - corner}H${width + 14}`} />
              </g>
            </g>
          ) : (
            <g transform={`translate(${x} ${y}) scale(${width / base} 1)`}>{frame(base)}</g>
          )}
        </svg>
      </div>
      <div className="dn-controls">
        <div className="segmented">
          <button className={mode === "slice" ? "on" : ""} onClick={() => setMode("slice")}>开启九宫格（Sliced）</button>
          <button className={mode === "stretch" ? "on" : ""} onClick={() => setMode("stretch")}>直接拉伸（Simple）</button>
        </div>
        <label className="dn-slider">
          <span>拖动拉宽面板</span>
          <input type="range" min={180} max={560} value={width} onChange={(event) => setWidth(Number(event.target.value))} />
          <b>{width}</b>
        </label>
      </div>
      <p className="dn-note">{mode === "slice" ? "四个圆角和宝石装饰保持原尺寸，只拉伸中间区域和四条边。后续换皮写回时，四角同样保持不变。" : "整张图被一起拉宽：四角的圆弧和宝石装饰都被拉伸变形。"}</p>
    </DemoWindow>
  );
}
