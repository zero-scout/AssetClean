'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Cocos38EditorAdapter, buildImportPlan, safeSegment } = require('../source/importer');

/** 模拟 Cocos 资源库：资源真的落在临时目录里，UUID 按 URL 固定。 */
function createMockEditor(projectDir, { prefabOurs = true } = {}) {
  const infos = new Map();
  const metas = new Map();
  const calls = [];
  let uuidSeq = 0;
  const fileOf = (url) => path.join(projectDir, ...url.replace('db://', '').split('/'));
  const makeInfo = (url) => {
    const ext = path.extname(url);
    const uuid = `uuid-${++uuidSeq}`;
    const type = ext === '.png' ? 'cc.ImageAsset' : ext === '.fnt' ? 'cc.BitmapFont' : ext === '.prefab' ? 'cc.Prefab' : ext === '.ts' ? 'cc.Script' : ext === '.pac' ? 'cc.SpriteAtlas' : 'cc.Asset';
    const info = { uuid, url, file: fileOf(url), type, imported: true, invalid: false, subAssets: {}, importer: ext === '.pac' ? 'auto-atlas' : 'x' };
    if (type === 'cc.ImageAsset') info.subAssets['6c48a'] = { uuid: `${uuid}@6c48a`, type: 'cc.Texture2D', name: 'texture' };
    metas.set(url, ext === '.pac'
      ? { importer: 'auto-atlas', userData: { maxWidth: 1024, maxHeight: 1024, padding: 2, allowRotation: true, filterUnused: true } }
      : { userData: { type: 'texture' }, subMetas: {} });
    return info;
  };
  const write = (url, content) => {
    fs.mkdirSync(path.dirname(fileOf(url)), { recursive: true });
    fs.writeFileSync(fileOf(url), content ?? '');
  };
  const editor = {
    Message: {
      async request(channel, message, ...args) {
        calls.push([channel, message, args[0]]);
        if (channel === 'asset-db' && message === 'query-ready') return true;
        if (channel === 'scene' && message === 'query-is-ready') return true;
        if (channel === 'asset-db' && message === 'query-asset-info') return infos.get(args[0]) || null;
        if (channel === 'asset-db' && message === 'query-asset-meta') return JSON.parse(JSON.stringify(metas.get(args[0])));
        if (channel === 'asset-db' && message === 'query-path') return fileOf(args[0]);
        if (channel === 'asset-db' && message === 'import-asset') {
          const [source, url, options] = args;
          assert.equal(options.overwrite, false);
          if (infos.has(url)) throw new Error(`已存在 ${url}`);
          write(url, fs.readFileSync(source));
          infos.set(url, makeInfo(url));
          return infos.get(url);
        }
        if (channel === 'asset-db' && message === 'create-asset') {
          const [url, content] = args;
          if (infos.has(url)) throw new Error(`已存在 ${url}`);
          write(url, content);
          infos.set(url, makeInfo(url));
          return infos.get(url);
        }
        if (channel === 'asset-db' && message === 'save-asset') {
          const [url, content] = args;
          if (!infos.has(url)) throw new Error(`不存在 ${url}`);
          write(url, content);
          return infos.get(url);
        }
        if (channel === 'asset-db' && message === 'delete-asset') {
          const info = infos.get(args[0]);
          infos.delete(args[0]);
          return info || null;
        }
        if (channel === 'asset-db' && message === 'save-asset-meta') {
          metas.set(args[0], JSON.parse(args[1]));
          return infos.get(args[0]);
        }
        if (channel === 'asset-db' && message === 'reimport-asset') {
          const info = infos.get(args[0]);
          const meta = metas.get(args[0]);
          if (meta.userData.type === 'sprite-frame' && !info.subAssets.f9941) {
            info.subAssets.f9941 = { uuid: `${info.uuid}@f9941`, type: 'cc.SpriteFrame', name: 'spriteFrame' };
            meta.subMetas.f9941 = { importer: 'sprite-frame', userData: { borderTop: 0, borderBottom: 0, borderLeft: 0, borderRight: 0 } };
          }
          return null;
        }
        if (channel === 'scene' && message === 'query-components') return [{ name: 'CocosUiActionLogger' }];
        if (channel === 'scene' && message === 'execute-scene-script') {
          const { method, args: [options] } = args[0];
          if (method === 'inspectPrefab') return { ours: prefabOurs };
          if (method === 'startBuildUiirPrefab') {
            editor.lastBuild = options;
            editor.polls = 0;
            return { jobId: 'job-1' };
          }
          if (method === 'pollBuildUiirPrefab') {
            // 第一次轮询还没完成，模拟大设计稿需要多次轮询
            editor.polls += 1;
            if (editor.polls < 2) return { done: false };
            const built = editor.lastBuild;
            return { done: true, result: { status: 'prefab-data-generated', mode: built.existingPrefabUuid ? 'update' : 'create', prefabData: JSON.stringify({ build: built.existingPrefabUuid || 'new' }), counters: {}, warnings: [], buttonEventSmokeTest: { status: 'emitted', count: 1 } } };
          }
        }
        throw new Error(`未处理 mock 消息：${channel}/${message}`);
      },
    },
    infos,
    metas,
    calls,
  };
  return editor;
}

function writePackage(dir, { panelBytes = 'panel-v1', withFont = true } = {}) {
  fs.mkdirSync(path.join(dir, 'assets', 'fonts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'sp_panel.png'), panelBytes);
  fs.writeFileSync(path.join(dir, 'assets', 'coin.png'), 'coin');
  if (withFont) {
    fs.writeFileSync(path.join(dir, 'assets', 'fonts', 'gold.fnt'), 'info face="gold"\n');
    fs.writeFileSync(path.join(dir, 'assets', 'fonts', 'gold.png'), 'gold-png');
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'cocos-ui-studio/project-package', version: 1, uiirPath: 'uiir.json', assetsDir: 'assets' }));
  const node = (id, name, kind, extra = {}) => ({ id, name, kind, frame: { x: 0, y: 0, width: 100, height: 100 }, visible: true, opacity: 1, source: 'psd', children: [], ...extra });
  const assets = [
    { id: 'a_panel', fileName: 'sp_panel.png', relativePath: 'assets/sp_panel.png', mimeType: 'image/png', source: 'psd', slice: { top: 24, right: 24, bottom: 24, left: 24 } },
    { id: 'a_coin', fileName: 'coin.png', relativePath: 'assets/coin.png', mimeType: 'image/png', source: 'psd' },
  ];
  const children = [node('panel', 'sp_panel', 'image', { assetId: 'a_panel' }), node('coin', 'coin', 'image', { assetId: 'a_coin' })];
  if (withFont) {
    assets.push({ id: 'f_gold', fileName: 'gold.fnt', relativePath: 'assets/fonts/gold.fnt', mimeType: 'text/plain', source: 'psd', kind: 'bitmap-font', texturePath: 'assets/fonts/gold.png', fontSize: 28, lineHeight: 28 });
    children.push(node('gold', 'gold', 'text', { text: '12', textStyle: { fontSize: 28, color: '#ffffff', fontAssetId: 'f_gold' } }));
  }
  fs.writeFileSync(path.join(dir, 'uiir.json'), JSON.stringify({
    format: 'cocos-ui-studio/uiir',
    version: 2,
    name: '签到弹窗',
    canvas: { width: 100, height: 100, backgroundColor: '#000000' },
    assets,
    root: { ...node('root', 'Root', 'container'), children },
  }));
  return dir;
}

function tempDirs(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-ui-importer-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return { pkg: path.join(base, 'pkg'), project: path.join(base, 'project') };
}

test('项目名保留中文，不同中文名不会落到同一目录', () => {
  assert.equal(safeSegment('签到弹窗'), '签到弹窗');
  assert.notEqual(safeSegment('签到弹窗'), safeSegment('商城弹窗'));
  assert.equal(safeSegment('my ui/v2'), 'my-ui-v2');
});

test('第一次导入：新建 Prefab，图片转 SpriteFrame 并写入九宫格，位图字体先导图集', async (t) => {
  const dirs = tempDirs(t);
  writePackage(dirs.pkg);
  const editor = createMockEditor(dirs.project);
  const report = await new Cocos38EditorAdapter(editor).importPlan(buildImportPlan(dirs.pkg));

  assert.equal(report.status, 'completed', JSON.stringify(report.errors));
  assert.equal(report.mode, 'create');
  assert.equal(report.prefab.url, 'db://assets/cocos-ui-studio/签到弹窗/签到弹窗.prefab');
  assert.ok(editor.calls.some(([channel, message, url]) => message === 'create-asset' && url === report.prefab.url));

  const panelUrl = 'db://assets/cocos-ui-studio/签到弹窗/assets/sp_panel.png';
  const panelMeta = editor.metas.get(panelUrl);
  assert.equal(panelMeta.userData.type, 'sprite-frame');
  assert.deepEqual(
    [panelMeta.subMetas.f9941.userData.borderTop, panelMeta.subMetas.f9941.userData.borderRight, panelMeta.subMetas.f9941.userData.borderBottom, panelMeta.subMetas.f9941.userData.borderLeft],
    [24, 24, 24, 24],
  );
  const fontPng = editor.calls.findIndex(([, message, url]) => message === 'import-asset' && String(url).endsWith('gold.png'));
  const fontFnt = editor.calls.findIndex(([, message, url]) => message === 'import-asset' && String(url).endsWith('gold.fnt'));
  assert.ok(fontPng >= 0 && fontPng < fontFnt, '图集先于 .fnt 导入');
  assert.equal(editor.lastBuild.existingPrefabUuid, null);
  assert.ok(editor.lastBuild.assetBindings.a_panel.spriteFrameUuid.endsWith('@f9941'));
  assert.ok(editor.lastBuild.fontBindings.f_gold.uuid);
  assert.equal(editor.lastBuild.mappedRoot.name, '签到弹窗');
  // 贴图目录自动建图集，单张上限调到 2048
  assert.equal(report.autoAtlas.status, 'created');
  assert.equal(report.autoAtlas.url, 'db://assets/cocos-ui-studio/签到弹窗/assets/auto-atlas.pac');
  assert.equal(report.autoAtlas.settings.maxWidth, 2048);
  assert.equal(report.autoAtlas.settings.maxHeight, 2048);
});

test('再次导入：写回同一个 Prefab，UUID 不变；没变的图片跳过，变了的原地覆盖', async (t) => {
  const dirs = tempDirs(t);
  writePackage(dirs.pkg);
  const editor = createMockEditor(dirs.project);
  const adapter = new Cocos38EditorAdapter(editor);
  const first = await adapter.importPlan(buildImportPlan(dirs.pkg));
  const panelUrl = 'db://assets/cocos-ui-studio/签到弹窗/assets/sp_panel.png';
  const panelUuid = editor.infos.get(panelUrl).uuid;

  writePackage(dirs.pkg, { panelBytes: 'panel-v2' });
  editor.calls.length = 0;
  const second = await adapter.importPlan(buildImportPlan(dirs.pkg));
  assert.equal(second.status, 'completed', JSON.stringify(second.errors));
  assert.equal(second.mode, 'update');
  assert.equal(second.prefab.sameUuid, true);
  assert.equal(second.prefab.uuid, first.prefab.uuid);
  assert.equal(editor.lastBuild.existingPrefabUuid, first.prefab.uuid);
  assert.ok(editor.calls.some(([, message, url]) => message === 'save-asset' && url === second.prefab.url));
  assert.ok(!editor.calls.some(([, message]) => message === 'create-asset'));

  const statuses = Object.fromEntries(second.assetDb.assets.map((entry) => [entry.id, entry.status]));
  assert.deepEqual(statuses, { a_panel: 'updated', a_coin: 'unchanged', f_gold: 'unchanged' });
  assert.equal(editor.infos.get(panelUrl).uuid, panelUuid);
  assert.equal(fs.readFileSync(editor.infos.get(panelUrl).file, 'utf8'), 'panel-v2');
  // 已有图集不重建（用户可能改过设置），也不算“不再使用的资源”
  assert.equal(second.autoAtlas.status, 'existing');
  assert.ok(!second.unusedFiles.includes('auto-atlas.pac'));
});

test('设计稿不再使用的旧资源只列出不删除', async (t) => {
  const dirs = tempDirs(t);
  writePackage(dirs.pkg);
  const editor = createMockEditor(dirs.project);
  const adapter = new Cocos38EditorAdapter(editor);
  await adapter.importPlan(buildImportPlan(dirs.pkg));
  fs.rmSync(path.join(dirs.pkg, 'assets', 'fonts'), { recursive: true });
  writePackage(dirs.pkg, { withFont: false });
  const second = await adapter.importPlan(buildImportPlan(dirs.pkg));
  assert.deepEqual(second.unusedFiles, ['fonts/gold.fnt', 'fonts/gold.png']);
  assert.ok(fs.existsSync(path.join(dirs.project, 'assets', 'cocos-ui-studio', '签到弹窗', 'assets', 'fonts', 'gold.fnt')));
});

test('自动图集：内容用 Cocos 模板；遇到旧版误建的同名文件夹会删掉重建', async (t) => {
  const dirs = tempDirs(t);
  writePackage(dirs.pkg);
  const editor = createMockEditor(dirs.project);
  const atlasUrl = 'db://assets/cocos-ui-studio/签到弹窗/assets/auto-atlas.pac';
  editor.infos.set(atlasUrl, { uuid: 'old-dir', url: atlasUrl, importer: 'directory', isDirectory: true, imported: true, subAssets: {} });
  const report = await new Cocos38EditorAdapter(editor).importPlan(buildImportPlan(dirs.pkg));
  assert.equal(report.autoAtlas.status, 'created');
  assert.equal(report.autoAtlas.replacedDirectory, true);
  assert.ok(editor.calls.some(([, message, url]) => message === 'delete-asset' && url === atlasUrl));
  const created = editor.infos.get(atlasUrl);
  assert.notEqual(created.uuid, 'old-dir');
  assert.match(fs.readFileSync(created.file, 'utf8'), /"__type__": "cc.SpriteAtlas"/);
});

test('同名 Prefab 不是本工具生成的：不覆盖，导入到新目录', async (t) => {
  const dirs = tempDirs(t);
  writePackage(dirs.pkg);
  const editor = createMockEditor(dirs.project, { prefabOurs: false });
  editor.infos.set('db://assets/cocos-ui-studio/签到弹窗/签到弹窗.prefab', { uuid: 'someone-else', type: 'cc.Prefab', imported: true, subAssets: {} });
  const report = await new Cocos38EditorAdapter(editor).importPlan(buildImportPlan(dirs.pkg));
  assert.equal(report.mode, 'new-namespace');
  assert.match(report.prefab.url, /^db:\/\/assets\/cocos-ui-studio\/签到弹窗-\d{14}-[a-z0-9]{5}\/签到弹窗\.prefab$/);
  assert.ok(report.assetDb.assets.every((entry) => entry.url.includes('签到弹窗-')));
  assert.equal(editor.infos.get('db://assets/cocos-ui-studio/签到弹窗/签到弹窗.prefab').uuid, 'someone-else');
});

test('importPlan 在触及 Editor API 前拒绝相对 sourcePath 与路径穿越', async () => {
  const adapter = new Cocos38EditorAdapter({ Message: { request: async () => true } });
  const mapped = { projectName: 'x', root: { id: 'root', kind: 'container', localPosition: { x: 0, y: 0 }, size: { width: 1, height: 1 }, children: [] } };
  const plan = {
    format: 'cocos-ui-studio/cocos-import-plan',
    version: 2,
    prefabUrl: 'db://assets/a.prefab',
    loggerScriptUrl: 'db://assets/logger.ts',
    assets: [{ id: 'bad', sourcePath: '../bad.png', destinationUrl: 'db://assets/bad.png', relativePath: 'assets/../bad.png' }],
    mapped,
  };
  await assert.rejects(() => adapter.importPlan(plan), /sourcePath 必须是绝对路径|路径越界/);

  const packageDir = path.resolve(os.tmpdir(), 'cocos-ui-package');
  plan.packageDir = packageDir;
  plan.assets[0].sourcePath = path.resolve(packageDir, '..', 'outside.png');
  plan.assets[0].relativePath = 'assets/outside.png';
  await assert.rejects(() => adapter.importPlan(plan), /sourcePath 越出 packageDir/);

  // BETA-P1-02：手工伪造导入计划企图写入 .ts/.js/.meta/点文件/嵌套路径时，在触及 Editor API 前拦截
  const evilCases = [
    { kind: 'image', sourcePath: path.resolve(packageDir, 'assets', 'pwn.ts'), destinationUrl: 'db://assets/pwn.ts', relativePath: 'assets/pwn.ts' },
    { kind: 'image', sourcePath: path.resolve(packageDir, 'assets', 'pwn.js'), destinationUrl: 'db://assets/pwn.js', relativePath: 'assets/pwn.js' },
    { kind: 'image', sourcePath: path.resolve(packageDir, 'assets', 'pwn.png.meta'), destinationUrl: 'db://assets/pwn.png.meta', relativePath: 'assets/pwn.png.meta' },
    { kind: 'image', sourcePath: path.resolve(packageDir, 'assets', '.hidden.png'), destinationUrl: 'db://assets/.hidden.png', relativePath: 'assets/.hidden.png' },
    { kind: 'image', sourcePath: path.resolve(packageDir, 'assets', 'sub', 'nested.png'), destinationUrl: 'db://assets/sub/nested.png', relativePath: 'assets/sub/nested.png' },
    {
      kind: 'bitmap-font',
      sourcePath: path.resolve(packageDir, 'assets', 'fonts', 'a.fnt'),
      destinationUrl: 'db://assets/fonts/a.fnt',
      relativePath: 'assets/fonts/a.fnt',
      textureRelativePath: 'assets/fonts/pwn.ts',
      textureSourcePath: path.resolve(packageDir, 'assets', 'fonts', 'pwn.ts'),
      textureDestinationUrl: 'db://assets/fonts/pwn.ts',
    },
  ];
  for (const evil of evilCases) {
    await assert.rejects(
      () => adapter.importPlan({ ...plan, assets: [{ id: 'evil', ...evil }] }),
      /仅允许|单层|非法|隐藏/,
    );
  }
});
