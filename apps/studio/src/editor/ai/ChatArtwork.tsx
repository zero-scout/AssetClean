import { useEffect, useMemo, useRef, useState } from "react";
import { applyAiQuota, refreshAiQuota } from "../../account/ai";
import { ApiError, aiImageUrl, fetchAiJob, peekUserId, type AiJob, type AiQuota } from "../../account/api";
import { Button, Dialog, Textarea } from "@ui";
import { artNames, artSelection, placeArt, readArt, submitArt, type ArtMode, type ArtResult } from "./chat-art";
import { costOf, failedCostText, featureOn, isActive } from "./common";
import { aiPanelSignal, registerAiPanelCache } from "./cache-registry";
import { imageVersion } from "./images";
import type { AiContext } from "./context";

export type ArtRequest = { mode: ArtMode; prompt: string };
type Props = {
  ctx: AiContext;
  userId: number;
  projectKey: string;
  quota: AiQuota;
  request: ArtRequest;
  onClose: () => void;
  onApplied: (label: string, summary: string) => void;
};

const limits = { sheet: 200, generate: 1000, matting: 0, reskin: 200, recolor: 60 };
const hints = { sheet: "星港冒险风格，精细手绘，暖金描边", generate: "描述物品、画风和背景", reskin: "例如冰晶材质，银色镶边", recolor: "例如深海蓝", matting: "" };
const pause = () => new Promise(resolve => setTimeout(resolve, 1800));

// 关掉弹窗只停止等待。提交响应到达前重新打开时，复用同一个请求。
const submissions = new Map<string, Promise<AiJob>>();
type Previous = { id: string; active: boolean; version?: string };
const recent = new Map<string, Previous>();
registerAiPanelCache(() => {
  submissions.clear();
  recent.clear();
});
function previousJob(scope: string): Previous | undefined {
  if (recent.has(scope)) return recent.get(scope);
  try {
    const value = JSON.parse(sessionStorage.getItem(scope) ?? "null");
    if (value && typeof value.id === "string") return { id: value.id, active: value.active === true, version: value.version };
  } catch { /* 浏览器可禁止会话存储 */ }
}

function remember(scope: string, job?: AiJob, version?: string) {
  if (!job || job.status === "failed" || job.imageExpired) {
    recent.delete(scope);
    try { sessionStorage.removeItem(scope); } catch { /* 仅内存 */ }
    return;
  }
  const record = { id: job.id, active: isActive(job), version };
  recent.set(scope, record);
  try { sessionStorage.setItem(scope, JSON.stringify(record)); } catch { /* 仅内存 */ }
}

/** 只有用户在此确认一次才提交一个任务。再次查看只读已有任务，不重发生成请求。 */
export function ChatArtwork({ ctx, projectKey, userId, quota, request, onClose, onApplied }: Props) {
  const [mode, setMode] = useState(request.mode);
  const [prompt, setPrompt] = useState(request.prompt || (request.mode === "sheet" ? hints.sheet : ""));
  const [job, setJob] = useState<AiJob>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [accountChanged, setAccountChanged] = useState(false);
  const [images, setImages] = useState<ArtResult[]>([]);
  const pending = useRef<AbortController | null>(null);
  const initial = useRef(ctx).current;
  const selection = artSelection(initial, mode);
  const isSheet = mode === "sheet", edit = !isSheet && mode !== "generate";
  const operation = edit ? "edit" : "generate";
  const matting = mode === "matting";
  const maskOnly = matting && quota.features?.matting === true;
  const checkOriginal = maskOnly || mode === "reskin";
  const version = useMemo(() => checkOriginal ? imageVersion(selection.image) : undefined, [checkOriginal, selection.image]);
  const replaced = checkOriginal && version !== imageVersion(ctx.project.assets.find(asset => asset.id === selection.image?.id));
  const uploadNote = maskOnly ? "原图会发送到本站配置的处理服务，仅调整透明度，保留原尺寸和解码后的 8 位 sRGB 颜色。透明区域也保留颜色，请勿用来遮挡敏感内容。"
    : matting && quota.features?.matting === undefined ? "旧版抠图将图片发送至第三方重绘，可能改变细节。"
    : edit ? "仅上传所选图层的原图及处理要求。" : isSheet ? "仅发送商品名和风格描述。" : "仅发送画面描述。";
  const price = costOf(quota, operation);
  const free = !edit && (quota.betaFreeImage?.remaining ?? 0) > 0;
  const scope = "assetclean.art." + JSON.stringify([userId, projectKey, initial.project.activeSceneId, initial.project.root.id, maskOnly ? "matting-mask" : mode, selection.nodes.map(n => [n.id, n.assetId])]);
  const previous = previousJob(scope);
  const submitting = submissions.get(scope);
  const unconfirmed = !!submitting || previous?.active;
  const blocked = !featureOn(quota, matting ? "matting" : operation) ? "此图片服务暂未开放。" :
    replaced ? "原图已更换，请重新选择。" :
    selection.locked ? "请先解除目标图层的锁定。" :
    isSheet && (!selection.names.length || selection.names.length > 12) ? "请选择刚生成的商店画板。" :
    edit && !selection.image ? "请先在画布或图层列表中单选要处理的图片。" :
    edit && selection.image?.slice ? "九宫格图片请到换皮工坊处理，以保留边距。" :
    quota.budget.exhausted ? "今天的 AI 额度已用完。" :
    !free && quota.available < price ? "本次需要 " + price + " 点，当前可用额度不足。" : "";
  useEffect(() => () => { pending.current?.abort(); }, []);
  useEffect(() => () => { images.forEach(image => URL.revokeObjectURL(image.url)); }, [images]);

  const run = async (resume?: string | Promise<AiJob>) => {
    if (pending.current || running || peekUserId() !== userId || (!resume && (blocked || submissions.has(scope) || previousJob(scope)?.active))) return;
    const controller = new AbortController();
    const session = aiPanelSignal();
    const signal = AbortSignal.any([controller.signal, session]);
    pending.current = controller;
    let changed = false;
    setError("");
    setRunning(true);
    try {
      let current: AiJob;
      if (resume) {
        current = typeof resume === "string" ? (await fetchAiJob(resume)).job : await resume;
        if ((edit ? current.task !== mode : current.kind && current.kind !== "generate")) throw new Error("任务与当前操作不匹配。");
      } else {
        const queued = submitArt(mode, prompt.trim(), selection, signal, maskOnly).then(submitted => {
          if (!session.aborted && peekUserId() === userId) {
            remember(scope, submitted.job, version);
            applyAiQuota(userId, submitted.quota);
          }
          return submitted.job;
        });
        submissions.set(scope, queued);
        try { current = await queued; }
        finally { if (submissions.get(scope) === queued) submissions.delete(scope); }
      }
      if (peekUserId() !== userId) return;
      const until = Date.now() + 6 * 60_000;
      while (isActive(current)) {
        signal.throwIfAborted();
        setJob(current);
        if (Date.now() > until) throw new Error("任务仍在执行。稍后可继续查看，不会重新扣点。");
        await pause();
        signal.throwIfAborted();
        if (peekUserId() !== userId) return;
        current = (await fetchAiJob(current.id)).job;
      }
      signal.throwIfAborted();
      if (peekUserId() !== userId) return;
      setJob(current);
      const originalVersion = resume ? previousJob(scope)?.version : version;
      remember(scope, current, originalVersion);
      if (current.status !== "done") throw new Error((current.error || "图片生成失败。") + " " + failedCostText(current.cost));
      if (current.imageExpired) throw new Error("该结果已过期，原图未改变。");
      if (checkOriginal && (!version || originalVersion !== version)) throw new Error("原图已更换或重新加载。可下载上次结果，未覆盖画布。");
      const output = await readArt(current, mode, selection.nodes.length, selection.image, maskOnly);
      signal.throwIfAborted();
      setImages(output.map(image => ({ ...image, url: URL.createObjectURL(image.blob) })));
    } catch (e) {
      changed = e instanceof ApiError && e.code === "account_changed";
      if (changed && !signal.aborted) setAccountChanged(true);
      if (!signal.aborted && resume && e instanceof ApiError && e.status === 404) remember(scope);
      if (!signal.aborted) setError(e instanceof Error ? e.message : "读取结果失败，请从 AI 创作历史查看。");
    } finally {
      if (!session.aborted && !changed && peekUserId() === userId) void refreshAiQuota(userId, true);
      if (!signal.aborted) setRunning(false);
      pending.current = null;
    }
  };
  const apply = () => {
    if (!images.length || peekUserId() !== userId) return;
    if (replaced) return setError("原图已更换。可下载处理结果，未覆盖画布。");
    try {
      placeArt(initial, mode, selection.nodes, images);
      onApplied(artNames[mode], (edit ? "已替换所选图片" : isSheet ? "已更新 " + images.length + " 个商品图标" : "已添加图片图层") + "，本次使用 " + (job?.cost ?? price) + " 点");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "画布已变化，请重新打开结果。");
    }
  };
  if (accountChanged) {
    return (
      <Dialog title="AI 素材" icon="sparkle" onClose={onClose} footer={<Button onClick={onClose}>关闭</Button>}>
        <p role="alert">登录账号已变化，请用原账号重新打开项目。当前画布未改动。</p>
      </Dialog>
    );
  }
  return (
    <Dialog title="AI 素材" icon="sparkle" onClose={onClose} footer={<>
      <Button onClick={onClose}>{running ? "停止等待" : "关闭"}</Button>
      {images.length ? <Button variant="primary" onClick={apply}>应用到画布</Button> :
        !running && !job && !unconfirmed && <Button variant="primary" disabled={!!blocked || (mode !== "matting" && (!prompt.trim() || prompt.length > limits[mode]))}
          onClick={() => void run()}>确认{previous && "再次"}{edit ? "处理" : "生成"} · 最多 {price} 点</Button>}
    </>}>
      <div className="aig-art">
        {!job && !running && <div className="aig-art-modes">
          {(Object.keys(artNames) as ArtMode[]).map(item => <Button size="sm" variant="ghost" aria-pressed={mode === item} key={item} onClick={() => {
            if (mode === item) return;
            setMode(item); setPrompt(item === "sheet" ? hints.sheet : ""); setError("");
          }}>{artNames[item]}</Button>)}
        </div>}
        {job || running ? <strong>{artNames[mode]} · {running ? (job?.status === "queued" ? "排队中" : job?.status === "done" ? "检查图像" : "正在处理") : images.length ? "预览" : "请检查结果"}</strong> :
          <>
            {edit && selection.image && <div className="aig-art-source">
              <img src={selection.image.previewUrl} alt="所选图片" /><strong>{selection.nodes[0]?.name}</strong>
            </div>}
            {isSheet && selection.names.length > 0 && <p>按顺序绘制 {selection.names.length} 件商品，合成一张图集并在本地切分。</p>}
            {isSheet && <p className="muted">{selection.names.join("、")}</p>}
            {mode !== "matting" && <label>{mode === "recolor" ? "目标颜色" : mode === "generate" ? "画面描述" : "美术风格"}
              <Textarea value={prompt} rows={3} placeholder={hints[mode]} maxLength={limits[mode]} onChange={e => setPrompt(e.target.value)} />
              {prompt.length > limits[mode] && <span role="alert">请精简至 {limits[mode]} 字以内。</span>}
            </label>}
            <p className="muted">{uploadNote}每次提交一个云端任务，确认应用前不会改动画布。</p>
            <p>可用 {quota.available} 点{free && " · 优先使用今日剩余的 " + quota.betaFreeImage?.remaining + " 次免费生图"}</p>
            {unconfirmed ? <p role="status">已提交过这项任务，请先查看进度，不会再次扣点。</p> :
              blocked && <p role="status">{blocked}</p>}
          </>}
        {running && <p role="status">停止等待不会取消已受理的云端任务。可以稍后查看上次结果，无需再次生成。</p>}
        {!!images.length && <>
          <div className={isSheet ? "aig-art-grid" : "aig-art-preview"}>
            {images.map((img, i) => <figure key={img.url}><img src={img.url} alt={selection.names[i] ?? "生成结果"} />
              {isSheet && <figcaption>{selection.names[i]}</figcaption>}</figure>)}
          </div>
          <p className="muted">{isSheet ? "请核对每个图标与名称是否对应。" : maskOnly ? "请检查主体边缘，透明区域仍保留颜色。" : edit ? "处理可能改变细节，请对照原图检查结果。" : "将作为新的图片图层加入当前场景。"}应用后可用 Ctrl+Z 撤销。</p>
        </>}
        {error && <p role="alert">{error}</p>}
        {job?.status === "done" && !job.imageExpired && <a href={aiImageUrl(job.id)} download>下载完整结果</a>}
        {!running && !images.length && (submitting || previous) &&
          <Button size="sm" onClick={() => void run(submitting ?? previous?.id)}>查看上次结果 · 不重复扣点</Button>}
        {!running && job && !images.length && !unconfirmed &&
          <Button size="sm" onClick={() => { setJob(undefined); setError(""); }}>返回修改</Button>}
      </div>
    </Dialog>
  );
}
