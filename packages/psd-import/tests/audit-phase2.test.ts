import { describe, expect, it } from "vitest";
import type { Layer, Psd } from "ag-psd";
import type { UiNode } from "@cocos-ui-studio/uiir";
import { applyEffects, applyMasks, ownLayerMasks } from "../src/effects.js";
import {
  applyReplacements,
  convertPsd,
  listSkinFrames,
  type SkinTemplate,
} from "../src/index.js";

function solid(width: number, height: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

function solidRgba(width: number, height: number, rgba: [number, number, number, number]) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

function flatten(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

describe("Phase 2 PSD 还原与换皮防破坏（AUDIT-P1-14 / P1-15 / P1-18）", () => {
  it("AUDIT-P1-14：多段文字合并 data.style 与 styleRuns[0].style（不丢失字号/颜色/对齐，undefined 不覆盖）", async () => {
    const psd = {
      width: 400,
      height: 200,
      children: [
        {
          name: "title_multi",
          left: 20,
          top: 30,
          right: 260,
          bottom: 90,
          text: {
            text: "限时特惠 999",
            style: { fontSize: 36, font: { name: "PingFangSC" }, fillColor: { r: 255, g: 255, b: 255 } },
            styleRuns: [
              {
                length: 4,
                style: { fontSize: undefined, fillColor: { r: 255, g: 204, b: 0 }, fauxBold: true },
              },
              {
                length: 4,
                style: { fontSize: 28, fillColor: { r: 0, g: 255, b: 0 } },
              },
            ],
            paragraphStyle: { justification: undefined },
            paragraphStyleRuns: [{ length: 8, style: { justification: "center" } }],
          },
        } as unknown as Layer,
      ],
    } as Psd;

    const result = await convertPsd(psd, { name: "text_runs" });
    const node = flatten(result.project.root).find((n) => n.name === "title_multi");
    expect(node?.kind).toBe("text");
    expect(node?.textStyle?.fontSize).toBe(36);
    expect(node?.textStyle?.fontFamily).toBe("PingFangSC");
    expect(node?.textStyle?.color).toBe("#ffcc00");
    expect(node?.textStyle?.bold).toBe(true);
    expect(node?.textStyle?.horizontalAlign).toBe("center");
  });

  it("AUDIT-P1-15：positionRelativeToLayer 蒙版不二次叠加图层偏移；mask+realMask 只取 realMask 不平方变暗", () => {
    const base = {
      image: solidRgba(40, 40, [255, 0, 0, 255]),
      frame: { x: 100, y: 80, width: 40, height: 40 },
    };
    // 绝对文档坐标 [100, 80, 120, 120] 且 positionRelativeToLayer=true：若错误二次加 (100,80) 会移到 (200,160) 导致整层被裁空
    const masked = applyMasks(base, [
      {
        mask: {
          left: 100,
          top: 80,
          right: 120,
          bottom: 120,
          defaultColor: 0,
          positionRelativeToLayer: true,
          imageData: solid(20, 40, [255, 255, 255, 255]),
        },
        layerLeft: 100,
        layerTop: 80,
      },
    ]);
    expect(masked).toBeDefined();
    expect(masked?.frame).toEqual({ x: 100, y: 80, width: 20, height: 40 });

    // 同时存在 mask 与 realMask（灰度 128 ≈ 50%）：应只取 realMask，不二次乘算到 ~64
    const halfMask = {
      left: 0,
      top: 0,
      right: 10,
      bottom: 10,
      defaultColor: 0,
      imageData: solid(10, 10, [128, 128, 128, 255]),
    };
    const layer = { left: 0, top: 0, mask: halfMask, realMask: halfMask } as unknown as Layer;
    const picked = ownLayerMasks(layer);
    expect(picked).toHaveLength(1);
    const out = applyMasks({ image: solidRgba(10, 10, [255, 255, 255, 255]), frame: { x: 0, y: 0, width: 10, height: 10 } }, picked);
    expect(out?.image.data[3]).toBe(128);
  });

  it("AUDIT-P1-15：无图层样式时 fillOpacity < 1 仍正确生效，fillOpacity = 0 保持全透明而非退回原图", async () => {
    const placed = { image: solidRgba(8, 8, [255, 100, 50, 255]), frame: { x: 0, y: 0, width: 8, height: 8 } };

    const half = applyEffects(placed, undefined, { resolution: 72, globalAngle: 90, fillOpacity: 0.5 });
    expect(half.image.data[3]).toBeGreaterThanOrEqual(126);
    expect(half.image.data[3]).toBeLessThanOrEqual(129);

    const zero = applyEffects(placed, undefined, { resolution: 72, globalAngle: 90, fillOpacity: 0 });
    let maxAlpha = 0;
    for (let i = 3; i < zero.image.data.length; i += 4) {
      if ((zero.image.data[i] ?? 0) > maxAlpha) maxAlpha = zero.image.data[i]!;
    }
    expect(maxAlpha).toBe(0);

    // 通过 convertPsd 导入 fillOpacity=0 且无外部样式的普通图层：不应导出不透明像素节点（同级可见图层照常导出）
    const psd = {
      width: 100,
      height: 100,
      children: [
        {
          name: "visible_sibling",
          left: 0,
          top: 0,
          right: 10,
          bottom: 10,
          imageData: solid(10, 10, [0, 255, 0, 255]),
        } as Layer,
        {
          name: "invisible_fill",
          left: 10,
          top: 10,
          right: 30,
          bottom: 30,
          fillOpacity: 0,
          imageData: solid(20, 20, [255, 0, 0, 255]),
        } as Layer,
      ],
    } as Psd;
    const conv = await convertPsd(psd, { name: "fill_zero" });
    const names = flatten(conv.project.root).map((n) => n.name);
    expect(names).toContain("visible_sibling");
    expect(names).not.toContain("invisible_fill");
  });

  it("AUDIT-P1-18：图集帧防误判整图覆盖（多帧共享图集 & 单帧引用但图集外部含其他子图像素）", () => {
    // 场景 1：两个帧共享同一图集 PNG（其中一个 originalSize 碰巧等于图集尺寸）
    const sharedAtlasTemplate: SkinTemplate = {
      format: "cocos-ui-studio/skin-template",
      version: 1,
      prefab: { url: "db://assets/Test.prefab", uuid: "p1", name: "Test" },
      canvas: { width: 200, height: 200 },
      images: [{ uuid: "atlas1", url: "db://assets/atlas.png", file: "images/atlas1.png", width: 20, height: 10, ext: ".png" }],
      nodes: [
        {
          layerPath: "a",
          name: "a",
          fileId: "1",
          depth: 0,
          hasChildren: false,
          active: true,
          opacity: 1,
          rect: { x: 0, y: 0, width: 10, height: 10 },
          sprite: {
            frameUuid: "f1",
            imageUuid: "atlas1",
            frameName: "icon_a",
            rect: { x: 0, y: 0, width: 10, height: 10 },
            rotated: false,
            originalSize: { width: 20, height: 10 },
            offset: { x: -5, y: 0 },
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
            type: "simple",
            trim: true,
            color: "#ffffffff",
          },
        },
        {
          layerPath: "b",
          name: "b",
          fileId: "2",
          depth: 0,
          hasChildren: false,
          active: true,
          opacity: 1,
          rect: { x: 20, y: 0, width: 10, height: 10 },
          sprite: {
            frameUuid: "f2",
            imageUuid: "atlas1",
            frameName: "icon_b",
            rect: { x: 10, y: 0, width: 10, height: 10 },
            rotated: false,
            originalSize: { width: 10, height: 10 },
            offset: { x: 0, y: 0 },
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
            type: "simple",
            trim: false,
            color: "#ffffffff",
          },
        },
      ],
    };
    const frames = listSkinFrames(sharedAtlasTemplate);
    expect(frames.every((f) => f.whole === false)).toBe(true);

    // 场景 2：界面仅引用图集里的 1 个子图，且其 originalSize 碰巧等于图集尺寸，但右侧 (x=10..19) 存着另一张未被当前界面引用的子图（蓝色）
    const singleRefAtlas: SkinTemplate = {
      ...sharedAtlasTemplate,
      nodes: [sharedAtlasTemplate.nodes[0]!],
    };
    const atlasImg = solidRgba(20, 10, [0, 0, 0, 0]);
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 10; x += 1) {
        atlasImg.data.set([255, 0, 0, 255], (y * 20 + x) * 4); // 左半：当前引用子图（红）
      }
      for (let x = 10; x < 20; x += 1) {
        atlasImg.data.set([0, 0, 255, 255], (y * 20 + x) * 4); // 右半：未引用邻居子图（蓝）
      }
    }
    const replacement = solidRgba(20, 10, [0, 255, 0, 255]); // 新图全绿
    const applied = applyReplacements(singleRefAtlas, new Map([["atlas1", atlasImg]]), new Map([["f1", replacement]]));
    const outAtlas = applied.images.get("atlas1")!;
    expect(outAtlas).toBeDefined();
    // 左半被替换成绿，右半邻居子图必须仍保持蓝色（绝不能被整图覆盖抹掉）
    expect([outAtlas.data[0], outAtlas.data[1], outAtlas.data[2], outAtlas.data[3]]).toEqual([0, 255, 0, 255]);
    const rightIdx = (5 * 20 + 15) * 4;
    expect([outAtlas.data[rightIdx], outAtlas.data[rightIdx + 1], outAtlas.data[rightIdx + 2], outAtlas.data[rightIdx + 3]]).toEqual([0, 0, 255, 255]);
  });
});
