import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { encodePngStored } from "../../../packages/psd-import/src/png";
import { createNode, createProject, flattenNodes, type StudioProject } from "../src/model";
import { buildProjectZipBlob, parseProjectZip } from "../src/project-package";
import { buildFairyGuiZipBlob, parseFairyGuiPackageXml } from "../src/engines/fairygui";
import { importEngineArchive } from "../src/engines/bundles";

function png(red: number) {
  return encodePngStored({ width: 1, height: 1, data: Uint8Array.of(red, 0, 0, 255) }).slice();
}

function fixture() {
  const project = createProject("Shop UI", 600, 400);
  project.root.id = "board";
  project.assets = ["unused", "pressed", "normal"].map((id, index) => ({
    id, fileName: "icon.png", relativePath: "assets/" + id + ".png", mimeType: "image/png", source: "manual",
    width: 1, height: 1, blob: new Blob([png(index)], { type: "image/png" }),
  }));
  project.assets.push({
    id: "font", fileName: "score.fnt", relativePath: "assets/fonts/score.fnt", texturePath: "assets/fonts/glyph.png",
    kind: "bitmap-font", source: "psd", mimeType: "text/plain", fontSize: 14, lineHeight: 16,
    blob: new Blob(['page id=0 file="glyph.png"']), textureBlob: new Blob([png(9)], { type: "image/png" }),
  });
  const textStyle = { fontSize: 14, color: "#ffffff", fontAssetId: "font" };
  const button = {
    ...createNode("button"), id: "buy", name: "Buy", assetId: "normal", buttonStates: { pressedAssetId: "pressed" },
    text: "Buy", textStyle,
  };
  project.root.children = [
    { ...createNode("container"), id: "group", visible: false, children: [button] },
    { ...createNode("text"), id: "label", text: "Score", textStyle },
    { ...button, id: "other", name: "Other" },
  ];
  return project;
}

async function archive(project: StudioProject) {
  return JSZip.loadAsync(await (await buildFairyGuiZipBlob(project)).arrayBuffer(), { checkCRC32: true });
}

async function read(zip: JSZip) {
  return (await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "auto", "renamed.zip")).project;
}

describe("FairyGUI 原生包回导", () => {
  it("两次回导保留 package.xml、组件和图片路径、同名与未使用贴图以及原始标识", async () => {
    const original = fixture();
    const first = await archive(original);
    const manifest = await first.file("package.xml")!.async("string");
    let zip = first;
    for (let pass = 0; pass < 2; pass++) {
      const saved = await parseProjectZip(await buildProjectZipBlob(await read(zip)));
      if (saved.kind !== "single") throw new Error("应当保存为单个工作文件");
      const project = saved.item.project;
      zip = await archive(project);
      expect(await zip.file("package.xml")!.async("string")).toBe(manifest);
      expect(Object.keys(zip.files).sort()).toEqual(Object.keys(first.files).sort());
      expect(flattenNodes(project.root).map(n => n.id)).toEqual(flattenNodes(original.root).map(n => n.id));
      expect(project.assets.map(a => [a.id, a.relativePath])).toEqual(original.assets.map(a => [a.id, a.relativePath]));
    }
  });

  it("原生组件、按钮状态和图片的修改优先于附带的标识信息", async () => {
    const zip = await archive(fixture());
    const pkg = parseFairyGuiPackageXml(await zip.file("package.xml")!.async("string"));
    const xml = await zip.file("Shop_UI.xml")!.async("string");
    zip.file("Shop_UI.xml", xml.replace('text="Score"', 'text="Changed"').replace('title="Buy"', 'title="Paid"'));
    const button = "components/" + pkg.components[1]!.name;
    const btnXml = await zip.file(button)!.async("string");
    zip.file(button, btnXml.replace(`src="${pkg.images[1]!.id}"`, `src="${pkg.images[0]!.id}"`));
    zip.file("images/" + pkg.images[0]!.name, png(88));
    const project = await read(zip);
    expect(project.root.children[1]?.text).toBe("Changed");
    expect(project.root.children[0]?.children[0]).toMatchObject({ text: "Paid", buttonStates: { pressedAssetId: "unused" } });
    expect(new Uint8Array(await project.assets.find(a => a.id === "unused")!.blob!.arrayBuffer())).toEqual(png(88));
  });

  it.each(["工作台调序后混入旧辅助信息", "原生 XML 直接调序"])("%s 时同名标签仍按节点身份绑定不同字库", async (mode) => {
    const project = fixture();
    project.assets.push({
      ...project.assets.at(-1)!, id: "fontB", fileName: "b.fnt", relativePath: "assets/fonts/b.fnt",
      texturePath: "assets/fonts/b.png", blob: new Blob(['page id=0 file="b.png"']), textureBlob: new Blob([png(19)]),
    });
    const a = { ...project.root.children[1]!, id: "oldA", text: "label-A" };
    const b = { ...a, id: "oldB", text: "label-B", textStyle: { ...a.textStyle!, fontAssetId: "fontB" } };
    project.root.children = [a, b];
    const first = await archive(project);
    project.root.children = [b, a];
    const zip = await archive(project);
    const path = "Shop_UI.xml";
    let xml = await zip.file(path)!.async("string");
    if (mode === "原生 XML 直接调序") {
      xml = (await first.file(path)!.async("string")).replace(/^(    <text .*>)\n(    <text .*>)$/m, "$2\n$1");
    }
    zip.file(".assetclean/uiir.json", await first.file(".assetclean/uiir.json")!.async("string"));
    zip.file(path, xml.replace("label-B", "NATIVE-B"));
    const restored = await read(zip);
    expect(restored.root.children.map(n => [n.id, n.text, n.textStyle?.fontAssetId])).toEqual([
      ["oldB", "NATIVE-B", "fontB"], ["oldA", "label-A", "font"],
    ]);
  });

  it("原生替换的资源和组件 ID 不继承旧标识，另选字体后不再绑定旧字库", async () => {
    const zip = await archive(fixture());
    const pkg = parseFairyGuiPackageXml(await zip.file("package.xml")!.async("string"));
    for (const path of Object.keys(zip.files).filter(p => p.endsWith(".xml"))) {
      const xml = await zip.file(path)!.async("string");
      zip.file(path, xml.replaceAll(`"${pkg.images[1]!.id}"`, '"nativeImage"').replaceAll(`"${pkg.components[1]!.id}"`, '"nativeButton"')
        .replace('text="Score"', 'text="Score" font="Native"'));
    }
    const project = await read(zip);
    const button = project.root.children[0]!.children[0]!;
    expect(button.id).not.toBe("buy");
    expect(button.buttonStates?.pressedAssetId).not.toBe("pressed");
    expect(project.assets.find(a => a.id === button.buttonStates?.pressedAssetId)?.blob).toBeDefined();
    expect(project.root.children[1]?.textStyle?.fontFamily).toBe("Native");
    expect(project.root.children[1]?.textStyle?.fontAssetId).toBeUndefined();
  });

  it("携带字库和图集供工作台回读，原生 XML 使用普通文本", async () => {
    const zip = await archive(fixture());
    expect(Object.keys(zip.files).filter(p => p.endsWith(".fnt"))).toHaveLength(1);
    expect(Object.keys(zip.files).filter(p => p.endsWith("/glyph.png"))).toHaveLength(1);
    expect(await zip.file("Shop_UI.xml")!.async("string")).not.toContain("score.fnt");
    const project = await read(zip);
    const font = project.assets.find(a => a.id === "font")!;
    expect(await font.blob!.text()).toContain('file="glyph.png"');
    expect(new Uint8Array(await font.textureBlob!.arrayBuffer())).toEqual(png(9));
    expect(flattenNodes(project.root).filter(n => n.text).map(n => n.textStyle?.fontAssetId)).toEqual(["font", "font", "font"]);
  });

  it("两张图片或两个按钮的六位哈希前缀相同时仍分别保存和回读", async () => {
    const project = fixture();
    project.assets[1]!.id = "image3080";
    project.assets[2]!.id = "image5597";
    const buttons = flattenNodes(project.root).filter(n => n.kind === "button");
    buttons.forEach((button, index) => {
      button.id = index === 0 ? "btn1273" : "btn1322";
      button.assetId = "image5597";
      button.buttonStates = { pressedAssetId: "image3080" };
    });
    const zip = await archive(project);
    const manifest = await zip.file("package.xml")!.async("string");
    const pkg = parseFairyGuiPackageXml(manifest);
    expect(new Set(pkg.images.map(n => n.id)).size).toBe(3);
    expect(new Set(pkg.components.map(n => n.id)).size).toBe(3);
    const restored = await read(zip);
    expect(restored.root.children[2]).toMatchObject({ id: "btn1322", assetId: "image5597", buttonStates: { pressedAssetId: "image3080" } });
    expect(await (await archive(restored)).file("package.xml")!.async("string")).toBe(manifest);
  });

  it("嵌套分组和隐藏按钮保留父子层级，缺失图集时退回普通文本", async () => {
    const project = fixture();
    const outer = project.root.children[0]!;
    outer.children = [{ ...createNode("container"), id: "inner", children: outer.children }];
    const zip = await archive(project);
    zip.remove(".assetclean/assets/fonts/glyph.png");
    const result = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "fairygui");
    const group = result.project.root.children[0]!;
    expect(group).toMatchObject({ id: "group", visible: false, children: [{ id: "inner", children: [{ id: "buy" }] }] });
    expect(result.warnings.join(" ")).toContain("图集");
    expect(flattenNodes(result.project.root).some(n => n.textStyle?.fontAssetId)).toBe(false);
    expect(result.project.assets.some(a => a.kind === "bitmap-font")).toBe(false);
  });

  it.each(["删除附带信息", "损坏辅助信息", "替换包 ID", "替换主组件 ID"])("%s 后仍按原生文件读取，不套用旧标识", async (action) => {
    const zip = await archive(fixture());
    const xml = await zip.file("package.xml")!.async("string");
    const pkg = parseFairyGuiPackageXml(xml);
    if (action === "删除附带信息") zip.remove(".assetclean");
    else if (action === "损坏辅助信息") zip.file(".assetclean/uiir.json", "{broken");
    else zip.file("package.xml", xml.replace(action === "替换包 ID" ? pkg.packageId : pkg.components[0]!.id, "newid123"));
    const project = await read(zip);
    expect(project.root.id).not.toBe("board");
    expect(project.root.children[0]?.children[0]?.buttonStates?.pressedAssetId).toBeTruthy();
    expect(project.assets).toHaveLength(2);
    expect(project.assets.every(a => a.blob && a.kind === "image")).toBe(true);
  });
});
