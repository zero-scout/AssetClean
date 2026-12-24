import { describe, expect, it } from "vitest";
import { listSkinFrames, renderSkinNode, skinNodeViews, type Rgba } from "@cocos-ui-studio/psd-import";
import { voyageLayout } from "../src/workbench/templates";
import { sampleTemplate, type SkinSample } from "../src/skin/skin-assets";
import { buildSkinProjectZip, buildSkinZip, loadSkinFolder, type SkinProject } from "../src/skin/skin-project";
import type { StudioAsset } from "../src/model";

// Node 只验证布局和绑定，真实 WebP 解码、晨曦/冰川像素及拖放在 Chromium 测试覆盖。
function fixture(sample: SkinSample) {
  const { project, keys } = voyageLayout(sample === "lobby" ? "大厅主界面" : "商城");
  const { width, height } = project.canvas;
  const assets = keys.map((key): StudioAsset => {
    const panel = ["primary", "panel", "slot", "light"].includes(key);
    return {
      id: "voyage_" + key, fileName: key + ".png", relativePath: key + ".png", source: "manual",
      width: panel ? 192 : 4, height: panel ? 96 : 4, mimeType: "image/png",
      ...(panel ? { slice: { top: 24, right: 24, bottom: 24, left: 24 } } : {}),
    };
  });
  return sampleTemplate(sample, project.root.children, assets, { width, height });
}

function pixels(width: number, height: number): Rgba {
  return { width, height, data: new Uint8Array(width * height * 4).fill(255) };
}

describe("星港换皮样例", () => {
  it.each(["shop", "lobby"] as const)("%s 的按钮保留九宫格和独立文字，坐标沿用原布局", sample => {
    const template = fixture(sample);
    const node = template.nodes.find(item => item.sprite?.imageUuid === "voyage_primary")!;
    expect(node.sprite?.type).toBe("sliced");
    expect(node.sprite?.insets).toEqual({ top: 24, right: 24, bottom: 24, left: 24 });
    expect(node.rect).toEqual(sample === "shop" ? { x: 380, y: 324, width: 180, height: 52 } :
      { x: 1274, y: 890, width: 609, height: 139 });
    const text = template.nodes.find(item => item.layerPath === node.layerPath.slice(0, node.layerPath.lastIndexOf("/")) + "/text");
    expect(text?.label?.text.trim()).toBe(sample === "shop" ? "80" : "开始冒险  »");
    expect(text?.rect).toEqual(node.rect);
    const panel = pixels(192, 96);
    // 两端 24px 都保留，中心可伸缩；缩至 52px 高时仍不得挤压边角。
    for (let y = 0; y < 96; y++) for (let x = 0; x < 192; x++) {
      panel.data[(y * 192 + x) * 4] = x;
      panel.data[(y * 192 + x) * 4 + 1] = y;
    }
    const rendered = renderSkinNode(node, new Map([["voyage_primary", panel]]))!;
    expect([rendered.width, rendered.height]).toEqual([node.rect.width, node.rect.height]);
    expect(rendered.data[(23 * rendered.width + 23) * 4]).toBe(23);
    const far = ((rendered.height - 24) * rendered.width + rendered.width - 24) * 4;
    expect([...rendered.data.subarray(far, far + 2)]).toEqual([168, 72]);
    expect(new Set(template.nodes.map(item => item.layerPath)).size).toBe(template.nodes.length);
  });

  it("商城六件商品分别换图，金币七处共享，重开后不能导出引擎更新包", async () => {
    const template = fixture("shop");
    const frames = listSkinFrames(template);
    for (const name of ["potion", "energy", "scope", "hat", "ship", "open"]) {
      expect(frames.find(frame => frame.name === name)?.nodes).toHaveLength(1);
    }
    const coin = frames.find(frame => frame.name === "coin")!;
    expect(coin.nodes).toHaveLength(7);
    const project: SkinProject = {
      source: "sample", sample: "shop", template, folderName: "星港商城", frames, views: skinNodeViews(template),
      files: new Map(), hashes: new Map(), warnings: [],
      originals: new Map(template.images.map(image => [image.uuid, pixels(image.width, image.height)])),
    };
    const edited = pixels(4, 4);
    edited.data[0] = 54;
    const { blob, fileName } = await buildSkinProjectZip(project, new Map([[coin.frameUuid, { image: edited, fileName: "coin.png" }]]));
    const reloaded = await loadSkinFolder([new File([blob], fileName)]);
    expect(reloaded.sample).toBe("shop");
    expect(reloaded.frames.find(frame => frame.name === "coin")?.nodes).toEqual(coin.nodes);
    expect(reloaded.originals.get(coin.imageUuid)?.data[0]).toBe(255);
    expect(reloaded.replacements?.get(coin.frameUuid)?.image.data[0]).toBe(54);
    await expect(buildSkinZip(reloaded, reloaded.replacements!)).rejects.toThrow("Prefab");
  });
});
