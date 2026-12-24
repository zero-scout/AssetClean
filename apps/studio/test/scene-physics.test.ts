import { expect, it } from "vitest";
import { createPhysics, type Simulation } from "../src/scene3d/physics";
import { audit, defaultRules, validate } from "../src/scene3d/model";
import { templates } from "../src/scene3d/worlds";

function move(sim: Simulation, x: number, z: number, ms: number, jumpAfter?: number) {
  const frames = Math.round((ms * 60) / 1000);
  for (let i = 0; i < frames; i++) sim.step(1 / 60, x, z, i === jumpAfter);
  sim.step(0.2, 0, 0, false);
  return sim.state();
}

it("云海遗迹可以依次跳上四个落脚点，收集全部晶石后通关，试玩不污染原场景", async () => {
  const doc = validate(templates[0]);
  const original = JSON.stringify(doc);
  expect(audit(doc)).toEqual([]);
  const sim = await createPhysics(doc);
  try {
    for (const [i, [x, z, ms]] of [
      [0, -1, 990],
      [1, 0, 930],
      [1, 0, 880],
      [0, -1, 1100],
    ].entries()) {
      const state = move(sim, x, z, ms, 13);
      expect(state.collected).toHaveLength(Math.min(i + 1, 3));
      expect(state.grounded).toBe(true);
      expect(state.falls).toBe(0);
      expect(state.won).toBe(i === 3);
    }
    const final = sim.state();
    move(sim, 0, 1, 900);
    expect(sim.state()).toEqual(final);
    expect(JSON.stringify(doc)).toBe(original);
  } finally {
    sim.dispose();
  }
});

it("星港迷阵通过地面路线收集三枚晶石，并验证碰撞墙阻挡玩家", async () => {
  const doc = validate(templates[1]);
  const wallTest = await createPhysics(doc);
  try {
    const state = move(wallTest, 1, 0, 1000);
    expect(state.position[0]).toBeGreaterThan(-5);
    expect(state.position[0]).toBeLessThan(-4.68);
  } finally {
    wallTest.dispose();
  }
  const sim = await createPhysics(doc);
  try {
    const route = [
      [0, -1, 2000],
      [1, 0, 780],
      [0, 1, 2000],
      [1, 0, 440],
      [0, -1, 2100],
      [1, 0, 760],
      [0, 1, 2100],
      [1, 0, 540],
      [0, -1, 2100],
    ];
    for (const [x, z, ms] of route) move(sim, x, z, ms);
    expect(sim.state()).toMatchObject({ won: true, falls: 0, nearGoal: true, total: 3 });
    expect(sim.state().collected).toHaveLength(3);
  } finally {
    sim.dispose();
  }
});

it("支持掉落重生、无终点自由探索、动态刚体和释放后安全停止", async () => {
  const doc = structuredClone(templates[2]);
  doc.objects = doc.objects.filter((o) => o.role !== "goal");
  doc.objects.push({
    id: "sphere",
    name: "蓝球",
    kind: "ball",
    role: "dynamic",
    position: [-2, 4, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    color: "#0033dd",
  });
  const sim = await createPhysics(doc);
  try {
    const state = move(sim, 0, -1, 2550);
    expect(state.falls).toBe(1);
    expect(state.won).toBe(false);
    expect(state.position[2]).toBeGreaterThan(0.3);
    expect(sim.pose("sphere")!.position[1]).toBeCloseTo(0.5, 1);
    state.collected.length = 0;
    expect(sim.state().collected).toHaveLength(1);
  } finally {
    sim.dispose();
  }
  sim.dispose();
  expect(sim.pose("sphere")).toBeUndefined();
});

it("缺少可见玩家或地面时有可操作的错误提示，收集条件不满足不能通关", async () => {
  const doc = structuredClone(templates[2]);
  await expect(createPhysics({ ...doc, objects: [] })).rejects.toThrow("玩家");
  await expect(createPhysics({ ...doc, objects: doc.objects.filter((o) => o.role !== "solid") })).rejects.toThrow(
    "地面",
  );
  doc.objects.find((o) => o.role === "pickup")!.position[0] = 4;
  const sim = await createPhysics(doc);
  try {
    expect(move(sim, 0, -1, 1400)).toMatchObject({ won: false, nearGoal: true, total: 1, collected: [] });
  } finally {
    sim.dispose();
  }
});

it("竞速无需收集，探索到达终点也能继续移动", async () => {
  const doc = structuredClone(templates[2]);
  doc.objects.find((o) => o.role === "pickup")!.position[0] = 4;
  for (const goalMode of ["race", "explore"] as const) {
    const sim = await createPhysics({ ...doc, rules: { ...defaultRules, goalMode } });
    try {
      const state = move(sim, 0, -1, 1400);
      expect(state).toMatchObject({ won: goalMode === "race", timedOut: false, nearGoal: true, collected: [] });
      const after = move(sim, 0, 1, 600);
      if (goalMode === "explore") expect(after.nearGoal).toBe(false);
      else expect(after).toEqual(state);
    } finally {
      sim.dispose();
    }
  }
});

it("时间耗尽时固定状态，重建后计时归零，默认无限时", async () => {
  const doc = { ...templates[2], rules: { ...defaultRules, timeLimit: 5 } };
  const sim = await createPhysics(doc);
  try {
    for (let i = 0; i < 19; i++) sim.step(0.25, 0, 0, false);
    expect(sim.state()).toMatchObject({ time: 4.75, timedOut: false });
    sim.step(0.25, 0, 0, false);
    const end = sim.state();
    expect(end).toMatchObject({ time: 5, won: false, timedOut: true });
    expect(move(sim, 0, -1, 1800, 0)).toEqual(end);
  } finally {
    sim.dispose();
  }
  const restarted = await createPhysics(doc);
  expect(restarted.state()).toMatchObject({ timedOut: false, time: 0 });
  restarted.dispose();
  const unlimited = await createPhysics(templates[2]);
  try {
    expect(move(unlimited, 0, 0, 5100).timedOut).toBe(false);
  } finally {
    unlimited.dispose();
  }
});

it("按项目分别设置速度、跳跃初速和重力，支持禁跳", async () => {
  const sample = async (speed: number, jump: number, gravity: number) => {
    const sim = await createPhysics({ ...templates[2], rules: { ...defaultRules, speed, jump, gravity } });
    try {
      sim.step(0.25, 1, 0, true);
      return sim.state().position;
    } finally {
      sim.dispose();
    }
  };
  const slow = await sample(2, 0, 24);
  const fast = await sample(9, 8, 24);
  const higher = await sample(9, 12, 24);
  const lighter = await sample(9, 8, 9);
  expect(slow[1]).toBeCloseTo(0.765, 1);
  expect(fast[0]).toBeGreaterThan(slow[0] + 0.5);
  expect(fast[1]).toBeGreaterThan(slow[1] + 0.5);
  expect(higher[1]).toBeGreaterThan(fast[1] + 0.8);
  expect(lighter[1]).toBeGreaterThan(fast[1] + 0.3);
});
