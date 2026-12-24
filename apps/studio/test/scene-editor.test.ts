import { expect, it } from "vitest";
import { audit, blankProject, defaultCamera, editScene, validate, type SceneDoc } from "../src/scene3d/model";
import { templates } from "../src/scene3d/worlds";
import { checkGlb } from "../src/scene3d/assets";
import { parseRoute, routePath } from "../src/router";
import { APP_PREFIXES } from "../src/seo/routes";

it("游戏工作台使用独立应用路由", () => {
  expect(parseRoute("/game")).toEqual({ page: "game" });
  expect(routePath({ page: "game" })).toBe("/game");
  expect(parseRoute("/game/other")).toEqual({ page: "notfound" });
  expect(APP_PREFIXES).toContain("/game");
});
it("锁定和越界令整批失败，不影响上个版本", () => {
  const doc = structuredClone(templates[0]);
  const [first, second] = doc.objects;
  second.locked = true;
  const old = JSON.stringify(doc);
  expect(() =>
    editScene(
      doc,
      [
        { type: "update", id: first.id, patch: { color: "#000000" } },
        { type: "remove", id: second.id },
      ],
      true,
    ),
  ).toThrow("锁定");
  expect(() => editScene(doc, [{ type: "update", id: second.id, patch: { locked: false } }], true)).toThrow();
  expect(() => editScene(doc, [{ type: "update", id: first.id, patch: { scale: [0, 1, 2] } }])).toThrow();
  expect(() => editScene(doc, [{ type: "add", object: first }])).toThrow();
  expect(JSON.stringify(doc)).toEqual(old);
});
it("在不重建其它物体的情况下调整玩法，检查器识别断层", () => {
  const doc = templates[0];
  const { next } = editScene(
    doc,
    [
      { type: "rules", patch: { jump: 0 } },
      { type: "update", id: "traveler", patch: { color: "#002266" } },
    ],
    true,
  );
  expect(audit(doc)).toEqual([]);
  expect(audit(next).join()).toContain("不可达");
  expect(next.objects[1]).toBe(doc.objects[1]);
  expect(next.objects[0]).not.toBe(doc.objects[0]);
  expect(() => editScene(next, [{ type: "rules", patch: { timeLimit: 2 } }])).toThrow("范围");
});
it("项目格式与运行目标检查覆盖缺失玩家、收集物和传送门", () => {
  const doc: SceneDoc = { title: "小岛", theme: "sky", objects: [] };
  expect(audit(doc)).toHaveLength(3);
  expect(() => validate({ ...doc, objects: Array(201).fill(templates[0].objects[0]) })).toThrow();
  expect(
    audit({
      ...templates[0],
      objects: templates[0].objects.map((o) => (o.role === "player" ? { ...o, position: [120, 33, 120] } : o)),
    }),
  ).toContain("旅人的出生点下方没有平台");
});
it("拒绝 GLB 内的外部 URL 及损坏头部", () => {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ asset: { version: "2.0" }, meshes: [{}], buffers: [{}], images: [{ uri: "external.png" }] }),
  );
  const data = new ArrayBuffer(bytes.length + 20);
  const header = new DataView(data);
  [0x46546c67, 2, data.byteLength, bytes.length, 0x4e4f534a].forEach((x, i) => header.setUint32(i * 4, x, true));
  new Uint8Array(data, 20).set(bytes);
  expect(() => checkGlb(data)).toThrow("内嵌");
  header.setUint32(0, 0);
  expect(() => checkGlb(data)).toThrow("GLB");
});

it("真正的空项目可命名并保存玩家目标、通关文案及跟随取景，不写入关卡", () => {
  const blank = blankProject();
  expect(blank.objects).toHaveLength(0);
  const info = { title: "  云间  ", objective: "找到出口", victory: "到达云端" };
  const changed = editScene(
    blank,
    [
      { type: "project", patch: info },
      { type: "camera", patch: { mode: "follow", pitch: 44 } },
    ],
    true,
  ).next;
  expect(changed).toEqual({
    ...blank,
    ...info,
    title: "云间",
    camera: { ...defaultCamera, mode: "follow", pitch: 44 },
  });
  expect(blank).toEqual(blankProject());
  expect(blank.objects).not.toBe(blankProject().objects);
  expect(() => editScene(blank, [{ type: "project", patch: { title: "  " } }], true)).toThrow();
  expect(() => editScene(blank, [{ type: "project", patch: { victory: "长".repeat(49) } }], true)).toThrow();
  expect(() => editScene(blank, [{ type: "camera", patch: { pitch: 91 } }], true)).toThrow();
  expect(() => editScene(blank, [{ type: "camera", patch: { distance: Infinity } }], true)).toThrow();
  expect(() => editScene(blank, [{ type: "camera", patch: { lead: -1 } }], true)).toThrow();
  expect(() => validate({ ...blank, objective: "长".repeat(161) })).toThrow();
});
