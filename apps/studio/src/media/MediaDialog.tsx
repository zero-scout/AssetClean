import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button, Dialog } from "@ui";
import { applyAiQuota, peekAiQuota, refreshAiQuota, useAiQuota } from "../account/ai";
import {
  ApiError, createAiMedia, isSigningOut, peekUserId, useAccount, type AccountUser, type AiJob, type MediaKind,
} from "../account/api";
import { LoginDialog } from "../account/LoginDialog";
import { failedCostText, isActive, problemText, statusText } from "../editor/ai/common";
import type { AiContext } from "../editor/ai/context";
import { readDataUrl } from "../editor/ai/images";
import { useAiJobs } from "../editor/ai/jobs";
import { findNode } from "../model";
import { downloadBlob } from "../tools/download";
import { Icon, type IconName } from "../ui/Icon";
import { mediaKind, passMedia, readMediaFile } from "./transfer";
import "./media.css";

const ModelPreview = lazy(() => import("./ModelPreview"));
export const titles: Record<MediaKind, string> = {
  model: "图生 3D", video: "图生视频", matting: "精细抠图", upscale: "高清放大",
  tileset: "双地形图集", pixel: "图片像素化", sprite: "像素动作", vector: "转矢量图", voice: "中文配音",
};
const icons: Record<MediaKind, IconName> = { model: "cube", video: "film", matting: "image", upscale: "zoomIn",
  tileset: "terrain", pixel: "image", sprite: "frame", vector: "edit", voice: "headset" };
const hints: Record<MediaKind, string> = {
  model: "建议使用背景干净的单个物体，留出完整轮廓。FBX 仅供下载。",
  matting: "仅使用返回的蒙版，保留原图颜色和透明细节。",
  video: "首帧透明处会铺成白色。短边至少 384 像素，宽高比介于 1:2 和 2:1。",
  upscale: "增强细节可能改变像素和文字，请核对结果。",
  tileset: "填写两种相邻的地表。比如深色泥土与绿色苔藓。生成后可直接在地图上绘制。",
  pixel: "每边 16 至 2048 像素。输出边长约为原图的四分之一，最小 16 像素。",
  sprite: "首帧将按比例缩到 256 像素以内。生成 4 列 2 行的 PNG，可直接在序列帧工坊切分。",
  vector: "输入边长 257 至 4095 像素的图片，文件小于 5 MB。建议使用轮廓清晰的图标。",
  voice: "普通话朗读，最多 60 字。使用内置音色，下载 MP3。",
};
type Props = {
  kind: MediaKind;
  initialJob?: string;
  initialFile?: File;
  ctx?: Pick<AiContext, "project" | "selection">;
  onClose: () => void;
  onUse?: (file: File) => Promise<void> | void;
  onInsertIcon?: (icon: File) => void;
  onForward?: () => void;
};
const current = (owner: number) => peekUserId() === owner && !isSigningOut();

function Result({ job, kind, userId, onUse, onForward, onInsertIcon, onClose }: Props & { job: AiJob; userId: number }) {
  const [file, setFile] = useState<File>();
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [using, setUsing] = useState(false);
  const format = job.task === "tripo-fbx" ? "FBX" : kind === "model" ? "GLB" : kind === "video" ? "MP4" :
    kind === "voice" ? "MP3" : kind === "vector" ? "SVG" : "PNG";
  useEffect(() => {
    let address: string | undefined;
    const controller = new AbortController();
    setError("");
    void readMediaFile(job, userId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      address = URL.createObjectURL(result);
      setFile(result);
      setUrl(address);
    }, problem => {
      if (!controller.signal.aborted) setError(problemText(problem, "暂时无法读取结果。"));
    });
    return () => {
      controller.abort();
      if (address) URL.revokeObjectURL(address);
    };
  }, [job.id, retry, userId]);

  async function use() {
    if (!file || !current(userId) || using) return;
    setUsing(true);
    setError("");
    try {
      if (onUse) await onUse(file);
      else if (onForward) {
        passMedia(userId, kind, job.id);
        onForward();
      }
      onClose();
    } catch (problem) {
      setError(problemText(problem, "无法导入，可先下载保存文件。"));
    } finally { setUsing(false); }
  }

  return <div className="md-output" data-testid="media-result">
    {file && url ? <>
      <div className="md-view">
        {format === "FBX" ? <div className="md-file"><Icon name="cube" size={36} /><strong>低模已生成</strong><span>下载后可用 Blender 或游戏引擎打开。</span></div>
          : kind === "voice" ? <audio controls preload="metadata" aria-label="试听角色台词" src={url} />
          : kind === "model"
          ? <Suspense fallback={<span>正在加载模型…</span>}><ModelPreview file={file} onInsertIcon={onInsertIcon} /></Suspense>
          : kind === "video"
            ? <video preload="metadata" playsInline muted controls src={url} onError={() => setError("浏览器无法预览此格式，仍可下载视频。")} />
            : <img alt="生成结果" className={kind === "sprite" || kind === "pixel" || kind === "tileset" ? "md-pixel" : ""} src={url} />}
      </div>
      <div className="md-result-row">
        <span>{format === "GLB" && "拖动旋转 · "}{format} · {Math.max(1, Math.round(file.size / 1024))} KB</span>
        <Button onClick={() => current(userId) && downloadBlob(file, file.name)}>
          <Icon name="download" size={15} />下载 {format}
        </Button>
        {format !== "FBX" && (onUse || onForward) && <Button variant="primary" loading={using} onClick={() => void use()} data-testid="media-use">
          {kind === "video" ? onUse ? "用这个视频拆帧" : "送去拆帧" :
            kind === "model" ? onUse ? "放入当前场景" : "去游戏工坊" :
            kind === "tileset" ? onUse ? "应用到当前地图" : "去地形工坊" :
            kind === "sprite" ? onUse ? "用这个图集切帧" : "送去切帧" :
            kind === "voice" ? "添加到项目声音" : "放进画布"}
        </Button>}
      </div>
    </> : !error && <span role="status">正在读取结果…</span>}
    {error && <div className="md-error" role="alert">{error}
      {!file && <Button size="sm" onClick={() => setRetry(n => n + 1)}>重新读取</Button>}
    </div>}
  </div>;
}

function MediaSession(props: Props & { user: AccountUser }) {
  const { user, kind, ctx, onClose, initialJob } = props;
  const quota = useAiQuota(true);
  const offers = quota?.mediaModels?.filter(m => m.kind === kind) ?? [];
  const [choice, setChoice] = useState("");
  const eligible = (offer: typeof offers[number]) => !offer.paidOnly || user.plan !== "free";
  const offer = offers.find(o => o.id === choice) ?? offers.find(eligible) ?? offers[0];
  const [source, setSource] = useState<{ blob: Blob; url: string; width: number; height: number }>();
  const [prompt, setPrompt] = useState("");
  const [extra, setExtra] = useState(kind === "voice" ? "male-qn-qingse" : "");
  const textOnly = kind === "voice" || kind === "tileset";
  const motion = kind === "video" || kind === "sprite";
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [selected, setSelected] = useState(initialJob ?? "");
  const guard = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const requestNo = useRef(0);
  const alive = useRef(true);
  const api = useAiJobs(user.id);
  const history = api.jobs.filter(j => mediaKind(j) === kind);
  const result = history.find(j => j.id === selected);
  const active = history.find(isActive);
  const waiting = !!active || posting;
  const node = ctx && ctx.selection.length ? findNode(ctx.project.root, ctx.selection.at(-1)!) : undefined;
  const asset = ctx?.project.assets.find(a => a.id === node?.assetId && a.kind !== "bitmap-font" && !!a.blob);
  useEffect(() => {
    alive.current = true;
    if (initialJob) api.trackId(initialJob);
    else if (props.initialFile) void select(props.initialFile);
    return () => { alive.current = false; requestNo.current++; };
  }, [initialJob, api.trackId, props.initialFile]);
  useEffect(() => () => { if (source) URL.revokeObjectURL(source.url); }, [source]);
  useEffect(() => {
    if (active && !selected) setSelected(active.id);
  }, [active, selected]);

  async function select(picked?: Blob | "sample") {
    if (!picked || posting) return;
    const token = ++requestNo.current;
    setError("");
    setReading(true);
    setSource(undefined);
    setSelected("");
    try {
      const blob = picked === "sample" ? await fetch("/starport/chest.png").then(res => {
        if (!res.ok) throw Error("示例暂时无法载入，请选择自己的图片。");
        return res.blob();
      }) : picked;
      if (!/^image\/(png|jpeg|webp)$/.test(blob.type)) throw Error("请选择 PNG、JPG 或 WebP 图片。");
      if (blob.size > 8 * 1024 * 1024) throw Error("图片超过 8 MB，请先在工具箱压缩。");
      const bitmap = await createImageBitmap(blob);
      const { width, height } = bitmap;
      bitmap.close();
      if (requestNo.current !== token || !alive.current) return;
      if (width * height > 12_000_000 || Math.max(width, height) > 4096)
        throw Error("原图长边最多 4096 像素，总面积不超过 1200 万像素。");
      if (kind === "video" && (Math.min(width, height) < 384 || Math.max(width, height) > 2 * Math.min(width, height)))
        throw Error("首帧短边至少 384 像素，宽高比应在 1:2 和 2:1 之间。");
      if (kind === "vector" && (Math.min(width, height) <= 256 || Math.max(width, height) >= 4096 || blob.size >= 5_000_000))
        throw Error("两边均须为 257 到 4095 像素，文件小于 5 MB。");
      if (kind === "pixel" && (Math.min(width, height) < 16 || Math.max(width, height) > 2048)) throw Error(hints.pixel);
      if (kind === "sprite" && Math.min(width, height) < 16) throw Error("首帧每边至少 16 像素。");
      if (kind === "upscale" && Math.max(width, height) > 1536) throw Error("放大前请将图片长边缩到 1536 像素以内。");
      setSource({ blob, url: URL.createObjectURL(blob), width, height });
    } catch (e) {
      if (requestNo.current === token) setError(e instanceof DOMException ? "读图失败，请选择完整的图片。" : problemText(e, "无法读取图片。"));
    } finally { if (requestNo.current === token) setReading(false); }
  }

  function points(item: typeof offers[number]) {
    if (!item.scale || !source) return item.cost;
    return item.cost * Math.ceil(source.width * source.height * item.scale ** 2 / 1_000_000);
  }
  const cost = offer ? points(offer) : 0;
  const unavailable = !quota ? "正在核对生成额度…" : !offer ? "本站暂未开通这个通道。" + (!api.loaded ? "正在读取生成记录…" : api.recentError ? "记录暂时无法读取，请稍后重试。" : history.length ? "已生成的文件可从下方记录中读取。" : "还没有相关的生成记录。")
    : offer.id === "tencent-rapid" && source && (source.blob.size > 6_000_000 || Math.min(source.width, source.height) < 128)
      ? "请选择短边不少于 128 像素、文件不超过 6 MB 的图片。"
    : offer.id === "clarity-4x" && source && Math.max(source.width, source.height) > 768 ? "放大 4 倍前请将图片长边缩到 768 像素以内。"
    : !eligible(offer) ? (offers.some(eligible) ? "此档需要付费方案，可切换到体验档。" : "此功能仅对付费方案开放，当前账号可查看已有结果。") : quota.budget.exhausted ? "今天的生成名额已用完。"
      : quota.available < cost ? "本次需要 " + cost + " 点，余额不足。" : "";
  const ready = !waiting && !reading && !unavailable && api.loaded &&
    (textOnly ? !!prompt.trim() && !!extra.trim() : !!source && (!motion || !!prompt.trim()));
  async function submit() {
    if (!ready || guard.current || !offer || !current(user.id)) return;
    guard.current = true;
    setPosting(true);
    setError("");
    try {
      const image = source && await readDataUrl(source.blob);
      if (!current(user.id) || !alive.current) return;
      const cached = peekAiQuota();
      if (cached.userId !== user.id || !cached.quota?.mediaModels?.some(o => o.id === offer.id && o.cost === offer.cost && o.scale === offer.scale && o.paidOnly === offer.paidOnly))
        throw Error("额度或模型已变化，请刷新后确认。");
      const created = await createAiMedia(user.id, { ...offer, cost }, image, prompt.trim(), extra.trim());
      if (!current(user.id)) return;
      applyAiQuota(user.id, created.quota);
      if (!alive.current) return;
      api.track(created.job);
      setSelected(created.job.id);
    } catch (problem) {
      if (!current(user.id) || !alive.current) return;
      setError(problem instanceof ApiError && problem.status === 0
        ? "网络中断，可能已经提交。请先关闭再打开面板，查看任务记录后再决定是否重试。"
        : problemText(problem, "提交失败，请重试。"));
      void refreshAiQuota(user.id, true);
    } finally {
      guard.current = false;
      if (alive.current) setPosting(false);
    }
  }

  const preparing = !result && !!selected && !api.loaded;
  return <Dialog size="lg" title={titles[kind]} icon={icons[kind]} onClose={onClose} footer={<>
    <span className="md-footer-note">
      {waiting ? "关闭后任务会继续，可在生成记录中查看。" : result ? "再次生成会单独计费。" : offer && quota
        ? "使用 " + offer.vendor + " · 剩余 " + quota.available + " 点" : "仅提交时发送所选原图"}
    </span>
    <Button variant="ghost" onClick={onClose}>{waiting ? "收起" : "关闭窗口"}</Button>
    {result ? offers.length > 0 && <Button variant="primary" disabled={waiting} onClick={() => { setSelected(""); setError(""); }}>继续创作</Button> :
      <Button variant="primary" data-testid="media-generate" disabled={!ready} loading={posting} onClick={() => void submit()}>
        <Icon name="sparkle" size={15} />{offer ? "生成 · " + cost + (offer.scale && !source ? " 点起" : " 点") : "生成"}
      </Button>}
  </>}>
    <div className="md-body" data-testid="media-dialog">
      {result ? <>
        <div className="md-info"><strong>{result.prompt}</strong><span>{statusText(result)} · {result.cost ?? 0} 点</span></div>
        {isActive(result) ? <div className="md-pending" role="status">
          <span className="ui-spinner" />
          {api.timedOut.has(result.id)
            ? <Button onClick={() => api.extend(result.id)}>继续查询进度</Button>
            : result.status === "queued" ? "任务已排队" : "正在生成，请稍候…"}
        </div> : result.status === "failed" || result.imageExpired
          ? <div role="alert" className="md-error">{result.imageExpired ? "文件已过期。" : (result.error || "生成失败。") + " " + failedCostText(result.cost)}</div>
          : <Result key={result.id} {...props} job={result} userId={user.id} />}
      </> : preparing ? <p>正在读取任务…</p> : <>
        {!!offers.length && <div className="md-setup">
          {textOnly ? <div className="md-controls md-description">
            {kind === "voice" ? <>
              <label>选择音色
                <select disabled={posting} value={extra} onChange={event => setExtra(event.target.value)}>
                  <option value="male-qn-qingse">青涩青年</option>
                  <option value="male-qn-jingying">精英青年</option>
                  <option value="female-yujie">干练女声</option>
                  <option value="female-chengshu">成熟女声</option>
                </select>
              </label>
              <label>角色台词
                <textarea rows={4} disabled={posting} value={prompt} maxLength={60} placeholder="欢迎来到星港，旅途还顺利吗？"
                  onChange={event => setPrompt(event.target.value)} />
              </label>
            </> : <>
              <label>底层地表
                <textarea rows={3} disabled={posting} value={prompt} maxLength={160} placeholder="松软的深色泥土，有细小碎石"
                  onChange={event => setPrompt(event.target.value)} />
              </label>
              <label>上层地表
                <textarea rows={3} disabled={posting} value={extra} maxLength={160} placeholder="翠绿色的苔藓，点缀细碎花瓣"
                  onChange={event => setExtra(event.target.value)} />
              </label>
            </>}
          </div> : <div className="md-source">
            <input ref={input} type="file" hidden accept=".png,.jpg,.jpeg,.webp" aria-label="媒体原图"
              onChange={e => { void select(e.target.files?.[0]); e.target.value = ""; }} />
            <button type="button" className="md-drop" disabled={posting} onClick={() => input.current?.click()}
              onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
              onDrop={e => { e.preventDefault(); e.stopPropagation(); void select(e.dataTransfer.files[0]); }}>
              {source ? <>
                <img alt="本地原图" src={source.url}/>
                <span>{source.width} × {source.height} · 更换图片</span>
              </> : <>
                <Icon name="upload" size={23} />
                <strong>{reading ? "正在读取…" : kind === "video" ? "选择视频首帧" : "选择原图"}</strong>
                <span>或拖入 PNG、JPG、WebP</span>
                <span>最大 8 MB</span>
              </>}
            </button>
            {asset?.blob ? <Button disabled={posting || reading} onClick={() => void select(asset.blob)}>使用选中图层</Button> :
              !source && <Button disabled={posting || reading} onClick={() => void select("sample")}>
                <img className="md-sample" src="/starport/chest.png" alt="" width="24" height="24" />使用宝箱示例
              </Button>}
          </div>}
          <div className="md-controls">
            <strong>{offers.length > 1 ? "选择生成方式" : "输出规格"}</strong>
            <div role="group" aria-label="选择通道" className="md-offers">
              {offers.map(item => <button type="button" key={item.id} disabled={posting}
                aria-pressed={item.id === offer?.id} onClick={() => { setChoice(item.id); setError(""); }}>
                <span>{item.title}<small>{item.detail}</small></span>
                <b>{points(item)} 点{item.scale && !source ? "起" : ""}{!eligible(item) && <small>付费方案</small>}</b>
              </button>)}
            </div>
            {motion && <label>画面如何运动
              <textarea value={prompt} disabled={posting} maxLength={500} rows={3} placeholder="例如，镜头固定，宝箱缓缓打开，金光从缝隙透出"
                onChange={e => setPrompt(e.target.value)} />
            </label>}
            {offer?.scale && <p role="status" className="md-price">
              {source && <strong>{source.width * offer.scale} × {source.height * offer.scale} · {cost} 点</strong>}
              每 100 万输出像素 {offer.cost} 点，不足一档按一档计算。
            </p>}
            <p>{hints[kind]}</p>
          </div>
        </div>}
        {offer && quota?.mediaRefundsLeft !== undefined && quota.mediaRefundsLeft <= 1 &&
          <p className="md-error" role="status">今日异常结果退点还剩 {quota.mediaRefundsLeft} 次。用尽后若服务返回损坏结果，系统仍会扣点。</p>}
        {offer && <p className="md-privacy">点击生成后会把{textOnly ? kind === "voice" ? "台词和音色" : "两段地表描述" : motion ? "原图和动作描述" : "原图"}发送至 {offer.vendor}。请确认素材可用于本次处理。</p>}
        {unavailable && <div role="status" className="md-info">
          <span>{unavailable}</span><Button size="sm" onClick={() => void refreshAiQuota(user.id, true)}>刷新额度</Button>
        </div>}
      </>}
      {error && <p className="md-error" role="alert">{error}</p>}
      {history.length > 0 && <div className="md-history">
        <strong>生成记录</strong>
        {history.slice(0, 6).map(job =>
          <button type="button" key={job.id} disabled={posting} aria-pressed={job.id === selected}
            onClick={() => { setSelected(job.id); setError(""); }}>
            <span>{job.prompt}</span>
            <time dateTime={new Date(job.createdAt).toISOString()}>{new Date(job.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time>
            <span>{statusText(job)}</span>
          </button>)}
      </div>}
    </div>
  </Dialog>;
}

export default function MediaDialog(props: Props) {
  const { user, ready } = useAccount();
  if (!ready) return <Dialog title="正在确认账号" onClose={props.onClose}>请稍候…</Dialog>;
  if (!user) return <LoginDialog onClose={props.onClose} />;
  return <MediaSession key={user.id + "-" + props.kind} {...props} user={user} />;
}
