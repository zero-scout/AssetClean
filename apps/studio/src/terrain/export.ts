import { canvasToBlob } from "../tools/image";
import type { OutFile } from "../tools/download";
import { buildLayers, godotProject, godotScene, godotSet, tiledMap, tiledSet, unityData } from "./formats";
import type { TerrainMap } from "./model";
import { encodeMap, PROJECT_FILE } from "./project";
import { detailLayer, renderMap, type AtlasSet } from "./render";
import { walkData } from "./walk-data";
import { cocosImageMeta } from "./cocos";

export type Destination = "tiled" | "godot" | "unity";

function instructions(kind: Destination) {
  const intro = {
    tiled:
      "解压后用 Tiled 打开 map.tmx。选择对应图层与同名图集，用地形笔刷编辑四角连接。\n首次导入 Cocos Creator 3.8 时，在文件管理器把 .tmx、.tsx、.png 和配套 .png.meta 一起复制到 assets 下的新目录。将 map.tmx 拖到 TiledMap 组件的 Tmx Asset。meta 包含最近邻采样和完整 SpriteFrame。每次导出会分配新 UUID，更新已有地图时请保留项目里原有的 .meta，避免引用丢失。",
    godot:
      "在 Godot 4.3 或更高版本中导入 project.godot，打开 terrain.tscn。已有项目只需把 .tscn、.tres 和同名 .png 一起复制到同一目录，保留相对路径。在每个 TileMapLayer 中可按图块编辑。编辑器的地形连接方式与网页双网格笔刷可能不同。",
    unity:
      "供 Unity 6 使用。需要 2D Tilemap Editor。将 Assets/AssetCleanTerrain 放进工程的 Assets 文件夹。已有同名文件时请先备份或改目录名，Editor 脚本仅保留一份。\n编译完在 Project 中选中 map.unity.json，运行 Assets > AssetClean > Import Terrain，保存场景。每次运行都会新建 Grid 和资源目录，未配置碰撞。脚本只读取同目录的 JSON 和 PNG，可先检查源码。",
  }[kind];
  return (
    intro +
    "\n\n网页回改请在像素地形工坊中打开完整 ZIP 或 terrain.json。它保存了导出时的角点、自定义纹理和每件景物的位置，不会自动同步引擎里的二次修改。\n" +
    "grass 和 sand 分别对应前两种地表（默认草地和沙路），水面、石板和雪地依次覆盖。details 是可选的景物和纹理细节层。preview.png 是静态预览。\n" +
    "此地图包不含角色、交互脚本、碰撞或导航。需要在浏览器试走时，请另外导出网页。"
  );
}

export async function mapFiles(map: TerrainMap, atlases: AtlasSet, kind: Destination): Promise<OutFile[]> {
  const layers = buildLayers(map);
  const sheets = atlases.slice();
  if (map.scenery || map.decorations.length > 0) {
    const { image, tiles } = detailLayer(map);
    layers.push({ name: "details", columns: map.width, rows: map.height, tiles, terrain: false });
    sheets.push(image);
  }
  const folder = kind === "unity" ? "Assets/AssetCleanTerrain/" : "";
  const files: OutFile[] = [
    { name: PROJECT_FILE, data: encodeMap(map) },
    { name: "使用说明.txt", data: instructions(kind) },
    { name: "preview.png", data: await canvasToBlob(renderMap(map, atlases)) },
  ];
  for (const [i, layer] of layers.entries()) {
    files.push({ name: folder + layer.name + ".png", data: await canvasToBlob(sheets[i]) });
    if (kind === "tiled")
      files.push(
        { name: layer.name + ".tsx", data: tiledSet(layer, map.size) },
        { name: layer.name + ".png.meta", data: cocosImageMeta(layer.name, sheets[i].width, sheets[i].height) },
      );
    if (kind === "godot") files.push({ name: layer.name + ".tres", data: godotSet(layer, map.size) });
  }
  if (kind === "tiled") files.push({ name: "map.tmx", data: tiledMap(map, layers) });
  if (kind === "godot")
    files.push({ name: "project.godot", data: godotProject(map) }, { name: "terrain.tscn", data: godotScene(map, layers) });
  if (kind === "unity")
    files.push(
      { name: folder + "map.unity.json", data: unityData(map, layers) },
      { name: folder + "Editor/AssetCleanTerrain.cs", data: (await import("./AssetCleanTerrain.cs?raw")).default },
    );
  return files;
}

/** Only numeric map data, the rendered PNG, and this app's own fixed player go into the HTML. */
export async function playable(map: TerrainMap, atlases: AtlasSet) {
  const player = (await import("./walk.js?raw")).default;
  const png = renderMap(map, atlases).toDataURL("image/png");
  const data = JSON.stringify(walkData(map));
  const html = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">",
    "<title>地图试走 · AssetClean AI</title>",
    "<style>body{margin:0;min-height:100dvh;display:grid;place-content:center;color:#e3eef2;background:#131f29;font:15px system-ui;text-align:center}",
    "canvas{image-rendering:pixelated;max-width:96vw;max-height:83dvh;width:min(96vw," +
      map.width * 48 +
      "px," +
      (map.width / map.height) * 83 +
      "dvh);height:auto;touch-action:none;outline-offset:4px;cursor:pointer}canvas:focus{outline:1px solid  #7fd7d6}</style></head>",
    '<body><canvas tabindex="0" aria-label="点按地图或用方向键移动" width="' +
      map.width * map.size +
      '" height="' +
      map.height * map.size +
      '"></canvas>',
    '<p>点按地图或用方向键、WASD 移动</p><script type="module">',
    player,
    'const scene = new Image(), surface = document.querySelector("canvas");',
    "scene.onload = () => { walk(surface, scene, " + data + "); surface.focus({preventScroll:true}); };",
    'scene.src="' + png + '";',
    "</script></body></html>",
  ].join("\n");
  return new Blob([html], { type: "text/html;charset=utf-8" });
}
