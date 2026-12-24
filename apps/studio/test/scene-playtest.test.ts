import { expect, it, vi } from "vitest";
import { createPhysics, type Simulation } from "../src/scene3d/physics";
import { defaultRules, validate, type SceneDoc } from "../src/scene3d/model";
import { templates } from "../src/scene3d/worlds";
import { runPlaytest } from "../src/scene3d/playtest";
import { PlayReview, physicsKey } from "../src/scene3d/play-review";
import {
  HZ,
  MAX_TICKS,
  compareTrace,
  recordTick,
  startTrace,
  resultInfo,
  checkInputs,
  readRecording,
  lastState,
  type PlayTrace,
} from "../src/scene3d/playtrace";

const scene = (n = 0): SceneDoc => validate(structuredClone(templates[n]));
const auto = { mode: "auto" } as const;
const replay = { mode: "replay" } as const;

it.each([0, 1, 2])("从场景寻路、实际通关、原路复测逐帧一致，原文档不变（场景 %i）", async (i) => {
  const doc = scene(i);
  const original = JSON.stringify(doc);
  const first = await runPlaytest(doc, auto);
  expect(resultInfo(first)).toMatchObject({
    won: true,
    falls: 0,
    collected: i === 2 ? 1 : 3,
    scope: "player-physics",
  });
  expect(first.trace.events.at(-1)?.kind).toBe("win");
  expect(first.trace.inputs.reduce((n, v) => n + v.ticks, 0)).toBe(first.trace.states.length - 1);
  const copy = await runPlaytest(doc, replay, { reference: first.trace });
  expect(compareTrace(first.trace, copy.trace)).toBeNull();
  expect(resultInfo(copy, first.trace).comparison).toMatchObject({ identical: true, beforeWon: true });
  expect(copy.trace.events).toEqual(first.trace.events);
  expect(JSON.stringify(doc)).toBe(original);
});

it("移动并旋转整关、改名和倒排实体后仍可找到路线", async () => {
  const doc = scene();
  doc.objects.reverse().forEach((o, i) => {
    const [x, y, z] = o.position;
    o.id = "part_" + i;
    o.position = [z + 12, y, -x + 4];
    o.rotation[1] += 90;
  });
  expect(resultInfo(await runPlaytest(doc, auto))).toMatchObject({ won: true, falls: 0, collected: 3 });
});

it("将跳跃改为零能定位到第一处偏离，撤销后恢复，不悄悄换对照", async () => {
  const doc = scene();
  const review = new PlayReview();
  const run = (d: SceneDoc) => review.run(d, replay, "user", () => {});
  const baseline = await review.run(doc, auto, "user", () => {});
  expect(baseline.won).toBe(true);
  const reference = review.reference!;
  const change = { ...doc, rules: { ...defaultRules, jump: 0 } };
  expect(review.stale(change)).toBe(true);
  const report = await run(change);
  expect(report.won).toBe(false);
  expect(report.firstIncident?.kind).toBe("fall");
  expect(report.firstIncident?.lastGround?.support).toBeTruthy();
  expect(report.firstIncident?.lastGround?.tick).toBeLessThan(report.firstIncident!.tick);
  expect(report.comparison?.firstDifference?.tick).toBe(reference.events.find((e) => e.kind === "jump")!.tick);
  expect(report.comparison?.firstDifference?.before).not.toEqual(report.comparison?.firstDifference?.after);
  expect(review.stale(change)).toBe(false);
  expect(review.reference).toBe(reference);
  const undo = await run(doc);
  expect(undo.comparison?.identical).toBe(true);
  expect(undo.won).toBe(true);
});

it("实玩以物理步记录，短帧上的跳跃按键和后续松开可以精确复现", async () => {
  const doc = scene();
  let sim: Simulation;
  let trace: PlayTrace;
  sim = await createPhysics(doc, (x, z, jump) => recordTick(trace, x, z, jump, sim.state()));
  try {
    trace = startTrace(doc, "manual", sim.state());
    sim.step(0.2, 0, -1, false);
    sim.step(0.001, 0, -1, true);
    sim.step(0.025, 0, -1, false);
    sim.step(0.125, 1, -1, false);
    sim.step(0.125, 0, 0, false);
    expect(trace.events.find((e) => e.kind === "jump")?.tick).toBe(25);
    expect(trace.inputs).toHaveLength(4);
    expect(lastState(trace)).toEqual(sim.state());
    const again = await runPlaytest(doc, replay, { reference: trace });
    expect(compareTrace(trace, again.trace)).toBeNull();
  } finally {
    sim.dispose();
  }
});

it("避免把无目标、限时失败、途径未知和已通关混为一谈", async () => {
  const doc = scene(2);
  const clock = validate({ ...doc, rules: { ...defaultRules, timeLimit: 5 } });
  const loss = await runPlaytest(clock, { mode: "route", inputs: [{ x: 0, z: 0, ticks: HZ * 6 }] });
  expect(resultInfo(loss)).toMatchObject({ outcome: "timeout", ticks: HZ * 5, timedOut: true, won: false });
  doc.objects.find((o) => o.role === "goal")!.position = [100, 2, 0];
  expect(resultInfo(await runPlaytest(doc, auto))).toMatchObject({ outcome: "no-route", won: false });
  doc.objects = doc.objects.filter((o) => o.role !== "goal");
  expect(resultInfo(await runPlaytest(doc, auto))).toMatchObject({ outcome: "explore", won: false });
  doc.objects = doc.objects.filter((o) => o.role !== "player");
  await expect(runPlaytest(doc, auto)).rejects.toThrow(/玩家/);
});

it("输入有类型和长度限制，取消、预算耗尽和缺少对照分别处理", async () => {
  const doc = scene();
  const valid = { x: 0, z: -1, ticks: 1 };
  for (const item of [
    [],
    [null],
    Array(81).fill(valid),
    [{ ...valid, ticks: 0 }],
    [{ ...valid, ticks: 1.5 }],
    [{ ...valid, x: Infinity }],
    [{ ...valid, jump: 1 }],
    [{ ...valid, y: 2 }],
    [{ ...valid, ticks: MAX_TICKS }, valid],
  ])
    expect(() => checkInputs(item)).toThrow();
  expect(checkInputs([{ ...valid, ticks: MAX_TICKS }])).toHaveLength(1);
  await expect(runPlaytest(doc, replay)).rejects.toThrow(/对照/);
  const ac = new AbortController();
  ac.abort();
  await expect(runPlaytest(doc, auto, { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
  const out = await runPlaytest(doc, auto, { budgetMs: 0 });
  expect(out.trace.truncated).toBe(true);
  expect(out.outcome).toBe("limit");
  expect(() => new PlayReview().remember(out.trace)).toThrow();
  const review = new PlayReview();
  const pending = review.run(doc, auto, "agent", () => {});
  review.stop(true);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(review.result).toBeUndefined();
  expect(review.reference).toBeUndefined();
});

it("只让 Agent 复用同条件完整报告，主动重跑、手动操作和改动玩法均重新计算", async () => {
  const doc = scene(2),
    review = new PlayReview();
  const run = (d: SceneDoc) => review.run(d, auto, "agent", () => {});
  expect((await run(doc)).reused).toBe(false);
  const initial = review.result;
  const paint = structuredClone(doc);
  paint.objects[0].color = "#efefef";
  expect((await run(paint)).reused).toBe(true);
  expect(review.result).toBe(initial);
  expect((await review.run(doc, { ...auto, rerun: true }, "agent", () => {})).reused).toBe(false);
  expect(review.result).not.toBe(initial);
  expect((await review.run(doc, auto, "user", () => {})).reused).toBe(false);
  expect((await run({ ...doc, rules: { ...defaultRules, speed: 4 } })).reused).toBe(false);
  expect((await review.run(doc, replay, "agent", () => {})).reused).toBe(false);
  expect((await review.run(doc, replay, "agent", () => {})).reused).toBe(true);
  review.remember(review.result!.trace);
  expect((await review.run(doc, replay, "agent", () => {})).reused).toBe(false);
  review.result!.trace.truncated = true;
  expect((await review.run(doc, replay, "agent", () => {})).reused).toBe(false);
});

it("导出的长路线能在新会话载入。只读取输入，重新核实结果，并保留 Agent 的段数限制", async () => {
  const doc = scene();
  const first = await runPlaytest(doc, auto);
  const saved = { version: 1, report: { ...resultInfo(first), won: false }, inputs: first.trace.inputs };
  expect(saved.inputs.length).toBeGreaterThan(80);
  const inputs = readRecording(JSON.stringify(saved));
  const request = { mode: "route" as const, inputs };
  const after = new PlayReview();
  await expect(after.run(doc, request, "agent", () => {})).rejects.toThrow(/80/);
  const fresh = await after.run(doc, request, "user", () => {});
  expect(fresh.won).toBe(true);
  expect(compareTrace(first.trace, after.result!.trace)).toBeNull();
  const change = { ...doc, rules: { ...defaultRules, jump: 0 } };
  expect((await after.run(change, request, "user", () => {})).won).toBe(false);
  for (const invalid of [
    null,
    {},
    { ...saved, version: 2 },
    { ...saved, report: { ...saved.report, simulatedHz: 60 } },
    { ...saved, inputs: inputs.slice(1) },
    { ...saved, inputs: [{ ...inputs[0], extra: "ignore" }] },
  ])
    expect(() => readRecording(JSON.stringify(invalid))).toThrow();
  expect(() => readRecording("{")).toThrow();
});

it("只在玩法变化后复测，合并连续更改，并允许停用", async () => {
  const doc = scene(2);
  const review = new PlayReview();
  await review.run(doc, auto, "user", () => {});
  const paint = structuredClone(doc);
  paint.title = "换名字";
  paint.objects[0].color = "#aa1111";
  expect(physicsKey(doc)).toEqual(physicsKey(paint));
  const faster = { ...doc, rules: { ...defaultRules, speed: 7 } };
  const callback = vi.fn();
  vi.useFakeTimers();
  try {
    review.schedule(paint, callback);
    vi.advanceTimersByTime(900);
    expect(callback).not.toHaveBeenCalled();
    review.schedule(faster, callback);
    vi.advanceTimersByTime(400);
    review.schedule(faster, callback);
    vi.advanceTimersByTime(500);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(callback).toHaveBeenCalledTimes(1);
    review.autoRepeat = false;
    review.schedule(faster, callback);
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
