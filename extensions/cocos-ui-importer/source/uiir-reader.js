'use strict';

const fs = require('fs');
const path = require('path');

const NODE_KINDS = new Set(['container', 'image', 'text', 'button']);
const IMPORT_SOURCES = new Set(['psd', 'png', 'manual']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * 严格白名单校验资产相对路径与扩展名（BETA-P1-02）：
 * - 普通图片资产：仅允许单层 `assets/<non-dot>.png`
 * - 位图字体主文件：仅允许 `assets/<non-dot>.fnt` 或 `assets/fonts/<non-dot>.fnt`
 * - 位图字体纹理：仅允许 `assets/<non-dot>.png` 或 `assets/fonts/<non-dot>.png`
 * 拒绝 `.ts`/`.js`/`.json`/`.prefab`/`.meta`、隐藏点文件、反斜杠、控制字符与任意多级嵌套/遍历。
 */
function validateAssetRelativePath(relativePath, { kind = 'image', role = 'relativePath', label = 'asset' } = {}) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error(`${label} 必须是非空相对路径`);
  }
  if (relativePath.includes('\\') || CONTROL_CHAR_RE.test(relativePath) || path.isAbsolute(relativePath)) {
    throw new Error(`${label} 路径包含不允许的字符或绝对路径：${relativePath}`);
  }
  const segments = relativePath.split('/');
  if (segments[0] !== 'assets' || segments.length < 2) {
    throw new Error(`${label} 必须位于 assets/ 目录下：${relativePath}`);
  }
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
      throw new Error(`${label} 包含非法目录段或隐藏文件：${relativePath}`);
    }
  }
  const fileName = segments[segments.length - 1];
  const ext = path.extname(fileName).toLowerCase();
  if (kind === 'bitmap-font') {
    const allowedDepth = segments.length === 2 || (segments.length === 3 && segments[1] === 'fonts');
    if (!allowedDepth) {
      throw new Error(`${label} 只允许位于 assets/ 或 assets/fonts/ 下：${relativePath}`);
    }
    const expectedExt = role === 'texturePath' ? '.png' : '.fnt';
    if (ext !== expectedExt) {
      throw new Error(`${label} 仅允许 ${expectedExt} 扩展名：${relativePath}`);
    }
  } else {
    if (segments.length !== 2) {
      throw new Error(`${label} 普通图片资产只允许单层 assets/<filename>.png：${relativePath}`);
    }
    if (ext !== '.png') {
      throw new Error(`${label} 仅允许 .png 扩展名：${relativePath}`);
    }
  }
  return segments.slice(1).join('/');
}

function validateAssetFileName(fileName, kind, label) {
  if (typeof fileName !== 'string' || fileName.length === 0) {
    throw new Error(`${label}.fileName 必须是非空字符串`);
  }
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..') || fileName.startsWith('.') || CONTROL_CHAR_RE.test(fileName)) {
    throw new Error(`${label}.fileName 非法：${fileName}`);
  }
  const expectedExt = kind === 'bitmap-font' ? '.fnt' : '.png';
  if (path.extname(fileName).toLowerCase() !== expectedExt) {
    throw new Error(`${label}.fileName 仅允许 ${expectedExt} 扩展名：${fileName}`);
  }
}

function readJson(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 ${label}：${error.message}`);
  }
}

function isInside(rootDir, candidatePath) {
  const relative = path.relative(rootDir, candidatePath);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveInside(rootDir, relativePath, label) {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || path.isAbsolute(relativePath)) {
    throw new Error(`${label} 必须是非空相对路径`);
  }
  const root = path.resolve(rootDir);
  const resolved = path.resolve(root, relativePath);
  if (!isInside(root, resolved)) {
    throw new Error(`${label} 不得逃出项目包目录`);
  }
  return resolved;
}

function realpathExisting(filePath, label) {
  try {
    return fs.realpathSync.native(filePath);
  } catch (error) {
    throw new Error(`${label} 不存在或无法解析：${error.message}`);
  }
}

function assertExistingDirectoryInside(rootRealPath, candidatePath, label) {
  const realPath = realpathExisting(candidatePath, label);
  if (!isInside(rootRealPath, realPath)) {
    throw new Error(`${label} 的真实路径逃出了项目包目录`);
  }
  if (!fs.statSync(realPath).isDirectory()) {
    throw new Error(`${label} 必须是目录`);
  }
  return realPath;
}

function assertExistingFileInside(rootRealPath, assetsRealPath, candidatePath, label) {
  const realPath = realpathExisting(candidatePath, label);
  if (!isInside(rootRealPath, realPath) || !isInside(assetsRealPath, realPath)) {
    throw new Error(`${label} 的真实路径逃出了 assets/ 目录`);
  }
  if (!fs.statSync(realPath).isFile()) {
    throw new Error(`${label} 必须是普通文件`);
  }
  return realPath;
}

function assertFinite(value, label) {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} 必须是有限数字`);
  }
}

function assertFrame(frame, label) {
  if (!frame || typeof frame !== 'object') {
    throw new Error(`${label}.frame 缺失`);
  }
  for (const key of ['x', 'y', 'width', 'height']) {
    assertFinite(frame[key], `${label}.frame.${key}`);
  }
  if (frame.width < 0 || frame.height < 0) {
    throw new Error(`${label}.frame 的 width/height 不可为负数`);
  }
}

function assertProjectPackageManifest(manifest) {
  if (!manifest || manifest.format !== 'cocos-ui-studio/project-package' || manifest.version !== 1) {
    throw new Error('只支持 cocos-ui-studio/project-package v1');
  }
  if (manifest.uiirPath !== 'uiir.json' || manifest.assetsDir !== 'assets') {
    throw new Error('项目包 v1 必须使用 uiir.json 与 assets/ 目录');
  }
}

function assertTextStyle(style, label) {
  if (style === undefined) {
    return;
  }
  if (!style || typeof style !== 'object') {
    throw new Error(`${label}.textStyle 必须是对象`);
  }
  assertFinite(style.fontSize, `${label}.textStyle.fontSize`);
  if (style.fontSize <= 0 || typeof style.color !== 'string') {
    throw new Error(`${label}.textStyle 的 fontSize/color 无效`);
  }
}

function assertImageRef(value, label, assetKinds) {
  if (typeof value !== 'string' || assetKinds.get(value) !== 'image') {
    throw new Error(`${label} 必须引用存在的图片资源`);
  }
}

function assertUiNode(node, label, assetKinds, nodeIds, isRoot = false) {
  if (!node || typeof node !== 'object') {
    throw new Error(`${label} 必须是对象`);
  }
  if (!NODE_KINDS.has(node.kind)) {
    throw new Error(`${label}.kind 不受支持`);
  }
  if (isRoot && node.kind !== 'container') {
    throw new Error('UIIR root 必须为 container');
  }
  if (typeof node.id !== 'string' || node.id.length === 0 || nodeIds.has(node.id)) {
    throw new Error(`${label}.id 必须是唯一非空字符串`);
  }
  nodeIds.add(node.id);
  if (typeof node.name !== 'string' || node.name.length === 0) {
    throw new Error(`${label}.name 必须是非空字符串`);
  }
  assertFrame(node.frame, label);
  if (typeof node.visible !== 'boolean' || !Number.isFinite(node.opacity) || node.opacity < 0 || node.opacity > 1) {
    throw new Error(`${label}.visible/opacity 无效`);
  }
  if (!IMPORT_SOURCES.has(node.source)) {
    throw new Error(`${label}.source 不受支持`);
  }
  if (!Array.isArray(node.children)) {
    throw new Error(`${label}.children 必须是数组`);
  }
  if (node.assetId !== undefined) {
    if ((node.kind !== 'image' && node.kind !== 'button') || typeof node.assetId !== 'string' || assetKinds.get(node.assetId) !== 'image') {
      throw new Error(`${label}.assetId 必须引用存在的资源（图片），且仅允许 image/button 使用`);
    }
  }
  if (node.buttonStates !== undefined) {
    if (node.kind !== 'button' || !node.buttonStates || typeof node.buttonStates !== 'object') {
      throw new Error(`${label}.buttonStates 仅允许 button 使用`);
    }
    for (const key of ['pressedAssetId', 'hoverAssetId', 'disabledAssetId']) {
      if (node.buttonStates[key] !== undefined) assertImageRef(node.buttonStates[key], `${label}.buttonStates.${key}`, assetKinds);
    }
  }
  if (node.textStyle?.fontAssetId !== undefined && assetKinds.get(node.textStyle.fontAssetId) !== 'bitmap-font') {
    throw new Error(`${label}.textStyle.fontAssetId 必须引用存在的位图字体`);
  }
  if (node.text !== undefined && (typeof node.text !== 'string' || (node.kind !== 'text' && node.kind !== 'button'))) {
    throw new Error(`${label}.text 仅允许 text/button 使用`);
  }
  if (node.textStyle !== undefined && node.kind !== 'text' && node.kind !== 'button') {
    throw new Error(`${label}.textStyle 仅允许 text/button 使用`);
  }
  assertTextStyle(node.textStyle, label);
  node.children.forEach((child, index) => assertUiNode(child, `${label}.children[${index}]`, assetKinds, nodeIds));
}

const SUPPORTED_UIIR_VERSIONS = new Set([1, 2]);

function assertUiir(uiir) {
  if (!uiir || uiir.format !== 'cocos-ui-studio/uiir' || !SUPPORTED_UIIR_VERSIONS.has(uiir.version)) {
    throw new Error('uiir.json 不是受支持的 UIIR（v1 或 v2）');
  }
  if (typeof uiir.name !== 'string' || uiir.name.length === 0) {
    throw new Error('uiir.name 必须是非空字符串');
  }
  if (!uiir.canvas || typeof uiir.canvas !== 'object') {
    throw new Error('uiir.canvas 缺失');
  }
  assertFinite(uiir.canvas.width, 'uiir.canvas.width');
  assertFinite(uiir.canvas.height, 'uiir.canvas.height');
  if (uiir.canvas.width <= 0 || uiir.canvas.height <= 0 || typeof uiir.canvas.backgroundColor !== 'string') {
    throw new Error('uiir.canvas 无效');
  }
  if (!Array.isArray(uiir.assets)) {
    throw new Error('uiir.assets 必须是数组');
  }

  const assetKinds = new Map();
  for (const [index, asset] of uiir.assets.entries()) {
    const label = `uiir.assets[${index}]`;
    if (!asset || typeof asset !== 'object' || typeof asset.id !== 'string' || asset.id.length === 0 || assetKinds.has(asset.id)) {
      throw new Error(`${label}.id 必须是唯一非空字符串`);
    }
    const kind = asset.kind === undefined ? 'image' : asset.kind;
    if (kind !== 'image' && kind !== 'bitmap-font') {
      throw new Error(`${label}.kind 不受支持`);
    }
    if (kind === 'bitmap-font' && (typeof asset.texturePath !== 'string' || asset.texturePath.length === 0)) {
      throw new Error(`${label}.texturePath 缺失`);
    }
    if (kind !== 'bitmap-font' && asset.texturePath !== undefined) {
      throw new Error(`${label}.texturePath 仅允许 bitmap-font 使用`);
    }
    if (asset.slice !== undefined) {
      const slice = asset.slice;
      if (!slice || ['top', 'right', 'bottom', 'left'].some((key) => !Number.isInteger(slice[key]) || slice[key] < 0)) {
        throw new Error(`${label}.slice 必须是非负整数边距`);
      }
    }
    if (typeof asset.fileName !== 'string' || asset.fileName.length === 0 || typeof asset.relativePath !== 'string' || asset.relativePath.length === 0) {
      throw new Error(`${label}.fileName/relativePath 无效`);
    }
    validateAssetFileName(asset.fileName, kind, label);
    validateAssetRelativePath(asset.relativePath, { kind, role: 'relativePath', label: `${label}.relativePath` });
    if (kind === 'bitmap-font') {
      validateAssetRelativePath(asset.texturePath, { kind, role: 'texturePath', label: `${label}.texturePath` });
    }
    if (!IMPORT_SOURCES.has(asset.source)) {
      throw new Error(`${label}.source 不受支持`);
    }
    assetKinds.set(asset.id, kind);
  }

  const nodeIds = new Set();
  assertUiNode(uiir.root, 'uiir.root', assetKinds, nodeIds, true);
  const rootFrame = uiir.root.frame;
  if (rootFrame.x !== 0 || rootFrame.y !== 0 || rootFrame.width !== uiir.canvas.width || rootFrame.height !== uiir.canvas.height) {
    throw new Error('uiir.root.frame 必须等于画布范围');
  }
}

function readProjectPackage(packageDir) {
  const packagePath = path.resolve(packageDir);
  const packageRealPath = realpathExisting(packagePath, '项目包目录');
  if (!fs.statSync(packageRealPath).isDirectory()) {
    throw new Error(`项目包目录必须是目录：${packagePath}`);
  }

  const manifestPath = resolveInside(packageRealPath, 'manifest.json', 'manifest.json');
  const manifestRealPath = realpathExisting(manifestPath, 'manifest.json');
  if (!isInside(packageRealPath, manifestRealPath) || !fs.statSync(manifestRealPath).isFile()) {
    throw new Error('manifest.json 必须是项目包内的普通文件');
  }
  const manifest = readJson(manifestRealPath, 'manifest.json');
  assertProjectPackageManifest(manifest);

  const uiirPath = resolveInside(packageRealPath, manifest.uiirPath, 'manifest.uiirPath');
  const uiirRealPath = realpathExisting(uiirPath, 'uiir.json');
  if (!isInside(packageRealPath, uiirRealPath) || !fs.statSync(uiirRealPath).isFile()) {
    throw new Error('uiir.json 必须是项目包内的普通文件');
  }
  const assetsPath = resolveInside(packageRealPath, manifest.assetsDir, 'manifest.assetsDir');
  const assetsRealPath = assertExistingDirectoryInside(packageRealPath, assetsPath, 'assets/');
  const uiir = readJson(uiirRealPath, 'uiir.json');
  assertUiir(uiir);

  for (const asset of uiir.assets) {
    const files = [['relativePath', asset.relativePath]];
    if (asset.texturePath !== undefined) files.push(['texturePath', asset.texturePath]);
    for (const [key, relativePath] of files) {
      const lexicalAssetPath = resolveInside(packageRealPath, relativePath, `asset(${asset.id}).${key}`);
      if (!isInside(assetsPath, lexicalAssetPath)) {
        throw new Error(`asset(${asset.id}).${key} 必须位于 assets/ 目录`);
      }
      assertExistingFileInside(packageRealPath, assetsRealPath, lexicalAssetPath, `asset(${asset.id}).${key}`);
    }
  }

  return { packageDir: packageRealPath, assetsDir: assetsRealPath, manifest, uiir };
}

module.exports = { readProjectPackage, resolveInside, assertUiir, assertUiirV1: assertUiir, validateAssetRelativePath };
