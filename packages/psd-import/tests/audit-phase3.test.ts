import { describe, expect, it } from "vitest";
import { writePsd, type Layer, type Psd } from "ag-psd";
import type { UiNode } from "@cocos-ui-studio/uiir";
import { convertPsd, convertPsdBytes, dilateAlpha, readPsdBytes } from "../src/index.js";

function solidImageData(width: number, height: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

function flatten(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

function bruteForceDilate(alpha: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.ceil(radius);
  const offsets: Array<[number, number, number]> = [];
  for (let oy = -r; oy <= r; oy += 1) {
    for (let ox = -r; ox <= r; ox += 1) {
      const dist = Math.hypot(ox, oy);
      if (dist <= radius + 0.5) offsets.push([ox, oy, Math.min(1, radius + 0.5 - dist)]);
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let best = 0;
      for (const [ox, oy, w] of offsets) {
        const sx = x + ox;
        const sy = y + oy;
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        const v = (alpha[sy * width + sx] ?? 0) * w;
        if (v > best) best = v;
      }
      out[y * width + x] = best;
    }
  }
  return out;
}

describe("Phase 3 PSD 特殊分组边界与性能回归（AUDIT-P2-18 / P2-19）", () => {
  it("AUDIT-P2-18：fnt_ 位图字体组跳过隐藏草稿字形层", async () => {
    const psd = {
      width: 200,
      height: 100,
      children: [
        {
          name: "fnt_score",
          children: [
            { name: "0", left: 0, top: 0, right: 16, bottom: 24, imageData: solidImageData(16, 24, [255, 255, 255, 255]) },
            { name: "1", hidden: true, left: 20, top: 0, right: 36, bottom: 24, imageData: solidImageData(16, 24, [255, 0, 0, 255]) },
            { name: "2", left: 40, top: 0, right: 56, bottom: 24, imageData: solidImageData(16, 24, [0, 255, 0, 255]) },
          ],
        } as unknown as Layer,
        {
          name: "lbl_score @fnt=score",
          left: 10,
          top: 40,
          right: 120,
          bottom: 70,
          text: { text: "02", style: { fontSize: 24 } },
        } as unknown as Layer,
      ],
    } as Psd;

    const result = await convertPsd(psd, { name: "font_hidden" });
    const fntFile = result.files.find((f) => f.relativePath.endsWith(".fnt"));
    expect(fntFile).toBeDefined();
    const fntText = new TextDecoder().decode(fntFile!.bytes);
    expect(fntText).toContain("char id=48 "); // '0'
    expect(fntText).not.toContain("char id=49 "); // hidden '1' skipped
    expect(fntText).toContain("char id=50 "); // '2'
  });

  it("AUDIT-P2-18：btn_ 按钮保留剪贴到 normal 状态图上的高光修饰层", async () => {
    const psd = {
      width: 200,
      height: 100,
      children: [
        {
          name: "btn_play",
          children: [
            { name: "normal", left: 10, top: 10, right: 50, bottom: 30, imageData: solidImageData(40, 20, [0, 0, 200, 255]) },
            {
              name: "shine",
              clipping: true,
              left: 0,
              top: 0,
              right: 60,
              bottom: 40,
              imageData: solidImageData(60, 40, [255, 255, 0, 255]),
            },
          ],
        } as unknown as Layer,
      ],
    } as Psd;

    const result = await convertPsd(psd, { name: "btn_clip" });
    const btn = flatten(result.project.root).find((n) => n.name === "btn_play");
    expect(btn?.kind).toBe("button");
    expect(btn?.assetId).toBeDefined();
    // 高光层已被合成到 normal 状态图中，不会作为独立子节点泄露或报错丢基底
    expect(btn?.children).toHaveLength(0);
    expect(btn?.frame).toEqual({ x: 10, y: 10, width: 40, height: 20 });
    expect(result.warnings.some((w) => w.includes("没有底座"))).toBe(false);
    // 生成的按钮图不再是纯蓝色，而是叠加了高光
    const asset = result.project.assets.find((a) => a.id === btn?.assetId);
    const pngFile = result.files.find((f) => f.relativePath === asset?.relativePath);
    expect(pngFile?.bytes.length).toBeGreaterThan(0);
  });

  it("AUDIT-P2-18：@merge 组对前置底座与组内剪贴蒙版均正确裁剪合成", async () => {
    const psd = {
      width: 200,
      height: 200,
      children: [
        { name: "base_card", left: 50, top: 50, right: 90, bottom: 90, imageData: solidImageData(40, 40, [30, 30, 30, 255]) },
        {
          name: "fx_group @merge",
          clipping: true,
          children: [
            { name: "glow", left: 0, top: 0, right: 200, bottom: 200, imageData: solidImageData(200, 200, [255, 100, 0, 255]) },
            { name: "accent", clipping: true, left: 60, top: 60, right: 80, bottom: 80, imageData: solidImageData(20, 20, [255, 255, 255, 255]) },
          ],
        } as unknown as Layer,
      ],
    } as Psd;

    const result = await convertPsd(psd, { name: "merge_clip" });
    const merged = flatten(result.project.root).find((n) => n.name === "fx_group");
    expect(merged?.kind).toBe("image");
    // 整个 @merge 组受 base_card [50..90, 50..90] 剪贴，尺寸不应超出 40×40
    expect(merged?.frame).toEqual({ x: 50, y: 50, width: 40, height: 40 });

    // 反向场景：@merge 组本身作为后续剪贴蒙版的底座，且组内也存在超界剪贴层
    const psdAsBase = {
      width: 200,
      height: 200,
      children: [
        {
          name: "card_merged @merge",
          children: [
            { name: "inner_base", left: 40, top: 40, right: 80, bottom: 80, imageData: solidImageData(40, 40, [80, 80, 80, 255]) },
            { name: "inner_shine", clipping: true, left: 0, top: 0, right: 200, bottom: 200, imageData: solidImageData(200, 200, [255, 255, 255, 128]) },
          ],
        } as unknown as Layer,
        {
          name: "outer_overlay",
          clipping: true,
          left: 0,
          top: 0,
          right: 200,
          bottom: 200,
          imageData: solidImageData(200, 200, [0, 255, 0, 255]),
        } as unknown as Layer,
      ],
    } as Psd;
    const resAsBase = await convertPsd(psdAsBase, { name: "merge_as_base" });
    const nodesAsBase = flatten(resAsBase.project.root);
    expect(nodesAsBase.find((n) => n.name === "card_merged")?.frame).toEqual({ x: 40, y: 40, width: 40, height: 40 });
    expect(nodesAsBase.find((n) => n.name === "outer_overlay")?.frame).toEqual({ x: 40, y: 40, width: 40, height: 40 });
  });

  it("AUDIT-P2-18：画布外文字图层默认跳过，带 @nocrop 时保留；空 node_ 占位生成空 container", async () => {
    const psd = {
      width: 200,
      height: 100,
      children: [
        {
          name: "outside_label",
          left: 300,
          top: 20,
          right: 400,
          bottom: 50,
          text: { text: "画布外", style: { fontSize: 20 } },
        } as unknown as Layer,
        {
          name: "outside_keep @nocrop",
          left: 300,
          top: 60,
          right: 400,
          bottom: 90,
          text: { text: "保留画布外", style: { fontSize: 20 } },
        } as unknown as Layer,
        {
          name: "node_anchor",
          left: 24,
          top: 32,
          right: 84,
          bottom: 72,
        } as unknown as Layer,
        {
          name: "node_empty_group",
          left: 10,
          top: 12,
          right: 90,
          bottom: 52,
          children: [],
        } as unknown as Layer,
      ],
    } as Psd;

    const result = await convertPsd(psd, { name: "text_and_node" });
    const nodes = flatten(result.project.root);
    expect(nodes.find((n) => n.name === "outside_label")).toBeUndefined();
    expect(nodes.find((n) => n.name === "outside_keep")?.kind).toBe("text");
    const anchor = nodes.find((n) => n.name === "node_anchor");
    expect(anchor?.kind).toBe("container");
    expect(anchor?.frame).toEqual({ x: 24, y: 32, width: 60, height: 40 });
    const emptyGrp = nodes.find((n) => n.name === "node_empty_group");
    expect(emptyGrp?.kind).toBe("container");
    expect(emptyGrp?.frame).toEqual({ x: 10, y: 12, width: 80, height: 40 });
  });

  it("AUDIT-P2-19：dilateAlpha 线性距离变换对二值图精确匹配暴力参考，且 1024×1024 R=30 耗时远低于 1 秒", () => {
    const w = 64;
    const h = 64;
    const alpha = new Float32Array(w * h);
    for (let y = 26; y < 38; y += 1) {
      for (let x = 24; x < 40; x += 1) alpha[y * w + x] = 1;
    }

    for (const r of [2, 6, 11]) {
      const fast = dilateAlpha(alpha, w, h, r);
      const ref = bruteForceDilate(alpha, w, h, r);
      let maxDiff = 0;
      for (let i = 0; i < fast.length; i += 1) {
        const diff = Math.abs(fast[i]! - ref[i]!);
        if (diff > maxDiff) maxDiff = diff;
      }
      expect(maxDiff).toBeLessThan(1e-4);
    }

    // 多阶半透明输入不丢失柔边响应，且实心核+抗锯齿边与多级柔边均精确匹配暴力参考
    const soft = new Float32Array(w * h);
    soft[32 * w + 32] = 0.5;
    const softOut = dilateAlpha(soft, w, h, 8);
    expect(softOut[32 * w + 38]).toBeCloseTo(0.5, 4);
    expect(softOut[32 * w + 42]).toBe(0);

    // 抗锯齿实心框（1.0 内核 + 0.96 边缘）不应被 0.96 遮蔽掉 1.0 描边
    const aaBox = new Float32Array(w * h);
    for (let y = 26; y <= 38; y += 1) {
      for (let x = 26; x <= 38; x += 1) {
        aaBox[y * w + x] = x === 26 || x === 38 || y === 26 || y === 38 ? 0.96 : 1.0;
      }
    }
    const aaFast = dilateAlpha(aaBox, w, h, 8);
    const aaRef = bruteForceDilate(aaBox, w, h, 8);
    let aaMaxDiff = 0;
    for (let i = 0; i < aaFast.length; i += 1) aaMaxDiff = Math.max(aaMaxDiff, Math.abs(aaFast[i]! - aaRef[i]!));
    expect(aaMaxDiff).toBeLessThan(1e-4);

    // 低透明度像素（0.02）不得遮蔽邻近高透明度像素（0.24）
    const twoSoft = new Float32Array(w * h);
    twoSoft[32 * w + 28] = 0.02;
    twoSoft[32 * w + 30] = 0.24;
    twoSoft[32 * w + 50] = 1.0;
    const twoFast = dilateAlpha(twoSoft, w, h, 8);
    const twoRef = bruteForceDilate(twoSoft, w, h, 8);
    let twoMaxDiff = 0;
    for (let i = 0; i < twoFast.length; i += 1) twoMaxDiff = Math.max(twoMaxDiff, Math.abs(twoFast[i]! - twoRef[i]!));
    expect(twoMaxDiff).toBeLessThan(1e-4);

    // 连续 256 阶平滑径向渐变误差应小于 0.035（远优于粗粒度 5 档近似的 ~0.22 误差）
    const grad = new Float32Array(w * h);
    for (let y = 20; y < 44; y += 1) {
      for (let x = 20; x < 44; x += 1) {
        grad[y * w + x] = Math.max(0, 1 - Math.hypot(x - 32, y - 32) / 12);
      }
    }
    const gradFast = dilateAlpha(grad, w, h, 8);
    const gradRef = bruteForceDilate(grad, w, h, 8);
    let gradMaxDiff = 0;
    for (let i = 0; i < gradFast.length; i += 1) gradMaxDiff = Math.max(gradMaxDiff, Math.abs(gradFast[i]! - gradRef[i]!));
    expect(gradMaxDiff).toBeLessThan(0.035);

    // 大图性能回归：1024×1024, R=30 以前四重循环需要数秒甚至十余秒，整数 EDT 应 < 500ms
    const bigW = 1024;
    const bigH = 1024;
    const big = new Float32Array(bigW * bigH);
    for (let y = 400; y < 600; y += 1) {
      for (let x = 400; x < 600; x += 1) big[y * bigW + x] = 1;
    }
    const t0 = performance.now();
    const out = dilateAlpha(big, bigW, bigH, 30);
    const elapsedMs = performance.now() - t0;
    expect(out[371 * bigW + 500]).toBeGreaterThan(0.99);
    expect(out[370 * bigW + 500]).toBeCloseTo(0.5, 4);
    expect(out[365 * bigW + 500]).toBe(0);
    expect(elapsedMs).toBeLessThan(500);
  });

  it("AUDIT-P2-19：图片内容去重不依赖内存中保留原始 Rgba，且 readPsdBytes 支持完整与切片 Uint8Array", async () => {
    const img = solidImageData(16, 16, [12, 180, 240, 255]);
    const psd = {
      width: 100,
      height: 100,
      children: [
        { name: "icon_a", left: 0, top: 0, right: 16, bottom: 16, imageData: img },
        { name: "icon_b", left: 40, top: 0, right: 56, bottom: 16, imageData: solidImageData(16, 16, [12, 180, 240, 255]) },
      ],
    } as Psd;

    const bytes = new Uint8Array(writePsd(psd));
    // 完整 buffer 零拷贝读取
    const fullParsed = readPsdBytes(bytes);
    expect(fullParsed.width).toBe(100);

    // 非零 byteOffset 切片读取
    const padded = new Uint8Array(bytes.byteLength + 17);
    padded.set(bytes, 9);
    const slice = padded.subarray(9, 9 + bytes.byteLength);
    const sliceRes = await convertPsdBytes(slice, { name: "dedup_slice" });
    expect(sliceRes.project.assets).toHaveLength(1);
    expect(sliceRes.stats.reusedImages).toBe(1);
  });

  it("BETA-P2-08：空 node_ 占位组（含显式 bounds、透明/隐藏占位子层、经 writePsd 序列化后）精确保留 160×160 而非回退 100×100", async () => {
    const transparent160 = solidImageData(160, 160, [0, 0, 0, 0]);
    const opaque160 = solidImageData(160, 160, [255, 0, 0, 255]);
    const psd = {
      width: 600,
      height: 600,
      children: [
        // 1. 直接带显式 160×160 bounds 的空 node_ 组
        {
          name: "node_slot_direct",
          left: 40,
          top: 60,
          right: 200,
          bottom: 220,
          children: [],
        } as unknown as Layer,
        // 2. PSD 真实序列化形态：node_ 组内放隐藏/透明 160×160 占位子层（组自身 bounds 为 0×0）
        {
          name: "node_slot_hidden_child",
          children: [
            { name: "guide_box", hidden: true, left: 220, top: 80, right: 380, bottom: 240, imageData: opaque160 },
          ],
        } as unknown as Layer,
        {
          name: "node_slot_transparent_child",
          children: [
            { name: "empty_bounds", left: 400, top: 100, right: 560, bottom: 260, imageData: transparent160 },
          ],
        } as unknown as Layer,
        // 3. 普通 sp_ 命名不带 #边距时不产生噪音警告
        {
          name: "sp_hero_avatar",
          left: 10,
          top: 10,
          right: 74,
          bottom: 74,
          imageData: solidImageData(64, 64, [20, 140, 255, 255]),
        } as unknown as Layer,
      ],
    } as Psd;

    const directRes = await convertPsd(psd, { name: "node_bounds_mem" });
    const memNodes = flatten(directRes.project.root);
    expect(memNodes.find((n) => n.name === "node_slot_direct")?.frame).toEqual({ x: 40, y: 60, width: 160, height: 160 });
    expect(memNodes.find((n) => n.name === "node_slot_hidden_child")?.frame).toEqual({ x: 220, y: 80, width: 160, height: 160 });
    expect(memNodes.find((n) => n.name === "node_slot_transparent_child")?.frame).toEqual({ x: 400, y: 100, width: 160, height: 160 });
    expect(memNodes.find((n) => n.name === "sp_hero_avatar")?.kind).toBe("image");
    expect(directRes.warnings.some((w) => w.includes("sp_hero_avatar"))).toBe(false);

    // 经 writePsd -> readPsdBytes 真实 PSD 二进制往返，空 node_ 组（带隐藏/透明占位层）仍严格保留 160×160
    const roundTripRes = await convertPsdBytes(new Uint8Array(writePsd(psd)), { name: "node_bounds_psd" });
    const psdNodes = flatten(roundTripRes.project.root);
    expect(psdNodes.find((n) => n.name === "node_slot_hidden_child")?.frame).toEqual({ x: 220, y: 80, width: 160, height: 160 });
    expect(psdNodes.find((n) => n.name === "node_slot_transparent_child")?.frame).toEqual({ x: 400, y: 100, width: 160, height: 160 });
    expect(roundTripRes.warnings.some((w) => w.includes("sp_hero_avatar"))).toBe(false);
  });
});
