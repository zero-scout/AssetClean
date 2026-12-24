import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { createNode, createProject, toUiProject, type StudioAsset, type StudioProject } from "../src/model";
import {
  buildCocos2ZipBlob,
  buildFairyGuiZipBlob,
  buildGodotZipBlob,
  buildUnityZipBlob,
  buildUnrealZipBlob,
  deterministicFileId52,
  deterministicGuid32,
  deterministicUuid36,
  fromUnrealBoxMargin,
  hexToUnrealLinearColor,
  importEngineArchive,
  importFigmaFile,
  importFigmaFromUrl,
  parseCocosPrefabToUiir,
  parseFigmaDocumentToUiir,
  parseFigmaUrl,
  parseGodotSceneToUiir,
  parseUnityPrefabToUiir,
  parseUnrealT3dToUiir,
  parseUnrealUmgSpecToUiir,
  serializeCocos2Prefab,
  serializeFairyGuiPackage,
  serializeGodotScene,
  serializeUnityPrefab,
  serializeUnrealUmg,
  sha256Hex,
  toUnrealBoxMargin,
  unrealLinearColorToHex,
} from "../src/engines";
import { buildProjectZipBlob } from "../src/project-package";
import { deliveryProject } from "../src/engines/board";
import { getTargetEngineMeta } from "../src/shell/prefs";
import { detectCodeFormat, importCodeSnippet } from "../src/engines/code";

const SAMPLE_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10,
  0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 100, 0, 0, 0, 60,
  8, 6, 0, 0, 0, 0, 0, 0, 0,
]);

function sampleStudioProject(): StudioProject {
  const project = createProject("签到弹窗", 1280, 720);
  const bgAsset: StudioAsset = {
    id: "asset_bg",
    fileName: "panel.png",
    relativePath: "assets/asset_bg-panel.png",
    mimeType: "image/png",
    width: 100,
    height: 60,
    source: "psd",
    slice: { top: 12, right: 14, bottom: 16, left: 10 },
    blob: new Blob([SAMPLE_PNG], { type: "image/png" }),
  };
  const btnAsset: StudioAsset = {
    id: "asset_btn",
    fileName: "btn.png",
    relativePath: "assets/asset_btn-btn.png",
    mimeType: "image/png",
    width: 100,
    height: 60,
    source: "psd",
    blob: new Blob([SAMPLE_PNG], { type: "image/png" }),
  };
  const pressedAsset: StudioAsset = {
    id: "asset_btn_pressed",
    fileName: "btn_pressed.png",
    relativePath: "assets/asset_btn_pressed-btn_pressed.png",
    mimeType: "image/png",
    width: 100,
    height: 60,
    source: "psd",
    blob: new Blob([SAMPLE_PNG], { type: "image/png" }),
  };

  const bg = {
    ...createNode("image", "psd"),
    id: "n_bg",
    name: "sp_panel",
    frame: { x: 240, y: 120, width: 800, height: 480 },
    opacity: 0.9,
    assetId: bgAsset.id,
  };
  const title = {
    ...createNode("text", "psd"),
    id: "n_title",
    name: "txt_title",
    frame: { x: 440, y: 160, width: 400, height: 48 },
    text: "七日签到",
    textStyle: {
      fontSize: 32,
      color: "#ffdd88",
      horizontalAlign: "center" as const,
      verticalAlign: "center" as const,
      bold: true,
      outline: { color: "#2b1b0e", width: 2 },
    },
  };
  const btn = {
    ...createNode("button", "psd"),
    id: "n_btn",
    name: "btn_claim",
    frame: { x: 520, y: 480, width: 240, height: 72 },
    assetId: btnAsset.id,
    buttonStates: { pressedAssetId: pressedAsset.id },
    text: "领取奖励",
    textStyle: { fontSize: 26, color: "#ffffff", horizontalAlign: "center" as const, verticalAlign: "center" as const },
  };
  const hiddenBox = {
    ...createNode("container", "manual"),
    id: "n_box",
    name: "box_extra",
    visible: false,
    frame: { x: 100, y: 100, width: 120, height: 80 },
  };

  return {
    ...project,
    assets: [bgAsset, btnAsset, pressedAsset],
    root: { ...project.root, children: [bg, title, btn, hiddenBox] },
  };
}

function pairedBoards(): StudioProject {
  const project = sampleStudioProject();
  const board = (id: string) => ({
    ...createNode("container"), id, name: "共享名称", frame: { x: 0, y: 0, width: 1280, height: 720 },
  });
  const first = { ...board("first"), children: project.root.children };
  const second = { ...board("second"), children: [
    { ...createNode("image"), assetId: "asset_bg" }, { ...createNode("image"), assetId: "private" },
  ] };
  return {
    ...project, canvasMode: "freeform",
    frameMeta: { first: { backgroundColor: "#000000" }, second: { backgroundColor: "#ffffff" } },
    assets: [...project.assets, { ...project.assets[0]!, id: "private", fileName: "private.png", relativePath: "assets/private.png" }],
    root: { ...project.root, children: [first, second] },
    components: [{ id: "other", name: "内部参考", root: second, createdAt: 1 }],
    lockedIds: ["second"],
  };
}

describe("显式单画板交付", () => {
  it("只打包指定画板的图层、引用和状态图，完整工作文件仍含另一个画板", async () => {
    const original = pairedBoards();
    const view = await deliveryProject(original, "first");
    expect(view.assets.map(a => a.id)).toEqual(["asset_bg", "asset_btn", "asset_btn_pressed"]);
    expect(view.root.children.map(n => n.id)).toEqual(["n_bg", "n_title", "n_btn", "n_box"]);
    expect(view.root.children.at(-1)?.visible).toBe(false);
    expect(view.assets[0]?.slice).toEqual(original.assets[0]?.slice);
    const zip = await JSZip.loadAsync(await (await buildProjectZipBlob(view)).arrayBuffer(), { checkCRC32: true });
    expect(await zip.file("uiir.json")!.async("string")).not.toContain("private");
    expect(zip.file("studio.json")).toBeNull();
    expect(Object.keys(zip.files).filter(name => name.endsWith(".png"))).toHaveLength(3);
    const archive = await JSZip.loadAsync(await (await buildProjectZipBlob(original)).arrayBuffer());
    expect(await archive.file("studio.json")!.async("string")).toContain("内部参考");
    expect(archive.file("assets/private.png")).not.toBeNull();
    expect((await deliveryProject(original, "", "first")).assets).toBe(original.assets);
    await expect(deliveryProject(original, "missing")).rejects.toThrow(/画板/);
  });

  it("固定画布的普通选区不改变整包画布边界，透明画板保留背景 Alpha", async () => {
    const fixed = sampleStudioProject();
    expect((await deliveryProject(fixed, "", "n_btn")).canvas).toEqual(fixed.canvas);
    const boards = pairedBoards();
    boards.frameMeta!.first!.transparent = true;
    expect((await deliveryProject(boards, "first")).canvas.backgroundColor).toBe("#00000000");
    boards.root.children[0]!.kind = "image";
    await expect(deliveryProject(boards, "first")).rejects.toThrow(/画板/);
  });

  it("不丢失隐藏资源、三态按钮、位图字体与其 PNG，保留字库相对引用", async () => {
    const original = pairedBoards();
    const nodes = original.root.children[0]!.children;
    nodes[1]!.textStyle!.fontAssetId = "font";
    nodes[2]!.buttonStates = { pressedAssetId: "asset_btn_pressed", hoverAssetId: "hover", disabledAssetId: "disabled" };
    nodes[3]!.children.push({ ...createNode("image"), assetId: "hidden" });
    for (const id of ["hover", "disabled", "hidden"]) {
      original.assets.push({ ...original.assets[1]!, id, relativePath: "assets/" + id + ".png" });
    }
    original.assets.push({
      id: "font", kind: "bitmap-font", fileName: "font.fnt", relativePath: "assets/font.fnt", source: "manual",
      mimeType: "text/plain", fontSize: 16, lineHeight: 18, texturePath: "assets/glyph.png",
      blob: new Blob(['page id=0 file="glyph.png"']), textureBlob: original.assets[0]!.blob,
    });
    const view = await deliveryProject(original, "first");
    expect(view.assets.map(a => a.id).slice(3)).toEqual(["hover", "disabled", "hidden", "font"]);
    const font = view.assets.at(-1)!;
    expect(font.relativePath).toMatch(/^assets\/fonts\/[\da-f]+\.fnt$/);
    expect(font.texturePath).toBe(font.relativePath.replace(/\.fnt$/, ".png"));
    expect(font.contentHash).toBe(sha256Hex(await font.blob!.text()));
    expect(await original.assets.at(-1)!.blob!.text()).toContain("glyph.png");
    const zip = await JSZip.loadAsync(await (await buildProjectZipBlob(view)).arrayBuffer());
    expect(await zip.file(font.relativePath)!.async("string")).toContain(font.texturePath!.split("/").at(-1));
    expect(await zip.file(font.texturePath!)!.async("uint8array")).toEqual(SAMPLE_PNG);
  });

  it("同名画板可以分别导入，共用图的路径与标识不冲突，重复交付不受素材顺序影响", async () => {
    const original = pairedBoards();
    for (const asset of original.assets) asset.fileName = "same.png";
    const first = await deliveryProject(original, "first");
    const second = await deliveryProject(original, "second");
    expect(first.name).not.toBe(second.name);
    const unityA = serializeUnityPrefab(toUiProject(first)), unityB = serializeUnityPrefab(toUiProject(second));
    expect(unityA.prefabGuid).not.toBe(unityB.prefabGuid);
    expect(unityA.spriteMetas[0]!.guid).not.toBe(unityB.spriteMetas[0]!.guid);
    expect(serializeCocos2Prefab(toUiProject(first)).prefabUuid).not.toBe(serializeCocos2Prefab(toUiProject(second)).prefabUuid);
    expect(serializeGodotScene(toUiProject(first)).sceneRelPath).not.toBe(serializeGodotScene(toUiProject(second)).sceneRelPath);
    const next = await deliveryProject({ ...original, assets: original.assets.slice().reverse() }, "first");
    function names(project: StudioProject) {
      const ue = serializeUnrealUmg(toUiProject(project)).spec.assets;
      const fairy = serializeFairyGuiPackage(project).assetEntries;
      return {
        unreal: Object.fromEntries(ue.map(a => [a.id, a.packagePath])),
        fairy: Object.fromEntries(fairy.map(e => [e.asset.id, e.archivePath])),
      };
    }
    expect(names(next)).toEqual(names(first));
    expect(names(first).fairy.asset_bg).not.toEqual(names(second).fairy.asset_bg);
    expect(next.name).toBe(first.name);
    expect(next.root.id).toBe(first.root.id);
    expect(next.assets.map(a => a.relativePath).reverse()).toEqual(first.assets.map(a => a.relativePath));
  });
});

describe("引擎包在工作台再次交付", () => {
  const formats = [
    ["unity", buildUnityZipBlob], ["cocos2", buildCocos2ZipBlob],
    ["godot", buildGodotZipBlob], ["unreal", buildUnrealZipBlob],
  ] as const;

  it.each(formats)("%s 保留同名画板的交付路径与原生资源标识，原生改稿优先", async (kind, build) => {
    const board = await deliveryProject(pairedBoards(), "first");
    const zip = await JSZip.loadAsync(await (await build(board)).arrayBuffer());
    const manifest = JSON.parse(await zip.file(".assetclean/manifest.json")!.async("string"));
    const path = manifest.prefabPath ?? manifest.scenePath ?? manifest.umgSpecPath;
    const body = await zip.file(path)!.async("string");
    expect(body).toContain("七日签到");
    zip.file(path, body.replaceAll("七日签到", "客户端改稿"));
    const loaded = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), kind, "副本.zip");
    expect(loaded.project.root.children.find(n => n.name === "txt_title")?.text).toBe("客户端改稿");
    expect(loaded.name).toBe(board.name);
    const next = await JSZip.loadAsync(await (await build(loaded.project)).arrayBuffer());
    expect(next.file(path)).not.toBeNull();
    if (kind === "godot") {
      expect((await next.file(path)!.async("string")).match(/uid=".+?"/)?.[0]).toBe(body.match(/uid=".+?"/)?.[0]);
    } else if (kind === "unreal") {
      const paths = (text: string) => JSON.parse(text).assets.map((a: {packagePath: string}) => a.packagePath).sort();
      expect(paths(await next.file(path)!.async("string"))).toEqual(paths(body));
    } else {
      for (const key of Object.keys(zip.files).filter(k => k.endsWith(".meta"))) {
        const ids = (s: string) => s.match(/(?:guid: |"uuid":\s*")[\da-f-]+/g);
        expect(next.file(key), key).not.toBeNull();
        expect(ids(await next.file(key)!.async("string")), key).toEqual(ids(await zip.file(key)!.async("string")));
      }
    }
  });

  it.each(formats.slice(0, 3))("%s 拒绝错配或损坏的辅助标识，仍能读取原生文件", async (kind, build) => {
    const a = await deliveryProject(pairedBoards(), "first");
    const zip = await JSZip.loadAsync(await (await build(a)).arrayBuffer());
    const identity = toUiProject({ ...a, root: { ...a.root, id: "stale" } });
    for (const stale of ["{broken", JSON.stringify(identity)]) {
      zip.file(".assetclean/uiir.json", stale);
      const loaded = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), kind);
      expect(loaded.project.root.id).not.toBe("stale");
      expect(loaded.project.root.children.find(n => n.name === "txt_title")?.text).toBe("七日签到");
      expect(loaded.project.assets.every(a => a.blob)).toBe(true);
    }
  });

  it("固定画布上传同名图的 UE 路径不随资源顺序或回导变化", async () => {
    const project = sampleStudioProject();
    for (const asset of project.assets) {
      asset.fileName = "same.png";
      asset.relativePath = "assets/" + asset.id + "-same.png";
    }
    const paths = (p: StudioProject) => Object.fromEntries(
      serializeUnrealUmg(toUiProject(p)).spec.assets.map(asset => [asset.id, asset.packagePath]),
    );
    const first = paths(project);
    expect(new Set(Object.values(first)).size).toBe(project.assets.length);
    expect(paths({ ...project, assets: project.assets.slice().reverse() })).toEqual(first);
    const loaded = await importEngineArchive(await buildUnrealZipBlob(project), "unreal");
    expect(loaded.project.assets.every(asset => asset.fileName === "same.png")).toBe(true);
    expect(paths(loaded.project)).toEqual(first);
  });

  it.each(formats)("%s 回导后仍可打包不同名的字库和图集", async (kind, build) => {
    const project = sampleStudioProject();
    project.assets.push({
      id: "font_1", kind: "bitmap-font", fileName: "ui.fnt", relativePath: "assets/fonts/ui.fnt",
      mimeType: "text/plain", source: "manual", fontSize: 16, lineHeight: 18,
      blob: new Blob(['info face="UI" size=16\ncommon lineHeight=18 pages=1\npage id=0 file="glyphs.png"\nchars count=0']),
      texturePath: "assets/fonts/glyphs.png", textureBlob: new Blob([SAMPLE_PNG], { type: "image/png" }),
    });
    project.root.children[1]!.textStyle!.fontAssetId = "font_1";
    const raw = await build(project);
    const loaded = await importEngineArchive(raw, kind);
    const font = loaded.project.assets.find(a => a.kind === "bitmap-font");
    expect(font?.blob, loaded.warnings.join(" ")).toBeDefined();
    expect(font?.textureBlob).toBeDefined();
    expect(new Uint8Array(await font!.textureBlob!.arrayBuffer())).toEqual(SAMPLE_PNG);
    expect(await font!.blob!.text()).toContain(font!.texturePath!.split("/").at(-1));
    expect(loaded.project.root.children.find(n => n.name === "txt_title")?.textStyle?.fontAssetId).toBe(font!.id);
    const second = await JSZip.loadAsync(await (await build(loaded.project)).arrayBuffer());
    expect(Object.keys(second.files).filter(f => f.endsWith(".fnt"))).toHaveLength(1);
    const fontFiles = (zip: JSZip) => Object.keys(zip.files).filter(f => /\/(ui\.fnt|glyphs\.png)$/.test(f)).sort();
    expect(fontFiles(second)).toEqual(fontFiles(await JSZip.loadAsync(await raw.arrayBuffer())));
    if (kind === "unity") {
      const zip = await JSZip.loadAsync(await raw.arrayBuffer());
      const path = Object.keys(zip.files).find(p => p.endsWith(".prefab"))!;
      const text = await zip.file(path)!.async("string");
      zip.file(path, text.replaceAll("m_Font: {fileID: 10102,", "m_Font: {fileID: 90000,"));
      const changed = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), kind);
      expect(changed.project.assets.some(a => a.kind === "bitmap-font")).toBe(false);
      zip.file(path, text);
      zip.remove(Object.keys(zip.files).find(p => p.endsWith(".fnt"))!);
      const missing = await importEngineArchive(await zip.generateAsync({ type: "uint8array" }), kind);
      expect(missing.project.assets.some(a => a.kind === "bitmap-font")).toBe(false);
      expect(missing.warnings.join(" ")).toContain("ui.fnt");
    }
  });
});

describe("多引擎编码与工程包往返", () => {
  it("确定性 SHA-256、GUID、UUID 与 52-bit fileID", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(deterministicGuid32("ns", "k")).toMatch(/^[0-9a-f]{32}$/);
    expect(deterministicUuid36("ns", "k")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const fid = deterministicFileId52("ns", "k");
    expect(fid).toBeGreaterThanOrEqual(1_000_000_000_000);
    expect(fid).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
  });

  it("Godot 4 .tscn 序列化、往返解析与增量合并保留用户脚本和信号", () => {
    const uiir = toUiProject(sampleStudioProject());
    const encoded = serializeGodotScene(uiir, { resPrefix: "res://" });
    expect(encoded.tscn).toContain("[gd_scene load_steps=");
    expect(encoded.tscn).toContain('type="NinePatchRect"');
    expect(encoded.tscn).toContain("patch_margin_left = 10");
    expect(encoded.tscn).toContain('type="TextureButton"');

    // Inject user script, user node & connection
    const modified =
      encoded.tscn.replace(
        'metadata/cus_id = "n_btn"\nmetadata/cus_managed = true',
        'script = ExtResource("user_script_1")\nmetadata/cus_id = "n_btn"\nmetadata/cus_managed = true',
      ) +
      '\n[node name="UserFx" type="ColorRect" parent="."]\noffset_right = 50\noffset_bottom = 50\n\n[connection signal="pressed" from="btn_claim" to="." method="_on_claim"]\n';
    const withScriptRes = modified.replace(
      "[node ",
      '[ext_resource type="Script" path="res://scripts/btn.gd" id="user_script_1"]\n\n[node ',
    );

    const merged = serializeGodotScene(uiir, { resPrefix: "res://", existingTscn: withScriptRes });
    expect(merged.tscn).toContain('ext_resource type="Script" path="res://scripts/btn.gd" id="user_script_1"');
    expect(merged.tscn).toContain('script = ExtResource("user_script_1")');
    expect(merged.tscn).toContain('[node name="UserFx" type="ColorRect" parent="."]');
    expect(merged.tscn).toContain('[connection signal="pressed" from="btn_claim" to="." method="_on_claim"]');

    const parsed = parseGodotSceneToUiir(encoded.tscn);
    expect(parsed.uiir.root.children.length).toBe(4);
    const claim = parsed.uiir.root.children.find((n) => n.name === "btn_claim");
    expect(claim?.kind).toBe("button");
    expect(claim?.text).toBe("领取奖励");
    expect(claim?.buttonStates?.pressedAssetId).toBeTruthy();
  });

  it("Cocos 2.x keeps fixed text and button frames when labels are measured", () => {
    const uiir = toUiProject(sampleStudioProject());
    const title = uiir.root.children.find((node) => node.name === "txt_title")!;
    title.textStyle = { ...title.textStyle, horizontalAlign: "left" };
    const { prefabJson } = serializeCocos2Prefab(uiir);
    const objects = JSON.parse(prefabJson) as Array<Record<string, unknown>>;
    const labels = objects.filter((item) => item.__type__ === "cc.Label");
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      const isTitle = label._string === "七日签到";
      const owner = objects[(label.node as { __id__: number }).__id__]!;
      expect(label._N$overflow).toBe(1); // CLAMP keeps the alignment box at runtime.
      expect(label._enableWrapText).toBe(true);
      expect(label._N$horizontalAlign).toBe(isTitle ? 0 : 1);
      expect(owner._contentSize).toMatchObject(isTitle ? { width: 400, height: 48 } : { width: 240, height: 72 });
    }
    labels[0]!._N$overflow = 2; // A designer chose SHRINK for the title.
    labels[1]!._N$overflow = 0; // Earlier exports defaulted to NONE.
    const update = serializeCocos2Prefab(uiir, { existingPrefabJson: JSON.stringify(objects) });
    const merged = JSON.parse(update.prefabJson) as Array<Record<string, unknown>>;
    expect(merged.filter((item) => item.__type__ === "cc.Label").map((label) => label._N$overflow)).toEqual([2, 1]);
  });

  it("Cocos 2.x Prefab + .meta 序列化、增量保留用户组件/子节点与往返解析", () => {
    const uiir = toUiProject(sampleStudioProject());
    const encoded = serializeCocos2Prefab(uiir);
    const prefab = JSON.parse(encoded.prefabJson) as Array<Record<string, unknown>>;
    expect(prefab[0]!.__type__).toBe("cc.Prefab");
    const spriteMeta = JSON.parse(encoded.assetMetas[0]!.metaJson);
    expect(spriteMeta.ver).toBe("2.3.7");
    expect(spriteMeta.subMetas["asset_bg-panel"].borderLeft).toBe(10);
    expect(spriteMeta.subMetas["asset_bg-panel"].borderTop).toBe(12);

    // Append custom user component & custom child node onto sp_panel
    const panelNodeIdx = prefab.findIndex((o) => o.__type__ === "cc.Node" && o._name === "sp_panel");
    const customCompIdx = prefab.length;
    prefab.push({ __type__: "CustomGlowScript", _name: "", _objFlags: 0, node: { __id__: panelNodeIdx }, _id: "" });
    (prefab[panelNodeIdx]!._components as Array<{ __id__: number }>).push({ __id__: customCompIdx });
    const userChildInfoIdx = prefab.length;
    prefab.push({ __type__: "cc.PrefabInfo", root: { __id__: 1 }, asset: { __uuid__: encoded.prefabUuid }, fileId: "user-fx-1", sync: false });
    const userChildIdx = prefab.length;
    prefab.push({
      __type__: "cc.Node",
      _name: "UserCustomFx",
      _parent: { __id__: panelNodeIdx },
      _children: [],
      _active: true,
      _components: [],
      _prefab: { __id__: userChildInfoIdx },
    });
    (prefab[panelNodeIdx]!._children as Array<{ __id__: number }>).push({ __id__: userChildIdx });

    const merged = serializeCocos2Prefab(uiir, { existingPrefabJson: JSON.stringify(prefab) });
    expect(merged.prefabJson).toContain("CustomGlowScript");
    expect(merged.prefabJson).toContain("UserCustomFx");

    const parsed = parseCocosPrefabToUiir(encoded.prefabJson);
    expect(parsed.detectedVersion).toBe("2.x");
    expect(parsed.uiir.root.children.find((n) => n.name === "txt_title")?.text).toBe("七日签到");
    expect(parsed.uiir.root.children.find((n) => n.name === "btn_claim")?.frame.x).toBe(520);

    // Distinct projects sharing asset/node ids must not collide in Cocos AssetDB
    const otherUiir = toUiProject({ ...sampleStudioProject(), name: "商店弹窗" });
    const otherEncoded = serializeCocos2Prefab(otherUiir);
    expect(otherEncoded.prefabUuid).not.toBe(encoded.prefabUuid);
    expect(otherEncoded.assetMetas[0]!.textureUuid).not.toBe(encoded.assetMetas[0]!.textureUuid);
    expect(otherEncoded.assetMetas[0]!.spriteFrameUuid).not.toBe(encoded.assetMetas[0]!.spriteFrameUuid);
  });

  it("Unity 6 在读取组件前得到 GameObject 版本，保留所有节点与按钮子标签的名称", () => {
    const encoded = serializeUnityPrefab(toUiProject(sampleStudioProject()));
    const objects = encoded.prefabYaml.split(/^--- /m).filter(doc => doc.startsWith("!u!1 "));
    expect(objects).toHaveLength(6);
    expect(objects.some(doc => doc.includes("  m_Name: Label\n"))).toBe(true);
    for (const doc of objects) {
      expect(doc).toContain("  serializedVersion: 6\n  m_Component:\n");
      expect(doc).toMatch(/^  m_Name: \S.+$/m);
    }
  });

  it("Unity UGUI Prefab + TextureImporter .meta 序列化、增量合并与往返解析", () => {
    const uiir = toUiProject(sampleStudioProject());
    const encoded = serializeUnityPrefab(uiir);
    expect(encoded.prefabYaml).toContain("%YAML 1.1");
    expect(encoded.prefabYaml).toContain("m_Sprite: {fileID: 21300000, guid:");
    expect(encoded.spriteMetas[0]!.metaYaml).toContain("spriteBorder: {x: 10, y: 16, z: 14, w: 12}");

    // Add a user child GameObject + user custom MonoBehaviour onto sp_panel
    const panelGoId = deterministicFileId52("cus-unity", "n_bg:go");
    const panelRtId = deterministicFileId52("cus-unity", "n_bg:rt");
    const userCompId = 9990001;
    const userChildGoId = 9990002;
    const userChildRtId = 9990003;
    const tweakedYaml =
      encoded.prefabYaml
        .replace(`  - component: {fileID: ${panelRtId}}`, `  - component: {fileID: ${panelRtId}}\n  - component: {fileID: ${userCompId}}`)
        .replace(
          `--- !u!224 &${panelRtId}\nRectTransform:\n  m_ObjectHideFlags: 0\n  m_CorrespondingSourceObject: {fileID: 0}\n  m_PrefabInstance: {fileID: 0}\n  m_PrefabAsset: {fileID: 0}\n  m_GameObject: {fileID: ${panelGoId}}\n  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}\n  m_LocalPosition: {x: 0, y: 0, z: 0}\n  m_LocalScale: {x: 1, y: 1, z: 1}\n  m_ConstrainProportionsScale: 0\n  m_Children: []`,
          `--- !u!224 &${panelRtId}\nRectTransform:\n  m_ObjectHideFlags: 0\n  m_CorrespondingSourceObject: {fileID: 0}\n  m_PrefabInstance: {fileID: 0}\n  m_PrefabAsset: {fileID: 0}\n  m_GameObject: {fileID: ${panelGoId}}\n  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}\n  m_LocalPosition: {x: 0, y: 0, z: 0}\n  m_LocalScale: {x: 1, y: 1, z: 1}\n  m_ConstrainProportionsScale: 0\n  m_Children:\n  - {fileID: ${userChildRtId}}`,
        ) +
      [
        `--- !u!114 &${userCompId}`,
        "MonoBehaviour:",
        `  m_GameObject: {fileID: ${panelGoId}}`,
        "  m_Script: {fileID: 11500000, guid: abcdefabcdefabcdefabcdefabcdef12, type: 3}",
        `--- !u!1 &${userChildGoId}`,
        "GameObject:",
        "  m_Component:",
        `  - component: {fileID: ${userChildRtId}}`,
        "  m_Name: UserEffectNode",
        "  m_IsActive: 1",
        `--- !u!224 &${userChildRtId}`,
        "RectTransform:",
        `  m_GameObject: {fileID: ${userChildGoId}}`,
        "  m_Children: []",
        `  m_Father: {fileID: ${panelRtId}}`,
        "",
      ].join("\n");

    const merged = serializeUnityPrefab(uiir, { existingPrefabYaml: tweakedYaml });
    expect(merged.prefabYaml).toContain(`&${userCompId}`);
    expect(merged.prefabYaml).toContain("UserEffectNode");

    const parsed = parseUnityPrefabToUiir(encoded.prefabYaml);
    expect(parsed.uiir.root.children.length).toBe(4);
    const panel = parsed.uiir.root.children.find((n) => n.name === "sp_panel");
    expect(panel?.frame).toEqual({ x: 240, y: 120, width: 800, height: 480 });
  });

  it.each([
    ["", "scenes/sign.tscn"],
    ["Sign/", "scenes/sign.tscn"],
    ["导出/Sign/", "ui/scenes/sign.tscn"],
    ["", "ui/scenes/sign.tscn"],
    ["", "ui/sub/scenes/sign.tscn"],
    ["Sign/", "ui/sub/scenes/sign.tscn"],
  ] as const)("Godot 从项目根 %s 绑定 %s 的共用贴图，不误取其他工程同名资源", async (prefix, scene) => {
    const archive = new JSZip();
    const zip = prefix ? archive.folder(prefix)! : archive;
    if (prefix) archive.file("assets/active.png", new Uint8Array([0]));
    if (scene.startsWith("ui/scenes/")) zip.file("project.godot", "config_version=5");
    zip.file("assets/active.png", SAMPLE_PNG);
    zip.file("assets/active_2.png", Uint8Array.from([...SAMPLE_PNG, 1]));
    zip.file(scene, `[gd_scene load_steps=4 format=3]
[ext_resource type="Texture2D" path="res://assets/active.png" id="active"]
[ext_resource type="Texture2D" path="res://assets/active_2.png" id="other"]
[node name="Sign" type="Control"]
[node name="Claim" type="TextureButton" parent="."]
texture_normal = ExtResource("other")
texture_hover = ExtResource("active")
[node name="sp_day2" type="NinePatchRect" parent="."]
texture = ExtResource("active")
patch_margin_left = 24
`);
    const { project } = await importEngineArchive(await archive.generateAsync({ type: "uint8array" }), "auto", "签到.zip");
    const [button, day] = project.root.children;
    const asset = (id?: string) => project.assets.find((item) => item.id === id)!;
    expect(asset(day!.assetId).slice?.left).toBe(24);
    expect(asset(day!.assetId).blob?.size).toBe(SAMPLE_PNG.length);
    expect(asset(day!.assetId).blob).toBe(asset(button!.buttonStates?.hoverAssetId).blob);
    expect(asset(button!.assetId).blob?.size).toBe(SAMPLE_PNG.length + 1);
  });

  it("Godot 工程根冲突时要求明确标记，标记存在时不从外部目录补图", async () => {
    const zip = new JSZip();
    zip.file("assets/icon.png", new Uint8Array([0]));
    zip.file("Sign/assets/icon.png", SAMPLE_PNG);
    zip.file("Sign/ui/panel.tscn", `[gd_scene format=3]
[ext_resource type="Texture2D" path="res://assets/icon.png" id="icon"]
[node name="Panel" type="TextureRect"]
texture = ExtResource("icon")
`);
    const read = async () => importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "auto", "panel.zip");
    await expect(read()).rejects.toThrow(/多个可能的 Godot 工程根/);
    zip.file("Sign/project.godot", "config_version=5");
    expect((await read()).project.assets[0]!.blob?.size).toBe(SAMPLE_PNG.length);
    zip.remove("Sign/assets/icon.png");
    const missing = await read();
    expect(missing.project.assets[0]!.blob).toBeUndefined();
    expect(missing.warnings.join(" ")).toContain("assets/icon.png");
  });

  it("内层工程缺图时禁止静默改用外层完整的同名素材", async () => {
    const zip = new JSZip();
    zip.file("assets/icon.png", new Uint8Array([0]));
    zip.file("assets/panel.png", SAMPLE_PNG);
    zip.file("Sign/assets/icon.png", SAMPLE_PNG);
    zip.file("Sign/scenes/sign.tscn", `[gd_scene format=3]
[ext_resource type="Texture2D" path="res://assets/icon.png" id="icon"]
[ext_resource type="Texture2D" path="res://assets/panel.png" id="panel"]
[node name="Panel" type="TextureRect"]
texture = ExtResource("panel")
[node name="Icon" type="TextureRect" parent="."]
texture = ExtResource("icon")
`);
    await expect(importEngineArchive(await zip.generateAsync({ type: "uint8array" }), "auto", "panel.zip"))
      .rejects.toThrow(/多个可能的 Godot 工程根/);
  });

  it("通用打开入口按内容识别同名的 Cocos 和 Unity 单文件 Prefab，并提示缺少贴图", async () => {
    const uiir = toUiProject(sampleStudioProject());
    for (const [source, engine] of [
      [serializeCocos2Prefab(uiir).prefabJson, "Cocos 2.x"],
      [serializeUnityPrefab(uiir).prefabYaml, "Unity"],
    ] as const) {
      const result = await importEngineArchive(new Blob([source]), "auto", "同名.prefab");
      expect(result.project.root.children.find((node) => node.name === "txt_title")?.text).toBe("七日签到");
      expect(result.project.root.children.find((node) => node.name === "btn_claim")?.kind).toBe("button");
      expect(result.warnings.some((message) => message.includes(engine) && message.includes("贴图"))).toBe(true);
    }
  });

  it("含中文的项目在面板所示目录能找到实际导出的场景、Prefab 和 UMG 规格", async () => {
    const project = sampleStudioProject();
    for (const [id, build] of [
      ["cocos2", buildCocos2ZipBlob], ["unity", buildUnityZipBlob], ["godot", buildGodotZipBlob], ["unreal", buildUnrealZipBlob],
    ] as const) {
      const zip = await JSZip.loadAsync(await (await build(project)).arrayBuffer(), { checkCRC32: true });
      const hint = getTargetEngineMeta(id).dirHint(project.name);
      const manifest = JSON.parse(await zip.file(".assetclean/manifest.json")!.async("string"));
      const path = manifest.prefabPath ?? manifest.scenePath ?? manifest.umgSpecPath;
      expect(zip.file(path)).not.toBeNull();
      if (id === "godot") expect(hint).toBe(`res://${path}`);
      else if (id === "unreal") expect(path).toBe(hint.replace("/Game/", "Content/") + "umg-spec.json");
      else expect(path).toBe(hint + project.name + ".prefab");
    }
  });

  it("三引擎 .zip 压缩包往返导出导入与非法路径拦截", async () => {
    const project = sampleStudioProject();

    const unityZip = await buildUnityZipBlob(project);
    const unityImported = await importEngineArchive(unityZip, "unity");
    expect(unityImported.name).toBe("签到弹窗");
    expect(unityImported.project.name).toBe("签到弹窗");
    expect(unityImported.project.root.children.length).toBe(4);
    expect(unityImported.project.assets.every((a) => Boolean(a.blob))).toBe(true);

    const godotZip = await buildGodotZipBlob(project);
    const godotImported = await importEngineArchive(godotZip, "godot");
    expect(godotImported.name).toBe("签到弹窗");
    expect(godotImported.project.root.children.length).toBe(4);
    expect(godotImported.project.assets.every((a) => Boolean(a.blob))).toBe(true);

    const c2Zip = await buildCocos2ZipBlob(project);
    const c2Imported = await importEngineArchive(c2Zip, "cocos2");
    for (const archive of [unityZip, godotZip, c2Zip]) {
      const renamed = await importEngineArchive(archive, "auto", "副本.zip");
      expect(renamed.project.root.children.length).toBe(4);
      expect(renamed.project.assets.every((asset) => Boolean(asset.blob))).toBe(true);
    }
    expect(c2Imported.name).toBe("签到弹窗");
    expect(c2Imported.project.name).toBe("签到弹窗");
    expect(c2Imported.project.root.children.length).toBe(4);
    expect(c2Imported.project.assets.every((a) => Boolean(a.blob))).toBe(true);

    const badZip = new JSZip();
    badZip.file("C:/evil.prefab", "bad");
    await expect(importEngineArchive(await badZip.generateAsync({ type: "uint8array" }), "unity")).rejects.toThrow(/不安全/);
  });

  it("FairyGUI .zip 往返导入导出（九宫格、按钮多态、文本描边）与独立 .xml/<graph>/<group>", async () => {
    const project = sampleStudioProject();
    const encoded = serializeFairyGuiPackage(project);
    const pkgXml = encoded.files.find((f) => f.path === "package.xml")?.content ?? "";
    expect(pkgXml).toContain('scale="9grid" scale9grid="10,12,76,32"');

    const fguiZip = await buildFairyGuiZipBlob(project);
    const imported = await importEngineArchive(fguiZip, "fairygui", "签到弹窗.zip");
    expect(imported.project.canvas).toEqual({ width: 1280, height: 720, backgroundColor: "#1f2937" });
    expect(imported.project.root.children.length).toBe(4);

    const panel = imported.project.root.children.find((n) => n.name === "sp_panel");
    expect(panel?.kind).toBe("image");
    const panelAsset = imported.project.assets.find((a) => a.id === panel?.assetId);
    expect(panelAsset?.slice).toEqual({ left: 10, top: 12, right: 14, bottom: 16 });
    expect(panelAsset?.blob).toBeTruthy();

    const title = imported.project.root.children.find((n) => n.name === "txt_title");
    expect(title?.text).toBe("七日签到");
    expect(title?.textStyle?.bold).toBe(true);
    expect(title?.textStyle?.outline).toEqual({ color: "#2b1b0e", width: 2 });

    const btn = imported.project.root.children.find((n) => n.name === "btn_claim");
    expect(btn?.kind).toBe("button");
    expect(btn?.text).toBe("领取奖励");
    expect(btn?.assetId).toBeTruthy();
    expect(btn?.buttonStates?.pressedAssetId).toBeTruthy();

    // 独立组件 XML（含 <graph> 矢量栅格化与 advanced <group> 嵌套）
    const standaloneXml = `<?xml version="1.0" encoding="utf-8"?>
<component size="800,600">
  <displayList>
    <group id="g1" name="card_group" xy="40,50" size="300,200" advanced="true"/>
    <graph id="n0" name="card_bg" xy="40,50" size="300,200" type="rect" fillColor="#cc336699" lineColor="#ffffffff" lineSize="2" corner="12" group="g1"/>
    <text id="n1" name="card_txt" xy="60,80" size="260,40" fontSize="24" color="#ffe08a" text="活动奖励" group="g1"/>
  </displayList>
</component>`;
    const xmlImported = await importEngineArchive(new TextEncoder().encode(standaloneXml), "fairygui", "ActivityCard.xml");
    expect(xmlImported.project.canvas).toEqual({ width: 800, height: 600, backgroundColor: "#1f2937" });
    const grp = xmlImported.project.root.children.find((n) => n.name === "card_group");
    expect(grp?.kind).toBe("container");
    expect(grp?.children.length).toBe(2);
    const graphNode = grp?.children.find((n) => n.name === "card_bg");
    expect(graphNode?.kind).toBe("image");
    const graphAsset = xmlImported.project.assets.find((a) => a.id === graphNode?.assetId);
    expect(graphAsset?.width).toBe(300);
    expect(graphAsset?.height).toBe(200);
    const pngBytes = new Uint8Array(await graphAsset!.blob!.arrayBuffer());
    expect(pngBytes.slice(0, 4)).toEqual(Uint8Array.from([137, 80, 78, 71]));

    const badFguiZip = new JSZip();
    badFguiZip.file("C:/evil.xml", "<component/>");
    await expect(importEngineArchive(await badFguiZip.generateAsync({ type: "uint8array" }), "fairygui")).rejects.toThrow(/不安全/);
  });

  it("Figma 链接解析、JSON/SVG/ZIP 导入与在线 API 拉取", async () => {
    expect(parseFigmaUrl("https://www.figma.com/design/AbCdEfGhIj123456/MyGameUI?node-id=12-345&t=xyz")).toEqual({
      fileKey: "AbCdEfGhIj123456",
      nodeId: "12:345",
    });
    expect(parseFigmaUrl("https://www.figma.com/file/Key987654321000/Legacy")).toEqual({
      fileKey: "Key987654321000",
    });
    expect(parseFigmaUrl("https://example.com/not-figma")).toBeNull();

    const figmaDoc = {
      name: "LobbyScreen",
      document: {
        id: "0:0",
        type: "DOCUMENT",
        children: [
          {
            id: "0:1",
            type: "CANVAS",
            children: [
              {
                id: "1:2",
                name: "MainFrame",
                type: "FRAME",
                absoluteBoundingBox: { x: 100, y: 200, width: 1080, height: 720 },
                fills: [{ type: "SOLID", color: { r: 0.1, g: 0.15, b: 0.25, a: 1 } }],
                children: [
                  {
                    id: "1:3",
                    name: "sp_panel #12",
                    type: "RECTANGLE",
                    absoluteBoundingBox: { x: 240, y: 300, width: 100, height: 60 },
                    fills: [{ type: "IMAGE", imageRef: "img_panel_ref" }],
                  },
                  {
                    id: "1:4",
                    name: "lbl_title",
                    type: "TEXT",
                    characters: "星港冒险",
                    absoluteBoundingBox: { x: 400, y: 260, width: 220, height: 48 },
                    fills: [{ type: "SOLID", color: { r: 1, g: 0.9, b: 0.5, a: 1 } }],
                    style: { fontSize: 32, fontWeight: 700, textAlignHorizontal: "CENTER", textAlignVertical: "CENTER" },
                    effects: [{ type: "DROP_SHADOW", visible: true, color: { r: 0, g: 0, b: 0, a: 0.8 }, offset: { x: 1, y: 2 }, radius: 4 }],
                  },
                  {
                    id: "1:5",
                    name: "btn_start",
                    type: "FRAME",
                    cornerRadius: 16,
                    absoluteBoundingBox: { x: 480, y: 760, width: 240, height: 80 },
                    fills: [{ type: "SOLID", color: { r: 0.95, g: 0.55, b: 0.12, a: 1 } }],
                    children: [
                      {
                        id: "1:6",
                        name: "txt",
                        type: "TEXT",
                        characters: "开始",
                        absoluteBoundingBox: { x: 540, y: 780, width: 120, height: 40 },
                        fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
                        style: { fontSize: 28, fontWeight: 700, textAlignHorizontal: "CENTER", textAlignVertical: "CENTER" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    const panelBlob = new Blob([SAMPLE_PNG], { type: "image/png" });
    const parsedDoc = await parseFigmaDocumentToUiir(figmaDoc, new Map([["1:3", { blob: panelBlob, width: 100, height: 60, fileName: "panel.png" }]]));
    expect(parsedDoc.uiir.canvas).toEqual({ width: 1080, height: 720, backgroundColor: "#1a2640" });
    const panelNode = parsedDoc.uiir.root.children.find((n) => n.name === "sp_panel #12");
    expect(panelNode?.frame).toEqual({ x: 140, y: 100, width: 100, height: 60 });
    expect(parsedDoc.assets.find((a) => a.id === panelNode?.assetId)?.slice).toEqual({ left: 12, top: 12, right: 12, bottom: 12 });
    const titleNode = parsedDoc.uiir.root.children.find((n) => n.name === "lbl_title");
    expect(titleNode?.text).toBe("星港冒险");
    expect(titleNode?.textStyle?.shadow).toEqual({ color: "#000000", offsetX: 1, offsetY: 2, blur: 4 });
    const btnNode = parsedDoc.uiir.root.children.find((n) => n.name === "btn_start");
    expect(btnNode?.kind).toBe("button");
    expect(btnNode?.text).toBe("开始");

    // SVG 导入（嵌套 <g transform> + Base64 <image> + <text> + <rect>）
    const pngBase64 = Buffer.from(SAMPLE_PNG).toString("base64");
    const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
      <g id="card" transform="translate(20, 30)">
        <rect id="card_bg" x="0" y="0" width="200" height="100" rx="12" fill="#3344aa"/>
        <image id="icon" x="10" y="10" width="100" height="60" href="data:image/png;base64,${pngBase64}"/>
        <text id="heading" x="110" y="90" font-size="24" font-weight="bold" text-anchor="middle" fill="#ffffff">公告</text>
      </g>
    </svg>`;
    const svgImported = await importFigmaFile(new TextEncoder().encode(sampleSvg), "notice.svg");
    expect(svgImported.project.canvas).toEqual({ width: 640, height: 360, backgroundColor: "#1f2937" });
    const svgGroup = svgImported.project.root.children[0];
    expect(svgGroup?.kind).toBe("container");
    expect(svgGroup?.children.length).toBe(3);
    expect(svgGroup?.children[0]?.frame).toEqual({ x: 20, y: 30, width: 200, height: 100 });
    expect(svgGroup?.children[1]?.kind).toBe("image");
    expect(svgGroup?.children[2]?.text).toBe("公告");

    // .zip (JSON + 本地切图)
    const figZip = new JSZip();
    figZip.file("design.json", JSON.stringify(figmaDoc));
    figZip.file("sp_panel #12.png", SAMPLE_PNG);
    const zipImported = await importFigmaFile(await figZip.generateAsync({ type: "uint8array" }), "figma-bundle.zip");
    expect(zipImported.project.assets.length).toBeGreaterThanOrEqual(2);

    // 在线 URL 导入（Mock fetch）
    const nodesPayload = {
      name: "RemoteUI",
      nodes: {
        "1:2": { document: figmaDoc.document.children[0]!.children[0] },
      },
    };
    const mockFetch: typeof fetch = async (input) => {
      const target = String(input);
      if (target.includes("/v1/files/AbCdEfGhIj123456/nodes")) {
        return new Response(JSON.stringify(nodesPayload), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (target.includes("/v1/images/AbCdEfGhIj123456")) {
        return new Response(JSON.stringify({ images: { "1:3": "https://cdn.example.com/1_3.png" } }), { status: 200 });
      }
      return new Response(SAMPLE_PNG, { status: 200, headers: { "Content-Type": "image/png" } });
    };
    const remote = await importFigmaFromUrl({
      url: "https://www.figma.com/design/AbCdEfGhIj123456/Game?node-id=1-2",
      token: "figd_test_token",
      fetchImpl: mockFetch,
    });
    expect(remote.name).toBe("MainFrame");
    expect(remote.project.root.children.length).toBe(3);

    const errFetch: typeof fetch = async () => new Response("Forbidden", { status: 403 });
    await expect(
      importFigmaFromUrl({ url: "https://www.figma.com/design/AbCdEfGhIj123456/Game", token: "bad", fetchImpl: errFetch }),
    ).rejects.toThrow(/Token/);
  });

  it("Unreal Engine (UMG) 归一化九宫格、FLinearColor、umg-spec.json / T3D 与 .zip 工程包双向往返", async () => {
    const studioProj = sampleStudioProject();
    const uiir = toUiProject(studioProj);

    // 1. 归一化九宫格与线性颜色往返
    const margin = toUnrealBoxMargin({ top: 12, right: 14, bottom: 16, left: 10 }, 100, 60);
    expect(margin.left).toBeCloseTo(0.1, 4);
    expect(margin.top).toBeCloseTo(0.2, 4);
    expect(margin.right).toBeCloseTo(0.14, 4);
    expect(margin.bottom).toBeCloseTo(16 / 60, 4);
    expect(fromUnrealBoxMargin(margin, 100, 60)).toEqual({ top: 12, right: 14, bottom: 16, left: 10 });

    const linear = hexToUnrealLinearColor("#ffdd88");
    expect(unrealLinearColorToHex(linear)).toBe("#ffdd88");

    // 2. 序列化 UMG Spec 与 T3D
    const encoded = serializeUnrealUmg(uiir);
    expect(encoded.widgetName).toMatch(/^WBP_/);
    expect(encoded.spec.format).toBe("assetclean/unreal-umg");
    const panelNode = encoded.spec.root.children.find((n) => n.id === "n_bg");
    expect(panelNode?.widgetClass).toBe("Image");
    expect(panelNode?.brush?.drawAs).toBe("Box");
    expect(panelNode?.brush?.margin?.left).toBeCloseTo(0.1, 4);

    const btnNode = encoded.spec.root.children.find((n) => n.id === "n_btn");
    expect(btnNode?.widgetClass).toBe("Button");
    expect(btnNode?.buttonStyle?.pressed?.assetId).toBe("asset_btn_pressed");
    expect(btnNode?.textSpec?.text).toBe("领取奖励");

    expect(encoded.t3d).toContain("Begin Object Class=/Script/UMG.CanvasPanel");
    expect(encoded.t3d).toContain("DrawAs=Box");
    expect(encoded.t3d).toContain("WidgetStyle=(");

    // 3. umg-spec.json 往返解析保留全部节点、九宫格、按钮多态、描边与显隐
    const parsedSpec = parseUnrealUmgSpecToUiir(encoded.specJson);
    expect(parsedSpec.uiir.name).toBe("签到弹窗");
    expect(parsedSpec.uiir.root.children.length).toBe(4);
    expect(parsedSpec.uiir.assets.find((a) => a.id === "asset_bg")?.slice).toEqual({ top: 12, right: 14, bottom: 16, left: 10 });
    expect(parsedSpec.uiir.root.children.find((n) => n.id === "n_btn")?.buttonStates?.pressedAssetId).toBe("asset_btn_pressed");
    expect(parsedSpec.uiir.root.children.find((n) => n.id === "n_title")?.textStyle?.outline?.width).toBe(2);
    expect(parsedSpec.uiir.root.children.find((n) => n.id === "n_box")?.visible).toBe(false);

    // 4. T3D 文本与代码导入自动识别往返
    expect(detectCodeFormat(encoded.t3d)).toBe("unreal");
    expect(detectCodeFormat(encoded.specJson)).toBe("unreal");
    const parsedT3d = parseUnrealT3dToUiir(encoded.t3d);
    expect(parsedT3d.uiir.root.children.length).toBe(4);
    expect(parsedT3d.uiir.root.children.find((n) => n.name === "txt_title")?.text).toBe("七日签到");
    expect(parsedT3d.uiir.root.children.find((n) => n.name === "btn_claim")?.text).toBe("领取奖励");
    const snippetRes = await importCodeSnippet(encoded.t3d, "auto", "CopiedUmg");
    expect(snippetRes.format).toBe("unreal");
    expect(snippetRes.nodes.length).toBe(4);

    // 5. .zip 工程包导出与反向导入回画布（含贴图 Blob 与九宫格恢复）
    const zipBlob = await buildUnrealZipBlob(studioProj);
    const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    const paths = Object.keys(zip.files);
    expect(paths.some((p) => p.endsWith("/umg-spec.json"))).toBe(true);
    expect(paths.some((p) => p.endsWith(".umg.t3d"))).toBe(true);
    expect(paths.includes(".assetclean/uiir.json")).toBe(true);
    expect(paths.includes(".assetclean/manifest.json")).toBe(true);

    const imported = await importEngineArchive(zipBlob, "unreal", "SignIn-unreal-umg.zip");
    expect(imported.name).toBe("签到弹窗");
    expect(imported.project.root.children.length).toBe(4);
    const restoredBg = imported.project.assets.find((a) => a.id === "asset_bg");
    expect(restoredBg?.slice).toEqual({ top: 12, right: 14, bottom: 16, left: 10 });
    expect(restoredBg?.blob).toBeDefined();
  });

  it("Smart-STORE ZIP 头校验（二进制 STORE=0 / 文本 DEFLATE=8）、Unreal 单份零重复与 FairyGUI 大小写 O(1) 查找", async () => {
    const parseZipEntries = (bytes: Uint8Array): Map<string, { method: number; uncompressedSize: number }> => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const entries = new Map<string, { method: number; uncompressedSize: number }>();
      const decoder = new TextDecoder("utf-8");
      // 扫描 Local File Header（PK\x03\x04）读取真实 compression method（0=STORE, 8=DEFLATE）与原始大小
      for (let i = 0; i <= bytes.length - 30; i += 1) {
        if (view.getUint32(i, true) === 0x04034b50) {
          const method = view.getUint16(i + 8, true);
          const uncompressedSize = view.getUint32(i + 22, true);
          const nameLen = view.getUint16(i + 26, true);
          const extraLen = view.getUint16(i + 28, true);
          const name = decoder.decode(bytes.subarray(i + 30, i + 30 + nameLen));
          if (!name.endsWith("/")) entries.set(name, { method, uncompressedSize });
          i += 29 + nameLen + extraLen;
        }
      }
      return entries;
    };

    const project = sampleStudioProject();
    // 附带位图字体（.fnt 文本 + .png 贴图）与 mp3 / wav 声音，全面覆盖各扩展名
    const fontAsset: StudioAsset = {
      id: "asset_font",
      fileName: "score.fnt",
      relativePath: "assets/score.fnt",
      mimeType: "text/plain",
      source: "psd",
      kind: "bitmap-font",
      texturePath: "assets/score.png",
      fontSize: 32,
      lineHeight: 36,
      blob: new Blob(["info face=\"Score\"\n".repeat(10)], { type: "text/plain" }),
      textureBlob: new Blob([SAMPLE_PNG], { type: "image/png" }),
    };
    const richProject: StudioProject = {
      ...project,
      assets: [...project.assets, fontAsset],
      audios: [
        {
          id: "aud_mp3",
          name: "sfx",
          fileName: "hit.mp3",
          mimeType: "audio/mpeg",
          createdAt: 1,
          blob: new Blob([new Uint8Array(64).fill(0x42)], { type: "audio/mpeg" }),
        },
        {
          id: "aud_wav",
          name: "raw",
          fileName: "raw.wav",
          mimeType: "audio/wav",
          createdAt: 2,
          blob: new Blob([new Uint8Array(64).fill(0x11)], { type: "audio/wav" }),
        },
      ],
    };

    const archives: Array<{ name: string; blob: Blob }> = [
      { name: "project", blob: await buildProjectZipBlob(richProject, { source: "psd" }) },
      { name: "unity", blob: await buildUnityZipBlob(richProject) },
      { name: "godot", blob: await buildGodotZipBlob(richProject) },
      { name: "cocos2", blob: await buildCocos2ZipBlob(richProject) },
      { name: "unreal", blob: await buildUnrealZipBlob(richProject) },
      { name: "fairygui", blob: await buildFairyGuiZipBlob(richProject) },
    ];

    for (const { name, blob } of archives) {
      const entries = parseZipEntries(new Uint8Array(await blob.arrayBuffer()));
      expect(entries.size, `${name} archive should have entries`).toBeGreaterThan(0);
      let storeCount = 0;
      let deflateCount = 0;
      for (const [entryPath, { method, uncompressedSize }] of entries) {
        if (/\.(png|jpe?g|webp|gif|mp3|ogg|m4a|woff2|zip)$/i.test(entryPath)) {
          expect(method, `${name}:${entryPath} should be STORE(0)`).toBe(0);
          storeCount += 1;
        } else if (uncompressedSize > 0) {
          expect(method, `${name}:${entryPath} should be DEFLATE(8)`).toBe(8);
          deflateCount += 1;
        }
      }
      expect(storeCount, `${name} should contain STORE binary entries`).toBeGreaterThan(0);
      expect(deflateCount, `${name} should contain DEFLATE text entries`).toBeGreaterThan(0);
    }

    // Unreal 单份断言：无 assets/ 冗余副本，每张 PNG/FNT 仅在 Content/AssetCleanUI/.../(Textures|Fonts)/ 下出现 1 次
    const ueBlob = archives.find((a) => a.name === "unreal")!.blob;
    const ueZip = await JSZip.loadAsync(await ueBlob.arrayBuffer());
    const ueFileNames = Object.keys(ueZip.files).filter((p) => !ueZip.files[p]!.dir);
    expect(ueFileNames.some((p) => p.startsWith("assets/"))).toBe(false);
    const uePngs = ueFileNames.filter((p) => p.endsWith(".png"));
    expect(uePngs).toHaveLength(4); // 3 image assets + 1 bitmap-font texture
    expect(uePngs.every((p) => /^Content\/AssetCleanUI\/[^/]+\/(Textures|Fonts)\//.test(p))).toBe(true);
    // 确认保留资产 relativePath 叶名（与 UE C++ AssetCleanUmgImporter::FindSourceAssetFile 匹配）
    expect(uePngs.some((p) => p.endsWith("/Textures/asset_bg-panel.png"))).toBe(true);
    expect(ueFileNames.some((p) => p.endsWith("/Fonts/score.fnt"))).toBe(true);
    expect(ueFileNames.some((p) => p.endsWith("/Fonts/score.png"))).toBe(true);

    // Unreal 单份压缩包反向导入完整恢复所有节点、贴图 Blob 与九宫格
    const ueImported = await importEngineArchive(ueBlob, "unreal", "SignIn-unreal-umg.zip");
    expect(ueImported.name).toBe("签到弹窗");
    expect(ueImported.project.root.children.length).toBe(4);
    for (const id of ["asset_bg", "asset_btn", "asset_btn_pressed"]) {
      const a = ueImported.project.assets.find((item) => item.id === id);
      expect(a?.blob, `Unreal round-trip missing blob for ${id}`).toBeDefined();
    }

    // FairyGUI 大小写无关 O(1) 查找回归：package.xml 声明小写文件名，ZIP 内为大写路径
    const fguiCaseZip = new JSZip();
    fguiCaseZip.file(
      "Package.XML",
      `<?xml version="1.0" encoding="utf-8"?>
<packageDescription id="pkg01">
  <resources>
    <image id="img01" name="panel.png" path="/images/"/>
    <component id="cmp01" name="main.xml" path="/" exported="true"/>
  </resources>
  <publish name="CaseTest"/>
</packageDescription>`,
    );
    fguiCaseZip.file(
      "MAIN.XML",
      `<?xml version="1.0" encoding="utf-8"?>
<component size="400,300">
  <displayList>
    <image id="n0" name="bg" src="img01" xy="10,20" size="100,60"/>
  </displayList>
</component>`,
    );
    fguiCaseZip.file("IMAGES/PANEL.PNG", SAMPLE_PNG);
    const fguiCaseImported = await importEngineArchive(
      await fguiCaseZip.generateAsync({ type: "uint8array" }),
      "fairygui",
      "CaseTest.zip",
    );
    expect(fguiCaseImported.project.assets).toHaveLength(1);
    expect(fguiCaseImported.project.assets[0]?.blob).toBeDefined();
  });
});
