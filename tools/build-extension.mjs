#!/usr/bin/env node
// 把 PSD 处理代码、2.x 编解码、Funplay MCP 与通用 PSD CLI 桥打包进各引擎扩展，
// 并生成官网可下载的引擎插件和 Blender 扩展 .zip（apps/studio/public/downloads/）：
//   npm run build:extension

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PSD_NODE_ENTRY = path.join(repoRoot, "packages", "psd-import", "node", "index.mjs");
const PSD_BRIDGE_ENTRY = path.join(repoRoot, "tools", "psd-bridge-entry.mjs");
const COCOS2X_CODEC_ENTRY = path.join(repoRoot, "tools", "cocos2x-codec-entry.mjs");
const MCP_FUNPLAY_ENTRY = path.join(repoRoot, "tools", "mcp-funplay-entry.mjs");

const outDir = path.join(repoRoot, "extensions", "cocos-ui-importer", "dist");
export const PSD_CORE = path.join(outDir, "psd-core.cjs");
const FIXED_ZIP_DATE = new Date("2026-11-18T00:00:00.000Z");

/** node_modules 里的包名（含 @scope/name）。 */
function packageOf(input) {
  const parts = input.replace(/\\/g, "/").split("/");
  const at = parts.lastIndexOf("node_modules");
  if (at < 0) return null;
  const name = parts[at + 1];
  return name?.startsWith("@") ? `${name}/${parts[at + 2]}` : name;
}

function licenseText(name) {
  const dir = path.join(repoRoot, "node_modules", ...name.split("/"));
  const file = fs.existsSync(dir) ? fs.readdirSync(dir).find((item) => /^licen[cs]e(\.|$)/i.test(item)) : null;
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const body = file ? fs.readFileSync(path.join(dir, file), "utf8").trim() : `License: ${pkg.license ?? "unknown"}`;
  return `${name}@${pkg.version}\n${"-".repeat(60)}\n${body}\n`;
}

function copyDocs(targetDocsDir) {
  fs.rmSync(targetDocsDir, { recursive: true, force: true });
  fs.mkdirSync(targetDocsDir, { recursive: true });
  for (const doc of ["psd-naming.md", "skin.md"]) {
    fs.copyFileSync(path.join(repoRoot, "docs", doc), path.join(targetDocsDir, doc));
  }
}

function writeThirdPartyLicenses(filePath, packages, title) {
  const licenses = [title, "", ...packages.map(licenseText)].join("\n");
  fs.writeFileSync(filePath, licenses);
}

function deterministicGuid(seed) {
  return crypto.createHash("sha256").update(`assetclean-unity-ext:${seed}`).digest("hex").slice(0, 32);
}

function metaContentForPath(relPosixPath, isDirectory) {
  const guid = deterministicGuid(relPosixPath);
  if (isDirectory) {
    return [
      "fileFormatVersion: 2",
      `guid: ${guid}`,
      "folderAsset: yes",
      "DefaultImporter:",
      "  externalObjects: {}",
      "  userData: ",
      "  assetBundleName: ",
      "  assetBundleVariant: ",
      "",
    ].join("\n");
  }
  const ext = path.extname(relPosixPath).toLowerCase();
  if (ext === ".cs") {
    return [
      "fileFormatVersion: 2",
      `guid: ${guid}`,
      "MonoImporter:",
      "  externalObjects: {}",
      "  serializedVersion: 2",
      "  defaultReferences: []",
      "  executionOrder: 0",
      "  icon: {instanceID: 0}",
      "  userData: ",
      "  assetBundleName: ",
      "  assetBundleVariant: ",
      "",
    ].join("\n");
  }
  if (ext === ".asmdef") {
    return [
      "fileFormatVersion: 2",
      `guid: ${guid}`,
      "AssemblyDefinitionImporter:",
      "  externalObjects: {}",
      "  userData: ",
      "  assetBundleName: ",
      "  assetBundleVariant: ",
      "",
    ].join("\n");
  }
  if (ext === ".json" || ext === ".md" || ext === ".txt" || ext === ".cjs") {
    return [
      "fileFormatVersion: 2",
      `guid: ${guid}`,
      "TextScriptImporter:",
      "  externalObjects: {}",
      "  userData: ",
      "  assetBundleName: ",
      "  assetBundleVariant: ",
      "",
    ].join("\n");
  }
  return [
    "fileFormatVersion: 2",
    `guid: ${guid}`,
    "DefaultImporter:",
    "  externalObjects: {}",
    "  userData: ",
    "  assetBundleName: ",
    "  assetBundleVariant: ",
    "",
  ].join("\n");
}

function ensureUnityMetas(rootDir) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.endsWith(".meta") || entry.name.startsWith(".")) continue;
      if (dir === rootDir && (entry.name === "tests" || entry.name === "node_modules")) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      const metaPath = `${full}.meta`;
      if (!fs.existsSync(metaPath)) {
        fs.writeFileSync(metaPath, metaContentForPath(rel, entry.isDirectory()), "utf8");
      }
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(rootDir);
}

function addDirToZip(zip, srcDir, zipPrefix, shouldSkip = () => false) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(srcDir, entry.name);
    const relFromSrc = path.relative(srcDir, full).replace(/\\/g, "/");
    const zipPath = zipPrefix ? `${zipPrefix}/${entry.name}` : entry.name;
    if (shouldSkip(entry.name, relFromSrc, entry.isDirectory())) continue;
    if (entry.isDirectory()) {
      addDirToZip(zip, full, zipPath, shouldSkip);
    } else {
      zip.file(zipPath, fs.readFileSync(full), { date: FIXED_ZIP_DATE });
    }
  }
}

async function writeZipArchive(zip, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // JSZip creates parent entries using the current time even for dated files.
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) entry.date = FIXED_ZIP_DATE;
  }
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  fs.writeFileSync(outPath, buf);
  return buf.byteLength;
}

export async function buildBlenderLink() {
  const zip = new JSZip();
  const name = "assetclean-blender-link.zip";
  const source = path.join(repoRoot, "tools", "blender-link", "addon");
  // Blender validates the manifest at the archive root.
  for (const item of ["__init__.py", "blender_manifest.toml", "README.md", "LICENSE"]) {
    zip.file(item, fs.readFileSync(path.join(source, item)), { date: FIXED_ZIP_DATE });
  }
  const bytes = await writeZipArchive(zip, path.join(repoRoot, "apps", "studio", "public", "downloads", name));
  return { name, bytes };
}

export async function buildExtension() {
  if (!fs.existsSync(path.join(repoRoot, "packages", "psd-import", "dist", "index.js"))) {
    throw new Error("packages/psd-import 还没编译，请运行 npm run build:extension");
  }

  // 1. Cocos Creator 3.x (kept untouched in structure)
  fs.mkdirSync(outDir, { recursive: true });
  fs.rmSync(path.join(outDir, "skin-core.cjs"), { force: true });
  const result3x = await build({
    entryPoints: [PSD_NODE_ENTRY],
    outfile: PSD_CORE,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    logLevel: "warning",
    metafile: true,
    banner: { js: "// 自动生成，请勿手改：npm run build:extension（源码在 packages/psd-import）" },
  });
  const packages3x = [...new Set(Object.keys(result3x.metafile.inputs).map(packageOf).filter(Boolean))].sort();
  writeThirdPartyLicenses(
    path.join(outDir, "THIRD_PARTY_LICENSES.txt"),
    packages3x,
    "Cocos UI Studio 扩展里打包了下面这些第三方开源库，按各自许可证分发。",
  );
  copyDocs(path.join(outDir, "docs"));

  // 2. Cocos Creator 2.x (psd-core.cjs + codec-2x.cjs + mcp-funplay.cjs + docs/)
  const c2Dist = path.join(repoRoot, "extensions", "cocos2x-ui-importer", "dist");
  fs.mkdirSync(c2Dist, { recursive: true });
  const result2x = await build({
    entryPoints: [PSD_NODE_ENTRY],
    outfile: path.join(c2Dist, "psd-core.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node14",
    logLevel: "warning",
    metafile: true,
    banner: { js: "// 自动生成，请勿手改：npm run build:extension" },
  });
  await build({
    entryPoints: [COCOS2X_CODEC_ENTRY],
    outfile: path.join(c2Dist, "codec-2x.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node14",
    logLevel: "warning",
    alias: { "@cocos-ui-studio/uiir": path.join(repoRoot, "packages", "uiir", "dist", "index.js") },
    banner: { js: "// 自动生成，请勿手改：npm run build:extension" },
  });
  await build({
    entryPoints: [MCP_FUNPLAY_ENTRY],
    outfile: path.join(c2Dist, "mcp-funplay.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node14",
    logLevel: "warning",
    banner: { js: "// 来自 Funplay MCP（MIT），自动打包进 Cocos 2.x 扩展以便独立分发" },
  });
  const packages2x = [...new Set(Object.keys(result2x.metafile.inputs).map(packageOf).filter(Boolean))].sort();
  writeThirdPartyLicenses(
    path.join(c2Dist, "THIRD_PARTY_LICENSES.txt"),
    packages2x,
    "AssetClean UI (Cocos 2.x) 扩展打包了以下第三方开源库，按各自许可证分发。",
  );
  copyDocs(path.join(c2Dist, "docs"));

  // 3. Shared PSD CLI Bridge for Unity, Godot 4 & Unreal Engine
  const unityBridgeDir = path.join(repoRoot, "extensions", "unity-ui-importer", "Editor", "Resources", "Bridge");
  const godotBridgeDir = path.join(repoRoot, "extensions", "godot-ui-importer", "addons", "assetclean_ui", "bridge");
  const unrealBridgeDir = path.join(repoRoot, "extensions", "unreal-ui-importer", "Resources", "Bridge");
  fs.mkdirSync(unityBridgeDir, { recursive: true });
  fs.mkdirSync(godotBridgeDir, { recursive: true });
  fs.mkdirSync(unrealBridgeDir, { recursive: true });

  const bridgeBuild = await build({
    entryPoints: [PSD_BRIDGE_ENTRY],
    outfile: path.join(unityBridgeDir, "psd-bridge.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    logLevel: "warning",
    metafile: true,
    banner: { js: "// 自动生成，请勿手改：npm run build:extension" },
  });
  const bridgePkgs = [...new Set(Object.keys(bridgeBuild.metafile.inputs).map(packageOf).filter(Boolean))].sort();
  writeThirdPartyLicenses(
    path.join(unityBridgeDir, "THIRD_PARTY_LICENSES.txt"),
    bridgePkgs,
    "AssetClean UI 桥接工具打包了以下第三方开源库，按各自许可证分发。",
  );
  copyDocs(path.join(unityBridgeDir, "docs"));

  fs.copyFileSync(path.join(unityBridgeDir, "psd-bridge.cjs"), path.join(godotBridgeDir, "psd-bridge.cjs"));
  fs.copyFileSync(path.join(unityBridgeDir, "THIRD_PARTY_LICENSES.txt"), path.join(godotBridgeDir, "THIRD_PARTY_LICENSES.txt"));
  copyDocs(path.join(godotBridgeDir, "docs"));
  fs.writeFileSync(path.join(godotBridgeDir, ".gdignore"), "", "utf8");

  fs.copyFileSync(path.join(unityBridgeDir, "psd-bridge.cjs"), path.join(unrealBridgeDir, "psd-bridge.cjs"));
  fs.copyFileSync(path.join(unityBridgeDir, "THIRD_PARTY_LICENSES.txt"), path.join(unrealBridgeDir, "THIRD_PARTY_LICENSES.txt"));
  copyDocs(path.join(unrealBridgeDir, "docs"));

  // Ensure every folder/file inside Unity UPM package has valid deterministic .meta files
  ensureUnityMetas(path.join(repoRoot, "extensions", "unity-ui-importer"));

  // 4. Generate downloadable plugin zips in apps/studio/public/downloads/
  const dlDir = path.join(repoRoot, "apps", "studio", "public", "downloads");
  fs.rmSync(dlDir, { recursive: true, force: true });
  fs.mkdirSync(dlDir, { recursive: true });

  const zipSpecs = [
    {
      name: "assetclean-cocos-snapshot.zip",
      src: path.join(repoRoot, "tools", "creator-skin-snapshot"),
      prefix: "creator-skin-snapshot",
      skip: (base) => base !== "CreatorSkinSnapshot.ts" && base !== "README.md",
    },
    {
      name: "assetclean-cocos3x-plugin.zip",
      src: path.join(repoRoot, "extensions", "cocos-ui-importer"),
      prefix: "cocos-ui-importer",
      skip: (base) => base === "tests" || base === "node_modules",
    },
    {
      name: "assetclean-cocos2x-plugin.zip",
      src: path.join(repoRoot, "extensions", "cocos2x-ui-importer"),
      prefix: "cocos2x-ui-importer",
      skip: (base) => base === "tests" || base === "node_modules",
    },
    {
      name: "assetclean-unity-plugin.zip",
      src: path.join(repoRoot, "extensions", "unity-ui-importer"),
      prefix: "com.assetclean.ui-importer",
      skip: (base) => base === "tests" || base === "node_modules",
    },
    {
      name: "assetclean-godot4-plugin.zip",
      src: path.join(repoRoot, "extensions", "godot-ui-importer", "addons", "assetclean_ui"),
      prefix: "addons/assetclean_ui",
      skip: (base) => base === "node_modules" || base === ".godot",
    },
    {
      name: "assetclean-unreal-plugin.zip",
      src: path.join(repoRoot, "extensions", "unreal-ui-importer"),
      prefix: "AssetCleanUI",
      skip: (base) => base === "tests" || base === "node_modules" || base === "Binaries" || base === "Intermediate",
    },
  ];

  const downloads = [];
  for (const spec of zipSpecs) {
    const z = new JSZip();
    addDirToZip(z, spec.src, spec.prefix, spec.skip);
    for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
      z.file(spec.prefix+"/"+file, fs.readFileSync(path.join(repoRoot,file)), {date: FIXED_ZIP_DATE});
    }
    if (spec.name==="assetclean-cocos2x-plugin.zip") {
      const license = path.join(repoRoot, "extensions/cocos-ui-importer/source/mcp/funplay/LICENSE");
      z.file(spec.prefix+"/LICENSE-Funplay.txt", fs.readFileSync(license), {date: FIXED_ZIP_DATE});
    }
    const bytes = await writeZipArchive(z, path.join(dlDir, spec.name));
    downloads.push(`${spec.name} (${Math.round(bytes / 1024)} KB)`);
  }

  const blenderLink = await buildBlenderLink();
  downloads.push(`${blenderLink.name} (${Math.round(blenderLink.bytes / 1024)} KB)`);
  return { file: PSD_CORE, bytes: fs.statSync(PSD_CORE).size, packages: packages3x, downloads };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const built = await buildExtension();
  console.log(`已打包：${path.relative(repoRoot, built.file)}（${Math.round(built.bytes / 1024)} KB，含 ${built.packages.join("、") || "无第三方库"}）`);
  console.log(`已生成扩展压缩包：${built.downloads.join("、")}`);
}
