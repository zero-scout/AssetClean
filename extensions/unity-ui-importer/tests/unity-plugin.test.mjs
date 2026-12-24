import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(extRoot, "..", "..");
const bridgeScript = path.join(extRoot, "Editor", "Resources", "Bridge", "psd-bridge.cjs");
const runtimeSources = ["AssetCleanNodeTag.cs", "AssetCleanActionLogger.cs"].map((file) => path.join(extRoot, "Runtime", file));
const tempDirs = [];

function makeTemp(prefix = "ac-unity-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function resolveRoslynToolchain(editorDataDir) {
  if (!editorDataDir || !fs.existsSync(editorDataDir)) return null;
  const legacyDotnet = path.join(editorDataDir, "NetCoreRuntime", "dotnet.exe");
  const legacyCsc = path.join(editorDataDir, "DotNetSdkRoslyn", "csc.dll");
  if (fs.existsSync(legacyDotnet) && fs.existsSync(legacyCsc)) {
    return { unityData: editorDataDir, dotnetExe: legacyDotnet, cscDll: legacyCsc };
  }
  const sdkRoot = path.join(editorDataDir, "DotNetSdk", "sdk");
  const sdkDotnet = path.join(editorDataDir, "DotNetSdk", "dotnet.exe");
  if (fs.existsSync(sdkRoot) && fs.existsSync(sdkDotnet)) {
    for (const ver of fs.readdirSync(sdkRoot)) {
      const candidateCsc = path.join(sdkRoot, ver, "Roslyn", "bincore", "csc.dll");
      if (fs.existsSync(candidateCsc)) {
        return { unityData: editorDataDir, dotnetExe: sdkDotnet, cscDll: candidateCsc };
      }
    }
  }
  return null;
}

function findUnityEditorDataDir() {
  const envDir = process.env.UNITY_EDITOR_DIR;
  const hubRoots = [
    "C:\\Program Files\\Unity\\Hub\\Editor",
    "D:\\Unity\\Editors",
  ];
  const discovered = [];
  for (const root of hubRoots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root)) {
      discovered.push(path.join(root, entry, "Editor", "Data"));
    }
  }
  const candidates = [
    envDir,
    "D:\\Unity\\Editors\\6000.3.25f1\\Editor\\Data",
    "C:\\Program Files\\Unity\\Hub\\Editor\\6000.3.25f1\\Editor\\Data",
    ...discovered,
  ].filter(Boolean);
  for (const dir of candidates) {
    if (resolveRoslynToolchain(dir)) return dir;
  }
  return null;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Unity UGUI UPM 扩展（结构、.meta、PSD 桥接与 Roslyn 编译校验）", () => {
  it("UPM 包清单、asmdef 依赖、8 个 MCP 工具与完整 .meta 文件齐全", () => {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(extRoot, "package.json"), "utf8"));
    assert.equal(pkgJson.name, "com.assetclean.ui-importer");
    assert.ok(pkgJson.dependencies["com.unity.ugui"]);

    const rtAsmdef = JSON.parse(fs.readFileSync(path.join(extRoot, "Runtime", "AssetClean.UI.Runtime.asmdef"), "utf8"));
    assert.equal(rtAsmdef.name, "AssetClean.UI.Runtime");
    for (const source of runtimeSources) {
      assert.ok(fs.existsSync(source), `缺少 Unity Runtime 脚本：${path.basename(source)}`);
    }

    const edAsmdef = JSON.parse(fs.readFileSync(path.join(extRoot, "Editor", "AssetClean.UI.Editor.asmdef"), "utf8"));
    assert.equal(edAsmdef.name, "AssetClean.UI.Editor");
    assert.ok(edAsmdef.references.includes("AssetClean.UI.Runtime"));
    assert.ok(edAsmdef.references.includes("UnityEngine.UI"));
    assert.ok(edAsmdef.references.includes("UnityEditor.UI"));
    assert.ok(edAsmdef.references.includes("Unity.TextMeshPro"));

    // Verify every file & folder under Runtime/, Editor/, README.md, package.json has a valid .meta
    const checkMetas = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.endsWith(".meta") || entry.name.startsWith(".")) continue;
        if (dir === extRoot && (entry.name === "tests" || entry.name === "node_modules")) continue;
        const full = path.join(dir, entry.name);
        const metaPath = `${full}.meta`;
        assert.ok(fs.existsSync(metaPath), `缺少 Unity .meta 文件：${path.relative(extRoot, metaPath)}`);
        assert.match(fs.readFileSync(metaPath, "utf8"), /guid:\s*[0-9a-f]{32}/);
        if (entry.isDirectory()) checkMetas(full);
      }
    };
    checkMetas(extRoot);

    const mcpCs = fs.readFileSync(path.join(extRoot, "Editor", "Mcp", "AssetCleanMcpServer.cs"), "utf8");
    assert.match(mcpCs, /http:\/\/127\.0\.0\.1:/);
    assert.match(mcpCs, /WriteJson\(res, 403/);
    assert.match(mcpCs, /WriteJson\(res, 405/);
    // AUDIT-P2-16：Claude Code .mcp.json 必须写 type: "http"
    assert.match(mcpCs, /\{\s*"type"\s*,\s*"http"\s*\}/);
    // AUDIT-P1-17：AssetCleanSkin.cs 换皮坐标换算须使用 anchorMin/anchorMax/pivot 与 parentSize
    const skinCs = fs.readFileSync(path.join(extRoot, "Editor", "AssetCleanSkin.cs"), "utf8");
    assert.match(skinCs, /rt\.pivot/);
    assert.match(skinCs, /rt\.anchorMin/);
    assert.match(skinCs, /Vector2 parentSize/);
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
      assert.ok(mcpCs.includes(`"${tool}"`), `缺少 MCP 工具 ${tool}`);
    }
    assert.ok(fs.existsSync(bridgeScript), "缺少 Editor/Resources/Bridge/psd-bridge.cjs");
  });

  it("内置 psd-bridge.cjs 可执行 PSD 预览、项目包生成与换皮打包往返", () => {
    const outDir = makeTemp("ac-unity-bridge-");
    const psdFile = path.join(outDir, "sample.psd");
    execFileSync("node", [path.join(repoRoot, "tools", "fixtures", "sample-psd.mjs"), psdFile, "v1"], { cwd: repoRoot });

    const preview = JSON.parse(execFileSync("node", [bridgeScript, "preview-psd", "--psd", psdFile, "--name", "UnityPopup"], { encoding: "utf8" }).trim());
    assert.equal(preview.ok, true);
    assert.ok(preview.nodeCount >= 4);

    const pkgDir = path.join(outDir, "pkg");
    const pkg = JSON.parse(execFileSync("node", [bridgeScript, "psd-to-package", "--psd", psdFile, "--name", "UnityPopup", "--out-dir", pkgDir], { encoding: "utf8" }).trim());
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
        prefab: { url: "Assets/AssetCleanUI/UnityPopup/UnityPopup.prefab", uuid: "0123456789abcdef0123456789abcdef", name: "UnityPopup" },
        canvas: uiir.canvas,
        images: [{ uuid: "0123456789abcdef0123456789abcdef", url: "Assets/AssetCleanUI/UnityPopup/Sprites/tex1.png", file: "images/tex1.png", width: imgAsset.width || 100, height: imgAsset.height || 100, ext: ".png" }],
        nodes: [{
          layerPath: "bg",
          name: "bg",
          fileId: "n_bg",
          depth: 0,
          hasChildren: false,
          active: true,
          opacity: 1,
          rect: { x: 0, y: 0, width: imgAsset.width || 100, height: imgAsset.height || 100 },
          sprite: {
            frameUuid: "0123456789abcdef0123456789abcdef",
            imageUuid: "0123456789abcdef0123456789abcdef",
            frameName: "bg",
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
    const outPsd = path.join(tmplDir, "UnityPopup.psd");
    const writeRes = JSON.parse(execFileSync("node", [bridgeScript, "write-skin-psd", "--template-dir", tmplDir, "--out-psd", outPsd], { encoding: "utf8" }).trim());
    assert.equal(writeRes.ok, true);
    assert.ok(fs.existsSync(outPsd));

    const packDir = path.join(outDir, "packed");
    const packRes = JSON.parse(execFileSync("node", [bridgeScript, "pack-skin", "--input", outPsd, "--template-dir", tmplDir, "--out-dir", packDir], { encoding: "utf8" }).trim());
    assert.equal(packRes.ok, true);
    assert.ok(fs.existsSync(path.join(packDir, "skin.json")));
  });

  it("Roslyn csc.dll 对 Runtime 与 Editor C# 程序集零错误零警告编译通过", { skip: findUnityEditorDataDir() ? false : "未检测到本地 Unity Editor Data 目录" }, () => {
    const unityData = findUnityEditorDataDir();
    assert.ok(unityData);
    const toolchain = resolveRoslynToolchain(unityData);
    assert.ok(toolchain);
    const { dotnetExe, cscDll } = toolchain;
    const libCacheRoot = path.join(unityData, "Resources", "PackageManager", "ProjectTemplates", "libcache");
    const tplDir = fs.readdirSync(libCacheRoot).find((name) => fs.existsSync(path.join(libCacheRoot, name, "ScriptAssemblies", "UnityEngine.UI.dll")));
    assert.ok(tplDir, "未找到包含 UnityEngine.UI.dll 的模板 ScriptAssemblies");
    const saDir = path.join(libCacheRoot, tplDir, "ScriptAssemblies");

    const refs = [
      path.join(unityData, "NetStandard", "ref", "2.1.0", "netstandard.dll"),
      ...fs.readdirSync(path.join(unityData, "NetStandard", "compat", "2.1.0", "shims", "netstandard")).filter((f) => f.endsWith(".dll")).map((f) => path.join(unityData, "NetStandard", "compat", "2.1.0", "shims", "netstandard", f)),
      ...fs.readdirSync(path.join(unityData, "NetStandard", "compat", "2.1.0", "shims", "netfx")).filter((f) => f.endsWith(".dll")).map((f) => path.join(unityData, "NetStandard", "compat", "2.1.0", "shims", "netfx", f)),
      ...fs.readdirSync(path.join(unityData, "Managed", "UnityEngine")).filter((f) => f.endsWith(".dll") && !f.startsWith("Unity.Cecil")).map((f) => path.join(unityData, "Managed", "UnityEngine", f)),
      path.join(saDir, "UnityEngine.UI.dll"),
      path.join(saDir, "UnityEditor.UI.dll"),
      path.join(saDir, "Unity.TextMeshPro.dll"),
    ].map((p) => `"/r:${p}"`);

    const tmpOut = makeTemp("ac-unity-csc-");
    const rtOut = path.join(tmpOut, "AssetClean.UI.Runtime.dll");
    const edOut = path.join(tmpOut, "AssetClean.UI.Editor.dll");
    const collectCs = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectCs(full));
        else if (entry.name.endsWith(".cs")) out.push(full);
      }
      return out;
    };
    const edSources = collectCs(path.join(extRoot, "Editor"));

    const rsp1 = path.join(tmpOut, "rt.rsp");
    fs.writeFileSync(rsp1, [...refs, `"/out:${rtOut}"`, ...runtimeSources.map((s) => `"${s}"`)].join("\n"), "utf8");
    const rtCompile = execFileSync(dotnetExe, [cscDll, "/nostdlib", "/noconfig", "/nologo", "/warnaserror", "/target:library", `@${rsp1}`], { encoding: "utf8" });
    assert.equal(rtCompile.trim(), "");
    assert.ok(fs.existsSync(rtOut));

    const rsp2 = path.join(tmpOut, "ed.rsp");
    fs.writeFileSync(rsp2, [`"/r:${rtOut}"`, ...refs, `"/out:${edOut}"`, ...edSources.map((s) => `"${s}"`)].join("\n"), "utf8");
    const edCompile = execFileSync(dotnetExe, [cscDll, "/nostdlib", "/noconfig", "/nologo", "/warnaserror", "/target:library", `@${rsp2}`], { encoding: "utf8" });
    assert.equal(edCompile.trim(), "");
    assert.ok(fs.existsSync(edOut));
  });

  it("AUDIT-P2-17 / P2-19 / UX-09：Unity MCP Schema 对齐 layerNames/rulesFile、list_prefabs 支持 limit、PSD 桥接并发读取防管道死锁并在主线程预解析路径后异步导入展示进度", () => {
    const mcpSrc = fs.readFileSync(path.join(extRoot, "Editor", "Mcp", "AssetCleanMcpServer.cs"), "utf8");
    const bridgeSrc = fs.readFileSync(path.join(extRoot, "Editor", "AssetCleanPsdBridge.cs"), "utf8");
    const impSrc = fs.readFileSync(path.join(extRoot, "Editor", "AssetCleanImporter.cs"), "utf8");
    const winSrc = fs.readFileSync(path.join(extRoot, "Editor", "AssetCleanWindow.cs"), "utf8");
    assert.match(mcpSrc, /"layerNames"/);
    assert.match(mcpSrc, /"rulesFile"/);
    assert.match(mcpSrc, /"useRulesFile"/);
    assert.match(mcpSrc, /limit/);
    assert.match(bridgeSrc, /StandardOutput\.ReadToEndAsync\(\)/);
    assert.match(bridgeSrc, /StandardError\.ReadToEndAsync\(\)/);
    assert.match(bridgeSrc, /RunBridgeAsync\(/);
    assert.match(bridgeSrc, /RunBridgeWithResolvedPaths\(/);
    // RunBridgeAsync 必须在 Task.Run 之前解析 BridgeScriptPath，防止后台线程调 Unity 主线程 API
    const asyncBody = bridgeSrc.slice(bridgeSrc.indexOf("RunBridgeAsync("));
    assert.ok(asyncBody.indexOf("BridgeScriptPath()") < asyncBody.indexOf("Task.Run("));
    assert.match(impSrc, /ImportPsdAsync\(/);
    assert.match(impSrc, /EditorUtility\.DisplayProgressBar\(/);
    assert.match(winSrc, /AssetCleanImporter\.ImportPsdAsync\(/);
  });
});
