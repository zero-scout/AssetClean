import { canvasIntent, matchesCanvasRequest, readCanvasPlan, validPlan } from "../../../../../packages/uiir/src/canvas-plan";
import { applyChatQuota, refreshAiQuota } from "../../account/ai";
import { ApiError, onAccountChange, send, type ChatQuota } from "../../account/api";
import { findNode, flattenNodes, type StudioProject } from "../../model";
import { callByokChat, type ByokConfig } from "./byok";
import { applyCanvasAgentActions, runLocalCanvasAgent, sanitizeCanvasActions } from "./canvas-agent";
import { codePoints } from "./common";
import type { AiContext } from "./context";
import { shopEdit, shopFrame, shopIcons, shopLayout } from "./shop";
import { readSkinAction, type SkinAction } from "./chat-skin";
import { aiPanelSignal } from "./cache-registry";

export const MAX_INPUT = 4000;
const MAX_ASSISTANT_TURN = 8000;
const MAX_HISTORY = 50;
const SEND_MESSAGES = 20;
const SEND_CHARS = 12000;
const CONTEXT_MAX = 4000;
export const STORAGE_PREFIX = "assetclean.chat.v1";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  actionSummary?: string;
  interrupted?: boolean;
  skin?: SkinAction;
  at: number;
};

/* ---------- 项目摘要：发给模型/对话引擎的 context ---------- */

const KIND_TEXT = { container: "容器", image: "图片", text: "文本", button: "按钮" } as const;

const clip = (text: string, max: number) => (codePoints(text) > max ? `${Array.from(text).slice(0, max - 1).join("")}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** 场景形态、画板列表、节点统计与选中节点详情；不含图片，最多 4000 字。 */
export function buildChatContext(project: StudioProject, selection: string[]): string {
  const nodes = flattenNodes(project.root).filter((node) => node.id !== project.root.id);
  const count = { container: 0, image: 0, text: 0, button: 0 };
  for (const node of nodes) count[node.kind] += 1;
  const frames = project.root.children.filter((n) => Boolean(project.frameMeta?.[n.id]));
  const lines = [
    `场景：${clip(oneLine(project.name), 60)}，画布模式 ${project.canvasMode === "freeform" ? "无限自由画布" : `固定 ${Math.round(project.canvas.width)} × ${Math.round(project.canvas.height)}`}`,
    `节点共 ${nodes.length} 个（按钮 ${count.button}、文本 ${count.text}、图片 ${count.image}、容器 ${count.container}）`,
  ];
  if (frames.length > 0) {
    lines.push(
      `画板（Frame）共 ${frames.length} 个：${frames.slice(0, 8).map((f) => `${clip(oneLine(f.name), 30)}(${Math.round(f.frame.width)}×${Math.round(f.frame.height)})`).join("、")}`,
    );
  }
  if (nodes.length > 0) {
    const sample = nodes.slice(0, 40).map((n) => `${clip(oneLine(n.name), 36)}(${KIND_TEXT[n.kind]}${n.visible ? "" : "/隐藏"})`);
    const shopLabels = nodes.filter(n => /^txt_(shop_title|product_|price_)/.test(n.name) && n.text).slice(-25);
    if (shopLabels.length) lines.push("商店文字：" + shopLabels.map(n => n.name + "=" + clip(oneLine(n.text!), 24)).join("、"));
    lines.push(`图层清单${nodes.length > 40 ? "（前 40 个）" : ""}：${sample.join("、")}`);
  }
  const picked = selection.flatMap((id) => {
    const node = id === project.root.id ? undefined : findNode(project.root, id);
    return node ? [node] : [];
  });
  if (picked.length === 0) {
    lines.push("当前没有选中节点。");
  } else {
    lines.push(`选中 ${picked.length} 个节点${picked.length > 10 ? "（只列出前 10 个）" : ""}：`);
    picked.slice(0, 10).forEach((node, index) => {
      const text = node.text?.trim() ? `，文字「${clip(oneLine(node.text), 200)}」` : "";
      const color = node.textStyle?.color ? `，文字色 ${node.textStyle.color}` : "";
      lines.push(
        `${index + 1}. 「${clip(oneLine(node.name), 60)}」${KIND_TEXT[node.kind]} (${Math.round(node.frame.x)},${Math.round(node.frame.y)}) ${Math.round(node.frame.width)}×${Math.round(node.frame.height)}${node.visible ? "" : "，已隐藏"}${text}${color}`,
      );
    });
  }
  return clip(lines.join("\n"), CONTEXT_MAX);
}

/* ---------- 历史：内存里一份，同时尽力写进 localStorage（读写失败不影响使用） ---------- */

const memory = new Map<string, ChatMessage[]>();

function publicReply(raw: string) {
  const plan = readCanvasPlan(raw);
  return plan.kind === "text" ? raw : "上次没有收到完整的画布结果。";
}

export function loadHistory(key: string): ChatMessage[] {
  const cached = memory.get(key);
  if (cached) return cached;
  let list: ChatMessage[] = [];
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (Array.isArray(raw)) {
      list = raw
        .filter(
          (item): item is ChatMessage =>
            !!item &&
            typeof item === "object" &&
            ((item as ChatMessage).role === "user" || (item as ChatMessage).role === "assistant") &&
            typeof (item as ChatMessage).content === "string",
        )
        .map((item, index) => ({
          id: typeof item.id === "string" ? item.id : `m${index}`,
          role: item.role,
          content: item.role === "assistant" ? publicReply(item.content) : item.content,
          skin: item.role === "assistant" ? readSkinAction(item.skin) : undefined,
          ...(item.role === "assistant" && (item.interrupted || readCanvasPlan(item.content).kind !== "text") ? { interrupted: true } : {}),
          ...(typeof item.actionSummary === "string" && item.actionSummary ? { actionSummary: item.actionSummary } : {}),
          at: typeof item.at === "number" ? item.at : 0,
        }))
        .slice(-MAX_HISTORY);
    }
  } catch {
    list = [];
  }
  memory.set(key, list);
  return list;
}

export function saveHistory(key: string, list: ChatMessage[]): void {
  const trimmed = list.slice(-MAX_HISTORY);
  memory.set(key, trimmed);
  try {
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // 存不了（隐私模式、空间满）就只留在这次打开的页面里
  }
}

const clampText = (text: string, max: number) => (codePoints(text) > max ? Array.from(text).slice(0, max).join("") : text);

/** 发给服务器的 messages：最近 20 条，单条不超限且非空，合计不超过 12000 字（超出从最旧的开始丢），第一条一定是用户消息。 */
export function toServerMessages(list: Array<Pick<ChatMessage, "role" | "content">>): Array<{ role: "user" | "assistant"; content: string }> {
  let recent = list
    .slice(-SEND_MESSAGES)
    .filter((item) => item.content.trim() !== "")
    .map(({ role, content }) => ({ role, content: clampText(content, role === "assistant" ? MAX_ASSISTANT_TURN : MAX_INPUT) }));
  let total = recent.reduce((sum, item) => sum + codePoints(item.content), 0);
  while (recent.length > 1 && total > SEND_CHARS) {
    total -= codePoints(recent[0]!.content);
    recent = recent.slice(1);
  }
  while (recent.length > 1 && recent[0]!.role !== "user") recent = recent.slice(1);
  return recent;
}

/* ---------- 进行中的请求：放在模块里，切到别的标签页再回来也不丢 ---------- */

type Flight = { text: string; controller: AbortController; progress?: string };
type Outcome = { tone: "err" | "info"; message: string; text: string; restored: boolean };
export const flights = new Map<string, Flight>();
export const outcomes = new Map<string, Outcome>();
export const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

onAccountChange(() => {
  for (const flight of flights.values()) flight.controller.abort();
  flights.clear();
  outcomes.clear();
  memory.clear();
  notify();
});

let counter = 0;
export const nextId = () => `${Date.now().toString(36)}-${(counter += 1)}`;

export type EngineMode = "bridge" | "byok" | "cloud" | "none";

export function addSkinReply(key: string, text: string, reply: { content: string; skin?: SkinAction }) {
  outcomes.delete(key);
  const at = Date.now();
  saveHistory(key, [...loadHistory(key),
    { id: nextId(), role: "user", content: text, at },
    { id: nextId(), role: "assistant", ...reply, at },
  ]);
  notify();
}

/** 独立本机项目保留星港预设切换和原画布，包括尚未保存的画布。 */
async function createSkinShop(key: string, text: string, controller: AbortController) {
  const signal = AbortSignal.any([controller.signal, aiPanelSignal()]);
  const [{ createTemplateProject }, { newProjectId, saveProject }, { revokeProjectUrls }] = await Promise.all([
    import("../../workbench/templates"), import("../../workbench/storage"), import("../../project-lifecycle"),
  ]);
  signal.throwIfAborted();
  const project = await createTemplateProject("商城", /冰川|冰雪/.test(text) ? "glacier" : "sunny");
  try {
    signal.throwIfAborted();
    const projectId = newProjectId();
    project.name = "星港商城";
    await saveProject(projectId, project, { source: "blank", warnings: [], beforeCommit: () => signal.throwIfAborted() });
    if (flights.get(key)?.controller !== controller) return;
    addSkinReply(key, text, {
      content: "已用内置「星港商城」模板另建本机项目，原画布保持不变。六件商品各有独立图层，可在「资源」切换晨曦和冰川预设，不扣点。",
      skin: { kind: "shop", projectId },
    });
  } finally {
    revokeProjectUrls(project);
  }
}

export async function startFlight(params: {
  key: string;
  mode: "byok" | "cloud" | "local" | "preset" | "skin-shop";
  byok: ByokConfig;
  userId?: number;
  text: string;
  context?: string;
  ctx: AiContext;
}): Promise<void> {
  const { key, mode, byok, userId, text, context, ctx } = params;
  if (flights.has(key)) return;
  const controller = new AbortController();
  const serverMessages = toServerMessages([...loadHistory(key), { role: "user", content: text }]);
  flights.set(key, { text, controller, progress: mode === "skin-shop" ? "正在从星港模板创建独立商城画布…" : undefined });
  outcomes.delete(key);
  notify();

  try {
    if (mode === "skin-shop") {
      await createSkinShop(key, text, controller);
      return;
    }
    let rawReply = "";
    let actionSummary = "";
    let modelActions: unknown[] | undefined;
    const intent = canvasIntent(text);
    if (intent === "shop") shopLayout(text);
    const localEdit = intent === "edit" ? shopEdit(ctx, text) : undefined;
    let localShop = mode === "local" && intent === "shop";
    let notice = "";
    if (!localEdit && mode === "byok") {
      const res = await callByokChat({ config: byok, messages: serverMessages, context, signal: controller.signal });
      rawReply = res.reply;
    } else if (!localEdit && mode === "cloud") {
      try {
        const result = await send<{ reply: string; actions?: unknown[]; chat: ChatQuota }>("/api/ai/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(userId !== undefined ? { "X-Expected-Account": String(userId) } : {}) },
          body: JSON.stringify({ messages: serverMessages, canvas: true, ...(context ? { context } : {}) }),
          signal: controller.signal,
        });
        rawReply = typeof result.reply === "string" ? result.reply.trim() : "";
        modelActions = Array.isArray(result.actions) ? result.actions : undefined;
        if (userId !== undefined) {
          if (result.chat) applyChatQuota(userId, result.chat);
          else void refreshAiQuota(userId);
        }
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== "canvas_incomplete") throw err;
        if (userId !== undefined) void refreshAiQuota(userId);
        notice = err.message + " ";
        if (intent === "shop") localShop = true;
        else if (!(intent === "create" && /HUD|战斗|工坊|经营|锻造|地图|关卡|章节/.test(text))) throw err;
      }
    }
    controller.signal.throwIfAborted();
    // 新版云端分开返回正文与指令。直连模型和旧服务的代码块也走同一个校验。
    const parsed = readCanvasPlan(rawReply);
    const plan = { actions: modelActions ?? (parsed.kind === "plan" ? parsed.actions : undefined) };
    if (plan.actions && (!validPlan(plan) || !matchesCanvasRequest(text, plan.actions) ||
      (modelActions && parsed.kind !== "text"))) {
      if (intent === "shop") localShop = true;
      else throw new Error("模型建议的操作与请求不匹配，未改动画布。");
    }
    if (mode !== "preset" && intent === "shop" && !plan.actions) localShop = true;
    let displayReply = parsed.text;
    const actions = localEdit ? [localEdit] : localShop ? [shopFrame({}, text)] :
      plan.actions ? sanitizeCanvasActions(plan.actions, text) : [];
    if (actions.length > 0) {
      const activeFlight = flights.get(key);
      if (activeFlight) { activeFlight.progress = "正在准备素材并检查图层…"; notify(); }
      const execution = await applyCanvasAgentActions(ctx, actions, controller.signal);
      if (!execution.executed) throw new Error("没有可执行的画布改动，请检查目标图层或选区。");
      actionSummary = execution.summary;
      if (execution.createdFrameId && execution.project) {
        const frame = findNode(execution.project.root, execution.createdFrameId);
        const icons = frame && shopIcons(frame);
        if (icons?.length) {
          displayReply = notice + (localShop ? "已用本地方案生成商店。" : "") + "已放入 " + icons.length + " 件商品，图标来自项目或内置素材，未消耗生图点数。可直接说「把第一个商品价格改为 88」。";
        }
      }
      if (localEdit) displayReply = "已在当前商店修改为「" + localEdit.text + "」，未使用云端额度。";
      if (!displayReply) displayReply = "画布已更新。";
    } else if (mode === "preset" || notice) {
      const starterRes = await runLocalCanvasAgent(text, ctx, controller.signal);
      if (!starterRes.execution.executed) throw new Error(notice || "未找到匹配的本地方案。");
      actionSummary = starterRes.execution.summary;
      displayReply = notice + "已使用内置方案。" + starterRes.reply;
    } else if (parsed.kind === "invalid" || !displayReply || intent === "create") {
      throw new Error("没有收到完整的画布方案，请精简需求后重试。");
    }
    controller.signal.throwIfAborted();

    const now = Date.now();
    saveHistory(key, [
      ...loadHistory(key),
      { id: nextId(), role: "user", content: text, at: now },
      {
        id: nextId(),
        role: "assistant",
        content: displayReply || "已完成。",
        ...(actionSummary ? { actionSummary } : {}),
        at: now,
      },
    ]);
  } catch (failure: unknown) {
    if (flights.get(key)?.controller !== controller) return;
    if (controller.signal.aborted) {
      outcomes.set(key, {
        tone: "info",
        message: "已取消，这条消息没有记入对话历史。",
        text,
        restored: false,
      });
    } else {
      const message = failure instanceof ApiError || failure instanceof Error ? failure.message : "没能得到回复，请稍后再试。";
      outcomes.set(key, { tone: "err", message, text, restored: false });
    }
    if (mode === "cloud" && userId !== undefined) {
      void refreshAiQuota(userId);
    }
  } finally {
    if (flights.get(key)?.controller === controller) {
      flights.delete(key);
      notify();
    }
  }
}
