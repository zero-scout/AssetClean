using System;
using UnityEditor;
using UnityEngine;

namespace AssetClean.UI.Editor
{
    public class AssetCleanWindow : EditorWindow
    {
        private string _packageOrPsdPath = string.Empty;
        private string _skinPrefabPath = string.Empty;
        private string _skinInputPath = string.Empty;
        private bool _useTmp;
        private bool _busy;
        private string _log = "就绪：可导入 PSD / 项目包（.zip），或启动本机 MCP 服务。";

        [MenuItem("Window/AssetClean UI Studio")]
        public static void ShowWindow()
        {
            GetWindow<AssetCleanWindow>("AssetClean UI");
        }

        private void OnGUI()
        {
            GUILayout.Label("AssetClean UI Studio · Unity UGUI", EditorStyles.boldLabel);
            EditorGUILayout.Space(4);

            EditorGUILayout.BeginHorizontal();
            _packageOrPsdPath = EditorGUILayout.TextField("PSD / 项目包 (.zip)", _packageOrPsdPath);
            if (GUILayout.Button("选择", GUILayout.Width(60)))
            {
                string picked = EditorUtility.OpenFilePanel("选择 PSD 或 .zip 项目包", "", "psd,zip");
                if (!string.IsNullOrEmpty(picked)) _packageOrPsdPath = picked;
            }
            EditorGUILayout.EndHorizontal();

            _useTmp = EditorGUILayout.Toggle("文本使用 TextMeshProUGUI", _useTmp);

            EditorGUI.BeginDisabledGroup(_busy);
            if (GUILayout.Button(_busy ? "正在后台解析 PSD…" : "导入为 UGUI Prefab（增量合并）"))
            {
                if (_packageOrPsdPath.EndsWith(".psd", StringComparison.OrdinalIgnoreCase))
                {
                    _busy = true;
                    _log = "正在后台解析 PSD，请稍候…";
                    AssetCleanImporter.ImportPsdAsync(
                        _packageOrPsdPath,
                        res =>
                        {
                            _busy = false;
                            _log = AssetCleanJson.Stringify(res, true);
                            Repaint();
                        },
                        ex =>
                        {
                            _busy = false;
                            _log = "错误：" + ex.Message;
                            Repaint();
                        },
                        useTmp: _useTmp);
                }
                else
                {
                    RunAction(() =>
                    {
                        var res = AssetCleanImporter.ImportPackage(_packageOrPsdPath, useTmp: _useTmp);
                        _log = AssetCleanJson.Stringify(res, true);
                    });
                }
            }
            EditorGUI.EndDisabledGroup();

            EditorGUILayout.Space(8);
            GUILayout.Label("换皮回流", EditorStyles.boldLabel);
            _skinPrefabPath = EditorGUILayout.TextField("Prefab 路径 / GUID", _skinPrefabPath);
            if (GUILayout.Button("导出换皮模板（PSD + images）"))
            {
                RunAction(() => _log = AssetCleanJson.Stringify(AssetCleanSkin.ExportSkinPsd(_skinPrefabPath), true));
            }

            EditorGUILayout.BeginHorizontal();
            _skinInputPath = EditorGUILayout.TextField("改好的换皮 PSD / .zip", _skinInputPath);
            if (GUILayout.Button("选择", GUILayout.Width(60)))
            {
                string picked = EditorUtility.OpenFilePanel("选择改好的换皮 PSD 或 .zip", "", "psd,zip");
                if (!string.IsNullOrEmpty(picked)) _skinInputPath = picked;
            }
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button("检查改动")) RunAction(() => _log = AssetCleanJson.Stringify(AssetCleanSkin.CheckSkinPsd(_skinInputPath), true));
            if (GUILayout.Button("应用换皮")) RunAction(() => _log = AssetCleanJson.Stringify(AssetCleanSkin.ApplySkinPsd(_skinInputPath), true));
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.Space(8);
            GUILayout.Label("本机 MCP 服务", EditorStyles.boldLabel);
            EditorGUILayout.SelectableLabel(AssetCleanMcpServer.Url, EditorStyles.textField, GUILayout.Height(20));
            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button(AssetCleanMcpServer.IsRunning ? "停止 MCP 服务" : "启动 MCP 服务"))
            {
                RunAction(() =>
                {
                    if (AssetCleanMcpServer.IsRunning) AssetCleanMcpServer.Stop();
                    else AssetCleanMcpServer.Start();
                    _log = "MCP 状态：" + (AssetCleanMcpServer.IsRunning ? "运行中 " + AssetCleanMcpServer.Url : "已停止");
                });
            }
            if (GUILayout.Button("写入 .mcp.json")) RunAction(() => _log = "已写入：" + AssetCleanMcpServer.WriteClientConfig("claude"));
            if (GUILayout.Button("写入 Cursor 配置")) RunAction(() => _log = "已写入：" + AssetCleanMcpServer.WriteClientConfig("cursor"));
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.Space(6);
            EditorGUILayout.TextArea(_log, GUILayout.ExpandHeight(true));
        }

        private void RunAction(Action action)
        {
            try { action(); }
            catch (Exception ex) { _log = "错误：" + ex.Message; }
        }
    }
}
