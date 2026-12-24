using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.UI;
using AssetClean.UI;

namespace AssetClean.UI.Editor
{
    public static class AssetCleanSkin
    {
        public static Dictionary<string, object> ExportSkinPsd(string prefabAssetPathOrGuid, string outputParentDir = null)
        {
            string assetPath = prefabAssetPathOrGuid;
            if (!assetPath.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
            {
                string byGuid = AssetDatabase.GUIDToAssetPath(prefabAssetPathOrGuid);
                if (!string.IsNullOrEmpty(byGuid)) assetPath = byGuid;
            }
            GameObject prefab = AssetDatabase.LoadAssetAtPath<GameObject>(assetPath);
            if (prefab == null) throw new FileNotFoundException("找不到 Unity Prefab：" + prefabAssetPathOrGuid);

            string prefabGuid = AssetDatabase.AssetPathToGUID(assetPath);
            string prefabName = prefab.name;
            string parentDir = string.IsNullOrEmpty(outputParentDir) ? Path.GetFullPath("Skin") : Path.GetFullPath(outputParentDir);
            Directory.CreateDirectory(parentDir);

            string templateDir = Path.Combine(parentDir, prefabName + "_换皮");
            int suffix = 2;
            while (Directory.Exists(templateDir))
            {
                templateDir = Path.Combine(parentDir, prefabName + "_换皮_" + (suffix++));
            }
            string imagesDir = Path.Combine(templateDir, "images");
            Directory.CreateDirectory(imagesDir);

            RectTransform rootRt = prefab.GetComponent<RectTransform>();
            float canvasW = rootRt != null && rootRt.rect.width > 0 ? rootRt.rect.width : 1280f;
            float canvasH = rootRt != null && rootRt.rect.height > 0 ? rootRt.rect.height : 720f;

            var imagesMap = new Dictionary<string, Dictionary<string, object>>();
            var nodesList = new List<object>();

            WalkSkinNode(prefab.transform, Vector2.zero, new Vector2(canvasW, canvasH), canvasW, canvasH, 0, "", imagesMap, imagesDir, nodesList);

            var template = new Dictionary<string, object>
            {
                { "format", "cocos-ui-studio/skin-template" },
                { "version", 1 },
                {
                    "prefab", new Dictionary<string, object>
                    {
                        { "url", assetPath },
                        { "uuid", prefabGuid },
                        { "name", prefabName },
                    }
                },
                { "canvas", new Dictionary<string, object> { { "width", Math.Round(canvasW) }, { "height", Math.Round(canvasH) } } },
                { "images", new List<object>(imagesMap.Values) },
                { "nodes", nodesList },
            };

            File.WriteAllText(Path.Combine(templateDir, "template.json"), AssetCleanJson.Stringify(template, true) + "\n", AssetCleanJson.Utf8NoBom);

            string psdPath = Path.Combine(templateDir, prefabName + ".psd");
            var bridgeRes = AssetCleanPsdBridge.RunBridge("write-skin-psd", "--template-dir", templateDir, "--out-psd", psdPath);
            return new Dictionary<string, object>
            {
                { "prefab", template["prefab"] },
                { "canvas", template["canvas"] },
                { "templateDir", templateDir },
                { "psdPath", AssetCleanJson.Str(bridgeRes, "psdPath", psdPath) },
                { "spriteNodes", AssetCleanJson.Num(bridgeRes, "spriteNodes", nodesList.Count) },
                { "images", imagesMap.Count },
                { "warnings", bridgeRes.ContainsKey("warnings") ? bridgeRes["warnings"] : new List<object>() },
            };
        }

        private static void WalkSkinNode(
            Transform tf,
            Vector2 parentGlobal,
            Vector2 parentSize,
            float canvasW,
            float canvasH,
            int depth,
            string prefix,
            Dictionary<string, Dictionary<string, object>> imagesMap,
            string imagesDir,
            List<object> nodesList)
        {
            RectTransform rt = tf as RectTransform;
            Vector2 gCenter = Vector2.zero;
            Vector2 size = new Vector2(canvasW, canvasH);
            int x = 0;
            int y = 0;
            if (depth > 0)
            {
                // AUDIT-P1-17：完整按 Unity RectTransform 锚框（anchorMin/anchorMax）+ 非中心 pivot 换算世界像素框
                Vector2 anchorMin = rt != null ? rt.anchorMin : new Vector2(0.5f, 0.5f);
                Vector2 anchorMax = rt != null ? rt.anchorMax : new Vector2(0.5f, 0.5f);
                Vector2 pivot = rt != null ? rt.pivot : new Vector2(0.5f, 0.5f);
                Vector2 sizeDelta = rt != null ? rt.sizeDelta : new Vector2(100f, 100f);
                Vector2 anchoredPos = rt != null ? rt.anchoredPosition : Vector2.zero;

                float pLeft = parentGlobal.x - parentSize.x * 0.5f;
                float pBottom = parentGlobal.y - parentSize.y * 0.5f;
                float anchorLeft = pLeft + anchorMin.x * parentSize.x;
                float anchorRight = pLeft + anchorMax.x * parentSize.x;
                float anchorBottom = pBottom + anchorMin.y * parentSize.y;
                float anchorTop = pBottom + anchorMax.y * parentSize.y;

                size = new Vector2(
                    Mathf.Max(0f, (anchorRight - anchorLeft) + sizeDelta.x),
                    Mathf.Max(0f, (anchorTop - anchorBottom) + sizeDelta.y));
                float pivotX = anchorLeft + pivot.x * (anchorRight - anchorLeft) + anchoredPos.x;
                float pivotY = anchorBottom + pivot.y * (anchorTop - anchorBottom) + anchoredPos.y;
                float left = pivotX - pivot.x * size.x;
                float bottom = pivotY - pivot.y * size.y;
                gCenter = new Vector2(left + size.x * 0.5f, bottom + size.y * 0.5f);
                x = Mathf.RoundToInt(canvasW * 0.5f + left);
                y = Mathf.RoundToInt(canvasH * 0.5f - (bottom + size.y));
            }
            string baseLayerPath = string.IsNullOrEmpty(prefix) ? tf.name : (prefix + "/" + tf.name);
            bool hasChildren = tf.childCount > 0;

            var nodeEntry = new Dictionary<string, object>
            {
                { "layerPath", hasChildren ? (baseLayerPath + "/" + tf.name) : baseLayerPath },
                { "name", tf.name },
                { "fileId", tf.GetComponent<AssetCleanNodeTag>() != null ? tf.GetComponent<AssetCleanNodeTag>().nodeId : null },
                { "depth", depth },
                { "hasChildren", hasChildren },
                { "active", tf.gameObject.activeSelf },
                { "opacity", tf.GetComponent<CanvasGroup>() != null ? tf.GetComponent<CanvasGroup>().alpha : 1.0 },
                {
                    "rect", new Dictionary<string, object>
                    {
                        { "x", x },
                        { "y", y },
                        { "width", Mathf.Max(1, Mathf.RoundToInt(size.x)) },
                        { "height", Mathf.Max(1, Mathf.RoundToInt(size.y)) },
                    }
                },
            };

            Image img = tf.GetComponent<Image>();
            if (img != null && img.sprite != null && img.sprite.texture != null)
            {
                string texPath = AssetDatabase.GetAssetPath(img.sprite.texture);
                string texGuid = AssetDatabase.AssetPathToGUID(texPath);
                if (!string.IsNullOrEmpty(texGuid) && File.Exists(texPath))
                {
                    string ext = Path.GetExtension(texPath).ToLowerInvariant();
                    string relImg = "images/" + texGuid + ext;
                    if (!imagesMap.ContainsKey(texGuid))
                    {
                        File.Copy(texPath, Path.Combine(imagesDir, texGuid + ext), true);
                        imagesMap[texGuid] = new Dictionary<string, object>
                        {
                            { "uuid", texGuid },
                            { "url", texPath },
                            { "file", relImg },
                            { "width", img.sprite.texture.width },
                            { "height", img.sprite.texture.height },
                            { "ext", ext },
                        };
                    }
                    Vector4 border = img.sprite.border;
                    nodeEntry["sprite"] = new Dictionary<string, object>
                    {
                        { "frameUuid", texGuid },
                        { "imageUuid", texGuid },
                        { "frameName", img.sprite.name },
                        {
                            "rect", new Dictionary<string, object>
                            {
                                { "x", 0 }, { "y", 0 },
                                { "width", img.sprite.texture.width },
                                { "height", img.sprite.texture.height },
                            }
                        },
                        { "rotated", false },
                        { "originalSize", new Dictionary<string, object> { { "width", img.sprite.texture.width }, { "height", img.sprite.texture.height } } },
                        { "offset", new Dictionary<string, object> { { "x", 0 }, { "y", 0 } } },
                        {
                            "insets", new Dictionary<string, object>
                            {
                                { "top", border.w }, { "right", border.z }, { "bottom", border.y }, { "left", border.x },
                            }
                        },
                        { "type", border != Vector4.zero ? "sliced" : "simple" },
                        { "trim", false },
                        { "color", "#" + ColorUtility.ToHtmlStringRGBA(img.color).ToLowerInvariant() },
                    };
                }
            }
            else
            {
                Text lbl = tf.GetComponent<Text>();
                if (lbl != null)
                {
                    nodeEntry["label"] = new Dictionary<string, object>
                    {
                        { "text", lbl.text },
                        { "fontSize", lbl.fontSize },
                        { "color", "#" + ColorUtility.ToHtmlStringRGB(lbl.color).ToLowerInvariant() },
                        { "align", "center" },
                    };
                }
            }

            nodesList.Add(nodeEntry);
            for (int i = 0; i < tf.childCount; i++)
            {
                WalkSkinNode(tf.GetChild(i), gCenter, size, canvasW, canvasH, depth + 1, baseLayerPath, imagesMap, imagesDir, nodesList);
            }
        }

        private static void ValidateSkinManifest(Dictionary<string, object> manifest)
        {
            if (manifest == null
                || AssetCleanJson.Str(manifest, "format") != "cocos-ui-studio/skin-package"
                || (int)AssetCleanJson.Num(manifest, "version", 0) != 1
                || AssetCleanJson.AsList(manifest.ContainsKey("images") ? manifest["images"] : null) == null)
            {
                throw new InvalidOperationException("不是受支持的换皮包格式（需为 cocos-ui-studio/skin-package v1）");
            }
        }

        private static bool TryResolveSafeSkinSource(string skinDir, string relFile, out string srcFullPath)
        {
            srcFullPath = null;
            string norm = (relFile ?? string.Empty).Replace('\\', '/').Trim();
            if (!norm.StartsWith("images/", StringComparison.Ordinal) || norm.Contains("..") || norm.Contains(":"))
            {
                return false;
            }
            string[] parts = norm.Split('/');
            if (parts.Length != 2 || string.IsNullOrEmpty(parts[1]) || parts[1].StartsWith(".", StringComparison.Ordinal) || !parts[1].EndsWith(".png", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            string rootPrefix = Path.GetFullPath(skinDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string candidate = Path.GetFullPath(Path.Combine(skinDir, parts[0], parts[1]));
            if (!candidate.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            srcFullPath = candidate;
            return true;
        }

        private static bool IsSafeUnityPngAssetTarget(string targetAssetPath)
        {
            if (string.IsNullOrEmpty(targetAssetPath)) return false;
            string norm = targetAssetPath.Replace('\\', '/');
            if (!norm.StartsWith("Assets/", StringComparison.Ordinal) || norm.Contains("..") || !norm.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            string assetsRoot = Path.GetFullPath("Assets").TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string targetFull = Path.GetFullPath(targetAssetPath);
            if (!targetFull.StartsWith(assetsRoot, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            if (!(AssetImporter.GetAtPath(targetAssetPath) is TextureImporter))
            {
                return false;
            }
            return AssetDatabase.LoadAssetAtPath<Texture2D>(targetAssetPath) != null;
        }

        private static Dictionary<string, object> PackOrExtractSkin(string inputPath, string outDir)
        {
            string resolved = Path.GetFullPath(inputPath);
            if (!File.Exists(resolved)) throw new FileNotFoundException("找不到换皮文件：" + resolved);
            if (resolved.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            {
                AssetCleanPsdBridge.ExtractZipSafe(resolved, outDir);
                string skinJson = Path.Combine(outDir, "skin.json");
                if (!File.Exists(skinJson))
                {
                    foreach (string sub in Directory.GetDirectories(outDir))
                    {
                        string nested = Path.Combine(sub, "skin.json");
                        if (File.Exists(nested)) { skinJson = nested; outDir = sub; break; }
                    }
                }
                if (!File.Exists(skinJson)) throw new InvalidOperationException("压缩包中缺少 skin.json");
                var manifest = AssetCleanJson.ParseObject(File.ReadAllText(skinJson, Encoding.UTF8));
                ValidateSkinManifest(manifest);
                return new Dictionary<string, object>
                {
                    { "skinDir", outDir },
                    { "manifest", manifest },
                };
            }
            var bridgePacked = AssetCleanPsdBridge.RunBridge("pack-skin", "--input", resolved, "--out-dir", outDir);
            ValidateSkinManifest(AssetCleanJson.AsDict(bridgePacked.ContainsKey("manifest") ? bridgePacked["manifest"] : null));
            return bridgePacked;
        }

        public static Dictionary<string, object> CheckSkinPsd(string psdOrZipPath)
        {
            string tempOut = Path.Combine(Path.GetTempPath(), "ac-unity-skincheck-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempOut);
            try
            {
                var packed = PackOrExtractSkin(psdOrZipPath, tempOut);
                var manifest = AssetCleanJson.AsDict(packed.ContainsKey("manifest") ? packed["manifest"] : null) ?? new Dictionary<string, object>();
                var prefab = AssetCleanJson.AsDict(manifest.ContainsKey("prefab") ? manifest["prefab"] : null) ?? new Dictionary<string, object>();
                string prefabUrl = AssetCleanJson.Str(prefab, "url");

                var allPrefabs = AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" });
                var imagesOut = new List<object>();
                foreach (object itemObj in (AssetCleanJson.AsList(manifest.ContainsKey("images") ? manifest["images"] : null) ?? new List<object>()))
                {
                    var img = AssetCleanJson.AsDict(itemObj);
                    if (img == null) continue;
                    string texPath = AssetDatabase.GUIDToAssetPath(AssetCleanJson.Str(img, "uuid"));
                    var otherUsers = new List<string>();
                    if (!string.IsNullOrEmpty(texPath))
                    {
                        foreach (string pGuid in allPrefabs)
                        {
                            string pPath = AssetDatabase.GUIDToAssetPath(pGuid);
                            if (pPath == prefabUrl) continue;
                            string[] deps = AssetDatabase.GetDependencies(pPath, false);
                            if (Array.IndexOf(deps, texPath) >= 0) otherUsers.Add(pPath);
                        }
                    }
                    img["otherUsers"] = otherUsers;
                    imagesOut.Add(img);
                }

                return new Dictionary<string, object>
                {
                    { "prefab", prefab },
                    { "images", imagesOut },
                    { "stats", manifest.ContainsKey("stats") ? manifest["stats"] : new Dictionary<string, object>() },
                    { "warnings", manifest.ContainsKey("warnings") ? manifest["warnings"] : new List<object>() },
                };
            }
            finally
            {
                if (Directory.Exists(tempOut)) Directory.Delete(tempOut, true);
            }
        }

        public static Dictionary<string, object> ApplySkinPsd(string psdOrZipPath)
        {
            string tempOut = Path.Combine(Path.GetTempPath(), "ac-unity-skinapply-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempOut);
            try
            {
                var packed = PackOrExtractSkin(psdOrZipPath, tempOut);
                string skinDir = AssetCleanJson.Str(packed, "skinDir", tempOut);
                var manifest = AssetCleanJson.AsDict(packed.ContainsKey("manifest") ? packed["manifest"] : null) ?? new Dictionary<string, object>();
                var imagesList = AssetCleanJson.AsList(manifest.ContainsKey("images") ? manifest["images"] : null) ?? new List<object>();

                if (imagesList.Count == 0)
                {
                    return new Dictionary<string, object>
                    {
                        { "status", "nothing-to-apply" },
                        { "images", new List<object>() },
                        { "errors", new List<object>() },
                    };
                }

                string backupDir = null;
                string stamp = DateTime.UtcNow.ToString("yyyyMMdd-HHmmss");
                var results = new List<object>();
                var errors = new List<object>();
                var toRefresh = new List<string>();

                foreach (object itemObj in imagesList)
                {
                    var img = AssetCleanJson.AsDict(itemObj);
                    if (img == null) continue;
                    string uuid = AssetCleanJson.Str(img, "uuid");
                    string relFile = AssetCleanJson.Str(img, "file");
                    string sourceHash = AssetCleanJson.Str(img, "sourceHash");
                    string targetAssetPath = AssetDatabase.GUIDToAssetPath(uuid);
                    string srcFile;
                    if (!TryResolveSafeSkinSource(skinDir, relFile, out srcFile))
                    {
                        errors.Add(new Dictionary<string, object> { { "uuid", uuid }, { "message", "换皮包源文件路径不合法：" + relFile } });
                        img["status"] = "error";
                        results.Add(img);
                        continue;
                    }
                    if (!IsSafeUnityPngAssetTarget(targetAssetPath))
                    {
                        errors.Add(new Dictionary<string, object> { { "uuid", uuid }, { "message", "目标 GUID 不是 Assets/ 下的合法 PNG 贴图：" + targetAssetPath } });
                        img["status"] = "error";
                        results.Add(img);
                        continue;
                    }

                    if (!File.Exists(targetAssetPath) || !File.Exists(srcFile))
                    {
                        errors.Add(new Dictionary<string, object> { { "uuid", uuid }, { "message", "找不到原图：" + AssetCleanJson.Str(img, "url") } });
                        img["status"] = "error";
                        results.Add(img);
                        continue;
                    }

                    string currentHash = AssetCleanImporter.Sha256File(targetAssetPath);
                    string nextHash = AssetCleanImporter.Sha256File(srcFile);
                    if (currentHash == nextHash)
                    {
                        img["status"] = "unchanged";
                        results.Add(img);
                        continue;
                    }
                    if (!string.IsNullOrEmpty(sourceHash) && currentHash != sourceHash)
                    {
                        errors.Add(new Dictionary<string, object> { { "uuid", uuid }, { "message", targetAssetPath + " 导出后已被修改，已跳过覆盖" } });
                        img["status"] = "error";
                        results.Add(img);
                        continue;
                    }

                    if (backupDir == null)
                    {
                        backupDir = Path.GetFullPath(Path.Combine("Temp", "AssetCleanUI", "skin-backup", stamp));
                        Directory.CreateDirectory(backupDir);
                    }
                    string safeBackupStem = AssetCleanImporter.SafeName(uuid);
                    File.Copy(targetAssetPath, Path.Combine(backupDir, safeBackupStem + ".png"), true);
                    File.Copy(srcFile, targetAssetPath, true);
                    toRefresh.Add(targetAssetPath);
                    img["status"] = "updated";
                    results.Add(img);
                }

                foreach (string p in toRefresh)
                {
                    AssetDatabase.ImportAsset(p, ImportAssetOptions.ForceUpdate);
                }

                int updated = toRefresh.Count;
                return new Dictionary<string, object>
                {
                    { "status", errors.Count > 0 && updated == 0 ? "failed" : errors.Count > 0 ? "partial" : "completed" },
                    { "prefab", manifest.ContainsKey("prefab") ? manifest["prefab"] : null },
                    { "backupDir", backupDir },
                    { "images", results },
                    { "errors", errors },
                };
            }
            finally
            {
                if (Directory.Exists(tempOut)) Directory.Delete(tempOut, true);
            }
        }
    }
}
