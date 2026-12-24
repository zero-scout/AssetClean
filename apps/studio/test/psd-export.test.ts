import { afterEach, describe, expect, it, vi } from "vitest";
import { convertPsdBytes, decodePng, encodePng, nineSlice, readPsdBytes } from "@cocos-ui-studio/psd-import";
import { assertValidProject } from "@cocos-ui-studio/uiir";
import { buildPsdBytes } from "../src/engines";
import { createNode, createProject, createRoot, toUiProject, type StudioAsset, type StudioProject } from "../src/model";
import { buildProjectZipBlob, parseProjectZip } from "../src/project-package";
import { analyzeProject } from "../src/shell/ProfilerDialog";
import { loadPresets, savePresets, STYLE_PRESETS_KEY } from "../src/tools/presets";

async function solidPngAsset(
  id: string,
  fileName: string,
  width: number,
  height: number,
  rgba: [number, number, number, number],
  slice?: StudioAsset["slice"],
): Promise<StudioAsset> {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = rgba[3];
  }
  const pngBytes = await encodePng({ width, height, data });
  return {
    id,
    fileName,
    relativePath: `assets/${id}-${fileName}`,
    mimeType: "image/png",
    width,
    height,
    source: "psd",
    ...(slice ? { slice } : {}),
    blob: new Blob([pngBytes as BlobPart], { type: "image/png" }),
  };
}

const origLocalStorage = globalThis.localStorage;
afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: origLocalStorage, configurable: true, writable: true });
});

describe("PSD 导出与扩展能力闭环", () => {
  it("PSD 保留可编辑文字，并将文字像素按父层显隐与透明度写入合成预览", async () => {
    const project = createProject("文字", 96, 48);
    const title = { ...createNode("text"), name: "title", text: "商店", frame: { x: 4, y: 4, width: 80, height: 16 } };
    project.root.children = [
      { ...createNode("container"), opacity: 0.5, children: [title] },
      { ...createNode("button"), visible: false, name: "btn_buy", text: "购买", frame: { x: 4, y: 24, width: 80, height: 16 } },
    ];
    const fillText = vi.fn();
    const data = new Uint8ClampedArray(80 * 16 * 4);
    data.set([255, 255, 255, 255]);
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillText, getImageData: () => ({ data }) }) }) });
    let bytes: Uint8Array;
    try {
      bytes = await buildPsdBytes(project);
    } finally {
      vi.unstubAllGlobals();
    }
    const parsed = readPsdBytes(bytes);
    expect(fillText.mock.calls.map(([text]) => text)).toEqual(["商店", "购买"]);
    const layers = parsed.children!.map((group) => group.children![0]!);
    expect(layers.map((layer) => layer.text?.text)).toEqual(["商店", "购买"]);
    expect(layers.map((layer) => layer.imageData!.data[3])).toEqual([255, 255]);
    expect(parsed.imageData!.data[(4 * parsed.width + 4) * 4 + 3]).toBe(128);
    expect(parsed.imageData!.data[(24 * parsed.width + 4) * 4 + 3]).toBe(0);
  });

  it("PSD 回导窄按钮、等高页脚时保留可拉伸的九宫格与原始显示像素", async () => {
    const project = createProject("商店", 320, 160);
    const slice = { top: 24, right: 24, bottom: 24, left: 24 };
    const asset = await solidPngAsset("panel", "panel.png", 96, 80, [0, 0, 0, 255], slice);
    const source = await decodePng(new Uint8Array(await asset.blob!.arrayBuffer()));
    for (let i = 0; i < source.data.length; i += 4) {
      source.data[i] = (i / 4) % source.width;
      source.data[i + 1] = Math.floor(i / 4 / source.width);
    }
    asset.blob = new Blob([await encodePng(source) as BlobPart], { type: "image/png" });
    project.assets = [asset];
    project.root.children = [
      { ...createNode("button"), name: "btn_buy", text: "购买", assetId: asset.id, frame: { x: 20, y: 10, width: 216, height: 40 } },
      { ...createNode("image"), name: "bg_footer", assetId: asset.id, frame: { x: 0, y: 90, width: 320, height: 48 } },
    ];
    const result = await convertPsdBytes(await buildPsdBytes(project));
    expect(result.warnings.filter((message) => message.includes("九宫格"))).toEqual([]);
    for (const input of project.root.children) {
      const node = result.project.root.children.find((n) => n.name === input.name)!;
      const image = result.project.assets.find((a) => a.id === node.assetId)!;
      const pixels = await decodePng(result.files.find((f) => f.relativePath === image.relativePath)!.bytes);
      const { width, height } = input.frame;
      expect(node.frame).toEqual(input.frame);
      expect(image.slice).toEqual({ top: height / 2 - 1, right: 24, bottom: height / 2 - 1, left: 24 });
      expect(pixels.data).toEqual(nineSlice(source, slice, width, height).data);
      const enlarged = nineSlice(pixels, image.slice!, width + 30, height + 30);
      expect(enlarged.data.slice(0, 24 * 4)).toEqual(pixels.data.slice(0, 24 * 4));
      expect(enlarged.data.slice(-24 * 4)).toEqual(pixels.data.slice(-24 * 4));
    }
  });

  it("PSD 重导保留透明留白、隐藏图层与按钮触控区", async () => {
    const project = createProject("留白", 160, 100);
    const asset = await solidPngAsset("icon", "item.png", 32, 32, [0, 0, 0, 0], { top: 8, right: 8, bottom: 8, left: 8 });
    const img = await decodePng(new Uint8Array(await asset.blob!.arrayBuffer()));
    for (let y = 9; y < 23; y++) for (let x = 9; x < 23; x++) img.data[(y * 32 + x) * 4 + 3] = 255;
    asset.blob = new Blob([await encodePng(img) as BlobPart], { type: "image/png" });
    project.assets = [asset];
    project.root.children = [
      { ...createNode("button"), name: "btn_icon", text: "购买", assetId: asset.id, frame: { x: 50, y: 10, width: 32, height: 32 } },
      { ...createNode("image"), name: "badge", visible: false, assetId: asset.id, frame: { x: 80, y: 60, width: 32, height: 32 } },
      {
        ...createNode("image"), name: "gift", visible: false, opacity: 0.6, assetId: asset.id,
        frame: { x: 0, y: 0, width: 32, height: 32 },
        children: [{ ...createNode("text"), name: "title", text: "礼物", frame: { x: 8, y: 8, width: 16, height: 16 } }],
      },
    ];
    const result = await convertPsdBytes(await buildPsdBytes(project));
    expect(result.project.root.children.map(({ name, visible, frame }) => ({ name, visible, frame })))
      .toEqual(project.root.children.map(({ name, visible, frame }) => ({ name, visible, frame })));
    expect(result.project.assets[0]?.slice).toEqual(asset.slice);
    const gift = result.project.root.children.find((n) => n.name === "gift")!;
    expect(gift.opacity).toBeCloseTo(0.6);
    expect(gift.children.map(({ kind, visible }) => [kind, visible])).toEqual([["image", true], ["text", true]]);
  });

  it("buildPsdBytes 导出分层 PSD 并能被 readPsdBytes / convertPsdBytes 无损解析", async () => {
    const project = createProject("导出测试面板", 800, 480);
    const bgAsset = await solidPngAsset("a_bg", "bg.png", 64, 64, [30, 50, 90, 255]);
    const panelAsset = await solidPngAsset("a_panel", "panel.png", 48, 48, [70, 90, 140, 255], {
      top: 12,
      right: 12,
      bottom: 12,
      left: 12,
    });
    const btnNormal = await solidPngAsset("a_btn_n", "btn_normal.png", 40, 24, [217, 119, 87, 255]);
    const btnPressed = await solidPngAsset("a_btn_p", "btn_pressed.png", 40, 24, [160, 75, 45, 255]);
    project.assets = [bgAsset, panelAsset, btnNormal, btnPressed];

    const bgNode = {
      ...createNode("image", "psd"),
      id: "n_bg",
      name: "bg",
      assetId: bgAsset.id,
      frame: { x: 0, y: 0, width: 800, height: 480 },
    };
    const titleNode = {
      ...createNode("text", "psd"),
      id: "n_title",
      name: "title",
      text: "每日签到",
      frame: { x: 240, y: 36, width: 320, height: 48 },
      textStyle: {
        fontSize: 32,
        color: "#ffd700",
        horizontalAlign: "center" as const,
        verticalAlign: "center" as const,
        outline: { color: "#3b1f00", width: 2 },
        shadow: { color: "#000000", offsetX: 2, offsetY: 3, blur: 4 },
      },
    };
    const btnNode = {
      ...createNode("button", "psd"),
      id: "n_btn",
      name: "confirm",
      assetId: btnNormal.id,
      text: "确定",
      frame: { x: 300, y: 360, width: 200, height: 64 },
      buttonStates: { pressedAssetId: btnPressed.id },
      textStyle: {
        fontSize: 24,
        color: "#ffffff",
        horizontalAlign: "center" as const,
        verticalAlign: "center" as const,
      },
    };
    const containerNode = {
      ...createNode("container", "psd"),
      id: "n_popup",
      name: "popup",
      frame: { x: 100, y: 20, width: 600, height: 440 },
      children: [
        {
          ...createNode("image", "psd"),
          id: "n_panel",
          name: "sp_panel",
          assetId: panelAsset.id,
          frame: { x: 100, y: 20, width: 600, height: 440 },
        },
        titleNode,
        btnNode,
      ],
    };
    project.root.children = [bgNode, containerNode];

    const bytes = await buildPsdBytes(project);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("8BPS");

    const parsed = readPsdBytes(bytes);
    expect(parsed.width).toBe(800);
    expect(parsed.height).toBe(480);
    const popupLayer = parsed.children?.find((c) => c.name === "popup");
    expect(popupLayer?.children?.some((c) => c.name === "sp_panel #12")).toBe(true);
    const btnLayer = popupLayer?.children?.find((c) => c.name === "btn_confirm");
    expect(btnLayer?.children?.some((c) => c.name === "normal")).toBe(true);
    expect(btnLayer?.children?.some((c) => c.name === "pressed")).toBe(true);
    expect(btnLayer?.children?.some((c) => c.name === "label" && c.text?.text === "确定")).toBe(true);

    const converted = await convertPsdBytes(bytes, { projectName: "reimported" });
    expect(converted.project.canvas.width).toBe(800);
    expect(converted.project.canvas.height).toBe(480);
    const rePopup = converted.project.root.children.find((c) => c.name === "popup");
    expect(rePopup).toBeTruthy();
    const rePanel = rePopup?.children.find((c) => c.name === "sp_panel");
    const rePanelAsset = converted.project.assets.find((a) => a.id === rePanel?.assetId);
    expect(rePanelAsset?.slice).toEqual({ top: 12, right: 12, bottom: 12, left: 12 });
    const reTitle = rePopup?.children.find((c) => c.name === "title");
    expect(reTitle?.text).toBe("每日签到");
    expect(reTitle?.textStyle?.outline?.width).toBe(2);
    expect(reTitle?.textStyle?.shadow).toBeTruthy();
    const reBtn = rePopup?.children.find((c) => c.kind === "button");
    expect(reBtn?.buttonStates?.pressedAssetId).toBeTruthy();
  });

  it("toUiProject 剥离 Studio 专属字段并严格通过 UIIR 校验，项目包归档则完整保留", async () => {
    const project = createProject("多场景组件测试", 1280, 720);
    const box = { ...createNode("container"), id: "n_box", name: "Card" };
    project.root.children = [box];
    project.lockedIds = ["n_box"];
    project.activeSceneId = "scene-main";
    project.scenes = [
      { id: "scene-main", name: "主场景", canvas: project.canvas, root: project.root, lockedIds: ["n_box"] },
      { id: "scene-2", name: "商店场景", canvas: { width: 1280, height: 720, backgroundColor: "#111827" }, root: createRoot(1280, 720) },
    ];
    project.components = [{ id: "comp-1", name: "CardComp", root: box, createdAt: 1700000000000 }];
    project.componentInstances = { n_box: "comp-1" };

    const uiir = toUiProject(project);
    expect(() => assertValidProject(uiir)).not.toThrow();
    expect("lockedIds" in uiir).toBe(false);
    expect("scenes" in uiir).toBe(false);
    expect("components" in uiir).toBe(false);

    const blob = await buildProjectZipBlob(project, { source: "blank", warnings: [] });
    const imported = await parseProjectZip(blob);
    expect(imported.kind).toBe("single");
    if (imported.kind !== "single") throw new Error("unexpected bundle");
    expect(imported.item.project.lockedIds).toEqual(["n_box"]);
    expect(imported.item.project.scenes).toHaveLength(2);
    expect(imported.item.project.activeSceneId).toBe("scene-main");
    expect(imported.item.project.components?.[0]?.name).toBe("CardComp");
    expect(imported.item.project.componentInstances).toEqual({ n_box: "comp-1" });
  });

  it("analyzeProject 准确统计指标与诊断项（大图、未用资源、深层级）", async () => {
    const project = createProject("性能分析测试", 1280, 720);
    const bigUsed = await solidPngAsset("a_big", "big.png", 1200, 600, [50, 50, 50, 255]);
    const unused = await solidPngAsset("a_unused", "unused.png", 64, 64, [200, 100, 50, 255]);
    project.assets = [bigUsed, unused];

    // 构造深度 10 的层级链并挂入大图
    let leaf = {
      ...createNode("image"),
      id: "deep_leaf",
      name: "DeepBg",
      assetId: bigUsed.id,
      frame: { x: 0, y: 0, width: 400, height: 200 },
    };
    for (let i = 9; i >= 1; i -= 1) {
      leaf = { ...createNode("container"), id: `lvl_${i}`, name: `Lvl${i}`, children: [leaf] };
    }
    project.root.children = [leaf];

    const report = analyzeProject(project);
    expect(report.nodeCount).toBe(10);
    expect(report.maxDepth).toBe(10);
    expect(report.unusedAssets.map((a) => a.id)).toEqual(["a_unused"]);
    expect(report.estimatedVramBytes).toBe(1200 * 600 * 4 + 64 * 64 * 4);
    expect(report.issues.some((i) => i.title.includes("超大贴图"))).toBe(true);
    expect(report.issues.some((i) => i.title.includes("未被画布引用"))).toBe(true);
    expect(report.issues.some((i) => i.title.includes("嵌套层级过深"))).toBe(true);
    expect(report.issues.some((i) => i.title.includes("未使用九宫格"))).toBe(true);
  });

  it("loadPresets / savePresets 支持读写风格预设", () => {
    const map = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => map.set(k, v),
      },
      configurable: true,
      writable: true,
    });
    savePresets(STYLE_PRESETS_KEY, [{ name: "霓虹活动", tag: "赛博朋克", desc: "蓝紫渐变加青色边框" }]);
    const loaded = loadPresets(STYLE_PRESETS_KEY);
    expect(loaded).toEqual([{ name: "霓虹活动", tag: "赛博朋克", desc: "蓝紫渐变加青色边框" }]);
  });
});
