'use strict';

const path = require('path');

/**
 * 场景进程脚本。所有 Cocos 运行时对象都在这里创建。
 *
 * 一期二阶段的核心：buildUiirPrefab 按 UIIR 生成 Prefab 数据，并且可以“合并”进已有 Prefab：
 * - 我们生成的节点和组件都带固定 fileId（cus-<节点 id>[-<角色>]），每次导入都一样；
 * - 已有 Prefab 先复制一份出来，按 fileId 找到对应节点，只改我们管理的属性；
 * - 用户在 Cocos 里自己加的组件、子节点（fileId 不以 cus- 开头）原样保留；
 * - 生成的数据由主进程写回同一个 .prefab 文件，资源 UUID 不变。
 * 这条路线已在 Cocos Creator 3.8.8 实机验证（tools/cocos-e2e/probes/prefab-identity.cjs）。
 */

const FILE_ID_PREFIX = 'cus-';
const buildJobs = new Map();
const ROLES = {
  transform: 'transform',
  opacity: 'opacity',
  sprite: 'sprite',
  label: 'label',
  outline: 'outline',
  shadow: 'shadow',
  button: 'button',
  logger: 'logger',
};

function load() {
  // 官方 scene script 示例要求将 Creator 的 node_modules 加入查找路径后再 require('cc')。
  if (globalThis.Editor?.App?.path) {
    const engineNodeModules = path.join(Editor.App.path, 'node_modules');
    if (!module.paths.includes(engineNodeModules)) {
      module.paths.push(engineNodeModules);
    }
  }
}

function unload() {}

const methods = {
  probeRuntime() {
    // 只报告运行时是否可用，不创建或保存任何资产。
    const cc = require('cc');
    const prefabManager = globalThis.cce?.Prefab;
    return {
      hasNode: typeof cc.Node === 'function',
      hasUITransform: typeof cc.UITransform === 'function',
      hasSprite: typeof cc.Sprite === 'function',
      hasSpriteFrame: typeof cc.SpriteFrame === 'function',
      hasTexture2D: typeof cc.Texture2D === 'function',
      hasLabel: typeof cc.Label === 'function',
      hasButton: typeof cc.Button === 'function',
      hasUIOpacity: typeof cc.UIOpacity === 'function',
      hasEventHandler: typeof cc.EventHandler === 'function',
      hasDirector: Boolean(cc.director),
      hasCce: Boolean(globalThis.cce),
      hasPrefabManager: Boolean(prefabManager),
      hasCreatePrefabAssetFromNode: typeof prefabManager?.createPrefabAssetFromNode === 'function',
      hasGeneratePrefabData: typeof prefabManager?.generatePrefabDataFromNode === 'function',
      hasPrefabInfo: typeof cc.Prefab?._utils?.PrefabInfo === 'function',
    };
  },

  /** 查看已有 Prefab 是不是本工具生成的（根节点 fileId 以 cus- 开头）。 */
  async inspectPrefab(options = {}) {
    const cc = require('cc');
    const prefab = await loadAsset(cc, String(options.uuid || ''));
    const root = prefab?.data;
    const fileId = root?._prefab?.fileId || null;
    let managedNodes = 0;
    let userNodes = 0;
    walk(root, (node) => {
      if (isManagedId(node._prefab?.fileId)) managedNodes += 1;
      else userNodes += 1;
    });
    return { ours: isManagedId(fileId), rootFileId: fileId, managedNodes, userNodes };
  },

  /**
   * 按 UIIR 映射计划生成 Prefab 数据。
   * options.existingPrefabUuid 存在时，把变化合并进那个 Prefab 的副本，保留用户改动。
   * 返回序列化好的 prefabData，由主进程 create-asset / save-asset。
   */
  async buildUiirPrefab(options = {}) {
    const cc = require('cc');
    const prefabManager = globalThis.cce?.Prefab;
    const mappedRoot = options.mappedRoot;
    if (!mappedRoot || typeof mappedRoot !== 'object') throw new Error('buildUiirPrefab 缺少 mappedRoot。');
    if (typeof prefabManager?.generatePrefabDataFromNode !== 'function') {
      throw new Error('未检测到 cce.Prefab.generatePrefabDataFromNode，无法生成 Prefab 数据。');
    }
    if (typeof cc.Prefab?._utils?.PrefabInfo !== 'function') {
      throw new Error('未检测到 cc.Prefab._utils.PrefabInfo，无法固定节点 fileId。');
    }

    const context = {
      cc,
      assetBindings: options.assetBindings || {},
      fontBindings: options.fontBindings || {},
      loggerClassName: String(options.loggerClassName || 'CocosUiActionLogger'),
      loggerClass: resolveClass(cc, String(options.loggerClassName || 'CocosUiActionLogger')),
      warnings: [],
      buttonEvents: [],
      assetCache: new Map(),
      counters: {
        nodesCreated: 0,
        nodesUpdated: 0,
        nodesRemoved: 0,
        nodesKeptWithUserContent: 0,
        userNodesPreserved: 0,
        userComponentsPreserved: 0,
        sprites: 0,
        slicedSprites: 0,
        labels: 0,
        bitmapFontLabels: 0,
        buttons: 0,
        spriteTransitions: 0,
        eventHandlers: 0,
      },
      used: new Set(),
      managed: new Map(),
    };

    let root;
    let mode = 'create';
    if (options.existingPrefabUuid) {
      const prefab = await loadAsset(cc, String(options.existingPrefabUuid));
      if (!prefab?.data) throw new Error(`无法加载已有 Prefab：${options.existingPrefabUuid}`);
      root = cc.instantiate(prefab.data);
      // 实例信息会让生成器把自己当成嵌套预制体，去掉它（实机验证安全）。
      if (root._prefab) root._prefab.instance = null;
      mode = 'update';
    } else {
      root = new cc.Node(String(mappedRoot.name || 'UIRoot'));
    }

    walk(root, (node) => {
      const fileId = node._prefab?.fileId;
      if (isManagedId(fileId)) context.managed.set(fileId, node);
      else if (node !== root) context.counters.userNodesPreserved += 1;
      for (const comp of node.components || []) {
        if (!isManagedId(comp.__prefab?.fileId)) context.counters.userComponentsPreserved += 1;
      }
    });

    // 所有贴图和字体并行预加载，后面逐个节点取缓存
    const uuids = new Set();
    for (const binding of Object.values(context.assetBindings)) if (binding?.spriteFrameUuid) uuids.add(binding.spriteFrameUuid);
    for (const binding of Object.values(context.fontBindings)) if (binding?.uuid) uuids.add(binding.uuid);
    await Promise.all([...uuids].map((uuid) => loadCached(context, uuid)));

    let generated;
    try {
      await applyNode(context, root, mappedRoot, root);
      removeStaleNodes(context);
      generated = generatePrefabData(cc, prefabManager, root);
      const buttonEventSmokeTest = options.smokeTestButtonEvent === false
        ? { status: 'skipped', reason: '调用方关闭 smokeTestButtonEvent' }
        : emitButtonEventSmokeTest(cc, context);
      return {
        status: 'prefab-data-generated',
        mode,
        prefabData: generated.data,
        attachedToScene: generated.attachedToScene,
        counters: context.counters,
        warnings: context.warnings,
        buttonEventSmokeTest,
      };
    } finally {
      if (root.parent) root.removeFromParent();
      root.destroy();
    }
  },

  /**
   * Cocos 对单次场景脚本调用有超时；大设计稿（上百张图、几百个节点）会超时。
   * 所以把生成放到后台，主进程用 pollBuildUiirPrefab 轮询结果。
   */
  startBuildUiirPrefab(options = {}) {
    return methods.startJob({ method: 'buildUiirPrefab', args: [options] });
  },

  pollBuildUiirPrefab(jobId) {
    return methods.pollJob(jobId);
  },

  /** 通用后台任务：在场景进程里跑一个可能很久的方法，主进程轮询结果。 */
  startJob({ method, args = [] } = {}) {
    if (typeof methods[method] !== 'function' || method === 'startJob' || method === 'pollJob') throw new Error(`不能作为后台任务运行：${method}`);
    const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const job = { done: false, startedAt: Date.now() };
    buildJobs.set(jobId, job);
    Promise.resolve()
      .then(() => methods[method](...args))
      .then((result) => { job.result = result; })
      .catch((error) => { job.error = { name: error?.name || 'Error', message: String(error?.message || error), stack: String(error?.stack || '').split('\n').slice(0, 6).join('\n') }; })
      .finally(() => { job.done = true; });
    return { jobId };
  },

  pollJob(jobId) {
    const job = buildJobs.get(jobId);
    if (!job) throw new Error(`没有这个生成任务：${jobId}`);
    if (!job.done) return { done: false, elapsedMs: Date.now() - job.startedAt };
    buildJobs.delete(jobId);
    return job.error ? { done: true, error: job.error } : { done: true, result: job.result };
  },

  /**
   * 换皮模板：描述一个已有 Prefab（任何 Prefab，不限本工具生成的）。
   * 每个节点在画布上的位置，每个 Sprite 用的是哪张图的哪块区域（含裁边、旋转、九宫格）。
   */
  async describePrefabForSkin(options = {}) {
    const cc = require('cc');
    const prefab = await loadAsset(cc, String(options.uuid || ''));
    if (!prefab?.data) throw new Error(`无法加载 Prefab：${options.uuid}`);
    const root = cc.instantiate(prefab.data);
    if (root._prefab) root._prefab.instance = null;
    root.setPosition(0, 0, 0);
    const warnings = [];
    try {
      const boxes = [];
      walk(root, (node) => {
        const transform = node.getComponent(cc.UITransform);
        if (transform && transform.width > 0 && transform.height > 0) boxes.push(transform.getBoundingBoxToWorld());
      });
      const rootTransform = root.getComponent(cc.UITransform);
      let canvas = rootTransform && rootTransform.width > 0 && rootTransform.height > 0 ? rootTransform.getBoundingBoxToWorld() : null;
      if (!canvas && boxes.length > 0) {
        const left = Math.min(...boxes.map((box) => box.x));
        const bottom = Math.min(...boxes.map((box) => box.y));
        const right = Math.max(...boxes.map((box) => box.x + box.width));
        const top = Math.max(...boxes.map((box) => box.y + box.height));
        canvas = { x: left, y: bottom, width: right - left, height: top - bottom };
      }
      if (!canvas) throw new Error('Prefab 里没有带尺寸的 UI 节点，无法生成换皮模板。');
      const toCanvas = (box) => ({ x: box.x - canvas.x, y: canvas.y + canvas.height - (box.y + box.height), width: box.width, height: box.height });

      const nodes = [];
      const images = {};
      const layerName = (node) => (node.name || 'Node').replace(/\//g, '_');
      const visit = (node, parentGroup, depth, ownName) => {
        const transform = node.getComponent(cc.UITransform);
        const sprite = node.getComponent(cc.Sprite);
        const label = node.getComponent(cc.Label);
        const children = node.children.filter((child) => child.getComponent(cc.UITransform));
        const isRoot = depth === 0;
        const hasChildren = !isRoot && children.length > 0;
        const groupPath = isRoot ? '' : `${parentGroup ? `${parentGroup}/` : ''}${ownName}`;
        const layerPath = isRoot ? ownName : hasChildren ? `${groupPath}/${ownName}` : groupPath;
        const uiOpacity = node.getComponent(cc.UIOpacity);
        const entry = {
          layerPath,
          name: node.name,
          fileId: node._prefab?.fileId || null,
          depth,
          hasChildren,
          active: node.active !== false,
          opacity: uiOpacity ? uiOpacity.opacity / 255 : 1,
          rect: transform ? toCanvas(transform.getBoundingBoxToWorld()) : { x: 0, y: 0, width: 0, height: 0 },
        };
        if (Math.abs(node.angle || 0) > 0.01) warnings.push(`节点“${layerPath}”有旋转，模板里按外接矩形处理。`);
        if (sprite && sprite.spriteFrame && transform) {
          const frame = sprite.spriteFrame;
          const texture = frame.texture;
          const image = texture && (texture.image || (texture._mipmaps && texture._mipmaps[0]));
          const imageUuid = (image && image._uuid) || String(frame._uuid || '').split('@')[0];
          const types = ['simple', 'sliced', 'tiled', 'filled'];
          entry.sprite = {
            frameUuid: frame._uuid,
            imageUuid,
            frameName: String(frame.name || ''),
            rect: { x: frame.rect.x, y: frame.rect.y, width: frame.rect.width, height: frame.rect.height },
            rotated: Boolean(frame.rotated),
            originalSize: { width: frame.originalSize.width, height: frame.originalSize.height },
            offset: { x: frame.offset.x, y: frame.offset.y },
            insets: { top: frame.insetTop, right: frame.insetRight, bottom: frame.insetBottom, left: frame.insetLeft },
            type: types[sprite.type] || 'simple',
            trim: sprite.trim !== false,
            color: colorToHex(sprite.color),
          };
          if (imageUuid && !images[imageUuid]) images[imageUuid] = { uuid: imageUuid, width: texture ? texture.width : 0, height: texture ? texture.height : 0 };
        } else if (label && transform) {
          entry.label = {
            text: String(label.string || ''),
            fontSize: label.fontSize,
            color: colorToHex(label.color),
            align: ['left', 'center', 'right'][label.horizontalAlign] || 'left',
          };
        }
        const included = entry.sprite || entry.label || hasChildren;
        if (included) nodes.push(entry);
        // 组内先保留自身图层名，再为重名子节点和自带 #n 后缀的节点分配唯一名称。
        const used = new Set(included ? [ownName] : []);
        for (const child of children) {
          const base = layerName(child);
          let name = base;
          for (let n = 2; used.has(name); n++) name = `${base}#${n}`;
          used.add(name);
          visit(child, groupPath, depth + 1, name);
        }
      };
      visit(root, '', 0, layerName(root));
      return {
        canvas: { width: Math.round(canvas.width), height: Math.round(canvas.height) },
        prefabName: root.name,
        nodes,
        images: Object.values(images),
        warnings,
      };
    } finally {
      root.destroy();
    }
  },

  /** 旧的 Spike 入口：保留给 runSpike 使用。 */
  async createMinimalPrefab(options = {}) {
    const cc = require('cc');
    const { Node, UITransform, Sprite, Label, Button, director } = cc;
    const prefabManager = globalThis.cce?.Prefab;
    const prefabUrl = String(options.prefabUrl || '').trim();
    if (!prefabUrl) throw new Error('缺少唯一 prefabUrl；Spike 拒绝使用默认或不明 URL。');
    if (typeof prefabManager?.createPrefabAssetFromNode !== 'function') {
      throw new Error('未检测到 cce.Prefab.createPrefabAssetFromNode，未伪造 Prefab 成功。');
    }
    const node = new Node(String(options.nodeName || 'CocosUiStudioSpike'));
    try {
      node.addComponent(UITransform).setContentSize(Number(options.width) || 320, Number(options.height) || 180);
      node.addComponent(Sprite);
      node.addComponent(Button);
      const labelNode = new Node('Label');
      node.addChild(labelNode);
      labelNode.addComponent(UITransform);
      labelNode.addComponent(Label).string = String(options.label || 'Cocos UI Studio Spike');
      director.getScene().addChild(node);
      const prefabResult = await prefabManager.createPrefabAssetFromNode(node.uuid, prefabUrl);
      return { status: 'prefab-save-called', prefabUrl, prefabResult: jsonSafe(prefabResult) };
    } finally {
      if (node.parent) node.removeFromParent();
      node.destroy();
    }
  },
};

// ---------- 节点合并 ----------

async function applyNode(context, node, mapped, root) {
  const { cc, counters } = context;
  const fileId = nodeFileId(mapped.id);
  const isNew = !node._prefab || node._prefab.fileId !== fileId;
  setNodeFileId(cc, node, root, fileId);
  context.used.add(fileId);
  context.managed.set(fileId, node);
  if (isNew) counters.nodesCreated += 1;
  else counters.nodesUpdated += 1;

  node.name = String(mapped.name || mapped.id || 'UIIRNode');
  const position = mapped.localPosition || {};
  node.setPosition(finiteOr(position.x, 0), finiteOr(position.y, 0), finiteOr(position.z, 0));
  node.active = mapped.active !== false;
  // UI 节点必须在 UI_2D 层，标准 Canvas 相机才会渲染；代码 new 出来的节点默认是 DEFAULT 层。
  // 只改新节点和仍停在 DEFAULT 层的节点，用户手动改过的层保留。
  const layers = cc.Layers?.Enum;
  if (layers && (isNew || node.layer === layers.DEFAULT)) node.layer = layers.UI_2D;

  const transform = ensureComponent(context, node, cc.UITransform, fileId, ROLES.transform);
  transform.setContentSize(finiteOr(mapped.size?.width, 0), finiteOr(mapped.size?.height, 0));
  if (transform.anchorPoint?.set) transform.anchorPoint.set(finiteOr(mapped.anchor?.x, 0.5), finiteOr(mapped.anchor?.y, 0.5));
  else if (typeof transform.setAnchorPoint === 'function') transform.setAnchorPoint(finiteOr(mapped.anchor?.x, 0.5), finiteOr(mapped.anchor?.y, 0.5));

  const opacity = Math.max(0, Math.min(1, finiteOr(mapped.opacity, 1)));
  if (opacity < 1 && typeof cc.UIOpacity === 'function') {
    ensureComponent(context, node, cc.UIOpacity, fileId, ROLES.opacity).opacity = Math.round(opacity * 255);
  } else {
    removeManagedComponent(node, fileId, ROLES.opacity);
  }

  const components = Array.isArray(mapped.components) ? mapped.components : [];
  const spritePlan = components.find((item) => item.type === 'Sprite');
  const buttonPlan = components.find((item) => item.type === 'Button');
  const labelPlan = components.find((item) => item.type === 'Label' && item.role !== 'button-label');
  const buttonLabelPlan = components.find((item) => item.type === 'Label' && item.role === 'button-label');

  // Sprite 和 Label 都是渲染组件，不能同时挂在一个节点上：先移除不需要的那个。
  if (!spritePlan) removeManagedComponent(node, fileId, ROLES.sprite);
  if (!labelPlan) {
    removeManagedComponent(node, fileId, ROLES.label);
    removeManagedComponent(node, fileId, ROLES.outline);
    removeManagedComponent(node, fileId, ROLES.shadow);
  }

  if (spritePlan) await applySprite(context, node, fileId, spritePlan, mapped);
  if (labelPlan) await applyLabel(context, node, fileId, labelPlan, mapped);

  if (buttonPlan) {
    await applyButton(context, node, fileId, buttonPlan, mapped, isNew);
  } else {
    removeManagedComponent(node, fileId, ROLES.button);
    removeManagedComponent(node, fileId, ROLES.logger);
  }

  // 子节点：UIIR 里的子节点 + 按钮自带文字的子节点
  const desired = Array.isArray(mapped.children) ? mapped.children.slice() : [];
  if (buttonLabelPlan) {
    desired.push({
      id: `${mapped.id}__label`,
      name: `${mapped.name || mapped.id}-Label`,
      kind: 'text',
      localPosition: { x: 0, y: 0, z: 0 },
      size: mapped.size,
      anchor: { x: 0.5, y: 0.5 },
      active: true,
      opacity: 1,
      components: [{ type: 'UITransform' }, { type: 'Label', text: buttonLabelPlan.text, style: buttonLabelPlan.style }],
      children: [],
    });
  }

  const desiredNodes = [];
  for (const child of desired) {
    const childFileId = nodeFileId(child.id);
    let childNode = context.managed.get(childFileId);
    if (!childNode || context.used.has(childFileId)) {
      childNode = new cc.Node(String(child.name || child.id));
    }
    if (childNode.parent !== node) {
      if (childNode.parent) childNode.removeFromParent();
      node.addChild(childNode);
    }
    await applyNode(context, childNode, child, root);
    desiredNodes.push(childNode);
  }
  orderChildren(node, desiredNodes);
}

/** 我们的节点按 UIIR 顺序排列；用户自己加的节点跟在它原来前面那个节点后面。 */
function orderChildren(node, desiredNodes) {
  const desiredSet = new Set(desiredNodes);
  const anchors = [];
  let previous = null;
  for (const child of node.children.slice()) {
    if (desiredSet.has(child)) {
      previous = child;
    } else {
      anchors.push({ child, after: previous, managed: isManagedId(child._prefab?.fileId) });
    }
  }
  const final = [];
  const pushAnchored = (after) => {
    for (const item of anchors) if (item.after === after && !item.managed && !item.placed) { final.push(item.child); item.placed = true; }
  };
  pushAnchored(null);
  for (const child of desiredNodes) {
    final.push(child);
    pushAnchored(child);
  }
  for (const item of anchors) if (!item.placed) final.push(item.child);
  final.forEach((child, index) => {
    if (typeof child.setSiblingIndex === 'function') child.setSiblingIndex(index);
  });
}

/** 设计稿里已经删掉的节点：没有用户内容就删除，有用户内容就保留并提示。 */
function removeStaleNodes(context) {
  for (const [fileId, node] of context.managed) {
    if (context.used.has(fileId) || !node.isValid && node.isValid !== undefined) continue;
    if (!node.parent) continue;
    if (hasUserContent(node)) {
      context.counters.nodesKeptWithUserContent += 1;
      context.warnings.push(`节点“${node.name}”已从设计稿删除，但上面有你在 Cocos 里加的组件或子节点，已保留，请手动处理。`);
      continue;
    }
    node.removeFromParent();
    node.destroy();
    context.counters.nodesRemoved += 1;
  }
}

function hasUserContent(node) {
  let found = false;
  walk(node, (item) => {
    if (found) return;
    if (item !== node && !isManagedId(item._prefab?.fileId)) found = true;
    if ((item.components || []).some((comp) => !isManagedId(comp.__prefab?.fileId))) found = true;
  });
  return found;
}

// ---------- 组件 ----------

async function applySprite(context, node, fileId, plan, mapped) {
  const { cc, counters } = context;
  const sprite = ensureComponent(context, node, cc.Sprite, fileId, ROLES.sprite);
  counters.sprites += 1;
  const binding = plan.assetId ? context.assetBindings[plan.assetId] : null;
  if (!binding?.spriteFrameUuid) {
    context.warnings.push(`${mapped.id}: 没有可用的 SpriteFrame，Sprite 保留为空。`);
  } else {
    const frame = await loadCached(context, binding.spriteFrameUuid);
    if (frame) sprite.spriteFrame = frame;
    else context.warnings.push(`${mapped.id}: 加载 SpriteFrame ${binding.spriteFrameUuid} 失败。`);
  }
  // 尺寸跟节点走；九宫格用 SLICED
  if (cc.Sprite.SizeMode && 'sizeMode' in sprite) sprite.sizeMode = cc.Sprite.SizeMode.CUSTOM;
  if (cc.Sprite.Type && 'type' in sprite) sprite.type = plan.sliced ? cc.Sprite.Type.SLICED : cc.Sprite.Type.SIMPLE;
  if (plan.sliced) counters.slicedSprites += 1;
  // SpriteFrame 赋值后 Cocos 可能按图片尺寸改节点大小，这里改回设计稿尺寸
  const transform = node.getComponent(cc.UITransform);
  if (transform) transform.setContentSize(finiteOr(mapped.size?.width, 0), finiteOr(mapped.size?.height, 0));
}

async function applyLabel(context, node, fileId, plan, mapped) {
  const { cc, counters } = context;
  const previous = node.getComponent(cc.Label);
  const label = ensureComponent(context, node, cc.Label, fileId, ROLES.label);
  // 以设计稿的矩形对齐文字，复导时尊重已有 Label 的溢出设置。
  if (label !== previous && mapped.size?.width > 0 && mapped.size?.height > 0 && cc.Label.Overflow && 'overflow' in label) {
    label.overflow = cc.Label.Overflow.CLAMP;
  }
  counters.labels += 1;
  const style = plan.style || {};
  label.string = String(plan.text || '');
  if (Number.isFinite(style.fontSize) && style.fontSize > 0) label.fontSize = style.fontSize;
  const lineHeight = Number.isFinite(style.lineHeight) && style.lineHeight > 0
    ? style.lineHeight
    : Math.round((label.fontSize || 20) * 1.2);
  if ('lineHeight' in label) label.lineHeight = lineHeight;
  const color = parseColor(cc, style.color || '#ffffff');
  if (color) label.color = color;
  const horizontal = { left: 0, center: 1, right: 2 };
  const vertical = { top: 0, center: 1, bottom: 2 };
  if ('horizontalAlign' in label) label.horizontalAlign = horizontal[style.horizontalAlign] ?? 0;
  if ('verticalAlign' in label) label.verticalAlign = vertical[style.verticalAlign] ?? 1;
  if ('isBold' in label) label.isBold = Boolean(style.bold);
  if ('isItalic' in label) label.isItalic = Boolean(style.italic);

  const fontBinding = style.fontAssetId ? context.fontBindings[style.fontAssetId] : null;
  if (style.fontAssetId) {
    const font = fontBinding?.uuid ? await loadCached(context, fontBinding.uuid) : null;
    if (font) {
      label.useSystemFont = false;
      label.font = font;
      counters.bitmapFontLabels += 1;
    } else {
      context.warnings.push(`${mapped.id}: 位图字体未能加载，已改用系统字体。`);
      label.useSystemFont = true;
    }
  } else if ('useSystemFont' in label) {
    label.useSystemFont = true;
    if (label.font) label.font = null;
  }

  const outline = style.outline && !style.fontAssetId ? style.outline : null;
  if ('enableOutline' in label) {
    // 3.8 起描边内置在 Label 上
    label.enableOutline = Boolean(outline);
    if (outline) {
      const outlineColor = parseColor(cc, outline.color);
      if (outlineColor) label.outlineColor = outlineColor;
      label.outlineWidth = outline.width;
    }
    removeManagedComponent(node, fileId, ROLES.outline);
  } else if (outline && typeof cc.LabelOutline === 'function') {
    const comp = ensureComponent(context, node, cc.LabelOutline, fileId, ROLES.outline);
    const outlineColor = parseColor(cc, outline.color);
    if (outlineColor) comp.color = outlineColor;
    comp.width = outline.width;
  } else {
    removeManagedComponent(node, fileId, ROLES.outline);
  }

  // 投影：设计稿偏移 y 向下，Cocos 的 y 向上
  const shadow = style.shadow && !style.fontAssetId ? style.shadow : null;
  const shadowColor = shadow ? parseColor(cc, shadow.color) : null;
  const shadowOffset = shadow && typeof cc.Vec2 === 'function' ? new cc.Vec2(shadow.offsetX, -shadow.offsetY) : null;
  if ('enableShadow' in label) {
    label.enableShadow = Boolean(shadow);
    if (shadow) {
      if (shadowColor) label.shadowColor = shadowColor;
      if (shadowOffset) label.shadowOffset = shadowOffset;
      label.shadowBlur = shadow.blur;
    }
    removeManagedComponent(node, fileId, ROLES.shadow);
  } else if (shadow && typeof cc.LabelShadow === 'function') {
    const comp = ensureComponent(context, node, cc.LabelShadow, fileId, ROLES.shadow);
    if (shadowColor) comp.color = shadowColor;
    if (shadowOffset) comp.offset = shadowOffset;
    comp.blur = shadow.blur;
  } else {
    removeManagedComponent(node, fileId, ROLES.shadow);
  }
}

async function applyButton(context, node, fileId, plan, mapped, isNew) {
  const { cc, counters } = context;
  const button = ensureComponent(context, node, cc.Button, fileId, ROLES.button);
  counters.buttons += 1;
  const Transition = cc.Button.Transition || { NONE: 0, COLOR: 1, SPRITE: 2, SCALE: 3 };
  if ('target' in button) button.target = node;
  if (plan.transition === 'sprite') {
    button.transition = Transition.SPRITE;
    const normal = context.assetBindings[mapped.components?.find((item) => item.type === 'Sprite')?.assetId];
    if (normal?.spriteFrameUuid) button.normalSprite = await loadCached(context, normal.spriteFrameUuid);
    for (const role of ['pressed', 'hover', 'disabled']) {
      const binding = plan.states?.[role] ? context.assetBindings[plan.states[role]] : null;
      const frame = binding?.spriteFrameUuid ? await loadCached(context, binding.spriteFrameUuid) : null;
      button[`${role}Sprite`] = frame || null;
    }
    counters.spriteTransitions += 1;
  } else {
    button.transition = Transition.SCALE;
    if (isNew && 'zoomScale' in button) button.zoomScale = 0.9;
  }

  // 固定示例回调：挂 CocosUiActionLogger，保留用户自己加的其他点击事件
  let loggerReady = Boolean(node.components.find((comp) => comp.__prefab?.fileId === componentFileId(fileId, ROLES.logger)));
  if (!loggerReady) {
    try {
      const logger = node.addComponent(context.loggerClass || context.loggerClassName);
      setComponentFileId(cc, logger, componentFileId(fileId, ROLES.logger));
      loggerReady = true;
    } catch (error) {
      context.warnings.push(`${mapped.id}: 添加 ${context.loggerClassName} 失败：${error.message}`);
    }
  }
  if (typeof cc.EventHandler === 'function') {
    const handler = new cc.EventHandler();
    handler.target = node;
    handler.component = context.loggerClassName;
    handler.handler = 'onButtonClick';
    handler.customEventData = String(mapped.id || '');
    const others = (button.clickEvents || []).filter((item) => !(item && item.component === context.loggerClassName && item.handler === 'onButtonClick'));
    button.clickEvents = [handler, ...others];
    counters.eventHandlers += 1;
    if (loggerReady) context.buttonEvents.push({ node, button });
  }
}

// ---------- fileId 与组件工具 ----------

function nodeFileId(id) {
  return `${FILE_ID_PREFIX}${id}`;
}

function componentFileId(nodeFileIdValue, role) {
  return `${nodeFileIdValue}-${role}`;
}

function isManagedId(fileId) {
  return typeof fileId === 'string' && fileId.startsWith(FILE_ID_PREFIX);
}

function setNodeFileId(cc, node, root, fileId) {
  let info = node._prefab;
  if (!info) {
    info = new cc.Prefab._utils.PrefabInfo();
    node._prefab = info;
  }
  info.fileId = fileId;
  info.root = root;
}

function setComponentFileId(cc, comp, fileId) {
  if (!comp.__prefab) comp.__prefab = new cc.Prefab._utils.CompPrefabInfo();
  comp.__prefab.fileId = fileId;
}

function ensureComponent(context, node, Ctor, nodeFileIdValue, role) {
  const { cc } = context;
  const fileId = componentFileId(nodeFileIdValue, role);
  let comp = node.components.find((item) => item.__prefab?.fileId === fileId);
  if (!comp) {
    const existing = node.getComponent(Ctor);
    if (existing && !isManagedId(existing.__prefab?.fileId)) {
      // 同类组件已存在（例如 Cocos 自动加的 UITransform）：接管它
      comp = existing;
      if (role !== ROLES.transform) context.warnings.push(`节点“${node.name}”上已有 ${Ctor.name || role}，已接管为设计稿组件。`);
      context.counters.userComponentsPreserved = Math.max(0, context.counters.userComponentsPreserved - 1);
    } else {
      comp = node.addComponent(Ctor);
    }
  }
  setComponentFileId(cc, comp, fileId);
  return comp;
}

function removeManagedComponent(node, nodeFileIdValue, role) {
  const fileId = componentFileId(nodeFileIdValue, role);
  for (const comp of node.components.slice()) {
    if (comp.__prefab?.fileId !== fileId) continue;
    // destroy() 要等到帧末才真正移除，生成数据前必须立即移除
    if (typeof comp._destroyImmediate === 'function') comp._destroyImmediate();
    else {
      if (typeof node._removeComponent === 'function') node._removeComponent(comp);
      if (typeof comp.destroy === 'function') comp.destroy();
    }
  }
}

function walk(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

function generatePrefabData(cc, prefabManager, root) {
  let result = null;
  let attachedToScene = false;
  try {
    result = prefabManager.generatePrefabDataFromNode(root);
  } catch (_) {
    result = null;
  }
  if (!result?.prefabData) {
    // 部分版本只接受场景里节点的 uuid
    const scene = cc.director.getScene();
    if (!scene) throw new Error('当前没有打开的场景，无法生成 Prefab 数据。');
    scene.addChild(root);
    attachedToScene = true;
    result = prefabManager.generatePrefabDataFromNode(root.uuid);
  }
  if (!result?.prefabData) throw new Error('generatePrefabDataFromNode 没有返回数据。');
  return { data: result.prefabData, attachedToScene };
}

function loadAsset(cc, uuid) {
  return new Promise((resolve, reject) => {
    if (!uuid) {
      reject(new Error('缺少资源 uuid'));
      return;
    }
    cc.assetManager.loadAny(uuid, (error, asset) => (error ? reject(error) : resolve(asset)));
  });
}

async function loadCached(context, uuid) {
  if (context.assetCache.has(uuid)) return context.assetCache.get(uuid);
  let asset = null;
  try {
    asset = await loadAsset(context.cc, uuid);
  } catch (error) {
    context.warnings.push(`加载资源 ${uuid} 失败：${error.message || error}`);
  }
  context.assetCache.set(uuid, asset);
  return asset;
}

function finiteOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function colorToHex(color) {
  if (!color) return '#ffffffff';
  const part = (value) => Math.max(0, Math.min(255, Math.round(value ?? 255))).toString(16).padStart(2, '0');
  return `#${part(color.r)}${part(color.g)}${part(color.b)}${part(color.a)}`;
}

function parseColor(cc, value) {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(value));
  if (!match || typeof cc.Color !== 'function') return null;
  const hex = match[1];
  const alpha = match[2] ? parseInt(match[2], 16) : 255;
  return new cc.Color(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), alpha);
}

function resolveClass(cc, className) {
  for (const lookup of [() => cc?.js?.getClassByName?.(className), () => globalThis.js?.getClassByName?.(className), () => cc?.getClassByName?.(className)]) {
    try {
      const value = lookup();
      if (value) return value;
    } catch (_) {}
  }
  return null;
}

function emitButtonEventSmokeTest(cc, context) {
  if (context.buttonEvents.length === 0) return { status: 'skipped', reason: '项目没有可测试的 button 节点' };
  if (typeof cc.EventHandler?.emitEvents !== 'function') return { status: 'unavailable', reason: 'cc.EventHandler.emitEvents 不可用' };
  try {
    for (const item of context.buttonEvents) {
      cc.EventHandler.emitEvents(item.button.clickEvents.slice(0, 1), { target: item.node, currentTarget: item.node });
    }
    return { status: 'emitted', count: context.buttonEvents.length };
  } catch (error) {
    return { status: 'error', message: String(error?.message || error) };
  }
}

function jsonSafe(value) {
  if (value === undefined || value === null) return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    return { serializationError: error.message, type: typeof value };
  }
}

module.exports = { load, unload, methods, _internals: { nodeFileId, componentFileId, isManagedId, orderChildren } };
