import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateProject } from "@cocos-ui-studio/uiir";
import Chat from "../src/editor/ai/Chat";
import {
  AGENT_SYSTEM_PROMPT,
  BYOK_PROVIDERS,
  callByokChat,
  clearByokConfig,
  defaultByokConfig,
  isByokReady,
  loadByokConfig,
  saveByokConfig,
} from "../src/editor/ai/byok";
import {
  AGENT_PROMPT_CARDS,
  applyCanvasAgentActions,
  extractAgentEnvelope,
  runLocalCanvasAgent,
  sanitizeCanvasActions,
} from "../src/editor/ai/canvas-agent";
import type { AiContext } from "../src/editor/ai/context";
import { createFreeformProject, createNode, findNode, flattenNodes, resolveExportProject, toUiProject, type StudioProject } from "../src/model";

function makeHarness(initial: StudioProject = createFreeformProject("AI 测试项目"), initialSelection: string[] = []) {
  let current = initial;
  let selection = [...initialSelection];
  const fitBounds = vi.fn();
  const notify = vi.fn();
  const ctx: AiContext = {
    get project() {
      return current;
    },
    get selection() {
      return selection;
    },
    commit: (updater) => {
      current = updater(current);
    },
    addImages: vi.fn(),
    addAudio: vi.fn(),
    select: (ids) => {
      selection = ids;
    },
    notify,
    preview: null,
    setPreview: vi.fn(),
    openFramesStudio: vi.fn(),
    fitBounds,
  };
  return {
    ctx,
    getProject: () => current,
    getSelection: () => selection,
    fitBounds,
    notify,
  };
}

describe("AI 对话 · BYOK 自定义 API Key 与画布智能体", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    clearByokConfig();
    globalThis.fetch = originalFetch;
  });

  it("byok.ts 支持保存、切换服务商、免 Key Ollama 校验与 OpenAI 兼容直连调用", async () => {
    const def = defaultByokConfig();
    expect(def.enabled).toBe(false);
    expect(isByokReady(def)).toBe(false);

    const saved = saveByokConfig({
      enabled: true,
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1/",
      apiKey: "sk-test-1234",
      model: "deepseek-chat",
    });
    expect(isByokReady(saved)).toBe(true);
    expect(loadByokConfig().apiKey).toBe("sk-test-1234");

    const ollama = saveByokConfig({
      enabled: true,
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5:7b",
    });
    expect(isByokReady(ollama)).toBe(true);
    expect(BYOK_PROVIDERS.some((p) => p.id === "gemini")).toBe(true);

    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: "好的，已准备就绪。" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const ok = await callByokChat({
      config: saved,
      messages: [{ role: "user", content: "帮我生成 HUD" }],
      context: "画布：自由",
    });
    expect(ok.reply).toBe("好的，已准备就绪。");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe("https://api.deepseek.com/v1/chat/completions");
    const parsedBody = JSON.parse(String(calledInit?.body)) as { model: string; messages: Array<{ role: string; content: string }> };
    expect(parsedBody.model).toBe("deepseek-chat");
    expect(parsedBody.messages[0]).toEqual({ role: "system", content: AGENT_SYSTEM_PROMPT });

    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    await expect(
      callByokChat({ config: saved, messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow("API Key 无效");
  });

  it("extractAgentEnvelope 从模型回复中提取 assetclean-actions 代码块并清洗正文", () => {
    const raw = [
      "为你规划了一套战斗 HUD：",
      "",
      "```assetclean-actions",
      JSON.stringify({
        actions: [
          {
            type: "create_frame",
            name: "测试 HUD",
            width: 1280,
            height: 720,
            backgroundColor: "#0F172A",
            nodes: [
              { name: "btn_ok", kind: "button", x: 40, y: 40, width: 160, height: 54, text: "确认", fill: "#2563EB" },
            ],
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = extractAgentEnvelope(raw);
    expect(parsed.displayText).toBe("为你规划了一套战斗 HUD：");
    expect(parsed.actions).toHaveLength(1);
    expect(parsed.actions[0]!.type).toBe("create_frame");
  });

  it("本地画布智能体可生成全部 4 张 VberAI 风格卡片画板并严格通过 UIIR v2 校验", async () => {
    const h = makeHarness();

    for (const card of AGENT_PROMPT_CARDS) {
      const res = await runLocalCanvasAgent(card.prompt, h.ctx);
      expect(res.execution.executed).toBe(true);
      expect(res.execution.createdFrameId).toBeTruthy();

      const project = h.getProject();
      expect(project.canvasMode).toBe("freeform");
      expect(project.frameMeta?.[res.execution.createdFrameId!]).toBeDefined();
      expect(validateProject(toUiProject(project))).toEqual([]);

      const exported = resolveExportProject(project, res.execution.createdFrameId);
      expect(validateProject(toUiProject(exported))).toEqual([]);
    }

    const finalProject = h.getProject();
    // 4 个画板应并排创建在自由画布上，且生成了带九宫格信息的 PNG 资产
    expect(finalProject.root.children).toHaveLength(4);
    expect(finalProject.assets.length).toBeGreaterThan(0);
    expect(finalProject.assets.every((a) => a.mimeType === "image/png" && Boolean(a.blob) && Boolean(a.slice))).toBe(true);
    expect(h.fitBounds).toHaveBeenCalledTimes(4);
  });

  it("自然语言指令可直接修改选中节点文案、字号、加粗、配色与对齐方式", async () => {
    const base = createFreeformProject("修改测试");
    const btn = {
      ...createNode("button"),
      id: "btn_target",
      name: "btn_start",
      frame: { x: 100, y: 120, width: 200, height: 60 },
      text: "开始",
    };
    const project: StudioProject = {
      ...base,
      root: { ...base.root, children: [btn] },
    };
    const h = makeHarness(project, [btn.id]);

    const r1 = await runLocalCanvasAgent("把文字改成「进入冒险」，字号改成 22 并加粗，按钮换成金色", h.ctx);
    expect(r1.execution.executed).toBe(true);
    const updatedBtn = findNode(h.getProject().root, btn.id)!;
    expect(updatedBtn.text).toBe("进入冒险");
    expect(updatedBtn.textStyle?.fontSize).toBe(22);
    expect(updatedBtn.textStyle?.bold).toBe(true);
    expect(updatedBtn.assetId).toBeTruthy();
    expect(validateProject(toUiProject(h.getProject()))).toEqual([]);

    const r2 = await runLocalCanvasAgent("把选中节点居中对齐", h.ctx);
    expect(r2.execution.executed).toBe(true);
    const centered = findNode(h.getProject().root, btn.id)!;
    expect(centered.frame.x).toBe(Math.round((1280 - 200) / 2));

    const r3 = await applyCanvasAgentActions(h.ctx, [{ type: "update_frame", width: 1920, height: 1080 }]);
    expect(r3.executed).toBe(true);
    expect(h.getProject().canvas.width).toBe(1920);
    expect(flattenNodes(h.getProject().root).length).toBeGreaterThan(1);
  });

  it("支持 add_nodes 向指定画板追加图层，并通过 targetNames 定向修改节点而不依赖鼠标选中", async () => {
    const h = makeHarness();
    const created = await applyCanvasAgentActions(h.ctx, [
      {
        type: "create_frame",
        name: "装备背包画板",
        width: 1280,
        height: 720,
        backgroundColor: "#0F172A",
        nodes: [{ name: "txt_header", kind: "text", x: 40, y: 24, width: 220, height: 36, text: "背包" }],
      },
    ]);
    expect(created.executed).toBe(true);
    expect(created.project).toBeDefined();

    // 不选中任何节点，使用 add_nodes 向「装备背包画板」添加按钮，并以 Frame 原点 (80,80) 计算坐标
    h.ctx.select([]);
    const added = await applyCanvasAgentActions(h.ctx, [
      {
        type: "add_nodes",
        parentName: "装备背包画板",
        nodes: [
          {
            name: "btn_sort",
            kind: "button",
            x: 980,
            y: 28,
            width: 160,
            height: 44,
            text: "一键整理",
            fill: "#2563EB",
          },
        ],
      },
    ]);
    expect(added.executed).toBe(true);
    const sortBtn = flattenNodes(h.getProject().root).find((n) => n.name === "btn_sort")!;
    expect(sortBtn).toBeTruthy();
    expect(sortBtn.frame.x).toBe(80 + 980);
    expect(sortBtn.frame.y).toBe(80 + 28);

    // 通过 targetNames（含兼容 alias type: "update_nodes"）免选中定向更新节点
    const normalized = sanitizeCanvasActions([
      {
        type: "update_nodes",
        targetNames: ["txt_header", "btn_sort"],
        color: "#FBBF24",
        bold: true,
      },
      {
        type: "update_selected",
        targetNames: ["txt_header"],
        text: "星海装备库",
      },
    ]);
    expect(normalized).toHaveLength(2);
    const updated = await applyCanvasAgentActions(h.ctx, normalized);
    expect(updated.executed).toBe(true);
    const header = flattenNodes(h.getProject().root).find((n) => n.name === "txt_header")!;
    expect(header.text).toBe("星海装备库");
    expect(header.textStyle?.color).toBe("#FBBF24");
    expect(header.textStyle?.bold).toBe(true);
  });

  it("未连接模型时访客渲染引导解锁卡片与连接外部 Agent 入口，配置 BYOK 后解锁对话输入框", () => {
    clearByokConfig();
    const h = makeHarness();
    const guestHtml = renderToStaticMarkup(
      createElement(Chat, {
        ctx: h.ctx,
        projectKey: "guest-freeform",
      }),
    );
    expect(guestHtml).not.toContain("<textarea");
    expect(guestHtml).not.toContain("本地引擎");
    expect(guestHtml).not.toContain("本地画布引擎");
    expect(guestHtml).toContain("aig-unlock-card");
    expect(guestHtml).toContain("连接大模型开启 AI 自由对话");
    expect(guestHtml).toContain("连接我的 Agent（免 Key · MCP）");
    expect(guestHtml).toContain("登录账号");
    expect(guestHtml).toContain("配置 API Key");
    expect(guestHtml).toContain("AI 设置");
    expect(guestHtml).toContain("赛博机甲战斗 HUD");
    expect(guestHtml).toContain("魔幻工坊经营台");
    expect(guestHtml).toContain("冒险章节关卡地图");
    expect(guestHtml).toContain("竖屏限时特惠商城");

    saveByokConfig({
      enabled: true,
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "sk-test-key",
    });
    const byokHtml = renderToStaticMarkup(
      createElement(Chat, {
        ctx: h.ctx,
        projectKey: "byok-freeform",
      }),
    );
    expect(byokHtml).toContain("<textarea");
    expect(byokHtml).toContain("deepseek-chat");
    expect(byokHtml).toContain("直连自定义接口");
  });
});
