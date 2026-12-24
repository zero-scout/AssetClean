import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { StudioAnimation, StudioAudio, StudioProject, UiNode } from "../model";
import { Icon, type IconName } from "../ui/Icon";
import { atlasPlist, buildBmFont, glyphChar, packAtlas, renderBmText, type Atlas, type BmFont } from "../tools/atlas";
import { downloadFiles, type OutFile } from "../tools/download";
import { baseName, blackToAlpha, canvasToBlob, compressImage, detectNineSlice, formatBytes, insetsSuffix, loadPixels, removeSolidBackground, toPngBlob, trimTransparent, type Insets, type Pixels } from "../tools/image";
import { applyNames, applyTexts, collectTexts, LANGS, previewRename, readTextTable, RENAME_RULES, textsToCsv, textsToJson } from "../tools/project-tools";
import { loadPresets, savePresets, STYLE_PRESETS_KEY, VOICE_PRESETS_KEY, type LocalPreset } from "../tools/presets";
import { copyText } from "./clipboard";

/* ==========================================================================
   工具箱各工具的面板。全部在浏览器里处理，图片不上传。
   ========================================================================== */

export type ToolContext = {
  localProjectId?: string;
  project?: StudioProject;
  selection?: string[];
  updateRoot?: (update: (root: UiNode) => UiNode) => void;
  addImages?: (files: File[]) => void;
  addAnimation?: (anim: StudioAnimation, placeOnCanvas?: boolean) => void;
  addAudio?: (file: File, meta?: { name?: string; kind?: StudioAudio["kind"]; durationSec?: number }) => void;
  initialFramesMode?: "video" | "sheet" | "ai";
  onClose?: () => void;
};

/* ---------- 通用小件 ---------- */

function FilePick({ accept, multiple = false, files, onFiles, label, hint, icon = "upload" }: {
  accept: string; multiple?: boolean; files: File[]; onFiles: (files: File[]) => void; label: string; hint: string; icon?: IconName;
}) {
  const [over, setOver] = useState(false);
  return (
    <label
      className={`fld drop-zone ${over ? "over" : ""}`}
      onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        const dropped = [...event.dataTransfer.files];
        if (dropped.length) onFiles(multiple ? dropped : dropped.slice(0, 1));
      }}
    >
      <input type="file" accept={accept} multiple={multiple} className="visually-hidden" onChange={(event) => { onFiles([...(event.target.files ?? [])]); event.target.value = ""; }} />
      <span className="drop-icon"><Icon name={icon} size={22} /></span>
      <strong>{files.length > 0 ? (files.length > 3 ? `${files.length} 个文件：${files.slice(0, 3).map((file) => file.name).join("、")}…` : files.map((file) => file.name).join("、")) : label}</strong>
      <span>{files.length > 0 ? "点一下重新选择，也可以继续拖进来" : hint}</span>
    </label>
  );
}

function Seg<T extends string | number>({ label, options, value, onChange }: { label: string; options: Array<[T, string]>; value: T; onChange: (value: T) => void }) {
  return (
    <div className="fld">
      <span className="fld-label">{label}</span>
      <div className="segmented">
        {options.map(([option, text]) => <button key={String(option)} className={value === option ? "on" : ""} onClick={() => onChange(option)}>{text}</button>)}
      </div>
    </div>
  );
}

function Slider({ label, min, max, value, unit = "", onChange }: { label: string; min: number; max: number; value: number; unit?: string; onChange: (value: number) => void }) {
  return (
    <div className="fld">
      <span className="fld-label">{label}<b>{value}{unit}</b></span>
      <input className="range" type="range" min={min} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} style={{ ["--fill" as string]: `${((value - min) / (max - min)) * 100}%` }} />
    </div>
  );
}

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="fld fld-row">
      <div><span className="fld-label">{label}</span>{hint && <small>{hint}</small>}</div>
      <button className={`switch ${value ? "on" : ""}`} role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)}><span /></button>
    </div>
  );
}

/** 给 Blob 一个临时地址；在 effect 里建、在同一个 effect 里收，严格模式下也不会提前失效。 */
function useObjectUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) {
      setUrl(undefined);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

function Thumb({ blob, name, note }: { blob: Blob; name: string; note?: ReactNode }) {
  const url = useObjectUrl(blob);
  return (
    <div className="tr-item">
      <span className="tr-thumb checker">{url && <img src={url} alt={name} />}</span>
      <div><strong>{name}</strong>{note && <span>{note}</span>}</div>
    </div>
  );
}

function RunBar({ label, busy, disabled, onRun, note }: { label: string; busy: boolean; disabled?: boolean; onRun: () => void; note?: ReactNode }) {
  return (
    <div className="tool-run">
      {note && <span className="tool-run-note">{note}</span>}
      <button className="btn btn-primary" onClick={onRun} disabled={busy || disabled}>
        {busy ? <span className="dc-spin" /> : <Icon name="zap" size={15} />}{busy ? "处理中…" : label}
      </button>
    </div>
  );
}

function Problem({ text }: { text?: string }) {
  return text ? <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{text}</div> : null;
}

const imageFile = (blob: Blob, name: string) => new File([blob], name, { type: blob.type || "image/png" });

function projectImages(project?: StudioProject): File[] {
  return (project?.assets ?? []).filter((asset) => (asset.kind ?? "image") === "image" && asset.blob).map((asset) => new File([asset.blob!], asset.fileName, { type: asset.blob!.type || "image/png" }));
}

/* ---------- 抠图（纯色背景 / 黑底光效） ---------- */

type MattingMode = "solid" | "glow" | "ai";
export async function runMatting(file: Blob, mode: Exclude<MattingMode, "ai">, tolerance: number, trim: boolean): Promise<{ blob: Blob; pixels: Pixels }> {
  const source = await loadPixels(file);
  let out = mode === "solid" ? removeSolidBackground(source, tolerance) : blackToAlpha(source);
  if (trim) out = trimTransparent(out).pixels;
  return { blob: await toPngBlob(out), pixels: out };
}

function MattingPanel({ ctx }: { ctx: ToolContext }) {
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<MattingMode>("solid");
  const [tolerance, setTolerance] = useState(32);
  const [trim, setTrim] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [results, setResults] = useState<Array<{ name: string; blob: Blob; size: string }>>([]);
  const run = async () => {
    if (mode === "ai") return;
    setBusy(true);
    setError(undefined);
    try {
      const out = [];
      for (const file of files) {
        const result = await runMatting(file, mode, tolerance, trim);
        out.push({ name: `${baseName(file.name)}.png`, blob: result.blob, size: `${result.pixels.width}×${result.pixels.height}` });
      }
      setResults(out);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <FilePick accept="image/png,image/jpeg,image/webp" multiple files={files} onFiles={(picked) => { setFiles(picked); setResults([]); }} label="选择图片，或拖到这里" hint="PNG、JPG、WebP，可以一次选多张" />
      <Seg label="抠图方式" value={mode} onChange={setMode} options={[["solid", "纯色背景"], ["glow", "黑底光效"], ["ai", "AI 精细抠图"]]} />
      {mode === "solid" && <Slider label="颜色容差" min={4} max={96} value={tolerance} onChange={setTolerance} />}
      <Toggle label="裁掉四周透明边" value={trim} onChange={setTrim} />
      <p className="tool-tip">{mode === "solid" ? "从四条边往里找和背景颜色接近的像素去掉，适合纯色或近似纯色背景的图标、道具。" : mode === "glow" ? "黑底的发光、粒子特效：亮度变成透明度，叠在任何背景上都不发黑。" : "复杂背景请在画布底部打开「AIGC › 抠图」。需要上传所选图片，提交前请核对处理方式与点数。"}</p>
      <RunBar label="开始抠图" busy={busy} disabled={files.length === 0 || mode === "ai"} onRun={() => void run()} />
      <Problem text={error} />
      {results.length > 0 && (
        <div className="tool-result">
          <div className="tr-list">{results.map((result) => <Thumb key={result.name} blob={result.blob} name={result.name} note={result.size} />)}</div>
          <div className="tr-actions">
            {ctx.addImages && <button className="btn btn-ghost btn-sm" onClick={() => ctx.addImages!(results.map((result) => imageFile(result.blob, result.name)))}><Icon name="plus" size={13} />放进项目资源</button>}
            <button className="btn btn-primary btn-sm" onClick={() => void downloadFiles(results.map((result) => ({ name: result.name, data: result.blob })), "抠图结果.zip")}><Icon name="download" size={13} />下载{results.length > 1 ? "（zip）" : ""}</button>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- 位图字体 ---------- */

function BmfontPanel() {
  const [face, setFace] = useState("gold");
  const [files, setFiles] = useState<File[]>([]);
  const [spacing, setSpacing] = useState(0);
  const [maxSize, setMaxSize] = useState(1024);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [font, setFont] = useState<{ font: BmFont; skipped: string[] }>();
  const [sample, setSample] = useState("");
  const preview = useRef<HTMLDivElement>(null);
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const glyphs: Array<{ char: string; pixels: Pixels }> = [];
      const skipped: string[] = [];
      for (const file of files) {
        const char = glyphChar(file.name);
        if (!char) { skipped.push(file.name); continue; }
        glyphs.push({ char, pixels: await loadPixels(file) });
      }
      if (glyphs.length === 0) throw new Error("没有认出字符：文件名要是单个字符（0.png），或 space、dot、comma、colon、slash、percent、plus、minus");
      const built = buildBmFont(face.trim() || "font", glyphs, spacing, maxSize);
      setFont({ font: built, skipped });
      setSample(glyphs.map((glyph) => glyph.char).join(""));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!font || !preview.current) return;
    preview.current.replaceChildren(renderBmText(font.font, sample || " "));
  }, [font, sample]);
  const name = face.trim() || "font";
  return (
    <>
      <label className="fld"><span className="fld-label">字体名</span><input className="fld-input mono" value={face} onChange={(event) => setFace(event.target.value)} placeholder="gold" /></label>
      <FilePick accept="image/png" multiple files={files} onFiles={(picked) => { setFiles(picked); setFont(undefined); }} label="每个字符一张图" hint="文件名就是字符：0.png、x.png；符号用 plus、minus、dot、comma、colon、slash、percent、space" icon="font" />
      <Slider label="字间距" min={-10} max={20} value={spacing} unit=" px" onChange={setSpacing} />
      <Seg label="图集最大尺寸" value={maxSize} onChange={setMaxSize} options={[[256, "256"], [512, "512"], [1024, "1024"], [2048, "2048"]]} />
      <RunBar label="生成字体" busy={busy} disabled={files.length === 0} onRun={() => void run()} />
      <Problem text={error} />
      {font && (
        <div className="tool-result">
          <label className="fld"><span className="fld-label">试打一行</span><input className="fld-input mono" value={sample} onChange={(event) => setSample(event.target.value)} /></label>
          <div className="tr-bmfont checker" ref={preview} />
          <p className="tr-note">{font.font.atlas.frames.length} 个字 · 行高 {font.font.lineHeight}px · 图集 {font.font.atlas.width}×{font.font.atlas.height}{font.skipped.length > 0 && ` · 没认出：${font.skipped.join("、")}`}</p>
          <div className="tr-actions">
            <button className="btn btn-primary btn-sm" onClick={() => void (async () => downloadFiles([{ name: `${name}.fnt`, data: font.font.fnt }, { name: `${name}.png`, data: await canvasToBlob(font.font.atlas.canvas) }], `${name}_bmfont.zip`))()}><Icon name="download" size={13} />下载 .fnt + .png</button>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- 图集打包 ---------- */

function AtlasPreview({ atlas }: { atlas: Atlas }) {
  const url = useMemo(() => atlas.canvas.toDataURL("image/png"), [atlas]);
  return (
    <div className="tr-atlas checker">
      <div className="tr-atlas-box" style={{ aspectRatio: `${atlas.width} / ${atlas.height}` }}>
        <img src={url} alt="图集" />
        {atlas.frames.map((frame) => (
          <span key={frame.name} title={frame.name} style={{ left: `${(frame.x / atlas.width) * 100}%`, top: `${(frame.y / atlas.height) * 100}%`, width: `${(frame.w / atlas.width) * 100}%`, height: `${(frame.h / atlas.height) * 100}%` }} />
        ))}
      </div>
    </div>
  );
}

function AtlasPanel({ ctx }: { ctx: ToolContext }) {
  const [files, setFiles] = useState<File[]>([]);
  const [name, setName] = useState("atlas");
  const [maxSize, setMaxSize] = useState(2048);
  const [padding, setPadding] = useState(2);
  const [trim, setTrim] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [atlas, setAtlas] = useState<Atlas>();
  const fromProject = projectImages(ctx.project);
  const run = async () => {
    setBusy(true);
    setError(undefined);
    setAtlas(undefined);
    try {
      const inputs = await Promise.all(files.map(async (file) => ({ name: baseName(file.name), pixels: await loadPixels(file), trim })));
      setAtlas(packAtlas(inputs, maxSize, padding));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  const stem = name.trim() || "atlas";
  return (
    <>
      <FilePick accept="image/png" multiple files={files} onFiles={(picked) => { setFiles(picked); setAtlas(undefined); }} label="选择要打包的图片" hint="PNG，可以一次选多张" />
      {fromProject.length > 0 && <button className="btn btn-ghost btn-sm tool-from-project" onClick={() => { setFiles(fromProject); setAtlas(undefined); }}><Icon name="assets" size={13} />用项目里的 {fromProject.length} 张图片</button>}
      <label className="fld"><span className="fld-label">图集名</span><input className="fld-input mono" value={name} onChange={(event) => setName(event.target.value)} /></label>
      <Seg label="最大尺寸" value={maxSize} onChange={setMaxSize} options={[[1024, "1024"], [2048, "2048"], [4096, "4096"]]} />
      <Slider label="间距" min={0} max={8} value={padding} unit=" px" onChange={setPadding} />
      <Toggle label="裁掉透明边" hint="plist 里记下原尺寸和偏移，Cocos 里位置不变" value={trim} onChange={setTrim} />
      <RunBar label="开始打包" busy={busy} disabled={files.length === 0} onRun={() => void run()} />
      <Problem text={error} />
      {atlas && (
        <div className="tool-result">
          <AtlasPreview atlas={atlas} />
          <p className="tr-note">{atlas.frames.length} 张小图 · 图集 {atlas.width}×{atlas.height} · 利用率 {Math.round(atlas.usage * 100)}%</p>
          <div className="tr-actions">
            <button className="btn btn-primary btn-sm" onClick={() => void (async () => downloadFiles([{ name: `${stem}.png`, data: await canvasToBlob(atlas.canvas) }, { name: `${stem}.plist`, data: atlasPlist(atlas, `${stem}.png`) }], `${stem}.zip`))()}><Icon name="download" size={13} />下载 .png + .plist</button>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- 九宫格识别 ---------- */

function NineSlicePanel() {
  const [files, setFiles] = useState<File[]>([]);
  const [tolerance, setTolerance] = useState(4);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ insets: Insets | null; width: number; height: number; url: string }>();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);
  const run = async () => {
    const file = files[0];
    if (!file) return;
    setBusy(true);
    try {
      const pixels = await loadPixels(file);
      setResult({ insets: detectNineSlice(pixels, tolerance), width: pixels.width, height: pixels.height, url: URL.createObjectURL(file) });
      setCopied(false);
      setCopyError(false);
    } finally {
      setBusy(false);
    }
  };
  const suffix = result?.insets ? insetsSuffix(result.insets) : "";
  return (
    <>
      <FilePick accept="image/png" files={files} onFiles={(picked) => { setFiles(picked); setResult(undefined); }} label="选择一张面板或按钮图" hint="边框越规整，识别越准" icon="slice" />
      <Slider label="颜色容差" min={0} max={32} value={tolerance} onChange={setTolerance} />
      <RunBar label="识别边距" busy={busy} disabled={files.length === 0} onRun={() => void run()} />
      {result && (
        <div className="tool-result">
          <div className="tr-nine checker">
            <div className="tr-nine-box" style={{ aspectRatio: `${result.width} / ${result.height}` }}>
              <img src={result.url} alt="原图" />
              {result.insets && (
                <>
                  <i className="v" style={{ left: `${(result.insets.left / result.width) * 100}%` }} />
                  <i className="v" style={{ right: `${(result.insets.right / result.width) * 100}%` }} />
                  <i className="h" style={{ top: `${(result.insets.top / result.height) * 100}%` }} />
                  <i className="h" style={{ bottom: `${(result.insets.bottom / result.height) * 100}%` }} />
                </>
              )}
            </div>
          </div>
          {result.insets ? (
            <>
              <p className="tr-note">上 {result.insets.top} · 右 {result.insets.right} · 下 {result.insets.bottom} · 左 {result.insets.left}（图 {result.width}×{result.height}）</p>
              <div className="tr-actions">
                <code className="tr-code">sp_面板 {suffix}</code>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    void copyText(suffix).then((ok) => {
                      setCopied(ok);
                      setCopyError(!ok);
                    });
                  }}
                >
                  <Icon name="copy" size={13} />{copied ? "已复制" : `复制 ${suffix}`}
                </button>
              </div>
              {copyError && <p className="tr-note" role="alert">复制失败，请手动选中上方后缀复制。</p>}
            </>
          ) : (
            <p className="tr-note">没找到能拉伸的部分：中间没有一段完全一样的行或列。把颜色容差调大一点再试。</p>
          )}
        </div>
      )}
    </>
  );
}

/* ---------- 图片压缩 ---------- */

function CompressPanel({ ctx }: { ctx: ToolContext }) {
  const [files, setFiles] = useState<File[]>([]);
  const [format, setFormat] = useState<"webp" | "jpeg" | "png">("webp");
  const [quality, setQuality] = useState(80);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Array<{ name: string; blob: Blob; before: number; after: number; kept: boolean }>>([]);
  const fromProject = projectImages(ctx.project);
  const run = async () => {
    setBusy(true);
    try {
      const out = [];
      for (const file of files) {
        const result = await compressImage(file, format, quality);
        const ext = result.kept ? (file.name.match(/\.[^.]+$/)?.[0] ?? "") : `.${format === "jpeg" ? "jpg" : format}`;
        out.push({ name: `${baseName(file.name)}${ext}`, ...result });
      }
      setResults(out);
    } finally {
      setBusy(false);
    }
  };
  const before = results.reduce((sum, item) => sum + item.before, 0);
  const after = results.reduce((sum, item) => sum + item.after, 0);
  return (
    <>
      <FilePick accept="image/png,image/jpeg,image/webp" multiple files={files} onFiles={(picked) => { setFiles(picked); setResults([]); }} label="选择图片" hint="PNG、JPG、WebP，可以一次选多张" icon="download" />
      {fromProject.length > 0 && <button className="btn btn-ghost btn-sm tool-from-project" onClick={() => { setFiles(fromProject); setResults([]); }}><Icon name="assets" size={13} />用项目里的 {fromProject.length} 张图片</button>}
      <Seg label="输出格式" value={format} onChange={setFormat} options={[["webp", "WebP"], ["jpeg", "JPEG（不透明）"], ["png", "PNG（无损）"]]} />
      {format !== "png" && <Slider label="画质" min={40} max={100} value={quality} onChange={setQuality} />}
      <p className="tool-tip">WebP 保留透明，体积最小；JPEG 没有透明通道，会铺白底；PNG 只做无损重编码。压完反而变大的图保留原图。</p>
      <RunBar label="开始压缩" busy={busy} disabled={files.length === 0} onRun={() => void run()} />
      {results.length > 0 && (
        <div className="tool-result">
          <div className="tr-table">
            {results.map((item) => (
              <div key={item.name}><span>{item.name}</span><span>{formatBytes(item.before)}</span><b className={item.kept ? "" : "ok"}>{item.kept ? "保留原图" : `${formatBytes(item.after)} · -${Math.round((1 - item.after / item.before) * 100)}%`}</b></div>
            ))}
          </div>
          <p className="tr-note">一共 {formatBytes(before)} → {formatBytes(after)}，省了 {before > 0 ? Math.round((1 - after / before) * 100) : 0}%</p>
          <div className="tr-actions">
            <button className="btn btn-primary btn-sm" onClick={() => void downloadFiles(results.map((item) => ({ name: item.name, data: item.blob })), "压缩结果.zip")}><Icon name="download" size={13} />下载{results.length > 1 ? "（zip）" : ""}</button>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- 批量改图层名 ---------- */

function RenamePanel({ ctx }: { ctx: ToolContext }) {
  const [rules, setRules] = useState<string[]>(["semantic", "button", "panel"]);
  const [scope, setScope] = useState<"all" | "selection">("all");
  const [done, setDone] = useState<number>();
  const selection = ctx.selection ?? [];
  const changes = useMemo(() => (ctx.project ? previewRename(ctx.project.root, rules, scope === "selection" ? new Set(selection) : undefined) : []), [ctx.project, rules, scope, selection]);
  if (!ctx.project || !ctx.updateRoot) return <p className="tool-tip">打开一个项目后可以用。</p>;
  return (
    <>
      <div className="fld">
        <span className="fld-label">要补的规则</span>
        <div className="chip-pick">
          {RENAME_RULES.map((rule) => {
            const on = rules.includes(rule.id);
            return <button key={rule.id} className={on ? "on" : ""} onClick={() => setRules((value) => (on ? value.filter((item) => item !== rule.id) : [...value, rule.id]))}>{on && <Icon name="check" size={12} />}{rule.label}</button>;
          })}
        </div>
      </div>
      <Seg label="范围" value={scope} onChange={setScope} options={[["all", "整个项目"], ["selection", `选中的图层（${selection.length}）`]]} />
      <div className="tool-result">
        {changes.length === 0 ? <p className="tr-note">按这些规则，没有需要改名的图层。</p> : (
          <div className="tr-table rename">
            {changes.map((change) => <div key={change.id}><span>{change.from}</span><Icon name="arrowRight" size={12} /><b>{change.to}</b></div>)}
          </div>
        )}
        {done !== undefined && <p className="tr-note ok"><Icon name="check" size={13} />已改 {done} 个图层名，可以 Ctrl+Z 撤销。</p>}
      </div>
      <RunBar label={`应用 ${changes.length} 处改名`} busy={false} disabled={changes.length === 0} onRun={() => { ctx.updateRoot!((root) => applyNames(root, new Map(changes.map((change) => [change.id, change.to])))); setDone(changes.length); }} />
    </>
  );
}

/* ---------- 多语言文本表 ---------- */

function I18nPanel({ ctx }: { ctx: ToolContext }) {
  const [tab, setTab] = useState<"export" | "import">("export");
  const [langs, setLangs] = useState<string[]>(["简体中文", "English"]);
  const [format, setFormat] = useState<"excel" | "csv" | "json">("excel");
  const [files, setFiles] = useState<File[]>([]);
  const [table, setTable] = useState<Map<string, Map<string, string>>>();
  const [lang, setLang] = useState("");
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<number>();
  const rows = useMemo(() => (ctx.project ? collectTexts(ctx.project.root) : []), [ctx.project]);
  if (!ctx.project || !ctx.updateRoot) return <p className="tool-tip">打开一个项目后可以用。</p>;
  const project = ctx.project;
  const exportTable = () => {
    const ordered = LANGS.map(([label]) => label).filter((label) => langs.includes(label));
    if (format === "json") void downloadFiles([{ name: `${project.name}-texts.json`, data: textsToJson(rows, ordered, project.i18n?.langs) }], "");
    else void downloadFiles([{ name: `${project.name}-texts.csv`, data: textsToCsv(rows, ordered, format === "excel", project.i18n?.langs) }], "");
  };
  const read = async (picked: File[]) => {
    setFiles(picked);
    setTable(undefined);
    setDone(undefined);
    setError(undefined);
    const file = picked[0];
    if (!file) return;
    try {
      const parsed = readTextTable(file.name, await file.text(), rows);
      setTable(parsed);
      setLang([...parsed.keys()].find((key) => key !== "简体中文" && key !== "zh-CN") ?? [...parsed.keys()][0] ?? "");
    } catch (problem) {
      setError(problem instanceof Error ? `读不了这个文件：${problem.message}` : "读不了这个文件");
    }
  };
  const chosen = table?.get(lang);
  return (
    <>
      <div className="segmented tool-tabs">
        <button className={tab === "export" ? "on" : ""} onClick={() => setTab("export")}>导出文本表</button>
        <button className={tab === "import" ? "on" : ""} onClick={() => setTab("import")}>导回译文</button>
      </div>
      {tab === "export" ? (
        <>
          <div className="fld">
            <span className="fld-label">语言（第一种放现在的文字）</span>
            <div className="chip-pick">
              {LANGS.map(([label]) => {
                const on = langs.includes(label);
                return <button key={label} className={on ? "on" : ""} onClick={() => setLangs((value) => (on ? value.filter((item) => item !== label) : [...value, label]))}>{on && <Icon name="check" size={12} />}{label}</button>;
              })}
            </div>
          </div>
          <Seg label="格式" value={format} onChange={setFormat} options={[["excel", "Excel（CSV）"], ["csv", "CSV"], ["json", "JSON"]]} />
          <div className="tool-result">
            <p className="tr-note">项目里有 {rows.length} 段文字{rows.length > 0 && `：${rows.slice(0, 4).map((row) => row.text).join("、")}${rows.length > 4 ? "…" : ""}`}</p>
          </div>
          <RunBar label="导出文本表" busy={false} disabled={rows.length === 0 || langs.length === 0} onRun={exportTable} />
        </>
      ) : (
        <>
          <FilePick accept=".csv,.json,text/csv,application/json" files={files} onFiles={(picked) => void read(picked)} label="选择翻好的文本表" hint="用这里导出的 CSV 或 JSON，按节点 id 对回去" icon="globe" />
          <Problem text={error} />
          {table && (
            <>
              <label className="fld"><span className="fld-label">用哪一列</span>
                <select className="select" value={lang} onChange={(event) => setLang(event.target.value)}>{[...table.keys()].map((key) => <option key={key} value={key}>{key}（{table.get(key)!.size} 段）</option>)}</select>
              </label>
              <div className="tool-result">
                <p className="tr-note">会替换 {chosen?.size ?? 0} 段文字</p>
                {done !== undefined && <p className="tr-note ok"><Icon name="check" size={13} />已替换 {done} 段，可以 Ctrl+Z 撤销。</p>}
              </div>
              <RunBar label="替换成这一列" busy={false} disabled={!chosen || chosen.size === 0} onRun={() => { ctx.updateRoot!((root) => applyTexts(root, chosen!)); setDone(chosen!.size); }} />
            </>
          )}
        </>
      )}
    </>
  );
}

/* ---------- 风格 / 音色预设（存在这台电脑上，可在 AI 面板直接套用） ---------- */

function PresetPanel({ storageKey, tags, tagLabel, descLabel, placeholder }: { storageKey: string; tags: string[]; tagLabel: string; descLabel: string; placeholder: string }) {
  const [list, setList] = useState<LocalPreset[]>(() => loadPresets(storageKey));
  const [name, setName] = useState("");
  const [tag, setTag] = useState(tags[0]!);
  const [desc, setDesc] = useState("");
  const save = (next: LocalPreset[]) => {
    setList(next);
    savePresets(storageKey, next);
  };
  return (
    <>
      <label className="fld"><span className="fld-label">预设名</span><input className="fld-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="比如：新春活动" /></label>
      <div className="fld">
        <span className="fld-label">{tagLabel}</span>
        <div className="chip-pick">{tags.map((item) => <button key={item} className={item === tag ? "on" : ""} onClick={() => setTag(item)}>{item}</button>)}</div>
      </div>
      <label className="fld"><span className="fld-label">{descLabel}</span><textarea className="text-input" rows={2} value={desc} onChange={(event) => setDesc(event.target.value)} placeholder={placeholder} /></label>
      <RunBar label="保存预设" busy={false} disabled={!name.trim()} onRun={() => { save([{ name: name.trim(), tag, desc: desc.trim() }, ...list.filter((item) => item.name !== name.trim())]); setName(""); setDesc(""); }} note="存在这台电脑上，可在 AI 生图、AI 换皮和 AI 声音面板直接一键套用" />
      {list.length > 0 && (
        <div className="tool-result">
          <div className="tr-presets">
            {list.map((item) => (
              <div key={item.name}>
                <strong>{item.name}</strong><em>{item.tag}</em><span>{item.desc}</span>
                <button className="icon-btn tiny" aria-label={`删除 ${item.name}`} onClick={() => save(list.filter((other) => other.name !== item.name))}><Icon name="trash" size={12} /></button>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- 入口 ---------- */

export function ToolPanel({ id, ctx }: { id: string; ctx: ToolContext }) {
  switch (id) {
    case "tool.matting": return <MattingPanel ctx={ctx} />;
    case "tool.bmfont": return <BmfontPanel />;
    case "tool.atlas": return <AtlasPanel ctx={ctx} />;
    case "tool.nineSlice": return <NineSlicePanel />;
    case "tool.compress": return <CompressPanel ctx={ctx} />;
    case "tool.rename": return <RenamePanel ctx={ctx} />;
    case "tool.i18n": return <I18nPanel ctx={ctx} />;
    case "tool.stylePresets": return <PresetPanel storageKey={STYLE_PRESETS_KEY} tags={["Q 版卡通", "国风", "赛博朋克", "像素", "暗黑写实", "清新休闲"]} tagLabel="基础风格" descLabel="风格描述" placeholder="比如：暖金色描边，深紫底，圆角，按钮有高光" />;
    case "tool.voicePresets": return <PresetPanel storageKey={VOICE_PRESETS_KEY} tags={["少年", "少女", "大叔", "旁白", "机器人"]} tagLabel="音色" descLabel="说明" placeholder="比如：语速稍快，语气活泼，用在按钮提示音" />;
    default: return null;
  }
}
