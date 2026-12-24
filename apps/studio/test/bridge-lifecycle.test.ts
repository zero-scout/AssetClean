import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshAccount } from "../src/account/api";
import {
  bindBridgeContext, clearBridgeCacheForTest, getBridgeState, sendBridgeUserMessage,
  startCanvasBridge, stopCanvasBridge,
} from "../src/editor/ai/agent-bridge";
import { createProject } from "../src/model";

function browserStorage() {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    setTimeout, clearTimeout,
    sessionStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage) },
  });
  return storage;
}

function canvas() {
  return {
    project: createProject("交付检查"), selection: [], commit: vi.fn(), select: vi.fn(), notify: vi.fn(),
    addImages: vi.fn(), addAudio: vi.fn(), setPreview: vi.fn(), preview: null,
  };
}

describe("画布外部助手连接生命周期", () => {
  afterEach(() => {
    clearBridgeCacheForTest();
    vi.unstubAllGlobals();
  });

  it("外部助手连接尚未完成就断开时，不得用迟到的响应恢复连接或轮询", async () => {
    const storage = browserStorage();
    const reply = Promise.withResolvers<Response>();
    const fetch = vi.fn(async (url: string) => url.endsWith("/sessions") ? reply.promise : new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    const pending = startCanvasBridge("7:local");
    stopCanvasBridge("7:local");
    reply.resolve(Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() }));
    await pending;
    expect(getBridgeState("7:local")).toMatchObject({ active: false, starting: false });
    expect(storage.size).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("桥接轮询检测到会话切换后停止，清空连接信息且不向另一账号重试", async () => {
    const storage = browserStorage();
    const calls: Array<string | null> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === "/api/auth/me") return Response.json({ user: { id: 8 }, features: { mail: false } });
      calls.push(new Headers(init.headers).get("X-Expected-Account"));
      if (url.endsWith("/sessions")) return Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() });
      return Response.json({ code: "account_changed", error: "账号已变化" }, { status: 403 });
    });
    await refreshAccount();
    await startCanvasBridge("8:local");
    await vi.waitFor(() => expect(getBridgeState("8:local")).toMatchObject({ active: false, error: "账号已变化" }));
    expect(storage.size).toBe(0);
    expect(calls).toEqual(["8", "8"]);
  });

  it.each(['{"commands":', '{}'])("轮询响应不完整时提示断连，不能停在已连接状态 %s", async body => {
    const storage = browserStorage();
    const key = "8:incomplete";
    let polls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/sessions")) return Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() });
      if (++polls === 1) return new Response(body);
      return new Promise<Response>(() => {});
    });
    await startCanvasBridge(key);
    await vi.waitFor(() => expect(getBridgeState(key)).toMatchObject({ active: false, starting: false, error: expect.stringContaining("重新连接") }));
    expect(polls).toBe(1);
    expect(storage.size).toBe(0);
  });

  it("过期后重连可取消，拒绝重连后不循环重试", async () => {
    const storage = browserStorage();
    const key = "8:expired";
    const reconnect = Promise.withResolvers<Response>();
    let sessions = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/sessions")) {
        if (++sessions === 1) return Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() });
        return reconnect.promise;
      }
      return Response.json({}, { status: 404 });
    });
    await startCanvasBridge(key);
    await vi.waitFor(() => expect(sessions).toBe(2));
    expect(getBridgeState(key).starting).toBe(true);
    reconnect.resolve(Response.json({ error: "登录已失效" }, { status: 403 }));
    await vi.waitFor(() => expect(getBridgeState(key)).toMatchObject({ active: false, starting: false, error: "登录已失效" }));
    expect(storage.size).toBe(0);
    expect(sessions).toBe(2);
  });

  it("发送消息时换号会断开连接，停止正在进行的轮询", async () => {
    const storage = browserStorage();
    const key = "8:message";
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/sessions")) return Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() });
      if (url.endsWith("/user-message")) return Response.json({ error: "账号已变化" }, { status: 403 });
      signal = init.signal;
      return new Promise<Response>(() => {});
    });
    await startCanvasBridge(key);
    await expect(sendBridgeUserMessage(key, "新建画板")).rejects.toThrow("账号已变化");
    expect(signal?.aborted).toBe(true);
    expect(storage.size).toBe(0);
    expect(getBridgeState(key)).toMatchObject({ active: false, error: "账号已变化" });
  });

  it("离开项目取消轮询，返回同一项目时恢复接收，其他账号不会继承会话", async () => {
    browserStorage();
    const received = vi.fn();
    const key = "8:same";
    let polls = 0, registrations = 0;
    const results: Array<{ executed: boolean }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/sessions")) {
        registrations++;
        return Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() });
      }
      if (url.includes("/poll")) {
        if (++polls === 2) return Response.json({ commands: [
          { id: "1", message: "已重新连接" },
          { id: "2", actions: [{ type: "unknown" }] },
        ] });
        return new Promise<Response>(() => {});
      }
      if (url.endsWith("/sync")) results.push(...JSON.parse(String(init.body)).results);
      return Response.json({ ok: true });
    });
    const unbind = bindBridgeContext(key, canvas(), received);
    await startCanvasBridge(key);
    unbind();
    const other = bindBridgeContext("9:same", canvas(), received);
    expect(getBridgeState("9:same").active).toBe(false);
    expect(polls).toBe(1);
    other();
    const resume = bindBridgeContext(key, canvas(), received);
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.objectContaining({ message: "已重新连接" })));
    expect(registrations).toBe(1);
    expect(results.map(item => item.executed)).toEqual([true, false]);
    resume();
  });

  it("执行异步画布动作期间断开，不能再写回画板、聊天记录或下一条命令", async () => {
    browserStorage();
    const ctx = canvas();
    const key = "8:pending";
    const received = vi.fn();
    const stopped = Promise.withResolvers<void>();
    const action = {
      type: "create_frame", name: "临时面板", width: 1280, height: 720,
      nodes: [{ kind: "text", name: "标题", text: "准备中", x: 0, y: 0, width: 90, height: 40 }],
    };
    let ready = false;
    const unbind = bindBridgeContext(key, {
      ...ctx, get project() {
        if (ready) {
          ready = false;
          queueMicrotask(() => { stopCanvasBridge(key); stopped.resolve(); });
        }
        return ctx.project;
      },
    }, received);
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/sessions")) return Response.json({ browserToken: crypto.randomUUID(), agentToken: crypto.randomUUID() });
      if (url.includes("/poll")) {
        ready = true;
        return Response.json({ commands: [{ id: "1", actions: [action] }, { id: "2", message: "不应出现" }] });
      }
      return Response.json({ ok: true });
    });
    await startCanvasBridge(key);
    await stopped.promise;
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(ctx.commit).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
    unbind();
  });
});
