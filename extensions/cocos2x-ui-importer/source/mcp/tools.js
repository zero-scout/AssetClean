'use strict';

const fs = require('fs');
const path = require('path');
const { Cocos24EditorAdapter } = require('../importer');

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const UPDATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const CREATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const OVERWRITES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const PSD_OPTIONS = {
  name: { type: 'string', description: 'Project name under db://assets/cocos-ui-studio/<name>/.' },
  keepHidden: { type: 'boolean', description: 'Also import hidden layers.' },
  rulesFile: { type: 'string', description: 'Optional import rules JSON file.' },
  useRulesFile: { type: 'boolean', description: 'Set false to ignore <psd>.rules.json.' },
  layerNames: { type: 'object', additionalProperties: { type: 'string' }, description: 'Per-layer naming override rules.' },
};

function schema(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function resolvePath(ctx, value) {
  const text = String(value || '').trim();
  if (!text) throw new TypeError('路径不能为空');
  return path.isAbsolute(text) ? path.normalize(text) : path.resolve(ctx.projectPath, text);
}

function resultText(text, data) {
  return `${text}\n\n结果数据（JSON）：\n${JSON.stringify(data)}`;
}

const TOOLS = [
  {
    name: 'get_studio_info',
    title: 'AssetClean Cocos 2.x info',
    description: 'Show the Cocos Creator 2.x project path and prefabs imported by AssetClean.',
    inputSchema: schema({}),
    annotations: READ_ONLY,
    async run(ctx) {
      const prefabs = await ctx.adapter.queryPrefabs('db://assets/cocos-ui-studio/', 100);
      const info = {
        engine: 'cocos-creator-2.x',
        project: { path: ctx.projectPath, name: path.basename(ctx.projectPath) },
        extensionVersion: ctx.extensionVersion || '0.5.0',
        importedPrefabs: prefabs.items.map((i) => i.url),
      };
      const text = [
        `Cocos Creator 2.x 工程：${info.project.path}（AssetClean UI ${info.extensionVersion}）`,
        info.importedPrefabs.length
          ? `已导入 Prefab（${info.importedPrefabs.length}）：\n${info.importedPrefabs.map((u) => `  · ${u}`).join('\n')}`
          : '还没有导入过 Prefab。',
      ].join('\n');
      return { ok: true, data: info, text };
    },
  },
  {
    name: 'list_prefabs',
    title: 'List Prefabs',
    description: 'List .prefab assets in the Cocos 2.x project.',
    inputSchema: schema({
      filter: { type: 'string', description: 'Substring filter for db:// URL.' },
      limit: { type: 'number', minimum: 1, maximum: 1000 },
    }),
    annotations: READ_ONLY,
    async run(ctx, args) {
      const res = await ctx.adapter.queryPrefabs(args.filter, args.limit || 200);
      const text = [`Prefab ${res.total} 个：`, ...res.items.map((i) => `  · ${i.url}  ${i.uuid || ''}`)].join('\n');
      return { ok: true, data: res, text };
    },
  },
  {
    name: 'preview_psd',
    title: 'Preview PSD import',
    description: 'Read a PSD and report generated Cocos 2.x nodes and warnings without modifying the project.',
    inputSchema: schema({ psdPath: { type: 'string' }, ...PSD_OPTIONS, layerLimit: { type: 'number', minimum: 1, maximum: 5000 } }, ['psdPath']),
    annotations: READ_ONLY,
    async run(ctx, args) {
      const r = await ctx.adapter.previewPsd(resolvePath(ctx, args.psdPath), {
        name: args.name,
        keepHidden: args.keepHidden,
        rulesFile: args.useRulesFile === false ? false : (args.rulesFile ? resolvePath(ctx, args.rulesFile) : undefined),
        layerNames: args.layerNames,
        layerLimit: args.layerLimit,
        nodeLimit: args.layerLimit,
      });
      return { ok: true, data: r, text: `设计稿 ${r.psdPath}：节点 ${r.stats.nodes}，按钮 ${r.stats.buttons}，九宫格 ${r.stats.slicedImages}` };
    },
  },
  {
    name: 'import_psd',
    title: 'Import PSD as Cocos 2.x Prefab',
    description: 'Convert a PSD into a Cocos 2.x Prefab (updating in-place on repeat imports and keeping user components/child nodes).',
    inputSchema: schema({ psdPath: { type: 'string' }, ...PSD_OPTIONS }, ['psdPath']),
    annotations: UPDATES,
    async run(ctx, args) {
      const r = await ctx.adapter.importPsd(resolvePath(ctx, args.psdPath), {
        name: args.name,
        keepHidden: args.keepHidden,
        rulesFile: args.useRulesFile === false ? false : (args.rulesFile ? resolvePath(ctx, args.rulesFile) : undefined),
        layerNames: args.layerNames,
      });
      return { ok: r.status !== 'failed', data: r, text: `✓ 已导入 ${r.prefab.url}（${r.mode === 'update' ? '增量更新' : '新建'}）` };
    },
  },
  {
    name: 'import_package',
    title: 'Import project package',
    description: 'Import an AssetClean .zip or unpacked project package folder as a Cocos 2.x Prefab.',
    inputSchema: schema({ packageDir: { type: 'string', description: 'Package folder or .zip path.' } }, ['packageDir']),
    annotations: UPDATES,
    async run(ctx, args) {
      const r = await ctx.adapter.importPackage(resolvePath(ctx, args.packageDir));
      return { ok: r.status !== 'failed', data: r, text: `✓ 已导入 ${r.prefab.url}（${r.mode === 'update' ? '增量更新' : '新建'}）` };
    },
  },
  {
    name: 'export_skin_psd',
    title: 'Export reskin PSD',
    description: 'Export an existing Cocos 2.x Prefab into a layered reskin PSD folder.',
    inputSchema: schema({ prefab: { type: 'string' }, outputDir: { type: 'string' } }, ['prefab']),
    annotations: CREATES,
    async run(ctx, args) {
      const outDir = args.outputDir ? resolvePath(ctx, args.outputDir) : path.join(ctx.projectPath, 'skin');
      fs.mkdirSync(outDir, { recursive: true });
      const r = await ctx.adapter.exportSkinPsd(String(args.prefab), outDir);
      return { ok: true, data: r, text: `✓ 已导出换皮模板：${r.psdPath}` };
    },
  },
  {
    name: 'check_skin_psd',
    title: 'Check reskin PSD / .zip',
    description: 'Preview which PNG images and prefabs apply_skin_psd will overwrite.',
    inputSchema: schema({ psdPath: { type: 'string' } }, ['psdPath']),
    annotations: READ_ONLY,
    async run(ctx, args) {
      const r = await ctx.adapter.checkSkinPsd(resolvePath(ctx, args.psdPath));
      return { ok: true, data: r, text: `检查完成：待写回 ${r.images.length} 张原图` };
    },
  },
  {
    name: 'apply_skin_psd',
    title: 'Apply reskin PSD / .zip',
    description: 'Back up originals and overwrite modified PNG files in-place without changing Cocos 2.x .meta UUIDs.',
    inputSchema: schema({ psdPath: { type: 'string' } }, ['psdPath']),
    annotations: OVERWRITES,
    async run(ctx, args) {
      const r = await ctx.adapter.applySkinPsd(resolvePath(ctx, args.psdPath));
      const updated = (r.images || []).filter((i) => i.status === 'updated').length;
      return { ok: !(updated === 0 && (r.errors || []).length > 0), data: r, text: `换皮写回：更新 ${updated} 张，错误 ${(r.errors || []).length} 个` };
    },
  },
];

function createToolRegistry({ editor = globalThis.Editor, getProjectPath, extensionVersion, log = () => {} } = {}) {
  let chain = Promise.resolve();
  const serialize = (task) => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };
  return {
    listTools() {
      return TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
    },
    async callToolDetailed(name, args) {
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) throw new Error(`未知工具：${name}`);
      const projectPath = getProjectPath ? getProjectPath() : (editor?.Project?.path || process.cwd());
      const adapter = new Cocos24EditorAdapter({ editor, projectPath });
      const ctx = { editor, adapter, projectPath, extensionVersion, log };
      return serialize(async () => {
        const res = await tool.run(ctx, args || {});
        if (!res.ok) {
          const err = new Error(res.text || '工具执行失败');
          err.toolEnvelope = res.data;
          throw err;
        }
        return { value: { data: res.data }, text: resultText(res.text, res.data) };
      });
    },
  };
}

module.exports = { TOOLS, createToolRegistry };
