import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

it.each(["late", "offline"])("启动查询 %s 时不能清空已成功登录的账号", async (kind) => {
  const api = await import("../src/account/api");
  const pending = Promise.withResolvers<Response>();
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ user: { id: 42 } }));
  const boot = api.loadAccount();
  await api.signIn("qa@example.test", "test-only");
  if (kind === "offline") pending.reject(new Error("offline"));
  else pending.resolve(Response.json({ user: null }));
  await boot;
  expect(api.peekUserId()).toBe(42);
  if (kind === "offline") {
    fetch.mockResolvedValueOnce(Response.json({ user: { id: 42 }, features: { mail: true } }));
    await api.loadAccount();
    expect(fetch).toHaveBeenCalledTimes(3);
  }
});
