import { describe, expect, it } from "vitest";
import { encodePng } from "@cocos-ui-studio/psd-import";
import { assertValidProject } from "@cocos-ui-studio/uiir";
import { createNode, createProject, toUiProject, type StudioAnimation } from "../src/model";
import { buildProjectZipBlob, parseProjectZip } from "../src/project-package";
import type { Pixels } from "../src/tools/image";
import {
  alignFrames,
  buildAiSpriteSheetPrompt,
  buildCocosAnimClipJson,
  naturalSortFiles,
  playbackSequence,
  sliceSpriteSheet,
} from "../src/tools/spritesheet";

function makeCanvasPixels(width: number, height: number, fill: [number, number, number, number] = [0, 0, 0, 0]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = fill[3];
  }
  return { width, height, data };
}

function paintRect(pixels: Pixels, rx: number, ry: number, rw: number, rh: number, rgba: [number, number, number, number]) {
  for (let y = ry; y < ry + rh; y += 1) {
    for (let x = rx; x < rx + rw; x += 1) {
      if (x < 0 || y < 0 || x >= pixels.width || y >= pixels.height) continue;
      const idx = (y * pixels.width + x) * 4;
      pixels.data[idx] = rgba[0];
      pixels.data[idx + 1] = rgba[1];
      pixels.data[idx + 2] = rgba[2];
      pixels.data[idx + 3] = rgba[3];
    }
  }
}

function alphaAt(pixels: Pixels, x: number, y: number): number {
  return pixels.data[(y * pixels.width + x) * 4 + 3] ?? 0;
}

describe("序列帧切分、对齐与工程序列化闭环", () => {
  it("sliceSpriteSheet 按网格切分、抠纯色底并自动跳过空白尾帧", () => {
    // 24x24 雪碧图（2x2，每格 12x12），白底，仅前 3 格绘制不同颜色方块
    const sheet = makeCanvasPixels(24, 24, [255, 255, 255, 255]);
    paintRect(sheet, 2, 2, 6, 6, [220, 40, 40, 255]);
    paintRect(sheet, 14, 3, 6, 6, [40, 180, 70, 255]);
    paintRect(sheet, 3, 15, 6, 6, [40, 90, 230, 255]);

    const frames = sliceSpriteSheet(sheet, {
      cols: 2,
      rows: 2,
      cleanup: "solid",
      tolerance: 18,
      skipEmpty: true,
    });

    expect(frames).toHaveLength(3);
    expect(frames[0]!.width).toBe(12);
    expect(frames[0]!.height).toBe(12);
    // 左上角白底应变为透明，内部图案应不透明
    expect(alphaAt(frames[0]!, 0, 0)).toBe(0);
    expect(alphaAt(frames[0]!, 4, 4)).toBe(255);
    expect(alphaAt(frames[1]!, 4, 5)).toBe(255);
    expect(alphaAt(frames[2]!, 5, 5)).toBe(255);
  });

  it("sliceSpriteSheet 正确处理外边距与帧间距", () => {
    // margin=2, spacing=2, 2x1, cell=6x6 => total width = 2 + 6 + 2 + 6 + 2 = 18, height = 2 + 6 + 2 = 10
    const sheet = makeCanvasPixels(18, 10, [0, 0, 0, 0]);
    paintRect(sheet, 2, 2, 6, 6, [255, 0, 0, 255]);
    paintRect(sheet, 10, 2, 6, 6, [0, 255, 0, 255]);

    const frames = sliceSpriteSheet(sheet, { cols: 2, rows: 1, margin: 2, spacing: 2, skipEmpty: true });
    expect(frames).toHaveLength(2);
    expect(frames[0]!.width).toBe(6);
    expect(frames[0]!.height).toBe(6);
    expect(frames[1]!.data[0]).toBe(0);
    expect(frames[1]!.data[1]).toBe(255);
  });

  it("alignFrames 支持脚底对齐与中心对齐到统一画布尺寸", () => {
    const f1 = makeCanvasPixels(12, 12);
    paintRect(f1, 2, 2, 4, 4, [255, 100, 0, 255]);
    const f2 = makeCanvasPixels(12, 12);
    paintRect(f2, 1, 1, 6, 8, [0, 120, 255, 255]);

    const bottomAligned = alignFrames([f1, f2], "bottom");
    expect(bottomAligned).toHaveLength(2);
    expect(bottomAligned[0]!.width).toBe(6);
    expect(bottomAligned[0]!.height).toBe(8);
    // f1 高 4px，脚底对齐后顶 4 行应透明，第 4~7 行中心 4px 应不透明
    expect(alphaAt(bottomAligned[0]!, 3, 2)).toBe(0);
    expect(alphaAt(bottomAligned[0]!, 3, 6)).toBe(255);

    const centerAligned = alignFrames([f1, f2], "center");
    expect(centerAligned[0]!.height).toBe(8);
    expect(alphaAt(centerAligned[0]!, 3, 1)).toBe(0);
    expect(alphaAt(centerAligned[0]!, 3, 3)).toBe(255);
  });

  it("playbackSequence 按 loop / pingpong / once 生成正确帧序列", () => {
    expect(playbackSequence(0, "loop")).toEqual([]);
    expect(playbackSequence(4, "loop")).toEqual([0, 1, 2, 3]);
    expect(playbackSequence(4, "once")).toEqual([0, 1, 2, 3]);
    expect(playbackSequence(4, "pingpong")).toEqual([0, 1, 2, 3, 2, 1]);
    expect(playbackSequence(2, "pingpong")).toEqual([0, 1]);
  });

  it("naturalSortFiles 按数字自然顺序排序序列帧文件", () => {
    const sorted = naturalSortFiles([
      { name: "hero_attack_10.png" },
      { name: "hero_attack_2.png" },
      { name: "hero_attack_1.png" },
      { name: "hero_attack_12.png" },
    ]);
    expect(sorted.map((item) => item.name)).toEqual([
      "hero_attack_1.png",
      "hero_attack_2.png",
      "hero_attack_10.png",
      "hero_attack_12.png",
    ]);
  });

  it("buildAiSpriteSheetPrompt 与 buildCocosAnimClipJson 输出规范格式", () => {
    const prompt = buildAiSpriteSheetPrompt("golden coin", {
      cols: 4,
      rows: 2,
      motion: "360 spin",
      stylePrompt: "Q版卡通",
      transparent: true,
    });
    expect(prompt).toContain("4x2 grid");
    expect(prompt).toContain("8 animation frames");
    expect(prompt).toContain("pure transparent background");
    expect(prompt).toContain("no grid divider lines");

    const clip = JSON.parse(buildCocosAnimClipJson("coin_spin", 15, "pingpong", ["coin_001", "coin_002", "coin_003"]));
    expect(clip.__type__).toBe("cc.AnimationClip");
    expect(clip._name).toBe("coin_spin");
    expect(clip.sample).toBe(15);
    expect(clip.wrapMode).toBe(22);
    expect(clip.frameCount).toBe(3);
  });

  it("StudioAnimation 与 nodeAnimations 在 toUiProject 被剥离，并完整往返 .assetclean.zip", async () => {
    const project = createProject("动画工程测试", 960, 640);
    const animNode = { ...createNode("image", "manual"), id: "n_fx", name: "FX" };
    project.root.children.push(animNode);

    const png1 = await encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });
    const png2 = await encodePng({ width: 2, height: 2, data: new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]) });
    const anim: StudioAnimation = {
      id: "anim_fx_1",
      name: "spark_loop",
      fps: 16,
      loop: "pingpong",
      width: 2,
      height: 2,
      frames: [
        { id: "f_1", name: "spark_001.png", width: 2, height: 2, blob: new Blob([png1 as BlobPart], { type: "image/png" }) },
        { id: "f_2", name: "spark_002.png", width: 2, height: 2, blob: new Blob([png2 as BlobPart], { type: "image/png" }) },
      ],
      plist: "<plist>mock</plist>",
      createdAt: 1700000000000,
    };
    project.animations = [anim];
    project.nodeAnimations = { n_fx: "anim_fx_1" };

    // UIIR 导出必须完全剥离工作室动画字段
    const uiir = toUiProject(project);
    expect("animations" in uiir).toBe(false);
    expect("nodeAnimations" in uiir).toBe(false);
    expect(() => assertValidProject(uiir)).not.toThrow();

    // .assetclean.zip 往返还原
    const zipBlob = await buildProjectZipBlob(project, { source: "blank", warnings: [] });
    const parsed = await parseProjectZip(zipBlob);
    expect(parsed.kind).toBe("single");
    if (parsed.kind !== "single") throw new Error("unexpected bundle");

    const restored = parsed.item.project;
    expect(restored.nodeAnimations).toEqual({ n_fx: "anim_fx_1" });
    expect(restored.animations).toHaveLength(1);
    expect(restored.animations![0]!.name).toBe("spark_loop");
    expect(restored.animations![0]!.fps).toBe(16);
    expect(restored.animations![0]!.loop).toBe("pingpong");
    expect(restored.animations![0]!.plist).toBe("<plist>mock</plist>");
    expect(restored.animations![0]!.frames).toHaveLength(2);
    expect(restored.animations![0]!.frames[0]!.blob.size).toBeGreaterThan(0);
    expect(restored.animations![0]!.frames[1]!.blob.size).toBeGreaterThan(0);
  });
});
