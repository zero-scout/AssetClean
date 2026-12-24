import { Box3, Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import type { Entity, Vec } from "./model";

export type GroupEdit = {
  type: "group";
  ids?: string[];
  groupId?: string;
  asGroup?: string;
  translate?: Vec;
  scaleBy?: Vec;
  rotateY?: number;
  pivot?: Vec;
  clonePrefix?: string;
};

const unit = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5));
function transform(e: Entity) {
  const [x, y, z] = e.rotation.map(MathUtils.degToRad);
  return new Matrix4().compose(
    new Vector3(...e.position),
    new Quaternion().setFromEuler(new Euler(x, y, z)),
    new Vector3(...e.scale),
  );
}
function rounded(n: number, digits: number) {
  const value = +n.toFixed(digits);
  return Object.is(value, -0) ? 0 : value;
}
const plain = (v: Vector3) => v.toArray().map((n) => rounded(n, 7)) as Vec;

// Use Three's world matrices, so pivots include every part's existing rotation and scale.
// No hidden parenting changes are written to the game file. The editor can undo this in one step.
export function groupEdit(objects: Entity[], op: GroupEdit) {
  if (!!op.ids === !!op.groupId) throw Error("请选择 ids 或 groupId 中的一种");
  const ids = new Set(op.ids);
  const parts = objects.filter((e) => (op.ids ? ids.has(e.id) : e.groupId === op.groupId));
  if (!parts.length || parts.length > 50 || (op.ids && parts.length !== op.ids.length))
    throw Error("组合需要 1–50 个存在且不重复的对象，请重新读取场景");
  if (op.clonePrefix && objects.length + parts.length > 200) throw Error("复制后超过 200 个对象上限");
  if (op.asGroup && objects.some((e) => e.groupId === op.asGroup && (op.clonePrefix || !parts.includes(e))))
    throw Error("组名已被其他对象使用，请指定新的 asGroup");
  const matrices = parts.map(transform);
  const box = new Box3();
  for (const matrix of matrices) box.union(unit.clone().applyMatrix4(matrix));
  const center = op.pivot ? new Vector3(...op.pivot) : box.getCenter(new Vector3());
  const delta = new Vector3(...(op.translate ?? [0, 0, 0]));
  const parent = new Matrix4()
    .compose(
      center.clone().add(delta),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(op.rotateY ?? 0)),
      new Vector3(...(op.scaleBy ?? [1, 1, 1])),
    )
    .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
  const changed = new Map<string, Entity>();
  for (const [i, e] of parts.entries()) {
    if (e.locked) throw Error("组内对象已锁定 · " + e.id);
    if (op.clonePrefix && (e.kind === "glb" || e.role === "player"))
      throw Error("不能批量复制外部资源或玩家 · " + e.id);
    const id = op.clonePrefix ? op.clonePrefix + e.id : e.id;
    if (op.clonePrefix && objects.some((o) => o.id === id)) throw Error("复制标识已存在 · " + id);
    const matrix = matrices[i].premultiply(parent);
    const pos = new Vector3(),
      q = new Quaternion(),
      scale = new Vector3();
    matrix.decompose(pos, q, scale);
    const rebuilt = new Matrix4().compose(pos, q, scale);
    if (matrix.elements.some((n, j) => Math.abs(n - rebuilt.elements[j]) > 1e-5)) {
      throw Error("非等比缩放会使旋转部件 " + e.id + " 发生剪切，请改用统一比例或单独调整尺寸");
    }
    const rot = new Euler().setFromQuaternion(q, "XYZ");
    const next: Entity = { ...e, id, position: op.translate || op.scaleBy || op.rotateY ? plain(pos) : e.position };
    if (op.rotateY || op.scaleBy) {
      next.rotation = [rot.x, rot.y, rot.z].map((n) => rounded(MathUtils.radToDeg(n), 6)) as Vec;
      next.scale = plain(scale);
    }
    if (op.asGroup) next.groupId = op.asGroup;
    else if (op.clonePrefix) delete next.groupId;
    changed.set(id, next);
  }
  return {
    objects: op.clonePrefix ? [...objects, ...changed.values()] : objects.map((o) => changed.get(o.id) ?? o),
    affected: [...changed.keys()],
  };
}
