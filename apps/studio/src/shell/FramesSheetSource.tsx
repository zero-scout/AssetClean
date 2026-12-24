import { takeMedia } from "../media/transfer";
import { useAccount } from "../account/api";
import { useAiQuota } from "../account/ai";
import { lazy, Suspense, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { problemText } from "../editor/ai/common";
import { createDemoSpriteSample, FRAMES_DEMO_SPEC } from "../tools/frames-demo";
import { baseName, crop, loadPixels, toPngBlob, suppressGreenSpill, type Pixels } from "../tools/image";
import { alignFrames, naturalSortFiles, sliceSpriteSheet, type FrameAlignAnchor, type SpriteSheetCleanup } from "../tools/spritesheet";
import { Icon } from "../ui/Icon";
import { ALIGN_LABEL, buildEntriesAsync, FRAMES_MODE_LABEL, gridInput, revokeFrameEntries, type FrameSourceJob } from "./frames-source";

const actions = ["待机", "跑动", "跳跃", "攻击"];

async function captainSample(row: number, signal: AbortSignal) {
  const response = await fetch("/starport/voyage/captain-actions.png", { signal });
  if (!response.ok) throw new Error("猫船长图集加载失败");
  const atlas = await loadPixels(await response.blob());
  const sheetPixels = crop(atlas, 0, row * 40, 320, 40);
  const frames = sliceSpriteSheet(sheetPixels, { cols: 8, rows: 1, skipEmpty: false });
  const sheetBlob = await toPngBlob(sheetPixels);
  const stem = "captain_" + ["idle", "run", "jump", "attack"][row];
  const sheetFile = new File([sheetBlob], stem + ".png", { type: "image/png" });
  const spec = { stem, cols: 8, rows: 1, frameWidth: 40, frameHeight: 40, fps: 12, label: "猫船长 · " + actions[row] };
  return { sheetPixels, frames, sheetBlob, sheetFile, spec };
}

type SheetSourceKind = "sheet" | "sequence";

const MAX_GRID_SIDE = 32;
const MAX_GRID_PADDING = 200;

export interface FramesSheetHandle {
  loadDemoSample: (options?: { advanceToStep?: number }) => Promise<void>;
}

const FrameMediaDialog = lazy(() => import("../media/FrameMediaDialog"));
export function FramesSheetSource({ active, job, name, onDemoReady, onLayoutChange, onMediaTransfer, ref }: {
  active: boolean;
  job: FrameSourceJob;
  name: string;
  onDemoReady: (fps: number, advanceToStep?: number) => void;
  onLayoutChange: () => void;
  onMediaTransfer: () => void;
  ref: Ref<FramesSheetHandle>;
}) {
  // 模式 2：PNG 序列 / 雪碧图切分（低频参数默认折叠到「高级微调」）
  const { user } = useAccount();
  const quota = useAiQuota();
  const [media, setMedia] = useState<{ id?: string; incoming?: number }>();
  const animationAvailable = quota?.mediaModels?.some(m => m.kind === "sprite");
  useEffect(() => {
    if (!active || !user) return;
    const id = takeMedia(user.id, "sprite");
    if (!id) return;
    onMediaTransfer();
    setMedia({ id, incoming: sheetFiles.length || job.busyMode ? undefined : user.id });
  }, [active, user?.id, onMediaTransfer]);
  const [sheetKind, setSheetKind] = useState<SheetSourceKind>("sheet");
  const [sheetAdvancedOpen, setSheetAdvancedOpen] = useState(false);
  const [sheetGridPreviewOpen, setSheetGridPreviewOpen] = useState(false);
  const [sheetDragOver, setSheetDragOver] = useState(false);
  const [sheetFiles, setSheetFiles] = useState<File[]>([]);
  const [sheetSourceUrl, setSheetSourceUrl] = useState<string>();
  const [sheetSize, setSheetSize] = useState<{ w: number; h: number }>();
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(2);
  const [margin, setMargin] = useState(0);
  const [spacing, setSpacing] = useState(0);
  const [cleanup, setCleanup] = useState<SpriteSheetCleanup>("none");
  const [tolerance, setTolerance] = useState(28);
  const [sheetDespill, setSheetDespill] = useState(true);
  const [skipEmpty, setSkipEmpty] = useState(true);
  const [sheetAlign, setSheetAlign] = useState<FrameAlignAnchor>("bottom");

  const pickVersion = useRef(0);
  useEffect(() => () => { ++pickVersion.current; }, []);
  useLayoutEffect(() => {
    if (active) onLayoutChange();
  }, [active, sheetKind, sheetFiles.length, sheetAdvancedOpen, sheetGridPreviewOpen, onLayoutChange]);

  useEffect(() => {
    return () => {
      if (sheetSourceUrl) URL.revokeObjectURL(sheetSourceUrl);
    };
  }, [sheetSourceUrl]);

  const pickSheetFiles = async (picked: File[], mode = sheetKind) => {
    const pickedVersion = ++pickVersion.current;
    setSheetFiles(picked);
    job.select();
    setSheetSourceUrl(undefined);
    setSheetSize(undefined);
    const first = picked[0];
    if (!first) return;
    if (mode === "sheet") {
      job.setName(baseName(first.name));
      try {
        const pixels = await loadPixels(first);
        if (pickedVersion !== pickVersion.current) return;
        setSheetSize({ w: pixels.width, h: pixels.height });
        setSheetSourceUrl(URL.createObjectURL(first));
        setSheetGridPreviewOpen(true);
      } catch (problem) {
        if (pickedVersion !== pickVersion.current) return;
        job.fail(problemText(problem, "读取雪碧图失败"));
      }
    } else {
      const sorted = naturalSortFiles(picked);
      setSheetFiles(sorted);
      job.setName(baseName(sorted[0]!.name).replace(/[_-]?\d+$/, "") || "sequence_anim");
    }
  };

  const runSheetOrSequence = async () => {
    if (sheetFiles.length === 0) return;
    await job.run("切分序列帧失败", async (signal, progress) => {
      let sliced: Pixels[] = [];
      let stem = name.trim() || "sprite_anim";
      if (sheetKind === "sheet") {
        const file = sheetFiles[0]!;
        stem = name.trim() || baseName(file.name);
        const pixels = await loadPixels(file);
        sliced = sliceSpriteSheet(pixels, { cols, rows, margin, spacing, cleanup, tolerance, skipEmpty });
      } else {
        const sorted = naturalSortFiles(sheetFiles);
        for (let i = 0; i < sorted.length; i += 1) {
          if (signal.aborted) return;
          progress(`${i + 1} / ${sorted.length}`);
          const pixels = await loadPixels(sorted[i]!);
          const one = sliceSpriteSheet(pixels, { cols: 1, rows: 1, cleanup, tolerance, skipEmpty: false });
          sliced.push(...one);
        }
      }
      if (signal.aborted) return;
      if (sliced.length === 0) throw new Error("切出来的帧全都是透明空白，调小容差或检查行列数再试");
      if (cleanup === "solid" && sheetDespill) {
        sliced = sliced.map((frame) => suppressGreenSpill(frame));
      }
      const aligned = alignFrames(sliced, sheetAlign);
      const entries = await buildEntriesAsync(aligned, stem, signal);
      if (signal.aborted) {
        revokeFrameEntries(entries);
        return;
      }
      setSheetGridPreviewOpen(false);
      job.publish(entries, `已生成 ${aligned.length} 帧序列（${aligned[0]!.width}×${aligned[0]!.height}）`);
    });
  };

  const loadDemoSample = async (options?: { advanceToStep?: number; captain?: number }) => {
    await job.run("载入示例素材失败", async (signal) => {
      ++pickVersion.current;
      const sample = options?.captain == null ? await createDemoSpriteSample(FRAMES_DEMO_SPEC) : await captainSample(options.captain, signal);
      if (signal.aborted) return;
      const entries = await buildEntriesAsync(sample.frames, sample.spec.stem, signal);
      if (signal.aborted) {
        revokeFrameEntries(entries);
        return;
      }
      setSheetKind("sheet");
      setCols(sample.spec.cols);
      setRows(sample.spec.rows);
      setMargin(0);
      setSpacing(0);
      setCleanup("none");
      setSheetAlign(options?.captain == null ? "bottom" : "none");
      setSheetGridPreviewOpen(false);
      if (sample.sheetFile) setSheetFiles([sample.sheetFile]);
      setSheetSize({ w: sample.sheetPixels.width, h: sample.sheetPixels.height });
      if (sample.sheetBlob) setSheetSourceUrl(URL.createObjectURL(sample.sheetBlob));
      job.publish(entries,
        `已载入内置示例「${sample.spec.label}」（${entries.length} 帧 · ${sample.spec.frameWidth}×${sample.spec.frameHeight}）`,
        sample.spec.stem,
      );
      onDemoReady(sample.spec.fps, options?.advanceToStep);
    });
  };

  useImperativeHandle(ref, () => ({ loadDemoSample }));

  const sheetAdvSummary = [
    ALIGN_LABEL[sheetAlign],
    sheetKind === "sheet" && skipEmpty ? "跳过空白格" : null,
    sheetKind === "sheet" && (margin > 0 || spacing > 0) ? `边距 ${margin}/${spacing}px` : null,
    cleanup === "solid" ? `容差 ${tolerance}${sheetDespill ? " · 去绿边" : ""}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (!active) return null;
  return (
    <div className="fs-panel">
      {animationAvailable && <button type="button" className="btn btn-ghost" disabled={!!job.busyMode}
        onClick={() => setMedia({})}>用 AI 从首帧生成像素动作</button>}
      {media && <Suspense fallback={<span role="status">正在打开像素动作…</span>}>
        <FrameMediaDialog incoming={media.incoming} kind="sprite" initialJob={media.id} onClose={() => setMedia(undefined)}
          onUse={async file => {
            setSheetKind("sheet");
            setCols(4); setRows(2); setMargin(0); setSpacing(0);
            setCleanup("none"); setSheetAlign("none"); setSkipEmpty(false);
            await pickSheetFiles([file], "sheet");
          }} />
      </Suspense>}
      {/* 行 2：导入素材区 + 紧凑来源/网格单行 + 1 键试玩 */}
      <div className="fs-upload-zone" data-frames-tour="frames-upload">
        <div className="fs-source-bar">
          <div className="segmented fs-kind-seg">
            <button
              type="button"
              className={sheetKind === "sheet" ? "on" : ""}
              onClick={() => {
                ++pickVersion.current;
                setSheetKind("sheet");
                setSheetFiles([]);
                setSheetGridPreviewOpen(false);
              }}
            >
              雪碧图切分
            </button>
            <button
              type="button"
              className={sheetKind === "sequence" ? "on" : ""}
              onClick={() => {
                ++pickVersion.current;
                setSheetKind("sequence");
                setSheetFiles([]);
                setSheetSourceUrl(undefined);
                setSheetSize(undefined);
                setSheetGridPreviewOpen(false);
              }}
            >
              多张 PNG 序列
            </button>
          </div>

          {sheetKind === "sheet" && (
            <div className="fs-inline-grid" aria-label="雪碧图网格行列数">
              <label className="fs-mini-num">
                <span>列</span>
                <input
                  className="fld-input mono"
                  type="number"
                  min={1}
                  max={MAX_GRID_SIDE}
                  value={cols}
                  aria-label="列数 (Cols)"
                  onChange={(e) => setCols(gridInput(e.target.value, 1, MAX_GRID_SIDE))}
                />
              </label>
              <span className="fs-grid-x" aria-hidden="true">×</span>
              <label className="fs-mini-num">
                <span>行</span>
                <input
                  className="fld-input mono"
                  type="number"
                  min={1}
                  max={MAX_GRID_SIDE}
                  value={rows}
                  aria-label="行数 (Rows)"
                  onChange={(e) => setRows(gridInput(e.target.value, 1, MAX_GRID_SIDE))}
                />
              </label>
            </div>
          )}
        </div>

        {sheetFiles.length === 0 ? (
          <div
            className={`fs-drop-box${sheetDragOver ? " over" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setSheetDragOver(true);
            }}
            onDragLeave={() => setSheetDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setSheetDragOver(false);
              const dropped = [...event.dataTransfer.files];
              if (dropped.length > 0) void pickSheetFiles(sheetKind === "sequence" ? dropped : dropped.slice(0, 1));
            }}
          >
            <label className="fs-drop-trigger">
              <input
                type="file"
                accept="image/*"
                multiple={sheetKind === "sequence"}
                className="visually-hidden"
                onChange={(event) => {
                  const picked = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (picked.length > 0) void pickSheetFiles(picked);
                }}
              />
              <span className="fs-sample-poses" aria-hidden="true"><i /><i /><i /></span>
              <strong>
                {sheetKind === "sheet" ? "选择或拖入雪碧图（PNG / WebP）" : "选择多张序列帧 PNG（支持多选）"}
              </strong>
              <span>
                {sheetKind === "sheet"
                  ? `按 ${cols}×${rows} 规则网格自动切割，纯本地离线处理`
                  : "按文件名数字顺序自动排列，如 attack_1.png … attack_12.png"}
              </span>
            </label>

            <div className="fs-demo-row">
              <span className="fs-demo-sep">或手头暂无文件</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm fs-demo-btn"
                disabled={job.busyMode === "sheet"}
                onClick={() => void loadDemoSample()}
              >
                <Icon name="sparkle" size={13} />
                史莱姆弹跳
              </button>
              <select className="select" value="" aria-label="载入猫船长动作" disabled={job.busyMode === "sheet"}
                onChange={event => void loadDemoSample({ captain: Number(event.target.value) })}>
                <option value="" disabled>猫船长动作</option>
                {actions.map((label, i) => <option key={label} value={i}>{label} · 8 帧</option>)}
              </select>
            </div>
          </div>
        ) : (
          <div className="fs-loaded-bar">
            <span className="fs-loaded-ic"><Icon name="image" size={15} /></span>
            <div className="fs-loaded-copy">
              <strong>
                {sheetFiles.length > 3
                  ? `已选 ${sheetFiles.length} 张 PNG（已按自然序排列）`
                  : sheetFiles.map((f) => f.name).join("、")}
              </strong>
              <span>
                {sheetKind === "sheet" && sheetSize
                  ? `${sheetSize.w}×${sheetSize.h} · ${cols}×${rows} 网格 · 单格约 ${Math.max(1, Math.floor((sheetSize.w - margin * 2 - spacing * (cols - 1)) / cols))}×${Math.max(1, Math.floor((sheetSize.h - margin * 2 - spacing * (rows - 1)) / rows))}`
                  : `共 ${sheetFiles.length} 张待合入序列帧`}
              </span>
            </div>
            <div className="fs-loaded-actions">
              {sheetKind === "sheet" && sheetSourceUrl && sheetSize && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setSheetGridPreviewOpen((v) => !v)}
                >
                  {sheetGridPreviewOpen ? "收起网格" : "网格预览"}
                </button>
              )}
              <label className="btn btn-ghost btn-xs fs-repick-btn">
                <input
                  type="file"
                  accept="image/*"
                  multiple={sheetKind === "sequence"}
                  className="visually-hidden"
                  onChange={(event) => {
                    const picked = [...(event.target.files ?? [])];
                    event.target.value = "";
                    if (picked.length > 0) void pickSheetFiles(picked);
                  }}
                />
                更换素材
              </label>
            </div>
          </div>
        )}

        {sheetKind === "sheet" && sheetSourceUrl && sheetSize && sheetGridPreviewOpen && (
          <div className="fs-sheet-preview checker">
            <div className="fs-sheet-stage" style={{ aspectRatio: `${sheetSize.w} / ${sheetSize.h}` }}>
              <img src={sheetSourceUrl} alt="雪碧图网格预览" />
              <div
                className="fs-grid-overlay"
                style={{
                  gridTemplateColumns: `repeat(${cols}, 1fr)`,
                  gridTemplateRows: `repeat(${rows}, 1fr)`,
                  inset: `${(margin / sheetSize.h) * 100}% ${(margin / sheetSize.w) * 100}%`,
                  gap: `${(spacing / sheetSize.h) * 100}% ${(spacing / sheetSize.w) * 100}%`,
                }}
              >
                {Array.from({ length: cols * rows }, (_, idx) => (
                  <span key={idx} className="fs-grid-cell"><i>{idx + 1}</i></span>
                ))}
              </div>
            </div>
            <div className="fs-sheet-meta">
              源图 {sheetSize.w}×{sheetSize.h} · 单格约 {Math.max(1, Math.floor((sheetSize.w - margin * 2 - spacing * (cols - 1)) / cols))}×{Math.max(1, Math.floor((sheetSize.h - margin * 2 - spacing * (rows - 1)) / rows))}
            </div>
          </div>
        )}
      </div>

      {/* 行 3：核心去背方式 + 默认折叠「高级微调」 */}
      <div className="fs-bg-block" data-frames-tour="frames-bg">
        <div className="fld">
          <span className="fld-label">背景处理</span>
          <div className="segmented">
            {([
              ["none", "不处理"],
              ["solid", "绿幕 · 纯色抠像"],
              ["black", "黑底转透明"],
            ] as Array<[SpriteSheetCleanup, string]>).map(([val, text]) => (
              <button key={val} type="button" className={cleanup === val ? "on" : ""} onClick={() => setCleanup(val)}>
                {text}
              </button>
            ))}
          </div>
        </div>

        <div className="fs-adv-wrap">
          <button
            type="button"
            className="fs-adv-toggle"
            aria-expanded={sheetAdvancedOpen}
            onClick={() => setSheetAdvancedOpen((v) => !v)}
          >
            <span className="fs-adv-title">
              <span>高级微调（已设推荐默认值）</span>
              <small className="fs-adv-summary">{sheetAdvSummary}</small>
            </span>
            <Icon name="chevronDown" size={14} className={sheetAdvancedOpen ? "fs-adv-chev open" : "fs-adv-chev"} />
          </button>

          {sheetAdvancedOpen && (
            <div className="fs-adv-body">
              {sheetKind === "sheet" && (
                <div className="fs-grid-2">
                  <label className="fld">
                    <span className="fld-label">外边距 (px)</span>
                    <input className="fld-input" type="number" min={0} max={MAX_GRID_PADDING} value={margin} onChange={(e) => setMargin(gridInput(e.target.value, 0, MAX_GRID_PADDING))} />
                  </label>
                  <label className="fld">
                    <span className="fld-label">帧间距 (px)</span>
                    <input className="fld-input" type="number" min={0} max={MAX_GRID_PADDING} value={spacing} onChange={(e) => setSpacing(gridInput(e.target.value, 0, MAX_GRID_PADDING))} />
                  </label>
                </div>
              )}

              <div className="fld">
                <span className="fld-label">基准对齐（防抖动）</span>
                <div className="segmented">
                  {([["bottom", "脚底居中"], ["center", "画面居中"], ["none", "不裁切"]] as Array<[FrameAlignAnchor, string]>).map(([val, text]) => (
                    <button key={val} type="button" className={sheetAlign === val ? "on" : ""} onClick={() => setSheetAlign(val)}>{text}</button>
                  ))}
                </div>
              </div>

              <div className={`fs-grid-2${cleanup !== "solid" ? " fs-adv-muted" : ""}`}>
                <div className="fld">
                  <span className="fld-label">
                    抠底容差{cleanup !== "solid" ? <small>选纯色抠像生效</small> : null}
                    <b>{tolerance}</b>
                  </span>
                  <input
                    className="range"
                    type="range"
                    min={8}
                    max={80}
                    value={tolerance}
                    onChange={(e) => setTolerance(Number(e.target.value))}
                    style={{ ["--fill" as string]: `${((tolerance - 8) / 72) * 100}%` }}
                  />
                </div>
                <div className="fld fld-row">
                  <div>
                    <span className="fld-label">消除绿幕溢色 (Despill)</span>
                    <small>压制半透明边缘残留绿光</small>
                  </div>
                  <button
                    type="button"
                    className={`switch ${sheetDespill ? "on" : ""}`}
                    role="switch"
                    aria-checked={sheetDespill}
                    aria-label="消除绿幕溢色"
                    onClick={() => setSheetDespill((v) => !v)}
                  >
                    <span />
                  </button>
                </div>
              </div>

              {sheetKind === "sheet" && (
                <div className="fld fld-row">
                  <div>
                    <span className="fld-label">自动跳过空白格</span>
                    <small>尾部未填满的透明格不会进入序列帧</small>
                  </div>
                  <button
                    type="button"
                    className={`switch ${skipEmpty ? "on" : ""}`}
                    role="switch"
                    aria-checked={skipEmpty}
                    aria-label="自动跳过空白格"
                    onClick={() => setSkipEmpty(!skipEmpty)}
                  >
                    <span />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 行 4：蓝色主操作按钮（1280×800 首屏免滚直达） */}
      <div className="tool-run" data-frames-tour="frames-run">
        {job.busyMode === "sheet" && job.progress ? (
          <span className="tool-run-note">{job.progress}</span>
        ) : job.busyMode !== null && job.busyMode !== "sheet" ? (
          <span className="tool-run-note">「{FRAMES_MODE_LABEL[job.busyMode]}」正在后台处理中…</span>
        ) : null}
        <button type="button" className="btn btn-primary" disabled={job.busyMode === "sheet" || sheetFiles.length === 0} onClick={() => void runSheetOrSequence()}>
          {job.busyMode === "sheet" ? <span className="dc-spin" /> : <Icon name="zap" size={14} />}
          {job.busyMode === "sheet" ? "切分中…" : sheetKind === "sheet" ? "切分雪碧图" : "合入序列帧"}
        </button>
      </div>
    </div>
  );
}
