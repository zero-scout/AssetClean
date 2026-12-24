import { describe, expect, it } from "vitest";
import { writePsd, type Layer } from "ag-psd";
import {
  decodePng,
  encodePng,
  extractFrame,
  maxDifference,
  nineSlice,
  psdToSkin,
  readPsdBytes,
  renderSprite,
  templateToPsd,
  writeFrame,
  type Rgba,
  type SkinTemplate,
  type SkinTemplateNode,
} from "../src/index.js";

function image(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.set(paint(x, y), (y * width + x) * 4);
  return { width, height, data };
}

// 面板：四角各一种颜色，中间灰色，便于检查九宫格反算
const panel = image(40, 30, (x, y) => {
  if (x < 8 && y < 8) return [255, 0, 0, 255];
  if (x >= 32 && y < 8) return [0, 255, 0, 255];
  if (x < 8 && y >= 22) return [0, 0, 255, 255];
  if (x >= 32 && y >= 22) return [255, 255, 0, 255];
  return [128, 128, 128, 255];
});
const icon = image(16, 16, (x, y) => [x * 16, y * 16, 100, 255]);
const background = image(50, 25, (x) => [x * 5, 60, 120, 255]);
// 图集：左上一块普通帧，右边一块顺时针旋转 90° 存放的帧（帧本身 10×20，在图集里占 20×10）
const atlas = image(64, 64, (x, y) => (x >= 30 && x < 50 && y >= 5 && y < 15 ? [10 + (x - 30) * 10, 200, (y - 5) * 20, 255] : [0, 0, 0, 0]));

const frameBase = { offset: { x: 0, y: 0 }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, trim: true, color: "#ffffffff", rotated: false } as const;

function templateFixture(): SkinTemplate {
  const nodes: SkinTemplateNode[] = [
    {
      layerPath: "背景", name: "背景", fileId: "a", depth: 1, hasChildren: false, active: true, opacity: 1,
      rect: { x: 0, y: 0, width: 200, height: 100 },
      sprite: { ...frameBase, frameUuid: "bg@f", imageUuid: "bg", rect: { x: 0, y: 0, width: 50, height: 25 }, originalSize: { width: 50, height: 25 }, type: "simple" },
    },
    { layerPath: "面板/面板", name: "面板", fileId: "b", depth: 1, hasChildren: true, active: true, opacity: 1, rect: { x: 40, y: 10, width: 120, height: 80 },
      sprite: { ...frameBase, frameUuid: "panel@f", imageUuid: "panel", rect: { x: 0, y: 0, width: 40, height: 30 }, originalSize: { width: 40, height: 30 }, insets: { top: 8, right: 8, bottom: 8, left: 8 }, type: "sliced" } },
    { layerPath: "面板/图标", name: "图标", fileId: "c", depth: 2, hasChildren: false, active: true, opacity: 1, rect: { x: 50, y: 20, width: 16, height: 16 },
      sprite: { ...frameBase, frameUuid: "icon@f", imageUuid: "icon", rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 16, height: 16 }, type: "simple" } },
    { layerPath: "面板/图标#2", name: "图标", fileId: "d", depth: 2, hasChildren: false, active: true, opacity: 1, rect: { x: 80, y: 20, width: 32, height: 32 },
      sprite: { ...frameBase, frameUuid: "icon@f", imageUuid: "icon", rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 16, height: 16 }, type: "simple" } },
    { layerPath: "面板/隐藏的", name: "隐藏的", fileId: "e", depth: 2, hasChildren: false, active: false, opacity: 1, rect: { x: 120, y: 20, width: 16, height: 16 },
      sprite: { ...frameBase, frameUuid: "icon@f", imageUuid: "icon", rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 16, height: 16 }, type: "simple" } },
    { layerPath: "面板/标题", name: "标题", fileId: "f", depth: 2, hasChildren: false, active: true, opacity: 1, rect: { x: 60, y: 60, width: 80, height: 20 }, label: { text: "签到", fontSize: 16, color: "#ffffffff", align: "center" } },
    { layerPath: "星星", name: "星星", fileId: "g", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 170, y: 60, width: 10, height: 20 },
      sprite: { ...frameBase, frameUuid: "atlas@star", imageUuid: "atlas", rect: { x: 30, y: 5, width: 10, height: 20 }, rotated: true, originalSize: { width: 10, height: 20 }, type: "simple" } },
  ];
  return {
    format: "cocos-ui-studio/skin-template",
    version: 1,
    prefab: { url: "db://assets/ui/lobby.prefab", uuid: "prefab-uuid", name: "lobby" },
    canvas: { width: 200, height: 100 },
    images: [
      { uuid: "bg", url: "db://assets/ui/bg.png", file: "images/bg.png", width: 50, height: 25, ext: ".png" },
      { uuid: "panel", url: "db://assets/ui/panel.png", file: "images/panel.png", width: 40, height: 30, ext: ".png" },
      { uuid: "icon", url: "db://assets/ui/icon.png", file: "images/icon.png", width: 16, height: 16, ext: ".png" },
      { uuid: "atlas", url: "db://assets/ui/atlas.png", file: "images/atlas.png", width: 64, height: 64, ext: ".png" },
    ],
    nodes,
  };
}

const images = new Map<string, Rgba>([["bg", background], ["panel", panel], ["icon", icon], ["atlas", atlas]]);

/** 模板 → PSD 字节 → 读回（模拟美术打开、保存）。 */
function roundTrip(edit?: (layers: Map<string, Layer>) => void) {
  const { psd } = templateToPsd(templateFixture(), images);
  const bytes = writePsd(psd, { generateThumbnail: false, noBackground: true, invalidateTextLayers: true });
  const read = readPsdBytes(new Uint8Array(bytes));
  if (edit) {
    const map = new Map<string, Layer>();
    const walk = (list: Layer[], parent: string) => list.forEach((layer) => {
      const path = `${parent ? `${parent}/` : ""}${layer.name}`;
      map.set(path, layer);
      if (layer.children) walk(layer.children, path);
    });
    walk(read.children ?? [], "");
    edit(map);
  }
  return read;
}

function recolor(layer: Layer, fn: (r: number, g: number, b: number) => [number, number, number]) {
  const data = layer.imageData!.data;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = fn(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

describe("图像操作", () => {
  it("PNG 编码后能解码回同样的像素", async () => {
    const decoded = await decodePng(await encodePng(panel));
    expect(decoded.width).toBe(40);
    expect(maxDifference(decoded, panel)).toBe(0);
  });

  it("九宫格：拉伸再拉回，四个角完全一致", () => {
    const insets = { top: 8, right: 8, bottom: 8, left: 8 };
    const back = nineSlice(nineSlice(panel, insets, 120, 80), insets, 40, 30);
    for (const [x, y] of [[0, 0], [39, 0], [0, 29], [39, 29], [7, 7], [32, 22]]) {
      const at = (y! * 40 + x!) * 4;
      expect(Array.from(back.data.subarray(at, at + 4))).toEqual(Array.from(panel.data.subarray(at, at + 4)));
    }
  });

  it("图集帧：取出再写回是逆操作（含旋转）", () => {
    const rect = { x: 30, y: 5, width: 10, height: 20 };
    const frame = extractFrame(atlas, rect, true);
    expect([frame.width, frame.height]).toEqual([10, 20]);
    const copy: Rgba = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) };
    writeFrame(copy, rect, true, frame);
    expect(maxDifference(copy, atlas)).toBe(0);
  });
});

describe("换皮回流", () => {
  it("模板生成 PSD：分组、隐藏、文字层齐全", () => {
    const { psd } = templateToPsd(templateFixture(), images);
    const names = (psd.children ?? []).map((layer) => layer.name);
    expect(names).toEqual(["背景", "面板", "星星"]);
    const group = psd.children?.[1];
    expect(group?.children?.map((layer) => layer.name)).toEqual(["面板", "图标", "图标#2", "隐藏的", "标题"]);
    expect(group?.children?.find((layer) => layer.name === "隐藏的")?.hidden).toBe(true);
    expect(group?.children?.find((layer) => layer.name === "标题")?.text?.text).toBe("签到");
  });

  it("PSD 原样读回：一张图都不写", async () => {
    const result = await psdToSkin(roundTrip(), templateFixture(), images);
    expect(result.images).toEqual([]);
    expect(result.stats).toMatchObject({ spriteNodes: 6, changedNodes: 0, unchangedNodes: 6 });
  });

  it("九宫格面板改色：反算回 40×30，角上是改后的颜色，其他图不动", async () => {
    const read = roundTrip((layers) => recolor(layers.get("面板/面板")!, (r, g, b) => [255 - r, 255 - g, 255 - b]));
    const result = await psdToSkin(read, templateFixture(), images);
    expect(result.images.map((item) => item.uuid)).toEqual(["panel"]);
    const written = await decodePng(result.images[0]!.bytes);
    expect([written.width, written.height]).toEqual([40, 30]);
    expect(Array.from(written.data.subarray(0, 4))).toEqual([0, 255, 255, 255]); // 红角取反
    const bottomRight = (29 * 40 + 39) * 4;
    expect(Array.from(written.data.subarray(bottomRight, bottomRight + 4))).toEqual([0, 0, 255, 255]); // 黄角取反
  });

  it("共用的图：只改一处就写回；两处画得不一样会提示", async () => {
    const one = await psdToSkin(roundTrip((layers) => recolor(layers.get("面板/图标")!, () => [0, 200, 0])), templateFixture(), images);
    expect(one.images.map((item) => item.uuid)).toEqual(["icon"]);
    expect(one.warnings.join("")).not.toContain("画得不一样");
    // 只改了一处，但同一个 Prefab 里共用这一帧的节点（含隐藏的）都会一起变
    expect(one.images[0]!.changedNodes).toEqual(["面板/图标"]);
    expect(one.images[0]!.nodes).toEqual(["面板/图标", "面板/图标#2", "面板/隐藏的"]);
    expect(one.images[0]!.frames).toEqual(["icon@f"]);

    const two = await psdToSkin(roundTrip((layers) => {
      recolor(layers.get("面板/图标")!, () => [0, 200, 0]);
      recolor(layers.get("面板/图标#2")!, () => [200, 0, 0]);
    }), templateFixture(), images);
    expect(two.warnings.join("")).toContain("画得不一样");
  });

  it("图集里只改一帧：只有用这一帧的节点算“一起变”", async () => {
    const template = templateFixture();
    template.nodes.push({ layerPath: "月亮", name: "月亮", fileId: "h", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 0, y: 80, width: 10, height: 10 },
      sprite: { ...frameBase, frameUuid: "atlas@moon", imageUuid: "atlas", rect: { x: 0, y: 0, width: 10, height: 10 }, originalSize: { width: 10, height: 10 }, type: "simple" } });
    const { psd } = templateToPsd(template, images);
    const read = readPsdBytes(new Uint8Array(writePsd(psd, { generateThumbnail: false, noBackground: true, invalidateTextLayers: true })));
    recolor(read.children!.find((layer) => layer.name === "星星")!, () => [255, 255, 255]);
    const result = await psdToSkin(read, template, images);
    expect(result.images[0]!.nodes).toEqual(["星星"]);
  });

  it("非 PNG 原图：每张图只提示一次并列出节点，不说“空图层”", () => {
    const template = templateFixture();
    template.images = template.images.map((item) => (item.uuid === "icon" ? { ...item, url: "db://assets/ui/icon.jpg", file: "images/icon.jpg", ext: ".jpg" } : item));
    const withoutIcon = new Map([...images].filter(([uuid]) => uuid !== "icon"));
    const { psd, warnings } = templateToPsd(template, withoutIcon);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("db://assets/ui/icon.jpg 是 .jpg，暂时只能换 PNG");
    expect(warnings[0]).toContain("“面板/图标”、“面板/图标#2”、“面板/隐藏的”");
    expect(warnings.join("")).not.toContain("空图层");
    const group = psd.children!.find((layer) => layer.name === "面板")!;
    expect(group.children!.map((layer) => layer.name)).not.toContain("图标");
  });

  it("图集里旋转的帧：只改帧所在区域", async () => {
    const result = await psdToSkin(roundTrip((layers) => recolor(layers.get("星星")!, () => [255, 255, 255])), templateFixture(), images);
    expect(result.images.map((item) => item.uuid)).toEqual(["atlas"]);
    const written = await decodePng(result.images[0]!.bytes);
    const frame = extractFrame(written, { x: 30, y: 5, width: 10, height: 20 }, true);
    expect(Array.from(frame.data.subarray(0, 4))).toEqual([255, 255, 255, 255]);
    // 帧外的像素不变
    expect(written.data[3]).toBe(0);
  });

  it("隐藏的节点在 PSD 里是隐藏图层，读回时不会被当成清空", async () => {
    const result = await psdToSkin(roundTrip(), templateFixture(), images);
    expect(result.warnings.join("")).not.toContain("隐藏的");
    const hidden = templateFixture().nodes.find((node) => node.name === "隐藏的")!;
    expect(renderSprite(hidden, icon).width).toBe(16);
  });

  it("图层被删掉：保持原图并提示", async () => {
    const read = roundTrip();
    const group = read.children?.find((layer) => layer.name === "面板");
    group!.children = group!.children!.filter((layer) => layer.name !== "图标#2");
    const result = await psdToSkin(read, templateFixture(), images);
    expect(result.stats.missingLayers).toBe(1);
    expect(result.warnings.join("")).toContain("面板/图标#2");
  });
});
