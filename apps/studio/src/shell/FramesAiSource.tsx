import { useEffect, useMemo, useRef, useState } from "react";
import { applyAiQuota, useAiQuota } from "../account/ai";
import { aiImageUrl, createAiImage, fetchAiJob, fetchAiResult, useAccount, type AiImageSize } from "../account/api";
import { costOf, featureOn } from "../editor/ai/common";
import { loadPixels, type Pixels } from "../tools/image";
import { loadPresets, STYLE_PRESETS_KEY, type LocalPreset } from "../tools/presets";
import { alignFrames, buildAiSpriteSheetPrompt, sliceSpriteSheet, type FrameAlignAnchor, type SpriteSheetCleanup } from "../tools/spritesheet";
import { Icon } from "../ui/Icon";
import { buildEntriesAsync, FRAMES_MODE_LABEL, revokeFrameEntries, type FrameSourceJob } from "./frames-source";

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("操作已取消");
      err.name = "AbortError";
      reject(err);
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      const err = new Error("操作已取消");
      err.name = "AbortError";
      reject(err);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

type CachedAiSheet = {
  pixels: Pixels;
  previewUrl: string;
  cols: number;
  rows: number;
  stem: string;
};

const AI_SHEET_SAMPLES: Array<{ label: string; prompt: string; motion: string; cols: number; rows: number; transparent: boolean }> = [
  { label: "金币旋转", prompt: "golden RPG game coin icon with star emblem", motion: "smooth 360 degree horizontal Y-axis rotation with specular glint", cols: 4, rows: 2, transparent: true },
  { label: "火焰特效", prompt: "stylized orange golden fireball flame VFX", motion: "flickering upward burst cycle from ignition to bright loop", cols: 4, rows: 2, transparent: false },
  { label: "Q版待机", prompt: "cute chibi knight character holding tiny sword", motion: "gentle idle breathing bounce, cape sway and subtle blink", cols: 2, rows: 2, transparent: true },
  { label: "剑光斩击", prompt: "cyan glowing crescent sword slash arc VFX", motion: "diagonal slash sweep growing from spark to fade-out trail", cols: 3, rows: 2, transparent: false },
];

export function FramesAiSource({ active, job, onLogin }: {
  active: boolean;
  job: FrameSourceJob;
  onLogin: () => void;
}) {
  // 模式 3：AI 生成雪碧图
  const { user } = useAccount();
  const quota = useAiQuota(true);
  const stylePresets = useMemo<LocalPreset[]>(() => loadPresets(STYLE_PRESETS_KEY), []);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiMotion, setAiMotion] = useState("");
  const [aiCols, setAiCols] = useState(2);
  const [aiRows, setAiRows] = useState(2);
  const [aiSize, setAiSize] = useState<AiImageSize>("1024x1024");
  const [aiTransparent, setAiTransparent] = useState(true);
  const [aiCleanup, setAiCleanup] = useState<SpriteSheetCleanup>("none");
  const [aiAlign, setAiAlign] = useState<FrameAlignAnchor>("bottom");
  const [selectedStyle, setSelectedStyle] = useState("");
  const [aiCached, setAiCachedState] = useState<CachedAiSheet>();

  const aiCachedRef = useRef<CachedAiSheet | undefined>(undefined);

  const setAiCached = (next: CachedAiSheet | undefined) => {
    const prev = aiCachedRef.current;
    if (prev && prev !== next && prev.previewUrl.startsWith("blob:")) URL.revokeObjectURL(prev.previewUrl);
    aiCachedRef.current = next;
    setAiCachedState(next);
  };

  useEffect(() => () => {
    const cached = aiCachedRef.current;
    if (cached?.previewUrl.startsWith("blob:")) URL.revokeObjectURL(cached.previewUrl);
  }, []);

  const sliceCachedAiSheet = async (sheet: CachedAiSheet, nextCols: number, nextRows: number, nextCleanup: SpriteSheetCleanup, nextAlign: FrameAlignAnchor, signal?: AbortSignal) => {
    const sliced = sliceSpriteSheet(sheet.pixels, {
      cols: nextCols,
      rows: nextRows,
      cleanup: nextCleanup,
      tolerance: 28,
      skipEmpty: true,
    });
    if (sliced.length === 0) throw new Error("切出来的帧都是空的，可以切换“保持原样/去纯色/黑底透明”或调整网格再试");
    const aligned = alignFrames(sliced, nextAlign);
    const entries = await buildEntriesAsync(aligned, sheet.stem, signal);
    if (signal?.aborted) {
      revokeFrameEntries(entries);
      return;
    }
    job.publish(entries, `已从 AI 雪碧图切出 ${aligned.length} 帧（${aligned[0]!.width}×${aligned[0]!.height}）`, sheet.stem);
  };

  const runAiSheet = async () => {
    if (!aiPrompt.trim()) return;
    await job.run("AI 生成序列帧失败", async (signal, progress) => {
      const styleObj = stylePresets.find((item) => item.name === selectedStyle);
      const stylePrompt = styleObj ? `${styleObj.tag} ${styleObj.desc}`.trim() : "";
      const fullPrompt = buildAiSpriteSheetPrompt(aiPrompt, {
        cols: aiCols,
        rows: aiRows,
        motion: aiMotion,
        stylePrompt,
        transparent: aiTransparent,
      });
      progress("提交 AI 任务…");
      const { job, quota: nextQuota } = await createAiImage(fullPrompt, aiTransparent, { size: aiSize });
      if (signal.aborted) return;
      if (user) applyAiQuota(user.id, nextQuota);

      let current = job;
      for (let attempt = 0; attempt < 90; attempt += 1) {
        if (signal.aborted) return;
        if (current.status === "done" || current.status === "failed") break;
        progress(current.status === "running" ? "AI 绘制雪碧图中…" : "排队等待生成…");
        await wait(1600, signal);
        if (signal.aborted) return;
        current = (await fetchAiJob(current.id)).job;
      }
      if (signal.aborted) return;
      if (current.status !== "done") throw new Error(current.error || "AI 生成超时或失败，请稍后重试");

      progress("下载并自动切帧…");
      const res = await fetchAiResult(aiImageUrl(current.id), signal);
      if (!res.ok) throw new Error(`拉取生成结果失败 (${res.status})`);
      const blob = await res.blob();
      if (signal.aborted) return;
      const pixels = await loadPixels(blob);
      if (signal.aborted) return;
      const stem = aiPrompt.trim().replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "_").slice(0, 24) || "ai_sprite";
      const previewUrl = URL.createObjectURL(blob);
      const cached: CachedAiSheet = { pixels, previewUrl, cols: aiCols, rows: aiRows, stem };
      setAiCached(cached);
      await sliceCachedAiSheet(cached, aiCols, aiRows, aiCleanup, aiAlign, signal);
    });
  };

  const betaFreeRem = quota?.betaFreeImage?.remaining ?? 0;
  const aiCost = quota ? (betaFreeRem > 0 ? 0 : costOf(quota, "generate")) : 1;
  const hasAiQuota = Boolean(quota && (betaFreeRem > 0 || quota.available >= aiCost));
  const canAi = Boolean(user && quota && featureOn(quota, "generate") && hasAiQuota);

  if (!active) return null;
  return (
    <div className="fs-panel">
      <div className="fs-upload-zone" data-frames-tour="frames-upload">
        <div className="fld">
          <span className="fld-label">快速示例</span>
          <div className="chip-pick">
            {AI_SHEET_SAMPLES.map((sample) => (
              <button
                key={sample.label}
                type="button"
                className={aiPrompt === sample.prompt ? "on" : ""}
                onClick={() => {
                  setAiPrompt(sample.prompt);
                  setAiMotion(sample.motion);
                  setAiCols(sample.cols);
                  setAiRows(sample.rows);
                  setAiTransparent(sample.transparent);
                  setAiCleanup(sample.transparent ? "none" : "black");
                  job.setName(sample.label);
                }}
              >
                {sample.label}
              </button>
            ))}
          </div>
        </div>

        <label className="fld">
          <span className="fld-label">主体描述（中英文皆可）</span>
          <textarea className="text-input" rows={2} value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} placeholder="比如：Q版海盗猫咪角色挥剑攻击、金色宝石旋转闪光…" />
        </label>

        <label className="fld">
          <span className="fld-label">动作过程描述（可选）</span>
          <input className="fld-input" value={aiMotion} onChange={(e) => setAiMotion(e.target.value)} placeholder="比如：抬手蓄力 → 向前挥斩 → 收招回到待机" />
        </label>
      </div>

      <div className="fs-grid-2">
        <div className="fld">
          <span className="fld-label">网格帧数</span>
          <div className="segmented">
            {([[2, 2, "2×2 (4帧)"], [3, 2, "3×2 (6帧)"], [4, 2, "4×2 (8帧)"], [4, 4, "4×4 (16帧)"]] as Array<[number, number, string]>).map(([c, r, text]) => (
              <button
                key={text}
                type="button"
                className={aiCols === c && aiRows === r ? "on" : ""}
                onClick={() => { setAiCols(c); setAiRows(r); setAiSize(c === 4 && r === 2 ? "1536x1024" : "1024x1024"); }}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
        <div className="fld">
          <span className="fld-label">生成画幅</span>
          <div className="segmented">
            {([["1024x1024", "1024 方图"], ["1536x1024", "1536 宽屏"]] as Array<[AiImageSize, string]>).map(([val, text]) => (
              <button key={val} type="button" className={aiSize === val ? "on" : ""} onClick={() => setAiSize(val)}>{text}</button>
            ))}
          </div>
        </div>
      </div>

      {stylePresets.length > 0 && (
        <div className="fld">
          <span className="fld-label">套用本地风格预设</span>
          <div className="chip-pick">
            <button type="button" className={selectedStyle === "" ? "on" : ""} onClick={() => setSelectedStyle("")}>默认</button>
            {stylePresets.map((item) => (
              <button key={item.name} type="button" className={selectedStyle === item.name ? "on" : ""} onClick={() => setSelectedStyle(item.name)}>{item.name}</button>
            ))}
          </div>
        </div>
      )}

      <div className="fs-grid-2" data-frames-tour="frames-bg">
        <div className="fld fld-row">
          <div><span className="fld-label">请求透明背景</span><small>关掉适合火焰等光效后用黑底透明</small></div>
          <button type="button" className={`switch ${aiTransparent ? "on" : ""}`} role="switch" aria-checked={aiTransparent} aria-label="请求透明背景" onClick={() => setAiTransparent(!aiTransparent)}><span /></button>
        </div>
        <div className="fld">
          <span className="fld-label">后处理与对齐</span>
          <div className="segmented">
            {([["none", "直接用"], ["solid", "抠纯色"], ["black", "黑底透明"]] as Array<[SpriteSheetCleanup, string]>).map(([val, text]) => (
              <button key={val} type="button" className={aiCleanup === val ? "on" : ""} onClick={() => setAiCleanup(val)}>{text}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="tool-run" data-frames-tour="frames-run">
        <span className="tool-run-note">
          {!user
            ? "需先登录后使用 AI 生成雪碧图"
            : !quota || !featureOn(quota, "generate")
              ? "当前账号暂未开通 AI 生图能力"
              : !hasAiQuota
                ? "本月可用点数不足"
                : (job.busyMode === "ai" && job.progress)
                  || (job.busyMode !== null && job.busyMode !== "ai" ? `「${FRAMES_MODE_LABEL[job.busyMode]}」正在后台处理中…` : "")
                  || (betaFreeRem > 0 && quota.betaFreeImage
                    ? `今日免费剩余 ${betaFreeRem} / ${quota.betaFreeImage.limit} 张（本次免扣点数）`
                    : `将消耗 ${aiCost} 点（剩余 ${quota.available} 点）`)}
        </span>
        {!user ? (
          <button type="button" className="btn btn-primary" onClick={() => onLogin()}>
            <Icon name="users" size={14} />登录账号
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={job.busyMode === "ai" || !canAi || !aiPrompt.trim()} onClick={() => void runAiSheet()}>
            {job.busyMode === "ai" ? <span className="dc-spin" /> : <Icon name="sparkle" size={14} />}
            {job.busyMode === "ai" ? "生成中…" : aiCost === 0 ? "AI 生成雪碧图（本次免费）" : "AI 生成雪碧图并切帧"}
          </button>
        )}
      </div>

      {aiCached && (
        <div className="fs-ai-repack">
          <img src={aiCached.previewUrl} alt="AI 生成的原雪碧图" />
          <div>
            <strong>AI 原图已缓存 · 调整切片参数可免费重切（不重复扣点数）</strong>
            <div className="fs-repack-actions">
              <select className="select" value={`${aiCols}x${aiRows}`} onChange={(e) => {
                const [c, r] = e.target.value.split("x").map(Number);
                if (c && r) { setAiCols(c); setAiRows(r); }
              }}>
                <option value="2x2">2×2 网格</option>
                <option value="3x2">3×2 网格</option>
                <option value="4x2">4×2 网格</option>
                <option value="4x4">4×4 网格</option>
              </select>
              <select className="select" value={aiAlign} onChange={(e) => setAiAlign(e.target.value as FrameAlignAnchor)}>
                <option value="bottom">脚底对齐</option>
                <option value="center">画面居中</option>
                <option value="none">不裁切</option>
              </select>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={job.busyMode === "ai"}
                onClick={() => {
                  void job.run("重切失败", (signal) =>
                    sliceCachedAiSheet(aiCached, aiCols, aiRows, aiCleanup, aiAlign, signal), true);
                }}
              >
                <Icon name="reset" size={13} />免费重切
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
