import { useCallback, useEffect, useRef, useState } from "react";
import { createAiImage, type AiImageSize, type AiJob, type AiQuota } from "../account/api";
import { registerAiPanelCache } from "./ai/cache-registry";
import { Icon } from "../ui/Icon";
import { relativeTime } from "../workbench/time";
import { codePoints, costOf, hasImage, isActive } from "./ai/common";
import type { AiContext } from "./ai/context";
import { prepareUpload } from "./ai/images";
import { useAiJobs, useAiRun, type RunView } from "./ai/jobs";
import { loadPresets, STYLE_PRESETS_KEY } from "../tools/presets";
import { STYLES, styleSuffix } from "./ai/styles";
import { AiFoot, costLabel, JobImage, JobPreview, Note, RecentJobs, RunSummary, useJobImageActions, useRefImages, useReveal, WorkingCard } from "./ai/ui";

/* ==========================================================================
   AIGC 面板里的“AI 生图”：提交任务 → 等待（轮询）→ 取结果 → 放进画布 / 下载。
   只在已登录且服务端开通了生图时才会渲染（见 aigc.tsx），按需加载，不进首屏包。
   支持参考图（最多 3 张）、比例（1:1、3:2、2:3）、数量（1 / 2 / 4，逐个提交任务）、风格（拼进提示词末尾）。
   失败时请核对任务明细。
   ========================================================================== */

const MAX_PROMPT = 1000;
/** 重新打开面板时，最近一次任务在这个时间内就直接显示在结果区 */
const RESUME_WINDOW = 30 * 60_000;
const RATIOS: Array<{ label: string; size: AiImageSize }> = [
  { label: "1:1", size: "1024x1024" },
  { label: "3:2", size: "1536x1024" },
  { label: "2:3", size: "1024x1536" },
];
const COUNTS = [1, 2, 4];
const NO_STYLE = STYLES[0]!;

type GenMeta = { prompt: string; transparent: boolean; size: AiImageSize; refs: number };

/** 参考图转好的 data URL：批量里每个任务都带同样的参考图，只转一次。放在模块里，关闭再打开面板时还能接着提交。 */
let refPayload: string[] = [];
registerAiPanelCache(() => {
  refPayload = [];
});

const isImageJob = (job: AiJob) => (job.media ?? "image") === "image";

export default function AiImage({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState(NO_STYLE);
  const [ratio, setRatio] = useState(RATIOS[0]!.label);
  const [count, setCount] = useState(1);
  const [transparent, setTransparent] = useState(true);
  const [shownId, setShownId] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const [viewing, setViewing] = useState<AiJob | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stylePresets = loadPresets(STYLE_PRESETS_KEY);
  const api = useAiJobs(userId);
  const actions = useJobImageActions(ctx);
  const refImages = useRefImages(ctx, 3, "参考图", "可选，最多 3 张");
  const run = useAiRun<GenMeta>({
    userId,
    storeKey: "ai-image",
    scope: ctx.project.root.id,
    api,
    submit: async (item) => {
      if (item.meta.refs > 0 && refPayload.length === 0) throw new Error("关闭面板时参考图没有保存下来，请重新提交。");
      return createAiImage(item.meta.prompt, item.meta.transparent, { size: item.meta.size, refs: item.meta.refs > 0 ? refPayload : undefined });
    },
  });

  // 重新打开面板：没有这次打开期间的批次时，把最近一次任务（半小时内）显示出来
  const resumed = useRef(false);
  useEffect(() => {
    if (!api.loaded || resumed.current) return;
    resumed.current = true;
    if (run.items.length > 0) return;
    const newest = api.jobs.find((job) => (job.kind ?? "generate") === "generate");
    if (newest && Date.now() - newest.createdAt < RESUME_WINDOW) setShownId(newest.id);
  }, [api.loaded, api.jobs, run.items.length]);

  const resultsRef = useReveal<HTMLDivElement>(run.busy);
  const cost = costOf(quota, "generate");
  const suffix = style === NO_STYLE ? "" : styleSuffix(style);
  const limit = Math.max(50, MAX_PROMPT - codePoints(suffix));
  const used = codePoints(prompt);
  const betaFreeRem = quota.betaFreeImage?.remaining ?? 0;
  const freeCovered = Math.min(count, Math.max(0, betaFreeRem));
  const points = cost * Math.max(0, count - freeCovered);
  const regenPoints = cost * Math.max(0, run.items.length - Math.max(0, betaFreeRem));
  const size = RATIOS.find((item) => item.label === ratio)?.size ?? "1024x1024";

  const begin = async (meta: GenMeta, total: number, keepRefs: boolean) => {
    setPreparing(true);
    setProblem(null);
    actions.setNote(null);
    setAgain(false);
    try {
      if (!keepRefs) refPayload = await Promise.all(refImages.refs.map((ref) => prepareUpload(ref.blob)));
      const stamp = Date.now();
      run.start(Array.from({ length: total }, (_, index) => ({ key: `${stamp}-${index}`, meta })));
      setShownId(null);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : "没能准备参考图，请稍后再试。");
    } finally {
      setPreparing(false);
    }
  };

  const submit = () => {
    const clean = prompt.trim();
    if (!clean || preparing || run.busy) return;
    if (codePoints(clean) + codePoints(suffix) > MAX_PROMPT) {
      setProblem(`提示词加上风格描述不能超过 ${MAX_PROMPT} 字，请删减一些。`);
      return;
    }
    void begin({ prompt: `${clean}${suffix}`, transparent, size, refs: refImages.refs.length }, count, false);
  };

  const regenerate = () => {
    const first = run.items[0]?.meta;
    if (first) void begin(first, run.items.length, true);
  };

  const shown = shownId ? api.jobs.find((job) => job.id === shownId) : undefined;
  const placeJob = useCallback((job: AiJob) => void actions.place(job), [actions]);
  const finished = run.items.length > 0 && !run.busy;
  const withRefs = (run.items[0]?.meta.refs ?? 0) > 0;

  return (
    <>
      <div className="aigc-body aig-body" ref={bodyRef}>
        <p className="tool-lead">写一句描述生成 PNG 图片，可以加参考图，选比例和数量。完成后可以直接放进画布。</p>
        <div className="aig-stack">
          <label className="fld">
            <span className="fld-label">想要什么<small>{used} / {limit}</small></span>
            <textarea
              className="text-input"
              rows={3}
              placeholder="比如：Q 版金币图标，金色描边，正面平视"
              value={prompt}
              onChange={(event) => {
                const value = event.target.value;
                setPrompt(codePoints(value) > limit ? Array.from(value).slice(0, limit).join("") : value);
              }}
            />
          </label>
          {refImages.picker}
          <label className="fld">
            <span className="fld-label">风格<small>{style === NO_STYLE ? "不加描述" : "会把风格描述接在提示词末尾"}</small></span>
            <select className="select" value={style} onChange={(event) => setStyle(event.target.value)}>
              {STYLES.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
          {stylePresets.length > 0 && (
            <div className="fld">
              <span className="fld-label">我的风格预设</span>
              <div className="aig-preset-bar">
                {stylePresets.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    className="aig-preset-chip"
                    title={preset.desc ? `${preset.tag}：${preset.desc}` : preset.tag}
                    onClick={() => {
                      if (STYLES.includes(preset.tag)) setStyle(preset.tag);
                      const detail = preset.desc.trim();
                      if (detail && !prompt.includes(detail)) {
                        const next = prompt.trim() ? `${prompt.trim()}，${detail}` : detail;
                        setPrompt(codePoints(next) > limit ? Array.from(next).slice(0, limit).join("") : next);
                      }
                    }}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="fld">
            <span className="fld-label">比例</span>
            <div className="segmented" role="group" aria-label="比例">
              {RATIOS.map((item) => <button key={item.label} className={ratio === item.label ? "on" : ""} onClick={() => setRatio(item.label)}>{item.label}</button>)}
            </div>
          </div>
          <div className="fld">
            <span className="fld-label">数量<small>逐张生成，每张单独计点</small></span>
            <div className="segmented" role="group" aria-label="数量">
              {COUNTS.map((item) => <button key={item} className={count === item ? "on" : ""} onClick={() => setCount(item)}>{item}</button>)}
            </div>
          </div>
          <div className="fld fld-row">
            <div><span className="fld-label">透明背景</span><small>图标、按钮一般都要</small></div>
            <button className={`switch ${transparent ? "on" : ""}`} role="switch" aria-checked={transparent} aria-label="透明背景" onClick={() => setTransparent((value) => !value)}><span /></button>
          </div>
          {problem && <p className="aig-note err" role="alert">{problem}</p>}
          <Note note={actions.note} />
          {(run.items.length > 0 || shown) && (
            <div className="aig-stack" ref={resultsRef}>
              {run.items.length > 0 ? (
                <>
                  {run.items.length > 1 && <RunSummary counts={run.counts} />}
                  {run.busy && <WorkingCard title={withRefs ? "生成中，通常需要 1 到 2 分钟" : "正在生成，通常需要 30 到 60 秒"} detail="可以先关闭面板，生成完成后再打开就能看到。" />}
                  <div className={`aig-grid ${run.items.length === 1 ? "one" : ""}`}>
                    {run.items.map((view) => (
                      <ResultCell key={view.key} view={view} busy={actions.busyId === view.job?.id} onPlace={placeJob} onDownload={(job) => void actions.download(job)} onZoom={setViewing} onRetry={() => run.retry(view.key)} onWait={(job) => api.extend(job.id)} />
                    ))}
                  </div>
                  {finished && (
                    <div className="aig-actions">
                      <button className="btn btn-ghost btn-sm" disabled={preparing || quota.available < regenPoints} title={quota.available < regenPoints ? "本月点数不够" : betaFreeRem > 0 ? `今日免费剩余 ${betaFreeRem} 张` : `可用 ${quota.available} 点`} onClick={() => setAgain(true)}>再生成一批</button>
                    </div>
                  )}
                  {again && (
                    <div className="aig-confirm" role="group" aria-label="确认再生成一批">
                      <span>{regenPoints === 0 ? `再生成 ${run.items.length} 张将使用本次免费额度（免扣点数）。` : `再生成 ${run.items.length} 张会消耗 ${regenPoints} 点。`}</span>
                      <button className="btn btn-primary btn-sm" disabled={preparing || quota.available < regenPoints} onClick={regenerate}>确认生成</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setAgain(false)}>取消</button>
                    </div>
                  )}
                </>
              ) : shown ? (
                <ResultCell
                  view={shownView(shown, api.timedOut.has(shown.id))}
                  busy={actions.busyId === shown.id}
                  onPlace={placeJob}
                  onDownload={(job) => void actions.download(job)}
                  onZoom={setViewing}
                  onWait={(job) => api.extend(job.id)}
                />
              ) : null}
            </div>
          )}
        </div>
        <RecentJobs
          jobs={api.jobs}
          filter={isImageJob}
          activeId={shownId}
          onPick={(job) => {
            if (hasImage(job)) setViewing(job);
            else {
              setShownId(job.id);
              run.clear();
              bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
            }
          }}
        />
      </div>
      <AiFoot
        quota={quota}
        points={points}
        disabledReason={
          betaFreeRem > 0 && quota.betaFreeImage
            ? `今日免费生图剩余 ${betaFreeRem} / ${quota.betaFreeImage.limit} 张${points > 0 ? ` · 超出需 ${points} 点` : "（本次免扣点数）"}`
            : undefined
        }
        action={
          <button className="btn btn-primary btn-sm" disabled={!prompt.trim() || preparing || run.busy} onClick={submit}>
            <Icon name="sparkle" size={14} />
            {preparing
              ? "正在准备…"
              : run.busy
                ? "生成中…"
                : points === 0
                  ? `生成（${count > 1 ? `共 ${count} 张 · ` : ""}本次免费）`
                  : costLabel("生成", points, count)}
          </button>
        }
      />
      {viewing && <JobPreview job={viewing} busy={actions.busyId === viewing.id} onClose={() => setViewing(null)} onDownload={() => void actions.download(viewing)} onPlace={() => { const job = viewing; setViewing(null); placeJob(job); }} />}
    </>
  );
}

/** 从一个任务（不在批次里，比如最近任务里点开的）造一个结果格子的视图。 */
function shownView(job: AiJob, slow: boolean): RunView<GenMeta> {
  const phase = isActive(job) ? "running" : job.status === "failed" ? "failed" : "done";
  return { key: job.id, meta: { prompt: job.prompt, transparent: job.transparent, size: "1024x1024", refs: 0 }, tries: 0, jobId: job.id, job, phase, message: job.error || undefined, slow };
}

function ResultCell({ view, busy, onPlace, onDownload, onZoom, onRetry, onWait }: {
  view: RunView<GenMeta>;
  busy: boolean;
  onPlace: (job: AiJob) => void;
  onDownload: (job: AiJob) => void;
  onZoom: (job: AiJob) => void;
  onRetry?: () => void;
  onWait: (job: AiJob) => void;
}) {
  const { job } = view;
  if (view.phase === "failed") {
    return (
      <div className="aig-cell err" role="alert">
        <div className="aig-cell-box"><span><Icon name="alert" size={16} />生成没有成功</span></div>
        <p className="aig-cell-msg">{view.message || "服务暂时没能完成这张图。"}</p>
        <span className="muted">扣退点数请查看任务记录。</span>
        {onRetry && <div className="aig-actions"><button className="btn btn-ghost btn-sm" onClick={onRetry}><Icon name="reset" size={14} />重试</button></div>}
      </div>
    );
  }
  if (view.phase === "pending" || view.phase === "running") {
    if (view.slow && job) {
      return (
        <div className="aig-cell">
          <div className="aig-cell-box"><span><Icon name="clock" size={16} />等待的时间比平时长</span></div>
          <span className="muted">任务还在服务器上，稍后可重新打开面板查看任务结果和扣退记录。</span>
          <div className="aig-actions"><button className="btn btn-ghost btn-sm" onClick={() => onWait(job)}>继续等待</button></div>
        </div>
      );
    }
    return (
      <div className="aig-cell" aria-live="polite">
        <div className="aig-cell-box"><span><span className="spinner tiny" />{view.phase === "pending" ? "等待提交" : job?.status === "queued" ? "排队中" : "生成中"}</span></div>
      </div>
    );
  }
  if (!job || !hasImage(job)) {
    return (
      <div className="aig-cell">
        <div className="aig-cell-box"><span><Icon name="image" size={16} />图片已过期</span></div>
        <span className="muted">该图片已失效。</span>
      </div>
    );
  }
  return (
    <div className="aig-cell">
      <button className="aig-cell-box checker clickable" onClick={() => onZoom(job)} aria-label="放大预览"><JobImage job={job} /></button>
      <span className="muted">{job.width && job.height ? `${job.width} × ${job.height} · ` : ""}PNG{job.transparent ? " · 透明背景" : ""} · {relativeTime(job.finishedAt ?? job.createdAt)}</span>
      <div className="aig-actions">
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onPlace(job)}><Icon name="plus" size={14} />放进画布</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onDownload(job)}><Icon name="download" size={14} />下载</button>
      </div>
    </div>
  );
}
