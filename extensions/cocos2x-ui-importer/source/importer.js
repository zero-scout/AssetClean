'use strict';

require('./node14-compat');
// 复用 extensions/cocos2x-ui-importer 的核心导入、增量合并、换皮与 MCP，面向 Cocos Creator 2.4.x API。
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let _psdCore;
function getPsdCore() {
  if (!_psdCore) _psdCore = require(path.join(__dirname, '..', 'dist', 'psd-core.cjs'));
  return _psdCore;
}

let _codec2x;
function getCodec2x() {
  if (!_codec2x) _codec2x = require(path.join(__dirname, '..', 'dist', 'codec-2x.cjs'));
  return _codec2x;
}

function safeSegment(value) {
  return String(value || 'untitled-ui')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'untitled-ui';
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

const ALLOWED_PACKAGE_ASSET_RE = /^assets\/[^/\\]+\.(png|fnt)$/i;
const ALLOWED_SKIN_IMAGE_RE = /^images\/[^/\\]+\.png$/i;

function assertAllowedPackageAssetRel(relPath, label, kind) {
  const norm = String(relPath || '').replace(/\\/g, '/').trim();
  const fontFile = kind === 'bitmap-font' && /^assets\/fonts\/[^/\\]+\.(png|fnt)$/i.test(norm);
  if ((!ALLOWED_PACKAGE_ASSET_RE.test(norm) && !fontFile) || norm.includes('..') || path.basename(norm).startsWith('.')) {
    throw new Error(`${label} 仅允许 assets/ 目录下的 .png 或 .fnt 文件：${relPath}`);
  }
  return norm;
}

function resolveInside(rootDir, relPath, label) {
  if (typeof relPath !== 'string' || !relPath || path.isAbsolute(relPath)) {
    throw new Error(`${label} 必须是非空相对路径`);
  }
  const root = path.resolve(rootDir);
  const target = path.resolve(root, relPath);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`${label} 不得逃出目录范围`);
  }
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`${label} 必须是目录内的普通文件`);
    }
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(target);
    const realRel = path.relative(realRoot, realTarget);
    if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
      throw new Error(`${label} 真实路径不得逃出目录范围`);
    }
  }
  return target;
}

async function extractProjectZipIfNeeded(inputPath) {
  const resolved = path.resolve(String(inputPath || ''));
  if (!fs.existsSync(resolved)) throw new Error(`找不到项目包：${resolved}`);
  if (fs.statSync(resolved).isDirectory()) {
    return { dir: resolved, cleanup: () => {} };
  }
  if (!resolved.toLowerCase().endsWith('.zip')) {
    throw new Error(`项目包必须是文件夹或 .zip 压缩包：${resolved}`);
  }
  const { JSZip } = getCodec2x();
  const zip = await JSZip.loadAsync(fs.readFileSync(resolved));
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-c2-pkg-'));
  const cleanup = () => fs.rmSync(tempDir, { recursive: true, force: true });
  try {
    // Support both root manifest.json and `.assetclean/uiir.json` or 1-level wrapper folder
    let prefix = '';
    if (!zip.file('uiir.json')) {
      if (zip.file('.assetclean/uiir.json')) prefix = '.assetclean/';
      else {
        const subManifest = zip.file(/^[^/]+\/uiir\.json$/)[0];
        if (subManifest) prefix = subManifest.name.slice(0, -'uiir.json'.length);
      }
    }
    const uiirEntry = zip.file(`${prefix}uiir.json`);
    if (!uiirEntry) throw new Error('压缩包内未找到 uiir.json');
    const uiirText = await uiirEntry.async('string');
    fs.writeFileSync(path.join(tempDir, 'uiir.json'), uiirText, 'utf8');
    let assetPrefix = prefix;
    if (zip.file(`${prefix}manifest.json`)) {
      const manifestText = await zip.file(`${prefix}manifest.json`).async('string');
      fs.writeFileSync(path.join(tempDir, 'manifest.json'), manifestText, 'utf8');
      if (prefix === '.assetclean/') {
        const manifest = JSON.parse(manifestText);
        if (manifest.format === 'assetclean/engine-package' && manifest.engine === 'cocos2x') {
          const match = /^assets\/cocos-ui-studio\/([^./\\][^/\\]*)\/\1\.prefab$/.exec(manifest.prefabPath);
          if (!match) throw new Error('Cocos 2.x 工程包的 prefabPath 无效');
          assetPrefix = path.posix.dirname(manifest.prefabPath) + '/';
        }
      }
    } else {
      fs.writeFileSync(path.join(tempDir, 'manifest.json'), JSON.stringify({ format: 'cocos-ui-studio/project-package', version: 1, uiirPath: 'uiir.json', assetsDir: 'assets' }));
    }
    const uiir = JSON.parse(uiirText);
    for (const asset of uiir.assets || []) {
      for (const rel of [asset.relativePath, asset.texturePath].filter(Boolean)) {
        const normRel = assertAllowedPackageAssetRel(rel, `asset(${asset.id})`, asset.kind);
        const candidate = zip.file(`${assetPrefix}${normRel}`);
        if (candidate) {
          const outPath = path.join(tempDir, ...normRel.split('/'));
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, await candidate.async('nodebuffer'));
        }
      }
    }
    return { dir: tempDir, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function readPackageUiir(packageDir) {
  const uiirPath = path.join(packageDir, 'uiir.json');
  if (!fs.existsSync(uiirPath)) throw new Error(`项目包缺少 uiir.json：${packageDir}`);
  const uiir = JSON.parse(fs.readFileSync(uiirPath, 'utf8'));
  if (!uiir || uiir.format !== 'cocos-ui-studio/uiir') throw new Error('仅支持 cocos-ui-studio/uiir 格式');
  return uiir;
}

/** 根据项目目录及可选 Editor.assetdb 对接 Cocos Creator 2.4.x 资产与 Prefab。 */
class Cocos24EditorAdapter {
  constructor({ editor = globalThis.Editor, projectPath } = {}) {
    this.editor = editor;
    this.projectPathOverride = projectPath ? path.resolve(projectPath) : null;
  }

  get projectPath() {
    if (this.projectPathOverride) return this.projectPathOverride;
    return this.editor?.Project?.path || this.editor?.projectPath || process.cwd();
  }

  urlToFspath(dbUrl) {
    const clean = String(dbUrl || '').replace(/^db:\/\//, '');
    return path.join(this.projectPath, ...clean.split('/').filter(Boolean));
  }

  async refreshUrl(dbUrl) {
    const assetdb = this.editor?.assetdb;
    if (!assetdb || typeof assetdb.refresh !== 'function') return;
    await new Promise((resolve) => assetdb.refresh(dbUrl, () => resolve()));
  }

  async queryPrefabs(filter = '', limit = 200) {
    const assetsRoot = path.join(this.projectPath, 'assets');
    const items = [];
    const needle = String(filter || '').toLowerCase();
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.prefab')) {
          const rel = path.relative(this.projectPath, full).replace(/\\/g, '/');
          const url = `db://${rel}`;
          if (needle && !url.toLowerCase().includes(needle)) continue;
          let uuid = null;
          const metaPath = `${full}.meta`;
          if (fs.existsSync(metaPath)) {
            try {
              uuid = JSON.parse(fs.readFileSync(metaPath, 'utf8')).uuid || null;
            } catch (_) {}
          }
          items.push({
            url,
            uuid,
            fspath: full,
            importedByStudio: url.startsWith('db://assets/cocos-ui-studio/'),
          });
        }
      }
    };
    walk(assetsRoot);
    items.sort((a, b) => a.url.localeCompare(b.url));
    return { total: items.length, items: items.slice(0, Math.max(1, Number(limit) || 200)) };
  }

  async resolvePrefabUrl(prefabRef) {
    const raw = String(prefabRef || '').trim();
    if (!raw) throw new Error('请指定 Prefab 路径（db://...prefab）或 UUID');
    if (raw.startsWith('db://')) return raw;
    const all = await this.queryPrefabs('', 1000);
    const match = all.items.find((item) => item.uuid === raw || item.url.endsWith(`/${raw}`));
    if (!match) throw new Error(`找不到对应的 Prefab：${raw}`);
    return match.url;
  }

  async previewPsd(psdPath, options = {}) {
    const psdCore = getPsdCore();
    const converted = await psdCore.convertPsdFile(psdPath, {
      name: options.name,
      keepHidden: options.keepHidden,
      rulesFile: options.rulesFile,
      layerNames: options.layerNames,
      outline: options.layerLimit || 300,
    });
    const projectName = safeSegment(converted.name);
    const destinationRoot = `db://assets/cocos-ui-studio/${projectName}`;
    const prefabUrl = `${destinationRoot}/${projectName}.prefab`;
    const prefabExists = fs.existsSync(this.urlToFspath(prefabUrl));

    const nodes = [];
    const walkNodes = (node, prefix = '') => {
      const p = prefix ? `${prefix}/${node.name}` : node.name;
      nodes.push({ path: p, kind: node.kind, hidden: node.visible === false });
      for (const child of node.children || []) walkNodes(child, p);
    };
    walkNodes(converted.result.project.root);

    return {
      psdPath: converted.psdPath,
      name: converted.name,
      prefabUrl,
      prefabExists,
      canvas: converted.result.project.canvas,
      stats: converted.result.stats,
      rulesFile: converted.rulesFile,
      ruleCount: converted.ruleCount,
      warnings: converted.result.warnings,
      nodeCount: nodes.length,
      nodes: nodes.slice(0, options.nodeLimit || 300),
      layerCount: converted.layers?.total ?? (converted.layers?.items?.length || 0),
      layers: (converted.layers?.items || []).slice(0, options.layerLimit || 300),
    };
  }

  async importPsd(psdPath, options = {}) {
    const psdCore = getPsdCore();
    const converted = await psdCore.convertPsdFile(psdPath, {
      name: options.name,
      keepHidden: options.keepHidden,
      rulesFile: options.rulesFile,
      layerNames: options.layerNames,
    });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-c2-psd-'));
    try {
      psdCore.writePackage(converted.result, tempDir);
      const report = await this.importPackage(tempDir);
      return {
        ...report,
        psdPath: converted.psdPath,
        rulesFile: converted.rulesFile,
        convert: { stats: converted.result.stats },
        warnings: [...(converted.result.warnings || []), ...(report.warnings || [])],
      };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  async importPackage(packageInput) {
    const { dir, cleanup } = await extractProjectZipIfNeeded(packageInput);
    try {
      const uiir = readPackageUiir(dir);
      // 先核对整包，避免缺图时部分覆盖旧资源或留下孤立的 meta。
      for (const asset of uiir.assets || []) {
        if (asset.kind === 'bitmap-font' && (!/\.fnt$/i.test(asset.relativePath) || !/\.png$/i.test(asset.texturePath))) {
          throw new Error(`位图字体 ${asset.id} 需要 .fnt 文件和 .png 贴图`);
        }
        for (const rel of [asset.relativePath, asset.texturePath].filter(Boolean)) {
          const label = `asset(${asset.id})`;
          const src = resolveInside(dir, assertAllowedPackageAssetRel(rel, label, asset.kind), label);
          if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error(`项目包缺少资源：${rel}`);
        }
      }
      const { serializeCocos2Prefab } = getCodec2x();
      const projectName = safeSegment(uiir.name);
      const destinationRoot = `db://assets/cocos-ui-studio/${projectName}`;
      const destFsRoot = this.urlToFspath(destinationRoot);
      const prefabUrl = `${destinationRoot}/${projectName}.prefab`;
      const prefabFsPath = this.urlToFspath(prefabUrl);
      const prefabMetaFsPath = `${prefabFsPath}.meta`;

      fs.mkdirSync(destFsRoot, { recursive: true });

      // Read existing prefab + asset metas so incremental re-import preserves UUIDs & user scripts/children
      let existingPrefabJson;
      let previousUuid = null;
      if (fs.existsSync(prefabFsPath)) {
        existingPrefabJson = fs.readFileSync(prefabFsPath, 'utf8');
      }
      if (fs.existsSync(prefabMetaFsPath)) {
        try {
          previousUuid = JSON.parse(fs.readFileSync(prefabMetaFsPath, 'utf8')).uuid || null;
        } catch (_) {}
      }

      const uuidOverrides = {};
      for (const asset of uiir.assets || []) {
        const normRel = assertAllowedPackageAssetRel(asset.relativePath, `asset(${asset.id})`, asset.kind);
        const normTexRel = asset.texturePath
          ? assertAllowedPackageAssetRel(asset.texturePath, `asset(${asset.id}).texturePath`, asset.kind)
          : null;
        const metaFsPath = `${resolveInside(destFsRoot, normRel, `dest(${asset.id})`)}.meta`;
        if (asset.kind === 'bitmap-font') {
          // AUDIT-P1-16：位图字体 .fnt.meta 与贴图 .png.meta 必须分别读取 UUID，避免把 fontUuid 赋给 textureUuid 导致 AssetDB 冲突
          const ov = {};
          if (fs.existsSync(metaFsPath)) {
            try {
              const oldFontMeta = JSON.parse(fs.readFileSync(metaFsPath, 'utf8'));
              if (oldFontMeta.uuid) ov.fontUuid = oldFontMeta.uuid;
              if (oldFontMeta.textureUuid && oldFontMeta.textureUuid !== oldFontMeta.uuid) {
                ov.spriteFrameUuid = oldFontMeta.textureUuid;
              }
            } catch (_) {}
          }
          if (normTexRel) {
            const texMetaFsPath = `${resolveInside(destFsRoot, normTexRel, `dest(${asset.id}).tex`)}.meta`;
            if (fs.existsSync(texMetaFsPath)) {
              try {
                const oldTexMeta = JSON.parse(fs.readFileSync(texMetaFsPath, 'utf8'));
                const firstSub = oldTexMeta.subMetas ? Object.values(oldTexMeta.subMetas)[0] : null;
                if (oldTexMeta.uuid && oldTexMeta.uuid !== ov.fontUuid) ov.textureUuid = oldTexMeta.uuid;
                if (firstSub?.uuid && firstSub.uuid !== ov.fontUuid) ov.spriteFrameUuid = firstSub.uuid;
              } catch (_) {}
            }
          }
          if (Object.keys(ov).length > 0) uuidOverrides[asset.id] = ov;
        } else if (fs.existsSync(metaFsPath)) {
          try {
            const oldMeta = JSON.parse(fs.readFileSync(metaFsPath, 'utf8'));
            const firstSub = oldMeta.subMetas ? Object.values(oldMeta.subMetas)[0] : null;
            if (oldMeta.uuid && firstSub?.uuid) {
              uuidOverrides[asset.id] = { textureUuid: oldMeta.uuid, spriteFrameUuid: firstSub.uuid };
            }
          } catch (_) {}
        }
      }

      const encoded = serializeCocos2Prefab(uiir, {
        existingPrefabJson,
        prefabUuid: previousUuid || undefined,
        uuidOverrides,
      });

      const assetReports = [];
      const metaByRel = new Map(encoded.assetMetas.map((m) => [m.relativePath, m.metaJson]));

      for (const asset of uiir.assets || []) {
        for (const rel of [asset.relativePath, asset.texturePath].filter(Boolean)) {
          const normRel = assertAllowedPackageAssetRel(rel, `asset(${asset.id})`, asset.kind);
          const src = resolveInside(dir, normRel, `asset(${asset.id})`);
          const dst = resolveInside(destFsRoot, normRel, `dest(${asset.id})`);
          const dstMeta = `${dst}.meta`;
          const existed = fs.existsSync(dst);
          const beforeHash = existed ? sha256File(dst) : null;
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
          const afterHash = fs.existsSync(dst) ? sha256File(dst) : null;
          const m = metaByRel.get(rel);
          if (m) fs.writeFileSync(dstMeta, m, 'utf8');
          assetReports.push({
            id: asset.id,
            url: `${destinationRoot}/${rel}`,
            status: !existed ? 'created' : beforeHash !== afterHash ? 'updated' : 'unchanged',
          });
        }
      }

      const mode = previousUuid && existingPrefabJson ? 'update' : 'create';
      fs.writeFileSync(prefabFsPath, encoded.prefabJson, 'utf8');
      fs.writeFileSync(prefabMetaFsPath, encoded.prefabMetaJson, 'utf8');
      await this.refreshUrl(destinationRoot);

      const newCount = Array.isArray(JSON.parse(encoded.prefabJson))
        ? JSON.parse(encoded.prefabJson).filter((o) => o && o.__type__ === 'cc.Node').length
        : 0;

      return {
        status: (encoded.warnings || []).length > 0 ? 'completed-with-warnings' : 'completed',
        mode,
        packageDir: path.resolve(String(packageInput)),
        destinationRoot,
        prefab: {
          url: prefabUrl,
          uuid: encoded.prefabUuid,
          previousUuid,
          sameUuid: previousUuid ? previousUuid === encoded.prefabUuid : true,
        },
        assetDb: { assets: assetReports },
        scene: {
          build: {
            counters: {
              nodesCreated: mode === 'create' ? newCount : 0,
              nodesUpdated: mode === 'update' ? newCount : 0,
              nodesRemoved: 0,
            },
          },
        },
        warnings: encoded.warnings || [],
        errors: [],
      };
    } finally {
      cleanup();
    }
  }

  /** 将工程目录内全部 SpriteFrame UUID 建立索引（用于换皮写回与共用资源影响排查）。 */
  _indexProjectAssets() {
    const assetsRoot = path.join(this.projectPath, 'assets');
    const frameByUuid = new Map();
    const imageByUuid = new Map();
    const framesByImageUuid = new Map();
    const prefabs = [];

    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (entry.name.endsWith('.meta')) {
          const assetFs = full.slice(0, -5);
          if (!fs.existsSync(assetFs)) continue;
          const rel = path.relative(this.projectPath, assetFs).replace(/\\/g, '/');
          const url = `db://${rel}`;
          let meta;
          try { meta = JSON.parse(fs.readFileSync(full, 'utf8')); } catch (_) { continue; }
          if (meta.importer === 'texture' && meta.uuid) {
            const ext = path.extname(assetFs).toLowerCase();
            imageByUuid.set(meta.uuid, { uuid: meta.uuid, url, fspath: assetFs, ext, width: meta.width || 100, height: meta.height || 100 });
            const sfList = [];
            for (const [subName, sub] of Object.entries(meta.subMetas || {})) {
              if (!sub || !sub.uuid) continue;
              const info = {
                frameUuid: sub.uuid,
                imageUuid: meta.uuid,
                frameName: subName,
                rect: { x: sub.trimX || 0, y: sub.trimY || 0, width: sub.width || meta.width || 100, height: sub.height || meta.height || 100 },
                rotated: Boolean(sub.rotated),
                originalSize: { width: sub.rawWidth || sub.width || meta.width || 100, height: sub.rawHeight || sub.height || meta.height || 100 },
                offset: { x: sub.offsetX || 0, y: sub.offsetY || 0 },
                insets: { top: sub.borderTop || 0, right: sub.borderRight || 0, bottom: sub.borderBottom || 0, left: sub.borderLeft || 0 },
              };
              frameByUuid.set(sub.uuid, info);
              sfList.push(sub.uuid);
            }
            framesByImageUuid.set(meta.uuid, sfList);
          }
        } else if (entry.name.endsWith('.prefab') || entry.name.endsWith('.fire')) {
          const rel = path.relative(this.projectPath, full).replace(/\\/g, '/');
          prefabs.push({ url: `db://${rel}`, fspath: full });
        }
      }
    };
    walk(assetsRoot);
    return { frameByUuid, imageByUuid, framesByImageUuid, prefabs };
  }

  async exportSkinPsd(prefabRef, parentDir) {
    const prefabUrl = await this.resolvePrefabUrl(prefabRef);
    const prefabFsPath = this.urlToFspath(prefabUrl);
    const prefabJson = JSON.parse(fs.readFileSync(prefabFsPath, 'utf8'));
    const prefabName = path.basename(prefabUrl, '.prefab');
    const prefabMetaPath = `${prefabFsPath}.meta`;
    const prefabUuid = fs.existsSync(prefabMetaPath) ? JSON.parse(fs.readFileSync(prefabMetaPath, 'utf8')).uuid : prefabName;

    const index = this._indexProjectAssets();
    const { writeSkinPsd } = getPsdCore();
    const SKIN_TEMPLATE_FORMAT = 'cocos-ui-studio/skin-template';

    const baseOut = path.resolve(parentDir || path.join(this.projectPath, 'skin'));
    let folderName = `${prefabName}_换皮`;
    let templateDir = path.join(baseOut, folderName);
    let suffix = 2;
    while (fs.existsSync(templateDir)) {
      folderName = `${prefabName}_换皮_${suffix++}`;
      templateDir = path.join(baseOut, folderName);
    }
    fs.mkdirSync(path.join(templateDir, 'images'), { recursive: true });

    const rootRef = prefabJson[0]?.data?.__id__;
    const rootNode = prefabJson[rootRef];
    const canvasW = rootNode?._contentSize?.width || 1280;
    const canvasH = rootNode?._contentSize?.height || 720;

    const nodes = [];
    const usedImages = new Map();
    const siblingSeen = new Map();

    const walkPrefab = (nodeIdx, parentAnchor, depth, pathPrefix) => {
      const n = prefabJson[nodeIdx];
      if (!n || n.__type__ !== 'cc.Node') return;
      const baseName = n._name || `node_${nodeIdx}`;
      const sibKey = pathPrefix;
      const counts = siblingSeen.get(sibKey) || new Map();
      const seq = (counts.get(baseName) || 0) + 1;
      counts.set(baseName, seq);
      siblingSeen.set(sibKey, counts);
      const uniqueName = seq > 1 ? `${baseName}#${seq}` : baseName;
      const layerPath = pathPrefix ? `${pathPrefix}/${uniqueName}` : uniqueName;

      // AUDIT-P1-17：按节点真实 _anchorPoint 累加父锚点坐标，还原非 (0.5, 0.5) 锚点偏移
      const anchorX = Number.isFinite(n._anchorPoint?.x) ? n._anchorPoint.x : 0.5;
      const anchorY = Number.isFinite(n._anchorPoint?.y) ? n._anchorPoint.y : 0.5;
      const trs = n._trs?.array || [0, 0];
      const w = n._contentSize?.width || 0;
      const h = n._contentSize?.height || 0;
      const anchorGlobal = parentAnchor
        ? { x: parentAnchor.x + (trs[0] || 0), y: parentAnchor.y + (trs[1] || 0) }
        : { x: (anchorX - 0.5) * canvasW, y: (anchorY - 0.5) * canvasH };
      const x = parentAnchor === null ? 0 : Math.round(canvasW / 2 + anchorGlobal.x - anchorX * w);
      const y = parentAnchor === null ? 0 : Math.round(canvasH / 2 - anchorGlobal.y - (1 - anchorY) * h);
      const comps = (n._components || []).map((r) => prefabJson[r.__id__]).filter(Boolean);
      const spriteComp = comps.find((c) => c.__type__ === 'cc.Sprite');
      const labelComp = comps.find((c) => c.__type__ === 'cc.Label');
      const prefabInfo = n._prefab ? prefabJson[n._prefab.__id__] : null;
      const hasChildren = Array.isArray(n._children) && n._children.length > 0;

      const entry = {
        layerPath: hasChildren ? `${layerPath}/${uniqueName}` : layerPath,
        name: baseName,
        fileId: prefabInfo?.fileId || null,
        depth,
        hasChildren,
        active: n._active !== false,
        opacity: Math.max(0, Math.min(1, (n._opacity ?? 255) / 255)),
        rect: { x, y, width: Math.round(w), height: Math.round(h) },
      };

      const sfUuid = spriteComp?._spriteFrame?.__uuid__;
      const frame = sfUuid ? index.frameByUuid.get(sfUuid) : null;
      if (frame) {
        const img = index.imageByUuid.get(frame.imageUuid);
        if (img) {
          usedImages.set(img.uuid, {
            uuid: img.uuid,
            url: img.url,
            file: `images/${img.uuid}${img.ext || '.png'}`,
            width: img.width,
            height: img.height,
            ext: img.ext || '.png',
            fspath: img.fspath,
          });
          entry.sprite = {
            frameUuid: frame.frameUuid,
            imageUuid: frame.imageUuid,
            frameName: frame.frameName,
            rect: frame.rect,
            rotated: frame.rotated,
            originalSize: frame.originalSize,
            offset: frame.offset,
            insets: frame.insets,
            type: spriteComp._type === 1 ? 'sliced' : 'simple',
            trim: true,
            color: '#ffffffff',
          };
        }
      } else if (labelComp) {
        entry.label = {
          text: labelComp._string || labelComp._N$string || '',
          fontSize: labelComp._fontSize || 24,
          color: '#ffffff',
          align: 'center',
        };
      }

      nodes.push(entry);
      for (const cref of n._children || []) {
        walkPrefab(cref.__id__, anchorGlobal, depth + 1, layerPath);
      }
    };

    if (typeof rootRef === 'number') walkPrefab(rootRef, null, 0, '');

    const imagesMeta = [];
    for (const img of usedImages.values()) {
      const dst = path.join(templateDir, ...img.file.split('/'));
      if (fs.existsSync(img.fspath)) fs.copyFileSync(img.fspath, dst);
      const { fspath: _omit, ...rest } = img;
      imagesMeta.push(rest);
    }

    const template = {
      format: SKIN_TEMPLATE_FORMAT,
      version: 1,
      prefab: { url: prefabUrl, uuid: prefabUuid, name: prefabName },
      canvas: { width: canvasW, height: canvasH },
      images: imagesMeta,
      nodes,
    };
    fs.writeFileSync(path.join(templateDir, 'template.json'), `${JSON.stringify(template, null, 2)}\n`, 'utf8');
    const written = await writeSkinPsd(templateDir);
    return {
      prefab: template.prefab,
      canvas: template.canvas,
      templateDir,
      psdPath: written.psdPath,
      spriteNodes: written.spriteNodes,
      labelNodes: written.labelNodes,
      images: written.images,
      warnings: written.warnings || [],
    };
  }

  async _prepareSkinManifest(inputPath) {
    const psdCore = getPsdCore();
    const resolved = path.resolve(String(inputPath || ''));
    if (!fs.existsSync(resolved)) throw new Error(`找不到换皮文件：${resolved}`);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-c2-skin-'));
    try {
      let result;
      if (resolved.toLowerCase().endsWith('.zip')) {
        result = await psdCore.extractSkinZip(resolved, outDir);
      } else if (fs.statSync(resolved).isDirectory() && fs.existsSync(path.join(resolved, 'skin.json'))) {
        return {
          skinDir: resolved,
          manifest: psdCore.validateSkinManifest(JSON.parse(fs.readFileSync(path.join(resolved, 'skin.json'), 'utf8')), resolved),
          cleanup: () => {},
        };
      } else {
        const templateDir = psdCore.findTemplateDir(resolved);
        result = await psdCore.packSkin(resolved, templateDir, outDir);
      }
      return { ...result, cleanup: () => fs.rmSync(outDir, { recursive: true, force: true }) };
    } catch (err) {
      fs.rmSync(outDir, { recursive: true, force: true });
      throw err;
    }
  }

  async checkSkinPsd(inputPath) {
    const prep = await this._prepareSkinManifest(inputPath);
    try {
      const index = this._indexProjectAssets();
      const images = (prep.manifest.images || []).map((img) => {
        const frameSet = new Set(img.frames || []);
        const otherUsers = [];
        for (const p of index.prefabs) {
          if (p.url === prep.manifest.prefab?.url) continue;
          try {
            const raw = fs.readFileSync(p.fspath, 'utf8');
            if ([...frameSet].some((fid) => raw.includes(fid))) otherUsers.push(p.url);
          } catch (_) {}
        }
        return { ...img, otherUsers };
      });
      return {
        source: prep.manifest.source || 'psd',
        prefab: prep.manifest.prefab,
        images,
        stats: prep.manifest.stats,
        warnings: prep.manifest.warnings || [],
      };
    } finally {
      prep.cleanup();
    }
  }

  async applySkinPsd(inputPath) {
    const prep = await this._prepareSkinManifest(inputPath);
    try {
      const index = this._indexProjectAssets();
      const imagesToWrite = prep.manifest.images || [];
      if (imagesToWrite.length === 0) {
        return {
          status: 'nothing-to-apply',
          prefab: prep.manifest.prefab,
          images: [],
          stats: prep.manifest.stats,
          warnings: prep.manifest.warnings || [],
          errors: [],
        };
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      let backupDir = null;
      const results = [];
      const errors = [];

      const assetsRoot = path.join(this.projectPath, 'assets');
      for (const entry of imagesToWrite) {
        const normRelFile = String(entry.file || '').replace(/\\/g, '/').trim();
        if (!ALLOWED_SKIN_IMAGE_RE.test(normRelFile) || normRelFile.includes('..')) {
          errors.push({ uuid: entry.uuid, message: `换皮包源文件路径不合法：${entry.file}` });
          results.push({ ...entry, status: 'error' });
          continue;
        }
        let srcFile;
        try {
          srcFile = resolveInside(prep.skinDir, normRelFile, 'skin.image');
        } catch (e) {
          errors.push({ uuid: entry.uuid, message: e.message });
          results.push({ ...entry, status: 'error' });
          continue;
        }
        const target = index.imageByUuid.get(entry.uuid);
        if (!target || !fs.existsSync(target.fspath) || !fs.existsSync(srcFile)) {
          errors.push({ uuid: entry.uuid, message: `工程里找不到目标原图：${entry.url}` });
          results.push({ ...entry, status: 'error' });
          continue;
        }
        if (path.extname(target.fspath).toLowerCase() !== '.png') {
          errors.push({ uuid: entry.uuid, message: `${entry.url} 不是 PNG 图片，拒绝覆盖` });
          results.push({ ...entry, status: 'error' });
          continue;
        }
        try {
          resolveInside(assetsRoot, path.relative(assetsRoot, target.fspath), 'target.fspath');
        } catch (e) {
          errors.push({ uuid: entry.uuid, message: `目标贴图不在工程 assets/ 目录内：${entry.url}` });
          results.push({ ...entry, status: 'error' });
          continue;
        }
        const currentHash = sha256File(target.fspath);
        const nextHash = sha256File(srcFile);
        if (currentHash === nextHash) {
          results.push({ ...entry, status: 'unchanged' });
          continue;
        }
        if (entry.sourceHash && currentHash !== entry.sourceHash) {
          errors.push({ uuid: entry.uuid, message: `${entry.url} 在导出换皮模板后已被修改，已跳过覆盖` });
          results.push({ ...entry, status: 'error' });
          continue;
        }
        if (!backupDir) {
          backupDir = path.join(this.projectPath, 'temp', 'cocos2x-ui-studio', 'skin-backup', stamp);
          fs.mkdirSync(backupDir, { recursive: true });
        }
        fs.copyFileSync(target.fspath, path.join(backupDir, `${safeSegment(entry.uuid)}.png`));
        fs.copyFileSync(srcFile, target.fspath);
        results.push({ ...entry, status: 'updated' });
      }

      if (results.some((r) => r.status === 'updated')) {
        await this.refreshUrl('db://assets');
      }

      const updatedCount = results.filter((r) => r.status === 'updated').length;
      return {
        status: errors.length > 0 && updatedCount === 0 ? 'failed' : errors.length > 0 ? 'partial' : 'completed',
        prefab: prep.manifest.prefab,
        backupDir,
        images: results,
        warnings: prep.manifest.warnings || [],
        errors,
      };
    } finally {
      prep.cleanup();
    }
  }
}

module.exports = { Cocos24EditorAdapter, safeSegment };
