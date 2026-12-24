import { useState } from "react";
import type { CanvasMode } from "../model";
import { BRAND } from "../ui/brand";
import { BrandMark } from "../ui/BrandMark";
import { Dialog } from "./Dialog";
import { COMMANDS, shortcutLabel, type CommandId } from "./commands";
import { CANVAS_PRESETS, getTargetEngineMeta, loadPrefs, useTargetEngine } from "./prefs";

export type NewProjectOptions = {
  canvasMode?: CanvasMode;
  initialFrame?: { width: number; height: number; label: string };
};

/** 新建空白项目：默认进入无限自由画布，也可选同时放入一个初始分辨率画板（Frame）。 */
export function NewProjectDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string, width: number, height: number, options?: NewProjectOptions) => void;
}) {
  const prefs = loadPrefs();
  const [name, setName] = useState("新项目");
  const [selectedPresetLabel, setSelectedPresetLabel] = useState<string | null>(null);
  const [width, setWidth] = useState(prefs.canvasWidth);
  const [height, setHeight] = useState(prefs.canvasHeight);
  const valid = name.trim().length > 0 && width >= 16 && height >= 16 && width <= 8192 && height <= 8192;

  const submit = () => {
    if (!valid) return;
    const options: NewProjectOptions = selectedPresetLabel
      ? { canvasMode: "freeform", initialFrame: { width, height, label: selectedPresetLabel } }
      : { canvasMode: "freeform" };
    onCreate(name.trim(), width, height, options);
  };

  return (
    <Dialog
      title="新建项目"
      icon="plus"
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={!valid} onClick={submit}>创建</button>
        </>
      }
    >
      <label className="form-field">
        <span>项目名</span>
        <input
          data-dialog-initial="" autoFocus value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || !valid) return;
            event.preventDefault();
            submit();
          }}
        />
      </label>
      <div className="form-label">画布形态与初始分辨率（进入后可随时增删多张画板 Frame）</div>
      <div className="preset-grid">
        <button
          type="button"
          className={`preset preset-full ${selectedPresetLabel === null ? "on" : ""}`}
          onClick={() => setSelectedPresetLabel(null)}
        >
          <span className="preset-shape"><i style={{ width: 34, height: 22 }} /></span>
          <div className="preset-copy">
            <strong>无限自由画布（默认）</strong>
            <small>100% 缩放点阵白板，无边框约束；可自由拖入图片，并按需点底部「# 画板」放入任意分辨率 Frame</small>
          </div>
        </button>
        {CANVAS_PRESETS.map((preset) => {
          const on = selectedPresetLabel === preset.label && preset.width === width && preset.height === height;
          const ratio = preset.width / preset.height;
          return (
            <button
              key={preset.label}
              type="button"
              className={`preset ${on ? "on" : ""}`}
              onClick={() => {
                setSelectedPresetLabel(preset.label);
                setWidth(preset.width);
                setHeight(preset.height);
              }}
            >
              <span className="preset-shape"><i style={{ width: ratio >= 1 ? 34 : 34 * ratio, height: ratio >= 1 ? 34 / ratio : 34 }} /></span>
              <strong>{preset.label} · 初始画板</strong>
              <span>{preset.width} × {preset.height}</span>
              <small>{preset.note}</small>
            </button>
          );
        })}
      </div>
      <div className="size-row">
        <label className="num-input">
          <span>W</span>
          <input
            type="number"
            value={width}
            onChange={(event) => {
              setSelectedPresetLabel((prev) => prev ?? "自定义画板");
              setWidth(Math.round(Number(event.target.value) || 0));
            }}
          />
        </label>
        <span className="muted">×</span>
        <label className="num-input">
          <span>H</span>
          <input
            type="number"
            value={height}
            onChange={(event) => {
              setSelectedPresetLabel((prev) => prev ?? "自定义画板");
              setHeight(Math.round(Number(event.target.value) || 0));
            }}
          />
        </label>
        <span className="muted">像素，16 ~ 8192（放入初始 Frame 时生效）</span>
      </div>
    </Dialog>
  );
}

const CANVAS_KEYS: Array<[string, string]> = [
  ["空格 + 拖动", "平移画布"],
  ["鼠标中键拖动", "平移画布"],
  ["Ctrl + 滚轮", "以鼠标为中心缩放"],
  ["方向键", "微调位置 1 像素"],
  ["Shift + 方向键", "微调位置 10 像素"],
  ["Esc", "取消选中"],
  ["Shift + 点击", "加选 / 减选"],
  ["空白处拖动", "框选"],
  ["V", "选择工具"],
  ["H", "抓手工具"],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const [targetEngine] = useTargetEngine();
  const engineMeta = getTargetEngineMeta(targetEngine);
  const withKeys = (Object.entries(COMMANDS) as Array<[CommandId, (typeof COMMANDS)[CommandId]]>).filter(([id, def]) => "shortcut" in def && def.shortcut && !id.startsWith("help."));
  return (
    <Dialog title="快捷键" icon="settings" onClose={onClose} width={620}>
      <div className="shortcut-cols">
        <section>
          <h4>画布</h4>
          {CANVAS_KEYS.map(([keys, label]) => <div key={keys} className="shortcut-row"><span>{label}</span><kbd>{keys}</kbd></div>)}
        </section>
        <section>
          <h4>命令</h4>
          {withKeys.map(([id, def]) => {
            const label = id === "file.exportCocos3" ? engineMeta.exportPackageLabel : def.label.replace(/…$/, "");
            return <div key={id} className="shortcut-row"><span>{label}</span><kbd>{"shortcut" in def ? shortcutLabel(def.shortcut) : ""}</kbd></div>;
          })}
        </section>
      </div>
    </Dialog>
  );
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title={`关于 ${BRAND.name}`} onClose={onClose} width={440}>
      <div className="about">
        <BrandMark size={56} />
        <strong>{BRAND.name}</strong>
        <span className="muted">版本 {BRAND.version}</span>
        <p>一站式 AI 游戏开发平台：导入设计稿和素材，在画布里编辑、换皮、抠图，导出 Cocos 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal Engine (UMG) 可用的界面资产；Claude Code、Cursor 可以通过 MCP 直接操作目标引擎。</p>
        <p className="muted">设计稿默认只在你的浏览器与本地引擎插件里处理，不上传任何服务器。</p>
      </div>
    </Dialog>
  );
}

export { Dialog };
