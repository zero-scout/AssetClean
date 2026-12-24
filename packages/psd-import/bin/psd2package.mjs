#!/usr/bin/env node
// PSD → Cocos UI Studio 项目包（文件夹），不需要打开浏览器。
//
//   node packages/psd-import/bin/psd2package.mjs <input.psd> <输出目录> [--name 项目名] [--keep-hidden] [--rules 规则.json]
//
// 输出目录可直接填进 Cocos 扩展面板导入。同一个项目名再次导入会更新同一个 Prefab。
// 规则文件：不改 PSD 也能给图层加修饰或改名，格式 { "layers": { "图层路径": "@merge" 或 "新名字" } }。
// 不写 --rules 时，如果 PSD 旁边有同名的 .rules.json（例如 设计稿.rules.json）会自动使用。

import { convertPsdFile, writePackage } from "../node/import-files.mjs";

const args = process.argv.slice(2);
const positional = [];
const options = {};
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--name") options.name = args[++index];
  else if (arg === "--keep-hidden") options.keepHidden = true;
  else if (arg === "--rules") options.rulesFile = args[++index];
  else positional.push(arg);
}
const [input, outDir] = positional;
if (!input || !outDir) {
  console.error("用法：psd2package <input.psd> <输出目录> [--name 项目名] [--keep-hidden] [--rules 规则.json]");
  process.exit(2);
}

const converted = await convertPsdFile(input, { name: options.name, keepHidden: options.keepHidden, rulesFile: options.rulesFile });
if (converted.rulesFile) console.log(`使用导入规则：${converted.rulesFile}（${converted.ruleCount} 条）`);
const { result } = converted;
const target = writePackage(result, outDir);

const { stats } = result;
console.log(`已生成项目包：${target}`);
console.log(`节点 ${stats.nodes}，图片 ${stats.images}（去重复用 ${stats.reusedImages}，九宫格 ${stats.slicedImages}），文字 ${stats.textLayers}，按钮 ${stats.buttons}，位图字体 ${stats.bitmapFonts}`);
if (stats.mergedGroups > 0) console.log(`合并：${stats.mergedGroups} 个组（共 ${stats.mergedLayers} 个图层）合成为图片`);
console.log(`跳过：忽略 ${stats.ignoredLayers}，隐藏 ${stats.hiddenSkipped}，空图层 ${stats.emptySkipped}`);
if (result.warnings.length > 0) {
  console.log(`提示（${result.warnings.length}）：`);
  for (const warning of result.warnings) console.log(`  - ${warning}`);
}
