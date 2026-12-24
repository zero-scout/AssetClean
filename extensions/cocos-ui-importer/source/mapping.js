'use strict';

/**
 * UIIR v1 使用左上角、x 向右、y 向下的绝对画布坐标。
 * 此模块不依赖 Cocos 全局对象，可直接在 Node 中测试。
 */

const NODE_KINDS = new Set(['container', 'image', 'text', 'button']);

function assertFiniteNumber(value, label) {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} 必须是有限数字`);
  }
}

function assertFrame(frame, label) {
  if (!frame || typeof frame !== 'object') {
    throw new TypeError(`${label}.frame 缺失`);
  }
  for (const key of ['x', 'y', 'width', 'height']) {
    assertFiniteNumber(frame[key], `${label}.frame.${key}`);
  }
  if (frame.width < 0 || frame.height < 0) {
    throw new RangeError(`${label}.frame 的宽高不能为负数`);
  }
}

function assertUiNode(node, label) {
  if (!node || typeof node !== 'object') {
    throw new TypeError(`${label} 必须是对象`);
  }
  if (!NODE_KINDS.has(node.kind)) {
    throw new TypeError(`${label}.kind 不受支持：${String(node.kind)}`);
  }
  if (typeof node.id !== 'string' || node.id.length === 0) {
    throw new TypeError(`${label}.id 必须是非空字符串`);
  }
  assertFrame(node.frame, label);
  if (!Array.isArray(node.children)) {
    throw new TypeError(`${label}.children 必须是数组`);
  }
}

function clampOpacity(opacity) {
  if (!Number.isFinite(opacity)) {
    return 1;
  }
  return Math.min(1, Math.max(0, opacity));
}

/**
 * 将 UIIR 的绝对 frame 转换为相对于 Cocos 画布中心的全局中心点。
 */
function toCocosGlobalCenter(frame, canvas) {
  assertFrame(frame, 'node');
  assertFrame({ x: 0, y: 0, width: canvas?.width, height: canvas?.height }, 'canvas');
  return {
    x: frame.x + frame.width / 2 - canvas.width / 2,
    y: canvas.height / 2 - frame.y - frame.height / 2,
    z: 0,
  };
}

function subtractPosition(childGlobal, parentGlobal) {
  return {
    x: childGlobal.x - parentGlobal.x,
    y: childGlobal.y - parentGlobal.y,
    z: 0,
  };
}

function componentPlanFor(node, assetById, warnings) {
  const base = [{ type: 'UITransform' }];
  const asset = node.assetId ? assetById.get(node.assetId) : undefined;

  if ((node.kind === 'image' || node.kind === 'button') && node.assetId && !asset) {
    warnings.push({
      code: 'MISSING_ASSET',
      nodeId: node.id,
      assetId: node.assetId,
      message: `节点 ${node.name || node.id} 引用了不存在的 assetId：${node.assetId}`,
    });
  }
  const sprite = () => ({
    type: 'Sprite',
    assetId: asset?.id || null,
    placeholder: !asset,
    sliced: Boolean(asset?.slice),
  });

  if (node.kind === 'image') {
    return base.concat([sprite()]);
  }
  if (node.kind === 'text') {
    return base.concat([{ type: 'Label', text: node.text || '', style: node.textStyle || null }]);
  }
  if (node.kind === 'button') {
    const components = base.slice();
    if (node.assetId) components.push(sprite());
    const states = {};
    for (const [key, role] of [['pressedAssetId', 'pressed'], ['hoverAssetId', 'hover'], ['disabledAssetId', 'disabled']]) {
      const stateId = node.buttonStates?.[key];
      if (!stateId) continue;
      if (assetById.has(stateId)) states[role] = stateId;
      else warnings.push({ code: 'MISSING_ASSET', nodeId: node.id, assetId: stateId, message: `按钮 ${node.name || node.id} 的 ${role} 状态图不存在：${stateId}` });
    }
    components.push({
      type: 'Button',
      transition: asset && Object.keys(states).length > 0 ? 'sprite' : 'scale',
      states,
      clickEvent: {
        component: 'CocosUiActionLogger',
        handler: 'onButtonClick',
        customEventData: node.id,
      },
    });
    if (node.text) {
      components.push({ type: 'Label', text: node.text, style: node.textStyle || null, role: 'button-label' });
    }
    return components;
  }
  return base;
}

/**
 * 将单个 UIIR 节点映射为与 Cocos 无关的创建计划。
 * parentGlobalCenter 必须来自父节点的绝对 UIIR frame，而不是父节点 localPosition。
 */
function mapNode(node, canvas, assetById, warnings, parentGlobalCenter = null, ancestry = new Set()) {
  assertUiNode(node, `node(${node?.id || 'unknown'})`);
  if (ancestry.has(node.id)) {
    throw new Error(`检测到循环节点引用：${node.id}`);
  }

  const globalCenter = toCocosGlobalCenter(node.frame, canvas);
  const localPosition = parentGlobalCenter
    ? subtractPosition(globalCenter, parentGlobalCenter)
    : globalCenter;
  const nextAncestry = new Set(ancestry);
  nextAncestry.add(node.id);

  return {
    id: node.id,
    name: node.name || node.id,
    kind: node.kind,
    globalCenter,
    localPosition,
    size: { width: node.frame.width, height: node.frame.height },
    anchor: { x: 0.5, y: 0.5 },
    active: node.visible !== false,
    opacity: clampOpacity(node.opacity),
    components: componentPlanFor(node, assetById, warnings),
    children: node.children.map((child) => mapNode(
      child,
      canvas,
      assetById,
      warnings,
      globalCenter,
      nextAncestry,
    )),
  };
}

function mapUiirProject(uiir) {
  if (!uiir || uiir.format !== 'cocos-ui-studio/uiir' || (uiir.version !== 1 && uiir.version !== 2)) {
    throw new TypeError('只支持 cocos-ui-studio/uiir v1/v2 项目');
  }
  if (!uiir.canvas || !Number.isFinite(uiir.canvas.width) || !Number.isFinite(uiir.canvas.height)) {
    throw new TypeError('UIIR canvas.width 和 canvas.height 必须存在');
  }
  if (!uiir.root || uiir.root.kind !== 'container') {
    throw new TypeError('UIIR root 必须是 container');
  }

  const assets = Array.isArray(uiir.assets) ? uiir.assets : [];
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  const warnings = [];
  const root = mapNode(uiir.root, uiir.canvas, assetById, warnings);

  return {
    projectName: uiir.name || 'untitled-ui',
    canvas: { width: uiir.canvas.width, height: uiir.canvas.height },
    root,
    warnings,
  };
}

module.exports = {
  mapUiirProject,
  toCocosGlobalCenter,
  subtractPosition,
};
