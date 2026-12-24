import { byName, design, type World, type KitAction, type Design } from "../../../../../packages/game-kit";
import { validate, editScene, type SceneDoc, type Vec, type Entity, type SceneAction } from "../model";
import { createNoise2D } from "./vendor/noise";
import { ellerMaze } from "./vendor/maze";

export type StudioAction = SceneAction | KitAction;
const r = (n: number) => +n.toFixed(3);
const vec = (x: number, y: number, z: number): Vec => [r(x), r(y), r(z)];
function sequence(seed: number) {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

type Placed = Extract<KitAction, { type: "place" }>;
export function makeAsset(a: Placed): Entity {
  const m = byName.get(a.key);
  if (!m) throw Error("未找到该素材，请从素材库选择");
  if (
    !Array.isArray(a.at) ||
    a.at.length !== 3 ||
    !a.at.every(Number.isFinite) ||
    (a.role !== undefined && !["prop", "solid", "pickup"].includes(a.role))
  )
    throw Error("素材位置或用途无效");
  const size = a.size ?? Math.max(...m.scale);
  if (!Number.isFinite(size) || size < 0.15 || size > 20) throw Error("素材尺寸需在 0.15 至 20 米之间");
  const [x, y, z] = a.at;
  const scale = m.scale.map((n) => Math.max(0.01, r((size * n) / Math.max(...m.scale)))) as Vec;
  return {
    id: a.id,
    name: m.label,
    role: a.role ?? "prop",
    kind: "glb",
    asset: m.hash,
    position: vec(x, y + scale[1] / 2, z),
    scale,
    rotation: [0, a.yaw ?? 0, 0],
    color: "#ffffff",
  };
}

const palette: Record<
  World,
  {
    env: SceneDoc["theme"];
    ground: string;
    edge: string;
    line: string;
    gem: string;
    gate: string;
    major: string[];
    minor: string[];
  }
> = {
  forest: {
    env: "sky",
    ground: "#8fcb55",
    edge: "#648b3f",
    line: "#ffe1a1",
    gem: "#ffb21b",
    gate: "#56f3ed",
    major: ["mill", "lodge", "market", "hut", "tower", "castle"],
    minor: ["pine", "pines", "stone", "oak", "oaks", "flag"],
  },
  space: {
    env: "dusk",
    ground: "#375372",
    edge: "#304158",
    line: "#74dfef",
    gem: "#ffbf34",
    gate: "#ff7738",
    major: ["lander", "garage", "base", "rig", "dome", "turbine"],
    minor: ["rock", "tank", "crate", "beacon", "ridge", "solar"],
  },
  city: {
    env: "sky",
    ground: "#849ba5",
    edge: "#4c5b68",
    line: "#ffe1a0",
    gem: "#ffab21",
    gate: "#36e4fa",
    major: ["arcade", "block", "shop", "cafe", "hotel", "office", "loft"],
    minor: ["hedge", "bench", "lamp", "taxi", "sedan", "hatch"],
  },
  ruins: {
    env: "dusk",
    ground: "#545075",
    edge: "#625572",
    line: "#df9a52",
    gem: "#ffc832",
    gate: "#52f5d7",
    major: ["arch", "column", "window", "corner", "red", "blue"],
    minor: ["barrel", "chest", "torch", "bottle", "crates", "coins"],
  },
};

export function assemble(spec: Design): SceneDoc {
  const d = design(spec),
    pal = palette[d.world],
    random = sequence(d.seed),
    noise = createNoise2D(random);
  const difficulty = { easy: 0, normal: 1, hard: 2 }[d.level];
  const objects: Entity[] = [];
  const N = d.count,
    collect = d.goal === "collect",
    explore = d.goal === "explore";
  const at = (
    id: string,
    name: string,
    kind: Entity["kind"],
    role: Entity["role"],
    position: Vec,
    scale: Vec,
    color: string,
    groupId?: string,
    yaw = 0,
  ) => {
    objects.push({
      id,
      name,
      kind,
      role,
      position,
      scale,
      color,
      rotation: [0, yaw, 0],
      ...(groupId ? { groupId } : {}),
    });
  };
  const start = (x: number, y: number, z: number) =>
    at("player", "探险家", "hero", "player", vec(x, y + 0.765, z), [0.8, 1.5, 0.8], "#f25242");
  const pickup = (i: number, x: number, y: number, z: number, groupId: string) => {
    if (collect)
      at("gem-" + i, "晶石 " + i, "crystal", "pickup", vec(x, y + 0.87, z), [0.92, 1.24, 0.92], pal.gem, groupId);
  };
  const finish = (x: number, y: number, z: number, groupId: string, yaw = 0) => {
    if (!explore)
      at("exit", "终点传送门", "gate", "goal", vec(x, y + 1.5, z), [2.96, 3, 1], pal.gate, groupId, yaw);
  };
  let serial = 0;
  const prop = (name: string, x: number, y: number, z: number, size: number, yaw: number, groupId: string) => {
    const e = makeAsset({
      type: "place",
      id: "detail-" + ++serial,
      key: d.world + "." + name,
      at: vec(x, y, z),
      size,
      yaw: r(yaw),
    });
    objects.push({ ...e, groupId });
  };
  const pick = (items: string[]) => items[Math.floor(random() * items.length)];
  const marker = (x: number, y: number, z: number, groupId: string) => {
    at("mark-" + ++serial, "地面路标", "box", "prop", vec(x, y, z), [0.22, 0.025, 0.95], pal.line, groupId);
  };
  if (d.layout === "islands") {
    // The path alternates terraces with short traversals; leave both approach edges clear.
    const step = [4.75, 5.05, 5.35][difficulty],
      side = random() > 0.5 ? 1 : -1,
      row = N > 4 ? 3 : 2;
    const coords: Array<[number, number, number]> = [];
    let col = 0,
      depth = 0,
      direction = side;
    for (let i = 0; i < N + 2; i++) {
      if (i > 0) {
        if ((i - 1) % row === 0) {
          depth++;
          direction *= -1;
        } else col += direction;
      }
      coords.push(vec(col * step, i === 0 ? 0 : 0.16 * i + noise(i * 0.34, d.seed % 13) * 0.32, -depth * step));
    }
    const cx = (Math.max(...coords.map((p) => p[0])) + Math.min(...coords.map((p) => p[0]))) / 2;
    coords.forEach(([xx, y, zz], i) => {
      const x = xx - cx,
        z = zz + (depth * step) / 2,
        g = "stage-" + i;
      const size = i === 0 || i === N + 1 ? 4.8 : 4.05 - difficulty * 0.15;
      at(
        "floor-" + i,
        i === 0 ? "出发岛" : i === N + 1 ? "终点岛" : "浮岛 " + i,
        "island",
        "solid",
        vec(x, y - 0.5, z),
        [size, 1, size],
        pal.ground,
        g,
      );
      if (!i) start(x, y, z);
      else if (i === N + 1) finish(x, y, z, g, coords[i - 1][2] === zz ? 90 : 0);
      else pickup(i, x, y, z, g);
      const corners = [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ];
      const score = ([dx, dz]: number[]) =>
        [coords[i - 1], coords[i + 1]].reduce(
          (a, c) => a + (c ? Math.hypot(xx + dx * 1.4 - c[0], zz + dz * 1.4 - c[2]) : 0),
          0,
        ) -
        dz * 0.75;
      corners.sort((a, b) => score(b) - score(a));
      const [sx, sz] = corners[0],
        k = size * 0.35;
      const feature = i === 0 || i % 3 === 1 || i === N + 1;
      prop(
        feature ? pal.major[i % pal.major.length] : pick(pal.minor),
        x + k * sx,
        y,
        z + k * sz,
        feature ? 2.1 + random() * 0.43 : 1.45,
        -sx * 28,
        g,
      );
      const [u, v] = corners[1];
      prop(pick(pal.minor), x + k * u, y, z + k * v, 0.76 + random() * 0.5, random() * 60, g);
      if (d.goal === "race" && i > 0 && i <= N) {
        at("pad-" + i, "路线标记 " + i, "cylinder", "prop", vec(x, y + 0.019, z), [1.2, 0.04, 1.2], pal.line, g);
      }
    });
  } else if (d.layout === "road") {
    const length = (N + 1) * 4.4 + 7,
      front = (N + 1) * 2.2;
    at("floor", "街道地基", "island", "solid", vec(0, -0.55, 0), vec(15.2, 1.1, length), pal.edge);
    at(
      "street",
      "中央路面",
      "box",
      "prop",
      vec(0, 0.006, 0),
      vec(8.1, 0.018, length - 0.3),
      d.world === "forest" ? "#c1986c" : "#434c61",
    );
    for (const side of [-1, 1]) {
      const g = side === 1 ? "east" : "west";
      at("walk-" + g, "步道", "box", "solid", vec(side * 5.8, 0.15, 0), vec(3.9, 0.3, length - 0.1), pal.ground, g);
      at("curb-" + g, "路沿", "box", "prop", vec(side * 3.83, 0.17, 0), vec(0.12, 0.36, length - 0.3), pal.line, g);
      for (let i = 0; i <= N + 1; i++) {
        const z = front - i * 4.4;
        prop(
          pal.major[(i + (side === 1 ? 3 : 0)) % pal.major.length],
          side * 5.94,
          0.3,
          z,
          3.5 + noise(side * 3, i * 0.25) * 0.85,
          -side * 89,
          g,
        );
        if (i <= N) prop(pick(pal.minor), side * 4.7, 0.31, z - 2.3, 1.25 + random() * 0.55, side * 15, g);
      }
    }
    start(0, 0, front);
    let sign = random() > 0.5 ? -1 : 1;
    for (let i = 1; i <= N; i++) {
      sign *= -1;
      const z = front - i * 4.4,
        g = "sector-" + i,
        reach = 3.6 + difficulty * 0.38;
      at(
        "barrier-" + i,
        "分流台 " + i,
        "box",
        "solid",
        vec(sign * (3.85 - reach / 2), 0.65, z),
        vec(reach, 1.3, 0.8),
        pal.ground,
        g,
      );
      at(
        "stripe-" + i,
        "指路带",
        "box",
        "prop",
        vec(sign * (3.85 - reach / 2), 1.3, z),
        vec(reach - 0.12, 0.05, 0.42),
        pal.line,
        g,
      );
      pickup(i, -sign * 2.05, 0, z, g);
      marker(0, 0.026, z + 2.15, g);
    }
    finish(0, 0, -front, "destination");
  } else {
    const w = N < 4 ? 3 : N < 7 ? 4 : 5,
      h = N < 5 ? 3 : 4;
    const grid = ellerMaze(w * 2 + 1, h * 2 + 1, random),
      unit = [4.6, 4.2, 3.9][difficulty],
      width = w * unit,
      depth = h * unit;
    const px = (i: number) => (i / w) * width - width / 2,
      pz = (i: number) => (i / h) * depth - depth / 2;
    at("floor", "遗迹地板", "island", "solid", vec(0, -0.46, 0), vec(width + 1.3, 0.92, depth + 1.3), pal.ground);
    const wallHeight = [1.28, 1.74, 2.12][difficulty];
    let piece = 0;
    // Merge collinear walls so pathfinding sees a compact set of obstacles.
    function wall(i: number, j: number, length: number, across: boolean) {
      const x = px(i + (across ? length / 2 : 0)),
        z = pz(j + (across ? 0 : length / 2)),
        g = "wallset-" + ++piece;
      const a = across ? length * unit + 0.56 : 0.56,
        b = across ? 0.56 : length * unit + 0.56;
      at(
        "wall-" + piece,
        "迷宫墙 " + piece,
        "box",
        "solid",
        vec(x, wallHeight / 2, z),
        vec(a, wallHeight, b),
        pal.edge,
        g,
      );
      at(
        "trim-" + piece,
        "墙顶石",
        "box",
        "prop",
        vec(x, wallHeight + 0.045, z),
        vec(a + 0.06, 0.09, b + 0.06),
        pal.line,
        g,
      );
      if (length > 1 || piece % 3 === 0) prop(pick(pal.minor), x, wallHeight + 0.09, z, 0.9, random() * 36, g);
    }
    for (let j = 0; j <= h; j++)
      for (let i = 0; i < w; ) {
        const start = i;
        while (i < w && grid[i * 2 + 1][j * 2]) i++;
        if (start === i) i++;
        else wall(start, j, i - start, true);
      }
    for (let i = 0; i <= w; i++)
      for (let j = 0; j < h; ) {
        const start = j;
        while (j < h && grid[i * 2][j * 2 + 1]) j++;
        if (start === j) j++;
        else wall(i, start, j - start, false);
      }
    const queue: [[number, number], ...[number, number][]] = [[0, h - 1]];
    const seen = new Set([w * (h - 1)]);
    for (let k = 0; k < queue.length; k++) {
      const [i, j] = queue[k];
      for (const [dx, dz] of [
        [1, 0],
        [0, -1],
        [-1, 0],
        [0, 1],
      ]) {
        if (grid[2 * i + 1 + dx][2 * j + 1 + dz]) continue;
        const key = i + dx + w * (j + dz);
        if (!seen.has(key)) {
          seen.add(key);
          queue.push([i + dx, j + dz]);
        }
      }
    }
    const point = ([i, j]: number[]) => vec(px(i + 0.5), 0, pz(j + 0.5));
    start(...point(queue[0]));
    for (let i = 1; i <= N; i++)
      pickup(i, ...point(queue[Math.floor((i * (queue.length - 1)) / (N + 1))]), "treasure-" + i);
    finish(...point(queue[queue.length - 1]), "destination");
    for (const side of [-1, 1])
      for (const z of [-1, 1]) {
        prop(
          pal.major[z < 0 ? 0 : 1],
          (side * width) / 2,
          wallHeight + 0.09,
          (z * depth) / 2,
          2.2,
          side * -16,
          "towers",
        );
      }
  }
  const rules = {
    speed: 5.4,
    jump: 9.2,
    gravity: 24,
    timeLimit: d.timeLimit,
    goalMode: d.goal,
    checkpoints: d.checkpoints,
  };
  const objective =
    (d.timeLimit ? d.timeLimit + " 秒内" : "") +
    (collect ? "收集 " + N + " 枚晶石，抵达传送门" : explore ? "自由探索，发现沿途风景" : "沿路线抵达传送门") +
    (d.checkpoints ? "。跌落后从最近的晶石附近继续" : "");
  const camera = {
    mode: "follow" as const,
    distance: d.layout === "maze" ? 14 : 12,
    pitch: d.layout === "maze" ? 64 : 43,
    lead: d.layout === "maze" ? 1 : 2.8,
  };
  return validate({
    title: d.title,
    theme: pal.env,
    recipe: d,
    objective,
    victory: collect ? "晶石收齐，顺利抵达" : "抵达终点",
    camera,
    rules,
    objects,
  });
}
// Public kit IDs resolve to packaged assets only. Untrusted actions never supply URLs or file hashes.
export function editProject(doc: SceneDoc, actions: StudioAction[], agent = false): ReturnType<typeof editScene> {
  const first = actions[0];
  if (first?.type === "build") {
    if (actions.length !== 1) throw Error("搭建关卡须单独提交");
    if (doc.objects.length)
      throw Error("为保留原有修改，只能在空白项目搭建。可让用户新建空白项目，或使用 place 补充素材。");
    const next = assemble(first.spec);
    return { next, affected: next.objects.map((o) => o.id), focus: undefined };
  }
  if (first?.type === "place") {
    if (actions.length > 50 || actions.some((a) => a.type !== "place"))
      throw Error("单次仅可放置 1 到 50 个素材，不与其他动作混合");
    const additions = (actions as Placed[]).map((a) => makeAsset(a));
    return {
      next: validate({ ...doc, objects: [...doc.objects, ...additions] }),
      affected: additions.map((e) => e.id),
      focus: undefined,
    };
  }
  if (first?.type === "swap") {
    if (actions.length > 50 || actions.some((a) => a.type !== "swap")) throw Error("换外观请单独成批提交");
    const updated = new Map<string, Entity>();
    for (const a of actions as Extract<KitAction, { type: "swap" }>[]) {
      const e = doc.objects.find((o) => o.id === a.id);
      if (!e || e.locked || e.hidden || e.role !== "prop") throw Error("仅能替换可见且未锁定的装饰物");
      if (updated.has(e.id)) throw Error("不能重复替换同一对象");
      const replacement = makeAsset({
        type: "place",
        key: a.key,
        id: e.id,
        at: [e.position[0], e.position[1] - e.scale[1] / 2, e.position[2]],
        size: Math.max(...e.scale),
      });
      updated.set(e.id, { ...e, ...replacement, rotation: e.rotation });
    }
    return {
      next: validate({ ...doc, objects: doc.objects.map((o) => updated.get(o.id) ?? o) }),
      affected: [...updated.keys()],
      focus: undefined,
    };
  }
  if (actions.some((a) => a.type === "build" || a.type === "place" || a.type === "swap"))
    throw Error("搭建、放置或替换外观请同类单独执行");
  return editScene(doc, actions as SceneAction[], agent);
}
