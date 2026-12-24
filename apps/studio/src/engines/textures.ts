import { resolveExportProject, type StudioAsset, type StudioProject } from "../model";
import { flushPendingPngs } from "../pending-png";
import { sha256Hex } from "./hash";
import { relocateBitmapFont } from "./bitmap-font";
import { readPngDimensions } from "./xml";

async function encodeTexture(asset: StudioAsset, blob: Blob) {
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error();
    ctx.drawImage(image, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      result => result ? resolve(result) : reject(new Error()), "image/png",
    ));
    const contentHash = sha256Hex(new Uint8Array(await png.arrayBuffer()));
    return { blob: png, width: canvas.width, height: canvas.height, contentHash };
  } catch {
    throw new Error(`无法将“${asset.fileName}”转为引擎需要的 PNG，请检查原图。`);
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

function pngName(name: string) {
  const stem = name.split(/[\\/]/).at(-1)!.replace(/\.[^.]*$/, "").replace(/^\.+/, "").replace(/\.{2,}/g, "-");
  return (stem || "texture") + (name.match(/\.png$/i)?.[0] ?? ".png");
}

/** 五个引擎插件都要求真实 PNG。只改交付副本，项目归档、ID 和源图保留原样。 */
export async function prepareEngineProject(rawProject: StudioProject): Promise<StudioProject> {
  await flushPendingPngs(rawProject);
  const project = resolveExportProject(rawProject);
  const reserved = new Set(project.assets.map(a => a.relativePath.toLowerCase()));
  const used = new Set(project.assets.flatMap(a => a.texturePath ? [a.texturePath.toLowerCase()] : []));
  const assets: StudioAsset[] = [];
  // UE 会把不同目录的字库放进同一 Fonts 文件夹。先按叶文件名消歧，再生成各引擎的引用。
  const fontNames = new Set<string>();
  const conflict = new Set<string>();
  for (const font of project.assets) {
    if (font.kind !== "bitmap-font") continue;
    for (const path of [font.relativePath, font.texturePath]) {
      if (!path) continue;
      const leaf = path.split("/").at(-1)!.toLowerCase();
      if (fontNames.has(leaf)) conflict.add(leaf);
      fontNames.add(leaf);
    }
  }
  // 逐张解码，避免一次性展开整套高分辨率纹理。回导的旧项目可能把 WebP 误标成 PNG。
  for (const asset of project.assets) {
    if (asset.kind === "bitmap-font") {
      const move = [asset.relativePath, asset.texturePath].some(path =>
        path && (!/^assets\/(?:fonts\/)?[^/]+$/.test(path) || conflict.has(path.split("/").at(-1)!.toLowerCase())),
      );
      assets.push(move ? await relocateBitmapFont(asset, sha256Hex("font:" + asset.id).slice(0, 16)) : asset);
      continue;
    }
    if (!asset.blob) {
      assets.push(asset);
      continue;
    }
    const header = new Uint8Array(await asset.blob.slice(0, 24).arrayBuffer());
    const png = readPngDimensions(header);
    const fileName = pngName(asset.fileName);
    const leaf = pngName(asset.relativePath);
    let relativePath = "assets/" + leaf;
    const original = asset.relativePath.toLowerCase();
    for (let i = 2; ; i++) {
      const key = relativePath.toLowerCase();
      if (!used.has(key) && (key === original || !reserved.has(key))) {
        used.add(key);
        break;
      }
      relativePath = "assets/" + leaf.slice(0, -4) + "_" + i + ".png";
    }
    if (png && asset.mimeType === "image/png" && fileName === asset.fileName && relativePath === asset.relativePath) {
      assets.push(asset);
      continue;
    }
    const texture = png ? {} : await encodeTexture(asset, asset.blob);
    assets.push({ ...asset, ...texture, mimeType: "image/png", fileName, relativePath });
  }
  return { ...project, assets };
}
