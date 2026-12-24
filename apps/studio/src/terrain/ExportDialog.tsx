import { useState } from "react";
import { Button, Dialog } from "@ui";
import { Icon, type IconName } from "../ui/Icon";
import { downloadBlob, downloadFiles } from "../tools/download";
import { canvasToBlob } from "../tools/image";
import type { TerrainMap } from "./model";
import { encodeMap, PROJECT_FILE } from "./project";
import { mapFiles, playable, type Destination } from "./export";
import { renderMap, type AtlasSet } from "./render";

type Output = Destination | "project" | "png" | "web";
const choices: Array<{ id: Output; name: string; icon: IconName; hint: string; format: string }> = [
  {
    id: "tiled",
    name: "Tiled / Cocos",
    icon: "terrain",
    hint: "用 Tiled 打开 map.tmx。首次导入 Cocos Creator 3.8 时将 TMX、TSX、PNG 和配套 .meta 一起复制到新目录。更新旧地图请保留原有 .meta。",
    format: "TMX · TSX",
  },
  {
    id: "godot",
    name: "Godot 4.3+",
    icon: "cube",
    hint: "含原生 TileMapLayer 场景和独立 TileSet。解压后导入 project.godot，或把场景、图集和资源一起复制到现有工程。",
    format: "TSCN · TRES",
  },
  {
    id: "unity",
    name: "Unity 6",
    icon: "layers",
    hint: "含地图数据、图集和 C# 编辑器脚本。安装 2D Tilemap Editor 后，选中 map.unity.json，运行 Assets → AssetClean → Import Terrain 创建可编辑的 Grid。",
    format: "JSON · C#",
  },
  {
    id: "web",
    name: "试走网页",
    icon: "play",
    hint: "双击 HTML 即可在浏览器试走，含角色、水波、草丛和雪地脚印。仅供预览，不带碰撞或寻路。",
    format: "HTML",
  },
  {
    id: "png",
    name: "地图图片",
    icon: "image",
    hint: "按原始像素合成一张静态图片，不含网格、角色和笔刷。适合直接用作场景背景。",
    format: "PNG",
  },
  {
    id: "project",
    name: "可编辑工程",
    icon: "folder",
    hint: "保存地形、景物、自定义纹理和双地形图集。在工坊中点「打开工程」即可继续编辑。",
    format: "JSON",
  },
];

export default function ExportDialog({
  map,
  atlases,
  onBackup,
  onClose,
}: {
  map: TerrainMap;
  atlases: AtlasSet;
  onBackup: () => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(choices[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const zipped = ["tiled", "godot", "unity"].includes(selected.id);
  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const kind = selected.id;
      if (kind === "project") downloadBlob(new Blob([encodeMap(map)], { type: "application/json" }), PROJECT_FILE);
      else if (kind === "png") downloadBlob(await canvasToBlob(renderMap(map, atlases)), "terrain.png");
      else if (kind === "web") downloadBlob(await playable(map, atlases), "terrain-walk.html");
      else await downloadFiles(await mapFiles(map, atlases, kind), "terrain-" + kind + ".zip");
      if (zipped || kind === "project") onBackup();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "导出失败。请减小地图尺寸后再试。");
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      title="导出地图"
      icon="download"
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Button disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button loading={saving} variant="primary" onClick={() => void save()}>
            <Icon name="download" size={16} />
            {zipped ? "下载 ZIP" : "下载 " + selected.format}
          </Button>
        </>
      }
    >
      <div className="tr-dialog">
        <p>
          {map.width} × {map.height} 格 · {map.width * map.size} × {map.height * map.size} px ·{" "}
          {map.rounded ? "双网格" : "普通方格"} · {map.decorations.length ? map.decorations.length + " 件景物" : map.scenery ? "含纹理细节" : "仅地表"}
        </p>
        <div className="tr-formats" role="group" aria-label="导出格式">
          {choices.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={selected === item}
              disabled={saving}
              onClick={() => {
                setSelected(item);
                setError("");
              }}
            >
              <Icon name={item.icon} size={20} />
              <span>
                {item.name}
                <small>{item.format}</small>
              </span>
            </button>
          ))}
        </div>
        <p role="status">{selected.hint}</p>
        {zipped && <p>ZIP 另含静态预览和可回改的 terrain.json。角色与脚步反馈仅随试走网页导出。</p>}
        {error && (
          <p role="alert" className="tr-error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
