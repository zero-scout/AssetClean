import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ChangeEvent, type PointerEvent, type Ref } from "react";
import {
  applyReplacements,
  extractFrame,
  resize,
  renderSkinNode,
  type Rgba,
  type SkinFrame,
  type SkinNodeView,
} from "@cocos-ui-studio/psd-import";
import { AppBar, EmptyState, WorkspaceNav, Section, ZoomControls, type Notice } from "../ui/chrome";
import { Icon, type IconName } from "../ui/Icon";
import { Button, Dialog, InlineNotice, Menu, useConfirm } from "@ui";
import "../ui/compact-workspace.css";
import { StudioShell, type StudioPageProps } from "../shell/StudioShell";
import { MicroTip } from "../onboarding/MicroTip";
import { Bitmap } from "./Bitmap";
import { SkinPng } from "./SkinPng";
import { SkinAiDialog } from "./SkinAiDialog";
import { glacierReplacements } from "./skin-assets";
import {
  buildAssetZip, buildSkinProjectZip, buildSkinZip, downloadBlob, fitSkinFile, matchSkinFiles,
  type Replacement, type SkinProject,
} from "./skin-project";

const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;
const SOURCES = { sample: "内置示例", images: "普通贴图", cocos: "Cocos Prefab", snapshot: "运行时快照" };

type Changes = Map<string, Replacement>;

function sameChanges(a: Changes, b: Changes) {
  return a === b || (a.size === b.size && [...a].every(([id, item]) => b.get(id) === item));
}

export default function SkinStudio({ project, onClose, onOpen, canLeaveRef, page }: {
  project: SkinProject; onClose: () => void; onOpen?: (drop?: DataTransfer) => void;
  canLeaveRef?: Ref<() => Promise<boolean>>; page?: StudioPageProps;
}) {
  const askConfirm = useConfirm();
  const { template, frames, views, source } = project;
  const sample = source === "sample";
  const grid = source === "images";
  const focusAsset = project.sample === "shop" ? "voyage_potion" : "voyage_captain";
  const [replacements, setReplacements] = useState<Changes>(() => project.replacements ?? new Map());
  const [ai, setAi] = useState<{ frame: SkinFrame; path?: string; before?: Replacement; hidden: boolean }>();
  const [pane, setPane] = useState<"canvas" | "left" | "right" | "actions">("canvas");
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 899px)").matches);
  useLayoutEffect(() => {
    const query = window.matchMedia("(max-width: 899px)");
    const sync = () => setCompact(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  const [showOriginal, setShowOriginal] = useState(false);
  const [lastSaved, setLastSaved] = useState(replacements);
  const dirty = !sameChanges(replacements, lastSaved);
  const [selectedPath, setSelectedPath] = useState<string | undefined>(() =>
    frames.find(frame => replacements.has(frame.frameUuid))?.nodes[0] ??
    (sample ? frames.find(frame => frame.imageUuid === focusAsset)?.nodes[0] : grid ? frames[0]?.nodes[0] : undefined));
  const [filter, setFilter] = useState("");
  const [progress, setProgress] = useState("");
  const busy = !!progress;
  const task = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<Notice>({
    tone: "info",
    message: project.replacements?.size ? `已恢复工程中的 ${replacements.size} 张替换图，原图可随时查看。` :
      sample ? "点击「冰川星港」切换整套贴图，也可以选一张单独换。预设不消耗 AI 点数。" :
      grid ? "按文件名或相对路径匹配贴图。导出素材包时只包含改动的文件和清单。" :
      source === "snapshot" ? "只预览采集时的布局。可导出普通素材，不支持引擎写回。" :
      `已打开「${project.folderName}」，共 ${frames.length} 张贴图。点画布上的元素换图。`,
  });
  const [issues, setIssues] = useState<string[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const batchToggle = useRef<HTMLButtonElement>(null);
  const glacier = useRef<Changes | undefined>(undefined);
  const replaceInput = useRef<HTMLInputElement>(null);
  const batchFilesInput = useRef<HTMLInputElement>(null);
  const batchFolderInput = useRef<HTMLInputElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const [fitScale, setFitScale] = useState(1);
  const [manualScale, setManualScale] = useState<number>();
  const scale = manualScale ?? fitScale;
  const zoom = (value: number) => setManualScale(Math.min(8, Math.max(0.05, value)));

  const framesByUuid = useMemo(() => new Map(frames.map((frame) => [frame.frameUuid, frame])), [frames]);
  // 普通贴图没有 Cocos 帧或布局约束，直接预览替换像素，避免复制全部原尺寸贴图。
  const applied = useMemo(
    () => grid ? undefined : applyReplacements(template, project.originals, new Map([...replacements].map(([uuid, item]) => [uuid, item.image]))),
    [grid, template, project.originals, replacements],
  );
  const details = [
    ...project.warnings, ...issues, ...(applied?.warnings ?? []),
    ...[...replacements.values()].flatMap(item => item.warning ? [item.warning] : []),
  ];
  const preview = useMemo(() => showOriginal ? new Map<string, Replacement>() : replacements, [showOriginal, replacements]);
  const bitmaps = useNodeBitmaps(project, preview, showOriginal ? undefined : applied);
  const selected = views.find((view) => view.node.layerPath === selectedPath);
  const selectedFrame = selected?.node.sprite ? framesByUuid.get(selected.node.sprite.frameUuid) : undefined;
  const selectedOriginal = useMemo(() => selectedFrame && framePixels(selectedFrame, project.originals.get(selectedFrame.imageUuid)),
    [project, selectedFrame]);
  const selectedEdit = selectedFrame && replacements.get(selectedFrame.frameUuid);
  const selectedCurrent = useMemo(() => {
    if (!selectedEdit || !selectedFrame) return;
    return grid ? selectedEdit.image : framePixels(selectedFrame, applied?.images.get(selectedFrame.imageUuid));
  }, [applied, grid, selectedEdit, selectedFrame]);

  // 画布按区域大小缩放（竖屏 1080×1920 这类大界面也能一眼看全）
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const fit = () => setFitScale(Math.min(1, Math.max(0.05,
      Math.min((region.clientWidth - 32) / template.canvas.width, (region.clientHeight - 32) / template.canvas.height))));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(region);
    return () => observer.disconnect();
  }, [template.canvas.width, template.canvas.height]);

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    region.scrollLeft = (region.scrollWidth - region.clientWidth) / 2;
    region.scrollTop = (region.scrollHeight - region.clientHeight) / 2;
  }, [scale]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (grid || event.defaultPrevented || (event.target as Element)?.closest("input,textarea,select,[contenteditable=true]") ||
        document.querySelector('[aria-modal="true"], dialog[open]') || (compact && pane !== "canvas")) return;
      if (event.shiftKey && event.code === "Digit1") setManualScale(undefined);
      else if (event.shiftKey && event.code === "Digit0") zoom(1);
      else if ((event.ctrlKey || event.metaKey) && event.key === "-") zoom(scale / 1.25);
      else if ((event.ctrlKey || event.metaKey) && (event.key === "=" || event.key === "+")) zoom(scale * 1.25);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [compact, pane, scale, grid]);

  useEffect(() => {
    batchFolderInput.current?.setAttribute("webkitdirectory", "");
  }, []);

  useEffect(() => {
    if (!dirty && !ai) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, ai]);

  useEffect(() => () => { task.current?.abort(); task.current = null; }, []);

  async function run(message: string, work: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const controller = task.current = new AbortController();
    setProgress(message);
    try {
      await work(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ tone: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (task.current === controller) {
        task.current = null;
        setProgress("");
      }
    }
  }

  function replaceOne(frame: SkinFrame, item: Replacement) {
    setShowOriginal(false);
    setReplacements(current => new Map(current).set(frame.frameUuid, item));
    const impact = frame.nodes.length > 1 ? `，${frame.nodes.length} 个节点一起变` : "";
    setNotice({ tone: item.warning ? "info" : "success", message: `已把 ${frame.name} 换成「${item.fileName}」${impact}。${item.warning ?? ""}` });
    setPane("canvas");
  }

  function replaceSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selectedFrame) return;
    void run("正在读取新图…", async signal => {
      const item = await fitSkinFile(project, selectedFrame, file, signal);
      signal.throwIfAborted();
      replaceOne(selectedFrame, item);
    });
  }

  function replaceByName(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])].filter(file => IMAGE_FILE.test(file.name));
    event.target.value = "";
    if (!files.length) {
      setNotice({ tone: "error", message: "没有选到图片，请选择 PNG、JPG 或 WebP。" });
      return;
    }
    void run("正在匹配贴图…", async signal => {
      const result = matchSkinFiles(project, files);
      const next = new Map(replacements);
      const failed = [
        ...result.unmatched.map(file => `未匹配或不可替换：${file}`),
        ...result.ambiguous.map(item => `同名冲突，已跳过：${item.file} → ${item.candidates.join("、")}`),
      ];
      const batch = { pixels: 0 };
      let count = 0;
      for (const [i, match] of result.matches.entries()) {
        signal.throwIfAborted();
        const file = files[match.file]!;
        const frame = framesByUuid.get(match.frameUuid)!;
        setProgress(`正在处理 ${i + 1} / ${result.matches.length}…`);
        try {
          next.set(frame.frameUuid, await fitSkinFile(project, frame, file, signal, batch));
          count++;
        } catch (error) {
          signal.throwIfAborted();
          failed.push(`${file.webkitRelativePath || file.name} 已跳过：${error instanceof Error ? error.message : String(error)}`);
        }
      }
      signal.throwIfAborted();
      setIssues(failed);
      if (count) {
        setShowOriginal(false);
        setReplacements(next);
        setPane("canvas");
      }
      if (failed.length) setDetailsOpen(true);
      setNotice({
        tone: count ? "success" : "error",
        message: `按文件名换了 ${count} 张图（共选了 ${files.length} 张）${failed.length ? `，跳过 ${failed.length} 张，详见说明` : ""}。`,
      });
    });
  }

  function restore(frame: SkinFrame) {
    setShowOriginal(false);
    setReplacements(current => {
      const next = new Map(current);
      next.delete(frame.frameUuid);
      return next;
    });
    setNotice({ tone: "info", message: `${frame.name} 已恢复原图。` });
    setPane("canvas");
  }

  function preset(ice: boolean, frame?: SkinFrame) {
    void run("", async signal => {
      const custom = [...replacements].filter(([id, item]) => item !== glacier.current?.get(id));
      if (!frame && custom.length && !await askConfirm({
        title: ice ? "应用整套冰川贴图？" : "恢复全部原图？",
        message: `此操作会覆盖当前的 ${custom.length} 张自定义或导入贴图。需要保留它们时，请先下载换皮工程包。`,
        confirmLabel: ice ? "继续切换" : "恢复全部", variant: "danger",
      })) return;
      signal.throwIfAborted();
      setProgress("正在切换贴图…");
      if (ice && !glacier.current) glacier.current = await glacierReplacements(project, signal);
      signal.throwIfAborted();
      const next = ice ? glacier.current! : new Map<string, Replacement>();
      if (frame) {
        const item = next.get(frame.frameUuid);
        if (item) replaceOne(frame, item);
        else setNotice({ tone: "info", message: "两套预设共用这张贴图，请选择其他贴图或上传新图。" });
        return;
      }
      setShowOriginal(false);
      setReplacements(next);
      setIssues([]);
      setPane("canvas");
      setNotice({ tone: "success", message: ice ? `已切换冰川星港，替换 ${next.size} 张贴图。点击「查看原图」对比。` : "已恢复全部原图。" });
    });
  }

  function exportPackage(kind: "project" | "engine" | "assets") {
    void run("正在打包…", async signal => {
      const built = kind === "project" ? await buildSkinProjectZip({
        ...project, warnings: [...new Set([...project.warnings, ...issues])],
      }, replacements) :
        kind === "engine" ? await buildSkinZip(project, replacements) : await buildAssetZip(project, replacements, issues);
      signal.throwIfAborted();
      downloadBlob(built.blob, built.fileName);
      if (kind === "project") setLastSaved(replacements);
      setNotice({
        tone: "success",
        message: kind === "project" ? `已下载「${built.fileName}」，下次拖回工坊可以对比、恢复和继续换图。` :
          kind === "engine" ? `引擎更新包中有 ${built.images} 张图。请在 Cocos 插件中先检查改动，再应用换皮。` :
          `已按原路径导出 ${built.images} 张图和变更清单，请先解压到独立目录核对。`,
      });
    });
  }

  async function canLeave() {
    if (task.current) return false;
    if (dirty || ai) {
      return askConfirm({
        title: "关闭换皮工作区？",
        message: (dirty ? "关闭后会丢失尚未保存的修改。" : "") +
          (ai ? "离开后无法在此继续预览 AI 换肤结果，已提交的任务仍会运行和计费。" : ""),
        confirmLabel: "关闭并放弃",
        variant: "danger",
      });
    }
    return true;
  }
  useImperativeHandle(canLeaveRef, () => canLeave, [dirty, ai, askConfirm]);

  async function close() {
    if (await canLeave()) onClose();
  }

  /** 点画布：从最上层往下找，点到不透明像素的图片节点（再找文字）。 */
  function pick(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / scale;
    const y = (event.clientY - box.top) / scale;
    const inside = (view: SkinNodeView) => view.visible && x >= view.node.rect.x && y >= view.node.rect.y && x < view.node.rect.x + view.node.rect.width && y < view.node.rect.y + view.node.rect.height;
    for (const view of [...views].reverse()) {
      if (!inside(view)) continue;
      const bitmap = bitmaps.get(view.node.layerPath);
      if (!bitmap) continue;
      const px = Math.min(bitmap.width - 1, Math.floor(((x - view.node.rect.x) / view.node.rect.width) * bitmap.width));
      const py = Math.min(bitmap.height - 1, Math.floor(((y - view.node.rect.y) / view.node.rect.height) * bitmap.height));
      if ((bitmap.data[(py * bitmap.width + px) * 4 + 3] ?? 0) > 8) {
        setSelectedPath(view.node.layerPath);
        return;
      }
    }
    const label = [...views].reverse().find((view) => view.node.label && inside(view));
    setSelectedPath(label?.node.layerPath);
  }

  const needle = filter.trim().toLowerCase();
  const listed = needle
    ? views.filter(({ node }) => {
        const frame = node.sprite && framesByUuid.get(node.sprite.frameUuid);
        return [node.name, node.layerPath, frame?.name, frame?.url].some(value => value?.toLowerCase().includes(needle));
      })
    : views;
  const sharedPaths = new Set(selectedFrame?.nodes ?? []);
  const prefabName = source === "cocos" ? template.prefab.url.split("/").pop() ?? template.prefab.url : project.folderName;
  const iceSelected = !!glacier.current && sameChanges(glacier.current, replacements);
  const changed = replacements.size > 0;
  const previewImage = (!showOriginal && selectedCurrent) || selectedOriginal;
  const canTryGlacier = sample && selectedFrame && (!glacier.current ||
    (glacier.current.has(selectedFrame.frameUuid) && glacier.current.get(selectedFrame.frameUuid) !== selectedEdit));
  const batchOptions = [
    { id: "files", label: "按文件名批量换图", onSelect: () => batchFilesInput.current?.click() },
    { id: "folder", label: "按相对路径批量换图", onSelect: () => batchFolderInput.current?.click() },
    { id: "restore", label: "恢复全部原图", disabled: !changed, onSelect: () => preset(false) },
  ];
  const spriteCount = views.filter((view) => view.node.sprite).length;

  const batchInputs = (
    <>
      <input ref={batchFilesInput} hidden aria-label="批量替换图片" type="file" multiple accept=".png,.jpg,.jpeg,.webp,image/*" onChange={replaceByName} />
      <input ref={batchFolderInput} hidden aria-label="批量替换目录" type="file" multiple onChange={replaceByName} />
    </>
  );
  const actions = (
    <>
      {onOpen && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onOpen()} data-testid="skin-open">
        <Icon name="folder" size={15} />打开
      </Button>}
      {details.length > 0 && <Button size="sm" variant="ghost" onClick={() => setDetailsOpen(true)} data-testid="skin-warnings">
        <Icon name="alert" size={15} />说明（{details.length}）
      </Button>}
      {compact ? batchOptions.map(item => <Button key={item.id} disabled={busy || item.disabled} onClick={item.onSelect}>{item.label}</Button>) : (
        <>
          <Button ref={batchToggle} variant="ghost" size="sm" disabled={busy} aria-haspopup="menu" aria-expanded={batchOpen}
            onClick={() => setBatchOpen(value => !value)}><Icon name="assets" size={15} />批量换图<Icon name="chevronDown" size={14} /></Button>
          <Menu label="批量换图" anchorRef={batchToggle} open={batchOpen} onClose={() => setBatchOpen(false)} items={batchOptions} />
        </>
      )}
      {source === "cocos" && <Button size="sm" disabled={busy || !changed} data-testid="skin-engine-export"
        title="只含差量，交给 Cocos 插件检查后写回" onClick={() => exportPackage("engine")}>导出引擎更新包</Button>}
      {(grid || source === "snapshot") && <Button size="sm" disabled={busy || !changed} data-testid="skin-assets-export"
        title="按原路径导出修改图片和清单" onClick={() => exportPackage("assets")}>导出素材包</Button>}
      <Button variant="primary" size="sm" disabled={busy} data-testid="skin-project-export" onClick={() => exportPackage("project")}
        title="保存原图和修改，下次拖回工坊继续换图"><Icon name="download" size={15} />下载换皮工程包{dirty && <span aria-label="尚未保存">•</span>}</Button>
      {!page && <button className="icon-btn" onClick={close} title="关闭换皮" aria-label="关闭换皮"><Icon name="close" size={16} /></button>}
    </>
  );
  const workspace = (
    <div className={`studio skin-mode${page ? " skin-page-workspace" : ""}`} data-source={source}
      onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); if (!busy && event.dataTransfer.files.length) onOpen?.(event.dataTransfer); }}>
      {batchInputs}
      {detailsOpen && <Dialog title={`换图说明（${details.length}）`} onClose={() => setDetailsOpen(false)}>
        <ul className="skin-issues">{details.map((line, index) => <li key={index}>{line}</li>)}</ul>
      </Dialog>}
      {busy && <div className="busy-overlay" role="status">
        <div className="busy-card"><span className="spinner" />{progress}
          <Button size="sm" onClick={() => task.current?.abort()}>取消</Button>
        </div>
      </div>}
      {!page && <AppBar onHome={close} actions={compact ? null : actions}
        center={<span className="mode-pill"><Icon name="swap" size={14} />换皮模式<span className="muted">只换图片，节点和文字不动</span></span>}>
        <span className="appbar-sep" />
        <span className="crumb" title={template.prefab.url}><Icon name="cube" size={15} />{prefabName}</span>
        <span className="chip">{template.canvas.width} × {template.canvas.height}</span>
      </AppBar>}

      <div className="workspace" data-pane={pane}>
        <aside className="panel left-panel">
          <div className="panel-head">
            <span className="panel-title"><Icon name="layers" size={15} />{grid ? "贴图" : "节点"}</span>
            <span className={`muted ${replacements.size > 0 ? "replaced-count" : ""}`}>换了 {replacements.size} 张图</span>
          </div>
          <div className="panel-search">
            <Icon name="search" size={14} />
            <input placeholder={grid ? "筛选名称或路径" : "筛选节点或图片名"} value={filter} onChange={(event) => setFilter(event.target.value)} aria-label={grid ? "筛选名称或路径" : "筛选节点或图片名"} />
          </div>
          <div className="tree">
            {listed.map((view) => {
              const frameUuid = view.node.sprite?.frameUuid;
              const replaced = frameUuid ? replacements.has(frameUuid) : false;
              const icon: IconName = view.node.sprite ? "image" : view.node.label ? "text" : view.node.hasChildren ? "container" : "alert";
              return (
                <button
                  key={view.node.layerPath}
                  className={`layer-row tree-row ${selectedPath === view.node.layerPath ? "on" : ""} ${sharedPaths.has(view.node.layerPath) && selectedPath !== view.node.layerPath ? "shared" : ""} ${view.visible ? "" : "is-hidden"}`}
                  style={{ paddingLeft: 10 + Math.max(0, view.node.depth - 1) * 14 }}
                  onClick={() => { setSelectedPath(view.node.layerPath); if (compact) setPane("right"); }}
                  title={view.node.layerPath}
                >
                  <span className={`tree-icon ${view.node.sprite ? "k-image" : view.node.label ? "k-text" : "k-container"}`}><Icon name={icon} size={14} /></span>
                  <span className="tree-name">{grid && frameUuid ? framesByUuid.get(frameUuid)?.url : view.node.name}</span>
                  {replaced && <span className="replaced-dot" title="已换图" />}
                  {!view.visible && <span className="tree-flag" title="默认不显示"><Icon name="eyeOff" size={13} /></span>}
                </button>
              );
            })}
          </div>
        </aside>

        <section className="canvas-col skin-region" aria-label={grid ? "贴图预览" : "换皮画布"}>
          <div className="skin-viewport-bar">
            <div className="skin-source-title" title={prefabName}>
              <span>{prefabName}</span>
              <span>{grid ? `${listed.length} 张` : `${template.canvas.width} × ${template.canvas.height}`}</span>
            </div>
            {ai && <SkinAiDialog frame={ai.frame} texture={project.originals.get(ai.frame.imageUuid)!}
              hidden={ai.hidden} busy={busy} changed={replacements.get(ai.frame.frameUuid) !== ai.before}
              onHide={hidden => setAi({ ...ai, hidden })} onClose={() => setAi(undefined)}
              onApply={item => {
                if (task.current) return;
                setSelectedPath(ai.path);
                replaceOne(ai.frame, item);
                setAi(undefined);
              }} />}
            {!grid && <ZoomControls zoom={scale} onZoom={zoom} onActual={() => zoom(1)} onFit={() => setManualScale(undefined)}
              onZoomIn={() => zoom(scale * 1.25)} onZoomOut={() => zoom(scale / 1.25)} />}
            {grid && <input className="skin-grid-filter" type="search" aria-label="搜索贴图" placeholder="搜索名称或路径" value={filter}
              onChange={event => setFilter(event.target.value)} />}
            {(sample || changed) && <div className="skin-preset-bar">
              {sample && <>
                <Button size="sm" variant={changed ? "secondary" : "primary"} aria-pressed={!changed} data-preset="sunny"
                  disabled={busy} onClick={() => preset(false)}><Icon name="sun" size={14} />晨曦星港</Button>
                <Button size="sm" variant={iceSelected ? "primary" : "secondary"} aria-pressed={iceSelected} data-preset="glacier"
                  disabled={busy} onClick={() => preset(true)}><Icon name="swap" size={14} />冰川星港</Button>
              </>}
              {changed && <Button size="sm" aria-pressed={showOriginal} data-testid="skin-compare"
                onClick={() => setShowOriginal(value => !value)}>{showOriginal ? "查看换皮结果" : "查看原图"}</Button>}
            </div>}
          </div>
          {grid ? (
            <div className="skin-grid" data-testid="skin-grid">
              {!listed.length && <p>没有符合条件的贴图。</p>}
              {listed.map(({ node }) => {
                const frame = node.sprite && framesByUuid.get(node.sprite.frameUuid);
                if (!frame) return null;
                const image = preview.get(frame.frameUuid)?.image ?? project.originals.get(frame.imageUuid);
                return <button key={node.layerPath} className="skin-tile" type="button" title={frame.url}
                  aria-pressed={selectedPath === node.layerPath} onClick={() => { setSelectedPath(node.layerPath); if (compact) setPane("right"); }}>
                  <span className="checker">{image && <Thumbnail image={image} />}</span>
                  <strong>{replacements.has(frame.frameUuid) && <span className="replaced-dot" title="已换图" />}{frame.url}</strong>
                  <small>{frame.size.width} × {frame.size.height}</small>
                </button>;
              })}
            </div>
          ) : (
            <div className="skin-scroll" ref={regionRef} tabIndex={0} role="region" aria-label="缩放后滚动查看换皮画布">
              <div className="skin-canvas-wrap" style={{ width: template.canvas.width * scale, height: template.canvas.height * scale }}>
                <div className="artboard skin-artboard checker" data-testid="skin-artboard" style={{ width: template.canvas.width, height: template.canvas.height, transform: `scale(${scale})` }} onPointerDown={pick}>
                  {views.map((view) => {
                    const { node } = view;
                    const style: CSSProperties = { left: node.rect.x, top: node.rect.y, width: Math.max(1, node.rect.width), height: Math.max(1, node.rect.height), opacity: view.opacity, display: view.visible ? undefined : "none" };
                    const bitmap = bitmaps.get(node.layerPath);
                    if (bitmap) return <Bitmap key={node.layerPath} image={bitmap} className="skin-node" style={style} />;
                    if (node.label) {
                      return (
                        <div key={node.layerPath} className="skin-node skin-label" style={{ ...style, fontWeight: sample ? 700 : undefined, color: `#${node.label.color.replace("#", "").slice(0, 6)}`, fontSize: node.label.fontSize, justifyContent: node.label.align === "left" ? "flex-start" : node.label.align === "right" ? "flex-end" : "center" }}>
                          {node.label.text}
                        </div>
                      );
                    }
                    return null;
                  })}
                  {/* 选中框单独画在最上层：节点本身保持原来的前后顺序（选中整张背景时不能把别的元素盖住） */}
                  {views.filter((view) => view.visible && (view.node.layerPath === selectedPath || sharedPaths.has(view.node.layerPath))).map(({ node }) => (
                    <div
                      key={`outline:${node.layerPath}`}
                      className={`skin-outline ${node.layerPath === selectedPath ? "selected" : "shared"}`}
                      style={{ left: node.rect.x, top: node.rect.y, width: Math.max(1, node.rect.width), height: Math.max(1, node.rect.height) }}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
          {compact && !grid && selectedFrame && previewImage && (
            <div className="skin-selection">
              <Thumbnail image={previewImage} />
              <div>
                <strong>{selected?.node.name}</strong>
                <span>{selectedFrame.nodes.length > 1 ? `${selectedFrame.nodes.length} 个节点共用` :
                  `${selectedFrame.size.width} × ${selectedFrame.size.height}`}{selectedEdit && (showOriginal ? " · 原图" : " · 已换图")}</span>
              </div>
              <Button onClick={() => setPane("right")}>{selectedFrame.writable ? "换肤与换图" : "查看贴图"}</Button>
            </div>
          )}
        </section>

        <aside className="panel right-panel">
          <div className="panel-head"><span className="panel-title">换图</span><span className="muted">{selected ? selected.node.name : "未选择"}</span></div>
          <input ref={replaceInput} hidden aria-label="替换选中贴图" type="file" accept=".png,.jpg,.jpeg,.webp,image/*" onChange={replaceSelected} />
          {selected ? (
            <div className="inspector" key={selectedPath}>
              <div className="insp-head">
                <span className={`insp-kind ${selected.node.sprite ? "k-image" : selected.node.label ? "k-text" : "k-container"}`}><Icon name={selected.node.sprite ? "image" : selected.node.label ? "text" : "container"} size={17} /></span>
                <div className="insp-title">
                  <div className="skin-path">{grid ? selectedFrame?.url : selected.node.layerPath}</div>
                  {!grid && <div className="muted">节点 {Math.round(selected.node.rect.width)}×{Math.round(selected.node.rect.height)}{selected.visible ? "" : "，默认不显示"}</div>}
                </div>
              </div>
              {selectedFrame ? (
                <FramePanel
                  frame={selectedFrame}
                  original={selectedOriginal}
                  current={selectedCurrent}
                  grid={grid}
                  onGlacier={canTryGlacier ? () => preset(true, selectedFrame) : undefined}
                  replacement={selectedEdit}
                  busy={busy}
                  hasAi={!!ai}
                  otherTask={ai && ai.frame.frameUuid !== selectedFrame.frameUuid ? ai.frame.name : undefined}
                  onAi={() => setAi(ai ? { ...ai, hidden: false } :
                    { frame: selectedFrame, path: selectedPath, before: selectedEdit, hidden: false })}
                  onReplace={() => replaceInput.current?.click()}
                  onRestore={() => restore(selectedFrame)}
                  onSelect={setSelectedPath}
                />
              ) : selected.node.label ? (
                <div className="insp-note">文字“{selected.node.label.text}”仅供布局参照，换图时保留文字。</div>
              ) : selected.node.hasChildren ? (
                <div className="insp-note">容器节点，自己没有图。</div>
              ) : (
                <div className="warn-note">此节点没有可用的原图，无法替换。</div>
              )}
            </div>
          ) : (
            <EmptyState icon="image" title="点画布上的元素" detail="也可从节点列表选择。使用同一张图的节点会一起变。" />
          )}
        </aside>
        <div className="skin-mobile-actions">{compact && pane === "actions" && actions}</div>
      </div>

      <footer className="statusbar">
        <span className="sb-item"><Icon name="shield" size={13} /> 仅确认 AI 换肤后上传所选图</span>
        <InlineNotice notice={notice} testId="skin-notice" duration={notice.tone === "error" ? 0 : 8000} />
        <span className="sb-item">{SOURCES[source]} · {prefabName}</span>
        <span className="sb-spacer" />
        {!grid && <span className="sb-item">图片节点 {spriteCount}</span>}
        <span className="sb-item">用到 {frames.length} 张图</span>
        <span className={`sb-item ${replacements.size > 0 ? "sb-accent" : ""}`}>已换 {replacements.size}</span>
        {!grid && <span className="sb-item">{Math.round(scale * 100)}%</span>}
      </footer>

      <WorkspaceNav tabs={[
        ["frame", grid ? "贴图" : "画布", pane === "canvas", () => setPane("canvas")],
        ["layers", grid ? "目录" : "节点", pane === "left", () => setPane("left")],
        ["swap", "换图", pane === "right", () => setPane("right")],
        ["download", "批量与导出", pane === "actions", () => setPane("actions")],
      ]} />
    </div>
  );
  return page ? (
    <StudioShell {...page} studio="skin" actions={compact ? null : actions}>
      {source === "cocos" && <MicroTip tipId="skin-studio" title="换皮工程包可拖回工坊"
        body="交给 Cocos 插件时，请另导出引擎更新包。先检查改动，再应用换皮。"
        lessonHref="/learn/l13-web-reskin" />}
      {workspace}
    </StudioShell>
  ) : workspace;
}

function FramePanel({ frame, original, current, replacement, busy, hasAi, otherTask, onAi, onReplace, onRestore, onSelect, grid, onGlacier }: {
  grid: boolean;
  onGlacier?: () => void;
  frame: SkinFrame;
  original?: Rgba;
  current?: Rgba;
  replacement?: Replacement;
  busy: boolean;
  hasAi: boolean;
  otherTask?: string;
  onAi: () => void;
  onReplace: () => void;
  onRestore: () => void;
  onSelect: (path: string) => void;
}) {
  return (
    <>
      <Section title="当前贴图" hint={frame.whole ? "整张图" : "图集里的小图"}>
        <div className="frame-meta">
          <strong>{frame.name}</strong>
          <span className="chip">{frame.size.width} × {frame.size.height}</span>
        </div>
        {!grid && <div className="skin-url">{frame.url}</div>}
        {frame.nodes.length > 1 && <div className="warn-note">这张图由 {frame.nodes.length} 个节点共用，换图会一起生效。</div>}
        {frame.sprite.type === "sliced" && <div className="skin-slice">九宫格边距　上 {frame.sprite.insets.top}　右 {frame.sprite.insets.right}　下 {frame.sprite.insets.bottom}　左 {frame.sprite.insets.left}</div>}
        <div className="skin-previews">
          <figure>
            <figcaption>原图</figcaption>
            <span className="preview-box checker">{original ? <Bitmap image={original} className="skin-preview" /> : <span className="muted">缺少原图</span>}</span>
          </figure>
          <span className="preview-arrow"><Icon name="arrowRight" size={16} /></span>
          <figure>
            <figcaption>新图</figcaption>
            <span className={`preview-box checker ${current ? "" : "pending"}`}>{current ? <Bitmap image={current} className="skin-preview" /> : <span className="muted">等待换肤</span>}</span>
          </figure>
        </div>
        {replacement && <div className="from-file"><Icon name="image" size={13} />来自「{replacement.fileName}」</div>}
        {replacement?.warning && <div className="warn-note">{replacement.warning}</div>}
        {frame.writable && original ? (
          <div className="skin-actions">
            <p className="skin-action-guide">{otherTask
              ? <>「{otherTask}」有未完成的换肤任务。请先查看该任务。</>
              : hasAi ? "已提交原图，可查看进度或预览新图。" : "点 AI 换肤选风格，无需再上传图片。"}</p>
            <Button variant="primary" disabled={busy} onClick={onAi} data-testid="skin-ai-open">
              <Icon name="sparkle" size={15} />{hasAi ? "查看换肤任务" : "AI 换肤"}
            </Button>
            <Button disabled={busy} title="只有已有另一张成品图时才需要选择文件" onClick={onReplace} data-testid="skin-local-replace"><Icon name="upload" size={15} />从本地选新图…</Button>
            {current && <SkinPng image={current} name={frame.name} />}
            {replacement && <button className="btn btn-ghost" disabled={busy} onClick={onRestore}><Icon name="reset" size={15} />恢复原图</button>}
          </div>
        ) : (
          <div className="warn-note">{original ? "这张贴图没有可写映射，仅供预览。" : "缺少原图，无法替换。"}</div>
        )}
        {onGlacier && <Button className="skin-frame-preset" disabled={busy} onClick={onGlacier}>替换为冰川版</Button>}
        {frame.writable && original && <div className="insp-note">
          本地换图直接使用另一张成品图，不调用 AI。新图会缩放到原图尺寸，比例不同时会拉伸。
          {grid ? "导出时沿用原路径和格式。JPG 不支持透明通道。" :
            frame.whole ? "导出时转换为 PNG。" : "图集小图只会裁切并写入原来的帧区域。"}
        </div>}
      </Section>
      {!grid && <Section title={`用这张图的节点（${frame.nodes.length}）`} hint={frame.nodes.length > 1 ? "会一起变" : undefined}>
        <div className="skin-shared">
          {frame.nodes.map((path) => <button key={path} className="skin-link" onClick={() => onSelect(path)}><Icon name="image" size={13} />{path}</button>)}
        </div>
      </Section>}
    </>
  );
}

/** 帧在原图里的样子（整张图就是原图；图集小图取出那一块）。 */
function framePixels(frame: SkinFrame, image: Rgba | undefined): Rgba | undefined {
  if (!image) return undefined;
  return frame.whole ? image : extractFrame(image, frame.sprite.rect, frame.sprite.rotated);
}

/** 每个图片节点画成位图；只重画自己那一帧被换过（或换回原图）的节点（图集里的小图互不重叠）。 */
function useNodeBitmaps(project: SkinProject, replacements: Map<string, Replacement>, applied: ReturnType<typeof applyReplacements> | undefined): Map<string, Rgba> {
  const cache = useRef(new Map<string, { key: unknown; bitmap: Rgba | undefined }>());
  return useMemo(() => {
    const out = new Map<string, Rgba>();
    if (project.source === "images") return out;
    for (const { node } of project.views) {
      if (!node.sprite) continue;
      const key = replacements.get(node.sprite.frameUuid) ?? null;
      const cached = cache.current.get(node.layerPath);
      let bitmap = cached?.bitmap;
      if (!cached || cached.key !== key) {
        bitmap = renderSkinNode(node, project.originals, applied);
        cache.current.set(node.layerPath, { key, bitmap });
      }
      if (bitmap) out.set(node.layerPath, bitmap);
    }
    return out;
  }, [project, replacements, applied]);
}

/** 贴图模式只为当前可见区域绘制小画布，不为整个目录重复分配原尺寸像素。 */
function Thumbnail({ image }: { image: Rgba }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), { rootMargin: "200px" });
    observer.observe(anchor.current!);
    return () => observer.disconnect();
  }, []);
  const thumbnail = useMemo(() => {
    if (!visible) return;
    const scale = Math.min(1, 176 / Math.max(image.width, image.height));
    return scale === 1 ? image : resize(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  }, [visible, image]);
  return <span className="skin-thumbnail" ref={anchor}>{thumbnail && <Bitmap image={thumbnail} className="skin-preview" />}</span>;
}
