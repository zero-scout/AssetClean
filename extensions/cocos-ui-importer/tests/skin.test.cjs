'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Cocos38EditorAdapter } = require('../source/importer');
const { summaries } = require('../source/panels/default/index.js');

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
// 无需编译 PSD 工具即可使用的 1×1 红色 PNG。
const NEW_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');

/** 只模拟换皮写回用到的资源库消息；图片真的落在临时工程目录里。 */
function createSkinEditor(projectDir, images, users = {}, extraInfos = {}) {
  const byUrl = new Map();
  const byUuid = new Map();
  for (const [uuid, url, bytes] of images) {
    const file = path.join(projectDir, ...url.replace('db://', '').split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    const info = { uuid, url, file, type: 'cc.ImageAsset' };
    byUrl.set(url, info);
    byUuid.set(uuid, info);
  }
  const saved = [];
  return {
    saved,
    Project: { path: projectDir },
    Message: {
      async request(channel, message, ...args) {
        if (channel === 'asset-db' && message === 'query-ready') return true;
        if (channel === 'asset-db' && message === 'query-asset-info') return byUrl.get(args[0]) || byUuid.get(args[0]) || extraInfos[args[0]] || null;
        if (channel === 'asset-db' && message === 'query-asset-users') return users[args[0]] || [];
        if (channel === 'asset-db' && message === 'save-asset') {
          const info = byUrl.get(args[0]);
          fs.writeFileSync(info.file, args[1]);
          saved.push(args[0]);
          return info;
        }
        throw new Error(`未处理 mock 消息：${channel}/${message}`);
      },
    },
  };
}

function writeSkinPackage(dir, images) {
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  for (const image of images) {
    if (image.bytes) fs.writeFileSync(path.join(dir, ...image.file.split('/')), image.bytes);
  }
  fs.writeFileSync(path.join(dir, 'skin.json'), JSON.stringify({
    format: 'cocos-ui-studio/skin-package',
    version: 1,
    prefab: { url: 'db://assets/ui/lobby.prefab', uuid: 'prefab-1', name: 'lobby' },
    images: images.map(({ bytes, ...image }) => ({ ...image, hash: bytes ? sha(bytes) : undefined })),
    stats: {},
    warnings: [],
  }));
  return dir;
}

function tempDir(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-ui-skin-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

test('应用换皮包：改过的图原地覆盖并备份；已是新图的跳过；导出后被别人改过的图不覆盖', async (t) => {
  const base = tempDir(t);
  const project = path.join(base, 'project');
  const editor = createSkinEditor(project, [
    ['u-panel', 'db://assets/ui/panel.png', 'panel-old'],
    ['u-icon', 'db://assets/ui/icon.png', NEW_PNG],
    ['u-bg', 'db://assets/ui/bg.png', 'bg-changed-by-someone'],
  ]);
  const skinDir = writeSkinPackage(path.join(base, 'skin'), [
    { uuid: 'u-panel', url: 'db://assets/ui/panel.png', file: 'images/u-panel.png', bytes: NEW_PNG, sourceHash: sha('panel-old'), nodes: ['Panel'] },
    { uuid: 'u-icon', url: 'db://assets/ui/icon.png', file: 'images/u-icon.png', bytes: NEW_PNG, sourceHash: sha('icon-old'), nodes: ['Icon'] },
    { uuid: 'u-bg', url: 'db://assets/ui/bg.png', file: 'images/u-bg.png', bytes: NEW_PNG, sourceHash: sha('bg-old'), nodes: ['Bg'] },
  ]);

  const report = await new Cocos38EditorAdapter(editor).applySkinPackage(skinDir);
  const status = Object.fromEntries(report.images.map((item) => [item.uuid, item.status]));
  assert.deepEqual(status, { 'u-panel': 'updated', 'u-icon': 'unchanged', 'u-bg': 'error' });
  assert.deepEqual(editor.saved, ['db://assets/ui/panel.png']);
  assert.deepEqual(fs.readFileSync(path.join(project, 'assets/ui/panel.png')), NEW_PNG);
  assert.equal(fs.readFileSync(path.join(project, 'assets/ui/bg.png'), 'utf8'), 'bg-changed-by-someone');
  assert.match(report.errors[0].message, /又被改过/);
  assert.equal(report.status, 'completed-with-errors');

  const panel = report.images.find((item) => item.uuid === 'u-panel');
  assert.equal(fs.readFileSync(panel.backup, 'utf8'), 'panel-old');
  assert.ok(panel.backup.startsWith(path.join(project, 'temp', 'cocos-ui-studio', 'skin-backup')));
  const backup = JSON.parse(fs.readFileSync(path.join(report.backupDir, 'backup.json'), 'utf8'));
  assert.deepEqual(backup.images.map((item) => item.uuid), ['u-panel']);

  const text = summaries.summarizeSkinApply(report);
  assert.match(text, /换皮部分完成：写回 1 张，失败 1 张/);
  assert.match(text, /原图备份在/);
  assert.match(text, /已经是新图、跳过 1 张/);
});

test('应用换皮包：拒绝 images/ 以外的路径和非 PNG 目标', async (t) => {
  const base = tempDir(t);
  const project = path.join(base, 'project');
  const editor = createSkinEditor(project, [
    ['u-a', 'db://assets/ui/a.png', 'a'],
    ['u-b', 'db://assets/ui/b.jpg', 'b'],
  ]);
  const skinDir = writeSkinPackage(path.join(base, 'skin'), [
    { uuid: 'u-a', url: 'db://assets/ui/a.png', file: '../outside.png' },
    { uuid: 'u-b', url: 'db://assets/ui/b.jpg', file: 'images/u-b.png', bytes: NEW_PNG },
  ]);
  const report = await new Cocos38EditorAdapter(editor).applySkinPackage(skinDir);
  assert.deepEqual(report.images.map((item) => item.status), ['error', 'error']);
  assert.match(report.errors[0].message, /路径不合法/);
  assert.match(report.errors[1].message, /不是 PNG/);
  assert.deepEqual(editor.saved, []);
});

test('面板摘要：检查结果没有改动时明确告诉用户不会改图', () => {
  const text = summaries.summarizeSkinCheck({
    stats: { writtenImages: 0, changedNodes: 0, unchangedNodes: 6, missingLayers: 1 },
    images: [],
    prefab: { url: 'db://assets/ui/lobby.prefab' },
    warnings: ['图层 Panel/Old 在 PSD 里找不到'],
  });
  assert.match(text, /^PSD 里没有改动的图层/);
  assert.match(text, /找不到的图层 1 个/);
  assert.match(text, /提示（1）/);
});

test('应用换皮包：一张都没写回时不建备份目录，面板不说“显示新图”', async (t) => {
  const base = tempDir(t);
  const project = path.join(base, 'project');
  const editor = createSkinEditor(project, [['u-icon', 'db://assets/ui/icon.png', NEW_PNG]]);
  const skinDir = writeSkinPackage(path.join(base, 'skin'), [
    { uuid: 'u-icon', url: 'db://assets/ui/icon.png', file: 'images/u-icon.png', bytes: NEW_PNG, sourceHash: sha('icon-old'), nodes: ['Icon'] },
  ]);
  const report = await new Cocos38EditorAdapter(editor).applySkinPackage(skinDir);
  assert.equal(report.backupDir, null);
  assert.equal(report.updatedImages, 0);
  assert.equal(fs.existsSync(path.join(project, 'temp', 'cocos-ui-studio', 'skin-backup')), false);
  const text = summaries.summarizeSkinApply(report);
  assert.match(text, /^这些图已经是新皮肤了，没有需要写回的（跳过 1 张），工程没有改动。/);
  assert.doesNotMatch(text, /显示新图|备份/);

  const failed = summaries.summarizeSkinApply({
    status: 'completed-with-errors',
    images: [{ url: 'db://assets/ui/bg.png', status: 'error' }],
    errors: [{ message: 'db://assets/ui/bg.png 在导出换皮 PSD 之后又被改过' }],
    warnings: [],
    backupDir: null,
  });
  assert.match(failed, /^✗ 换皮失败：没有写回任何图（失败 1 张），工程没有改动。/);
  assert.doesNotMatch(failed, /部分|显示新图/);
});

test('检查摘要：列出改了的节点、共用这张图一起变的节点，以及别的资源', () => {
  const text = summaries.summarizeSkinCheck({
    stats: { writtenImages: 2, changedNodes: 2, unchangedNodes: 4, missingLayers: 0 },
    images: [
      { url: 'db://assets/ui/panel.png', nodes: ['Panel/Panel', 'Btn'], changedNodes: ['Panel/Panel'], otherUsers: ['db://assets/ui/shop.prefab'] },
      { url: 'db://assets/ui/icon.png', nodes: ['Panel/Icon'], changedNodes: ['Panel/Icon'], otherUsers: [] },
    ],
    prefab: { url: 'db://assets/ui/lobby.prefab' },
    warnings: [],
  });
  assert.match(text, /panel\.png（改了 Panel\/Panel；共用这张图、会一起变：Btn）/);
  assert.match(text, /别的资源也用到这张图，会一起变：db:\/\/assets\/ui\/shop\.prefab/);
  assert.match(text, /icon\.png（Panel\/Icon）\n/);
});

test('查别的资源：沿引用关系往上找，排除本 Prefab 和图片自己的子资源', async (t) => {
  const project = path.join(tempDir(t), 'project');
  const editor = createSkinEditor(project, [], {
    'img@f9941': ['lobby', 'shop', 'img@6c48a'],
    shop: ['main-scene'],
    'main-scene': [],
  }, {
    shop: { uuid: 'shop', url: 'db://assets/ui/shop.prefab' },
    'main-scene': { uuid: 'main-scene', url: 'db://assets/main.scene' },
  });
  const adapter = new Cocos38EditorAdapter(editor);
  assert.deepEqual(await adapter.findOtherUsers(['img@f9941'], ['lobby', 'img', 'img@f9941'], 'img'), ['db://assets/ui/shop.prefab', 'db://assets/main.scene']);

  // 接口不可用（老版本 Cocos）时返回 null，面板就不显示这一项
  const old = new Cocos38EditorAdapter({ Message: { request: async () => { throw new Error('unknown message'); } } });
  assert.equal(await old.findOtherUsers(['img@f9941'], [], 'img'), null);
});

const PSD_CORE = path.join(__dirname, '..', 'dist', 'psd-core.cjs');
const needsCore = { skip: !fs.existsSync(PSD_CORE) && '先运行 npm run build:extension' };

test('检查改动只读核对当前原图，区分冲突、已应用、缺失和无哈希旧包，应用前再次核对', needsCore, async (t) => {
  const base = tempDir(t);
  const project = path.join(base, 'project');
  const editor = createSkinEditor(project, [
    ['ready', 'db://assets/ready.png', 'old'],
    ['conflict', 'db://assets/conflict.png', 'someone-else'],
    ['done', 'db://assets/done.png', NEW_PNG],
    ['legacy', 'db://assets/legacy.png', 'old'],
  ], {}, { 'prefab-1': { uuid: 'prefab-1', url: 'db://assets/ui/lobby.prefab' } });
  const ids = ['ready', 'conflict', 'done', 'legacy', 'missing'];
  const skinDir = writeSkinPackage(path.join(base, 'skin'), ids.map((uuid) => ({
    uuid, url: `db://assets/${uuid}.png`, file: `images/${uuid}.png`, bytes: NEW_PNG,
    sourceHash: uuid === 'legacy' ? undefined : sha('old'), nodes: [uuid],
  })));
  const adapter = new Cocos38EditorAdapter(editor);
  const checked = await adapter.checkSkinPsd(skinDir);
  assert.deepEqual(checked.images.map((image) => image.sourceStatus), ['ready', 'conflict', 'already-applied', 'unverified', 'unavailable']);
  assert.equal(checked.status, 'completed-with-warnings');
  assert.deepEqual(editor.saved, []);
  assert.equal(fs.existsSync(path.join(project, 'temp')), false, '检查文件夹不写入项目或创建备份');
  const text = summaries.summarizeSkinCheck(checked);
  assert.match(text, /待写回 2 张，原图冲突 1 张，无法核对 1 张，已经是新图 1 张/);
  assert.match(text, /原图冲突：db:\/\/assets\/conflict\.png/);
  assert.match(text, /legacy\.png 缺少原图校验信息/);
  assert.doesNotMatch(text, /应用后会写回 5 张|undefined/);

  // 在 applySkinPsd 自己的检查结束后改动 ready，不能拿早先的检测结果直接写回。
  const apply = adapter.applySkinPackage.bind(adapter);
  adapter.applySkinPackage = (dir) => {
    fs.writeFileSync(path.join(project, 'assets/ready.png'), 'parallel-edit');
    return apply(dir);
  };
  const result = await adapter.applySkinPsd(skinDir);
  assert.deepEqual(result.images.map((image) => image.status), ['error', 'error', 'unchanged', 'updated', 'error']);
  assert.deepEqual(editor.saved, ['db://assets/legacy.png']);
  assert.match(summaries.summarizeSkinApply(result), /legacy\.png 缺少原图校验信息/);
  assert.equal(fs.readFileSync(path.join(project, 'assets/ready.png'), 'utf8'), 'parallel-edit');
  assert.equal(fs.readFileSync(path.join(project, 'assets/conflict.png'), 'utf8'), 'someone-else');
  assert.equal(fs.readFileSync(result.images[3].backup, 'utf8'), 'old');
});

test('换皮目录和 ZIP 在预检和写回前核对包内 PNG，失败不建备份', needsCore, async (t) => {
  const base = tempDir(t);
  const project = path.join(base, 'project');
  const editor = createSkinEditor(project, [['x', 'db://assets/x.png', 'old']]);
  const adapter = new Cocos38EditorAdapter(editor);
  const png = await pngOf([0, 0, 255, 255]);
  const other = await pngOf([0, 255, 0, 255]);
  const image = { uuid: 'x', url: 'db://assets/x.png', file: 'images/x.png', sourceHash: sha('old') };
  const dir = writeSkinPackage(path.join(base, 'pack'), [image]);
  await assert.rejects(adapter.checkSkinPsd(dir), /缺少合法文件/);
  writeSkinPackage(dir, [{ ...image, bytes: 'not a PNG' }]);
  await assert.rejects(adapter.checkSkinPsd(dir), /PNG/);
  writeSkinPackage(dir, [{ ...image, bytes: png }]);
  const file = path.join(dir, image.file);
  fs.writeFileSync(file, other);
  await assert.rejects(adapter.checkSkinPsd(dir), /SHA-256/);
  const zip = await require(PSD_CORE).zipSkinDir(dir, path.join(base, 'bad.zip'));
  await assert.rejects(adapter.applySkinPsd(zip), /SHA-256/);
  assert.deepEqual(fs.readdirSync(path.join(project, 'temp/cocos-ui-studio/skin-pack')), []);
  fs.writeFileSync(file, png);
  const apply = adapter.applySkinPackage.bind(adapter);
  adapter.applySkinPackage = (folder) => {
    fs.writeFileSync(file, other);
    return apply(folder);
  };
  const result = await adapter.applySkinPsd(dir);
  assert.match(result.errors[0].message, /SHA-256/);
  assert.equal(result.backupDir, null);
  assert.deepEqual(editor.saved, []);
  assert.equal(fs.readFileSync(path.join(project, 'assets/x.png'), 'utf8'), 'old');
});

/** 4×4 纯色 PNG（用 psd-import 的编码器）。 */
async function pngOf(rgba) {
  const { encodePng } = await import('../../../packages/psd-import/dist/index.js');
  const data = new Uint8Array(4 * 4 * 4);
  for (let index = 0; index < data.length; index += 4) data.set(rgba, index);
  return Buffer.from(await encodePng({ width: 4, height: 4, data }));
}

/** 换皮文件夹（和面板“导出换皮 PSD”生成的一样，只是不含 PSD）：两张整图，各一个节点。 */
async function writeTemplateDir(dir, red, blue) {
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'images', 'u-a.png'), red);
  fs.writeFileSync(path.join(dir, 'images', 'u-b.png'), blue);
  const sprite = (name, uuid) => ({ frameUuid: `${uuid}@f9941`, imageUuid: uuid, frameName: name, rect: { x: 0, y: 0, width: 4, height: 4 }, rotated: false, originalSize: { width: 4, height: 4 }, offset: { x: 0, y: 0 }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, type: 'simple', trim: true, color: '#ffffffff' });
  const node = (layerPath, uuid, name) => ({ layerPath, name: layerPath, fileId: null, depth: 1, hasChildren: false, active: true, opacity: 1, rect: { x: 0, y: 0, width: 8, height: 8 }, sprite: sprite(name, uuid) });
  fs.writeFileSync(path.join(dir, 'template.json'), JSON.stringify({
    format: 'cocos-ui-studio/skin-template',
    version: 1,
    prefab: { url: 'db://assets/ui/lobby.prefab', uuid: 'prefab-1', name: 'lobby' },
    canvas: { width: 16, height: 8 },
    images: [
      { uuid: 'u-a', url: 'db://assets/ui/a.png', file: 'images/u-a.png', width: 4, height: 4, ext: '.png' },
      { uuid: 'u-b', url: 'db://assets/ui/b.png', file: 'images/u-b.png', width: 4, height: 4, ext: '.png' },
    ],
    nodes: [node('A', 'u-a', 'a'), node('B', 'u-b', 'b')],
  }));
}

test('网页画布换皮包（.zip）：检查列出要写回的图，不改工程；应用后原图换成新图并备份；解压后的文件夹也能用', needsCore, async (t) => {
  const core = require(PSD_CORE);
  const base = tempDir(t);
  const [red, blue, green] = await Promise.all([pngOf([255, 0, 0, 255]), pngOf([0, 0, 255, 255]), pngOf([0, 200, 0, 255])]);
  const templateDir = path.join(base, 'lobby_换皮');
  await writeTemplateDir(templateDir, red, blue);
  fs.writeFileSync(path.join(base, 'A.png'), green);
  const packed = await core.packCanvasSkin(templateDir, { a: path.join(base, 'A.png') }, path.join(base, 'pack'));
  assert.equal(packed.manifest.source, 'canvas');
  assert.equal(packed.manifest.images[0].sourceHash, sha(red));
  const zip = await core.zipSkinDir(packed.skinDir, path.join(base, 'lobby_画布换皮.zip'));

  const project = path.join(base, 'project');
  const editor = createSkinEditor(project, [['u-a', 'db://assets/ui/a.png', red], ['u-b', 'db://assets/ui/b.png', blue]], {}, { 'prefab-1': { uuid: 'prefab-1', url: 'db://assets/ui/lobby.prefab' } });
  const adapter = new Cocos38EditorAdapter(editor);

  const checked = await adapter.checkSkinPsd(zip);
  assert.equal(checked.source, 'canvas');
  assert.equal(checked.images[0].sourceStatus, 'ready');
  assert.equal(checked.psdPath, null);
  assert.deepEqual(checked.images.map((item) => [item.url, item.nodes]), [['db://assets/ui/a.png', ['A']]]);
  assert.equal(checked.stats.writtenImages, 1);
  assert.deepEqual(editor.saved, [], '检查不改工程');
  assert.match(summaries.summarizeSkinCheck(checked), /^网页画布换了图，1 个节点会变，应用后会写回 1 张原图：/);

  fs.writeFileSync(path.join(project, 'assets/ui/a.png'), blue);
  const conflict = await adapter.checkSkinPsd(zip);
  assert.equal(conflict.images[0].sourceStatus, 'conflict');
  assert.match(summaries.summarizeSkinCheck(conflict), /待写回 0 张，原图冲突 1 张/);
  assert.deepEqual(editor.saved, []);
  fs.writeFileSync(path.join(project, 'assets/ui/a.png'), red);
  const applied = await adapter.applySkinPsd(zip);
  assert.equal(applied.updatedImages, 1);
  assert.equal(applied.source, 'canvas');
  assert.ok(fs.readFileSync(path.join(project, 'assets/ui/a.png')).equals(fs.readFileSync(path.join(packed.skinDir, 'images', 'u-a.png'))));
  assert.ok(fs.readFileSync(applied.images[0].backup).equals(red));
  assert.ok(fs.readFileSync(path.join(project, 'assets/ui/b.png')).equals(blue), '没换的图不动');

  // 解压后的文件夹：已经是新图，跳过
  const again = await adapter.applySkinPsd(packed.skinDir);
  assert.equal(again.updatedImages, 0);
  assert.match(summaries.summarizeSkinApply(again), /^这些图已经是新皮肤了/);

  // AUDIT-P2-19：checkSkinPsd 与 applySkinPsd 结束后不得在 temp/cocos-ui-studio/skin-pack 残留临时解压目录
  const skinPackTmp = path.join(project, 'temp', 'cocos-ui-studio', 'skin-pack');
  const leftover = fs.existsSync(skinPackTmp) ? fs.readdirSync(skinPackTmp) : [];
  assert.deepEqual(leftover, [], `不应残留 skin-pack 临时目录：${leftover.join(', ')}`);
});

test('网页画布换皮包：路径不合法、不是换皮包、缺文件的 zip 直接拒绝，不写任何文件', needsCore, async (t) => {
  const JSZip = require('jszip');
  const base = tempDir(t);
  const project = path.join(base, 'project');
  const adapter = new Cocos38EditorAdapter(createSkinEditor(project, [['u-a', 'db://assets/ui/a.png', 'a']]));
  const writeZip = async (name, files) => {
    const zip = new JSZip();
    for (const [file, content] of Object.entries(files)) zip.file(file, content);
    const target = path.join(base, name);
    fs.writeFileSync(target, await zip.generateAsync({ type: 'nodebuffer' }));
    return target;
  };
  const manifest = (file) => JSON.stringify({ format: 'cocos-ui-studio/skin-package', version: 1, prefab: { uuid: 'p', url: 'db://assets/x.prefab' }, images: [{ uuid: 'u-a', url: 'db://assets/ui/a.png', file }], stats: {}, warnings: [] });

  await assert.rejects(adapter.checkSkinPsd(await writeZip('evil.zip', { 'skin.json': manifest('../../evil.png') })), /路径不合法/);
  await assert.rejects(adapter.checkSkinPsd(await writeZip('nested.zip', { 'skin.json': manifest('images/sub/x.png') })), /路径不合法/);
  await assert.rejects(adapter.checkSkinPsd(await writeZip('other.zip', { 'readme.txt': 'hi' })), /没有 skin\.json/);
  await assert.rejects(adapter.checkSkinPsd(await writeZip('missing.zip', { 'skin.json': manifest('images/u-a.png') })), /缺少文件：images\/u-a\.png/);
  await assert.rejects(adapter.checkSkinPsd(path.join(base, 'nothing.txt')), /请选择改好的 \.psd 文件，或网页编辑器导出的换皮包/);
  assert.equal(fs.readFileSync(path.join(project, 'assets/ui/a.png'), 'utf8'), 'a');
});
