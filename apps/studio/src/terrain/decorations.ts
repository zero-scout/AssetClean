import type { Point, TerrainMap } from "./model";

export const objects = [
  ["oak", "阔叶树"], ["pine", "青松"], ["fir", "雪松"], ["flowers", "花丛"],
  ["rocks", "岩石"], ["lily", "睡莲"], ["cabin", "木屋"], ["fountain", "喷泉"],
  ["fence", "栅栏"], ["bridge", "横桥"], ["pier", "竖桥"], ["lantern", "路灯"],
  ["sign", "路牌"], ["fire", "篝火"], ["mushrooms", "蘑菇"],
] as const;
export type ObjectKind = (typeof objects)[number][0];
export type Decoration = Point & { kind: ObjectKind };
export type Stamp = ObjectKind | "erase" | "move";
export const MAX_DECORATIONS = 512;

export const cellId = (p: Point) => p.y * 128 + p.x;
const inBounds = (p: Point, map: TerrainMap) =>
  Number.isInteger(p.x) && p.x >= 0 && p.x < map.width && Number.isInteger(p.y) && p.y >= 0 && p.y < map.height;
const depth = (kind: ObjectKind) => kind === "bridge" || kind === "pier" || kind === "lily" ? 0 : 1;
const order = (a: Decoration, b: Decoration) => depth(a.kind) - depth(b.kind) || cellId(a) - cellId(b);

export function decodeDecorations(raw: unknown, map: TerrainMap): Decoration[] {
  if (!Array.isArray(raw) || raw.length > MAX_DECORATIONS) throw new Error("景物列表有误或超过 512 件。");
  const taken = new Set<number>();
  return raw.map((item) => {
    if (!item || !objects.some(([kind]) => item.kind === kind) || !inBounds(item, map) || taken.has(cellId(item)))
      throw new Error("地图有未知、重叠或超出范围的景物。");
    taken.add(cellId(item));
    return { x: item.x, y: item.y, kind: item.kind } as Decoration;
  }).sort(order);
}

// A gesture is committed as one edit. Trees, buildings and lights use one anchor
// even when the sprite extends across several tiles. Bridges and fences connect.
export function stamp(map: TerrainMap, from: Point, to: Point, tool: Stamp): TerrainMap {
  if (!inBounds(from, map) || !inBounds(to, map)) return map;
  const items = new Map(map.decorations.map((item) => [cellId(item), item]));
  let changed = false;
  if (tool === "move") {
    const picked = items.get(cellId(from));
    if (!picked || items.has(cellId(to))) return map;
    items.delete(cellId(from));
    items.set(cellId(to), { ...to, kind: picked.kind });
    changed = true;
  } else {
    const dx = to.x - from.x, dy = to.y - from.y;
    const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(from.x + dx * i / steps), y = Math.round(from.y + dy * i / steps);
      const key = cellId({ x, y });
      if (tool === "erase") {
        if (items.delete(key)) changed = true;
      } else {
        if (items.get(key)?.kind === tool || (items.size >= MAX_DECORATIONS && !items.has(key))) continue;
        items.set(key, { x, y, kind: tool });
        changed = true;
      }
    }
  }
  return changed ? { ...map, decorations: Array.from(items.values()).sort(order) } : map;
}

export function sameDecorations(a: readonly Decoration[], b: readonly Decoration[]) {
  return a === b || (a.length === b.length && a.every((item, i) =>
    item.kind === b[i].kind && cellId(item) === cellId(b[i])));
}

// Older v1 projects only carried the scenery toggle. Recreate the visible
// valley fixtures at the nearest tile anchors once, so they can be edited too.
export function valleyObjects(map: TerrainMap): Decoration[] {
  const corner = (x: number, y: number) => map.cells[y * (map.width + 1) + x];
  const parts: Decoration[] = [];
  const put = (x: number, y: number, kind: ObjectKind) => {
    if (inBounds({ x, y }, map) && !parts.some((item) => item.x === x && item.y === y))
      parts.push({ x, y, kind });
  };
  if (map.width >= 8 && map.height >= 5 && corner(6, 5) === 0 && corner(6, 4) === 0) put(5, 4, "cabin");
  if (map.width >= 25 && map.height >= 6 && [23, 24, 25].every((x) => corner(x, 5) === 3)) put(23, 5, "fountain");
  if (!map.textures[3] && map.height >= 10)
    for (let x = 10; x <= Math.min(16, map.width - 1); x++)
      if ([x, x + 1].every((u) => corner(u, 9) === 3 && corner(u, 10) === 3)) put(x, 9, "bridge");
  for (const [x, y] of [[3, 5], [4, 5], [7, 5], [8, 5], [21, 5], [25, 5], [2, 13], [3, 13]])
    if (corner(x, y) === 0) put(x, y, "fence");
  for (const [x, y] of [
    [1,1],[3,1],[5,1],[9,1],[10,2],[0,3],[2,3],[1,5],[9,5],[10,6],[1,7],[0,12],[2,13],[1,14],
    [0,16],[2,18],[7,18],[18,1],[20,1],[22,1],[24,1],[26,2],[29,2],[28,3],[29,6],[27,7],
    [19,8],[21,8],[28,12],[30,13],[22,14],[29,15],[27,17],[28,18],[30,18],[20,17],[21,18],[18,18],
  ]) if (x <= map.width && y <= map.height && corner(x, y) === 0) put(Math.min(x, map.width - 1), y - 1, "oak");
  return parts.sort(order);
}
