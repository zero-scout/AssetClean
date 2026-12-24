'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { mapUiirProject } = require('./mapping');
const { readProjectPackage, resolveInside, validateAssetRelativePath } = require('./uiir-reader');

class CocosApiSpikeRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CocosApiSpikeRequiredError';
  }
}

/** 目录/文件名：保留中文等文字，去掉其他符号。不同中文项目名不会撞到同一个目录。 */
function safeSegment(value) {
  return String(value || 'untitled-ui')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'untitled-ui';
}

const LOGGER_SCRIPT_URL = 'db://assets/cocos-ui-studio/CocosUiActionLogger.ts';
const AUTO_ATLAS_CONTENT = '{\n    "__type__": "cc.SpriteAtlas"\n}\n';

function buildImportPlan(packageDir) {
  const projectPackage = readProjectPackage(packageDir);
  const mapped = mapUiirProject(projectPackage.uiir);
  const projectName = safeSegment(mapped.projectName);
  const destinationRoot = `db://assets/cocos-ui-studio/${projectName}`;
  const assets = (projectPackage.uiir.assets || []).map((asset) => {
    const kind = asset.kind || 'image';
    const entry = {
      id: asset.id,
      kind,
      sourcePath: resolveInside(projectPackage.packageDir, asset.relativePath, `asset(${asset.id}).relativePath`),
      destinationUrl: `${destinationRoot}/assets/${normalizeAssetRelativePath(asset.relativePath, kind, 'relativePath')}`,
      relativePath: asset.relativePath,
      slice: asset.slice || null,
    };
    if (entry.kind === 'bitmap-font') {
      entry.textureRelativePath = asset.texturePath;
      entry.textureSourcePath = resolveInside(projectPackage.packageDir, asset.texturePath, `asset(${asset.id}).texturePath`);
      entry.textureDestinationUrl = `${destinationRoot}/assets/${normalizeAssetRelativePath(asset.texturePath, 'bitmap-font', 'texturePath')}`;
    }
    return entry;
  });

  return {
    format: 'cocos-ui-studio/cocos-import-plan',
    version: 2,
    packageDir: projectPackage.packageDir,
    projectName,
    destinationRoot,
    prefabUrl: `${destinationRoot}/${projectName}.prefab`,
    loggerScriptUrl: LOGGER_SCRIPT_URL,
    assets,
    mapped,
  };
}

/**
 * 此类是唯一允许触及 Editor API 的位置。
 * 普通 UIIR 导入仍保持阻断；只有显式调用 runSpike 才会执行 Cocos API。
 */
class Cocos38EditorAdapter {
  constructor(editor = globalThis.Editor) {
    this.editor = editor;
  }

  getStatus() {
    return {
      editorDetected: Boolean(this.editor),
      messageApiDetected: Boolean(this.editor?.Message?.request),
      sceneScriptRegistered: true,
      actualImportImplemented: true,
      actualImportVerifiedOnCocos388: true,
      verificationReference: 'E:/work/cocos-ui-spike (Cocos Creator 3.8.8)',
      explicitSpikeImplemented: true,
    };
  }

  /**
   * 在 Cocos Creator 3.8.8 编辑器进程内执行可审计 Spike。
   * mode=probe 只读；mode=safe-import 才会把指定 PNG 导入到唯一的
   * cocos-ui-studio-spike-* URL，并尝试创建/保存 Prefab。
   */
  async runSpike(options = {}) {
    const mode = options.mode === 'safe-import' ? 'safe-import' : 'probe';
    const runId = makeRunId();
    const sourcePath = String(options.sourcePath || defaultFixturePath(this.editor) || '').trim();
    const report = {
      format: 'cocos-ui-studio/cocos-3.8.8-spike-report',
      version: 1,
      runId,
      mode,
      startedAt: new Date().toISOString(),
      safety: {
        readOnly: mode === 'probe',
        overwrite: false,
        automaticUserAssetOverwrite: false,
      },
      source: {
        path: sourcePath || null,
        exists: Boolean(sourcePath && fs.existsSync(sourcePath)),
      },
      assetDb: {
        queryReady: null,
        sourceQuery: null,
        import: { status: mode === 'probe' ? 'not-invoked' : 'pending' },
        copy: { status: mode === 'probe' ? 'not-invoked' : 'pending' },
        importedQuery: null,
        copiedQuery: null,
      },
      scene: {
        queryReady: null,
        runtimeProbe: null,
        createPrefab: null,
      },
      prefab: {
        url: null,
        query: null,
      },
      errors: [],
      warnings: [],
      events: [],
    };

    this.logSpike(report, 'start', { mode, sourcePath: sourcePath || null });
    if (!this.editor?.Message?.request) {
      const error = new CocosApiSpikeRequiredError('未检测到 Cocos Editor.Message.request；请在 Cocos Creator 3.8.8 编辑器进程内触发 Spike。');
      report.errors.push(errorInfo(error));
      this.logSpike(report, 'fatal-error', errorInfo(error));
      return report;
    }

    const ready = await this.waitForReady('asset-db', 'query-ready');
    report.assetDb.queryReady = ready.ok ? jsonSafe(ready.value) : null;
    if (!ready.ok) report.errors.push(ready.error);
    this.logSpike(report, 'asset-db/query-ready', ready);

    if (sourcePath) {
      const sourceQuery = await this.request(report, 'asset-db', 'query-asset-info', sourcePath);
      report.assetDb.sourceQuery = sourceQuery.ok ? compactAssetInfo(sourceQuery.value) : null;
      if (!sourceQuery.ok) report.errors.push(sourceQuery.error);
      this.logSpike(report, 'asset-db/query-asset-info(source)', sourceQuery);
    } else {
      report.events.push({ step: 'source', status: 'skipped', reason: '未提供 sourcePath；只执行 API 可用性探测。' });
    }

    if (mode === 'safe-import') {
      await this.runSafeAssetAndPrefabSpike(report, sourcePath);
    } else {
      report.events.push({
        step: 'asset-db/import-asset',
        status: 'not-invoked',
        reason: '只读 probe 不改变项目资产；使用 mode=safe-import 才会显式导入唯一 PNG。',
      });
      report.events.push({
        step: 'asset-db/copy-asset',
        status: 'not-invoked',
        reason: '只读 probe 不改变项目资产；使用 mode=safe-import 才会显式复制唯一 PNG。',
      });
      const sceneReady = await this.waitForReady('scene', 'query-is-ready', 3, 200);
      report.scene.queryReady = sceneReady.ok ? jsonSafe(sceneReady.value) : null;
      if (!sceneReady.ok) report.events.push({ step: 'scene/query-is-ready', status: 'warning', detail: sceneReady.error });
      this.logSpike(report, 'scene/query-is-ready', sceneReady);
    }

    const runtimeProbe = await this.request(
      report,
      'scene',
      'execute-scene-script',
      { name: 'cocos-ui-importer', method: 'probeRuntime', args: [] },
    );
    report.scene.runtimeProbe = runtimeProbe.ok ? jsonSafe(runtimeProbe.value) : null;
    if (!runtimeProbe.ok) report.errors.push(runtimeProbe.error);
    this.logSpike(report, 'scene/execute-scene-script(probeRuntime)', runtimeProbe);

    report.finishedAt = new Date().toISOString();
    report.status = report.errors.length
      ? 'completed-with-errors'
      : (report.warnings.length ? 'completed-with-warnings' : 'completed');
    this.logSpike(report, 'finish', {
      status: report.status,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
    });
    return report;
  }

  async runSafeAssetAndPrefabSpike(report, sourcePath) {
    if (report.assetDb.queryReady !== true) {
      const error = errorInfo(new Error('asset-db/query-ready 未返回 true；未执行 import/copy，避免在资源库未就绪时写入。'));
      report.errors.push(error);
      report.assetDb.import = { status: 'blocked', error };
      report.assetDb.copy = { status: 'blocked', error };
      this.logSpike(report, 'safe-import/blocked-not-ready', error);
      return;
    }
    if (!sourcePath || !report.source.exists) {
      const error = errorInfo(new Error('safe-import 要求存在可读的 PNG sourcePath；未执行 import/copy，避免猜测路径。'));
      report.errors.push(error);
      report.assetDb.import = { status: 'blocked', error };
      report.assetDb.copy = { status: 'blocked', error };
      this.logSpike(report, 'safe-import/blocked', error);
      return;
    }
    if (path.extname(sourcePath).toLowerCase() !== '.png') {
      const error = errorInfo(new Error('safe-import Spike 当前只接受 .png，未执行资产写入。'));
      report.errors.push(error);
      report.assetDb.import = { status: 'blocked', error };
      report.assetDb.copy = { status: 'blocked', error };
      this.logSpike(report, 'safe-import/blocked', error);
      return;
    }

    const baseUrl = `db://assets/cocos-ui-studio-spike-${report.runId}`;
    const fileName = safeSegment(path.basename(sourcePath, path.extname(sourcePath))) || 'fixture';
    const importUrl = `${baseUrl}-${fileName}.png`;
    const copyUrl = `${baseUrl}-${fileName}-copy.png`;
    const prefabUrl = `${baseUrl}.prefab`;
    report.prefab.url = prefabUrl;

    const imported = await this.request(
      report,
      'asset-db',
      'import-asset',
      sourcePath,
      importUrl,
      { overwrite: false, rename: false },
    );
    report.assetDb.import = imported.ok
      ? { status: 'called', targetUrl: importUrl, result: compactAssetInfo(imported.value) }
      : { status: 'error', targetUrl: importUrl, error: imported.error };
    if (!imported.ok) {
      report.errors.push(imported.error);
      this.logSpike(report, 'asset-db/import-asset', imported);
    } else {
      this.logSpike(report, 'asset-db/import-asset', imported);
      const importedUrl = imported.value?.url || imported.value?.source || importUrl;
      const importedQuery = await this.waitForAssetInfo(importedUrl);
      report.assetDb.importedQuery = importedQuery.ok ? compactAssetInfo(importedQuery.value) : null;
      if (!importedQuery.ok) report.errors.push(importedQuery.error);
      this.logSpike(report, 'asset-db/query-asset-info(imported)', importedQuery);

      const spriteFrameUuid = findSpriteFrameUuid(importedQuery.value);
      const textureUuid = findTextureUuid(importedQuery.value);
      report.assetDb.importedSpriteFrameUuid = spriteFrameUuid || null;
      report.assetDb.importedTextureUuid = textureUuid || null;
      if (!spriteFrameUuid) {
        const warning = textureUuid
          ? 'PNG 导入结果未提供 cc.SpriteFrame 子资源（3.8.8 常见结果是 cc.Texture2D）；将仅尝试从 Texture2D 创建临时 SpriteFrame。'
          : 'PNG 导入结果未提供 cc.SpriteFrame 子资源；未把其他类型 UUID 冒充 SpriteFrame。';
        report.warnings.push(warning);
        report.events.push({ step: 'sprite-frame-resolution', status: 'warning', reason: warning });
      }

      const copied = await this.request(
        report,
        'asset-db',
        'copy-asset',
        importedUrl,
        copyUrl,
        { overwrite: false, rename: false },
      );
      report.assetDb.copy = copied.ok
        ? { status: 'called', sourceUrl: importedUrl, targetUrl: copyUrl, result: compactAssetInfo(copied.value) }
        : { status: 'error', sourceUrl: importedUrl, targetUrl: copyUrl, error: copied.error };
      if (!copied.ok) report.errors.push(copied.error);
      this.logSpike(report, 'asset-db/copy-asset', copied);

      const copiedQuery = await this.waitForAssetInfo(copied.value?.url || copyUrl);
      report.assetDb.copiedQuery = copiedQuery.ok ? compactAssetInfo(copiedQuery.value) : null;
      if (!copiedQuery.ok) report.errors.push(copiedQuery.error);
      this.logSpike(report, 'asset-db/query-asset-info(copied)', copiedQuery);
    }

    const sceneReady = await this.waitForReady('scene', 'query-is-ready', 30, 500);
    report.scene.queryReady = sceneReady.ok ? jsonSafe(sceneReady.value) : null;
    this.logSpike(report, 'scene/query-is-ready', sceneReady);
    if (!sceneReady.ok || sceneReady.value !== true) {
      const error = sceneReady.error || errorInfo(new Error('scene/query-is-ready 未返回 true；请在专用 Cocos 工程打开有效场景后重试。'));
      report.errors.push(error);
      report.scene.createPrefab = { status: 'blocked', reason: 'scene-not-ready', error };
      this.logSpike(report, 'scene/createMinimalPrefab/blocked', error);
      return;
    }

    const createPrefab = await this.request(
      report,
      'scene',
      'execute-scene-script',
      {
        name: 'cocos-ui-importer',
        method: 'createMinimalPrefab',
        args: [{
          prefabUrl,
          nodeName: `CocosUiStudioSpike-${report.runId}`,
          spriteFrameUuid: report.assetDb.importedSpriteFrameUuid || undefined,
          textureUuid: report.assetDb.importedTextureUuid || undefined,
        }],
      },
    );
    report.scene.createPrefab = createPrefab.ok ? jsonSafe(createPrefab.value) : null;
    if (!createPrefab.ok) report.errors.push(createPrefab.error);
    this.logSpike(report, 'scene/execute-scene-script(createMinimalPrefab)', createPrefab);

    const prefabQuery = await this.waitForAssetInfo(prefabUrl);
    report.prefab.query = prefabQuery.ok ? compactAssetInfo(prefabQuery.value) : null;
    if (!prefabQuery.ok) report.errors.push(prefabQuery.error);
    this.logSpike(report, 'asset-db/query-asset-info(prefab)', prefabQuery);
  }

  async waitForAssetInfo(urlOrPath, attempts = 20) {
    let last = null;
    for (let index = 0; index < attempts; index += 1) {
      last = await this.request(null, 'asset-db', 'query-asset-info', urlOrPath);
      if (last.ok && last.value && last.value.imported !== false) return last;
      await delay(100);
    }
    if (last?.ok && !last.value) {
      return { ok: false, error: errorInfo(new Error(`query-asset-info 返回空值：${urlOrPath}`)) };
    }
    return last || { ok: false, error: errorInfo(new Error(`未能查询资源：${urlOrPath}`)) };
  }

  async waitForReady(domain, message, attempts = 120, interval = 500) {
    let last = null;
    for (let index = 1; index <= attempts; index += 1) {
      last = await this.request(null, domain, message);
      if (last.ok && last.value === true) {
        return { ok: true, value: true, attempts: index };
      }
      if (index < attempts) await delay(interval);
    }
    if (last?.ok) {
      return {
        ok: false,
        error: errorInfo(new Error(`${domain}/${message} 在 ${attempts} 次探测后仍未返回 true`)),
        lastValue: last.value,
      };
    }
    return last || { ok: false, error: errorInfo(new Error(`${domain}/${message} 未知错误`)) };
  }

  async request(report, domain, message, ...args) {
    try {
      const value = await this.editor.Message.request(domain, message, ...args);
      return { ok: true, value: jsonSafe(value) };
    } catch (error) {
      return { ok: false, error: errorInfo(error), domain, message };
    }
  }

  logSpike(report, step, detail) {
    const event = { at: new Date().toISOString(), step, detail: jsonSafe(detail) };
    if (report?.events) report.events.push(event);
    // Cocos Creator 的主进程日志是本 Spike 的实机证据；内容保持 JSON 可复制。
    console.info(`[cocos-ui-importer][spike] ${JSON.stringify({ runId: report?.runId, ...event })}`);
  }

  /**
   * 正式导入。同一个项目名再次导入时更新同一个 Prefab（资源 UUID、节点 fileId 不变），
   * 图片原地覆盖（UUID 不变），用户在 Cocos 里对 Prefab 的追加内容保留。
   */
  async importPlan(plan) {
    if (!this.editor?.Message?.request) {
      throw new CocosApiSpikeRequiredError('未检测到 Cocos Editor.Message；请在 Cocos Creator 3.8.x 内运行扩展。');
    }
    validateImportPlan(plan);

    const runId = makeRunId();
    const projectName = safeSegment(plan.projectName || plan.mapped.projectName || 'untitled-ui');
    const plannedRoot = plan.destinationRoot || `db://assets/cocos-ui-studio/${projectName}`;
    let destinationRoot = plannedRoot;
    let prefabUrl = `${destinationRoot}/${projectName}.prefab`;
    const report = {
      format: 'cocos-ui-studio/cocos-import-report',
      version: 2,
      runId,
      startedAt: new Date().toISOString(),
      mode: null,
      projectName,
      destinationRoot,
      prefab: { url: prefabUrl, uuid: null, previousUuid: null, sameUuid: null, query: null },
      assetDb: { queryReady: null, assets: [], logger: null },
      scene: { queryReady: null, build: null },
      unusedFiles: [],
      errors: [],
      warnings: Array.isArray(plan.mapped.warnings)
        ? plan.mapped.warnings.map((warning) => warning.message || JSON.stringify(warning))
        : [],
      events: [],
    };
    this.logSpike(report, 'import/start', { runId, prefabUrl });

    const ready = await this.waitForReady('asset-db', 'query-ready');
    report.assetDb.queryReady = ready.ok ? jsonSafe(ready.value) : null;
    if (!ready.ok) {
      report.errors.push(ready.error);
      return finishReport(this, report);
    }
    const sceneReady = await this.waitForReady('scene', 'query-is-ready', 60, 500);
    report.scene.queryReady = sceneReady.ok ? jsonSafe(sceneReady.value) : null;
    if (!sceneReady.ok || sceneReady.value !== true) {
      report.errors.push(sceneReady.error || errorInfo(new Error('scene/query-is-ready 未返回 true；请先打开一个场景再导入。')));
      return finishReport(this, report);
    }

    // 1. 决定是新建还是更新
    let existingPrefabUuid = null;
    const existing = await this.request(null, 'asset-db', 'query-asset-info', prefabUrl);
    if (existing.ok && existing.value) {
      const inspected = await this.request(report, 'scene', 'execute-scene-script', {
        name: 'cocos-ui-importer', method: 'inspectPrefab', args: [{ uuid: existing.value.uuid }],
      });
      this.logSpike(report, 'import/inspect-existing-prefab', inspected);
      if (inspected.ok && inspected.value?.ours) {
        report.mode = 'update';
        existingPrefabUuid = existing.value.uuid;
        report.prefab.previousUuid = existing.value.uuid;
      } else {
        report.mode = 'new-namespace';
        destinationRoot = `${plannedRoot}-${runId}`;
        prefabUrl = `${destinationRoot}/${projectName}.prefab`;
        report.destinationRoot = destinationRoot;
        report.prefab.url = prefabUrl;
        report.warnings.push(`已存在同名 Prefab 但不是本工具生成的（或无法识别），为避免覆盖，本次导入到新目录 ${destinationRoot}。`);
      }
    } else {
      report.mode = 'create';
    }
    const rebase = (url) => (destinationRoot === plannedRoot ? url : `${destinationRoot}${url.slice(plannedRoot.length)}`);

    // 2. 图片与位图字体
    const assetBindings = {};
    const fontBindings = {};
    const plannedFiles = new Set();
    for (const asset of plan.assets) {
      const entry = { id: asset.id, kind: asset.kind || 'image', url: rebase(asset.destinationUrl), status: 'pending' };
      report.assetDb.assets.push(entry);
      try {
        if (entry.kind === 'bitmap-font') {
          const textureUrl = rebase(asset.textureDestinationUrl);
          const texture = await this.syncAssetFile(asset.textureSourcePath, textureUrl);
          const font = await this.syncAssetFile(asset.sourcePath, entry.url);
          plannedFiles.add(textureUrl);
          plannedFiles.add(entry.url);
          const fontInfo = await this.waitForTypedAsset(entry.url, 'cc.BitmapFont', 80);
          const fontUuid = findTypedUuid(fontInfo.value, 'cc.BitmapFont');
          entry.status = font.status === 'unchanged' && texture.status === 'unchanged' ? 'unchanged' : (font.status === 'created' ? 'created' : 'updated');
          entry.textureStatus = texture.status;
          entry.uuid = fontUuid;
          if (!fontUuid) throw new Error(`.fnt 导入后没有得到 cc.BitmapFont：${entry.url}`);
          fontBindings[asset.id] = { uuid: fontUuid };
        } else {
          const synced = await this.syncAssetFile(asset.sourcePath, entry.url);
          plannedFiles.add(entry.url);
          entry.status = synced.status;
          const meta = await this.ensureSpriteFrameMeta(entry.url, asset.slice || null);
          if (meta.warning) {
            entry.warning = meta.warning;
            report.warnings.push(meta.warning);
          }
          entry.sliced = Boolean(asset.slice);
          entry.metaChanged = meta.changed;
          const binding = makeAssetBinding(meta.info || synced.info);
          entry.uuid = binding.uuid;
          entry.spriteFrameUuid = binding.spriteFrameUuid;
          assetBindings[asset.id] = binding;
          if (!binding.spriteFrameUuid) report.warnings.push(`资源 ${asset.id} 没有 SpriteFrame 子资源，节点会显示为空。`);
        }
      } catch (error) {
        entry.status = 'error';
        entry.error = errorInfo(error);
        report.errors.push(entry.error);
      }
      this.logSpike(report, `import/asset/${asset.id}`, entry);
    }

    // 2.5 贴图目录自动图集：构建时把这些小图打成大图，减少 Draw Call
    if (plan.autoAtlas !== false && plan.assets.some((asset) => (asset.kind || 'image') === 'image')) {
      const atlasUrl = `${destinationRoot}/assets/auto-atlas.pac`;
      report.autoAtlas = await this.ensureAutoAtlas(atlasUrl);
      plannedFiles.add(atlasUrl);
      if (report.autoAtlas.status === 'error') report.warnings.push(`自动图集创建失败：${report.autoAtlas.error?.message || '未知错误'}`);
      this.logSpike(report, 'import/auto-atlas', report.autoAtlas);
    }

    // 3. 固定示例回调脚本
    const loggerSourcePath = path.join(__dirname, 'templates', 'CocosUiActionLogger.ts');
    const loggerResult = await this.importLoggerScript(loggerSourcePath, plan.loggerScriptUrl || LOGGER_SCRIPT_URL);
    report.assetDb.logger = loggerResult.report;
    if (loggerResult.warning) report.warnings.push(loggerResult.warning);
    const loggerReady = await this.waitForSceneComponent('CocosUiActionLogger', loggerResult.report.uuid, 60, 250);
    report.assetDb.logger.classReady = loggerReady.ok;
    if (!loggerReady.ok) report.warnings.push(`CocosUiActionLogger 脚本尚未就绪：${loggerReady.error.message}`);

    if (report.errors.length > 0) {
      report.warnings.push('资源同步有错误，未生成 Prefab。');
      return finishReport(this, report);
    }

    // 4. 生成 / 合并 Prefab 数据
    const build = await this.runBuildJob(report, {
      mappedRoot: { ...plan.mapped.root, name: projectName },
      assetBindings,
      fontBindings,
      existingPrefabUuid,
      loggerClassName: 'CocosUiActionLogger',
      smokeTestButtonEvent: true,
    });
    if (!build.ok) {
      report.errors.push(build.error);
      return finishReport(this, report);
    }
    const { prefabData, ...buildSummary } = build.value || {};
    report.scene.build = buildSummary;
    if (Array.isArray(buildSummary.warnings)) report.warnings.push(...buildSummary.warnings);
    const smoke = buildSummary.buttonEventSmokeTest;
    if (smoke?.status === 'error') report.errors.push(errorInfo(new Error(`按钮回调 smoke test 失败：${smoke.message || '未知错误'}`)));
    this.logSpike(report, 'import/scene/buildUiirPrefab', buildSummary);
    if (typeof prefabData !== 'string' || prefabData.length === 0) {
      report.errors.push(errorInfo(new Error('场景脚本没有返回 Prefab 数据。')));
      return finishReport(this, report);
    }

    // 5. 写入同一个 .prefab（更新时资源 UUID 不变）
    const written = report.mode === 'update'
      ? await this.request(report, 'asset-db', 'save-asset', prefabUrl, prefabData)
      : await this.request(report, 'asset-db', 'create-asset', prefabUrl, prefabData, { overwrite: false });
    this.logSpike(report, `import/asset-db/${report.mode === 'update' ? 'save-asset' : 'create-asset'}(prefab)`, written);
    if (!written.ok) {
      report.errors.push(written.error);
      return finishReport(this, report);
    }
    const prefabInfo = await this.waitForAssetInfo(prefabUrl, 80);
    report.prefab.query = prefabInfo.ok ? compactAssetInfo(prefabInfo.value) : null;
    if (!prefabInfo.ok) report.errors.push(prefabInfo.error);
    report.prefab.uuid = prefabInfo.value?.uuid || null;
    if (report.prefab.previousUuid) report.prefab.sameUuid = report.prefab.uuid === report.prefab.previousUuid;
    if (prefabInfo.value?.invalid) report.errors.push(errorInfo(new Error(`生成的 Prefab 无效：${prefabUrl}`)));

    // 6. 设计稿里不再用到的旧资源：不删除，只列出
    report.unusedFiles = await this.listUnusedFiles(destinationRoot, plannedFiles);
    if (report.unusedFiles.length > 0) {
      report.warnings.push(`有 ${report.unusedFiles.length} 个旧资源设计稿已不再使用（未删除，可在资源面板手动清理）：${report.unusedFiles.join('、')}`);
    }
    return finishReport(this, report);
  }

  /**
   * 设计稿预览：读 PSD，算出会生成哪些节点和图片、导到哪个 Prefab、有什么提示，
   * 并列出 PSD 的图层路径（写导入规则用）。只读 PSD，不改工程。
   */
  async previewPsd(psdFile, options = {}) {
    const core = loadPsdCore();
    const converted = await core.convertPsdFile(psdFile, { ...convertOptions(options), outline: options.layerLimit || 300 });
    const { result } = converted;
    const mapped = mapUiirProject(JSON.parse(JSON.stringify(result.project)));
    const projectName = safeSegment(mapped.projectName);
    const prefabUrl = `db://assets/cocos-ui-studio/${projectName}/${projectName}.prefab`;
    let prefabExists = null;
    if (this.editor?.Message?.request) {
      const existing = await this.request(null, 'asset-db', 'query-asset-info', prefabUrl);
      prefabExists = existing.ok ? Boolean(existing.value) : null;
    }
    const nodes = outlineNodes(result.project.root, options.nodeLimit || 300);
    const warnings = [...result.warnings, ...(mapped.warnings || []).map((warning) => warning.message || JSON.stringify(warning))];
    return {
      format: 'cocos-ui-studio/psd-preview-report',
      version: 1,
      psdPath: converted.psdPath,
      projectName,
      rulesFile: converted.rulesFile,
      ruleCount: converted.ruleCount,
      canvas: { width: result.project.canvas.width, height: result.project.canvas.height },
      prefabUrl,
      prefabExists,
      stats: result.stats,
      nodes: nodes.items,
      nodeCount: nodes.total,
      layers: converted.layers.items,
      layerCount: converted.layers.total,
      warnings,
      status: warnings.length ? 'completed-with-warnings' : 'completed',
    };
  }

  /**
   * 直接从 PSD 导入：先转成项目包（放在 <工程>/temp/cocos-ui-studio/psd-package/<项目名>/），再按项目包导入。
   * 同一个项目名再次导入会更新同一个 Prefab。
   */
  async importPsd(psdFile, options = {}) {
    const core = loadPsdCore();
    const converted = await core.convertPsdFile(psdFile, convertOptions(options));
    const { result } = converted;
    const projectPath = this.editor?.Project?.path || process.cwd();
    const packageDir = path.join(projectPath, 'temp', 'cocos-ui-studio', 'psd-package', safeSegment(result.project.name));
    core.writePackage(result, packageDir);
    const report = await this.importPlan(buildImportPlan(packageDir));
    report.psdPath = converted.psdPath;
    report.packageDir = packageDir;
    report.rulesFile = converted.rulesFile;
    report.convert = { stats: result.stats, warnings: result.warnings };
    if (result.warnings.length > 0) {
      report.warnings.unshift(...result.warnings);
      if (report.status === 'completed') report.status = 'completed-with-warnings';
    }
    return report;
  }

  /**
   * 场景脚本单次调用有超时，大设计稿生成 Prefab 会超过它：后台启动，再轮询结果。
   * 返回值形状与 this.request 相同：{ ok, value } 或 { ok:false, error }。
   */
  async runBuildJob(report, options, { interval = 300, timeoutMs = 10 * 60 * 1000 } = {}) {
    const started = await this.request(report, 'scene', 'execute-scene-script', {
      name: 'cocos-ui-importer', method: 'startBuildUiirPrefab', args: [options],
    });
    if (!started.ok) return started;
    const jobId = started.value?.jobId;
    if (!jobId) return { ok: false, error: errorInfo(new Error('场景脚本没有返回生成任务 id。')) };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await delay(interval);
      const polled = await this.request(null, 'scene', 'execute-scene-script', {
        name: 'cocos-ui-importer', method: 'pollBuildUiirPrefab', args: [jobId],
      });
      if (!polled.ok) return polled;
      if (!polled.value?.done) continue;
      if (polled.value.error) return { ok: false, error: polled.value.error };
      return { ok: true, value: polled.value.result };
    }
    return { ok: false, error: errorInfo(new Error(`生成 Prefab 超过 ${Math.round(timeoutMs / 1000)} 秒仍未完成。`)) };
  }

  /** 在场景进程后台跑一个方法并轮询结果（避开单次调用超时）。 */
  async runSceneJob(report, method, args, { interval = 300, timeoutMs = 10 * 60 * 1000 } = {}) {
    const started = await this.request(report, 'scene', 'execute-scene-script', {
      name: 'cocos-ui-importer', method: 'startJob', args: [{ method, args }],
    });
    if (!started.ok) return started;
    const jobId = started.value?.jobId;
    if (!jobId) return { ok: false, error: errorInfo(new Error('场景脚本没有返回任务 id。')) };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await delay(interval);
      const polled = await this.request(null, 'scene', 'execute-scene-script', {
        name: 'cocos-ui-importer', method: 'pollJob', args: [jobId],
      });
      if (!polled.ok) return polled;
      if (!polled.value?.done) continue;
      if (polled.value.error) return { ok: false, error: polled.value.error };
      return { ok: true, value: polled.value.result };
    }
    return { ok: false, error: errorInfo(new Error(`${method} 超过 ${Math.round(timeoutMs / 1000)} 秒仍未完成。`)) };
  }

  /**
   * 换皮第 1 步：把一个已有 Prefab（任何 Prefab）导出成换皮模板目录：
   * template.json（节点位置、每个 Sprite 用的图和区域）+ images/（原图副本）。
   * 之后用命令行 `skin psd` 生成给美术的分层 PSD。
   */
  async exportSkinTemplate(prefabRef, outDir) {
    if (!this.editor?.Message?.request) throw new CocosApiSpikeRequiredError('未检测到 Cocos Editor.Message；请在 Cocos Creator 3.8.x 内运行扩展。');
    const report = { format: 'cocos-ui-studio/skin-template-report', version: 1, startedAt: new Date().toISOString(), templateDir: outDir ? path.resolve(outDir) : null, errors: [], warnings: [], events: [] };
    if (!outDir || !path.isAbsolute(outDir)) throw new TypeError('模板输出目录必须是绝对路径');
    const ref = String(prefabRef || '').trim();
    const info = await this.request(null, 'asset-db', 'query-asset-info', ref);
    if (!info.ok || !info.value || info.value.type !== 'cc.Prefab') throw new Error(`找不到 Prefab：${ref}`);
    // 只需要场景进程就绪：Prefab 在内存里实例化，不放进场景，没打开场景（默认空白场景）也能导出
    const sceneReady = await this.waitForReady('scene', 'query-is-ready', 60, 500);
    if (!sceneReady.ok) throw new Error('场景编辑器还没加载好，请等编辑器启动完成后再试。');

    const described = await this.runSceneJob(report, 'describePrefabForSkin', [{ uuid: info.value.uuid }]);
    if (!described.ok) throw new Error(`读取 Prefab 失败：${described.error?.message || '未知错误'}`);
    const { canvas, nodes, images, warnings = [], prefabName } = described.value;
    report.warnings.push(...warnings);

    fs.rmSync(path.join(outDir, 'images'), { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, 'images'), { recursive: true });
    const templateImages = [];
    const nodesUsing = (uuid) => nodes.filter((node) => node.sprite?.imageUuid === uuid).map((node) => `“${node.layerPath}”`).join('、');
    for (const image of images) {
      const asset = await this.request(null, 'asset-db', 'query-asset-info', image.uuid);
      if (!asset.ok || !asset.value?.file || !fs.existsSync(asset.value.file)) {
        report.warnings.push(`找不到图片文件（UUID ${image.uuid}）：节点${nodesUsing(image.uuid)} 不会出现在 PSD 里。`);
        continue;
      }
      const ext = path.extname(asset.value.file).toLowerCase() || '.png';
      if (ext !== '.png') {
        // 不进模板：PSD 里没有这些节点，也不计入“可换”的数量
        report.warnings.push(`${asset.value.url} 是 ${ext.slice(1).toUpperCase()} 图片，暂时只能换 PNG：节点${nodesUsing(image.uuid)} 不会出现在 PSD 里。`);
        continue;
      }
      const file = `images/${image.uuid}${ext}`;
      fs.copyFileSync(asset.value.file, path.join(outDir, ...file.split('/')));
      templateImages.push({ uuid: image.uuid, url: asset.value.url, file, width: image.width, height: image.height, ext });
    }
    const known = new Set(templateImages.map((image) => image.uuid));
    const template = {
      format: 'cocos-ui-studio/skin-template',
      version: 1,
      prefab: { url: info.value.url, uuid: info.value.uuid, name: prefabName || path.basename(info.value.url, '.prefab') },
      canvas,
      images: templateImages,
      nodes: nodes.map((node) => (node.sprite && !known.has(node.sprite.imageUuid) ? (({ sprite, ...rest }) => rest)(node) : node)),
    };
    fs.writeFileSync(path.join(outDir, 'template.json'), `${JSON.stringify(template, null, 2)}\n`);
    report.prefab = template.prefab;
    report.canvas = canvas;
    report.spriteNodes = template.nodes.filter((node) => node.sprite).length;
    report.skippedSpriteNodes = nodes.filter((node) => node.sprite).length - report.spriteNodes;
    report.labelNodes = template.nodes.filter((node) => node.label).length;
    report.images = templateImages.length;
    report.finishedAt = new Date().toISOString();
    report.status = report.warnings.length ? 'completed-with-warnings' : 'completed';
    return report;
  }

  /**
   * 换皮第 3 步：把换皮包里的图片写回原图（同一个 URL，UUID 和 meta 不变）。
   * 覆盖前把原图备份到 <工程>/temp/cocos-ui-studio/skin-backup/<时间>/，可随时拷回去还原。
   */
  async applySkinPackage(skinDir) {
    if (!this.editor?.Message?.request) throw new CocosApiSpikeRequiredError('未检测到 Cocos Editor.Message；请在 Cocos Creator 3.8.x 内运行扩展。');
    const dir = path.resolve(String(skinDir || ''));
    const manifestPath = path.join(dir, 'skin.json');
    if (!fs.existsSync(manifestPath)) throw new Error(`换皮包里没有 skin.json：${dir}`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.format !== 'cocos-ui-studio/skin-package' || manifest.version !== 1) throw new Error('不是受支持的换皮包');
    const runId = makeRunId();
    const projectPath = this.editor.Project?.path || process.cwd();
    const backupDir = path.join(projectPath, 'temp', 'cocos-ui-studio', 'skin-backup', runId);
    const report = { format: 'cocos-ui-studio/skin-apply-report', version: 1, runId, startedAt: new Date().toISOString(), prefab: manifest.prefab, backupDir, images: [], errors: [], warnings: [...(manifest.warnings || [])] };
    const ready = await this.waitForReady('asset-db', 'query-ready');
    if (!ready.ok) throw new Error('资源库没有就绪');

    for (const image of manifest.images || []) {
      const entry = { uuid: image.uuid, url: image.url, status: 'pending', nodes: image.nodes, changedNodes: image.changedNodes || image.nodes };
      report.images.push(entry);
      try {
        const asset = await this.request(null, 'asset-db', 'query-asset-info', image.uuid);
        const bytes = readSkinImage(dir, image, report.warnings);
        // 检查与应用之间其他人仍可能改图，备份和写回前必须重新读取工程原图。
        const sourceStatus = skinSourceStatus(image, asset);
        if (sourceStatus === 'already-applied') {
          entry.status = 'unchanged';
          entry.sameUuid = true;
          continue;
        }
        if (sourceStatus === 'conflict') {
          throw new Error(`${asset.value.url} 在导出换皮 PSD 之后又被改过，为免覆盖这些改动已跳过；请重新导出换皮 PSD 再改`);
        }
        if (sourceStatus === 'unverified') report.warnings.push(unverifiedSourceWarning(asset.value.url));
        const relativeTarget = String(asset.value.url).replace(/^db:\/\//, '');
        const backup = resolveInside(backupDir, relativeTarget, 'backup');
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        fs.copyFileSync(asset.value.file, backup);
        entry.backup = backup;
        const saved = await this.request(null, 'asset-db', 'save-asset', asset.value.url, bytes);
        if (!saved.ok) throw new Error(`写回失败：${saved.error.message}`);
        const after = await this.waitForAssetInfo(asset.value.url, 80);
        entry.status = 'updated';
        entry.sameUuid = after.value?.uuid === image.uuid;
        if (!entry.sameUuid) report.warnings.push(`${asset.value.url} 写回后 UUID 变了，请检查。`);
      } catch (error) {
        entry.status = 'error';
        entry.error = errorInfo(error);
        report.errors.push(entry.error);
      }
    }
    const backedUp = report.images.filter((item) => item.backup);
    if (backedUp.length > 0) {
      fs.writeFileSync(path.join(backupDir, 'backup.json'), `${JSON.stringify({ prefab: manifest.prefab, images: backedUp.map((item) => ({ url: item.url, uuid: item.uuid, backup: item.backup })) }, null, 2)}\n`);
    } else {
      report.backupDir = null;
    }
    report.updatedImages = report.images.filter((item) => item.status === 'updated').length;
    report.finishedAt = new Date().toISOString();
    report.status = report.errors.length ? 'completed-with-errors' : report.warnings.length ? 'completed-with-warnings' : 'completed';
    return report;
  }

  /**
   * 一键换皮 · 导出：在 parentDir 下新建 “<Prefab名>_换皮” 文件夹，
   * 放 template.json、images/ 和给美术的 <Prefab名>.psd。已有同名文件夹时另起 _2、_3，绝不覆盖美术改过的 PSD。
   */
  async exportSkinPsd(prefabRef, parentDir) {
    const core = loadPsdCore();
    if (!parentDir || !path.isAbsolute(String(parentDir))) throw new TypeError('导出位置必须是绝对路径');
    const ref = String(prefabRef || '').trim();
    const info = await this.request(null, 'asset-db', 'query-asset-info', ref);
    if (!info.ok || !info.value || info.value.type !== 'cc.Prefab') throw new Error(`找不到 Prefab：${ref || '（未填写）'}`);
    const base = `${safeFileName(path.basename(info.value.url, '.prefab'))}_换皮`;
    let outDir = path.join(parentDir, base);
    for (let index = 2; fs.existsSync(outDir); index += 1) outDir = path.join(parentDir, `${base}_${index}`);
    fs.mkdirSync(outDir, { recursive: true });
    const report = await this.exportSkinTemplate(info.value.uuid, outDir);
    const psd = await core.writeSkinPsd(outDir);
    report.format = 'cocos-ui-studio/skin-export-report';
    report.psdPath = psd.psdPath;
    report.warnings.push(...psd.warnings);
    report.status = report.warnings.length ? 'completed-with-warnings' : 'completed';
    return report;
  }

  /**
   * 一键换皮 · 检查：算出要写回哪些原图，不碰工程资源。输入可以是：
   * - 美术改好的 PSD（打成临时换皮包）；
   * - 网页编辑器导出的换皮包 .zip（解到临时目录），或解压后的文件夹（里面有 skin.json）。
   */
  async checkSkinPsd(inputFile, { keepTempDir = false } = {}) {
    const core = loadPsdCore();
    const input = path.resolve(String(inputFile || ''));
    const ext = path.extname(input).toLowerCase();
    const isDir = fs.existsSync(input) && fs.statSync(input).isDirectory();
    if (!fs.existsSync(input) || (!isDir && ext !== '.psd' && ext !== '.zip')) {
      throw new Error(`请选择改好的 .psd 文件，或网页编辑器导出的换皮包（.zip）：${input}`);
    }
    const projectPath = this.editor?.Project?.path || process.cwd();
    const tempSkinDir = !isDir ? path.join(projectPath, 'temp', 'cocos-ui-studio', 'skin-pack', makeRunId()) : null;
    let skinDir = tempSkinDir || input;
    let templateDir = null;
    let manifest;
    let retained = false;
    try {
      if (ext === '.psd' && !isDir) {
        templateDir = core.findTemplateDir(input);
        ({ manifest } = await core.packSkin(input, templateDir, skinDir));
      } else if (isDir) {
        const file = path.join(input, 'skin.json');
        if (!fs.existsSync(file)) throw new Error(`文件夹里没有 skin.json，不是换皮包：${input}`);
        manifest = core.validateSkinManifest(JSON.parse(fs.readFileSync(file, 'utf8')), file);
        skinDir = input;
      } else {
        ({ manifest } = await core.extractSkinZip(input, skinDir));
      }
      const report = {
        format: 'cocos-ui-studio/skin-check-report',
        version: 1,
        source: ext === '.psd' && !isDir ? 'psd' : 'canvas',
        input,
        psdPath: ext === '.psd' && !isDir ? input : null,
        templateDir,
        skinDir,
        prefab: manifest.prefab,
        stats: manifest.stats || {},
        // Temporary preflight directories are removed before returning. Keep the
        // proposed digest available for comparisons without retaining any files.
        images: manifest.images.map(({ uuid, url, hash, nodes, changedNodes, frames }) => ({
          uuid, url, ...(hash ? { hash } : {}), nodes, changedNodes: changedNodes || nodes, frames: frames || [], otherUsers: null,
        })),
        errors: [],
        warnings: [...(manifest.warnings || [])],
      };
      for (const image of manifest.images) readSkinImage(skinDir, image, report.warnings);
      if (this.editor?.Message?.request) {
        const prefab = await this.request(null, 'asset-db', 'query-asset-info', manifest.prefab.uuid);
        if (!prefab.ok || !prefab.value) report.warnings.push(`当前工程里找不到 ${manifest.prefab.url}：确认打开的是导出时的那个 Cocos 工程。`);
        const sourceWarnings = [];
        for (const [index, image] of report.images.entries()) {
          const asset = await this.request(null, 'asset-db', 'query-asset-info', image.uuid);
          try {
            image.sourceStatus = skinSourceStatus(manifest.images[index], asset);
            if (image.sourceStatus === 'conflict') {
              sourceWarnings.push(`原图冲突：${asset.value.url} 在导出后又被改过，应用时会跳过。请重新导出模板再换图。`);
            } else if (image.sourceStatus === 'unverified') {
              sourceWarnings.push(unverifiedSourceWarning(asset.value.url));
            }
          } catch (error) {
            image.sourceStatus = 'unavailable';
            sourceWarnings.push(`无法核对 ${image.url || image.uuid}：${error.message}`);
          }
          // 另列出引用同一张图的其他 Prefab 和场景。
          image.otherUsers = await this.findOtherUsers(image.frames, [manifest.prefab.uuid, image.uuid, ...image.frames], image.uuid);
        }
        report.warnings = sourceWarnings.concat(report.warnings);
      }
      report.status = report.warnings.length ? 'completed-with-warnings' : 'completed';
      if (keepTempDir && tempSkinDir) {
        report._tempSkinDir = tempSkinDir;
        retained = true;
      }
      return report;
    } finally {
      if (tempSkinDir && !retained) {
        fs.rmSync(tempSkinDir, { recursive: true, force: true });
      }
    }
  }

  /** 一键换皮 · 应用：检查后把改过的图写回原图（UUID、九宫格、Prefab 都不变，原图先备份）。 */
  async applySkinPsd(psdFile) {
    const checked = await this.checkSkinPsd(psdFile, { keepTempDir: true });
    try {
      if (checked.stats.writtenImages === 0) {
        return { ...checked, format: 'cocos-ui-studio/skin-apply-report', status: 'nothing-to-apply' };
      }
      const applied = await this.applySkinPackage(checked.skinDir);
      const others = new Map(checked.images.map((image) => [image.uuid, image.otherUsers]));
      for (const entry of applied.images) entry.otherUsers = others.get(entry.uuid) ?? null;
      return { ...applied, source: checked.source, input: checked.input, psdPath: checked.psdPath, templateDir: checked.templateDir, stats: checked.stats };
    } finally {
      if (checked._tempSkinDir) {
        fs.rmSync(checked._tempSkinDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * 直接或间接用到这些帧的其他资源（Prefab、场景、动画……），最多查 3 层、50 个。
   * 用 Cocos 3.8 公开的 asset-db/query-asset-users；接口不可用时返回 null（面板上就不显示这一项）。
   */
  async findOtherUsers(frameUuids, excludeUuids, imageUuid) {
    const seen = new Set(excludeUuids);
    const found = [];
    let frontier = [...new Set(frameUuids)];
    for (let depth = 0; depth < 3 && frontier.length > 0 && found.length < 50; depth += 1) {
      const next = [];
      for (const uuid of frontier) {
        const users = await this.request(null, 'asset-db', 'query-asset-users', uuid, 'asset');
        if (!users.ok || !Array.isArray(users.value)) return null;
        for (const user of users.value) {
          const id = String(user);
          if (seen.has(id) || (imageUuid && id.startsWith(`${imageUuid}@`))) continue;
          seen.add(id);
          const info = await this.request(null, 'asset-db', 'query-asset-info', id);
          if (info.ok && info.value?.url) found.push(info.value.url);
          next.push(id);
        }
      }
      frontier = next;
    }
    return found;
  }

  /** 资源文件：不存在就导入；内容变了就原地覆盖（UUID、meta 保留）；没变就跳过。 */
  async syncAssetFile(sourcePath, url) {
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
      throw new Error(`资源文件不存在或不是普通文件：${sourcePath}`);
    }
    const existing = await this.request(null, 'asset-db', 'query-asset-info', url);
    if (existing.ok && existing.value) {
      const targetFile = existing.value.file;
      if (targetFile && fs.existsSync(targetFile) && fileHash(targetFile) === fileHash(sourcePath)) {
        return { status: 'unchanged', info: existing.value };
      }
      const saved = await this.request(null, 'asset-db', 'save-asset', url, fs.readFileSync(sourcePath));
      if (!saved.ok) throw new Error(`覆盖资源失败 ${url}：${saved.error.message}`);
      const queried = await this.waitForAssetInfo(url, 80);
      return { status: 'updated', info: queried.value || existing.value };
    }
    const imported = await this.request(null, 'asset-db', 'import-asset', sourcePath, url, { overwrite: false, rename: false });
    if (!imported.ok) throw new Error(`导入资源失败 ${url}：${imported.error.message}`);
    const queried = await this.waitForAssetInfo(url, 80);
    if (!queried.ok) throw new Error(`导入后无法查询资源 ${url}：${queried.error.message}`);
    return { status: 'created', info: queried.value };
  }

  /** 图片切成 sprite-frame，并写入九宫格边距；只在需要时保存 meta 和重新导入。 */
  async ensureSpriteFrameMeta(url, slice) {
    let changed = false;
    let meta = await this.request(null, 'asset-db', 'query-asset-meta', url);
    if (!meta.ok || !meta.value || typeof meta.value !== 'object') {
      return { warning: `无法读取图片元数据：${url}`, changed };
    }
    if (meta.value.userData?.type !== 'sprite-frame') {
      const next = jsonSafe(meta.value);
      next.userData = { ...(next.userData || {}), type: 'sprite-frame' };
      const saved = await this.request(null, 'asset-db', 'save-asset-meta', url, JSON.stringify(next, null, 2));
      if (!saved.ok) return { warning: `无法把图片设为 sprite-frame：${saved.error.message}`, changed };
      await this.request(null, 'asset-db', 'reimport-asset', url);
      changed = true;
      const updated = await this.waitForSpriteFrameInfo(url, 80);
      if (!updated.ok) return { warning: `已设为 sprite-frame 但没查到 SpriteFrame 子资源：${url}`, changed };
      meta = await this.request(null, 'asset-db', 'query-asset-meta', url);
    }

    const subMetas = meta.value?.subMetas || {};
    const subKey = Object.keys(subMetas).find((key) => subMetas[key]?.importer === 'sprite-frame')
      || (subMetas.f9941 ? 'f9941' : null);
    const userData = subKey ? subMetas[subKey].userData || {} : null;
    const desired = slice
      ? { borderTop: slice.top, borderBottom: slice.bottom, borderLeft: slice.left, borderRight: slice.right }
      : { borderTop: 0, borderBottom: 0, borderLeft: 0, borderRight: 0 };
    if (userData && Object.entries(desired).some(([key, value]) => (userData[key] || 0) !== value)) {
      const next = jsonSafe(meta.value);
      Object.assign(next.subMetas[subKey].userData, desired);
      const saved = await this.request(null, 'asset-db', 'save-asset-meta', url, JSON.stringify(next, null, 2));
      if (!saved.ok) return { warning: `无法写入九宫格边距：${saved.error.message}`, changed };
      await this.request(null, 'asset-db', 'reimport-asset', url);
      changed = true;
    } else if (!userData && slice) {
      return { warning: `没找到 SpriteFrame 元数据，九宫格未生效：${url}`, changed };
    }
    const info = await this.waitForSpriteFrameInfo(url, 80);
    return { info: info.value, changed };
  }

  async waitForSpriteFrameInfo(url, attempts = 60) {
    let last = null;
    for (let index = 0; index < attempts; index += 1) {
      last = await this.request(null, 'asset-db', 'query-asset-info', url);
      if (last.ok && last.value && findSpriteFrameUuid(last.value)) return last;
      await delay(100);
    }
    return last?.ok && last.value
      ? { ok: false, value: last.value, error: errorInfo(new Error(`未能查询图片 SpriteFrame：${url}`)) }
      : (last || { ok: false, error: errorInfo(new Error(`未能查询图片 SpriteFrame：${url}`)) });
  }

  async waitForTypedAsset(url, type, attempts = 60) {
    let last = null;
    for (let index = 0; index < attempts; index += 1) {
      last = await this.request(null, 'asset-db', 'query-asset-info', url);
      if (last.ok && last.value && findTypedUuid(last.value, type)) return last;
      await delay(100);
    }
    return last || { ok: false, error: errorInfo(new Error(`未能查询 ${type}：${url}`)) };
  }

  /**
   * 在贴图目录建一个 Cocos 自动图集（.pac）。已存在就不动（用户可能改过设置）。
   * 新建时由 Cocos 生成默认内容，再把单张图集上限调到 2048，整屏底图也能放进去。
   */
  async ensureAutoAtlas(url) {
    const result = { url, status: 'pending' };
    const existing = await this.request(null, 'asset-db', 'query-asset-info', url);
    if (existing.ok && existing.value) {
      const wrong = existing.value.isDirectory || existing.value.importer === 'directory';
      if (!wrong) return { ...result, status: 'existing', uuid: existing.value.uuid, importer: existing.value.importer, type: existing.value.type };
      // 早期版本不传内容创建，Cocos 会建成同名空文件夹；删掉重建
      await this.request(null, 'asset-db', 'delete-asset', url);
      result.replacedDirectory = true;
    }
    // 内容与 Cocos 自带模板 default_file_content/auto-atlas/default.pac 相同
    const created = await this.request(null, 'asset-db', 'create-asset', url, AUTO_ATLAS_CONTENT, { overwrite: false });
    if (!created.ok) return { ...result, status: 'error', error: created.error };
    const info = await this.waitForAssetInfo(url, 80);
    if (!info.ok || !info.value) return { ...result, status: 'error', error: info.error || errorInfo(new Error(`创建后查不到 ${url}`)) };
    Object.assign(result, { status: 'created', uuid: info.value.uuid, importer: info.value.importer, type: info.value.type });
    const meta = await this.request(null, 'asset-db', 'query-asset-meta', url);
    const userData = meta.ok ? meta.value?.userData : null;
    if (userData && typeof userData === 'object') {
      const desired = { maxWidth: 2048, maxHeight: 2048 };
      if (Object.entries(desired).some(([key, value]) => key in userData && userData[key] !== value)) {
        const next = jsonSafe(meta.value);
        for (const [key, value] of Object.entries(desired)) if (key in next.userData) next.userData[key] = value;
        const saved = await this.request(null, 'asset-db', 'save-asset-meta', url, JSON.stringify(next, null, 2));
        if (saved.ok) await this.request(null, 'asset-db', 'reimport-asset', url);
        else result.warning = `自动图集设置未保存：${saved.error.message}`;
      }
      const after = await this.request(null, 'asset-db', 'query-asset-meta', url);
      const data = after.ok ? after.value?.userData || {} : userData;
      result.settings = Object.fromEntries(['maxWidth', 'maxHeight', 'padding', 'allowRotation', 'filterUnused'].filter((key) => key in data).map((key) => [key, data[key]]));
    }
    return result;
  }

  async listUnusedFiles(destinationRoot, plannedUrls) {
    const assetsUrl = `${destinationRoot}/assets`;
    const dirPath = await this.request(null, 'asset-db', 'query-path', assetsUrl);
    if (!dirPath.ok || !dirPath.value || !fs.existsSync(dirPath.value)) return [];
    const planned = new Set([...plannedUrls].map((url) => url.slice(assetsUrl.length + 1)));
    const unused = [];
    const visit = (dir, prefix) => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.isDirectory()) visit(path.join(dir, item.name), rel);
        else if (!item.name.endsWith('.meta') && !planned.has(rel)) unused.push(rel);
      }
    };
    visit(dirPath.value, '');
    return unused.sort();
  }

  async importLoggerScript(sourcePath, destinationUrl) {
    const report = { sourcePath, targetUrl: destinationUrl, status: 'pending', uuid: null, info: null };
    if (!fs.existsSync(sourcePath)) {
      const warning = `固定回调脚本不存在：${sourcePath}`;
      report.status = 'missing-source';
      return { report, warning };
    }
    let imported;
    try {
      imported = await this.syncAssetFile(sourcePath, destinationUrl);
    } catch (error) {
      report.status = 'error';
      return { report, warning: `CocosUiActionLogger.ts 导入失败：${error.message}` };
    }
    report.status = imported.status;
    report.info = imported.info ? compactAssetInfo(imported.info) : null;
    report.uuid = imported.info?.uuid || null;
    if (!report.uuid) return { report, warning: 'CocosUiActionLogger.ts 已调用导入，但未解析到脚本 UUID；Button 仍会保留类名事件引用。' };
    return { report };
  }

  async waitForSceneComponent(className, assetUuid, attempts = 40, interval = 250) {
    let last = null;
    for (let index = 1; index <= attempts; index += 1) {
      last = await this.request(null, 'scene', 'query-components');
      if (last.ok && Array.isArray(last.value)) {
        const found = last.value.find((item) => item?.name === className || (assetUuid && item?.assetUuid === assetUuid));
        if (found) return { ok: true, value: found, attempts: index };
      }
      if (index < attempts) await delay(interval);
    }
    const cause = last?.error?.message || 'query-components 未返回目标脚本';
    return { ok: false, error: errorInfo(new Error(`${className} 未完成场景脚本注册：${cause}`)) };
  }
}

module.exports = { buildImportPlan, Cocos38EditorAdapter, CocosApiSpikeRequiredError, safeSegment };

function makeRunId() {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${stamp}-${suffix}`;
}

function defaultFixturePath(editor) {
  const projectPath = editor?.Project?.path;
  return projectPath ? path.join(projectPath, 'import-fixture', 'assets', 'button.png') : '';
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function errorInfo(error) {
  return {
    name: error?.name || 'Error',
    message: String(error?.message || error),
    stack: error?.stack ? String(error.stack).split('\n').slice(0, 4).join('\n') : undefined,
  };
}

function jsonSafe(value) {
  if (value === undefined || value === null) return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    return { serializationError: error.message, type: typeof value };
  }
}

function compactAssetInfo(info) {
  if (!info) return info === null ? null : undefined;
  const result = {
    name: info.name,
    displayName: info.displayName,
    source: info.source,
    path: info.path,
    url: info.url,
    file: info.file,
    uuid: info.uuid,
    importer: info.importer,
    imported: info.imported,
    invalid: info.invalid,
    type: info.type,
    isDirectory: info.isDirectory,
  };
  if (info.subAssets && typeof info.subAssets === 'object') {
    result.subAssets = Object.entries(info.subAssets).map(([key, value]) => ({
      key,
      uuid: value?.uuid,
      name: value?.name,
      displayName: value?.displayName,
      type: value?.type,
      url: value?.url,
      imported: value?.imported,
      invalid: value?.invalid,
    }));
  }
  return result;
}

function findSpriteFrameUuid(info) {
  if (!info?.subAssets || typeof info.subAssets !== 'object') return null;
  for (const [key, value] of Object.entries(info.subAssets)) {
    if (value?.type === 'cc.SpriteFrame' || /sprite.?frame/i.test(`${key} ${value?.name || ''}`)) {
      return value.uuid || null;
    }
  }
  return null;
}

function findTextureUuid(info) {
  if (!info?.subAssets || typeof info.subAssets !== 'object') return null;
  for (const [key, value] of Object.entries(info.subAssets)) {
    if (value?.type === 'cc.Texture2D' || /texture/i.test(`${key} ${value?.name || ''}`)) {
      return value.uuid || null;
    }
  }
  return null;
}

function validateImportPlan(plan) {
  if (!plan || plan.format !== 'cocos-ui-studio/cocos-import-plan' || (plan.version !== 1 && plan.version !== 2)) {
    throw new TypeError('导入计划格式错误：只支持 cocos-ui-studio/cocos-import-plan v1/v2');
  }
  if (!Array.isArray(plan.assets)) throw new TypeError('导入计划缺少 assets 数组');
  if (!plan.mapped || typeof plan.mapped !== 'object' || !plan.mapped.root) {
    throw new TypeError('导入计划缺少 mapped.root');
  }
  if (!isSafeDbUrl(plan.prefabUrl)) {
    throw new TypeError('导入计划 prefabUrl 必须位于 db://assets/ 下');
  }
  const packageRoot = typeof plan.packageDir === 'string' && path.isAbsolute(plan.packageDir)
    ? realPathIfExists(plan.packageDir)
    : null;
  for (const asset of plan.assets) {
    if (!asset || typeof asset !== 'object') throw new TypeError('导入计划包含非法 asset');
    if (typeof asset.id !== 'string' || !asset.id) throw new TypeError('asset.id 必须是非空字符串');
    const kind = asset.kind === undefined ? 'image' : asset.kind;
    if (kind !== 'image' && kind !== 'bitmap-font') {
      throw new TypeError(`asset(${asset.id}).kind 不受支持`);
    }
    if (typeof asset.sourcePath !== 'string' || !path.isAbsolute(asset.sourcePath)) {
      throw new TypeError(`asset(${asset.id}).sourcePath 必须是绝对路径`);
    }
    if (!isSafeDbUrl(asset.destinationUrl)) {
      throw new TypeError(`asset(${asset.id}).destinationUrl 必须位于 db://assets/ 下`);
    }
    if (packageRoot && !isPathInside(packageRoot, realPathIfExists(asset.sourcePath))) {
      throw new TypeError(`asset(${asset.id}).sourcePath 越出 packageDir`);
    }
    if (typeof asset.relativePath !== 'string') throw new TypeError(`asset(${asset.id}).relativePath 缺失`);
    normalizeAssetRelativePath(asset.relativePath, kind, 'relativePath');
    const expectedExt = kind === 'bitmap-font' ? '.fnt' : '.png';
    if (!hasAllowedAssetFile(asset.sourcePath, expectedExt) || !hasAllowedAssetFile(asset.destinationUrl, expectedExt)) {
      throw new TypeError(`asset(${asset.id}) 仅允许非隐藏的 ${expectedExt} 文件`);
    }
    if (kind === 'bitmap-font') {
      if (typeof asset.textureRelativePath === 'string') {
        normalizeAssetRelativePath(asset.textureRelativePath, 'bitmap-font', 'texturePath');
      }
      if (typeof asset.textureSourcePath !== 'string' || !path.isAbsolute(asset.textureSourcePath)) {
        throw new TypeError(`asset(${asset.id}).textureSourcePath 必须是绝对路径`);
      }
      if (!isSafeDbUrl(asset.textureDestinationUrl)) {
        throw new TypeError(`asset(${asset.id}).textureDestinationUrl 必须位于 db://assets/ 下`);
      }
      if (packageRoot && !isPathInside(packageRoot, realPathIfExists(asset.textureSourcePath))) {
        throw new TypeError(`asset(${asset.id}).textureSourcePath 越出 packageDir`);
      }
      if (!hasAllowedAssetFile(asset.textureSourcePath, '.png') || !hasAllowedAssetFile(asset.textureDestinationUrl, '.png')) {
        throw new TypeError(`asset(${asset.id}) 位图字体纹理仅允许非隐藏的 .png 文件`);
      }
    }
  }
  validateMappedNode(plan.mapped.root, 'mapped.root');
}

function validateMappedNode(node, label) {
  if (!node || typeof node !== 'object') throw new TypeError(`${label} 必须是对象`);
  if (!['container', 'image', 'text', 'button'].includes(node.kind)) {
    throw new TypeError(`${label}.kind 不受支持`);
  }
  if (typeof node.id !== 'string' || !node.id) throw new TypeError(`${label}.id 缺失`);
  if (!node.localPosition || !Number.isFinite(node.localPosition.x) || !Number.isFinite(node.localPosition.y)) {
    throw new TypeError(`${label}.localPosition 坐标缺失或非法`);
  }
  if (!node.size || !Number.isFinite(node.size.width) || !Number.isFinite(node.size.height)) {
    throw new TypeError(`${label}.size 宽高非法`);
  }
  if (!Array.isArray(node.children)) throw new TypeError(`${label}.children 必须是数组`);
  node.children.forEach((child, index) => validateMappedNode(child, `${label}.children[${index}]`));
}

function hasAllowedAssetFile(fileOrUrl, expectedExt) {
  const normalized = String(fileOrUrl || '').replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (!base || base.startsWith('.')) return false;
  return path.extname(base).toLowerCase() === expectedExt;
}

function normalizeAssetRelativePath(relativePath, kind = 'image', role = 'relativePath') {
  try {
    return validateAssetRelativePath(relativePath, { kind, role, label: '资源相对路径' });
  } catch (error) {
    throw new TypeError(error instanceof Error ? error.message : String(error));
  }
}

function isSafeDbUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('db://assets/') || value.includes('\\')) return false;
  const tail = value.slice('db://assets/'.length);
  return Boolean(tail) && !tail.split('/').includes('..');
}

function realPathIfExists(value) {
  const resolved = path.resolve(value);
  try {
    return fs.realpathSync.native(resolved);
  } catch (_) {
    return resolved;
  }
}

function isPathInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/** PSD 处理代码（导入设计稿、换皮；npm run build:extension 打包出来的）。 */
function loadPsdCore() {
  const file = path.join(__dirname, '..', 'dist', 'psd-core.cjs');
  if (!fs.existsSync(file)) {
    throw new Error('扩展里缺少 dist/psd-core.cjs：请在 cocos-ui-studio 仓库运行 npm run build:extension，再把扩展复制到工程里。');
  }
  return require(file);
}

/** 导入设计稿的选项：项目名、隐藏图层、规则文件（false 表示不用）、额外规则。 */
function convertOptions(options = {}) {
  const result = {};
  if (options.name !== undefined && options.name !== null && String(options.name).trim()) result.name = String(options.name).trim();
  if (options.keepHidden) result.keepHidden = true;
  if (options.rulesFile === false) result.rulesFile = false;
  else if (options.rulesFile) result.rulesFile = String(options.rulesFile);
  if (options.layerNames !== undefined && options.layerNames !== null) {
    const rules = options.layerNames;
    if (typeof rules !== 'object' || Array.isArray(rules) || Object.values(rules).some((value) => typeof value !== 'string')) {
      throw new TypeError('layerNames 必须是 { "图层路径": "新名字或 @修饰" } 这样的对象');
    }
    result.layerNames = rules;
  }
  return result;
}

/** UIIR 节点树压平成路径列表（AI 和面板核对用），最多 limit 个。 */
function outlineNodes(root, limit = 300) {
  const items = [];
  let total = 0;
  const walk = (node, parent) => {
    for (const child of node.children || []) {
      const nodePath = parent ? `${parent}/${child.name}` : child.name;
      total += 1;
      if (items.length < limit) items.push({ path: nodePath, kind: child.kind, ...(child.visible === false ? { hidden: true } : {}) });
      walk(child, nodePath);
    }
  };
  walk(root, '');
  return { items, total };
}

/** 文件夹名里不能用的字符换成下划线。 */
function safeFileName(name) {
  return String(name || 'prefab').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'prefab';
}

// 预检和写回分别读取包内图片。写回时直接提交本次核验的字节。
function readSkinImage(dir, image, warnings) {
  const relative = String(image.file || '').replace(/\\/g, '/');
  if (!/^images\/[^/\\]+\.png$/i.test(relative) || relative.split('/').includes('..')) throw new Error(`换皮包里的文件路径不合法：${image.file}`);
  const source = resolveInside(dir, relative, 'image.file');
  if (!fs.existsSync(source) || !fs.lstatSync(source).isFile()) throw new Error(`换皮包里缺少合法文件：${relative}`);
  const relReal = path.relative(fs.realpathSync(dir), fs.realpathSync(source));
  if (!relReal || relReal === '..' || relReal.startsWith(`..${path.sep}`) || path.isAbsolute(relReal)) {
    throw new Error(`换皮包源文件越界：${relative}`);
  }
  const bytes = fs.readFileSync(source);
  if (bytes.length < 57 || bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452'
      || bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082') {
    throw new Error(`换皮包里的 PNG 文件无效或不完整：${relative}`);
  }
  if (image.hash == null) {
    warnings.push(`${relative} 缺少新图校验信息，请人工核对。`);
  } else if (crypto.createHash('sha256').update(bytes).digest('hex') !== image.hash) {
    throw new Error(`换皮包里的图片 SHA-256 校验失败：${relative}`);
  }
  return bytes;
}

function unverifiedSourceWarning(url) {
  return `${url} 缺少原图校验信息，无法判断导出后是否被改过，请人工核对。`;
}

/** 已应用的更新包可重复检查。旧包若没有原图哈希，提示人工核对，仍沿用原来的应用规则。 */
function skinSourceStatus(image, asset) {
  if (!asset.ok || !asset.value?.file) throw new Error(`工程里找不到这张图（UUID ${image.uuid}），可能已被删除`);
  if (!String(asset.value.url || '').startsWith('db://assets/') || String(asset.value.url || '').includes('..')) {
    throw new Error(`目标资源不在 db://assets/ 内：${asset.value.url}`);
  }
  if (path.extname(asset.value.file).toLowerCase() !== '.png') throw new Error(`${asset.value.url} 不是 PNG，跳过`);
  const currentHash = fileHash(asset.value.file);
  if (image.hash && currentHash === image.hash) return 'already-applied';
  if (!image.sourceHash) return 'unverified';
  return currentHash === image.sourceHash ? 'ready' : 'conflict';
}

function fileHash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function findTypedUuid(info, type) {
  if (!info) return null;
  if (info.type === type) return info.uuid;
  for (const value of Object.values(info.subAssets || {})) {
    if (value?.type === type) return value.uuid;
  }
  return null;
}

function makeAssetBinding(info) {
  return {
    url: info?.url || null,
    uuid: info?.uuid || null,
    spriteFrameUuid: info?.type === 'cc.SpriteFrame' ? info.uuid : findSpriteFrameUuid(info),
    textureUuid: info?.type === 'cc.Texture2D' ? info.uuid : findTextureUuid(info),
  };
}

function finishReport(adapter, report) {
  report.finishedAt = new Date().toISOString();
  report.status = report.errors.length
    ? 'completed-with-errors'
    : (report.warnings.length ? 'completed-with-warnings' : 'completed');
  adapter.logSpike(report, 'formal-import/finish', {
    status: report.status,
    errorCount: report.errors.length,
    warningCount: report.warnings.length,
  });
  return report;
}
