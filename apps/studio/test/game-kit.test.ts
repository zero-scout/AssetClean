import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  byHash,
  byName,
  catalog,
  worlds,
  layouts,
  levels,
  goals,
  starts,
  findAssets,
  design,
} from "../../../packages/game-kit";
import { assemble, editProject, makeAsset } from "../src/scene3d/kits/assemble";
import { parseBrief } from "../src/scene3d/kits/brief";
import { blankProject, audit, validate } from "../src/scene3d/model";
import { checkGlb } from "../src/scene3d/assets";
import { createPhysics } from "../src/scene3d/physics";
import { runPlaytest } from "../src/scene3d/playtest";
import { compareTrace, lastState } from "../src/scene3d/playtrace";
import { physicsKey } from "../src/scene3d/play-review";

describe("快速搭建与可复用素材", () => {
  it("每个模型都有唯一、可校验的本地文件，区分名称和主题", () => {
    expect(byName.size).toBe(catalog.length);
    expect(byHash.size).toBe(catalog.length);
    expect(catalog.length).toBeGreaterThanOrEqual(66);
    for (const item of catalog) {
      expect(item.id).toMatch(/^[a-z]+\.[a-z0-9_-]+$/);
      const bytes = readFileSync(new URL("../public/game-lab/kay/" + item.id + ".glb", import.meta.url));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(item.hash);
      checkGlb(new Uint8Array(bytes).buffer);
      expect(item.scale.every((n) => Number.isFinite(n) && n > 0)).toBe(true);
    }
    expect(findAssets("风车").map((m) => m.id)).toEqual(["forest.mill"]);
    expect(findAssets("太空")).toEqual(findAssets("", "space"));
    expect(findAssets("载具", "city").length).toBeGreaterThan(1);
    expect(findAssets("CITY.TAXI")[0]?.id).toBe("city.taxi");
    expect(findAssets("https://example.invalid")).toEqual([]);
  });
  it("本地识别只填入支持的字段，非法参数不会隐式应用", () => {
    const input = "《雪夜》太空迷宫，收集 5 颗晶石，限时 60 秒，种子 19";
    expect(parseBrief(input, starts.forest)).toMatchObject({
      title: "雪夜",
      world: "space",
      layout: "maze",
      goal: "collect",
      count: 5,
      timeLimit: 60,
      seed: 19,
      checkpoints: true,
    });
    expect(parseBrief("城市赛道，不要收集，1分钟", starts.forest)).toMatchObject({
      world: "city",
      layout: "road",
      goal: "race",
      checkpoints: false,
      timeLimit: 60,
    });
    expect(parseBrief("探索月球，困难", starts.city)).toMatchObject({
      goal: "explore",
      timeLimit: 0,
      level: "hard",
    });
    expect(parseBrief("轻松，收集三颗宝石，不限时", starts.city)).toMatchObject({
      count: 3,
      level: "easy",
      timeLimit: 0,
    });
    expect(parseBrief("《Blue Run》收集 6 枚晶石，不要限时，开启复活点", starts.space)).toMatchObject({
      title: "Blue Run",
      count: 6,
      timeLimit: 0,
      checkpoints: true,
    });
    expect(() => parseBrief("任意请求", starts.city)).toThrow();
    expect(() => parseBrief("收集 98 颗宝石", starts.city)).toThrow();
    expect(() => design({ ...starts.city, seed: 1.25 })).toThrow();
    expect(() => design({ ...starts.forest, timeLimit: 2 })).toThrow();
  });
  it("所有主题、路线、目标与难度组合均可编辑，无悬空引用，地图编号可复现", () => {
    for (const world of worlds)
      for (const layout of layouts)
        for (const goal of goals)
          for (const level of levels) {
            const spec = { world, layout, goal, level, count: 8, seed: 641 };
            const game = assemble(spec);
            expect(assemble(spec)).toEqual(game);
            expect(game.objects.length).toBeLessThanOrEqual(200);
            expect(game.objects.filter((e) => e.role === "player")).toHaveLength(1);
            expect(game.objects.filter((e) => e.role === "pickup")).toHaveLength(goal === "collect" ? 8 : 0);
            expect(game.objects.filter((e) => e.role === "goal")).toHaveLength(goal === "explore" ? 0 : 1);
            expect(game.objects.filter((e) => e.kind === "glb").every((e) => byHash.has(e.asset!))).toBe(true);
            expect(audit(game)).toEqual([]);
            expect(validate(JSON.parse(JSON.stringify(game)))).toEqual(game);
          }
    expect(assemble({ ...starts.ruins, seed: 376 }).objects).not.toEqual(assemble(starts.ruins).objects);
  });
  it("一条搭建动作只作用于空项目，批量放置原子化，坐标按底部中心换算", () => {
    const blank = blankProject();
    const build = { type: "build" as const, spec: { world: "city" as const } };
    const made = editProject(blank, [build], true);
    expect(made.affected).toHaveLength(made.next.objects.length);
    expect(blank.objects).toEqual([]);
    expect(() => editProject(made.next, [build], true)).toThrow(/保留/);
    const p = {
      type: "place" as const,
      id: "first",
      key: "city.taxi",
      at: [5, 2, -1] as [number, number, number],
      size: 1.5,
      yaw: 60,
    };
    const before = JSON.stringify(made.next);
    const result = editProject(made.next, [p, { ...p, id: "second", role: "solid" }], true);
    const placed = result.next.objects.find((e) => e.id === "first")!;
    expect(placed.position[1] - placed.scale[1] / 2).toBeCloseTo(2, 2);
    expect(placed.rotation[1]).toBe(60);
    expect(Math.max(...placed.scale)).toBeCloseTo(1.5);
    expect(placed.asset).toBe(byName.get(p.key)!.hash);
    expect(() => makeAsset({ ...p, key: "file:///abc.glb" })).toThrow();
    expect(() => editProject(made.next, [p, { ...p, id: "bad", key: "unknown" }], true)).toThrow();
    expect(() => editProject(made.next, [p, p], true)).toThrow();
    expect(() => editProject(made.next, [p, { type: "project", patch: { title: "oops" } }], true)).toThrow();
    expect(JSON.stringify(made.next)).toBe(before);
  });
  it("多处换外观保留位置、朝向、分组和玩法，冲突时整批不改", () => {
    const doc = assemble(starts.forest);
    const original = doc.objects.find((o) => o.kind === "glb")!;
    const change = { type: "swap" as const, id: original.id, key: "city.taxi" };
    const previous = JSON.stringify(doc);
    const output = editProject(doc, [change], true);
    const current = output.next.objects.find((o) => o.id === original.id)!;
    expect(current.asset).toEqual(byName.get("city.taxi")!.hash);
    expect(current.groupId).toBe(original.groupId);
    expect(current.rotation).toEqual(original.rotation);
    expect(Math.max(...current.scale)).toBeCloseTo(Math.max(...original.scale), 3);
    expect(current.position[1] - current.scale[1] / 2).toBeCloseTo(original.position[1] - original.scale[1] / 2, 2);
    expect(physicsKey(output.next)).toEqual(physicsKey(doc));
    for (const bad of [
      change,
      { ...change, id: "player" },
      { ...change, id: "exit" },
      { ...change, id: "absent" },
      { ...change, id: "floor-0" },
    ])
      expect(() => editProject(doc, [change, bad], true)).toThrow();
    expect(() => editProject(doc, [{ ...change, key: "../arbitrary.glb" }], true)).toThrow();
    for (const extra of [{ hidden: true }, { locked: true }]) {
      const blocked = { ...doc, objects: doc.objects.map((o) => (o.id === original.id ? { ...o, ...extra } : o)) };
      expect(() => editProject(blocked, [change], true)).toThrow();
    }
    expect(JSON.stringify(doc)).toBe(previous);
  });
  for (const world of worlds)
    it(
      world + " 预设通过物理试玩，回放输入逐步一致",
      async () => {
        const scene = assemble(starts[world]);
        const run = await runPlaytest(scene, { mode: "auto" }, { budgetMs: 30000 });
        expect(lastState(run.trace)).toMatchObject({ won: true, falls: 0 });
        const replay = await runPlaytest(scene, { mode: "replay" }, { reference: run.trace, budgetMs: 30000 });
        expect(compareTrace(run.trace, replay.trace)).toBeNull();
      },
      45000,
    );
  it("拾取后离开平台跌落会回到已落地的检查点，关闭后回到原点", async () => {
    const base = assemble(starts.forest);
    const scene = {
      ...base,
      objects: base.objects
        .filter((o) => o.role === "player" || o.id === "floor-0" || o.role === "pickup")
        .slice(0, 3),
    };
    const player = scene.objects.find((o) => o.role === "player")!,
      coin = scene.objects.find((o) => o.role === "pickup")!;
    coin.position = [player.position[0] + 1.9, player.position[1], player.position[2]];
    const before = physicsKey(scene);
    for (const enabled of [true, false]) {
      scene.rules = { ...scene.rules!, checkpoints: enabled };
      const sim = await createPhysics(scene);
      try {
        for (let i = 0; i < 480 && !sim.state().falls; i++) sim.step(1 / 120, 1, 0, false);
        const end = sim.state();
        expect(end.falls).toBe(1);
        expect(end.collected).toEqual([coin.id]);
        expect(end.checkpoint).toBe(enabled ? coin.id : undefined);
        if (enabled) expect(end.position[0]).toBeGreaterThan(player.position[0] + 0.2);
        else expect(end.position[0]).toBeCloseTo(player.position[0]);
      } finally {
        sim.dispose();
      }
    }
    expect(before).not.toEqual(physicsKey(scene));
  }, 15000);
});
