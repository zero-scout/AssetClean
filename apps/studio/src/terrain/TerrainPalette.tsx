import { useLayoutEffect, useRef, useState } from "react";
import { drawObject } from "./art";
import { objects, MAX_DECORATIONS, type ObjectKind, type Stamp } from "./decorations";
import type { TerrainMap } from "./model";
import { templates } from "./presets";
import { drawMap, makeAtlases, pen } from "./render";

function Thumbnail({ kind }: { kind: ObjectKind }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current!;
    const large = kind === "cabin", medium = ["oak", "pine", "fir", "fountain"].includes(kind);
    c.width = c.height = large ? 84 : medium ? 50 : 32;
    const bottom = large ? 61 : kind === "fountain" ? 30 : medium ? 40 : kind === "lantern" ? 26 : 17;
    drawObject(pen(c), kind, c.width / 2, bottom);
  }, [kind]);
  return <canvas aria-hidden="true" ref={ref} />;
}

export function DecorationPalette({ map, tool, onTool, clear }: {
  map: TerrainMap; tool: Stamp; onTool: (next: Stamp) => void; clear: () => void;
}) {
  return (
    <section className="tr-object-section">
      <div className="tr-between">
        <h3>景物摆放</h3>
        <span className="tr-count">{map.decorations.length} / {MAX_DECORATIONS}</span>
      </div>
      <div className="tr-objects" role="group" aria-label="景物种类">
        {objects.map(([kind, label]) => (
          <button type="button" key={kind} aria-pressed={tool === kind} onClick={() => onTool(kind)}>
            <Thumbnail kind={kind} />{label}
          </button>
        ))}
      </div>
      <div className="tr-group" role="group" aria-label="编辑景物">
        <button type="button" aria-pressed={tool === "move"} onClick={() => onTool("move")}>移动</button>
        <button type="button" aria-pressed={tool === "erase"} onClick={() => onTool("erase")}>擦除</button>
        <button type="button" disabled={!map.decorations.length} onClick={clear}>清空景物</button>
      </div>
      <p className="tr-note">一格可放一件，同格替换。景物随地图导出，可单独撤销。</p>
    </section>
  );
}

function TemplatePreview({ make, name, onPick }: typeof templates[number] & { onPick: (map: TerrainMap) => void }) {
  const [map] = useState(make);
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    drawMap(pen(ref.current!), map, makeAtlases(map.textures, map.size, map.rounded), map.size, true);
  }, [map]);
  return (
    <button type="button" onClick={() => onPick(map)}>
      <canvas aria-hidden="true" width={map.width * map.size} height={map.height * map.size} ref={ref} />
      <span>{name}</span>
    </button>
  );
}

export function TemplatePalette({ onPick }: { onPick: (map: TerrainMap) => void }) {
  return (
    <section className="tr-template-section">
      <h3>地图模板</h3>
      <p className="tr-note">点选即可替换当前地图和纹理。撤销可恢复原图。</p>
      <div className="tr-templates">
        {templates.map((template) => <TemplatePreview key={template.name} {...template} onPick={onPick} />)}
      </div>
    </section>
  );
}

export function objectHint(tool: Stamp, count: number) {
  if (tool === "move") return "从白点拖到空格即可移动。键盘操作可按两次空格选取和放下。";
  if (tool === "erase") return "沿着白点拖动擦除景物，地形将保留。";
  if (count >= MAX_DECORATIONS) return "景物已达上限。擦除几件后可继续摆放。";
  const label = objects.find(([kind]) => kind === tool)?.[1];
  return (["bridge", "pier", "fence"].includes(tool) ? "拖动连续铺设" : "点按放置") + label + "，右键可擦除。";
}
