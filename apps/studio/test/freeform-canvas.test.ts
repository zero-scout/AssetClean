import { describe, expect, it } from "vitest";
import { validateProject } from "@cocos-ui-studio/uiir";
import { computePlacedImageFrame } from "../src/editor/canvas-drop";
import { reparentNodesToFrames } from "../src/editor/useEditorDocument";
import { createFreeformProject, createNode, inheritedAppearance, resolveExportProject, toUiProject } from "../src/model";
import { buildProjectZipBlob, parseProjectZip } from "../src/project-package";

describe("无限自由画布与分辨率画板（Freeform + Frame）", () => {
  it("平铺显示叠乘祖先不透明度，隐藏和透明独立，切换画板后不污染原始节点", () => {
    const project = createFreeformProject();
    const title = { ...createNode("text"), opacity: 0.8 };
    const caption = { ...createNode("text"), opacity: 0.7 };
    const hidden = { ...createNode("container"), visible: false, children: [caption] };
    const group = { ...createNode("container"), opacity: 0.5, children: [title, hidden] };
    const board = { ...createNode("container"), opacity: 0.25, children: [group] };
    const sibling = createNode("text");
    project.root.children = [board, sibling];
    project.frameMeta = { [board.id]: { backgroundColor: "#224466", presetLabel: "画板" } };
    const appearance = inheritedAppearance(project.root);
    expect(appearance.opacity.get(title.id)).toBeCloseTo(0.1);
    expect(appearance.opacity.get(sibling.id) ?? 1).toBe(1);
    expect(appearance.hiddenByParent).toEqual(new Set([caption.id]));
    const view = resolveExportProject(project, board.id);
    expect(view.root.children[0]!.opacity).toBeCloseTo(0.125);
    expect(inheritedAppearance(view.root).opacity.get(title.id)).toBeCloseTo(0.1);
    expect(group.opacity).toBe(0.5);
    group.opacity = 0;
    expect(inheritedAppearance(project.root).opacity.get(title.id)).toBe(0);
    expect(inheritedAppearance(project.root).hiddenByParent.has(title.id)).toBe(false);
  });

  it("createFreeformProject 默认进入 freeform 模式并生成合法 UIIR 工程", () => {
    const project = createFreeformProject("自由工程", 1280, 720);
    expect(project.canvasMode).toBe("freeform");
    expect(project.root.children).toHaveLength(0);
    const uiir = toUiProject(project);
    expect(validateProject(uiir)).toEqual([]);
  });

  it("computePlacedImageFrame 在 freeform 模式下允许负世界坐标且仅对 >1600px 图等比缩容", () => {
    const negPlaced = computePlacedImageFrame(200, 100, 1280, 720, {
      anchor: { x: -200, y: -100 },
      freeform: true,
    });
    expect(negPlaced).toEqual({ x: -300, y: -150, width: 200, height: 100 });

    const giantPlaced = computePlacedImageFrame(3200, 1600, 1280, 720, {
      anchor: { x: 0, y: 0 },
      freeform: true,
    });
    expect(giantPlaced.width).toBe(1600);
    expect(giantPlaced.height).toBe(800);
    expect(giantPlaced.x).toBe(-800);
    expect(giantPlaced.y).toBe(-400);
  });

  it("reparentNodesToFrames 支持拖入 Frame 自动成组、拖出解绑且世界坐标不变", () => {
    const frameNode = {
      ...createNode("container"),
      id: "frame_1",
      name: "横屏 720p · 画板 1",
      frame: { x: 100, y: 100, width: 1280, height: 720 },
    };
    const looseText = {
      ...createNode("text"),
      id: "txt_1",
      name: "标题",
      frame: { x: 240, y: 200, width: 200, height: 48 },
    };
    const project = createFreeformProject("成组测试");
    const frameMeta = {
      [frameNode.id]: { backgroundColor: "#1f2937", presetLabel: "横屏 720p" },
    };

    const rootBefore = { ...project.root, children: [frameNode, looseText] };
    const parented = reparentNodesToFrames(rootBefore, frameMeta, [looseText.id]);
    expect(parented.children).toHaveLength(1);
    expect(parented.children[0]!.children.map((c) => c.id)).toEqual([looseText.id]);
    // 世界坐标保持不变
    expect(parented.children[0]!.children[0]!.frame).toEqual(looseText.frame);

    const movedOutside = {
      ...parented,
      children: parented.children.map((f) => ({
        ...f,
        children: f.children.map((c) => (c.id === looseText.id ? { ...c, frame: { ...c.frame, x: -240, y: -180 } } : c)),
      })),
    };
    const unparented = reparentNodesToFrames(movedOutside, frameMeta, [looseText.id]);
    expect(unparented.children.map((c) => c.id)).toEqual([frameNode.id, looseText.id]);
    expect(unparented.children[0]!.children).toHaveLength(0);
    expect(unparented.children[1]!.frame).toEqual({ x: -240, y: -180, width: 200, height: 48 });
  });

  it("resolveExportProject 将单/多画板与负坐标自由内容归一化为引擎可导出规格", () => {
    const frame1Child = {
      ...createNode("button"),
      id: "btn_start",
      name: "开始游戏",
      frame: { x: 200, y: 180, width: 180, height: 64 },
    };
    const frame1 = {
      ...createNode("container"),
      id: "frame_landscape",
      name: "横屏 720p · 画板 1",
      frame: { x: 80, y: 80, width: 1280, height: 720 },
      children: [frame1Child],
    };
    const frame2Child = {
      ...createNode("text"),
      id: "txt_portrait",
      name: "竖屏标题",
      frame: { x: 1600, y: 300, width: 300, height: 60 },
    };
    const frame2 = {
      ...createNode("container"),
      id: "frame_portrait",
      name: "小游戏竖屏 · 画板 2",
      frame: { x: 1440, y: 80, width: 750, height: 1334 },
      children: [frame2Child],
    };

    const singleFrameProject = {
      ...createFreeformProject("单画板导出"),
      frameMeta: { [frame1.id]: { backgroundColor: "#112233", presetLabel: "横屏 720p" } },
      root: { ...createFreeformProject("单画板导出").root, children: [frame1] },
    };
    const singleResolved = resolveExportProject(singleFrameProject);
    expect(singleResolved.canvas).toEqual({ width: 1280, height: 720, backgroundColor: "#112233" });
    expect(singleResolved.root.children.map((c) => c.id)).toEqual([frame1Child.id]);
    expect(singleResolved.root.children[0]!.frame).toEqual({ x: 120, y: 100, width: 180, height: 64 });
    expect(validateProject(toUiProject(singleResolved))).toEqual([]);

    const multiFrameProject = {
      ...createFreeformProject("多画板导出"),
      frameMeta: {
        [frame1.id]: { backgroundColor: "#1f2937", presetLabel: "横屏 720p" },
        [frame2.id]: { backgroundColor: "#0f172a", presetLabel: "小游戏竖屏" },
      },
      root: { ...createFreeformProject("多画板导出").root, children: [frame1, frame2] },
    };
    const portraitResolved = resolveExportProject(multiFrameProject, frame2.id);
    expect(portraitResolved.canvas).toEqual({ width: 750, height: 1334, backgroundColor: "#0f172a" });
    expect(portraitResolved.root.children.map((c) => c.id)).toEqual([frame2Child.id]);
    expect(portraitResolved.root.children[0]!.frame).toEqual({ x: 160, y: 220, width: 300, height: 60 });

    const looseNegNode = {
      ...createNode("text"),
      id: "loose_neg",
      name: "散落文本",
      frame: { x: -300, y: -150, width: 220, height: 50 },
    };
    const looseProject = {
      ...createFreeformProject("无画板自由导"),
      root: { ...createFreeformProject("无画板自由导").root, children: [looseNegNode] },
    };
    const looseResolved = resolveExportProject(looseProject);
    expect(looseResolved.canvas.width).toBe(220);
    expect(looseResolved.canvas.height).toBe(50);
    expect(looseResolved.root.children[0]!.frame).toEqual({ x: 0, y: 0, width: 220, height: 50 });
  });

  it("项目 ZIP 打包与解包无损保留 canvasMode、frameMeta 与 Frame 层级", async () => {
    const frameNode = {
      ...createNode("container"),
      id: "frame_save",
      name: "横屏 720p · 画板 1",
      frame: { x: -120, y: 40, width: 1280, height: 720 },
      children: [
        {
          ...createNode("text"),
          id: "lbl_save",
          name: "欢迎",
          frame: { x: 40, y: 120, width: 240, height: 48 },
        },
      ],
    };
    const base = createFreeformProject("往返测试");
    const project = {
      ...base,
      frameMeta: { [frameNode.id]: { backgroundColor: "#0b1220", transparent: false, presetLabel: "横屏 720p" } },
      root: { ...base.root, children: [frameNode] },
    };

    const blob = await buildProjectZipBlob(project, { source: "blank", warnings: [] });
    const parsed = await parseProjectZip(blob);
    expect(parsed.kind).toBe("single");
    if (parsed.kind !== "single") throw new Error("unexpected bundle");
    expect(parsed.item.project.canvasMode).toBe("freeform");
    expect(parsed.item.project.frameMeta?.[frameNode.id]).toEqual({
      backgroundColor: "#0b1220",
      transparent: false,
      presetLabel: "横屏 720p",
    });
    expect(parsed.item.project.root.children).toHaveLength(1);
    expect(parsed.item.project.root.children[0]!.id).toBe(frameNode.id);
    expect(parsed.item.project.root.children[0]!.children[0]!.frame).toEqual({ x: 40, y: 120, width: 240, height: 48 });
  });
});
