import { groupEdit, type GroupEdit } from "./group-edit";
import type { Blueprint } from "../../../../packages/game-kit";
export type Vec = [number, number, number];
export const kinds = [
  "box",
  "ball",
  "cylinder",
  "cone",
  "island",
  "tree",
  "crystal",
  "gate",
  "hero",
  "ruin",
  "glb",
] as const;
export type Kind = (typeof kinds)[number];
export const roles = ["solid", "prop", "player", "pickup", "goal", "dynamic"] as const;
export type Role = (typeof roles)[number];
export interface Entity {
  id: string;
  name: string;
  kind: Kind;
  role: Role;
  position: Vec;
  rotation: Vec;
  scale: Vec;
  color: string;
  locked?: boolean;
  hidden?: boolean;
  asset?: string;
  groupId?: string;
}
export type Rules = {
  speed: number;
  jump: number;
  gravity: number;
  timeLimit: number;
  goalMode: "collect" | "race" | "explore";
  checkpoints?: boolean;
};
export const defaultRules: Rules = { speed: 5, jump: 8.72, gravity: 24, timeLimit: 0, goalMode: "collect" };
export type CameraRig = {
  mode: "stage" | "follow";
  distance: number;
  pitch: number;
  lead: number;
};
export const defaultCamera: CameraRig = { mode: "stage", distance: 14, pitch: 40, lead: 3 };
export type GameInfo = { title: string; objective?: string; victory?: string };
export interface SceneDoc extends GameInfo {
  /** Starting choices, retained for making a new variation. The editable objects remain authoritative. */
  recipe?: Blueprint;
  rules?: Rules;
  camera?: CameraRig;
  theme: "sky" | "dusk" | "grid";
  objects: Entity[];
}
export type SceneAction =
  | GroupEdit
  | { type: "project"; patch: Partial<GameInfo> }
  | { type: "camera"; patch: Partial<CameraRig> }
  | { type: "play"; clock?: "step" | "realtime" }
  | { type: "rules"; patch: Partial<Rules> }
  | { type: "add"; object: Entity }
  | { type: "update"; id: string; patch: Partial<Omit<Entity, "id" | "asset">> }
  | { type: "remove"; id: string }
  | { type: "focus"; id: string }
  | { type: "environment"; theme: SceneDoc["theme"] }
  | { type: "input"; x: number; z: number; jump: boolean; ms: number }
  | { type: "frame" | "stop" | "undo" | "redo" };

export const roleLabel: Record<Role, string> = {
  player: "玩家",
  pickup: "收集物",
  goal: "终点",
  solid: "固定碰撞体",
  prop: "装饰",
  dynamic: "动态刚体",
};
export const kindLabel: Record<Kind, string> = {
  box: "立方体",
  ball: "球体",
  cylinder: "圆柱",
  cone: "圆锥",
  island: "浮岛",
  tree: "树木",
  crystal: "水晶",
  gate: "传送门",
  hero: "旅人",
  ruin: "遗迹",
  glb: "外部模型",
};
export const newId = () => crypto.randomUUID();
const validId = (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9_.:-]{1,96}$/.test(v);
function vector(value: unknown, min: number, max: number): value is Vec {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max)
  );
}
export const blankProject = (): SceneDoc => ({ title: "未命名游戏", theme: "grid", objects: [] });
export function validate(data: SceneDoc): SceneDoc {
  if (
    !data ||
    typeof data.title !== "string" ||
    !data.title.trim() ||
    data.title.length > 80 ||
    !["sky", "dusk", "grid"].includes(data.theme) ||
    !Array.isArray(data.objects) ||
    data.objects.length > 200
  ) {
    throw new Error("项目格式无效，场景最多支持 200 个对象");
  }
  if (data.objective !== undefined && (typeof data.objective !== "string" || data.objective.length > 160))
    throw Error("玩法说明限 160 字");
  if (data.victory !== undefined && (typeof data.victory !== "string" || data.victory.length > 48))
    throw Error("通关标题限 48 字");
  if (data.camera !== undefined) {
    const c = data.camera;
    if (
      !c ||
      Object.keys(c).some((k) => !Object.hasOwn(defaultCamera, k)) ||
      !["stage", "follow"].includes(c.mode) ||
      ![c.distance, c.pitch, c.lead].every(Number.isFinite) ||
      c.distance < 6 ||
      c.distance > 40 ||
      c.pitch < 18 ||
      c.pitch > 78 ||
      c.lead < 0 ||
      c.lead > 10
    )
      throw Error("镜头设置超出范围");
  }
  if (data.rules !== undefined) {
    const r = data.rules;
    if (
      !r ||
      Object.keys(r).some((k) => !Object.hasOwn(defaultRules, k) && k !== "checkpoints") ||
      (r.checkpoints!==undefined && typeof r.checkpoints!=="boolean") ||
      ![r.speed, r.jump, r.gravity, r.timeLimit].every(Number.isFinite) ||
      r.speed < 1 ||
      r.speed > 12 ||
      r.jump < 0 ||
      r.jump > 18 ||
      r.gravity < 6 ||
      r.gravity > 45 ||
      !Number.isInteger(r.timeLimit) ||
      (r.timeLimit !== 0 && (r.timeLimit < 5 || r.timeLimit > 600)) ||
      !["collect", "race", "explore"].includes(r.goalMode)
    )
      throw Error("游戏规则超出范围");
  }
  const ids = new Set<string>();
  for (const e of data.objects) {
    if (
      !e ||
      !validId(e.id) ||
      (e.groupId !== undefined && !validId(e.groupId)) ||
      ids.has(e.id) ||
      typeof e.name !== "string" ||
      !e.name.trim() ||
      e.name.length > 80 ||
      !kinds.includes(e.kind) ||
      !roles.includes(e.role) ||
      !/^#[a-f0-9]{6}$/i.test(e.color) ||
      !vector(e.position, -1000, 1000) ||
      !vector(e.rotation, -3600, 3600) ||
      !vector(e.scale, 0.01, 100) ||
      (e.kind === "glb" ? !validId(e.asset) : e.asset !== undefined) ||
      [e.locked, e.hidden].some((v) => v !== undefined && typeof v !== "boolean")
    ) {
      throw new Error("对象参数、尺寸或标识无效，请检查 " + (e?.name || "未命名对象"));
    }
    ids.add(e.id);
  }
  return data;
}

// Pure, all-or-nothing edits. Keeping unchanged references enables incremental rendering.
export function editScene(doc: SceneDoc, edits: SceneAction[], agent = false) {
  let next = doc;
  let focus: string | undefined;
  const affected = new Set<string>();
  for (const a of edits) {
    if (a.type === "group") {
      const group = groupEdit(next.objects, a);
      next = { ...next, objects: group.objects };
      for (const id of group.affected) affected.add(id);
      continue;
    }
    if (a.type === "project") {
      const { title, objective, victory } = a.patch;
      if (
        !Object.keys(a.patch).length ||
        Object.keys(a.patch).some((k) => !["title", "objective", "victory"].includes(k))
      )
        throw Error("只可设置游戏名与玩法说明");
      next = {
        ...next,
        ...(title === undefined ? {} : { title: title.trim() }),
        ...(objective === undefined ? {} : { objective: objective.trim() }),
        ...(victory === undefined ? {} : { victory: victory.trim() }),
      };
      continue;
    }
    if (a.type === "camera") {
      next = { ...next, camera: { ...(next.camera ?? defaultCamera), ...a.patch } };
      continue;
    }
    if (a.type === "rules") {
      next = { ...next, rules: { ...(next.rules ?? defaultRules), ...a.patch } };
      continue;
    }
    if (a.type === "environment") {
      next = { ...next, theme: a.theme };
      continue;
    }
    if (a.type === "add") {
      if (agent && (a.object.asset || a.object.kind === "glb" || a.object.locked || a.object.hidden))
        throw Error("不能为 Agent 创建受限对象");
      next = { ...next, objects: [...next.objects, a.object] };
      affected.add(a.object.id);
      continue;
    }
    if (a.type !== "focus" && a.type !== "remove" && a.type !== "update") throw Error("运行与历史指令必须单独提交");
    const e = next.objects.find((o) => o.id === a.id);
    if (!e) throw Error("对象已不存在，重新读取场景");
    if (a.type === "focus") {
      focus = e.id;
      continue;
    }
    if (e.locked && (agent || a.type !== "update" || Object.keys(a.patch).some((k) => k !== "locked")))
      throw Error(e.name + " 已锁定");
    if (
      a.type === "update" &&
      agent &&
      ("locked" in a.patch ||
        "hidden" in a.patch ||
        "asset" in a.patch ||
        "id" in a.patch ||
        a.patch.kind === "glb" ||
        (e.kind === "glb" && a.patch.kind))
    )
      throw Error("不能更改锁定状态、资源或标识");
    affected.add(e.id);
    next = {
      ...next,
      objects:
        a.type === "remove"
          ? next.objects.filter((o) => o !== e)
          : next.objects.map((o) => (o === e ? { ...o, ...a.patch } : o)),
    };
  }
  return { next: validate(next), focus, affected: [...affected] };
}

export function audit(doc: SceneDoc) {
  const visible = doc.objects.filter((o) => !o.hidden);
  const actors = visible.filter((o) => o.role === "player");
  const platforms = visible.filter((o) => o.role === "solid");
  const r = doc.rules ?? defaultRules;
  const issues: string[] = [];
  if (actors.length !== 1) issues.push("需要且只能有一名可见玩家");
  if (!platforms.length) issues.push("缺少可站立的碰撞体");
  if (r.goalMode !== "explore" && !visible.some((o) => o.role === "goal")) issues.push("没有终点，只可自由探索");
  const center = (e: Entity) => e.position[1] - e.scale[1] / 2;
  const top = (e: Entity) => e.position[1] + e.scale[1] / 2;
  const floorBelow = (o: Entity) =>
    platforms.filter(
      (p) =>
        [0, 2].every((i) => Math.abs(p.position[i] - o.position[i]) <= p.scale[i] / 2 + 0.05) &&
        top(p) <= center(o) + 0.15,
    );
  for (const a of actors) {
    if (!floorBelow(a).length) issues.push(a.name + "的出生点下方没有平台");
    if (
      platforms.some((p) =>
        [0, 1, 2].every((i) => Math.abs(p.position[i] - a.position[i]) < (p.scale[i] + a.scale[i]) / 2 - 0.1),
      )
    )
      issues.push(a.name + " 可能与场景穿插");
  }
  // Conservative jump graph. A warning is not a path or collision proof.
  const reached = new Set(actors.flatMap(floorBelow));
  for (const p of reached)
    for (const q of platforms) {
      const gap = (i: number) => Math.max(0, Math.abs(p.position[i] - q.position[i]) - (p.scale[i] + q.scale[i]) / 2);
      const dy = top(q) - top(p),
        h = r.jump * r.jump - 2 * r.gravity * dy;
      if (h >= 0 && Math.hypot(gap(0), gap(2)) <= (r.speed * (r.jump + Math.sqrt(h))) / r.gravity + 0.05)
        reached.add(q);
    }
  for (const item of visible.filter(
    (o) => (r.goalMode === "collect" && o.role === "pickup") || (o.role === "goal" && r.goalMode !== "explore"),
  )) {
    if (!floorBelow(item).some((p) => reached.has(p))) issues.push(item.name + "的落脚点可能不可达");
  }
  return issues.slice(0, 8);
}
