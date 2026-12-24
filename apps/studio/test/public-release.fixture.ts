import { beforeAll, vi } from "vitest";
import { refreshAccount } from "../src/account/api";
import { DEFAULT_PACKS, DEFAULT_PLANS, DEFAULT_TRIAL, loadPlans } from "../src/account/plans";

// 静态渲染公测页面也要明确提供 HTML 配置、账号响应和真实结构的目录。
vi.mock("../src/state/boot", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/state/boot")>(),
  openStudio: true, editionLabel: "社区版",
  boot: { version: 1, release: "beta", channel: "community", mailEnabled: false, turnstileEnabled: false },
}));

beforeAll(async () => {
  const request = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ user: null, features: { mail: false } }))
    .mockResolvedValueOnce(Response.json({
      plans: DEFAULT_PLANS, packs: DEFAULT_PACKS, trial: DEFAULT_TRIAL,
      betaMode:true, purchase: { online: false, redeem: false, provider: null }, features: {},
    }));
  try {
    await refreshAccount();
    await loadPlans();
  } finally {
    request.mockRestore();
  }
});
