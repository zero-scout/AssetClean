import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(extRoot, "..", "..");
const bridgeScript = path.join(extRoot, "Resources", "Bridge", "psd-bridge.cjs");
const tempDirs = [];

function makeTemp(prefix = "ac-unreal-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function findVsDevCmd() {
  const vswhere = path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!fs.existsSync(vswhere)) return null;
  try {
    const installPath = execFileSync(vswhere, ["-latest", "-property", "installationPath"], { encoding: "utf8" }).trim();
    if (!installPath) return null;
    const vcvars = path.join(installPath, "VC", "Auxiliary", "Build", "vcvars64.bat");
    return fs.existsSync(vcvars) ? vcvars : null;
  } catch {
    return null;
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Unreal Engine 5.3+ UMG 插件（结构、模块依赖、8 工具 MCP、PSD 桥接与 C++17 核心编译实测）", () => {
  it("uplugin 清单、Runtime/Editor Build.cs、8 个 MCP 工具、安全边界与 PSD 桥齐全", () => {
    const uplugin = JSON.parse(fs.readFileSync(path.join(extRoot, "AssetCleanUI.uplugin"), "utf8"));
    assert.equal(uplugin.FileVersion, 3);
    assert.equal(uplugin.FriendlyName, "AssetClean UI Studio");
    const moduleNames = uplugin.Modules.map((m) => `${m.Name}:${m.Type}`);
    assert.ok(moduleNames.includes("AssetCleanUIRuntime:Runtime"), "缺少 Runtime 模块");
    assert.ok(moduleNames.includes("AssetCleanUIEditor:Editor"), "缺少 Editor 模块");

    const rtBuild = fs.readFileSync(path.join(extRoot, "Source", "AssetCleanUIRuntime", "AssetCleanUIRuntime.Build.cs"), "utf8");
    assert.match(rtBuild, /"Core"/);
    assert.match(rtBuild, /"Engine"/);

    const edBuild = fs.readFileSync(path.join(extRoot, "Source", "AssetCleanUIEditor", "AssetCleanUIEditor.Build.cs"), "utf8");
    for (const dep of ["AssetCleanUIRuntime", "UMG", "UMGEditor", "Slate", "SlateCore", "UnrealEd", "AssetTools", "AssetRegistry", "Sockets", "ImageWrapper"]) {
      assert.ok(edBuild.includes(`"${dep}"`), `Editor Build.cs 缺少依赖 ${dep}`);
    }
    assert.ok(!edBuild.includes('"EditorStyle"'), "不应引用已废弃的 EditorStyle 模块");

    // Verify all expected C++ source files exist
    const requiredFiles = [
      "Source/AssetCleanUIRuntime/Public/AssetCleanUIRuntimeModule.h",
      "Source/AssetCleanUIRuntime/Public/AssetCleanManifestData.h",
      "Source/AssetCleanUIRuntime/Private/AssetCleanUIRuntimeModule.cpp",
      "Source/AssetCleanUIEditor/Public/AssetCleanCoreMath.h",
      "Source/AssetCleanUIEditor/Public/AssetCleanUIEditorModule.h",
      "Source/AssetCleanUIEditor/Public/AssetCleanPsdBridge.h",
      "Source/AssetCleanUIEditor/Public/AssetCleanUmgImporter.h",
      "Source/AssetCleanUIEditor/Public/AssetCleanUmgSkin.h",
      "Source/AssetCleanUIEditor/Public/AssetCleanMcpServer.h",
      "Source/AssetCleanUIEditor/Public/SAssetCleanPanel.h",
      "Source/AssetCleanUIEditor/Public/AssetCleanE2ECommandlet.h",
      "Source/AssetCleanUIEditor/Private/AssetCleanUIEditorModule.cpp",
      "Source/AssetCleanUIEditor/Private/AssetCleanPsdBridge.cpp",
      "Source/AssetCleanUIEditor/Private/AssetCleanUmgImporter.cpp",
      "Source/AssetCleanUIEditor/Private/AssetCleanUmgSkin.cpp",
      "Source/AssetCleanUIEditor/Private/AssetCleanMcpServer.cpp",
      "Source/AssetCleanUIEditor/Private/SAssetCleanPanel.cpp",
      "Source/AssetCleanUIEditor/Private/AssetCleanE2ECommandlet.cpp",
    ];
    for (const rel of requiredFiles) {
      assert.ok(fs.existsSync(path.join(extRoot, rel)), `缺少 UE 插件源码：${rel}`);
    }

    const mcpCpp = fs.readFileSync(path.join(extRoot, "Source", "AssetCleanUIEditor", "Private", "AssetCleanMcpServer.cpp"), "utf8");
    assert.match(mcpCpp, /FIPv4Address::InternalLoopback/);
    assert.match(mcpCpp, /SendHttpResponse\(ClientSocket, 403/);
    assert.match(mcpCpp, /SendHttpResponse\(ClientSocket, 405/);
    assert.match(mcpCpp, /SendHttpResponse\(ClientSocket, 409/);
    assert.match(mcpCpp, /SendHttpResponse\(ClientSocket, 202/);
    assert.match(mcpCpp, /ENamedThreads::GameThread/);
    // AUDIT-P2-16：Claude Code .mcp.json 必须写 "type": "http"
    assert.match(mcpCpp, /Entry->SetStringField\(TEXT\("type"\),\s*TEXT\("http"\)\)/);
    // AUDIT-P1-18：AssetCleanUmgSkin.cpp 必须校验 sourceHash 并在冲突时记录 conflict 状态
    const skinCpp = fs.readFileSync(path.join(extRoot, "Source", "AssetCleanUIEditor", "Private", "AssetCleanUmgSkin.cpp"), "utf8");
    assert.match(skinCpp, /!CurrentHash\.Equals\(SourceHash/);
    assert.match(skinCpp, /TEXT\("conflict"\)/);
    for (const tool of [
      "get_studio_info",
      "list_prefabs",
      "preview_psd",
      "import_psd",
      "import_package",
      "export_skin_psd",
      "check_skin_psd",
      "apply_skin_psd",
    ]) {
      assert.ok(mcpCpp.includes(`TEXT("${tool}")`), `缺少 MCP 工具 ${tool}`);
    }

    const importerCpp = fs.readFileSync(path.join(extRoot, "Source", "AssetCleanUIEditor", "Private", "AssetCleanUmgImporter.cpp"), "utf8");
    assert.match(importerCpp, /ESlateBrushDrawType::Box/);
    assert.match(importerCpp, /TEXTUREGROUP_UI/);
    assert.match(importerCpp, /TMGS_NoMipmaps/);
    assert.match(importerCpp, /TC_EditorIcon/);
    assert.match(importerCpp, /ForceUTF8WithoutBOM/);

    assert.ok(fs.existsSync(bridgeScript), "缺少 Resources/Bridge/psd-bridge.cjs（请先运行 npm run build:extension）");
  });

  it("内置 psd-bridge.cjs 可执行 PSD 预览、项目包生成与换皮打包往返", () => {
    const outDir = makeTemp("ac-unreal-bridge-");
    const psdFile = path.join(outDir, "sample.psd");
    execFileSync("node", [path.join(repoRoot, "tools", "fixtures", "sample-psd.mjs"), psdFile, "v1"], { cwd: repoRoot });

    const preview = JSON.parse(execFileSync("node", [bridgeScript, "preview-psd", "--psd", psdFile, "--name", "UnrealPopup"], { encoding: "utf8" }).trim());
    assert.equal(preview.ok, true);
    assert.ok(preview.nodeCount >= 4);

    const pkgDir = path.join(outDir, "pkg");
    const pkg = JSON.parse(execFileSync("node", [bridgeScript, "psd-to-package", "--psd", psdFile, "--name", "UnrealPopup", "--out-dir", pkgDir], { encoding: "utf8" }).trim());
    assert.equal(pkg.ok, true);
    assert.ok(fs.existsSync(path.join(pkgDir, "uiir.json")));

    const tmplDir = path.join(outDir, "skin-tmpl");
    fs.mkdirSync(path.join(tmplDir, "images"), { recursive: true });
    const uiir = JSON.parse(fs.readFileSync(path.join(pkgDir, "uiir.json"), "utf8"));
    const imgAsset = uiir.assets.find((a) => !a.kind || a.kind === "image");
    assert.ok(imgAsset);
    fs.copyFileSync(path.join(pkgDir, imgAsset.relativePath), path.join(tmplDir, "images", "tex1.png"));
    fs.writeFileSync(
      path.join(tmplDir, "template.json"),
      JSON.stringify({
        format: "cocos-ui-studio/skin-template",
        version: 1,
        prefab: { url: "/Game/AssetCleanUI/UnrealPopup/WBP_UnrealPopup", uuid: "/Game/AssetCleanUI/UnrealPopup/WBP_UnrealPopup", name: "WBP_UnrealPopup" },
        canvas: uiir.canvas,
        images: [{ uuid: "/Game/AssetCleanUI/UnrealPopup/Textures/T_panel", url: "/Game/AssetCleanUI/UnrealPopup/Textures/T_panel", file: "images/tex1.png", width: imgAsset.width || 100, height: imgAsset.height || 100, ext: ".png" }],
        nodes: [{
          layerPath: "bg",
          name: "bg",
          fileId: "Img_bg",
          depth: 0,
          hasChildren: false,
          active: true,
          opacity: 1,
          rect: { x: 0, y: 0, width: imgAsset.width || 100, height: imgAsset.height || 100 },
          sprite: {
            frameUuid: "/Game/AssetCleanUI/UnrealPopup/Textures/T_panel",
            imageUuid: "/Game/AssetCleanUI/UnrealPopup/Textures/T_panel",
            frameName: "T_panel",
            rect: { x: 0, y: 0, width: imgAsset.width || 100, height: imgAsset.height || 100 },
            rotated: false,
            originalSize: { width: imgAsset.width || 100, height: imgAsset.height || 100 },
            offset: { x: 0, y: 0 },
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
            type: "simple",
            trim: false,
            color: "#ffffffff",
          },
        }],
      }),
    );
    const outPsd = path.join(tmplDir, "WBP_UnrealPopup.psd");
    const writeRes = JSON.parse(execFileSync("node", [bridgeScript, "write-skin-psd", "--template-dir", tmplDir, "--out-psd", outPsd], { encoding: "utf8" }).trim());
    assert.equal(writeRes.ok, true);
    assert.ok(fs.existsSync(outPsd));

    const packDir = path.join(outDir, "packed");
    const packRes = JSON.parse(execFileSync("node", [bridgeScript, "pack-skin", "--input", outPsd, "--template-dir", tmplDir, "--out-dir", packDir], { encoding: "utf8" }).trim());
    assert.equal(packRes.ok, true);
    assert.ok(fs.existsSync(path.join(packDir, "skin.json")));
  });

  it("MSVC cl.exe 零错误零警告编译并运行 AssetCleanCoreMath.h C++17 核心单测", { skip: findVsDevCmd() ? false : "未检测到本机 MSVC vcvars64.bat" }, () => {
    const vcvars = findVsDevCmd();
    assert.ok(vcvars);
    const tmpOut = makeTemp("ac-unreal-cpp-");
    const exePath = path.join(tmpOut, "pure_core_test.exe");
    const objPath = path.join(tmpOut, "pure_core_test.obj");
    const testCpp = path.join(__dirname, "pure_core_test.cpp");

    const batPath = path.join(tmpOut, "compile-and-run.cmd");
    fs.writeFileSync(
      batPath,
      [
        "@echo off",
        `call "${vcvars}" >nul || exit /b 1`,
        `cl /nologo /std:c++17 /W4 /WX /EHsc /utf-8 /Fo:"${objPath}" /Fe:"${exePath}" "${testCpp}" || exit /b 1`,
        `"${exePath}" || exit /b 1`,
        "",
      ].join("\r\n"),
      "utf8",
    );
    const run = spawnSync("cmd.exe", ["/d", "/c", batPath], { encoding: "utf8", cwd: tmpOut });
    assert.equal(run.status, 0, `MSVC 编译或运行失败：\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
    assert.match(run.stdout, /ALL_CPP_CORE_TESTS_PASSED/);
  });

  it("构建产物 assetclean-unreal-plugin.zip 合法且包含 uplugin、C++ 源码与 psd-bridge.cjs（不含 tests）", () => {
    const zipPath = path.join(repoRoot, "apps", "studio", "public", "downloads", "assetclean-unreal-plugin.zip");
    assert.ok(fs.existsSync(zipPath), "缺少 apps/studio/public/downloads/assetclean-unreal-plugin.zip");
    const buf = fs.readFileSync(zipPath);
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
    const text = buf.toString("latin1");
    assert.ok(text.includes("AssetCleanUI/AssetCleanUI.uplugin"), "zip 缺少 AssetCleanUI.uplugin");
    assert.ok(text.includes("AssetCleanUI/Resources/Bridge/psd-bridge.cjs"), "zip 缺少 psd-bridge.cjs");
    assert.ok(text.includes("AssetCleanUI/Source/AssetCleanUIEditor/Private/AssetCleanUmgImporter.cpp"), "zip 缺少 AssetCleanUmgImporter.cpp");
    assert.ok(!text.includes("AssetCleanUI/tests/"), "zip 不应打包 tests/ 目录");
  });

  it("AUDIT-P2-17：Unreal MCP 使用 64 位 Content-Length 防溢出并限制请求体（413），Schema 对齐 layerNames/rulesFile", () => {
    const mcpSrc = fs.readFileSync(
      path.join(extRoot, "Source", "AssetCleanUIEditor", "Private", "AssetCleanMcpServer.cpp"),
      "utf8",
    );
    assert.doesNotMatch(mcpSrc, /\bstd::atoi\s*\(/);
    assert.match(mcpSrc, /FCString::Atoi64/);
    assert.match(mcpSrc, /413/);
    assert.match(mcpSrc, /TEXT\("layerNames"\)/);
    assert.match(mcpSrc, /TEXT\("rulesFile"\)/);
    assert.match(mcpSrc, /TEXT\("useRulesFile"\)/);
  });
});
