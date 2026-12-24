import { describe, expect, it } from "vitest";
import { writePsd, type Layer } from "ag-psd";
import { validateProject, type UiNode } from "@cocos-ui-studio/uiir";
// @ts-expect-error 测试夹具是纯 JS 模块
import { buildSamplePsd } from "../../../tools/fixtures/sample-psd.mjs";
import { convertPsdBytes, encodePng, packageFiles, parseLayerName, readPngSize, stableId } from "../src/index.js";

async function convertSample(variant: "v1" | "v2") {
  const bytes = writePsd(buildSamplePsd(variant), { generateThumbnail: false, noBackground: true });
  return convertPsdBytes(new Uint8Array(bytes), { name: "lobby_popup" });
}

function pixelLayer(name: string, alpha = 255): Layer {
  return { name, imageData: { width: 1, height: 1, data: new Uint8ClampedArray([100, 150, 200, alpha]) } };
}

function convertLayers(children: Layer[]) {
  const bytes = writePsd({ width: 20, height: 20, children }, { generateThumbnail: false, noBackground: true });
  return convertPsdBytes(new Uint8Array(bytes));
}

function flatten(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

function byName(nodes: UiNode[], name: string): UiNode {
  const found = nodes.find((node) => node.name === name);
  if (!found) throw new Error(`缺少节点 ${name}`);
  return found;
}

describe("图层命名规则", () => {
  it("解析前缀、九宫格、修饰和忽略规则", () => {
    expect(parseLayerName("sp_框 #20,30")).toMatchObject({ role: "sliced", displayName: "sp_框", slice: { top: 20, right: 30, bottom: 20, left: 30 } });
    expect(parseLayerName("sp_panel #10,20,10,20").slice).toEqual({ top: 10, right: 20, bottom: 10, left: 20 });
    expect(parseLayerName("frame #8").role).toBe("sliced");
    expect(parseLayerName("btn_start").role).toBe("button");
    expect(parseLayerName("keep_badge")).toMatchObject({ keep: true, displayName: "badge" });
    expect(parseLayerName("gold_num @fnt=gold")).toMatchObject({ displayName: "gold_num", fontRef: "gold" });
    expect(parseLayerName("icon @unique @nocrop")).toMatchObject({ unique: true, noCrop: true, displayName: "icon" });
    expect(parseLayerName("// 说明").ignored).toBe(true);
    expect(parseLayerName("!临时").ignored).toBe(true);
    expect(parseLayerName("ref_对齐").ignored).toBe(true);
    expect(parseLayerName("tmp_x").ignored).toBe(true);
    expect(parseLayerName("Pressed").stateRole).toBe("pressed");
    expect(parseLayerName("tog_sound").unsupportedPrefix).toBe("tog");
    expect(parseLayerName("lay_v_list").unsupportedPrefix).toBe("lay_v");
    expect(parseLayerName("sp_x #1,2,3").sliceError).toContain("1、2 或 4");
  });
});

describe("PNG 编码", () => {
  it("输出合法 PNG 头且同一输入结果一致", async () => {
    const data = new Uint8Array(3 * 2 * 4).map((_, index) => (index * 37) % 256);
    const a = await encodePng({ width: 3, height: 2, data });
    const b = await encodePng({ width: 3, height: 2, data });
    expect(Array.from(a.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(readPngSize(a)).toEqual({ width: 3, height: 2 });
    expect(a).toEqual(b);
  });
});

describe("PSD → UIIR v2", () => {
  it("重名图层及合并组不会和已有编号名字发生冲突", async () => {
    const layers = [
      pixelLayer("图标_2"),
      pixelLayer("图标"),
      pixelLayer("图标"),
      pixelLayer("底图 @merge=图标"),
    ];
    const { project } = await convertLayers(layers);
    expect(project.root.children.map((node) => node.name)).toEqual(["图标_2", "图标", "图标_3", "图标_4"]);
    const reimport = await convertLayers(layers);
    expect(reimport.project.root.children.map((node) => node.id)).toEqual(project.root.children.map((node) => node.id));
  });

  it("@unique 资源不会被后面的普通图层复用", async () => {
    const { project } = await convertLayers([pixelLayer("独立 @unique"), pixelLayer("图标"), pixelLayer("图标")]);
    const [unique, first, second] = project.root.children;
    expect(project.assets).toHaveLength(2);
    expect(unique?.assetId).not.toBe(first?.assetId);
    expect(first?.assetId).toBe(second?.assetId);
  });

  it("按钮 normal 全透明时仍保留可见状态图层", async () => {
    const { project, warnings } = await convertLayers([
      { name: "btn_close", children: [pixelLayer("normal", 0), pixelLayer("pressed")] },
    ]);
    expect(project.root.children[0]).toMatchObject({
      name: "btn_close",
      kind: "button",
      children: [{ name: "pressed", kind: "image" }],
    });
    expect(warnings.join("")).toContain("normal");
  });

  it("生成合法项目，识别文字、按钮、九宫格、去重和位图字体", async () => {
    const result = await convertSample("v1");
    const { project, stats } = result;
    expect(validateProject(project)).toEqual([]);
    expect(project.version).toBe(2);
    const nodes = flatten(project.root);

    // 忽略层、隐藏层、字体组都不出现
    const names = nodes.map((node) => node.name);
    expect(names).not.toContain("ref_guide");
    expect(names).not.toContain("tips");
    expect(names).not.toContain("fnt_gold");
    expect(names.some((name) => name.startsWith("//"))).toBe(false);
    expect(stats).toMatchObject({ ignoredLayers: 2, hiddenSkipped: 1, bitmapFonts: 1, buttons: 2, textLayers: 3, reusedImages: 1, slicedImages: 1 });

    // keep_ 隐藏层保留但不激活
    expect(byName(nodes, "badge").visible).toBe(false);

    // 文字图层 → text，带字号、颜色、描边、对齐
    const title = byName(nodes, "title");
    expect(title.kind).toBe("text");
    expect(title.text).toBe("每日签到");
    expect(title.textStyle).toMatchObject({ fontSize: 36, color: "#ffe9a8", horizontalAlign: "center", outline: { color: "#6b3a00", width: 3 } });

    // 九宫格
    const panel = byName(nodes, "sp_panel");
    const panelAsset = project.assets.find((asset) => asset.id === panel.assetId);
    expect(panelAsset?.slice).toEqual({ top: 24, right: 24, bottom: 24, left: 24 });

    // 两枚相同金币共用一张图
    expect(byName(nodes, "coin").assetId).toBe(byName(nodes, "coin_2").assetId);

    // 关闭按钮：normal 作为按钮图，pressed 作为状态图，两张图尺寸一致
    const close = byName(nodes, "btn_close");
    expect(close.kind).toBe("button");
    expect(close.buttonStates?.pressedAssetId).toBeTruthy();
    const normalAsset = project.assets.find((asset) => asset.id === close.assetId);
    const pressedAsset = project.assets.find((asset) => asset.id === close.buttonStates?.pressedAssetId);
    expect([pressedAsset?.width, pressedAsset?.height]).toEqual([normalAsset?.width, normalAsset?.height]);

    // 开始按钮：文字图层成为按钮子节点
    const start = byName(nodes, "btn_start");
    expect(start.children.map((child) => child.name)).toEqual(["lbl_start"]);
    expect(start.children[0]?.kind).toBe("text");

    // 位图字体
    const goldNum = byName(nodes, "gold_num");
    const font = project.assets.find((asset) => asset.id === goldNum.textStyle?.fontAssetId);
    expect(font?.kind).toBe("bitmap-font");
    const fnt = new TextDecoder().decode(result.files.find((file) => file.relativePath === font?.relativePath)?.bytes);
    expect(fnt).toContain('page id=0 file="gold.png"');
    for (const char of "0123456789x") expect(fnt).toContain(`char id=${char.codePointAt(0)} `);

    // 项目包里每个资源文件都有，PNG 尺寸与 UIIR 一致
    const files = packageFiles(project, result.files);
    const paths = new Set(files.map((file) => file.relativePath));
    expect(paths.has("manifest.json") && paths.has("uiir.json")).toBe(true);
    for (const asset of project.assets) {
      expect(paths.has(asset.relativePath)).toBe(true);
      if (asset.kind !== "bitmap-font") {
        const png = result.files.find((file) => file.relativePath === asset.relativePath);
        expect(readPngSize(png!.bytes)).toEqual({ width: asset.width, height: asset.height });
      }
    }
  });

  it("改稿后节点 id 和资源文件名保持不变", async () => {
    const v1 = await convertSample("v1");
    const v2 = await convertSample("v2");
    const ids1 = new Map(flatten(v1.project.root).map((node) => [node.name, node.id]));
    const nodes2 = flatten(v2.project.root);
    for (const name of ["bg", "popup", "sp_panel", "title", "coin", "btn_close", "btn_start", "lbl_start", "gold_num", "badge"]) {
      expect(byName(nodes2, name).id).toBe(ids1.get(name));
    }
    expect(nodes2.some((node) => node.name === "coin_2")).toBe(false);
    expect(byName(nodes2, "icon_new").id).toBe(stableId("n", "/popup/icon_new"));
    expect(byName(nodes2, "title").text).toBe("七日签到");

    const panel1 = v1.project.assets.find((asset) => asset.fileName === "sp_panel.png");
    const panel2 = v2.project.assets.find((asset) => asset.fileName === "sp_panel.png");
    expect(panel2?.id).toBe(panel1?.id);
    expect(panel2?.contentHash).not.toBe(panel1?.contentHash);
  });
});
