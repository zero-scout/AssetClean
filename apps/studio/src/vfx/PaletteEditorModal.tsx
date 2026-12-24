import { ModalPortal } from "../ui/primitives/ModalPortal";
import { useDialogFocus } from "../ui/primitives/focus";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon";
import {
  VFX_FILE_FORMAT,
  clamp,
  compileVfxGraphToProject,
  createRegistry,
  hexToRgb,
  makeDefaultRibbonNode,
  renderClipFrame,
} from "./sdk";

const LEVEL_NAMES = ["L0 暗底", "L1 暗边", "L2 阴影", "L3 中调", "L4 主色", "L5 高光", "L6 热核"];

export interface CustomPaletteDef {
  id: string;
  type: "palette";
  custom: true;
  name: string;
  description: string;
  colors: string[];
  aiGenerated?: boolean;
}

export interface PaletteEditorModalProps {
  open: boolean;
  existingPalette?: CustomPaletteDef | null;
  onClose: () => void;
  onSave: (palette: CustomPaletteDef) => Promise<void> | void;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  return [h, s * 100, l * 100];
}

function hslToHex(hDeg: number, sPct: number, lPct: number): string {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = clamp(sPct, 0, 100) / 100;
  const l = clamp(lPct, 0, 100) / 100;
  const hue2rgb = (p: number, q: number, tInput: number) => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r: number;
  let g: number;
  let b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (x: number) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** 根据单个主色生成亮度单调递增的 7 阶像素色板（暗端冷偏，亮端暖偏）。 */
export function generateMonotonicPalette(baseHex = "#3b82f6"): string[] {
  const [r, g, b] = hexToRgb(baseHex);
  const [h, s] = rgbToHsl(r, g, b);
  const sat = clamp(s, 18, 96);
  return [
    hslToHex(h - 16, clamp(sat * 0.72, 10, 72), 6),
    hslToHex(h - 12, clamp(sat * 0.85, 14, 84), 17),
    hslToHex(h - 6, clamp(sat * 0.92, 18, 92), 32),
    hslToHex(h, clamp(sat * 0.98, 22, 96), 49),
    hslToHex(h + 6, clamp(sat * 1.0, 24, 98), 66),
    hslToHex(h + 12, clamp(sat * 0.85, 20, 92), 84),
    hslToHex(h + 15, clamp(sat * 0.45, 5, 55), 97),
  ];
}

export function PaletteEditorModal({ open, existingPalette, onClose, onSave }: PaletteEditorModalProps) {
  const [name, setName] = useState("自定义色板");
  const [colors, setColors] = useState<string[]>(() => generateMonotonicPalette("#3b82f6"));
  const [baseColor, setBaseColor] = useState("#3b82f6");
  const [saving, setSaving] = useState(false);
  const previewRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!open) return;
    setName(existingPalette?.name || "自定义色板");
    const nextColors = existingPalette?.colors?.length === 7
      ? [...existingPalette.colors]
      : generateMonotonicPalette("#3b82f6");
    setColors(nextColors);
    setBaseColor(nextColors[3] || "#3b82f6");
  }, [open, existingPalette]);

  useEffect(() => {
    if (!open) return;
    const canvas = previewRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palId = "__palette_preview__";
    const reg = createRegistry([{ id: palId, type: "palette", name: "preview", colors }]);
    const ribbon = makeDefaultRibbonNode("n_ribbon_1", 200, 100, "preview");
    const vfxFile = {
      format: VFX_FILE_FORMAT,
      id: "palette_preview",
      name: "preview",
      pipeline: "pixel",
      playback: { mode: "oneshot", frames: 20, fps: 24 },
      anchor: { type: "weapon", offset: [0, 0], scale: 1 },
      graph: {
        nodes: [
          { id: "n_pal", type: "palette", x: 0, y: 0, bypass: false, data: { assetId: palId } },
          ribbon,
        ],
        wires: [{ id: "w_pal", from: "n_pal", to: "n_ribbon_1", port: "palette" }],
      },
      stage: { scene: "cathedral", target: "dummy", zoom: 2, triggerFrame: 6 },
    };
    try {
      const compiled = compileVfxGraphToProject(vfxFile);
      const { front, back } = renderClipFrame(compiled, reg, 10);
      const out = new Uint8ClampedArray(128 * 128 * 4);
      out.set(back);
      for (let i = 0; i < out.length; i += 4) {
        const sa = (front[i + 3] ?? 0) / 255;
        if (sa <= 0) continue;
        const da = (out[i + 3] ?? 0) / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) continue;
        out[i] = ((front[i] ?? 0) * sa + (out[i] ?? 0) * da * (1 - sa)) / oa;
        out[i + 1] = ((front[i + 1] ?? 0) * sa + (out[i + 1] ?? 0) * da * (1 - sa)) / oa;
        out[i + 2] = ((front[i + 2] ?? 0) * sa + (out[i + 2] ?? 0) * da * (1 - sa)) / oa;
        out[i + 3] = oa * 255;
      }
      ctx.clearRect(0, 0, 128, 128);
      ctx.putImageData(new ImageData(out, 128, 128), 0, 0);
    } catch {
      // ignore preview error
    }
  }, [open, colors]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => { if (!saving) onClose(); }, open);
  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      const trimmed = name.trim() || "自定义色板";
      const id = existingPalette?.id || `cpal_${Date.now().toString(36)}`;
      await onSave({
        id,
        type: "palette",
        custom: true,
        name: trimmed,
        description: "自定义 7 阶像素色板",
        colors: [...colors],
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalPortal><div className="avfx-modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} tabIndex={-1} data-tour-pause="true" className="avfx-pm-dialog" role="dialog" aria-modal="true" aria-label="7 阶像素色板编辑器">
        <div className="avfx-pm-head">
          <span>{existingPalette ? "编辑自定义 7 阶色板" : "新建 7 阶像素色板"}</span>
          <button type="button" className="avfx-icon-btn" onClick={onClose} aria-label="关闭色板编辑器">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="avfx-pm-body">
          <div className="avfx-field-row">
            <span>色板名称</span>
            <input
              type="text"
              className="avfx-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：霓虹青焰"
            />
          </div>

          <div className="avfx-field-row">
            <span>主色快选</span>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="color"
                value={baseColor}
                onChange={(e) => {
                  const val = e.target.value;
                  setBaseColor(val);
                  setColors(generateMonotonicPalette(val));
                }}
                aria-label="选择主色"
              />
              <button
                type="button"
                className="avfx-btn sm"
                onClick={() => setColors(generateMonotonicPalette(baseColor))}
              >
                按主色生成 7 阶
              </button>
            </div>
          </div>

          <div className="avfx-pm-ramp">
            {colors.map((hex, idx) => (
              <label key={idx} className="avfx-pm-cell">
                <span className="avfx-pm-swatch" style={{ background: hex }} />
                <input
                  type="color"
                  value={hex}
                  onChange={(e) => {
                    const next = [...colors];
                    next[idx] = e.target.value;
                    setColors(next);
                  }}
                />
                <span className="avfx-pm-lv">{LEVEL_NAMES[idx]}</span>
                <span className="avfx-pm-hex">{hex.toUpperCase()}</span>
              </label>
            ))}
          </div>

          <div className="avfx-pm-preview">
            <canvas ref={previewRef} width={128} height={128} style={{ width: 128, height: 128 }} />
          </div>
        </div>

        <div className="avfx-pm-foot">
          <button type="button" className="avfx-btn sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="avfx-btn sm primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? "保存中…" : "保存色板"}
          </button>
        </div>
      </div>
    </div></ModalPortal>
  );
}

export default PaletteEditorModal;
