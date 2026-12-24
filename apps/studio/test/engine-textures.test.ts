import { encodePngStored } from "@cocos-ui-studio/psd-import";
import { describe, expect, it } from "vitest";
import { createProject, type StudioAsset } from "../src/model";
import { prepareEngineProject } from "../src/engines/textures";
import { readPngDimensions } from "../src/engines/xml";
import { sha256Hex } from "../src/engines/hash";

const bytes = Uint8Array.from(encodePngStored({ width: 2, height: 2, data: new Uint8Array(16).fill(123) }));
const blob = new Blob([bytes], { type: "image/png" });
function asset(id: string, fileName: string): StudioAsset {
  return {
    id, fileName, relativePath: "assets/" + fileName, source: "png", blob, contentHash: sha256Hex(bytes),
    mimeType: "image/png", width: 2, height: 2, slice: { top: 0, left: 1, right: 0, bottom: 1 },
  };
}

describe("引擎贴图交付", () => {
  it("保留合法 PNG 原路径，转换时避让大小写冲突及位图字纹理，重复导出不改项目", async () => {
    const original = createProject("重复交付");
    const source = { ...asset("a", "port.webp"), mimeType: "image/webp" };
    const png = asset("b", "Port.PNG");
    const font = { ...asset("c", "count.fnt"), kind: "bitmap-font" as const, texturePath: "assets/port_2.png" };
    original.assets.push(source, png, font, asset("d", "port.png"));
    const copy = await prepareEngineProject(original);
    const again = await prepareEngineProject(original);
    const paths = copy.assets.map(a => a.relativePath);
    expect(paths).toEqual(["assets/port_3.png", "assets/Port.PNG", "assets/count.fnt", "assets/port_4.png"]);
    expect(again.assets.map(a => a.relativePath)).toEqual(paths);
    expect(copy.assets[1]).toBe(png);
    expect(copy.assets[2]).toBe(font);
    expect(copy.assets[0]).toMatchObject({ id: "a", fileName: "port.png", mimeType: "image/png", slice: source.slice, contentHash: source.contentHash });
    expect(copy.assets[0].blob).toBe(blob);
    expect(original.assets[0]).toMatchObject({ relativePath: "assets/port.webp", mimeType: "image/webp" });
  });

  it("不可仅凭前四个字节认定 PNG，校验签名和 IHDR", () => {
    expect(readPngDimensions(bytes.subarray(0, 24))).toEqual({ width: 2, height: 2 });
    for (const offset of [4, 7, 11, 12, 15]) {
      const bad = bytes.slice();
      bad[offset] ^= 1;
      expect(readPngDimensions(bad)).toBeUndefined();
    }
  });
});
