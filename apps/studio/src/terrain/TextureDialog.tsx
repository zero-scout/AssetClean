import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Button, Dialog } from "@ui";
import { Icon } from "../ui/Icon";
import { downloadBlob, downloadFiles } from "../tools/download";
import { toCanvas, toPngBlob, type Pixels } from "../tools/image";
import { materials, type TileSize } from "./model";
import { dot } from "./art";
import { pen, texture } from "./render";
import { crossRepair, edgeDifference, quilt, readTexture, sampleSquare } from "./texture";

export type TextureGenerator = ComponentType<{
  material: number;
  onImage: (file: Blob, count: number) => Promise<void>;
  busy: boolean;
}>;
type Mode = "raw" | "quilt" | "cross";
type Props = {
  material: number;
  size: TileSize;
  initial: Pixels | null;
  file?: File;
  generator?: TextureGenerator;
  startAi: boolean;
  onApply: (texture: Pixels | null) => void;
  onClose: () => void;
};

function Pattern({ image, seams, count = 3 }: { image: Pixels; seams?: Uint8Array; count?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current!;
    const tile = toCanvas(image);
    if (seams) {
      const p = pen(tile);
      seams.forEach((mark, i) => {
        if (mark) dot(p, i % image.width, Math.floor(i / image.width), "#ffdc38");
      });
    }
    c.width = image.width * count;
    c.height = image.height * count;
    const p = pen(c);
    for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) p.drawImage(tile, image.width * x, image.height * y);
  }, [image, seams, count]);
  return <canvas ref={ref} aria-hidden="true" />;
}

export default function TextureDialog({
  material,
  size,
  initial,
  file,
  generator: AiTexture,
  startAi,
  onApply,
  onClose,
}: Props) {
  const [ai, setAi] = useState(startAi && !!AiTexture);
  const [sources, setSources] = useState<Pixels[]>(() => [initial ?? pen(texture(material)).getImageData(0, 0, 16, 16)]);
  const [index, setIndex] = useState(0);
  const [mode, setMode] = useState<Mode>("raw");
  const [resolution, setResolution] = useState<number>(size);
  const [overlap, setOverlap] = useState(20);
  const [band, setBand] = useState(10);
  const [mark, setMark] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [label, setLabel] = useState(initial ? "当前纹理" : "内置纹理");
  const selection = useRef<HTMLInputElement>(null);
  const task = useRef(0);
  const info = materials[material];
  const current = sources[index];
  const raw = useMemo(() => sampleSquare(current, resolution), [current, resolution]);
  const output = useMemo(
    () => (mode === "quilt" ? quilt(current, resolution, overlap) : undefined),
    [current, resolution, overlap, mode],
  );
  const repair = useMemo(
    () => (mode === "cross" ? crossRepair(current, resolution, band) : undefined),
    [current, resolution, mode, band],
  );
  const image = output?.image ?? raw;
  const busy = saving || processing;
  const report = (e: unknown) => setError(e instanceof Error ? e.message : "图片处理失败，请重新选择。");

  async function choose(blob: Blob, count = 1) {
    const token = ++task.current;
    setProcessing(true);
    setError("");
    try {
      const results = await readTexture(blob, count);
      if (token !== task.current) return;
      setSources(results);
      setIndex(0);
      setLabel(blob instanceof File ? blob.name : "AI 生成纹理");
      setMode(material === 3 ? "raw" : "quilt");
      setMark(false);
      setAi(false);
    } catch (e) {
      if (token === task.current) report(e);
    } finally {
      if (token === task.current) setProcessing(false);
    }
  }

  useEffect(() => {
    if (file) void choose(file);
    return () => {
      task.current++;
    };
  }, [file]);

  async function save() {
    setSaving(true);
    setError("");
    try {
      if (repair) {
        await downloadFiles(
          [
            { name: "offset.png", data: await toPngBlob(repair.offset) },
            { name: "mask.png", data: await toPngBlob(repair.mask) },
            {
              name: "说明.txt",
              data: "白色为建议修补范围。保留原色板和外框，检查交叉点及边界。修好后在地形工坊导入成品，选择原图平铺并应用。",
            },
          ],
          info.id + "-repair.zip",
        );
      } else downloadBlob(await toPngBlob(image), info.id + "-tile.png");
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      size="lg"
      icon="terrain"
      title={info.label + "纹理"}
      onClose={onClose}
      footer={
        !ai && (
          <>
            {initial && (
              <Button variant="ghost" disabled={busy} onClick={() => onApply(null)}>
                恢复内置
              </Button>
            )}
            <Button loading={saving} disabled={busy} onClick={() => void save()}>
              {repair ? "下载错位图和遮罩" : "下载纹理"}
            </Button>
            {!repair && (
              <Button variant="primary" disabled={busy} onClick={() => onApply(sampleSquare(image, size))}>
                应用到{info.label}
              </Button>
            )}
          </>
        )
      }
    >
      <div
        className="tr-dialog"
        onDragOver={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.stopPropagation();
          e.preventDefault();
          const f = e.dataTransfer.files[0];
          if (f && !busy) void choose(f);
        }}
      >
        <div className="tr-between tr-wrap">
          {AiTexture ? (
            <div className="tr-group" role="group" aria-label="纹理来源">
              <button type="button" aria-pressed={!ai} onClick={() => setAi(false)}>
                本地纹理
              </button>
              <button type="button" aria-pressed={ai} onClick={() => setAi(true)}>
                <Icon name="sparkle" size={15} />
                AI 生成
              </button>
            </div>
          ) : (
            <strong>本地纹理</strong>
          )}
          {!ai && (
            <Button onClick={() => selection.current?.click()} disabled={busy}>
              <Icon name="upload" size={16} />
              选择图片
            </Button>
          )}
          <input
            hidden
            ref={selection}
            aria-label="选择地表图片"
            type="file"
            accept="image/png,image/webp,image/jpeg"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void choose(f);
            }}
          />
        </div>
        {error && (
          <p className="tr-error" role="alert">
            {error}
          </p>
        )}
        {ai && AiTexture ? (
          <Suspense fallback={<p>正在读取生图工具…</p>}>
            <AiTexture material={material} busy={busy} onImage={choose} />
          </Suspense>
        ) : (
          <>
            <p className="tr-ellipsis" title={label}>
              {label} · 可拖入不透明 PNG、JPEG 或 WebP，按中心裁成正方形。
            </p>
            {sources.length > 1 && (
              <div className="tr-variants">
                {sources.map((src, i) => (
                  <button key={i} type="button" aria-pressed={index === i} onClick={() => setIndex(i)}>
                    <Pattern count={1} image={src} />
                    候选 {i + 1}
                  </button>
                ))}
              </div>
            )}
            <div className="tr-between tr-wrap">
              <div className="tr-group" role="group" aria-label="纹理处理">
                {(
                  [
                    ["raw", "原图平铺"],
                    ["quilt", "弯曲裁切"],
                    ["cross", "十字遮罩"],
                  ] as const
                ).map(([id, name]) => (
                  <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>
                    {name}
                  </button>
                ))}
              </div>
              <label className="tr-check">
                输出边长
                <select value={resolution} onChange={(e) => setResolution(Number(e.target.value))}>
                  {[16, 32, 64, 128, 256].map((n) => (
                    <option key={n} value={n}>
                      {n} px
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="tr-comparison">
              <div>
                <strong>{repair ? "半格错位图" : output ? "原图平铺" : "单张纹理"}</strong>
                <Pattern image={repair?.offset ?? raw} count={output ? 3 : 1} />
              </div>
              <div>
                <strong>{repair ? "白色区域待修补" : output ? "裁切后平铺" : "3 × 3 平铺"}</strong>
                <Pattern image={repair?.mask ?? image} seams={mark ? output?.seams : undefined} count={repair ? 1 : 3} />
              </div>
            </div>
            {output && (
              <>
                <div className="tr-between tr-wrap">
                  <label className="tr-check">
                    重叠 {overlap}%
                    <input
                      type="range"
                      min={10}
                      max={25}
                      value={overlap}
                      onChange={(e) => setOverlap(e.target.valueAsNumber)}
                    />
                  </label>
                  <label className="tr-check">
                    <input type="checkbox" checked={mark} onChange={(e) => setMark(e.target.checked)} />
                    显示裁切线
                  </label>
                </div>
                <p>
                  对边平均色差 {edgeDifference(raw).toFixed(1)} → {edgeDifference(image).toFixed(1)}
                  （RGB，0–255）。数值越低，对边颜色越接近。请同时检查图案有没有断开。
                </p>
              </>
            )}
            {repair ? (
              <>
                <label className="tr-check">
                  修补半宽 {band}%
                  <input type="range" min={5} max={18} value={band} onChange={(e) => setBand(e.target.valueAsNumber)} />
                </label>
                <p>适合砖墙和石板。下载后用绘图软件修补白色区域，保留外框。再选择修好的图片，用「原图平铺」检查。</p>
              </>
            ) : (
              <p>
                下载时保留 {resolution} × {resolution} 像素。应用到地图时按最近邻采样至当前格宽 {size} 像素。
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
