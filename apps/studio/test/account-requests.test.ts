import { afterEach, describe, expect, it, vi } from "vitest";
import { api as beta, bindAccount } from "../src/beta/api";
import {
  aiAudioUrl, aiImageUrl, fetchAiResult, fetchBilling, peekUserId, refreshAccount, request,
  send, signOut, updateProfile, verifyEmail, verifyEmailWithCode,
} from "../src/account/api";
import { fetchCloudFile, listRequests, listShared, redeemInvite } from "../src/cloud/api";

const id = "aj_" + "a".repeat(24);

describe("账号归属与任务幂等", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("保留发起操作时的身份，自动添加幂等键，只在项目和任务相关接口绑定账号", async () => {
    const calls: Headers[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(new Headers(init.headers));
      return Response.json({ user: { id: 72 }, features: { mail: false } });
    });
    await refreshAccount();
    await request("POST", "/api/ai/images", { n: 1 });
    await send("/api/ai/chat", { method: "POST", headers: { "Idempotency-Key": "retry", "X-Expected-Account": "45" } });
    await request("PUT", "/api/vfx/files", {}, { expectedAccount: 45 });
    await request("GET", "/api/projects?cursor=1");
    await request("GET", "/api/blobs/id");
    await fetchAiResult(aiImageUrl(id));
    await fetchAiResult(aiAudioUrl(id));
    await request("GET", "/api/auth/me");
    await request("GET", "/api/air");
    expect(calls.map(h => h.get("X-Expected-Account"))).toEqual([null, "72", "45", "45", "72", "72", "72", "72", null, null]);
    expect(calls[1].get("Content-Type")).toBe("application/json");
    expect(calls[1].get("Idempotency-Key")).toBeTruthy();
    expect(calls[2].get("Idempotency-Key")).toBe("retry");
  });

  it("协作、个人设置、管理与退出沿用当前身份，二进制下载也核对账号", async () => {
    const calls: Array<[string, string | null]> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, new Headers(init.headers).get("X-Expected-Account")]);
      return Response.json({ user: { id: 33 }, features: { mail: false } });
    });
    await refreshAccount();
    await redeemInvite("example");
    await listRequests();
    await listShared();
    await fetchCloudFile("demo", "abcd");
    for (const path of ["admin/users", "account/profile", "billing", "keys", "referral", "auth/logout", "auth/verify/send", "contact", "waitlist"]) {
      await request("POST", "/api/" + path);
    }
    expect(calls).toHaveLength(14);
    expect(calls[0]).toEqual(["/api/auth/me", null]);
    expect(calls.slice(1).filter(([, id]) => id !== "33")).toEqual([]);
  });

  it.each([
    ["昵称", () => updateProfile("测试者")],
    ["链接验证", () => verifyEmail(crypto.randomUUID())],
    ["验证码", () => verifyEmailWithCode("123456")],
    ["账单", () => fetchBilling()],
    ["退出", () => signOut()],
  ] as const)("%s 的迟到响应不再改写新账号", async (_, action) => {
    let id = 10;
    const reply = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (url: string) => url === "/api/auth/me"
      ? Response.json({ user: { id }, features: { mail: false } })
      : reply.promise);
    await refreshAccount();
    const before = action();
    id = 11;
    await refreshAccount();
    reply.resolve(Response.json({ user: { id: 10 }, ok: true, plan: "team" }));
    await expect(before).rejects.toMatchObject({ code: "account_changed" });
    expect(peekUserId()).toBe(11);
  });

  it("邮箱链接验证成功时若首次查询没有会话，通过权威会话重读，不能采纳响应里的另一账号", async () => {
    let initial = true;
    vi.stubGlobal("fetch", async (url: string) => url === "/api/auth/me"
      ? Response.json({ user: initial ? null : { id: 23 }, features: { mail: true } })
      : Response.json({ ok: true, user: { id: 10, emailVerified: true } }));
    await refreshAccount();
    initial = false;
    await verifyEmail(crypto.randomUUID());
    expect(peekUserId()).toBe(23);
  });

  it("准入状态查询能识别其他页面切换后的当前账号，旧页写入仍绑定原身份", async () => {
    const sent: Array<string | null> = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get("X-Expected-Account"));
      return Response.json({ account: 19 });
    });
    bindAccount(18);
    try {
      expect(await beta("beta/status")).toEqual({ account: 19 });
      await beta("auth/me");
      await beta("beta/apply", {});
      await beta("auth/logout", {});
      await beta("auth/verify/send", {});
      expect(sent).toEqual([null, null, "18", "18", "18"]);
    } finally {
      bindAccount(null);
    }
  });

  it("只读本站任务结果，切号错误保留明确的错误码", async () => {
    const fetch = vi.fn(async () => Response.json({ code: "account_changed" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    for (const url of ["https://example.test/api/ai/jobs/id/audio", "/api/ai/jobs/../chat", "/api/ai/jobs/", "/api/projects"]) {
      await expect(fetchAiResult(url)).rejects.toThrow("无效");
    }
    expect(fetch).not.toHaveBeenCalled();
    await expect(fetchAiResult(aiImageUrl(id))).rejects.toMatchObject({ status: 403, code: "account_changed" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
