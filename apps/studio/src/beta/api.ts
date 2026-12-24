let account: number | null = null;
export function bindAccount(id: number | null) { account = id; }
export async function api<T>(path: string, body?: object): Promise<T> {
  const bound = path !== "beta/status" && (!path.startsWith("auth/") || path === "auth/logout" || path.startsWith("auth/verify"));
  const res = await fetch("/api/" + path, {
    cache: "no-store", signal: AbortSignal.timeout(15000),
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(bound && account ? { "X-Expected-Account": String(account) } : {}),
    },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "请求未完成，请重试");
  return data;
}

export type Status = {
  channel?: "public-beta" | "community";
  verified: boolean; closed: boolean; open: boolean; account: number | null; allowed: boolean; revoked: boolean;
  full: boolean; price: number; payment: string | null; endsAt: number | null;
  limits: { daily: number; monthly: number; chat: number; image: boolean };
  request: string | null; order: { trade:string; created_at:number; paid_at:number|null; status: string; price: number; expires_at: number } | null;
};
export const money = (price: number) => "¥" + (price / 100).toFixed(2);
export const date = (time: number | null) => time ? new Date(time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "本轮内测结束";
