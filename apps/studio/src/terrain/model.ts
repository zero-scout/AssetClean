import { valleyObjects, type Decoration } from "./decorations";
import type { Pixels } from "../tools/image";

export const materials = [
  { id: "grass", label: "草地", color: "#9dce60" },
  { id: "sand", label: "沙路", color: "#efd095" },
  { id: "water", label: "水面", color: "#37acc5" },
  { id: "stone", label: "石板", color: "#a29a8b" },
  { id: "snow", label: "雪地", color: "#deedf8" },
] as const;

export const GRASS = 0,
  SAND = 1,
  WATER = 2,
  STONE = 3,
  SNOW = 4;
export const tileSizes = [16, 32, 64] as const;
export type TileSize = (typeof tileSizes)[number];
export type Point = { x: number; y: number };
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));

// Every displayed cell looks up four shared vertices, including the far edge of the map.
export interface TerrainMap {
  width: number;
  height: number;
  size: TileSize;
  cells: Uint8Array;
  textures: ReadonlyArray<Pixels | null>;
  rounded: boolean;
  scenery: boolean;
  decorations: readonly Decoration[];
  /** Optional opaque Wang sheet for the first pair of terrain materials. */
  transitions?: Pixels;
}

export function checkSize(width: number, height: number, size: number): asserts size is TileSize {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 4 || height < 4 || width > 96 || height > 96)
    throw new Error("地图宽高须为 4 到 96 之间的整数。");
  if (!tileSizes.some((n) => n === size)) throw new Error("每格请选择 16、32 或 64 像素。");
  if (width * height * size * size > 4_194_304 || Math.max(width, height) * size > 4096)
    throw new Error("成图请控制在 419 万像素以内，长边不超过 4096 像素。可减小每格尺寸。");
}

export function blankMap(width = 30, height = 18, size: TileSize = 16): TerrainMap {
  checkSize(width, height, size);
  return {
    width,
    height,
    size,
    cells: new Uint8Array((width + 1) * (height + 1)),
    textures: materials.map(() => null),
    rounded: true,
    scenery: false,
    decorations: [],
  };
}

export function valley(): TerrainMap {
  const map = blankMap();
  for (let y = 0; y <= map.height; y++) {
    for (let x = 0; x <= map.width; x++) {
      const river = 15 + 2.35 * Math.sin(y * 0.53 - 0.6) + 1.65 * Math.sin(y * 0.26 - 2.5);
      const trail = y <= 8 ? 6.2 - 0.45 * (y - 6) : 5.1 + 1.2 * Math.sin(y * 0.85);
      let id = GRASS;
      if (
        (x < 8 && Math.abs(x - trail) < 1.08 && y >= 6) ||
        (x > 4 && Math.abs(y - (9 + 0.85 * Math.sin(x * 0.65 + 1))) <= 1 && (x < 11 || x > 18)) ||
        (x >= 9 && x <= 18 && (y === 9 || y === 10)) ||
        (Math.abs(x - 24.5 - Math.sin(y * 0.86)) < 1.05 && y >= 9)
      )
        id = SAND;
      if (((x - 24) / 3.6) ** 2 + ((y - 5.5) / 2.9) ** 2 < 1) id = STONE;
      if (
        Math.abs(x - river) < 2.3 + 0.65 * Math.cos(y * 0.77) ||
        ((x - 10) / 3.65) ** 2 + ((y - 14.5) / 2.35) ** 2 < 1 ||
        ((x - 19) / 4) ** 2 + ((y - 4) / 2.4) ** 2 < 1
      )
        id = WATER;
      if (x >= 10 && x <= 17 && (y === 9 || y === 10)) id = STONE;
      map.cells[y * (map.width + 1) + x] = id;
    }
  }
  return { ...map, scenery: true, decorations: valleyObjects(map) };
}

export function resize(map: TerrainMap, width: number, height: number, size: TileSize): TerrainMap {
  checkSize(width, height, size);
  if (width === map.width && height === map.height) return map.size === size ? map : { ...map, size };
  const cells = new Uint8Array((width + 1) * (height + 1));
  for (let y = 0; y <= Math.min(height, map.height); y++) {
    const start = y * (map.width + 1);
    cells.set(map.cells.subarray(start, start + Math.min(width, map.width) + 1), y * (width + 1));
  }
  const decorations = map.decorations.filter(({ x, y }) => x < width && y < height);
  return { ...map, cells, width, height, size, decorations };
}

/** Standard 4x4 order. The index into this array is the local tile ID, not the mask. */
export const MASKS = [4, 10, 13, 12, 9, 14, 15, 7, 2, 3, 11, 5, 0, 8, 6, 1] as const;
export const SLOT = Array.from({ length: 16 }, (_, mask) => MASKS.findIndex((value) => value === mask));
export const WEIGHTS = { tl: 1, tr: 2, bl: 4, br: 8 } as const;

export function setTransitions(map: TerrainMap, sheet: Pixels): TerrainMap {
  const size = sheet.width / 4;
  if (!tileSizes.some(n => n === size) || sheet.height !== sheet.width ||
    sheet.data.length !== sheet.width * sheet.height * 4)
    throw new Error("请使用 64、128 或 256 像素见方的 4 × 4 图集。");
  for (let i = 3; i < sheet.data.length; i += 4)
    if (sheet.data[i] !== 255) throw new Error("双地形图集须铺满两种地表，不能有透明像素。");
  const sample = (mask: number) => {
    const slot = SLOT[mask];
    const data = new Uint8ClampedArray(size * size * 4);
    for (let row = 0; row < size; row++) {
      const start = (((slot >> 2) * size + row) * sheet.width + (slot % 4) * size) * 4;
      data.set(sheet.data.subarray(start, start + size * 4), row * size * 4);
    }
    return { width: size, height: size, data };
  };
  const textures = [...map.textures];
  textures[GRASS] = sample(0);
  textures[SAND] = sample(15);
  return { ...map, textures, transitions: sheet, rounded: true };
}

export function at(map: TerrainMap, x: number, y: number): number {
  return map.cells[clamp(Math.round(y), 0, map.height) * (map.width + 1) + clamp(Math.round(x), 0, map.width)];
}

/**
 * Fill the lower material under higher ones at mixed junctions. For example, the
 * sand/water/stone meeting point must not reveal grass through three rounded edges.
 * A layer covered entirely by the next one can be omitted.
 */
export function masksFor(map: TerrainMap, x: number, y: number): number[] {
  const start = x + y * (map.width + 1);
  const masks = materials.map(() => 0);
  masks[map.cells[start]] |= 1;
  masks[map.cells[start + 1]] |= 2;
  masks[map.cells[start + map.width + 1]] |= 4;
  masks[map.cells[start + map.width + 2]] |= 8;
  let above = 0;
  for (let layer = masks.length - 1; layer > 0; layer--) {
    if (masks[layer]) masks[layer] = above |= masks[layer];
  }
  masks[GRASS] = 15;
  return masks;
}

function smooth(t: number) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

export function contains(mask: number, u: number, v: number, rounded: boolean): boolean {
  if (!mask || mask === 15) return mask === 15;
  if (!rounded) return !!(mask & (1 << ((u >= 0.5 ? 1 : 0) + (v >= 0.5 ? 2 : 0))));
  const a = smooth(u),
    b = smooth(v);
  const coverage =
    (mask & 1) * (1 - a) * (1 - b) +
    ((mask >> 1) & 1) * a * (1 - b) +
    ((mask >> 2) & 1) * (1 - a) * b +
    ((mask >> 3) & 1) * a * b;
  // Resolve the two saddle cases identically. A shared edge only depends on its two ends.
  return coverage > 0.5 + (mask === 6 || mask === 9 ? 0.04 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) : 0);
}

export function groundAt(map: TerrainMap, x: number, y: number): number {
  const col = clamp(Math.floor(x), 0, map.width - 1),
    row = clamp(Math.floor(y), 0, map.height - 1);
  const masks = masksFor(map, col, row);
  for (let id = masks.length - 1; id > 0; id--) if (contains(masks[id], x - col, y - row, map.rounded)) return id;
  return GRASS;
}

/** Interpolate gaps in pointer events without creating additional undo steps. */
export function paint(map: TerrainMap, from: Point, to: Point, id: number, radius: number): TerrainMap {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const n = Math.max(1, Math.abs(dx), Math.abs(dy));
  let copy: Uint8Array | undefined;
  for (let step = 0; step <= n; step++) {
    const x = Math.round(from.x + (dx * step) / n),
      y = Math.round(from.y + (dy * step) / n);
    for (let row = Math.max(0, y - radius); row <= Math.min(map.height, y + radius); row++) {
      for (let col = Math.max(0, x - radius); col <= Math.min(map.width, x + radius); col++) {
        const index = row * (map.width + 1) + col;
        if (map.cells[index] === id) continue;
        copy ??= map.cells.slice();
        copy[index] = id;
      }
    }
  }
  return copy ? { ...map, cells: copy } : map;
}

export function rectangle(map: TerrainMap, a: Point, b: Point, id: number): TerrainMap {
  const x0 = clamp(Math.min(a.x, b.x), 0, map.width);
  const x1 = clamp(Math.max(a.x, b.x), 0, map.width);
  const y0 = clamp(Math.min(a.y, b.y), 0, map.height);
  const y1 = clamp(Math.max(a.y, b.y), 0, map.height);
  const cells = map.cells.slice();
  for (let y = y0; y <= y1; y++) {
    const offset = y * (map.width + 1);
    cells.fill(id, offset + x0, offset + x1 + 1);
  }
  return { ...map, cells };
}

export function flood(map: TerrainMap, point: Point, id: number): TerrainMap {
  const stride = map.width + 1,
    start = point.y * stride + point.x,
    old = map.cells[start];
  if (old === id) return map;
  const cells = map.cells.slice(),
    stack = [start];
  const visit = (i: number) => {
    if (cells[i] === old) {
      cells[i] = id;
      stack.push(i);
    }
  };
  cells[start] = id;
  while (stack.length) {
    const i = stack.pop()!;
    if (i % stride) visit(i - 1);
    if (i % stride < map.width) visit(i + 1);
    if (i >= stride) visit(i - stride);
    if (i + stride < cells.length) visit(i + stride);
  }
  return { ...map, cells };
}
