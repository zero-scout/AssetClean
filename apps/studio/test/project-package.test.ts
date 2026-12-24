import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { createNode, createProject, toUiProject, type StudioAsset, type StudioAudio, type StudioProject } from "../src/model";
import { buildProjectsBundleBlob, buildProjectZipBlob, parseProjectZip, workDirArchiveNames } from "../src/project-package";

const require = createRequire(import.meta.url);
const uiirReaderPath = fileURLToPath(new URL("../../../extensions/cocos-ui-importer/source/uiir-reader.js", import.meta.url));
const { readProjectPackage } = require(uiirReaderPath) as {
  readProjectPackage: (dir: string) => { uiir: { name: string; assets: Array<{ id: string }> } };
};

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sampleProject(name = "测试工程"): StudioProject {
  const project = createProject(name, 1280, 720);
  const imgAsset: StudioAsset = {
    id: "asset_bg",
    fileName: "bg.png",
    relativePath: "assets/asset_bg-bg.png",
    mimeType: "image/png",
    width: 100,
    height: 80,
    source: "psd",
    slice: { top: 10, right: 10, bottom: 10, left: 10 },
    blob: new Blob([Uint8Array.from([137, 80, 78, 71, 1, 2, 3, 4])], { type: "image/png" }),
  };
  const fontAsset: StudioAsset = {
    id: "asset_font",
    fileName: "score.fnt",
    relativePath: "assets/asset_font-score.fnt",
    mimeType: "text/plain",
    source: "psd",
    kind: "bitmap-font",
    texturePath: "assets/asset_font-score.png",
    fontSize: 32,
    lineHeight: 36,
    blob: new Blob(["info face=\"Score\"\n"], { type: "text/plain" }),
    textureBlob: new Blob([Uint8Array.from([137, 80, 78, 71, 5, 6])], { type: "image/png" }),
  };
  const node = { ...createNode("image", "psd"), id: "node_bg", name: "sp_bg", assetId: imgAsset.id };
  const label = { ...createNode("text", "psd"), id: "node_lbl", name: "标题", text: "开始游戏" };
  const audio: StudioAudio = {
    id: "aud_1",
    name: "金币音效",
    fileName: "coin.mp3",
    mimeType: "audio/mpeg",
    kind: "sfx",
    durationSec: 2,
    createdAt: 1_700_000_000_000,
    blob: new Blob([Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0])], { type: "audio/mpeg" }),
  };
  return {
    ...project,
    assets: [imgAsset, fontAsset],
    audios: [audio],
    i18n: { langs: { English: { node_lbl: "Start Game" } } },
    root: { ...project.root, children: [node, label] },
  };
}

describe("project-package 导入导出与扩展兼容", () => {
  it("工作目录先保留原名，重名序号不能覆盖数字后缀，更新顺序不改变项目与文件的对应", () => {
    const items = ["Map", "Map", "Map-3", "map", "Map-2"].map((name, i) => ({ id: String(i), name, createdAt: i }));
    const filenames = workDirArchiveNames(items);
    expect(filenames).toEqual(["Map", "Map-4", "Map-3", "map-5", "Map-2"].map(name => name + ".assetclean.zip"));
    expect(workDirArchiveNames([...items].reverse())).toEqual([...filenames].reverse());
  });

  it("工作目录处理大小写、扩展名、非法字符、同形字和超长中英文项目名", () => {
    const names = ["World/A", "world:A.psd", "WORLD?A", "é", "e\u0301", "CON", "NUL.txt", "星".repeat(90), "星".repeat(95), "a".repeat(79) + "😀"];
    const items = names.map((name, i) => ({ id: String(i), name, createdAt: 1 }));
    const filenames = workDirArchiveNames(items);
    expect(new Set(filenames.map(name => name.normalize().toLowerCase())).size).toBe(items.length);
    expect(workDirArchiveNames([...items].reverse())).toEqual([...filenames].reverse());
    for (const filename of filenames) {
      expect(filename).toMatch(/\.assetclean\.zip$/);
      expect(filename).not.toMatch(/^(CON|NUL)\.|[\\/:*?"<>|]|[\uD800-\uDFFF]/iu);
      expect(new TextEncoder().encode(filename).length).toBeLessThanOrEqual(255);
    }
  });

  it("单项目 .zip 打包与解包：完整保留资源、位图字贴图、多语言与声音，且兼容 Cocos 扩展读取器", async () => {
    const project = sampleProject("大厅界面");
    const zipBlob = await buildProjectZipBlob(project, { source: "psd", warnings: ["示例提示"] });

    // 解包验证 Studio 往返还原
    const parsed = await parseProjectZip(zipBlob);
    expect(parsed.kind).toBe("single");
    if (parsed.kind !== "single") throw new Error("unreachable");
    expect(parsed.item.source).toBe("psd");
    expect(parsed.item.warnings).toEqual(["示例提示"]);
    expect(parsed.item.project.name).toBe("大厅界面");
    expect(parsed.item.project.i18n?.langs.English?.node_lbl).toBe("Start Game");
    expect(parsed.item.project.assets.length).toBe(2);
    expect(await parsed.item.project.assets[0]!.blob!.arrayBuffer()).toEqual(await project.assets[0]!.blob!.arrayBuffer());
    expect(await parsed.item.project.assets[1]!.textureBlob!.arrayBuffer()).toEqual(await project.assets[1]!.textureBlob!.arrayBuffer());
    expect(parsed.item.project.audios?.length).toBe(1);
    expect(parsed.item.project.audios?.[0]?.name).toBe("金币音效");
    expect(await parsed.item.project.audios?.[0]?.blob?.arrayBuffer()).toEqual(await project.audios![0]!.blob!.arrayBuffer());

    // 将同一份 zip 解压到临时目录，交给扩展的 uiir-reader 校验
    const dir = mkdtempSync(join(tmpdir(), "ac-pkg-test-"));
    tempDirs.push(dir);
    const loadedZip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
    for (const [rel, entry] of Object.entries(loadedZip.files)) {
      if (entry.dir) continue;
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, await entry.async("uint8array"));
    }
    const pkg = readProjectPackage(dir);
    expect(pkg.uiir.name).toBe("大厅界面");
    expect(pkg.uiir.assets.length).toBe(2);
  });

  it("全部项目备份包：多项目往返解包", async () => {
    const a = sampleProject("项目甲");
    const b = sampleProject("项目乙");
    const bundle = await buildProjectsBundleBlob([
      { name: a.name, source: "psd", warnings: [], project: a },
      { name: b.name, source: "blank", warnings: ["w1"], project: b },
    ]);
    const parsed = await parseProjectZip(bundle);
    expect(parsed.kind).toBe("bundle");
    if (parsed.kind !== "bundle") throw new Error("unreachable");
    expect(parsed.items.map((item) => item.name)).toEqual(["项目甲", "项目乙"]);
    expect(parsed.items[1]!.source).toBe("blank");
    expect(parsed.items[1]!.warnings).toEqual(["w1"]);
  });

  it("拒绝路径穿越的非法压缩包与越界清单路径", async () => {
    // 1) manifest.json 指向外部 uiirPath
    const badManifestZip = new JSZip();
    badManifestZip.file("manifest.json", JSON.stringify({ format: "cocos-ui-studio/project-package", version: 1, uiirPath: "../secret.json", assetsDir: "assets" }));
    await expect(parseProjectZip(await badManifestZip.generateAsync({ type: "uint8array" }))).rejects.toThrow(/路径不合法/);

    // 2) bundle 清单里的目录尝试 ../ 穿越
    const badBundleZip = new JSZip();
    badBundleZip.file("manifest.json", JSON.stringify({ format: "cocos-ui-studio/projects-bundle", version: 1, entries: [{ dir: "../outside", name: "x" }] }));
    await expect(parseProjectZip(await badBundleZip.generateAsync({ type: "uint8array" }))).rejects.toThrow(/目录不合法/);

    // 3) 恶意压缩包包含驱动器盘符或越界 audio archivePath 时拒绝解包
    const rawZip = new JSZip();
    rawZip.file("C:/evil.txt", "bad");
    rawZip.file("manifest.json", "{}");
    await expect(parseProjectZip(await rawZip.generateAsync({ type: "uint8array" }))).rejects.toThrow(/不安全/);

    const badAudioZip = new JSZip();
    badAudioZip.file("manifest.json", JSON.stringify({ format: "cocos-ui-studio/project-package", version: 1, uiirPath: "uiir.json", assetsDir: "assets" }));
    badAudioZip.file("uiir.json", JSON.stringify(toUiProject(createProject("音频越界", 100, 100))));
    badAudioZip.file(
      "studio.json",
      JSON.stringify({
        format: "cocos-ui-studio/studio-meta",
        version: 1,
        audios: [{ id: "a1", name: "x", fileName: "x.mp3", mimeType: "audio/mpeg", createdAt: 1, archivePath: "../evil.mp3" }],
      }),
    );
    await expect(parseProjectZip(await badAudioZip.generateAsync({ type: "uint8array" }))).rejects.toThrow(/声音路径不合法/);
  });
});
