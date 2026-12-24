import {
  UIIR_FORMAT,
  UIIR_VERSION,
  type NodeKind,
  type UiAsset,
  type UiButtonStates,
  type UiNode,
  type UiProject,
  type UiSlice,
  type UiTextStyle,
} from "@cocos-ui-studio/uiir";
import { deterministicUuid36, safeEngineName, sha256Hex } from "./hash";
import { normalizeImportedUiir } from "./normalize";

export type Cocos2UuidOverride = {
  textureUuid: string;
  spriteFrameUuid: string;
  fontUuid?: string;
};

export type Cocos2SerializeOptions = {
  existingPrefabJson?: string;
  prefabUuid?: string;
  uuidOverrides?: Record<string, Cocos2UuidOverride>;
};

export type Cocos2AssetMeta = {
  assetId: string;
  relativePath: string;
  metaJson: string;
  textureUuid: string;
  spriteFrameUuid: string;
  fontUuid?: string;
};

export type Cocos2SerializeResult = {
  prefabJson: string;
  prefabMetaJson: string;
  prefabUuid: string;
  assetMetas: Cocos2AssetMeta[];
  warnings: string[];
};

export type CocosMetaInfo = {
  relativePath: string;
  assetId?: string;
  fileName?: string;
  width?: number;
  height?: number;
  slice?: UiSlice;
  kind?: "image" | "bitmap-font";
  fontSize?: number;
};

export type CocosParseResult = {
  uiir: UiProject;
  detectedVersion: "2.x" | "3.x";
  referencedUuids: string[];
  assetUuids: Map<string, string>;
  warnings: string[];
};

type RawObj = Record<string, unknown>;

function hexToCcColor(hex: string | undefined, alpha = 255): { __type__: string; r: number; g: number; b: number; a: number } {
  const raw = String(hex || "#ffffff").trim();
  let r = 255;
  let g = 255;
  let b = 255;
  let a = alpha;
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(raw);
  if (m) {
    const body = m[1]!;
    if (body.length === 3) {
      r = parseInt(body[0]! + body[0]!, 16);
      g = parseInt(body[1]! + body[1]!, 16);
      b = parseInt(body[2]! + body[2]!, 16);
    } else {
      r = parseInt(body.slice(0, 2), 16);
      g = parseInt(body.slice(2, 4), 16);
      b = parseInt(body.slice(4, 6), 16);
      if (body.length === 8) a = parseInt(body.slice(6, 8), 16);
    }
  }
  return { __type__: "cc.Color", r, g, b, a };
}

function ccColorToHex(color: unknown): string {
  if (!color || typeof color !== "object") return "#ffffff";
  const c = color as RawObj;
  const h = (n: unknown) => Math.max(0, Math.min(255, Math.round(Number(n ?? 255)))).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function fileStem(path: string): string {
  const base = path.split("/").pop() || "sprite";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function buildSpriteMetaJson(asset: UiAsset, textureUuid: string, spriteFrameUuid: string): string {
  const width = Math.max(1, Math.round(asset.width ?? 100));
  const height = Math.max(1, Math.round(asset.height ?? 100));
  const stem = fileStem(asset.relativePath);
  const slice = asset.slice ?? { top: 0, right: 0, bottom: 0, left: 0 };
  return `${JSON.stringify(
    {
      ver: "2.3.7",
      uuid: textureUuid,
      importer: "texture",
      type: "sprite",
      wrapMode: "clamp",
      filterMode: "bilinear",
      premultiplyAlpha: false,
      genMipmaps: false,
      packable: true,
      width,
      height,
      platformSettings: {},
      subMetas: {
        [stem]: {
          ver: "1.0.6",
          uuid: spriteFrameUuid,
          importer: "sprite-frame",
          rawTextureUuid: textureUuid,
          trimType: "none",
          trimThreshold: 1,
          rotated: false,
          offsetX: 0,
          offsetY: 0,
          trimX: 0,
          trimY: 0,
          width,
          height,
          rawWidth: width,
          rawHeight: height,
          borderTop: Math.round(slice.top),
          borderBottom: Math.round(slice.bottom),
          borderLeft: Math.round(slice.left),
          borderRight: Math.round(slice.right),
        },
      },
    },
    null,
    2,
  )}\n`;
}

function buildBitmapFontMetaJson(fontUuid: string, textureFrameUuid: string, fontSize: number): string {
  return `${JSON.stringify(
    {
      ver: "2.1.0",
      uuid: fontUuid,
      importer: "bitmap-font",
      textureUuid: textureFrameUuid,
      fontSize: Math.max(8, Math.round(fontSize || 32)),
      subMetas: {},
    },
    null,
    2,
  )}\n`;
}

function isIdRef(val: unknown): val is { __id__: number } {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && typeof (val as RawObj).__id__ === "number");
}

function getManagedNodeId(oldArr: RawObj[], nodeObj: RawObj): string | null {
  if (!isIdRef(nodeObj._prefab)) return null;
  const info = oldArr[nodeObj._prefab.__id__];
  const fileId = typeof info?.fileId === "string" ? info.fileId : "";
  if (fileId.startsWith("cus-")) return fileId.slice(4);
  return null;
}

export function serializeCocos2Prefab(uiir: UiProject, options: Cocos2SerializeOptions = {}): Cocos2SerializeResult {
  const warnings: string[] = [];
  const safeName = safeEngineName(uiir.name, "AssetCleanUI");
  const prefabUuid = options.prefabUuid ?? deterministicUuid36("assetclean-c2-prefab", `${safeName}:${uiir.root.id}`);

  // Build deterministic UUIDs + .meta files for every asset (scoped by safeName so distinct panels never collide in AssetDB)
  const assetById = new Map<string, UiAsset>();
  const assetMetas: Cocos2AssetMeta[] = [];
  const spriteFrameUuidByAssetId = new Map<string, string>();
  const fontUuidByAssetId = new Map<string, string>();

  for (const asset of uiir.assets) {
    assetById.set(asset.id, asset);
    const ov = options.uuidOverrides?.[asset.id];
    const kind = asset.kind ?? "image";
    if (kind === "bitmap-font") {
      const fontUuid = ov?.fontUuid ?? deterministicUuid36("assetclean-c2-fnt", `${safeName}:${asset.id}`);
      // 防御性保护（AUDIT-P1-16）：位图字体图集 textureUuid 不得与字体 .fnt 的 fontUuid 碰撞
      const safeTexOverride = ov?.textureUuid && ov.textureUuid !== fontUuid ? ov.textureUuid : undefined;
      const safeFrameOverride = ov?.spriteFrameUuid && ov.spriteFrameUuid !== fontUuid ? ov.spriteFrameUuid : undefined;
      const texUuid = safeTexOverride ?? deterministicUuid36("assetclean-c2-tex", `${safeName}:${asset.id}:tex`);
      const frameUuid = safeFrameOverride ?? deterministicUuid36("assetclean-c2-sf", `${safeName}:${asset.id}:tex`);
      fontUuidByAssetId.set(asset.id, fontUuid);
      if (asset.texturePath) {
        assetMetas.push({
          assetId: asset.id,
          relativePath: asset.texturePath,
          metaJson: buildSpriteMetaJson({ ...asset, relativePath: asset.texturePath }, texUuid, frameUuid),
          textureUuid: texUuid,
          spriteFrameUuid: frameUuid,
        });
      }
      assetMetas.push({
        assetId: asset.id,
        relativePath: asset.relativePath,
        metaJson: buildBitmapFontMetaJson(fontUuid, frameUuid, asset.fontSize ?? 32),
        textureUuid: texUuid,
        spriteFrameUuid: frameUuid,
        fontUuid,
      });
    } else {
      const texUuid = ov?.textureUuid ?? deterministicUuid36("assetclean-c2-tex", `${safeName}:${asset.id}`);
      const frameUuid = ov?.spriteFrameUuid ?? deterministicUuid36("assetclean-c2-sf", `${safeName}:${asset.id}`);
      spriteFrameUuidByAssetId.set(asset.id, frameUuid);
      assetMetas.push({
        assetId: asset.id,
        relativePath: asset.relativePath,
        metaJson: buildSpriteMetaJson(asset, texUuid, frameUuid),
        textureUuid: texUuid,
        spriteFrameUuid: frameUuid,
      });
    }
  }

  // Parse existing prefab for incremental merge if provided
  let existingArr: RawObj[] = [];
  const existingUserComponentsByCusId = new Map<string, number[]>();
  const existingUserChildrenByCusId = new Map<string, number[]>();
  const existingLabelOverflow = new Map<string, number>();

  if (options.existingPrefabJson) {
    try {
      const parsed = JSON.parse(options.existingPrefabJson);
      if (Array.isArray(parsed)) {
        existingArr = parsed as RawObj[];
        for (let i = 0; i < existingArr.length; i += 1) {
          const obj = existingArr[i];
          if (!obj || obj.__type__ !== "cc.Node") continue;
          const cusId = getManagedNodeId(existingArr, obj);
          if (!cusId) continue;

          if (Array.isArray(obj._components)) {
            const userComps: number[] = [];
            for (const ref of obj._components) {
              if (!isIdRef(ref)) continue;
              const comp = existingArr[ref.__id__];
              const cid = typeof comp?._id === "string" ? comp._id : "";
              if (comp?.__type__ === "cc.Label" && cid.startsWith("cus-") && (comp._N$overflow === 2 || comp._N$overflow === 3)) {
                existingLabelOverflow.set(cusId, comp._N$overflow);
              }
              if (!cid.startsWith("cus-")) userComps.push(ref.__id__);
            }
            if (userComps.length > 0) existingUserComponentsByCusId.set(cusId, userComps);
          }

          if (Array.isArray(obj._children)) {
            const userKids: number[] = [];
            for (const ref of obj._children) {
              if (!isIdRef(ref)) continue;
              const childNode = existingArr[ref.__id__];
              if (childNode && childNode.__type__ === "cc.Node" && !getManagedNodeId(existingArr, childNode)) {
                userKids.push(ref.__id__);
              }
            }
            if (userKids.length > 0) existingUserChildrenByCusId.set(cusId, userKids);
          }
        }
      }
    } catch {
      warnings.push("现有 Cocos 2.x Prefab 解析失败，已按全新结构生成");
    }
  }

  // Emit new flat object pool
  const out: RawObj[] = [];
  const alloc = (obj: RawObj): number => {
    out.push(obj);
    return out.length - 1;
  };

  // Reserve index 0 for cc.Prefab root descriptor
  alloc({
    __type__: "cc.Prefab",
    _name: safeName,
    _objFlags: 0,
    _native: "",
    data: { __id__: 1 },
    optimizationPolicy: 0,
    asyncLoadAssets: false,
    readonly: false,
  });

  // Helper to clone arbitrary preserved user objects/subtrees with remapped internal ids
  const cloneUserValue = (val: unknown, oldToNew: Map<number, number>): unknown => {
    if (isIdRef(val)) {
      if (oldToNew.has(val.__id__)) return { __id__: oldToNew.get(val.__id__)! };
      const target = existingArr[val.__id__];
      if (!target) return null;
      if (target.__type__ === "cc.Node" && getManagedNodeId(existingArr, target)) return null;
      const newIdx = alloc({});
      oldToNew.set(val.__id__, newIdx);
      out[newIdx] = cloneObj(target, oldToNew);
      return { __id__: newIdx };
    }
    if (Array.isArray(val)) return val.map((item) => cloneUserValue(item, oldToNew));
    if (val && typeof val === "object") {
      const res: RawObj = {};
      for (const [k, v] of Object.entries(val as RawObj)) {
        res[k] = cloneUserValue(v, oldToNew);
      }
      return res;
    }
    return val;
  };

  const cloneObj = (src: RawObj, oldToNew: Map<number, number>): RawObj => {
    const res: RawObj = {};
    for (const [k, v] of Object.entries(src)) {
      res[k] = cloneUserValue(v, oldToNew);
    }
    return res;
  };

  const cloneUserComponent = (oldCompIdx: number, newOwnerIdx: number): number => {
    const oldToNew = new Map<number, number>();
    const newCompIdx = alloc({});
    oldToNew.set(oldCompIdx, newCompIdx);
    const cloned = cloneObj(existingArr[oldCompIdx] ?? {}, oldToNew);
    cloned.node = { __id__: newOwnerIdx };
    out[newCompIdx] = cloned;
    return newCompIdx;
  };

  const cloneUserNodeSubtree = (oldNodeIdx: number, newParentIdx: number, newRootIdx: number): number => {
    const oldToNew = new Map<number, number>();
    const newNodeIdx = alloc({});
    oldToNew.set(oldNodeIdx, newNodeIdx);
    const cloned = cloneObj(existingArr[oldNodeIdx] ?? {}, oldToNew);
    cloned._parent = { __id__: newParentIdx };
    if (isIdRef(cloned._prefab)) {
      const infoObj = out[cloned._prefab.__id__];
      if (infoObj) {
        infoObj.root = { __id__: newRootIdx };
        infoObj.asset = { __uuid__: prefabUuid };
      }
    }
    out[newNodeIdx] = cloned;
    return newNodeIdx;
  };

  const canvasW = uiir.canvas.width || 1280;
  const canvasH = uiir.canvas.height || 720;

  const globalCenterOf = (node: UiNode) => ({
    x: node.frame.x + node.frame.width / 2 - canvasW / 2,
    y: canvasH / 2 - node.frame.y - node.frame.height / 2,
  });

  const buildNode = (node: UiNode, parentIdx: number | null, parentGlobal: { x: number; y: number } | null): number => {
    const nodeIdx = alloc({});
    const gCenter = globalCenterOf(node);
    const localX = parentGlobal ? gCenter.x - parentGlobal.x : 0;
    const localY = parentGlobal ? gCenter.y - parentGlobal.y : 0;

    const compRefs: Array<{ __id__: number }> = [];
    const childRefs: Array<{ __id__: number }> = [];
    const roleId = (role: string) => `cus-${node.id}-${role}`;

    const asset = node.assetId ? assetById.get(node.assetId) : undefined;
    const sfUuid = node.assetId ? spriteFrameUuidByAssetId.get(node.assetId) : undefined;
    const addSprite = () => {
      const compIdx = alloc({
        __type__: "cc.Sprite",
        _name: "",
        _objFlags: 0,
        node: { __id__: nodeIdx },
        _enabled: true,
        _materials: [{ __uuid__: "eca5d2f2-8ef6-41c2-bbe6-f9c79d09c432" }],
        _srcBlendFactor: 770,
        _dstBlendFactor: 771,
        _spriteFrame: sfUuid ? { __uuid__: sfUuid } : null,
        _type: asset?.slice ? 1 : 0,
        _sizeMode: 0,
        _fillType: 0,
        _fillCenter: { __type__: "cc.Vec2", x: 0, y: 0 },
        _fillStart: 0,
        _fillRange: 0,
        _isTrimmedMode: true,
        _atlas: null,
        _id: roleId("sprite"),
      });
      compRefs.push({ __id__: compIdx });
    };

    const addLabel = (targetIdx: number, textVal: string, style: UiTextStyle | undefined, roleSuffix = "label", fileSuffix = "") => {
      const hMap = { left: 0, center: 1, right: 2 } as const;
      const vMap = { top: 0, center: 1, bottom: 2 } as const;
      const fontUuid = style?.fontAssetId ? fontUuidByAssetId.get(style.fontAssetId) : undefined;
      const compIdx = alloc({
        __type__: "cc.Label",
        _name: "",
        _objFlags: 0,
        node: { __id__: targetIdx },
        _enabled: true,
        _materials: [{ __uuid__: "eca5d2f2-8ef6-41c2-bbe6-f9c79d09c432" }],
        _srcBlendFactor: 770,
        _dstBlendFactor: 771,
        _string: textVal,
        _N$string: textVal,
        _fontSize: Math.max(8, Math.round(style?.fontSize ?? 24)),
        _lineHeight: Math.max(10, Math.round(style?.lineHeight ?? Math.round((style?.fontSize ?? 24) * 1.2))),
        _enableWrapText: true,
        _N$file: fontUuid ? { __uuid__: fontUuid } : null,
        _isSystemFontUsed: !fontUuid,
        _spacingX: 0,
        _batchAsBitmap: false,
        _styleFlags: (style?.bold ? 1 : 0) | (style?.italic ? 2 : 0),
        _underlineHeight: 0,
        _N$horizontalAlign: style?.horizontalAlign ? hMap[style.horizontalAlign] : 1,
        _N$verticalAlign: style?.verticalAlign ? vMap[style.verticalAlign] : 1,
        _N$fontFamily: style?.fontFamily || "Arial",
        // NONE sizes to glyphs and moves aligned text. Keep explicit SHRINK / RESIZE_HEIGHT on reimport.
        _N$overflow: existingLabelOverflow.get(node.id + fileSuffix) ?? (node.frame.width > 0 && node.frame.height > 0 ? 1 : 0),
        _N$cacheMode: 0,
        _id: `cus-${node.id}${fileSuffix}-${roleSuffix}`,
      });
      const refs = [compIdx];
      if (style?.outline && style.outline.width > 0) {
        const outlineIdx = alloc({
          __type__: "cc.LabelOutline",
          _name: "",
          _objFlags: 0,
          node: { __id__: targetIdx },
          _enabled: true,
          _color: hexToCcColor(style.outline.color, 255),
          _width: style.outline.width,
          _id: `cus-${node.id}${fileSuffix}-outline`,
        });
        refs.push(outlineIdx);
      }
      if (style?.shadow) {
        const shadowIdx = alloc({
          __type__: "cc.LabelShadow",
          _name: "",
          _objFlags: 0,
          node: { __id__: targetIdx },
          _enabled: true,
          _color: hexToCcColor(style.shadow.color, 255),
          _offset: { __type__: "cc.Vec2", x: style.shadow.offsetX, y: -style.shadow.offsetY },
          _blur: style.shadow.blur,
          _id: `cus-${node.id}${fileSuffix}-shadow`,
        });
        refs.push(shadowIdx);
      }
      return refs;
    };

    if (node.kind === "image") {
      addSprite();
    } else if (node.kind === "text") {
      for (const id of addLabel(nodeIdx, node.text ?? "", node.textStyle)) compRefs.push({ __id__: id });
    } else if (node.kind === "button") {
      if (node.assetId) addSprite();
      const states = node.buttonStates;
      const pressedSf = states?.pressedAssetId ? spriteFrameUuidByAssetId.get(states.pressedAssetId) : undefined;
      const hoverSf = states?.hoverAssetId ? spriteFrameUuidByAssetId.get(states.hoverAssetId) : undefined;
      const disabledSf = states?.disabledAssetId ? spriteFrameUuidByAssetId.get(states.disabledAssetId) : undefined;
      const hasSpriteStates = Boolean(pressedSf || hoverSf || disabledSf);
      const btnIdx = alloc({
        __type__: "cc.Button",
        _name: "",
        _objFlags: 0,
        node: { __id__: nodeIdx },
        _enabled: true,
        transition: sfUuid && hasSpriteStates ? 2 : 3,
        pressedColor: { __type__: "cc.Color", r: 211, g: 211, b: 211, a: 255 },
        hoverColor: { __type__: "cc.Color", r: 255, g: 255, b: 255, a: 255 },
        disabledColor: { __type__: "cc.Color", r: 124, g: 124, b: 124, a: 200 },
        duration: 0.1,
        zoomScale: 0.96,
        clickEvents: [],
        _N$interactable: true,
        _N$enableAutoGrayEffect: false,
        _N$transition: sfUuid && hasSpriteStates ? 2 : 3,
        _N$normalColor: { __type__: "cc.Color", r: 255, g: 255, b: 255, a: 255 },
        _N$target: { __id__: nodeIdx },
        _N$normalSprite: sfUuid ? { __uuid__: sfUuid } : null,
        _N$pressedSprite: pressedSf ? { __uuid__: pressedSf } : null,
        _N$hoverSprite: hoverSf ? { __uuid__: hoverSf } : null,
        _N$disabledSprite: disabledSf ? { __uuid__: disabledSf } : null,
        _id: roleId("button"),
      });
      compRefs.push({ __id__: btnIdx });

      // Child Label node for button caption if non-empty
      if (node.text) {
        const lblNodeIdx = alloc({});
        const lblCompRefs = addLabel(lblNodeIdx, node.text, node.textStyle, "label", "-btnlbl").map((id) => ({ __id__: id }));
        const lblPrefabInfoIdx = alloc({
          __type__: "cc.PrefabInfo",
          root: { __id__: 1 },
          asset: { __uuid__: prefabUuid },
          fileId: `cus-${node.id}-btnlbl`,
          sync: false,
        });
        out[lblNodeIdx] = {
          __type__: "cc.Node",
          _name: "Label",
          _objFlags: 0,
          _parent: { __id__: nodeIdx },
          _children: [],
          _active: true,
          _components: lblCompRefs,
          _prefab: { __id__: lblPrefabInfoIdx },
          _opacity: 255,
          _color: hexToCcColor(node.textStyle?.color, 255),
          _contentSize: { __type__: "cc.Size", width: node.frame.width, height: node.frame.height },
          _anchorPoint: { __type__: "cc.Vec2", x: 0.5, y: 0.5 },
          _trs: { __type__: "TypedArray", ctor: "Float64Array", array: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] },
          _eulerAngles: { __type__: "cc.Vec3", x: 0, y: 0, z: 0 },
          _is3DNode: false,
          groupIndex: 0,
          _id: "",
        };
        childRefs.push({ __id__: lblNodeIdx });
      }
    }

    // Re-attach user-added components (such as custom game scripts)
    const preservedComps = existingUserComponentsByCusId.get(node.id) ?? [];
    for (const oldCompIdx of preservedComps) {
      compRefs.push({ __id__: cloneUserComponent(oldCompIdx, nodeIdx) });
    }

    for (const child of node.children) {
      childRefs.push({ __id__: buildNode(child, nodeIdx, gCenter) });
    }

    // Re-attach user-added child nodes under this node
    const preservedChildren = existingUserChildrenByCusId.get(node.id) ?? [];
    for (const oldChildIdx of preservedChildren) {
      childRefs.push({ __id__: cloneUserNodeSubtree(oldChildIdx, nodeIdx, 1) });
    }

    const prefabInfoIdx = alloc({
      __type__: "cc.PrefabInfo",
      root: { __id__: 1 },
      asset: { __uuid__: prefabUuid },
      fileId: `cus-${node.id}`,
      sync: false,
    });

    out[nodeIdx] = {
      __type__: "cc.Node",
      _name: node.name || node.id,
      _objFlags: 0,
      _parent: parentIdx !== null ? { __id__: parentIdx } : null,
      _children: childRefs,
      _active: node.visible !== false,
      _components: compRefs,
      _prefab: { __id__: prefabInfoIdx },
      _opacity: Math.max(0, Math.min(255, Math.round((node.opacity ?? 1) * 255))),
      _color: node.kind === "text" ? hexToCcColor(node.textStyle?.color, 255) : { __type__: "cc.Color", r: 255, g: 255, b: 255, a: 255 },
      _contentSize: { __type__: "cc.Size", width: node.frame.width, height: node.frame.height },
      _anchorPoint: { __type__: "cc.Vec2", x: 0.5, y: 0.5 },
      _trs: { __type__: "TypedArray", ctor: "Float64Array", array: [localX, localY, 0, 0, 0, 0, 1, 1, 1, 1] },
      _eulerAngles: { __type__: "cc.Vec3", x: 0, y: 0, z: 0 },
      _is3DNode: false,
      groupIndex: 0,
      _id: "",
    };

    return nodeIdx;
  };

  buildNode(uiir.root, null, null);

  const prefabMetaJson = `${JSON.stringify({ ver: "1.2.1", uuid: prefabUuid, optimizationPolicy: "AUTO", asyncLoadAssets: false, readonly: false, subMetas: {} }, null, 2)}\n`;

  return {
    prefabJson: `${JSON.stringify(out, null, 2)}\n`,
    prefabMetaJson,
    prefabUuid,
    assetMetas,
    warnings,
  };
}

/** Parses both Cocos Creator 2.x (`_trs` + `cc.Node._contentSize`) and 3.x (`_lpos` + `cc.UITransform`) `.prefab` files into UIIR v2. */
export function parseCocosPrefabToUiir(
  prefabJson: string,
  metasByUuid: Map<string, CocosMetaInfo> = new Map(),
): CocosParseResult {
  const warnings: string[] = [];
  let arr: RawObj[];
  try {
    const parsed = JSON.parse(prefabJson);
    if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("not array");
    arr = parsed as RawObj[];
  } catch {
    throw new Error("Cocos Prefab JSON 格式无效");
  }

  const rootRef = arr[0]?.data;
  const rootIdx = isIdRef(rootRef) ? rootRef.__id__ : arr.findIndex((item) => item?.__type__ === "cc.Node");
  if (rootIdx < 0 || !arr[rootIdx]) throw new Error("Cocos Prefab 缺少根 cc.Node");

  const detectedVersion: "2.x" | "3.x" = arr.some((item) => item?.__type__ === "cc.UITransform" || item?.__type__ === "cc.UIOpacity")
    ? "3.x"
    : "2.x";

  const referencedUuids = new Set<string>();
  const assetUuids = new Map<string, string>();
  const assetsById = new Map<string, UiAsset>();

  const registerAsset = (uuid: string | undefined, sliceOverride?: UiSlice): string | undefined => {
    if (!uuid) return undefined;
    referencedUuids.add(uuid);
    const info = metasByUuid.get(uuid);
    const relativePath = info?.relativePath ?? `assets/${uuid}.png`;
    const assetId = info?.assetId ?? `asset_${sha256Hex(`${uuid}:${relativePath}`).slice(0, 10)}`;
    if (!assetsById.has(assetId)) {
      assetUuids.set(assetId, uuid);
      assetsById.set(assetId, {
        id: assetId,
        fileName: info?.fileName ?? (relativePath.split("/").pop() || `${assetId}.png`),
        relativePath,
        mimeType: info?.kind === "bitmap-font" ? "text/plain" : "image/png",
        source: "manual",
        ...(info?.kind === "bitmap-font" ? { kind: "bitmap-font" as const, fontSize: info.fontSize ?? 32 } : {}),
        ...(info?.width !== undefined ? { width: info.width } : {}),
        ...(info?.height !== undefined ? { height: info.height } : {}),
        ...(sliceOverride ?? info?.slice ? { slice: sliceOverride ?? info?.slice } : {}),
      });
    }
    return assetId;
  };

  const getComponents = (ccNode: RawObj): RawObj[] =>
    (Array.isArray(ccNode._components) ? ccNode._components : [])
      .map((ref) => (isIdRef(ref) ? arr[ref.__id__] : undefined))
      .filter((x): x is RawObj => Boolean(x));

  const getSize = (ccNode: RawObj, comps: RawObj[], fallbackW = 100, fallbackH = 100) => {
    const uiTr = comps.find((c) => c.__type__ === "cc.UITransform");
    const sizeObj = (uiTr?._contentSize ?? ccNode._contentSize) as RawObj | undefined;
    return {
      width: Number(sizeObj?.width ?? fallbackW),
      height: Number(sizeObj?.height ?? fallbackH),
    };
  };

  const getAnchor = (ccNode: RawObj, comps: RawObj[]): { x: number; y: number } => {
    const uiTr = comps.find((c) => c.__type__ === "cc.UITransform");
    const ap = (uiTr?._anchorPoint ?? ccNode._anchorPoint) as RawObj | undefined;
    const x = Number(ap?.x);
    const y = Number(ap?.y);
    return {
      x: Number.isFinite(x) ? x : 0.5,
      y: Number.isFinite(y) ? y : 0.5,
    };
  };

  const getLocalPos = (ccNode: RawObj): { x: number; y: number } => {
    if (ccNode._lpos && typeof ccNode._lpos === "object") {
      const p = ccNode._lpos as RawObj;
      return { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
    }
    const trs = ccNode._trs as RawObj | undefined;
    if (trs && Array.isArray(trs.array) && trs.array.length >= 2) {
      return { x: Number(trs.array[0] ?? 0), y: Number(trs.array[1] ?? 0) };
    }
    const pos = ccNode._position as RawObj | undefined;
    if (pos) return { x: Number(pos.x ?? 0), y: Number(pos.y ?? 0) };
    return { x: 0, y: 0 };
  };

  const getOpacity = (ccNode: RawObj, comps: RawObj[]): number => {
    const uiOp = comps.find((c) => c.__type__ === "cc.UIOpacity");
    if (uiOp && typeof uiOp._opacity === "number") return Math.max(0, Math.min(1, uiOp._opacity / 255));
    if (typeof ccNode._opacity === "number") return Math.max(0, Math.min(1, ccNode._opacity / 255));
    return 1;
  };

  const rootCcNode = arr[rootIdx]!;
  const rootComps = getComponents(rootCcNode);
  const rootSize = getSize(rootCcNode, rootComps, 1280, 720);
  const canvasW = rootSize.width > 0 ? rootSize.width : 1280;
  const canvasH = rootSize.height > 0 ? rootSize.height : 720;

  const extractUuid = (val: unknown): string | undefined =>
    val && typeof val === "object" && typeof (val as RawObj).__uuid__ === "string" ? String((val as RawObj).__uuid__) : undefined;

  const convertNode = (nodeIdx: number, parentAnchor: { x: number; y: number } | null): UiNode => {
    const ccNode = arr[nodeIdx]!;
    const comps = getComponents(ccNode);
    const size = getSize(ccNode, comps, parentAnchor === null ? canvasW : 100, parentAnchor === null ? canvasH : 100);
    const anchor = getAnchor(ccNode, comps);
    const localPos = parentAnchor === null ? { x: 0, y: 0 } : getLocalPos(ccNode);
    // Cocos 节点坐标以父节点锚点为原点，结合自身 anchorPoint 换算左上角像素坐标（AUDIT-P1-17）
    const anchorGlobal = parentAnchor
      ? { x: parentAnchor.x + localPos.x, y: parentAnchor.y + localPos.y }
      : { x: (anchor.x - 0.5) * canvasW, y: (anchor.y - 0.5) * canvasH };
    const frameX = parentAnchor === null ? 0 : canvasW / 2 + anchorGlobal.x - anchor.x * size.width;
    const frameY = parentAnchor === null ? 0 : canvasH / 2 - anchorGlobal.y - (1 - anchor.y) * size.height;

    const prefabInfo = isIdRef(ccNode._prefab) ? arr[ccNode._prefab.__id__] : undefined;
    const rawFileId = typeof prefabInfo?.fileId === "string" ? prefabInfo.fileId : "";
    const id = rawFileId.startsWith("cus-") ? rawFileId.slice(4) : `node_${sha256Hex(`${nodeIdx}:${ccNode._name ?? ""}`).slice(0, 10)}`;

    const spriteComp = comps.find((c) => c.__type__ === "cc.Sprite");
    const labelComp = comps.find((c) => c.__type__ === "cc.Label");
    const outlineComp = comps.find((c) => c.__type__ === "cc.LabelOutline");
    const buttonComp = comps.find((c) => c.__type__ === "cc.Button");

    let kind: NodeKind = "container";
    let assetId: string | undefined;
    let text: string | undefined;
    let textStyle: UiTextStyle | undefined;
    let buttonStates: UiButtonStates | undefined;
    let skipButtonLabelIdx: number | null = null;

    if (buttonComp) {
      kind = "button";
      const sfUuid = extractUuid(spriteComp?._spriteFrame) ?? extractUuid(buttonComp._normalSprite ?? buttonComp._N$normalSprite);
      assetId = registerAsset(sfUuid);
      const pId = registerAsset(extractUuid(buttonComp._pressedSprite ?? buttonComp._N$pressedSprite));
      const hId = registerAsset(extractUuid(buttonComp._hoverSprite ?? buttonComp._N$hoverSprite));
      const dId = registerAsset(extractUuid(buttonComp._disabledSprite ?? buttonComp._N$disabledSprite));
      if (pId || hId || dId) {
        buttonStates = {
          ...(pId ? { pressedAssetId: pId } : {}),
          ...(hId ? { hoverAssetId: hId } : {}),
          ...(dId ? { disabledAssetId: dId } : {}),
        };
      }
      if (labelComp) {
        text = String(labelComp._string ?? labelComp._N$string ?? "");
        const fontId = registerAsset(extractUuid(labelComp._font ?? labelComp._N$file));
        const flags = Number(labelComp._styleFlags ?? 0);
        textStyle = {
          fontSize: Number(labelComp._fontSize ?? 24),
          color: ccColorToHex(labelComp._color ?? ccNode._color),
          ...(fontId ? { fontAssetId: fontId } : {}),
          ...(flags & 1 ? { bold: true } : {}),
          ...(flags & 2 ? { italic: true } : {}),
        };
      } else if (Array.isArray(ccNode._children)) {
        // Inspect child synthetic cus-*-btnlbl node if present
        for (const cref of ccNode._children) {
          if (!isIdRef(cref)) continue;
          const kNode = arr[cref.__id__];
          if (!kNode) continue;
          const kInfo = isIdRef(kNode._prefab) ? arr[kNode._prefab.__id__] : undefined;
          const kFileId = typeof kInfo?.fileId === "string" ? kInfo.fileId : "";
          const kLabel = getComponents(kNode).find((c) => c.__type__ === "cc.Label");
          if (kLabel && kFileId.endsWith("-btnlbl")) {
            skipButtonLabelIdx = cref.__id__;
            text = String(kLabel._string ?? kLabel._N$string ?? "");
            const fontId = registerAsset(extractUuid(kLabel._font ?? kLabel._N$file));
            textStyle = {
              fontSize: Number(kLabel._fontSize ?? 24),
              color: ccColorToHex(kLabel._color ?? kNode._color),
              ...(fontId ? { fontAssetId: fontId } : {}),
              horizontalAlign: "center",
              verticalAlign: "center",
            };
            break;
          }
        }
      }
    } else if (labelComp) {
      kind = "text";
      text = String(labelComp._string ?? labelComp._N$string ?? "");
      const hVal = Number(labelComp._horizontalAlign ?? labelComp._N$horizontalAlign ?? 1);
      const vVal = Number(labelComp._verticalAlign ?? labelComp._N$verticalAlign ?? 1);
      const fontId = registerAsset(extractUuid(labelComp._font ?? labelComp._N$file));
      const flags = Number(labelComp._styleFlags ?? 0);
      const outlineWidth = Number(outlineComp?._width ?? 0);
      textStyle = {
        fontSize: Number(labelComp._fontSize ?? 24),
        color: ccColorToHex(labelComp._color ?? ccNode._color),
        horizontalAlign: (["left", "center", "right"] as const)[hVal] ?? "center",
        verticalAlign: (["top", "center", "bottom"] as const)[vVal] ?? "center",
        ...(fontId ? { fontAssetId: fontId } : {}),
        ...(flags & 1 || labelComp._isBold ? { bold: true } : {}),
        ...(flags & 2 || labelComp._isItalic ? { italic: true } : {}),
        ...(outlineWidth > 0 ? { outline: { color: ccColorToHex(outlineComp?._color), width: outlineWidth } } : {}),
      };
    } else if (spriteComp) {
      kind = "image";
      assetId = registerAsset(extractUuid(spriteComp._spriteFrame));
    }

    const childNodes: UiNode[] = [];
    if (Array.isArray(ccNode._children)) {
      for (const ref of ccNode._children) {
        if (!isIdRef(ref) || ref.__id__ === skipButtonLabelIdx) continue;
        if (arr[ref.__id__]?.__type__ === "cc.Node") {
          childNodes.push(convertNode(ref.__id__, anchorGlobal));
        }
      }
    }

    return {
      id,
      name: String(ccNode._name || id),
      kind,
      frame: { x: frameX, y: frameY, width: size.width, height: size.height },
      visible: ccNode._active !== false,
      opacity: getOpacity(ccNode, comps),
      source: "manual",
      ...(assetId ? { assetId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(textStyle ? { textStyle } : {}),
      ...(buttonStates ? { buttonStates } : {}),
      children: childNodes,
    };
  };

  const root = convertNode(rootIdx, null);
  const projectName = String(arr[0]?._name || root.name || "CocosPrefab");
  const uiir = normalizeImportedUiir({
    format: UIIR_FORMAT,
    version: UIIR_VERSION,
    name: projectName,
    canvas: { width: canvasW, height: canvasH, backgroundColor: "#1f2937" },
    assets: [...assetsById.values()],
    root,
  });

  return {
    uiir,
    detectedVersion,
    referencedUuids: [...referencedUuids],
    assetUuids,
    warnings,
  };
}
