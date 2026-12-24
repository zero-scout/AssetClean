import { assertValidProject, deserializeProject, serializeProject, type UiAsset, type UiSlice } from "@cocos-ui-studio/uiir";
import type JSZip from "jszip";
import { toUiProject, type StudioAsset, type StudioProject } from "../model";
import { prepareEngineProject } from "./textures";
import { restoreBitmapFonts } from "./bitmap-font";
import { downloadBlob } from "../tools/download";
import { zipEntryCompressionOptions, type ImportedProject } from "../project-package";
import { parseCocosPrefabToUiir, serializeCocos2Prefab, type CocosMetaInfo } from "./cocos2x";
import { importFairyGuiArchive } from "./fairygui";
import { godotProjectRoot, parseGodotSceneToUiir, serializeGodotScene, type GodotAssetInfo } from "./godot4";
import { deterministicGuid32, deterministicUuid36, safeEngineName } from "./hash";
import { readPngDimensions } from "./xml";
import { allocateUniqueAssetPath } from "./normalize";
import { parseUnityPrefabToUiir, serializeUnityPrefab, type UnityMetaInfo } from "./unity";
import {
  UNREAL_UMG_FORMAT,
  parseUnrealT3dToUiir,
  parseUnrealUmgSpecToUiir,
  serializeUnrealUmg,
  type UnrealAssetLookup,
} from "./unreal";

export type EngineArchiveKind = "unity" | "godot" | "cocos2" | "cocos3" | "unreal" | "fairygui";

const MAX_ZIP_ENTRIES = 5000;
const MAX_TEXT_BYTES = 16 * 1024 * 1024;

function normalizeZipPath(raw: string): string | null {
  const cleaned = raw.replaceAll("\\", "/").replace(/\/+/g, "/");
  if (!cleaned || cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) return null;
  const parts = cleaned.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return cleaned;
}

async function readTextEntry(obj: JSZip.JSZipObject, label: string): Promise<string> {
  const bytes = await obj.async("uint8array");
  if (bytes.byteLength > MAX_TEXT_BYTES) throw new Error(`${label} 文件过大，拒绝导入`);
  return new TextDecoder("utf-8").decode(bytes);
}

/** 只在同源 ZIP 中辅助匹配标识。原生文件始终由对应的解析器载入。 */
async function packageSource(files: Map<string, JSZip.JSZipObject>, engine: "unity" | "cocos2x" | "godot4", path: string) {
  const manifest = files.get(".assetclean/manifest.json");
  const uiir = files.get(".assetclean/uiir.json");
  if (!manifest || !uiir) return;
  try {
    const data = JSON.parse(await readTextEntry(manifest, manifest.name));
    if (data?.format !== "assetclean/engine-package" || data.version !== 1 || data.engine !== engine) return;
    if ((engine === "godot4" ? data.scenePath : data.prefabPath) !== path) return;
    const project = deserializeProject(await readTextEntry(uiir, uiir.name));
    const name = safeEngineName(project.name);
    if (name !== path.split("/").pop()?.replace(/\.(prefab|tscn)$/, "")) return;
    if (engine !== "godot4") {
      const meta = files.get(path + ".meta");
      if (!meta) return;
      const text = await readTextEntry(meta, meta.name);
      if (engine === "unity") {
        if (/^guid:\s*([a-f0-9]{32})/m.exec(text)?.[1] !== deterministicGuid32("assetclean-unity-prefab", project.root.id)) return;
      } else if (JSON.parse(text).uuid !== deterministicUuid36("assetclean-c2-prefab", name + ":" + project.root.id)) return;
    }
    return project;
  } catch {
    // 旧包、第三方包或损坏的附加数据都按原生包导入。
    return;
  }
}

function assertBinaryBlobs(project: StudioProject): void {
  const missing = project.assets
    .flatMap((asset) => [
      !asset.blob ? asset.relativePath : null,
      asset.texturePath && !asset.textureBlob ? asset.texturePath : null,
    ])
    .filter((item): item is string => Boolean(item));
  if (missing.length > 0) {
    throw new Error(`项目缺少资源文件：${missing.join("、")}`);
  }
}

function unitySpriteRelPath(relPath: string): string {
  return relPath.startsWith("assets/") ? `Sprites/${relPath.slice("assets/".length)}` : `Sprites/${relPath}`;
}

export async function buildUnityZipBlob(rawProject: StudioProject): Promise<Blob> {
  const project = await prepareEngineProject(rawProject);
  const uiir = toUiProject(project);
  assertValidProject(uiir);
  assertBinaryBlobs(project);

  const safeName = safeEngineName(uiir.name, "AssetCleanUI");
  const rootPrefix = `Assets/AssetCleanUI/${safeName}`;
  const encoded = serializeUnityPrefab(uiir);
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();

  const addZipFile = (path: string, data: string | ArrayBuffer) => {
    zip.file(path, data, zipEntryCompressionOptions(path));
  };

  addZipFile(`${rootPrefix}/${safeName}.prefab`, encoded.prefabYaml);
  addZipFile(`${rootPrefix}/${safeName}.prefab.meta`, encoded.prefabMeta);

  const blobByRel = new Map<string, Blob>();
  for (const asset of project.assets) {
    if (asset.kind === "bitmap-font" && asset.blob) {
      addZipFile(`${rootPrefix}/${unitySpriteRelPath(asset.relativePath)}`, await asset.blob.arrayBuffer());
    }
    if (asset.blob) blobByRel.set(asset.relativePath, asset.blob);
    if (asset.texturePath && asset.textureBlob) blobByRel.set(asset.texturePath, asset.textureBlob);
  }
  for (const meta of encoded.spriteMetas) {
    const spriteRel = `${rootPrefix}/${unitySpriteRelPath(meta.relativePath)}`;
    const blob = blobByRel.get(meta.relativePath);
    if (blob) addZipFile(spriteRel, await blob.arrayBuffer());
    addZipFile(`${spriteRel}.meta`, meta.metaYaml);
  }

  addZipFile(
    ".assetclean/manifest.json",
    `${JSON.stringify({ format: "assetclean/engine-package", engine: "unity", version: 1, prefabPath: `${rootPrefix}/${safeName}.prefab` }, null, 2)}\n`,
  );
  addZipFile(".assetclean/uiir.json", serializeProject(uiir));

  return zip.generateAsync({ type: "blob" });
}

export async function downloadUnityPackage(project: StudioProject): Promise<void> {
  const blob = await buildUnityZipBlob(project);
  downloadBlob(blob, `${safeEngineName(project.name, "AssetCleanUI")}-unity-ugui.zip`);
}

export async function buildGodotZipBlob(rawProject: StudioProject): Promise<Blob> {
  const project = await prepareEngineProject(rawProject);
  const uiir = toUiProject(project);
  assertValidProject(uiir);
  assertBinaryBlobs(project);

  const encoded = serializeGodotScene(uiir, { resPrefix: "res://" });
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();

  const addZipFile = (path: string, data: string | ArrayBuffer) => {
    zip.file(path, data, zipEntryCompressionOptions(path));
  };

  addZipFile(encoded.sceneRelPath, encoded.tscn);
  for (const asset of project.assets) {
    if (asset.blob) addZipFile(asset.relativePath, await asset.blob.arrayBuffer());
    if (asset.texturePath && asset.textureBlob) addZipFile(asset.texturePath, await asset.textureBlob.arrayBuffer());
  }

  addZipFile(".assetclean/.gdignore", "");
  addZipFile(
    ".assetclean/manifest.json",
    `${JSON.stringify({ format: "assetclean/engine-package", engine: "godot4", version: 1, scenePath: encoded.sceneRelPath }, null, 2)}\n`,
  );
  addZipFile(".assetclean/uiir.json", serializeProject(uiir));

  return zip.generateAsync({ type: "blob" });
}

export async function downloadGodotPackage(project: StudioProject): Promise<void> {
  const blob = await buildGodotZipBlob(project);
  downloadBlob(blob, `${safeEngineName(project.name, "AssetCleanUI")}-godot4.zip`);
}

export async function buildCocos2ZipBlob(rawProject: StudioProject): Promise<Blob> {
  const project = await prepareEngineProject(rawProject);
  const uiir = toUiProject(project);
  assertValidProject(uiir);
  assertBinaryBlobs(project);

  const safeName = safeEngineName(uiir.name, "AssetCleanUI");
  const rootPrefix = `assets/cocos-ui-studio/${safeName}`;
  const encoded = serializeCocos2Prefab(uiir);
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();

  const addZipFile = (path: string, data: string | ArrayBuffer) => {
    zip.file(path, data, zipEntryCompressionOptions(path));
  };

  addZipFile(`${rootPrefix}/${safeName}.prefab`, encoded.prefabJson);
  addZipFile(`${rootPrefix}/${safeName}.prefab.meta`, encoded.prefabMetaJson);

  const metaByRel = new Map(encoded.assetMetas.map((m) => [m.relativePath, m.metaJson]));
  for (const asset of project.assets) {
    if (asset.blob) {
      addZipFile(`${rootPrefix}/${asset.relativePath}`, await asset.blob.arrayBuffer());
      const m = metaByRel.get(asset.relativePath);
      if (m) addZipFile(`${rootPrefix}/${asset.relativePath}.meta`, m);
    }
    if (asset.texturePath && asset.textureBlob) {
      addZipFile(`${rootPrefix}/${asset.texturePath}`, await asset.textureBlob.arrayBuffer());
      const m = metaByRel.get(asset.texturePath);
      if (m) addZipFile(`${rootPrefix}/${asset.texturePath}.meta`, m);
    }
  }

  addZipFile(
    ".assetclean/manifest.json",
    `${JSON.stringify({ format: "assetclean/engine-package", engine: "cocos2x", version: 1, prefabPath: `${rootPrefix}/${safeName}.prefab` }, null, 2)}\n`,
  );
  addZipFile(".assetclean/uiir.json", serializeProject(uiir));

  return zip.generateAsync({ type: "blob" });
}

export async function downloadCocos2Package(project: StudioProject): Promise<void> {
  const blob = await buildCocos2ZipBlob(project);
  downloadBlob(blob, `${safeEngineName(project.name, "AssetCleanUI")}-cocos2x.zip`);
}

function unrealAssetZipPath(contentDir: string, asset: UiAsset): string {
  const folder = asset.kind === "bitmap-font" ? "Fonts" : "Textures";
  const relLeaf = asset.relativePath.split("/").pop() || asset.fileName;
  return `${contentDir}/${folder}/${relLeaf}`;
}

export async function buildUnrealZipBlob(rawProject: StudioProject): Promise<Blob> {
  const project = await prepareEngineProject(rawProject);
  const uiir = toUiProject(project);
  assertValidProject(uiir);
  assertBinaryBlobs(project);

  const encoded = serializeUnrealUmg(uiir);
  const contentDir = `Content/AssetCleanUI/${encoded.safeProjectName}`;
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const addZipFile = (path: string, data: string | ArrayBuffer) => {
    zip.file(path, data, zipEntryCompressionOptions(path));
  };

  addZipFile(`${contentDir}/umg-spec.json`, encoded.specJson);
  addZipFile(`${contentDir}/${encoded.safeProjectName}.umg.t3d`, encoded.t3d);
  addZipFile(`${contentDir}/README-IMPORT.txt`, encoded.readmeText);

  for (const asset of project.assets) {
    if (asset.blob) {
      addZipFile(unrealAssetZipPath(contentDir, asset), await asset.blob.arrayBuffer());
    }
    if (asset.texturePath && asset.textureBlob) {
      const texName = asset.texturePath.split("/").pop() || "font.png";
      addZipFile(`${contentDir}/Fonts/${texName}`, await asset.textureBlob.arrayBuffer());
    }
  }

  addZipFile(
    ".assetclean/manifest.json",
    `${JSON.stringify(
      {
        format: "assetclean/engine-package",
        engine: "unreal",
        version: 1,
        umgSpecPath: `${contentDir}/umg-spec.json`,
        widgetObjectPath: encoded.spec.widgetObjectPath,
      },
      null,
      2,
    )}\n`,
  );
  addZipFile(".assetclean/uiir.json", serializeProject(uiir));

  return zip.generateAsync({ type: "blob" });
}

export async function downloadUnrealPackage(project: StudioProject): Promise<void> {
  const blob = await buildUnrealZipBlob(project);
  downloadBlob(blob, `${safeEngineName(project.name, "AssetCleanUI")}-unreal-umg.zip`);
}

function hydrateAssetsWithBlobs(
  uiirAssets: UiAsset[],
  blobsByRel: Map<string, { blob: Blob; width?: number; height?: number }>,
): StudioAsset[] {
  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  return uiirAssets.map((asset) => {
    const match = blobsByRel.get(asset.relativePath);
    const texMatch = asset.texturePath ? blobsByRel.get(asset.texturePath) : undefined;
    const blob = match?.blob;
    const textureBlob = texMatch?.blob;
    const preview = asset.kind === "bitmap-font" ? textureBlob : blob;
    return {
      ...asset,
      width: asset.width ?? match?.width,
      height: asset.height ?? match?.height,
      ...(blob ? { blob } : {}),
      ...(textureBlob ? { textureBlob } : {}),
      ...(canPreview && preview ? { previewUrl: URL.createObjectURL(preview) } : {}),
    };
  });
}

function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
}

type CocosArchiveMeta = CocosMetaInfo & { blob?: Blob; path: string };

function parseCocosMetaMap(
  entries: Map<string, { text: () => Promise<string>; bytes: () => Promise<Uint8Array> }>,
): Promise<Map<string, CocosArchiveMeta>> {
  return (async () => {
    const map = new Map<string, CocosArchiveMeta>();
    const usedRelPaths = new Set<string>();
    const relBySource = new Map<string, { relativePath: string; fileName: string }>();
    for (const [path, handler] of entries) {
      if (!path.endsWith(".meta")) continue;
      const assetRel = path.slice(0, -5);
      const isFont = /\.fnt$/i.test(assetRel);
      const binEntry = entries.get(assetRel);
      let binBytes: Uint8Array | undefined;
      let dims: { width: number; height: number } | undefined;
      if (binEntry) {
        binBytes = await binEntry.bytes();
        dims = readPngDimensions(binBytes);
      }
      let allocated = relBySource.get(assetRel);
      if (!allocated) {
        allocated = allocateUniqueAssetPath(assetRel, usedRelPaths, isFont ? ".fnt" : ".png");
        relBySource.set(assetRel, allocated);
      }
      const shortRel = allocated.relativePath;
      const fileName = allocated.fileName;
      let meta: Record<string, unknown>;
      try {
        meta = JSON.parse(await handler.text()) as Record<string, unknown>;
      } catch {
        continue;
      }

      const blob = binBytes ? new Blob([binBytes as BlobPart], { type: isFont ? "text/plain" : "image/png" }) : undefined;
      if (typeof meta.uuid === "string") {
        const ud = (meta.userData && typeof meta.userData === "object" ? meta.userData : {}) as Record<string, unknown>;
        const bt = Number(ud.borderTop ?? 0);
        const br = Number(ud.borderRight ?? 0);
        const bb = Number(ud.borderBottom ?? 0);
        const bl = Number(ud.borderLeft ?? 0);
        map.set(meta.uuid, {
          path: assetRel,
          relativePath: shortRel,
          fileName,
          width: dims?.width,
          height: dims?.height,
          ...(bt > 0 || br > 0 || bb > 0 || bl > 0 ? { slice: { top: bt, right: br, bottom: bb, left: bl } } : {}),
          ...(isFont ? { kind: "bitmap-font" as const, fontSize: Number(meta.fontSize ?? ud.fontSize ?? 32) } : {}),
          ...(blob ? { blob } : {}),
        });
      }
      if (meta.subMetas && typeof meta.subMetas === "object") {
        for (const sub of Object.values(meta.subMetas as Record<string, Record<string, unknown>>)) {
          if (!sub || typeof sub.uuid !== "string") continue;
          const ud = (sub.userData && typeof sub.userData === "object" ? sub.userData : sub) as Record<string, unknown>;
          const bt = Number(ud.borderTop ?? 0);
          const br = Number(ud.borderRight ?? 0);
          const bb = Number(ud.borderBottom ?? 0);
          const bl = Number(ud.borderLeft ?? 0);
          map.set(sub.uuid, {
            path: assetRel,
            relativePath: shortRel,
            fileName,
            width: dims?.width ?? (typeof sub.width === "number" ? sub.width : undefined),
            height: dims?.height ?? (typeof sub.height === "number" ? sub.height : undefined),
            ...(bt > 0 || br > 0 || bb > 0 || bl > 0 ? { slice: { top: bt, right: br, bottom: bb, left: bl } } : {}),
            ...(blob ? { blob } : {}),
          });
        }
      }
    }
    return map;
  })();
}

/**
 * Imports a Unity UGUI, Godot 4 (.tscn), or Cocos Creator 2.x/3.x (.prefab / .zip) package into a StudioProject.
 */
export async function importEngineArchive(
  input: Blob | ArrayBuffer | Uint8Array,
  kind: EngineArchiveKind | "auto",
  fileName = "",
): Promise<ImportedProject> {
  const buf = input instanceof Blob ? new Uint8Array(await input.arrayBuffer()) : input instanceof ArrayBuffer ? new Uint8Array(input) : input;

  // Handle single-file raw `.tscn`, `.prefab`, `.t3d`, Unreal `umg-spec.json`, or FairyGUI `.xml` text imports gracefully
  if (!looksLikeZip(buf)) {
    const fileStem = fileName.replace(/^.*[/\\]/, "").replace(/\.(prefab|tscn|zip|xml|t3d|json)$/i, "") || undefined;
    const text = new TextDecoder("utf-8").decode(buf);
    if (kind === "unreal" || fileName.toLowerCase().endsWith(".t3d") || /Begin\s+Object\s+Class=\/Script\/UMG\./i.test(text) || text.includes(`"${UNREAL_UMG_FORMAT}"`)) {
      const parsed = text.trimStart().startsWith("{")
        ? parseUnrealUmgSpecToUiir(text, new Map(), fileStem)
        : parseUnrealT3dToUiir(text, new Map(), fileStem);
      return {
        name: parsed.uiir.name,
        source: "blank",
        warnings: [
          ...parsed.warnings,
          ...(text.trimStart().startsWith("{")
            ? ["单独导入 umg-spec.json 不包含贴图文件；导出完整 Unreal .zip 包可自动恢复贴图预览"]
            : []),
        ],
        project: { ...parsed.uiir, assets: parsed.uiir.assets.map((a) => ({ ...a })) },
      };
    }
    if (kind === "fairygui" || fileName.toLowerCase().endsWith(".xml") || text.includes("<component") || text.includes("<packageDescription")) {
      return importFairyGuiArchive(buf, fileName);
    }
    if (kind === "godot" || fileName.toLowerCase().endsWith(".tscn") || text.includes("[gd_scene")) {
      const parsed = parseGodotSceneToUiir(text, new Map(), fileStem);
      return {
        name: parsed.uiir.name,
        source: "blank",
        warnings: [...parsed.warnings, "单独导入 .tscn 场景不包含贴图文件；导出整包 .zip 可自动附带图片资源"],
        project: { ...parsed.uiir, assets: parsed.uiir.assets.map((a) => ({ ...a })) },
      };
    }
    if (kind === "unity" || text.includes("%YAML 1.1") || text.includes("--- !u!")) {
      const parsed = parseUnityPrefabToUiir(text, new Map(), fileStem);
      return {
        name: parsed.uiir.name,
        source: "blank",
        warnings: [...parsed.warnings, "单独导入 Unity .prefab 不包含贴图文件；压缩为 .zip 并附带图片及 .meta 可恢复贴图预览"],
        project: { ...parsed.uiir, assets: parsed.uiir.assets.map((a) => ({ ...a })) },
      };
    }
    if (kind === "cocos2" || kind === "cocos3" || text.trimStart().startsWith("[")) {
      const parsed = parseCocosPrefabToUiir(text);
      return {
        name: parsed.uiir.name,
        source: "blank",
        warnings: [...parsed.warnings, `检测到 Cocos ${parsed.detectedVersion} Prefab（单文件不含贴图资源）`],
        project: { ...parsed.uiir, assets: parsed.uiir.assets.map((a) => ({ ...a })) },
      };
    }
    throw new Error("未识别的引擎文件格式（支持 .zip 工程包、Unity .prefab、Godot .tscn 或 Cocos .prefab）");
  }

  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  const fileMap = new Map<string, JSZip.JSZipObject>();
  let count = 0;
  for (const [rawName, obj] of Object.entries(zip.files)) {
    if (obj.dir) continue;
    count += 1;
    if (count > MAX_ZIP_ENTRIES) throw new Error(`压缩包内文件过多（最多 ${MAX_ZIP_ENTRIES} 个）`);
    const norm = normalizeZipPath(rawName);
    if (!norm) throw new Error(`压缩包里包含不安全的路径：${rawName}`);
    fileMap.set(norm, obj);
  }

  const entries = new Map<string, { text: () => Promise<string>; bytes: () => Promise<Uint8Array> }>();
  for (const [p, obj] of fileMap) {
    entries.set(p, {
      text: () => readTextEntry(obj, p),
      bytes: () => obj.async("uint8array"),
    });
  }

  if (kind === "fairygui" || [...fileMap.keys()].some((k) => k.toLowerCase() === "package.xml" || k.toLowerCase().endsWith("/package.xml"))) {
    return importFairyGuiArchive(buf, fileName);
  }

  const readBlobInfo = async (path: string) => {
    const obj = fileMap.get(path);
    if (!obj) return undefined;
    const bytes = await obj.async("uint8array");
    const dims = readPngDimensions(bytes);
    return {
      blob: new Blob([bytes as BlobPart], { type: /\.fnt$/i.test(path) ? "text/plain" : "image/png" }),
      width: dims?.width,
      height: dims?.height,
    };
  };

  const umgSpecPath = [...fileMap.keys()].find((k) => k.endsWith("/umg-spec.json") || k === "umg-spec.json");
  const umgT3dPath = [...fileMap.keys()].find((k) => k.endsWith(".umg.t3d") || k.endsWith(".t3d"));
  if (kind === "unreal" || umgSpecPath || umgT3dPath) {
    const assetLookup = new Map<string, UnrealAssetLookup>();
    const blobsByRel = new Map<string, { blob: Blob; width?: number; height?: number }>();
    const usedUnrealRels = new Set<string>();
    const fontDir = umgSpecPath && umgSpecPath.slice(0, umgSpecPath.lastIndexOf("/") + 1) + "Fonts/";
    const fonts = new Map<string, string>();
    for (const [zipPath] of fileMap) {
      if (!/\.(png|jpg|jpeg|webp|fnt)$/i.test(zipPath) || zipPath.startsWith(".assetclean/")) continue;
      const leaf = zipPath.split("/").pop()!;
      // Fonts 的图集以实际 .fnt 为准，不能让残留的旧页参与普通贴图查找。
      if (fontDir && zipPath.startsWith(fontDir) && !/\.fnt$/i.test(leaf)) continue;
      const bInfo = await readBlobInfo(zipPath);
      const inFonts = fontDir && zipPath === fontDir + leaf;
      const alloc = allocateUniqueAssetPath(inFonts ? "assets/fonts/" + leaf : zipPath, usedUnrealRels, /\.fnt$/i.test(zipPath) ? ".fnt" : ".png");
      const cleanRel = alloc.relativePath;
      if (bInfo && !blobsByRel.has(cleanRel)) blobsByRel.set(cleanRel, bInfo);
      const info: UnrealAssetLookup = {
        relativePath: cleanRel,
        fileName: alloc.fileName,
        width: bInfo?.width,
        height: bInfo?.height,
      };
      assetLookup.set(zipPath, info);
      assetLookup.set(cleanRel, info);
      if (inFonts) {
        fonts.set(cleanRel, zipPath);
        continue;
      }
      if (!assetLookup.has(leaf)) assetLookup.set(leaf, info);
      const stemKey = leaf.replace(/\.[^.]+$/, "");
      if (!assetLookup.has(stemKey)) assetLookup.set(stemKey, info);
    }

    if (umgSpecPath) {
      const stem = umgSpecPath.split("/").slice(-2, -1)[0] || undefined;
      const parsed = parseUnrealUmgSpecToUiir(await readTextEntry(fileMap.get(umgSpecPath)!, umgSpecPath), assetLookup, stem);
      await restoreBitmapFonts(parsed.uiir, blobsByRel, fileMap, fonts, parsed.warnings);
      return {
        name: parsed.uiir.name,
        source: "blank",
        warnings: parsed.warnings,
        project: { ...parsed.uiir, assets: hydrateAssetsWithBlobs(parsed.uiir.assets, blobsByRel) },
      };
    }
    if (umgT3dPath) {
      const stem = umgT3dPath.split("/").pop()?.replace(/(\.umg)?\.t3d$/i, "") || undefined;
      const parsed = parseUnrealT3dToUiir(await readTextEntry(fileMap.get(umgT3dPath)!, umgT3dPath), assetLookup, stem);
      return {
        name: parsed.uiir.name,
        source: "blank",
        warnings: parsed.warnings,
        project: { ...parsed.uiir, assets: hydrateAssetsWithBlobs(parsed.uiir.assets, blobsByRel) },
      };
    }
    if (kind === "unreal") {
      // Allow falling through to .assetclean/uiir.json or root uiir.json if a standard project package was chosen
      const acUiir = fileMap.get(".assetclean/uiir.json") ?? fileMap.get("uiir.json");
      if (acUiir) {
        const uiir = deserializeProject(await readTextEntry(acUiir, "uiir.json"));
        return {
          name: uiir.name,
          source: "blank",
          warnings: [],
          project: { ...uiir, assets: hydrateAssetsWithBlobs(uiir.assets, blobsByRel) },
        };
      }
      throw new Error("Unreal 压缩包中未找到 umg-spec.json、.t3d 或 uiir.json");
    }
  }

  if (kind === "unity" || [...fileMap.keys()].some((k) => k.endsWith(".prefab") && !k.endsWith(".prefab.meta")) && (await (async () => {
    const first = [...fileMap.keys()].find((k) => k.endsWith(".prefab"));
    if (!first) return false;
    const head = new TextDecoder().decode((await fileMap.get(first)!.async("uint8array")).slice(0, 64));
    return head.includes("%YAML") || head.includes("--- !u!");
  })())) {
    const prefabPath = [...fileMap.keys()].find((k) => k.endsWith(".prefab"));
    if (!prefabPath) throw new Error("Unity 压缩包中未找到 .prefab 文件");

    const metasByGuid = new Map<string, UnityMetaInfo>();
    const blobsByGuid = new Map<string, { blob: Blob; width?: number; height?: number }>();
    const usedUnityRels = new Set<string>();
    for (const [metaPath, metaObj] of fileMap) {
      if (!metaPath.endsWith(".meta")) continue;
      const assetZipPath = metaPath.slice(0, -5);
      if (!fileMap.has(assetZipPath)) continue;
      const metaText = await readTextEntry(metaObj, metaPath);
      const guid = /^guid:\s*([0-9a-fA-F]{32})/m.exec(metaText)?.[1]?.toLowerCase();
      if (!guid) continue;
      const borderMatch = /spriteBorder:\s*\{x:\s*([0-9.]+),\s*y:\s*([0-9.]+),\s*z:\s*([0-9.]+),\s*w:\s*([0-9.]+)\}/.exec(metaText);
      const slice =
        borderMatch && (Number(borderMatch[1]) > 0 || Number(borderMatch[2]) > 0 || Number(borderMatch[3]) > 0 || Number(borderMatch[4]) > 0)
          ? { left: Number(borderMatch[1]), bottom: Number(borderMatch[2]), right: Number(borderMatch[3]), top: Number(borderMatch[4]) }
          : undefined;
      const alloc = allocateUniqueAssetPath(assetZipPath || `${guid}.png`, usedUnityRels, ".png");
      const relPath = alloc.relativePath;
      const bInfo = await readBlobInfo(assetZipPath);
      if (bInfo) blobsByGuid.set(guid, bInfo);
      metasByGuid.set(guid, {
        relativePath: relPath,
        fileName: alloc.fileName,
        width: bInfo?.width,
        height: bInfo?.height,
        ...(slice ? { slice } : {}),
      });
    }

    const prefabStem = prefabPath.split("/").pop()?.replace(/\.prefab$/i, "") || undefined;
    const original = await packageSource(fileMap, "unity", prefabPath);
    const dir = prefabPath.slice(0, prefabPath.lastIndexOf("/") + 1);
    const fontSources = new Map<string, string>();
    const missingFonts: string[] = [];
    for (const asset of original?.assets ?? []) {
      if (asset.kind === "bitmap-font") {
        const path = dir + unitySpriteRelPath(asset.relativePath);
        if (fileMap.has(path)) fontSources.set(asset.id, path);
        else missingFonts.push(asset.fileName);
      } else {
        const meta = metasByGuid.get(deterministicGuid32("assetclean-unity-tex", asset.relativePath));
        if (meta) meta.assetId = asset.id;
      }
    }
    if (original && missingFonts.length) {
      original.assets = original.assets.filter(a => a.kind !== "bitmap-font" || fontSources.has(a.id));
    }
    const parsed = parseUnityPrefabToUiir(await readTextEntry(fileMap.get(prefabPath)!, prefabPath), metasByGuid, prefabStem, original);
    if (missingFonts.length) parsed.warnings.push(`位图字体文件缺失，保留 Unity 默认字体：${missingFonts.join("、")}`);
    const blobsByRel = new Map<string, { blob: Blob; width?: number; height?: number }>();
    const fonts = new Map<string, string>();
    for (const asset of parsed.uiir.assets) {
      const path = asset.kind === "bitmap-font" && fontSources.get(asset.id);
      const info = path ? await readBlobInfo(path) : blobsByGuid.get(parsed.assetGuids.get(asset.id)!);
      if (info) blobsByRel.set(asset.relativePath, info);
      if (path) fonts.set(asset.relativePath, path);
    }
    await restoreBitmapFonts(parsed.uiir, blobsByRel, fileMap, fonts, parsed.warnings);
    return {
      name: parsed.uiir.name,
      source: "blank",
      warnings: parsed.warnings,
      project: { ...parsed.uiir, assets: hydrateAssetsWithBlobs(parsed.uiir.assets, blobsByRel) },
    };
  }

  if (kind === "godot" || [...fileMap.keys()].some((k) => k.endsWith(".tscn"))) {
    const tscnPath = [...fileMap.keys()].find((k) => k.endsWith(".tscn"));
    if (!tscnPath) throw new Error("Godot 压缩包中未找到 .tscn 场景文件");

    const tscn = await readTextEntry(fileMap.get(tscnPath)!, tscnPath);
    const root = godotProjectRoot(tscnPath, tscn, fileMap);
    const assetInfo = new Map<string, GodotAssetInfo>();
    const blobsByPath = new Map<string, { blob: Blob; width?: number; height?: number }>();
    const usedGodotRels = new Set<string>();
    for (const [zipPath] of fileMap) {
      if (!zipPath.startsWith(root)) continue;
      const resourcePath = zipPath.slice(root.length);
      if (!/\.(png|jpg|jpeg|webp|fnt)$/i.test(resourcePath) || resourcePath.startsWith(".assetclean/")) continue;
      const bInfo = await readBlobInfo(zipPath);
      const alloc = allocateUniqueAssetPath(resourcePath, usedGodotRels, zipPath.endsWith(".fnt") ? ".fnt" : ".png");
      const cleanRel = alloc.relativePath;
      if (bInfo) blobsByPath.set(resourcePath, bInfo);
      const info: GodotAssetInfo = { relativePath: cleanRel, width: bInfo?.width, height: bInfo?.height };
      assetInfo.set(resourcePath, info);
      assetInfo.set(`res://${resourcePath}`, info);
    }

    const sceneStem = tscnPath.split("/").pop()?.replace(/\.tscn$/i, "") || undefined;
    const parsed = parseGodotSceneToUiir(tscn, assetInfo, sceneStem);
    const original = await packageSource(fileMap, "godot4", tscnPath);
    if (original && original.root.id === parsed.uiir.root.id) parsed.uiir.name = original.name;
    // 同一贴图用作按钮状态和九宫格时会生成多个不同相对路径的资产。
    // 按场景原始引用绑定，避免重命名后丢图或误用同名文件。
    const blobsByRel = new Map<string, { blob: Blob; width?: number; height?: number }>();
    const missing = new Set<string>();
    const fonts = new Map<string, string>();
    for (const asset of parsed.uiir.assets) {
      const source = parsed.referencedPaths.get(asset.id)?.replace(/^res:\/\//, "");
      if (source && asset.kind === "bitmap-font") fonts.set(asset.relativePath, root + source);
      const blob = source && blobsByPath.get(source);
      if (blob) blobsByRel.set(asset.relativePath, blob);
      else if (source) missing.add(source);
    }
    await restoreBitmapFonts(parsed.uiir, blobsByRel, fileMap, fonts, parsed.warnings);
    if (missing.size) parsed.warnings.push(`Godot 工程缺少 ${missing.size} 个资源：${[...missing].slice(0, 5).join("、")}`);
    return {
      name: parsed.uiir.name,
      source: "blank",
      warnings: parsed.warnings,
      project: { ...parsed.uiir, assets: hydrateAssetsWithBlobs(parsed.uiir.assets, blobsByRel) },
    };
  }

  // Cocos 2.x or 3.x `.prefab` inside zip (prefer native .prefab if present; fall back to manifest.json + uiir.json)
  const cocosPrefabPath = [...fileMap.keys()].find((k) => k.endsWith(".prefab") && !k.startsWith(".assetclean/"));
  if (cocosPrefabPath) {
    const metas = await parseCocosMetaMap(entries);
    const original = await packageSource(fileMap, "cocos2x", cocosPrefabPath);
    if (original) {
      const name = safeEngineName(original.name);
      for (const asset of original.assets) {
        const ns = asset.kind === "bitmap-font" ? "assetclean-c2-fnt" : "assetclean-c2-sf";
        const meta = metas.get(deterministicUuid36(ns, name + ":" + asset.id));
        if (meta) meta.assetId = asset.id;
      }
    }
    const blobsByRel = new Map<string, { blob: Blob; width?: number; height?: number }>();
    const parsed = parseCocosPrefabToUiir(await readTextEntry(fileMap.get(cocosPrefabPath)!, cocosPrefabPath), metas);
    const fonts = new Map<string, string>();
    for (const asset of parsed.uiir.assets) {
      const info = metas.get(parsed.assetUuids.get(asset.id)!);
      if (!info) continue;
      if (info.blob) blobsByRel.set(asset.relativePath, { blob: info.blob, width: info.width, height: info.height });
      if (asset.kind === "bitmap-font") fonts.set(asset.relativePath, info.path);
    }
    await restoreBitmapFonts(parsed.uiir, blobsByRel, fileMap, fonts, parsed.warnings);
    return {
      name: parsed.uiir.name,
      source: "blank",
      warnings: parsed.warnings,
      project: { ...parsed.uiir, assets: hydrateAssetsWithBlobs(parsed.uiir.assets, blobsByRel) },
    };
  }

  // Fallback: standard Cocos UI Studio project package (manifest.json + uiir.json + assets/)
  const manifestObj = fileMap.get("manifest.json");
  const uiirObj = fileMap.get("uiir.json");
  if (manifestObj && uiirObj) {
    const uiir = deserializeProject(await readTextEntry(uiirObj, "uiir.json"));
    const blobsByRel = new Map<string, { blob: Blob; width?: number; height?: number }>();
    for (const asset of uiir.assets) {
      const b = await readBlobInfo(asset.relativePath);
      if (b) blobsByRel.set(asset.relativePath, b);
      if (asset.texturePath) {
        const tb = await readBlobInfo(asset.texturePath);
        if (tb) blobsByRel.set(asset.texturePath, tb);
      }
    }
    return {
      name: uiir.name,
      source: uiir.root.children.some((c) => c.source === "psd") ? "psd" : "blank",
      warnings: [],
      project: { ...uiir, assets: hydrateAssetsWithBlobs(uiir.assets, blobsByRel) },
    };
  }

  throw new Error("压缩包内未找到有效的 .prefab、.tscn 或 uiir.json");
}
