import { describe, expect, it } from "vitest";
import {
  applyReplacements,
  canvasToSkin,
  decodePng,
  extractFrame,
  fitReplacement,
  listSkinFrames,
  matchReplacementFiles,
  maxDifference,
  renderSkinNode,
  renderSprite,
  resize,
  skinNodeViews,
  type Rgba,
  type SkinFrame,
  type SkinTemplate,
  type SkinTemplateNode,
} from "../src/index.js";

function image(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.set(paint(x, y), (y * width + x) * 4);
  return { width, height, data };
}

const solid = (width: number, height: number, rgba: [number, number, number, number]) => image(width, height, () => rgba);

const background = image(50, 25, (x) => [x * 5, 60, 120, 255]);
const icon = image(16, 16, (x, y) => [x * 16, y * 16, 100, 255]);
// 图集：一块顺时针旋转存放的帧（帧 10×20，在图集里占 20×10），一块裁过透明边的帧（原始 20×20，实际 10×10）
const atlas = image(64, 64, (x, y) => {
  if (x >= 30 && x < 50 && y >= 5 && y < 15) return [10 + (x - 30) * 10, 200, (y - 5) * 20, 255];
  if (x >= 2 && x < 12 && y >= 40 && y < 50) return [250, 250, 0, 255];
  return [0, 0, 0, 0];
});
// 普通 PNG，四周有透明边（Cocos 自动裁边：rect 是中间 10×10）
const badge = image(20, 20, (x, y) => (x >= 5 && x < 15 && y >= 5 && y < 15 ? [0, 120, 255, 255] : [0, 0, 0, 0]));

const base = { offset: { x: 0, y: 0 }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, trim: true, color: "#ffffffff", rotated: false } as const;

function fixture(): SkinTemplate {
  const nodes: SkinTemplateNode[] = [
    { layerPath: "背景", name: "背景", fileId: "a", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 0, y: 0, width: 200, height: 100 },
      sprite: { ...base, frameUuid: "bg@f", imageUuid: "bg", frameName: "bg", rect: { x: 0, y: 0, width: 50, height: 25 }, originalSize: { width: 50, height: 25 }, type: "simple" } },
    { layerPath: "面板/面板", name: "面板", fileId: "b", depth: 1, hasChildren: true, active: true, opacity: 0.5, rect: { x: 40, y: 10, width: 120, height: 80 } },
    { layerPath: "面板/图标", name: "图标", fileId: "c", depth: 2, hasChildren: false, active: true, opacity: 1, rect: { x: 50, y: 20, width: 16, height: 16 },
      sprite: { ...base, frameUuid: "icon@f", imageUuid: "icon", frameName: "icon", rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 16, height: 16 }, type: "simple" } },
    { layerPath: "面板/图标#2", name: "图标", fileId: "d", depth: 2, hasChildren: false, active: true, opacity: 1, rect: { x: 80, y: 20, width: 32, height: 32 },
      sprite: { ...base, frameUuid: "icon@f", imageUuid: "icon", frameName: "icon", rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 16, height: 16 }, type: "simple" } },
    { layerPath: "面板/隐藏的", name: "隐藏的", fileId: "e", depth: 2, hasChildren: false, active: false, opacity: 1, rect: { x: 120, y: 20, width: 16, height: 16 },
      sprite: { ...base, frameUuid: "icon@f", imageUuid: "icon", frameName: "icon", rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 16, height: 16 }, type: "simple" } },
    { layerPath: "星星", name: "星星", fileId: "g", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 170, y: 60, width: 10, height: 20 },
      sprite: { ...base, frameUuid: "atlas@star", imageUuid: "atlas", frameName: "star", rect: { x: 30, y: 5, width: 10, height: 20 }, rotated: true, originalSize: { width: 10, height: 20 }, type: "simple" } },
    { layerPath: "金币", name: "金币", fileId: "h", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 10, y: 60, width: 20, height: 20 },
      sprite: { ...base, frameUuid: "atlas@coin", imageUuid: "atlas", frameName: "coin.png", rect: { x: 2, y: 40, width: 10, height: 10 }, originalSize: { width: 20, height: 20 }, type: "simple", trim: false } },
    { layerPath: "徽章", name: "徽章", fileId: "i", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 150, y: 5, width: 20, height: 20 },
      // 旧模板：没有 frameName，按原图文件名
      sprite: { ...base, frameUuid: "badge@f", imageUuid: "badge", rect: { x: 5, y: 5, width: 10, height: 10 }, originalSize: { width: 20, height: 20 }, type: "simple", trim: false } },
    { layerPath: "照片", name: "照片", fileId: "j", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 0, y: 80, width: 20, height: 20 },
      sprite: { ...base, frameUuid: "photo@f", imageUuid: "photo", frameName: "photo", rect: { x: 0, y: 0, width: 8, height: 8 }, originalSize: { width: 8, height: 8 }, type: "simple" } },
  ];
  return {
    format: "cocos-ui-studio/skin-template",
    version: 1,
    prefab: { url: "db://assets/ui/lobby.prefab", uuid: "prefab-uuid", name: "lobby" },
    canvas: { width: 200, height: 100 },
    images: [
      { uuid: "bg", url: "db://assets/ui/bg.png", file: "images/bg.png", width: 50, height: 25, ext: ".png" },
      { uuid: "icon", url: "db://assets/ui/icon.png", file: "images/icon.png", width: 16, height: 16, ext: ".png" },
      { uuid: "atlas", url: "db://assets/ui/atlas.png", file: "images/atlas.png", width: 64, height: 64, ext: ".png" },
      { uuid: "badge", url: "db://assets/ui/徽章.png", file: "images/badge.png", width: 20, height: 20, ext: ".png" },
      { uuid: "photo", url: "db://assets/ui/photo.jpg", file: "images/photo.jpg", width: 8, height: 8, ext: ".jpg" },
    ],
    nodes,
  };
}

const images = new Map<string, Rgba>([["bg", background], ["icon", icon], ["atlas", atlas], ["badge", badge]]);
const frameOf = (frames: SkinFrame[], uuid: string) => frames.find((frame) => frame.frameUuid === uuid)!;

describe("网页画布换皮", () => {
  it("列出帧：整张图/图集小图、替换尺寸、用到它的节点、名字（旧模板用原图文件名）、只能换 PNG", () => {
    const frames = listSkinFrames(fixture());
    expect(frames.map((frame) => frame.name)).toEqual(["bg", "icon", "star", "coin", "徽章", "photo"]);
    expect(frameOf(frames, "icon@f")).toMatchObject({ whole: true, size: { width: 16, height: 16 }, nodes: ["面板/图标", "面板/图标#2", "面板/隐藏的"] });
    expect(frameOf(frames, "atlas@star")).toMatchObject({ whole: false, size: { width: 10, height: 20 } });
    expect(frameOf(frames, "atlas@coin")).toMatchObject({ whole: false, size: { width: 20, height: 20 } });
    expect(frameOf(frames, "badge@f")).toMatchObject({ whole: true, size: { width: 20, height: 20 } });
    expect(frameOf(frames, "photo@f").writable).toBe(false);
  });

  it("显示状态：父节点的透明度和隐藏传给子节点", () => {
    const template = fixture();
    const views = skinNodeViews(template);
    expect(views.find((view) => view.node.layerPath === "面板/图标")).toMatchObject({ visible: true, opacity: 0.5 });
    expect(views.find((view) => view.node.layerPath === "面板/隐藏的")?.visible).toBe(false);
    template.nodes[1]!.active = false;
    expect(skinNodeViews(template).find((view) => view.node.layerPath === "面板/图标")?.visible).toBe(false);
  });

  it("新图尺寸不对时缩放成原图尺寸，宽高比不同要提示", () => {
    const frame = frameOf(listSkinFrames(fixture()), "icon@f");
    expect(fitReplacement(frame, solid(16, 16, [1, 2, 3, 255])).warning).toBeUndefined();
    const scaled = fitReplacement(frame, solid(32, 32, [1, 2, 3, 255]));
    expect([scaled.image.width, scaled.image.height, scaled.warning]).toEqual([16, 16, "icon：新图 32×32，原图 16×16，已缩放成原图尺寸。"]);
    expect(fitReplacement(frame, solid(40, 16, [1, 2, 3, 255])).warning).toContain("宽高比不同");
  });

  it("整张图：新图整张换掉；用到它的节点（含放大显示的）预览都变；原图不被修改", () => {
    const template = fixture();
    const green = image(16, 16, (x) => [0, 200 + x, 0, 255]);
    const applied = applyReplacements(template, images, new Map([["icon@f", green]]));
    expect(maxDifference(applied.images.get("icon")!, green)).toBe(0);
    expect(maxDifference(images.get("icon")!, icon)).toBe(0);
    const big = template.nodes.find((node) => node.layerPath === "面板/图标#2")!;
    expect(maxDifference(renderSkinNode(big, images, applied)!, resize(green, 32, 32))).toBe(0);
    expect(maxDifference(renderSkinNode(big, images)!, renderSprite(big, icon))).toBe(0);
  });

  it("整张图有透明边：按新图重新裁边（和 Cocos 自动裁边一致）", () => {
    const template = fixture();
    // 新徽章画满左上 16×16
    const wide = image(20, 20, (x, y) => (x < 16 && y < 16 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const applied = applyReplacements(template, images, new Map([["badge@f", wide]]));
    expect(applied.sprites.get("badge@f")).toMatchObject({ rect: { x: 0, y: 0, width: 16, height: 16 }, originalSize: { width: 20, height: 20 }, offset: { x: -2, y: 2 } });
    // 节点不裁边显示：整张新图缩放到节点大小，红色在左上
    const shown = renderSkinNode(template.nodes.find((node) => node.layerPath === "徽章")!, images, applied)!;
    expect(maxDifference(shown, wide)).toBe(0);
  });

  it("图集小图：写进图集对应区域（含旋转），别的小图和透明区不动", () => {
    const template = fixture();
    const star = image(10, 20, (x, y) => [x * 20, y * 10, 77, 255]);
    const applied = applyReplacements(template, images, new Map([["atlas@star", star]]));
    const out = applied.images.get("atlas")!;
    expect(maxDifference(extractFrame(out, { x: 30, y: 5, width: 10, height: 20 }, true), star)).toBe(0);
    const coin = { x: 2, y: 40, width: 10, height: 10 };
    expect(maxDifference(extractFrame(out, coin, false), extractFrame(atlas, coin, false))).toBe(0);
    expect(out.data[(60 * 64 + 60) * 4 + 3]).toBe(0);
    expect(applied.warnings).toEqual([]);
  });

  it("裁过透明边的图集小图：按原始尺寸画的新图裁出原来那块写回；超出的部分提示被裁掉", () => {
    const template = fixture();
    // 原始 20×20，实际区域在中间 10×10（offset 0）：新图中间涂紫色
    const purple = image(20, 20, (x, y) => (x >= 5 && x < 15 && y >= 5 && y < 15 ? [150, 0, 150, 255] : [0, 0, 0, 0]));
    const applied = applyReplacements(template, images, new Map([["atlas@coin", purple]]));
    expect(maxDifference(extractFrame(applied.images.get("atlas")!, { x: 2, y: 40, width: 10, height: 10 }, false), solid(10, 10, [150, 0, 150, 255]))).toBe(0);
    expect(applied.warnings).toEqual([]);
    const overflow = applyReplacements(template, images, new Map([["atlas@coin", solid(20, 20, [9, 9, 9, 255])]]));
    expect(overflow.warnings.join("")).toContain("coin 是图集里的小图，只能写回原来的区域（10×10）");
  });

  it("换皮包：只含改了的原图；列出会变的节点（含共用、隐藏的）和写进的帧；非 PNG 忽略并提示", async () => {
    const template = fixture();
    const green = solid(16, 16, [0, 220, 0, 255]);
    const star = solid(10, 20, [200, 100, 0, 255]);
    const result = await canvasToSkin(template, images, new Map([["icon@f", green], ["atlas@star", star], ["photo@f", solid(8, 8, [1, 1, 1, 255])]]));
    expect(result.images.map((item) => [item.uuid, item.file, item.nodes, item.frames])).toEqual([
      ["icon", "images/icon.png", ["面板/图标", "面板/图标#2", "面板/隐藏的"], ["icon@f"]],
      ["atlas", "images/atlas.png", ["星星"], ["atlas@star"]],
    ]);
    expect(maxDifference(await decodePng(result.images[0]!.bytes), green)).toBe(0);
    expect(maxDifference(extractFrame(await decodePng(result.images[1]!.bytes), { x: 30, y: 5, width: 10, height: 20 }, true), star)).toBe(0);
    expect(result.stats).toEqual({ spriteNodes: 8, changedNodes: 4, unchangedNodes: 4, missingLayers: 0, writtenImages: 2, skippedImages: 3 });
    expect(result.warnings).toEqual(["db://assets/ui/photo.jpg 不是 PNG，暂时只能换 PNG，已忽略。"]);
  });

  it("按文件名批量对上：不分大小写、去掉扩展名；同名的看文件夹；对不上的和有歧义的单独列出", () => {
    const template = fixture();
    template.images.push({ uuid: "bg2", url: "db://assets/shop/bg.png", file: "images/bg2.png", width: 50, height: 25, ext: ".png" });
    template.nodes.push({ layerPath: "商店背景", name: "商店背景", fileId: "k", depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 0, y: 0, width: 50, height: 25 },
      sprite: { ...base, frameUuid: "bg2@f", imageUuid: "bg2", frameName: "bg", rect: { x: 0, y: 0, width: 50, height: 25 }, originalSize: { width: 50, height: 25 }, type: "simple" } });
    const frames = listSkinFrames(template);
    const result = matchReplacementFiles(frames, [
      { name: "ICON.png", path: "新皮/ICON.png" },
      { name: "Star.webp" },
      { name: "bg.png", path: "新皮/shop/bg.png" },
      { name: "bg.png", path: "新皮/bg.png" },
      { name: "photo.png" },
      { name: "没有这个.png" },
      { name: "icon.jpg" },
    ]);
    expect(result.matches).toEqual([{ file: 0, frameUuid: "icon@f" }, { file: 1, frameUuid: "atlas@star" }, { file: 2, frameUuid: "bg2@f" }]);
    expect(result.unmatched).toEqual(["photo.png", "没有这个.png"]);
    expect(result.ambiguous.map((item) => item.file)).toEqual(["新皮/bg.png", "icon.jpg"]);
    expect(result.ambiguous[0]!.candidates).toEqual(["db://assets/ui/bg.png", "db://assets/shop/bg.png"]);
  });
});
