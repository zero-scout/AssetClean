import { audit, defaultRules, type SceneDoc } from "./model";
import { editProject, type StudioAction } from "./kits/assemble";
import { byHash } from "../../../../packages/game-kit";

import type { PhoneView } from "./view";
import type { TestRequest } from "./playtrace";
import type { PlayReview } from "./play-review";

export type GameUsage = {
  input: number;
  cached: number;
  output: number;
  ms: number;
  turns: number;
  calls: number;
  retries: number;
};

type CurrentScene = {
  review?: ReturnType<PlayReview["snapshot"]>;
  doc: SceneDoc;
  selectedId: string | null;
  playing: boolean;
  paused: boolean;
  report?: string;
  persistence?: string;
  sharing?: boolean;
  frame?: string;
};
export type SceneTurn = {
  agentName: string;
  input?: boolean;
  message?: string;
  summary?: string;
  error?: string;
};
export type SceneBridge = {
  url: string;
  sync(): void;
  send(text: string): Promise<void>;
  close(): void;
};
export type WebGameFrame = {
  device: "desktop" | "landscape" | "portrait";
  action: "open" | "key" | "click" | "touch" | "wait" | "observe";
  sequence: number;
  elapsedMs: number;
  jpeg: string;
};

type SceneCallbacks = {
  test?(req: TestRequest): Promise<unknown>;
  usage?(counters: GameUsage): void;
  playFrame?(frame: WebGameFrame): void;
  snapshot(capture?: boolean): CurrentScene;
  inspectFrame(device?: PhoneView, ids?: string[]): Promise<{ frame?: string; summary: string }>;
  apply(actions: StudioAction[]): string | Promise<string>;
  status(connected: boolean, name: string | null, error?: string): void;
  message(turn: SceneTurn): void;
};
type Command = {
  id: string;
  agentName: string;
  message?: string;
  actions: StudioAction[];
  inspect?: "view" | "status" | "playtest";
  playtest?: TestRequest;
  device?: PhoneView;
  targets?: string[];
  validateOnly?: boolean;
  capture?: boolean;
  baseRevision?: number;
};
type Poll = {
  usage?: GameUsage;
  playFrame?: WebGameFrame;
  rev: number;
  agentConnected: boolean;
  agentName: string | null;
  commands: Command[];
};
type Receipt = {
  id: string;
  executed: boolean;
  summary?: string;
  error?: string;
  affectedCount?: number;
  frame?: string;
};

class BridgeExpired extends Error {}
async function request<T>(url: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    signal,
    ...(payload === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
  });
  if (response.status === 404) throw new BridgeExpired("会话已失效，请重新连接 Agent");
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || "无法连接场景服务，请检查本地后端");
  return result;
}

export async function connectSceneBridge(callbacks: SceneCallbacks): Promise<SceneBridge> {
  const controller = new AbortController();
  const signal = controller.signal;
  let revision = 0;
  let lastState = "";
  const read = () => {
    const { doc, playing, paused, selectedId, report, sharing, frame, persistence, review } =
      callbacks.snapshot(false);
    // Never forward asset references, imported binary geometry or project files.
    const objects = doc.objects.map(
      ({ id, groupId, name, kind, role, position, rotation, scale, color, locked, hidden, asset }) => ({
        ...(asset && byHash.has(asset)?{kitKey:byHash.get(asset)!.id}:{}),
        id,
        groupId,
        name,
        kind,
        role,
        position,
        rotation,
        scale,
        color,
        locked,
        hidden,
      }),
    );
    const { speed, jump, gravity, timeLimit, goalMode } = doc.rules ?? defaultRules;
    const rules = { speed, jump, gravity, timeLimit, goalMode, ...(doc.rules?.checkpoints!==undefined?{checkpoints:doc.rules.checkpoints}:{}) };
    const key = JSON.stringify([
      objects,
      rules,
      doc.theme,
      doc.title,
      doc.objective,
      doc.victory,
      doc.camera,
      playing,
      paused,
    ]);
    if (key !== lastState) {
      revision++;
      lastState = key;
    }
    const viewAvailable = sharing ?? !!frame;
    return {
      projectName: doc.title,
      canvas: {
        revision,
        objects,
        rules,
        theme: doc.theme,
        objective: doc.objective,
        victory: doc.victory,
        camera: doc.camera,
        selectedId,
        playing,
        paused,
        viewAvailable,
        persistence,
        review,
        report: report?.slice(0, 3500),
      },
    };
  };

  const session = await request<{ source?: string; browserToken: string; agentToken: string; rev: number }>(
    "/api/agent-bridge/sessions",
    { source: "3d", gameToolsVersion: callbacks.test ? 4 : 2, liveInspection: true, ...read() },
    signal,
  );
  const base = "/api/agent-bridge/browser/" + session.browserToken;
  let cursor = session.rev;
  let timer: number | undefined;
  let pending = Promise.resolve();
  const close = () => {
    if (signal.aborted) return;
    controller.abort();
    window.clearTimeout(timer);
    window.removeEventListener("pagehide", close);
    void fetch(base, { method: "DELETE", credentials: "same-origin", keepalive: true }).catch(() => undefined);
  };
  if (session.source !== "3d") {
    close();
    throw new Error("此服务暂不支持 3D 会话，请更新后端");
  }
  window.addEventListener("pagehide", close);
  const report = (error: unknown) => {
    if (signal.aborted) return;
    if (error instanceof BridgeExpired) close();
    callbacks.status(false, null, error instanceof Error ? error.message : "场景连接中断");
  };
  // Keep sync and message requests ordered, even if the user edits during a command.
  function post(path: string, fields: object) {
    const operation = pending.then(async () => {
      if (!signal.aborted) await request(base + path, { ...read(), ...fields }, signal);
    });
    pending = operation.catch(() => undefined);
    return operation;
  }
  function sync() {
    if (signal.aborted || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void post("/sync", {}).catch(report);
    }, 120);
  }
  async function run(cmd: Command): Promise<Receipt> {
    const turn: SceneTurn = { agentName: cmd.agentName, message: cmd.message, input: cmd.actions[0]?.type === "input" };
    try {
      if (cmd.inspect === "status") return { id: cmd.id, executed: true };
      if (cmd.inspect === "playtest") {
        if (!callbacks.test || !cmd.playtest || cmd.actions.length) throw Error("请更新游戏页面后使用自动试玩");
        const check = () => {
          const state = read().canvas;
          if (state.paused || signal.aborted) throw Error("已暂停 Agent 或结束会话");
          if (state.playing || cmd.baseRevision !== state.revision)
            throw Error("请停止当前试玩并重新读取 get_scene_state");
        };
        check();
        const result = await callbacks.test(cmd.playtest);
        check();
        return { id: cmd.id, executed: true, summary: JSON.stringify(result) };
      }
      if (cmd.inspect === "view") {
        if (!callbacks.snapshot().sharing) throw Error("用户未授权取景");
        const { frame, summary } = await callbacks.inspectFrame(cmd.device, cmd.targets);
        const { sharing } = callbacks.snapshot();
        if (sharing === false || !frame?.startsWith("data:image/jpeg;base64,") || frame.length > 136559) {
          throw new Error("没有可共享的游戏画面，请确认窗口可见并已允许共享");
        }
        return { id: cmd.id, executed: true, frame, summary };
      }
      if (cmd.actions.length) {
        const state = read().canvas;
        if (state.paused) throw new Error("用户已暂停 Agent 操作");
        if (cmd.actions[0]?.type === "input" && !state.playing) throw new Error("请先启动试玩");
        if (cmd.baseRevision !== state.revision) throw new Error("场景已变更，请重新读取 get_scene_state");
        const locked = new Set(state.objects.filter((o) => o.locked).map((o) => o.id));
        if (cmd.actions.some((a) => (a.type === "update" || a.type === "remove") && locked.has(a.id))) {
          throw new Error("目标对象已锁定");
        }
        if (cmd.validateOnly) {
          if (state.playing) throw Error("请先结束试玩再预检编辑");
          const { next, affected } = editProject(callbacks.snapshot().doc, cmd.actions, true);
          return {
            id: cmd.id,
            executed: false,
            affectedCount: affected.length,
            summary: JSON.stringify({
              changed: affected.slice(0, 50),
              objectCount: next.objects.length,
              checks: audit(next),
              applied: false,
            }),
          };
        }
        turn.summary = await callbacks.apply(cmd.actions);
        // Allow a React state commit before reading back the resulting scene.
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
      if (!signal.aborted) callbacks.message(turn);
      // A failure to capture an optional image must never make an already executed input look retryable.
      let frame: string | undefined;
      if (cmd.capture) {
        try {
          const snapshot = callbacks.snapshot(true);
          if (snapshot.sharing && snapshot.frame && snapshot.frame.length <= 136559) frame = snapshot.frame;
        } catch {
          /* applied, captured:false */
        }
      }
      return { id: cmd.id, executed: true, summary: turn.summary, affectedCount: cmd.actions.length, frame };
    } catch (error) {
      turn.error = error instanceof Error ? error.message : "执行场景动作失败";
      if (!cmd.inspect && !signal.aborted) callbacks.message(turn);
      return { id: cmd.id, executed: false, error: turn.error };
    }
  }
  async function poll() {
    let receipts: Receipt[] = [];
    let retry = false;
    while (!signal.aborted) {
      try {
        // A lost acknowledgement is retried without replaying the mutation.
        if (retry || receipts.length) {
          await post("/sync", { results: receipts });
          receipts = [];
          retry = false;
        }
        const data = await request<Poll>(base + "/poll?cursor=" + cursor + "&waitMs=15000", undefined, signal);
        if (signal.aborted) return;
        cursor = data.rev;
        callbacks.status(data.agentConnected, data.agentName);
        if (data.agentConnected && data.usage) callbacks.usage?.(data.usage);
        if (data.agentConnected && data.playFrame && !callbacks.snapshot().paused)
          callbacks.playFrame?.(data.playFrame);
        for (const command of data.commands) {
          if (signal.aborted) return;
          receipts.push(await run(command));
          // A single response can contain one 100 KiB view. Flush before the next capture.
          if (command.inspect === "view" || command.inspect === "playtest" || command.capture) {
            await post("/sync", { results: receipts });
            receipts = [];
          }
        }
      } catch (error) {
        report(error);
        if (signal.aborted) return;
        retry = true;
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
      }
    }
  }
  void poll();
  sync();
  return {
    url: new URL("/api/mcp/canvas/" + session.agentToken, window.location.origin).href,
    sync,
    send: (text) => post("/user-message", { text }),
    close,
  };
}
