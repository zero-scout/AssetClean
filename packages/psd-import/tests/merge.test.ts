import { describe, expect, it } from "vitest";
import type { Layer, Psd } from "ag-psd";
import type { UiNode } from "@cocos-ui-studio/uiir";
import { convertPsd, outlineLayers, parseLayerName } from "../src/index.js";

function solid(width: number, height: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, data };
}

function layer(name: string, left: number, top: number, width: number, height: number, rgba: [number, number, number, number] = [200, 200, 200, 255], extra: Partial<Layer> = {}): Layer {
  return { name, left, top, right: left + width, bottom: top + height, imageData: solid(width, height, rgba), ...extra };
}

function group(name: string, children: Layer[], extra: Partial<Layer> = {}): Layer {
  return { name, children, ...extra };
}

function flatten(node: UiNode): UiNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

async function convert(children: Layer[], layerNames?: Record<string, string>) {
  const psd = { width: 200, height: 200, children } as Psd;
  const result = await convertPsd(psd, { name: "merge", ...(layerNames ? { layerNames } : {}) });
  return { result, nodes: flatten(result.project.root), top: result.project.root.children };
}

describe("@merge 整组合并", () => {
  it("解析 @merge 和 @merge=名字（名字保留中文）", () => {
    expect(parseLayerName("背景 @merge").merge).toBe(true);
    expect(parseLayerName("河水 @merge=地图底图").mergeInto).toBe("地图底图");
    expect(parseLayerName("河水 @MERGE=Map").mergeInto).toBe("Map");
  });

  it("整组合成一张图：子图层不再生成节点，正片叠底按真实效果合成", async () => {
    const { top, result, nodes } = await convert([
      group("装饰 @merge", [
        layer("底", 0, 0, 20, 20, [200, 100, 50, 255]),
        layer("阴影", 0, 0, 10, 10, [128, 128, 128, 255], { blendMode: "multiply" }),
      ]),
    ]);
    expect(top.map((node) => node.name)).toEqual(["装饰"]);
    expect(top[0]?.kind).toBe("image");
    expect(top[0]?.frame).toEqual({ x: 0, y: 0, width: 20, height: 20 });
    expect(nodes.some((node) => node.name === "阴影")).toBe(false);
    expect(result.stats).toMatchObject({ mergedGroups: 1, mergedLayers: 2 });
    expect(result.warnings.join("")).not.toContain("混合模式");
  });

  it("btn_ 组加 @merge：整个按钮一张图，带 Button", async () => {
    const { top } = await convert([group("btn_start @merge", [layer("bg", 10, 10, 40, 20), layer("icon", 15, 12, 8, 8, [255, 0, 0, 255])])]);
    expect(top[0]).toMatchObject({ name: "btn_start", kind: "button" });
    expect(top[0]?.children).toEqual([]);
  });

  it("@merge=名字：相邻的几个组合成一张图", async () => {
    const { top, result } = await convert([
      group("背景 @merge=地图", [layer("a", 0, 0, 200, 200, [10, 20, 30, 255])]),
      group("河水 @merge=地图", [layer("b", 50, 0, 40, 200, [0, 100, 255, 255])]),
      group("按钮", [layer("c", 10, 10, 10, 10)]),
    ]);
    expect(top.map((node) => node.name)).toEqual(["地图", "按钮"]);
    expect(top[0]?.frame).toEqual({ x: 0, y: 0, width: 200, height: 200 });
    expect(result.project.assets.filter((asset) => asset.fileName.startsWith("地图"))).toHaveLength(1);
  });

  it("@merge=名字 不相邻时分成多张图并提示", async () => {
    const { top, result } = await convert([
      layer("a @merge=地图", 0, 0, 10, 10),
      layer("中间", 20, 20, 10, 10),
      layer("b @merge=地图", 40, 40, 10, 10),
    ]);
    expect(top.map((node) => node.name)).toEqual(["地图", "中间", "地图_2"]);
    expect(result.warnings.join("")).toContain("不相邻");
  });
});

describe("导入规则（不改 PSD）", () => {
  it("按图层面板路径追加修饰、改名；重名按从上往下数；支持 * 通配；没匹配上的规则提示", async () => {
    // ag-psd 的 children 从下往上排，所以面板里最上面的“好友”是数组最后一个
    const { top, result } = await convert(
      [
        group("游戏", [group("方块", [layer("x", 0, 0, 10, 10)]), group("方块", [layer("y", 20, 0, 10, 10)])]),
        group("好友", [layer("邀请底", 0, 50, 30, 10)]),
        group("好友", [layer("投掷底", 0, 80, 30, 10)]),
      ],
      { "游戏/方块*": "@merge", "好友": "btn_roll", "好友#2": "btn_invite", "不存在": "@merge" },
    );
    const names = top.map((node) => node.name);
    expect(names).toContain("btn_roll");
    expect(names).toContain("btn_invite");
    expect(top.find((node) => node.name === "btn_roll")?.children[0]?.name).toBe("投掷底");
    expect(top.find((node) => node.name === "btn_invite")?.children[0]?.name).toBe("邀请底");
    const game = top.find((node) => node.name === "游戏");
    expect(game?.children.every((child) => child.kind === "image" && child.children.length === 0)).toBe(true);
    expect(result.stats.mergedGroups).toBe(2);
    expect(result.warnings.join("")).toContain("没找到：不存在");
  });

  it("列出的图层路径和规则的匹配方式一致：从上往下、重名 #2、只有一个画板时去掉画板", async () => {
    const children = [
      group("游戏", [group("方块", [layer("x", 0, 0, 10, 10)]), group("方块", [layer("y", 20, 0, 10, 10)])]),
      group("好友", [layer("邀请底", 0, 50, 30, 10)]),
      group("好友", [layer("投掷底", 0, 80, 30, 10)], { hidden: true }),
    ];
    const psd = { width: 200, height: 200, children: [group("画板 1", children, { artboard: { rect: { top: 0, left: 0, bottom: 200, right: 200 } } })] } as Psd;
    const { items, total } = outlineLayers(psd);
    expect(items.map((item) => item.path)).toEqual(["好友", "好友/投掷底", "好友#2", "好友#2/邀请底", "游戏", "游戏/方块", "游戏/方块/y", "游戏/方块#2", "游戏/方块#2/x"]);
    expect(total).toBe(9);
    expect(items[0]).toMatchObject({ kind: "group", hidden: true });
    expect(items[3]).toEqual({ path: "好友#2/邀请底", kind: "image", hidden: false, rect: { x: 0, y: 50, width: 30, height: 10 } });
    expect(outlineLayers(psd, 2)).toMatchObject({ total: 9, items: [{ path: "好友" }, { path: "好友/投掷底" }] });

    // 用列出的路径写规则，能命中同一个图层
    const { top } = await convert(children, { "好友#2": "btn_invite" });
    expect(top.find((node) => node.name === "btn_invite")?.children[0]?.name).toBe("邀请底");
  });
});
