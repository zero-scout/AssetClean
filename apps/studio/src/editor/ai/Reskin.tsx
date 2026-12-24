import { useMemo, useRef, useState } from "react";
import { isSigningOut, peekUserId, type AiJob, type AiQuota } from "../../account/api";
import { useBetaMode } from "../../account/plans";
import { createId, flattenNodes, type StudioProject } from "../../model";
import { Icon } from "../../ui/Icon";
import { costOf, failedCostText, featureOn, hasImage, problemText } from "./common";
import type { AiContext } from "./context";
import { createAiEdit } from "./client";
import { assetBlob, imageVersion, jobBlob, prepareUpload, resizeTo } from "./images";
import { useAiJobs, useAiRun } from "./jobs";
import { aiPanelSignal } from "./cache-registry";
import { collectImageUnits, replaceInPlace, type ImageUnit, type Replacement } from "./nodes";
import { commitCanvasResult } from "./canvas-agent";
import { loadPresets, STYLE_PRESETS_KEY } from "../../tools/presets";
import { STYLES, styleParam } from "./styles";
import { AiFoot, costLabel, ImageHistory, JobImage, Note, RunSummary, useReveal, useRefImages, WorkingCard } from "./ui";

/* ==========================================================================
   AI 换皮：范围内所有带图片的节点（相同资源只算一张）逐张提交“换皮”任务，全部结束后一次写回画布。
   写回时把结果缩放到原图的像素尺寸，节点的位置、尺寸、锚点都不动；整个写回是一个撤销步骤。
   ========================================================================== */

const SCOPES = ["整个场景", "选中的节点"] as const;
const RESKIN_STYLES = STYLES.slice(1);

const isReskin = (job: AiJob) => job.kind === "edit" && job.task === "reskin";

type Meta = ImageUnit & { version?: string; refs: string[]; style: string; note: string; applied: boolean };

/** 排队和等待结果期间，换图可能保留原资源 ID。不可把旧预览套在新素材上。 */
export function reskinSource(project: StudioProject, unit: Pick<Meta, "assetId" | "version" | "nodeIds">) {
  const asset = project.assets.find(entry => entry.id === unit.assetId);
  const current = collectImageUnits(project, unit.nodeIds).units.find(entry => entry.assetId === unit.assetId);
  if (!asset || !current || imageVersion(asset) !== unit.version || !unit.nodeIds.every(id => current.nodeIds.includes(id))) {
    throw new Error("原图已更换，或图层已锁定、隐藏或移除。请重新核对范围。");
  }
  return asset;
}

export default function Reskin({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const [scope, setScope] = useState<(typeof SCOPES)[number]>("整个场景");
  const [style, setStyle] = useState(ctx.reskinStyle || RESKIN_STYLES[0]!);
  const [note, setNote] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const starting = useRef(false);
  const [session] = useState(aiPanelSignal);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const api = useAiJobs(userId);
  const beta = useBetaMode();
  const stylePresets = loadPresets(STYLE_PRESETS_KEY);
  const refImages = useRefImages(ctx, 2, "风格参考图", "可选，最多 2 张");
  const run = useAiRun<Meta>({
    userId,
    storeKey: "ai-reskin",
    scope: ctx.project.root.id,
    serial: beta,
    api,
    submit: async (item) => {
      const asset = reskinSource(ctxRef.current.project, item.meta);
      const image = await prepareUpload(await assetBlob(asset));
      session.throwIfAborted();
      if (isSigningOut() || peekUserId() !== userId) throw new Error("账号已变化，未提交。");
      reskinSource(ctxRef.current.project, item.meta);
      return createAiEdit({ task: "reskin", style: item.meta.style, ...(item.meta.note ? { note: item.meta.note } : {}) }, image, item.meta.refs);
    },
  });

  const resultsRef = useReveal<HTMLDivElement>(run.busy);
  const cost = costOf(quota, "edit");
  const scopeIds = scope === "选中的节点" ? ctx.selection : null;
  const plan = useMemo(() => collectImageUnits(ctx.project, scopeIds), [ctx.project, scopeIds]);
  const hasStates = useMemo(() => {
    const wanted = new Set(plan.units.flatMap((unit) => unit.nodeIds));
    return flattenNodes(ctx.project.root).some((node) => wanted.has(node.id) && node.buttonStates && Object.keys(node.buttonStates).length > 0);
  }, [ctx.project, plan.units]);
  const assets = useMemo(() => new Map(ctx.project.assets.map((asset) => [asset.id, asset])), [ctx.project.assets]);

  const points = plan.units.length * cost;
  const disabled = !featureOn(quota, "edit") || quota.budget.exhausted || quota.available < points
    || !plan.units.length || !style.trim() || Array.from(style).length > 200 || preparing || applying || run.busy;
  const proposal = JSON.stringify([scope, style, note, points, refImages.refs.map(ref => ref.id),
    plan.units.map(unit => [unit.assetId, imageVersion(assets.get(unit.assetId)), unit.nodeIds])]);
  const confirming = confirm === proposal;
  const confirmationRef = useReveal<HTMLDivElement>(confirming);
  const unapplied = run.items.filter((view) => view.phase === "done" && !view.meta.applied && view.job && hasImage(view.job));
  const warnings = [
    unapplied.length > 0 && `上一轮还有 ${unapplied.length} 张结果没有应用到画布，开始新一轮会丢掉它们（图片仍保留在最近任务里）。`,
    `${scope} · 去重后 ${plan.units.length} 张，预计 ${points} 点。确认后才会上传原图和参考图，生成结果需另行应用。`,
  ].filter((text): text is string => !!text);

  const begin = async () => {
    if (!confirming || starting.current || disabled || isSigningOut() || peekUserId() !== userId) return;
    starting.current = true;
    setConfirm(undefined);
    setMessage(null);
    setPreparing(true);
    try {
      const refs = await Promise.all(refImages.refs.map((ref) => prepareUpload(ref.blob)));
      session.throwIfAborted();
      if (ctxRef.current.project !== ctx.project) throw new Error("画布已变化，请重新核对范围。");
      const styleText = styleParam(style);
      run.start(plan.units.map((unit) => ({ key: unit.assetId, meta: {
        ...unit, version: imageVersion(assets.get(unit.assetId)), refs, style: styleText, note: note.trim().slice(0, 300), applied: false,
      } })));
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能准备风格参考图，请稍后再试。") });
    } finally {
      starting.current = false;
      setPreparing(false);
    }
  };

  const apply = async () => {
    if (applying || unapplied.length === 0) return;
    setApplying(true);
    setMessage(null);
    const replacements: Replacement[] = [];
    const doneKeys: string[] = [];
    const failed: string[] = [];
    for (const view of unapplied) {
      try {
        const result = await jobBlob(view.job!);
        const original = reskinSource(ctx.project, view.meta);
        const out = await resizeTo(result, view.meta.width, view.meta.height, view.meta.mime, original);
        replacements.push({ assetId: view.meta.assetId, nodeIds: view.meta.nodeIds, blob: out.blob, previewUrl: URL.createObjectURL(out.blob), mime: out.mime, width: view.meta.width, height: view.meta.height, newId: createId("asset"), suffix: "_reskin" });
        doneKeys.push(view.key);
      } catch {
        failed.push(view.meta.name);
      }
    }
    if (replacements.length > 0) {
      try {
        session.throwIfAborted();
        commitCanvasResult(ctx, ctx.project, replaceInPlace(ctx.project, replacements));
      } catch (failure) {
        replacements.forEach(item => URL.revokeObjectURL(item.previewUrl));
        setApplying(false);
        setMessage({ tone: "err", text: problemText(failure, "画布已改变，原图已保留。") });
        return;
      }
      run.patchMeta(doneKeys, { applied: true });
    }
    setApplying(false);
    setMessage(
      failed.length > 0
        ? { tone: "err", text: `已应用 ${replacements.length} 张；${failed.length} 张没能读取结果，已保持原图：${failed.slice(0, 3).join("、")}${failed.length > 3 ? "…" : ""}。` }
        : { tone: "ok", text: `已应用 ${replacements.length} 张图片，位置和尺寸没有变化。按 Ctrl+Z 可以一次退回。` },
    );
  };

  const total = run.items.length;
  const allApplied = total > 0 && run.counts.done > 0 && unapplied.length === 0;

  return (
    <>
      <div className="aigc-body aig-body">
        <p className="tool-lead">AI 按图重绘，保留布局和文字。只想切换免费预设？请到换皮工坊打开星港示例。</p>
        <div className="aig-stack">
          <div className="fld">
            <span className="fld-label">范围</span>
            <div className="segmented" role="group" aria-label="范围">
              {SCOPES.map((item) => <button key={item} className={scope === item ? "on" : ""} onClick={() => setScope(item)}>{item}</button>)}
            </div>
          </div>
          <label className="fld">
            <span className="fld-label">换成什么风格</span>
            <select className="select" value={style} onChange={(event) => setStyle(event.target.value)}>
              {ctx.reskinStyle && !RESKIN_STYLES.includes(ctx.reskinStyle) && <option>{ctx.reskinStyle}</option>}
              {RESKIN_STYLES.map((item) => <option key={item}>{item}</option>)}
            </select>
            {Array.from(style).length > 200 && <span role="alert">风格超出 200 字，请切换预设或精简指令。</span>}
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
                      if (RESKIN_STYLES.includes(preset.tag)) setStyle(preset.tag);
                      if (preset.desc.trim()) setNote(Array.from(preset.desc.trim()).slice(0, 300).join(""));
                    }}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="fld">
            <span className="fld-label">补充说明<small>{Array.from(note).length} / 300</small></span>
            <textarea className="text-input" rows={2} placeholder="比如：主色换成翠绿，边框用金色，按钮更圆" value={note} onChange={(event) => setNote(Array.from(event.target.value).slice(0, 300).join(""))} />
          </label>
          {refImages.picker}
          <div className="aig-stack">
            <p className="aig-plan">{plan.units.length > 0 ? `将重绘 ${plan.units.length} 张图片，消耗 ${points} 点` : scope === "选中的节点" ? "选中的节点里没有可以重绘的图片" : "场景里没有可以重绘的图片"}</p>
            {plan.units.length > 0 && <details className="aig-skipped aig-scope-list">
              <summary>{scope} · 去重后 {plan.units.length} 张，每张 {cost} 点</summary>
              <ul>{plan.units.map(unit => <li key={unit.assetId}>{unit.name} · {unit.width} × {unit.height} · {unit.nodeIds.length} 处引用</li>)}</ul>
            </details>}
            <span className="aig-fineprint">只处理可见且未锁定的图片与按钮底图。相同资源计一次，失败项保留原图。</span>
            {beta && <span className="aig-fineprint">按顺序逐张提交，每张单独计费。所有 AI 任务共用每 10 分钟 10 次的限额，达到上限后暂停提交，稍后可逐张重试。</span>}
            {quota.budget.exhausted && <span role="status">今天的 AI 额度已用完。</span>}
            {plan.skipped.length > 0 && (
              <details className="aig-skipped">
                <summary>有 {plan.skipped.length} 张图片不能重绘，已跳过</summary>
                <ul>{plan.skipped.map((item, index) => <li key={`${item.name}-${index}`}>{item.name}：{item.reason}</li>)}</ul>
              </details>
            )}
            {hasStates && <p className="aig-warn">按钮的按下、悬停、禁用状态图不在这次范围内，会保持原来的样子。</p>}
          </div>
          <Note note={message} />
          {total > 0 && (
            <div className="aig-stack" ref={resultsRef}>
              <RunSummary counts={run.counts} />
              {run.busy && <WorkingCard title="正在重绘" detail={beta ? "上一张结束后才会提交下一张。关闭面板后，已受理的任务继续执行，本地等待项在本页重新打开面板后继续提交。" : "每张图片单独生成，同时最多进行 6 张。可以先关闭面板，再打开仍能看到进度。"} />}
              <ul className="aig-list">
                {run.items.map((view) => {
                  const original = assets.get(view.meta.assetId);
                  const ok = view.phase === "done" && !!view.job && hasImage(view.job);
                  return (
                    <li key={view.key} className={`aig-row ${view.phase === "failed" ? "err" : ""}`}>
                      <span className="aig-thumb checker">{ok && view.job ? <JobImage job={view.job} /> : original?.previewUrl ? <img src={original.previewUrl} alt="" /> : <Icon name="image" size={14} />}</span>
                      <span className="aig-recent-text">
                        <strong>{view.meta.name}</strong>
                        <small className={view.phase === "failed" ? "err" : ""}>{view.phase === "failed" ? `${view.message ?? "没有成功"} 原图已保留。 ${view.deferred ? "未受理，未扣点。请稍后手动重试。" : failedCostText(view.job?.cost)}` : `${view.meta.width} × ${view.meta.height}${view.meta.nodeIds.length > 1 ? ` · 用在 ${view.meta.nodeIds.length} 个节点` : ""}`}</small>
                      </span>
                      {view.slow && view.job ? (
                        <button className="btn btn-ghost btn-sm" onClick={() => api.extend(view.job!.id)}>继续等待 · 不重复扣点</button>
                      ) : view.phase === "failed" ? (
                        <button className="btn btn-ghost btn-sm" disabled={run.busy || applying || preparing || confirming || quota.budget.exhausted || quota.available < cost} onClick={() => run.retry(view.key)}><Icon name="reset" size={14} />重试 · {cost} 点</button>
                      ) : (
                        <span className={`aig-row-state ${ok ? "ok" : ""}`}>
                          {view.phase === "pending" ? "等待提交" : view.phase === "running" ? <><span className="spinner tiny" />{view.job?.status === "queued" ? "排队中" : "生成中"}</> : view.meta.applied ? <><Icon name="check" size={13} />已应用</> : <><Icon name="check" size={13} />已完成</>}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!run.busy && (
                <div className="aig-actions">
                  {unapplied.length > 0 && <button className="btn btn-primary btn-sm" disabled={applying} onClick={() => void apply()}>{applying ? "正在应用…" : `应用到画布（${unapplied.length} 张）`}</button>}
                  {allApplied && <span className="aig-fineprint">已完成的结果都已应用。</span>}
                  <button className="btn btn-ghost btn-sm" disabled={applying} onClick={() => { run.clear(); setMessage(null); }}>清空结果</button>
                </div>
              )}
            </div>
          )}
          {confirming && (
            <div className="aig-confirm" role="group" aria-label="确认开始换皮" ref={confirmationRef}>
              <span>{warnings.join("")}确认继续吗？</span>
              <button className="btn btn-primary btn-sm" disabled={disabled} onClick={() => void begin()}>确认开始 · {points} 点</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirm(undefined)}>取消</button>
            </div>
          )}
        </div>
        <ImageHistory jobs={api.jobs} ctx={ctx} filter={isReskin} hint="点开可以取回原图" />
      </div>
      <AiFoot
        quota={quota}
        points={points}
        action={
          <button
            className="btn btn-primary btn-sm"
            disabled={disabled || confirming}
            onClick={() => setConfirm(proposal)}
          >
            <Icon name="swap" size={14} />{preparing ? "正在准备…" : run.busy ? "生成中…" : costLabel("核对换皮", points, plan.units.length)}
          </button>
        }
      />
    </>
  );
}
