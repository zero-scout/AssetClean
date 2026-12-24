import { describe, expect, it } from "vitest";
import { createNode, createProject, createRoot, syncProjectScenes, type StudioAsset, type StudioProject } from "../src/model";
import { analyzeProject } from "../src/shell/ProfilerDialog";

const image = (id: string): StudioAsset => ({
  id,
  fileName: `${id}.png`,
  relativePath: `assets/${id}.png`,
  mimeType: "image/png",
  source: "manual",
});

describe("当前场景与存档场景", () => {
  it("切换时写回当前画布和节点，以及清空后的锁定列表", () => {
    const base = createProject("测试", 640, 480);
    const node = createNode("text");
    const active = { id: "active", name: "当前", canvas: base.canvas, root: base.root, lockedIds: [node.id] };
    const other = { id: "other", name: "另一个", canvas: base.canvas, root: createRoot(640, 480), lockedIds: ["keep"] };
    const project: StudioProject = {
      ...base,
      scenes: [other, active],
      activeSceneId: active.id,
      canvas: { ...base.canvas, width: 800 },
      root: { ...base.root, children: [node] },
    };

    const synced = syncProjectScenes(project);
    expect(synced.activeSceneId).toBe(active.id);
    expect(synced.scenes[0]).toBe(other);
    expect(synced.scenes[1]).toMatchObject({ canvas: project.canvas, root: project.root });
    expect(synced.scenes[1]?.lockedIds).toBeUndefined();
  });

  it("资源清理忽略当前场景的旧节点，同时保留其他场景的素材", () => {
    const base = createProject("测试", 640, 480);
    const oldRoot = { ...base.root, children: [{ ...createNode("image"), assetId: "unused" }] };
    const otherRoot = { ...createRoot(640, 480), children: [{ ...createNode("image"), assetId: "keep" }] };
    const project: StudioProject = {
      ...base,
      assets: [image("unused"), image("keep")],
      activeSceneId: "active",
      scenes: [
        { id: "active", name: "当前", canvas: base.canvas, root: oldRoot },
        { id: "other", name: "另一个", canvas: base.canvas, root: otherRoot },
      ],
    };

    expect(analyzeProject(project).unusedAssets.map((asset) => asset.id)).toEqual(["unused"]);
  });
});
