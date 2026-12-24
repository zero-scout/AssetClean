'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const sceneScript = require('../source/scene');
const { mapUiirProject } = require('../source/mapping');

// ---------- 最小 Cocos 模拟：节点、组件、fileId、实例化、生成 Prefab 数据 ----------

function createMockCocos() {
  let sequence = 0;
  class PrefabInfo { constructor() { this.fileId = ''; this.root = null; this.instance = null; } }
  class CompPrefabInfo { constructor() { this.fileId = ''; } }

  class Component {
    constructor() { this.node = null; this.__prefab = null; }
    _destroyImmediate() {
      if (this.node) this.node.components = this.node.components.filter((item) => item !== this);
      this.node = null;
    }
  }
  class UITransform extends Component {
    constructor() {
      super();
      this.width = 0;
      this.height = 0;
      this.anchorPoint = { x: 0.5, y: 0.5, set: (x, y) => { this.anchorPoint.x = x; this.anchorPoint.y = y; } };
    }
    setContentSize(width, height) { this.width = width; this.height = height; }
  }
  class Sprite extends Component { constructor() { super(); this.spriteFrame = null; this.type = 0; this.sizeMode = 1; } }
  Sprite.Type = { SIMPLE: 0, SLICED: 1 };
  Sprite.SizeMode = { CUSTOM: 0, TRIMMED: 1, RAW: 2 };
  class Label extends Component {
    constructor() {
      super();
      Object.assign(this, { string: '', fontSize: 40, lineHeight: 40, horizontalAlign: 1, verticalAlign: 1, isBold: false, isItalic: false, overflow: 0, useSystemFont: true, font: null, enableOutline: false, outlineColor: null, outlineWidth: 0, enableShadow: false, shadowColor: null, shadowOffset: null, shadowBlur: 0, color: null });
    }
  }
  Label.Overflow = { NONE: 0, CLAMP: 1, SHRINK: 2, RESIZE_HEIGHT: 3 };
  class Button extends Component {
    constructor() {
      super();
      Object.assign(this, { clickEvents: [], transition: 0, target: null, zoomScale: 1.2, normalSprite: null, pressedSprite: null, hoverSprite: null, disabledSprite: null });
    }
  }
  Button.Transition = { NONE: 0, COLOR: 1, SPRITE: 2, SCALE: 3 };
  class UIOpacity extends Component { constructor() { super(); this.opacity = 255; } }
  class Widget extends Component {}
  class CocosUiActionLogger extends Component { onButtonClick() { CocosUiActionLogger.clicks += 1; } }
  CocosUiActionLogger.clicks = 0;
  class EventHandler {
    static emitEvents(events) {
      for (const event of events) {
        const comp = event.target.components.find((item) => item.constructor.name === event.component);
        comp[event.handler]();
      }
    }
  }
  class Color { constructor(r, g, b, a) { Object.assign(this, { r, g, b, a }); } }
  class Vec2 { constructor(x, y) { Object.assign(this, { x, y }); } }
  const Layers = { Enum: { DEFAULT: 1 << 30, UI_2D: 1 << 25, UI_3D: 1 << 23 } };
  const types = { UITransform, Sprite, Label, Button, UIOpacity, Widget, CocosUiActionLogger };

  class Node {
    constructor(name) {
      this.name = name;
      this.uuid = `node-${++sequence}`;
      this.components = [];
      this.children = [];
      this.parent = null;
      this.active = true;
      this.position = { x: 0, y: 0, z: 0 };
      this._prefab = null;
      this.layer = Layers.Enum.DEFAULT;
    }
    addComponent(Type) {
      const Ctor = typeof Type === 'string' ? types[Type] : Type;
      if (!Ctor) throw new Error(`未知组件 ${Type}`);
      const renderers = [Sprite, Label];
      if (renderers.includes(Ctor) && this.components.some((item) => renderers.some((R) => item instanceof R))) {
        throw new Error('一个节点只能有一个渲染组件');
      }
      const comp = new Ctor();
      comp.node = this;
      this.components.push(comp);
      return comp;
    }
    getComponent(Ctor) { return this.components.find((item) => item instanceof Ctor) || null; }
    addChild(child) { child.parent = this; this.children.push(child); }
    removeFromParent() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter((item) => item !== this);
      this.parent = null;
    }
    setSiblingIndex(index) {
      const list = this.parent.children;
      list.splice(list.indexOf(this), 1);
      list.splice(index, 0, this);
    }
    setPosition(x, y, z) { this.position = { x, y, z }; }
    destroy() { this.destroyed = true; }
  }

  function cloneNode(node) {
    const copy = new Node(node.name);
    copy.active = node.active;
    copy.layer = node.layer;
    copy.position = { ...node.position };
    if (node._prefab) {
      copy._prefab = new PrefabInfo();
      copy._prefab.fileId = node._prefab.fileId;
      copy._prefab.instance = { fake: true };
    }
    for (const comp of node.components) {
      const next = new comp.constructor();
      for (const [key, value] of Object.entries(comp)) if (key !== 'node' && key !== '__prefab') next[key] = value;
      if (comp.__prefab) { next.__prefab = new CompPrefabInfo(); next.__prefab.fileId = comp.__prefab.fileId; }
      next.node = copy;
      copy.components.push(next);
    }
    for (const child of node.children) copy.addChild(cloneNode(child));
    return copy;
  }

  function serialize(node) {
    return {
      name: node.name,
      fileId: node._prefab?.fileId || null,
      active: node.active,
      layer: node.layer,
      position: node.position,
      comps: node.components.map((comp) => {
        const props = {};
        for (const [key, value] of Object.entries(comp)) {
          if (key === 'node' || key === '__prefab') continue;
          if (key === 'clickEvents') props[key] = value.map((event) => ({ component: event.component, handler: event.handler, customEventData: event.customEventData }));
          else if (value && typeof value === 'object' && value.uuid) props[key] = { uuid: value.uuid };
          else if (key === 'anchorPoint') props[key] = { x: value.x, y: value.y };
          else if (key === 'target') props[key] = value ? value.name : null;
          else props[key] = value;
        }
        return { type: comp.constructor.name, fileId: comp.__prefab?.fileId || null, props };
      }),
      children: node.children.map(serialize),
    };
  }

  function deserialize(data) {
    const node = new Node(data.name);
    node.active = data.active;
    node.layer = data.layer;
    node.position = data.position;
    if (data.fileId) { node._prefab = new PrefabInfo(); node._prefab.fileId = data.fileId; }
    for (const compData of data.comps) {
      const comp = new types[compData.type]();
      Object.assign(comp, compData.props);
      if (compData.type === 'UITransform') {
        const anchor = compData.props.anchorPoint;
        comp.anchorPoint = { x: anchor.x, y: anchor.y, set: (x, y) => { comp.anchorPoint.x = x; comp.anchorPoint.y = y; } };
      }
      if (compData.type === 'Button') comp.clickEvents = [];
      if (compData.fileId) { comp.__prefab = new CompPrefabInfo(); comp.__prefab.fileId = compData.fileId; }
      comp.node = node;
      node.components.push(comp);
    }
    for (const child of data.children) node.addChild(deserialize(child));
    return node;
  }

  const assets = new Map();
  const scene = new Node('Scene');
  const cc = {
    Node, Component, UITransform, Sprite, Label, Button, UIOpacity, Widget, EventHandler, Color, Vec2, Layers,
    Prefab: { _utils: { PrefabInfo, CompPrefabInfo } },
    instantiate: cloneNode,
    director: { getScene: () => scene },
    js: { getClassByName: (name) => types[name] || null },
    assetManager: {
      loadAny(uuid, callback) {
        if (assets.has(uuid)) callback(null, assets.get(uuid));
        else callback(new Error(`没有资源 ${uuid}`));
      },
    },
  };
  const cce = {
    Prefab: {
      generatePrefabDataFromNode(root) {
        return { prefabData: JSON.stringify(serialize(root)), clearedReference: {} };
      },
    },
  };
  return { cc, cce, assets, deserialize, types };
}

function withMock(mock, run) {
  const oldLoad = Module._load;
  const oldCce = globalThis.cce;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'cc') return mock.cc;
    return oldLoad.call(this, request, parent, isMain);
  };
  globalThis.cce = mock.cce;
  return Promise.resolve().then(run).finally(() => {
    Module._load = oldLoad;
    globalThis.cce = oldCce;
  });
}

// ---------- 测试数据 ----------

function node(id, name, kind, frame, extra = {}) {
  return { id, name, kind, frame, visible: true, opacity: 1, source: 'psd', children: [], ...extra };
}

function uiir(version) {
  const v2 = version === 'v2';
  const popupChildren = [
    node('panel', 'sp_panel', 'image', { x: 340, y: 160, width: 600, height: 400 }, { assetId: 'a_panel' }),
    node('title', 'title', 'text', { x: 520, y: 184, width: 240, height: 44 }, {
      text: v2 ? '七日签到' : '每日签到',
      textStyle: { fontSize: 36, color: '#ffe9a8', horizontalAlign: 'center', verticalAlign: 'center', outline: { color: '#6b3a00', width: 3 }, shadow: { color: '#bd8d00', offsetX: 2, offsetY: 3, blur: 0 } },
    }),
    node('coin', 'coin', 'image', { x: 460, y: 280, width: 64, height: 64 }, { assetId: 'a_coin' }),
  ];
  if (!v2) popupChildren.push(node('coin2', 'coin_2', 'image', { x: 756, y: 280, width: 64, height: 64 }, { assetId: 'a_coin' }));
  if (v2) popupChildren.push(node('icon_new', 'icon_new', 'image', { x: 756, y: 284, width: 56, height: 56 }, { assetId: 'a_coin' }));
  popupChildren.push(
    node('close', 'btn_close', 'button', { x: 900, y: 144, width: 56, height: 56 }, { assetId: 'a_close', buttonStates: { pressedAssetId: 'a_close_pressed' } }),
    node('gold', 'gold_num', 'text', { x: 560, y: 370, width: 160, height: 40 }, {
      text: 'x12345',
      textStyle: { fontSize: 28, lineHeight: 28, color: '#ffffff', fontAssetId: 'f_gold' },
    }),
  );
  return {
    format: 'cocos-ui-studio/uiir',
    version: 2,
    name: 'lobby_popup',
    canvas: { width: 1280, height: 720, backgroundColor: '#000000' },
    assets: [
      { id: 'a_panel', fileName: 'sp_panel.png', relativePath: 'assets/sp_panel.png', mimeType: 'image/png', width: 600, height: 400, source: 'psd', slice: { top: 24, right: 24, bottom: 24, left: 24 } },
      { id: 'a_coin', fileName: 'coin.png', relativePath: 'assets/coin.png', mimeType: 'image/png', source: 'psd' },
      { id: 'a_close', fileName: 'btn_close.png', relativePath: 'assets/btn_close.png', mimeType: 'image/png', source: 'psd' },
      { id: 'a_close_pressed', fileName: 'btn_close_pressed.png', relativePath: 'assets/btn_close_pressed.png', mimeType: 'image/png', source: 'psd' },
      { id: 'f_gold', fileName: 'gold.fnt', relativePath: 'assets/fonts/gold.fnt', mimeType: 'text/plain', source: 'psd', kind: 'bitmap-font', texturePath: 'assets/fonts/gold.png', fontSize: 28, lineHeight: 28 },
    ],
    root: node('root', 'lobby_popup', 'container', { x: 0, y: 0, width: 1280, height: 720 }, {
      children: [node('popup', 'popup', 'container', { x: 340, y: 144, width: 616, height: 416 }, { children: popupChildren })],
    }),
  };
}

const assetBindings = {
  a_panel: { spriteFrameUuid: 'sf-panel' },
  a_coin: { spriteFrameUuid: 'sf-coin' },
  a_close: { spriteFrameUuid: 'sf-close' },
  a_close_pressed: { spriteFrameUuid: 'sf-close-pressed' },
};
const fontBindings = { f_gold: { uuid: 'font-gold' } };

function findByFileId(tree, fileId) {
  if (tree.fileId === fileId) return tree;
  for (const child of tree.children) {
    const found = findByFileId(child, fileId);
    if (found) return found;
  }
  return null;
}

function comp(tree, type) {
  return tree.comps.find((item) => item.type === type);
}

test('首次生成：固定 fileId、九宫格、按钮状态图、描边、位图字体', async () => {
  const mock = createMockCocos();
  for (const uuid of ['sf-panel', 'sf-coin', 'sf-close', 'sf-close-pressed', 'font-gold']) mock.assets.set(uuid, { uuid });
  await withMock(mock, async () => {
    const mapped = mapUiirProject(uiir('v1'));
    const result = await sceneScript.methods.buildUiirPrefab({ mappedRoot: mapped.root, assetBindings, fontBindings, loggerClassName: 'CocosUiActionLogger' });
    assert.equal(result.mode, 'create');
    const tree = JSON.parse(result.prefabData);
    assert.equal(tree.fileId, 'cus-root');

    const panel = findByFileId(tree, 'cus-panel');
    assert.equal(comp(panel, 'Sprite').props.type, 1, '九宫格用 SLICED');
    assert.equal(comp(panel, 'Sprite').fileId, 'cus-panel-sprite');
    assert.deepEqual(comp(panel, 'Sprite').props.spriteFrame, { uuid: 'sf-panel' });

    const title = comp(findByFileId(tree, 'cus-title'), 'Label');
    assert.equal(title.props.string, '每日签到');
    assert.equal(title.props.overflow, mock.cc.Label.Overflow.CLAMP, '保留对齐使用的原始文本框');
    assert.equal(comp(findByFileId(tree, 'cus-title'), 'UITransform').props.width, 240);
    assert.equal(title.props.enableOutline, true);
    assert.equal(title.props.outlineWidth, 3);
    assert.equal(title.props.enableShadow, true);
    assert.deepEqual(title.props.shadowOffset, { x: 2, y: -3 }, '设计稿 y 向下，Cocos y 向上');
    assert.equal(tree.layer, 1 << 25, '节点在 UI_2D 层');
    assert.equal(findByFileId(tree, 'cus-gold').layer, 1 << 25);

    const close = comp(findByFileId(tree, 'cus-close'), 'Button');
    assert.equal(close.props.transition, 2, '有按下态时用 SPRITE 过渡');
    assert.deepEqual(close.props.pressedSprite, { uuid: 'sf-close-pressed' });
    assert.equal(close.props.clickEvents[0].handler, 'onButtonClick');
    assert.ok(findByFileId(tree, 'cus-close').comps.some((item) => item.type === 'CocosUiActionLogger' && item.fileId === 'cus-close-logger'));

    const gold = comp(findByFileId(tree, 'cus-gold'), 'Label');
    assert.equal(gold.props.overflow, mock.cc.Label.Overflow.CLAMP);
    assert.equal(gold.props.useSystemFont, false);
    assert.deepEqual(gold.props.font, { uuid: 'font-gold' });

    assert.equal(result.counters.nodesCreated, 8);
    assert.equal(result.buttonEventSmokeTest.status, 'emitted');
  });
});

test('再次导入：fileId 不变，保留用户组件和用户节点，删除与新增节点', async () => {
  const mock = createMockCocos();
  for (const uuid of ['sf-panel', 'sf-coin', 'sf-close', 'sf-close-pressed', 'font-gold']) mock.assets.set(uuid, { uuid });
  await withMock(mock, async () => {
    const first = await sceneScript.methods.buildUiirPrefab({ mappedRoot: mapUiirProject(uiir('v1')).root, assetBindings, fontBindings });

    // 模拟用户在 Cocos 中为标题设置 SHRINK，给 coin 加 Widget，在 popup 下加自有节点
    const saved = mock.deserialize(JSON.parse(first.prefabData));
    saved.children[0].children.find((item) => item.name === 'title').getComponent(mock.cc.Label).overflow = mock.cc.Label.Overflow.SHRINK;
    const coin = saved.children[0].children.find((item) => item.name === 'coin');
    const widget = coin.addComponent(mock.types.Widget);
    widget.__prefab = { fileId: 'user-widget' };
    const userNode = new mock.cc.Node('my_effect');
    userNode._prefab = { fileId: 'user-node' };
    const popup = saved.children[0];
    popup.addChild(userNode);
    userNode.setSiblingIndex(popup.children.indexOf(coin) + 1);
    mock.assets.set('prefab-uuid', { data: saved });

    const second = await sceneScript.methods.buildUiirPrefab({
      mappedRoot: mapUiirProject(uiir('v2')).root, assetBindings, fontBindings, existingPrefabUuid: 'prefab-uuid',
    });
    assert.equal(second.mode, 'update');
    const tree = JSON.parse(second.prefabData);
    assert.equal(tree.fileId, 'cus-root');
    assert.equal(comp(findByFileId(tree, 'cus-title'), 'Label').props.string, '七日签到');
    assert.equal(comp(findByFileId(tree, 'cus-title'), 'Label').props.overflow, mock.cc.Label.Overflow.SHRINK);
    assert.equal(findByFileId(tree, 'cus-coin2'), null, '设计稿删掉的节点被移除');
    assert.ok(findByFileId(tree, 'cus-icon_new'), '新节点被创建');
    const coinTree = findByFileId(tree, 'cus-coin');
    assert.ok(coinTree.comps.some((item) => item.type === 'Widget' && item.fileId === 'user-widget'), '用户组件保留');
    const popupTree = findByFileId(tree, 'cus-popup');
    const names = popupTree.children.map((item) => item.name);
    assert.ok(names.includes('my_effect'), '用户节点保留');
    assert.equal(names.indexOf('my_effect'), names.indexOf('coin') + 1, '用户节点留在原来的位置');
    assert.equal(second.counters.nodesRemoved, 1);
    assert.equal(second.counters.nodesCreated, 1);
    assert.equal(second.counters.userNodesPreserved, 1);
  });
});

test('删除的节点上有用户内容时保留并提示', async () => {
  const mock = createMockCocos();
  for (const uuid of ['sf-panel', 'sf-coin', 'sf-close', 'sf-close-pressed', 'font-gold']) mock.assets.set(uuid, { uuid });
  await withMock(mock, async () => {
    const first = await sceneScript.methods.buildUiirPrefab({ mappedRoot: mapUiirProject(uiir('v1')).root, assetBindings, fontBindings });
    const saved = mock.deserialize(JSON.parse(first.prefabData));
    const coin2 = saved.children[0].children.find((item) => item.name === 'coin_2');
    coin2.addComponent(mock.types.Widget).__prefab = { fileId: 'user-widget-2' };
    mock.assets.set('prefab-uuid', { data: saved });
    const second = await sceneScript.methods.buildUiirPrefab({
      mappedRoot: mapUiirProject(uiir('v2')).root, assetBindings, fontBindings, existingPrefabUuid: 'prefab-uuid',
    });
    const tree = JSON.parse(second.prefabData);
    assert.ok(findByFileId(tree, 'cus-coin2'));
    assert.equal(second.counters.nodesKeptWithUserContent, 1);
    assert.ok(second.warnings.some((warning) => warning.includes('coin_2')));
  });
});

test('inspectPrefab 识别是否本工具生成', async () => {
  const mock = createMockCocos();
  const ours = new mock.cc.Node('a');
  ours._prefab = { fileId: 'cus-root' };
  const theirs = new mock.cc.Node('b');
  theirs._prefab = { fileId: 'abcDEF123' };
  mock.assets.set('ours', { data: ours });
  mock.assets.set('theirs', { data: theirs });
  await withMock(mock, async () => {
    assert.equal((await sceneScript.methods.inspectPrefab({ uuid: 'ours' })).ours, true);
    assert.equal((await sceneScript.methods.inspectPrefab({ uuid: 'theirs' })).ours, false);
  });
});

test('后台生成任务：start 立即返回，poll 拿到结果，取完即清理', async () => {
  const mock = createMockCocos();
  for (const uuid of ['sf-panel', 'sf-coin', 'sf-close', 'sf-close-pressed', 'font-gold']) mock.assets.set(uuid, { uuid });
  await withMock(mock, async () => {
    const { jobId } = sceneScript.methods.startBuildUiirPrefab({ mappedRoot: mapUiirProject(uiir('v1')).root, assetBindings, fontBindings });
    assert.ok(jobId);
    let polled = sceneScript.methods.pollBuildUiirPrefab(jobId);
    for (let index = 0; index < 50 && !polled.done; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      polled = sceneScript.methods.pollBuildUiirPrefab(jobId);
    }
    assert.equal(polled.done, true);
    assert.equal(JSON.parse(polled.result.prefabData).fileId, 'cus-root');
    assert.throws(() => sceneScript.methods.pollBuildUiirPrefab(jobId), /没有这个生成任务/);
  });
});
