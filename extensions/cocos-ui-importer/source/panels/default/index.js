'use strict';

const { summarizeReport, summarizePsdPreview, summarizeSkinExport, summarizeSkinCheck, summarizeSkinApply } = require('../../summaries');

const LAST_PATH_KEY = 'cocos-ui-importer:last-package-path';
const LAST_SKIN_DIR_KEY = 'cocos-ui-importer:last-skin-export-dir';
const LAST_SKIN_PSD_KEY = 'cocos-ui-importer:last-skin-psd';
const LAST_SKIN_PREFAB_KEY = 'cocos-ui-importer:last-skin-prefab';

exports.template = `
  <section class="content">
    <h2>Cocos UI Studio</h2>

    <h3>导入设计稿</h3>
    <p>直接选 PSD，或选项目包目录（里面有 manifest.json、uiir.json 和 assets/）。同一个项目再次导入会更新同一个 Prefab，你在 Cocos 里加的组件和节点会保留。</p>
    <div class="row">
      <ui-input id="packagePath" placeholder="设计稿.psd，或项目包文件夹"></ui-input>
      <ui-button id="browsePsd">选择 PSD</ui-button>
      <ui-button id="browse">选择文件夹</ui-button>
    </div>
    <div class="actions">
      <ui-button id="preview">检查</ui-button>
      <ui-button id="import" class="blue">导入到 Cocos</ui-button>
    </div>

    <h3>给已有 Prefab 换皮</h3>
    <p>只换图片，节点、组件、脚本都不动；图片 UUID 不变，用到这些图的地方会一起换。</p>
    <ol class="steps">
      <li>
        <div class="step-title">① 导出给美术</div>
        <div class="row">
          <ui-input id="skinPrefab" placeholder="db://assets/ui/lobby.prefab"></ui-input>
          <ui-button id="skinPickPrefab">用选中的 Prefab</ui-button>
        </div>
        <div class="row">
          <ui-input id="skinExportDir" placeholder="导出到哪个文件夹（会在里面新建 “Prefab名_换皮”）"></ui-input>
          <ui-button id="skinBrowseDir">选择文件夹</ui-button>
        </div>
        <div class="actions">
          <ui-button id="skinExport" class="blue">导出换皮 PSD</ui-button>
          <ui-button id="skinReveal">打开文件夹</ui-button>
        </div>
      </li>
      <li>
        <div class="step-title">② 改图（二选一）</div>
        <div>· Photoshop：把导出的文件夹发给美术，改 PSD 后保存（不改图层名、不改画布大小；可以加图层样式、蒙版，或把一个图层拆成一组）。</div>
        <div>· 网页编辑器：“打开 Cocos 换皮文件夹”选这个文件夹，点节点换图或按文件名批量换，导出换皮包（.zip）。</div>
      </li>
      <li>
        <div class="step-title">③ 写回 Cocos</div>
        <div class="row">
          <ui-input id="skinPsd" placeholder="改好的 PSD（放回导出的文件夹里），或网页导出的换皮包 .zip"></ui-input>
          <ui-button id="skinBrowsePsd">选择文件</ui-button>
        </div>
        <div class="actions">
          <ui-button id="skinCheck">检查改动</ui-button>
          <ui-button id="skinApply" class="blue">应用换皮</ui-button>
        </div>
      </li>
    </ol>

    <h3>AI 助手（MCP）</h3>
    <p>开启后，Claude Code、Cursor 等 AI 客户端可以直接调用上面的导入设计稿和换皮（只监听本机）。</p>
    <div class="actions">
      <ui-button id="mcpToggle" class="blue">启动 MCP 服务</ui-button>
      <ui-button id="mcpWriteClaude">写入 Claude Code 配置</ui-button>
      <ui-button id="mcpWriteCursor">写入 Cursor 配置</ui-button>
      <ui-button id="mcpCopy">复制地址</ui-button>
    </div>
    <pre id="mcpStatus">正在读取 MCP 服务状态……</pre>

    <pre id="summary">等待操作。</pre>
    <details>
      <summary>完整报告</summary>
      <pre id="result"></pre>
    </details>
    <details>
      <summary>开发者工具（实机 Spike）</summary>
      <p>只读 probe 不会写入；安全 Spike 使用唯一目标 URL。</p>
      <ui-input id="spikeSource" placeholder="E:\\work\\cocos-ui-spike\\import-fixture\\assets\\button.png"></ui-input>
      <div class="actions">
        <ui-button id="probe">运行只读 Spike</ui-button>
        <ui-button id="safeSpike">安全 PNG + Prefab Spike</ui-button>
      </div>
    </details>
  </section>
`;

exports.style = `
  :host { display: block; padding: 16px; color: var(--color-normal-contrast); overflow: auto; }
  .content { display: grid; gap: 10px; }
  h2 { margin: 0; }
  h3 { margin: 8px 0 0; font-size: 14px; }
  p { margin: 0; }
  .row { display: flex; gap: 8px; }
  .row ui-input { flex: 1; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .steps { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; }
  .step-title { font-weight: bold; }
  .steps li { display: grid; gap: 6px; }
  pre { min-height: 60px; white-space: pre-wrap; word-break: break-word; margin: 0; }
  #mcpStatus { min-height: 0; }
  details summary { cursor: pointer; }
`;

exports.$ = {
  packagePath: '#packagePath',
  browse: '#browse',
  browsePsd: '#browsePsd',
  preview: '#preview',
  import: '#import',
  skinPrefab: '#skinPrefab',
  skinPickPrefab: '#skinPickPrefab',
  skinExportDir: '#skinExportDir',
  skinBrowseDir: '#skinBrowseDir',
  skinExport: '#skinExport',
  skinReveal: '#skinReveal',
  skinPsd: '#skinPsd',
  skinBrowsePsd: '#skinBrowsePsd',
  skinCheck: '#skinCheck',
  skinApply: '#skinApply',
  spikeSource: '#spikeSource',
  probe: '#probe',
  safeSpike: '#safeSpike',
  mcpToggle: '#mcpToggle',
  mcpWriteClaude: '#mcpWriteClaude',
  mcpWriteCursor: '#mcpWriteCursor',
  mcpCopy: '#mcpCopy',
  mcpStatus: '#mcpStatus',
  summary: '#summary',
  result: '#result',
};

function inputValue(element) {
  return String(element.value || '').trim();
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* 面板存储不可用时忽略 */ }
}

function recall(key) {
  try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
}

function show(panel, summary, detail) {
  panel.$.summary.textContent = summary;
  panel.$.result.textContent = detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2));
}

function isPsd(value) {
  return /\.psd$/i.test(value);
}

/** MCP 服务状态的说明文字。 */
function mcpStatusText(status) {
  if (!status.running) {
    return [
      '○ 未启动。',
      status.lastError ? `上次启动失败：${status.lastError.message}` : '启动后会显示给 AI 客户端用的地址；开关会记住，下次打开工程自动启动。',
    ].join('\n');
  }
  const lines = [`● 运行中：${status.url}`];
  if (status.fallback) lines.push(`注意：端口 ${status.fallback.requestedPort} 被占用，这次用的是 ${status.fallback.actualPort}；已写过的客户端配置要重新写一次。`);
  lines.push('下次打开这个工程会自动启动。');
  lines.push('Claude Code：点“写入 Claude Code 配置”（写到工程目录的 .mcp.json），在工程目录里打开 Claude Code 即可；');
  lines.push(`  或者在工程目录运行：${status.clients.claudeCode}`);
  lines.push('Cursor：点“写入 Cursor 配置”（写到工程目录的 .cursor/mcp.json）。');
  return lines.join('\n');
}

async function refreshMcp(panel) {
  try {
    const status = await Editor.Message.request('cocos-ui-importer', 'mcp-status');
    panel.mcpRunning = status.running;
    panel.$.mcpToggle.textContent = status.running ? '停止 MCP 服务' : '启动 MCP 服务';
    panel.$.mcpStatus.textContent = mcpStatusText(status);
    return status;
  } catch (error) {
    panel.$.mcpStatus.textContent = `读取 MCP 服务状态失败：${error.message}`;
    return null;
  }
}

async function run(panel, busyText, action) {
  show(panel, busyText);
  try {
    await action();
  } catch (error) {
    show(panel, `✗ ${error.message}`);
  }
}

exports.methods = {
  async browse() {
    try {
      const result = await Editor.Dialog.select({ title: '选择项目包目录', type: 'directory' });
      const picked = result?.filePaths?.[0];
      if (picked) {
        this.$.packagePath.value = picked;
        remember(LAST_PATH_KEY, picked);
      }
    } catch (error) {
      show(this, `无法打开选择框：${error.message}`);
    }
  },

  async browsePsd() {
    try {
      const result = await Editor.Dialog.select({ title: '选择设计稿 PSD', type: 'file', filters: [{ name: 'Photoshop', extensions: ['psd'] }] });
      const picked = result?.filePaths?.[0];
      if (picked) {
        this.$.packagePath.value = picked;
        remember(LAST_PATH_KEY, picked);
      }
    } catch (error) {
      show(this, `无法打开选择框：${error.message}`);
    }
  },

  async previewPackage() {
    const value = inputValue(this.$.packagePath);
    if (!value) return show(this, '请先选择 PSD 或项目包目录。');
    remember(LAST_PATH_KEY, value);
    if (isPsd(value)) {
      return run(this, '正在读 PSD……', async () => {
        const report = await Editor.Message.request('cocos-ui-importer', 'preview-psd', value);
        show(this, summarizePsdPreview(report), report);
      });
    }
    try {
      const preview = await Editor.Message.request('cocos-ui-importer', 'preview-package', value);
      const lines = [`项目：${preview.projectName}`, `Prefab：${preview.prefabUrl}`, `资源 ${preview.assetCount} 个`];
      if (preview.warningCount) lines.push(`提示 ${preview.warningCount} 条`);
      show(this, lines.join('\n'), preview);
    } catch (error) {
      show(this, `检查失败：${error.message}`);
    }
  },

  async importPackage() {
    const value = inputValue(this.$.packagePath);
    if (!value) return show(this, '请先选择 PSD 或项目包目录。');
    remember(LAST_PATH_KEY, value);
    show(this, '正在导入……');
    try {
      const report = await Editor.Message.request('cocos-ui-importer', isPsd(value) ? 'import-psd' : 'import-package', value);
      show(this, summarizeReport(report), report);
    } catch (error) {
      show(this, `未导入：${error.message}`);
    }
  },

  async pickSelectedPrefab() {
    try {
      const uuids = Editor.Selection.getSelected('asset') || [];
      for (const uuid of uuids) {
        const info = await Editor.Message.request('asset-db', 'query-asset-info', uuid);
        if (info?.type === 'cc.Prefab') {
          this.$.skinPrefab.value = info.url;
          remember(LAST_SKIN_PREFAB_KEY, info.url);
          return show(this, `已选 Prefab：${info.url}`);
        }
      }
      show(this, '请先在资源管理器里选中一个 Prefab。');
    } catch (error) {
      show(this, `读取选中资源失败：${error.message}`);
    }
  },

  async browseSkinDir() {
    try {
      const result = await Editor.Dialog.select({ title: '换皮 PSD 导出到哪个文件夹', type: 'directory' });
      const picked = result?.filePaths?.[0];
      if (picked) {
        this.$.skinExportDir.value = picked;
        remember(LAST_SKIN_DIR_KEY, picked);
      }
    } catch (error) {
      show(this, `无法打开选择框：${error.message}`);
    }
  },

  async browseSkinPsd() {
    try {
      const result = await Editor.Dialog.select({ title: '选择改好的 PSD 或网页导出的换皮包', type: 'file', filters: [{ name: 'PSD 或换皮包', extensions: ['psd', 'zip'] }] });
      const picked = result?.filePaths?.[0];
      if (picked) {
        this.$.skinPsd.value = picked;
        remember(LAST_SKIN_PSD_KEY, picked);
      }
    } catch (error) {
      show(this, `无法打开选择框：${error.message}`);
    }
  },

  async exportSkin() {
    const prefab = inputValue(this.$.skinPrefab);
    const dir = inputValue(this.$.skinExportDir);
    if (!prefab) return show(this, '请先填 Prefab（或在资源管理器选中后点“用选中的 Prefab”）。');
    if (!dir) return show(this, '请先选择导出到哪个文件夹。');
    remember(LAST_SKIN_PREFAB_KEY, prefab);
    remember(LAST_SKIN_DIR_KEY, dir);
    await run(this, '正在导出换皮 PSD……', async () => {
      const report = await Editor.Message.request('cocos-ui-importer', 'export-skin-psd', prefab, dir);
      this.lastSkinFolder = report.templateDir;
      this.$.skinPsd.value = report.psdPath;
      remember(LAST_SKIN_PSD_KEY, report.psdPath);
      show(this, summarizeSkinExport(report), report);
    });
  },

  async revealSkinFolder() {
    const psd = inputValue(this.$.skinPsd);
    const target = this.lastSkinFolder || (psd ? psd : inputValue(this.$.skinExportDir));
    if (!target) return show(this, '还没有导出过换皮 PSD。');
    try {
      await Editor.Message.request('cocos-ui-importer', 'reveal-path', target);
    } catch (error) {
      show(this, `打不开：${error.message}`);
    }
  },

  async checkSkin() {
    const psd = inputValue(this.$.skinPsd);
    if (!psd) return show(this, '请先选择改好的 PSD 或换皮包。');
    remember(LAST_SKIN_PSD_KEY, psd);
    await run(this, isPsd(psd) ? '正在对比 PSD 和原图……' : '正在读换皮包……', async () => {
      const report = await Editor.Message.request('cocos-ui-importer', 'check-skin-psd', psd);
      show(this, summarizeSkinCheck(report), report);
    });
  },

  async applySkin() {
    const psd = inputValue(this.$.skinPsd);
    if (!psd) return show(this, '请先选择改好的 PSD 或换皮包。');
    remember(LAST_SKIN_PSD_KEY, psd);
    await run(this, '正在换皮……', async () => {
      const report = await Editor.Message.request('cocos-ui-importer', 'apply-skin-psd', psd);
      show(this, summarizeSkinApply(report), report);
    });
  },

  async toggleMcp() {
    const running = this.mcpRunning;
    this.$.mcpStatus.textContent = running ? '正在停止……' : '正在启动……';
    try {
      await Editor.Message.request('cocos-ui-importer', running ? 'mcp-stop' : 'mcp-start');
    } catch (error) {
      show(this, `✗ ${error.message}`);
    }
    await refreshMcp(this);
  },

  async writeMcpConfig(target) {
    try {
      const written = await Editor.Message.request('cocos-ui-importer', 'mcp-write-client-config', target);
      const status = await refreshMcp(this);
      const how = target === 'claude'
        ? '在工程目录里打开 Claude Code，第一次会问是否使用这个 MCP 服务，选允许。'
        : 'Cursor 里打开这个工程目录，在 MCP 设置里启用 cocos-ui-studio。';
      const tip = status && !status.running ? '\n（MCP 服务还没启动，记得点“启动 MCP 服务”）' : '';
      show(this, `✓ 已写入 ${written.file}\n服务名 cocos-ui-studio，地址 ${written.entry.url}\n${how}${tip}`, written);
    } catch (error) {
      show(this, `✗ ${error.message}`);
    }
  },

  async writeMcpClaude() {
    return exports.methods.writeMcpConfig.call(this, 'claude');
  },

  async writeMcpCursor() {
    return exports.methods.writeMcpConfig.call(this, 'cursor');
  },

  async copyMcpUrl() {
    const status = await refreshMcp(this);
    if (!status) return;
    try {
      require('electron').clipboard.writeText(status.url);
      show(this, `已复制：${status.url}${status.running ? '' : '\n（MCP 服务还没启动）'}`);
    } catch (error) {
      show(this, `复制失败，请手动复制：${status.url}`);
    }
  },

  async runProbe() {
    try {
      show(this, '只读 Spike 结果见完整报告。', await Editor.Message.request('cocos-ui-importer', 'run-spike', {
        mode: 'probe',
        sourcePath: inputValue(this.$.spikeSource) || undefined,
      }));
    } catch (error) {
      show(this, `Spike 失败：${error.message}`);
    }
  },

  async runSafeSpike() {
    const sourcePath = inputValue(this.$.spikeSource);
    if (!sourcePath) return show(this, '安全 Spike 需要明确 PNG 路径；未执行任何写入。');
    try {
      show(this, '安全 Spike 结果见完整报告。', await Editor.Message.request('cocos-ui-importer', 'run-spike', { mode: 'safe-import', sourcePath }));
    } catch (error) {
      show(this, `安全 Spike 失败：${error.message}`);
    }
  },
};

// 给 e2e 和单元测试用（实现在 source/summaries.js，MCP 工具也用它）
exports.summaries = { summarizeReport, summarizePsdPreview, summarizeSkinExport, summarizeSkinCheck, summarizeSkinApply };

exports.ready = function ready() {
  const fill = (element, key) => {
    const value = recall(key);
    if (value) element.value = value;
  };
  fill(this.$.packagePath, LAST_PATH_KEY);
  fill(this.$.skinPrefab, LAST_SKIN_PREFAB_KEY);
  fill(this.$.skinExportDir, LAST_SKIN_DIR_KEY);
  fill(this.$.skinPsd, LAST_SKIN_PSD_KEY);
  // 直接调模块里的方法：Cocos 面板实例上没有 this.methods
  const on = (element, method) => element.addEventListener('click', () => exports.methods[method].call(this));
  on(this.$.browse, 'browse');
  on(this.$.browsePsd, 'browsePsd');
  on(this.$.preview, 'previewPackage');
  on(this.$.import, 'importPackage');
  on(this.$.skinPickPrefab, 'pickSelectedPrefab');
  on(this.$.skinBrowseDir, 'browseSkinDir');
  on(this.$.skinBrowsePsd, 'browseSkinPsd');
  on(this.$.skinExport, 'exportSkin');
  on(this.$.skinReveal, 'revealSkinFolder');
  on(this.$.skinCheck, 'checkSkin');
  on(this.$.skinApply, 'applySkin');
  on(this.$.mcpToggle, 'toggleMcp');
  on(this.$.mcpWriteClaude, 'writeMcpClaude');
  on(this.$.mcpWriteCursor, 'writeMcpCursor');
  on(this.$.mcpCopy, 'copyMcpUrl');
  on(this.$.probe, 'runProbe');
  on(this.$.safeSpike, 'runSafeSpike');
  // MCP 服务也可能被 AI 客户端之外的地方启动/停止（打开工程时自动启动等），定时刷新状态
  refreshMcp(this);
  this.mcpTimer = setInterval(() => refreshMcp(this), 2000);
};

exports.close = function close() {
  clearInterval(this.mcpTimer);
};

// 给单元测试用
exports.mcpStatusText = mcpStatusText;
