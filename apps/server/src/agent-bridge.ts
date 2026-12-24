import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, RateLimiter, readJson, responseAbortSignal, sendJson } from "./http.ts";
import {prepareEdits, type RepairSession} from "./scene-repair.ts";
import { readPlayFrame, type WebGameFrame } from "./game-play-frame.ts";
import { sceneTools, sceneInstructions, sceneProtocol, sceneSnapshot, sceneDetail, sceneFrame } from "./scene-agent.ts";
import { diagnosticTools, diagnosticInstructions, kitTools, kitInstructions, kitProtocol, getKitGuide } from "./scene-agent.ts";
import {
  compactScene,
  parsePlaytest,
  readUsage,
  type GameUsage,
  type PlaytestRequest,
} from "./game-diagnostics.ts";
import { getGameGuidance, gameLibrary, gameTopics } from "./game-guidance.ts";
import type { Handler, Route } from "./types.ts";

/* ==========================================================================
   无密钥外部 Agent 实时画布桥接 + Streamable HTTP MCP 网关：
   - 浏览器编辑器在点击「连接我的 Agent（免 Key）」后向本模块注册临时会话；
   - 用户的外部 Agent（Antigravity / Claude Code / Cursor / Codex 等）
     通过标准 MCP (`/api/mcp/canvas/:agentToken`) 或简洁 REST 端点直连该会话，
     无需任何第三方 API Key 即可读取画布树、推送 UI 生成/编辑动作并双向对话。
   ========================================================================== */

const MAX_SESSIONS = 200;
const MAX_SESSIONS_PER_IP = 5;
const AGENT_RATE_LIMIT = 240;
const AGENT_RATE_WINDOW_MS = 60 * 1000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const AGENT_ACTIVE_WINDOW_MS = 10 * 60 * 1000;
const BROWSER_ONLINE_WINDOW_MS = 35_000;
const COMMAND_ACK_TIMEOUT_MS = 15_000;
const MESSAGE_ACK_TIMEOUT_MS = 3_000;
const MAX_PENDING_COMMANDS = 50;
const MAX_USER_INBOX = 50;
const MAX_ACTIONS_PER_CALL = 50;
const AGENT_TOKEN_RE = /^acb_[a-f0-9]{24}$/;
const BROWSER_TOKEN_RE = /^[a-f0-9]{32}$/;

const DEFAULT_MCP_PROTOCOL_VERSION = "2025-03-26";
const SUPPORTED_MCP_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export type BridgeCommand = {
  id: string;
  actions: unknown[];
  baseRevision?: number;
  inspect?: "view" | "status" | "playtest";
  playtest?: PlaytestRequest;
  device?: "phone_landscape" | "phone_portrait";
  targets?:string[];
  validateOnly?:boolean;
  capture?:boolean;
  message?: string;
  replyToId?: string;
  agentName: string;
  at: number;
};

export type CommandAck = {
  image?: string;
  executed: boolean;
  summary: string;
  createdFrameId?: string;
  affectedCount?: number;
  error?: string;
};

export type UserInboxMessage = {
  id: string;
  text: string;
  context?: string;
  at: number;
};

type InflightWaiter = {
  acceptsImage?: boolean;
  resolve: (ack: CommandAck) => void;
  timer: ReturnType<typeof setTimeout>;
};

type BridgeSession = RepairSession & {
  ownerSession?: string;
  readonly scene3d: boolean;
  readonly liveInspection: boolean;
  readonly gameToolsVersion: number;
  gameUsage?: GameUsage;
  playFrame?: WebGameFrame;
  browserToken: string;
  agentToken: string;
  createdIp: string;
  projectName: string;
  canvas: Record<string, unknown> | null;
  rev: number;
  createdAt: number;
  updatedAt: number;
  browserLastSeenAt: number;
  agentLastSeenAt: number | null;
  agentDisconnected: boolean;
  agentName: string | null;
  pendingCommands: BridgeCommand[];
  inflightCommands: Map<string, InflightWaiter>;
  userInbox: UserInboxMessage[];
  browserWaiters: Set<() => void>;
  agentInboxWaiters: Set<() => void>;
};

const MCP_TOOLS = [
  {
    name: "get_canvas_state",
    description:
      "Read the user's currently open AssetClean Studio canvas snapshot (project name, frames, layer tree, coordinates, text, and selection) plus any unread user chat messages.",
    inputSchema: {
      type: "object",
      properties: {
        agentName: {
          type: "string",
          description: "Optional display name for this Agent (e.g. Claude Code, Cursor, Antigravity).",
        },
      },
    },
  },
  {
    name: "apply_canvas_actions",
    description:
      "Create Frames or modify UI nodes directly on the live browser canvas (wrapped in one Ctrl+Z undo step) and optionally post an assistant message into the webpage chat panel.",
    inputSchema: {
      type: "object",
      properties: {
        agentName: {
          type: "string",
          description: "Optional Agent display name.",
        },
        message: {
          type: "string",
          description: "Optional summary reply shown in the browser AI chat panel.",
        },
        replyToId: {
          type: "string",
          description: "Optional id of the user message from wait_user_message being answered.",
        },
        actions: {
          type: "array",
          description:
            "Array of canvas actions: create_frame, add_nodes, update_selected (supports targetIds/targetNames), align_selected, update_frame, rename_layers. Note: all x,y in nodes/children are pixel offsets relative to the target Frame's top-left (0,0).",
          items: { type: "object" },
        },
      },
      required: ["actions"],
    },
  },
  {
    name: "send_chat_message",
    description: "Send a text response to the user inside the AssetClean Studio AI chat panel without altering canvas nodes.",
    inputSchema: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Assistant reply shown to the user in the browser chat panel.",
        },
        replyToId: {
          type: "string",
          description: "Optional user message id being answered.",
        },
        agentName: {
          type: "string",
          description: "Optional Agent display name.",
        },
      },
      required: ["message"],
    },
  },
  {
    name: "wait_user_message",
    description:
      "Wait for the next prompt sent by the user from the AssetClean Studio AI chat input box. Immediately returns any queued message or long-polls up to waitMs.",
    inputSchema: {
      type: "object",
      properties: {
        waitMs: {
          type: "number",
          description: "Milliseconds to long-poll for a user message (0..55000, default 25000).",
        },
        agentName: {
          type: "string",
          description: "Optional Agent display name.",
        },
      },
    },
  },
  {
    name: "list_ui_presets",
    description: "List built-in AssetClean Studio resolution presets and UIIR semantic naming conventions (btn_, sp_, panel_, txt_, icon_, bg_).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
] as const;

const UI_PRESETS_REFERENCE = {
  resolutions: [
    { name: "横屏 720p (默认)", width: 1280, height: 720 },
    { name: "横屏 1080p", width: 1920, height: 1080 },
    { name: "竖屏小游戏 / 750p", width: 750, height: 1334 },
    { name: "竖屏 1080p", width: 1080, height: 1920 },
  ],
  namingConventions: {
    "btn_*": "Button node (kind: 'button', generates sprite + interactive label)",
    "sp_*": "Nine-slice resizable panel (kind: 'image' or 'container' with fill)",
    "panel_*": "Logical UI container (kind: 'container')",
    "txt_*": "Text label (kind: 'text', supports fontSize, color, bold, align)",
    "icon_* / bg_*": "Raster or decorative sprite (kind: 'image')",
  },
  actions: {
    create_frame: "{ type: 'create_frame', name, width, height, backgroundColor, nodes: [...] }",
    add_nodes: "{ type: 'add_nodes', parentName?, parentId?, nodes: [...] }",
    update_selected:
      "{ type: 'update_selected', targetNames?, targetIds?, text?, fontSize?, color?, fill?, strokeColor?, bold?, visible?, x?, y?, dx?, dy?, width?, height?, delete? }",
    align_selected: "{ type: 'align_selected', mode: 'left'|'center'|'right'|'top'|'middle'|'bottom' }",
    update_frame: "{ type: 'update_frame', name?, width?, height?, backgroundColor?, transparent? }",
    rename_layers: "{ type: 'rename_layers' }",
  },
};

function parseQuery(req: IncomingMessage): URLSearchParams {
  try {
    return new URL(req.url ?? "/", "http://localhost").searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function resolveIncomingAgentName(req: IncomingMessage, explicitName?: unknown): { name: string; explicit: boolean } {
  if (typeof explicitName === "string" && explicitName.trim()) {
    return { name: explicitName.trim().slice(0, 60), explicit: true };
  }
  const header = req.headers["x-agent-name"];
  const headerVal = Array.isArray(header) ? header[0] : header;
  if (typeof headerVal === "string" && headerVal.trim()) {
    return { name: headerVal.trim().slice(0, 60), explicit: true };
  }
  const ua = String(req.headers["user-agent"] ?? "");
  if (/antigravity|gemini/i.test(ua)) return { name: "Antigravity", explicit: true };
  if (/claude/i.test(ua)) return { name: "Claude Code", explicit: true };
  if (/cursor/i.test(ua)) return { name: "Cursor", explicit: true };
  if (/codex|openai/i.test(ua)) return { name: "Codex", explicit: true };
  if (/windsurf/i.test(ua)) return { name: "Windsurf", explicit: true };
  if (/trae/i.test(ua)) return { name: "Trae", explicit: true };
  return { name: "External Agent", explicit: false };
}

function negotiateMcpVersion(raw: unknown): string {
  if (typeof raw === "string" && (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(raw)) {
    return raw;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

function buildProtocolDoc({ agentToken, scene3d, gameToolsVersion }: BridgeSession) {
  return {
    version: 1,
    rest: {
      state: `/api/agent-bridge/agent/${agentToken}/state`,
      execute: `/api/agent-bridge/agent/${agentToken}/execute`,
      inbox: `/api/agent-bridge/agent/${agentToken}/inbox?waitMs=25000`,
      disconnect: `/api/agent-bridge/agent/${agentToken}/disconnect`,
    },
    mcpEndpoint: `/api/mcp/canvas/${agentToken}`,
    actionTypes: ["create_frame", "add_nodes", "update_selected", "align_selected", "update_frame", "rename_layers"],
    coordinateNote:
      "All x, y in nodes (including nested children) are pixel coordinates relative to the target Frame top-left (0, 0). Use update_selected with targetNames/targetIds to target nodes without needing prior browser selection.",
    ...(scene3d ? (gameToolsVersion >= 4 ? kitProtocol : sceneProtocol) : {}),
  };
}

export function createAgentBridge(deps: { now: () => number; limiter: RateLimiter; sessionId?: (req: IncomingMessage) => string; permitted?: (id: string) => boolean }): { routes: Route[]; close(): void } {
  const byBrowserToken = new Map<string, BridgeSession>();
  const byAgentToken = new Map<string, BridgeSession>();
  let closed = false;

  const isAgentConnected = (session: BridgeSession): boolean =>
    !session.agentDisconnected &&
    session.agentLastSeenAt !== null &&
    deps.now() - session.agentLastSeenAt < AGENT_ACTIVE_WINDOW_MS;

  const isBrowserOnline = (session: BridgeSession): boolean =>
    deps.now() - session.browserLastSeenAt < BROWSER_ONLINE_WINDOW_MS;

  const wakeAll = (waiters: Set<() => void>): void => {
    for (const wake of [...waiters]) wake();
  };

  const destroySession = (session: BridgeSession): void => {
    byBrowserToken.delete(session.browserToken);
    byAgentToken.delete(session.agentToken);
    for (const waiter of session.inflightCommands.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ executed: false, summary: "会话已断开", affectedCount: 0, error: "会话已断开" });
    }
    session.inflightCommands.clear();
    session.pendingCommands.length = 0;
    wakeAll(session.browserWaiters);
    wakeAll(session.agentInboxWaiters);
  };

  const pruneSessions = (): void => {
    const t = deps.now();
    for (const session of [...byBrowserToken.values()]) {
      const lastActive = Math.max(session.browserLastSeenAt, session.agentLastSeenAt ?? 0, session.createdAt);
      if (t - lastActive > SESSION_TTL_MS) destroySession(session);
    }
    if (byBrowserToken.size >= MAX_SESSIONS) {
      const oldest = [...byBrowserToken.values()].sort((a, b) => a.updatedAt - b.updatedAt);
      const dropCount = byBrowserToken.size - MAX_SESSIONS + 1;
      for (let i = 0; i < dropCount && i < oldest.length; i += 1) {
        destroySession(oldest[i]!);
      }
    }
  };

  const requireBrowserSession = (browserToken: string, req: IncomingMessage): BridgeSession => {
    pruneSessions();
    const session = byBrowserToken.get(browserToken);
    if (!session || session.ownerSession !== deps.sessionId?.(req)) throw new HttpError(404, "桥接会话不存在或已过期，请重新开启连接");
    return session;
  };

  const requireAgentSession = (agentToken: string): BridgeSession => {
    pruneSessions();
    const session = byAgentToken.get(agentToken);
    if (!session || (deps.permitted && !deps.permitted(session.ownerSession!))) {
      throw new HttpError(404, "Agent 配对码无效或浏览器画布已关闭，请在网页端重新点击「连接我的 Agent」");
    }
    return session;
  };

  const touchAgent = (session: BridgeSession, req: IncomingMessage, explicitName?: unknown): void => {
    const t = deps.now();
    const wasConnected = isAgentConnected(session);
    const prevName = session.agentName;
    const resolved = resolveIncomingAgentName(req, explicitName);
    if (resolved.explicit || !session.agentName) {
      session.agentName = resolved.name;
    }
    session.agentLastSeenAt = t;
    session.agentDisconnected = false;
    session.updatedAt = t;
    if (!wasConnected || session.agentName !== prevName) {
      session.rev += 1;
      wakeAll(session.browserWaiters);
    }
  };

  const waitOnSet = async (waiters: Set<() => void>, waitMs: number, res: ServerResponse): Promise<void> => {
    if (closed || waitMs <= 0) return;
    const abort = responseAbortSignal(res);
    if (abort.signal.aborted) {
      abort.cleanup();
      return;
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters.delete(finish);
        abort.signal.removeEventListener("abort", finish);
        abort.cleanup();
        resolve();
      };
      const timer = setTimeout(finish, waitMs);
      waiters.add(finish);
      abort.signal.addEventListener("abort", finish, { once: true });
    });
  };

  const executeOnSession = async (
    session: BridgeSession,
    res: ServerResponse,
    params: {
      message?: unknown;
      replyToId?: unknown;
      actions?: unknown[];
      baseRevision?: unknown;
      inspect?: BridgeCommand["inspect"];
      playtest?: PlaytestRequest;
      device?: BridgeCommand["device"];
      targets?: string[];
      validateOnly?: boolean;
      capture?: boolean;
      repairId?: unknown;
    },
  ): Promise<
    | { ok: true; execution: CommandAck; canvas: Record<string, unknown> | null }
    | { ok: true; delivered: boolean; queued: boolean; canvas: Record<string, unknown> | null }
  > => {
    const rawMessage = typeof params.message === "string" ? params.message.trim().slice(0, 16_000) : "";
    const replyToId = typeof params.replyToId === "string" && params.replyToId.trim() ? params.replyToId.trim().slice(0, 64) : undefined;
    let actions = Array.isArray(params.actions) ? params.actions : [];
    if (actions.length > MAX_ACTIONS_PER_CALL) {
      throw new HttpError(400, `单次最多下发 ${MAX_ACTIONS_PER_CALL} 条画布动作`);
    }
    if (!rawMessage && actions.length === 0 && !params.inspect) {
      throw new HttpError(400, "至少需要提供 message 文本或 actions 画布动作之一");
    }
    let baseRevision: number | undefined;
    if (params.inspect === "playtest") {
      if (!session.scene3d || session.gameToolsVersion < 3 || !params.playtest || !isBrowserOnline(session))
        throw new HttpError(409, "请连接支持自动试玩的游戏画布");
      if (session.canvas?.paused || session.canvas?.playing)
        throw new HttpError(409, "请等待用户恢复操作并停止当前试玩");
      if (params.baseRevision !== session.canvas?.revision)
        throw new HttpError(409, "场景已更新，请重新读取 get_scene_state");
      baseRevision = params.baseRevision as number;
    }
    if (session.scene3d && actions.length) {
      if (session.canvas?.paused) throw new HttpError(409, "用户已暂停 Agent 操作，请等待用户恢复");
      if ((actions[0] as { type: string } | null)?.type === "input" && !session.canvas?.playing) throw new HttpError(409, "请先启动试玩");
      if (params.baseRevision === undefined) throw new HttpError(400, "缺少 baseRevision，请先读取 get_scene_state 的 canvas.revision");
      if (params.baseRevision !== session.canvas?.revision) {
        throw new HttpError(409, "场景已更新，请重新读取 get_scene_state");
      }
      baseRevision = session.canvas?.revision as number;
      if((params.validateOnly || params.capture || params.repairId!==undefined) && session.gameToolsVersion<2)throw new HttpError(409,"当前画布版本不支持预检、局部重提或同次取景，操作未执行，请先更新网页并重新配对");
      actions=prepareEdits(session,actions,baseRevision,params.repairId,params.validateOnly===true,deps.now());
      if (params.capture && (!session.canvas?.viewAvailable || !["play","input"].includes((actions[0] as {type:string}).type)))
        throw new HttpError(400,"取景只可用于获准共享画面的单次 play 或 input，本次未执行");
    }
    if (session.pendingCommands.length >= MAX_PENDING_COMMANDS) {
      throw new HttpError(429, "待执行的画布指令队列已满，请等待浏览器处理后再试");
    }

    const cmdId = `cmd_${randomBytes(6).toString("hex")}`;
    const cmd: BridgeCommand = {
      id: cmdId,
      actions,
      ...(params.inspect ? { inspect: params.inspect } : {}),
      ...(params.playtest ? { playtest: params.playtest } : {}),
      ...(params.device ? { device: params.device } : {}),
      ...(params.targets ? {targets:params.targets}:{}),
      ...(params.validateOnly ? {validateOnly:true}:{}),
      ...(params.capture ? {capture:true}:{}),
      ...(baseRevision !== undefined ? { baseRevision } : {}),
      ...(rawMessage ? { message: rawMessage } : {}),
      ...(replyToId ? { replyToId } : {}),
      agentName: session.agentName ?? "External Agent",
      at: deps.now(),
    };

    requireAgentSession(session.agentToken);
    const waitAckPromise =
      actions.length > 0 || params.inspect
        ? new Promise<CommandAck>((resolve, reject) => {
            const timer = setTimeout(() => {
              session.inflightCommands.delete(cmdId);
              if (session.scene3d) session.pendingCommands = session.pendingCommands.filter(c => c.id !== cmdId);
              reject(new HttpError(504, "浏览器画布暂未响应，请确认编辑器页面仍处于打开状态"));
            }, COMMAND_ACK_TIMEOUT_MS);
            session.inflightCommands.set(cmdId, { resolve, timer, acceptsImage: params.inspect === "view" || params.capture === true });
          })
        : isBrowserOnline(session)
          ? new Promise<boolean>((resolve) => {
              const timer = setTimeout(() => {
                session.inflightCommands.delete(cmdId);
                resolve(false);
              }, MESSAGE_ACK_TIMEOUT_MS);
              session.inflightCommands.set(cmdId, {
                resolve: () => resolve(true),
                timer,
              });
            })
          : null;

    const abort = waitAckPromise ? responseAbortSignal(res) : null;
    if (abort) {
      abort.signal.addEventListener(
        "abort",
        () => {
          const entry = session.inflightCommands.get(cmdId);
          if (entry) {
            clearTimeout(entry.timer);
            session.inflightCommands.delete(cmdId);
            if (session.scene3d) session.pendingCommands = session.pendingCommands.filter(c => c.id !== cmdId);
            entry.resolve({ executed: false, summary: "请求已取消", affectedCount: 0 });
          }
        },
        { once: true },
      );
    }

    session.pendingCommands.push(cmd);
    session.rev += 1;
    session.updatedAt = deps.now();
    wakeAll(session.browserWaiters);

    try {
      if (actions.length > 0 || params.inspect) {
        const ack = await (waitAckPromise as Promise<CommandAck>);
        requireAgentSession(session.agentToken);
        if (ack.error) throw new HttpError(400, ack.error);
        if(params.validateOnly && ack.executed) throw new HttpError(409,"浏览器未确认预检模式，请先核对当前场景版本");
        return { ok: true, execution: ack, canvas: session.canvas };
      }
      const delivered = waitAckPromise ? await (waitAckPromise as Promise<boolean>) : false;
      requireAgentSession(session.agentToken);
      return { ok: true, delivered, queued: !delivered, canvas: session.canvas };
    } finally {
      abort?.cleanup();
    }
  };

  const pullInboxMessage = async (
    session: BridgeSession,
    res: ServerResponse,
    waitMs: number,
  ): Promise<{ ok: true; message: UserInboxMessage | null; canvas: Record<string, unknown> | null }> => {
    if (session.userInbox.length === 0 && waitMs > 0) {
      await waitOnSet(session.agentInboxWaiters, waitMs, res);
      requireAgentSession(session.agentToken);
    }
    const message = session.userInbox.shift() ?? null;
    return { ok: true, message, canvas: session.canvas };
  };

  /* ---------- 浏览器端接口（受 app.ts checkOrigin 同源保护） ---------- */

  const createSession: Handler = async (ctx) => {
    if (!deps.limiter.take(`bridge-session:${ctx.ip}`, 60, 60 * 60 * 1000)) {
      throw new HttpError(429, "创建桥接会话过于频繁，请稍后再试");
    }
    const body = await readJson(ctx.req, 512 * 1024);
    pruneSessions();

    const t = deps.now();
    const projectName = typeof body.projectName === "string" && body.projectName.trim() ? body.projectName.trim().slice(0, 80) : "未命名项目";
    const scene3d = body.source === "3d";
    const canvas = scene3d ? sceneSnapshot(body.canvas)
      : body.canvas && typeof body.canvas === "object" && !Array.isArray(body.canvas) ? (body.canvas as Record<string, unknown>) : null;

    const existingBrowserToken = typeof body.browserToken === "string" ? body.browserToken : "";
    const existing = BROWSER_TOKEN_RE.test(existingBrowserToken) ? byBrowserToken.get(existingBrowserToken) : undefined;
    if (existing && existing.ownerSession === deps.sessionId?.(ctx.req)) {
      if (existing.scene3d !== scene3d) throw new HttpError(409, "会话与编辑器类型不匹配");
      existing.projectName = projectName;
      if (canvas) existing.canvas = canvas;
      existing.browserLastSeenAt = t;
      existing.updatedAt = t;
      sendJson(ctx.res, 200, {
        browserToken: existing.browserToken,
        ...(scene3d ? { source: "3d" } : {}),
        agentToken: existing.agentToken,
        rev: existing.rev,
        agentConnected: isAgentConnected(existing),
        agentName: existing.agentName,
      });
      return;
    }

    const browserToken = randomBytes(16).toString("hex");
    const preferredAgentToken = typeof body.preferredAgentToken === "string" ? body.preferredAgentToken : "";
    const canReuseAgent = !deps.sessionId && !scene3d && AGENT_TOKEN_RE.test(preferredAgentToken) && !byAgentToken.has(preferredAgentToken);
    const agentToken = canReuseAgent ? preferredAgentToken : `acb_${randomBytes(12).toString("hex")}`;

    // 单 IP 活跃会话上限保护：只淘汰同 IP 最早的会话，防止单个来源挤占全局 200 槽位
    const sameIp = [...byBrowserToken.values()].filter((s) => s.createdIp === ctx.ip).sort((a, b) => a.updatedAt - b.updatedAt);
    while (sameIp.length >= MAX_SESSIONS_PER_IP) {
      const oldest = sameIp.shift()!;
      destroySession(oldest);
    }

    const session: BridgeSession = {
      ownerSession: deps.sessionId?.(ctx.req),
      scene3d,
      liveInspection: scene3d && body.liveInspection === true,
      gameToolsVersion: scene3d && (body.gameToolsVersion === 4 || body.gameToolsVersion === 3 || body.gameToolsVersion === 2)
        ? body.gameToolsVersion : 1,
      browserToken,
      agentToken,
      createdIp: ctx.ip,
      projectName,
      canvas,
      rev: 1,
      createdAt: t,
      updatedAt: t,
      browserLastSeenAt: t,
      agentLastSeenAt: null,
      agentDisconnected: false,
      agentName: null,
      pendingCommands: [],
      inflightCommands: new Map(),
      userInbox: [],
      browserWaiters: new Set(),
      agentInboxWaiters: new Set(),
    };
    byBrowserToken.set(browserToken, session);
    byAgentToken.set(agentToken, session);

    sendJson(ctx.res, 200, {
      browserToken,
      agentToken,
      ...(scene3d ? { source: "3d" } : {}),
      rev: session.rev,
      agentConnected: false,
      agentName: null,
    });
  };

  const pollBrowser: Handler = async (ctx, [browserToken]) => {
    const session = requireBrowserSession(browserToken!,ctx.req);
    const query = parseQuery(ctx.req);
    const cursor = clampInt(query.get("cursor"), 0, Number.MAX_SAFE_INTEGER, 0);
    const waitMs = clampInt(query.get("waitMs"), 0, 15_000, 15_000);

    session.browserLastSeenAt = deps.now();
    session.updatedAt = deps.now();

    if (session.pendingCommands.length === 0 && session.rev <= cursor && waitMs > 0) {
      await waitOnSet(session.browserWaiters, waitMs, ctx.res);
      if (deps.permitted && !deps.permitted(session.ownerSession!)) throw new HttpError(403,"会话已失效");
    }

    if (closed || ctx.res.destroyed) return;
    session.browserLastSeenAt = deps.now();
    const commands = session.pendingCommands.splice(0);
    const playFrame = session.playFrame;
    delete session.playFrame;
    const usage = session.gameUsage;
    delete session.gameUsage;
    sendJson(ctx.res, 200, {
      rev: session.rev,
      agentConnected: isAgentConnected(session),
      agentName: session.agentName,
      commands,
      ...(usage ? { usage } : {}),
      ...(playFrame ? { playFrame } : {}),
    });
  };

  const updateSnapshot = (session: BridgeSession, body: Record<string, unknown>): void => {
    if (body.canvas && typeof body.canvas === "object" && !Array.isArray(body.canvas)) {
      session.canvas = session.scene3d ? sceneSnapshot(body.canvas) : body.canvas as Record<string, unknown>;
    }
  };

  const syncBrowser: Handler = async (ctx, [browserToken]) => {
    const session = requireBrowserSession(browserToken!,ctx.req);
    const body = await readJson(ctx.req, 512 * 1024);
    const t = deps.now();
    session.browserLastSeenAt = t;
    session.updatedAt = t;
    if (typeof body.projectName === "string" && body.projectName.trim()) {
      session.projectName = body.projectName.trim().slice(0, 80);
    }
    updateSnapshot(session, body);
    if (Array.isArray(body.results)) {
      for (const item of body.results) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id : "";
        const waiter = id ? session.inflightCommands.get(id) : undefined;
        if (!waiter) continue;
        clearTimeout(waiter.timer);
        session.inflightCommands.delete(id);
        waiter.resolve({
          ...(waiter.acceptsImage && session.canvas?.viewAvailable ? { image: sceneFrame(rec.frame) } : {}),
          executed: rec.executed !== false,
          summary: typeof rec.summary === "string" ? rec.summary : "",
          ...(typeof rec.createdFrameId === "string" ? { createdFrameId: rec.createdFrameId } : {}),
          ...(typeof rec.affectedCount === "number" ? { affectedCount: rec.affectedCount } : {}),
          ...(typeof rec.error === "string" ? { error: rec.error } : {}),
        });
      }
    }
    sendJson(ctx.res, 200, { ok: true, rev: session.rev });
  };

  const pushUserMessage: Handler = async (ctx, [browserToken]) => {
    const session = requireBrowserSession(browserToken!,ctx.req);
    const body = await readJson(ctx.req, 256 * 1024);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) throw new HttpError(400, "发送的消息不能为空");
    if (text.length > 4000) throw new HttpError(400, "消息不能超过 4000 字");

    const t = deps.now();
    session.browserLastSeenAt = t;
    session.updatedAt = t;
    updateSnapshot(session, body);
    if (session.userInbox.length >= MAX_USER_INBOX) {
      session.userInbox.shift();
    }
    const id = `um_${randomBytes(6).toString("hex")}`;
    const context = typeof body.context === "string" && body.context.trim() ? body.context.trim().slice(0, 4000) : undefined;
    session.userInbox.push({
      id,
      text,
      ...(context ? { context } : {}),
      at: t,
    });
    wakeAll(session.agentInboxWaiters);

    sendJson(ctx.res, 200, {
      ok: true,
      id,
      agentConnected: isAgentConnected(session),
      agentName: session.agentName,
    });
  };

  const closeBrowserSession: Handler = (ctx, [browserToken]) => {
    const session = byBrowserToken.get(browserToken!);
    if (session && session.ownerSession === deps.sessionId?.(ctx.req)) destroySession(session);
    sendJson(ctx.res, 200, { ok: true });
  };

  /* ---------- 外部 Agent REST 接口（external: true） ---------- */

  const enforceAgentRate = (ip: string): void => {
    if (!deps.limiter.take(`bridge-agent:${ip}`, AGENT_RATE_LIMIT, AGENT_RATE_WINDOW_MS)) {
      throw new HttpError(429, "外部 Agent 请求过于频繁，请稍后再试");
    }
  };

  const agentGetState: Handler = (ctx, [agentToken]) => {
    enforceAgentRate(ctx.ip);
    const session = requireAgentSession(agentToken!);
    const query = parseQuery(ctx.req);
    touchAgent(session, ctx.req, query.get("agentName"));
    sendJson(ctx.res, 200, {
      ok: true,
      projectName: session.projectName,
      browserOnline: isBrowserOnline(session),
      agentName: session.agentName,
      canvas: session.canvas,
      pendingUserMessages: session.userInbox,
      ...(session.scene3d ? { gameToolsVersion: session.gameToolsVersion } : {}),
      protocol: buildProtocolDoc(session),
    });
  };

  const agentExecute: Handler = async (ctx, [agentToken]) => {
    enforceAgentRate(ctx.ip);
    const session = requireAgentSession(agentToken!);
    const body = await readJson(ctx.req, 512 * 1024);
    requireAgentSession(session.agentToken);
    if (body.gameUsage !== undefined) {
      const usage = readUsage(body.gameUsage);
      if (
        !usage ||
        session.gameToolsVersion < 3 ||
        !session.scene3d ||
        Object.keys(body).some((k) => !["agentName", "gameUsage"].includes(k))
      )
        throw new HttpError(400, "仅新版游戏连接可提交独立的数字用量统计");
      touchAgent(session, ctx.req, body.agentName);
      session.gameUsage = usage;
      session.rev++;
      wakeAll(session.browserWaiters);
      sendJson(ctx.res, 200, { ok: true });
      return;
    }
    if (body.playFrame !== undefined) {
      if (!session.scene3d || session.gameToolsVersion < 2 || body.actions || body.message || body.summary)
        throw new HttpError(400, "本次连接不能接收单独的试玩帧");
      if (session.canvas?.paused) throw new HttpError(409, "已暂停接收试玩画面");
      const frame = readPlayFrame(body.playFrame);
      if (!frame) throw new HttpError(400, "请发送有效的单帧 JPEG 与试玩状态");
      touchAgent(session,ctx.req,body.agentName);
      session.playFrame = frame;
      session.rev++;
      wakeAll(session.browserWaiters);
      sendJson(ctx.res, 200, { ok:true });
      return;
    }
    touchAgent(session, ctx.req, body.agentName);
    const result = await executeOnSession(session, ctx.res, {
      message: body.message ?? (session.scene3d ? body.summary : undefined),
      replyToId: body.replyToId,
      actions: Array.isArray(body.actions) ? body.actions : undefined,
      baseRevision: body.baseRevision,
    });
    sendJson(ctx.res, 200, result);
  };

  const agentInbox: Handler = async (ctx, [agentToken]) => {
    enforceAgentRate(ctx.ip);
    const session = requireAgentSession(agentToken!);
    const query = parseQuery(ctx.req);
    touchAgent(session, ctx.req, query.get("agentName"));
    const waitMs = clampInt(query.get("waitMs"), 0, 55_000, 25_000);
    const result = await pullInboxMessage(session, ctx.res, waitMs);
    if (closed || ctx.res.destroyed) return;
    sendJson(ctx.res, 200, result);
  };

  const agentDisconnect: Handler = (ctx, [agentToken]) => {
    enforceAgentRate(ctx.ip);
    const session = requireAgentSession(agentToken!);
    delete session.playFrame;
    delete session.gameUsage;
    session.agentDisconnected = true;
    session.rev += 1;
    session.updatedAt = deps.now();
    wakeAll(session.browserWaiters);
    sendJson(ctx.res, 200, { ok: true });
  };

  /* ---------- 标准 Streamable HTTP MCP 网关（/api/mcp/canvas/:agentToken） ---------- */

  const mcpPost: Handler = async (ctx, [agentToken]) => {
    enforceAgentRate(ctx.ip);
    const session = requireAgentSession(agentToken!);
    const protocolVersion = negotiateMcpVersion(ctx.req.headers["mcp-protocol-version"]);
    ctx.res.setHeader("MCP-Protocol-Version", protocolVersion);

    const payload = await readJson(ctx.req, 512 * 1024);
    requireAgentSession(session.agentToken);
    const method = typeof payload.method === "string" ? payload.method : "";
    const params = payload.params && typeof payload.params === "object" && !Array.isArray(payload.params) ? (payload.params as Record<string, unknown>) : {};
    const hasId = payload.id !== undefined && payload.id !== null;
    const rpcId = payload.id as string | number | undefined;

    if (!hasId) {
      touchAgent(session, ctx.req);
      ctx.res.writeHead(202, {
        "Cache-Control": "no-store",
        "MCP-Protocol-Version": protocolVersion,
      });
      ctx.res.end();
      return;
    }

    if (method === "initialize") {
      const clientInfo = params.clientInfo && typeof params.clientInfo === "object" ? (params.clientInfo as Record<string, unknown>) : null;
      touchAgent(session, ctx.req, clientInfo?.name);
      const negotiated = negotiateMcpVersion(params.protocolVersion ?? ctx.req.headers["mcp-protocol-version"]);
      ctx.res.setHeader("MCP-Protocol-Version", negotiated);
      sendJson(ctx.res, 200, {
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          protocolVersion: negotiated,
          capabilities: session.scene3d ? { tools: {}, resources: {}, prompts: {} } : { tools: {} },
          serverInfo: { name: session.scene3d ? "assetclean-scene" : "assetclean-canvas", version: "0.1.0" },
          instructions: session.scene3d
            ? sceneInstructions + (session.gameToolsVersion >= 3 ? diagnosticInstructions : "")
              + (session.gameToolsVersion >= 4 ? kitInstructions : "")
            : "Connected to a live AssetClean Studio browser canvas. Call get_canvas_state to inspect the project, apply_canvas_actions to create Frames or edit UI layers (with Ctrl+Z undo), and wait_user_message to handle messages typed in the browser AI chat.",
        },
      });
      return;
    }

    if (method === "ping") {
      touchAgent(session, ctx.req);
      sendJson(ctx.res, 200, { jsonrpc: "2.0", id: rpcId, result: {} });
      return;
    }

    const library = session.scene3d && gameLibrary(method, params);
    if (library) {
      touchAgent(session, ctx.req);
      sendJson(ctx.res, 200, { jsonrpc: "2.0", id: rpcId, ...library });
      return;
    }

    if (method === "tools/list") {
      touchAgent(session, ctx.req);
      sendJson(ctx.res, 200, {
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          tools: session.scene3d
            ? [
                ...(session.gameToolsVersion >= 4 ? kitTools : session.gameToolsVersion >= 3 ? diagnosticTools : sceneTools),
                ...MCP_TOOLS.filter((t) => t.name === "send_chat_message" || t.name === "wait_user_message"),
              ]
            : MCP_TOOLS,
        },
      });
      return;
    }

    if (method === "tools/call") {
      const toolName = typeof params.name === "string" ? params.name : "";
      const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
      touchAgent(session, ctx.req, args.agentName);

      try {
        let toolOutput: unknown;
        let capture:string|undefined;
        if (toolName === (session.scene3d ? "get_scene_state" : "get_canvas_state")) {
          if (session.liveInspection && isBrowserOnline(session)) {
            await executeOnSession(session, ctx.res, { inspect: "status" });
          }
          const v3 = session.scene3d && session.gameToolsVersion >= 3;
          if (
            v3 &&
            args.knownHash !== undefined &&
            (typeof args.knownHash !== "string" || !/^[a-f0-9]{64}$/.test(args.knownHash))
          )
            throw new HttpError(400, "knownHash 格式无效");
          const scene = session.scene3d
            ? sceneDetail(
                session.canvas,
                args.detail === "brief",
                args.includeProps !== false,
                args.filter,
                session.projectName,
              )
            : session.canvas;
          const matched =
            v3 &&
            args.filter === undefined &&
            typeof args.knownHash === "string" &&
            scene &&
            "contentHash" in scene &&
            args.knownHash === scene.contentHash;
          const concise = v3 && (matched || args.detail === "brief");
          const fresh = matched ? sceneDetail(session.canvas, true, true, undefined, session.projectName) : scene;
          toolOutput = {
            projectName: session.projectName,
            browserOnline: isBrowserOnline(session),
            agentName: session.agentName,
            canvas: concise ? compactScene(fresh) : fresh,
            ...(matched ? { unchanged: true } : {}),
            ...(session.scene3d ? { gameToolsVersion: session.gameToolsVersion } : {}),
            pendingUserMessages: session.userInbox,
            ...(!concise ? { protocol: session.scene3d
              ? (session.gameToolsVersion >= 4 ? kitProtocol : sceneProtocol)
              : buildProtocolDoc(session) } : {}),
          };
        } else if (session.scene3d && session.gameToolsVersion >= 3 && toolName === "test_gameplay") {
          const playtest = parsePlaytest(args);
          const tested = await executeOnSession(session, ctx.res, {
            inspect: "playtest",
            playtest,
            baseRevision: args.baseRevision,
          });
          if (!("execution" in tested) || !tested.execution.executed || tested.execution.summary.length > 4800)
            throw new HttpError(409, "游戏画布没有返回有效测试结果");
          if (session.canvas?.revision !== args.baseRevision || session.canvas?.paused || session.canvas?.playing)
            throw new HttpError(409, "测试期间场景状态已变化，请重新读取");
          const report = JSON.parse(tested.execution.summary);
          if (
            report?.scope !== "player-physics" ||
            report.mode !== playtest.mode ||
            typeof report.won !== "boolean"
          )
            throw new HttpError(409, "未收到当前物理模拟的测试结果");
          toolOutput = {
            baseRevision: args.baseRevision,
            report,
            ...(session.userInbox.length ? { pendingUserMessages: session.userInbox.slice(0, 2) } : {}),
          };
        } else if (toolName === (session.scene3d ? "apply_scene_actions" : "apply_canvas_actions")) {
          if (!Array.isArray(args.actions) || (session.scene3d && !args.actions.length)) {
            throw new Error(`${toolName} requires an array 'actions' argument`);
          }
          if(session.scene3d && [args.validateOnly,args.capture].some(v=>v!==undefined && typeof v!=="boolean"))
            throw new Error("validateOnly 和 capture 必须是布尔值");
          const result = await executeOnSession(session, ctx.res, {
            ...(session.scene3d?{validateOnly:args.validateOnly===true,capture:args.capture===true,repairId:args.repairId}:{}),
            message: args.message ?? (session.scene3d ? args.summary : undefined),
            replyToId: args.replyToId,
            actions: args.actions,
            baseRevision: args.baseRevision,
          });
          if(session.scene3d && "execution" in result && args.capture===true) {
            capture=result.execution.image;
            delete result.execution.image;
          }
          const brief = args.detail === "brief" || (args.detail !== "full" && args.actions[0]?.type === "input");
          const sceneResult=session.scene3d?sceneDetail(result.canvas,brief,true,undefined,session.projectName):null;
          toolOutput = session.scene3d ? {
            ...result,
            projectName: session.projectName,
            canvas: session.gameToolsVersion>=3 && brief ? compactScene(sceneResult) : sceneResult,
            ...(args.validateOnly===true?{validated:true,applied:false}:{}),
            ...(args.capture===true?{captured:!!capture}:{}),
            ...(session.userInbox.length ? { pendingUserMessages: session.userInbox.slice(0, 2) } : {}),
          } : result;
        } else if (toolName === "send_chat_message") {
          const msg = typeof args.message === "string" ? args.message.trim() : "";
          if (!msg) throw new Error("send_chat_message requires a non-empty 'message'");
          toolOutput = await executeOnSession(session, ctx.res, {
            message: msg,
            replyToId: args.replyToId,
          });
        } else if (toolName === "wait_user_message") {
          const waitMs = clampInt(args.waitMs, 0, 55_000, 25_000);
          toolOutput = await pullInboxMessage(session, ctx.res, waitMs);
        } else if (session.scene3d && toolName === "get_game_view") {
          if (!session.canvas?.viewAvailable || !isBrowserOnline(session)) throw new Error("当前没有共享的场景画面");
          // Request a single fresh image. No image is cached or returned to other tools.
          const device = args.device === "current" ? undefined : args.device;
          if (device !== undefined && device !== "phone_landscape" && device !== "phone_portrait")
            throw new Error("未知预览设备");
          if((device||args.targets!==undefined)&&session.gameToolsVersion<2)throw new Error("请更新游戏页面后再测量画面");
          if (device && !session.canvas.playing) throw new Error("请先进入试玩，再预览手机取景");
          const targets=args.targets;
          if(targets!==undefined && (!Array.isArray(targets)||!targets.length||targets.length>6||new Set(targets).size!==targets.length||targets.some(t=>typeof t!=="string"||!/^[a-zA-Z0-9_.:-]{1,96}$/.test(t))))
            throw new Error("targets 需要 1–6 个不同的对象标识");
          const shot = await executeOnSession(session, ctx.res, { inspect: "view", device, targets });
          if (closed || ctx.res.destroyed) return;
          if (!("execution" in shot) || !shot.execution.image) throw new Error("视图不可用或用户已关闭画面共享");
          sendJson(ctx.res, 200, {
            jsonrpc: "2.0", id: rpcId,
            result: { content: [
              { type: "image", mimeType: "image/jpeg", data: shot.execution.image },
              ...(shot.execution.summary || device ? [{ type: "text", text: shot.execution.summary?.slice(0,5000) || "手机取景模拟，未收到控件测量。" }] : []),
            ] },
          });
          return;
        } else if (session.scene3d && toolName === "get_game_guidance") {
          const topic = args.topic ?? "start";
          if (session.gameToolsVersion >= 4 && topic === "kits") {
            toolOutput = getKitGuide(args);
          } else {
            if (typeof topic !== "string" || !gameTopics.includes(topic)) throw new Error("Unknown game guidance topic");
            toolOutput = getGameGuidance(topic);
          }
        } else if (!session.scene3d && toolName === "list_ui_presets") {
          toolOutput = UI_PRESETS_REFERENCE;
        } else {
          sendJson(ctx.res, 200, {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32601, message: `Unknown tool: ${toolName}` },
          });
          return;
        }

        if (closed || ctx.res.destroyed) return;
        sendJson(ctx.res, 200, {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [{ type: "text", text: typeof toolOutput === "string" ? toolOutput : JSON.stringify(toolOutput, null, session.scene3d ? 0 : 2) }, ...(capture?[{type:"image",mimeType:"image/jpeg",data:capture}]:[])],
          },
        });
      } catch (err) {
        if (closed || ctx.res.destroyed) return;
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(ctx.res, 200, {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [{ type: "text", text: msg }],
            isError: true,
          },
        });
      }
      return;
    }

    sendJson(ctx.res, 200, {
      jsonrpc: "2.0",
      id: rpcId,
      error: { code: -32601, message: `Unsupported MCP method: ${method}` },
    });
  };

  const mcpGet: Handler = (ctx) => {
    ctx.res.setHeader("Allow", "POST, DELETE");
    throw new HttpError(405, "Use POST for Streamable HTTP MCP");
  };

  const mcpDelete: Handler = (ctx, [agentToken]) => {
    enforceAgentRate(ctx.ip);
    const session = requireAgentSession(agentToken!);
    delete session.playFrame;
    delete session.gameUsage;
    session.agentDisconnected = true;
    session.rev += 1;
    session.updatedAt = deps.now();
    wakeAll(session.browserWaiters);
    ctx.res.writeHead(204, {
      "Cache-Control": "no-store",
      "MCP-Protocol-Version": negotiateMcpVersion(ctx.req.headers["mcp-protocol-version"]),
    });
    ctx.res.end();
  };

  const routes: Route[] = [
    { method: "POST", pattern: /^\/api\/agent-bridge\/sessions$/, handler: createSession },
    { method: "GET", pattern: /^\/api\/agent-bridge\/browser\/([a-f0-9]{32})\/poll$/, handler: pollBrowser },
    { method: "POST", pattern: /^\/api\/agent-bridge\/browser\/([a-f0-9]{32})\/sync$/, handler: syncBrowser },
    { method: "POST", pattern: /^\/api\/agent-bridge\/browser\/([a-f0-9]{32})\/user-message$/, handler: pushUserMessage },
    { method: "DELETE", pattern: /^\/api\/agent-bridge\/browser\/([a-f0-9]{32})$/, handler: closeBrowserSession },
    { method: "GET", pattern: /^\/api\/agent-bridge\/agent\/(acb_[a-f0-9]{24})\/state$/, handler: agentGetState, external: true },
    { method: "POST", pattern: /^\/api\/agent-bridge\/agent\/(acb_[a-f0-9]{24})\/execute$/, handler: agentExecute, external: true },
    { method: "GET", pattern: /^\/api\/agent-bridge\/agent\/(acb_[a-f0-9]{24})\/inbox$/, handler: agentInbox, external: true },
    { method: "POST", pattern: /^\/api\/agent-bridge\/agent\/(acb_[a-f0-9]{24})\/disconnect$/, handler: agentDisconnect, external: true },
    { method: "POST", pattern: /^\/api\/mcp\/canvas\/(acb_[a-f0-9]{24})\/?$/, handler: mcpPost, external: true },
    { method: "GET", pattern: /^\/api\/mcp\/canvas\/(acb_[a-f0-9]{24})\/?$/, handler: mcpGet, external: true },
    { method: "DELETE", pattern: /^\/api\/mcp\/canvas\/(acb_[a-f0-9]{24})\/?$/, handler: mcpDelete, external: true },
  ];

  return {
    routes,
    close() {
      closed = true;
      for (const session of [...byBrowserToken.values()]) {
        destroySession(session);
      }
    },
  };
}
