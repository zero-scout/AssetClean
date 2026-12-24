'use strict';

// 操作结果的中文摘要：面板和 MCP 工具共用，用户在面板上看到的和 AI 拿到的是同一段话。

function warningLines(warnings, limit = 20) {
  const list = warnings || [];
  if (list.length === 0) return [];
  const lines = [`提示（${list.length}）：`];
  for (const warning of list.slice(0, limit)) lines.push(`  · ${warning}`);
  if (list.length > limit) lines.push(`  · …其余 ${list.length - limit} 条见完整报告`);
  return lines;
}

function errorLines(errors) {
  return (errors || []).map((error) => `错误：${error.message || JSON.stringify(error)}`);
}

const MODE_TEXT = {
  create: '新建 Prefab',
  update: '更新已有 Prefab',
  'new-namespace': '同名 Prefab 不是本工具生成的，已导入到新目录',
};

const STATUS_TEXT = { created: '新增', updated: '更新', unchanged: '未变', error: '失败' };

function summarizeReport(report) {
  if (!report || typeof report !== 'object') return String(report);
  const lines = [];
  const ok = report.status === 'completed' || report.status === 'completed-with-warnings';
  lines.push(`${ok ? '✓ 导入完成' : '✗ 导入失败'}：${MODE_TEXT[report.mode] || report.mode || ''}`);
  if (report.psdPath) lines.push(`设计稿：${report.psdPath}${report.rulesFile ? `（导入规则 ${report.rulesFile}）` : ''}`);
  if (report.prefab?.url) lines.push(`Prefab：${report.prefab.url}`);
  if (report.prefab?.sameUuid === true) lines.push('Prefab UUID 不变，场景里的引用不受影响。');
  if (report.prefab?.sameUuid === false) lines.push('注意：Prefab UUID 变了。');
  const counts = {};
  for (const entry of report.assetDb?.assets || []) counts[entry.status] = (counts[entry.status] || 0) + 1;
  const assetText = Object.entries(counts).map(([status, count]) => `${STATUS_TEXT[status] || status} ${count}`).join('，');
  if (assetText) lines.push(`资源：${assetText}`);
  const counters = report.scene?.build?.counters;
  if (counters) {
    lines.push(`节点：新增 ${counters.nodesCreated}，更新 ${counters.nodesUpdated}，删除 ${counters.nodesRemoved}`);
    if (counters.userNodesPreserved || counters.userComponentsPreserved) {
      lines.push(`保留你在 Cocos 里加的：节点 ${counters.userNodesPreserved}，组件 ${counters.userComponentsPreserved}`);
    }
  }
  lines.push(...errorLines(report.errors), ...warningLines(report.warnings));
  return lines.join('\n');
}

function statsLine(stats) {
  return `节点 ${stats.nodes}，图片 ${stats.images}（去重复用 ${stats.reusedImages}，九宫格 ${stats.slicedImages}），文字 ${stats.textLayers}，按钮 ${stats.buttons}，位图字体 ${stats.bitmapFonts}`;
}

/** 设计稿预览：会生成什么、导到哪里、有什么要注意的。 */
function summarizePsdPreview(report) {
  const { stats } = report;
  const lines = [
    `设计稿：${report.psdPath}（画布 ${report.canvas.width}×${report.canvas.height}）`,
    `导入后：${report.prefabUrl}（${report.prefabExists === true ? '已存在，会更新同一个 Prefab' : report.prefabExists === false ? '新建' : '工程状态未知'}）`,
    statsLine(stats),
  ];
  if (stats.mergedGroups > 0) lines.push(`合并：${stats.mergedGroups} 个组（共 ${stats.mergedLayers} 个图层）合成为图片`);
  lines.push(`跳过：忽略 ${stats.ignoredLayers}，隐藏 ${stats.hiddenSkipped}，空图层 ${stats.emptySkipped}`);
  if (report.rulesFile || report.ruleCount) lines.push(`导入规则 ${report.ruleCount} 条${report.rulesFile ? `（${report.rulesFile}）` : ''}`);
  lines.push('这一步只读 PSD，没有改工程。');
  lines.push(...warningLines(report.warnings));
  return lines.join('\n');
}

function summarizeSkinExport(report) {
  const lines = [
    '✓ 已导出换皮 PSD',
    `PSD：${report.psdPath}`,
    `文件夹：${report.templateDir}`,
    `Prefab：${report.prefab?.url}（画布 ${report.canvas?.width}×${report.canvas?.height}）`,
    `可换的图片节点 ${report.spriteNodes} 个，用到原图 ${report.images} 张；文字 ${report.labelNodes} 个只作参考，不会写回。${report.skippedSpriteNodes ? `另有 ${report.skippedSpriteNodes} 个图片节点不能换（见提示）。` : ''}`,
    '把整个文件夹发给美术；改好的 PSD 放回这个文件夹，再点“检查改动”。',
  ];
  lines.push(...warningLines(report.warnings));
  return lines.join('\n');
}

function listText(items, limit = 4) {
  const list = items || [];
  const shown = list.slice(0, limit).join('、');
  return list.length > limit ? `${shown} 等 ${list.length} 个` : shown;
}

/** 每张图一行：改了哪些节点；同一张图一起变的节点；别的资源也用到时另起一行。 */
function imageLines(images, limit = 15) {
  const lines = [];
  for (const image of (images || []).slice(0, limit)) {
    const changed = image.changedNodes || image.nodes || [];
    const alsoChanging = (image.nodes || []).filter((node) => !changed.includes(node));
    const parts = [];
    if (changed.length) parts.push(alsoChanging.length ? `改了 ${listText(changed)}` : listText(changed));
    if (alsoChanging.length) parts.push(`共用这张图、会一起变：${listText(alsoChanging)}`);
    lines.push(`  · ${image.url}${parts.length ? `（${parts.join('；')}）` : ''}`);
    if (image.otherUsers?.length) lines.push(`      别的资源也用到这张图，会一起变：${listText(image.otherUsers, 3)}`);
  }
  if ((images || []).length > limit) lines.push(`  · …其余 ${images.length - limit} 张见完整报告`);
  return lines;
}

function summarizeSkinCheck(report) {
  const { stats = {}, images = [] } = report;
  const lines = [];
  const canvas = report.source === 'canvas';
  const conflicts = images.filter((image) => image.sourceStatus === 'conflict');
  const unavailable = images.filter((image) => image.sourceStatus === 'unavailable');
  const already = images.filter((image) => image.sourceStatus === 'already-applied');
  const pending = images.filter((image) => !['conflict', 'unavailable', 'already-applied'].includes(image.sourceStatus));
  if ((stats.writtenImages ?? images.length) === 0) {
    lines.push(canvas ? '换皮包里没有要写回的图，应用换皮不会改任何图。' : 'PSD 里没有改动的图层，应用换皮不会改任何图。');
  } else if (pending.length !== images.length || stats.writtenImages == null || stats.changedNodes == null) {
    const state = [`待写回 ${pending.length} 张`];
    if (conflicts.length) state.push(`原图冲突 ${conflicts.length} 张`);
    if (unavailable.length) state.push(`无法核对 ${unavailable.length} 张`);
    if (already.length) state.push(`已经是新图 ${already.length} 张`);
    lines.push(`检查了 ${images.length} 张原图，${state.join('，')}。应用时会再次核对。`);
    lines.push(...imageLines(pending));
  } else {
    lines.push(canvas
      ? `网页画布换了图，${stats.changedNodes} 个节点会变，应用后会写回 ${stats.writtenImages} 张原图：`
      : `改了 ${stats.changedNodes} 个节点的图，应用后会写回 ${stats.writtenImages} 张原图：`);
    lines.push(...imageLines(report.images));
  }
  if (stats.unchangedNodes != null) lines.push(`未改 ${stats.unchangedNodes} 个${stats.missingLayers ? `，PSD 里找不到的图层 ${stats.missingLayers} 个（这些节点保持原图）` : ''}`);
  lines.push(`Prefab：${report.prefab?.url}`);
  lines.push(...warningLines(report.warnings));
  return lines.join('\n');
}

function summarizeSkinApply(report) {
  if (report.status === 'nothing-to-apply') return summarizeSkinCheck(report);
  const updated = (report.images || []).filter((item) => item.status === 'updated');
  const unchanged = (report.images || []).filter((item) => item.status === 'unchanged');
  const failed = (report.images || []).filter((item) => item.status === 'error');
  const lines = [];
  if (updated.length === 0) {
    if (failed.length) lines.push(`✗ 换皮失败：没有写回任何图（失败 ${failed.length} 张${unchanged.length ? `，已经是新图跳过 ${unchanged.length} 张` : ''}），工程没有改动。`);
    else lines.push(`这些图已经是新皮肤了，没有需要写回的（跳过 ${unchanged.length} 张），工程没有改动。`);
  } else {
    lines.push(failed.length ? `✗ 换皮部分完成：写回 ${updated.length} 张，失败 ${failed.length} 张` : `✓ 换皮完成：写回 ${updated.length} 张原图（UUID 不变）`);
    lines.push(...imageLines(updated));
    if (unchanged.length) lines.push(`已经是新图、跳过 ${unchanged.length} 张`);
    if (report.backupDir) lines.push(`原图备份在：${report.backupDir}`);
    lines.push('场景里摆着的这个 Prefab 会直接显示新图；Prefab 文件本身没有改动。');
  }
  lines.push(...errorLines(report.errors), ...warningLines(report.warnings));
  return lines.join('\n');
}

module.exports = { summarizeReport, summarizePsdPreview, summarizeSkinExport, summarizeSkinCheck, summarizeSkinApply, warningLines, errorLines };
