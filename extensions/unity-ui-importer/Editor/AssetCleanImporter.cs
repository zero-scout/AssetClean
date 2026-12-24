using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using TMPro;
using UnityEditor;
using UnityEditor.Events;
using UnityEngine;
using UnityEngine.UI;
using AssetClean.UI;

namespace AssetClean.UI.Editor
{
    public static class AssetCleanImporter
    {
        public static Dictionary<string, object> PreviewPsd(string psdPath, string name = null, bool keepHidden = false, string rulesFile = null, bool useRulesFile = true, Dictionary<string, object> layerNames = null, int limit = 300)
        {
            var args = new List<string> { "preview-psd", "--psd", Path.GetFullPath(psdPath), "--limit", limit.ToString(CultureInfo.InvariantCulture) };
            if (!string.IsNullOrEmpty(name)) { args.Add("--name"); args.Add(name); }
            if (keepHidden) args.Add("--keep-hidden");
            if (!useRulesFile) args.Add("--no-rules");
            else if (!string.IsNullOrEmpty(rulesFile)) { args.Add("--rules"); args.Add(Path.GetFullPath(rulesFile)); }
            string tmpLayerNames = null;
            if (layerNames != null && layerNames.Count > 0)
            {
                tmpLayerNames = Path.Combine(Path.GetTempPath(), "ac-unity-layers-" + Guid.NewGuid().ToString("N") + ".json");
                File.WriteAllText(tmpLayerNames, AssetCleanJson.Stringify(layerNames), AssetCleanJson.Utf8NoBom);
                args.Add("--layer-names-file");
                args.Add(tmpLayerNames);
            }
            try
            {
                return AssetCleanPsdBridge.RunBridge(args.ToArray());
            }
            finally
            {
                if (tmpLayerNames != null && File.Exists(tmpLayerNames)) File.Delete(tmpLayerNames);
            }
        }

        public static Dictionary<string, object> ImportPsd(string psdPath, string name = null, bool keepHidden = false, string rulesFile = null, bool useRulesFile = true, Dictionary<string, object> layerNames = null, bool useTmp = false)
        {
            string tempOut = Path.Combine(Path.GetTempPath(), "ac-unity-psd-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempOut);
            string tmpLayerNames = null;
            try
            {
                var args = new List<string> { "psd-to-package", "--psd", Path.GetFullPath(psdPath), "--out-dir", tempOut };
                if (!string.IsNullOrEmpty(name)) { args.Add("--name"); args.Add(name); }
                if (keepHidden) args.Add("--keep-hidden");
                if (!useRulesFile) args.Add("--no-rules");
                else if (!string.IsNullOrEmpty(rulesFile)) { args.Add("--rules"); args.Add(Path.GetFullPath(rulesFile)); }
                if (layerNames != null && layerNames.Count > 0)
                {
                    tmpLayerNames = Path.Combine(Path.GetTempPath(), "ac-unity-layers-" + Guid.NewGuid().ToString("N") + ".json");
                    File.WriteAllText(tmpLayerNames, AssetCleanJson.Stringify(layerNames), AssetCleanJson.Utf8NoBom);
                    args.Add("--layer-names-file");
                    args.Add(tmpLayerNames);
                }

                var bridgeRes = AssetCleanPsdBridge.RunBridge(args.ToArray());
                var report = ImportPackage(tempOut, useTmp);
                report["psdPath"] = AssetCleanJson.Str(bridgeRes, "psdPath", psdPath);
                if (bridgeRes.TryGetValue("stats", out object statsObj)) report["convertStats"] = statsObj;
                return report;
            }
            finally
            {
                if (tmpLayerNames != null && File.Exists(tmpLayerNames)) File.Delete(tmpLayerNames);
                if (Directory.Exists(tempOut)) Directory.Delete(tempOut, true);
            }
        }

        /// <summary>
        /// 在后台线程执行 Node psd-bridge 解析并在主线程通过 EditorApplication.update 展示进度条、完成后生成 Prefab（AUDIT-UX-09）。
        /// </summary>
        public static void ImportPsdAsync(
            string psdPath,
            Action<Dictionary<string, object>> onComplete,
            Action<Exception> onError,
            string name = null,
            bool keepHidden = false,
            string rulesFile = null,
            bool useRulesFile = true,
            Dictionary<string, object> layerNames = null,
            bool useTmp = false)
        {
            string tempOut = Path.Combine(Path.GetTempPath(), "ac-unity-psd-" + Guid.NewGuid().ToString("N"));
            string tmpLayerNames = null;
            Task<Dictionary<string, object>> bridgeTask;
            try
            {
                Directory.CreateDirectory(tempOut);
                var args = new List<string> { "psd-to-package", "--psd", Path.GetFullPath(psdPath), "--out-dir", tempOut };
                if (!string.IsNullOrEmpty(name)) { args.Add("--name"); args.Add(name); }
                if (keepHidden) args.Add("--keep-hidden");
                if (!useRulesFile) args.Add("--no-rules");
                else if (!string.IsNullOrEmpty(rulesFile)) { args.Add("--rules"); args.Add(Path.GetFullPath(rulesFile)); }
                if (layerNames != null && layerNames.Count > 0)
                {
                    tmpLayerNames = Path.Combine(Path.GetTempPath(), "ac-unity-layers-" + Guid.NewGuid().ToString("N") + ".json");
                    File.WriteAllText(tmpLayerNames, AssetCleanJson.Stringify(layerNames), AssetCleanJson.Utf8NoBom);
                    args.Add("--layer-names-file");
                    args.Add(tmpLayerNames);
                }
                bridgeTask = AssetCleanPsdBridge.RunBridgeAsync(args.ToArray());
            }
            catch (Exception ex)
            {
                if (tmpLayerNames != null && File.Exists(tmpLayerNames)) File.Delete(tmpLayerNames);
                if (Directory.Exists(tempOut)) Directory.Delete(tempOut, true);
                onError?.Invoke(ex);
                return;
            }

            double startTime = EditorApplication.timeSinceStartup;
            EditorApplication.CallbackFunction poll = null;
            poll = () =>
            {
                if (!bridgeTask.IsCompleted)
                {
                    float elapsed = (float)(EditorApplication.timeSinceStartup - startTime);
                    float progress = Mathf.Min(0.85f, 0.1f + elapsed * 0.08f);
                    EditorUtility.DisplayProgressBar("AssetClean UI", "正在后台解析 PSD 图层与样式…", progress);
                    return;
                }

                EditorApplication.update -= poll;
                try
                {
                    if (bridgeTask.IsFaulted)
                    {
                        Exception inner = bridgeTask.Exception != null ? bridgeTask.Exception.GetBaseException() : new InvalidOperationException("PSD 解析失败");
                        throw inner;
                    }
                    EditorUtility.DisplayProgressBar("AssetClean UI", "正在生成 UGUI Prefab 与切图…", 0.92f);
                    var bridgeRes = bridgeTask.Result;
                    var report = ImportPackage(tempOut, useTmp);
                    report["psdPath"] = AssetCleanJson.Str(bridgeRes, "psdPath", psdPath);
                    if (bridgeRes.TryGetValue("stats", out object statsObj)) report["convertStats"] = statsObj;
                    onComplete?.Invoke(report);
                }
                catch (Exception ex)
                {
                    onError?.Invoke(ex);
                }
                finally
                {
                    EditorUtility.ClearProgressBar();
                    if (tmpLayerNames != null && File.Exists(tmpLayerNames)) File.Delete(tmpLayerNames);
                    if (Directory.Exists(tempOut)) Directory.Delete(tempOut, true);
                }
            };
            EditorApplication.update += poll;
        }

        public static Dictionary<string, object> ImportPackage(string packageDirOrZip, bool useTmp = false)
        {
            string resolved = Path.GetFullPath(packageDirOrZip);
            if (!File.Exists(resolved) && !Directory.Exists(resolved))
                throw new FileNotFoundException("找不到项目包路径：" + resolved);

            string pkgDir = resolved;
            string tempExtract = null;
            if (File.Exists(resolved) && resolved.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            {
                tempExtract = Path.Combine(Path.GetTempPath(), "ac-unity-pkg-" + Guid.NewGuid().ToString("N"));
                AssetCleanPsdBridge.ExtractZipSafe(resolved, tempExtract);
                pkgDir = tempExtract;
            }

            try
            {
                string uiirFile = FindUiirFile(pkgDir);
                if (uiirFile == null) throw new InvalidOperationException("项目包中未找到 uiir.json：" + pkgDir);
                string pkgRoot = Path.GetDirectoryName(uiirFile);
                if (Path.GetFileName(pkgRoot) == ".assetclean") pkgRoot = Directory.GetParent(pkgRoot).FullName;

                var uiir = AssetCleanJson.ParseObject(File.ReadAllText(uiirFile, Encoding.UTF8));
                if (AssetCleanJson.Str(uiir, "format") != "cocos-ui-studio/uiir")
                    throw new InvalidOperationException("不支持的 uiir 格式");

                string projName = SafeName(AssetCleanJson.Str(uiir, "name", "AssetCleanUI"));
                string destRoot = "Assets/AssetCleanUI/" + projName;
                string spritesRoot = destRoot + "/Sprites";
                EnsureFolder(destRoot);
                EnsureFolder(spritesRoot);

                var canvasDict = AssetCleanJson.AsDict(uiir.ContainsKey("canvas") ? uiir["canvas"] : null) ?? new Dictionary<string, object>();
                float canvasW = (float)AssetCleanJson.Num(canvasDict, "width", 1280);
                float canvasH = (float)AssetCleanJson.Num(canvasDict, "height", 720);

                var assetsList = AssetCleanJson.AsList(uiir.ContainsKey("assets") ? uiir["assets"] : null) ?? new List<object>();
                var spritesById = new Dictionary<string, Sprite>();
                var assetReports = new List<object>();
                var warnings = new List<string>();

                foreach (object aObj in assetsList)
                {
                    var asset = AssetCleanJson.AsDict(aObj);
                    if (asset == null) continue;
                    string aId = AssetCleanJson.Str(asset, "id");
                    string kind = AssetCleanJson.Str(asset, "kind", "image");
                    string relPath = AssetCleanJson.Str(asset, "relativePath").Replace('\\', '/');
                    if (string.IsNullOrEmpty(aId) || string.IsNullOrEmpty(relPath)) continue;
                    if (!IsAllowedPackageAssetPath(relPath))
                    {
                        throw new InvalidOperationException("项目包包含不安全的资源路径或文件类型（仅允许 assets/*.png 与 .fnt）：" + relPath);
                    }
                    string texPath = AssetCleanJson.Str(asset, "texturePath").Replace('\\', '/');
                    if (!string.IsNullOrEmpty(texPath) && (!IsAllowedPackageAssetPath(texPath) || !texPath.EndsWith(".png", StringComparison.OrdinalIgnoreCase)))
                    {
                        throw new InvalidOperationException("项目包位图字体贴图路径不合法：" + texPath);
                    }
                    if (kind == "bitmap-font") continue;
                    if (!relPath.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidOperationException("图片资源必须是 .png 文件：" + relPath);
                    }

                    string srcFile = FindAssetFile(pkgRoot, relPath);
                    if (srcFile == null || !File.Exists(srcFile))
                    {
                        warnings.Add("找不到资源文件：" + relPath);
                        continue;
                    }

                    string fileName = Path.GetFileName(relPath);
                    string targetAssetPath = spritesRoot + "/" + fileName;
                    bool existed = File.Exists(targetAssetPath);
                    string beforeHash = existed ? Sha256File(targetAssetPath) : null;
                    string nextHash = Sha256File(srcFile);
                    if (!existed || beforeHash != nextHash)
                    {
                        File.Copy(srcFile, targetAssetPath, true);
                        AssetDatabase.ImportAsset(targetAssetPath, ImportAssetOptions.ForceSynchronousImport);
                    }

                    Vector4 border = Vector4.zero;
                    if (asset.TryGetValue("slice", out object sliceObj) && AssetCleanJson.AsDict(sliceObj) != null)
                    {
                        var sl = AssetCleanJson.AsDict(sliceObj);
                        border = new Vector4(
                            (float)AssetCleanJson.Num(sl, "left", 0),
                            (float)AssetCleanJson.Num(sl, "bottom", 0),
                            (float)AssetCleanJson.Num(sl, "right", 0),
                            (float)AssetCleanJson.Num(sl, "top", 0)
                        );
                    }

                    TextureImporter ti = AssetImporter.GetAtPath(targetAssetPath) as TextureImporter;
                    if (ti != null)
                    {
                        bool changed = ti.textureType != TextureImporterType.Sprite
                            || ti.spriteImportMode != SpriteImportMode.Single
                            || ti.spriteBorder != border
                            || !ti.alphaIsTransparency
                            || ti.mipmapEnabled;
                        if (changed)
                        {
                            ti.textureType = TextureImporterType.Sprite;
                            ti.spriteImportMode = SpriteImportMode.Single;
                            ti.spritePixelsPerUnit = 100f;
                            ti.spriteBorder = border;
                            ti.alphaIsTransparency = true;
                            ti.mipmapEnabled = false;
                            ti.SaveAndReimport();
                        }
                    }

                    Sprite sp = AssetDatabase.LoadAssetAtPath<Sprite>(targetAssetPath);
                    if (sp != null) spritesById[aId] = sp;
                    assetReports.Add(new Dictionary<string, object>
                    {
                        { "id", aId },
                        { "path", targetAssetPath },
                        { "status", !existed ? "created" : (beforeHash != nextHash ? "updated" : "unchanged") },
                    });
                }

                string prefabAssetPath = destRoot + "/" + projName + ".prefab";
                string previousGuid = AssetDatabase.AssetPathToGUID(prefabAssetPath);
                bool isUpdate = File.Exists(prefabAssetPath);

                GameObject rootObj = isUpdate
                    ? PrefabUtility.LoadPrefabContents(prefabAssetPath)
                    : new GameObject(projName);

                var existingById = new Dictionary<string, GameObject>();
                var existingByName = new Dictionary<string, GameObject>();
                var existingUserComponentsRemoved = 0;
                if (isUpdate)
                {
                    foreach (AssetCleanNodeTag t in rootObj.GetComponentsInChildren<AssetCleanNodeTag>(true))
                    {
                        if (!string.IsNullOrEmpty(t.nodeId) && !existingById.ContainsKey(t.nodeId))
                            existingById[t.nodeId] = t.gameObject;
                    }
                    foreach (Transform tf in rootObj.GetComponentsInChildren<Transform>(true))
                    {
                        if (!existingByName.ContainsKey(tf.name)) existingByName[tf.name] = tf.gameObject;
                    }
                }

                var logger = rootObj.GetComponent<AssetCleanActionLogger>();
                if (logger == null) logger = rootObj.AddComponent<AssetCleanActionLogger>();

                var ctx = new BuildContext
                {
                    canvasW = canvasW,
                    canvasH = canvasH,
                    spritesById = spritesById,
                    existingById = existingById,
                    existingByName = existingByName,
                    logger = logger,
                    useTmp = useTmp,
                };

                var rootUiNode = AssetCleanJson.AsDict(uiir.ContainsKey("root") ? uiir["root"] : null);
                if (rootUiNode == null) throw new InvalidOperationException("uiir.json 缺少 root 节点");

                ApplyNodeRecursive(rootObj, rootUiNode, null, Vector2.zero, ctx, isRoot: true);

                PrefabUtility.SaveAsPrefabAsset(rootObj, prefabAssetPath, out bool saved);
                if (isUpdate) PrefabUtility.UnloadPrefabContents(rootObj);
                else UnityEngine.Object.DestroyImmediate(rootObj);

                if (!saved) throw new InvalidOperationException("PrefabUtility.SaveAsPrefabAsset 保存失败：" + prefabAssetPath);

                string finalGuid = AssetDatabase.AssetPathToGUID(prefabAssetPath);
                return new Dictionary<string, object>
                {
                    { "status", warnings.Count > 0 ? "completed-with-warnings" : "completed" },
                    { "mode", isUpdate ? "update" : "create" },
                    { "destinationRoot", destRoot },
                    {
                        "prefab", new Dictionary<string, object>
                        {
                            { "path", prefabAssetPath },
                            { "guid", finalGuid },
                            { "previousGuid", string.IsNullOrEmpty(previousGuid) ? null : previousGuid },
                            { "sameUuid", !isUpdate || previousGuid == finalGuid },
                        }
                    },
                    { "assets", assetReports },
                    {
                        "counters", new Dictionary<string, object>
                        {
                            { "nodesCreated", ctx.nodesCreated },
                            { "nodesUpdated", ctx.nodesUpdated },
                            { "userNodesPreserved", ctx.userNodesPreserved },
                            { "userComponentsRemoved", existingUserComponentsRemoved },
                        }
                    },
                    { "warnings", warnings },
                };
            }
            finally
            {
                if (tempExtract != null && Directory.Exists(tempExtract)) Directory.Delete(tempExtract, true);
            }
        }

        private class BuildContext
        {
            public float canvasW;
            public float canvasH;
            public Dictionary<string, Sprite> spritesById;
            public Dictionary<string, GameObject> existingById;
            public Dictionary<string, GameObject> existingByName;
            public AssetCleanActionLogger logger;
            public bool useTmp;
            public int nodesCreated;
            public int nodesUpdated;
            public int userNodesPreserved;
        }

        private static GameObject ApplyNodeRecursive(
            GameObject existingTarget,
            Dictionary<string, object> uiNode,
            Transform parentTf,
            Vector2 parentGlobalCenter,
            BuildContext ctx,
            bool isRoot)
        {
            string nodeId = AssetCleanJson.Str(uiNode, "id");
            string nodeName = AssetCleanJson.Str(uiNode, "name", nodeId);
            string kind = AssetCleanJson.Str(uiNode, "kind", "container");
            bool visible = !uiNode.ContainsKey("visible") || AssetCleanJson.Bool(uiNode, "visible", true);
            float opacity = Mathf.Clamp01((float)AssetCleanJson.Num(uiNode, "opacity", 1.0));

            var frame = AssetCleanJson.AsDict(uiNode.ContainsKey("frame") ? uiNode["frame"] : null) ?? new Dictionary<string, object>();
            float fx = (float)AssetCleanJson.Num(frame, "x", 0);
            float fy = (float)AssetCleanJson.Num(frame, "y", 0);
            float fw = Mathf.Max(0f, (float)AssetCleanJson.Num(frame, "width", isRoot ? ctx.canvasW : 100f));
            float fh = Mathf.Max(0f, (float)AssetCleanJson.Num(frame, "height", isRoot ? ctx.canvasH : 100f));

            Vector2 gCenter = isRoot
                ? Vector2.zero
                : new Vector2(fx + fw * 0.5f - ctx.canvasW * 0.5f, ctx.canvasH * 0.5f - fy - fh * 0.5f);
            Vector2 localPos = isRoot ? Vector2.zero : (gCenter - parentGlobalCenter);

            GameObject go = existingTarget;
            bool updatedExisting = false;
            if (go == null)
            {
                if (ctx.existingById.TryGetValue(nodeId, out GameObject byId)) { go = byId; updatedExisting = true; }
                else if (ctx.existingByName.TryGetValue(nodeName, out GameObject byName)) { go = byName; updatedExisting = true; }
            }
            else
            {
                updatedExisting = true;
            }

            if (go == null)
            {
                go = new GameObject(nodeName);
                ctx.nodesCreated += 1;
            }
            else
            {
                go.name = nodeName;
                if (updatedExisting) ctx.nodesUpdated += 1;
            }

            go.layer = 5; // UI
            go.SetActive(visible);

            RectTransform rt = go.GetComponent<RectTransform>();
            if (rt == null) rt = go.AddComponent<RectTransform>();
            if (parentTf != null && rt.parent != parentTf) rt.SetParent(parentTf, false);
            rt.anchorMin = new Vector2(0.5f, 0.5f);
            rt.anchorMax = new Vector2(0.5f, 0.5f);
            rt.pivot = new Vector2(0.5f, 0.5f);
            rt.localScale = Vector3.one;
            rt.anchoredPosition = localPos;
            rt.sizeDelta = new Vector2(fw, fh);

            // Preserve user-added components; only ensure/update managed UGUI components listed below
            var tag = go.GetComponent<AssetCleanNodeTag>();
            if (tag == null) tag = go.AddComponent<AssetCleanNodeTag>();
            var prevManaged = new HashSet<string>(tag.managedComponentTypes ?? new string[0]);
            var nextManaged = new List<string> { "UnityEngine.RectTransform", "AssetClean.UI.AssetCleanNodeTag" };
            if (isRoot) nextManaged.Add("AssetClean.UI.AssetCleanActionLogger");

            // Opacity via CanvasGroup
            CanvasGroup cg = go.GetComponent<CanvasGroup>();
            if (opacity < 0.999f)
            {
                if (cg == null) cg = go.AddComponent<CanvasGroup>();
                cg.alpha = opacity;
                nextManaged.Add(typeof(CanvasGroup).FullName);
            }
            else if (cg != null && prevManaged.Contains(typeof(CanvasGroup).FullName))
            {
                UnityEngine.Object.DestroyImmediate(cg);
            }

            string assetId = AssetCleanJson.Str(uiNode, "assetId");
            Sprite sprite = !string.IsNullOrEmpty(assetId) && ctx.spritesById.ContainsKey(assetId) ? ctx.spritesById[assetId] : null;
            var btnStates = AssetCleanJson.AsDict(uiNode.ContainsKey("buttonStates") ? uiNode["buttonStates"] : null);
            var textStyle = AssetCleanJson.AsDict(uiNode.ContainsKey("textStyle") ? uiNode["textStyle"] : null);
            string textStr = AssetCleanJson.Str(uiNode, "text");

            if (kind == "image" || kind == "button")
            {
                Image img = GetOrAddComponent<Image>(go);
                img.sprite = sprite;
                img.color = sprite != null ? Color.white : new Color(1, 1, 1, 0);
                img.type = sprite != null && sprite.border != Vector4.zero ? Image.Type.Sliced : Image.Type.Simple;
                img.raycastTarget = kind == "button";
                nextManaged.Add(typeof(Image).FullName);

                if (kind == "button")
                {
                    Button btn = GetOrAddComponent<Button>(go);
                    btn.targetGraphic = img;
                    Sprite pSp = btnStates != null && ctx.spritesById.TryGetValue(AssetCleanJson.Str(btnStates, "pressedAssetId"), out Sprite ps) ? ps : null;
                    Sprite hSp = btnStates != null && ctx.spritesById.TryGetValue(AssetCleanJson.Str(btnStates, "hoverAssetId"), out Sprite hs) ? hs : null;
                    Sprite dSp = btnStates != null && ctx.spritesById.TryGetValue(AssetCleanJson.Str(btnStates, "disabledAssetId"), out Sprite ds) ? ds : null;
                    if (sprite != null && (pSp != null || hSp != null || dSp != null))
                    {
                        btn.transition = Selectable.Transition.SpriteSwap;
                        var st = btn.spriteState;
                        st.pressedSprite = pSp;
                        st.highlightedSprite = hSp;
                        st.disabledSprite = dSp;
                        btn.spriteState = st;
                    }
                    else
                    {
                        btn.transition = Selectable.Transition.ColorTint;
                    }

                    bool hasLoggerListener = false;
                    int count = btn.onClick.GetPersistentEventCount();
                    for (int idx = 0; idx < count; idx++)
                    {
                        if (btn.onClick.GetPersistentTarget(idx) == ctx.logger && btn.onClick.GetPersistentMethodName(idx) == "OnButtonClick")
                        {
                            hasLoggerListener = true;
                            break;
                        }
                    }
                    if (!hasLoggerListener)
                    {
                        UnityEventTools.AddStringPersistentListener(btn.onClick, ctx.logger.OnButtonClick, nodeId);
                    }
                    nextManaged.Add(typeof(Button).FullName);
                }
            }
            else if (kind == "text")
            {
                if (ctx.useTmp)
                {
                    TextMeshProUGUI tmp = GetOrAddComponent<TextMeshProUGUI>(go);
                    ApplyTmpStyle(tmp, textStr, textStyle);
                    nextManaged.Add(typeof(TextMeshProUGUI).FullName);
                }
                else
                {
                    Text lbl = GetOrAddComponent<Text>(go);
                    ApplyLegacyTextStyle(lbl, textStr, textStyle);
                    nextManaged.Add(typeof(Text).FullName);
                }
                ApplyTextEffects(go, textStyle, prevManaged, nextManaged);
            }

            // Clean up previously managed UGUI components no longer needed after semantic kind switch
            var nextSet = new HashSet<string>(nextManaged);
            foreach (string oldType in prevManaged)
            {
                if (nextSet.Contains(oldType)) continue;
                foreach (Component c in go.GetComponents<Component>())
                {
                    if (c != null && c.GetType().FullName == oldType) UnityEngine.Object.DestroyImmediate(c);
                }
            }

            tag.nodeId = nodeId;
            tag.managedRoot = isRoot;
            tag.managedComponentTypes = nextManaged.ToArray();

            // Count preserved user child GameObjects (no AssetCleanNodeTag) before processing UIIR children
            var userChildren = new List<Transform>();
            for (int c = 0; c < go.transform.childCount; c++)
            {
                Transform childTf = go.transform.GetChild(c);
                if (childTf.GetComponent<AssetCleanNodeTag>() == null && !(kind == "button" && childTf.name == "Label"))
                {
                    userChildren.Add(childTf);
                }
            }
            ctx.userNodesPreserved += userChildren.Count;

            if (kind == "button" && !string.IsNullOrEmpty(textStr))
            {
                Transform existingLbl = go.transform.Find("Label");
                GameObject lblGo = existingLbl != null ? existingLbl.gameObject : new GameObject("Label");
                lblGo.layer = 5;
                RectTransform lrt = GetOrAddComponent<RectTransform>(lblGo);
                if (lrt.parent != go.transform) lrt.SetParent(go.transform, false);
                lrt.anchorMin = Vector2.zero;
                lrt.anchorMax = Vector2.one;
                lrt.offsetMin = Vector2.zero;
                lrt.offsetMax = Vector2.zero;
                lrt.localScale = Vector3.one;
                if (ctx.useTmp)
                {
                    TextMeshProUGUI tmp = GetOrAddComponent<TextMeshProUGUI>(lblGo);
                    ApplyTmpStyle(tmp, textStr, textStyle, centerDefault: true);
                }
                else
                {
                    Text lbl = GetOrAddComponent<Text>(lblGo);
                    ApplyLegacyTextStyle(lbl, textStr, textStyle, centerDefault: true);
                }
                AssetCleanNodeTag lblTag = GetOrAddComponent<AssetCleanNodeTag>(lblGo);
                lblTag.nodeId = nodeId + ":btnlbl";
                lblTag.managedComponentTypes = new[] { "UnityEngine.RectTransform", "AssetClean.UI.AssetCleanNodeTag", ctx.useTmp ? typeof(TextMeshProUGUI).FullName : typeof(Text).FullName };
            }

            var childrenList = AssetCleanJson.AsList(uiNode.ContainsKey("children") ? uiNode["children"] : null) ?? new List<object>();
            for (int idx = 0; idx < childrenList.Count; idx++)
            {
                var childDict = AssetCleanJson.AsDict(childrenList[idx]);
                if (childDict == null) continue;
                GameObject childGo = ApplyNodeRecursive(null, childDict, go.transform, gCenter, ctx, isRoot: false);
                childGo.transform.SetSiblingIndex(idx);
            }

            return go;
        }

        private static void ApplyLegacyTextStyle(Text lbl, string textVal, Dictionary<string, object> style, bool centerDefault = false)
        {
            Font font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            if (font == null) font = Resources.GetBuiltinResource<Font>("Arial.ttf");
            if (font != null) lbl.font = font;
            lbl.text = textVal ?? string.Empty;
            lbl.raycastTarget = false;
            int fontSize = Mathf.Max(8, (int)Math.Round(AssetCleanJson.Num(style, "fontSize", 24)));
            lbl.fontSize = fontSize;
            lbl.color = ParseHexColor(AssetCleanJson.Str(style, "color", "#ffffff"));
            bool bold = AssetCleanJson.Bool(style, "bold", false);
            bool italic = AssetCleanJson.Bool(style, "italic", false);
            lbl.fontStyle = bold && italic ? FontStyle.BoldAndItalic : bold ? FontStyle.Bold : italic ? FontStyle.Italic : FontStyle.Normal;
            string h = AssetCleanJson.Str(style, "horizontalAlign", centerDefault ? "center" : "center");
            string v = AssetCleanJson.Str(style, "verticalAlign", centerDefault ? "center" : "center");
            lbl.alignment = ToTextAnchor(h, v);
        }

        private static void ApplyTmpStyle(TextMeshProUGUI tmp, string textVal, Dictionary<string, object> style, bool centerDefault = false)
        {
            if (TMP_Settings.defaultFontAsset != null) tmp.font = TMP_Settings.defaultFontAsset;
            tmp.text = textVal ?? string.Empty;
            tmp.raycastTarget = false;
            tmp.fontSize = Mathf.Max(8f, (float)AssetCleanJson.Num(style, "fontSize", 24));
            tmp.color = ParseHexColor(AssetCleanJson.Str(style, "color", "#ffffff"));
            bool bold = AssetCleanJson.Bool(style, "bold", false);
            bool italic = AssetCleanJson.Bool(style, "italic", false);
            FontStyles fs = FontStyles.Normal;
            if (bold) fs |= FontStyles.Bold;
            if (italic) fs |= FontStyles.Italic;
            tmp.fontStyle = fs;
            string h = AssetCleanJson.Str(style, "horizontalAlign", centerDefault ? "center" : "center");
            string v = AssetCleanJson.Str(style, "verticalAlign", centerDefault ? "center" : "center");
            tmp.alignment = ToTmpAlignment(h, v);
        }

        private static void ApplyTextEffects(GameObject go, Dictionary<string, object> style, HashSet<string> prevManaged, List<string> nextManaged)
        {
            var outlineDict = AssetCleanJson.AsDict(style != null && style.ContainsKey("outline") ? style["outline"] : null);
            Outline outComp = go.GetComponent<Outline>();
            if (outlineDict != null && AssetCleanJson.Num(outlineDict, "width", 0) > 0)
            {
                if (outComp == null) outComp = go.AddComponent<Outline>();
                float w = (float)AssetCleanJson.Num(outlineDict, "width", 1);
                outComp.effectColor = ParseHexColor(AssetCleanJson.Str(outlineDict, "color", "#000000"));
                outComp.effectDistance = new Vector2(w, -w);
                nextManaged.Add(typeof(Outline).FullName);
            }
            else if (outComp != null && prevManaged.Contains(typeof(Outline).FullName))
            {
                UnityEngine.Object.DestroyImmediate(outComp);
            }

            var shadowDict = AssetCleanJson.AsDict(style != null && style.ContainsKey("shadow") ? style["shadow"] : null);
            Shadow shComp = null;
            foreach (Shadow s in go.GetComponents<Shadow>())
            {
                if (s.GetType() == typeof(Shadow)) { shComp = s; break; }
            }
            if (shadowDict != null)
            {
                if (shComp == null) shComp = go.AddComponent<Shadow>();
                shComp.effectColor = ParseHexColor(AssetCleanJson.Str(shadowDict, "color", "#000000"));
                shComp.effectDistance = new Vector2((float)AssetCleanJson.Num(shadowDict, "offsetX", 2), -(float)AssetCleanJson.Num(shadowDict, "offsetY", 2));
                nextManaged.Add(typeof(Shadow).FullName);
            }
            else if (shComp != null && prevManaged.Contains(typeof(Shadow).FullName))
            {
                UnityEngine.Object.DestroyImmediate(shComp);
            }
        }

        private static T GetOrAddComponent<T>(GameObject go) where T : Component
        {
            // UnityEngine.Object overrides == / != for destroyed/missing wrappers; C# ?? bypasses that check.
            T comp = go.GetComponent<T>();
            return comp != null ? comp : go.AddComponent<T>();
        }

        private static TextAnchor ToTextAnchor(string h, string v)
        {
            int col = h == "left" ? 0 : h == "right" ? 2 : 1;
            int row = v == "top" ? 0 : v == "bottom" ? 2 : 1;
            return (TextAnchor)(row * 3 + col);
        }

        private static TextAlignmentOptions ToTmpAlignment(string h, string v)
        {
            if (v == "top") return h == "left" ? TextAlignmentOptions.TopLeft : h == "right" ? TextAlignmentOptions.TopRight : TextAlignmentOptions.Top;
            if (v == "bottom") return h == "left" ? TextAlignmentOptions.BottomLeft : h == "right" ? TextAlignmentOptions.BottomRight : TextAlignmentOptions.Bottom;
            return h == "left" ? TextAlignmentOptions.Left : h == "right" ? TextAlignmentOptions.Right : TextAlignmentOptions.Center;
        }

        private static Color ParseHexColor(string hex)
        {
            if (ColorUtility.TryParseHtmlString(hex, out Color c)) return c;
            return Color.white;
        }

        private static string FindUiirFile(string root)
        {
            string direct = Path.Combine(root, "uiir.json");
            if (File.Exists(direct)) return direct;
            string dotAc = Path.Combine(root, ".assetclean", "uiir.json");
            if (File.Exists(dotAc)) return dotAc;
            foreach (string sub in Directory.GetDirectories(root))
            {
                string nested = Path.Combine(sub, "uiir.json");
                if (File.Exists(nested)) return nested;
            }
            return null;
        }

        public static bool IsAllowedPackageAssetPath(string relPath)
        {
            string norm = (relPath ?? string.Empty).Replace('\\', '/').Trim();
            if (!norm.StartsWith("assets/", StringComparison.Ordinal) || norm.Contains("..") || norm.Contains(":"))
            {
                return false;
            }
            string[] parts = norm.Split('/');
            // The PSD exporter places BMFont descriptors and their PNG atlas in assets/fonts/.
            if (parts.Length != 2 && !(parts.Length == 3 && parts[1] == "fonts")) return false;
            string file = parts[parts.Length - 1];
            if (string.IsNullOrWhiteSpace(file) || file.StartsWith(".", StringComparison.Ordinal) || file != file.Trim())
            {
                return false;
            }
            return file.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
                || file.EndsWith(".fnt", StringComparison.OrdinalIgnoreCase);
        }

        private static string FindAssetFile(string pkgRoot, string relPath)
        {
            if (!IsAllowedPackageAssetPath(relPath)) return null;
            string rootPrefix = Path.GetFullPath(pkgRoot).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string norm = relPath.Replace('/', Path.DirectorySeparatorChar);
            string p1 = Path.GetFullPath(Path.Combine(pkgRoot, norm));
            if (p1.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase) && File.Exists(p1)) return p1;
            string p2 = Path.GetFullPath(Path.Combine(pkgRoot, ".assetclean", norm));
            if (p2.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase) && File.Exists(p2)) return p2;
            string baseName = Path.GetFileName(norm);
            foreach (string candidate in Directory.GetFiles(pkgRoot, baseName, SearchOption.AllDirectories))
            {
                string full = Path.GetFullPath(candidate);
                if (full.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase)) return full;
            }
            return null;
        }

        private static void EnsureFolder(string assetFolderPath)
        {
            string[] parts = assetFolderPath.Split('/');
            string cur = parts[0];
            for (int i = 1; i < parts.Length; i++)
            {
                string next = cur + "/" + parts[i];
                if (!AssetDatabase.IsValidFolder(next)) AssetDatabase.CreateFolder(cur, parts[i]);
                cur = next;
            }
        }

        public static string SafeName(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "AssetCleanUI";
            var sb = new StringBuilder();
            foreach (char c in raw.Trim())
            {
                if (Array.IndexOf(Path.GetInvalidFileNameChars(), c) >= 0) sb.Append('-');
                else sb.Append(c);
            }
            string s = sb.ToString().Trim('.', '-', ' ');
            return string.IsNullOrEmpty(s) ? "AssetCleanUI" : s;
        }

        internal static string Sha256File(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(fs);
                var sb = new StringBuilder(64);
                foreach (byte b in hash) sb.Append(b.ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }
    }
}
