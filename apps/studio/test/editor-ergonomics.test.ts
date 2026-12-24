import { describe, expect, it } from "vitest";
import { zoomPercent } from "../src/ui/chrome";
import { nextFrameOrigin } from "../src/editor/tree";
import { fitCanvasContent, placeSelectionCaption } from "../src/editor/useCanvasViewport";
import { createFreeformProject, createNode, createProject } from "../src/model";

describe("插入画板时保留已有内容", () => {
  it("空工程保留默认位置，固定画布即使只有一个小节点也留出完整原稿", () => {
    const project = createProject("签到", 1280, 720);
    expect(nextFrameOrigin(project)).toEqual({ x: 80, y: 80 });
    project.root.children.push(createNode("text"));
    expect(nextFrameOrigin(project)).toEqual({ x: 1360, y: 0 });
  });

  it("按最右画板的行继续，避开画板外的散落图层和越界子节点", () => {
    const project = createFreeformProject("自由稿");
    const board = { ...createNode("container"), frame: { x: -1200, y: -120, width: 800, height: 600 } };
    project.frameMeta = { [board.id]: { backgroundColor: project.canvas.backgroundColor, transparent: true } };
    project.root.children.push(board);
    expect(nextFrameOrigin(project)).toEqual({ x: -320, y: -120 });
    const sprite = { ...createNode("image"), frame: { x: 190, y: 48, width: 60, height: 48 } };
    project.root.children.push(sprite);
    expect(nextFrameOrigin(project)).toEqual({ x: 330, y: -120 });
    board.children.push({ ...createNode("text"), frame: { x: 480, y: 0, width: 120, height: 50 } });
    expect(nextFrameOrigin(project)).toEqual({ x: 680, y: -120 });
  });
});

describe("自动适应给画板标题和浮动工具栏留出空间", () => {
  it("竖屏画板按实际工具条高度缩放，避免标题被适应范围或动画控制遮住", () => {
    const board = { x: 2720, y: 0, width: 1080, height: 1920 };
    for (const hud of [46, 70, 88]) {
      const fit = fitCanvasContent(688, 620, board, hud)!;
      const top = (620 - board.height * fit.zoom) / 2 + fit.offsetY;
      expect(top - 30).toBeGreaterThanOrEqual(hud + 4);
      expect(top + board.height * fit.zoom).toBeLessThanOrEqual(540);
    }
  });

  it("状态栏与缩放控件在 5% 以下保留小数，在常规比例保持整数", () => {
    expect([0.0002, 0.0031, 0.0287, 0.066, 1, 8].map(zoomPercent)).toEqual([0.1, 0.3, 2.9, 7, 100, 800]);
  });

  it("缩到 5% 仍不够时完整框取多画板，并在极矮横屏避开两端控件", () => {
    for (const [width, height, hud, dock] of [[351, 631, 46, 62], [296, 512, 46, 62], [544, 139, 46, 62]] as const) {
      const board = { x: -1920, y: -1080, width: 9500, height: 2160 };
      const fitted = fitCanvasContent(width, height, board, hud, dock)!;
      const top = (height - board.height * fitted.zoom) / 2 + fitted.offsetY;
      expect(fitted.zoom).toBeGreaterThan(0);
      expect(fitted.zoom).toBeLessThan(0.05);
      expect(board.width * fitted.zoom).toBeLessThanOrEqual(width - 63);
      expect(top).toBeGreaterThanOrEqual(hud + 3);
      expect(top + board.height * fitted.zoom).toBeLessThanOrEqual(height - dock - 3);
    }
    expect(fitCanvasContent(540, 0, { x: 0, y: 0, width: 1, height: 1 }, 40, 62)).toBeUndefined();
  });

  it("宽度受限、顶部充裕时不额外缩小或移动画布", () => {
    const board = { x: 0, y: 0, width: 1280, height: 720 };
    expect(fitCanvasContent(351, 631, board, 46)).toEqual({ zoom: 287 / 1280, offsetY: -12 });
  });
});

describe("选区名称和尺寸共用一条标注", () => {
  const view = { x: 24, y: 72, width: 351, height: 631 };
  const caption = { width: 204, height: 24 };
  it("小画板上的图标或按钮借用外侧留白，不遮挡其他奖励格或相邻画板", () => {
    const board = { x: 56, y: 295, width: 287, height: 162 };
    const layer = { x: 147, y: 353, width: 23, height: 23 };
    const next = { ...board, y: 468 };
    const below = placeSelectionCaption(layer, caption, view, [], [board])!;
    expect(below.y).toBeGreaterThan(board.y + board.height);
    const above = placeSelectionCaption(layer, caption, view, [], [board, next])!;
    expect(above.y + caption.height).toBeLessThan(board.y);
  });
  it("375 px 示例副标题只有 10 px 高，避让画布标题，标注完整落在下方", () => {
    const selection = { x: 192, y: 314, width: 105, height: 10 };
    const header = { x: 56, y: 267, width: 172, height: 18 };
    const point = placeSelectionCaption(selection, caption, view, [header])!;
    expect(point.y).toBeGreaterThanOrEqual(selection.y + selection.height + 6);
    expect(point.x + caption.width).toBeLessThanOrEqual(view.x + view.width);
  });

  it("靠右下角时从工具栏上方翻转，完整避开控制点", () => {
    const selection = { x: 325, y: 592, width: 36, height: 25 };
    const dock = { x: 20, y: 641, width: 336, height: 46 };
    const point = placeSelectionCaption(selection, caption, view, [dock])!;
    expect(point.y + caption.height).toBeLessThanOrEqual(selection.y - 6);
    expect(point.x + caption.width).toBeLessThanOrEqual(view.x + view.width);
  });

  it("不在屏幕内的选区和占满视口的对象都不悬挂孤立标签", () => {
    expect(placeSelectionCaption({ ...view, x: -400 }, caption, view, [])).toBeUndefined();
    expect(placeSelectionCaption(view, caption, view, [])).toBeUndefined();
  });
});
