/* ==========================================================================
   待确认的订单号：跳去支付页之前记进 sessionStorage，用户直接关掉支付页再回来时可以找回。
   读写失败（隐私模式、被禁用）都当作没有，不影响支付流程。
   ========================================================================== */

export const PENDING_ORDER_KEY = "ac.pendingOrder";

export function getPendingOrder(): string | undefined {
  try {
    return sessionStorage.getItem(PENDING_ORDER_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function setPendingOrder(id: string): void {
  try {
    sessionStorage.setItem(PENDING_ORDER_KEY, id);
  } catch {
    // 写不进去也没关系
  }
}

/** 订单到了终态就清掉；只清自己的：另一笔订单的记录不动。 */
export function clearPendingOrder(id?: string): void {
  try {
    if (id === undefined || sessionStorage.getItem(PENDING_ORDER_KEY) === id) sessionStorage.removeItem(PENDING_ORDER_KEY);
  } catch {
    // 同上
  }
}
