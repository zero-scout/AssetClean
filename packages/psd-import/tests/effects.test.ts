import { describe, expect, it } from "vitest";
import type { Layer, Psd } from "ag-psd";
import type { UiNode } from "@cocos-ui-studio/uiir";
import { convertPsd, parseLayerName } from "../src/index.js";

function solid(width: number, height: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

function layer(name: string, left: number, top: number, width: number, height: number, extra: Partial<Layer> = {}): Layer {
  return { name, left, top, right: left + width, bottom: top + height, imageData: solid(width, height, [200, 200, 200, 255]), ...extra };
}

function psd(children: Layer[], width = 200, height = 200): Psd {
  return { width, height, children, imageResources: { globalAngle: 90 } } as Psd;
}

function flatten(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

async function convert(children: Layer[], width?: number, height?: number) {
  const result = await convertPsd(psd(children, width, height), { name: "fx" });
  const nodes = flatten(result.project.root);
  const pixelsOf = (name: string) => {
    const node = nodes.find((item) => item.name === name);
    const asset = result.project.assets.find((item) => item.id === node?.assetId);
    return { node, asset };
  };
  return { result, nodes, pixelsOf };
}

describe("蒙版与图层样式烘焙", () => {
  it("应用图层蒙版：被遮掉的部分不导出，尺寸随之缩小", async () => {
    const mask = solid(40, 20, [255, 255, 255, 255]);
    const { pixelsOf, result } = await convert([
      layer("half", 10, 10, 40, 40, { mask: { left: 10, top: 30, right: 50, bottom: 50, defaultColor: 0, imageData: mask } }),
    ]);
    const { node } = pixelsOf("half");
    expect(node?.frame).toEqual({ x: 10, y: 30, width: 40, height: 20 });
    expect(result.stats.masksApplied).toBe(1);
  });

  it("颜色叠加改变像素颜色，相同原图叠不同颜色不会被错误去重", async () => {
    const { result, pixelsOf } = await convert([
      layer("tileA", 0, 0, 20, 20, { effects: { solidFill: [{ enabled: true, color: { r: 240, g: 176, b: 49 }, opacity: 1 }] } }),
      layer("tileB", 30, 0, 20, 20, { effects: { solidFill: [{ enabled: true, color: { r: 254, g: 235, b: 116 }, opacity: 1 }] } }),
      layer("tileC", 60, 0, 20, 20, { effects: { solidFill: [{ enabled: false, color: { r: 0, g: 0, b: 0 }, opacity: 1 }] } }),
    ]);
    expect(pixelsOf("tileA").asset?.id).not.toBe(pixelsOf("tileB").asset?.id);
    expect(result.stats.effectsBaked).toBe(2);
    // 关闭的样式不算、不提示
    expect(result.warnings.join("")).not.toContain("样式");
  });

  it("硬投影把图片向投影方向撑大", async () => {
    const { pixelsOf } = await convert([
      layer("panel", 50, 50, 40, 30, {
        effects: { dropShadow: [{ enabled: true, color: { r: 0, g: 0, b: 0 }, opacity: 1, angle: 90, useGlobalLight: false, distance: { units: "Pixels", value: 10 }, size: { units: "Pixels", value: 0 } }] },
      }),
    ]);
    const { node } = pixelsOf("panel");
    // 光从上方照（90°），阴影向下 10px
    expect(node?.frame).toEqual({ x: 50, y: 50, width: 40, height: 40 });
  });

  it("渐变叠加：上下两端颜色不同", async () => {
    const { result, pixelsOf } = await convert([
      layer("grad", 0, 0, 10, 50, {
        effects: {
          gradientOverlay: [{
            enabled: true,
            opacity: 1,
            angle: 90,
            type: "linear",
            gradient: { name: "g", type: "solid", colorStops: [{ color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 }, { color: { r: 0, g: 0, b: 255 }, location: 1, midpoint: 0.5 }], opacityStops: [] },
          }],
        },
      }),
    ]);
    expect(pixelsOf("grad").asset).toBeTruthy();
    expect(result.stats.effectsBaked).toBe(1);
  });

  it("剪贴蒙版：只保留基底范围内的像素", async () => {
    const { pixelsOf, result } = await convert([
      layer("base", 20, 20, 30, 30),
      layer("clipped", 0, 0, 100, 100, { clipping: true }),
    ]);
    expect(pixelsOf("clipped").node?.frame).toEqual({ x: 20, y: 20, width: 30, height: 30 });
    expect(result.stats.clippedLayers).toBe(1);
  });

  it("基底隐藏时，剪贴在上面的图层也不导出", async () => {
    const { nodes } = await convert([
      layer("bg", 0, 0, 10, 10),
      layer("base", 20, 20, 30, 30, { hidden: true }),
      layer("clipped", 0, 0, 100, 100, { clipping: true }),
    ]);
    expect(nodes.some((node) => node.name === "clipped")).toBe(false);
  });

  it("超出画布的部分被裁掉", async () => {
    const { pixelsOf } = await convert([layer("river", -50, 100, 150, 300)], 200, 200);
    expect(pixelsOf("river").node?.frame).toEqual({ x: 0, y: 100, width: 100, height: 100 });
  });

  it("只有一个画板时去掉画板这层", async () => {
    const { result } = await convert([{ name: "画板 1", artboard: { rect: { top: 0, left: 0, bottom: 200, right: 200 } }, children: [layer("bg", 0, 0, 10, 10)] } as Layer]);
    expect(result.project.root.children.map((node) => node.name)).toEqual(["bg"]);
  });

  it("文字投影转成 Label 阴影，@img 让文字按图片导入", async () => {
    const text = (name: string): Layer => ({
      ...layer(name, 10, 10, 60, 20),
      text: { text: "点击投掷", style: { fontSize: 28, fillColor: { r: 255, g: 255, b: 255 } } },
      effects: { dropShadow: [{ enabled: true, color: { r: 189, g: 141, b: 0 }, opacity: 1, angle: 90, useGlobalLight: false, distance: { units: "Pixels", value: 3 }, size: { units: "Pixels", value: 0 } }] },
    });
    const { nodes, result } = await convert([text("点击投掷"), text("终点 @img")]);
    const label = nodes.find((node) => node.name === "点击投掷");
    expect(label?.kind).toBe("text");
    expect(label?.textStyle?.shadow).toMatchObject({ color: "#bd8d00", blur: 0 });
    expect(label?.textStyle?.shadow?.offsetY).toBeCloseTo(3);
    expect(nodes.find((node) => node.name === "终点")?.kind).toBe("image");
    expect(result.stats.textAsImage).toBe(1);
  });

  it("中文名里的 = 不当成引用", () => {
    expect(parseLayerName("积分币=投")).toMatchObject({ displayName: "积分币=投" });
    expect(parseLayerName("积分币=投").reference).toBeUndefined();
    expect(parseLayerName("icon=common_star").reference).toBe("common_star");
  });
});
