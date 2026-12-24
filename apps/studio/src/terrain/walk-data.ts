import { contains, masksFor, type TerrainMap } from "./model";

export function walkData(map: TerrainMap) {
  const { width, height } = map;
  const masks: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) masks.push(...masksFor(map, x, y).slice(1));
  const lookup = Array.from({ length: 16 * 256 }, (_, i) =>
    Number(contains(i >> 8, ((i & 15) + 0.5) / 16, (((i >> 4) & 15) + 0.5) / 16, map.rounded)),
  );
  return { width, height, masks, lookup };
}

export type WalkData = ReturnType<typeof walkData>;
