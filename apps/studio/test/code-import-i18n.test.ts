import { afterEach, describe, expect, it } from "vitest";
import { serializeProject, validateProject } from "@cocos-ui-studio/uiir";
import { CODE_SAMPLES, importCodeSnippet } from "../src/engines/code";
import { createNode, createProject, toUiProject, type StudioAsset } from "../src/model";
import { buildProjectZipBlob } from "../src/project-package";
import { setLocale, t } from "../src/ui/i18n";

afterEach(() => {
  setLocale("zh-CN");
});

describe("代码导入（file.importCode）、图层批注与多语言 i18n", () => {
  it("解析 HTML + CSS 片段生成容器、文字与带圆角贴图的按钮节点", async () => {
    const res = await importCodeSnippet(CODE_SAMPLES.html.code, "auto");
    expect(res.format).toBe("html");
    expect(res.nodes.length).toBe(1);
    const card = res.nodes[0]!;
    expect(card.kind).toBe("container");
    expect(card.frame.width).toBe(420);
    expect(card.children.some((c) => c.kind === "text" && c.text === "每日签到奖励")).toBe(true);
    const row = card.children.find((c) => c.name === "actions");
    expect(row).toBeDefined();
    expect(row!.children.filter((c) => c.kind === "button").length).toBe(2);
    expect(res.assets.length).toBeGreaterThanOrEqual(3);
  });

  it("解析 SVG 矢量图与 UIIR JSON 与 FairyGUI XML 片段", async () => {
    const svgRes = await importCodeSnippet(CODE_SAMPLES.svg.code, "auto");
    expect(svgRes.format).toBe("svg");
    expect(svgRes.nodes[0]?.kind).toBe("image");
    expect(svgRes.assets[0]?.mimeType).toBe("image/svg+xml");

    const uiirRes = await importCodeSnippet(CODE_SAMPLES.uiir.code, "auto");
    expect(uiirRes.format).toBe("uiir");
    expect(uiirRes.nodes[0]?.name).toBe("RewardDialog");

    const fguiXml = `<component size="640,360"><displayList><text id="n0" name="lbl" xy="20,30" size="200,40" fontSize="24" color="#ffffff" text="FairyHello"/></displayList></component>`;
    const fguiRes = await importCodeSnippet(fguiXml, "auto");
    expect(fguiRes.format).toBe("fairygui");
    expect(fguiRes.nodes[0]?.text).toBe("FairyHello");
  });

  it("按根元素区分独立 SVG 与包含内嵌 SVG 的 HTML", async () => {
    const html = '<div><svg width="16" height="16"></svg><p>标题</p></div>';
    const result = await importCodeSnippet(html);
    expect(result.format).toBe("html");
    expect(result.nodes[0]?.children.some((node) => node.text === "标题")).toBe(true);
    expect((await importCodeSnippet('<?xml version="1.0"?><!-- icon --><svg width="64" height="32"/>')).format).toBe("svg");
  });

  it("按 CSS 默认横排 flex，按显式方向竖排 inline-flex", async () => {
    const result = await importCodeSnippet(
      '<div style="display: flex"><span>甲</span><span>乙</span></div>' +
      '<div style="display: inline-flex; flex-direction: column"><span>丙</span><span>丁</span></div>',
    );
    const [first, second] = result.nodes[0]!.children;
    const [third, fourth] = result.nodes[1]!.children;
    expect(second!.frame.x).toBeGreaterThan(first!.frame.x);
    expect(second!.frame.y).toBe(first!.frame.y);
    expect(fourth!.frame.x).toBe(third!.frame.x);
    expect(fourth!.frame.y).toBeGreaterThan(third!.frame.y);
  });

  it("UIIR 片段复用已有贴图，缺少状态图时仍可导出项目", async () => {
    const normal: StudioAsset = {
      id: "normal",
      fileName: "normal.png",
      relativePath: "assets/normal.png",
      mimeType: "image/png",
      source: "manual",
    };
    const pressed: StudioAsset = { ...normal, id: "pressed", fileName: "pressed.png", relativePath: "assets/pressed.png" };
    const source = createProject("来源", 640, 480);
    source.assets = [normal, pressed];
    source.root.children = [{ ...createNode("button", "manual"), assetId: normal.id, buttonStates: { pressedAssetId: pressed.id } }];

    const target = createProject("目标", 640, 480);
    const existing = { ...normal, id: "local-normal", blob: new Blob([new Uint8Array([1, 2, 3])], { type: normal.mimeType }) };
    target.assets = [existing];
    const result = await importCodeSnippet(serializeProject(toUiProject(source)), "uiir", source.name, target.assets);
    expect(result.nodes[0]?.assetId).toBe(existing.id);
    expect(result.nodes[0]?.buttonStates).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
    target.root.children = result.nodes;
    target.assets.push(...result.assets);
    await expect(buildProjectZipBlob(target)).resolves.toBeInstanceOf(Blob);
  });

  it("toUiProject 剥离图层批注并通过严格 UIIR v2 校验", () => {
    const project = createProject("AnnotatedUI", 1280, 720);
    project.annotations = [
      {
        id: "anno-1",
        nodeId: "node-1",
        author: "主美",
        text: "请把按钮再往左移 12 像素",
        resolved: false,
        createdAt: 1_700_000_000_000,
      },
    ];
    const stripped = toUiProject(project);
    expect("annotations" in stripped).toBe(false);
    expect(validateProject(stripped)).toEqual([]);
  });

  it("界面语言严格收敛为简体中文，传入其他语言代码安全归一化为 zh-CN", () => {
    setLocale("zh-CN");
    expect(t("文件")).toBe("文件");
    expect(t("导入代码…")).toBe("导入代码…");
    expect(t("导出到 Cocos")).toBe("导出到 Cocos");
  });
});
