import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 as zlibCrc32, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writePsd, type Layer, type Psd } from "ag-psd";
import JSZip from "jszip";
import {
  convertPsd,
  convertPsdBytes,
  decodePng,
  encodePng,
  encodePngFast,
  encodePngStored,
  maxDifference,
  readPngSize,
  sha256Hex,
  type Rgba,
} from "@cocos-ui-studio/psd-import";
import { assertValidProject, deserializeProject, type UiAsset, type UiProject } from "@cocos-ui-studio/uiir";
import * as accountApi from "../src/account/api";
import * as cloudApi from "../src/cloud/api";
import { uploadLocalProject } from "../src/cloud/sync";
import {
  buildCocos2ZipBlob,
  buildGodotZipBlob,
  buildUnityZipBlob,
  buildUnrealZipBlob,
} from "../src/engines/bundles";
import { serializeCocos2Prefab } from "../src/engines/cocos2x";
import { buildFairyGuiZipBlob, serializeFairyGuiPackage } from "../src/engines/fairygui";
import { serializeGodotScene } from "../src/engines/godot4";
import { serializeUnityPrefab } from "../src/engines/unity";
import { serializeUnrealUmg } from "../src/engines/unreal";
import { toUiProject, type StudioAsset, type StudioProject } from "../src/model";
import {
  enqueuePendingPngs,
  flushPendingPngs,
  getActivePngWorkerCount,
  peekEncodedPngHash,
  resetPendingPngPool,
} from "../src/pending-png";
import { buildProjectZipBlob } from "../src/project-package";
import { importPsd } from "../src/psd-import";
import * as storageMod from "../src/workbench/storage";

const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PSD_IMPORT_ROOT = resolve(STUDIO_ROOT, "../../packages/psd-import");

function sha256Node(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeRealisticUiArt(width: number, height: number, seed: number, style: "bg" | "panel" | "button" | "icon"): Rgba {
  const data = new Uint8Array(width * height * 4);
  let s = ((seed + 1) * 2654435761) >>> 0;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const marginX = style === "bg" ? 0 : Math.floor(width * 0.06);
  const marginY = style === "bg" ? 0 : Math.floor(height * 0.06);
  const x0 = marginX;
  const x1 = width - marginX;
  const y0 = marginY;
  const y1 = height - marginY;

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const p = (y * width + x) * 4;
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const noise = ((s >>> 24) & 31) - 16;
      const border = x - x0 < 5 || x1 - 1 - x < 5 || y - y0 < 5 || y1 - 1 - y < 5;

      let r = 0;
      let g = 0;
      let b = 0;
      if (style === "bg") {
        const dx = (x - cx) / Math.max(1, cx);
        const dy = (y - cy) / Math.max(1, cy);
        const rad = Math.hypot(dx, dy);
        const wave = ((x ^ y) & 15) * 2;
        r = 35 + (1 - Math.min(1, rad)) * 130 + wave + noise;
        g = 48 + (y / Math.max(1, height)) * 115 + (wave >> 1) + noise;
        b = 75 + (1 - Math.min(1, rad * 0.8)) * 140 + noise;
      } else if (style === "panel") {
        const vy = (y - y0) / Math.max(1, y1 - y0);
        const stripe = (x * 3 + y * 5) % 29 < 3 ? 18 : 0;
        r = border ? 225 : 42 + vy * 95 + stripe + noise * 0.8;
        g = border ? 188 : 54 + vy * 110 + stripe + noise * 0.8;
        b = border ? 110 : 88 + (1 - vy) * 90 + noise * 0.8;
      } else if (style === "button") {
        const vy = (y - y0) / Math.max(1, y1 - y0);
        const gloss = vy < 0.45 ? 45 : 0;
        r = border ? 245 : 210 - vy * 70 + gloss + (noise >> 1);
        g = border ? 205 : 130 - vy * 45 + gloss + (noise >> 1);
        b = border ? 95 : 45 + vy * 30 + (noise >> 1);
      } else {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        const rad = Math.min(x1 - x0, y1 - y0) * 0.46;
        if (dist > rad) continue;
        const ring = Math.abs(dist - rad * 0.72) < 4;
        const cross = Math.abs(dx) < 5 || Math.abs(dy) < 5;
        r = ring ? 250 : cross ? 240 : 60 + ((seed * 37) & 127) + noise;
        g = ring ? 220 : cross ? 190 : 80 + ((seed * 73) & 127) + noise;
        b = ring ? 120 : cross ? 100 : 120 + ((seed * 19) & 127) + noise;
      }
      data[p] = r < 0 ? 0 : r > 255 ? 255 : r | 0;
      data[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0;
      data[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
      data[p + 3] = 255;
    }
  }
  return { width, height, data };
}

function makeMixedUiArt(width: number, height: number, variant: number): Rgba {
  const styles = ["bg", "panel", "button", "icon"] as const;
  return makeRealisticUiArt(width, height, variant, styles[variant % styles.length]!);
}

function toImageDataLike(img: Rgba): { width: number; height: number; data: Uint8ClampedArray } {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

function assertValidPngChunksAndZlib(bytes: Uint8Array, expectedWidth: number, expectedHeight: number): void {
  expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(readPngSize(bytes)).toEqual({ width: expectedWidth, height: expectedHeight });

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  const idatParts: Uint8Array[] = [];
  let sawIhdr = false;
  let sawIend = false;
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    const typeAndData = bytes.subarray(offset + 4, offset + 8 + length);
    const storedCrc = view.getUint32(offset + 8 + length);
    const expectedCrc = zlibCrc32(typeAndData) >>> 0;
    expect(storedCrc).toBe(expectedCrc);
    if (type === "IHDR") sawIhdr = true;
    if (type === "IDAT") idatParts.push(bytes.subarray(offset + 8, offset + 8 + length));
    if (type === "IEND") {
      sawIend = true;
      expect(offset + 12).toBe(bytes.length);
      break;
    }
    offset += 12 + length;
  }
  expect(sawIhdr).toBe(true);
  expect(sawIend).toBe(true);
  expect(idatParts.length).toBeGreaterThan(0);

  const combined = Buffer.concat(idatParts);
  const inflated = inflateSync(combined);
  expect(inflated.length).toBe((expectedWidth * 4 + 1) * expectedHeight);
}

function buildRichPsdFixture(): Psd {
  const bg = makeMixedUiArt(160, 100, 0);
  const panel = makeMixedUiArt(80, 64, 1);
  const coin = makeMixedUiArt(32, 32, 2);
  const btnNormal = makeMixedUiArt(72, 36, 1);
  const btnPressed = makeMixedUiArt(72, 36, 4);
  const shine = makeMixedUiArt(80, 44, 5);
  const glyph0 = makeMixedUiArt(16, 22, 3);
  const glyph1 = makeMixedUiArt(14, 22, 6);
  const maskImg = {
    width: 32,
    height: 32,
    data: new Uint8ClampedArray(32 * 32 * 4).fill(255),
  };

  return {
    width: 320,
    height: 200,
    children: [
      {
        name: "fnt_gold",
        children: [
          { name: "0", left: 0, top: 0, right: 16, bottom: 22, imageData: toImageDataLike(glyph0) },
          { name: "1", left: 20, top: 0, right: 34, bottom: 22, imageData: toImageDataLike(glyph1) },
        ],
      } as unknown as Layer,
      {
        name: "bg",
        left: 0,
        top: 0,
        right: 160,
        bottom: 100,
        imageData: toImageDataLike(bg),
      } as Layer,
      {
        name: "popup",
        children: [
          {
            name: "sp_panel #12",
            left: 20,
            top: 20,
            right: 100,
            bottom: 84,
            imageData: toImageDataLike(panel),
          } as Layer,
          {
            name: "coin",
            left: 110,
            top: 20,
            right: 142,
            bottom: 52,
            imageData: toImageDataLike(coin),
          } as Layer,
          {
            name: "coin",
            left: 150,
            top: 20,
            right: 182,
            bottom: 52,
            imageData: toImageDataLike(coin),
          } as Layer,
          {
            name: "coin_unique @unique",
            left: 190,
            top: 20,
            right: 222,
            bottom: 52,
            imageData: toImageDataLike(coin),
            mask: { left: 190, top: 20, right: 222, bottom: 52, defaultColor: 0, imageData: maskImg },
          } as unknown as Layer,
          {
            name: "btn_close",
            children: [
              { name: "normal", left: 20, top: 110, right: 92, bottom: 146, imageData: toImageDataLike(btnNormal) },
              { name: "shine", clipping: true, left: 16, top: 106, right: 96, bottom: 150, imageData: toImageDataLike(shine) },
              { name: "pressed", left: 20, top: 110, right: 92, bottom: 146, imageData: toImageDataLike(btnPressed) },
            ],
          } as unknown as Layer,
          {
            name: "merged_badge @merge",
            children: [
              { name: "base", left: 120, top: 110, right: 152, bottom: 142, imageData: toImageDataLike(coin) },
              { name: "top", left: 124, top: 114, right: 156, bottom: 146, imageData: toImageDataLike(coin) },
            ],
          } as unknown as Layer,
          {
            name: "title",
            left: 20,
            top: 154,
            right: 180,
            bottom: 190,
            text: {
              text: "每日签到",
              style: { fontSize: 28, fillColor: { r: 255, g: 235, b: 160 } },
            },
          } as unknown as Layer,
          {
            name: "gold_num @fnt=gold",
            left: 200,
            top: 154,
            right: 300,
            bottom: 186,
            text: { text: "101", style: { fontSize: 22 } },
          } as unknown as Layer,
        ],
      } as unknown as Layer,
    ],
  } as Psd;
}

function stripPngHashes(project: UiProject): UiProject {
  return {
    ...project,
    assets: project.assets.map((asset): UiAsset => {
      if (asset.kind === "bitmap-font") {
        const { textureHash: _th, ...rest } = asset;
        return rest;
      }
      const { contentHash: _ch, ...rest } = asset;
      return rest;
    }),
  };
}

function shallowCloneProject(project: StudioProject): StudioProject {
  return {
    ...project,
    assets: project.assets.map((asset) => ({ ...asset })),
    root: { ...project.root, children: [...project.root.children] },
  };
}

const origWorker = globalThis.Worker;
const origCreateUrl = URL.createObjectURL;
const origRevokeUrl = URL.revokeObjectURL;
const origIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB;
const origIdbKeyRange = (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange;

function installMinimalIdbMock() {
  const stores = new Map<string, Map<string, any>>();
  const ensureStore = (name: string) => {
    let m = stores.get(name);
    if (!m) {
      m = new Map<string, any>();
      stores.set(name, m);
    }
    return m;
  };
  const makeReq = <T>(val: T) => {
    const req: any = { result: val, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const makeStoreApi = (name: string) => {
    const map = ensureStore(name);
    return {
      get: (key: string) => makeReq(map.get(key)),
      getKey: (key: string) => makeReq(map.has(key) ? key : undefined),
      put: (val: any) => {
        const key = val.id ?? val.vid ?? val.hash;
        map.set(key, val);
        return makeReq(key);
      },
      delete: (key: string) => {
        map.delete(key);
        return makeReq(undefined);
      },
      createIndex: () => ({}),
      index: () => ({
        openKeyCursor: () => makeReq(null),
      }),
    };
  };
  const db: any = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string) => {
      ensureStore(name);
      return makeStoreApi(name);
    },
    transaction: (_names: string[]) => {
      const tx: any = {
        objectStore: (name: string) => makeStoreApi(name),
        oncomplete: null as (() => void) | null,
        onerror: null,
        onabort: null,
        abort: () => {},
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
    close: () => {},
    onversionchange: null,
    onclose: null,
  };
  (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = {
    bound: (lower: unknown, upper: unknown) => ({ lower, upper }),
  };
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => {
      const req: any = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  return stores;
}

afterEach(() => {
  resetPendingPngPool();
  storageMod.closeStorageDb();
  storageMod.setAutoMigrationEnabled(true);
  vi.restoreAllMocks();
  (globalThis as unknown as { Worker: unknown }).Worker = origWorker;
  URL.createObjectURL = origCreateUrl;
  URL.revokeObjectURL = origRevokeUrl;
  if (origIndexedDb === undefined) delete (globalThis as { indexedDB?: unknown }).indexedDB;
  else (globalThis as { indexedDB?: unknown }).indexedDB = origIndexedDb;
  if (origIdbKeyRange === undefined) delete (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange;
  else (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = origIdbKeyRange;
});

describe("Wave 3 Pillar 2：PNG 快速/存储块编码器正确性与压缩率", () => {
  it("encodePngStored 与 encodePngFast 在 1×1、精确 65535 块边界、跨块大图与非零 byteOffset 切片上 100% 比特无损", async () => {
    const cases: Array<{ label: string; img: Rgba }> = [
      { label: "1x1", img: makeMixedUiArt(1, 1, 0) },
      { label: "exact-65535-block (64x255)", img: makeMixedUiArt(64, 255, 1) },
      { label: "cross-65535-block (64x256)", img: makeMixedUiArt(64, 256, 2) },
      { label: "wide-panel (320x180)", img: makeMixedUiArt(320, 180, 0) },
    ];

    // 非零 byteOffset 切片输入
    const rawSub = makeMixedUiArt(37, 29, 2);
    const padded = new Uint8Array(rawSub.data.length + 31);
    padded.set(rawSub.data, 13);
    cases.push({
      label: "nonzero-byteOffset (37x29)",
      img: { width: 37, height: 29, data: padded.subarray(13, 13 + rawSub.data.length) },
    });

    for (const { img } of cases) {
      const stored = encodePngStored(img);
      const fast = await encodePngFast(img);

      assertValidPngChunksAndZlib(stored, img.width, img.height);
      assertValidPngChunksAndZlib(fast, img.width, img.height);

      const decStored = await decodePng(stored);
      const decFast = await decodePng(fast);
      expect(maxDifference(decStored, img)).toBe(0);
      expect(maxDifference(decFast, img)).toBe(0);
      expect(Buffer.compare(Buffer.from(decStored.data), Buffer.from(img.data))).toBe(0);
      expect(Buffer.compare(Buffer.from(decFast.data), Buffer.from(img.data))).toBe(0);
    }
  });

  it("encodePngFast (Sub+CS) 在混合 UI 贴图集上体积 <= 5 滤波基线，且 encodePngStored 零压缩同步完成", async () => {
    const corpus: Rgba[] = [];
    for (let i = 0; i < 12; i += 1) {
      const w = 128 + (i % 4) * 64;
      const h = 96 + (i % 3) * 48;
      corpus.push(makeMixedUiArt(w, h, i));
    }

    let baselineBytes = 0;
    let fastBytes = 0;
    let storedBytes = 0;

    const tStored0 = performance.now();
    for (const img of corpus) {
      storedBytes += encodePngStored(img).byteLength;
    }
    const storedMs = performance.now() - tStored0;

    for (const img of corpus) {
      const basePng = await encodePng(img);
      const fastPng = await encodePngFast(img);
      baselineBytes += basePng.byteLength;
      fastBytes += fastPng.byteLength;
      const decFast = await decodePng(fastPng);
      expect(maxDifference(decFast, img)).toBe(0);
    }

    expect(fastBytes).toBeLessThanOrEqual(baselineBytes);
    expect(fastBytes).toBeLessThan(storedBytes);
    expect(storedMs).toBeLessThan(100);
  });
});

describe("Wave 3 Pillar 2：convertPsd deferPngEncode 确定性与全引擎 100% 字节一致", () => {
  it("deferPngEncode: true 与 false 产出 100% 字节一致的节点/资源 ID、relativePath、五引擎 UUID/Prefab，且解码像素 0 误差", async () => {
    const psd = buildRichPsdFixture();
    const syncRes = await convertPsd(psd, { name: "parity_ui", deferPngEncode: false });
    const deferRes = await convertPsd(psd, { name: "parity_ui", deferPngEncode: true });

    expect(syncRes.pendingPngs).toBeUndefined();
    expect(deferRes.pendingPngs).toBeDefined();
    expect(deferRes.pendingPngs!.length).toBeGreaterThan(0);

    // 延迟模式下 files 只含非 PNG（如 .fnt），PNG 全在 pendingPngs 中
    expect(deferRes.files.every((f) => f.mimeType !== "image/png")).toBe(true);
    expect(deferRes.files.some((f) => f.relativePath.endsWith(".fnt"))).toBe(true);

    // 延迟模式下图像 asset.contentHash 与位图字体 asset.textureHash 暂为空，.fnt contentHash 已就绪
    for (const asset of deferRes.project.assets) {
      if (asset.kind === "bitmap-font") {
        expect(asset.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(asset.textureHash).toBeUndefined();
      } else {
        expect(asset.contentHash).toBeUndefined();
      }
    }
    expect(() => assertValidProject(deferRes.project)).not.toThrow();

    // 剥离待回填 PNG 哈希后的整棵 UiProject / stats / warnings 100% 字节一致
    expect(JSON.stringify(stripPngHashes(deferRes.project))).toBe(JSON.stringify(stripPngHashes(syncRes.project)));
    expect(deferRes.stats).toEqual(syncRes.stats);
    expect(deferRes.warnings).toEqual(syncRes.warnings);

    // 用 enqueuePendingPngs + flushPendingPngs 走完后台编码后，与同步模式对比全引擎序列化与像素
    const syncFilesByPath = new Map(syncRes.files.map((f) => [f.relativePath, f.bytes]));
    const deferFilesByPath = new Map(deferRes.files.map((f) => [f.relativePath, f.bytes]));
    const makeStudioProject = (res: typeof syncRes, map: Map<string, Uint8Array>): StudioProject => ({
      ...res.project,
      assets: res.project.assets.map((asset): StudioAsset => {
        const b = map.get(asset.relativePath);
        const tb = asset.texturePath ? map.get(asset.texturePath) : undefined;
        return {
          ...asset,
          ...(b ? { blob: new Blob([b as BlobPart], { type: asset.mimeType }) } : {}),
          ...(tb ? { textureBlob: new Blob([tb as BlobPart], { type: "image/png" }) } : {}),
        };
      }),
    });

    const syncStudio = makeStudioProject(syncRes, syncFilesByPath);
    const deferStudio = makeStudioProject(deferRes, deferFilesByPath);
    enqueuePendingPngs(deferStudio.assets, deferRes.pendingPngs!);
    await flushPendingPngs(deferStudio);

    // 校验所有 PNG 字节与同步基线（均用 encodePngFast）100% 字节一致，且 contentHash/textureHash === sha256(png)
    for (const asset of deferStudio.assets) {
      if (asset.kind === "bitmap-font") {
        expect(asset.textureHash).toMatch(/^[0-9a-f]{64}$/);
        const pngBytes = new Uint8Array(await asset.textureBlob!.arrayBuffer());
        expect(asset.textureHash).toBe(sha256Node(pngBytes));
        const syncPng = syncFilesByPath.get(asset.texturePath!)!;
        expect(Buffer.compare(Buffer.from(pngBytes), Buffer.from(syncPng))).toBe(0);
        expect(maxDifference(await decodePng(pngBytes), await decodePng(syncPng))).toBe(0);
      } else {
        expect(asset.contentHash).toMatch(/^[0-9a-f]{64}$/);
        const pngBytes = new Uint8Array(await asset.blob!.arrayBuffer());
        expect(asset.contentHash).toBe(sha256Node(pngBytes));
        const syncPng = syncFilesByPath.get(asset.relativePath)!;
        expect(Buffer.compare(Buffer.from(pngBytes), Buffer.from(syncPng))).toBe(0);
        expect(maxDifference(await decodePng(pngBytes), await decodePng(syncPng))).toBe(0);
      }
    }

    // 五大引擎序列化结果与完整 UiProject（含 contentHash/textureHash）100% 字节一致
    const syncUiir = toUiProject(syncStudio);
    const deferUiir = toUiProject(deferStudio);
    expect(JSON.stringify(deferUiir)).toBe(JSON.stringify(syncUiir));

    const cocosSync = serializeCocos2Prefab(syncUiir);
    const cocosDefer = serializeCocos2Prefab(deferUiir);
    expect(cocosDefer.prefabJson).toBe(cocosSync.prefabJson);
    expect(cocosDefer.prefabMetaJson).toBe(cocosSync.prefabMetaJson);
    expect(cocosDefer.assetMetas).toEqual(cocosSync.assetMetas);

    const unitySync = serializeUnityPrefab(syncUiir);
    const unityDefer = serializeUnityPrefab(deferUiir);
    expect(unityDefer.prefabYaml).toBe(unitySync.prefabYaml);
    expect(unityDefer.prefabMeta).toBe(unitySync.prefabMeta);
    expect(unityDefer.spriteMetas).toEqual(unitySync.spriteMetas);

    const godotSync = serializeGodotScene(syncUiir, { resPrefix: "res://" });
    const godotDefer = serializeGodotScene(deferUiir, { resPrefix: "res://" });
    expect(godotDefer.tscn).toBe(godotSync.tscn);
    expect(godotDefer.sceneRelPath).toBe(godotSync.sceneRelPath);

    const unrealSync = serializeUnrealUmg(syncUiir);
    const unrealDefer = serializeUnrealUmg(deferUiir);
    expect(unrealDefer.specJson).toBe(unrealSync.specJson);
    expect(unrealDefer.t3d).toBe(unrealSync.t3d);

    const fguiSync = serializeFairyGuiPackage(syncStudio);
    const fguiDefer = serializeFairyGuiPackage(deferStudio);
    expect(fguiDefer.packageId).toBe(fguiSync.packageId);
    expect(fguiDefer.files).toEqual(fguiSync.files);
  });

  it("AUDIT-P2-19：imagesByKey 不驻留未压缩 Rgba，重复图层在 deferPngEncode 下不重复进入 pendingPngs", async () => {
    const convertSrc = readFileSync(resolve(PSD_IMPORT_ROOT, "src/convert.ts"), "utf8");
    const entryBlockRaw = /interface ImageEntry \{[\s\S]*?\}/.exec(convertSrc)?.[0] ?? "";
    const entryBlockCode = entryBlockRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(entryBlockCode).toContain("asset: UiAsset;");
    expect(entryBlockCode).toContain("rawHash: string;");
    expect(entryBlockCode).not.toContain("Rgba");
    expect(entryBlockCode).not.toContain("Uint8Array");

    // 防止 psd-png-worker 与 pending-png 经由 barrel 入口把 ag-psd 打进 Worker 或持久化主包
    const pngWorkerSrc = readFileSync(resolve(STUDIO_ROOT, "src/psd-png-worker.ts"), "utf8");
    const pendingPngSrc = readFileSync(resolve(STUDIO_ROOT, "src/pending-png.ts"), "utf8");
    expect(pngWorkerSrc).not.toMatch(/from\s+["']@cocos-ui-studio\/psd-import["']/);
    expect(pendingPngSrc).not.toMatch(/from\s+["']@cocos-ui-studio\/psd-import["']/);

    const shared = makeMixedUiArt(64, 64, 1);
    const distinct = makeMixedUiArt(64, 64, 2);
    const layers: Layer[] = [];
    for (let i = 0; i < 30; i += 1) {
      layers.push({
        name: `dup_${i}`,
        left: i * 4,
        top: 0,
        right: i * 4 + 64,
        bottom: 64,
        imageData: toImageDataLike(i % 2 === 0 ? shared : distinct),
      } as Layer);
    }
    const psd = { width: 400, height: 100, children: layers } as Psd;
    const res = await convertPsd(psd, { name: "dedup_mem", deferPngEncode: true });
    expect(res.project.assets).toHaveLength(2);
    expect(res.stats.reusedImages).toBe(28);
    expect(res.pendingPngs).toHaveLength(2);
  });
});

describe("Wave 3 Pillar 2：4-Worker 后台池、浅拷贝兼容、失败兜底与全链路强制栅栏", () => {
  function installControlledWorkers(opts: {
    gate: Promise<void>;
    onPsdTransfer?: (transfers: Transferable[]) => void;
    onPngWorkerEvent?: (ev: { type: "spawn" | "terminate" | "job"; activePng: number }) => void;
  }) {
    let activePng = 0;
    let peakPng = 0;
    let spawnedPng = 0;
    let terminatedPng = 0;

    class MockDualWorker {
      readonly url: string;
      private readonly msgHandlers = new Set<(ev: MessageEvent) => void>();
      private readonly errHandlers = new Set<(ev: ErrorEvent) => void>();
      private terminated = false;

      constructor(url: string | URL) {
        this.url = String(url);
        if (this.url.includes("psd-png-worker")) {
          activePng += 1;
          spawnedPng += 1;
          if (activePng > peakPng) peakPng = activePng;
          opts.onPngWorkerEvent?.({ type: "spawn", activePng });
        }
      }

      addEventListener(type: string, fn: (ev: any) => void) {
        if (type === "message") this.msgHandlers.add(fn);
        else if (type === "error") this.errHandlers.add(fn);
      }

      removeEventListener(type: string, fn: (ev: any) => void) {
        if (type === "message") this.msgHandlers.delete(fn);
        else if (type === "error") this.errHandlers.delete(fn);
      }

      postMessage(data: any, transfer?: Transferable[] | { transfer?: Transferable[] }) {
        const list = Array.isArray(transfer) ? transfer : transfer?.transfer ?? [];
        if (this.url.includes("psd-worker")) {
          opts.onPsdTransfer?.(list);
          void convertPsdBytes(data.buffer, { name: data.name, deferPngEncode: Boolean(data.deferPngEncode) }).then((result) => {
            if (this.terminated) return;
            for (const fn of this.msgHandlers) fn({ data: { id: data.id, ok: true, result } } as MessageEvent);
          });
          return;
        }
        if (this.url.includes("psd-png-worker")) {
          opts.onPngWorkerEvent?.({ type: "job", activePng });
          const rawCopy = new Uint8Array(data.buffer.slice(0));
          void (async () => {
            await opts.gate;
            if (this.terminated) return;
            const png = await encodePngFast({ width: data.width, height: data.height, data: rawCopy });
            const hash = await sha256Hex(png);
            const pngBuf = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
            if (this.terminated) return;
            for (const fn of this.msgHandlers) {
              fn({ data: { id: data.id, ok: true, png: pngBuf, hash } } as MessageEvent);
            }
          })();
        }
      }

      terminate() {
        if (this.terminated) return;
        this.terminated = true;
        if (this.url.includes("psd-png-worker")) {
          activePng -= 1;
          terminatedPng += 1;
          opts.onPngWorkerEvent?.({ type: "terminate", activePng });
        }
      }
    }

    (globalThis as unknown as { Worker: unknown }).Worker = MockDualWorker;
    return {
      stats: () => ({ activePng, peakPng, spawnedPng, terminatedPng }),
    };
  }

  it("importPsd 零阻塞秒开（Stored PNG 立即可渲染），4-Worker 池后台压缩，浅拷贝/替换安全，队列排空自动销毁 Worker", async () => {
    const psd = buildRichPsdFixture();
    const psdBytes = new Uint8Array(writePsd(psd, { generateThumbnail: false, noBackground: true }));
    const file = new File([psdBytes], "hero-ui.psd", { type: "image/vnd.adobe.photoshop" });

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:instant-preview-${++urlSeq}`;
      createdUrls.push(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => revokedUrls.push(u));

    const tracker = installControlledWorkers({ gate });

    // 1. importPsd 在后台 PNG Worker 仍被门闩阻塞时就已经立刻返回！
    const imported = await importPsd(file);
    const { project } = imported;
    expect(project.assets.length).toBeGreaterThanOrEqual(5);
    expect(createdUrls.length).toBe(project.assets.length);
    expect(getActivePngWorkerCount()).toBeGreaterThan(0);
    expect(getActivePngWorkerCount()).toBeLessThanOrEqual(4);

    // 2. 首屏立即可用的 Stored PNG Blob，尺寸与像素 100% 合法，但 contentHash/textureHash 尚未就绪
    const storedSizes = new Map<string, number>();
    const initialPreviewUrls = new Map<string, string>();
    for (const asset of project.assets) {
      expect(asset.previewUrl).toBeTruthy();
      initialPreviewUrls.set(asset.id, asset.previewUrl!);
      if (asset.kind === "bitmap-font") {
        expect(asset.blob).toBeDefined();
        expect(asset.textureBlob).toBeDefined();
        expect(asset.textureHash).toBeUndefined();
        const bytes = new Uint8Array(await asset.textureBlob!.arrayBuffer());
        assertValidPngChunksAndZlib(bytes, asset.width!, asset.height!);
        storedSizes.set(asset.id, bytes.byteLength);
      } else {
        expect(asset.blob).toBeDefined();
        expect(asset.contentHash).toBeUndefined();
        const bytes = new Uint8Array(await asset.blob!.arrayBuffer());
        assertValidPngChunksAndZlib(bytes, asset.width!, asset.height!);
        storedSizes.set(asset.id, bytes.byteLength);
      }
    }

    // 3. 在后台压缩完成前构造 3 份 React 浅拷贝（模拟编辑/状态切换/用户替换贴图）
    const cloneFlushedWhilePending = shallowCloneProject(project);
    const cloneFlushedAfterDone = shallowCloneProject(project);
    const cloneWithUserReplacement = shallowCloneProject(project);
    const userCustomBlob = new Blob([await encodePngFast(makeMixedUiArt(16, 16, 0)) as BlobPart], { type: "image/png" });
    const firstImageIdx = cloneWithUserReplacement.assets.findIndex((a) => a.kind !== "bitmap-font");
    cloneWithUserReplacement.assets[firstImageIdx]!.blob = userCustomBlob;

    // 4. 在未释放门闩时启动 flushPendingPngs(cloneFlushedWhilePending)，随后释放门闩
    const flushPromise = flushPendingPngs(cloneFlushedWhilePending);
    releaseGate();
    await flushPromise;

    // 5. 原 project 与正在等待的浅拷贝都已升级为紧凑 PNG 且填齐 64 位 contentHash/textureHash
    for (const target of [project, cloneFlushedWhilePending]) {
      for (const asset of target.assets) {
        expect(asset.previewUrl).toBe(initialPreviewUrls.get(asset.id));
        if (asset.kind === "bitmap-font") {
          const bytes = new Uint8Array(await asset.textureBlob!.arrayBuffer());
          expect(bytes.byteLength).toBeLessThan(storedSizes.get(asset.id)!);
          expect(asset.textureHash).toBe(sha256Node(bytes));
          expect(peekEncodedPngHash(asset.textureBlob!)).toBe(asset.textureHash);
        } else {
          const bytes = new Uint8Array(await asset.blob!.arrayBuffer());
          expect(bytes.byteLength).toBeLessThan(storedSizes.get(asset.id)!);
          expect(asset.contentHash).toBe(sha256Node(bytes));
          expect(peekEncodedPngHash(asset.blob!)).toBe(asset.contentHash);
        }
      }
    }

    // 6. 预览 ObjectURL 绝不在后台升级期间被 revoke（防画布闪烁）
    expect(revokedUrls).toEqual([]);

    // 7. 后台已完成之后再 flush 之前拍下的旧浅拷贝，仍通过 WeakMap<placeholderBlob> 精确升级
    await flushPendingPngs(cloneFlushedAfterDone);
    for (const asset of cloneFlushedAfterDone.assets) {
      if (asset.kind === "bitmap-font") {
        expect(asset.textureHash).toMatch(/^[0-9a-f]{64}$/);
        expect(asset.textureBlob!.size).toBeLessThan(storedSizes.get(asset.id)!);
      } else {
        expect(asset.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(asset.blob!.size).toBeLessThan(storedSizes.get(asset.id)!);
      }
    }

    // 8. 用户手动替换过的新图片绝不被后台旧任务覆盖
    await flushPendingPngs(cloneWithUserReplacement);
    expect(cloneWithUserReplacement.assets[firstImageIdx]!.blob).toBe(userCustomBlob);
    expect(cloneWithUserReplacement.assets[firstImageIdx]!.contentHash).toBeUndefined();

    // 9. 队列排空后活跃 Worker 全部 terminate，零后台驻留
    const s = tracker.stats();
    expect(s.peakPng).toBeGreaterThanOrEqual(1);
    expect(s.peakPng).toBeLessThanOrEqual(4);
    expect(s.activePng).toBe(0);
    expect(s.terminatedPng).toBe(s.spawnedPng);
    expect(getActivePngWorkerCount()).toBe(0);
  });

  it("所有导出/持久化/云同步入口在 PNG 仍在后台编码时强制等待 flushPendingPngs，产物均为紧凑 PNG 与精确 contentHash", async () => {
    const psd = buildRichPsdFixture();
    const psdBytes = new Uint8Array(writePsd(psd, { generateThumbnail: false, noBackground: true }));
    const file = new File([psdBytes], "barrier-check.psd", { type: "image/vnd.adobe.photoshop" });

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:barrier-preview");
    installControlledWorkers({ gate });

    const { project } = await importPsd(file);
    const storedSizes = new Map<string, number>();
    for (const a of project.assets) {
      const b = a.kind === "bitmap-font" ? a.textureBlob! : a.blob!;
      storedSizes.set(a.id, b.size);
    }

    // 为所有 6 个导出入口准备独立浅拷贝（此时全部持有 Stored PNG 占位 Blob）
    const clonePkg = shallowCloneProject(project);
    const cloneUnity = shallowCloneProject(project);
    const cloneGodot = shallowCloneProject(project);
    const cloneCocos2 = shallowCloneProject(project);
    const cloneUnreal = shallowCloneProject(project);
    const cloneFgui = shallowCloneProject(project);
    const cloneCloud = shallowCloneProject(project);

    // 启动全部导出与云端 pack（uploadLocalProject），它们必须被栅栏阻塞直到 PNG Worker 完成
    const pkgPromise = buildProjectZipBlob(clonePkg);
    const unityPromise = buildUnityZipBlob(cloneUnity);
    const godotPromise = buildGodotZipBlob(cloneGodot);
    const cocos2Promise = buildCocos2ZipBlob(cloneCocos2);
    const unrealPromise = buildUnrealZipBlob(cloneUnreal);
    const fguiPromise = buildFairyGuiZipBlob(cloneFgui);

    // 验证 cloud/sync.ts pack() 也强制等待 flushPendingPngs
    const uploadedBlobs = new Map<string, Blob>();
    vi.spyOn(storageMod, "loadProjectMeta").mockResolvedValue({
      id: "local_1", name: cloneCloud.name, createdAt: 1, updatedAt: 1, width: 320, height: 200, source: "psd", nodeCount: 1,
    });
    vi.spyOn(storageMod, "loadProject").mockResolvedValue({ project: cloneCloud, warnings: [], source: "psd", updatedAt: 1 });
    vi.spyOn(storageMod, "loadThumbnail").mockResolvedValue(undefined);
    vi.spyOn(storageMod, "linkUploadedProject").mockImplementation(async (_id, link) => link);
    vi.spyOn(accountApi, "currentUserId").mockResolvedValue(1);
    vi.spyOn(cloudApi, "checkBlobs").mockImplementation(async (hashes) => ({ missing: hashes }));
    vi.spyOn(cloudApi, "putBlob").mockImplementation(async (hash, blob) => {
      uploadedBlobs.set(hash, blob);
    });
    let savedCloudBody: cloudApi.SaveBody | undefined;
    vi.spyOn(cloudApi, "createCloudProject").mockImplementation(async (body) => {
      savedCloudBody = body;
      return {
        project: {
          id: "cloud_1",
          name: body.name,
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
          meta: body.meta,
        } as unknown as cloudApi.CloudProject,
      };
    });
    const cloudPromise = uploadLocalProject("local_1");

    // 确认在释放门闩前它们都没有偷跑完成
    let settledEarly = false;
    void Promise.race([pkgPromise, unityPromise, godotPromise, cocos2Promise, unrealPromise, fguiPromise, cloudPromise]).then(() => {
      settledEarly = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(settledEarly).toBe(false);

    // 放行后台 PNG Worker
    releaseGate();

    const [pkgBlob, unityBlob, godotBlob, cocos2Blob, unrealBlob, fguiBlob] = await Promise.all([
      pkgPromise,
      unityPromise,
      godotPromise,
      cocos2Promise,
      unrealPromise,
      fguiPromise,
    ]);
    await cloudPromise;

    // 1. 校验项目包 ZIP：uiir.json 含完整 contentHash/textureHash，且全部 PNG 为紧凑版本
    const pkgZip = await JSZip.loadAsync(await pkgBlob.arrayBuffer());
    const pkgUiir = deserializeProject(await pkgZip.file("uiir.json")!.async("string"));
    for (const asset of pkgUiir.assets) {
      const targetPath = asset.kind === "bitmap-font" ? asset.texturePath! : asset.relativePath;
      const expectedHash = asset.kind === "bitmap-font" ? asset.textureHash : asset.contentHash;
      expect(expectedHash).toMatch(/^[0-9a-f]{64}$/);
      const zipPng = await pkgZip.file(targetPath)!.async("uint8array");
      expect(sha256Node(zipPng)).toBe(expectedHash);
      expect(zipPng.byteLength).toBeLessThan(storedSizes.get(asset.id)!);
    }

    // 2. 校验 Unity / Godot / Cocos2 / Unreal / FairyGUI ZIP 内的每张 PNG 都是压缩态且哈希匹配
    const expectedCompactHashes = new Set(
      pkgUiir.assets.map((a) => (a.kind === "bitmap-font" ? a.textureHash! : a.contentHash!)),
    );
    for (const [label, zipBlob] of [
      ["unity", unityBlob],
      ["godot", godotBlob],
      ["cocos2", cocos2Blob],
      ["unreal", unrealBlob],
      ["fairygui", fguiBlob],
    ] as const) {
      const z = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      const pngFiles = Object.entries(z.files).filter(([p, obj]) => !obj.dir && p.toLowerCase().endsWith(".png"));
      expect(pngFiles.length, `${label} should contain PNG assets`).toBeGreaterThan(0);
      for (const [, obj] of pngFiles) {
        const bytes = await obj.async("uint8array");
        expect(expectedCompactHashes.has(sha256Node(bytes)), `${label} PNG must be compact`).toBe(true);
      }
    }

    // 3. 校验 cloud/sync pack() 上传的每张 PNG 都是紧凑版本且 doc 含完整哈希
    expect(savedCloudBody).toBeDefined();
    expect(uploadedBlobs.size).toBeGreaterThan(0);
    for (const asset of cloneCloud.assets) {
      const hash = asset.kind === "bitmap-font" ? asset.textureHash! : asset.contentHash!;
      expect(expectedCompactHashes.has(hash)).toBe(true);
      const uploaded = uploadedBlobs.get(hash);
      expect(uploaded).toBeDefined();
      expect(uploaded!.size).toBeLessThan(storedSizes.get(asset.id)!);
    }

    // 4. 校验 storage.ts saveProject 真实调用等待 flushPendingPngs 后才脱水落盘，CAS blobs 仅存紧凑 PNG
    storageMod.setAutoMigrationEnabled(false);
    const idbStores = installMinimalIdbMock();
    let releaseSaveGate!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSaveGate = resolve;
    });
    installControlledWorkers({ gate: saveGate });
    const importedForSave = await importPsd(file);
    const cloneSave = shallowCloneProject(importedForSave.project);
    let saveFinishedEarly = false;
    const savePromise = storageMod
      .saveProject("proj_barrier_save", cloneSave, {
        source: "psd",
        warnings: [],
        snapshot: "force",
      })
      .then(() => {
        saveFinishedEarly = true;
      });
    await new Promise((r) => setTimeout(r, 15));
    expect(saveFinishedEarly).toBe(false);
    releaseSaveGate();
    await savePromise;

    const savedDoc = idbStores.get("project_docs")?.get("proj_barrier_save");
    const blobsStore = idbStores.get("blobs");
    expect(savedDoc).toBeDefined();
    expect(blobsStore).toBeDefined();
    for (const asset of savedDoc.project.assets) {
      const targetHash = asset.kind === "bitmap-font" ? asset.textureHash : asset.contentHash;
      const targetRef = asset.kind === "bitmap-font" ? asset.textureBlobRef : asset.blobRef;
      expect(targetHash).toMatch(/^[0-9a-f]{64}$/);
      expect(targetRef?.blobHash).toBe(targetHash);
      expect(expectedCompactHashes.has(targetHash)).toBe(true);
      const blobRec = blobsStore!.get(targetHash);
      expect(blobRec?.blob).toBeDefined();
      expect(blobRec.size).toBeLessThan(storedSizes.get(asset.id)!);
    }
  });

  it("psd-png-worker 在 postMessage 分离 ArrayBuffer 后异步触发 error 时，自动从 placeholderBlob 无损恢复并在主线程完成编码", async () => {
    const psd = buildRichPsdFixture();
    const deferRes = await convertPsd(psd, { name: "worker_crash_recover", deferPngEncode: true });
    const expectedRgbaById = new Map(deferRes.pendingPngs!.map((p) => [p.assetId, { width: p.width, height: p.height, data: p.data.slice() }]));

    class DetachingFailingPngWorker {
      private errHandlers: Array<(ev: ErrorEvent) => void> = [];
      addEventListener(type: string, fn: (ev: any) => void) {
        if (type === "error") this.errHandlers.push(fn);
      }
      removeEventListener() {}
      postMessage(data: { buffer?: ArrayBuffer }) {
        // 真实模拟结构化传输把主线程 ArrayBuffer 转移/分离（detached）后再异步报错
        if (data.buffer instanceof ArrayBuffer && typeof structuredClone === "function") {
          structuredClone(data.buffer, { transfer: [data.buffer] });
        }
        queueMicrotask(() => {
          for (const fn of this.errHandlers) fn({ message: "Simulated CSP worker boot crash" } as ErrorEvent);
        });
      }
      terminate() {}
    }

    (globalThis as unknown as { Worker: unknown }).Worker = DetachingFailingPngWorker;
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fallback-preview");

    const project: StudioProject = {
      ...deferRes.project,
      assets: deferRes.project.assets.map((a) => ({ ...a })),
    };
    enqueuePendingPngs(project.assets, deferRes.pendingPngs!);
    await flushPendingPngs(project);

    for (const asset of project.assets) {
      const targetBlob = asset.kind === "bitmap-font" ? asset.textureBlob! : asset.blob!;
      const targetHash = asset.kind === "bitmap-font" ? asset.textureHash : asset.contentHash;
      expect(targetHash).toMatch(/^[0-9a-f]{64}$/);
      const pngBytes = new Uint8Array(await targetBlob.arrayBuffer());
      expect(targetHash).toBe(sha256Node(pngBytes));
      const decoded = await decodePng(pngBytes);
      expect(maxDifference(decoded, expectedRgbaById.get(asset.id)!)).toBe(0);
    }
    expect(getActivePngWorkerCount()).toBe(0);
  });
});
