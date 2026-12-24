import {
  design,
  starts,
  type Blueprint,
  type World,
  type Layout,
  type Goal,
  type Level,
} from "../../../../../packages/game-kit";

const themes: Record<World, RegExp> = {
  forest: /田园|森林|村庄|风车|中世纪|山谷|树林|forest|village/i,
  space: /太空|月面|月球|星球|宇宙|科幻|星际|基地|space|lunar/i,
  city: /都市|城市|海港|港湾|街区|街道|现代|city|town/i,
  ruins: /地宫|地下城|城堡|古堡|地牢|遗[迹址]|ruins?|dungeon/i,
};
const routes: Record<Layout, RegExp> = {
  maze: /迷宫|寻路|maze/i,
  road: /街道|公路|赛道|大道|平路|road/i,
  islands: /浮[空]?岛|平台跳|跳跃|跑酷|跳[一格]跳|island|platform/i,
};
const targets: Record<Goal, RegExp> = {
  explore: /没有终点|不要终点|探索|漫游|自由行|沙盒|explor/i,
  race: /竞速|冲刺|不用收集|不[要需]?收集|只到终点|赛跑|接力|race/i,
  collect: /收集|搜集|捡|拾取|晶石|宝石|collect/i,
};
const difficulty: Record<Level, RegExp> = {
  easy: /简单|轻松|新手|容易|休闲|easy/i,
  hard: /困难|挑战|高难|硬核|难一点|hard/i,
  normal: /标准|中等|普通|normal/i,
};
function match<T extends string>(text: string, rules: Record<T, RegExp>) {
  return (Object.keys(rules) as T[]).find((k) => rules[k].test(text));
}

// This is a small, local command parser. It never calls a model or executes input.
export function parseBrief(text: string, current: Blueprint) {
  const raw = text.normalize("NFKC");
  const value = raw.toLowerCase();
  const title = /《([^》]{1,80})》/.exec(raw)?.[1]?.trim();
  const world = match(value, themes),
    layout = match(value, routes),
    goal = match(value, targets),
    level = match(value, difficulty);
  const length =
    /(\d+|[一二两三四五六七八九十])\s*(?:[个颗座段枚轮场张块]\s*)?(?:晶石|水晶|宝石|星星|道具|关卡|浮岛|平台|段|关|颗|gems?)/i.exec(
      value,
    )?.[1];
  const digits = length
    ? /\d/.test(length)
      ? Number(length)
      : "一二三四五六七八九十".indexOf(length.replace("两", "二")) + 1
    : undefined;
  const noClock = /不限时|无限时|不计时|不要限时|取消限时|no timer/.test(value);
  const clock = /(\d+)\s*(分钟|分[钟]?|秒钟?|seconds?|s\b)/.exec(value);
  const timeLimit = noClock ? 0 : clock ? +clock[1] * (clock[2].startsWith("分") ? 60 : 1) : undefined;
  const code = /(?:地图编号|种子|seed)\s*#?\s*(\d+)/.exec(value);
  const checkpoint = /复活点|检查点|存档点/.test(value)
    ? !/(?:不要|不设|没有|关闭|禁用)(?:设置|开启|自动)?(?:复活点|检查点|存档点)/.test(value)
    : undefined;
  if (
    !world &&
    !layout &&
    !goal &&
    !level &&
    !title &&
    !digits &&
    !noClock &&
    !clock &&
    !code &&
    checkpoint === undefined
  )
    throw Error("没识别出玩法。试试「太空迷宫，收集 5 颗晶石，限时 60 秒」，也可以直接选下方参数。");
  const base = world && world !== current.world ? starts[world] : current;
  const target = goal ?? base.goal;
  const proposed = {
    ...base,
    title: title || base.title,
    layout: layout ?? base.layout,
    goal: target,
    level: level ?? base.level,
    count: digits ?? base.count,
    seed: code ? +code[1] : base.seed,
    timeLimit: timeLimit ?? base.timeLimit,
    checkpoints: checkpoint ?? (target === "collect" && base.goal !== "collect" ? true : base.checkpoints),
  };
  return design(proposed);
}
