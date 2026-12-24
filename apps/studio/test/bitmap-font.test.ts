import { encodePng } from "@cocos-ui-studio/psd-import";
import { assertValidProject } from "@cocos-ui-studio/uiir";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { restoreBitmapFonts, rewriteBitmapFontPage } from "../src/engines/bitmap-font";
import { buildCocos2ZipBlob, buildGodotZipBlob, buildUnityZipBlob, buildUnrealZipBlob, importEngineArchive } from "../src/engines/bundles";
import { sha256Hex } from "../src/engines/hash";
import { normalizeImportedUiir } from "../src/engines/normalize";
import { createNode, createProject, toUiProject } from "../src/model";

const plain = 'info face="glyph.png"\r\ncommon pages=1\r\npage id=0 file="glyph.png"\r\nchar id=65 page=0\r\n';
const xml = `<?xml version="1.0"?><font><common pages="1"/><pages><page file = 'sub/a&amp;b.png' id="0"/></pages></font>`;

describe("BMFont 单页引用", () => {
  it("只改 page 的 file，保留原字体名称、换行、XML 属性顺序和引号", () => {
    expect(rewriteBitmapFontPage(plain, "a.png")).toBe(plain.replace('file="glyph.png"', 'file="a.png"'));
    expect(rewriteBitmapFontPage(xml, "a.png")).toBe(xml.replace("sub/a&amp;b.png", "a.png"));
    expect(rewriteBitmapFontPage('page id=0 file="glyph.png"', "a.png")).toBe('page id=0 file="a.png"');
  });

  it.each([
    "BMF\x03\x00\n" + plain, "info size=32", plain.replace("pages=1", "pages=2"),
    plain + 'page id=1 file="extra.png"', xml.replace('id="0"', 'id="1"'),
    xml.replace("</pages>", '<page id="1" file="extra.png"/></pages>'),
  ])("无法识别或多页时保留原始数据 %#", text => {
    expect(rewriteBitmapFontPage(text, "a.png")).toBeUndefined();
  });
});

function fixture(fontTexts: string[]) {
  const zip = new JSZip();
  const project = toUiProject(createProject("字体", 64, 64));
  const blobs = new Map<string, { blob: Blob }>();
  const sources = new Map<string, string>();
  const warnings: string[] = [];
  fontTexts.forEach((text, i) => {
    const relativePath = "assets/font" + i + ".fnt";
    const source = "root/" + i + "/font.fnt";
    project.assets.push({ id: "font" + i, kind: "bitmap-font", relativePath, fileName: "font.fnt", mimeType: "text/plain", source: "manual" });
    sources.set(relativePath, source);
    blobs.set(relativePath, { blob: new Blob([text]) });
    zip.file(source, text);
  });
  const uiir = normalizeImportedUiir(project);
  const restore = () => restoreBitmapFonts(uiir, blobs, new Map(Object.entries(zip.files)), sources, warnings);
  return { zip, uiir, blobs, warnings, restore };
}

const pixel = (r: number) => encodePng({ width: 1, height: 1, data: Uint8Array.of(r, 0, 0, 255) });

describe("按 ZIP 中的字体原路径恢复图集", () => {
  it.each([
    ["unity", buildUnityZipBlob], ["cocos2", buildCocos2ZipBlob], ["godot", buildGodotZipBlob], ["unreal", buildUnrealZipBlob],
  ] as const)("%s 图集和普通图片同名，图层顺序与素材顺序相反，回导仍按原生引用找图", async (kind, build) => {
    let project = createProject("Atlas");
    const pic = await pixel(11), glyph = await pixel(101);
    project.assets = [{
      id: "pic", source: "manual", relativePath: "assets/glyph.png", fileName: "glyph.png",
      mimeType: "image/png", blob: new Blob([pic as BlobPart], {type: "image/png"}),
    }, {
      id: "font", kind: "bitmap-font", source: "manual", fontSize: 16, lineHeight: 18, mimeType: "text/plain",
      relativePath: "assets/fonts/label.fnt", fileName: "label.fnt", blob: new Blob([plain]),
      texturePath: "assets/fonts/glyph.png", textureBlob: new Blob([glyph as BlobPart], { type: "image/png" }),
    }];
    const label = createNode("text");
    label.textStyle!.fontAssetId = "font";
    project.root.children = [label, { ...createNode("image"), assetId: "pic" }];
    for (let i = 0; i < 2; i++) {
      const original = await JSZip.loadAsync(await (await build(project)).arrayBuffer());
      const zip = new JSZip();
      const keys = Object.keys(original.files);
      for (const path of (i ? keys : keys.reverse())) {
        const file = original.file(path);
        if (file) zip.file(path, await file.async("uint8array"));
      }
      project = (await importEngineArchive(await zip.generateAsync({type:"uint8array"}), kind)).project;
      const picture = project.assets.find(a => a.id === project.root.children[1]!.assetId)!;
      const font = project.assets.find(a => a.id === project.root.children[0]!.textStyle!.fontAssetId)!;
      expect(new Uint8Array(await picture.blob!.arrayBuffer())).toEqual(pic);
      expect(new Uint8Array(await font.textureBlob!.arrayBuffer())).toEqual(glyph);
      expect(await font.blob!.text()).toContain('file="' + font.texturePath!.split("/").at(-1) + '"');
      expect(picture.relativePath).toBe("assets/glyph.png");
      for (const asset of project.assets) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
    }
  });

  it("Unreal 展平到 Fonts 前分配可重用的路径，来自不同目录的两套同名字体各自寻址", async () => {
    const project = createProject("Scores");
    const glyphs = [await pixel(101), await pixel(234)];
    for (const [index, dir] of ["fonts", "fonts-secondary"].entries()) {
      project.assets.push({
        id: dir, kind: "bitmap-font", relativePath: `assets/${dir}/score.fnt`, fileName: "score.fnt",
        mimeType: "text/plain", source: "manual", fontSize: 16, lineHeight: 18, blob: new Blob([plain]),
        texturePath: `assets/${dir}/glyph.png`, textureBlob: new Blob([glyphs[index] as BlobPart], { type: "image/png" }),
      });
      const label = createNode("text");
      label.textStyle!.fontAssetId = dir;
      project.root.children.push(label);
    }
    const zip = await JSZip.loadAsync(await (await buildUnrealZipBlob(project)).arrayBuffer());
    expect(Object.keys(zip.files).filter(p => p.endsWith(".fnt"))).toHaveLength(2);
    const loaded = (await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "unreal")).project;
    for (const [i, node] of loaded.root.children.entries()) {
      const font = loaded.assets.find(a => a.id === node.textStyle!.fontAssetId)!;
      expect(new Uint8Array(await font.textureBlob!.arrayBuffer())).toEqual(glyphs[i]);
      expect(await font.blob!.text()).toContain('file="' + font.texturePath!.split("/").at(-1) + '"');
    }
    const next = await JSZip.loadAsync(await (await buildUnrealZipBlob(loaded)).arrayBuffer());
    expect(Object.keys(next.files).sort()).toEqual(Object.keys(zip.files).sort());
    const path = Object.keys(zip.files).find(p => p.endsWith(".fnt"))!;
    const page = path.slice(0, path.lastIndexOf("/") + 1) + "newGlyph.png";
    const replacement = await pixel(222);
    zip.file(path, plain.replace('file="glyph.png"', 'file="newGlyph.png"'));
    zip.file(page, replacement);
    const updated = (await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "unreal")).project;
    const font = updated.assets.find(a => path.endsWith("/" + a.fileName))!;
    expect(new Uint8Array(await font.textureBlob!.arrayBuffer())).toEqual(replacement);
    const rebuilt = await JSZip.loadAsync(await (await buildUnrealZipBlob(updated)).arrayBuffer());
    expect(await rebuilt.file(page)?.async("uint8array")).toEqual(replacement);
    zip.remove(page);
    const missing = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "unreal");
    expect(missing.warnings.join(" ")).toContain("newGlyph.png");
    await expect(buildUnrealZipBlob(missing.project)).rejects.toThrow(/缺少资源文件/);
    for (const asset of [...updated.assets, ...missing.project.assets]) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
    for (const asset of loaded.assets) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
  });

  it.each([["cocos2", buildCocos2ZipBlob], ["godot", buildGodotZipBlob]] as const)(
    "%s 按钮标题的独立字库随普通按钮和多态贴图按钮回导", async (kind, build) => {
      const project = createProject("Labels");
      const png = new Blob([await pixel(24) as BlobPart], { type: "image/png" });
      project.assets = [
        { id: "label", source: "manual", relativePath: "assets/fonts/label.fnt", fileName: "label.fnt", kind: "bitmap-font",
          mimeType: "text/plain", fontSize: 16, lineHeight: 18, blob: new Blob([plain]), texturePath: "assets/fonts/glyph.png", textureBlob: png },
        { id: "normal", source: "manual", relativePath: "assets/btn.png", fileName: "btn.png", mimeType: "image/png", blob: png },
      ];
      const button = createNode("button");
      button.textStyle!.fontAssetId = "label";
      project.root.children = [button, { ...button, id: "with_image", assetId: "normal", buttonStates: { pressedAssetId: "normal" } }];
      const zip = await JSZip.loadAsync(await (await build(project)).arrayBuffer());
      zip.remove(".assetclean");
      const loaded = (await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), kind)).project;
      const font = loaded.assets.find(a => a.kind === "bitmap-font");
      expect(font?.textureBlob?.size).toBe(png.size);
      expect(loaded.root.children.map(n => n.textStyle?.fontAssetId)).toEqual([font!.id, font!.id]);
      for (const asset of loaded.assets) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
    },
  );
  it.each([["cocos2", buildCocos2ZipBlob], ["godot", buildGodotZipBlob]] as const)(
    "%s 原生包连续回导不把普通 font.png 当作 font.fnt 的图集", async (kind, build) => {
      let project = createProject("FontConflict");
      const glyph = await pixel(1), image = await pixel(2);
      project.assets.push({
        id: "font", kind: "bitmap-font", source: "manual", fontSize: 16, lineHeight: 18, mimeType: "text/plain",
        relativePath: "assets/fonts/font.fnt", fileName: "font.fnt", blob: new Blob([plain]),
        texturePath: "assets/fonts/glyph.png", textureBlob: new Blob([glyph as BlobPart], { type: "image/png" }),
      }, {
        id: "pic", source: "manual", relativePath: "assets/font.png", fileName: "font.png",
        mimeType: "image/png", blob: new Blob([image as BlobPart], { type: "image/png" }),
      });
      const label = createNode("text");
      label.textStyle!.fontAssetId = "font";
      project.root.children.push(label, { ...createNode("image"), assetId: "pic" });
      for (let i = 0; i < 2; i++) {
        const zip = await JSZip.loadAsync(await (await build(project)).arrayBuffer());
        zip.remove(".assetclean");
        const loaded = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), kind);
        project = loaded.project;
        const font = project.assets.find(a => a.kind === "bitmap-font")!;
        const pic = project.assets.find(a => a.kind !== "bitmap-font")!;
        expect(project.root.children[0].textStyle?.fontAssetId).toBe(font.id);
        expect(project.root.children[1].assetId).toBe(pic.id);
        expect(new Uint8Array(await pic.blob!.arrayBuffer())).toEqual(image);
        expect(new Uint8Array(await font.textureBlob!.arrayBuffer())).toEqual(glyph);
        expect(await font.blob!.text()).toContain('file="' + font.texturePath!.split("/").at(-1) + '"');
        for (const asset of project.assets) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
      }
    },
  );

  it("两个不同目录的同名字库按自己的 page 取图，避开重名普通素材，重新导出的引用与字节一致", async () => {
    const { zip, uiir, blobs, warnings, restore } = fixture([plain, plain]);
    const pngs = [await pixel(1), await pixel(2)];
    zip.file("root/0/GLYPH.PNG", pngs[0]).file("root/1/glyph.png", pngs[1]);
    const image = { blob: new Blob(["ordinary"]) };
    blobs.set("assets/Glyph.png", image);
    uiir.assets.push({ id: "image", relativePath: "assets/Glyph.png", fileName: "Glyph.png", mimeType: "image/png", source: "manual" });
    await restore();
    expect(warnings).toEqual([]);
    assertValidProject(uiir);
    for (const [i, font] of uiir.assets.slice(0, 2).entries()) {
      expect(font.id).toBe("font" + i);
      expect(font.texturePath!.toLowerCase()).not.toBe("assets/glyph.png");
      const text = await blobs.get(font.relativePath)!.blob.text();
      expect(text).toBe(plain.replace('file="glyph.png"', 'file="' + font.texturePath!.slice(7) + '"'));
      expect(font.contentHash).toBe(sha256Hex(text));
      expect(new Uint8Array(await blobs.get(font.texturePath!)!.blob.arrayBuffer())).toEqual(pngs[i]);
    }
    expect(blobs.get("assets/Glyph.png")).toBe(image);
  });

  it("解码 XML 实体并解析字库下的子目录，优先采用大小写完全匹配的文件", async () => {
    const { zip, uiir, blobs, warnings, restore } = fixture([xml]);
    const png = await pixel(3);
    zip.file("root/0/sub/a&b.png", png).file("root/0/sub/A&B.png", await pixel(4));
    await restore();
    expect(warnings).toEqual([]);
    const font = uiir.assets[0];
    expect(new Uint8Array(await blobs.get(font.texturePath!)!.blob.arrayBuffer())).toEqual(png);
    expect(await blobs.get(font.relativePath)!.blob.text()).toBe(xml.replace("sub/a&amp;b.png", font.texturePath!.slice(7)));
  });

  it.each(["missing.png", "../glyph.png", "sub/../glyph.png", "..\\glyph.png", "/glyph.png", "C:\\glyph.png", "https://example.com/glyph.png", "glyph.png", "bad.png"])(
    "缺失、越界、大小写歧义或 PNG 无效时警告，不能误绑其他图片 %s", async file => {
      const { zip, uiir, blobs, warnings, restore } = fixture(['page id=0 file="' + file + '"']);
      const png = await pixel(1);
      zip.file("root/glyph.png", png).file("other/missing.png", png).file("root/0/Glyph.png", png)
        .file("root/0/GLYPH.PNG", png).file("root/0/bad.png", "invalid");
      const other = { blob: new Blob(["image"]) };
      blobs.set("assets/font0.png", other);
      await restore();
      expect(warnings).toHaveLength(1);
      expect(blobs.has(uiir.assets[0].texturePath!)).toBe(false);
      expect(blobs.get("assets/font0.png")).toBe(other);
      assertValidProject(uiir);
    },
  );
});
