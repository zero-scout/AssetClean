#!/usr/bin/env node
// 给已有 Cocos Prefab 换皮的命令行版本（Cocos 扩展面板里有一键按钮，做的是同样的事）：
//
//   1. Cocos 里导出换皮模板（得到 模板目录/template.json + images/）
//   2. skin psd  <模板目录> [输出.psd]                    生成给美术的分层 PSD
//   3. 美术在 Photoshop 里改图（保持图层名和位置）
//   4. skin pack <改好的.psd> <模板目录> <换皮包目录>      只把改过的图打进换皮包
//   5. Cocos 里“应用换皮包”：覆盖原图（UUID 不变），原图先备份

import path from "node:path";
import { packSkin, writeSkinPsd } from "../node/skin-files.mjs";

const [command, ...args] = process.argv.slice(2);

function usage() {
  console.error("用法：");
  console.error("  skin psd  <模板目录> [输出.psd]");
  console.error("  skin pack <改好的.psd> <模板目录> <换皮包目录>");
  process.exit(2);
}

if (command === "psd") {
  const [dir, out] = args;
  if (!dir) usage();
  const result = await writeSkinPsd(dir, out);
  console.log(`已生成换皮 PSD：${result.psdPath}`);
  console.log(`Prefab：${result.prefab.url}，Sprite 节点 ${result.spriteNodes}，原图 ${result.images} 张`);
  for (const warning of result.warnings) console.log(`  - ${warning}`);
  console.log("美术改图时请保持图层名和图层组结构；可以在图层里加样式、蒙版，或把一个图层拆成一个组。");
} else if (command === "pack") {
  const [psdFile, dir, out] = args;
  if (!psdFile || !dir || !out) usage();
  const { skinDir, manifest } = await packSkin(psdFile, dir, out);
  const { stats } = manifest;
  console.log(`已生成换皮包：${path.resolve(skinDir)}`);
  console.log(`Sprite 节点 ${stats.spriteNodes}：改动 ${stats.changedNodes}，未变 ${stats.unchangedNodes}，图层缺失 ${stats.missingLayers}；要写回的原图 ${stats.writtenImages} 张`);
  for (const warning of manifest.warnings) console.log(`  - ${warning}`);
} else {
  usage();
}
