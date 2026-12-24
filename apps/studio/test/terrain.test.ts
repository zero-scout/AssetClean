import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
  blankMap,
  checkSize,
  contains,
  flood,
  groundAt,
  MASKS,
  masksFor,
  materials,
  paint,
  resize,
  SLOT,
  valley,
} from "../src/terrain/model";
import {
  buildLayers,
  godotBytes,
  godotScene,
  godotSet,
  tiledMap,
  tiledSet,
  unityData,
  wangId,
} from "../src/terrain/formats";
import { cocosImageMeta } from "../src/terrain/cocos";
import { decodeMap, encodeMap, readMapFile, MAX_SOURCE_BYTES } from "../src/terrain/project";
import { assertOpaque, crossRepair, edgeDifference, pixels, quilt, sampleSquare } from "../src/terrain/texture";
import { step } from "../src/terrain/useTerrain";
import { walkData } from "../src/terrain/walk-data";

describe("地形角点和双网格", () => {
  it("accepts the standard 4×4 layout, including exactly one empty tile", () => {
    expect(MASKS).toEqual([4, 10, 13, 12, 9, 14, 15, 7, 2, 3, 11, 5, 0, 8, 6, 1]);
    expect(SLOT[0]).toBe(12);
    expect(SLOT[15]).toBe(6);
    const map = blankMap(4, 4);
    for (let n = 0; n < 16; n++) {
      [0, 1, 5, 6].forEach((cell, bit) => {
        map.cells[cell] = n & (1 << bit) ? 2 : 0;
      });
      expect(masksFor(map, 0, 0)[2]).toBe(n);
      expect(buildLayers(map)[2].tiles[0]).toBe(n ? SLOT[n] : -1);
      for (const rounded of [true, false]) {
        const corners = [
          [0.02, 0.02],
          [0.98, 0.02],
          [0.02, 0.98],
          [0.98, 0.98],
        ];
        const bits = corners.reduce((v, [x, y], k) => v | (Number(contains(n, x, y, rounded)) << k), 0);
        expect(bits).toBe(n);
      }
    }
  });

  it("matches both sides of every shared edge and keeps saddle islands separate", () => {
    for (const a of MASKS)
      for (const b of MASKS) {
        for (const n of [16, 32, 64]) {
          const strip = (m: number, edge: number, vertical: boolean) =>
            Array.from({ length: n }, (_, i) => {
              const u = (i + 0.5) / n;
              return contains(m, vertical ? edge : u, vertical ? u : edge, true);
            });
          if ((a & 10) >> 1 === (b & 5)) expect(strip(a, 1 - 0.5 / n, true)).toEqual(strip(b, 0.5 / n, true));
          if (a >> 2 === (b & 3)) expect(strip(a, 1 - 0.5 / n, false)).toEqual(strip(b, 0.5 / n, false));
        }
      }
    for (const mask of [6, 9]) expect(contains(mask, 0.5, 0.5, true)).toBe(false);
  });

  it("does not expose grass between three foreground materials or wrap a fill across rows", () => {
    const map = blankMap(4, 4);
    map.cells.set([1, 2, 1, 1, 0]);
    map.cells[5] = 3;
    map.cells[6] = 4;
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) expect(groundAt(map, i / 10, j / 10)).not.toBe(0);
    map.cells.fill(2);
    map.cells[4] = 0;
    map.cells[5] = 0;
    const filled = flood(map, { x: 4, y: 0 }, 3);
    expect(filled.cells[4]).toBe(3);
    expect(filled.cells[5]).toBe(0);
    expect(map.cells[4]).toBe(0);
  });

  it("interpolates sparse pointer events, clips at the far corner and undoes a stroke as one operation", () => {
    const original = blankMap(6, 5);
    const edited = paint(original, { x: 0, y: 0 }, { x: 6, y: 5 }, 2, 1);
    expect(original.cells.some(Boolean)).toBe(false);
    expect(edited.cells[41]).toBe(2);
    for (let x = 0; x <= 6; x++) expect(edited.cells[x + 7 * Math.round((x * 5) / 6)]).toBe(2);
    const state = step({ map: original, past: [], future: [] }, edited);
    expect(step(state, "undo").map).toBe(original);
    expect(step(step(state, "undo"), "redo").map).toBe(edited);
    const larger = resize(edited, 10, 10, 32);
    expect(larger.cells[5 * 11 + 6]).toBe(2);
    expect(resize(larger, 6, 5, 16).cells).toEqual(edited.cells);
    expect(() => checkSize(96, 96, 64)).toThrow();
    expect(() => checkSize(1, 1, 16)).toThrow();
  });
});

describe("本地纹理与工程", () => {
  it("preserves the input palette on both cuts and supports an exact 160 to 128 crop", () => {
    const original = pixels(160);
    for (let i = 0; i < 160 * 160; i++) original.data.set([i % 7, 42, 75, 255], i * 4);
    const { image, overlap, seams } = quilt(original, 128, 20);
    expect([image.width, image.height, overlap]).toEqual([128, 128, 32]);
    expect(new Set(image.data)).toEqual(new Set(original.data));
    expect(seams.filter(Boolean).length).toBeGreaterThanOrEqual(128);
    expect(edgeDifference(pixels(16))).toEqual(0);
    expect(() => assertOpaque(pixels(16))).toThrow(/透明/);
    expect(sampleSquare(original, 32).data.length).toBe(32 * 32 * 4);
    expect(() => quilt(original, 2048, 20)).toThrow();
  });

  it("only marks the repair cross, keeps its outer frame fixed and offsets by half a period", () => {
    const original = pixels(16);
    original.data.set([251, 238, 99, 255], (8 * 16 + 8) * 4);
    const { offset, mask } = crossRepair(original, 16, 10);
    expect(Array.from(offset.data.slice(0, 4))).toEqual([251, 238, 99, 255]);
    expect(mask.data[(8 * 16 + 8) * 4]).toBe(255);
    expect(mask.data[(3 * 16 + 3) * 4]).toBe(0);
    for (let i = 0; i < 16; i++) for (const j of [i, 240 + i, i * 16, i * 16 + 15]) expect(mask.data[j * 4]).toBe(0);
  });

  it("round trips custom artwork and validates the bounded JSON document before allocating", () => {
    const map = valley(),
      img = pixels(32);
    img.data.fill(255);
    const doc = { ...map, textures: map.textures.map((_, i) => (i === 2 ? img : null)) };
    const encoded = encodeMap(doc);
    expect(decodeMap(encoded)).toEqual(doc);
    const raw = JSON.parse(encoded);
    for (const change of [
      { version: 2 },
      { width: 90000 },
      { corners: [] },
      { corners: raw.corners.map(() => 5) },
      { textures: [null] },
    ])
      expect(() => decodeMap(JSON.stringify({ ...raw, ...change }))).toThrow();
    expect(() => decodeMap("{")).toThrow();
    expect(() => decodeMap(" ".repeat(MAX_SOURCE_BYTES + 1))).toThrow();
  });

  it("rejects an oversized compressed project based on decompressed bytes", async () => {
    const zip = new JSZip();
    zip.file("terrain.json", " ".repeat(MAX_SOURCE_BYTES + 1));
    const compressed = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    const file = Object.assign(compressed, { name: "test.zip", size: compressed.length });
    await expect(readMapFile(file as unknown as File)).rejects.toThrow(/512/);
  });
});

describe("跨引擎地图", () => {
  it("exports real Wang values and correct TMX offsets rather than treating mask as tile id", () => {
    const map = valley(),
      layers = buildLayers(map);
    expect(wangId(1)).toEqual([0, 2, 0, 2, 0, 2, 0, 1]);
    expect(wangId(8)).toEqual([0, 2, 0, 1, 0, 2, 0, 2]);
    const tsx = tiledSet(layers[2], map.size);
    expect(tsx.match(/<wangtile /g)).toHaveLength(16);
    expect(tsx).toContain('tileid="0" wangid="0,2,0,2,0,1,0,2"');
    const tmx = tiledMap(map, layers);
    expect(tmx).toContain('map version="1.4"');
    expect(tmx).toContain('firstgid="33" source="water.tsx"');
    expect(tmx.match(/<layer /g)).toHaveLength(materials.length);
    expect(JSON.parse(unityData(map, layers)).layers[2].tiles).toEqual(Array.from(layers[2].tiles));
  });

  it("writes Godot cell records in little endian with the native corner bits", () => {
    const map = blankMap(4, 4);
    map.cells[0] = 2;
    const layers = buildLayers(map);
    expect(godotBytes(layers[2], 4)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 3, 0, 0, 0]);
    expect(godotSet(layers[2], 16)).toContain("3:3/0/terrains_peering_bit/top_left_corner = 0");
    expect(godotScene(map, layers)).toContain('name="water" type="TileMapLayer"');
  });

  it("provides complete Creator SpriteFrame and nearest-neighbour texture subassets", () => {
    const meta = JSON.parse(cocosImageMeta("details", 960, 576));
    expect(meta.userData.type).toBe("sprite-frame");
    expect(meta.subMetas.f9941.userData).toMatchObject({
      width: 960,
      height: 576,
      trimType: "none",
      packable: false,
      imageUuidOrDatabaseUri: meta.uuid + "@6c48a",
    });
    expect(meta.subMetas["6c48a"].userData.magfilter).toEqual("nearest");
    expect(meta.subMetas.f9941.uuid).toEqual(meta.uuid + "@f9941");
  });

  it("matches the interactive player's ground lookup to the actual map", () => {
    const map = valley(),
      data = walkData(map);
    for (let i = 0; i < map.width * map.height; i += 5) {
      const u = i % 16,
        v = (i * 3) % 16;
      let ground = 0;
      for (let j = 0; j < 4; j++) if (data.lookup[data.masks[i * 4 + j] * 256 + 16 * v + u]) ground = j + 1;
      expect(ground).toBe(groundAt(map, (i % map.width) + (u + 0.5) / 16, Math.floor(i / map.width) + (v + 0.5) / 16));
    }
  });
});
