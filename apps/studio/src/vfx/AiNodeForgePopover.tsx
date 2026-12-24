import { editionLabel, openStudio } from "../state/boot";
import { ModalPortal } from "../ui/primitives/ModalPortal";
import { useDialogFocus } from "../ui/primitives/focus";
import { useRef, useEffect, useState } from "react";
import { useAiQuota } from "../account/ai";
import { useReleaseMode } from "../account/plans";
import { useAccount, type PlanId } from "../account/api";
import { Icon } from "../ui/Icon";

export type VfxForgeTargetKind =
  | "body"
  | "texture"
  | "trait"
  | "element"
  | "palette"
  | "projectile_cfg"
  | "emitter_cfg";

export interface VfxEditAssetTarget {
  id: string;
  kind: VfxForgeTargetKind;
  name: string;
  hasBackup?: boolean;
}

export interface AiNodeForgePopoverProps {
  open: boolean;
  anchorPos: { x: number; y: number };
  editAsset?: VfxEditAssetTarget | null;
  onClose: () => void;
  onSubmitForge: (input: {
    targetKind: VfxForgeTargetKind;
    prompt: string;
    mode: "fast" | "deep";
    customAudio: boolean;
    editAssetId?: string;
  }) => Promise<{ locatedSections?: string[] } | void>;
  onRevertAsset?: (assetId: string) => Promise<void>;
}

const PRIMARY_TABS: Array<{ id: "shape" | "trait" | "element" | "palette"; label: string; color: string }> = [
  { id: "shape", label: "形态对象", color: "var(--forge-shape)" },
  { id: "trait", label: "动态修饰", color: "var(--forge-trait)" },
  { id: "element", label: "元素粒子", color: "var(--forge-element)" },
  { id: "palette", label: "色板", color: "var(--forge-palette)" },
];

const SHAPE_SUBTYPES: Array<{ id: "body" | "projectile_cfg" | "emitter_cfg" | "texture"; label: string; badge: string }> = [
  { id: "body", label: "爆发主体", badge: "JS" },
  { id: "projectile_cfg", label: "投射物", badge: "参数" },
  { id: "emitter_cfg", label: "循环状态", badge: "参数" },
  { id: "texture", label: "条带笔触", badge: "JS" },
];

const KIND_HINTS: Record<VfxForgeTargetKind, string> = {
  body: "例如：紫黑空间裂隙爆发、地面十字圣光冲击、暗影爪痕爆裂",
  projectile_cfg: "例如：高速穿透寒冰晶刺、弧线拖尾暗影火球",
  emitter_cfg: "例如：旋转金色护盾光环、上升幽蓝鬼火循环",
  texture: "例如：锯齿电弧刀光笔触、撕裂感血月斩击纹理",
  trait: "例如：高频像素闪烁残影、外扩像素星芒火花、边缘溶解抖动",
  element: "例如：樱花花瓣飘散粒子、金砂星尘粒子、熔岩飞溅余烬",
  palette: "例如：赛博霓虹青粉7阶色板、幽冥鬼火青绿7阶色板",
};

const SKILL_LABEL: Record<VfxForgeTargetKind, string> = {
  body: "body-design",
  texture: "texture-design",
  trait: "trait-design",
  element: "element-design",
  palette: "palette-json",
  projectile_cfg: "projectile-json",
  emitter_cfg: "emitter-json",
};

const PLAN_NAMES: Record<PlanId, string> = {
  free: "免费版",
  indie: "独立版",
  pro: "专业版",
  team: "团队版",
};

export function AiNodeForgePopover({
  open,
  anchorPos,
  editAsset,
  onClose,
  onSubmitForge,
  onRevertAsset,
}: AiNodeForgePopoverProps) {
  const { user } = useAccount();
  const quota = useAiQuota(false);
  const release = useReleaseMode();

  const [primary, setPrimary] = useState<"shape" | "trait" | "element" | "palette">("shape");
  const [shapeSubtype, setShapeSubtype] = useState<"body" | "projectile_cfg" | "emitter_cfg" | "texture">("body");
  const [mode, setMode] = useState<"fast" | "deep">("fast");
  const [customAudio, setCustomAudio] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (!open) return;
    setPrompt("");
    setStatus(null);
    setBusy(false);
    if (editAsset) {
      if (editAsset.kind === "trait" || editAsset.kind === "element" || editAsset.kind === "palette") {
        setPrimary(editAsset.kind);
      } else {
        setPrimary("shape");
        setShapeSubtype(editAsset.kind);
      }
    }
  }, [open, editAsset]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => { if (!busy) onClose(); }, open);
  if (!open) return null;

  const targetKind: VfxForgeTargetKind = editAsset
    ? editAsset.kind
    : primary === "shape"
      ? shapeSubtype
      : primary;

  const supportsAudio = targetKind === "body" || targetKind === "texture" || targetKind === "trait" || targetKind === "element";
  const activeAudio = supportsAudio && customAudio;

  const fastCost = quota?.costs?.vfxFast ?? 1;
  const deepCost = quota?.costs?.vfxDeep ?? 2;
  const currentCost = mode === "deep" ? deepCost : fastCost;
  const plan: PlanId = user?.plan ?? "free";
  const isProOrTeam = plan === "pro" || plan === "team";
  const forgeReady = Boolean(user && quota?.features?.vfxForge);

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(12, Math.min(anchorPos.x, vw - 424));
  const top = Math.max(48, Math.min(anchorPos.y, vh - 360));

  const handleSubmit = async () => {
    if (busy) return;
    const trimmed = prompt.trim();
    if (!trimmed) {
      setStatus({ text: editAsset ? "请输入 @section 局部修改意见" : "请输入想生成的特效描述", error: true });
      return;
    }
    if (!user) {
      setStatus({ text: "请先在左上角或工作台登录账号后再使用 AI 节点锻造", error: true });
      return;
    }
    if (quota && quota.features?.vfxForge === false) {
      setStatus({ text: "服务端暂未开通 AI 特效锻造服务", error: true });
      return;
    }
    setBusy(true);
    setStatus({
      text: editAsset
        ? `[${mode === "deep" ? "深度" : "快速"}] 正在索引 @section 并生成局部补丁，完成后在安全沙箱验证 3 帧...`
        : `[${mode === "deep" ? "深度" : "快速"}] 正在锻造节点并在隔离沙箱试跑 3 帧验收...`,
    });
    try {
      await onSubmitForge({
        targetKind,
        prompt: trimmed,
        mode,
        customAudio: activeAudio,
        ...(editAsset ? { editAssetId: editAsset.id } : {}),
      });
      onClose();
    } catch (err) {
      setStatus({
        text: err instanceof Error ? err.message : "AI 锻造失败，已退回未生效",
        error: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async () => {
    if (busy || !editAsset || !onRevertAsset) return;
    setBusy(true);
    setStatus({ text: "正在 0 点数回退至上一版本..." });
    try {
      await onRevertAsset(editAsset.id);
      onClose();
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "回退失败", error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalPortal><div ref={dialogRef} tabIndex={-1} data-tour-pause="true" aria-modal="true"
      className="avfx-gp-popover"
      style={{ left, top }}
      role="dialog"
      aria-label={editAsset ? `AI 局部编辑 ${editAsset.name}` : "AI 锻造特效节点"}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="avfx-gp-head">
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Icon name="sparkle" size={14} />
          <strong style={{ fontSize: "var(--text-sm)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {editAsset ? `AI @section 编辑 · ${editAsset.name}` : "AI 锻造特效节点"}
          </strong>
          <span className="avfx-tag">{activeAudio ? `${SKILL_LABEL[targetKind]} + audio` : SKILL_LABEL[targetKind]}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <div className="avfx-seg">
            <button
              type="button"
              className={`avfx-seg-btn ${mode === "fast" ? "active" : ""}`}
              disabled={busy}
              onClick={() => setMode("fast")}
            >
              快速 ({fastCost}点)
            </button>
            <button
              type="button"
              className={`avfx-seg-btn ${mode === "deep" ? "active" : ""}`}
              disabled={busy}
              onClick={() => setMode("deep")}
              title={isProOrTeam ? "深度模式：分镜推理与更高质感" : release === "standard" ? "深度模式需专业版或团队版" : "深度模式按账号权限开放"}
            >
              深度 ({deepCost}点)
            </button>
          </div>
          <button type="button" className="avfx-icon-btn" onClick={() => !busy && onClose()} aria-label="关闭">
            <Icon name="close" size={13} />
          </button>
        </div>
      </div>

      {/* 套餐与点数状态条（SaaS 统一计费，无任何原始 API Key 或本机 CLI 设置） */}
      <div className="avfx-gp-quota">
        <span>
          {user
            ? `${release === "standard" ? PLAN_NAMES[plan] : release === "beta" ? editionLabel : "当前账号"} · ${quota ? `剩余 ${quota.available} 点` : "读取点数中…"}`
            : openStudio ? "登录后查看云端 AI 锻造权限" : "未登录（登录后可使用云端 AI 锻造）"}
        </span>
        <span>
          {user && !forgeReady && quota ? "服务端未开通" : `本次预计 ${currentCost} 点`}
        </span>
      </div>

      {!editAsset && (
        <>
          <div className="avfx-gp-tabs">
            {PRIMARY_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`avfx-gp-tab ${primary === t.id ? "active" : ""}`}
                disabled={busy}
                onClick={() => setPrimary(t.id)}
              >
                <span className="avfx-lib-dot" style={{ background: t.color }} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>

          {primary === "shape" && (
            <div className="avfx-gp-subtabs">
              {SHAPE_SUBTYPES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  className={`avfx-gp-subtab ${shapeSubtype === st.id ? "active" : ""}`}
                  disabled={busy}
                  onClick={() => setShapeSubtype(st.id)}
                >
                  <span>{st.label}</span>
                  <span className="avfx-tag">{st.badge}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <input
          type="text"
          className="avfx-input"
          style={{ flex: 1, minWidth: 0, height: 30 }}
          value={prompt}
          disabled={busy}
          autoFocus
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit();
            } else if (e.key === "Escape" && !busy) {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder={
            editAsset
              ? "输入 @section 修改意见（如：@core 加粗冲击核心，@trail 拖尾拉长）..."
              : KIND_HINTS[targetKind]
          }
        />
        {editAsset?.hasBackup && onRevertAsset && (
          <button
            type="button"
            className="avfx-btn sm"
            disabled={busy}
            onClick={() => void handleRevert()}
            title="0 点数回退至修改前版本"
          >
            0点撤回
          </button>
        )}
        {supportsAudio && (
          <button
            type="button"
            className={`avfx-btn sm ${activeAudio ? "active" : ""}`}
            disabled={busy}
            onClick={() => setCustomAudio((v) => !v)}
            title="同步定制专属程序化 audioFx DSP 音效"
          >
            定制音效
          </button>
        )}
        <button type="button" className="avfx-btn sm primary" disabled={busy} onClick={() => void handleSubmit()}>
          {busy ? "锻造中…" : editAsset ? "应用修改" : "生成"}
        </button>
      </div>

      {status && (
        <div className={`avfx-gp-status ${status.error ? "error" : ""}`} role="status">
          <span>{status.text}</span>
        </div>
      )}
    </div></ModalPortal>
  );
}

export default AiNodeForgePopover;
