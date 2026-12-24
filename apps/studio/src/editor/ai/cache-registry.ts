import { onAccountChange } from "../../account/api";

/**
 * AI 面板上传图缓存清理注册表（AUDIT-P2-07）。
 * 各 AI 面板在需要跨弹窗重开保留待提交图片时注册清理钩子；退出登录、切换账号或关闭/切换项目时统一释放多 MB Base64 缓存。
 */
const clearHooks = new Set<() => void>();
let session = new AbortController();

/** 异步准备或提交图片时捕获，清理后即使重新登录同一账号，旧回调也已失效。 */
export function aiPanelSignal(): AbortSignal {
  return session.signal;
}

export function registerAiPanelCache(clear: () => void): () => void {
  clearHooks.add(clear);
  return () => {
    clearHooks.delete(clear);
  };
}

export function clearAiPanelCaches(): void {
  session.abort();
  session = new AbortController();
  for (const clear of clearHooks) {
    try {
      clear();
    } catch {
      // ignore individual cleanup errors
    }
  }
}

onAccountChange(() => {
  clearAiPanelCaches();
});
