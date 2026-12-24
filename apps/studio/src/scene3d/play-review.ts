import { defaultRules, type SceneDoc } from "./model";
import type { PlayState } from "./physics";
import {
  HZ,
  compareTrace,
  endReason,
  lastState,
  resultInfo,
  type PlayTrace,
  type Run,
  type TestRequest,
} from "./playtrace";

// Ignore edits that cannot affect the controller, including decorative geometry and camera settings.
export function physicsKey(doc: SceneDoc) {
  const r = doc.rules ?? defaultRules;
  return JSON.stringify([
    [r.speed, r.jump, r.gravity, r.goalMode, r.timeLimit, !!r.checkpoints],
    doc.objects
      .filter((o) => !o.hidden && o.role !== "prop")
      .map((o) => [o.id, o.role, o.kind, o.position, o.rotation, o.scale]),
  ]);
}
export const outcomes = {
  won: "已通关",
  timeout: "超时",
  fell: "发生跌落",
  blocked: "未到达目标",
  "no-route": "未找到路线",
  limit: "达到测试上限",
  ended: "输入结束，未通关",
  explore: "已检查自由移动",
};
export const fields = {
  position: "位置",
  velocity: "速度",
  pickup: "收集进度",
  falls: "跌落次数",
  support: "落脚状态",
  goal: "进入终点",
  timeout: "倒计时",
  win: "通关状态",
  length: "路线长度",
};
export function reportLine(run: Run, previous?: PlayTrace) {
  const s = lastState(run.trace);
  const diff = previous ? compareTrace(previous, run.trace) : undefined;
  const compare = diff
    ? " · " + (diff.tick / HZ).toFixed(3) + " 秒时" + fields[diff.field] + "偏离"
    : diff === null
      ? " · 玩家状态一致"
      : "";
  return (
    outcomes[run.outcome] +
    " · " +
    s.time.toFixed(2) +
    " 秒 · 收集 " +
    s.collected.length +
    "/" +
    s.total +
    " · 跌落 " +
    s.falls +
    " 次" +
    compare
  );
}
export function advice(run: Run, previous?: PlayTrace) {
  const s = lastState(run.trace);
  if (run.reason) return run.reason;
  if (s.timedOut) return "倒计时结束时未完成目标。检查绕行距离、移动速度和限时。";
  if (run.outcome === "explore") return "本次检查了移动，没有通关判定。";
  if (previous && lastState(previous).won && !s.won) {
    const a = previous.doc.rules ?? defaultRules,
      b = run.trace.doc.rules ?? defaultRules;
    if (a.jump !== b.jump) return "起跳速度从 " + a.jump + " 改为 " + b.jump + " m/s，先看首次偏离处的跳跃。";
    if (a.gravity !== b.gravity)
      return "重力从 " + a.gravity + " 改为 " + b.gravity + " m/s²，检查起跳高度和落点。";
    if (a.speed !== b.speed) return "移动速度从 " + a.speed + " 改为 " + b.speed + " m/s，检查落点后重新寻路。";
    return "原路线曾通关。先检查首次偏离处附近的平台与目标，再试另一条路线。";
  }
  if (s.won)
    return s.falls ? "这条路线可以通关，但曾跌落。可在轨迹上查看跌落位置。" : "这条路线通过了实际碰撞与目标判定。";
  if (s.falls) return "角色曾跌落。检查跌落前的落脚点、起跳时机和平台位置。";
  if (s.nearGoal && s.collected.length < s.total) return "到达终点时仍缺收集物。";
  return "这段输入没有触发通关，可重新寻路或改用手动试玩。";
}

/** Local only. A run never mutates the scene or the live simulation. */
export class PlayReview {
  result?: Run;
  reference?: PlayTrace;
  compared?: PlayTrace;
  manual?: PlayTrace;
  running?: AbortController;
  progress?: PlayState;
  autoRepeat = true;
  private timer?: ReturnType<typeof setTimeout>;
  private owner: "user" | "agent" | "background" = "user";
  private key = "";
  private lastRead = "";
  private latestDoc?: SceneDoc;
  private keyOf(doc: SceneDoc) {
    if (this.latestDoc !== doc) {
      this.latestDoc = doc;
      this.lastRead = physicsKey(doc);
    }
    return this.lastRead;
  }
  stale(doc: SceneDoc) {
    return !!this.result && this.key !== this.keyOf(doc);
  }
  stop(agentOnly = false) {
    if (agentOnly && this.owner !== "agent") return;
    clearTimeout(this.timer);
    this.running?.abort();
    this.running = undefined;
    this.progress = undefined;
  }
  schedule(doc: SceneDoc, run: () => void) {
    this.stop();
    if (this.autoRepeat && this.reference && this.stale(doc)) {
      this.timer = setTimeout(() => {
        if (this.autoRepeat) run();
      }, 650);
    }
  }
  remember(trace: PlayTrace) {
    if (trace.states.length < 2 || trace.truncated) throw Error("需要完整的有效输入，记录上限为 90 秒。");
    this.reference = trace;
    this.compared = undefined;
    if (trace.source === "manual") {
      this.result = { trace, outcome: endReason(trace), elapsedMs: 0 };
      this.key = physicsKey(trace.doc);
    }
  }
  snapshot(doc: SceneDoc) {
    const r = this.result;
    if (!r && !this.running) return;
    return {
      canReplay: !!this.reference,
      running: !!this.running,
      ...(r
        ? {
            stale: this.stale(doc),
            outcome: r.outcome,
            source: r.trace.source,
            ticks: r.trace.states.length - 1,
            falls: lastState(r.trace).falls,
            collected: lastState(r.trace).collected.length,
          }
        : {}),
    };
  }
  async run(doc: SceneDoc, req: TestRequest, owner: "user" | "agent" | "background", paint: () => void) {
    if (this.running && this.owner !== "background") throw Error("已有试玩正在运行");
    this.stop();
    // Only reuse the last complete observation. A replay must refer to the exact same input tape.
    const last = this.result;
    if (
      owner === "agent" &&
      !req.rerun &&
      req.mode !== "route" &&
      req.inputs === undefined &&
      last &&
      !last.trace.truncated &&
      req.mode === last.trace.source &&
      !this.stale(doc) &&
      (req.mode !== "replay" || (!!this.reference && this.compared === this.reference))
    ) {
      return { ...resultInfo(last, this.compared), canReplay: !!this.reference, reused: true };
    }
    const controller = new AbortController();
    this.owner = owner;
    this.running = controller;
    const reference = req.mode === "replay" ? this.reference : undefined;
    paint();
    try {
      const { runPlaytest } = await import("./playtest");
      const result = await runPlaytest(doc, req, {
        localRecording: owner === "user" && req.mode === "route",
        reference,
        signal: controller.signal,
        progress: (state) => {
          if (!controller.signal.aborted) {
            this.progress = state;
            paint();
          }
        },
      });
      if (controller.signal.aborted) throw new DOMException("已取消测试", "AbortError");
      this.key = physicsKey(doc);
      this.result = result;
      this.compared = reference;
      if (!this.reference && result.trace.states.length > 1 && !result.trace.truncated)
        this.reference = result.trace;
      return { ...resultInfo(result, reference), canReplay: !!this.reference, reused: false };
    } finally {
      if (this.running === controller) {
        this.running = undefined;
        this.progress = undefined;
        paint();
      }
    }
  }
}
