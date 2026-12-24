import { type StudioProject, type UiNode } from "../../model";
import { accountHeaders } from "../../account/api";
import { clearStoredTokens, readStoredTokens, writeStoredTokens } from "./bridge-session";
import { applyCanvasAgentActions, sanitizeCanvasActions } from "./canvas-agent";
import type { AiContext } from "./context";

/* ==========================================================================
   前端「免 Key 外部 Agent 画布桥接」客户端：
   - 管理与后端 `/api/agent-bridge/*` 的单飞长轮询与状态同步；
   - 接收外部 Agent（Antigravity / Claude Code / Cursor 等）下发的动作并在
     单个历史记录点（Ctrl+Z 可一步撤销）内实时应用到当前编辑器画布。
   ========================================================================== */

const SYNC_DEBOUNCE_MS = 200;
const RETRY_DELAY_MS = 1500;

export type CanvasBridgeNodeSnapshot = {
  id: string;
  parentId: string | null;
  name: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  text?: string;
  color?: string;
  fontSize?: number;
};

export type CanvasBridgeSnapshot = {
  projectName: string;
  canvasMode: "freeform" | "fixed";
  designSize: { width: number; height: number; backgroundColor: string };
  selection: string[];
  frames: Array<{
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    backgroundColor: string;
    presetLabel?: string;
  }>;
  nodes: CanvasBridgeNodeSnapshot[];
};

export type AgentTurnEvent = {
  message?: string;
  actionSummary?: string;
  agentName: string;
  replyToId?: string;
};

export type BridgeSnapshotState = {
  active: boolean;
  browserToken: string | null;
  agentToken: string | null;
  agentConnected: boolean;
  agentName: string | null;
  starting: boolean;
  error: string | null;
};

type PollCommand = {
  id: string;
  actions?: unknown[];
  message?: string;
  replyToId?: string;
  agentName?: string;
};

type BridgeController = {
  projectKey: string;
  browserToken: string | null;
  agentToken: string | null;
  rev: number;
  agentConnected: boolean;
  agentName: string | null;
  starting: boolean;
  error: string | null;
  liveCtx: AiContext | null;
  onAgentTurn: ((turn: AgentTurnEvent) => void) | null;
  abort: AbortController | null;
  pollGeneration: number;
  syncTimer: number | undefined;
  resumeChecked: boolean;
  listeners: Set<() => void>;
};

const controllers = new Map<string, BridgeController>();
const cachedStates = new Map<string, BridgeSnapshotState>();

function getController(projectKey: string): BridgeController {
  let ctrl = controllers.get(projectKey);
  if (!ctrl) {
    ctrl = {
      projectKey,
      browserToken: null,
      agentToken: null,
      rev: 0,
      agentConnected: false,
      agentName: null,
      starting: false,
      error: null,
      liveCtx: null,
      onAgentTurn: null,
      abort: null,
      pollGeneration: 0,
      syncTimer: undefined,
      resumeChecked: false,
      listeners: new Set(),
    };
    controllers.set(projectKey, ctrl);
  }
  return ctrl;
}

function updateSnapshotCache(ctrl: BridgeController): void {
  cachedStates.set(ctrl.projectKey, {
    active: Boolean(ctrl.browserToken && ctrl.agentToken),
    browserToken: ctrl.browserToken,
    agentToken: ctrl.agentToken,
    agentConnected: ctrl.agentConnected,
    agentName: ctrl.agentName,
    starting: ctrl.starting,
    error: ctrl.error,
  });
}

function notifyController(ctrl: BridgeController): void {
  updateSnapshotCache(ctrl);
  for (const listener of [...ctrl.listeners]) {
    listener();
  }
}

/** 提取适合外部 Agent 阅读与精确定位的轻量画布快照（最多 400 个节点）。 */
export function buildCanvasBridgeSnapshot(project: StudioProject, selection: string[]): CanvasBridgeSnapshot {
  const frames = project.root.children
    .filter((node) => Boolean(project.frameMeta?.[node.id]))
    .map((node) => {
      const meta = project.frameMeta![node.id]!;
      return {
        id: node.id,
        name: node.name,
        x: Math.round(node.frame.x),
        y: Math.round(node.frame.y),
        width: Math.round(node.frame.width),
        height: Math.round(node.frame.height),
        backgroundColor: meta.backgroundColor,
        ...(meta.presetLabel ? { presetLabel: meta.presetLabel } : {}),
      };
    });

  const nodes: CanvasBridgeNodeSnapshot[] = [];
  const queue: Array<{ node: UiNode; parentId: string | null }> = project.root.children.map((child) => ({
    node: child,
    parentId: project.root.id,
  }));

  while (queue.length > 0 && nodes.length < 400) {
    const entry = queue.shift()!;
    const { node, parentId } = entry;
    nodes.push({
      id: node.id,
      parentId: parentId === project.root.id ? null : parentId,
      name: node.name,
      kind: node.kind,
      x: Math.round(node.frame.x),
      y: Math.round(node.frame.y),
      width: Math.round(node.frame.width),
      height: Math.round(node.frame.height),
      visible: node.visible,
      ...(typeof node.text === "string" && node.text ? { text: node.text.slice(0, 240) } : {}),
      ...(node.textStyle?.color ? { color: node.textStyle.color } : {}),
      ...(node.textStyle?.fontSize ? { fontSize: node.textStyle.fontSize } : {}),
    });
    for (const child of node.children) {
      queue.push({ node: child, parentId: node.id });
    }
  }

  return {
    projectName: project.name,
    canvasMode: project.canvasMode ?? "freeform",
    designSize: {
      width: project.canvas.width,
      height: project.canvas.height,
      backgroundColor: project.canvas.backgroundColor,
    },
    selection: selection.filter((id) => id !== project.root.id),
    frames,
    nodes,
  };
}

async function registerSession(
  ctrl: BridgeController,
  options?: { browserToken?: string | null; preferredAgentToken?: string | null },
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const generation = ++ctrl.pollGeneration;
  ctrl.abort?.abort();
  const abort = new AbortController();
  ctrl.abort = abort;
  ctrl.starting = true;
  ctrl.agentConnected = false;
  ctrl.agentName = null;
  ctrl.error = null;
  notifyController(ctrl);
  const ctx = ctrl.liveCtx;
  const body = {
    ...(options?.browserToken ? { browserToken: options.browserToken } : {}),
    ...(options?.preferredAgentToken ? { preferredAgentToken: options.preferredAgentToken } : {}),
    projectName: ctx?.project.name ?? "新项目",
    ...(ctx ? { canvas: buildCanvasBridgeSnapshot(ctx.project, ctx.selection) } : {}),
  };

  let res: Response;
  try {
    res = await fetch("/api/agent-bridge/sessions", {
      method: "POST", signal: abort.signal,
      credentials: "same-origin",
      headers: accountHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
  } catch {
    if (generation !== ctrl.pollGeneration) return false;
    disconnect(ctrl.projectKey, "无法连接到本地桥接服务，请确认后端正在运行。");
    return false;
  }

  const data = (await res.json().catch(() => null)) as {
    browserToken?: string;
    agentToken?: string;
    rev?: number;
    agentConnected?: boolean;
    agentName?: string | null;
    error?: string;
  } | null;

  // 用户已断开、切走画布或发起新连接时，迟到的响应不能重新绑定画布。
  if (generation !== ctrl.pollGeneration) return false;
  if (!res.ok || !data?.browserToken || !data?.agentToken) {
    disconnect(ctrl.projectKey, data?.error || "创建 Agent 桥接会话失败。");
    return false;
  }

  ctrl.browserToken = data.browserToken;
  ctrl.agentToken = data.agentToken;
  ctrl.rev = typeof data.rev === "number" ? data.rev : 1;
  ctrl.agentConnected = Boolean(data.agentConnected);
  ctrl.agentName = data.agentName ?? null;
  ctrl.starting = false;
  ctrl.error = null;
  writeStoredTokens(ctrl.projectKey, data.browserToken, data.agentToken);
  notifyController(ctrl);
  startPollLoop(ctrl);
  return true;
}

async function postSync(
  ctrl: BridgeController,
  payload: {
    results?: Array<Record<string, unknown>>;
    projectName?: string;
    canvas?: CanvasBridgeSnapshot;
  },
): Promise<void> {
  if (!ctrl.browserToken || ctrl.starting || typeof window === "undefined") return;
  try {
    const generation = ctrl.pollGeneration;
    const res = await fetch(`/api/agent-bridge/browser/${ctrl.browserToken}/sync`, {
      method: "POST",
      credentials: "same-origin",
      headers: accountHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload), signal: ctrl.abort?.signal,
    });
    if (generation !== ctrl.pollGeneration) return;
    if (res.status === 401 || res.status === 403) {
      disconnect(ctrl.projectKey, "登录状态已变化，请重新连接。");
      return;
    }
    if (res.status === 404 && ctrl.agentToken) {
      await registerSession(ctrl, { preferredAgentToken: ctrl.agentToken });
    }
  } catch {
    // ignore transient network errors during sync
  }
}

async function processCommands(ctrl: BridgeController, commands: PollCommand[], signal: AbortSignal): Promise<void> {
  const results: Array<Record<string, unknown>> = [];
  let latestProject = ctrl.liveCtx?.project;
  let latestSelection = ctrl.liveCtx?.selection ?? [];

  for (const cmd of commands) {
    if (signal.aborted || !ctrl.liveCtx) return;
    const actions = sanitizeCanvasActions(Array.isArray(cmd.actions) ? cmd.actions : []);
    if (actions.length > 0) {
      try {
        const execution = await applyCanvasAgentActions(ctrl.liveCtx, actions, signal);
        if (signal.aborted) return;
        latestProject = execution.project ?? ctrl.liveCtx.project;
        latestSelection = execution.selection ?? ctrl.liveCtx.selection;
        results.push({
          id: cmd.id,
          executed: execution.executed,
          summary: execution.summary,
          ...(execution.createdFrameId ? { createdFrameId: execution.createdFrameId } : {}),
          affectedCount: execution.affectedCount,
        });
        ctrl.onAgentTurn?.({
          ...(cmd.message ? { message: cmd.message } : {}),
          ...(execution.summary ? { actionSummary: execution.summary } : {}),
          agentName: cmd.agentName ?? ctrl.agentName ?? "External Agent",
          ...(cmd.replyToId ? { replyToId: cmd.replyToId } : {}),
        });
      } catch (err) {
        if (signal.aborted) return;
        const errMsg = err instanceof Error ? err.message : "画布动作执行失败";
        results.push({ id: cmd.id, executed: false, error: errMsg });
      }
    } else if (cmd.actions?.length) {
      results.push({ id: cmd.id, executed: false, error: "画布动作无效，未执行修改。" });
    } else {
      results.push({ id: cmd.id, executed: true, summary: "", affectedCount: 0 });
      if (cmd.message) {
        ctrl.onAgentTurn?.({
          message: cmd.message,
          agentName: cmd.agentName ?? ctrl.agentName ?? "External Agent",
          ...(cmd.replyToId ? { replyToId: cmd.replyToId } : {}),
        });
      }
    }
  }

  if (signal.aborted) return;
  await postSync(ctrl, {
    results,
    ...(latestProject
      ? {
          projectName: latestProject.name,
          canvas: buildCanvasBridgeSnapshot(latestProject, latestSelection),
        }
      : {}),
  });
}

function startPollLoop(ctrl: BridgeController): void {
  if (typeof window === "undefined" || !ctrl.browserToken) return;
  ctrl.abort?.abort();
  const abort = new AbortController();
  ctrl.abort = abort;
  const generation = (ctrl.pollGeneration += 1);

  void (async () => {
    while (ctrl.browserToken && ctrl.pollGeneration === generation && !abort.signal.aborted) {
      try {
        const res = await fetch(
          `/api/agent-bridge/browser/${ctrl.browserToken}/poll?cursor=${ctrl.rev}&waitMs=15000`,
          { credentials: "same-origin", headers: accountHeaders(), signal: abort.signal },
        );
        if (abort.signal.aborted || ctrl.pollGeneration !== generation) return;

        if (res.status === 401 || res.status === 403) {
          const message = (await res.json().catch(() => null))?.error;
          if (ctrl.pollGeneration === generation) disconnect(ctrl.projectKey, message || "登录状态已变化，请重新连接。");
          return;
        }
        if (res.status === 404) {
          if (ctrl.agentToken) await registerSession(ctrl, { preferredAgentToken: ctrl.agentToken });
          return;
        }
        if (!res.ok) {
          await new Promise((r) => window.setTimeout(r, RETRY_DELAY_MS));
          continue;
        }

        const data = (await res.json().catch(() => null)) as {
          rev?: number;
          agentConnected?: boolean;
          agentName?: string | null;
          commands?: PollCommand[];
        } | null;
        if (abort.signal.aborted || ctrl.pollGeneration !== generation) return;
        if (!Array.isArray(data?.commands)) {
          disconnect(ctrl.projectKey, "画布连接响应不完整，请重新连接。");
          return;
        }

        const prevConnected = ctrl.agentConnected;
        const prevName = ctrl.agentName;
        if (typeof data.rev === "number") ctrl.rev = Math.max(ctrl.rev, data.rev);
        ctrl.agentConnected = Boolean(data.agentConnected);
        ctrl.agentName = data.agentName ?? null;
        if (prevConnected !== ctrl.agentConnected || prevName !== ctrl.agentName) {
          notifyController(ctrl);
        }

        if (data.commands.length > 0) {
          await processCommands(ctrl, data.commands, abort.signal);
        }
      } catch {
        if (abort.signal.aborted || ctrl.pollGeneration !== generation) return;
        await new Promise((r) => window.setTimeout(r, RETRY_DELAY_MS));
      }
    }
  })();
}

export function getBridgeState(projectKey: string): BridgeSnapshotState {
  const existing = cachedStates.get(projectKey);
  if (existing) return existing;
  const ctrl = getController(projectKey);
  updateSnapshotCache(ctrl);
  return cachedStates.get(projectKey)!;
}

export function subscribeBridgeState(projectKey: string, listener: () => void): () => void {
  const ctrl = getController(projectKey);
  ctrl.listeners.add(listener);
  return () => {
    ctrl.listeners.delete(listener);
  };
}

export function bindBridgeContext(
  projectKey: string,
  ctx: AiContext,
  onAgentTurn: (turn: AgentTurnEvent) => void,
): () => void {
  const ctrl = getController(projectKey);
  ctrl.liveCtx = ctx;
  ctrl.onAgentTurn = onAgentTurn;

  if (ctrl.browserToken && !ctrl.abort) {
    startPollLoop(ctrl);
  } else if (!ctrl.resumeChecked && typeof window !== "undefined") {
    ctrl.resumeChecked = true;
    const saved = readStoredTokens(projectKey);
    if (saved?.browserToken && saved?.agentToken && !ctrl.browserToken) {
      void registerSession(ctrl, {
        browserToken: saved.browserToken,
        preferredAgentToken: saved.agentToken,
      });
    }
  }

  return () => {
    if (ctrl.onAgentTurn !== onAgentTurn) return;
    ctrl.onAgentTurn = null;
    ctrl.liveCtx = null;
    ctrl.starting = false;
    updateSnapshotCache(ctrl);
    ctrl.resumeChecked = false;
    if (ctrl.syncTimer !== undefined && typeof window !== "undefined") {
      window.clearTimeout(ctrl.syncTimer);
      ctrl.syncTimer = undefined;
    }
    ctrl.pollGeneration += 1;
    ctrl.abort?.abort();
    ctrl.abort = null;
  };
}

export function syncCanvasBridge(projectKey: string): void {
  if (typeof window === "undefined") return;
  const ctrl = controllers.get(projectKey);
  if (!ctrl || !ctrl.browserToken || !ctrl.liveCtx) return;
  if (ctrl.syncTimer !== undefined) window.clearTimeout(ctrl.syncTimer);
  ctrl.syncTimer = window.setTimeout(() => {
    ctrl.syncTimer = undefined;
    const live = ctrl.liveCtx;
    if (!ctrl.browserToken || !live) return;
    void postSync(ctrl, {
      projectName: live.project.name,
      canvas: buildCanvasBridgeSnapshot(live.project, live.selection),
    });
  }, SYNC_DEBOUNCE_MS);
}

export async function startCanvasBridge(projectKey: string): Promise<BridgeSnapshotState> {
  const ctrl = getController(projectKey);
  if (ctrl.browserToken && ctrl.agentToken) {
    if (!ctrl.abort) startPollLoop(ctrl);
    return getBridgeState(projectKey);
  }
  const saved = readStoredTokens(projectKey);
  await registerSession(ctrl, {
    browserToken: saved?.browserToken ?? null,
    preferredAgentToken: saved?.agentToken ?? null,
  });
  return getBridgeState(projectKey);
}

export async function sendBridgeUserMessage(projectKey: string, text: string, context?: string): Promise<void> {
  const ctrl = getController(projectKey);
  if (!ctrl.browserToken) {
    throw new Error("外部 Agent 桥接尚未启动，请先点击「连接我的 Agent」。");
  }
  const canvas = ctrl.liveCtx ? buildCanvasBridgeSnapshot(ctrl.liveCtx.project, ctrl.liveCtx.selection) : undefined;
  const generation = ctrl.pollGeneration;
  const res = await fetch(`/api/agent-bridge/browser/${ctrl.browserToken}/user-message`, {
    method: "POST", signal: ctrl.abort?.signal,
    credentials: "same-origin",
    headers: accountHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      text,
      ...(context ? { context } : {}),
      ...(canvas ? { canvas } : {}),
    }),
  });
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (generation !== ctrl.pollGeneration) return;
  if (!res.ok) {
    const message = data?.error || "发送给外部 Agent 失败，请重试。";
    if (res.status === 401 || res.status === 403 || res.status === 404) disconnect(projectKey, message);
    throw new Error(message);
  }
}

export function stopCanvasBridge(projectKey: string): void {
  disconnect(projectKey);
}

function disconnect(projectKey: string, reason?: string): void {
  const ctrl = getController(projectKey);
  const token = ctrl.browserToken;
  ctrl.pollGeneration += 1;
  ctrl.abort?.abort();
  ctrl.abort = null;
  if (ctrl.syncTimer !== undefined && typeof window !== "undefined") {
    window.clearTimeout(ctrl.syncTimer);
    ctrl.syncTimer = undefined;
  }
  ctrl.browserToken = null;
  ctrl.agentToken = null;
  ctrl.rev = 0;
  ctrl.agentConnected = false;
  ctrl.agentName = null;
  ctrl.starting = false;
  ctrl.error = reason ?? null;
  clearStoredTokens(projectKey);
  notifyController(ctrl);

  if (token && !reason && typeof window !== "undefined") {
    void fetch(`/api/agent-bridge/browser/${token}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: accountHeaders(), keepalive: true,
    }).catch(() => undefined);
  }
}

export function clearBridgeCacheForTest(projectKey?: string): void {
  if (projectKey) {
    controllers.delete(projectKey);
    cachedStates.delete(projectKey);
    return;
  }
  controllers.clear();
  cachedStates.clear();
}
