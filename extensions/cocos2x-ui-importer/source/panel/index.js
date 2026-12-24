'use strict';

Editor.Panel.extend({
  style: `
    :host { display: flex; flex-direction: column; padding: 14px; gap: 12px; font-family: sans-serif; color: #ddd; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    input[type=text] { flex: 1; padding: 6px 8px; background: #222; color: #eee; border: 1px solid #444; border-radius: 4px; }
    button { padding: 6px 12px; cursor: pointer; background: #333; color: #eee; border: 1px solid #555; border-radius: 4px; }
    button.primary { background: #c96442; border-color: #c96442; color: #fff; }
    pre { flex: 1; margin: 0; padding: 10px; background: #191919; border: 1px solid #333; border-radius: 4px; overflow: auto; white-space: pre-wrap; }
  `,
  template: `
    <h3>AssetClean UI · Cocos Creator 2.x</h3>
    <div class="row">
      <input id="pkgInput" type="text" placeholder="PSD 文件或 .zip 项目包路径" />
      <button id="btnImportPkg" class="primary">导入项目包 / PSD</button>
    </div>
    <div class="row">
      <input id="skinPrefab" type="text" placeholder="换皮目标 Prefab（db://assets/...prefab）" />
      <button id="btnExportSkin">导出换皮模板</button>
    </div>
    <div class="row">
      <input id="skinInput" type="text" placeholder="修改后的换皮 PSD 或 .zip" />
      <button id="btnApplySkin">应用换皮（备份原图）</button>
    </div>
    <div class="row">
      <button id="btnMcpToggle">启动本机 MCP</button>
      <button id="btnWriteClaude">写入 .mcp.json</button>
      <button id="btnWriteCursor">写入 Cursor 配置</button>
    </div>
    <pre id="log">就绪：支持 PSD 直导、.zip 项目包导入、换皮回流与 8 个 MCP 工具。</pre>
  `,
  $: {
    pkgInput: '#pkgInput',
    btnImportPkg: '#btnImportPkg',
    skinPrefab: '#skinPrefab',
    btnExportSkin: '#btnExportSkin',
    skinInput: '#skinInput',
    btnApplySkin: '#btnApplySkin',
    btnMcpToggle: '#btnMcpToggle',
    btnWriteClaude: '#btnWriteClaude',
    btnWriteCursor: '#btnWriteCursor',
    log: '#log',
  },
  ready() {
    const out = (v) => { this.$log.textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2); };
    this.$btnImportPkg.addEventListener('click', () => {
      const p = this.$pkgInput.value.trim();
      const msg = p.toLowerCase().endsWith('.psd') ? 'cocos2x-ui-importer:import-psd' : 'cocos2x-ui-importer:import-package';
      Editor.Ipc.sendToMain(msg, p, (err, res) => out(err || res));
    });
    this.$btnExportSkin.addEventListener('click', () => {
      Editor.Ipc.sendToMain('cocos2x-ui-importer:export-skin', this.$skinPrefab.value.trim(), '', (err, res) => out(err || res));
    });
    this.$btnApplySkin.addEventListener('click', () => {
      Editor.Ipc.sendToMain('cocos2x-ui-importer:apply-skin', this.$skinInput.value.trim(), (err, res) => out(err || res));
    });
    this.$btnMcpToggle.addEventListener('click', () => {
      Editor.Ipc.sendToMain('cocos2x-ui-importer:mcp-status', (e, s) => {
        const next = s?.running ? 'cocos2x-ui-importer:mcp-stop' : 'cocos2x-ui-importer:mcp-start';
        Editor.Ipc.sendToMain(next, (err, res) => out(err || res));
      });
    });
    this.$btnWriteClaude.addEventListener('click', () => Editor.Ipc.sendToMain('cocos2x-ui-importer:mcp-write-config', 'claude', (err, res) => out(err || res)));
    this.$btnWriteCursor.addEventListener('click', () => Editor.Ipc.sendToMain('cocos2x-ui-importer:mcp-write-config', 'cursor', (err, res) => out(err || res)));
  },
});
