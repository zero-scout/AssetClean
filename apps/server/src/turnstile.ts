import { HttpError } from "./http.ts";

export type TurnstileConfig = {
  siteKey: string;
  secretKey: string;
};

export type TurnstileVerifier = (token: unknown, remoteIp: string) => Promise<void>;

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function loadTurnstileConfig(env: NodeJS.ProcessEnv): TurnstileConfig | undefined {
  const siteKey = (env.TURNSTILE_SITE_KEY ?? "").trim();
  const secretKey = (env.TURNSTILE_SECRET_KEY ?? "").trim();
  if (siteKey === "" && secretKey === "") return undefined;
  if (siteKey === "" || secretKey === "") {
    throw new Error("TURNSTILE_SITE_KEY 和 TURNSTILE_SECRET_KEY 需要同时设置，或者都不设置");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(siteKey) || siteKey.length > 256) {
    throw new Error("TURNSTILE_SITE_KEY 格式不正确");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(secretKey) || secretKey.length > 256) {
    throw new Error("TURNSTILE_SECRET_KEY 格式不正确");
  }
  return { siteKey, secretKey };
}

export function createTurnstileVerifier(
  config: TurnstileConfig | undefined,
  fetchImpl: typeof fetch = fetch,
): TurnstileVerifier {
  if (!config) {
    return async () => {};
  }
  return async (token: unknown, remoteIp: string): Promise<void> => {
    if (typeof token !== "string" || token.trim().length < 4 || token.trim().length > 4096) {
      throw new HttpError(400, "请先完成人机安全验证", { code: "turnstile_required" });
    }
    const form = new URLSearchParams();
    form.set("secret", config.secretKey);
    form.set("response", token.trim());
    if (remoteIp) form.set("remoteip", remoteIp);

    let ok = false;
    try {
      const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) {
        const data = (await response.json()) as { success?: unknown };
        ok = data?.success === true;
      }
    } catch {
      throw new HttpError(503, "人机验证服务暂时不可用，请稍后再试", { code: "turnstile_unavailable" });
    }
    if (!ok) {
      throw new HttpError(403, "人机安全验证未通过，请刷新后重试", { code: "turnstile_failed" });
    }
  };
}
