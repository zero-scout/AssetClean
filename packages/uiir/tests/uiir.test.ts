import { describe, expect, it } from "vitest";
import {
  UIIR_FORMAT,
  UIIR_VERSION,
  MAX_NODE_DEPTH,
  createNode,
  createProject,
  deserializeProject,
  findNode,
  insertChild,
  removeNode,
  serializeProject,
  setNodeKind,
  updateNodeFrame,
  validateProject
} from "../src/index.js";

const asset = {
  id: "background",
  fileName: "background.png",
  relativePath: "assets/background.png",
  mimeType: "image/png",
  width: 1280,
  height: 720,
  source: "png" as const
};

function makeProject() {
  return createProject({
    name: "demo-ui",
    canvas: { width: 1280, height: 720, backgroundColor: "#1B1B1B" },
    assets: [asset]
  });
}

describe("UIIR v1", () => {
  it("creates, inserts, finds and immutably updates nodes", () => {
    const project = makeProject();
    const background = createNode({
      id: "background-node",
      name: "Background",
      kind: "image",
      frame: { x: 0, y: 0, width: 1280, height: 720 },
      source: "png",
      assetId: "background"
    });
    const inserted = insertChild(project, "root", background);
    const moved = updateNodeFrame(inserted, "background-node", { x: 4, y: 8, width: 1200, height: 680 });

    expect(findNode(project, "background-node")).toBeUndefined();
    expect(findNode(inserted, "background-node")?.frame.x).toBe(0);
    expect(findNode(moved, "background-node")?.frame).toEqual({ x: 4, y: 8, width: 1200, height: 680 });
    expect(validateProject(moved)).toEqual([]);
  });

  it("changes semantic kind without leaving incompatible fields", () => {
    const project = insertChild(makeProject(), "root", createNode({
      id: "label",
      name: "Title",
      kind: "text",
      frame: { x: 20, y: 30, width: 300, height: 60 },
      text: "Hello",
      textStyle: { fontSize: 32, color: "#FFFFFF", horizontalAlign: "center" }
    }));
    const changed = setNodeKind(project, "label", "image");
    const node = findNode(changed, "label");

    expect(node?.kind).toBe("image");
    expect(node?.text).toBeUndefined();
    expect(node?.textStyle).toBeUndefined();
    expect(validateProject(changed)).toEqual([]);
  });

  it("removes a subtree but never the root", () => {
    const button = createNode({
      id: "button",
      name: "Start",
      kind: "button",
      frame: { x: 100, y: 100, width: 160, height: 48 },
      text: "Start"
    });
    const nested = createNode({
      id: "nested",
      name: "Nested",
      kind: "container",
      frame: { x: 0, y: 0, width: 1, height: 1 },
      children: [button]
    });
    const project = insertChild(makeProject(), "root", nested);

    expect(findNode(removeNode(project, "nested"), "button")).toBeUndefined();
    expect(() => removeNode(project, "root")).toThrow("不能删除根节点");
  });

  it("round trips JSON and requires the exact v1 format/version", () => {
    const project = makeProject();
    const parsed = deserializeProject(serializeProject(project));

    expect(parsed).toEqual(project);
    expect(parsed.format).toBe(UIIR_FORMAT);
    expect(parsed.version).toBe(UIIR_VERSION);
    expect(deserializeProject(JSON.stringify({ ...project, version: 1 })).version).toBe(1);
    expect(() => deserializeProject(JSON.stringify({ ...project, version: 3 }))).toThrow("当前仅支持版本 1、2");
    expect(() => deserializeProject(JSON.stringify({ ...project, format: "other" }))).toThrow("cocos-ui-studio/uiir");
  });

  it("reports malformed trees, dangling assets and invalid root coordinates", () => {
    const invalid = {
      ...makeProject(),
      root: {
        ...makeProject().root,
        frame: { x: 1, y: 0, width: 1280, height: 720 },
        children: [{
          id: "dangling",
          name: "Dangling",
          kind: "image",
          frame: { x: 0, y: 0, width: 10, height: 10 },
          visible: true,
          opacity: 1,
          source: "manual",
          assetId: "missing",
          children: []
        }]
      }
    };

    const issues = validateProject(invalid);
    expect(issues.some((issue) => issue.path === "$.root.frame")).toBe(true);
    expect(issues.some((issue) => issue.message.includes("不存在的资源"))).toBe(true);
  });

  it("accepts v2 nine-slice, bitmap fonts, outlines and button states", () => {
    const hash = "a".repeat(64);
    const project = createProject({
      name: "v2-ui",
      canvas: { width: 400, height: 300, backgroundColor: "#000000" },
      assets: [
        { id: "panel", fileName: "panel.png", relativePath: "assets/panel.png", mimeType: "image/png", width: 100, height: 80, source: "psd", contentHash: hash, slice: { top: 10, right: 12, bottom: 10, left: 12 } },
        { id: "pressed", fileName: "pressed.png", relativePath: "assets/pressed.png", mimeType: "image/png", width: 100, height: 80, source: "psd" },
        { id: "score", fileName: "score.fnt", relativePath: "assets/score.fnt", mimeType: "text/plain", source: "psd", kind: "bitmap-font", texturePath: "assets/score.png", textureHash: hash, fontSize: 32, lineHeight: 36 }
      ]
    });
    const button = createNode({
      id: "btn",
      name: "btn_ok",
      kind: "button",
      frame: { x: 10, y: 10, width: 100, height: 80 },
      source: "psd",
      assetId: "panel",
      buttonStates: { pressedAssetId: "pressed" }
    });
    const label = createNode({
      id: "score-label",
      name: "Score",
      kind: "text",
      frame: { x: 10, y: 100, width: 100, height: 36 },
      source: "psd",
      text: "123",
      textStyle: { fontSize: 32, color: "#ffffff", bold: true, outline: { color: "#000000", width: 2 }, shadow: { color: "#00000080", offsetX: 2, offsetY: 3, blur: 1 }, fontAssetId: "score" }
    });
    const next = insertChild(insertChild(project, project.root.id, button), project.root.id, label);
    expect(validateProject(next)).toEqual([]);
    expect(deserializeProject(serializeProject(next))).toEqual(next);
    expect(next.version).toBe(2);
  });

  it("rejects v2 fields in the wrong place", () => {
    const base = makeProject();
    const issues = validateProject({
      ...base,
      assets: [
        { ...asset, slice: { top: 400, right: 0, bottom: 400, left: 0 } },
        { id: "font", fileName: "f.fnt", relativePath: "assets/f.fnt", mimeType: "text/plain", source: "psd", kind: "bitmap-font" }
      ],
      root: {
        ...base.root,
        children: [
          { id: "img", name: "Img", kind: "image", frame: { x: 0, y: 0, width: 10, height: 10 }, visible: true, opacity: 1, source: "psd", assetId: "font", buttonStates: {}, children: [] },
          { id: "txt", name: "Txt", kind: "text", frame: { x: 0, y: 0, width: 10, height: 10 }, visible: true, opacity: 1, source: "psd", text: "a", textStyle: { fontSize: 10, color: "#fff", fontAssetId: "background" }, children: [] }
        ]
      }
    });
    const messages = issues.map((issue) => `${issue.path} ${issue.message}`).join(" | ");
    expect(messages).toContain("上下边距之和必须小于图片高度");
    expect(messages).toContain("bitmap-font 必须提供 assets/ 下的图集路径");
    expect(messages).toContain("必须引用 image 资源：font");
    expect(messages).toContain("只允许 button 节点设置状态图");
    expect(messages).toContain("必须引用 bitmap-font 资源：background");
  });

  it("AUDIT-P2-03：深度超过 MAX_NODE_DEPTH 时返回校验错误而不发生递归爆栈", () => {
    const buildNested = (depth: number) => {
      let leaf: Record<string, unknown> = {
        id: `n_${depth}`,
        name: `N${depth}`,
        kind: "container",
        frame: { x: 0, y: 0, width: 10, height: 10 },
        visible: true,
        opacity: 1,
        source: "manual",
        children: []
      };
      for (let i = depth - 1; i >= 1; i -= 1) {
        leaf = {
          id: `n_${i}`,
          name: `N${i}`,
          kind: "container",
          frame: { x: 0, y: 0, width: 10, height: 10 },
          visible: true,
          opacity: 1,
          source: "manual",
          children: [leaf]
        };
      }
      return {
        ...makeProject(),
        root: {
          ...makeProject().root,
          children: [leaf]
        }
      };
    };

    // 边界：恰好 MAX_NODE_DEPTH 层（root 为 depth=0，子链 MAX_NODE_DEPTH 层）通过校验
    expect(validateProject(buildNested(MAX_NODE_DEPTH))).toEqual([]);

    // 越界：MAX_NODE_DEPTH + 1 返回明确深度错误
    const tooDeep = validateProject(buildNested(MAX_NODE_DEPTH + 1));
    expect(tooDeep.length).toBeGreaterThan(0);
    expect(tooDeep.some((issue) => issue.message.includes(`不能超过 ${MAX_NODE_DEPTH} 层`))).toBe(true);

    // 恶意深层嵌套（4000 层）不会抛出 RangeError 爆栈
    const extreme = validateProject(buildNested(4000));
    expect(extreme.length).toBeGreaterThan(0);
    expect(extreme[0]?.message).toContain(`${MAX_NODE_DEPTH}`);
  });
});
