import { flattenNodes, resolveExportProject, type StudioAsset, type StudioProject } from "../model";
import { relocateBitmapFont } from "./bitmap-font";
import { safeEngineName, sha256Hex } from "./hash";

async function scopedAsset(asset: StudioAsset, scope: string): Promise<StudioAsset> {
  // Unity 以相对路径推导贴图 GUID，Godot 则直接按路径加载。不能依赖资源在列表中的序号。
  const key = sha256Hex(scope + ":" + asset.id).slice(0, 16);
  if (asset.kind === "bitmap-font") return relocateBitmapFont(asset, key);
  // UE 与 FairyGUI 按文件名建资源，回导时从路径取文件名。两者必须一致。
  const stem = asset.fileName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_]+/g, "_").slice(0, 22);
  const fileName = `${stem}_${key}.png`;
  return { ...asset, fileName, relativePath: "assets/" + fileName };
}

/** 只在明确选定导出画板时隔离交付内容。自动导出沿用原工程资源和标识。 */
export async function deliveryProject(project: StudioProject, frameId: string, selection?: string): Promise<StudioProject> {
  if (!frameId) return resolveExportProject(project, project.canvasMode === "freeform" ? selection : undefined);
  const frame = project.root.children.find(child => child.id === frameId && project.frameMeta?.[child.id]);
  if (!frame || frame.kind !== "container") throw new Error("选定的画板已不可用，请在导出面板重新选择。");
  const { canvas, root } = resolveExportProject(project, frameId);
  const ids = new Set<string>();
  for (const node of flattenNodes(root)) {
    for (const id of [node.assetId, node.textStyle?.fontAssetId, ...Object.values(node.buttonStates ?? {})]) {
      if (id) ids.add(id);
    }
  }
  const scope = sha256Hex(JSON.stringify([project.root.id, frameId])).slice(0, 12);
  const stem = (text: string) => [...safeEngineName(text).replaceAll(".", "_")].slice(0, 13).join("");
  // 只交付 UIIR 需要的字段，工作区私有数据和其他场景不进入 studio.json。
  return {
    format: project.format, version: project.version,
    name: `${stem(project.name)}-${stem(frame.name)}-${scope}`,
    canvas, root: { ...root, id: frameId },
    assets: await Promise.all(project.assets.filter(asset => ids.has(asset.id)).map(asset => scopedAsset(asset, scope))),
  };
}
