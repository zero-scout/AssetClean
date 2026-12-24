'use strict';

const { buildImportPlan, Cocos38EditorAdapter } = require('./importer');
const { McpService } = require('./mcp/service');
const manifest = require('../package.json');

/** MCP 服务（给 Claude Code、Cursor 等 AI 客户端用），一个编辑器进程一个。 */
let mcp = null;
function mcpService() {
  if (!mcp) mcp = new McpService({ extensionVersion: manifest.version });
  return mcp;
}

function summarizePlan(plan) {
  return {
    projectName: plan.mapped.projectName,
    prefabUrl: plan.prefabUrl,
    assetCount: plan.assets.length,
    warningCount: plan.mapped.warnings.length,
    warnings: plan.mapped.warnings,
    editorStatus: new Cocos38EditorAdapter().getStatus(),
  };
}

const methods = {
  openPanel() {
    if (!globalThis.Editor?.Panel?.open) {
      throw new Error('未检测到 Cocos Creator 编辑器面板 API。');
    }
    return Editor.Panel.open('cocos-ui-importer.default');
  },

  previewPackage(packageDir) {
    return summarizePlan(buildImportPlan(packageDir));
  },

  /** 设计稿预览：读 PSD 算出会生成什么，不改工程。 */
  async previewPsd(psdFile, options) {
    return new Cocos38EditorAdapter().previewPsd(psdFile, options || {});
  },

  /** 直接从 PSD 导入（同名再次导入更新同一个 Prefab）。 */
  async importPsd(psdFile, options) {
    return new Cocos38EditorAdapter().importPsd(psdFile, options || {});
  },

  /** MCP 服务：状态、启动（记住开关）、停止、把地址写进 AI 客户端配置。 */
  mcpStatus() {
    return mcpService().status();
  },
  async mcpStart(options) {
    return mcpService().start(options || {});
  },
  async mcpStop(options) {
    return mcpService().stop(options || {});
  },
  mcpWriteClientConfig(target) {
    return mcpService().writeClientConfig(target);
  },

  async importPackage(packageDir) {
    const plan = buildImportPlan(packageDir);
    return new Cocos38EditorAdapter().importPlan(plan);
  },

  /** 换皮：导出已有 Prefab 的换皮模板。 */
  async exportSkinTemplate(prefabRef, outDir) {
    return new Cocos38EditorAdapter().exportSkinTemplate(prefabRef, outDir);
  },

  /** 换皮：把换皮包写回原图。 */
  async applySkin(skinDir) {
    return new Cocos38EditorAdapter().applySkinPackage(skinDir);
  },

  /** 一键换皮：Prefab → “<名字>_换皮” 文件夹（含给美术的 PSD）。 */
  async exportSkinPsd(prefabRef, parentDir) {
    return new Cocos38EditorAdapter().exportSkinPsd(prefabRef, parentDir);
  },

  /** 一键换皮：检查改好的 PSD 会写回哪些图（不改工程）。 */
  async checkSkinPsd(psdFile) {
    return new Cocos38EditorAdapter().checkSkinPsd(psdFile);
  },

  /** 一键换皮：把改好的 PSD 写回原图。 */
  async applySkinPsd(psdFile) {
    return new Cocos38EditorAdapter().applySkinPsd(psdFile);
  },

  /** 在资源管理器里显示文件或文件夹。 */
  revealPath(target) {
    const { shell } = require('electron');
    if (!target || !require('fs').existsSync(target)) throw new Error(`路径不存在：${target}`);
    if (require('fs').statSync(target).isDirectory()) return shell.openPath(target);
    shell.showItemInFolder(target);
    return '';
  },

  /**
   * 显式触发 Cocos 3.8.8 API Spike。默认只读；写入路径必须明确传 mode=safe-import。
   */
  async runSpike(options = {}) {
    return new Cocos38EditorAdapter().runSpike(options || {});
  },
};

module.exports = {
  load() {
    // MCP 服务：用户上次开着就自动启动（开关记在工程 local/ 里）
    if (mcpService().readSettings().enabled) {
      mcpService().start({ remember: false }).catch((error) => console.error('[cocos-ui-importer][mcp]', error.message));
    }
    // 仅当用户显式设置环境变量时自动触发，默认绝不碰项目资产。
    const trigger = String(process.env.COCOS_UI_STUDIO_SPIKE || '').trim().toLowerCase();
    if (trigger !== 'probe' && trigger !== 'safe-import') return;
    const sourcePath = process.env.COCOS_UI_STUDIO_SPIKE_SOURCE || undefined;
    setTimeout(() => {
      methods.runSpike({ mode: trigger, sourcePath })
        .then((report) => console.info(`[cocos-ui-importer][spike][env-result] ${JSON.stringify(report)}`))
        .catch((error) => console.error('[cocos-ui-importer][spike][env-error]', error));
    }, 1500);
  },
  unload() {
    // 关掉端口但不改开关：下次打开工程照常自动启动
    if (mcp) mcp.stop({ remember: false }).catch(() => {});
    mcp = null;
  },
  methods,
};
