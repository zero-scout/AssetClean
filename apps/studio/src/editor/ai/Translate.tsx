import { useEffect, useMemo, useRef, useState } from "react";
import { fetchAiJob, type AiJob, type AiQuota } from "../../account/api";
import { type UiNode } from "../../model";
import { collectTexts, textsToCsv } from "../../tools/project-tools";
import { downloadBlob } from "../../tools/download";
import { Icon } from "../../ui/Icon";
import { costOf, problemText } from "./common";
import type { AiContext } from "./context";
import { createAiTranslate, MAX_TRANSLATE_LANGS, readTranslations, TRANSLATE_LANGS } from "./client";
import { useAiJobs, useAiRun } from "./jobs";
import { allProjectNodeIds, mergeTranslations, projectScopeId, visibleNodes } from "./nodes";
import { AiFoot, Note, RecentJobs, RunSummary, useReveal, WorkingCard } from "./ui";

/* ==========================================================================
   AI 翻译：收集范围内的文本节点，按“每批最多 100 条、8000 字”拆成多个任务，结果写进项目的多语言文本表
   （project.i18n，写进撤销栈）。预览语言只改画布上的显示，不改原文，也不进导出。
   ========================================================================== */

const SCOPES = ["整个场景", "选中的节点"] as const;
const MAX_ITEMS = 100;
const MAX_CHARS = 8000;
const MAX_ONE = 500;
const MAX_ID = 60;
const isTranslate = (job: AiJob) => job.kind === "translate";

type Batch = { texts: Record<string, string>; /** 与 texts 里某个 id 文字相同的其他节点 */ aliases: Record<string, string[]> };
type Meta = { index: number; texts: Record<string, string>; aliases: Record<string, string[]>; langs: string[]; context: string; applied: boolean; empty?: boolean };

/** 收集要翻译的文本：可见的文本 / 按钮节点，文字相同的合成一条；拆成批。 */
function planTranslation(nodes: UiNode[]): { nodeCount: number; chars: number; batches: Batch[]; skipped: Array<{ name: string; reason: string }> } {
  const skipped: Array<{ name: string; reason: string }> = [];
  const groups = new Map<string, { id: string; aliases: string[] }>();
  let nodeCount = 0;
  for (const node of nodes) {
    if ((node.kind !== "text" && node.kind !== "button") || !node.text?.trim()) continue;
    if (node.textStyle?.fontAssetId) {
      skipped.push({ name: node.name, reason: "用了位图字体，译文可能缺字" });
      continue;
    }
    // 只有数字和符号的不用翻
    if (!/\p{L}/u.test(node.text)) continue;
    if (Array.from(node.text).length > MAX_ONE) {
      skipped.push({ name: node.name, reason: `文字超过 ${MAX_ONE} 字` });
      continue;
    }
    if (node.id.length > MAX_ID) {
      skipped.push({ name: node.name, reason: "节点 id 太长" });
      continue;
    }
    nodeCount += 1;
    const group = groups.get(node.text);
    if (group) group.aliases.push(node.id);
    else groups.set(node.text, { id: node.id, aliases: [] });
  }
  const batches: Batch[] = [];
  let current: Batch = { texts: {}, aliases: {} };
  let chars = 0;
  let totalChars = 0;
  for (const [text, group] of groups) {
    const length = Array.from(text).length;
    if (Object.keys(current.texts).length >= MAX_ITEMS || (chars + length > MAX_CHARS && Object.keys(current.texts).length > 0)) {
      batches.push(current);
      current = { texts: {}, aliases: {} };
      chars = 0;
    }
    current.texts[group.id] = text;
    if (group.aliases.length > 0) current.aliases[group.id] = group.aliases;
    chars += length;
    totalChars += length;
  }
  if (Object.keys(current.texts).length > 0) batches.push(current);
  return { nodeCount, chars: totalChars, batches, skipped };
}

export default function Translate({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const [scope, setScope] = useState<(typeof SCOPES)[number]>("整个场景");
  const [langs, setLangs] = useState<string[]>(["English"]);
  const [context, setContext] = useState("");
  const [fit, setFit] = useState(ctx.preview?.fit ?? true);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const api = useAiJobs(userId);
  const run = useAiRun<Meta>({
    userId,
    storeKey: "ai-translate",
    scope: projectScopeId(ctx.project),
    api,
    submit: (item) => createAiTranslate(item.meta.texts, item.meta.langs, item.meta.context || undefined),
  });

  const resultsRef = useReveal<HTMLDivElement>(run.busy);
  const cost = costOf(quota, "translate");
  const nodes = useMemo(() => visibleNodes(ctx.project, scope === "选中的节点" ? ctx.selection : null), [ctx.project, ctx.selection, scope]);
  const plan = useMemo(() => planTranslation(nodes), [nodes]);
  const points = plan.batches.length * cost;
  const table = ctx.project.i18n?.langs ?? {};
  const tableLangs = Object.keys(table);

  // 一批批完成后，译文自动写进文本表（全部结束后一次写入，一个撤销步骤）
  const commitRef = useRef(ctx.commit);
  commitRef.current = ctx.commit;
  const projectRef = useRef(ctx.project);
  projectRef.current = ctx.project;
  useEffect(() => {
    if (run.busy) return;
    const ready = run.items.filter((view) => view.phase === "done" && !view.meta.applied);
    if (ready.length === 0) return;
    const merged: Record<string, Record<string, string>> = {};
    const keys: string[] = [];
    const empty: string[] = [];
    for (const view of ready) {
      const result = readTranslations(view.job?.result);
      if (Object.keys(result).length === 0) {
        empty.push(view.key);
        continue;
      }
      keys.push(view.key);
      for (const [lang, texts] of Object.entries(result)) {
        const target = (merged[lang] ??= {});
        for (const [id, text] of Object.entries(texts)) {
          target[id] = text;
          for (const alias of view.meta.aliases[id] ?? []) target[alias] = text;
        }
      }
    }
    const liveIds = allProjectNodeIds(projectRef.current);
    const matchedNodes = new Set(
      Object.values(merged).flatMap((texts) => Object.keys(texts).filter((id) => liveIds.has(id))),
    );
    if (keys.length > 0 && matchedNodes.size > 0) {
      commitRef.current((project) => mergeTranslations(project, merged));
    }
    run.patchMeta(keys, { applied: true });
    run.patchMeta(empty, { applied: true, empty: true });
    if (keys.length > 0) {
      setMessage(
        matchedNodes.size > 0
          ? { tone: "ok", text: `已写入文本表：${Object.keys(merged).join("、")}（共 ${matchedNodes.size} 个节点）。原文没有改动，按 Ctrl+Z 可以退回。` }
          : { tone: "err", text: "待翻译的节点已被删除，没有可写入文本表的译文。" },
      );
    }
    // run.patchMeta 是稳定的；这里只在批次状态变化时跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.items, run.busy]);

  const toggleLang = (lang: string) => {
    setMessage(null);
    setLangs((current) => (current.includes(lang) ? current.filter((item) => item !== lang) : current.length >= MAX_TRANSLATE_LANGS ? current : [...current, lang]));
  };

  const begin = () => {
    setMessage(null);
    run.start(plan.batches.map((batch, index) => ({ key: `${Date.now()}-${index}`, meta: { index, texts: batch.texts, aliases: batch.aliases, langs: langs.filter((lang) => TRANSLATE_LANGS.includes(lang)), context: context.trim().slice(0, 300), applied: false } })));
  };

  /** 点最近任务：重新载入它的译文并写进文本表。 */
  const reload = async (job: AiJob) => {
    setMessage(null);
    try {
      const full = job.result !== undefined && job.result !== null ? job : (await fetchAiJob(job.id)).job;
      if (full.status !== "done") {
        setMessage({ tone: "err", text: full.status === "failed" ? "这个任务没有成功，没有译文可以载入。" : "这个任务还没有完成。" });
        return;
      }
      const result = readTranslations(full.result);
      const langNames = Object.keys(result);
      if (langNames.length === 0) {
        setMessage({ tone: "err", text: "没有读到这个任务的译文。" });
        return;
      }
      const ids = new Set(Object.values(result).flatMap((texts) => Object.keys(texts)));
      const have = allProjectNodeIds(ctx.project);
      const live = [...ids].filter((id) => have.has(id));
      ctx.commit((project) => mergeTranslations(project, result));
      setMessage({ tone: "ok", text: live.length > 0 ? `已载入 ${langNames.join("、")} 的译文，写入 ${live.length} 条（只写入项目里还存在的文字）。` : "这个任务里的文字在当前项目里都找不到了，没有写入。" });
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能读取这个任务的结果，请稍后再试。") });
    }
  };

  const exportCsv = () => {
    const rows = collectTexts(ctx.project.root);
    const csv = textsToCsv(rows, ["简体中文", ...tableLangs], true, table);
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${ctx.project.name}-texts.csv`);
  };

  const preview = ctx.preview;
  const previewable = tableLangs.length > 0;
  const total = run.items.length;

  return (
    <>
      <div className="aigc-body aig-body">
        <p className="tool-lead">把界面里的文字翻成别的语言，译文存进项目的文本表，原文不改。可以在画布上预览每种语言的样子。</p>
        <div className="aig-stack">
          <div className="fld">
            <span className="fld-label">翻成<small>{langs.length} / {MAX_TRANSLATE_LANGS}</small></span>
            <div className="chip-pick">
              {TRANSLATE_LANGS.map((lang) => {
                const on = langs.includes(lang);
                return <button key={lang} className={on ? "on" : ""} aria-pressed={on} disabled={!on && langs.length >= MAX_TRANSLATE_LANGS} onClick={() => toggleLang(lang)}>{on && <Icon name="check" size={12} />}{lang}</button>;
              })}
            </div>
          </div>
          <div className="fld">
            <span className="fld-label">范围</span>
            <div className="segmented" role="group" aria-label="范围">
              {SCOPES.map((item) => <button key={item} className={scope === item ? "on" : ""} onClick={() => setScope(item)}>{item}</button>)}
            </div>
          </div>
          <label className="fld">
            <span className="fld-label">界面说明<small>可选，帮助翻得更贴切</small></span>
            <input className="fld-input" placeholder="比如：手机游戏签到界面" value={context} onChange={(event) => setContext(Array.from(event.target.value).slice(0, 300).join(""))} />
          </label>
          <div className="aig-stack">
            <p className="aig-plan">
              {plan.batches.length > 0 ? `${plan.nodeCount} 段文字，共 ${plan.batches.length} 批 · 消耗 ${points} 点` : scope === "选中的节点" ? "选中的节点里没有需要翻译的文字" : "场景里没有需要翻译的文字"}
            </p>
            {plan.batches.length > 0 && <span className="aig-fineprint">每批最多 {MAX_ITEMS} 条、{MAX_CHARS} 字；文字相同的只翻一次；纯数字和已隐藏的图层不计入。占位符（如 {"{0}"}、%s）和换行会保留。</span>}
            {plan.skipped.length > 0 && (
              <details className="aig-skipped">
                <summary>有 {plan.skipped.length} 段文字不翻译，已跳过</summary>
                <ul>{plan.skipped.map((item, index) => <li key={`${item.name}-${index}`}>{item.name}：{item.reason}</li>)}</ul>
              </details>
            )}
          </div>
          <Note note={message} />
          {total > 0 && (
            <div className="aig-stack" ref={resultsRef}>
              {total > 1 && <RunSummary counts={run.counts} label="批" />}
              {run.busy && <WorkingCard title="翻译中，可能需要 1 分钟左右" detail="多批会同时进行。可以先关闭面板，完成后再打开，译文会写进文本表。" />}
              <ul className="aig-list">
                {run.items.map((view) => (
                  <li key={view.key} className={`aig-row ${view.phase === "failed" ? "err" : ""}`}>
                    <span className="aig-recent-text">
                      <strong>第 {view.meta.index + 1} 批 · {Object.keys(view.meta.texts).length} 段文字</strong>
                      <small className={view.phase === "failed" ? "err" : ""}>{view.phase === "failed" ? `${view.message ?? "没有成功"}（请核对任务记录和额度）` : view.meta.langs.join("、")}</small>
                    </span>
                    {view.phase === "failed" ? (
                      <button className="btn btn-ghost btn-sm" onClick={() => run.retry(view.key)} title="重试会再消耗点数"><Icon name="reset" size={14} />重试</button>
                    ) : (
                      <span className={`aig-row-state ${view.phase === "done" ? "ok" : ""}`}>
                        {view.phase === "pending" ? "等待提交" : view.phase === "running" ? <><span className="spinner tiny" />{view.job?.status === "queued" ? "排队中" : "翻译中"}</> : view.meta.empty ? "没有读到译文" : <><Icon name="check" size={13} />{view.meta.applied ? "已写入" : "已完成"}</>}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {!run.busy && <div className="aig-actions"><button className="btn btn-ghost btn-sm" onClick={() => run.clear()}>清空进度</button></div>}
            </div>
          )}
          <div className="fld">
            <span className="fld-label">文本表<small>{tableLangs.length > 0 ? `${tableLangs.length} 种语言` : "还没有译文"}</small></span>
            {previewable ? (
              <>
                <div className="aig-select-row">
                  <select className="select" aria-label="预览语言" value={preview?.lang ?? ""} onChange={(event) => ctx.setPreview(event.target.value ? { lang: event.target.value, fit } : null)}>
                    <option value="">预览语言：原文</option>
                    {tableLangs.map((lang) => <option key={lang} value={lang}>预览语言：{lang}（{Object.keys(table[lang] ?? {}).length} 条）</option>)}
                  </select>
                  <button className="btn btn-ghost btn-sm" onClick={exportCsv}><Icon name="download" size={14} />导出 CSV</button>
                </div>
                <div className="fld fld-row">
                  <div><span className="fld-label">超出时自动缩小字号</span><small>只影响预览，最小缩到 60%</small></div>
                  <button className={`switch ${fit ? "on" : ""}`} role="switch" aria-checked={fit} aria-label="超出时自动缩小字号" onClick={() => { const next = !fit; setFit(next); if (preview) ctx.setPreview({ lang: preview.lang, fit: next }); }}><span /></button>
                </div>
                <span className="aig-fineprint">预览只改画布上的显示，不改原文，也不进导出；关闭本面板或切到别的工具会恢复原文。导出到 Cocos 的项目包不含译文，请用“导出 CSV”。</span>
              </>
            ) : (
              <p className="aig-empty">翻译完成后，这里可以预览各种语言的画面，并导出 CSV。</p>
            )}
          </div>
        </div>
        <RecentJobs jobs={api.jobs} filter={isTranslate} onPick={(job) => void reload(job)} hint="点击重新载入译文" />
      </div>
      <AiFoot
        quota={quota}
        points={points}
        action={
          <button className="btn btn-primary btn-sm" disabled={plan.batches.length === 0 || langs.length === 0 || run.busy} onClick={begin}>
            <Icon name="globe" size={14} />{run.busy ? "翻译中…" : `翻译（${plan.batches.length > 1 ? `共 ${plan.batches.length} 批 · ` : ""}消耗 ${points} 点）`}
          </button>
        }
      />
    </>
  );
}
