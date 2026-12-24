using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.UI;
using AssetClean.UI;

namespace AssetClean.UI.Editor
{
    /// <summary>
    /// Headless Unity -batchmode E2E verification runner (invoked by tools/unity-e2e/run.mjs).
    /// Expects `Temp/e2e-config.json` in the test project and writes `Temp/e2e-report.json`.
    /// </summary>
    public static class AssetCleanBatchE2E
    {
        public static void Run()
        {
            string cfgPath = Path.GetFullPath(Path.Combine("E2EData", "e2e-config.json"));
            string reportPath = Path.GetFullPath(Path.Combine("E2EData", "e2e-report.json"));
            var report = new Dictionary<string, object> { { "ok", false } };

            try
            {
                var cfg = AssetCleanJson.ParseObject(File.ReadAllText(cfgPath, Encoding.UTF8));
                string pkgDir = AssetCleanJson.Str(cfg, "packageDir");
                string browserZip = AssetCleanJson.Str(cfg, "browserZip");
                string reskinPng = AssetCleanJson.Str(cfg, "reskinPng");
                string samplePsd = cfg.ContainsKey("samplePsd") ? AssetCleanJson.Str(cfg, "samplePsd") : "";
                string mcpCheckScript = AssetCleanJson.Str(cfg, "mcpCheckScript");

                // 1) Import package v1 -> Prefab + TextureImporter Sprite Border + ActionLogger
                var imp1 = AssetCleanImporter.ImportPackage(pkgDir);
                var pfInfo1 = AssetCleanJson.AsDict(imp1["prefab"]);
                string prefabPath = AssetCleanJson.Str(pfInfo1, "path");
                string guid1 = AssetCleanJson.Str(pfInfo1, "guid");

                // Modify Prefab like a user developer: add custom child GameObject + AudioSource component on sp_panel
                GameObject contents = PrefabUtility.LoadPrefabContents(prefabPath);
                Transform panelTf = contents.transform.Find("sp_panel");
                if (panelTf == null) throw new Exception("Missing sp_panel after first import");
                panelTf.gameObject.AddComponent<AudioSource>();
                var userChild = new GameObject("UserExtraBadge", typeof(RectTransform));
                userChild.transform.SetParent(panelTf, false);
                PrefabUtility.SaveAsPrefabAsset(contents, prefabPath);
                PrefabUtility.UnloadPrefabContents(contents);

                // 2) Incremental re-import v1 -> verify GUID unchanged, user AudioSource & UserExtraBadge kept
                var imp2 = AssetCleanImporter.ImportPackage(pkgDir);
                var pfInfo2 = AssetCleanJson.AsDict(imp2["prefab"]);
                string guid2 = AssetCleanJson.Str(pfInfo2, "guid");
                if (guid1 != guid2) throw new Exception("Prefab GUID changed on incremental re-import");

                GameObject verify = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
                Transform verifyPanel = verify.transform.Find("sp_panel");
                if (verifyPanel.GetComponent<AudioSource>() == null) throw new Exception("User component AudioSource lost on re-import");
                if (verifyPanel.Find("UserExtraBadge") == null) throw new Exception("User child GameObject lost on re-import");
                Image panelImg = verifyPanel.GetComponent<Image>();
                if (panelImg == null || panelImg.sprite == null || panelImg.type != Image.Type.Sliced)
                    throw new Exception("9-slice Sprite failed verification on sp_panel");

                // 3) Export Skin PSD + Apply replacement skin + verify texture GUID unchanged
                string skinOut = Path.GetFullPath(Path.Combine("E2EData", "SkinOut"));
                var expSkin = AssetCleanSkin.ExportSkinPsd(prefabPath, skinOut);
                string skinFolder = AssetCleanJson.Str(expSkin, "templateDir");
                string tmplJson = File.ReadAllText(Path.Combine(skinFolder, "template.json"), Encoding.UTF8);
                var tmpl = AssetCleanJson.ParseObject(tmplJson);
                var tmplImgs = AssetCleanJson.AsList(tmpl["images"]);
                var firstImg = AssetCleanJson.AsDict(tmplImgs[0]);
                string targetGuid = AssetCleanJson.Str(firstImg, "uuid");
                string origUrl = AssetCleanJson.Str(firstImg, "url");
                string origAssetPath = AssetDatabase.AssetPathToGUID(origUrl);

                // Build a skin.json + images folder next to skinFolder mimicking web skin zip
                string applyFolder = Path.GetFullPath(Path.Combine("E2EData", "SkinZip.zip"));
                string skinTemp = Path.GetFullPath(Path.Combine("E2EData", "SkinStage"));
                Directory.CreateDirectory(Path.Combine(skinTemp, "images"));
                File.Copy(reskinPng, Path.Combine(skinTemp, "images", targetGuid + ".png"), true);
                var manifestObj = new Dictionary<string, object>
                {
                    { "format", "cocos-ui-studio/skin-package" },
                    { "version", 1 },
                    { "source", "canvas" },
                    { "prefab", tmpl["prefab"] },
                    {
                        "images", new List<object>
                        {
                            new Dictionary<string, object>
                            {
                                { "uuid", targetGuid },
                                { "url", origUrl },
                                { "file", "images/" + targetGuid + ".png" },
                                { "sourceHash", AssetCleanImporter.Sha256File(origUrl) },
                            }
                        }
                    },
                };
                File.WriteAllText(Path.Combine(skinTemp, "skin.json"), AssetCleanJson.Stringify(manifestObj, true), AssetCleanJson.Utf8NoBom);
                if (File.Exists(applyFolder)) File.Delete(applyFolder);
                System.IO.Compression.ZipFile.CreateFromDirectory(skinTemp, applyFolder);

                var applySkin = AssetCleanSkin.ApplySkinPsd(applyFolder);
                if (AssetCleanJson.Str(applySkin, "status") != "completed")
                    throw new Exception("ApplySkinPsd status != completed: " + AssetCleanJson.Stringify(applySkin));
                if (AssetDatabase.AssetPathToGUID(origUrl) != origAssetPath)
                    throw new Exception("Texture GUID changed after ApplySkinPsd");

                // 4) Load browser-exported Unity YAML bundle directly into Assets/BrowserExport/
                string browserDest = Path.GetFullPath("E2EData/BrowserExtract");
                AssetCleanPsdBridge.ExtractZipSafe(browserZip, browserDest);
                string srcAssetsUi = Path.Combine(browserDest, "Assets", "AssetCleanUI");
                string dstAssetsUi = Path.GetFullPath("Assets/BrowserExportUI");
                if (Directory.Exists(dstAssetsUi)) Directory.Delete(dstAssetsUi, true);
                CopyRecursive(srcAssetsUi, dstAssetsUi);
                AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

                string[] browserPrefabs = AssetDatabase.FindAssets("t:Prefab", new[] { "Assets/BrowserExportUI" });
                if (browserPrefabs.Length == 0) throw new Exception("Browser-exported Unity YAML prefab failed to import");
                GameObject bp = AssetDatabase.LoadAssetAtPath<GameObject>(AssetDatabase.GUIDToAssetPath(browserPrefabs[0]));
                if (bp == null) throw new Exception("Browser-exported Prefab loaded null");
                Image bpImg = bp.GetComponentInChildren<Image>(true);
                if (bpImg == null || bpImg.sprite == null || bpImg.type != Image.Type.Sliced)
                    throw new Exception("Browser-exported Prefab Sprite or 9-slice missing");

                // 4b) Direct PSD import via bundled Node psd-bridge.cjs
                string psdPrefabPath = "";
                if (!string.IsNullOrEmpty(samplePsd) && File.Exists(samplePsd))
                {
                    var psdImp = AssetCleanImporter.ImportPsd(samplePsd);
                    var psdPfInfo = AssetCleanJson.AsDict(psdImp["prefab"]);
                    psdPrefabPath = AssetCleanJson.Str(psdPfInfo, "path");
                    if (string.IsNullOrEmpty(psdPrefabPath) || AssetDatabase.LoadAssetAtPath<GameObject>(psdPrefabPath) == null)
                        throw new Exception("PSD-imported Prefab failed verification: " + psdPrefabPath);
                    report["psdPrefabPath"] = psdPrefabPath;
                }

                // 5) Start local MCP server and test with official @modelcontextprotocol/sdk client (tools/mcp-check.mjs)
                string mcpUrl = AssetCleanMcpServer.Start(remember: false);
                var psi = new ProcessStartInfo
                {
                    FileName = AssetCleanPsdBridge.FindNodeExecutable(),
                    Arguments = "\"" + mcpCheckScript + "\" \"" + mcpUrl + "\" --json",
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true,
                    StandardOutputEncoding = Encoding.UTF8,
                };
                string mcpOut = "";
                string mcpErr = "";
                using (var proc = Process.Start(psi))
                {
                    var sw = Stopwatch.StartNew();
                    while (!proc.HasExited && sw.Elapsed.TotalSeconds < 30)
                    {
                        AssetCleanMcpServer.PumpPendingWork();
                        System.Threading.Thread.Sleep(25);
                    }
                    if (!proc.HasExited) proc.Kill();
                    mcpOut = proc.StandardOutput.ReadToEnd();
                    mcpErr = proc.StandardError.ReadToEnd();
                    if (proc.ExitCode != 0) throw new Exception("mcp-check failed: " + mcpErr + " / " + mcpOut);
                }
                AssetCleanMcpServer.Stop(remember: false);

                var mcpObj = AssetCleanJson.ParseObject(mcpOut);
                if (AssetCleanJson.Bool(mcpObj, "isError", true))
                    throw new Exception("MCP get_studio_info returned isError=true: " + mcpOut);
                var toolsList = AssetCleanJson.AsList(mcpObj.ContainsKey("tools") ? mcpObj["tools"] : null) ?? new List<object>();
                var toolSet = new HashSet<string>();
                foreach (object tObj in toolsList)
                {
                    if (tObj != null) toolSet.Add(tObj.ToString());
                }
                string[] expectedTools =
                {
                    "get_studio_info", "list_prefabs", "preview_psd", "import_psd",
                    "import_package", "export_skin_psd", "check_skin_psd", "apply_skin_psd",
                };
                foreach (string reqTool in expectedTools)
                {
                    if (!toolSet.Contains(reqTool))
                        throw new Exception("Missing MCP tool in tools/list: " + reqTool);
                }

                report["ok"] = true;
                report["prefabPath"] = prefabPath;
                report["prefabGuid"] = guid2;
                report["applySkinStatus"] = AssetCleanJson.Str(applySkin, "status");
                report["browserPrefabCount"] = browserPrefabs.Length;
                report["mcpCheck"] = mcpObj;
            }
            catch (Exception ex)
            {
                report["ok"] = false;
                report["error"] = ex.ToString();
                UnityEngine.Debug.LogError("[AssetCleanBatchE2E] FAILED: " + ex);
            }
            finally
            {
                Directory.CreateDirectory(Path.GetDirectoryName(reportPath));
                File.WriteAllText(reportPath, AssetCleanJson.Stringify(report, true), AssetCleanJson.Utf8NoBom);
                EditorApplication.Exit(AssetCleanJson.Bool(report, "ok", false) ? 0 : 1);
            }
        }

        private static void CopyRecursive(string srcDir, string dstDir)
        {
            Directory.CreateDirectory(dstDir);
            foreach (string file in Directory.GetFiles(srcDir))
                File.Copy(file, Path.Combine(dstDir, Path.GetFileName(file)), true);
            foreach (string sub in Directory.GetDirectories(srcDir))
                CopyRecursive(sub, Path.Combine(dstDir, Path.GetFileName(sub)));
        }
    }
}
