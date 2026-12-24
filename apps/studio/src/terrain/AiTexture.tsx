import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@ui";
import { useAccount, aiImageUrl, createAiImage, fetchAiResult, isSigningOut, peekUserId, type AiJob, type AiQuota } from "../account/api";
import { applyAiQuota, refreshAiQuota, useAiQuota } from "../account/ai";
import { aiPanelSignal } from "../editor/ai/cache-registry";
import { featureOn, hasImage, isActive, statusText } from "../editor/ai/common";
import { useAiJobs } from "../editor/ai/jobs";
import { LoginDialog } from "../account/LoginDialog";
import { materials } from "./model";

const samples = [
  "初夏的浅绿苔草，点缀少量金色草籽",
  "温暖浅金色的细沙，零星圆砾",
  "浅蓝色溪水，淡青色碎光",
  "古城灰色石板，整齐的错缝",
  "晴天的积雪，淡蓝色阴影",
];

function terrainJob(job: AiJob) {
  return (!job.kind || job.kind === "generate") && job.prompt.startsWith("[地形纹理 ");
}
export function terrainPrompt(text: string, variants: boolean) {
  const layout = variants
    ? "[地形纹理 4] 将四种细节不同的同类纹理按 2 行 2 列等分整张方图，每象限都是一幅铺满的独立正方形纹理，严格从中心分割，去掉网格线、间隙和外框。"
    : "[地形纹理 1] 单张正方形地表纹理，铺满四边。";
  return (
    layout +
    "俯视正交，像素游戏素材，有限色板，硬边小像素。光照均匀，图案可向上下左右平铺。仅绘制地表，不要人物、文字、图标、建筑、地平线或透明背景。素材描述：" +
    text.trim()
  );
}

type Options = { material: number; onImage: (file: Blob, count: number) => Promise<void>; busy: boolean };

export function terrainQuote(quota: AiQuota | null) {
  const price = quota?.costs?.generate ?? quota?.cost;
  const cost = price !== undefined && Number.isSafeInteger(price) && price >= 0 ? price : null;
  const free = (quota?.betaFreeImage?.remaining ?? 0) > 0;
  const reason = !quota || cost === null || !quota.budget
    ? "暂时无法读取生图额度，仍可使用本地纹理。"
    : !featureOn(quota, "generate")
      ? "此服务尚未启用 AI 生图，可使用本地纹理。"
      : quota.budget.exhausted
        ? "今天的生图额度已用完。"
        : !free && quota.available < cost
          ? "点数不足，请等待额度刷新或使用本地纹理。"
          : "";
  return { free, cost, reason };
}

// Closing and reopening the dialog can race the initial POST and the recent-jobs query.
const pending = new WeakMap<AbortSignal, Promise<AiJob>>();
function active(session: AbortSignal, userId: number) {
  return !session.aborted && !isSigningOut() && peekUserId() === userId;
}

export function submitTexture(userId: number, prompt: string, quote: ReturnType<typeof terrainQuote>) {
  const session = aiPanelSignal();
  const existing = pending.get(session);
  if (existing) return existing;
  const task = (async () => {
    if (!active(session, userId)) throw new Error("请重新登录。");
    const fresh = terrainQuote(await refreshAiQuota(userId, true));
    if (!active(session, userId)) throw new Error("登录状态已变化。");
    if (fresh.reason) throw new Error(fresh.reason);
    if (fresh.cost !== quote.cost || (quote.free && !fresh.free)) throw new Error("生图费用已变化，请确认后再提交。");
    const res = await createAiImage(prompt, false, { size: "1024x1024" });
    if (active(session, userId)) applyAiQuota(userId, res.quota);
    return res.job;
  })().finally(() => pending.delete(session));
  pending.set(session, task);
  return task;
}

function SignedIn({ material, onImage, busy, userId }: Options & { userId: number }) {
  const quota = useAiQuota(true);
  const jobs = useAiJobs(userId);
  const [text, setText] = useState(samples[material]);
  const [four, setFour] = useState(false);
  const [error, setError] = useState("");
  const [session] = useState(aiPanelSignal);
  const [submission, setSubmission] = useState(() => pending.get(session));
  const [fetching, setFetching] = useState("");
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);
  const recent = jobs.jobs.filter(terrainJob);
  const waiting = recent.some((job) => isActive(job) && !jobs.timedOut.has(job.id));
  const quote = terrainQuote(quota);
  const { free, cost, reason } = quote;

  useEffect(() => {
    if (!submission) return;
    let mounted = true;
    submission.then(
      (job) => { if (mounted && active(session, userId)) jobs.track(job); },
      (e) => { if (mounted) setError(e instanceof Error ? e.message : "提交失败，请稍后再试。"); },
    ).finally(() => { if (mounted) setSubmission(undefined); });
    return () => { mounted = false; };
  }, [submission, session, userId, jobs.track]);

  function generate() {
    if (submission || reason || !text.trim() || waiting || !active(session, userId)) return;
    setError("");
    setSubmission(submitTexture(userId, terrainPrompt(text, four), quote));
  }
  async function load(job: AiJob) {
    if (download.current || busy || !active(session, userId)) return;
    const controller = new AbortController();
    download.current = controller;
    setFetching(job.id);
    setError("");
    try {
      const response = await fetchAiResult(aiImageUrl(job.id), controller.signal);
      if (!response.ok) throw new Error("读取结果失败，请确认图片仍在有效期内。");
      const blob = await response.blob();
      if (!controller.signal.aborted && active(session, userId)) await onImage(blob, job.prompt.startsWith("[地形纹理 4]") ? 4 : 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "图片读取失败。");
    } finally {
      download.current = null;
      setFetching("");
    }
  }

  return (
    <div className="tr-dialog">
      <label>
        描述{materials[material].label}的颜色和细节
        <textarea maxLength={450} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="tr-between">
        <label className="tr-check">
          <input type="checkbox" checked={four} onChange={(e) => setFour(e.target.checked)} />
          一张图切出 4 个候选
        </label>
        <Button
          variant="ai"
          loading={!!submission}
          disabled={!jobs.loaded || !!reason || !text.trim() || waiting || !!fetching || busy}
          onClick={generate}
        >
          {waiting ? "正在生成" : "生成一张" + (cost === null ? "" : (free ? " · 最多 " : " · ") + cost + " 点")}
        </Button>
      </div>
      <p>
        仅发送文字描述，不上传地图或本地图片。关闭面板不会取消已提交的任务。
        {quota ? "可用 " + quota.available + " 点。" : ""}
        {free && "优先使用免费次数，提交时若已用完则扣点。"}
      </p>
      {reason && <p>{reason}</p>}
      {error && (
        <p className="tr-error" role="alert">
          {error}
        </p>
      )}
      {recent.length > 0 && <strong>最近的地形纹理</strong>}
      {recent.slice(0, 5).map((job) => (
        <div key={job.id} className="tr-recent">
          {hasImage(job) && <img src={aiImageUrl(job.id)} alt="" width="48" height="48" />}
          <div>
            <b>{job.prompt.split("素材描述：").at(-1)?.slice(0, 38)}</b>
            <p>
              {jobs.timedOut.has(job.id) ? "等待超时" : statusText(job)} {job.error}
              {!isActive(job) && typeof job.cost === "number" && " · " + job.cost + " 点"}
            </p>
          </div>
          {jobs.timedOut.has(job.id) && (
            <Button size="sm" onClick={() => jobs.extend(job.id)}>
              继续等待
            </Button>
          )}
          {hasImage(job) && (
            <Button size="sm" disabled={!!fetching || busy} loading={fetching === job.id} onClick={() => void load(job)}>
              预览平铺
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export default function AiTexture(props: Options) {
  const { user, ready, features } = useAccount();
  const [login, setLogin] = useState(false);
  if (!ready) return <p>正在确认登录状态…</p>;
  if (user && features.mail && !user.emailVerified) return <p>请在工作台验证邮箱后使用 AI 生图。</p>;
  if (user) return <SignedIn key={user.id} {...props} userId={user.id} />;
  return (
    <div className="tr-dialog">
      <p>登录后可用文字生成{materials[props.material].label}纹理，再预览接缝。直接导入图片和绘制地图无需登录。</p>
      <p>登录会切换到账号草稿。要继续编辑游客地图，请先导出工程，登录后再打开。</p>
      <Button onClick={() => setLogin(true)}>登录使用 AI 生图</Button>
      {login && createPortal(<LoginDialog onClose={() => setLogin(false)} />, document.body)}
    </div>
  );
}
