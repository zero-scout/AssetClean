import { useState, type ReactNode } from "react";
import type { AiJob, AiQuota } from "../../account/api";
import { createId, findNode } from "../../model";
import { Icon } from "../../ui/Icon";
import { costOf, hasImage, problemText } from "./common";
import { commitCanvasResult } from "./canvas-agent";
import type { AiContext } from "./context";
import { createAiEdit, type EditParams } from "./client";
import { aspectSupported, cleanName, imageSizeOf, imageVersion, jobBlob, prepareMattingUpload, prepareUpload, readMattingResult, resizeTo, targetSize } from "./images";
import { useAiJobs, useAiRun, type JobsApi, type RunView } from "./jobs";
import { effectiveLockedIds, newAsset, replaceInPlace, swapNodeAsset } from "./nodes";
import { AiFoot, costLabel, FailCard, ImageHistory, JobImage, Note, useImageSource, useJobImageActions, useReveal, WorkingCard, type ImageSource } from "./ui";
import { relativeTime } from "../../workbench/time";

/* ==========================================================================
   单张图片的 AI 改图：抠图、高清放大、换色（“快捷功能”里也用）。
   选一张图（画布上选中的图片节点，或者上传）→ 提交 → 预览（棋盘格底）→ 替换画布上的图 / 作为新图放进画布 / 下载。
   ========================================================================== */

export const ASPECT_TEXT = "这张图的长宽比太极端，暂不支持，请先裁成接近正方形的区域。";

export type EditMeta = {
  params: EditParams;
  label: string;
  name: string;
  nodeId?: string;
  assetId?: string;
  /** 原图的像素尺寸和格式 */
  width: number;
  height: number;
  mime: string;
  fromUpload: boolean;
  maskOnly: boolean;
  image: string;
  sourceVersion?: string;
  applied?: "replaced";
};

export function useEditFlow(storeKey: string, userId: number, ctx: AiContext, api: JobsApi, maskOnly = false) {
  const run = useAiRun<EditMeta>({
    userId,
    storeKey,
    scope: ctx.project.root.id,
    api,
    submit: ({ meta }) => createAiEdit(meta.params, meta.image, undefined, meta.maskOnly),
  });
  /** 提交一个任务；返回错误文字（没提交成功时）。 */
  const begin = async (source: ImageSource, params: EditParams, label: string): Promise<string | null> => {
    if (!maskOnly && !aspectSupported(source.width, source.height)) return ASPECT_TEXT;
    try {
      const blob = await source.getBlob();
      const { width, height, dataUrl } = maskOnly
        ? await prepareMattingUpload(blob)
        : { width: source.width, height: source.height, dataUrl: await prepareUpload(blob) };
      const sourceVersion = maskOnly && source.assetId ? imageVersion(ctx.project.assets.find(asset => asset.id === source.assetId)) : undefined;
      run.start([{ key: `${Date.now()}`, meta: {
        params, label, name: source.name, nodeId: source.nodeId, assetId: source.assetId, width, height,
        mime: source.mime, fromUpload: source.kind === "upload", maskOnly, image: dataUrl, sourceVersion,
      } }]);
      return null;
    } catch (failure) {
      return problemText(failure, "没能准备图片，请稍后再试。");
    }
  };
  return { run, current: run.items[0] as RunView<EditMeta> | undefined, begin };
}

function extOf(mime: string): string {
  return mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
}

/** 把结果换进画布上的节点：抠图、放大另存为新资源（旧资源没人用了就去掉），换色在原资源上换图（和换皮一样）。节点的位置和显示尺寸不变。 */
async function replaceOnCanvas(ctx: AiContext, meta: EditMeta, job: AiJob): Promise<string> {
  if (!meta.nodeId || !findNode(ctx.project.root, meta.nodeId)) throw new Error("原来的节点已经不在画布上了，可以改用“作为新图放进画布”。");
  const nodeId = meta.nodeId;
  const result = await jobBlob(job);
  const origin = { width: meta.width, height: meta.height };
  const task = meta.params.task;
  const stem = cleanName(meta.name, "图片");
  if (meta.maskOnly) {
    const { blob, width, height } = await readMattingResult(result, origin);
    const url = URL.createObjectURL(blob);
    const asset = newAsset(createId("asset"), `${stem}_matting.png`, blob, url, width, height);
    asset.slice = ctx.project.assets.find(item => item.id === meta.assetId)?.slice;
    try {
      commitCanvasResult(ctx, ctx.project, swapNodeAsset(ctx.project, nodeId, asset));
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  } else if (task === "recolor" && meta.assetId) {
    const original = ctx.project.assets.find((asset) => asset.id === meta.assetId);
    if (!original) throw new Error("原图已移除，请重新选择。");
    const out = await resizeTo(result, origin.width, origin.height, meta.mime, original);
    const replacement = { assetId: meta.assetId, nodeIds: [nodeId], blob: out.blob, previewUrl: URL.createObjectURL(out.blob), mime: out.mime, width: origin.width, height: origin.height, newId: createId("asset"), suffix: "_recolor" };
    ctx.commit((project) => replaceInPlace(project, [replacement]));
  } else {
    const resultSize = job.width && job.height ? { width: job.width, height: job.height } : await imageSizeOf(result);
    const size = targetSize(origin, resultSize, task === "upscale" ? "result" : "limit");
    const mime = task === "upscale" && (meta.mime === "image/jpeg" || meta.mime === "image/webp") ? meta.mime : "image/png";
    const out = await resizeTo(result, size.width, size.height, mime);
    const asset = newAsset(createId("asset"), `${stem}_${task === "upscale" ? "2x" : "matting"}.${extOf(out.mime)}`, out.blob, URL.createObjectURL(out.blob), size.width, size.height);
    ctx.commit((project) => swapNodeAsset(project, nodeId, asset));
  }
  return task === "upscale" ? "已替换画布上的图，节点的位置和显示尺寸没有变。按 Ctrl+Z 可以退回。" : "已替换画布上的图，节点的位置和尺寸没有变。按 Ctrl+Z 可以退回。";
}

/** 单个改图任务的状态和结果：生成中 / 失败 / 预览 + 动作。 */
export function EditResult({ view, ctx, api, onRetry, patchMeta, place, children }: {
  view: RunView<EditMeta> | undefined;
  ctx: AiContext;
  api: JobsApi;
  onRetry: (key: string) => void;
  patchMeta: (keys: string[], patch: Partial<EditMeta>) => void;
  /** 是否提供“作为新图放进画布”（来源是上传的图片、没法替换时一定提供） */
  place: boolean;
  /** 放在预览下面的说明 */
  children?: ReactNode;
}) {
  const actions = useJobImageActions(ctx);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  if (!view) return null;
  if (view.phase === "failed") return <FailCard title={`${view.meta.label}没有成功`} message={view.message ?? "服务暂时没能完成这个任务。"} cost={view.job?.cost} onRetry={() => onRetry(view.key)} />;
  if (view.phase !== "done" || !view.job) {
    return <WorkingCard title={view.meta.maskOnly ? "正在分离主体与背景" : "生成中，通常需要 1 到 2 分钟"} prompt={view.meta.name} slow={view.slow} onWait={() => view.job && api.extend(view.job.id)} detail="可以先关闭面板，完成后再打开就能看到结果。" />;
  }
  const job = view.job;
  if (!hasImage(job)) return <p className="aig-info">结果图片已过期，需要的话可以重新生成。</p>;
  const { nodeId, assetId, maskOnly, sourceVersion } = view.meta;
  const canReplace = !!nodeId && (!maskOnly || (
    !!sourceVersion && imageVersion(ctx.project.assets.find(asset => asset.id === assetId)) === sourceVersion &&
    findNode(ctx.project.root, nodeId)?.assetId === assetId && !effectiveLockedIds(ctx.project).has(nodeId)
  ));
  const doReplace = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await replaceOnCanvas(ctx, view.meta, job);
      patchMeta([view.key], { applied: "replaced" });
      setMessage({ tone: "ok", text });
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能替换，请稍后再试。") });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="aig-card">
      <div className="aig-preview checker aig-preview-static"><JobImage job={job} /></div>
      <span className="muted">{view.meta.label} · {job.width && job.height ? `${job.width} × ${job.height} · ` : ""}{relativeTime(job.finishedAt ?? job.createdAt)}</span>
      {maskOnly && nodeId && !canReplace && !view.meta.applied && <span className="muted">原图已更改或锁定。可将结果作为新图放入画布。</span>}
      {children}
      <div className="aig-actions">
        {canReplace && <button className="btn btn-primary btn-sm" disabled={busy || actions.busyId === job.id} onClick={() => void doReplace()}>{view.meta.applied ? "再替换一次" : "替换画布上的图"}</button>}
        {(place || !canReplace) && <button className={`btn btn-sm ${canReplace ? "btn-ghost" : "btn-primary"}`} disabled={busy || actions.busyId === job.id} onClick={() => void actions.place(job)}><Icon name="plus" size={14} />作为新图放进画布</button>}
        <button className="btn btn-ghost btn-sm" disabled={busy || actions.busyId === job.id} onClick={() => void actions.download(job)}><Icon name="download" size={14} />下载</button>
      </div>
      <Note note={message ?? actions.note} />
    </div>
  );
}

/* ---------- 抠图、放大的面板 ---------- */

export default function EditPanel({ task, quota, userId, ctx, lead, startLabel, options, params, notice }: {
  task: "matting" | "upscale";
  quota: AiQuota;
  userId: number;
  ctx: AiContext;
  lead: string;
  startLabel: string;
  options?: ReactNode;
  params: EditParams;
  /** 面板上写明的说明 */
  notice?: string;
}) {
  const { source, picker } = useImageSource(ctx, "图片");
  const api = useAiJobs(userId);
  const maskOnly = task === "matting" && quota.features?.matting === true;
  const flow = useEditFlow(maskOnly ? "ai-edit-mask" : `ai-edit-${task}`, userId, ctx, api, maskOnly);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cost = costOf(quota, "edit");
  const resultRef = useReveal<HTMLDivElement>(flow.run.busy);

  const start = async () => {
    if (!source || preparing) return;
    setPreparing(true);
    setProblem(null);
    const failure = await flow.begin(source, params, task === "matting" ? "抠图" : "高清放大");
    if (failure) setProblem(failure);
    setPreparing(false);
  };

  const current = flow.current;
  const sourceBad = !maskOnly && source && !aspectSupported(source.width, source.height);
  return (
    <>
      <div className="aigc-body aig-body">
        <p className="tool-lead">{lead}</p>
        <div className="aig-stack">
          {picker}
          {options}
          {notice && <p className="aig-info">{notice}</p>}
          {sourceBad && <p className="aig-note err" role="alert">{ASPECT_TEXT}</p>}
          {problem && <p className="aig-note err" role="alert">{problem}</p>}
          <div ref={resultRef}><EditResult view={current} ctx={ctx} api={api} onRetry={flow.run.retry} patchMeta={flow.run.patchMeta} place={task === "matting"} /></div>
        </div>
        <ImageHistory jobs={api.jobs} ctx={ctx} filter={(job) => job.kind === "edit" && job.task === task} hint="点开可查看结果" />
      </div>
      <AiFoot
        quota={quota}
        points={cost}
        legal={maskOnly ? "原图会发送至本站配置的处理服务，请向部署者确认数据去向与保留时间。" : undefined}
        action={
          <button className="btn btn-primary btn-sm" disabled={!source || !!sourceBad || preparing || flow.run.busy} onClick={() => void start()}>
            <Icon name={task === "matting" ? "image" : "zoomIn"} size={14} />{preparing ? "正在准备…" : flow.run.busy ? "处理中…" : costLabel(startLabel, cost)}
          </button>
        }
      />
    </>
  );
}
