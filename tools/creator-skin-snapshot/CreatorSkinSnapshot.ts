// Creator 3.x 浏览器开发预览专用。没有网络请求、资源写回或定时采集。
// 复制到自己的测试工程，挂到 Canvas 或目标 UI 节点。只有点击按钮时才读取本帧。
import { _decorator, Component, Node, UITransform, UIOpacity, Sprite, Label, Vec3 } from "cc";
import { BUILD, DEV, EDITOR, PREVIEW } from "cc/env";

const { ccclass } = _decorator;
const available = () => DEV && PREVIEW && !BUILD && !EDITOR && typeof document !== "undefined";
const encoder = () => new TextEncoder();
type Rect = { x: number; y: number; width: number; height: number };
type Source = { id: string; frame: string; texture: string; area: Rect; width: number; height: number };
type Entry = { path: string; data: Uint8Array };
type Picture = { uuid: string; url: string; file: string; width: number; height: number; ext: ".png" };
type Layer = {
  name: string; layerPath: string; fileId: null; depth: number; hasChildren: boolean;
  active: boolean; opacity: number; rect: Rect; sprite?: object; label?: object;
};

// Only STORE, only generated ASCII paths. The PNG streams are already compressed.
// Writing ZIP here keeps the downloaded preview component usable without npm or a CDN.
function zip(files: Entry[]) {
  const tables = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
    tables[i] = c;
  }
  const body: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0, total = 0;
  for (const { path, data } of files) {
    const name = encoder().encode(path);
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ tables[(crc ^ data[i]) & 255];
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(12, 33, true); // 1980-01-01
    local.setUint32(14, ~crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    central.setUint32(42, offset, true);
    body.push(local.buffer, name.buffer, data.slice().buffer);
    directory.push(central.buffer, name.buffer);
    total += 46 + name.length;
    offset += 30 + name.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, total, true);
  end.setUint32(16, offset, true);
  return new Blob([...body, ...directory, end.buffer], { type: "application/zip" });
}

function hex(c: { r: number; g: number; b: number; a: number }) {
  return "#" + [c.r, c.g, c.b, c.a].map((n) => ("0" + (n & 255).toString(16)).slice(-2)).join("");
}
function safeName(name: string) {
  return (name || "Node").replace(/[\\/\x00-\x1f]/g, "_").slice(0, 180) || "Node";
}
function fits(w: number, h: number) {
  return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0
    && w <= 8192 && h <= 8192 && w * h <= 16 * 1024 * 1024;
}

// getBoundingBoxToWorld includes descendants. Project the four corners of this
// node alone into the root's local coordinates, including both anchor points.
function bounds(ui: UITransform, origin: UITransform): Rect {
  const x = -ui.anchorX * ui.width, y = -ui.anchorY * ui.height;
  const corners = [[x, y], [x + ui.width, y], [x, y + ui.height], [x + ui.width, y + ui.height]];
  const points = corners.map(([a, b]) => origin.convertToNodeSpaceAR(ui.convertToWorldSpaceAR(new Vec3(a, b, 0))));
  const xs = points.map((p) => p.x + origin.anchorX * origin.width);
  const ys = points.map((p) => (1 - origin.anchorY) * origin.height - p.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { x: round(left), y: round(top), width: round(Math.max(...xs) - left), height: round(Math.max(...ys) - top) };
}

// Copy the selected frame now, before yielding to the next animation frame.
// Never fetch a URL, read a GPU buffer or include unrelated regions of an atlas.
function copyRegion(data: CanvasImageSource, r: Rect) {
  const canvas = document.createElement("canvas");
  canvas.width = r.width;
  canvas.height = r.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法使用浏览器画布");
  ctx.drawImage(data, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
  // A tainted canvas throws here. This snapshot simply omits that sprite.
  ctx.getImageData(0, 0, 1, 1);
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
}

/** 只在自己的浏览器开发预览中显式调用。所有几何和像素在第一次 await 前冻结。 */
export async function captureSkinSnapshot(root: Node) {
  if (!available()) throw new Error("仅在 Creator 浏览器开发预览中提供采集。");
  const origin = root.getComponent(UITransform);
  if (!origin || !fits(Math.round(origin.width), Math.round(origin.height))) {
    throw new Error("请将采集组件挂在有尺寸的 Canvas 或 UI 节点上。");
  }
  const canvas = { width: Math.round(origin.width), height: Math.round(origin.height) };
  const warnings: string[] = [];
  const nodes: Layer[] = [];
  const images: Picture[] = [];
  const sources: Source[] = [];
  const captures: Promise<Blob | null>[] = [];
  const frames = new Map<object, Picture>();
  const seen = new Set<string>();
  let pixels = 0, framePixels = 0, rendered = 0;
  const warn = (s: string) => { if (warnings.length < 8192) warnings.push(s.slice(0, 4096)); };

  function picture(sprite: Sprite, path: string) {
    const frame = sprite.spriteFrame;
    if (!frame) { warn(path + " 没有可用帧，资源可能还在加载。"); return; }
    if (frame.rotated) { warn(path + " 是旋转图集帧，跳过以免绑定错误。"); return; }
    const texture = frame.texture;
    const r = frame.rect;
    const original = frame.originalSize;
    if (!texture || !r || !original || !fits(r.width, r.height) || !fits(original.width, original.height)
      || !Number.isInteger(r.x) || !Number.isInteger(r.y) || r.x < 0 || r.y < 0
      || r.x + r.width > texture.width || r.y + r.height > texture.height) {
      warn(path + " 帧区域无效、超限或纹理尚未加载。");
      return;
    }
    const left = Math.round((original.width - r.width) / 2 + frame.offset.x);
    const top = Math.round((original.height - r.height) / 2 - frame.offset.y);
    if (!(left >= 0 && top >= 0 && left + r.width <= original.width && top + r.height <= original.height)) {
      warn(path + " 帧偏移超出原图范围，已跳过。");
      return;
    }
    let pic = frames.get(frame);
    if (!pic) {
      if (images.length >= 1024 || pixels + r.width * r.height > 24 * 1024 * 1024
        || framePixels + original.width * original.height > 64 * 1024 * 1024) {
        throw new Error("当前界面的纹理过多，请对更小的 UI 子树采集。");
      }
      const id = "frame-" + ("0000" + (images.length + 1)).slice(-4);
      const area = { x: r.x, y: r.y, width: r.width, height: r.height };
      try {
        const image = (texture as { image?: { data?: unknown } }).image;
        if (!image || !image.data) throw new Error("未保留图片");
        captures.push(copyRegion(image.data as CanvasImageSource, area));
      } catch {
        warn(path + " 纹理不可读，可能是动态图集、压缩纹理、跨域限制或资源未就绪。");
        return;
      }
      pic = { uuid: id, url: "runtime/" + id + ".png", file: "images/" + id + ".png", ext: ".png", width: r.width, height: r.height };
      frames.set(frame, pic);
      pixels += r.width * r.height;
      framePixels += original.width * original.height;
      images.push(pic);
      sources.push({ id, frame: String(frame.uuid || ""), texture: String(texture.uuid || ""), area,
        width: texture.width, height: texture.height });
    }
    if (sprite.type > 1) warn(path + " 平铺或填充仅按普通贴图预览。");
    if (sprite.customMaterial) warn(path + " 的自定义材质效果未采集。");
    return {
      frameUuid: pic.uuid, imageUuid: pic.uuid, frameName: safeName(frame.name || pic.uuid),
      rect: { x: 0, y: 0, width: pic.width, height: pic.height }, rotated: false,
      originalSize: { width: original.width, height: original.height },
      offset: { x: frame.offset.x, y: frame.offset.y },
      insets: { left: frame.insetLeft || 0, top: frame.insetTop || 0, right: frame.insetRight || 0, bottom: frame.insetBottom || 0 },
      type: sprite.type === Sprite.Type.SLICED ? "sliced" : "simple", trim: sprite.trim !== false, color: hex(sprite.color),
    };
  }

  function visit(node: Node, parent: string, depth: number) {
    if (depth > 128 || nodes.length >= 8192) throw new Error("层级过深或节点过多，请缩小采集范围。");
    const label = node.getComponent(Label);
    const sprite = node.getComponent(Sprite);
    const ui = node.getComponent(UITransform);
    const name = safeName(node.name);
    const hasChildren = node.children.length > 0;
    let key = name, group = parent + key, idx = 1;
    // Reserve siblings against both the group and its own drawable layer.
    while (seen.has(group)) { key = name + "#" + (++idx); group = parent + key; }
    seen.add(group);
    const path = hasChildren ? group + "/" + key : group;
    seen.add(path);
    if (path.length > 4000) throw new Error("节点路径过长，请改用更小的子树。");
    const opacity = node.getComponent(UIOpacity);
    const entry: Layer = {
      layerPath: path, name, depth, hasChildren, fileId: null,
      active: node.active && (depth !== 0 || node.activeInHierarchy),
      opacity: opacity && opacity.enabled ? opacity.opacity / 255 : 1,
      rect: ui ? bounds(ui, origin!) : { x: 0, y: 0, width: 0, height: 0 },
    };
    nodes.push(entry);
    if (node.getComponent("cc.Graphics")) warn(path + " 的 Graphics 矢量绘制未采集。");
    if (node.getComponent("cc.Mask")) warn(path + " 的遮罩或裁剪未采集，子节点可能超出范围。");
    if (node.getComponent("cc.ParticleSystem2D")) warn(path + " 的粒子特效未采集。");
    if (node.angle || node.scale.x < 0 || node.scale.y < 0) warn(path + " 含旋转或翻转，按外接矩形近似。");
    if (ui && sprite && sprite.enabled) {
      const w = Math.max(1, Math.round(entry.rect.width)), h = Math.max(1, Math.round(entry.rect.height));
      const layer = picture(sprite, path);
      if (layer) {
        const source = !layer.trim && layer.type !== "sliced" ? layer.originalSize : layer.rect;
        rendered += Math.max(w * h, source.width * source.height);
        if (!fits(w, h) || rendered > 64 * 1024 * 1024) throw new Error("预览像素过多，请缩小采集范围。");
        entry.sprite = layer;
      }
    } else if (ui && label && label.enabled) {
      entry.label = { text: String(label.string || "").slice(0, 65536), fontSize: label.fontSize,
        color: hex(label.color), align: ["left", "center", "right"][label.horizontalAlign] || "left" };
    }
    for (const child of node.children) visit(child, group + "/", depth + 1);
  }

  visit(root, "", 0);
  const template = {
    format: "cocos-ui-studio/skin-template", version: 1, source: "snapshot",
    prefab: { uuid: "runtime", name: safeName(root.name), url: "runtime/current-frame" },
    canvas, nodes, images, sources, warnings,
  };
  if (!images.length) warn("当前帧没有可读贴图，只能查看节点与文字。请等资源加载完毕再试，或另选贴图目录。");
  const json = encoder().encode(JSON.stringify(template));
  if (json.length > 8 * 1024 * 1024) throw new Error("清单过大，请缩小采集范围。");
  const files: Entry[] = [{ path: "template.json", data: json }];
  for (let i = 0; i < images.length; i++) {
    const png = await captures[i];
    if (!png || png.size >= 64 * 1024 * 1024) throw new Error("无法编码 " + images[i].file + "，请缩小采集范围。");
    files.push({ path: images[i].file, data: new Uint8Array(await png.arrayBuffer()) });
  }
  return { blob: zip(files), template };
}

@ccclass("CreatorSkinSnapshot")
export class CreatorSkinSnapshot extends Component {
  private action: HTMLButtonElement | null = null;

  onEnable() {
    if (!available() || this.action) return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "采集当前界面 · 本地 ZIP";
    Object.assign(button.style, { position: "fixed", right: "12px", top: "12px", padding: "8px 12px", zIndex: "2147483646" });
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        const { blob, template } = await captureSkinSnapshot(this.node);
        if (this.action !== button) return;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "skin-snapshot.zip";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 15000);
        button.textContent = "再次采集 · 上次 " + template.images.length + " 张图，" + template.warnings.length + " 条提示";
      } catch (error) {
        button.textContent = (error instanceof Error ? error.message : "采集失败") + " · 重试";
      } finally {
        button.disabled = false;
      }
    };
    this.action = button;
    document.body.appendChild(button);
  }

  onDisable() {
    if (this.action) {
      this.action.onclick = null;
      this.action.remove();
      this.action = null;
    }
  }
}
