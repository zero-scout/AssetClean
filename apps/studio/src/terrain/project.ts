import { decodeDecorations, valleyObjects } from "./decorations";
import { blankMap, checkSize, setTransitions, materials, MASKS, valley, WEIGHTS, type TerrainMap } from "./model";

const FORMAT = "assetclean.terrain";
export const PROJECT_FILE = "terrain.json";
export const MAX_SOURCE_BYTES = 512 * 1024;

function encodePixels(source: NonNullable<TerrainMap["transitions"]>) {
  let bytes = "";
  // Encode on bounded chunks. A 256 × 256 RGBA sheet exceeds the maximum
  // argument count for a single call to fromCharCode.
  const data = source.data;
  for (let start = 0; start < data.length; start += 8192)
    bytes += String.fromCharCode(...data.subarray(start, start + 8192));
  return { size: source.width, rgba: btoa(bytes) };
}

export function encodeMap(map: TerrainMap): string {
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    width: map.width,
    height: map.height,
    tileSize: map.size,
    gridWidth: map.width + 1,
    gridHeight: map.height + 1,
    corners: Array.from(map.cells),
    terrain: materials.map((m) => m.id),
    cornerWeights: WEIGHTS,
    maskByTile: MASKS,
    textures: map.textures.map(source => source ? encodePixels(source) : null),
    ...(map.transitions ? { transitionSheet: encodePixels(map.transitions) } : {}),
    rounded: map.rounded,
    scenery: map.scenery,
    decorations: map.decorations,
  });
}

export function decodeMap(source: string): TerrainMap {
  if (source.length > MAX_SOURCE_BYTES) throw new Error("地图工程超过 512 KB，请选择工坊导出的 terrain.json。");
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("工程文件不是有效的 JSON。");
  }
  if (!value || typeof value !== "object") throw new Error("无法识别地形工程。");
  const legacy =
    value.format === undefined &&
    value.version === undefined &&
    value.width === 30 &&
    value.height === 18 &&
    value.tileSize === 16 &&
    JSON.stringify(value.terrain) === '["grass","sand","water","stone"]';
  if (
    (!legacy && (value.format !== FORMAT || value.version !== 1)) ||
    typeof value.rounded !== "boolean" ||
    typeof value.scenery !== "boolean"
  )
    throw new Error("请选择像素地形工坊导出的 terrain.json 工程。");
  const { width, height, tileSize } = value;
  checkSize(width, height, tileSize);
  const result = blankMap(width, height, tileSize);
  if (
    !Array.isArray(value.corners) ||
    value.corners.length !== result.cells.length ||
    value.corners.some(
      (n: unknown) => typeof n !== "number" || !Number.isInteger(n) || n < 0 || n >= (legacy ? 4 : materials.length),
    )
  )
    throw new Error("地图角点数量或地形编号有误。");
  if (
    !legacy &&
    (JSON.stringify(value.terrain) !== JSON.stringify(materials.map((v) => v.id)) ||
      !Array.isArray(value.textures) ||
      value.textures.length !== materials.length)
  )
    throw new Error("工程的地形列表不匹配。");
  const textures = materials.map((_, i) => {
    const tile = legacy ? null : value.textures[i];
    if (tile === null) return null;
    if (
      !tile ||
      ![16, 32, 64].includes(tile.size) ||
      typeof tile.rgba !== "string" ||
      tile.rgba.length !== Math.ceil((tile.size ** 2 * 4) / 3) * 4
    )
      throw new Error("工程中的纹理尺寸不正确。");
    let bytes: string;
    try {
      bytes = atob(tile.rgba);
    } catch {
      throw new Error("工程中的纹理编码损坏。");
    }
    if (bytes.length !== tile.size ** 2 * 4) throw new Error("工程中的纹理数据不完整。");
    const data = new Uint8ClampedArray(bytes.length);
    for (let j = 0; j < data.length; j++) {
      data[j] = bytes.charCodeAt(j);
      if (j % 4 === 3 && data[j] !== 255) throw new Error("地表纹理中含有透明像素。");
    }
    return { width: tile.size, height: tile.size, data };
  });
  result.cells.set(value.corners);
  const map = { ...result, textures, scenery: value.scenery, rounded: value.rounded };
  const decorations = value.decorations === undefined
    ? (map.scenery ? valleyObjects(map) : [])
    : decodeDecorations(value.decorations, map);
  if (value.transitionSheet !== undefined) {
    const sheet = value.transitionSheet;
    if (legacy || !sheet || ![64, 128, 256].includes(sheet.size) ||
      JSON.stringify(value.cornerWeights) !== JSON.stringify(WEIGHTS) ||
      JSON.stringify(value.maskByTile) !== JSON.stringify(MASKS) ||
      typeof sheet.rgba !== "string" || sheet.rgba.length !== Math.ceil(sheet.size * sheet.size * 4 / 3) * 4)
      throw new Error("双地形图集格式不匹配。");
    let bytes: string;
    try { bytes = atob(sheet.rgba); } catch { throw new Error("双地形图集编码损坏。"); }
    const data = new Uint8ClampedArray(bytes.length);
    for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i);
    const applied = setTransitions(map, { width: sheet.size, height: sheet.size, data });
    return { ...applied, decorations, rounded: map.rounded };
  }
  return { ...map, decorations };
}

export async function readMapFile(file: File): Promise<TerrainMap> {
  if (/\.zip$/i.test(file.name)) {
    if (file.size > 48 * 1024 * 1024) throw new Error("压缩包超过 48 MB，请解压并选择 terrain.json。");
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(file);
    const entry = zip.file(PROJECT_FILE);
    if (!entry) throw new Error("压缩包根目录没有 terrain.json，请选择工坊导出的地图包。");
    // Only decompress the project document, with a bound on *actual* output.
    const text = await new Promise<string>((resolve, reject) => {
      // JSZip 3.10 exposes this on each file but the distributed declaration omits it.
      const streaming = entry as typeof entry & {
        internalStream(kind: "uint8array"): import("jszip").JSZipStreamHelper<Uint8Array>;
      };
      const stream = streaming.internalStream("uint8array");
      const decoder = new TextDecoder();
      let length = 0,
        output = "";
      stream
        .on("data", (data) => {
          length += data.length;
          if (length > MAX_SOURCE_BYTES) {
            stream.pause();
            reject(new Error("工程解压后超过 512 KB。"));
            return;
          }
          output += decoder.decode(data, { stream: true });
        })
        .on("error", reject)
        .on("end", () => resolve(output + decoder.decode()))
        .resume();
    });
    return decodeMap(text);
  }
  if (file.size > MAX_SOURCE_BYTES) throw new Error("地图工程超过 512 KB。");
  return decodeMap(await file.text());
}

// Undefined is the standalone offline build. Never assign an unowned legacy web draft to a visitor.
export function draftKey(projectId?: string, owner?: number | null) {
  const scope = owner === undefined ? "" : owner === null ? "guest." : "user." + owner + ".";
  return FORMAT + ".v1." + scope + (projectId ? "editor." + projectId : "local");
}

export function readDraft(slot: string) {
  try {
    const encoded = localStorage.getItem(slot);
    return { encoded, map: encoded === null ? valley() : decodeMap(encoded), blocked: false };
  } catch {
    return { encoded: null, map: valley(), blocked: true };
  }
}

export function saveDraft(slot: string, expected: string | null, map: TerrainMap) {
  try {
    if (localStorage.getItem(slot) !== expected) return { status: "conflict" as const, encoded: expected };
    const encoded = encodeMap(map);
    if (encoded !== expected) localStorage.setItem(slot, encoded);
    return { status: "local" as const, encoded };
  } catch {
    return { status: "blocked" as const, encoded: expected };
  }
}

// In-memory only. A homepage experiment must never replace an existing draft by visiting the site.
let preview: { map: TerrainMap; owner: number | null } | undefined;
export function carryPreview(map: TerrainMap, owner: number | null) {
  preview = { map, owner };
}
export function takePreview(owner?: number | null) {
  const map = preview?.owner === owner ? preview?.map : undefined;
  preview = undefined;
  return map;
}
