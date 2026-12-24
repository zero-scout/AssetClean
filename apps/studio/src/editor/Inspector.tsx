import type { CSSProperties } from "react";
import { NumberScrubber } from "@ui";
import { DEFAULT_TEXT_STYLE, patchNodeTextStyle, type AnimationLoopMode, type NodeKind, type NodeUpdate, type Rect, type StudioAnimation, type StudioAsset, type StudioFrameMeta, type UiNode } from "../model";
import { ALIGN_ITEMS, type Handlers } from "../shell/commands";
import { IconRow } from "../shell/Menu";
import { Section } from "../ui/chrome";
import { Icon, type IconName } from "../ui/Icon";
import { CANVAS_PANEL_PRESETS, CocosComponents, matchCanvasPresetKey, swapCanvasDimensions } from "./panels";
import { KINDS, kindIcon } from "./useEditorDocument";

export function Inspector({
  node,
  assetsById,
  targetEngineLabel = "Cocos 3.x",
  locked,
  lockedByAncestor,
  onToggleLock,
  onUpdate,
  frameMeta,
  onUpdateFrameMeta,
  onBeginEdit,
  onEndEdit,
  handlers,
  animations,
  boundAnimationId,
  animPlaying,
  onToggleAnimPlay,
  onBindAnimation,
  onUpdateAnimation,
  onExportAnimation,
  onOpenFramesStudio,
}: {
  node: UiNode;
  assetsById: Map<string, StudioAsset>;
  targetEngineLabel?: string;
  locked: boolean;
  lockedByAncestor: boolean;
  onToggleLock: () => void;
  onUpdate: (update: NodeUpdate) => void;
  frameMeta?: StudioFrameMeta;
  onUpdateFrameMeta?: (patch: Partial<StudioFrameMeta>) => void;
  onBeginEdit: () => void;
  onEndEdit: () => void;
  handlers: Handlers;
  animations: StudioAnimation[];
  boundAnimationId?: string;
  animPlaying: boolean;
  onToggleAnimPlay: () => void;
  onBindAnimation: (animId: string | undefined) => void;
  onUpdateAnimation: (id: string, update: Partial<Pick<StudioAnimation, "name" | "fps" | "loop">>) => void;
  onExportAnimation: (anim: StudioAnimation) => void;
  onOpenFramesStudio: () => void;
}) {
  const style = node.textStyle ?? DEFAULT_TEXT_STYLE;
  const acceptsText = node.kind === "text" || node.kind === "button";
  const isLocked = locked || lockedByAncestor;
  const isFrame = Boolean(frameMeta);
  const boundAnim = boundAnimationId ? animations.find((item) => item.id === boundAnimationId) : undefined;
  const supportsAnim = node.kind === "image" || node.kind === "button" || Boolean(boundAnim);
  const numericEdit = { onBeginEdit, onEndEdit, disabled: isLocked };
  const matchedFramePreset = isFrame ? matchCanvasPresetKey(node.frame.width, node.frame.height) : "custom";

  function changeKind(kind: NodeKind) {
    const nextAcceptsText = kind === "text" || kind === "button";
    const acceptsVisualAsset = kind === "image" || kind === "button";
    onUpdate((current) => ({
      kind,
      // UIIR 只允许 image/button 持有视觉资源；切成 text/container 时必须显式清理。
      assetId: acceptsVisualAsset ? current.assetId : undefined,
      text: nextAcceptsText ? current.text || (kind === "button" ? "按钮" : "标题文字") : undefined,
      textStyle: nextAcceptsText ? current.textStyle ?? { ...DEFAULT_TEXT_STYLE } : undefined,
    }));
  }

  function updateFrame(field: keyof Rect, value: number) {
    onUpdate((current) => ({ frame: { ...current.frame, [field]: value } }));
  }

  return (
    <div className="inspector">
      <div className="insp-head">
        <span className={`insp-kind k-${node.kind} ${isFrame ? "k-frame" : ""}`}><Icon name={isFrame ? "frame" : kindIcon(node.kind)} size={17} /></span>
        <input className="insp-name" value={node.name} disabled={isLocked} onChange={(event) => onUpdate({ name: event.target.value })} aria-label="节点名称" spellCheck={false} />
      </div>

      {isFrame && frameMeta && (
        <Section title="画板规格（Frame）" hint={`${Math.round(node.frame.width)} × ${Math.round(node.frame.height)}`}>
          <div className="frame-preset">
            <span className="prop-label">预设</span>
            <select
              className="select"
              aria-label="画板预设分辨率"
              value={matchedFramePreset}
              disabled={isLocked}
              onChange={(event) => {
                const [w, h] = event.target.value.split("x").map(Number);
                if (w && h) onUpdate((current) => ({ frame: { ...current.frame, width: w, height: h } }));
              }}
            >
              {CANVAS_PANEL_PRESETS.map((preset) => (
                <option key={`${preset.width}x${preset.height}`} value={`${preset.width}x${preset.height}`}>
                  {preset.label} · {preset.width}×{preset.height}
                </option>
              ))}
              <option value="custom" disabled>
                自定义 · {Math.round(node.frame.width)}×{Math.round(node.frame.height)}
              </option>
            </select>
            <button
              type="button"
              className="icon-btn"
              title="互换宽高（横竖屏）"
              aria-label="互换画板宽高"
              disabled={isLocked || node.frame.width === node.frame.height}
              onClick={() => {
                const swapped = swapCanvasDimensions(node.frame.width, node.frame.height);
                onUpdate((current) => ({ frame: { ...current.frame, width: swapped.width, height: swapped.height } }));
              }}
            >
              <Icon name="swap" size={14} />
            </button>
          </div>
          {onUpdateFrameMeta && (
            <>
              <div className="prop-row" style={{ marginBottom: 8 }}>
                <span className="prop-label">背景色</span>
                <label className="color-field" title="画板背景色">
                  <input
                    type="color"
                    value={normalizeColor(frameMeta.backgroundColor)}
                    disabled={isLocked || frameMeta.transparent}
                    onChange={(event) => onUpdateFrameMeta({ backgroundColor: event.target.value, transparent: false })}
                  />
                  <span>{frameMeta.transparent ? "TRANSPARENT" : normalizeColor(frameMeta.backgroundColor).toUpperCase()}</span>
                </label>
                <span />
              </div>
              <div className="prop-row">
                <span className="prop-label">透明底</span>
                <button
                  type="button"
                  className={`switch ${frameMeta.transparent ? "on" : ""}`}
                  role="switch"
                  aria-checked={Boolean(frameMeta.transparent)}
                  aria-label="画板透明背景"
                  disabled={isLocked}
                  onClick={() => onUpdateFrameMeta({ transparent: !frameMeta.transparent })}
                >
                  <span />
                </button>
                <span className="prop-value">{frameMeta.transparent ? "棋盘透底" : "实色背景"}</span>
              </div>
            </>
          )}
        </Section>
      )}

      <div className="align-bar">
        <IconRow ids={ALIGN_ITEMS} handlers={handlers} />
      </div>

      <Section title="语义" hint={`导入 ${targetEngineLabel} 后挂什么组件`}>
        <div className="segmented kind-switch" role="group" aria-label="语义">
          {KINDS.map((kind) => (
            <button key={kind.value} className={node.kind === kind.value ? "on" : ""} disabled={isLocked} onClick={() => changeKind(kind.value)}>
              <Icon name={kind.icon} size={14} />{kind.label}
            </button>
          ))}
        </div>
      </Section>

      <Section title="位置和尺寸" hint="相对画布左上角">
        <div className="xywh">
          <NumberScrubber prefix="X" value={node.frame.x} onChange={(v) => updateFrame("x", v)} {...numericEdit} />
          <NumberScrubber prefix="Y" value={node.frame.y} onChange={(v) => updateFrame("y", v)} {...numericEdit} />
          <NumberScrubber prefix="W" value={node.frame.width} min={1} onChange={(v) => updateFrame("width", v)} {...numericEdit} />
          <NumberScrubber prefix="H" value={node.frame.height} min={1} onChange={(v) => updateFrame("height", v)} {...numericEdit} />
        </div>
      </Section>

      <Section title="外观">
        <div className="prop-row numeric-range">
          <span className="prop-label">不透明度</span>
          <input className="range" type="range" min="0" max="1" step="0.01" value={node.opacity} disabled={isLocked} onChange={(event) => onUpdate({ opacity: Number(event.target.value) })} style={{ "--fill": `${node.opacity * 100}%` } as CSSProperties} aria-label="不透明度"
            onPointerDown={onBeginEdit} onPointerUp={onEndEdit} onPointerCancel={onEndEdit} onLostPointerCapture={onEndEdit} onBlur={onEndEdit} />
          <NumberScrubber prefix="%" label="不透明度百分比" value={Number((node.opacity * 100).toFixed(2))} min={0} max={100}
            onChange={(v) => onUpdate({ opacity: v / 100 })} {...numericEdit} />
        </div>
        <div className="prop-row">
          <span className="prop-label">显示</span>
          <button className={`switch ${node.visible ? "on" : ""}`} role="switch" aria-checked={node.visible} aria-label="显示节点" disabled={isLocked} onClick={() => onUpdate((current) => ({ visible: !current.visible }))}><span /></button>
          <span className="prop-value">{node.visible ? "显示" : "隐藏"}</span>
        </div>
        <div className="prop-row">
          <span className="prop-label">锁定</span>
          <button className={`switch ${isLocked ? "on" : ""}`} role="switch" aria-checked={isLocked} aria-label="锁定节点" disabled={lockedByAncestor} title={lockedByAncestor ? "祖先节点已锁定" : undefined} onClick={onToggleLock}><span /></button>
          <span className="prop-value">{lockedByAncestor ? "随上级" : locked ? "已锁定" : "未锁定"}</span>
        </div>
      </Section>

      {acceptsText && (
        <Section title="文字">
          <textarea className="text-input" rows={3} value={node.text ?? ""} disabled={isLocked} onChange={(event) => onUpdate({ text: event.target.value })} aria-label="文字内容" />
          <div className="text-style-row">
            <NumberScrubber prefix="字号" value={style.fontSize} min={1} {...numericEdit}
              onChange={(fontSize) => onUpdate((current) => patchNodeTextStyle(current, (s) => ({ ...s, fontSize })))} />
            <label className="color-field" title="文字颜色">
              <input type="color" value={normalizeColor(style.color)} disabled={isLocked} onChange={(event) => { const color = event.target.value; onUpdate((current) => patchNodeTextStyle(current, (s) => ({ ...s, color }))); }} />
              <span>{normalizeColor(style.color).toUpperCase()}</span>
            </label>
          </div>
          <div className="prop-row" style={{ marginTop: 8 }}>
            <span className="prop-label">对齐</span>
            <div className="segmented" role="group" aria-label="文字水平对齐">
              {([["left", "左"], ["center", "中"], ["right", "右"]] as const).map(([align, label]) => (
                <button
                  key={align}
                  type="button"
                  className={(style.horizontalAlign ?? "left") === align ? "on" : ""}
                  disabled={isLocked}
                  onClick={() => onUpdate((current) => patchNodeTextStyle(current, (s) => ({ ...s, horizontalAlign: align })))}
                >
                  {label}
                </button>
              ))}
            </div>
            <span />
          </div>
          <div className="text-style-row">
            <NumberScrubber prefix="行高" value={style.lineHeight ?? Math.round(style.fontSize * 1.2)} min={1} {...numericEdit}
              onChange={(lineHeight) => onUpdate((current) => patchNodeTextStyle(current, (s) => ({ ...s, lineHeight })))} />
            <div className="segmented" role="group" aria-label="字重与斜体">
              <button
                type="button"
                className={style.bold ? "on" : ""}
                disabled={isLocked}
                title="粗体"
                aria-pressed={Boolean(style.bold)}
                onClick={() => onUpdate((current) => patchNodeTextStyle(current, (s) => ({ ...s, bold: !s.bold })))}
              >
                <b>B</b>
              </button>
              <button
                type="button"
                className={style.italic ? "on" : ""}
                disabled={isLocked}
                title="斜体"
                aria-pressed={Boolean(style.italic)}
                onClick={() => onUpdate((current) => patchNodeTextStyle(current, (s) => ({ ...s, italic: !s.italic })))}
              >
                <i>I</i>
              </button>
            </div>
          </div>
          <div className="prop-row" style={{ marginTop: 8 }}>
            <span className="prop-label">描边</span>
            <button
              type="button"
              className={`switch ${style.outline ? "on" : ""}`}
              role="switch"
              aria-checked={Boolean(style.outline)}
              aria-label="文字描边"
              disabled={isLocked}
              onClick={() => {
                onUpdate((current) => patchNodeTextStyle(current, (s) => {
                  if (s.outline) {
                    const { outline: _drop, ...rest } = s;
                    return rest;
                  }
                  return { ...s, outline: { color: "#000000", width: 2 } };
                }));
              }}
            >
              <span />
            </button>
            <span className="prop-value">{style.outline ? `${style.outline.width}px` : "关闭"}</span>
          </div>
          {style.outline && (
            <div className="text-style-row">
              <NumberScrubber
                prefix="宽" label="描边宽度" min={1} max={20} {...numericEdit}
                value={style.outline.width}
                onChange={(width) => {
                  onUpdate((current) => patchNodeTextStyle(current, (s) => ({
                    ...s,
                    outline: { color: s.outline?.color ?? "#000000", width },
                  })));
                }}
              />
              <label className="color-field" title="描边颜色">
                <input
                  type="color"
                  value={normalizeColor(style.outline.color)}
                  disabled={isLocked}
                  onChange={(event) => {
                    const color = event.target.value;
                    onUpdate((current) => patchNodeTextStyle(current, (s) => ({
                      ...s,
                      outline: { width: s.outline?.width ?? 2, color },
                    })));
                  }}
                />
                <span>{normalizeColor(style.outline.color).toUpperCase()}</span>
              </label>
            </div>
          )}
        </Section>
      )}

      {supportsAnim && (
        <Section title="序列帧动画" hint={boundAnim ? `${boundAnim.frames.length} 帧 · ${boundAnim.fps} FPS` : "绑定后可在画布实时预览"}>
          <div className="insp-anim-pick">
            <select
              className="select"
              value={boundAnimationId ?? ""}
              disabled={isLocked}
              aria-label="绑定序列帧动画"
              onChange={(event) => onBindAnimation(event.target.value || undefined)}
            >
              <option value="">不绑定序列帧</option>
              {animations.map((anim) => (
                <option key={anim.id} value={anim.id}>{anim.name}（{anim.frames.length} 帧）</option>
              ))}
            </select>
            <button type="button" className="btn btn-ghost btn-xs" onClick={onOpenFramesStudio} title="打开序列帧工坊"><Icon name="film" size={12} />制作</button>
          </div>
          {boundAnim && (
            <div className="insp-anim-ctrl">
              <div className="prop-row numeric-range">
                <span className="prop-label">帧率</span>
                <input
                  className="range"
                  type="range"
                  min={1}
                  max={30}
                  value={boundAnim.fps}
                  onChange={(event) => onUpdateAnimation(boundAnim.id, { fps: Number(event.target.value) })}
                  style={{ "--fill": `${((boundAnim.fps - 1) / 29) * 100}%` } as CSSProperties}
                  aria-label="动画帧率"
                  onPointerDown={onBeginEdit} onPointerUp={onEndEdit} onPointerCancel={onEndEdit} onLostPointerCapture={onEndEdit} onBlur={onEndEdit}
                />
                <NumberScrubber prefix="FPS" label="动画每秒帧数" min={1} max={30} integer value={boundAnim.fps}
                  onBeginEdit={onBeginEdit} onEndEdit={onEndEdit} onChange={(fps) => onUpdateAnimation(boundAnim.id, { fps })} />
              </div>
              <div className="segmented" style={{ marginTop: 6 }}>
                {([["loop", "循环"], ["pingpong", "往返"], ["once", "单次"]] as Array<[AnimationLoopMode, string]>).map(([modeVal, label]) => (
                  <button key={modeVal} className={boundAnim.loop === modeVal ? "on" : ""} onClick={() => onUpdateAnimation(boundAnim.id, { loop: modeVal })}>{label}</button>
                ))}
              </div>
              <div className="insp-anim-actions">
                <button type="button" className="btn btn-ghost btn-xs" onClick={onToggleAnimPlay}>
                  {animPlaying ? <span className="fs-pause-icon" aria-hidden="true" /> : <Icon name="play" size={12} />}
                  {animPlaying ? "暂停画布" : "播放画布"}
                </button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => onExportAnimation(boundAnim)}>
                  <Icon name="download" size={12} />图集 + .plist
                </button>
              </div>
            </div>
          )}
        </Section>
      )}

      <CocosDetails node={node} assetsById={assetsById} targetEngineLabel={targetEngineLabel} />

      <CocosComponents />

      <div className="insp-note">
        {node.kind === "button"
          ? `来源：${node.source.toUpperCase()}。导入 ${targetEngineLabel} 后自动挂载原生按钮组件，业务事件可在引擎里直接绑定；改稿重导保留脚本与子节点。`
          : node.kind === "text"
            ? `来源：${node.source.toUpperCase()}。导入 ${targetEngineLabel} 后自动映射原生文字 / 位图字体组件；改稿重导保留脚本与子节点。`
            : node.kind === "image"
              ? `来源：${node.source.toUpperCase()}。导入 ${targetEngineLabel} 后映射原生图片组件（已设边距时自动开启九宫格）；改稿重导保留脚本。`
              : `来源：${node.source.toUpperCase()}。作为布局容器节点导出到 ${targetEngineLabel}，改稿重导完整保留其下业务子节点与挂载脚本。`}
      </div>
    </div>
  );
}

/** 只读展示：这个节点导入目标引擎后会变成什么。 */
function CocosDetails({ node, assetsById, targetEngineLabel }: { node: UiNode; assetsById: Map<string, StudioAsset>; targetEngineLabel: string }) {
  const asset = node.assetId ? assetsById.get(node.assetId) : undefined;
  const font = node.textStyle?.fontAssetId ? assetsById.get(node.textStyle.fontAssetId) : undefined;
  const states = node.buttonStates;
  const items: Array<{ icon: IconName; label: string; value: string }> = [];
  if (asset) items.push({ icon: "image", label: "图片", value: `${asset.fileName}（${asset.width ?? "?"}×${asset.height ?? "?"}）` });
  if (asset?.slice) items.push({ icon: "slice", label: "九宫格", value: `上 ${asset.slice.top} 右 ${asset.slice.right} 下 ${asset.slice.bottom} 左 ${asset.slice.left}` });
  if (node.kind === "button") {
    const stateNames = [states?.pressedAssetId && "按下", states?.hoverAssetId && "悬停", states?.disabledAssetId && "禁用"].filter(Boolean);
    items.push({ icon: "button", label: "按钮过渡", value: stateNames.length > 0 ? `切换图片（${stateNames.join("、")}）` : "按下缩放" });
  }
  if (font) items.push({ icon: "font", label: "位图字体", value: font.fileName });
  if (node.textStyle?.outline) items.push({ icon: "text", label: "描边", value: `${node.textStyle.outline.width}px ${node.textStyle.outline.color}` });
  if (node.textStyle?.shadow) items.push({ icon: "text", label: "投影", value: `偏移 ${node.textStyle.shadow.offsetX}, ${node.textStyle.shadow.offsetY}，模糊 ${node.textStyle.shadow.blur}px` });
  if (node.textStyle?.fontFamily && !font) items.push({ icon: "font", label: "设计稿字体", value: `${node.textStyle.fontFamily}（引擎里用系统字体）` });
  if (items.length === 0) return null;
  return (
    <Section title={`导入 ${targetEngineLabel} 后`}>
      <ul className="cocos-list">
        {items.map((item) => (
          <li key={`${item.label}-${item.value}`}>
            <span className="cocos-icon"><Icon name={item.icon} size={13} /></span>
            <span className="cocos-label">{item.label}</span>
            <span className="cocos-value">{item.value}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function normalizeColor(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#ffffff";
}
