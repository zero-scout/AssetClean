import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { applyAiQuota, refreshAiQuota } from "../../account/ai";
import { ApiError, fetchAiJob, isSigningOut, listAiJobs, peekUserId, type AiJob, type AiQuota } from "../../account/api";
import { aiPanelSignal, registerAiPanelCache } from "./cache-registry";
import { isActive, mergeJobs, problemText } from "./common";

/* ==========================================================================
   AI 工具共用的任务机制：
   - useAiJobs：最近任务 + 轮询进行中的任务（每个工具面板一份，不再各写一遍）
   - useKeptState：关闭面板后还记得的状态（批量任务的进度，只在这次打开的页面里）
   - useAiRun：批量提交（换皮、翻译分批、按钮三态、生图多张）：控制同时进行的数量，逐个提交，汇总进度
   ========================================================================== */

const POLL_FAST = 2_000;
/** 页面不可见（切到别的标签页）时放慢 */
const POLL_SLOW = 5_000;
/** 一个任务最多等这么久；超过后停止轮询，任务仍在服务器上，稍后再打开面板就能看到（批量任务要排队，所以比单张久） */
const POLL_LIMIT = 10 * 60_000;

export type JobsApi = ReturnType<typeof useAiJobs>;

export function useAiJobs(userId: number, includeRecent = true, scope?: "assets") {
  const [recentError, setRecentError] = useState(false);
  const [jobs, setJobs] = useState<AiJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [timedOut, setTimedOut] = useState<ReadonlySet<string>>(() => new Set());
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  // 每个进行中的任务从什么时候开始等（毫秒时间戳）
  const startedAt = useRef(new Map<string, number>());

  const watch = useCallback((job: AiJob, fresh: boolean) => {
    if (!isActive(job) || startedAt.current.has(job.id)) return;
    const now = Date.now();
    // 刚提交的从现在算；恢复进行中的任务，按服务器记的创建时间算（时钟对不上时退回现在）
    startedAt.current.set(job.id, fresh || job.createdAt > now ? now : job.createdAt);
  }, []);

  const track = useCallback((job: AiJob, fresh = true) => {
    watch(job, fresh);
    setJobs((current) => mergeJobs(current, [job]));
  }, [watch]);

  /** 按 id 取一个任务放进列表（恢复上次打开面板时提交的任务）。 */
  const trackId = useCallback((id: string) => {
    fetchAiJob(id).then(
      ({ job }) => track(job, false),
      (problem: unknown) => {
        if (problem instanceof ApiError && problem.status === 404) {
          setJobs((current) => mergeJobs(current, [{ id, prompt: "", transparent: false, status: "failed", error: "这个任务已经不存在。", createdAt: Date.now(), finishedAt: Date.now(), width: null, height: null, imageExpired: false }]));
        }
      },
    );
  }, [track]);

  // 单图工坊只跟踪本次提交的任务，不加载、轮询账户里的其他任务。
  useEffect(() => {
    if (!includeRecent) {
      setLoaded(true);
      return;
    }
    let alive = true;
    setRecentError(false);
    listAiJobs(scope === "assets" ? 50 : 20, scope).then(
      ({ jobs: fetched }) => {
        if (!alive) return;
        if (Array.isArray(fetched)) {
          for (const job of fetched) watch(job, false);
          setJobs((current) => mergeJobs(current, fetched));
        }
        setLoaded(true);
      },
      () => {
        if (alive) { setLoaded(true); setRecentError(true); }
      },
    );
    return () => {
      alive = false;
    };
  }, [watch, includeRecent, scope]);

  // 轮询进行中的任务。同时进行几个、能不能再提交，以服务器为准。
  const activeKey = jobs.filter((job) => isActive(job) && !timedOut.has(job.id)).map((job) => job.id).join(",");
  useEffect(() => {
    if (!activeKey) return;
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      const now = Date.now();
      const ids = activeKey.split(",");
      const expired = ids.filter((id) => now - (startedAt.current.get(id) ?? now) > POLL_LIMIT);
      if (expired.length > 0) setTimedOut((current) => new Set([...current, ...expired]));
      const live = ids.filter((id) => !expired.includes(id));
      if (live.length > 0) {
        const results = await pollOnce(live);
        if (stopped) return;
        const updated: AiJob[] = [];
        let finished = false;
        for (const result of results) {
          if ("problem" in result) {
            // 服务器说没有这个任务了：不再等它
            if (result.problem instanceof ApiError && result.problem.status === 404) {
              const old = jobsRef.current.find((job) => job.id === result.id);
              if (old) updated.push({ ...old, status: "failed", error: "这个任务已经不存在。", finishedAt: Date.now() });
              finished = true;
            }
            continue;
          }
          updated.push(result.job);
          if (!isActive(result.job)) finished = true;
        }
        if (updated.length > 0) setJobs((current) => mergeJobs(current.filter((job) => !updated.some((item) => item.id === job.id)), updated));
        // 失败的任务服务器会退点，成功的也已经扣了：都重新读一次点数
        if (finished) void refreshAiQuota(userId);
      }
      timer = window.setTimeout(() => void tick(), document.hidden ? POLL_SLOW : POLL_FAST);
    };
    timer = window.setTimeout(() => void tick(), POLL_FAST);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [activeKey, userId]);

  /** 超时后“继续等待”：重新开始计时并恢复轮询。 */
  const extend = useCallback((id: string) => {
    startedAt.current.set(id, Date.now());
    setTimedOut((current) => new Set([...current].filter((item) => item !== id)));
  }, []);

  const byId = useMemo(() => new Map(jobs.map((job) => [job.id, job])), [jobs]);
  return { jobs, byId, loaded, track, trackId, timedOut, extend, recentError };
}

type PollResult = { job: AiJob } | { id: string; problem: unknown };

/** 同时等的任务多时，用一次列表请求代替逐个查询（少发请求）。 */
async function pollOnce(ids: string[]): Promise<PollResult[]> {
  const single = (id: string): Promise<PollResult> => fetchAiJob(id).then((result) => result, (problem: unknown) => ({ id, problem }));
  if (ids.length < 3) return Promise.all(ids.map(single));
  try {
    const { jobs } = await listAiJobs(50);
    const found = new Map((Array.isArray(jobs) ? jobs : []).map((job) => [job.id, job]));
    // 列表里可能不带翻译、拆图层的结果正文：已完成但没有 result 的，单独取一次
    const complete = (job: AiJob | undefined) => !!job && !(job.status === "done" && (job.kind === "translate" || job.kind === "layers") && (job.result === undefined || job.result === null));
    return await Promise.all(ids.map((id) => (complete(found.get(id)) ? Promise.resolve<PollResult>({ job: found.get(id)! }) : single(id))));
  } catch {
    return Promise.all(ids.map(single));
  }
}

/* ---------- 关闭面板后还记得的状态 ---------- */

const kept = new Map<string, { scope: string; value: unknown }>();
registerAiPanelCache(() => {
  kept.clear();
});

/**
 * 和 useState 一样，但值同时存在模块里：关闭再打开面板（同一个页面、同一个项目）还在。
 * scope 变了（换了项目）就丢掉旧值。setter 同步写入，提交到一半关了面板也不会丢。
 */
export function useKeptState<T>(key: string, scope: string, initial: T): [T, (next: T | ((current: T) => T)) => void, MutableRefObject<T>] {
  const [session] = useState(aiPanelSignal);
  const entry = kept.get(key);
  const start = entry && entry.scope === scope ? (entry.value as T) : initial;
  const [value, setValue] = useState<T>(start);
  const ref = useRef<T>(start);
  const set = useCallback((next: T | ((current: T) => T)) => {
    if (session.aborted) return;
    const resolved = typeof next === "function" ? (next as (current: T) => T)(ref.current) : next;
    ref.current = resolved;
    kept.set(key, { scope, value: resolved });
    setValue(resolved);
  }, [key, scope, session]);
  return [value, set, ref];
}

/* ---------- 批量提交 ---------- */

export type RunItem<M> = { key: string; meta: M; jobId?: string; error?: string; deferred?: boolean; tries: number; wait?: number };
export type RunPhase = "pending" | "running" | "done" | "failed";
export type RunView<M> = RunItem<M> & { job?: AiJob; phase: RunPhase; message?: string; slow: boolean };

/** 普通批处理的并发上限。内测换皮逐张提交，避免挤占同一账号的等待名额。 */
const IN_FLIGHT = 6;

type Submission = Promise<{ job: AiJob; quota: AiQuota }>;
const submissions = new WeakMap<object, Submission>();

// 面板重开复用同一个待提交对象。重试和新一轮会创建新对象，旧对象释放后 Promise 一起回收。
export function submitRunItem<M>(item: RunItem<M>, submit: (item: RunItem<M>) => Submission): Submission {
  const pending = submissions.get(item);
  if (pending) return pending;
  const post = submit(item);
  submissions.set(item, post);
  return post;
}

export function useAiRun<M>(options: { userId: number; storeKey: string; scope: string; api: JobsApi; serial?: boolean; submit: (item: RunItem<M>) => Submission }) {
  const { userId, storeKey, scope, api, serial } = options;
  const [session] = useState(aiPanelSignal);
  const [items, setItems, itemsRef] = useKeptState<Array<RunItem<M>>>(storeKey, `${userId}:${scope}`, []);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [tick, setTick] = useState(0);
  const submitRef = useRef(options.submit);
  submitRef.current = options.submit;
  const apiRef = useRef(api);
  apiRef.current = api;
  const submitting = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);

  // 重新打开面板：把上次提交的任务找回来（只在最近任务第一次读完时做一次）
  useEffect(() => {
    if (!api.loaded) return;
    for (const item of itemsRef.current) if (item.jobId && !apiRef.current.byId.has(item.jobId)) apiRef.current.trackId(item.jobId);
  }, [api.loaded, itemsRef]);

  // 提交：同时进行的不超过 IN_FLIGHT 个；其余排队，有空位再交
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (session.aborted || isSigningOut() || peekUserId() !== userId) return;
    const now = Date.now();
    let active = submitting.current.size;
    for (const item of itemsRef.current) {
      if (!item.jobId) continue;
      const job = api.byId.get(item.jobId);
      if (!job || isActive(job)) active += 1;
    }
    let nextWake: number | undefined;
    for (const item of itemsRef.current) {
      if (item.jobId || item.error || submitting.current.has(item.key)) continue;
      if (item.wait && item.wait > now) {
        nextWake = Math.min(nextWake ?? Infinity, item.wait);
        continue;
      }
      if (active >= (serial ? 1 : IN_FLIGHT)) break;
      active += 1;
      submitting.current.add(item.key);
      const key = item.key;
      void submitRunItem(item, submitRef.current).then(
        ({ job, quota }) => {
          if (session.aborted) return;
          applyAiQuota(userId, quota);
          apiRef.current.track(job);
          setItems((current) => current.map((entry) => (entry.key === key ? { ...entry, jobId: job.id, error: undefined } : entry)));
        },
        (failure: unknown) => {
          if (session.aborted) return;
          const message = problemText(failure, "没能提交，请稍后再试。");
          if (failure instanceof ApiError && (failure.status === 402 || (serial && failure.status === 429))) {
            // 串行时只有一项正在提交，限流后保留剩余项供手动重试，避免重复上传。
            void refreshAiQuota(userId);
            setItems((current) => current.map((entry) => (!entry.jobId && !entry.error ? { ...entry, error: message, deferred: serial } : entry)));
          } else if (failure instanceof ApiError && failure.status === 429) {
            // 太频繁或同时进行的太多：过几秒再试
            setItems((current) => current.map((entry) => (entry.key === key ? (entry.tries >= 8 ? { ...entry, error: message } : { ...entry, tries: entry.tries + 1, wait: Date.now() + 6_000 }) : entry)));
          } else {
            setItems((current) => current.map((entry) => (entry.key === key ? { ...entry, error: message } : entry)));
          }
        },
      ).finally(() => {
        submitting.current.delete(key);
        setTick((value) => value + 1);
      });
    }
    if (nextWake !== undefined) timer.current = window.setTimeout(() => setTick((value) => value + 1), Math.max(200, nextWake - Date.now()));
    return () => window.clearTimeout(timer.current);
    // items 变了（有人提交、重试）或任务状态变了（有空位）都要重新看一遍
  }, [items, api.byId, tick, userId, itemsRef, setItems, session, serial]);

  const views: Array<RunView<M>> = useMemo(() => items.map((item): RunView<M> => {
    const job = item.jobId ? api.byId.get(item.jobId) : undefined;
    if (item.jobId) {
      if (!job || isActive(job)) return { ...item, job, phase: "running", slow: !!job && api.timedOut.has(job.id) };
      if (job.status === "failed") return { ...item, job, phase: "failed", message: job.error || "服务暂时没能完成这个任务。", slow: false };
      return { ...item, job, phase: "done", slow: false };
    }
    if (item.error) return { ...item, phase: "failed", message: item.error, slow: false };
    return { ...item, phase: "pending", slow: false };
  }), [items, api.byId, api.timedOut]);

  const start = useCallback((entries: Array<{ key: string; meta: M }>) => {
    if (!mounted.current || session.aborted || isSigningOut() || peekUserId() !== userId) return;
    setItems(entries.map((entry) => ({ key: entry.key, meta: entry.meta, tries: 0 })));
  }, [setItems, session, userId]);
  /** 失败的重新交一次（会再扣点，失败的那次已经退了）。 */
  const retry = useCallback((key: string) => {
    setItems((current) => current.map((entry) => (entry.key === key ? { key: entry.key, meta: entry.meta, tries: 0 } : entry)));
  }, [setItems]);
  const patchMeta = useCallback((keys: string[], patch: Partial<M>) => {
    setItems((current) => current.map((entry) => (keys.includes(entry.key) ? { ...entry, meta: { ...entry.meta, ...patch } } : entry)));
  }, [setItems]);
  const clear = useCallback(() => setItems([]), [setItems]);

  const counts = useMemo(() => {
    const result = { total: views.length, pending: 0, running: 0, done: 0, failed: 0 };
    for (const view of views) result[view.phase] += 1;
    return result;
  }, [views]);

  return { items: views, start, retry, patchMeta, clear, counts, busy: counts.pending + counts.running > 0 };
}
