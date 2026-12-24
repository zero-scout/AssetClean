import { describe, expect, it } from "vitest";
import { fitZoom } from "../src/editor/useCanvasViewport";

const lobby = { x: 0, y: 0, width: 1920, height: 1080 };

describe("画布适配", () => {
  it("扣除一次安全边距，兼容竖屏和负坐标", () => {
    expect(fitZoom(848, 800, lobby)).toBeCloseTo(784 / 1920);
    expect(fitZoom(848, 800, { x: -600, y: -800, width: 720, height: 1280 })).toBeCloseTo(664 / 1280);
  });
  it("不可见或未布局时不提交缩放", () => {
    for (const width of [0, 32, 64, NaN]) expect(fitZoom(width, 800, lobby)).toBeUndefined();
    expect(fitZoom(848, 136, lobby)).toBeUndefined();
    expect(fitZoom(848, 800, { ...lobby, height: 0 })).toBeUndefined();
  });
  it("自动适配保留 5% 下限且不超出原图大小", () => {
    expect(fitZoom(848, 800, { ...lobby, width: 20000 })).toBe(.05);
    expect(fitZoom(2800, 1800, lobby)).toBe(1);
  });
});
