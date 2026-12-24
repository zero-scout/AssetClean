import { afterEach, expect, it, vi } from "vitest";
import { loadPlans, planName, DEFAULT_PACKS, DEFAULT_PLANS } from "../src/account/plans";
import { fetchAiResult, aiImageUrl, type AiQuota } from "../src/account/api";
import { resolveVideoVisionState } from "../src/shell/VideoReversePromptCard";
import { costOf, featureOn } from "../src/editor/ai/common";

afterEach(() => vi.unstubAllGlobals());

it("reads the single self-hosted catalog once and preserves independent capability flags", async () => {
  expect(DEFAULT_PLANS.map(p=>p.id)).toEqual(["free"]);
  expect(DEFAULT_PACKS).toEqual([]);
  const features={videoPrompt:false,chat:true,edit:true, translate:true, layers:true, generate:false, matting:false};
  const fetch=vi.fn(async () => Response.json({
    plans:[{...DEFAULT_PLANS[0],name:"My Studio"}], features, betaMode:true,
    purchase:{redeem:false,online:false,provider:null},
  }));
  vi.stubGlobal("fetch",fetch);
  await loadPlans();
  await loadPlans();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(planName("free")).toBe("My Studio");
  const costs={generate:1,edit:0,layers:0,translate:0};
  const quota={enabled:true,features,costs} as AiQuota;
  expect(resolveVideoVisionState({signedIn:true,quota})).toMatchObject({status:"disabled",disabled:true});
  for(const op of ["edit","translate","layers"] as const) expect(costOf(quota,op)).toBe(0);
  for(const feature of ["edit","translate","layers"] as const) expect(featureOn(quota,feature)).toBe(true);
  for(const feature of ["generate","matting","upscale"] as const) expect(featureOn(quota,feature)).toBe(false);
});

it("accepts a completed SDK image result and rejects foreign job URLs before fetching",async () => {
  const fetch=vi.fn(async () => new Response("fixture"));
  vi.stubGlobal("fetch",fetch);
  const url=aiImageUrl("aj_0123456789abcdef01234567");
  expect(await (await fetchAiResult(url)).text()).toBe("fixture");
  await expect(fetchAiResult(aiImageUrl("test-job-7"))).rejects.toThrow("无效");
  await expect(fetchAiResult("https://example.invalid"+url)).rejects.toThrow("无效");
  expect(fetch).toHaveBeenCalledTimes(1);
});
