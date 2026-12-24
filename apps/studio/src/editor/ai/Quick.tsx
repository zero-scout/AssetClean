import { useState } from "react";
import type { AiQuota } from "../../account/api";
import { createId, findNode, type StudioAsset } from "../../model";
import { Icon, type IconName } from "../../ui/Icon";
import { costOf, failedCostText, featureOn, hasImage, problemText } from "./common";
import type { AiContext } from "./context";
import { createAiEdit, type ButtonState } from "./client";
import { ASPECT_TEXT, EditResult, useEditFlow } from "./Edit";
import { aspectSupported, cleanName, jobBlob, prepareUpload, resizeTo } from "./images";
import { useAiJobs, useAiRun, useKeptState } from "./jobs";
import { newAsset, setButtonStates } from "./nodes";
import { AiFoot, ImageHistory, JobImage, Note, RunSummary, useImageSource, WorkingCard } from "./ui";

/* ==========================================================================
   AI 快捷功能：选中一张图，点一下就处理。
   去背景 = 抠图（通用）；变清晰 = 高清放大（服务端开通了才能用）；换配色 = 换色；生成按钮三态 = 对按钮图依次生成按下 / 悬停 / 禁用。
   ========================================================================== */

type QuickId = "bg" | "sharp" | "color" | "states";

const STATES: Array<{ id: ButtonState; label: string }> = [
  { id: "pressed", label: "按下" },
  { id: "hover", label: "悬停" },
  { id: "disabled", label: "禁用" },
];

type StateMeta = { state: ButtonState; image: string; nodeId: string; assetId: string; name: string; width: number; height: number; mime: string; applied: boolean };

export default function Quick({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const { source, picker } = useImageSource(ctx, "图片");
  const api = useAiJobs(userId);
  const maskOnly = quota.features?.matting === true;
  const bg = useEditFlow(maskOnly ? "ai-quick-mask" : "ai-quick-bg", userId, ctx, api, maskOnly);
  const sharp = useEditFlow("ai-quick-sharp", userId, ctx, api);
  const color = useEditFlow("ai-quick-color", userId, ctx, api);
  const stateRun = useAiRun<StateMeta>({
    userId,
    storeKey: "ai-quick-states",
    scope: ctx.project.root.id,
    api,
    submit: ({ meta }) => createAiEdit({ task: "button_state", state: meta.state }, meta.image),
  });
  const [active, setActive] = useKeptState<QuickId | null>("ai-quick-active", `${userId}:${ctx.project.root.id}`, null);
  const [colorOpen, setColorOpen] = useState(false);
  const [colorText, setColorText] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [applying, setApplying] = useState(false);

  const cost = costOf(quota, "edit");
  const mattingOn = featureOn(quota, "matting");
  const editOn = featureOn(quota, "edit");
  const upscaleOn = featureOn(quota, "upscale");
  const busy = bg.run.busy || sharp.run.busy || color.run.busy || stateRun.busy || preparing;
  const sourceNode = source?.nodeId ? findNode(ctx.project.root, source.nodeId) : undefined;
  const buttonOk = !!sourceNode && sourceNode.kind === "button";
  const aspectBad = !!source && !aspectSupported(source.width, source.height);

  const launch = async (id: QuickId, task: () => Promise<string | null>) => {
    setProblem(null);
    setMessage(null);
    setPreparing(true);
    const failure = await task();
    setPreparing(false);
    if (failure) setProblem(failure);
    else setActive(id);
  };

  const startBg = () => source && launch("bg", () => bg.begin(source, { task: "matting", mode: "general" }, "去背景"));
  const startSharp = () => source && launch("sharp", () => sharp.begin(source, { task: "upscale", scale: 2 }, "变清晰"));
  const startColor = () => {
    const text = colorText.trim();
    if (!source || !text) return;
    setColorOpen(false);
    void launch("color", () => color.begin(source, { task: "recolor", color: text.slice(0, 60) }, "换配色"));
  };
  const startStates = () => source && launch("states", async () => {
    if (!sourceNode || sourceNode.kind !== "button" || !source.assetId) return "请先选中一个带图片的按钮节点。";
    if (!aspectSupported(source.width, source.height)) return ASPECT_TEXT;
    try {
      const image = await prepareUpload(await source.getBlob());
      const meta = { image, nodeId: sourceNode.id, assetId: source.assetId, name: source.name, width: source.width, height: source.height, mime: source.mime, applied: false };
      stateRun.start(STATES.map((item) => ({ key: item.id, meta: { ...meta, state: item.id } })));
      return null;
    } catch (failure) {
      return problemText(failure, "没能准备图片，请稍后再试。");
    }
  });

  /** 三张状态图都缩回按钮原图的像素尺寸，一次写入按钮的状态图（一个撤销步骤）。 */
  const applyStates = async () => {
    const ready = stateRun.items.filter((view) => view.phase === "done" && !view.meta.applied && view.job && hasImage(view.job));
    if (ready.length === 0 || applying) return;
    const nodeId = ready[0]!.meta.nodeId;
    const node = findNode(ctx.project.root, nodeId);
    if (!node || node.kind !== "button") {
      setMessage({ tone: "err", text: "原来的按钮已经不在画布上，或者不再是按钮了。" });
      return;
    }
    setApplying(true);
    setMessage(null);
    try {
      const made: Partial<Record<ButtonState, StudioAsset>> = {};
      for (const view of ready) {
        const result = await jobBlob(view.job!);
        const original = ctx.project.assets.find((asset) => asset.id === view.meta.assetId);
        if (!original) throw new Error("原图已移除，请重新选择。");
        const out = await resizeTo(result, view.meta.width, view.meta.height, view.meta.mime, original);
        const ext = out.mime === "image/jpeg" ? "jpg" : out.mime === "image/webp" ? "webp" : "png";
        made[view.meta.state] = newAsset(createId("asset"), `${cleanName(node.name, "button")}_${view.meta.state}.${ext}`, out.blob, URL.createObjectURL(out.blob), view.meta.width, view.meta.height);
      }
      ctx.commit((project) => setButtonStates(project, nodeId, made));
      stateRun.patchMeta(ready.map((view) => view.key), { applied: true });
      setMessage({ tone: "ok", text: `已给“${node.name}”写入 ${ready.length} 张状态图，在右侧“导入 Cocos 后”里能看到“切换图片”。按 Ctrl+Z 可以一次退回。` });
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能写入状态图，请稍后再试。") });
    } finally {
      setApplying(false);
    }
  };

  const noImage = !source;
  const items: Array<{ id: QuickId; label: string; hint: string; icon: IconName; points: number; count: number; disabled: boolean; why?: string; run: () => void }> = [
    { id: "bg", label: "去背景", hint: !mattingOn ? "暂未开通" : maskOnly ? "仅调整透明度" : "第三方重绘", icon: "image", points: cost, count: 1, disabled: noImage || !mattingOn || (!maskOnly && aspectBad), run: () => void startBg() },
    { id: "sharp", label: "变清晰", hint: upscaleOn ? "放大 2 倍，边缘更清楚" : "暂未开通", icon: "zoomIn", points: cost, count: 1, disabled: noImage || !upscaleOn, run: () => void startSharp() },
    { id: "color", label: "换配色", hint: editOn ? "整体换一个主色" : "暂未开通", icon: "sparkle", points: cost, count: 1, disabled: noImage || !editOn || aspectBad, run: () => setColorOpen((value) => !value) },
    { id: "states", label: "生成按钮三态", hint: !editOn ? "暂未开通" : buttonOk ? "按下、悬停、禁用各来一张" : "先选中带图片的按钮节点", icon: "button", points: cost * STATES.length, count: STATES.length, disabled: !buttonOk || !editOn, run: () => void startStates() },
  ];

  const stateCounts = stateRun.counts;
  const readyStates = stateRun.items.filter((view) => view.phase === "done" && !view.meta.applied && view.job && hasImage(view.job));
  return (
    <>
      <div className="aigc-body aig-body">
        <p className="tool-lead">选中一张图，点一下就处理。</p>
        <div className="aig-stack">
          {picker}
          <div className="fld">
            <span className="fld-label">常用</span>
            <div className="aig-quick">
              {items.map((item) => {
                const short = quota.available < item.points;
                return (
                  <div key={item.id} className="aig-stack">
                    <button className={`aig-quick-item ${active === item.id || (item.id === "color" && colorOpen) ? "on" : ""}`} disabled={item.disabled || busy || short} title={short ? "本月点数不够" : undefined} onClick={item.run}>
                      <span className="cap-icon"><Icon name={item.icon} size={16} /></span>
                      <span><strong>{item.label}</strong><small>{item.hint}</small></span>
                      <span className="aig-quick-cost">{item.count > 1 ? `共 ${item.count} 张 · ` : ""}消耗 {item.points} 点</span>
                    </button>
                    {item.id === "color" && colorOpen && !item.disabled && (
                      <div className="aig-select-row">
                        <input className="fld-input" style={{ flex: 1 }} autoFocus placeholder="换成什么主色？比如：翠绿" aria-label="换成什么主色" value={colorText} onChange={(event) => setColorText(Array.from(event.target.value).slice(0, 60).join(""))} onKeyDown={(event) => { if (event.key === "Enter") startColor(); }} />
                        <button className="btn btn-primary btn-sm" disabled={!colorText.trim() || busy} onClick={startColor}>开始（消耗 {cost} 点）</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {aspectBad && editOn && <p className="aig-note err" role="alert">{maskOnly ? "这张图的长宽比仅适用于去背景。" : ASPECT_TEXT}</p>}
          {problem && <p className="aig-note err" role="alert">{problem}</p>}
          <Note note={message} />
          {active === "bg" && <EditResult view={bg.current} ctx={ctx} api={api} onRetry={bg.run.retry} patchMeta={bg.run.patchMeta} place />}
          {active === "sharp" && <EditResult view={sharp.current} ctx={ctx} api={api} onRetry={sharp.run.retry} patchMeta={sharp.run.patchMeta} place={false} />}
          {active === "color" && <EditResult view={color.current} ctx={ctx} api={api} onRetry={color.run.retry} patchMeta={color.run.patchMeta} place />}
          {active === "states" && stateRun.items.length > 0 && (
            <div className="aig-stack">
              <RunSummary counts={stateCounts} />
              {stateRun.busy && <WorkingCard title="生成中，通常需要 1 到 2 分钟" detail="三张状态图同时生成。可以先关闭面板，完成后再打开就能看到。" />}
              <div className="aig-states">
                {stateRun.items.map((view) => (
                  <div key={view.key} className={`aig-cell ${view.phase === "failed" ? "err" : ""}`}>
                    <div className="aig-cell-box checker">
                      {view.phase === "done" && view.job && hasImage(view.job) ? <JobImage job={view.job} /> : view.phase === "failed" ? <span><Icon name="alert" size={16} />没有成功</span> : <span><span className="spinner tiny" />{view.phase === "pending" ? "等待提交" : "生成中"}</span>}
                    </div>
                    <span className="aig-state-label">{STATES.find((item) => item.id === view.meta.state)?.label}{view.meta.applied ? " · 已写入" : ""}</span>
                    {view.phase === "failed" && (
                      <>
                        <p className="aig-cell-msg">{view.message} {failedCostText(view.job?.cost)}</p>
                        <div className="aig-actions"><button className="btn btn-ghost btn-sm" onClick={() => stateRun.retry(view.key)} title="重试会再消耗点数"><Icon name="reset" size={14} />重试</button></div>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {!stateRun.busy && (
                <div className="aig-actions">
                  {readyStates.length > 0 && <button className="btn btn-primary btn-sm" disabled={applying} onClick={() => void applyStates()}>{applying ? "正在写入…" : `写入按钮的状态图（${readyStates.length} 张）`}</button>}
                  <button className="btn btn-ghost btn-sm" disabled={applying} onClick={() => { stateRun.clear(); setMessage(null); }}>清空结果</button>
                </div>
              )}
              <span className="aig-fineprint">状态图会缩回按钮原图的尺寸，写进按钮节点的“按下 / 悬停 / 禁用”图，原来的普通态不变。</span>
            </div>
          )}
        </div>
        <ImageHistory jobs={api.jobs} ctx={ctx} filter={(job) => job.kind === "edit" && ["matting", "upscale", "recolor", "button_state"].includes(job.task ?? "")} hint="点开可查看结果" />
      </div>
      <AiFoot quota={quota} points={cost} action={null} legal={maskOnly ? "去背景会发送到本站配置的处理服务，保留原尺寸和解码后的 8 位 sRGB 颜色。透明区域仍有颜色，请勿用于遮挡隐私。" + (editOn ? "其余工具使用第三方 AI 服务。" : "") : undefined} />
    </>
  );
}
