import { memo, useState, type Dispatch, type SetStateAction } from "react";
import { NumberScrubber } from "@ui";
import { syncProjectScenes, type CanvasMode, type StudioProject, type UiNode } from "../model";
import { DropdownButton, IconRow } from "../shell/Menu";
import { EXPORT_ITEMS, type CommandId, type Handlers } from "../shell/commands";
import { getTargetEngineMeta, TARGET_ENGINES, type TargetEngineId } from "../shell/prefs";
import { Section } from "../ui/chrome";
import { Icon, type IconName } from "../ui/Icon";

/** 属性页底部：导入引擎后的原生组件挂载预览（即将支持，AUDIT-UX-04）。 */
export const CocosComponents = memo(function CocosComponents() {
  const rows: Array<{ icon: IconName; title: string; body: string }> = [
    { icon: "anchor", title: "对齐（Widget）", body: "贴边、居中，适配不同屏幕" },
    { icon: "template", title: "布局（Layout）", body: "子节点横排、竖排或网格排列" },
    { icon: "globe", title: "多语言", body: "文字按 key 从语言表里取" },
    { icon: "lock", title: "遮罩（Mask）", body: "只显示节点范围内的内容" },
  ];
  return (
    <Section title="引擎组件" hint="即将支持">
      <p className="panel-note">原生组件配置即将支持，当前仅作预览展示，暂不写入导出。</p>
      <div className="comp-list">
        {rows.map((row) => (
          <div key={row.title} className="comp-row">
            <span className="comp-icon"><Icon name={row.icon} size={15} /></span>
            <div className="comp-text"><strong>{row.title}</strong><span>{row.body}</span></div>
            <button type="button" className="btn btn-ghost btn-sm" disabled title="即将支持">即将支持</button>
          </div>
        ))}
      </div>
    </Section>
  );
});

/** “交互”页（预览态）：点击事件、动效、音效（AUDIT-UX-04，明确标为即将支持并禁用，避免用户误以为已保存/导出）。 */
export const InteractPanel = memo(function InteractPanel({ node }: { node: UiNode }) {
  const isButton = node.kind === "button";
  return (
    <div className="inspector">
      <div className="insp-note">交互事件、动效与音效配置即将支持：当前页面仅作功能预览，不会写入项目或导出到引擎。</div>
      <Section title="点击事件" hint="即将支持">
        <p className="panel-note">
          {isButton
            ? "当前为按钮节点：导出到 Cocos / Unity / Godot / Unreal 时会自动挂载基础 Button 组件，自定义回调绑定即将支持。"
            : "把语义改成“按钮”后将支持配置点击事件（即将支持）。"}
        </p>
        <button type="button" className="btn btn-ghost btn-sm wide" disabled title="即将支持"><Icon name="plus" size={14} />添加事件（即将支持）</button>
      </Section>
      <Section title="动效" hint="即将支持">
        <div className="prop-row">
          <span className="prop-label">出现</span>
          <select className="select" value="none" disabled aria-label="出现动效">
            <option value="none">无（即将支持）</option>
          </select>
          <button type="button" className="icon-btn" disabled title="即将支持" aria-label="预览动效"><Icon name="play" size={14} /></button>
        </div>
        <div className="prop-row">
          <span className="prop-label">按下</span>
          <select className="select" value={isButton ? "scale" : "none"} disabled aria-label="按下反馈">
            <option value={isButton ? "scale" : "none"}>{isButton ? "默认缩放（即将支持自定义）" : "无"}</option>
          </select>
          <span />
        </div>
      </Section>
      <Section title="音效" hint="即将支持">
        <div className="prop-row">
          <span className="prop-label">点击</span>
          <select className="select" value="none" disabled aria-label="点击音效">
            <option value="none">无（即将支持）</option>
          </select>
          <button type="button" className="icon-btn" disabled title="即将支持" aria-label="试听音效"><Icon name="play" size={14} /></button>
        </div>
      </Section>
    </div>
  );
});

/** “导出”页：这个节点的切图 + 整个项目导出（跟随当前目标引擎，支持 5 大引擎切换）。 */
export const ExportPanel = memo(function ExportPanel({
  node,
  handlers,
  onExportSlice,
  targetEngine = "cocos3",
  onTargetEngine,
  frames,
  exportFrameId = "",
  onSelectExportFrame,
}: {
  node?: UiNode;
  handlers: Handlers;
  onExportSlice: (format: "png" | "webp" | "jpg", scale: number) => void;
  targetEngine?: TargetEngineId;
  onTargetEngine?: (next: TargetEngineId) => void;
  frames?: UiNode[];
  exportFrameId?: string;
  onSelectExportFrame?: (id: string) => void;
}) {
  const [format, setFormat] = useState<"png" | "webp" | "jpg">("png");
  const [scale, setScale] = useState("1");
  const engineMeta = getTargetEngineMeta(targetEngine);
  const selectedFrame = frames?.find(frame => frame.id === exportFrameId);
  return (
    <div className="inspector">
      {node && (
        <Section title="切图" hint={node.name}>
          <div className="prop-row two">
            <span className="prop-label">格式</span>
            <div className="segmented">
              {(["png", "webp", "jpg"] as const).map((value) => <button key={value} className={format === value ? "on" : ""} onClick={() => setFormat(value)}>{value.toUpperCase()}</button>)}
            </div>
          </div>
          <div className="prop-row two">
            <span className="prop-label">倍率</span>
            <div className="segmented">
              {["1", "2", "3"].map((value) => <button key={value} className={scale === value ? "on" : ""} onClick={() => setScale(value)}>{value}×</button>)}
            </div>
          </div>
          <button className="btn btn-ghost btn-sm wide" onClick={() => onExportSlice(format, Number(scale))}><Icon name="download" size={14} />导出这个节点</button>
        </Section>
      )}
      <Section title="整个项目">
        {frames && (frames.length > 0 || exportFrameId) && onSelectExportFrame && (
          <label className="prop-row stacked" style={{ marginBottom: 8 }}>
            <span className="prop-label">导出画板</span>
            <select
              className="select"
              value={exportFrameId}
              aria-label="选择导出画板"
              title={selectedFrame ? `${selectedFrame.name} · 只打包该画板及它引用的素材` : "指定画板只打包该画板及它引用的素材。自动识别保留项目资源。"}
              onChange={(event) => onSelectExportFrame(event.target.value)}
            >
              <option value="">自动识别（保留项目资源）</option>
              {exportFrameId && !selectedFrame && (
                <option value={exportFrameId} disabled>请重选画板</option>
              )}
              {frames.map((frameNode, index) => (
                <option key={frameNode.id} value={frameNode.id}>
                  {frames.length > 1 && `${index + 1}. `}
                  {Math.round(frameNode.frame.width)}×{Math.round(frameNode.frame.height)} · {frameNode.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {onTargetEngine && (
          <label className="prop-row stacked" style={{ marginBottom: 8 }}>
            <span className="prop-label">目标引擎</span>
            <select
              className="select"
              value={targetEngine}
              aria-label="目标导出引擎"
              onChange={(event) => onTargetEngine(event.target.value as TargetEngineId)}
            >
              {TARGET_ENGINES.map((engine) => (
                <option key={engine.id} value={engine.id}>{engine.label}</option>
              ))}
            </select>
          </label>
        )}
        <button className="btn btn-primary wide" onClick={handlers[engineMeta.exportCommand]}><Icon name="cube" size={15} />{engineMeta.exportPackageLabel}</button>
        <div className="export-more">
          <DropdownButton label="导出到其他引擎 / 格式" icon="download" items={EXPORT_ITEMS.filter((id) => id !== engineMeta.exportCommand && id !== "-")} handlers={handlers} align="end" hints={false} />
        </div>
        <p className="panel-note">{engineMeta.exportNote}</p>
      </Section>
    </div>
  );
});

const MIN_CANVAS_SIDE = 64;
const MAX_CANVAS_SIDE = 8192;

export const CANVAS_PANEL_PRESETS: Array<{ label: string; width: number; height: number }> = [
  { label: "横屏 720p", width: 1280, height: 720 },
  { label: "横屏 1080p", width: 1920, height: 1080 },
  { label: "竖屏 720p", width: 720, height: 1280 },
  { label: "小游戏竖屏", width: 750, height: 1334 },
  { label: "竖屏 1080p", width: 1080, height: 1920 },
  { label: "宽屏手游", width: 1136, height: 640 },
  { label: "经典平板", width: 1024, height: 768 },
  { label: "高清平板", width: 2048, height: 1536 },
];

export function matchCanvasPresetKey(width: number, height: number): string {
  const key = `${width}x${height}`;
  return CANVAS_PANEL_PRESETS.some((preset) => `${preset.width}x${preset.height}` === key) ? key : "custom";
}

export function swapCanvasDimensions(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.min(MAX_CANVAS_SIDE, Math.max(MIN_CANVAS_SIDE, Math.round(height))),
    height: Math.min(MAX_CANVAS_SIDE, Math.max(MIN_CANVAS_SIDE, Math.round(width))),
  };
}

/** 没选中节点时：画布和项目信息。支持动态显示当前激活场景名、分辨率预设、宽高互换与多目标引擎切换（AUDIT-UX-09）。 */
export const CanvasPanel = memo(function CanvasPanel({
  project,
  setProject,
  imageCount,
  nodeCount,
  sceneName,
  onResizeCanvas,
  onAddFrame,
  onSetCanvasMode,
  onBeginEdit,
  onEndEdit,
  targetEngine = "cocos3",
  onTargetEngine,
}: {
  project: StudioProject;
  setProject: Dispatch<SetStateAction<StudioProject | undefined>>;
  imageCount: number;
  nodeCount: number;
  handlers: Handlers;
  sceneName?: string;
  onResizeCanvas?: (width: number, height: number) => void;
  onAddFrame?: (width: number, height: number, label?: string) => void;
  onSetCanvasMode?: (mode: CanvasMode) => void;
  onBeginEdit?: () => void;
  onEndEdit?: () => void;
  targetEngine?: TargetEngineId;
  onTargetEngine?: (next: TargetEngineId) => void;
}) {
  const isFreeform = project.canvasMode === "freeform";
  const color = /^#[0-9a-fA-F]{6}$/.test(project.canvas.backgroundColor) ? project.canvas.backgroundColor : "#1f2937";
  const syncedScenes = sceneName ? undefined : syncProjectScenes(project);
  const resolvedSceneName = sceneName ?? syncedScenes?.scenes.find((scene) => scene.id === syncedScenes.activeSceneId)?.name ?? "主场景";
  const engineMeta = getTargetEngineMeta(targetEngine);
  const dimension = { min: MIN_CANVAS_SIDE, max: MAX_CANVAS_SIDE, integer: true, onBeginEdit, onEndEdit };

  const applyCanvasSize = (width: number, height: number) => {
    if (onResizeCanvas) {
      onResizeCanvas(width, height);
      return;
    }
    setProject((current) => {
      if (!current) return current;
      const canvas = { ...current.canvas, width, height };
      const root = { ...current.root, frame: { ...current.root.frame, x: 0, y: 0, width, height } };
      const next: StudioProject = { ...current, canvas, root };
      return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
    });
  };

  const handleSwapOrientation = () => {
    const swapped = swapCanvasDimensions(project.canvas.width, project.canvas.height);
    if (swapped.width !== project.canvas.width || swapped.height !== project.canvas.height) {
      applyCanvasSize(swapped.width, swapped.height);
    }
  };

  const matchedPreset = matchCanvasPresetKey(project.canvas.width, project.canvas.height);

  return (
    <div className="inspector">
      <div className="insp-head">
        <span className="insp-kind k-container"><Icon name={isFreeform ? "frame" : "scene"} size={17} /></span>
        <div className="insp-title">
          <div className="skin-path">{resolvedSceneName}</div>
          <div className="muted">
            {isFreeform ? "无限自由画布：可任意拖入图片，或放入多尺寸画板" : "点画布上的元素或左边的图层来编辑"}
          </div>
        </div>
      </div>
      <Section title="画布" hint={isFreeform ? "无限白板" : `${project.canvas.width} × ${project.canvas.height}`}>
        {onSetCanvasMode && (
          <div className="prop-row two" style={{ marginBottom: 8 }}>
            <span className="prop-label">模式</span>
            <div className="segmented" role="group" aria-label="画布模式">
              <button type="button" className={isFreeform ? "on" : ""} onClick={() => onSetCanvasMode("freeform")}>无限画布</button>
              <button type="button" className={!isFreeform ? "on" : ""} onClick={() => onSetCanvasMode("fixed")}>固定画板</button>
            </div>
          </div>
        )}
        {onAddFrame && (
          <>
            <div className="ed-canvas-preset-grid">
              {CANVAS_PANEL_PRESETS.slice(0, 6).map((preset) => (
                <button
                  key={`${preset.label}-${preset.width}x${preset.height}`}
                  type="button"
                  className="ed-canvas-preset-pill"
                  onClick={() => onAddFrame(preset.width, preset.height, preset.label)}
                >
                  <strong>{preset.label}</strong>
                  <span>{preset.width}×{preset.height}</span>
                </button>
              ))}
            </div>
          </>
        )}
        <div className="prop-row two" style={{ marginBottom: 8 }}>
          <span className="prop-label">预设</span>
          <select
            className="select"
            aria-label="画布分辨率预设"
            value={matchedPreset}
            onChange={(event) => {
              const [w, h] = event.target.value.split("x").map(Number);
              if (w && h) applyCanvasSize(w, h);
            }}
          >
            {CANVAS_PANEL_PRESETS.map((preset) => (
              <option key={`${preset.width}x${preset.height}`} value={`${preset.width}x${preset.height}`}>
                {preset.label} · {preset.width}×{preset.height}
              </option>
            ))}
            <option value="custom" disabled>
              自定义 · {project.canvas.width}×{project.canvas.height}
            </option>
          </select>
        </div>
        <div className="canvas-size-row" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)", gap: 6, alignItems: "center", marginBottom: 8 }}>
          <NumberScrubber prefix="W" label="画布宽度" value={project.canvas.width} {...dimension}
            onChange={(width) => applyCanvasSize(width, project.canvas.height)} />
          <button
            type="button"
            className="icon-btn"
            aria-label="互换宽高（横竖屏切换）"
            title="互换宽高（W ↔ H）"
            disabled={project.canvas.width === project.canvas.height}
            onClick={handleSwapOrientation}
          >
            <Icon name="swap" size={14} />
          </button>
          <NumberScrubber prefix="H" label="画布高度" value={project.canvas.height} {...dimension}
            onChange={(height) => applyCanvasSize(project.canvas.width, height)} />
        </div>
        {onAddFrame && (
          <button
            type="button"
            className="btn btn-primary btn-sm wide"
            style={{ marginBottom: 10 }}
            onClick={() => onAddFrame(project.canvas.width, project.canvas.height)}
          >
            <Icon name="frame" size={14} />放入 {project.canvas.width}×{project.canvas.height} 画板（Frame）
          </button>
        )}
        {!isFreeform && (
          <div className="prop-row">
            <span className="prop-label">背景色</span>
            <label className="color-field" title="画布背景色">
              <input
                type="color"
                value={color}
                onChange={(event) =>
                  setProject((current) => {
                    if (!current) return current;
                    const next: StudioProject = { ...current, canvas: { ...current.canvas, backgroundColor: event.target.value } };
                    return current.scenes ? { ...next, ...syncProjectScenes(next) } : next;
                  })
                }
              />
              <span>{color.toUpperCase()}</span>
            </label>
            <span />
          </div>
        )}
      </Section>
      <Section title="项目">
        {onTargetEngine && (
          <div className="prop-row" style={{ marginBottom: 8 }}>
            <span className="prop-label">目标引擎</span>
            <select
              className="select"
              value={targetEngine}
              aria-label="项目目标引擎"
              onChange={(event) => onTargetEngine(event.target.value as TargetEngineId)}
            >
              {TARGET_ENGINES.map((engine) => (
                <option key={engine.id} value={engine.id}>{engine.label}</option>
              ))}
            </select>
            <span />
          </div>
        )}
        <ul className="cocos-list">
          <li><span className="cocos-icon"><Icon name="layers" size={13} /></span><span className="cocos-label">节点</span><span className="cocos-value">{nodeCount}</span></li>
          <li><span className="cocos-icon"><Icon name="image" size={13} /></span><span className="cocos-label">图片</span><span className="cocos-value">{imageCount}</span></li>
          <li><span className="cocos-icon"><Icon name="cube" size={13} /></span><span className="cocos-label">{engineMeta.dirLabel}</span><span className="cocos-value">{engineMeta.dirHint(project.name)}</span></li>
        </ul>
      </Section>
      <div className="insp-note">拖角改大小，方向键微调（Shift 一次 10 像素），Ctrl + K 搜索全部功能。</div>
    </div>
  );
});

const MULTI_ALIGN: CommandId[] = ["object.alignLeft", "object.alignCenter", "object.alignRight", "object.alignTop", "object.alignMiddle", "object.alignBottom"];

const MultiNodeRow = memo(function MultiNodeRow({ node }: { node: UiNode }) {
  return (
    <li>
      <Icon name={node.kind === "text" ? "text" : node.kind === "button" ? "button" : node.kind === "container" ? "container" : "image"} size={13} />
      {node.name}
    </li>
  );
});

/** 选了多个节点时的属性页：对齐、分布、编组。 */
export const MultiPanel = memo(function MultiPanel({ nodes, handlers }: { nodes: UiNode[]; handlers: Handlers }) {
  return (
    <div className="inspector">
      <div className="insp-head">
        <span className="insp-kind k-container"><Icon name="layers" size={17} /></span>
        <div className="insp-title">
          <div className="skin-path">已选 {nodes.length} 个节点</div>
          <div className="muted">Shift 点选加减，空白处拖动框选</div>
        </div>
      </div>
      <Section title="对齐" hint="按它们合起来的范围">
        <IconRow ids={MULTI_ALIGN} handlers={handlers} />
      </Section>
      <Section title="分布" hint="选 3 个以上">
        <div className="multi-actions">
          <button className="btn btn-ghost btn-sm" onClick={handlers["object.distributeH"]} disabled={nodes.length < 3}><Icon name="distributeH" size={14} />水平等距</button>
          <button className="btn btn-ghost btn-sm" onClick={handlers["object.distributeV"]} disabled={nodes.length < 3}><Icon name="distributeV" size={14} />垂直等距</button>
        </div>
      </Section>
      <Section title="整理">
        <div className="multi-actions">
          <button className="btn btn-primary btn-sm" onClick={handlers["object.group"]}><Icon name="container" size={14} />编组</button>
          <button className="btn btn-ghost btn-sm" onClick={handlers["edit.duplicate"]}><Icon name="copy" size={14} />创建副本</button>
          <button className="btn btn-ghost btn-sm" onClick={handlers["object.toggleVisible"]}><Icon name="eye" size={14} />显示 / 隐藏</button>
          <button className="btn btn-ghost btn-sm danger" onClick={handlers["edit.delete"]}><Icon name="trash" size={14} />删除</button>
        </div>
      </Section>
      <Section title="选中的节点">
        <ul className="multi-list">
          {nodes.map((node) => <MultiNodeRow key={node.id} node={node} />)}
        </ul>
      </Section>
    </div>
  );
});
