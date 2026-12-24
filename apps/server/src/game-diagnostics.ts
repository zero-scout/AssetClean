import { HttpError } from "./http.ts";

export type TestInput = { x: number; z: number; ticks: number; jump?: boolean };
export type PlaytestRequest = { mode: "auto" | "replay" | "route"; inputs?: TestInput[]; rerun?: boolean };
export const testTool = {
  name: "test_gameplay",
  description:
    "Test a copy of the stopped scene. auto searches for pickups and exit via real physics. replay reruns the saved inputs after an edit and reports the first changed player state. route sends one custom sequence (120 ticks/s, -Z forward). No camera or UI test. Failure does not prove impossibility.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["baseRevision"],
    properties: {
      baseRevision: { type: "integer", minimum: 1 },
      mode: { type: "string", enum: ["auto", "replay", "route"] },
      rerun: {
        type: "boolean",
        description: "Force a fresh test. Otherwise auto/replay may reuse the last matching run (reused=true).",
      },
      inputs: {
        type: "array",
        minItems: 1,
        maxItems: 80,
        description: "Only for route. At most 10800 ticks total. Jump on the first tick of a segment.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["x", "z", "ticks"],
          properties: {
            x: { type: "number", minimum: -1, maximum: 1 },
            z: { type: "number", minimum: -1, maximum: 1 },
            ticks: { type: "integer", minimum: 1, maximum: 10800 },
            jump: { type: "boolean" },
          },
        },
      },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
const data = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown, limit = 1e12): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= limit;
const direction = (v: unknown) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1;
export function parsePlaytest(args: Record<string, unknown>): PlaytestRequest {
  const mode = args.mode === undefined ? "auto" : args.mode;
  if (
    !count(args.baseRevision) ||
    args.baseRevision < 1 ||
    (args.rerun !== undefined && typeof args.rerun !== "boolean") ||
    Object.keys(args).some((k) => !["baseRevision", "mode", "inputs", "rerun"].includes(k))
  )
    throw new HttpError(400, "请提供当前 baseRevision 和有效的测试参数");
  if ((mode === "auto" || mode === "replay") && args.inputs === undefined)
    return { mode, ...(args.rerun === true ? { rerun: true } : {}) };
  if (mode !== "route" || !Array.isArray(args.inputs) || !args.inputs.length || args.inputs.length > 80)
    throw new HttpError(400, "只有 route 接受 1–80 段 inputs");
  let total = 0;
  for (const item of args.inputs) {
    if (
      !data(item) ||
      Object.keys(item).some((k) => !["x", "z", "jump", "ticks"].includes(k)) ||
      !direction(item.x) ||
      !direction(item.z) ||
      !count(item.ticks, 10800) ||
      !item.ticks ||
      (item.jump !== undefined && typeof item.jump !== "boolean")
    )
      throw new HttpError(400, "输入须包含 x、z（-1 到 1）和正整数 ticks，可选 jump 布尔值");
    total += item.ticks;
  }
  if (total > 10800) throw new HttpError(400, "每次最多 10800 个物理步");
  return { mode, inputs: args.inputs as TestInput[] };
}

export function readReview(v: unknown) {
  if (!data(v)) return;
  const basic = { running: v.running === true, canReplay: v.canReplay === true };
  if (
    typeof v.outcome !== "string" ||
    !["won", "timeout", "fell", "blocked", "no-route", "limit", "ended", "explore"].includes(v.outcome) ||
    typeof v.source !== "string" ||
    !["manual", "auto", "route", "replay"].includes(v.source) ||
    !count(v.ticks, 10800) ||
    !count(v.falls, 10800) ||
    !count(v.collected, 200)
  )
    return basic;
  return {
    ...basic,
    source: v.source,
    stale: v.stale === true,
    outcome: v.outcome,
    ticks: v.ticks,
    falls: v.falls,
    collected: v.collected,
  };
}

// Telemetry stays out of the model context. Never take a transcript or an account identifier.
export function readUsage(v: unknown) {
  if (!data(v) || Object.keys(v).length !== 7) return;
  const { input, cached, output, ms, calls, turns, retries } = v;
  if (
    !count(input) ||
    !count(cached) ||
    cached > input ||
    !count(output) ||
    !count(ms) ||
    !count(calls) ||
    !count(turns) ||
    !count(retries)
  )
    return;
  return { input, cached, output, ms, calls, turns, retries };
}
export type GameUsage = NonNullable<ReturnType<typeof readUsage>>;

// Full snapshots retain the timeline and all checks. Tight feedback loops only need current state.
export function compactScene(canvas: Record<string, unknown> | null) {
  if (!canvas || typeof canvas.report !== "string") return canvas;
  try {
    const report = JSON.parse(canvas.report);
    if (!data(report)) return canvas;
    const { runtime, camera, checks } = report;
    const last = Array.isArray(report.recent) ? report.recent.at(-1) : undefined;
    return {
      ...canvas,
      report: JSON.stringify({ camera, runtime, checks: Array.isArray(checks) ? checks.slice(0, 3) : [], last }),
    };
  } catch {
    return canvas;
  }
}
