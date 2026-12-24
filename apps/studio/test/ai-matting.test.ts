import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quotaHasPoints } from "../src/account/ai";
import * as accountAi from "../src/account/ai";
import type { AiJob, AiQuota } from "../src/account/api";
import { featureOn } from "../src/editor/ai/common";
import { imageVersion, prepareMattingUpload, readMattingResult } from "../src/editor/ai/images";
import { artSelection, readArt, submitArt } from "../src/editor/ai/chat-art";
import { ChatArtwork } from "../src/editor/ai/ChatArtwork";
import { aiPanelSignal, clearAiPanelCaches } from "../src/editor/ai/cache-registry";
import { submitRunItem, useKeptState, type JobsApi, type RunItem } from "../src/editor/ai/jobs";
import { EditResult, type EditMeta } from "../src/editor/ai/Edit";
import { FailCard } from "../src/editor/ai/ui";
import { createAiEdit } from "../src/editor/ai/client";
import Chat from "../src/editor/ai/Chat";
import { AiHub } from "../src/workbench/AiHub";
import { newAsset } from "../src/editor/ai/nodes";
import Matting from "../src/editor/ai/Matting";
import Quick from "../src/editor/ai/Quick";
import type { AiContext } from "../src/editor/ai/context";
import { createFreeformProject, createNode } from "../src/model";

const quota: AiQuota = {
  enabled: false, features: { edit: false, matting: true }, available: 5, purchased: 0,
  monthly: { limit: 5, used: 0, remaining: 5, resetsAt: 0 }, budget: { exhausted: false }, size: "", cost: 1,
};
const job = { id: "aj_" + "f".repeat(24), kind: "edit", task: "matting" } as AiJob;
const original = new Blob(["source"], { type: "image/png" });
const result = new Blob(["result"], { type: "image/png" });
const wide = { width: 3000, height: 500 };

function selected() {
  const project = createFreeformProject("测试");
  const node = { ...createNode("image"), assetId: "icon" };
  project.root.children.push(node);
  project.assets.push(newAsset("icon", "chest.png", original, "blob:chest", wide.width, wide.height));
  return { project, selection: [node.id] } as AiContext;
}

function imageApis(size = wide) {
  vi.stubGlobal("createImageBitmap", async () => ({ ...size, close() {} }));
  const read = vi.fn();
  vi.stubGlobal("FileReader", class {
    result = "data:image/png;base64,c291cmNl";
    onload?: () => void;
    readAsDataURL(blob: Blob) { read(blob); this.onload?.(); }
  });
  return read;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearAiPanelCaches();
});

describe("专用抠图", () => {
  it("独立于生成和改图开关，明确停用时不回落到第三方", () => {
    expect(featureOn(quota, "matting")).toBe(true);
    expect(featureOn(quota, "edit")).toBe(false);
    expect(quotaHasPoints(quota)).toBe(true);
    expect(featureOn({ ...quota, enabled: true, features: { edit: true, matting: false } }, "matting")).toBe(false);
    expect(featureOn({ ...quota, enabled: true, features: { edit: true } }, "matting")).toBe(true);
  });

  it("新版接受长条素材，快捷面板只开启去背景，旧版说明第三方重绘", () => {
    const props = { userId: 3, ctx: selected(), quota };
    const panel = renderToStaticMarkup(createElement(Matting, props));
    expect(panel).toContain("透明度");
    expect(panel).toContain("保留原尺寸和解码后的 8 位 sRGB 颜色");
    expect(panel).not.toMatch(/重绘式|内容会发送给第三方|长宽比太极端/);
    const quick = renderToStaticMarkup(createElement(Quick, props));
    const buttons = quick.match(/<button class="aig-quick-item [^>]*>/g) ?? [];
    expect(buttons.map(button => button.includes("disabled"))).toEqual([false, true, true, true]);
    expect(quick).not.toMatch(/第三方|长宽比太极端/);
    const legacy = renderToStaticMarkup(createElement(Matting, { ...props, quota: { ...quota, enabled: true, features: { edit: true } } }));
    expect(legacy).toContain("重绘");
    expect(legacy).toContain("第三方");
    expect(legacy).toContain("长宽比太极端");
  });

  it("只开抠图时，AI 创作中心与无对话能力的侧栏仍有素材入口", () => {
    vi.spyOn(accountAi, "useAiQuota").mockReturnValue(quota);
    const hub = renderToStaticMarkup(createElement(AiHub, {
      recentProjects: [], onOpenProject: vi.fn(), onOpenSample: vi.fn(), onLogin: vi.fn(),
      onPlans: vi.fn(), onTab: vi.fn(), onOpenFrames: vi.fn(),
    }));
    expect(hub.split('data-ai-id="ai.matting"')[1]?.split("data-ai-id=")[0]).toContain("在画布中打开");
    const chat = renderToStaticMarkup(createElement(Chat, { ctx: selected(), userId: 3, projectKey: "test", quota }));
    const bar = chat.split('class="aig-art-bar"')[1]?.split("</div>")[0];
    expect(bar).toContain("AI 素材");
    expect(bar).toContain("抠图");
    expect(bar).not.toMatch(/ disabled|生图|换皮/);
  });

  it("对话按服务端能力展示上传说明，暂停时禁用确认", () => {
    const show = (value: AiQuota) => renderToStaticMarkup(createElement(ChatArtwork, {
      ctx: selected(), projectKey: "test", userId: 3, quota: value, request: { mode: "matting", prompt: "" },
      onClose: vi.fn(), onApplied: vi.fn(),
    }));
    expect(show(quota)).toContain("仅调整透明度");
    expect(show(quota)).not.toMatch(/此图片服务暂未开放|第三方/);
    const off = show({ ...quota, enabled: true, features: { edit: true, matting: false } });
    expect(off).toContain("此图片服务暂未开放");
    expect(off).not.toMatch(/仅调整透明度|第三方重绘/);
    expect(off).toMatch(/<button[^>]+disabled=""[^>]*>确认处理/);
    expect(show({ ...quota, enabled: true, features: { edit: true } })).toContain("第三方重绘");
  });

  it("4–8 MiB 原样读取，超限时不静默缩图或转 JPEG", async () => {
    const read = imageApis();
    const atLimit = new Blob([new Uint8Array(8 * 1024 * 1024)], { type: "image/png" });
    await prepareMattingUpload(atLimit);
    expect(read.mock.calls[0]![0]).toBe(atLimit);
    await expect(prepareMattingUpload(new Blob([atLimit, "x"], { type: "image/png" }))).rejects.toThrow("8 MB");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([{ width: 8193, height: 1 }, { width: 4096, height: 4097 }])("超尺寸拦截 $width × $height", async (size) => {
    const read = imageApis(size);
    await expect(prepareMattingUpload(original)).rejects.toThrow("像素");
    expect(read).not.toHaveBeenCalled();
  });

  it("应用结果复用原始 PNG Blob，拦截错误尺寸与非 PNG", async () => {
    imageApis();
    const out = await readMattingResult(result, wide);
    expect(out.blob).toBe(result);
    await expect(readMattingResult(result, { ...wide, width: 500 })).rejects.toThrow("尺寸");
    await expect(readMattingResult(new Blob(["x"], { type: "image/jpeg" }), wide)).rejects.toThrow("PNG");
  });

  it("对话只提交一次原图，不把文字指令传给外部模型，结果不重新编码", async () => {
    const read = imageApis();
    const selection = artSelection(selected(), "matting");
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ job, quota }))
      .mockResolvedValueOnce({ ok: true, blob: async () => result });
    vi.stubGlobal("fetch", fetch);
    await submitArt("matting", "帮我抠图", selection, new AbortController().signal, true);
    expect(read.mock.calls[0]![0]).toBe(original);
    expect(fetch.mock.calls[0]![0]).toBe("/api/ai/edits");
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ task: "matting_mask", params: { mode: "general" }, image: "data:image/png;base64,c291cmNl" });
    const [out] = await readArt(job, "matting", 1, selection.image, true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(out!.blob).toBe(result);
    expect(out).toMatchObject(wide);
  });

  it("专用请求只允许站内处理，旧端重绘请求保持旧协议", async () => {
    const fetch = vi.fn(async () => Response.json({ job, quota }));
    vi.stubGlobal("fetch", fetch);
    await createAiEdit({ task: "matting", mode: "hair" }, "source", undefined, true);
    await createAiEdit({ task: "matting", mode: "glow" }, "source");
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { task: "matting_mask", image: "source", params: { mode: "hair" } },
      { task: "matting", image: "source", params: { mode: "glow" } },
    ]);
  });

  it("保留资源 ID 的换皮也会使旧蒙版失效，仅允许下载或另存", () => {
    const ctx = selected();
    const source = ctx.project.assets[0]!;
    const meta = { sourceVersion: imageVersion(source), nodeId: ctx.selection[0], assetId: source.id, maskOnly: true } as EditMeta;
    const render = () => renderToStaticMarkup(createElement(EditResult, {
      ctx, api: {} as JobsApi, onRetry: vi.fn(), patchMeta: vi.fn(), place: true,
      view: { key: "mask", tries: 0, meta, phase: "done", job: { ...job, status: "done", createdAt: 0 }, slow: false },
    }));
    expect(render()).toContain("替换画布上的图");
    ctx.project.assets[0] = { ...source, blob: result };
    expect(render()).not.toContain("替换画布上的图");
    expect(render()).toContain("作为新图放进画布");
    expect(render()).toContain("下载");
  });

  it("未确认结算时引导核对任务，不承诺退点", () => {
    const show = (cost?: number) => renderToStaticMarkup(createElement(FailCard, { title: "抠图失败", message: "请求中断", cost }));
    expect(show()).toContain("最近任务");
    expect(show()).not.toMatch(/不扣|未扣/);
    expect(show(0)).toContain("未扣点");
    expect(show(1)).toContain("计入 1 点");
  });
});

describe("抠图任务恢复", () => {
  type Item = RunItem<{ image: string }>;
  function open(scope: string) {
    let state!: ReturnType<typeof useKeptState<Item[]>>;
    function Panel() {
      state = useKeptState<Item[]>("ai-edit-mask", scope, []);
      return null;
    }
    renderToStaticMarkup(createElement(Panel));
    return state;
  }
  const task = { key: "mask", meta: { image: "private" }, tries: 0 };

  it("响应前重开同一任务共享 POST，不同账号和项目不可读，主动重试是新任务", async () => {
    const request = Promise.withResolvers<{ job: AiJob; quota: AiQuota }>();
    const post = vi.fn(() => request.promise);
    open("3:project")[1]([task]);
    const first = submitRunItem(task, post);
    const reopen = open("3:project")[0][0]!;
    expect(submitRunItem(reopen, post)).toBe(first);
    expect(post).toHaveBeenCalledTimes(1);
    expect(open("4:project")[0]).toEqual([]);
    expect(open("3:other")[0]).toEqual([]);
    request.resolve({ job, quota });
    await first;
    await submitRunItem({ ...task }, post);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("异步读图期间切换账号或项目后，旧回调不能上传，也不能重建缓存", async () => {
    imageApis();
    const post = vi.fn();
    vi.stubGlobal("fetch", post);
    const [, stale] = open("3:project");
    const preparing = submitArt("matting", "", artSelection(selected(), "matting"), aiPanelSignal(), true);
    clearAiPanelCaches();
    stale([task]);
    expect(open("3:project")[0]).toEqual([]);
    await expect(preparing).rejects.toMatchObject({ name: "AbortError" });
    expect(post).not.toHaveBeenCalled();
  });
});
