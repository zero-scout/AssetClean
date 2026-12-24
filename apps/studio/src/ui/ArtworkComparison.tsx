import { useState, type CSSProperties } from "react";
import { Icon } from "./Icon";
import "./artwork-comparison.css";

export function ArtworkComparison({ skin }: { skin: boolean }) {
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState(false);
  const before = skin ? "/starport/voyage/lobby-sunny.webp" : "/showcase/matting-chest-bg.webp";
  const after = skin ? "/starport/voyage/lobby-glacier.webp" : "/showcase/matting-chest-cutout.webp";
  const label = skin ? "拖动对比换皮前后" : "拖动对比抠图前后";
  return (
    <div className="artwork-comparison">
      <div className={skin ? "split" : zoom ? "split cutout zoom" : "split cutout"} style={{ "--pos": split + "%" } as CSSProperties}>
        <img src={after} alt={skin ? "冰川星港大厅" : "透明背景宝箱"} />
        <img className="first" src={before} alt={skin ? "晨曦星港大厅" : "宝箱原图"} />
        <div className="divide"><span className="center"><Icon name="swap" size={19} /></span></div>
        <input type="range" min="0" max="100" value={split} onChange={e => setSplit(e.target.valueAsNumber)} aria-label={label} />
      </div>
      <div className="legend between"><b>{skin ? "晨曦星港" : "原图"}</b>{skin ? <span className="inline"><Icon name="swap" />拖动查看对比</span> :
        <button type="button" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{zoom ? "还原全图" : "放大边缘 2×"}</button>}<b>{skin ? "冰川星港" : "透明 PNG"}</b></div>
    </div>
  );
}
