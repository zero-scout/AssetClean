import { useEffect, useMemo, useRef, useState } from "react";
import { encodePngFast, type Rgba } from "@cocos-ui-studio/psd-import";
import { applyAiQuota, peekAiQuota, refreshAiQuota, useAiQuota } from "../account/ai";
import { ApiError, isSigningOut, peekUserId, type AiQuota } from "../account/api";
import { aiPanelSignal } from "../editor/ai/cache-registry";
import { createAiEdit } from "../editor/ai/client";
import { costOf, failedCostText, featureOn, hasImage, isActive, problemText, statusText } from "../editor/ai/common";
import { jobBlob, readDataUrl } from "../editor/ai/images";
import { useAiJobs } from "../editor/ai/jobs";
import { styleParam } from "../editor/ai/styles";
import { skinAiInput, skinAiResult } from "./skin-ai";
import { decodeImage } from "./skin-images";

function unavailable(quota: AiQuota) {
  if (!featureOn(quota, "edit")) return "当前服务未开通 AI 改图，仍可从本地选新图。";
  if (quota.budget.exhausted) return "今天的 AI 名额已满，请明天再试。";
  if (quota.available < costOf(quota, "edit")) return "点数不足，仍可免费从本地选新图。";
  return "";
}

/** 一次只跟踪一个目标和一次明确确认的改图。读取任务或结果失败时，不重复提交计费请求。 */
export function useSkinAi(userId: number, original: Rgba) {
  const quota = useAiQuota();
  const jobs = useAiJobs(userId, false);
  const [check, setCheck] = useState<"loading" | "ready" | "error">("loading");
  const [sending, setSending] = useState(false);
  const [jobId, setJobId] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Rgba>();
  const [readAttempt, setReadAttempt] = useState(0);
  const submitting = useRef(false);
  const mounted = useRef(false);
  const session = useMemo(() => aiPanelSignal(), [userId]);
  const current = () => mounted.current && !session.aborted && !isSigningOut() && peekUserId() === userId;

  async function refresh() {
    setCheck("loading");
    const fresh = await refreshAiQuota(userId);
    if (current()) setCheck(fresh ? "ready" : "error");
  }
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; };
  }, [userId]);

  const job = jobs.byId.get(jobId);
  const active = !!job && isActive(job);
  const failed = job?.status === "failed";
  const done = job?.status === "done";
  const imageId = job && job.kind === "edit" && job.task === "reskin" && hasImage(job) ? job.id : "";
  const blocked = check === "loading" ? "正在核对点数…" : !quota || check === "error" ? "暂时无法读取 AI 点数。" : unavailable(quota);
  const price = quota && check === "ready" ? costOf(quota, "edit") : undefined;

  useEffect(() => {
    if (!imageId) return;
    let ignore = false;
    void jobBlob({ id: imageId }).then(blob => decodeImage(blob)).then(image => {
      if (!ignore && current()) setResult(skinAiResult(original, image));
    }).catch(problem => {
      if (!ignore && current()) setError(problemText(problem, "无法读取生成的图片。"));
    });
    return () => { ignore = true; };
  }, [imageId, original, readAttempt]);

  async function generate(style: string, note: string) {
    if (!current() || submitting.current || sending || active || done || blocked || price === undefined) return;
    submitting.current = true;
    setSending(true);
    setError("");
    setJobId("");
    try {
      const bytes = await encodePngFast(skinAiInput(original));
      const image = await readDataUrl(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/png" }));
      if (!current()) return;
      const now = peekAiQuota();
      if (now.userId !== userId || !now.quota || unavailable(now.quota) || costOf(now.quota, "edit") !== price) {
        setError("额度或单价已变动，请重新确认。");
        return;
      }
      const params = { task: "reskin" as const, style: styleParam(style), ...(note.trim() ? { note: note.trim() } : {}) };
      const created = await createAiEdit(params, image);
      if (!current()) return;
      applyAiQuota(userId, created.quota);
      jobs.track(created.job);
      setJobId(created.job.id);
    } catch (problem) {
      if (!current()) return;
      setError(problem instanceof ApiError && problem.status === 0
        ? "网络中断，无法确认任务是否已提交。请先核对最近任务和点数，避免重复扣点。"
        : problemText(problem, "未能提交换肤任务。"));
      if (problem instanceof ApiError) void refresh();
    } finally {
      submitting.current = false;
      if (mounted.current) setSending(false);
    }
  }

  const message = failed ? (job.error || "AI 换肤失败。") + " " + failedCostText(job.cost)
    : done && !imageId ? "这项任务没有可用的换肤结果，图片可能已过期。" : error;
  const waiting = sending || active || (done && !message && !result);
  const slow = active && jobs.timedOut.has(jobId);
  const progress = sending ? "正在提交原图…" : slow ? "等待时间较长，已暂停查询" :
    active ? statusText(job) : "正在读取新皮肤…";
  return {
    result, message, waiting, progress, slow, done, blocked, price, balance: quota?.available,
    checking: check === "loading", canReadAgain: !!imageId && !!error, current, generate, refresh,
    extend: () => jobs.extend(jobId),
    retryRead() { setError(""); setReadAttempt(n => n + 1); },
    reset() { setJobId(""); setResult(undefined); setError(""); void refresh(); },
  };
}
