import { MASKS, SLOT, masksFor, materials, type TerrainMap } from "./model";

export type ExportLayer = {
  name: string;
  columns: number;
  rows: number;
  /** Local tile indices; -1 means empty. */
  tiles: Int32Array;
  terrain: boolean;
};
export type MapLayout = Pick<TerrainMap, "width" | "height" | "size">;

export function buildLayers(map: TerrainMap): ExportLayer[] {
  const layers = materials.map(({ id }) => ({
    name: id,
    columns: 4,
    rows: 4,
    terrain: true,
    tiles: new Int32Array(map.width * map.height).fill(-1),
  }));
  for (let y = 0; y < map.height; y++)
    for (let x = 0; x < map.width; x++) {
      const masks = masksFor(map, x, y);
      masks.forEach((mask, i) => {
        if (mask) layers[i].tiles[y * map.width + x] = SLOT[mask];
      });
    }
  return layers;
}

const xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
export function wangId(mask: number) {
  // Clockwise from north: top, TR, right, BR, bottom, BL, left, TL.
  return [2, 8, 4, 1].flatMap((bit) => [0, mask & bit ? 1 : 2]);
}

export function tiledSet(layer: ExportLayer, size: number): string {
  const { name, columns, rows, terrain } = layer;
  const color = materials.find((m) => m.id === name)?.color;
  const lines = [
    xml +
      '<tileset version="1.10" name="' +
      name +
      '" tilewidth="' +
      size +
      '" tileheight="' +
      size +
      '" tilecount="' +
      columns * rows +
      '" columns="' +
      columns +
      '">',
    ' <image source="' + name + '.png" width="' + columns * size + '" height="' + rows * size + '"/>',
  ];
  if (terrain) {
    lines.push(
      ' <wangsets><wangset name="' + name + '" type="corner" tile="' + SLOT[15] + '">',
      '  <wangcolor name="' + name + '" color="' + color + '" tile="' + SLOT[15] + '" probability="1"/>',
      '  <wangcolor name="empty" color="#242424" tile="' + SLOT[0] + '" probability="1"/>',
      ...MASKS.map((m, i) => '  <wangtile tileid="' + i + '" wangid="' + wangId(m).join(",") + '"/>'),
      " </wangset></wangsets>",
    );
  }
  return lines.join("\n") + "\n</tileset>\n";
}

export function tiledMap({ width, height, size }: MapLayout, layers: ExportLayer[]): string {
  const bounds = 'width="' + width + '" height="' + height + '"';
  // The map only uses TMX 1.4 features (Creator 3.8's supported version).
  // Corner Wang metadata stays in the separate, modern TSX documents.
  const lines = [
    xml +
      '<map version="1.4" orientation="orthogonal" renderorder="right-down" ' +
      bounds +
      ' tilewidth="' +
      size +
      '" tileheight="' +
      size +
      '" infinite="0" nextlayerid="' +
      (layers.length + 1) +
      '" nextobjectid="1">',
  ];
  const ids: number[] = [];
  let first = 1;
  for (const layer of layers) {
    ids.push(first);
    lines.push(' <tileset firstgid="' + first + '" source="' + layer.name + '.tsx"/>');
    first += layer.columns * layer.rows;
  }
  layers.forEach((layer, i) => {
    const rows: string[] = [];
    for (let y = 0; y < height; y++) {
      const cells = layer.tiles.subarray(y * width, (y + 1) * width);
      rows.push(Array.from(cells, (n) => (n < 0 ? 0 : n + ids[i])).join(","));
    }
    lines.push(
      ' <layer id="' + (i + 1) + '" name="' + layer.name + '" ' + bounds + ">",
      '  <data encoding="csv">',
      rows.join(",\n"),
      "  </data>",
      " </layer>",
    );
  });
  return lines.join("\n") + "\n</map>\n";
}

export function godotSet(layer: ExportLayer, size: number) {
  const lines = [
    '[gd_resource type="TileSet" load_steps=3 format=3]',
    "",
    '[ext_resource type="Texture2D" path="' + layer.name + '.png" id="1_atlas"]',
    "",
    '[sub_resource type="TileSetAtlasSource" id="TileSetAtlasSource_terrain"]',
    'texture = ExtResource("1_atlas")',
    "texture_region_size = Vector2i(" + size + ", " + size + ")",
  ];
  const indices = layer.terrain ? MASKS.map((_, i) => i) : Array.from(new Set(layer.tiles)).filter((id) => id >= 0);
  const corners = ["top_left_corner", "top_right_corner", "bottom_left_corner", "bottom_right_corner"];
  for (const n of indices) {
    const key = (n % layer.columns) + ":" + Math.floor(n / layer.columns) + "/0";
    lines.push(key + " = 0");
    if (!layer.terrain || !MASKS[n]) continue;
    lines.push(key + "/terrain_set = 0", key + "/terrain = 0");
    corners.forEach((bit, index) => {
      if (MASKS[n] & (1 << index)) lines.push(key + "/terrains_peering_bit/" + bit + " = 0");
    });
  }
  lines.push("", "[resource]", "tile_size = Vector2i(" + size + ", " + size + ")");
  if (layer.terrain) {
    const color = parseInt(materials.find((m) => m.id === layer.name)!.color.slice(1), 16);
    const rgb = [16, 8, 0].map((shift) => (((color >> shift) & 255) / 255).toFixed(4));
    lines.push(
      "terrain_set_0/mode = 1",
      'terrain_set_0/terrain_0/name = "' + layer.name + '"',
      "terrain_set_0/terrain_0/color = Color(" + rgb.join(", ") + ", 1)",
    );
  }
  lines.push('sources/0 = SubResource("TileSetAtlasSource_terrain")');
  return lines.join("\n") + "\n";
}

/** Godot 4.3+ TileMapLayer format 0. Six little-endian 16-bit values per occupied cell. */
export function godotBytes(layer: ExportLayer, width: number) {
  const bytes = [0, 0];
  layer.tiles.forEach((id, i) => {
    if (id < 0) return;
    for (const n of [i % width, Math.floor(i / width), 0, id % layer.columns, Math.floor(id / layer.columns), 0])
      bytes.push(n & 255, n >> 8);
  });
  return bytes;
}

export function godotScene({ width }: MapLayout, layers: ExportLayer[]) {
  const lines = ["[gd_scene load_steps=" + (layers.length + 1) + " format=3]", ""];
  layers.forEach(({ name }, i) =>
    lines.push('[ext_resource type="TileSet" path="' + name + '.tres" id="' + (i + 1) + '_set"]'),
  );
  lines.push("", '[node name="Terrain" type="Node2D"]');
  layers.forEach((layer, i) => {
    const bytes = godotBytes(layer, width);
    lines.push("", '[node name="' + layer.name + '" type="TileMapLayer" parent="."]', "texture_filter = 1");
    if (bytes.length > 2) lines.push("tile_map_data = PackedByteArray(" + bytes.join(",") + ")");
    lines.push('tile_set = ExtResource("' + (i + 1) + '_set")');
  });
  return lines.join("\n") + "\n";
}

export function godotProject({ width, height, size }: MapLayout) {
  return [
    "config_version=5",
    "",
    "[application]",
    'config/name="AssetClean Terrain"',
    'run/main_scene="res://terrain.tscn"',
    "",
    "[display]",
    "window/size/viewport_width=" + width * size,
    "window/size/viewport_height=" + height * size,
    'window/stretch/mode="canvas_items"',
    "",
    "[rendering]",
    'renderer/rendering_method="gl_compatibility"',
    "textures/canvas_textures/default_texture_filter=0",
    "",
  ].join("\n");
}

export function unityData({ width, height, size }: MapLayout, layers: ExportLayer[]) {
  return JSON.stringify({
    width,
    height,
    size,
    layers: layers.map(({ name, columns, rows, tiles }) => ({ name, columns, rows, tiles: Array.from(tiles) })),
  });
}
