// 供 Unity（C#）与 Godot（GDScript）扩展通过 Node 子进程调用的 PSD / 换皮 CLI 桥。
// 构建脚本会把它打包成单文件 CJS（psd-bridge.cjs），包含 ag-psd、jszip 等全部依赖。

import fs from "node:fs";
import path from "node:path";
import {
  convertPsdFile,
  extractSkinZip,
  findTemplateDir,
  packSkin,
  writePackage,
  writeSkinPsd,
} from "../packages/psd-import/node/index.mjs";

function parseArgs(argv) {
  const cmd = argv[0] || "";
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { cmd, flags };
}

function flattenUiirNodes(node, prefix = "", acc = []) {
  const pathStr = prefix ? `${prefix}/${node.name}` : node.name;
  acc.push({
    id: node.id,
    path: pathStr,
    kind: node.kind,
    hidden: node.visible === false,
  });
  for (const child of node.children || []) {
    flattenUiirNodes(child, pathStr, acc);
  }
  return acc;
}

function emitResult(payload, outFile) {
  const json = JSON.stringify(payload);
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(path.resolve(outFile), json, "utf8");
  }
  process.stdout.write(`${json}\n`);
}

function psdOptsFromFlags(flags) {
  let layerNames;
  if (typeof flags["layer-names"] === "string" && flags["layer-names"].trim()) {
    layerNames = JSON.parse(flags["layer-names"]);
  } else if (typeof flags["layer-names-file"] === "string" && flags["layer-names-file"].trim()) {
    layerNames = JSON.parse(fs.readFileSync(flags["layer-names-file"], "utf8"));
  }
  const rulesFile =
    flags["no-rules"] === true
      ? false
      : typeof flags.rules === "string" && flags.rules.trim()
        ? flags.rules
        : undefined;
  return {
    name: typeof flags.name === "string" ? flags.name : undefined,
    keepHidden: flags["keep-hidden"] === true,
    rulesFile,
    layerNames,
    outline: flags.limit ? Number(flags.limit) || 300 : 300,
  };
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const outJsonFile = typeof flags.out === "string" ? flags.out : undefined;

  if (cmd === "preview-psd") {
    const psdPath = String(flags.psd || "");
    const limit = flags.limit ? Math.max(1, Number(flags.limit) || 300) : 300;
    const converted = await convertPsdFile(psdPath, psdOptsFromFlags(flags));
    const allNodes = flattenUiirNodes(converted.result.project.root);
    const allLayers = converted.layers?.items || [];
    emitResult(
      {
        ok: true,
        psdPath: converted.psdPath,
        name: converted.name,
        rulesFile: converted.rulesFile,
        ruleCount: converted.ruleCount,
        stats: converted.result.stats,
        warnings: converted.result.warnings,
        nodeCount: allNodes.length,
        nodes: allNodes.slice(0, limit),
        layerCount: converted.layers?.total ?? allLayers.length,
        layers: allLayers.slice(0, limit),
      },
      outJsonFile,
    );
    return;
  }

  if (cmd === "psd-to-package") {
    const psdPath = String(flags.psd || "");
    const outDir = String(flags["out-dir"] || "");
    if (!outDir) throw new Error("缺少 --out-dir 参数");
    const converted = await convertPsdFile(psdPath, psdOptsFromFlags(flags));
    const packageDir = writePackage(converted.result, outDir);
    emitResult(
      {
        ok: true,
        psdPath: converted.psdPath,
        name: converted.name,
        packageDir,
        rulesFile: converted.rulesFile,
        ruleCount: converted.ruleCount,
        stats: converted.result.stats,
        warnings: converted.result.warnings,
      },
      outJsonFile,
    );
    return;
  }

  if (cmd === "write-skin-psd") {
    const templateDir = String(flags["template-dir"] || "");
    if (!templateDir) throw new Error("缺少 --template-dir 参数");
    const outPsd = typeof flags["out-psd"] === "string" ? flags["out-psd"] : undefined;
    const report = await writeSkinPsd(templateDir, outPsd);
    emitResult({ ok: true, ...report }, outJsonFile);
    return;
  }

  if (cmd === "pack-skin") {
    const input = String(flags.input || "");
    const outDir = String(flags["out-dir"] || "");
    if (!input || !outDir) throw new Error("缺少 --input 或 --out-dir 参数");
    const resolvedInput = path.resolve(input);
    if (resolvedInput.toLowerCase().endsWith(".zip")) {
      const res = await extractSkinZip(resolvedInput, outDir);
      emitResult({ ok: true, mode: "zip", skinDir: res.skinDir, manifest: res.manifest }, outJsonFile);
    } else {
      const templateDir =
        typeof flags["template-dir"] === "string" && flags["template-dir"].trim()
          ? path.resolve(flags["template-dir"])
          : findTemplateDir(resolvedInput);
      const res = await packSkin(resolvedInput, templateDir, outDir);
      emitResult({ ok: true, mode: "psd", skinDir: res.skinDir, manifest: res.manifest }, outJsonFile);
    }
    return;
  }

  throw new Error(`未知命令：${cmd}（支持 preview-psd、psd-to-package、write-skin-psd、pack-skin）`);
}

main().catch((err) => {
  const payload = { ok: false, error: err?.message || String(err) };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
  process.exitCode = 1;
});
