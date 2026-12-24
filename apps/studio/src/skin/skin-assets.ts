import {
  SKIN_TEMPLATE_FORMAT, listSkinFrames, maxDifference, skinNodeViews,
  type Rgba, type SkinTemplate, type SkinTemplateNode,
} from "@cocos-ui-studio/psd-import";
import type { StudioAsset, UiNode } from "../model";
import { voyageLayout } from "../workbench/templates";
import { voyageAssets, type Skin } from "../workbench/voyageArt";
import { decodeImage, type Replacement, type SkinProject } from "./skin-project";

export type SkinSample = "lobby" | "shop";
const samples = { lobby: "大厅主界面", shop: "商城" };

const names: Record<string, string> = {
  bg_sky: "天空背景", port: "星港", ship: "白帆飞艇", deck: "甲板", captain: "猫船长", chest: "宝箱",
  profile: "船长资料", avatar: "头像", avatar_frame: "头像框", currencies: "货币栏", navigation: "导航栏",
  coin: "金币", gem: "钻石", energy: "体力", calendar: "签到", bag: "背包", shop: "商城", mail: "邮件",
  compass: "指南针", trophy: "奖杯", shade: "背景遮罩", bg_panel: "商城面板", header_compass: "指南针",
  potion: "星露药剂", scope: "远航望镜", hat: "船长帽", open: "航海宝箱", btn_close: "关闭",
  btn_settings: "设置", exp_track: "经验槽", exp_fill: "经验进度",
};

// UIIR 坐标已是画布绝对坐标。沿用 Cocos 模板的组路径约定，按钮文字单独保留为参照层。
export function sampleTemplate(sample: SkinSample, nodes: UiNode[], assets: StudioAsset[], canvas: SkinTemplate["canvas"]): SkinTemplate {
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const template: SkinTemplate = {
    format: SKIN_TEMPLATE_FORMAT, version: 1, canvas,
    prefab: { name: "星港" + (sample === "lobby" ? "大厅" : "商城"), uuid: "sample-" + sample, url: "starport/" + sample },
    images: assets.map(asset => ({
      uuid: asset.id, file: "images/" + asset.id + ".png", url: "starport/" + sample + "/" + asset.fileName,
      ext: ".png", width: asset.width!, height: asset.height!,
    })),
    nodes: [],
  };
  function visit(node: UiNode, parent: string, depth: number) {
    const asset = node.assetId ? byId.get(node.assetId) : undefined;
    if (node.assetId && !asset) throw new Error("缺少星港贴图 " + node.assetId);
    const group = parent + node.name + "/";
    const hasChildren = node.children.length > 0 || !!(node.text && asset);
    let name = names[node.name] ?? node.text?.trim() ?? node.name;
    if (node.name.startsWith("item_") && !node.text) name = node.children.find(child => child.kind === "text")?.text ?? name;
    if (node.name.startsWith("card_")) name = "商品底板";
    if (node.name.startsWith("cost_")) name = "金币";
    if (node.name.startsWith("btn_buy_")) name = "购买按钮";
    const layer: SkinTemplateNode = {
      fileId: node.id, name, layerPath: (hasChildren ? group : parent) + node.name, depth,
      rect: node.frame, active: node.visible, opacity: node.opacity, hasChildren,
    };
    if (asset) {
      const width = asset.width!, height = asset.height!;
      layer.sprite = {
        imageUuid: asset.id, frameUuid: asset.id + "@frame",
        rect: { x: 0, y: 0, width, height }, originalSize: { width, height },
        offset: { x: 0, y: 0 }, rotated: false, trim: false, color: "#ffffffff",
        insets: asset.slice ?? { top: 0, right: 0, bottom: 0, left: 0 },
        type: asset.slice ? "sliced" : "simple",
      };
    }
    template.nodes.push(layer);
    if (node.text && node.textStyle) {
      const label = {
        text: node.text, fontSize: node.textStyle.fontSize, color: node.textStyle.color, align: node.textStyle.horizontalAlign ?? "center",
      };
      if (!asset) layer.label = label;
      else template.nodes.push({
        fileId: node.id + "_text", name: node.text.trim(), layerPath: group + "text", depth: depth + 1,
        active: true, opacity: 1, rect: node.frame, hasChildren: false, label,
      });
    }
    node.children.forEach(child => visit(child, group, depth + 1));
  }
  nodes.forEach(node => visit(node, "", 1));
  return template;
}

async function sampleArt(sample: SkinSample, skin: Skin, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { project, keys } = voyageLayout(samples[sample]);
  // 工坊处理静态界面，不生成动画或按钮未显示的状态图。
  const used = new Set<string>();
  function include(node: UiNode) {
    if (node.assetId) used.add(node.assetId);
    node.children.forEach(include);
  }
  include(project.root);
  const { assets } = await voyageAssets(keys.filter(key => used.has("voyage_" + key)), skin, false);
  const files = new Map<string, Uint8Array>();
  const originals = new Map<string, Rgba>();
  try {
    for (const asset of assets) {
      signal?.throwIfAborted();
      if (!asset.blob) throw new Error("缺少星港贴图 " + asset.fileName);
      const bytes = new Uint8Array(await asset.blob.arrayBuffer());
      files.set(asset.id, bytes);
      originals.set(asset.id, await decodeImage(asset.blob, bytes));
    }
    signal?.throwIfAborted();
    return { assets, originals, files, project };
  } finally {
    for (const asset of assets) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
  }
}

export async function createSkinSample(sample: SkinSample, signal?: AbortSignal): Promise<SkinProject> {
  const { assets, originals, files, project } = await sampleArt(sample, "sunny", signal);
  const { width, height } = project.canvas;
  const template = sampleTemplate(sample, project.root.children, assets, { width, height });
  return {
    source: "sample", sample, folderName: template.prefab.name, template, files, originals, hashes: new Map(),
    frames: listSkinFrames(template), views: skinNodeViews(template), warnings: [],
  };
}

/** 只从内置模板取得贴图。重开工程里的路径或资源名不能决定要请求的网址。 */
export async function glacierReplacements(project: SkinProject, signal?: AbortSignal): Promise<Map<string, Replacement>> {
  if (project.source !== "sample" || !project.sample) throw new Error("请选择星港示例。");
  const { originals } = await sampleArt(project.sample, "glacier", signal);
  const result = new Map<string, Replacement>();
  for (const frame of project.frames) {
    const image = originals.get(frame.imageUuid);
    const before = project.originals.get(frame.imageUuid);
    if (!frame.whole || !before || !image || frame.size.width !== image.width || frame.size.height !== image.height) {
      throw new Error("星港贴图和工程不匹配，请重新打开内置示例。");
    }
    if (maxDifference(before, image) > 0) {
      result.set(frame.frameUuid, { image, fileName: "冰川星港/" + frame.name + ".png" });
    }
  }
  return result;
}
