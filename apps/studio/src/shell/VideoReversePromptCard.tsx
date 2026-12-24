import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  reverseAiVideoPrompt,
  useAccount,
  type AiFeatures,
  type AiQuota,
  type VideoPromptActionId,
  type VideoPromptBgMode,
  type VideoReversePromptResult,
} from "../account/api";
import { applyChatQuota, refreshAiQuota, useAiQuota } from "../account/ai";
import { usePlans } from "../account/plans";
import { problemText } from "../editor/ai/common";
import type { AiContext } from "../editor/ai/context";
import { findNode } from "../model";
import { copyText as copyToClipboard } from "./clipboard";
import { downloadBlob } from "../tools/download";
import {
  baseName,
  composePaddedFirstFramePixels,
  loadPixels,
  toCanvas,
  toPngBlob,
  type Pixels,
} from "../tools/image";
import { Icon } from "../ui/Icon";
import { LoginDialog } from "../account/LoginDialog";
import "./shell.css";
import "./video-prompt.css";

export const VIDEO_ACTION_PRESETS: Array<{
  id: VideoPromptActionId;
  label: string;
  defaultBg: VideoPromptBgMode;
  motionZh: string;
  motionEn: string;
}> = [
  {
    id: "idle",
    label: "待机呼吸",
    defaultBg: "green",
    motionZh: "原地待机呼吸循环：胸腔轻微起伏、披风/发梢柔和摆动、目光与武器微光自然闪烁，结尾平滑回到首帧姿态",
    motionEn: "seamless in-place idle breathing loop: subtle chest rise, gentle hair/cape sway, soft weapon glint, smoothly returning to the exact first-frame pose",
  },
  {
    id: "run",
    label: "跑步循环",
    defaultBg: "green",
    motionZh: "原地跑步机式奔跑循环（角色水平位置零位移）：双腿交替迈步、双臂协调摆动、重心稳定居中",
    motionEn: "in-place treadmill running cycle (zero horizontal translation): alternating leg stride, coordinated arm swing, stable centered torso",
  },
  {
    id: "attack",
    label: "挥砍攻击",
    defaultBg: "green",
    motionZh: "原地挥砍攻击动作：短促抬手蓄力 → 快速挥舞武器划出清晰斩击轨迹 → 收招复位回到初始站姿，双脚锚定不乱飘",
    motionEn: "in-place melee slash attack: crisp wind-up anticipation -> fast weapon swing arc -> clean recovery back to initial idle stance, feet anchored",
  },
  {
    id: "chest",
    label: "宝箱开启",
    defaultBg: "green",
    motionZh: "原地宝箱/道具激活：箱体轻微蓄力震动 → 盖子利落弹开迸发局部金光 → 稳定停驻或回弹闭合，底座严禁移位",
    motionEn: "in-place treasure chest / prop opening: brief anticipation shake -> lid pops open with localized golden glow -> clean settle, base strictly anchored",
  },
  {
    id: "vfx",
    label: "火焰特效",
    defaultBg: "black",
    motionZh: "原地火焰/刀光/能量循环特效：中心亮核与外焰持续向上升腾跃动，光效严格收束在画框安全边距内不贴边截断",
    motionEn: "in-place looping flame/energy VFX: bright core and outer wisps flickering upward rhythmically, strictly contained within safe frame margins without edge clipping",
  },
];

export function buildLocalVideoSpritePrompts(
  action: VideoPromptActionId,
  bgMode: VideoPromptBgMode,
  subjectDesc = "",
  customHint = "",
): { promptZh: string; promptEn: string; negativeZh: string; negativeEn: string } {
  const preset = VIDEO_ACTION_PRESETS.find((p) => p.id === action) ?? VIDEO_ACTION_PRESETS[0]!;
  const subjZh = subjectDesc.trim() || "画面中的 2D 游戏美术主体";
  const subjEn = subjectDesc.trim() || "The 2D game sprite subject in the image";
  const extraZh = customHint.trim() ? `，补充细节：${customHint.trim()}` : "";
  const extraEn = customHint.trim() ? `, additional detail: ${customHint.trim()}` : "";

  const bgZh =
    bgMode === "black"
      ? "纯黑静止背景（#000000），严禁地面投影、环境反光或背景烟雾"
      : "纯绿幕静止背景（#00FF00），背景色均匀平整、零地面阴影、零渐变反光";
  const bgEn =
    bgMode === "black"
      ? "pure flat pitch-black background (#000000) with zero cast shadows, zero floor reflections, and zero ambient haze"
      : "pure flat chroma-key green background (#00FF00) with uniform lighting, zero cast shadows, and zero background gradients";

  return {
    promptZh: `${subjZh}执行${preset.motionZh}${extraZh}。【游戏序列帧铁律】固定机位正交/斜视角锁定，严禁推拉摇移运镜与镜头晃动；${bgZh}；主体全程居中完整保留在安全边距内不裁切；帧间速率均匀连贯，适合游戏序列帧抠像拆帧。`,
    promptEn: `${subjEn} performs ${preset.motionEn}${extraEn}. Strictly static locked-off camera (no zoom, no pan, no tilt, no camera shake); ${bgEn}; full subject stays centered inside safe frame margins with zero cropping; smooth consistent 2D game sprite animation suitable for looping frame extraction.`,
    negativeZh: "镜头推进、镜头平移、镜头旋转晃动、地面阴影、背景杂物纹理、主体出画裁切、多余肢体、运动模糊残影",
    negativeEn: "camera zoom, camera pan, camera rotation, camera shake, cast shadows, background clutter, cropped body, extra limbs, heavy motion blur",
  };
}

export async function requestVideoReverseWithQuotaRefresh(
  userId: number,
  input: Parameters<typeof reverseAiVideoPrompt>[0],
): Promise<VideoReversePromptResult> {
  try {
    const res = await reverseAiVideoPrompt(input);
    if (res.chat) applyChatQuota(userId, res.chat);
    void refreshAiQuota(userId, true);
    return res;
  } catch (err) {
    void refreshAiQuota(userId, true);
    throw err;
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("读取图片失败")));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

export const VIDEO_VISION_DISABLED_REASON = "当前服务器暂未开启 AI 视觉反推能力，可先使用下方离线模板提示词";

export type VideoVisionState =
  | { status: "ready"; disabled: false; reason?: undefined }
  | { status: "guest"; disabled: false; reason?: undefined }
  | { status: "loading"; disabled: true; reason: string }
  | { status: "disabled"; disabled: true; reason: string };

/** 判断「用 AI 看图反推」按钮是否可用；本地纯色首帧导出与离线模板提示词始终可用。 */
export function resolveVideoVisionState(input: {
  signedIn: boolean;
  quota: AiQuota | null;
  catalogFeatures?: AiFeatures;
  catalogLive?: boolean;
}): VideoVisionState {
  const { signedIn, quota, catalogFeatures, catalogLive } = input;
  if (quota?.features?.videoPrompt === false || catalogFeatures?.videoPrompt === false) {
    return { status: "disabled", disabled: true, reason: VIDEO_VISION_DISABLED_REASON };
  }
  if (signedIn && quota) {
    const visionOn = Boolean(quota.features?.layers && quota.features?.chat !== false);
    return visionOn
      ? { status: "ready", disabled: false }
      : { status: "disabled", disabled: true, reason: VIDEO_VISION_DISABLED_REASON };
  }
  if (catalogLive && catalogFeatures && (!catalogFeatures.layers || catalogFeatures.chat === false)) {
    return { status: "disabled", disabled: true, reason: VIDEO_VISION_DISABLED_REASON };
  }
  if (!signedIn) {
    return { status: "guest", disabled: false };
  }
  return { status: "loading", disabled: true, reason: "正在检查服务器 AI 视觉反推能力…" };
}

export function VideoReversePromptCard({
  ctx,
  compact = false,
  embedded = false,
  onSelectBgMode,
  onOpenFramesStudio,
}: {
  ctx?: AiContext;
  compact?: boolean;
  embedded?: boolean;
  onSelectBgMode?: (bgMode: VideoPromptBgMode) => void;
  onOpenFramesStudio?: () => void;
}) {
  const { user } = useAccount();
  const catalog = usePlans();
  const quota = useAiQuota(true);
  const visionState = resolveVideoVisionState({
    signedIn: Boolean(user),
    quota,
    catalogFeatures: catalog.features,
    catalogLive: catalog.live,
  });
  const [promptLang, setPromptLang] = useState<"zh" | "en">("zh");
  const [downloadedFrame, setDownloadedFrame] = useState(false);
  const [copiedPromptOnce, setCopiedPromptOnce] = useState(false);

  const [action, setAction] = useState<VideoPromptActionId>("idle");
  const [bgMode, setBgMode] = useState<VideoPromptBgMode>("green");
  const [customHint, setCustomHint] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [sourcePixels, setSourcePixels] = useState<Pixels | null>(null);
  const [paddedUrl, setPaddedUrl] = useState<string>("");
  const paddedUrlRef = useRef<string>("");
  paddedUrlRef.current = paddedUrl;
  const [paddedBlob, setPaddedBlob] = useState<Blob | null>(null);
  const [paddedSize, setPaddedSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    return () => {
      if (paddedUrlRef.current) URL.revokeObjectURL(paddedUrlRef.current);
    };
  }, []);

  const [aiResult, setAiResult] = useState<{
    subjectSummary: string;
    promptZh: string;
    promptEn: string;
    negativeZh: string;
    negativeEn: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copiedKey, setCopiedKey] = useState<string>("");
  const [loginOpen, setLoginOpen] = useState(false);

  // 检查当前编辑器是否选中了带图片的节点，支持一键载入画布原图
  const selectedCanvasAsset = useMemo(() => {
    if (!ctx) return null;
    const selId = ctx.selection[ctx.selection.length - 1];
    if (!selId) return null;
    const node = findNode(ctx.project.root, selId);
    if (!node || !node.assetId) return null;
    const asset = ctx.project.assets.find((a) => a.id === node.assetId && a.kind !== "bitmap-font");
    if (!asset || !asset.blob) return null;
    return { nodeName: node.name || asset.fileName, blob: asset.blob, fileName: asset.fileName };
  }, [ctx]);

  // 每当原图像素或垫底背景色切换，纯本地合成 #00FF00 / #000000 安全边距首帧图（¥0 成本）
  useEffect(() => {
    if (!sourcePixels) {
      setPaddedUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return "";
      });
      setPaddedBlob(null);
      setPaddedSize(null);
      return;
    }
    let cancelled = false;
    const composed = composePaddedFirstFramePixels(sourcePixels, bgMode, 0.12);
    setPaddedSize({ w: composed.width, h: composed.height });
    void toPngBlob(composed).then((blob) => {
      if (cancelled) return;
      const url = URL.createObjectURL(blob);
      setPaddedBlob(blob);
      setPaddedUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [sourcePixels, bgMode]);

  const changeBgMode = (next: VideoPromptBgMode) => {
    setBgMode(next);
    setAiResult(null);
    onSelectBgMode?.(next);
  };

  const pickAction = (id: VideoPromptActionId) => {
    setAction(id);
    setAiResult(null);
    const preset = VIDEO_ACTION_PRESETS.find((p) => p.id === id);
    if (preset) {
      setBgMode(preset.defaultBg);
      onSelectBgMode?.(preset.defaultBg);
    }
  };

  const loadImageBlob = async (blob: Blob, fileName: string) => {
    setError(undefined);
    setAiResult(null);
    try {
      const px = await loadPixels(blob);
      setSourcePixels(px);
      setSourceName(baseName(fileName) || "sprite");
    } catch (err) {
      setError(problemText(err, "读取原图失败，请选择 PNG / WebP / JPG 图片"));
    }
  };

  const exportPaddedFrame = () => {
    if (!paddedBlob) return;
    const suffix = bgMode === "black" ? "black_frame" : "green_frame";
    downloadBlob(paddedBlob, `${sourceName || "sprite"}_${suffix}.png`);
    setDownloadedFrame(true);
  };

  const runVisionReverse = async () => {
    if (visionState.disabled) return;
    if (!user) {
      setLoginOpen(true);
      return;
    }
    if (!sourcePixels) {
      setError("请先上传一张角色 / 道具 / 特效原图，或从画布载入选中节点图片");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      // 将原图缩放到 <= 768px 传给多模态模型，省流量且更快
      const scale = Math.min(1, 768 / Math.max(1, sourcePixels.width, sourcePixels.height));
      let sendBlob: Blob;
      if (scale < 1) {
        const srcCanvas = toCanvas(sourcePixels);
        const small = document.createElement("canvas");
        small.width = Math.max(1, Math.round(sourcePixels.width * scale));
        small.height = Math.max(1, Math.round(sourcePixels.height * scale));
        small.getContext("2d")!.drawImage(srcCanvas, 0, 0, small.width, small.height);
        sendBlob = await new Promise<Blob>((resolve, reject) =>
          small.toBlob((b) => (b ? resolve(b) : reject(new Error("压缩图片失败"))), "image/png"),
        );
      } else {
        sendBlob = paddedBlob ?? (await toPngBlob(sourcePixels));
      }
      const dataUrl = await blobToDataUrl(sendBlob);
      const res = await requestVideoReverseWithQuotaRefresh(user.id, {
        image: dataUrl,
        action,
        bgMode,
        ...(customHint.trim() ? { customHint: customHint.trim() } : {}),
      });
      setAiResult({
        subjectSummary: res.subjectSummary,
        promptZh: res.promptZh,
        promptEn: res.promptEn,
        negativeZh: res.negativeZh,
        negativeEn: res.negativeEn,
      });
    } catch (err) {
      setError(problemText(err, "AI 看图反推失败，可直接使用下方本地铁律提示词"));
    } finally {
      setBusy(false);
    }
  };

  const fallbackPrompts = useMemo(
    () => buildLocalVideoSpritePrompts(action, bgMode, aiResult?.subjectSummary ?? "", customHint),
    [action, bgMode, aiResult?.subjectSummary, customHint],
  );
  const activeZh = aiResult?.promptZh ?? fallbackPrompts.promptZh;
  const activeEn = aiResult?.promptEn ?? fallbackPrompts.promptEn;
  const activeNeg = aiResult?.negativeZh ?? fallbackPrompts.negativeZh;

  const activePrompt = promptLang === "zh" ? activeZh : activeEn;
  const activeNegText = promptLang === "zh" ? activeNeg : (aiResult?.negativeEn ?? fallbackPrompts.negativeEn);
  const openFrames = onOpenFramesStudio ?? ctx?.openFramesStudio;

  const copyPrompt = async (key: string, value: string) => {
    setError(undefined);
    if (await copyToClipboard(value)) {
      setCopiedKey(key);
      if (key === "main") setCopiedPromptOnce(true);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 1800);
    } else {
      setError("复制失败，请手动全选文本框复制");
    }
  };

  return (
    <div className={`byov-card byov-flat ${compact ? "is-compact" : ""} ${embedded ? "is-embedded" : ""}`}>
      {!embedded && (
        <div className="byov-head">
          <div className="byov-head-title">
            <Icon name="film" size={14} />
            <strong>静态图变动画序列帧（3 步零算力向导）</strong>
          </div>
          <span className="byov-free-badge">免费本地 · 0 点数</span>
        </div>
      )}

      {/* 第 1 步：给静图垫纯色底并下载 */}
      <section className={`byov-step-card ${downloadedFrame ? "is-done" : "is-active"}`}>
        <div className="byov-step-head">
          <span className="byov-step-num">{downloadedFrame ? <Icon name="check" size={12} /> : "1"}</span>
          <div className="byov-step-title">
            <strong>给静图垫上纯色背景，下载首帧图</strong>
            <span>防止外部视频 AI 乱补杂乱背景，后续抠像才能干净</span>
          </div>
        </div>

        <div className="byov-step1-grid">
          <div className="byov-step1-controls">
            <div className="byov-upload-row">
              <label className="btn btn-ghost btn-sm byov-upload-label">
                <input
                  type="file"
                  accept="image/*"
                  className="visually-hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) {
                      setDownloadedFrame(false);
                      void loadImageBlob(file, file.name);
                    }
                  }}
                />
                <Icon name="upload" size={13} />{sourcePixels ? `更换原图（${sourceName}）` : "上传透明角色 / 特效 PNG"}
              </label>
              {selectedCanvasAsset && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setDownloadedFrame(false);
                    void loadImageBlob(selectedCanvasAsset.blob, selectedCanvasAsset.fileName);
                  }}
                >
                  <Icon name="image" size={13} />用选中节点「{selectedCanvasAsset.nodeName.slice(0, 8)}」
                </button>
              )}
            </div>
            <div className="byov-bg-pills" role="group" aria-label="首帧垫底模式">
              <button type="button" className={bgMode === "green" ? "on" : ""} onClick={() => changeBgMode("green")}>
                <span><i className="byov-swatch green" aria-hidden="true" />纯绿幕 #00FF00</span>
                <em>角色 / 道具推荐</em>
              </button>
              <button type="button" className={bgMode === "black" ? "on" : ""} onClick={() => changeBgMode("black")}>
                <span><i className="byov-swatch black" aria-hidden="true" />纯黑底 #000000</span>
                <em>火焰 / 光效推荐</em>
              </button>
            </div>
          </div>

          <div className="byov-step1-out">
            {paddedUrl ? (
              <img
                src={paddedUrl}
                alt="垫底首帧预览"
                className={`byov-thumb ${bgMode === "black" ? "is-black" : "is-green"}`}
              />
            ) : (
              <div className="byov-thumb-empty">
                <Icon name="image" size={18} />
                <span>纯色底预览</span>
              </div>
            )}
            <div className="byov-preview-actions">
              <button
                type="button"
                className={`btn btn-sm ${paddedBlob && !downloadedFrame ? "btn-primary" : "btn-ghost"}`}
                disabled={!paddedBlob}
                onClick={exportPaddedFrame}
              >
                <Icon name="download" size={13} />
                {paddedBlob
                  ? downloadedFrame
                    ? "已下载 · 重新导出首帧"
                    : "下载垫底首帧 PNG"
                  : "上传 PNG 后可下载"}
              </button>
              <small className="muted">
                {paddedSize ? `${paddedSize.w}×${paddedSize.h} · 纯本地合成不上传` : "原图仅在浏览器本地处理，不会上传"}
              </small>
            </div>
          </div>
        </div>
      </section>

      {/* 第 2 步：选动作复制提示词，去即梦 / 可灵生成 MP4 */}
      <section className={`byov-step-card ${copiedPromptOnce ? "is-done" : downloadedFrame ? "is-active" : ""}`}>
        <div className="byov-step-head">
          <span className="byov-step-num">{copiedPromptOnce ? <Icon name="check" size={12} /> : "2"}</span>
          <div className="byov-step-title">
            <strong>复制动作提示词，去即梦 / 可灵生成 MP4</strong>
            <span>锁定固定机位与纯色背景，默认用中文即可</span>
          </div>
          <div className="byov-lang-toggle" role="tablist" aria-label="提示词语言">
            <button
              type="button"
              role="tab"
              aria-selected={promptLang === "zh"}
              className={promptLang === "zh" ? "on" : ""}
              onClick={() => setPromptLang("zh")}
            >
              中文（即梦/可灵）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={promptLang === "en"}
              className={promptLang === "en" ? "on" : ""}
              onClick={() => setPromptLang("en")}
            >
              English
            </button>
          </div>
        </div>

        <div className="chip-pick">
          {VIDEO_ACTION_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={action === preset.id ? "on" : ""}
              onClick={() => pickAction(preset.id)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="byov-hint-row">
          <input
            className="fld-input"
            value={customHint}
            onChange={(e) => { setCustomHint(e.target.value); setAiResult(null); }}
            placeholder="可选补充动作细节，如：双手持重剑劈下、衣摆向右飘动…"
          />
          {visionState.status !== "disabled" && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy || visionState.disabled}
              onClick={() => void runVisionReverse()}
              title={!user ? "登录后使用视觉模型识别原图主体外观" : "调用视觉模型识别图片外观细节并反推提示词（0 生图点数）"}
            >
              {busy ? <span className="dc-spin" /> : <Icon name="sparkle" size={13} />}
              {visionState.status === "loading" ? "检查服务…" : !user ? "登录看图反推" : busy ? "识别中…" : "AI 看图反推"}
            </button>
          )}
        </div>

        {aiResult?.subjectSummary && (
          <small className="byov-subject-note">
            已识别主体：{aiResult.subjectSummary}
          </small>
        )}

        {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}

        <div className="byov-prompt-single">
          <textarea className="text-input byov-textarea" rows={3} readOnly value={activePrompt} aria-label="生成视频提示词" />
          <div className="byov-prompt-bar">
            <button
              type="button"
              className={`btn btn-sm ${downloadedFrame && !copiedPromptOnce ? "btn-primary" : "btn-ghost"}`}
              onClick={() => void copyPrompt("main", activePrompt)}
            >
              <Icon name={copiedKey === "main" ? "check" : "copy"} size={13} />
              {copiedKey === "main" ? "已复制提示词" : "一键复制提示词"}
            </button>
            <span className="byov-ext-guide">
              去外部「图生视频」上传第 1 步首帧并粘贴：
              <a href="https://jimeng.jianying.com" target="_blank" rel="noopener noreferrer">即梦 ↗</a>
              <a href="https://klingai.kuaishou.com" target="_blank" rel="noopener noreferrer">可灵 ↗</a>
            </span>
          </div>
          <details className="byov-neg-details">
            <summary>高级选项：负面词（若外部工具支持可粘贴防运镜 / 防阴影）</summary>
            <div className="byov-neg-body">
              <span>{activeNegText}</span>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => void copyPrompt("neg", activeNegText)}>
                <Icon name={copiedKey === "neg" ? "check" : "copy"} size={12} />
                {copiedKey === "neg" ? "已复制" : "复制负面词"}
              </button>
            </div>
          </details>
        </div>
      </section>

      {/* 第 3 步：拿回 MP4 去序列帧工坊自动抠像拆帧 */}
      <section className={`byov-step-card byov-step-final ${downloadedFrame && copiedPromptOnce ? "is-active" : ""}`}>
        <div className="byov-step-head">
          <span className="byov-step-num">3</span>
          <div className="byov-step-title">
            <strong>拿到 MP4 后，拖回序列帧工坊自动抠绿幕拆帧</strong>
            <span>自动识别纯绿幕 / 黑底去背，直接导出游戏精灵图与引擎动画包</span>
          </div>
          {openFrames && (
            <button
              type="button"
              className={`btn btn-sm ${downloadedFrame && copiedPromptOnce ? "btn-primary" : "btn-ghost"}`}
              onClick={openFrames}
            >
              <Icon name="film" size={13} />
              打开序列帧工坊导入 MP4
            </button>
          )}
        </div>
      </section>

      {loginOpen && typeof document !== "undefined" && createPortal(<LoginDialog onClose={() => setLoginOpen(false)} />, document.body)}
    </div>
  );
}

export default VideoReversePromptCard;
