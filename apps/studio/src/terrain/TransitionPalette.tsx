import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@ui";
import { canvasToBlob, loadPixels } from "../tools/image";
import { downloadBlob } from "../tools/download";
import { Icon } from "../ui/Icon";
import { GRASS, SAND, SLOT, type TerrainMap, setTransitions } from "./model";
import { pen, drawTile, type AtlasSet } from "./render";

export async function readTransitions(file: File, map: TerrainMap) {
  const header = new DataView(await file.slice(0, 24).arrayBuffer());
  if (file.size > 1024 * 1024 || header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 ||
      header.getUint32(4) !== 0x0d0a1a0a || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      header.getUint32(16) !== header.getUint32(20) || ![64,128,256].includes(header.getUint32(16)))
    throw Error("请选择 64、128 或 256 像素见方的 PNG 图集，最大 1 MB。");
  return setTransitions(map, await loadPixels(file));
}

export function TransitionPalette({ map, atlases, apply, reset, children }: {
  map: TerrainMap;
  atlases: AtlasSet;
  apply: (file: File) => Promise<void>;
  reset: () => void;
  children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const showError = (e: unknown) => setError(e instanceof Error ? e.message : "操作失败，请重试。");
  useLayoutEffect(() => {
    const p = pen(canvas.current!);
    for (let i = 0; i < 16; i++) {
      const x = (i % 4) * map.size, y = (i >> 2) * map.size;
      drawTile(p, atlases[GRASS], SLOT[15], x, y, map.size);
      drawTile(p, atlases[SAND], i, x, y, map.size);
    }
  }, [map.size, atlases]);
  return <section className="tr-transition">
    <div className="tr-between">
      <h3>双地形图集</h3>
      <button type="button" className="tr-link" disabled={busy} onClick={() =>
        void canvasToBlob(canvas.current!).then(blob => downloadBlob(blob, "terrain-pair-4x4.png")).catch(showError)
      }><Icon name="download" size={14} />下载样板</button>
    </div>
    <canvas width={map.size * 4} height={map.size * 4} ref={canvas} aria-label="4 × 4 过渡图集预览" />
    <p className="tr-note">按样板的 16 种角点排列绘制，每块 16、32 或 64 像素。请用不透明 PNG，图块间不留空隙。</p>
    <p className="tr-note">{map.transitions ? map.rounded ? "图集已启用。用底层和上层笔刷绘制。" :
      "普通方格只用两种纯地表。切换双网格可恢复过渡。" : "应用后，草地和沙路分别成为底层和上层，其他笔刷不变。随时可撤销。"}</p>
    {error && <p className="tr-error" role="alert">{error}</p>}
    <input ref={input} type="file" accept=".png" hidden aria-label="选择双地形图集"
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setBusy(true);
        setError("");
        void apply(file).catch(showError).finally(() => setBusy(false));
      }} />
    <Button className="tr-wide" loading={busy} onClick={() => input.current?.click()}>
      <Icon name="upload" size={15} />导入 4 × 4 图集
    </Button>
    {children}
    {map.transitions && <Button className="tr-wide" variant="ghost" disabled={busy} onClick={reset}>恢复草地和沙路</Button>}
  </section>;
}
