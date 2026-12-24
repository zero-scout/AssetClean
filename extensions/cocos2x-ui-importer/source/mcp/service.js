'use strict';

require('../node14-compat');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { McpServer, projectContext, serverUrl } = require('../../dist/mcp-funplay.cjs');
const { createToolRegistry } = require('./tools');

const SERVER_ID = 'assetclean-cocos2x';
const CLIENT_SERVER_NAME = 'assetclean-cocos2x';
const HOST = '127.0.0.1';

function projectIdentity(projectPath) {
  const normalized = path.resolve(String(projectPath)).replace(/\\/g, '/');
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return crypto.createHash('sha256').update(`assetclean-cocos2x-mcp:${key}`).digest('hex').slice(0, 24);
}

function projectPort(projectPath) {
  return 20000 + (parseInt(projectIdentity(projectPath).slice(0, 8), 16) % 10000);
}

const DOCS = [
  { file: 'psd-naming.md', uri: 'cocos2x-ui-studio://docs/psd-naming', name: 'psd-naming', title: 'PSD 图层命名规范' },
  { file: 'skin.md', uri: 'cocos2x-ui-studio://docs/skin', name: 'skin', title: '换皮回流指南' },
];

function createDocsProvider(docsDir) {
  const available = () => DOCS.filter((d) => fs.existsSync(path.join(docsDir, d.file)));
  return {
    listResources: () => available().map((d) => ({ uri: d.uri, name: d.name, title: d.title, mimeType: 'text/markdown' })),
    listResourceTemplates: () => [],
    async readResource(uri) {
      const d = available().find((item) => item.uri === uri);
      if (!d) throw new Error(`找不到文档资源：${uri}`);
      return { contents: [{ uri, mimeType: 'text/markdown', text: fs.readFileSync(path.join(docsDir, d.file), 'utf8') }] };
    },
  };
}

class Mcp2xService {
  constructor({ editor = globalThis.Editor, projectPath, extensionVersion = '0.5.0', extensionRoot = path.join(__dirname, '..', '..'), log } = {}) {
    this.editor = editor;
    this.projectPathOverride = projectPath ? path.resolve(projectPath) : null;
    this.extensionVersion = extensionVersion;
    this.extensionRoot = extensionRoot;
    this.server = null;
    this.log = log || (() => {});
  }

  get projectPath() {
    if (this.projectPathOverride) return this.projectPathOverride;
    return this.editor?.Project?.path || this.editor?.projectPath || process.cwd();
  }

  get settingsFile() {
    return path.join(this.projectPath, 'local', 'cocos2x-ui-studio', 'mcp.json');
  }

  readSettings() {
    try {
      if (fs.existsSync(this.settingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
        if (parsed && typeof parsed === 'object') return { enabled: Boolean(parsed.enabled) };
      }
    } catch (_) {}
    return { enabled: false };
  }

  writeSettings(enabled) {
    try {
      fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
      fs.writeFileSync(this.settingsFile, `${JSON.stringify({ enabled: Boolean(enabled) }, null, 2)}\n`, 'utf8');
    } catch (err) {
      this.log('warn', `保存 MCP 开关状态失败：${err.message}`);
    }
  }

  async startIfRemembered() {
    if (!this.readSettings().enabled) return this.status();
    return this.start({ remember: false });
  }

  isRunning() {
    return Boolean(this.server && this.server.isRunning());
  }

  async start({ port, remember = true } = {}) {
    if (this.isRunning()) {
      if (remember) this.writeSettings(true);
      return this.status();
    }
    const projectPath = this.projectPath;
    const identity = projectIdentity(projectPath);
    const requestedPort = Number.isInteger(port) ? port : projectPort(projectPath);
    const instanceId = crypto.randomBytes(16).toString('hex');
    const context = projectContext({ projectIdentity: identity, projectPath, instanceId });
    const server = new McpServer({
      config: { host: HOST, port: requestedPort, projectPath, enableSessions: false, attachToExisting: false },
      toolRegistry: createToolRegistry({ editor: this.editor, getProjectPath: () => this.projectPath, extensionVersion: this.extensionVersion, log: this.log }),
      resourceProvider: createDocsProvider(path.join(this.extensionRoot, 'dist', 'docs')),
      promptProvider: { listPrompts: () => [], getPrompt: (n) => { throw new Error(`无提示词：${n}`); } },
      serverId: SERVER_ID,
      serverName: `AssetClean Cocos 2.x - ${path.basename(projectPath)}`,
      serverVersion: this.extensionVersion,
      projectName: path.basename(projectPath),
      projectIdentity: identity,
      projectPath,
      instanceId,
      instructions: `AssetClean Cocos Creator 2.x MCP server for ${projectPath}.`,
      getActiveContext: () => context,
    });
    server.log = (level, msg) => this.log(level, msg);
    await server.start();
    this.server = server;
    if (remember) this.writeSettings(true);
    return this.status();
  }

  async stop({ remember = true } = {}) {
    const active = this.server;
    this.server = null;
    if (active) await active.stop();
    if (remember) this.writeSettings(false);
    return this.status();
  }

  status() {
    const projectPath = this.projectPath;
    const identity = projectIdentity(projectPath);
    const running = this.isRunning();
    const port = running ? this.server.getPort() : projectPort(projectPath);
    const url = serverUrl({ host: HOST }, port, identity);
    return { running, url, port, projectPath, serverName: CLIENT_SERVER_NAME };
  }

  writeClientConfig(client) {
    const target = client === 'cursor'
      ? path.join(this.projectPath, '.cursor', 'mcp.json')
      : path.join(this.projectPath, '.mcp.json');
    let existing = {};
    if (fs.existsSync(target)) {
      try { existing = JSON.parse(fs.readFileSync(target, 'utf8')); } catch (_) {}
    }
    const mcpServers = existing.mcpServers && typeof existing.mcpServers === 'object' ? { ...existing.mcpServers } : {};
    const url = this.status().url;
    mcpServers[CLIENT_SERVER_NAME] = client === 'cursor' ? { url } : { type: 'http', url };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify({ ...existing, mcpServers }, null, 2)}\n`, 'utf8');
    return target;
  }
}

module.exports = { Mcp2xService, projectIdentity, projectPort };
