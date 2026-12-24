import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiQuota } from "../src/account/api";
import Chat from "../src/editor/ai/Chat";
import { ChatArtwork } from "../src/editor/ai/ChatArtwork";
import { ChatSkinActions } from "../src/editor/ai/ChatSkinActions";
import Reskin, { reskinSource } from "../src/editor/ai/Reskin";
import { artIntent } from "../src/editor/ai/chat-art";
import { readSkinAction, skinIntent, skinReply, skinStyle } from "../src/editor/ai/chat-skin";
import { flights, loadHistory, outcomes, startFlight } from "../src/editor/ai/chat-session";
import { loadByokConfig } from "../src/editor/ai/byok";
import { imageVersion } from "../src/editor/ai/images";
import { collectImageUnits, newAsset } from "../src/editor/ai/nodes";
import type { AiContext } from "../src/editor/ai/context";
import { createFreeformProject, createNode } from "../src/model";
import * as templates from "../src/workbench/templates";
import * as storage from "../src/workbench/storage";

const quota: AiQuota = {
  enabled: true, features: { edit: true, chat: false }, available: 8, purchased: 0,
  monthly: { limit: 8, used: 0, remaining: 8, resetsAt: 0 }, budget: { exhausted: false }, size: "", cost: 1,
  costs: { generate: 1, edit: 3, layers: 1, translate: 1 },
};
function canvas() {
  const project = createFreeformProject("未保存画布");
  const icon = { ...createNode("image"), assetId: "gem", name: "晶石" };
  const duplicate = { ...createNode("image"), assetId: "gem", name: "晶石副本" };
  const locked = { ...createNode("image"), assetId: "coin", name: "金币" };
  const hidden = { ...createNode("image"), assetId: "sky", name: "天空", visible: false };
  const button = { ...createNode("button"), assetId: "button", name: "购买" };
  project.root.children.push(icon, duplicate, button, locked, hidden);
  project.lockedIds = [locked.id];
  project.assets.push(...["gem", "coin", "sky", "button"].map(id =>
    newAsset(id, id + ".png", new Blob([id], { type: "image/png" }), "blob:" + id, 60, 60)));
  return { project, selection: [icon.id], commit: vi.fn(), commitCanvas: vi.fn(), reskinStyle: "暗黑风" } as unknown as AiContext;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("换皮对话", () => {
  it.each([
    ["我想试试换皮，没装 Cocos", "sample"],
    ["请把整套界面换成冰川星港预设，不用AI", "sample"],
    ["把大厅切换到晨曦星港", "sample"],
    ["把整套界面换成像素风，不调用 AI", "sample"],
    ["给我一个能拖进工坊的换皮包", "package"],
    ["给我一个换皮包，我想拖进去试试", "package"],
    ["帮我做一个可以换皮的游戏商城", "shop"],
    ["把整套界面换成暗黑风", "scene"],
    ["把整套界面换成暗黑风试试", "scene"],
    ["把整套界面换成赛博朋克", "scene"],
    ["把整套界面换成 Q 版卡通", "scene"],
    ["把选中图改成像素", "single"],
    ["把选中的这张图换成冰晶风格", "single"],
    ["我的游戏都是代码生成的，没有 Prefab", "images"],
    ["怎么发无损换皮包给美术？", "guide"],
    ["如何导出当前项目的换皮包？", "guide"],
    ["换皮", "choose"],
    ["帮我换皮", "choose"],
    ["如何把整套界面换成暗黑风？", "choose"],
    ["先别创建可以换皮的商城，只要说明", "choose"],
  ])("%s → %s", (text, result) => {
    for (const selected of [true, false]) expect(skinIntent(text, selected, true)).toBe(result);
    expect(artIntent(text, true)).toBe(result === "single" ? "reskin" : undefined);
  });

  it("根据选区补全指代，不抢走商城图集、改色和普通问答", () => {
    expect(skinIntent("换成国风", true)).toBe("single");
    expect(skinIntent("换成国风", false)).toBe("choose");
    expect(artIntent("给整套商品图标换皮", true)).toBe("sheet");
    expect(artIntent("把选中图片换成蓝色", true)).toBe("recolor");
    expect(skinIntent("把商店标题改成赛博朋克", true, true)).toBeUndefined();
    expect(skinIntent("把店名换成冰川星港", false, true)).toBeUndefined();
    expect(skinIntent("这个 Prefab 是什么？")).toBeUndefined();
    expect(skinIntent("用代码生成游戏商城")).toBeUndefined();
    expect(skinStyle("帮我把选中图换皮")).toBe("");
    expect(skinStyle("把整套界面换成暗黑风")).toBe("暗黑风");
    expect(skinStyle("把选中的这张图换成冰晶风格！")).toBe("冰晶风格");
  });

  it("说明和示例提供白名单链接，不从历史恢复任意 URL，不依赖云端对话开关", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const reply = skinReply("package", "下载大厅换皮包", false, false);
    const buttons = renderToStaticMarkup(createElement(ChatSkinActions, { action: reply.skin! }));
    expect(buttons).toContain("/studio/skin?sample=lobby");
    expect(buttons).toContain("/studio/skin?sample=shop");
    expect(buttons).toContain("下载工程 ZIP");
    expect(readSkinAction({ kind: "package", sample: "http://example.com" })).toBeUndefined();
    expect(readSkinAction({ kind: "shop", projectId: "../../admin" })).toBeUndefined();
    const guide = skinReply("guide", "", true, true).content;
    for (const keyword of ["Prefab", "template.json", "换皮工程包", "引擎更新包", "检查", "备份", "写回"]) expect(guide).toContain(keyword);
    const images = skinReply("images", "", false, false);
    expect(images.content).toMatch(/相对路径.*不能.*布局/);
    expect(renderToStaticMarkup(createElement(ChatSkinActions, { action: images.skin! }))).toContain("/studio/skin?mode=images");
    const html = renderToStaticMarkup(createElement(Chat, { ctx: canvas(), projectKey: "chat", userId: 17, quota }));
    expect(html).toContain("对话输入");
    expect(html).toContain("拿示例工程包");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("另建星港商城，重复提交合并，当前项目和选区不变", async () => {
    const ctx = canvas(), key = "shop-duplicate";
    const { project } = templates.voyageLayout("商城");
    vi.spyOn(templates, "createTemplateProject").mockResolvedValue(project);
    const save = vi.spyOn(storage, "saveProject").mockResolvedValue(1);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const args = { key, mode: "skin-shop" as const, text: "帮我做一个可以换皮的游戏商城", byok: loadByokConfig(17), userId: 17, ctx };
    await Promise.all([startFlight(args), startFlight(args)]);
    expect(save).toHaveBeenCalledTimes(1);
    const [id, stored] = save.mock.calls[0]!;
    expect(stored.root.id).toBe("voyage_canvas_market");
    expect(stored.root.children.filter(node => node.name.startsWith("item_") && node.children.some(child => child.kind === "image"))).toHaveLength(6);
    expect(ctx.project.name).toBe("未保存画布");
    expect(ctx.commit).not.toHaveBeenCalled();
    expect(ctx.commitCanvas).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const response = loadHistory(key).at(-1)!;
    expect(response.content).toContain("内置");
    expect(readSkinAction(response.skin)).toEqual({ kind: "shop", projectId: id });
  });

  it("取消创建或存储失败均不覆盖原画布，也不降级调用付费接口", async () => {
    const ctx = canvas(), key = "shop-cancel";
    const save = vi.spyOn(storage, "saveProject").mockRejectedValue(new Error("本机空间不足"));
    vi.spyOn(templates, "createTemplateProject").mockResolvedValue(templates.voyageLayout("商城").project);
    const args = { key, mode: "skin-shop" as const, text: "新建可换皮商城", byok: loadByokConfig(17), userId: 17, ctx };
    const pending = startFlight(args);
    flights.get(key)!.controller.abort();
    await pending;
    expect(save).not.toHaveBeenCalled();
    expect(outcomes.get(key)?.message).toContain("取消");
    await startFlight(args);
    expect(outcomes.get(key)?.message).toContain("本机空间不足");
    expect(loadHistory(key)).toHaveLength(0);
    expect(ctx.commit).not.toHaveBeenCalled();
  });

  it("整套按可见且未锁定图片计费，复用去重，额度不足阻止提交", () => {
    const ctx = canvas();
    const render = (available: number) => renderToStaticMarkup(createElement(Reskin, { userId: 17, ctx, quota: { ...quota, available } }));
    const html = render(8);
    expect(html).toContain("逐张提交");
    expect(html).toContain("每 10 分钟 10 次");
    for (const fragment of ["暗黑风", "去重后 2 张", "每张 3 点", "消耗 6 点", "2 处引用", "图层已锁定"]) expect(html).toContain(fragment);
    expect(html).not.toContain("确认开始");
    expect(html).not.toContain("天空");
    expect(render(1)).toContain("不足");
    expect(render(1)).not.toContain("核对换皮");
    const unit = collectImageUnits(ctx.project, null).units[0]!;
    const original = ctx.project.assets[0]!;
    const data = { ...unit, version: imageVersion(original) };
    expect(reskinSource(ctx.project, data)).toBe(original);
    expect(() => reskinSource({ ...ctx.project, lockedIds: [ctx.selection[0]!] }, data)).toThrow("锁定");
    expect(() => reskinSource({ ...ctx.project, assets: [{ ...original, blob: new Blob(["new"]) }] }, data)).toThrow("原图已更换");
  });

  it("单图沿用原锁定、九宫格、费用与二次应用保护", () => {
    const ctx = canvas();
    const render = () => renderToStaticMarkup(createElement(ChatArtwork, {
      ctx, quota, userId: 17, projectKey: "single", request: { mode: "reskin", prompt: "冰晶风格" },
      onClose: vi.fn(), onApplied: vi.fn(),
    }));
    expect(render()).toContain("确认处理 · 最多 3 点");
    ctx.project.lockedIds = [...ctx.selection];
    expect(render()).toContain("解除目标图层的锁定");
    ctx.project.lockedIds = [];
    ctx.project.assets[0]!.slice = { top: 5, right: 5, bottom: 5, left: 5 };
    expect(render()).toContain("九宫格图片");
    expect(render()).toMatch(/<button[^>]+disabled=""[^>]*>确认处理/);
  });
});
