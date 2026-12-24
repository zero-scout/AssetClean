import type { PlayState } from "./physics";
import type { SceneDoc } from "./model";

// Keep the live renderer, automated driver and replay on one simulation clock.
export const HZ = 120;
export const MAX_TICKS = 90 * HZ;
export type Movement = { x: number; z: number; ticks: number; jump?: boolean };
export type TestMode = "auto" | "route" | "replay";
export type TestRequest = { mode: TestMode; inputs?: Movement[]; rerun?: boolean };
export type Outcome = "won" | "timeout" | "fell" | "blocked" | "no-route" | "limit" | "ended" | "explore";
export type Marker = {
  tick: number;
  kind: "jump" | "land" | "collect" | "fall" | "win" | "timeout" | "early";
  id?: string;
};
export type RunSource = TestMode | "manual";
export type PlayTrace = {
  doc: SceneDoc;
  source: RunSource;
  states: PlayState[];
  inputs: Movement[];
  events: Marker[];
  truncated: boolean;
};
export type Run = { trace: PlayTrace; outcome: Outcome; target?: string; elapsedMs: number; reason?: string };

export function startTrace(doc: SceneDoc, source: RunSource, start: PlayState): PlayTrace {
  return { doc, source, states: [start], events: [], inputs: [], truncated: false };
}

export function recordTick(trace: PlayTrace, x: number, z: number, jump: boolean, next: PlayState) {
  const tick = trace.states.length;
  if (tick > MAX_TICKS) {
    trace.truncated = true;
    return;
  }
  const previous = trace.states[tick - 1];
  const last = trace.inputs.at(-1);
  if (last && last.x === x && last.z === z && !jump) last.ticks++;
  else trace.inputs.push({ x, z, ticks: 1, ...(jump ? { jump: true } : {}) });
  // Within a run, collecting is monotonic. Share the last list between pickups.
  if (next.collected.length === previous.collected.length) next.collected = previous.collected;
  else
    for (const id of next.collected.slice(previous.collected.length))
      trace.events.push({ tick, kind: "collect", id });
  if (jump) trace.events.push({ tick, kind: "jump" });
  if (next.falls > previous.falls) trace.events.push({ tick, kind: "fall", id: previous.support ?? undefined });
  else if (next.grounded && !previous.grounded)
    trace.events.push({ tick, kind: "land", id: next.support ?? undefined });
  if (next.won) trace.events.push({ tick, kind: "win" });
  else if (next.timedOut) trace.events.push({ tick, kind: "timeout" });
  else if (next.nearGoal && !previous.nearGoal && next.collected.length < next.total)
    trace.events.push({ tick, kind: "early" });
  trace.states.push(next);
}

export const lastState = (trace: PlayTrace) => trace.states[trace.states.length - 1];
export const endReason = (t: PlayTrace): Outcome => {
  const s = lastState(t);
  if (s.won) return "won";
  if (s.timedOut) return "timeout";
  if (t.truncated) return "limit";
  if (s.falls) return "fell";
  if (t.doc.rules?.goalMode === "explore") return "explore";
  return "ended";
};
export function checkInputs(raw: unknown, maxSteps = 80): Movement[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > maxSteps)
    throw Error("请提供 1 到 " + maxSteps + " 段输入");
  let total = 0;
  for (const item of raw) {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      Object.keys(item).some((k) => !["x", "z", "ticks", "jump"].includes(k)) ||
      ![item.x, item.z].every((n) => Number.isFinite(n) && Math.abs(n) <= 1) ||
      !Number.isInteger(item.ticks) ||
      item.ticks <= 0 ||
      (item.jump !== undefined && typeof item.jump !== "boolean")
    )
      throw Error("输入方向须在 -1 到 1 之间，步数为正整数，跳跃为布尔值");
    total += item.ticks;
  }
  if (total > MAX_TICKS) throw Error("每次最多复测 90 秒的游戏输入");
  return raw;
}
function difference(a: PlayState, b: PlayState) {
  if (a.won !== b.won) return "win";
  if (a.timedOut !== b.timedOut) return "timeout";
  if (a.falls !== b.falls) return "falls";
  if (
    a.total !== b.total ||
    a.collected.length !== b.collected.length ||
    (a.collected !== b.collected && a.collected.some((id, i) => b.collected[i] !== id))
  )
    return "pickup";
  if (a.grounded !== b.grounded || a.support !== b.support || a.checkpoint!==b.checkpoint) return "support";
  if (a.nearGoal !== b.nearGoal) return "goal";
  if (a.position.some((v, i) => Math.abs(v - b.position[i]) > 0.0001)) return "position";
  if (a.velocity.some((v, i) => Math.abs(v - b.velocity[i]) > 0.0001)) return "velocity";
  return null;
}
/** Compare only like-for-like inputs. An earlier finish shortens a trace legitimately. */
export function compareTrace(before: PlayTrace, after: PlayTrace) {
  const length = Math.min(before.states.length, after.states.length);
  for (let i = 0; i < length; i++) {
    const field = difference(before.states[i], after.states[i]);
    if (field) return { tick: i, field } as const;
  }
  return before.states.length === after.states.length ? null : { tick: length, field: "length" as const };
}

export const MAX_RECORD_BYTES = 4 * 1024 * 1024;

// A recording is an input source, never a trusted result or scene description.
export function readRecording(text: string): Movement[] {
  if (text.length > MAX_RECORD_BYTES) throw Error("试玩记录不能超过 4 MB");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw Error("请选择工作台导出的试玩记录 JSON。");
  }
  if (value?.version !== 1 || value.report?.scope !== "player-physics" || value.report?.simulatedHz !== HZ)
    throw Error("记录版本或模拟频率不匹配，请选择本工作台导出的记录。");
  const inputs = checkInputs(value.inputs, MAX_TICKS);
  if (inputs.reduce((n, v) => n + v.ticks, 0) !== value.report.ticks)
    throw Error("记录不完整，输入步数与记录长度不符。");
  return inputs;
}

const xyz = (v: number[]) => v.map((n) => +n.toFixed(3));
export function frameInfo(s: PlayState) {
  return {
    position: xyz(s.position),
    velocity: xyz(s.velocity),
    grounded: s.grounded,
    support: s.support,
    ...(s.checkpoint?{checkpoint:s.checkpoint}:{}),
    collected: s.collected.length,
    total: s.total,
    falls: s.falls,
    won: s.won,
    timedOut: s.timedOut,
    nearGoal: s.nearGoal,
  };
}
function incident(trace: PlayTrace, event: Marker) {
  const previous = trace.states[event.tick - 1];
  // The fall tick is already back at spawn. Preserve the last supported position as well.
  if (event.kind === "fall") {
    for (let tick = event.tick - 1; tick >= 0; tick--) {
      const state = trace.states[tick];
      // Near a ledge Rapier can still report grounded without an identifiable supporting collider.
      if (state.grounded && state.support !== null)
        return {
          ...event,
          from: xyz(previous.position),
          lastGround: { tick, support: state.support, position: xyz(state.position) },
        };
    }
  }
  return { ...event, from: xyz(previous.position), lastGround: undefined };
}

export function resultInfo(run: Run, reference?: PlayTrace) {
  const t = run.trace,
    state = lastState(t);
  const problem = t.events.find((e) => e.kind === "fall" || e.kind === "early" || e.kind === "timeout");
  const diff = reference ? compareTrace(reference, t) : undefined;
  const tick = diff?.tick;
  const before = reference && lastState(reference);
  return {
    mode: t.source,
    outcome: run.outcome,
    seconds: +state.time.toFixed(3),
    ticks: t.states.length - 1,
    simulatedHz: HZ,
    ...frameInfo(state),
    elapsedMs: run.elapsedMs,
    segments: t.inputs.length,
    ...(run.target ? { target: run.target } : {}),
    ...(run.reason ? { reason: run.reason } : {}),
    ...(problem ? { firstIncident: incident(t, problem) } : {}),
    ...(reference && before
      ? {
          comparison: {
            identical: diff === null,
            beforeWon: before.won,
            beforeFalls: before.falls,
            beforeCollected: before.collected.length,
            beforeTotal: before.total,
            beforeSeconds: +before.time.toFixed(3),
            ...(tick !== undefined
              ? {
                  firstDifference: {
                    ...diff,
                    seconds: +(tick / HZ).toFixed(4),
                    before: frameInfo(reference.states[tick] ?? before),
                    after: frameInfo(t.states[tick] ?? state),
                  },
                }
              : {}),
          },
        }
      : {}),
    scope: "player-physics",
  };
}
