import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { quotaSummary } from "../../account/ai";
import { aiImageUrl, type AiJob, type AiQuota } from "../../account/api";
import { useBetaMode } from "../../account/plans";
import { findNode, type StudioAsset, type UiNode } from "../../model";
import { Dialog } from "../../shell/Dialog";
import { downloadBlob } from "../../tools/download";
import { Icon } from "../../ui/Icon";
import { relativeTime } from "../../workbench/time";
import { failedCostText, problemText, hasImage, isActive, jobTag, statusText } from "./common";
import type { AiContext } from "./context";
import { assetBlob, cleanName, imageSizeOf, jobBlob } from "./images";
import "../aigc-image.css";
import "./aigc-tools.css";

/* ==========================================================================
   AI 工具面板共用的小件：底栏（点数、消耗、说明）、进度卡、来源图片选择、参考图、最近任务、结果预览
   类名都以 aig- 开头；样式在 aigc-tools.css（和生图的 aigc-image.css 一起，晚于 styles.css 加载）
   ========================================================================== */

/** 任务开始（trigger 由 false 变 true）时，把结果区滚进面板的可见范围：表单很长，不然要自己往下翻才看得到进度。 */
export function useReveal<T extends HTMLElement>(trigger: boolean): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const was = useRef(false);
  useEffect(() => {
    if (trigger && !was.current) {
      const timer = window.setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 80);
      was.current = true;
      return () => window.clearTimeout(timer);
    }
    was.current = trigger;
  }, [trigger]);
  return ref;
}

export const LEGAL = "内容将发送至本站配置的 AI 服务，请向部署者确认处理方与保留时间";

/** 底栏：左边剩余点数，右边主按钮（或点数不足时的链接），最下面一行灰色小字说明。 */
export function AiFoot({ quota, points, action, disabledReason, legal = LEGAL }: {
  quota: AiQuota;
  /** 这次操作要消耗的点数；点数不够时按钮换成“查看套餐”链接 */
  points: number;
  action: ReactNode;
  /** 不想让点数文字重复时可传一句话替换剩余点数的说明 */
  disabledReason?: string;
  /** 底部灰色小字；默认是“内容将发送至本站配置的 AI 服务，请向部署者确认处理方与保留时间”，声音换成 站点音频服务 */
  legal?: string;
}) {
  const betaMode = useBetaMode();
  const short = points > 0 && quota.available < points;
  return (
    <div className="aigc-foot aig-foot">
      <span className="muted aig-quota">{disabledReason ?? quotaSummary(quota)}</span>
      {short ? (
        betaMode ? (
          <span className="btn btn-ghost btn-sm" role="status">
            额度不足，本次需要 {points} 点。
          </span>
        ) : (
          <a className="btn btn-ghost btn-sm" href="/pricing" target="_blank" rel="noopener noreferrer">{quota.available <= 0 ? "本月点数已用完" : `点数不足，需要 ${points} 点`} · 查看套餐</a>
        )
      ) : action}
      <p className="aig-legal">{legal}</p>
    </div>
  );
}

/** 按钮上的文案：“开始（消耗 3 点）”“开始（共 3 张 · 消耗 3 点）”。 */
export function costLabel(label: string, points: number, count = 1): string {
  return `${label}（${count > 1 ? `共 ${count} 张 · ` : ""}消耗 ${points} 点）`;
}

/** 生成中：不确定进度条 + 通常要多久 + 可以先关面板。 */
export function WorkingCard({ title, detail, prompt, slow, onWait }: { title: string; detail?: string; prompt?: string; slow?: boolean; onWait?: () => void }) {
  return (
    <div className="aig-card" aria-live="polite">
      {slow ? (
        <>
          <div className="aig-state"><Icon name="clock" size={14} />等待的时间比平时长</div>
          {prompt && <p className="aig-prompt">{prompt}</p>}
          <span className="muted">任务还在服务器上，可以先关闭面板，稍后再打开查看。</span>
          {onWait && <div className="aig-actions"><button className="btn btn-ghost btn-sm" onClick={onWait}>继续等待</button></div>}
        </>
      ) : (
        <>
          <div className="aig-state"><span className="spinner tiny" />{title}</div>
          <div className="aig-bar" role="progressbar" aria-label={title}><i /></div>
          {prompt && <p className="aig-prompt">{prompt}</p>}
          <span className="muted">{detail ?? "可以先关闭面板，完成后再打开就能看到。"}</span>
        </>
      )}
    </div>
  );
}

export function FailCard({ title, message, prompt, cost, onRetry }: { title: string; message: string; prompt?: string; cost?: number; onRetry?: () => void }) {
  return (
    <div className="aig-card err" role="alert">
      <div className="aig-state"><Icon name="alert" size={14} />{title}</div>
      <p>{message}</p>
      <span className="muted">{failedCostText(cost)}</span>
      {prompt && <p className="aig-prompt">{prompt}</p>}
      {onRetry && <div className="aig-actions"><button className="btn btn-ghost btn-sm" onClick={onRetry}><Icon name="reset" size={14} />重试</button></div>}
    </div>
  );
}

/** 整体进度：已完成 / 失败 / 进行中（排队中算进行中）。 */
export function RunSummary({ counts, label = "张" }: { counts: { total: number; pending: number; running: number; done: number; failed: number }; label?: string }) {
  const finished = counts.done + counts.failed;
  return (
    <div className="aig-summary" aria-live="polite">
      <div className="aig-summary-row">
        <strong>共 {counts.total} {label}</strong>
        <span>已完成 {counts.done}</span>
        <span className={counts.failed > 0 ? "err" : ""}>失败 {counts.failed}</span>
        <span>进行中 {counts.running + counts.pending}</span>
      </div>
      <div className="aig-meter" role="progressbar" aria-valuemin={0} aria-valuemax={counts.total} aria-valuenow={finished}><i style={{ width: `${counts.total ? (finished / counts.total) * 100 : 0}%` }} /></div>
    </div>
  );
}

/** 图片读不出来（过期被删、断网）时显示占位，而不是破图。 */
export function JobImage({ job, className }: { job: Pick<AiJob, "id" | "prompt">; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="aig-broken"><Icon name="image" size={16} />图片暂时无法显示</span>;
  return <img className={className} src={aiImageUrl(job.id)} alt={job.prompt} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

/** 提示词的前 12 个字：用作图片节点和文件名（去掉文件名里不能用的字符）。 */
export function nameFromPrompt(prompt: string, fallback: string): string {
  const head = Array.from(prompt.trim()).slice(0, 12).join("").replace(/[\\/:*?"<>|.\r\n\t]+/g, " ").trim();
  return head || fallback;
}

/** 把结果图放进画布 / 下载：同一时间只做一件事，结果用 note 告诉用户。 */
export function useJobImageActions(ctx: AiContext) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const place = useCallback(async (job: AiJob) => {
    if (busyId) return;
    setBusyId(job.id);
    setNote(null);
    try {
      const blob = await jobBlob(job);
      ctx.addImages([new File([blob], `${nameFromPrompt(job.prompt, jobTag(job))}.${blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png"}`, { type: blob.type || "image/png" })]);
      setNote({ tone: "ok", text: "已放进画布，在当前场景的图层里可以找到。" });
    } catch (failure) {
      setNote({ tone: "err", text: problemText(failure, "图片没能放进画布，请稍后再试。") });
    } finally {
      setBusyId(null);
    }
  }, [busyId, ctx]);
  const download = useCallback(async (job: AiJob) => {
    if (busyId) return;
    setBusyId(job.id);
    setNote(null);
    try {
      const blob = await jobBlob(job);
      downloadBlob(blob, `${nameFromPrompt(job.prompt, jobTag(job))}.${blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png"}`);
    } catch (failure) {
      setNote({ tone: "err", text: problemText(failure, "图片没能下载，请稍后再试。") });
    } finally {
      setBusyId(null);
    }
  }, [busyId]);
  return { busyId, note, setNote, place, download };
}

export function Note({ note }: { note: { tone: "ok" | "err"; text: string } | null }) {
  if (!note) return null;
  return <p className={`aig-note ${note.tone}`} role={note.tone === "err" ? "alert" : "status"}>{note.text}</p>;
}

/** 结果大图预览（点最近任务里的图）。 */
export function JobPreview({ job, busy, onClose, onPlace, onDownload }: { job: AiJob; busy: boolean; onClose: () => void; onPlace: () => void; onDownload: () => void }) {
  return createPortal(
    <Dialog
      title="生成结果"
      icon="image"
      width={560}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onDownload}><Icon name="download" size={14} />下载</button>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={onPlace}><Icon name="plus" size={14} />放进画布</button>
        </>
      }
    >
      <div className="aig-preview checker aig-preview-lg"><JobImage job={job} /></div>
      <p className="aig-prompt">{job.prompt}</p>
    </Dialog>,
    document.body,
  );
}

/** 最近任务：带类别标签。图片结果的任务可以点开预览、放进画布；其余的由 onPick 决定。 */
export function RecentJobs({ jobs, filter, activeId, onPick, hint = "图片请及时保存" }: { jobs: AiJob[]; filter: (job: AiJob) => boolean; activeId?: string | null; onPick: (job: AiJob) => void; hint?: string }) {
  const recent = useMemo(() => jobs.filter(filter).slice(0, 10), [jobs, filter]);
  if (recent.length === 0) return null;
  return (
    <section className="aig-recent" aria-label="最近任务">
      <span className="fld-label">最近任务<small>{hint}</small></span>
      <ul>
        {recent.map((job) => (
          <li key={job.id}>
            <button className={job.id === activeId ? "on" : ""} onClick={() => onPick(job)}>
              <span className="aig-thumb checker">
                {hasImage(job) ? <JobImage job={job} /> : isActive(job) ? <span className="spinner tiny" /> : <Icon name={job.status === "failed" ? "alert" : job.media === "audio" ? "play" : job.media === "none" ? "layers" : "image"} size={14} />}
              </span>
              <span className="aig-recent-text">
                <strong><em className="aig-tag">{jobTag(job)}</em>{job.prompt}</strong>
                <small>{statusText(job)} · {relativeTime(job.createdAt)}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 图片结果的最近任务：点开预览，可以放进画布或下载（换皮、抠图等的结果在各自的面板里应用，这里是取回原图用）。 */
export function ImageHistory({ jobs, ctx, filter, hint }: { jobs: AiJob[]; ctx: AiContext; filter: (job: AiJob) => boolean; hint?: string }) {
  const actions = useJobImageActions(ctx);
  const [viewing, setViewing] = useState<AiJob | null>(null);
  return (
    <>
      <Note note={actions.note} />
      <RecentJobs jobs={jobs} filter={filter} hint={hint} onPick={(job) => { if (hasImage(job)) setViewing(job); }} />
      {viewing && <JobPreview job={viewing} busy={actions.busyId === viewing.id} onClose={() => setViewing(null)} onDownload={() => void actions.download(viewing)} onPlace={() => { const job = viewing; setViewing(null); void actions.place(job); }} />}
    </>
  );
}

/* ---------- 来源图片：画布上选中的图片节点，或者上传 ---------- */

export type ImageSource = {
  kind: "node" | "upload";
  name: string;
  nodeId?: string;
  assetId?: string;
  /** 原图的像素尺寸 */
  width: number;
  height: number;
  /** 显示用的地址 */
  previewUrl: string;
  /** 节点原来的格式（缩回原尺寸时保持） */
  mime: string;
  getBlob: () => Promise<Blob>;
};

/** 选中的节点里，最后一个带图片资源（且读得到图片）的图片 / 按钮节点。 */
export function selectedImageNodes(ctx: AiContext): Array<{ node: UiNode; asset: StudioAsset }> {
  const result: Array<{ node: UiNode; asset: StudioAsset }> = [];
  const assets = new Map(ctx.project.assets.map((asset) => [asset.id, asset]));
  for (const id of ctx.selection) {
    const node = findNode(ctx.project.root, id);
    if (!node || (node.kind !== "image" && node.kind !== "button") || !node.assetId) continue;
    const asset = assets.get(node.assetId);
    if (!asset || asset.kind === "bitmap-font" || (!asset.blob && !asset.previewUrl)) continue;
    result.push({ node, asset });
  }
  return result;
}

export function useImageSource(ctx: AiContext, label = "图片") {
  const [upload, setUpload] = useState<{ file: File; url: string; width: number; height: number } | null>(null);
  const [prefer, setPrefer] = useState<"node" | "upload" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const uploadUrl = useRef<string | null>(null);
  useEffect(() => () => {
    if (uploadUrl.current) URL.revokeObjectURL(uploadUrl.current);
  }, []);

  const picked = selectedImageNodes(ctx).at(-1);
  const source = useMemo<ImageSource | null>(() => {
    // 上传过图片并且选了“用上传的”就用上传的；否则优先用画布上选中的
    const fromNode = picked && !(prefer === "upload" && upload) ? picked : undefined;
    if (fromNode) {
      const { node, asset } = fromNode;
      return {
        kind: "node",
        name: node.name,
        nodeId: node.id,
        assetId: asset.id,
        width: asset.width ?? Math.round(node.frame.width),
        height: asset.height ?? Math.round(node.frame.height),
        previewUrl: asset.previewUrl ?? "",
        mime: asset.mimeType,
        getBlob: () => assetBlob(asset),
      };
    }
    if (upload) {
      return { kind: "upload", name: cleanName(upload.file.name, "图片"), width: upload.width, height: upload.height, previewUrl: upload.url, mime: upload.file.type || "image/png", getBlob: async () => upload.file };
    }
    return null;
  }, [picked, prefer, upload]);

  const choose = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setProblem(null);
    try {
      if (!file.type.startsWith("image/")) throw new Error("请选择图片文件（PNG、JPEG、WebP）");
      const size = await imageSizeOf(file);
      if (uploadUrl.current) URL.revokeObjectURL(uploadUrl.current);
      const url = URL.createObjectURL(file);
      uploadUrl.current = url;
      setUpload({ file, url, ...size });
      setPrefer("upload");
    } catch (failure) {
      setProblem(problemText(failure, "这张图片读不出来"));
    }
  };

  const picker = (
    <div className="fld">
      <span className="fld-label">{label}</span>
      {source ? (
        <div className="aig-source">
          <span className="aig-thumb aig-thumb-lg checker">{source.previewUrl && <img src={source.previewUrl} alt="" />}</span>
          <span className="aig-recent-text">
            <strong>{source.name}</strong>
            <small>{source.width} × {source.height} · {source.kind === "node" ? "画布上选中的图片" : "上传的图片"}</small>
          </span>
        </div>
      ) : (
        <p className="aig-empty">先在画布上选中一张图片，或者上传一张。</p>
      )}
      <div className="aig-actions">
        <label className="btn btn-ghost btn-sm aig-file"><Icon name="upload" size={14} />{upload ? "换一张上传的图" : "上传图片…"}<input type="file" accept="image/png,image/jpeg,image/webp" className="visually-hidden" onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; void choose(files); }} /></label>
        {picked && source?.kind === "upload" && <button className="btn btn-ghost btn-sm" onClick={() => setPrefer("node")}>改用画布上选中的图片</button>}
        {upload && source?.kind === "node" && <button className="btn btn-ghost btn-sm" onClick={() => setPrefer("upload")}>改用上传的图片</button>}
      </div>
      {problem && <p className="aig-note err" role="alert">{problem}</p>}
    </div>
  );
  return { source, picker, uploaded: upload };
}

/* ---------- 参考图（最多 N 张）：从电脑上传，或用画布上选中的图片节点 ---------- */

export type RefImage = { id: string; name: string; blob: Blob; url: string; own: boolean };

export function useRefImages(ctx: AiContext, max: number, label: string, hint: string) {
  const [refs, setRefs] = useState<RefImage[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const refsRef = useRef(refs);
  refsRef.current = refs;
  useEffect(() => () => {
    for (const ref of refsRef.current) if (ref.own) URL.revokeObjectURL(ref.url);
  }, []);

  const add = async (files: File[]) => {
    setProblem(null);
    const room = max - refsRef.current.length;
    const take = files.filter((file) => file.type.startsWith("image/")).slice(0, Math.max(0, room));
    if (take.length === 0) {
      setProblem(room <= 0 ? `最多 ${max} 张` : "请选择图片文件（PNG、JPEG、WebP）");
      return;
    }
    setRefs((current) => [...current, ...take.map((file, index) => ({ id: `${Date.now()}-${index}-${file.name}`, name: file.name, blob: file as Blob, url: URL.createObjectURL(file), own: true }))].slice(0, max));
  };
  const nodes = selectedImageNodes(ctx);
  const addFromSelection = async () => {
    setProblem(null);
    try {
      const have = new Set(refsRef.current.map((ref) => ref.id));
      const fresh = nodes.filter(({ asset }) => !have.has(`asset-${asset.id}`)).slice(0, Math.max(0, max - refsRef.current.length));
      if (fresh.length === 0) {
        setProblem(refsRef.current.length >= max ? `最多 ${max} 张` : "选中的图片已经在里面了");
        return;
      }
      const added: RefImage[] = [];
      for (const { node, asset } of fresh) added.push({ id: `asset-${asset.id}`, name: node.name, blob: await assetBlob(asset), url: asset.previewUrl ?? "", own: false });
      setRefs((current) => [...current, ...added].slice(0, max));
    } catch (failure) {
      setProblem(problemText(failure, "没能读取选中的图片"));
    }
  };
  const remove = (id: string) => {
    setRefs((current) => {
      const gone = current.find((ref) => ref.id === id);
      if (gone?.own) URL.revokeObjectURL(gone.url);
      return current.filter((ref) => ref.id !== id);
    });
  };

  const picker = (
    <div className="fld">
      <span className="fld-label">{label}<small>{hint}</small></span>
      <div className="aig-refs">
        {refs.map((ref) => (
          <span key={ref.id} className="aig-ref checker" title={ref.name}>
            <img src={ref.url} alt={ref.name} />
            <button className="aig-ref-x" onClick={() => remove(ref.id)} aria-label={`移除 ${ref.name}`}><Icon name="close" size={12} /></button>
          </span>
        ))}
        {refs.length < max && (
          <label className="aig-ref aig-ref-add" title="从电脑上传">
            <input type="file" accept="image/png,image/jpeg,image/webp" multiple className="visually-hidden" onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; void add(files); }} />
            <Icon name="plus" size={16} />
          </label>
        )}
      </div>
      {nodes.length > 0 && refs.length < max && <button className="btn btn-ghost btn-sm aig-self-start" onClick={() => void addFromSelection()}>用画布上选中的图片</button>}
      {problem && <p className="aig-note err" role="alert">{problem}</p>}
    </div>
  );
  return { refs, picker, clear: () => { for (const ref of refsRef.current) if (ref.own) URL.revokeObjectURL(ref.url); setRefs([]); } };
}
