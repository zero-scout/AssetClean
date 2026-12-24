'use strict';

// Cocos UI Studio 的 MCP 工具：导入设计稿、给已有 Prefab 换皮。
// 每个工具调用的都是扩展里已有的功能（和面板按钮同一套代码），
// 返回面板上同样的中文摘要 + 结构化结果。工具名和参数用英文，AI 客户端更稳定。

const fs = require('fs');
const path = require('path');
const { Cocos38EditorAdapter, buildImportPlan } = require('../importer');
const summaries = require('../summaries');

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** 新建或更新本工具生成的资源；同样的输入再跑一次结果一样。 */
const UPDATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** 每次都新建一个文件夹，不覆盖已有文件。 */
const CREATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** 原地覆盖工程里的图片（先备份）。 */
const OVERWRITES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const PSD_OPTIONS = {
  name: { type: 'string', description: 'Project name; decides the Cocos folder and Prefab name (db://assets/cocos-ui-studio/<name>/<name>.prefab). Defaults to the PSD file name. Use the same name again to update the same Prefab.' },
  keepHidden: { type: 'boolean', description: 'Also create nodes for hidden layers (default: only hidden layers prefixed keep_).' },
  rulesFile: { type: 'string', description: 'Import rules JSON ({"layers": {"<layer path>": "<new name or @modifier>"}}). Default: <psd name>.rules.json next to the PSD, if it exists.' },
  useRulesFile: { type: 'boolean', description: 'Set false to ignore the rules file next to the PSD.' },
  layerNames: {
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Extra import rules, same format as the rules file, applied on top of it. Keys are PSD layer paths exactly as preview_psd lists them ("group/layer", duplicates "name#2", "*" wildcard). Values starting with "@" add a modifier (e.g. "@merge"); other values replace the layer name (e.g. "btn_close", "sp_frame #20"). Not saved: to make rules permanent, write them to <psd name>.rules.json next to the PSD.',
  },
};

const NAMING_HINT = 'Layer naming: btn_ = Button (a group may hold normal/pressed/hover/disabled state layers), sp_name #20 = 9-slice image (insets top,right,bottom,left), node_ = empty node, fnt_ group = bitmap font, keep_ = keep hidden layer, text layers = Label, "//" "!" ref_ tmp_ = ignored, @merge = flatten a group into one image. Full rules: resource cocos-ui-studio://docs/psd-naming.';

const TOOLS = [
  {
    name: 'get_studio_info',
    title: 'Cocos UI Studio info',
    description: 'Show the Cocos project this server belongs to, whether the editor is ready, the Prefabs imported by Cocos UI Studio, and the recommended workflow. Call this first if unsure.',
    inputSchema: schema({}),
    annotations: READ_ONLY,
    async run(ctx) {
      const assetDb = await ctx.adapter.request(null, 'asset-db', 'query-ready');
      const scene = await ctx.adapter.request(null, 'scene', 'query-is-ready');
      const prefabs = await listPrefabs(ctx, { filter: 'db://assets/cocos-ui-studio/', limit: 100 });
      const info = {
        project: { path: ctx.projectPath, name: path.basename(ctx.projectPath) },
        cocosVersion: ctx.editor?.App?.version || null,
        extensionVersion: ctx.extensionVersion,
        ready: { assetDb: assetDb.ok && assetDb.value === true, scene: scene.ok && scene.value === true },
        importedPrefabs: prefabs.items.map((item) => item.url),
      };
      const lines = [
        `Cocos 工程：${info.project.path}（Cocos Creator ${info.cocosVersion || '?'}，Cocos UI Studio ${info.extensionVersion || '?'}）`,
        `编辑器：资源库${info.ready.assetDb ? '已就绪' : '未就绪'}，场景编辑器${info.ready.scene ? '已就绪' : '未就绪'}`,
        info.importedPrefabs.length ? `Cocos UI Studio 导入的 Prefab（${info.importedPrefabs.length}）：\n${info.importedPrefabs.map((url) => `  · ${url}`).join('\n')}` : '还没有用 Cocos UI Studio 导入过 Prefab。',
        '',
        '导入设计稿：preview_psd（只读，看图层路径和提示）→ import_psd（同名再次导入更新同一个 Prefab）。',
        '换皮：export_skin_psd（给美术的 PSD）→ 美术改图 → check_skin_psd（只读）→ apply_skin_psd（写回原图，先备份）。',
      ];
      return { ok: true, data: info, text: lines.join('\n') };
    },
  },
  {
    name: 'list_prefabs',
    title: 'List Prefabs',
    description: 'List Prefabs in the project (db:// URL and UUID), e.g. to pick one to reskin. Prefabs under db://assets/cocos-ui-studio/ were imported by this tool.',
    inputSchema: schema({
      filter: { type: 'string', description: 'Only URLs containing this text (case-insensitive).' },
      limit: { type: 'number', minimum: 1, maximum: 1000, description: 'Maximum number of results (default 200).' },
    }),
    annotations: READ_ONLY,
    async run(ctx, args) {
      const result = await listPrefabs(ctx, { filter: args.filter, limit: args.limit || 200 });
      const lines = [`Prefab ${result.total} 个${result.items.length < result.total ? `（列出前 ${result.items.length} 个）` : ''}：`];
      for (const item of result.items) lines.push(`  · ${item.url}  ${item.uuid}${item.importedByStudio ? '  （Cocos UI Studio 导入）' : ''}`);
      return { ok: true, data: result, text: lines.join('\n') };
    },
  },
  {
    name: 'preview_psd',
    title: 'Preview PSD import',
    description: `Read a PSD and report what import_psd would create, without changing the project: target Prefab (new or update), node/image/button/9-slice counts, warnings, the generated node tree, and every PSD layer path (use these paths as keys in layerNames rules). ${NAMING_HINT}`,
    inputSchema: schema({
      psdPath: { type: 'string', description: 'PSD file (absolute, or relative to the Cocos project folder).' },
      ...PSD_OPTIONS,
      layerLimit: { type: 'number', minimum: 1, maximum: 5000, description: 'Maximum layers/nodes to list (default 300).' },
    }, ['psdPath']),
    annotations: READ_ONLY,
    async run(ctx, args) {
      const report = await ctx.adapter.previewPsd(resolvePath(ctx, args.psdPath), { ...psdOptions(ctx, args), layerLimit: args.layerLimit, nodeLimit: args.layerLimit });
      const { layers, nodes, ...rest } = report;
      const text = [
        summaries.summarizePsdPreview(report),
        '',
        `生成的节点（${report.nodeCount}）：`,
        ...nodes.map((node) => `  ${node.path}  [${NODE_KIND[node.kind] || node.kind}${node.hidden ? '，不激活' : ''}]`),
        ...(nodes.length < report.nodeCount ? [`  …其余 ${report.nodeCount - nodes.length} 个`] : []),
        '',
        `PSD 图层路径（${report.layerCount}，写 layerNames 规则时用这些路径）：`,
        ...layers.map(layerLine),
        ...(layers.length < report.layerCount ? [`  …其余 ${report.layerCount - layers.length} 个（调大 layerLimit 可列出）`] : []),
      ].join('\n');
      return { ok: true, data: report, text, json: rest };
    },
  },
  {
    name: 'import_psd',
    title: 'Import PSD as Prefab',
    description: `Convert a PSD into a Cocos Prefab with images, Labels, Buttons and 9-slices, under db://assets/cocos-ui-studio/<name>/. Importing the same name again updates the same Prefab in place: Prefab and image UUIDs stay the same, and components/nodes added in Cocos are kept. Run preview_psd first. ${NAMING_HINT}`,
    inputSchema: schema({
      psdPath: { type: 'string', description: 'PSD file (absolute, or relative to the Cocos project folder).' },
      ...PSD_OPTIONS,
    }, ['psdPath']),
    annotations: UPDATES,
    async run(ctx, args) {
      const report = await ctx.adapter.importPsd(resolvePath(ctx, args.psdPath), psdOptions(ctx, args));
      return importResult(report);
    },
  },
  {
    name: 'import_package',
    title: 'Import project package',
    description: 'Import a Cocos UI Studio project package folder (manifest.json + uiir.json + assets/, exported by the web editor or the psd2package command) as a Prefab. Same update rules as import_psd.',
    inputSchema: schema({
      packageDir: { type: 'string', description: 'Package folder (absolute, or relative to the Cocos project folder).' },
    }, ['packageDir']),
    annotations: UPDATES,
    async run(ctx, args) {
      const report = await ctx.adapter.importPlan(buildImportPlan(resolvePath(ctx, args.packageDir)));
      return importResult(report);
    },
  },
  {
    name: 'export_skin_psd',
    title: 'Export reskin PSD',
    description: 'Reskin step 1: export any existing Prefab as a layered PSD for an artist. Creates a new folder "<Prefab name>_换皮" (never overwrites; adds _2, _3) containing <Prefab name>.psd, template.json and copies of the original images. Then either the artist edits the PSD in Photoshop (keep layer names and canvas size; layer styles/masks are fine) and saves it back into that folder, or someone opens the folder in the Cocos UI Studio web editor ("打开 Cocos 换皮文件夹"), replaces images per node or by file name, and exports a reskin package .zip; then call check_skin_psd with the PSD or the .zip. Only PNG images can be reskinned; text is reference only. Guide: resource cocos-ui-studio://docs/skin.',
    inputSchema: schema({
      prefab: { type: 'string', description: 'Prefab db:// URL (e.g. db://assets/ui/lobby.prefab) or UUID.' },
      outputDir: { type: 'string', description: 'Folder to create the "<Prefab name>_换皮" folder in (absolute, or relative to the Cocos project folder). Default: <project>/skin.' },
    }, ['prefab']),
    annotations: CREATES,
    async run(ctx, args) {
      const parentDir = args.outputDir ? resolvePath(ctx, args.outputDir) : path.join(ctx.projectPath, 'skin');
      fs.mkdirSync(parentDir, { recursive: true });
      const { events, ...report } = await ctx.adapter.exportSkinPsd(String(args.prefab), parentDir);
      return { ok: true, data: report, text: summaries.summarizeSkinExport(report) };
    },
  },
  {
    name: 'check_skin_psd',
    title: 'Check reskin PSD',
    description: 'Reskin step 2: for an edited reskin PSD (inside the folder made by export_skin_psd) or a reskin package .zip exported by the web editor, report which original images apply_skin_psd would overwrite, which nodes change, and which other Prefabs/scenes share those images. Does not change the project.',
    inputSchema: schema({
      psdPath: { type: 'string', description: 'The edited PSD (still inside its "<Prefab name>_换皮" folder), or the reskin package .zip exported by the web editor (or its unzipped folder). Absolute, or relative to the Cocos project folder.' },
    }, ['psdPath']),
    annotations: READ_ONLY,
    async run(ctx, args) {
      const report = await ctx.adapter.checkSkinPsd(resolvePath(ctx, args.psdPath));
      return { ok: true, data: report, text: summaries.summarizeSkinCheck(report) };
    },
  },
  {
    name: 'apply_skin_psd',
    title: 'Apply reskin PSD',
    description: 'Reskin step 3: write the changed images from an edited reskin PSD (or a web editor reskin package .zip) back over the original PNGs in the project. Image UUIDs, 9-slice settings and the Prefab file stay the same, so every place using these images shows the new skin. Originals are backed up to <project>/temp/cocos-ui-studio/skin-backup/<time>/ first. Images changed in the project since the export are skipped, not overwritten. Run check_skin_psd first and confirm with the user, because shared images change everywhere they are used.',
    inputSchema: schema({
      psdPath: { type: 'string', description: 'The edited PSD (still inside its "<Prefab name>_换皮" folder), or the reskin package .zip exported by the web editor (or its unzipped folder). Absolute, or relative to the Cocos project folder.' },
    }, ['psdPath']),
    annotations: OVERWRITES,
    async run(ctx, args) {
      const report = await ctx.adapter.applySkinPsd(resolvePath(ctx, args.psdPath));
      const updated = (report.images || []).filter((item) => item.status === 'updated').length;
      return { ok: !(updated === 0 && (report.errors || []).length > 0), data: report, text: summaries.summarizeSkinApply(report) };
    },
  },
];

const NODE_KIND = { container: '容器', image: '图片', text: '文字', button: '按钮' };
const LAYER_KIND = { group: '组', image: '图', text: '文字' };

function schema(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function layerLine(layer) {
  const rect = layer.rect ? ` ${layer.rect.x},${layer.rect.y} ${layer.rect.width}×${layer.rect.height}` : '';
  return `  ${layer.path}  [${LAYER_KIND[layer.kind] || layer.kind}${layer.hidden ? '，隐藏' : ''}]${rect}`;
}

/** 相对路径按 Cocos 工程目录算（AI 客户端的当前目录不一定是工程目录）。 */
function resolvePath(ctx, value) {
  const text = String(value || '').trim();
  if (!text) throw new TypeError('路径不能为空');
  return path.isAbsolute(text) ? path.normalize(text) : path.resolve(ctx.projectPath, text);
}

function psdOptions(ctx, args) {
  return {
    name: args.name,
    keepHidden: args.keepHidden,
    rulesFile: args.useRulesFile === false ? false : (args.rulesFile ? resolvePath(ctx, args.rulesFile) : undefined),
    layerNames: args.layerNames,
  };
}

function countBy(items, key) {
  const counts = {};
  for (const item of items || []) counts[item[key]] = (counts[item[key]] || 0) + 1;
  return counts;
}

function importResult(report) {
  const data = {
    status: report.status,
    mode: report.mode,
    prefab: { url: report.prefab?.url, uuid: report.prefab?.uuid, previousUuid: report.prefab?.previousUuid, sameUuid: report.prefab?.sameUuid },
    destinationRoot: report.destinationRoot,
    psdPath: report.psdPath,
    packageDir: report.packageDir,
    rulesFile: report.rulesFile,
    convert: report.convert?.stats,
    assets: countBy(report.assetDb?.assets, 'status'),
    nodes: report.scene?.build?.counters || null,
    unusedFiles: report.unusedFiles,
    errors: (report.errors || []).map((error) => error.message || String(error)),
    warnings: report.warnings,
  };
  return { ok: report.status !== 'completed-with-errors', data, text: summaries.summarizeReport(report) };
}

/** 工程里的 Prefab（只看 db://assets/）。 */
async function listPrefabs(ctx, { filter, limit = 200 } = {}) {
  const queried = await ctx.adapter.request(null, 'asset-db', 'query-assets', { ccType: 'cc.Prefab', pattern: 'db://assets/**/*' });
  if (!queried.ok) throw new Error(`查询 Prefab 失败：${queried.error?.message || '未知错误'}`);
  const needle = String(filter || '').toLowerCase();
  const all = (Array.isArray(queried.value) ? queried.value : [])
    .filter((info) => info && info.type === 'cc.Prefab' && String(info.url || '').startsWith('db://assets/'))
    .filter((info) => !needle || String(info.url).toLowerCase().includes(needle))
    .map((info) => ({ url: info.url, uuid: info.uuid, importedByStudio: String(info.url).startsWith('db://assets/cocos-ui-studio/') }))
    .sort((a, b) => a.url.localeCompare(b.url));
  return { total: all.length, items: all.slice(0, Math.max(1, Number(limit) || 200)) };
}

/** 结果正文：中文摘要 + 结构化数据（按 MCP 规范，结构化结果同时以 JSON 文本给出）。 */
function resultText(text, data) {
  return `${text}\n\n结果数据（JSON）：\n${JSON.stringify(data)}`;
}

class ToolError extends Error {}

/**
 * 工具注册表，接口和 Funplay 服务端要求的一致：listTools() 和 callToolDetailed(name, args) → { value, text }。
 * 工具一次只跑一个：导入和写回都要改资源库，并发容易互相干扰。
 */
function createToolRegistry({ editor = globalThis.Editor, getProjectPath, extensionVersion, log = () => {} } = {}) {
  let chain = Promise.resolve();
  const serialize = (task) => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };

  return {
    listTools() {
      return TOOLS.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { title: tool.title, ...tool.annotations },
      }));
    },

    async callToolDetailed(name, args) {
      const tool = TOOLS.find((item) => item.name === name);
      if (!tool) throw new Error(`没有这个工具：${name}`);
      return serialize(async () => {
        const started = Date.now();
        const ctx = { editor, projectPath: getProjectPath(), adapter: new Cocos38EditorAdapter(editor), extensionVersion };
        let result;
        try {
          validateArgs(tool, args || {});
          result = await tool.run(ctx, args || {});
        } catch (error) {
          log('warn', `${name} 失败（${Date.now() - started} ms）：${error.message}`);
          throw error;
        }
        const value = { ok: result.ok, tool: name, summary: result.text.split('\n')[0], data: result.json || result.data };
        const text = resultText(result.text, value.data);
        log('info', `${name} ${result.ok ? '完成' : '有错误'}（${Date.now() - started} ms）`);
        if (!result.ok) {
          // 失败也带上完整结果：服务端把 isError 标上，正文仍是摘要 + 数据
          const error = new ToolError(text);
          error.toolEnvelope = { ...value, data: result.data };
          throw error;
        }
        return { value: { ...value, data: result.data }, text };
      });
    },
  };
}

/** 只做必填和类型的基本检查，给 AI 清楚的报错（不引入 JSON Schema 校验库）。 */
function validateArgs(tool, args) {
  const { properties = {}, required = [] } = tool.inputSchema;
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') throw new TypeError(`缺少参数 ${key}`);
  }
  for (const [key, value] of Object.entries(args)) {
    const spec = properties[key];
    if (!spec) throw new TypeError(`不认识的参数 ${key}（可用：${Object.keys(properties).join('、') || '无'}）`);
    if (value === undefined || value === null) continue;
    const type = Array.isArray(value) ? 'array' : typeof value;
    if (spec.type === 'object' ? type !== 'object' : type !== spec.type) throw new TypeError(`参数 ${key} 应该是 ${spec.type}`);
  }
}

module.exports = { createToolRegistry, TOOL_NAMES: TOOLS.map((tool) => tool.name) };
