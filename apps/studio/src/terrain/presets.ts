import { blankMap, GRASS, SAND, WATER, STONE, SNOW, valley, type TerrainMap } from "./model";
import { decodeDecorations, type ObjectKind } from "./decorations";

type Item = [ObjectKind, number, number];

function scene(ground: (x: number, y: number) => number, items: Item[]): TerrainMap {
  const map = blankMap();
  for (let y = 0; y <= map.height; y++)
    for (let x = 0; x <= map.width; x++) map.cells[y * (map.width + 1) + x] = ground(x, y);
  const decorations = decodeDecorations(items.map(([kind, x, y]) => ({ kind, x, y })), map);
  return { ...map, scenery: true, decorations };
}

function islands() {
  return scene((x, y) => {
    const shore = Math.min(
      ((x - 9) / 8.5) ** 2 + ((y - 8) / 7.4) ** 2,
      ((x - 23) / 6.3) ** 2 + ((y - 10) / 6.1) ** 2,
      ((x - 4) / 2.7) ** 2 + ((y - 16) / 1.8) ** 2,
    ) + Math.sin(x * 1.2 + y * 0.7) * 0.085;
    // Keep the two shores apart even where the ellipses meet. The bridge
    // spans cells 15–19 in row 9 and its ends land on the beaches.
    const channel = y >= 8 && y <= 11
      ? x >= 16 && x <= 19
      : Math.abs(x - 17.5 + Math.sin(y * 0.8)) < 1.9;
    if (shore > 1 || channel) return WATER;
    if (shore > 0.62 || (x >= 9 && x < 25 && Math.abs(y - 9 + Math.sin(x / 3)) < 1)) return SAND;
    return GRASS;
  }, [
    ["pine", 6, 4], ["pine", 4, 6], ["oak", 11, 4], ["cabin", 8, 7], ["lantern", 10, 8],
    ["sign", 12, 10], ["fire", 7, 11], ["rocks", 5, 10], ["flowers", 10, 12], ["flowers", 5, 7],
    ["bridge", 15, 9], ["bridge", 16, 9], ["bridge", 17, 9], ["bridge", 18, 9], ["bridge", 19, 9],
    ["oak", 23, 7], ["pine", 25, 8], ["rocks", 22, 11], ["mushrooms", 24, 12],
    ["lily", 18, 3], ["lily", 15, 14], ["rocks", 3, 16], ["flowers", 23, 9],
  ]);
}

function winter() {
  return scene((x, y) => {
    if (Math.abs(x - 15 - 2 * Math.cos(y / 2.5)) < 1.8 || ((x - 17) / 5) ** 2 + ((y - 14) / 2.5) ** 2 < 1)
      return WATER;
    if (Math.abs(y - 9.5) < 1 || (Math.abs(x - 6) < 1.2 && y >= 6) ||
      (Math.abs(x - 23) < 1.5 && y >= 6 && y < 14)) return STONE;
    return SNOW;
  }, [
    ["cabin", 6, 6], ["cabin", 23, 5], ["lantern", 8, 8], ["lantern", 21, 8], ["fire", 23, 12],
    ["bridge", 10, 9], ["bridge", 11, 9], ["bridge", 12, 9], ["bridge", 13, 9],
    ["bridge", 14, 9], ["bridge", 15, 9], ["bridge", 16, 9],
    ["sign", 17, 8], ["fence", 3, 7], ["fence", 4, 7], ["fence", 24, 7], ["fence", 25, 7],
    ["rocks", 14, 5], ["rocks", 21, 15], ["rocks", 10, 13],
    ...[[1, 3], [3, 4], [10, 3], [12, 5], [20, 3], [27, 4], [28, 6], [1, 7], [19, 7],
      [2, 14], [1, 16], [4, 15], [8, 13], [10, 16], [26, 13], [28, 15], [24, 17]].map(([x, y]): Item => ["fir", x, y]),
  ]);
}

function courtyard() {
  const items: Item[] = [["fountain", 14, 8], ["cabin", 5, 6], ["cabin", 24, 6]];
  for (const x of [1, 3, 8, 11, 17, 20, 26, 28]) {
    items.push(["pine", x, 2], ["oak", x, 16]);
  }
  for (const x of [9, 19]) {
    for (const y of [4, 12]) items.push(["lantern", x, y]);
    for (const y of [6, 10]) items.push(["flowers", x, y]);
  }
  for (const x of [4, 6, 23, 25]) items.push(["lily", x, 12]);
  return scene((x, y) => {
    if ((Math.abs(x - 5.5) < 3 || Math.abs(x - 24.5) < 3) && Math.abs(y - 12.5) < 2) return WATER;
    if (Math.abs(x - 14.5) < 4 && Math.abs(y - 8.5) < 4) return STONE;
    if (Math.abs(x - 14.5) < 1 || Math.abs(y - 8.5) < 1) return SAND;
    return GRASS;
  }, items);
}

export const templates = [
  { name: "溪谷村落", make: valley },
  { name: "双岛渡口", make: islands },
  { name: "雪松小镇", make: winter },
  { name: "花园广场", make: courtyard },
  { name: "空白草地", make: () => blankMap() },
];
