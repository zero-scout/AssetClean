'use strict';

// Cocos UI Studio 的 MCP 服务：在 Cocos 编辑器进程里开一个只监听本机的 HTTP 端口，
// 让 Claude Code、Cursor 等 AI 客户端直接调用导入设计稿、换皮。
// 协议处理用的是 Funplay 的服务端代码（./funplay，MIT），工具是本扩展自己的（./tools.js）。

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { McpServer } = require('./funplay/server');
const { projectContext, serverUrl } = require('./funplay/project-context');
const { createToolRegistry } = require('./tools');

const SERVER_ID = 'cocos-ui-studio';
/** AI 客户端配置里的服务名。 */
const CLIENT_SERVER_NAME = 'cocos-ui-studio';
const HOST = '127.0.0.1';

/** 每个工程一个固定标识（路径的哈希），地址里带上它，连错工程时直接拒绝。 */
function projectIdentity(projectPath) {
  const normalized = path.resolve(String(projectPath)).replace(/\\/g, '/');
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return crypto.createHash('sha256').update(`cocos-ui-studio-mcp:${key}`).digest('hex').slice(0, 24);
}

/** 每个工程一个固定端口（20000–29999），AI 客户端配置写一次就不用改；被占用时服务端会顺延。 */
function projectPort(projectPath) {
  return 20000 + (parseInt(projectIdentity(projectPath).slice(0, 8), 16) % 10000);
}

const DOCS = [
  { file: 'psd-naming.md', uri: 'cocos-ui-studio://docs/psd-naming', name: 'psd-naming', title: 'PSD 图层命名规范', description: 'How PSD layer names map to Cocos nodes (buttons, 9-slice, bitmap fonts, @merge) and the import rules file format.' },
  { file: 'skin.md', uri: 'cocos-ui-studio://docs/skin', name: 'skin', title: '给已有 Prefab 换皮', description: 'The reskin workflow (export PSD → artist edits → check → apply), artist rules, write-back behavior and limits.' },
];

/** 两份使用说明作为 MCP 资源给 AI 读（npm run build:extension 复制到 dist/docs/）。 */
function createDocsProvider(docsDir) {
  const available = () => DOCS.filter((doc) => fs.existsSync(path.join(docsDir, doc.file)));
  return {
    listResources() {
      return available().map(({ uri, name, title, description }) => ({ uri, name, title, description, mimeType: 'text/markdown' }));
    },
    listResourceTemplates() {
      return [];
    },
    async readResource(uri) {
      const doc = available().find((item) => item.uri === uri);
      if (!doc) throw new Error(`没有这个资源：${uri}`);
      return { contents: [{ uri, mimeType: 'text/markdown', text: fs.readFileSync(path.join(docsDir, doc.file), 'utf8') }] };
    },
  };
}

const NO_PROMPTS = {
  listPrompts: () => [],
  getPrompt(name) {
    const error = new Error(`没有这个提示词：${name}`);
    error.code = -32602;
    throw error;
  },
};

function instructionsFor(projectPath) {
  return [
    `Cocos UI Studio tools for the Cocos Creator 3.8 project at ${projectPath}.`,
    'Design to Prefab: call preview_psd first (read-only: shows PSD layer paths, generated nodes, buttons/9-slices and warnings), then import_psd. Importing the same name again updates the same Prefab in place (UUIDs kept, nodes/components added in Cocos kept). Fix layer naming without editing the PSD via layerNames rules or a <psd name>.rules.json next to the PSD; naming rules are in resource cocos-ui-studio://docs/psd-naming.',
    'Reskin an existing Prefab (only images, PNG only): export_skin_psd, then an artist edits the PSD in Photoshop, then check_skin_psd (read-only), then apply_skin_psd (overwrites original PNGs in place, keeps UUIDs, backs up originals). Shared images change everywhere they are used, so show check_skin_psd results to the user before applying. Guide: resource cocos-ui-studio://docs/skin.',
    'Relative paths are resolved against the Cocos project folder. Tool results start with a Chinese summary meant for the user.',
    'For general editor operations (scene hierarchy, components, screenshots) use another Cocos MCP server such as Funplay if one is configured.',
  ].join('\n');
}

class McpService {
  constructor({ editor = globalThis.Editor, extensionVersion = '', extensionRoot = path.join(__dirname, '..', '..'), log } = {}) {
    this.editor = editor;
    this.extensionVersion = extensionVersion;
    this.extensionRoot = extensionRoot;
    this.server = null;
    this.lastError = null;
    this.log = log || ((level, message) => (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[Cocos UI Studio MCP] ${message}`));
  }

  get projectPath() {
    return this.editor?.Project?.path || process.cwd();
  }

  /** 开关记在工程的 local/ 里（Cocos 工程默认不提交这个目录），每个人各自决定开不开。 */
  get settingsFile() {
    return path.join(this.projectPath, 'local', 'cocos-ui-studio', 'mcp.json');
  }

  readSettings() {
    try {
      const settings = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
      return { enabled: settings.enabled === true, port: Number.isInteger(settings.port) ? settings.port : null };
    } catch (_) {
      return { enabled: false, port: null };
    }
  }

  writeSettings(patch) {
    const next = { ...this.readSettings(), ...patch };
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
    fs.writeFileSync(this.settingsFile, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  isRunning() {
    return Boolean(this.server && this.server.isRunning());
  }

  /** remember=true 时记住“开着”，下次打开工程自动启动。port 只给测试用（0 = 随便一个空闲端口）。 */
  async start({ remember = true, port } = {}) {
    if (this.isRunning()) return this.status();
    const projectPath = this.projectPath;
    const identity = projectIdentity(projectPath);
    const settings = this.readSettings();
    const requestedPort = Number.isInteger(port) ? port : (settings.port || projectPort(projectPath));
    const instanceId = crypto.randomBytes(16).toString('hex');
    const context = projectContext({ projectIdentity: identity, projectPath, instanceId });
    const server = new McpServer({
      config: { host: HOST, port: requestedPort, projectPath, enableSessions: false, attachToExisting: false },
      toolRegistry: createToolRegistry({ editor: this.editor, getProjectPath: () => this.projectPath, extensionVersion: this.extensionVersion, log: this.log }),
      resourceProvider: createDocsProvider(path.join(this.extensionRoot, 'dist', 'docs')),
      promptProvider: NO_PROMPTS,
      serverId: SERVER_ID,
      serverName: `Cocos UI Studio - ${path.basename(projectPath)}`,
      serverVersion: this.extensionVersion || '0.0.0',
      projectName: path.basename(projectPath),
      projectIdentity: identity,
      projectPath,
      instanceId,
      instructions: instructionsFor(projectPath),
      getActiveContext: () => context,
    });
    // 服务端日志走同一个出口
    server.log = (level, message) => this.log(level, message);
    try {
      await server.start();
    } catch (error) {
      this.lastError = { message: error.message || String(error), code: error.code || '' };
      this.log('error', `启动失败：${this.lastError.message}`);
      throw new Error(`MCP 服务启动失败：${this.lastError.message}`);
    }
    this.server = server;
    this.lastError = null;
    if (remember) this.writeSettings({ enabled: true });
    this.log('info', `已启动：${this.status().url}`);
    return this.status();
  }

  async stop({ remember = true } = {}) {
    const server = this.server;
    this.server = null;
    if (server) await server.stop();
    if (remember) this.writeSettings({ enabled: false });
    return this.status();
  }

  status() {
    const projectPath = this.projectPath;
    const identity = projectIdentity(projectPath);
    const running = this.isRunning();
    const port = running ? this.server.getPort() : (this.readSettings().port || projectPort(projectPath));
    const url = serverUrl({ host: HOST }, port, identity);
    return {
      running,
      enabled: this.readSettings().enabled,
      url,
      port,
      fallback: running ? this.server.getPortFallbackInfo() : null,
      projectPath,
      serverName: CLIENT_SERVER_NAME,
      settingsFile: this.settingsFile,
      lastError: this.lastError,
      clients: clientConfigs(url),
    };
  }

  /** 把地址写进工程目录的 AI 客户端配置：claude → .mcp.json，cursor → .cursor/mcp.json（保留里面已有的其他服务）。 */
  writeClientConfig(target) {
    const files = { claude: path.join(this.projectPath, '.mcp.json'), cursor: path.join(this.projectPath, '.cursor', 'mcp.json') };
    const file = files[target];
    if (!file) throw new Error(`不支持的客户端：${target}（可选 claude、cursor）`);
    const { url } = this.status();
    let config = {};
    if (fs.existsSync(file)) {
      try {
        config = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        throw new Error(`${file} 不是合法的 JSON，没有改它：${error.message}`);
      }
    }
    const entry = target === 'claude' ? { type: 'http', url } : { url };
    config.mcpServers = { ...(config.mcpServers || {}), [CLIENT_SERVER_NAME]: entry };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
    return { file, entry };
  }
}

function clientConfigs(url) {
  return {
    claudeCode: `claude mcp add --transport http ${CLIENT_SERVER_NAME} ${url}`,
    mcpJson: { mcpServers: { [CLIENT_SERVER_NAME]: { type: 'http', url } } },
    cursor: { mcpServers: { [CLIENT_SERVER_NAME]: { url } } },
  };
}

module.exports = { McpService, projectIdentity, projectPort, CLIENT_SERVER_NAME };
