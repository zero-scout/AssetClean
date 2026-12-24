import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildFramesGuideSteps,
  FRAMES_GUIDE_STORAGE_KEY,
  isFramesGuideDone,
  markFramesGuideDone,
  resetFramesGuideDone,
} from "../src/shell/FramesStudio";
import {
  computeSlimeFramePose,
  createDemoSpriteSample,
  FRAMES_DEMO_SPEC,
  synthesizeDemoFramesPixels,
  synthesizeDemoSpriteSheetPixels,
} from "../src/tools/frames-demo";
import { sliceSpriteSheet } from "../src/tools/spritesheet";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function countOpaquePixels(data: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 0) > 20) count += 1;
  }
  return count;
}

describe("FramesStudio 引导存储状态 (ac_frames_guide_done_v1)", () => {
  const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  afterEach(() => {
    if (origLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", origLocalStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("未标记时为 false，标记后写入 ac_frames_guide_done_v1，重置后恢复 false", () => {
    const store = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, writable: true });

    expect(FRAMES_GUIDE_STORAGE_KEY).toBe("ac_frames_guide_done_v1");
    expect(isFramesGuideDone()).toBe(false);

    markFramesGuideDone();
    expect(store.getItem("ac_frames_guide_done_v1")).toBe("1");
    expect(isFramesGuideDone()).toBe(true);

    resetFramesGuideDone();
    expect(store.getItem("ac_frames_guide_done_v1")).toBeNull();
    expect(isFramesGuideDone()).toBe(false);
  });

  it("当 localStorage 不可用或抛错时静默降级不抛异常", () => {
    const brokenStore = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    Object.defineProperty(globalThis, "localStorage", { value: brokenStore, configurable: true, writable: true });

    expect(() => isFramesGuideDone()).not.toThrow();
    expect(isFramesGuideDone()).toBe(false);
    expect(() => markFramesGuideDone()).not.toThrow();
    expect(() => resetFramesGuideDone()).not.toThrow();
  });
});

describe("FramesStudio 内置零网络示例素材生成 (frames-demo.ts)", () => {
  it("元数据规格与 8 帧弹跳姿态表确定且含明显起跳与挤压变化", () => {
    expect(FRAMES_DEMO_SPEC.cols).toBe(4);
    expect(FRAMES_DEMO_SPEC.rows).toBe(2);
    expect(FRAMES_DEMO_SPEC.frameCount).toBe(8);
    expect(FRAMES_DEMO_SPEC.frameWidth).toBe(128);
    expect(FRAMES_DEMO_SPEC.frameHeight).toBe(128);
    expect(FRAMES_DEMO_SPEC.stem).toBe("demo_slime_jump");

    const poses = Array.from({ length: 8 }, (_, idx) => computeSlimeFramePose(idx));
    expect(poses[0]!.jumpY).toBe(0);
    expect(poses[1]!.scaleX).toBeGreaterThan(1.15);
    expect(poses[1]!.scaleY).toBeLessThan(0.8);
    expect(poses[4]!.jumpY).toBeGreaterThan(25);
    expect(poses[6]!.scaleX).toBeGreaterThan(1.2);

    // 确定性与越界索引取模
    expect(computeSlimeFramePose(12)).toEqual(computeSlimeFramePose(4));
    expect(computeSlimeFramePose(-1)).toEqual(computeSlimeFramePose(7));
  });

  it("离线生成 8 张 128×128 透明底帧且与 4×2 雪碧图切分结果完全一致", async () => {
    const framesA = synthesizeDemoFramesPixels();
    const framesB = synthesizeDemoFramesPixels();
    expect(framesA).toHaveLength(8);
    expect(framesA[0]!.width).toBe(128);
    expect(framesA[0]!.height).toBe(128);

    // 确定性校验
    expect(framesA[0]!.data).toEqual(framesB[0]!.data);
    expect(framesA[4]!.data).toEqual(framesB[4]!.data);

    // 透明四角 + 有效不透明主体
    for (const frame of framesA) {
      expect(frame.data[3]).toBe(0); // (0, 0) 左上角透明
      expect(frame.data[(127 * 128 + 127) * 4 + 3]).toBe(0); // (127, 127) 右下角透明
      expect(countOpaquePixels(frame.data)).toBeGreaterThan(1500);
    }

    // 蓄力帧与腾空顶点帧像素明显不同
    let diffPixels = 0;
    for (let i = 0; i < framesA[1]!.data.length; i += 4) {
      if (framesA[1]!.data[i + 3] !== framesA[4]!.data[i + 3]) diffPixels += 1;
    }
    expect(diffPixels).toBeGreaterThan(500);

    // 4×2 整图 (512×256) 可被 sliceSpriteSheet 精准切出 8 帧
    const sheet = synthesizeDemoSpriteSheetPixels();
    expect(sheet.width).toBe(512);
    expect(sheet.height).toBe(256);
    const sliced = sliceSpriteSheet(sheet, { cols: 4, rows: 2, skipEmpty: true });
    expect(sliced).toHaveLength(8);
    expect(sliced[0]!.width).toBe(128);
    expect(sliced[0]!.height).toBe(128);
    expect(sliced[3]!.data).toEqual(framesA[3]!.data);

    // createDemoSpriteSample 零网络完整产出
    const sample = await createDemoSpriteSample();
    expect(sample.spec.stem).toBe("demo_slime_jump");
    expect(sample.frames).toHaveLength(8);
    expect(sample.sheetPixels.width).toBe(512);
    expect(sample.sheetPixels.height).toBe(256);
  });
});

describe("FramesStudio 4 步聚光灯引导步骤定义", () => {
  it("包含 4 步目标区选择器与第 2 / 第 4 步快捷试玩动作", () => {
    const onUploadDemo = vi.fn();
    const onPreviewDemo = vi.fn();

    const emptySteps = buildFramesGuideSteps({
      hasFrames: false,
      frameCount: 0,
      onLoadDemoFromUpload: onUploadDemo,
      onLoadDemoForPreview: onPreviewDemo,
    });

    expect(emptySteps).toHaveLength(4);
    expect(emptySteps.map((s) => s.id)).toEqual([
      "frames-tabs",
      "frames-upload",
      "frames-bg",
      "frames-preview-export",
    ]);
    expect(emptySteps.map((s) => s.short)).toEqual([
      "选择来源模式",
      "导入或试玩",
      "去背与对齐",
      "筛选与导出",
    ]);
    for (const step of emptySteps) {
      expect(step.short).not.toMatch(/^\d+\s*[.、]/);
    }
    expect(emptySteps[0]!.primary?.selector).toContain('data-frames-tour="frames-tabs"');
    expect(emptySteps[1]!.primary?.selector).toContain('data-frames-tour="frames-upload"');
    expect(emptySteps[2]!.primary?.selector).toContain('data-frames-tour="frames-bg"');
    expect(emptySteps[3]!.primary?.selector).toContain('data-frames-tour="frames-preview-export"');

    // 第 2 步自带一键试玩
    expect(emptySteps[1]!.quickAction?.label).toBe("载入示例素材试玩");
    emptySteps[1]!.quickAction?.run();
    expect(onUploadDemo).toHaveBeenCalledTimes(1);

    // 尚未出帧时，第 4 步提供载入 8 帧示例预览兜底动作
    expect(emptySteps[3]!.quickAction?.label).toBe("载入 8 帧示例预览");
    emptySteps[3]!.quickAction?.run();
    expect(onPreviewDemo).toHaveBeenCalledTimes(1);

    // 已有帧后，第 2 步与第 4 步标记完成且第 4 步无需重复载入按钮
    const readySteps = buildFramesGuideSteps({
      hasFrames: true,
      frameCount: 8,
      onLoadDemoFromUpload: onUploadDemo,
      onLoadDemoForPreview: onPreviewDemo,
    });
    expect(readySteps[1]!.done).toBe(true);
    expect(readySteps[1]!.badge).toContain("8");
    expect(readySteps[3]!.done).toBe(true);
    expect(readySteps[3]!.badge).toContain("8");
    expect(readySteps[3]!.quickAction).toBeNull();
  });
});
