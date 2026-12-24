using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using UnityEditor;
using UnityEngine;

namespace AssetClean.UI.Editor
{
    [InitializeOnLoad]
    public static class AssetCleanMcpServer
    {
        private const string ServerNameKey = "assetclean-unity";
        private const string ProtocolVersion = "2025-11-25";

        private static HttpListener _listener;
        private static Thread _worker;
        private static readonly ConcurrentQueue<Action> MainQueue = new ConcurrentQueue<Action>();
        private static bool _running;
        private static int _port;
        private static string _projectPath;
        private static string _identity;
        private static string _instanceId;

        static AssetCleanMcpServer()
        {
            EditorApplication.update += PumpPendingWork;
            AssemblyReloadEvents.beforeAssemblyReload += StopOnReload;
            EditorApplication.quitting += () => Stop(remember: false);

            var cfg = ReadConfig();
            if (AssetCleanJson.Bool(cfg, "enabled", false))
            {
                try { Start(remember: false); } catch (Exception ex) { Debug.LogWarning("[AssetClean MCP] 自动启动失败：" + ex.Message); }
            }
        }

        private static void StopOnReload()
        {
            Stop(remember: false);
        }

        private static bool IsAllowedHost(string hostHeader)
        {
            if (string.IsNullOrWhiteSpace(hostHeader)) return true;
            string clean = hostHeader.Trim().ToLowerInvariant();
            return clean == "127.0.0.1"
                || clean == "localhost"
                || clean == "[::1]"
                || clean == ("127.0.0.1:" + _port)
                || clean == ("localhost:" + _port)
                || clean == ("[::1]:" + _port);
        }

        public static string ConfigFilePath()
        {
            return Path.GetFullPath(Path.Combine("UserSettings", "AssetCleanMcp.json"));
        }

        private static Dictionary<string, object> ReadConfig()
        {
            string f = ConfigFilePath();
            if (!File.Exists(f)) return new Dictionary<string, object>();
            try { return AssetCleanJson.ParseObject(File.ReadAllText(f, Encoding.UTF8)); }
            catch { return new Dictionary<string, object>(); }
        }

        private static void WriteConfig(bool enabled, int? portOverride = null)
        {
            var cur = ReadConfig();
            cur["enabled"] = enabled;
            if (portOverride.HasValue) cur["port"] = portOverride.Value;
            string f = ConfigFilePath();
            Directory.CreateDirectory(Path.GetDirectoryName(f));
            File.WriteAllText(f, AssetCleanJson.Stringify(cur, true) + "\n", AssetCleanJson.Utf8NoBom);
        }

        public static string ProjectRoot()
        {
            return Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
        }

        public static string ComputeIdentity(string projectPath)
        {
            string norm = Path.GetFullPath(projectPath).Replace('\\', '/');
            if (Application.platform == RuntimePlatform.WindowsEditor) norm = norm.ToLowerInvariant();
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes("assetclean-unity-mcp:" + norm));
                var sb = new StringBuilder(24);
                for (int i = 0; i < 12; i++) sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }

        public static int ComputePort(string identity)
        {
            int v = int.Parse(identity.Substring(0, 8), NumberStyles.HexNumber, CultureInfo.InvariantCulture) & 0x7FFFFFFF;
            return 20000 + (v % 10000);
        }

        public static bool IsRunning => _running && _listener != null && _listener.IsListening;

        public static string Url
        {
            get
            {
                string proj = _projectPath ?? ProjectRoot();
                string id = _identity ?? ComputeIdentity(proj);
                int port = IsRunning ? _port : ComputePort(id);
                return "http://127.0.0.1:" + port + "/mcp/project/" + id + "/";
            }
        }

        public static void PumpPendingWork()
        {
            while (MainQueue.TryDequeue(out Action act))
            {
                try { act(); }
                catch (Exception ex) { Debug.LogException(ex); }
            }
        }

        public static string Start(bool remember = true, int requestedPort = 0)
        {
            if (IsRunning) return Url;
            _projectPath = ProjectRoot();
            _identity = ComputeIdentity(_projectPath);
            _instanceId = Guid.NewGuid().ToString("N");
            int basePort = requestedPort > 0 ? requestedPort : ComputePort(_identity);

            HttpListener bound = null;
            int boundPort = basePort;
            for (int offset = 0; offset <= 20; offset++)
            {
                int candidate = basePort + offset;
                var listener = new HttpListener();
                listener.Prefixes.Add("http://127.0.0.1:" + candidate + "/");
                try
                {
                    listener.Start();
                    bound = listener;
                    boundPort = candidate;
                    break;
                }
                catch (HttpListenerException)
                {
                    try { listener.Close(); } catch { }
                }
            }
            if (bound == null) throw new InvalidOperationException("无法绑定本机 MCP HTTP 端口（20000+）");

            _listener = bound;
            _port = boundPort;
            _running = true;
            _worker = new Thread(ListenLoop) { IsBackground = true, Name = "AssetCleanUnityMcp" };
            _worker.Start();
            if (remember) WriteConfig(true);
            Debug.Log("[AssetClean MCP] 已启动：" + Url);
            return Url;
        }

        public static void Stop(bool remember = true)
        {
            _running = false;
            var l = _listener;
            _listener = null;
            if (l != null)
            {
                try { l.Stop(); } catch { }
                try { l.Close(); } catch { }
            }
            if (remember) WriteConfig(false);
        }

        public static string WriteClientConfig(string client)
        {
            string proj = ProjectRoot();
            string file = client == "cursor"
                ? Path.Combine(proj, ".cursor", "mcp.json")
                : Path.Combine(proj, ".mcp.json");
            var root = File.Exists(file) ? AssetCleanJson.ParseObject(File.ReadAllText(file, Encoding.UTF8)) : new Dictionary<string, object>();
            var servers = root.TryGetValue("mcpServers", out object sObj) && AssetCleanJson.AsDict(sObj) != null
                ? AssetCleanJson.AsDict(sObj)
                : new Dictionary<string, object>();
            servers[ServerNameKey] = client == "cursor"
                ? new Dictionary<string, object> { { "url", Url } }
                : new Dictionary<string, object> { { "type", "http" }, { "url", Url } };
            root["mcpServers"] = servers;
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            File.WriteAllText(file, AssetCleanJson.Stringify(root, true) + "\n", AssetCleanJson.Utf8NoBom);
            return file;
        }

        private static void ListenLoop()
        {
            while (_running && _listener != null && _listener.IsListening)
            {
                HttpListenerContext ctx;
                try { ctx = _listener.GetContext(); }
                catch { break; }
                ThreadPool.QueueUserWorkItem(_ => HandleContext(ctx));
            }
        }

        private static void HandleContext(HttpListenerContext ctx)
        {
            var req = ctx.Request;
            var res = ctx.Response;
            try
            {
                string origin = req.Headers["Origin"];
                if (!string.IsNullOrEmpty(origin))
                {
                    WriteJson(res, 403, new Dictionary<string, object> { { "error", "Forbidden: invalid Origin header" } });
                    return;
                }
                if (!IsAllowedHost(req.Headers["Host"]))
                {
                    WriteJson(res, 403, new Dictionary<string, object> { { "error", "Forbidden: invalid Host header" } });
                    return;
                }

                string p = req.Url != null ? req.Url.AbsolutePath : "/";
                bool isScoped = false;
                string kind = "rpc";
                if (p == "/" || p == "/mcp" || p == "/mcp/") kind = "rpc";
                else if (p == "/health") kind = "health";
                else if (p == "/tools") kind = "tools";
                else
                {
                    string prefix = "/mcp/project/" + _identity;
                    if (p == prefix || p == prefix + "/") { isScoped = true; kind = "rpc"; }
                    else if (p == prefix + "/health") { isScoped = true; kind = "health"; }
                    else if (p == prefix + "/tools") { isScoped = true; kind = "tools"; }
                    else if (p.StartsWith("/mcp/project/"))
                    {
                        WriteJson(res, 409, new Dictionary<string, object> { { "error", "PROJECT_CONTEXT_MISMATCH" } });
                        return;
                    }
                    else
                    {
                        WriteJson(res, 404, new Dictionary<string, object> { { "error", "ENDPOINT_NOT_FOUND" } });
                        return;
                    }
                }

                var contextObj = new Dictionary<string, object>
                {
                    { "project_id", _identity },
                    { "project_path", _projectPath },
                    { "instance_id", _instanceId },
                    { "expected_context", _identity + ":" + _instanceId },
                };

                if (req.HttpMethod == "GET" && kind == "health")
                {
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "name", "AssetClean Unity UGUI" },
                        { "projectIdentity", _identity },
                        { "context", contextObj },
                    });
                    return;
                }
                if (req.HttpMethod == "GET" && kind == "tools")
                {
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "tools", BuildToolList() },
                    });
                    return;
                }
                if (req.HttpMethod == "GET" && kind == "rpc")
                {
                    WriteJson(res, 405, new Dictionary<string, object> { { "error", "Method Not Allowed: SSE streams are not supported" } });
                    return;
                }
                if (req.HttpMethod != "POST" || kind != "rpc")
                {
                    WriteJson(res, 405, new Dictionary<string, object> { { "error", "Method Not Allowed" } });
                    return;
                }

                string body;
                using (var sr = new StreamReader(req.InputStream, req.ContentEncoding ?? Encoding.UTF8))
                {
                    body = sr.ReadToEnd();
                }
                var rpc = AssetCleanJson.ParseObject(body);
                string method = AssetCleanJson.Str(rpc, "method");
                rpc.TryGetValue("id", out object rpcId);

                if (method.StartsWith("notifications/", StringComparison.Ordinal))
                {
                    res.StatusCode = 202;
                    res.Headers["MCP-Protocol-Version"] = ProtocolVersion;
                    res.Close();
                    return;
                }

                if (method == "initialize")
                {
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "jsonrpc", "2.0" },
                        { "id", rpcId },
                        {
                            "result", new Dictionary<string, object>
                            {
                                { "protocolVersion", ProtocolVersion },
                                { "serverInfo", new Dictionary<string, object> { { "name", "AssetClean Unity - " + Path.GetFileName(_projectPath) }, { "version", "0.5.0" } } },
                                { "funplay", new Dictionary<string, object> { { "server", ServerNameKey }, { "projectIdentity", _identity }, { "routingVersion", 1 }, { "context", contextObj } } },
                                { "capabilities", new Dictionary<string, object> { { "tools", new Dictionary<string, object>() }, { "resources", new Dictionary<string, object>() } } },
                                { "instructions", "AssetClean Unity UGUI MCP tools for " + _projectPath },
                            }
                        },
                    });
                    return;
                }

                if (method == "tools/list")
                {
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "jsonrpc", "2.0" },
                        { "id", rpcId },
                        { "result", new Dictionary<string, object> { { "tools", BuildToolList() } } },
                    });
                    return;
                }

                if (method == "resources/list")
                {
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "jsonrpc", "2.0" },
                        { "id", rpcId },
                        {
                            "result", new Dictionary<string, object>
                            {
                                {
                                    "resources", new List<object>
                                    {
                                        new Dictionary<string, object> { { "uri", "assetclean-unity://docs/psd-naming" }, { "name", "psd-naming" }, { "title", "PSD 图层命名规范" }, { "mimeType", "text/markdown" } },
                                        new Dictionary<string, object> { { "uri", "assetclean-unity://docs/skin" }, { "name", "skin" }, { "title", "换皮回流指南" }, { "mimeType", "text/markdown" } },
                                    }
                                },
                            }
                        },
                    });
                    return;
                }

                if (method == "resources/read")
                {
                    var pDict = AssetCleanJson.AsDict(rpc.ContainsKey("params") ? rpc["params"] : null);
                    string uri = AssetCleanJson.Str(pDict, "uri");
                    string file = uri.EndsWith("skin", StringComparison.Ordinal) ? "skin.md" : "psd-naming.md";
                    string docPath = Path.Combine(AssetCleanPsdBridge.DocsDir(), file);
                    string docText = File.Exists(docPath) ? File.ReadAllText(docPath, Encoding.UTF8) : "# " + file;
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "jsonrpc", "2.0" },
                        { "id", rpcId },
                        {
                            "result", new Dictionary<string, object>
                            {
                                { "contents", new List<object> { new Dictionary<string, object> { { "uri", uri }, { "mimeType", "text/markdown" }, { "text", docText } } } },
                            }
                        },
                    });
                    return;
                }

                if (method == "tools/call")
                {
                    var pDict = AssetCleanJson.AsDict(rpc.ContainsKey("params") ? rpc["params"] : null) ?? new Dictionary<string, object>();
                    string tName = AssetCleanJson.Str(pDict, "name");
                    var tArgs = AssetCleanJson.AsDict(pDict.ContainsKey("arguments") ? pDict["arguments"] : null) ?? new Dictionary<string, object>();
                    if (!isScoped && !IsReadOnlyTool(tName))
                    {
                        string expected = AssetCleanJson.Str(tArgs, "expected_context");
                        if (expected != _identity + ":" + _instanceId)
                        {
                            WriteJson(res, 200, new Dictionary<string, object>
                            {
                                { "jsonrpc", "2.0" },
                                { "id", rpcId },
                                { "error", new Dictionary<string, object> { { "code", -32001 }, { "message", "PROJECT_CONTEXT_REQUIRED" } } },
                            });
                            return;
                        }
                    }

                    Dictionary<string, object> toolOutput = RunOnMainThread(() => ExecuteTool(tName, tArgs));
                    WriteJson(res, 200, new Dictionary<string, object>
                    {
                        { "jsonrpc", "2.0" },
                        { "id", rpcId },
                        { "result", toolOutput },
                    });
                    return;
                }

                WriteJson(res, 200, new Dictionary<string, object>
                {
                    { "jsonrpc", "2.0" },
                    { "id", rpcId },
                    { "error", new Dictionary<string, object> { { "code", -32601 }, { "message", "Method not found: " + method } } },
                });
            }
            catch (Exception ex)
            {
                WriteJson(res, 500, new Dictionary<string, object> { { "error", ex.Message } });
            }
        }

        private static T RunOnMainThread<T>(Func<T> fn)
        {
            if (Thread.CurrentThread.ManagedThreadId == 1) return fn();
            T result = default(T);
            Exception captured = null;
            using (var ev = new ManualResetEventSlim(false))
            {
                MainQueue.Enqueue(() =>
                {
                    try { result = fn(); }
                    catch (Exception ex) { captured = ex; }
                    finally { ev.Set(); }
                });
                if (!ev.Wait(TimeSpan.FromSeconds(120)))
                    throw new TimeoutException("Unity 主线程执行工具超时");
            }
            if (captured != null) throw captured;
            return result;
        }

        private static bool IsReadOnlyTool(string name)
        {
            return name == "get_studio_info" || name == "list_prefabs" || name == "preview_psd" || name == "check_skin_psd";
        }

        private static Dictionary<string, object> ExecuteTool(string name, Dictionary<string, object> args)
        {
            try
            {
                object data;
                string summary;
                if (name == "get_studio_info")
                {
                    string[] guids = AssetDatabase.FindAssets("t:Prefab", new[] { "Assets/AssetCleanUI" });
                    var list = new List<string>();
                    foreach (string g in guids) list.Add(AssetDatabase.GUIDToAssetPath(g));
                    data = new Dictionary<string, object>
                    {
                        { "engine", "unity-ugui" },
                        { "unityVersion", Application.unityVersion },
                        { "project", new Dictionary<string, object> { { "path", _projectPath }, { "name", Path.GetFileName(_projectPath) } } },
                        { "importedPrefabs", list },
                    };
                    summary = "Unity 工程：" + _projectPath + "（Unity " + Application.unityVersion + "，已导入 Prefab " + list.Count + " 个）";
                }
                else if (name == "list_prefabs")
                {
                    string filter = AssetCleanJson.Str(args, "filter").ToLowerInvariant();
                    int limit = args.ContainsKey("limit") ? Math.Max(1, (int)AssetCleanJson.Num(args, "limit", 200)) : 200;
                    string[] guids = AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" });
                    var items = new List<object>();
                    foreach (string g in guids)
                    {
                        string path = AssetDatabase.GUIDToAssetPath(g);
                        if (!string.IsNullOrEmpty(filter) && !path.ToLowerInvariant().Contains(filter)) continue;
                        items.Add(new Dictionary<string, object> { { "path", path }, { "guid", g }, { "importedByStudio", path.StartsWith("Assets/AssetCleanUI/", StringComparison.OrdinalIgnoreCase) } });
                        if (items.Count >= limit) break;
                    }
                    data = new Dictionary<string, object> { { "total", items.Count }, { "items", items } };
                    summary = "共找到 Prefab " + items.Count + " 个";
                }
                else if (name == "preview_psd")
                {
                    var r = AssetCleanImporter.PreviewPsd(
                        ResolveProjectPath(AssetCleanJson.Str(args, "psdPath")),
                        AssetCleanJson.Str(args, "name", null),
                        AssetCleanJson.Bool(args, "keepHidden", false),
                        AssetCleanJson.Str(args, "rulesFile", null),
                        !args.ContainsKey("useRulesFile") || AssetCleanJson.Bool(args, "useRulesFile", true),
                        AssetCleanJson.AsDict(args.ContainsKey("layerNames") ? args["layerNames"] : null),
                        (int)AssetCleanJson.Num(args, "layerLimit", 300));
                    data = r;
                    summary = "已预览 PSD：" + AssetCleanJson.Str(r, "name");
                }
                else if (name == "import_psd")
                {
                    var r = AssetCleanImporter.ImportPsd(
                        ResolveProjectPath(AssetCleanJson.Str(args, "psdPath")),
                        AssetCleanJson.Str(args, "name", null),
                        AssetCleanJson.Bool(args, "keepHidden", false),
                        AssetCleanJson.Str(args, "rulesFile", null),
                        !args.ContainsKey("useRulesFile") || AssetCleanJson.Bool(args, "useRulesFile", true),
                        AssetCleanJson.AsDict(args.ContainsKey("layerNames") ? args["layerNames"] : null),
                        AssetCleanJson.Bool(args, "useTmp", false));
                    data = r;
                    var pf = AssetCleanJson.AsDict(r["prefab"]);
                    summary = "✓ 已导入 Unity UGUI Prefab：" + AssetCleanJson.Str(pf, "path");
                }
                else if (name == "import_package")
                {
                    var r = AssetCleanImporter.ImportPackage(
                        ResolveProjectPath(AssetCleanJson.Str(args, "packageDir")),
                        AssetCleanJson.Bool(args, "useTmp", false));
                    data = r;
                    var pf = AssetCleanJson.AsDict(r["prefab"]);
                    summary = "✓ 已导入项目包到 Unity：" + AssetCleanJson.Str(pf, "path");
                }
                else if (name == "export_skin_psd")
                {
                    string outDir = args.ContainsKey("outputDir") ? ResolveProjectPath(AssetCleanJson.Str(args, "outputDir")) : null;
                    var r = AssetCleanSkin.ExportSkinPsd(AssetCleanJson.Str(args, "prefab"), outDir);
                    data = r;
                    summary = "✓ 已导出换皮模板：" + AssetCleanJson.Str(r, "psdPath");
                }
                else if (name == "check_skin_psd")
                {
                    var r = AssetCleanSkin.CheckSkinPsd(ResolveProjectPath(AssetCleanJson.Str(args, "psdPath")));
                    data = r;
                    var imgs = AssetCleanJson.AsList(r["images"]);
                    summary = "检查完成：涉及 " + (imgs != null ? imgs.Count : 0) + " 张贴图";
                }
                else if (name == "apply_skin_psd")
                {
                    var r = AssetCleanSkin.ApplySkinPsd(ResolveProjectPath(AssetCleanJson.Str(args, "psdPath")));
                    data = r;
                    summary = "✓ 换皮应用状态：" + AssetCleanJson.Str(r, "status");
                }
                else
                {
                    return new Dictionary<string, object>
                    {
                        { "isError", true },
                        { "content", new List<object> { new Dictionary<string, object> { { "type", "text" }, { "text", "未知工具：" + name } } } },
                    };
                }

                return new Dictionary<string, object>
                {
                    { "content", new List<object> { new Dictionary<string, object> { { "type", "text" }, { "text", summary } } } },
                    { "structuredContent", new Dictionary<string, object> { { "data", data } } },
                };
            }
            catch (Exception ex)
            {
                return new Dictionary<string, object>
                {
                    { "isError", true },
                    { "content", new List<object> { new Dictionary<string, object> { { "type", "text" }, { "text", "错误：" + ex.Message } } } },
                };
            }
        }

        private static string ResolveProjectPath(string p)
        {
            if (string.IsNullOrWhiteSpace(p)) throw new ArgumentException("路径不能为空");
            return Path.IsPathRooted(p) ? Path.GetFullPath(p) : Path.GetFullPath(Path.Combine(_projectPath, p));
        }

        private static List<object> BuildToolList()
        {
            return new List<object>
            {
                ToolDef("get_studio_info", "Show Unity project path and imported AssetClean UGUI prefabs.", new Dictionary<string, object>(), new[] { "readOnlyHint" }),
                ToolDef("list_prefabs", "List Prefab assets under Assets/.", new Dictionary<string, object> { { "filter", StrProp() }, { "limit", NumProp() } }, new[] { "readOnlyHint" }),
                ToolDef("preview_psd", "Preview PSD conversion into Unity UGUI hierarchy without editing files.", new Dictionary<string, object> { { "psdPath", StrProp() }, { "name", StrProp() }, { "keepHidden", BoolProp() }, { "rulesFile", StrProp() }, { "useRulesFile", BoolProp() }, { "layerNames", ObjProp() }, { "layerLimit", NumProp() } }, new[] { "readOnlyHint" }, new[] { "psdPath" }),
                ToolDef("import_psd", "Import PSD as Unity UGUI Prefab with incremental update.", new Dictionary<string, object> { { "psdPath", StrProp() }, { "name", StrProp() }, { "keepHidden", BoolProp() }, { "rulesFile", StrProp() }, { "useRulesFile", BoolProp() }, { "layerNames", ObjProp() }, { "useTmp", BoolProp() } }, new string[0], new[] { "psdPath" }),
                ToolDef("import_package", "Import AssetClean .zip or package folder into Unity UGUI Prefab.", new Dictionary<string, object> { { "packageDir", StrProp() }, { "useTmp", BoolProp() } }, new string[0], new[] { "packageDir" }),
                ToolDef("export_skin_psd", "Export existing Unity UGUI Prefab into a layered reskin template folder.", new Dictionary<string, object> { { "prefab", StrProp() }, { "outputDir", StrProp() } }, new string[0], new[] { "prefab" }),
                ToolDef("check_skin_psd", "Check which Unity PNG assets and Prefabs a reskin PSD or .zip affects.", new Dictionary<string, object> { { "psdPath", StrProp() } }, new[] { "readOnlyHint" }, new[] { "psdPath" }),
                ToolDef("apply_skin_psd", "Back up originals and overwrite modified Unity PNG files in-place keeping GUIDs.", new Dictionary<string, object> { { "psdPath", StrProp() } }, new[] { "destructiveHint" }, new[] { "psdPath" }),
            };
        }

        private static Dictionary<string, object> StrProp() => new Dictionary<string, object> { { "type", "string" } };
        private static Dictionary<string, object> NumProp() => new Dictionary<string, object> { { "type", "number" } };
        private static Dictionary<string, object> BoolProp() => new Dictionary<string, object> { { "type", "boolean" } };
        private static Dictionary<string, object> ObjProp() => new Dictionary<string, object> { { "type", "object" } };

        private static Dictionary<string, object> ToolDef(string name, string desc, Dictionary<string, object> props, string[] hints, string[] req = null)
        {
            var ann = new Dictionary<string, object> { { "readOnlyHint", Array.IndexOf(hints, "readOnlyHint") >= 0 }, { "destructiveHint", Array.IndexOf(hints, "destructiveHint") >= 0 } };
            return new Dictionary<string, object>
            {
                { "name", name },
                { "title", name },
                { "description", desc },
                {
                    "inputSchema", new Dictionary<string, object>
                    {
                        { "type", "object" },
                        { "properties", props },
                        { "required", req ?? new string[0] },
                    }
                },
                { "annotations", ann },
            };
        }

        private static void WriteJson(HttpListenerResponse res, int status, object payload)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(AssetCleanJson.Stringify(payload));
            res.StatusCode = status;
            res.ContentType = "application/json; charset=utf-8";
            res.Headers["MCP-Protocol-Version"] = ProtocolVersion;
            res.ContentLength64 = bytes.Length;
            using (var output = res.OutputStream)
            {
                output.Write(bytes, 0, bytes.Length);
            }
        }
    }
}
