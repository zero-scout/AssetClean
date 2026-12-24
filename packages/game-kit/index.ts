import raw from "./models.json" with { type: "json" };

export const worlds = ["forest", "space", "city", "ruins"] as const;
export const layouts = ["islands", "road", "maze"] as const;
export const goals = ["collect", "race", "explore"] as const;
export const levels = ["easy", "normal", "hard"] as const;
export type World = (typeof worlds)[number];
export type Layout = (typeof layouts)[number];
export type Goal = (typeof goals)[number];
export type Level = (typeof levels)[number];
export const themeName = { forest: "风车山谷", space: "月面基地", city: "海港街区", ruins: "失落地宫" };
export const shapeName = { islands: "浮岛跳跃", road: "街道穿行", maze: "迷宫寻路" };
export const goalName = { collect: "收集晶石", race: "抵达终点", explore: "自由探索" };
export const levelName = { easy: "轻松", normal: "标准", hard: "挑战" };
export const category = { architecture: "建筑", nature: "自然", vehicle: "载具", item: "道具" };
export type Vector = [number, number, number];
export type KitAsset = {
  id: string;
  label: string;
  type: keyof typeof category;
  scale: Vector;
  hash: string;
  world: World;
  index: number;
};
export const catalog: KitAsset[] = raw.map((m, index) => ({
  ...m,
  index,
  world: m.id.split(".")[0] as World,
  scale: m.scale as Vector,
  type: m.type as keyof typeof category,
}));
export const byName = new Map(catalog.map((m) => [m.id, m]));
export const byHash = new Map(catalog.map((m) => [m.hash, m]));

export function modelCredit(hashes: Iterable<string>) {
  for (const hash of hashes) {
    if (byHash.has(hash)) {
      return "KayKit models by Kay Lousberg (CC0 1.0)\nhttps://github.com/KayKit-Game-Assets\nhttps://creativecommons.org/publicdomain/zero/1.0/";
    }
  }
  return "";
}
const tags: Record<World, string> = {
  forest: "村庄 田园 农场 中世纪 小镇 森林",
  space: "太空 科幻 星际 宇宙 月球",
  city: "现代 城市 小镇 都市",
  ruins: "城堡 遗迹 迷宫 地下城 探险",
};
export function findAssets(query = "", world?: World) {
  const words = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  const candidates = catalog.filter((m) => !world || m.world === world);
  const names = (m: KitAsset) => [m.id, m.label, m.type, category[m.type]].join(" ");
  const direct = candidates.filter((m) => words.every((w) => names(m).includes(w)));
  if (direct.length) return direct;
  return candidates.filter((m) => {
    const entry = [names(m), themeName[m.world], tags[m.world]].join(" ");
    return words.every((w) => entry.includes(w));
  });
}
export type Blueprint = {
  world: World;
  layout: Layout;
  goal: Goal;
  count: number;
  level: Level;
  timeLimit: number;
  seed: number;
  checkpoints: boolean;
  title: string;
};
export type Design = Partial<Blueprint> & Pick<Blueprint, "world">;
export type KitAction =
  | { type: "build"; spec: Design }
  | { type: "swap"; id: string; key: string }
  | {
      type: "place";
      id: string;
      key: string;
      at: Vector;
      yaw?: number;
      size?: number;
      role?: "prop" | "solid" | "pickup";
    };

export const starts: Record<World, Blueprint> = {
  forest: {
    world: "forest",
    layout: "islands",
    goal: "collect",
    count: 4,
    level: "easy",
    timeLimit: 0,
    seed: 37,
    checkpoints: true,
    title: "风车岛来信",
  },
  space: {
    world: "space",
    layout: "islands",
    goal: "race",
    count: 6,
    level: "normal",
    timeLimit: 45,
    seed: 68,
    checkpoints: false,
    title: "月面接力",
  },
  city: {
    world: "city",
    layout: "road",
    goal: "collect",
    count: 5,
    level: "normal",
    timeLimit: 60,
    seed: 812,
    checkpoints: true,
    title: "港湾快递",
  },
  ruins: {
    world: "ruins",
    layout: "maze",
    goal: "collect",
    count: 4,
    level: "normal",
    timeLimit: 0,
    seed: 117,
    checkpoints: true,
    title: "遗迹寻光",
  },
};
export function design(input: Design): Blueprint {
  if (!input || typeof input !== "object" || !worlds.includes(input.world)) throw Error("请选择有效的场景主题");
  const base = starts[input.world];
  if (Object.keys(input).some((k) => !Object.hasOwn(base, k))) throw Error("未知的关卡字段");
  const d = { ...base, ...input };
  if (!layouts.includes(d.layout) || !goals.includes(d.goal) || !levels.includes(d.level))
    throw Error("无效的地形、目标或难度");
  if (!Number.isInteger(d.count) || d.count < 1 || d.count > 8) throw Error("关卡长度为 1 到 8 段");
  if (!Number.isInteger(d.seed) || d.seed < 1 || d.seed > 999999) throw Error("地图编号为 1 到 999999 的整数");
  if (!Number.isInteger(d.timeLimit) || (d.timeLimit !== 0 && (d.timeLimit < 5 || d.timeLimit > 600)))
    throw Error("限时为 5 到 600 秒，0 表示不限时");
  if (typeof d.title !== "string" || !d.title.trim() || d.title.length > 80 || typeof d.checkpoints !== "boolean")
    throw Error("标题或复活规则无效");
  if (d.goal === "explore") d.timeLimit = 0;
  if (d.goal !== "collect") d.checkpoints = false;
  return { ...d, title: d.title.trim() };
}
