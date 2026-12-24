import { expect, it } from "vitest";
import { Group, BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera } from "three";
import { blankProject, editScene, type Entity, type SceneDoc, type Vec } from "../src/scene3d/model";
import { measureScene } from "../src/scene3d/visibility";

function part(id: string, position: Vec, scale: Vec = [1, 1, 1]): Entity {
  return { id, position, scale, name: id, color: "#fab126", rotation: [0, 0, 0], role: "prop", kind: "box" };
}

it("a group shares its pivot, preserves spacing, can be addressed again and can be copied", () => {
  const src: SceneDoc = {
    ...blankProject(),
    objects: [part("a", [-2, 0, 0]), part("b", [2, 0, 0]), part("c", [0, 4, 0])],
  };
  const group = editScene(
    src,
    [{ type: "group", ids: ["a", "b"], asGroup: "wings", translate: [0, 1, 0], rotateY: 90, scaleBy: [2, 2, 2] }],
    true,
  );
  expect(group.affected).toEqual(["a", "b"]);
  expect(group.next.objects[0].position).toEqual([0, 1, 4]);
  expect(group.next.objects[1].position).toEqual([0, 1, -4]);
  expect(group.next.objects[1].scale).toEqual([2, 2, 2]);
  expect(group.next.objects[2]).toBe(src.objects[2]);
  const clone = editScene(
    group.next,
    [{ type: "group", groupId: "wings", translate: [8, 0, 0], clonePrefix: "copy.", asGroup: "more" }],
    true,
  );
  expect(clone.next.objects[3]).toMatchObject({ id: "copy.a", groupId: "more", position: [8, 1, 4] });
  expect(clone.next.objects[4]).toMatchObject({ id: "copy.b", groupId: "more", position: [8, 1, -4] });
  expect(src.objects[0]).toEqual(part("a", [-2, 0, 0]));
});

it("unknown ids, locked parts, shearing, invalid clone ids and propagated out-of-bounds edits fail atomically", () => {
  const a = part("a", [0, 0, 0]);
  const b = part("b", [1, 0, 0]);
  const src = { ...blankProject(), objects: [a, b] };
  const moving = { type: "group" as const, ids: ["a", "b"], translate: [1, 0, 0] as Vec };
  expect(() => editScene(src, [{ ...moving, ids: ["a", "missing"] }], true)).toThrow();
  expect(() => editScene(src, [{ ...moving, translate: [1000, 0, 0] }], true)).toThrow();
  b.locked = true;
  expect(() => editScene(src, [moving], true)).toThrow("锁定");
  b.locked = false;
  b.rotation = [0, 35, 0];
  expect(() => editScene(src, [{ ...moving, scaleBy: [2, 1, 1] }], true)).toThrow("剪切");
  expect(() => editScene(src, [{ ...moving, clonePrefix: "x".repeat(96) }], true)).toThrow();
  b.role = "player";
  expect(() => editScene(src, [{ ...moving, clonePrefix: "t" }], true)).toThrow("玩家");
  expect(src.objects[0].position).toEqual([0, 0, 0]);
});

function fixture(parts: Entity[]) {
  const nodes = new Map<string, { root: Group; entity: Entity }>();
  for (const entity of parts) {
    const root = new Group();
    root.userData.entityId = entity.id;
    root.position.set(...entity.position);
    root.add(new Mesh(new BoxGeometry(...entity.scale), new MeshBasicMaterial()));
    nodes.set(entity.id, { entity, root });
  }
  const camera = new PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 0, 8);
  camera.lookAt(0, 0, 0);
  return { camera, nodes };
}
it("BVH tests actual surface points, differentiates partial and full occlusion, and separately checks HUD regions", () => {
  const target = part("actor", [0, 0, 0], [4, 4, 1]);
  target.role = "player";
  const { camera, nodes } = fixture([target, part("pole", [0, 0, 2], [0.65, 6, 0.2])]);
  const hud = [{ x: 0, y: 0, width: 200, height: 400, control: "hud" }];
  const first = measureScene(nodes, camera, 400, 400, hud).objects[0];
  expect(first.centerPx).toEqual([200, 200]);
  expect(first.centerBlockedBy).toBe("pole");
  expect(first.overlapsHud).toEqual(["hud"]);
  expect(first.samples!.surface).toBeGreaterThan(first.samples!.unobstructed);
  expect(first.samples!.unobstructed).toBeGreaterThan(0);
  expect(first.samples!.underHud).toBeGreaterThan(0);
  nodes.get("pole")!.root.scale.x = 15;
  expect(measureScene(nodes, camera, 400, 400, null).objects[0].samples!.unobstructed).toEqual(0);
  nodes.get("pole")!.root.visible = false;
  const next = measureScene(nodes, camera, 400, 400, null, ["actor", "pole", "missing"]).objects;
  expect(next[0].centerBlockedBy).toBe(null);
  expect(next[0].samples!.surface).toEqual(next[0].samples!.unobstructed);
  expect(next[0].samples!.underHud).toBeNull();
  expect(next[1].status).toBe("hidden");
  expect(next[2].status).toBe("missing");
});
