using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading.Tasks;
using UnityEditor;

namespace AssetClean.UI.Editor
{
    /// <summary>
    /// Locates the bundled Node psd-bridge.cjs inside the package (no dependency outside this package)
    /// and also provides native System.IO.Compression ZIP extraction without Node.
    /// </summary>
    internal static class AssetCleanPsdBridge
    {
        public static string PackageRoot()
        {
            var info = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(AssetCleanPsdBridge).Assembly);
            if (info != null && !string.IsNullOrEmpty(info.resolvedPath)) return info.resolvedPath;
            string fallback = Path.GetFullPath(Path.Combine("Packages", "com.assetclean.ui-importer"));
            return fallback;
        }

        public static string BridgeScriptPath()
        {
            return Path.Combine(PackageRoot(), "Editor", "Resources", "Bridge", "psd-bridge.cjs");
        }

        public static string DocsDir()
        {
            return Path.Combine(PackageRoot(), "Editor", "Resources", "Bridge", "docs");
        }

        public static string FindNodeExecutable()
        {
            string[] candidates =
            {
                "node",
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe",
                "/usr/local/bin/node",
                "/opt/homebrew/bin/node",
                "/usr/bin/node",
            };
            foreach (string c in candidates)
            {
                if (c != "node" && File.Exists(c)) return c;
            }
            return "node";
        }

        public static Dictionary<string, object> RunBridge(params string[] args)
        {
            string script = BridgeScriptPath();
            string nodeExe = FindNodeExecutable();
            return RunBridgeWithResolvedPaths(script, nodeExe, args);
        }

        /// <summary>
        /// 在主线程预先解析 PackageInfo 与 Node 路径后再切到后台线程执行，
        /// 避免 Worker 线程调用 Unity 主线程 API 抛出 UnityException（AUDIT-UX-09）。
        /// </summary>
        public static Task<Dictionary<string, object>> RunBridgeAsync(params string[] args)
        {
            string script = BridgeScriptPath();
            string nodeExe = FindNodeExecutable();
            string[] argsCopy = args != null ? (string[])args.Clone() : new string[0];
            return Task.Run(() => RunBridgeWithResolvedPaths(script, nodeExe, argsCopy));
        }

        private static Dictionary<string, object> RunBridgeWithResolvedPaths(string script, string nodeExe, string[] args)
        {
            if (!File.Exists(script))
            {
                throw new FileNotFoundException("找不到 PSD 桥接脚本 psd-bridge.cjs：" + script);
            }

            var allArgs = new List<string> { QuoteArg(script) };
            foreach (string a in args) allArgs.Add(QuoteArg(a));

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = string.Join(" ", allArgs),
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };

            using (var proc = Process.Start(psi))
            {
                if (proc == null) throw new InvalidOperationException("无法启动 node 进程");
                // 并发异步读取 stdout 与 stderr，防止 stderr > 4KB 时引发操作系统管道死锁（AUDIT-P2-19）
                var stdoutTask = proc.StandardOutput.ReadToEndAsync();
                var stderrTask = proc.StandardError.ReadToEndAsync();
                Task.WaitAll(stdoutTask, stderrTask);
                proc.WaitForExit();
                string stdout = stdoutTask.Result;
                string stderr = stderrTask.Result;
                if (proc.ExitCode != 0)
                {
                    string errMsg = stderr.Trim();
                    try
                    {
                        var errObj = AssetCleanJson.ParseObject(errMsg);
                        string parsedErr = AssetCleanJson.Str(errObj, "error");
                        if (!string.IsNullOrEmpty(parsedErr)) errMsg = parsedErr;
                    }
                    catch { }
                    throw new InvalidOperationException(string.IsNullOrEmpty(errMsg) ? ("psd-bridge exit " + proc.ExitCode) : errMsg);
                }
                string lastLine = "";
                using (var sr = new StringReader(stdout))
                {
                    string line;
                    while ((line = sr.ReadLine()) != null)
                    {
                        if (!string.IsNullOrWhiteSpace(line)) lastLine = line;
                    }
                }
                return AssetCleanJson.ParseObject(lastLine);
            }
        }

        public static void ExtractZipSafe(string zipPath, string destinationDir)
        {
            string fullRoot = Path.GetFullPath(destinationDir);
            if (!fullRoot.EndsWith(Path.DirectorySeparatorChar.ToString())) fullRoot += Path.DirectorySeparatorChar;
            Directory.CreateDirectory(destinationDir);

            using (ZipArchive archive = ZipFile.OpenRead(zipPath))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    if (string.IsNullOrEmpty(entry.Name)) continue;
                    string norm = entry.FullName.Replace('\\', '/');
                    if (norm.StartsWith("/") || norm.Contains("..") || (norm.Length > 1 && norm[1] == ':'))
                    {
                        throw new InvalidOperationException("压缩包内包含不安全的路径：" + entry.FullName);
                    }
                    string targetPath = Path.GetFullPath(Path.Combine(destinationDir, norm));
                    if (!targetPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidOperationException("压缩包路径越界：" + entry.FullName);
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(targetPath));
                    entry.ExtractToFile(targetPath, true);
                }
            }
        }

        private static string QuoteArg(string arg)
        {
            if (arg == null) return "\"\"";
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"', '\\' }) < 0) return arg;
            return "\"" + arg.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
        }
    }
}
