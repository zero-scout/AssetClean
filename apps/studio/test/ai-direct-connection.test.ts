import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BYOK_PROVIDERS, byokError, callByokChat, clearByokConfig, defaultByokConfig, loadByokConfig, saveByokConfig,
} from "../src/editor/ai/byok";

describe("模型直连配置与发送边界", () => {
  afterEach(() => {
    clearByokConfig();
    vi.unstubAllGlobals();
  });

  it("未知归属配置不自动继承，保存和清除按账号生效", () => {
    const rows = new Map<string, string>();
    const config = { ...defaultByokConfig(), enabled: true, apiKey: crypto.randomUUID() };
    rows.set("assetclean.ai.byok.v1", JSON.stringify(config));
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => rows.get(key),
      setItem: (key: string, value: string) => rows.set(key, value),
      removeItem: (key: string) => rows.delete(key),
    } });
    expect(loadByokConfig(11).enabled).toBe(false);
    saveByokConfig(config, 11);
    expect(loadByokConfig(12).apiKey).toBe("");
    clearByokConfig(12);
    expect(loadByokConfig(11).enabled).toBe(true);
    clearByokConfig(11);
    expect(loadByokConfig(11).apiKey).toBe("");
  });

  it("保留已获准的官方地址，非法配置和服务商错配在请求发出前终止", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const config = { ...defaultByokConfig(), enabled: true, apiKey: crypto.randomUUID() };
    for (const preset of BYOK_PROVIDERS.filter(p => p.id !== "custom")) {
      expect(byokError({ ...config, providerId: preset.id, baseUrl: preset.baseUrl, model: preset.model })).toBeUndefined();
    }
    for (const baseUrl of ["", "https://example.test", "https://api.openai.com/v1", "http://api.deepseek.com/v1",
      "https://api.deepseek.com/v1?x=1", "https://api.deepseek.com/#path", "https://user@api.deepseek.com/v1"]) {
      await expect(callByokChat({ config: { ...config, baseUrl }, messages: [] })).rejects.toThrow(/服务商/);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("请求不带站内凭据或引用页，不允许重定向或静默接受截断", async () => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ finish_reason: "length", message: { content: "未完" } }] }));
    vi.stubGlobal("fetch", fetch);
    const config = { ...defaultByokConfig(), apiKey: crypto.randomUUID(), enabled: true };
    await expect(callByokChat({ config, messages: [] })).rejects.toThrow("截断");
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    }));
  });
});
