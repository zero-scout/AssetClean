'use strict';

// MCP 服务：用官方 MCP SDK 的客户端（和 Claude Code、Cursor 同一套协议实现）连上扩展里的服务，
// Cocos 编辑器用 mock 代替。导入/换皮本身的正确性由 importer、skin 测试和 Cocos 实机 e2e 覆盖。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { McpService, projectIdentity, projectPort } = require('../source/mcp/service');
const { createToolRegistry } = require('../source/mcp/tools');
const { mcpStatusText } = require('../source/panels/default/index.js');

const PSD_CORE = path.join(__dirname, '..', 'dist', 'psd-core.cjs');

function tempDir(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-ui-mcp-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

/** 只模拟 MCP 工具用到的编辑器消息。 */
function createEditor(projectDir, { prefabs = [], delay = 0, onQuery } = {}) {
  return {
    App: { version: '3.8.8' },
    Project: { path: projectDir },
    Message: {
      async request(channel, message, ...args) {
        if (channel === 'asset-db' && message === 'query-ready') return true;
        if (channel === 'scene' && message === 'query-is-ready') return true;
        if (channel === 'asset-db' && message === 'query-assets') {
          onQuery?.('start');
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          onQuery?.('end');
          return [...prefabs, { url: 'db://internal/x.prefab', uuid: 'internal', type: 'cc.Prefab' }, { url: 'db://assets/a.png', uuid: 'png', type: 'cc.ImageAsset' }];
        }
        if (channel === 'asset-db' && message === 'query-asset-info') return prefabs.find((item) => item.url === args[0] || item.uuid === args[0]) || null;
        throw new Error(`未处理 mock 消息：${channel}/${message}`);
      },
    },
  };
}

/** 扩展目录（只放 MCP 资源要读的说明文档）。 */
function extensionRoot(base) {
  const root = path.join(base, 'extension');
  fs.mkdirSync(path.join(root, 'dist', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'docs', 'psd-naming.md'), '# PSD 图层命名规范\n\nbtn_ 是按钮。\n');
  fs.writeFileSync(path.join(root, 'dist', 'docs', 'skin.md'), '# 换皮\n');
  return root;
}

async function startService(t, options = {}) {
  const base = tempDir(t);
  const project = path.join(base, 'My Game');
  fs.mkdirSync(project, { recursive: true });
  const editor = createEditor(project, options);
  const service = new McpService({ editor, extensionVersion: '0.5.0', extensionRoot: extensionRoot(base), log: () => {} });
  const status = await service.start({ remember: false, port: 0 });
  t.after(() => service.stop({ remember: false }));
  return { base, project, editor, service, status };
}

async function connect(t, url) {
  const { Client } = require('@modelcontextprotocol/sdk/client');
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: 'cocos-ui-studio-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  t.after(() => client.close());
  return client;
}

function rpc(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
}

/** 用 ag-psd 写一个小 PSD：背景 + 一个按钮 + 一个隐藏图层。 */
function writeSamplePsd(file) {
  const { writePsd } = require('ag-psd');
  const image = (width, height, rgba) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < data.length; index += 4) data.set(rgba, index);
    return { width, height, data };
  };
  const psd = {
    width: 200,
    height: 100,
    children: [
      { name: 'bg', left: 0, top: 0, right: 200, bottom: 100, imageData: image(200, 100, [20, 40, 80, 255]) },
      { name: 'ok', left: 10, top: 10, right: 70, bottom: 40, imageData: image(60, 30, [200, 120, 20, 255]) },
      { name: 'secret', hidden: true, left: 100, top: 10, right: 140, bottom: 50, imageData: image(40, 40, [255, 0, 0, 255]) },
    ],
  };
  fs.writeFileSync(file, Buffer.from(writePsd(psd, { generateThumbnail: false })));
  return file;
}

test('MCP 服务：官方 SDK 客户端能连上，列出 8 个工具，只读/会覆盖标注正确', async (t) => {
  const { status, project } = await startService(t);
  assert.equal(status.running, true);
  assert.match(status.url, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/mcp/project/${projectIdentity(project)}/$`));

  const client = await connect(t, status.url);
  assert.match(client.getServerVersion().name, /Cocos UI Studio - My Game/);
  assert.match(client.getInstructions(), /preview_psd/);
  assert.ok(client.getInstructions().includes(project));

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ['get_studio_info', 'list_prefabs', 'preview_psd', 'import_psd', 'import_package', 'export_skin_psd', 'check_skin_psd', 'apply_skin_psd']);
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  for (const name of ['get_studio_info', 'list_prefabs', 'preview_psd', 'check_skin_psd']) assert.equal(byName[name].annotations.readOnlyHint, true, name);
  assert.equal(byName.apply_skin_psd.annotations.destructiveHint, true);
  assert.equal(byName.import_psd.annotations.readOnlyHint, false);
  assert.deepEqual(byName.preview_psd.inputSchema.required, ['psdPath']);
});

test('MCP 工具：get_studio_info、list_prefabs 返回中文摘要和结构化结果', async (t) => {
  const prefabs = [
    { url: 'db://assets/ui/lobby.prefab', uuid: 'u-lobby', type: 'cc.Prefab' },
    { url: 'db://assets/cocos-ui-studio/popup/popup.prefab', uuid: 'u-popup', type: 'cc.Prefab' },
  ];
  const { status, project } = await startService(t, { prefabs });
  const client = await connect(t, status.url);

  const info = await client.callTool({ name: 'get_studio_info', arguments: {} });
  assert.equal(info.isError, undefined);
  assert.match(info.content[0].text, /^Cocos 工程：/);
  assert.deepEqual(info.structuredContent.data.importedPrefabs, ['db://assets/cocos-ui-studio/popup/popup.prefab']);
  assert.equal(info.structuredContent.data.project.path, project);
  assert.equal(info.structuredContent.data.ready.scene, true);

  const listed = await client.callTool({ name: 'list_prefabs', arguments: { filter: 'LOBBY' } });
  assert.deepEqual(listed.structuredContent.data.items, [{ url: 'db://assets/ui/lobby.prefab', uuid: 'u-lobby', importedByStudio: false }]);
  const all = await client.callTool({ name: 'list_prefabs', arguments: {} });
  assert.equal(all.structuredContent.data.total, 2, '不列 db://internal 和非 Prefab');
});

test('MCP 工具：参数错误、文件不存在时返回 isError 和中文原因，不抛到客户端', async (t) => {
  const { status } = await startService(t);
  const client = await connect(t, status.url);

  const missing = await client.callTool({ name: 'check_skin_psd', arguments: {} });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /缺少参数 psdPath/);

  const unknown = await client.callTool({ name: 'list_prefabs', arguments: { pattern: 'x' } });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /不认识的参数 pattern/);

  const wrongType = await client.callTool({ name: 'import_psd', arguments: { psdPath: 'a.psd', keepHidden: 'yes' } });
  assert.match(wrongType.content[0].text, /参数 keepHidden 应该是 boolean/);

  const notFound = await client.callTool({ name: 'check_skin_psd', arguments: { psdPath: 'skin/没有这个.psd' } });
  assert.equal(notFound.isError, true);
  assert.match(notFound.content[0].text, /请选择改好的 \.psd 文件/);
});

test('MCP 工具：preview_psd 列出图层路径和生成的节点，layerNames 规则生效，相对路径按工程目录算', { skip: !fs.existsSync(PSD_CORE) && '先运行 npm run build:extension' }, async (t) => {
  const { status, project } = await startService(t);
  writeSamplePsd(path.join(project, 'design.psd'));
  const client = await connect(t, status.url);

  const plain = await client.callTool({ name: 'preview_psd', arguments: { psdPath: 'design.psd' } });
  assert.equal(plain.isError, undefined, plain.content[0].text);
  const report = plain.structuredContent.data;
  assert.equal(report.psdPath, path.join(project, 'design.psd'));
  assert.equal(report.prefabUrl, 'db://assets/cocos-ui-studio/design/design.prefab');
  assert.equal(report.prefabExists, false);
  assert.deepEqual(report.layers.map((layer) => layer.path), ['secret', 'ok', 'bg']);
  assert.equal(report.stats.buttons, 0);
  assert.match(plain.content[0].text, /PSD 图层路径（3/);
  assert.match(plain.content[0].text, /secret {2}\[图，隐藏\]/);
  assert.match(plain.content[0].text, /这一步只读 PSD，没有改工程/);

  const renamed = await client.callTool({ name: 'preview_psd', arguments: { psdPath: 'design.psd', name: 'popup', layerNames: { ok: 'btn_ok', nope: '@merge' } } });
  const after = renamed.structuredContent.data;
  assert.equal(after.stats.buttons, 1, '规则把 ok 改成了按钮');
  assert.equal(after.prefabUrl, 'db://assets/cocos-ui-studio/popup/popup.prefab');
  assert.ok(after.nodes.some((node) => node.path === 'btn_ok' && node.kind === 'button'), JSON.stringify(after.nodes));
  assert.ok(after.warnings.some((warning) => warning.includes('nope')), '没匹配上的规则要提示');

  // PSD 旁边的规则文件自动生效；useRulesFile=false 可以关掉
  fs.writeFileSync(path.join(project, 'design.rules.json'), JSON.stringify({ layers: { ok: 'btn_ok' } }));
  const sidecar = await client.callTool({ name: 'preview_psd', arguments: { psdPath: 'design.psd' } });
  assert.equal(sidecar.structuredContent.data.stats.buttons, 1);
  assert.equal(sidecar.structuredContent.data.rulesFile, path.join(project, 'design.rules.json'));
  const ignored = await client.callTool({ name: 'preview_psd', arguments: { psdPath: 'design.psd', useRulesFile: false } });
  assert.equal(ignored.structuredContent.data.stats.buttons, 0);
});

test('MCP 资源：两份使用说明可以读', async (t) => {
  const { status } = await startService(t);
  const client = await connect(t, status.url);
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((item) => item.uri), ['cocos-ui-studio://docs/psd-naming', 'cocos-ui-studio://docs/skin']);
  const doc = await client.readResource({ uri: 'cocos-ui-studio://docs/psd-naming' });
  assert.match(doc.contents[0].text, /btn_ 是按钮/);
});

test('MCP 安全：拒绝网页来源、拒绝别的工程的地址；旧式地址只读工具能用，会改工程的要 expected_context', async (t) => {
  const { status } = await startService(t);
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } };

  const fromWeb = await rpc(status.url, init, { Origin: 'https://evil.example.com' });
  assert.equal(fromWeb.status, 403);

  // AUDIT-P0-02：本机任意端口网页（如 localhost:3000 / 127.0.0.1:5173）带 Origin 同样一律拦截，且拦截 DNS Rebinding Host
  const fromLocalWeb = await rpc(status.url, init, { Origin: 'http://localhost:3000' });
  assert.equal(fromLocalWeb.status, 403);
  const fromLoopbackWeb = await rpc(status.url, init, { Origin: 'http://127.0.0.1:5173' });
  assert.equal(fromLoopbackWeb.status, 403);

  const http = require('node:http');
  const parsed = new URL(status.url);
  const rebindStatus = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname,
        method: 'POST',
        headers: {
          Host: `evil.rebind.attacker:${parsed.port}`,
          'Content-Type': 'application/json',
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(init));
  });
  assert.equal(rebindStatus, 403);

  const otherProject = status.url.replace(/project\/[0-9a-f]+\//, 'project/000000000000000000000000/');
  assert.equal((await rpc(otherProject, init)).status, 409);

  const legacy = new URL('/', status.url).href;
  const readOnly = await (await rpc(legacy, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_studio_info', arguments: {} } })).json();
  assert.equal(readOnly.result.isError, undefined);
  const writes = await (await rpc(legacy, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'import_package', arguments: { packageDir: 'x' } } })).json();
  assert.equal(writes.error.message, 'PROJECT_CONTEXT_REQUIRED');
});

test('MCP 工具一次只跑一个：并发调用会排队', async (t) => {
  let active = 0;
  let peak = 0;
  const base = tempDir(t);
  const editor = createEditor(base, {
    delay: 30,
    onQuery: (phase) => {
      active += phase === 'start' ? 1 : -1;
      peak = Math.max(peak, active);
    },
  });
  const registry = createToolRegistry({ editor, getProjectPath: () => base, extensionVersion: 'test' });
  const results = await Promise.all([1, 2, 3].map(() => registry.callToolDetailed('list_prefabs', {})));
  assert.equal(results.length, 3);
  assert.equal(peak, 1);
});

test('MCP 开关记在工程 local/ 里；写 AI 客户端配置时保留已有的其他服务', async (t) => {
  const base = tempDir(t);
  const project = path.join(base, 'game');
  fs.mkdirSync(project, { recursive: true });
  const service = new McpService({ editor: createEditor(project), extensionVersion: '0.5.0', extensionRoot: extensionRoot(base), log: () => {} });
  assert.equal(service.status().port, projectPort(project));
  assert.ok(projectPort(project) >= 20000 && projectPort(project) < 30000);

  await service.start({ port: 0 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(project, 'local', 'cocos-ui-studio', 'mcp.json'), 'utf8')).enabled, true);
  const running = service.status();
  assert.match(mcpStatusText(running), /^● 运行中：http:\/\/127\.0\.0\.1:/);

  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'x' } } }));
  const claude = service.writeClientConfig('claude');
  const config = JSON.parse(fs.readFileSync(claude.file, 'utf8'));
  assert.deepEqual(config.mcpServers.other, { type: 'stdio', command: 'x' });
  assert.deepEqual(config.mcpServers['cocos-ui-studio'], { type: 'http', url: running.url });
  const cursor = service.writeClientConfig('cursor');
  assert.equal(cursor.file, path.join(project, '.cursor', 'mcp.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(cursor.file, 'utf8')).mcpServers['cocos-ui-studio'], { url: running.url });

  fs.writeFileSync(path.join(project, '.mcp.json'), '{ 坏的');
  assert.throws(() => service.writeClientConfig('claude'), /不是合法的 JSON，没有改它/);
  assert.equal(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8'), '{ 坏的');

  await service.stop();
  assert.equal(service.readSettings().enabled, false);
  assert.match(mcpStatusText(service.status()), /^○ 未启动/);
});
