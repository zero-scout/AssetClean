import { toCanvas } from "../tools/image";
import { box, dot, hash, landscape, drawObject } from "./art";
import { MASKS, SAND, SLOT, SNOW, STONE, WATER, contains, masksFor, materials, type TerrainMap } from "./model";

export type AtlasSet = HTMLCanvasElement[];

export function canvas(width: number, height = width) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

export function pen(c: HTMLCanvasElement) {
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

export function texture(id: number) {
  const c = canvas(16),
    p = pen(c);
  const colors = [
    ["#9dce60", "#a6d567", "#91c75c"],
    ["#efd095", "#f4d89f", "#e7c087"],
    ["#37acc5", "#41b7ca", "#32a6c2"],
    ["#a29a8b", "#b5ada0", "#c8bda6"],
    ["#e5f1fc", "#d1e6f7", "#f5faff"],
  ][id];
  box(p, 0, 0, 16, 16, colors[0]);
  if (id === STONE) {
    box(p, 0, 0, 16, 16, "#736861");
    for (let j = 0; j < 4; j++)
      for (let i = -1; i < 2; i++) {
        const x = i * 8 + 4 * (j % 2),
          y = j * 4;
        box(p, x, y, 7, 3, colors[(i + j + 3) % 3]);
        box(p, x + 1, y, 5, 1, "#dbd1bd");
        dot(p, x + 6, y + 2, "#8e8779");
      }
  } else {
    for (let j = 0; j < 15; j++) {
      const x = Math.floor(hash(j, 9) * 16),
        y = Math.floor(hash(j, 10) * 16);
      box(p, x, y, id === WATER ? 2 + (j % 4) : 1 + (j % 2), 1, colors[1 + (j % 2)]);
    }
  }
  return c;
}

/** Keep the material sampled in phase across the sheet. Draw the shore only inside its mask. */
export function makeAtlas(id: number, image: HTMLCanvasElement, size: number, rounded: boolean) {
  const c = canvas(size * 4),
    p = pen(c),
    unit = size / 16;
  for (const [index, mask] of MASKS.entries()) {
    if (!mask) continue;
    const ox = (index % 4) * size,
      oy = (index >> 2) * size;
    p.drawImage(image, ox, oy, size, size);
    if (mask === 15) continue;
    const inside = (x: number, y: number) => contains(mask, (x + 0.5) / size, (y + 0.5) / size, rounded);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const X = x + ox,
          Y = y + oy;
        if (!inside(x, y)) {
          p.clearRect(X, Y, 1, 1);
          continue;
        }
        if (!rounded) continue;
        const rim = (d: number) => !inside(x - d, y) || !inside(x + d, y) || !inside(x, y + d) || !inside(x, y - d);
        if (id === WATER) {
          if (!inside(x, y - unit)) dot(p, X, Y, "#92703e");
          else if (!inside(x, y - 2 * unit)) dot(p, X, Y, "#694942");
          else if (!inside(x, y - 3 * unit)) dot(p, X, Y, "#267e9a");
          else if (rim(unit)) dot(p, X, Y, "#f4f7c8");
          else if (rim(2 * unit)) dot(p, X, Y, "#7fdbcd");
          else if (rim(3 * unit) && hash(x, y) > 0.68) dot(p, X, Y, "#d3f6e2");
        } else if (rim(unit)) {
          if (id === STONE) dot(p, X, Y, !inside(x, y + unit) ? "#665245" : "#e7d6b7");
          else if (id === SAND) dot(p, X, Y, hash(x, y) > 0.3 ? "#d7ac6e" : "#e8be7f");
          else if (id === SNOW) dot(p, X, Y, !inside(x, y + unit) ? "#92b5da" : "#ffffff");
          else dot(p, X, Y, "#609e4e");
        } else if (id === SAND && rim(unit * 2) && hash(x, y) > 0.57) dot(p, X, Y, "#f9e1ad");
      }
  }
  return c;
}

export function makeAtlases(textures: TerrainMap["textures"], size: number, rounded: boolean, transitions?: TerrainMap["transitions"]): AtlasSet {
  return materials.map((_, i) => {
    if (i === SAND && rounded && transitions) {
      const sheet = canvas(size * 4);
      pen(sheet).drawImage(toCanvas(transitions), 0, 0, sheet.width, sheet.height);
      return sheet;
    }
    const custom = textures[i];
    return makeAtlas(i, custom ? toCanvas(custom) : texture(i), size, rounded);
  });
}

export function drawTile(
  p: CanvasRenderingContext2D,
  sheet: HTMLCanvasElement,
  tile: number,
  x: number,
  y: number,
  size: number,
) {
  const s = sheet.width / 4;
  p.drawImage(sheet, (tile % 4) * s, (tile >> 2) * s, s, s, x, y, size, size);
}

export function drawMap(
  p: CanvasRenderingContext2D,
  map: TerrainMap,
  atlases: AtlasSet,
  size: number,
  withScenery: boolean,
) {
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const masks = masksFor(map, x, y);
      // Tiles with a completely filled upper layer don't need lower layers on screen.
      const floor = masks.lastIndexOf(15);
      for (let layer = floor; layer < masks.length; layer++) {
        if (masks[layer]) drawTile(p, atlases[layer], SLOT[masks[layer]], x * size, y * size, size);
      }
    }
  }
  if (withScenery && (map.scenery || map.decorations.length > 0)) drawDetails(p, map, size);
}

function drawDetails(p: CanvasRenderingContext2D, map: TerrainMap, size: number) {
  p.save();
  p.scale(size / 16, size / 16);
  if (map.scenery) landscape(p, map);
  for (const { kind, x, y } of map.decorations) drawObject(p, kind, x * 16 + 8, y * 16 + 8);
  p.restore();
}

export function renderMap(map: TerrainMap, atlases: AtlasSet, size = map.size) {
  const c = canvas(map.width * size, map.height * size);
  drawMap(pen(c), map, atlases, size, true);
  return c;
}

export function detailLayer(map: TerrainMap) {
  const c = canvas(map.width * map.size, map.height * map.size),
    p = pen(c);
  const tiles = new Int32Array(map.width * map.height).fill(-1);
  drawDetails(p, map, map.size);
  const { data } = p.getImageData(0, 0, c.width, c.height);
  for (let y = 0; y < c.height; y++) {
    const start = Math.floor(y / map.size) * map.width;
    for (let x = 0; x < c.width; x++) {
      if (!data[(c.width * y + x) * 4 + 3]) continue;
      const at = start + Math.floor(x / map.size);
      tiles[at] = at;
      x += map.size - 1 - (x % map.size);
    }
  }
  return { image: c, tiles };
}
