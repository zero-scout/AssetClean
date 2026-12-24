'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mapUiirProject, toCocosGlobalCenter } = require('../source/mapping');
const { readProjectPackage } = require('../source/uiir-reader');

function projectWithNestedButton() {
  return {
    format: 'cocos-ui-studio/uiir',
    version: 1,
    name: 'sample-ui',
    canvas: { width: 1000, height: 600, backgroundColor: '#000000' },
    assets: [{
      id: 'button-image', fileName: 'button.png', relativePath: 'assets/button.png',
      mimeType: 'image/png', source: 'manual',
    }],
    root: {
      id: 'root', name: 'Root', kind: 'container',
      frame: { x: 0, y: 0, width: 1000, height: 600 }, visible: true, opacity: 1, source: 'manual',
      children: [{
        id: 'panel', name: 'Panel', kind: 'container',
        frame: { x: 100, y: 80, width: 500, height: 300 }, visible: true, opacity: 0.8, source: 'manual',
        children: [{
          id: 'play', name: 'Play', kind: 'button', assetId: 'button-image', text: 'Play',
          frame: { x: 220, y: 180, width: 160, height: 60 }, visible: true, opacity: 1, source: 'manual',
          children: [],
        }],
      }],
    },
  };
}

test('将 UIIR 左上绝对坐标转为 Cocos 居中坐标', () => {
  assert.deepEqual(
    toCocosGlobalCenter({ x: 100, y: 80, width: 500, height: 300 }, { width: 1000, height: 600 }),
    { x: -150, y: 70, z: 0 },
  );
});

test('嵌套节点使用子全局中心减父全局中心计算 local position', () => {
  const plan = mapUiirProject(projectWithNestedButton());
  const panel = plan.root.children[0];
  const button = panel.children[0];

  assert.deepEqual(plan.root.localPosition, { x: 0, y: 0, z: 0 });
  assert.deepEqual(panel.globalCenter, { x: -150, y: 70, z: 0 });
  assert.deepEqual(panel.localPosition, { x: -150, y: 70, z: 0 });
  assert.deepEqual(button.globalCenter, { x: -200, y: 90, z: 0 });
  assert.deepEqual(button.localPosition, { x: -50, y: 20, z: 0 });
});

test('按钮计划包含固定日志回调和可选标签', () => {
  const plan = mapUiirProject(projectWithNestedButton());
  const components = plan.root.children[0].children[0].components;
  const button = components.find((item) => item.type === 'Button');
  const label = components.find((item) => item.type === 'Label');

  assert.deepEqual(button.clickEvent, {
    component: 'CocosUiActionLogger', handler: 'onButtonClick', customEventData: 'play',
  });
  assert.equal(label.text, 'Play');
});

test('缺失图片资源会成为警告而非静默丢失节点', () => {
  const uiir = projectWithNestedButton();
  uiir.root.children[0].children[0].assetId = 'missing';
  const plan = mapUiirProject(uiir);
  assert.equal(plan.warnings[0].code, 'MISSING_ASSET');
  assert.equal(plan.root.children[0].children[0].components.find((item) => item.type === 'Sprite').placeholder, true);
});

function writePackage(uiirMutator = (uiir) => uiir) {
  const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-ui-importer-'));
  fs.mkdirSync(path.join(packageDir, 'assets'));
  fs.writeFileSync(path.join(packageDir, 'assets', 'button.png'), 'not-a-real-png-but-a-regular-file');
  fs.writeFileSync(path.join(packageDir, 'manifest.json'), JSON.stringify({
    format: 'cocos-ui-studio/project-package', version: 1, uiirPath: 'uiir.json', assetsDir: 'assets',
  }));
  const uiir = projectWithNestedButton();
  fs.writeFileSync(path.join(packageDir, 'uiir.json'), JSON.stringify(uiirMutator(uiir)));
  return packageDir;
}

function withPackage(t, mutator, run) {
  const packageDir = writePackage(mutator);
  t.after(() => fs.rmSync(packageDir, { recursive: true, force: true }));
  run(packageDir);
}

test('读取器接受真实存在的 v1 项目包', (t) => {
  withPackage(t, (uiir) => uiir, (packageDir) => {
    const projectPackage = readProjectPackage(packageDir);
    assert.equal(projectPackage.uiir.name, 'sample-ui');
    assert.equal(projectPackage.assetsDir, fs.realpathSync(path.join(packageDir, 'assets')));
  });
});

test('读取器拒绝资源路径穿越和缺失资源', (t) => {
  withPackage(t, (uiir) => {
    uiir.assets[0].relativePath = '../outside.png';
    return uiir;
  }, (packageDir) => assert.throws(() => readProjectPackage(packageDir), /不得逃出|必须位于/));

  withPackage(t, (uiir) => {
    uiir.assets[0].relativePath = 'assets/missing.png';
    return uiir;
  }, (packageDir) => assert.throws(() => readProjectPackage(packageDir), /不存在或无法解析/));
});

test('读取器拒绝 assetId 指向不存在资源和错误 root/frame', (t) => {
  withPackage(t, (uiir) => {
    uiir.root.children[0].children[0].assetId = 'does-not-exist';
    return uiir;
  }, (packageDir) => assert.throws(() => readProjectPackage(packageDir), /必须引用存在的资源/));

  withPackage(t, (uiir) => {
    uiir.root.kind = 'image';
    return uiir;
  }, (packageDir) => assert.throws(() => readProjectPackage(packageDir), /root 必须为 container/));

  withPackage(t, (uiir) => {
    uiir.root.frame.width = 999;
    return uiir;
  }, (packageDir) => assert.throws(() => readProjectPackage(packageDir), /root.frame 必须等于画布范围/));
});

test('读取器以真实路径阻止 assets 内的目录联接逃逸', (t) => {
  const packageDir = writePackage((uiir) => {
    uiir.assets.push({
      id: 'font-escape',
      kind: 'bitmap-font',
      fileName: 'outside.fnt',
      relativePath: 'assets/fonts/outside.fnt',
      texturePath: 'assets/fonts/outside.png',
      mimeType: 'text/plain',
      source: 'psd',
    });
    return uiir;
  });
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-ui-importer-outside-'));
  t.after(() => {
    fs.rmSync(packageDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(outsideDir, 'outside.fnt'), 'info face="outside"\n');
  fs.writeFileSync(path.join(outsideDir, 'outside.png'), 'outside');
  try {
    fs.symlinkSync(outsideDir, path.join(packageDir, 'assets', 'fonts'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    t.skip(`当前环境不能创建目录链接：${error.code || error.message}`);
    return;
  }
  assert.throws(() => readProjectPackage(packageDir), /真实路径逃出了 assets/);
});

test('BETA-P1-02：读取器严格白名单拦截非 PNG/FNT 扩展名、点文件、嵌套子目录与越界路径', (t) => {
  const badImagePaths = [
    ['evil.ts', 'assets/evil.ts', /仅允许 \.png/],
    ['evil.js', 'assets/evil.js', /仅允许 \.png/],
    ['evil.json', 'assets/evil.json', /仅允许 \.png/],
    ['evil.prefab', 'assets/evil.prefab', /仅允许 \.png/],
    ['evil.png.meta', 'assets/evil.png.meta', /仅允许 \.png/],
    ['.hidden.png', 'assets/.hidden.png', /非法|隐藏/],
    ['nested.png', 'assets/sub/nested.png', /单层 assets\/<filename>\.png/],
    ['deep.png', 'assets/fonts/deep.png', /单层 assets\/<filename>\.png/],
  ];
  for (const [fileName, relativePath, expected] of badImagePaths) {
    const packageDir = writePackage((uiir) => {
      uiir.assets[0].fileName = fileName;
      uiir.assets[0].relativePath = relativePath;
      return uiir;
    });
    t.after(() => fs.rmSync(packageDir, { recursive: true, force: true }));
    const targetFile = path.join(packageDir, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, 'payload');
    assert.throws(() => readProjectPackage(packageDir), expected, `应拒绝图片资产 ${relativePath}`);
  }

  // bitmap-font 仅允许 .fnt + .png，且禁止子目录穿透或点文件
  const badFonts = [
    { fileName: 'evil.ts', relativePath: 'assets/fonts/evil.ts', texturePath: 'assets/fonts/ok.png', expected: /仅允许 \.fnt/ },
    { fileName: 'ok.fnt', relativePath: 'assets/fonts/ok.fnt', texturePath: 'assets/fonts/evil.js', expected: /仅允许 \.png/ },
    { fileName: '.secret.fnt', relativePath: 'assets/fonts/.secret.fnt', texturePath: 'assets/fonts/ok.png', expected: /非法|隐藏/ },
    { fileName: 'ok.fnt', relativePath: 'assets/fonts/ok.fnt', texturePath: 'assets/fonts/.secret.png', expected: /非法|隐藏/ },
    { fileName: 'ok.fnt', relativePath: 'assets/sub/ok.fnt', texturePath: 'assets/sub/ok.png', expected: /只允许位于 assets\/ 或 assets\/fonts\// },
    { fileName: 'ok.fnt', relativePath: 'assets/fonts/deep/ok.fnt', texturePath: 'assets/fonts/ok.png', expected: /只允许位于 assets\/ 或 assets\/fonts\// },
  ];
  for (const tc of badFonts) {
    const packageDir = writePackage((uiir) => {
      uiir.assets.push({
        id: 'font-bad',
        kind: 'bitmap-font',
        fileName: tc.fileName,
        relativePath: tc.relativePath,
        texturePath: tc.texturePath,
        mimeType: 'text/plain',
        source: 'psd',
      });
      return uiir;
    });
    t.after(() => fs.rmSync(packageDir, { recursive: true, force: true }));
    assert.throws(() => readProjectPackage(packageDir), tc.expected, `应拒绝字体资产 ${tc.relativePath} / ${tc.texturePath}`);
  }

  // 普通图片资产不得携带 texturePath
  withPackage(t, (uiir) => {
    uiir.assets[0].texturePath = 'assets/evil.ts';
    return uiir;
  }, (packageDir) => assert.throws(() => readProjectPackage(packageDir), /texturePath 仅允许 bitmap-font 使用/));
});
