import { encodePngStored, SKIN_TEMPLATE_FORMAT } from "@cocos-ui-studio/psd-import";
import { expect, it } from "vitest";
import { loadDroppedSkinFolder, loadSkinFolder } from "../src/skin/skin-project";

it("拖入的目录按完整路径和所有读取批次匹配贴图，与文件夹选择器结果一致", async () => {
  const pixel = new Uint8Array([12, 34, 56, 255]);
  const png = encodePngStored({ width: 1, height: 1, data: pixel });
  const image = new File([Uint8Array.from(png)], "icon.png");
  const manifest = new File([JSON.stringify({
    format: SKIN_TEMPLATE_FORMAT, version: 1, nodes: [],
    canvas: { width: 1, height: 1 }, prefab: { name: "Shop", url: "Shop.prefab", uuid: "shop" },
    images: [{ uuid: "icon", url: "db://assets/icon.png", file: "images/icon.png", ext: ".png", width: 1, height: 1 }],
  })], "template.json");
  const fileEntry = (path: string, file: File) => ({
    isFile: true, fullPath: `/Shop/${path}`, file: (read: (value: File) => void) => read(file),
  });
  const directory = (batches: unknown[][]) => ({
    isDirectory: true,
    createReader: () => ({ readEntries: (read: (batch: unknown[]) => void) => read(batches.shift() ?? []) }),
  });
  const root = directory([
    [fileEntry("template.json", manifest)],
    [directory([[fileEntry("images/icon.png", image)]])],
  ]);
  const dropped = await loadDroppedSkinFolder({ items: [{ webkitGetAsEntry: () => root }] } as unknown as DataTransfer);
  expect(dropped.folderName).toBe("Shop");
  expect(dropped.warnings).toEqual([]);
  expect(dropped.originals.get("icon")?.data).toEqual(pixel);
  Object.defineProperty(image, "webkitRelativePath", { value: "Shop/images/icon.png" });
  Object.defineProperty(manifest, "webkitRelativePath", { value: "Shop/template.json" });
  expect(await loadSkinFolder([image, manifest])).toEqual(dropped);
});
