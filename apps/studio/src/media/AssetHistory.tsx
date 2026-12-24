import { useEffect, useState } from "react";
import { Button, Dialog } from "@ui";
import { aiImageUrl, fetchAiResult, isSigningOut, peekUserId, type AiJob, type MediaKind } from "../account/api";
import { useAiQuota } from "../account/ai";
import { failedCostText, isActive, jobTag, statusText } from "../editor/ai/common";
import { useAiJobs } from "../editor/ai/jobs";
import { navigateTo, navigateToStudio } from "../router";
import { downloadBlob } from "../tools/download";
import { Icon } from "../ui/Icon";
import { mediaKind } from "./transfer";
import MediaDialog, { titles } from "./MediaDialog";

type View = { kind: MediaKind; id?: string; source?: File };
const current = (id: number) => peekUserId() === id && !isSigningOut();
const date = (time: number) => new Date(time).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function ImageRecord({ job, owner, open }: { job: AiJob; owner: number; open: (view: View) => void }) {
  const quota = useAiQuota();
  const [asset, setAsset] = useState<{ file: File; url: string }>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    let url = "";
    setError(false);
    async function read() {
      if (!current(owner)) return;
      const res = await fetchAiResult(aiImageUrl(job.id), control.signal);
      if (!res.ok) throw Error();
      const blob = await res.blob();
      if (!current(owner) || control.signal.aborted) return;
      const ext = blob.type === "image/png" ? "png" : blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "";
      if (!blob.size || !ext) throw Error();
      const file = new File([blob], (job.task === "reskin" ? "换肤" : "素材") + "-" + job.id.slice(-8) + "." + ext, { type: blob.type });
      url = URL.createObjectURL(file);
      setAsset({ file, url });
    }
    void read().catch(() => { if (!control.signal.aborted) setError(true); });
    return () => { control.abort(); if (url) URL.revokeObjectURL(url); };
  }, [owner, job.id, retry]);
  if (error) return <div className="md-error" role="alert">图片读取失败，可能已过期。<Button onClick={() => setRetry(n => n + 1)}>重新读取</Button></div>;
  if (!asset) return <p role="status">正在读取已有文件…</p>;
  const next = (["model", "video", "upscale", "pixel"] as const).filter(kind => quota?.mediaModels?.some(offer => offer.kind === kind));
  return <>
    <div className="md-view"><img src={asset.url} alt="历史生成图片" /></div>
    <div className="md-result-row">
      <span>{job.width} × {job.height} · {date(job.createdAt)}</span>
      <Button variant="primary" onClick={() => current(owner) && downloadBlob(asset.file, asset.file.name)}>
        <Icon name="download" size={15}/>下载原始结果
      </Button>
    </div>
    {job.task === "reskin" && <p>这里保留 AI 返回的图片。工坊应用时的尺寸和透明度调整，请在换皮工坊用“下载新图 PNG”保存。</p>}
    {!!next.length && <div className="md-again">
      <strong>用这张图继续</strong>
      {next.map(kind => <Button size="sm" key={kind} onClick={() => current(owner) && open({ kind, source: asset.file })}>{titles[kind]}</Button>)}
      <p>仅带入原图，确认生成时才会扣点。</p>
    </div>}
  </>;
}

type HistoryProps = { owner: number; onClose: () => void; onOpenFrames: () => void };
function Records({ owner, onClose, onOpenFrames, refresh }: HistoryProps & { refresh: () => void }) {
  const api = useAiJobs(owner, true, "assets");
  const [image, setImage] = useState<string>();
  const [view, setView] = useState<View>();
  const selected = image ? api.byId.get(image) : undefined;
  function select(job: AiJob) {
    const kind = mediaKind(job);
    if (!current(owner)) return;
    if (kind && (job.media !== "image" || kind === "sprite" || kind === "tileset" || isActive(job))) setView({ kind, id: job.id });
    else setImage(job.id);
  }

  if (view) return <MediaDialog kind={view.kind} initialJob={view.id} initialFile={view.source}
    onClose={() => setView(undefined)}
    onForward={view.kind === "video" ? onOpenFrames : view.kind === "model" ? () => navigateTo({ page: "game" })
      : view.kind === "tileset" ? () => navigateToStudio("terrain") : view.kind === "sprite" ? () => navigateToStudio("frames") : undefined} />;

  return <Dialog title={selected ? jobTag(selected) + "结果" : "素材生成记录"} size="lg" icon="clock" onClose={onClose}
    footer={<>
      <span className="md-footer-note">查看和下载不扣点。</span>
      {selected ? <Button onClick={() => setImage(undefined)}>返回记录</Button> : <Button onClick={refresh}>刷新记录</Button>}
      <Button variant="primary" onClick={onClose}>完成</Button>
    </>}>
    <div className="md-body" data-testid="asset-history">
      {selected ? !isActive(selected) && selected.status === "done" && !selected.imageExpired
        ? <ImageRecord key={selected.id} owner={owner} job={selected} open={setView} />
        : <div className="md-info" role="status">{statusText(selected)} {selected.error} {selected.status === "failed" && failedCostText(selected.cost)}
          {api.timedOut.has(selected.id) && <Button onClick={() => api.extend(selected.id)}>继续查询进度</Button>}
        </div>
        : !api.loaded ? <p role="status">正在读取素材记录…</p>
        : api.recentError ? <p role="alert">记录暂时无法读取，请刷新重试。</p>
        : !api.jobs.length ? <p>还没有生成记录。换肤、生图和其他生成的游戏素材会保存在这里。</p>
        : <>
          <p>显示最近 50 条图片、模型、视频和朗读任务。过期文件无法下载，请及时保存。</p>
          <div className="md-history">
            {api.jobs.map(job => <button key={job.id} type="button" onClick={() => select(job)}>
              <span><strong>{jobTag(job)}</strong> {job.kind === "generate" ? job.prompt.slice(0, 38) : job.prompt}</span>
              <time dateTime={new Date(job.createdAt).toISOString()}>{date(job.createdAt)}</time>
              <span>{statusText(job)}</span>
            </button>)}
          </div>
        </>}
    </div>
  </Dialog>;
}

export default function AssetHistory(props: HistoryProps) {
  const [revision, setRevision] = useState(0);
  return <Records key={props.owner + "-" + revision} {...props} refresh={() => setRevision(n => n + 1)} />;
}
