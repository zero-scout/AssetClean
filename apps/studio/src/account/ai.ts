import { useEffect, useSyncExternalStore } from "react";
import { fetchAiQuota, isSigningOut, onAccountChange, onBeforeSignOut, peekAccountReady, peekUserId, useAccount, type AiQuota, type ChatQuota } from "./api";

/* ==========================================================================
   AI 点数和对话条数：一个很小的全局仓库。登录后读一次，生成完成、提交任务后刷新。
   侧栏账户卡、设置里的套餐卡、编辑器头像菜单、AI 生图面板共用同一份。
   后端没有这个接口（老后端）或读不到时是 null，界面保持原样。
   ========================================================================== */

type QuotaState = { userId: number | null; quota: AiQuota | null };

let state: QuotaState = { userId: null, quota: null };
let inflight: Promise<AiQuota | null> | undefined;
let inflightUser: number | null = null;
let inflightAbort: AbortController | undefined;
const listeners = new Set<() => void>();

function set(next: QuotaState): void {
  state = next;
  for (const listener of listeners) listener();
}

function abortInflight(): void {
  inflightAbort?.abort();
  inflightAbort = undefined;
  inflight = undefined;
  inflightUser = null;
}

/** 清空内存里的额度并使所有在途旧请求作废（退出登录或切换账号时调用）。 */
export function clearAiQuota(): void {
  abortInflight();
  if (state.userId !== null || state.quota !== null) set({ userId: null, quota: null });
}

/** 读取当前内存里缓存的额度（测试和调试用）。 */
export function peekAiQuota(): QuotaState {
  return state;
}

onBeforeSignOut(() => {
  abortInflight();
});

onAccountChange((user) => {
  const nextId = user?.id ?? null;
  if (nextId === null) {
    clearAiQuota();
  } else if (state.userId !== nextId) {
    abortInflight();
    set({ userId: nextId, quota: null });
  }
});

function valid(value: unknown): value is AiQuota {
  const quota = value as Partial<AiQuota> | null;
  return !!quota && typeof quota.enabled === "boolean" && !!quota.monthly && typeof quota.monthly.limit === "number" && typeof quota.available === "number";
}

/** 重新读一次点数。读不到（老后端、断网、退出登录中止）就当作没有，不报错。force=true 时强制发起新请求并忽略更早的在途旧请求。 */
export function refreshAiQuota(userId: number, force = false): Promise<AiQuota | null> {
  if (isSigningOut()) return Promise.resolve(null);
  if (!force && inflight && inflightUser === userId) return inflight;
  inflightAbort?.abort();
  const controller = new AbortController();
  inflightAbort = controller;
  inflightUser = userId;
  const run = fetchAiQuota(controller.signal).then(
    (quota) => (controller.signal.aborted ? null : valid(quota) ? quota : null),
    () => null,
  );
  const task = run.then((quota) => {
    if (inflight !== task && inflightUser === userId) return quota;
    if (inflight === task) {
      inflight = undefined;
      if (inflightAbort === controller) inflightAbort = undefined;
    }
    if (controller.signal.aborted || isSigningOut()) return null;
    // 请求期间换了账号或退出了，结果作废：登录态就绪时严格校验 peekUserId() === userId，防止退出瞬间写回前账号额度（AUDIT-P2-11）
    const activeMatch = peekAccountReady() ? peekUserId() === userId : state.userId === userId || state.userId === null;
    if (activeMatch) set({ userId, quota });
    return quota;
  });
  inflight = task;
  return task;
}

/** 接口响应里已经带了最新点数（比如提交任务后），直接换上，不用再请求一次。 */
export function applyAiQuota(userId: number, quota: AiQuota): void {
  if (valid(quota)) set({ userId, quota });
}

/** 对话接口的响应里带了最新的对话条数，直接换进缓存的额度里（还没读到额度时什么也不做）。 */
export function applyChatQuota(userId: number, chat: ChatQuota): void {
  if (state.userId !== userId || !state.quota || !chat || typeof chat.remaining !== "number") return;
  set({ userId, quota: { ...state.quota, chat } });
}

/**
 * 当前账号的 AI 点数；未登录、后端没有生图接口或还没读到时是 null。
 * refreshOnMount：组件出现时即使已经有缓存也再读一次（点数可能在别处变过，比如运营人员发放了已购点数）。
 */
export function useAiQuota(refreshOnMount = false): AiQuota | null {
  const { user } = useAccount();
  const userId = user?.id ?? null;
  useEffect(() => {
    if (userId === null) {
      if (state.userId !== null || state.quota) set({ userId: null, quota: null });
      return;
    }
    if (state.userId !== userId) {
      set({ userId, quota: null });
      void refreshAiQuota(userId);
    } else if (refreshOnMount) {
      void refreshAiQuota(userId);
    }
    // refreshOnMount 只在出现时看一次
  }, [userId]);
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
  return userId !== null && snapshot.userId === userId ? snapshot.quota : null;
}

/** 可用点数说明：额度周期由本站配置的适配器决定。 */
export function quotaSummary(quota: AiQuota): string {
  return "可用 " + quota.available + " 点";
}

/** 只要任意按点数计费的 AI 能力开通，账户和设置就显示 AI 点数（生图关闭但声音/翻译/拆图层开通时同样消费点数）。 */
export function quotaHasPoints(quota: AiQuota | null | undefined): quota is AiQuota {
  return !!quota && (quota.enabled || !!quota.mediaModels?.length || Boolean(quota.features?.generate || quota.features?.edit || quota.features?.matting || quota.features?.translate || quota.features?.layers || quota.features?.audio || quota.features?.vfxForge));
}
