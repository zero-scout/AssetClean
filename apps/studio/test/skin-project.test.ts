import { describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { encodePngStored, SKIN_TEMPLATE_FORMAT, type SkinTemplate } from "@cocos-ui-studio/psd-import";
import { crc32 } from "../src/skin/skin-archive";
import {
  buildAssetZip, buildSkinProjectZip, buildSkinZip, decodeImage, fitSkinFile, loadDroppedSkinFolder, loadSkinFolder,
  matchSkinFiles, sha256Hex, SKIN_PROJECT_FORMAT,
} from "../src/skin/skin-project";

const pixel = (v: number) => ({ width: 1, height: 1, data: Uint8Array.of(v, 2, 3, 50) });
const png = Uint8Array.from(encodePngStored(pixel(1)));
const other = Uint8Array.from(encodePngStored(pixel(92)));
const edits = new Map([["frame", { fileName: "new.png", image: pixel(92), warning: "已缩放" }]]);

function fixture(): SkinTemplate {
  const rect = { x: 0, y: 0, width: 1, height: 1 };
  return {
    format: SKIN_TEMPLATE_FORMAT, version: 1,
    canvas: { width: 120, height: 60 }, prefab: { name: "商店", uuid: "shop", url: "db://assets/shop.prefab" },
    images: [{ uuid: "icon", url: "db://assets/icon.png", file: "images/icon.png", ext: ".png", width: 1, height: 1 }],
    nodes: ["A", "B"].map((name) => ({
      name, layerPath: name, fileId: name, depth: 1, hasChildren: false, active: true, opacity: 1,
      rect: { ...rect }, sprite: {
        frameUuid: "frame", imageUuid: "icon", rect: { ...rect }, rotated: false, originalSize: { width: 1, height: 1 },
        offset: { x: 0, y: 0 }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, type: "simple", trim: true, color: "#ffffffff",
      },
    })),
  };
}

function file(path: string, body: BlobPart = png) {
  const item = new File([body], path.split("/").pop()!);
  Object.defineProperty(item, "webkitRelativePath", { value: path.includes("/") ? path : "" });
  return item;
}

async function zipped(zip: JSZip) {
  return file("工程.zip", await zip.generateAsync({ type: "blob", compression: "DEFLATE", streamFiles: true }));
}

function templateZip(template: unknown = fixture()) {
  return new JSZip().file("商店/template.json", JSON.stringify(template)).file("商店/images/icon.png", png).file("商店/可选.psd", "ignored");
}

async function reOpen(built: { blob: Blob; fileName: string }) {
  return loadSkinFolder([file(built.fileName, built.blob)]);
}

describe("可重开的工程和引擎更新包", () => {
  it("从含顶层目录的 Cocos ZIP 重开，恢复共享帧并再编辑，保留原始 PNG 和插件哈希", async () => {
    const initial = await loadSkinFolder([await zipped(templateZip())]);
    expect(initial.folderName).toBe("商店");
    const built = await buildSkinProjectZip(initial, edits);
    const zip = await JSZip.loadAsync(await built.blob.arrayBuffer());
    expect(zip.file("skin.json")).toBeNull();
    expect(JSON.parse(await zip.file("skin-project.json")!.async("text"))).toMatchObject({
      version: 1, format: SKIN_PROJECT_FORMAT, source: "cocos", template: fixture(),
    });
    const loaded = await reOpen(built);
    expect(loaded.files.get("icon")).toEqual(png);
    expect(loaded.originals.get("icon")).toEqual(pixel(1));
    expect(loaded.replacements).toEqual(edits);
    expect(loaded.frames[0]?.nodes).toEqual(["A", "B"]);
    const restored = await reOpen(await buildSkinProjectZip(loaded, new Map()));
    expect(restored.replacements?.size).toBe(0);
    const replacement = await fitSkinFile(restored, restored.frames[0]!, file("新图.png", other));
    const delta = await buildSkinZip(restored, new Map([["frame", replacement]]));
    const pack = await JSZip.loadAsync(await delta.blob.arrayBuffer());
    const { images } = JSON.parse(await pack.file("skin.json")!.async("text"));
    expect(images[0]).toMatchObject({ uuid: "icon", sourceHash: await sha256Hex(png), nodes: ["A", "B"] });
    await expect(reOpen(delta)).rejects.toThrow(/这是引擎更新包/);
  });

  it("未修改的示例可以直接导出、重开和替换，不能作为引擎更新包", async () => {
    const p = await loadSkinFolder([await zipped(templateZip())]);
    p.source = "sample";
    p.sample = "shop";
    p.template.prefab = { name: "星港商城", uuid: "sample-shop", url: "starport/shop" };
    p.files.clear();
    const clean = await reOpen(await buildSkinProjectZip(p));
    expect(clean.sample).toBe("shop");
    expect(clean.replacements?.size).toBe(0);
    const reopened = await reOpen(await buildSkinProjectZip(clean, edits));
    expect(reopened.replacements).toEqual(edits);
    await expect(buildSkinZip(reopened, edits)).rejects.toThrow(/仅 Cocos/);
  });

  it("快照仅导出素材，图集子图替换不改动相邻像素", async () => {
    const original = { width: 2, height: 1, data: Uint8Array.of(1, 2, 3, 50, 12, 13, 14, 255) };
    const template = { ...fixture(), source: "snapshot", warnings: ["旋转已降级"] };
    template.images[0]!.width = 2;
    template.prefab.url = "runtime/shop";
    const zip = templateZip(template).file("商店/images/icon.png", encodePngStored(original));
    const p = await loadSkinFolder([await zipped(zip)]);
    expect(p.source).toBe("snapshot");
    expect(p.warnings).toEqual(template.warnings);
    expect(p.frames[0]?.whole).toBe(false);
    await expect(buildSkinZip(p, edits)).rejects.toThrow(/仅 Cocos/);
    const copy = await reOpen(await buildSkinProjectZip(p, edits));
    const assets = await JSZip.loadAsync(await (await buildAssetZip(copy, edits)).blob.arrayBuffer());
    expect(JSON.parse(await assets.file("changes.json")!.async("text"))).toMatchObject({
      warnings: ["旋转已降级"], skipped: [], conflicts: [],
    });
    const image = await decodeImage(await assets.file("images/icon.png")!.async("blob"));
    expect([...image.data]).toEqual([92, 2, 3, 50, 12, 13, 14, 255]);
  });

  it("拒绝未知版本、替换图或原图被篡改、映射冲突", async () => {
    const p = await loadSkinFolder([await zipped(templateZip())]);
    const saved = await buildSkinProjectZip(p, edits);
    const zip = await JSZip.loadAsync(await saved.blob.arrayBuffer());
    const manifest = JSON.parse(await zip.file("skin-project.json")!.async("text"));
    const load = async (patch: object) => {
      zip.file("skin-project.json", JSON.stringify({ ...manifest, ...patch }));
      return loadSkinFolder([await zipped(zip)]);
    };
    await expect(load({ version: 2 })).rejects.toThrow(/版本/);
    await expect(load({ source: "unknown" })).rejects.toThrow(/来源/);
    await expect(load({ originals: [] })).rejects.toThrow(/原图/);
    await expect(load({ replacements: [...manifest.replacements, ...manifest.replacements] })).rejects.toThrow(/重复/);
    zip.file("replacements/0.png", png);
    await expect(load({})).rejects.toThrow(/替换图 SHA-256/);
    zip.file("originals/0.png", other);
    await expect(load({})).rejects.toThrow(/原图 SHA-256/);
  });
});

describe("普通素材与目录识别", () => {
  it("多份 Creator 工程和混选 ZIP 不能只读第一份或忽略 ZIP", async () => {
    await expect(loadSkinFolder([
      file("Root/A/assets/a.png"), file("Root/A/package.json", "{}"),
      file("Root/B/assets/b.png"), file("Root/B/project.json", "{}"),
    ])).rejects.toThrow(/多个.*工程/);
    await expect(loadSkinFolder([file("a.png"), await zipped(templateZip())])).rejects.toThrow(/单独.*ZIP/);
    const plain = await loadSkinFolder([file("Root/a/assets/a.png"), file("Root/b/package.json", "{}"), file("Root/b/b.png")]);
    expect(plain.frames.map(frame => frame.url)).toEqual(["a/assets/a.png", "b/b.png"]);
  });

  it("长冲突提示和超长替换路径不影响工程保存和重开", async () => {
    const p = await loadSkinFolder([file("a.png")]);
    p.warnings.push("同名冲突，已跳过：" + "x".repeat(4200));
    const frame = p.frames[0]!;
    const item = await fitSkinFile(p, frame, file("目录/".repeat(1400) + "a.png", other));
    const saved = await reOpen(await buildSkinProjectZip(p, new Map([[frame.frameUuid, item]])));
    expect(saved.warnings[0]).toMatch(/^同名冲突/);
    expect(saved.replacements?.get(frame.frameUuid)?.image).toEqual(pixel(92));
    await expect(buildSkinProjectZip(p, new Map([[frame.frameUuid, { ...item, fileName: "" }]]))).rejects.toThrow(/替换记录/);
  });

  it("同名素材按相对路径消歧，歧义及争用同一帧时跳过，导出只写修改和清单", async () => {
    const p = await loadSkinFolder([
      file("原图/按钮/icon.png"), file("原图/角色/icon.png"), file("原图/损坏.png", "bad"), file("原图/hero.png"),
    ]);
    expect(p.source).toBe("images");
    expect(p.warnings[0]).toContain("损坏.png");
    const files = [file("新图/角色/icon.png", other), file("icon.png"), file("未匹配.png"), file("新图/A/hero.png"), file("新图/B/hero.png")];
    const result = matchSkinFiles(p, files);
    expect(result.matches).toEqual([{ file: 0, frameUuid: p.frames[1]!.frameUuid }]);
    expect(result.unmatched).toEqual(["未匹配.png"]);
    expect(result.ambiguous).toHaveLength(3);
    const changes = new Map([[p.frames[1]!.frameUuid, await fitSkinFile(p, p.frames[1]!, files[0]!)]]);
    const saved = await reOpen(await buildSkinProjectZip(p, changes));
    expect(saved.replacements).toEqual(changes);
    const assets = await buildAssetZip(saved, changes, ["冲突：icon.png", "未匹配.png"]);
    const zip = await JSZip.loadAsync(await assets.blob.arrayBuffer());
    expect(Object.keys(zip.files).sort()).toEqual(["changes.json", "角色/icon.png"]);
    const report = JSON.parse(await zip.file("changes.json")!.async("text"));
    expect(report.conflicts).toEqual(["冲突：icon.png"]);
    expect(report.skipped).toHaveLength(2);
    expect(await decodeImage(await zip.file("角色/icon.png")!.async("blob"))).toEqual(pixel(92));
    await expect(buildSkinZip(saved, changes)).rejects.toThrow(/仅 Cocos/);
  });

  it("工程目录只读取 assets 中选定的贴图，不解析脚本、Prefab 或缓存", async () => {
    const script = file("Game/assets/GameRoot.js", "ignored");
    const spy = vi.spyOn(script, "arrayBuffer");
    const prefabs = vi.fn(async () => true);
    const p = await loadSkinFolder([
      script, file("Game/assets/shop.prefab", "unread"), file("Game/assets/ui/icon.png"), file("Game/temp/ignore.png"),
    ], { confirmImages: prefabs });
    expect(prefabs).toHaveBeenCalledWith(expect.stringContaining("1 个 Prefab"));
    expect(spy).not.toHaveBeenCalled();
    expect(p.frames.map((frame) => frame.url)).toEqual(["assets/ui/icon.png"]);
    await expect(loadSkinFolder([script, file("Game/assets/ui/icon.png"), file("Game/package.json", "{}")], {
      confirmImages: async (reason) => { expect(reason).toContain("未发现 Prefab"); return false; },
    })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("完整相对路径优先于仅有相同后缀的路径，单独选择子目录也能消歧", async () => {
    const p = await loadSkinFolder([file("素材/装备/coin.png"), file("素材/商城/装备/coin.png"), file("素材/徽章/coin.png")]);
    expect(matchSkinFiles(p, [file("新图/装备/coin.png")]).matches[0]?.frameUuid).toBe(p.frames[0]?.frameUuid);
    expect(matchSkinFiles(p, [file("徽章/coin.png")]).matches[0]?.frameUuid).toBe(p.frames[2]?.frameUuid);
    expect(matchSkinFiles(p, [file("coin.png")]).ambiguous).toHaveLength(1);
  });

  it("拖入完整 Creator 目录会跳过缓存，未发现 Prefab 时给出说明", async () => {
    const entry = (path: string) => ({
      isFile: true, name: path.split("/").pop(), fullPath: "/Game/" + path,
      file: (receive: (value: File) => void) => receive(file(path)),
    });
    const folder = (name: string, children: unknown[]) => ({
      name, isDirectory: true,
      createReader: () => ({ readEntries: (receive: (value: unknown[]) => void) => receive(children.splice(0, 1)) }),
    });
    const ignored = { name: "library", isDirectory: true, createReader: vi.fn() };
    const root = folder("Game", [ignored, folder("assets", [entry("assets/icon.png")]), entry("package.json")]);
    const p = await loadDroppedSkinFolder({ items: [{ webkitGetAsEntry: () => root }] } as unknown as DataTransfer);
    expect(ignored.createReader).not.toHaveBeenCalled();
    expect(p.warnings[0]).toContain("未发现 Prefab");
    expect(p.frames[0]?.url).toBe("assets/icon.png");
  });

  it("多个模板需选择，无可换节点可确认进入贴图模式", async () => {
    const empty = { ...fixture(), nodes: [], images: [] };
    await expect(loadSkinFolder([file("template.json", JSON.stringify(empty))])).rejects.toThrow(/没有可换节点/);
    const zip = templateZip({ ...fixture(), nodes: [] }).file("另一个/template.json", "bad");
    const archive = await zipped(zip);
    await expect(loadSkinFolder([archive])).rejects.toThrow(/多个模板/);
    const p = await loadSkinFolder([archive], {
      chooseTemplate: async (paths) => paths.find((path) => path.startsWith("商店/")),
      confirmImages: async () => true,
    });
    expect(p.source).toBe("images");
    expect(p.frames[0]?.url).toBe("images/icon.png");
  });

  it("334 张合成图片按路径保留，取消或累计像素超过限制时中止", async () => {
    const files = Array.from({ length: 334 }, (_, i) => file("目录/图标/" + i + ".png"));
    const p = await loadSkinFolder(files);
    expect(p.frames).toHaveLength(334);
    expect(p.frames[333]?.url).toBe("图标/333.png");
    await expect(fitSkinFile(p, p.frames[0]!, files[0]!, undefined, { pixels: 64 * 1024 * 1024 })).rejects.toThrow(/超限/);
    const ctrl = new AbortController();
    vi.spyOn(files[0]!, "arrayBuffer").mockImplementationOnce(async () => { ctrl.abort(); return png.buffer; });
    await expect(loadSkinFolder(files, { signal: ctrl.signal })).rejects.toMatchObject({ name: "AbortError" });
  }, 60000);
});

describe("清单、解包和解码边界", () => {
  it("旋转帧按实际占用区域检查，允许图集边缘相接", async () => {
    const t = fixture();
    t.images[0]!.width = 3;
    const first = t.nodes[0]!.sprite!;
    first.rotated = true;
    first.rect.height = first.originalSize.height = 2;
    const second = t.nodes[1]!.sprite!;
    second.frameUuid = "second";
    const open = async () => loadSkinFolder([await zipped(templateZip(t).file("商店/images/icon.png",
      encodePngStored({ width: 3, height: 1, data: new Uint8Array(12) })))]);
    second.rect.x = 1;
    await expect(open()).rejects.toThrow(/重叠/);
    second.rect.x = 2;
    expect((await open()).frames).toHaveLength(2);
  });

  it("拒绝不同帧覆盖同一图集区域、裁边越界和重复的大尺寸还原", async () => {
    const t = fixture();
    const sprite = t.nodes[1]!.sprite!;
    sprite.frameUuid = "second";
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/重叠/);
    t.nodes.shift();
    sprite.originalSize.width = 3;
    sprite.offset.x = 3;
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/裁边/);
    sprite.offset.x = 0;
    sprite.originalSize = { width: 4096, height: 4096 };
    sprite.trim = false;
    t.nodes = Array.from({ length: 5 }, (_, i) => ({ ...t.nodes[0]!, layerPath: String(i) }));
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/累计像素/);
  });

  it("模板版本、缺失图片、路径、帧映射和图集越界有具体提示", async () => {
    const t = fixture();
    await expect(loadSkinFolder([await zipped(templateZip({ ...t, version: 9 }))])).rejects.toThrow(/版本/);
    await expect(loadSkinFolder([file("template.json", JSON.stringify(t))])).rejects.toThrow(/images\/icon.png/);
    t.nodes[0]!.sprite!.imageUuid = "unknown";
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/unknown/);
    t.nodes[0]!.sprite!.imageUuid = "icon";
    t.nodes[0]!.sprite!.offset.x = 1;
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/共享帧/);
    t.nodes[0]!.sprite!.rect.x = 2;
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/超出原图/);
    t.images[0]!.file = "../bad.png";
    await expect(loadSkinFolder([await zipped(templateZip(t))])).rejects.toThrow(/路径/);
  });

  it("拒绝 ZIP 损坏、越界、路径冲突、超量及膨胀后超过声明大小", async () => {
    await expect(loadSkinFolder([file("bad.zip", "bad")])).rejects.toThrow(/ZIP/);
    for (const path of ["../icon.png", "/icon.png", "C:/icon.png", "x\\icon.png", "ICON.PNG", "icon.png/a.png"]) {
      const zip = new JSZip().file("icon.png", png).file(path, png, { createFolders: false });
      await expect(loadSkinFolder([await zipped(zip)])).rejects.toThrow(/路径|重复/);
    }
    const raw = await new JSZip().file("a.png", png).generateAsync({ type: "uint8array", compression: "DEFLATE" });
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const end = raw.length - 22;
    const central = view.getUint32(end + 16, true);
    view.setUint32(22, 1, true);
    view.setUint32(central + 24, 1, true);
    await expect(loadSkinFolder([file("bad.zip", Uint8Array.from(raw))])).rejects.toThrow(/声明/);
    view.setUint32(22, 300 * 1024 * 1024, true);
    view.setUint32(central + 24, 300 * 1024 * 1024, true);
    await expect(loadSkinFolder([file("bad.zip", Uint8Array.from(raw))])).rejects.toThrow(/256 MiB/);
    view.setUint16(end + 8, 9000, true);
    view.setUint16(end + 10, 9000, true);
    await expect(loadSkinFolder([file("bad.zip", Uint8Array.from(raw))])).rejects.toThrow(/数量/);
  });

  it("ZIP 同名条目不被覆盖，读取取消后可马上重新选择正常文件", async () => {
    const archive = new JSZip().file("a.png", png).file("b.png", other);
    const data = Uint8Array.from(await archive.generateAsync({ type: "uint8array" }));
    const view = new DataView(data.buffer);
    const central = view.getUint32(data.length - 6, true);
    const second = central + 46 + "a.png".length;
    const local = view.getUint32(second + 42, true);
    data[second + 46] = data[local + 30] = "a".charCodeAt(0);
    await expect(loadSkinFolder([file("重复.zip", data)])).rejects.toThrow(/重复/);
    const controller = new AbortController();
    const clean = await zipped(archive);
    const loading = loadSkinFolder([clean], { signal: controller.signal });
    controller.abort();
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect((await loadSkinFolder([clean])).originals.size).toBe(2);
  });

  it("PNG 头尺寸、IDAT 解压长度、ZIP CRC 和伪造后缀在导入时检查", async () => {
    await expect(loadSkinFolder([file("a.jpg")])).rejects.toThrow(/后缀/);
    const fake = Uint8Array.from(encodePngStored({ width: 2, height: 1, data: new Uint8Array(8) }));
    const view = new DataView(fake.buffer);
    view.setUint32(16, 1);
    view.setUint32(29, crc32(fake.subarray(12, 29)));
    await expect(loadSkinFolder([file("a.png", fake)])).rejects.toThrow(/解压/);
    view.setUint32(16, 999999);
    await expect(loadSkinFolder([file("a.png", fake)])).rejects.toThrow(/超限/);
    const raw = await new JSZip().file("a.png", png).generateAsync({ type: "uint8array" });
    raw[40] = 1;
    await expect(loadSkinFolder([file("bad.zip", Uint8Array.from(raw))])).rejects.toThrow(/CRC/);
  });
});
