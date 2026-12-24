import {
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentType,
  type DragEvent,
  type KeyboardEvent,
  type Ref,
} from "react";
import { Button, Dialog, IconButton, useConfirm, useToast } from "@ui";
import type { StudioPageProps } from "../shell/StudioShell";
import type { TextureGenerator } from "./TextureDialog";
import { Icon } from "../ui/Icon";
import { canvasToBlob, type Pixels } from "../tools/image";
import { downloadBlob } from "../tools/download";
import { blankMap, materials, resize, SLOT, tileSizes, valley, WATER, type TerrainMap, type TileSize } from "./model";
import { draftKey, readDraft, readMapFile, saveDraft, takePreview } from "./project";
import { drawTile, pen, renderMap } from "./render";
import { TransitionPalette, readTransitions } from "./TransitionPalette";
import { DecorationPalette, TemplatePalette, objectHint } from "./TerrainPalette";
import type { Stamp } from "./decorations";
import { TerrainBoard, type BrushMode } from "./TerrainBoard";
import { useTerrain } from "./useTerrain";
import "./terrain.css";

const TextureDialog = lazy(() => import("./TextureDialog"));
const ExportDialog = lazy(() => import("./ExportDialog"));

function Swatch({ atlas, full = false }: { atlas: HTMLCanvasElement; full?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!atlas || !ref.current) return;
    const c = ref.current;
    c.width = c.height = full ? atlas.width : atlas.width / 4;
    if (full) pen(c).drawImage(atlas, 0, 0);
    else drawTile(pen(c), atlas, SLOT[15], 0, 0, c.width);
  }, [atlas, full]);
  return <canvas ref={ref} aria-hidden="true" />;
}

function Dimensions({ map, close, onApply }: { map: TerrainMap; close: () => void; onApply: (next: TerrainMap) => void }) {
  const [width, setWidth] = useState(String(map.width));
  const [height, setHeight] = useState(String(map.height));
  const [size, setSize] = useState(map.size);
  const [error, setError] = useState("");
  function apply() {
    try {
      onApply(resize(map, Number(width), Number(height), size));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Dialog
      title="地图尺寸"
      icon="terrain"
      onClose={close}
      size="sm"
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button variant="primary" onClick={apply}>
            应用尺寸
          </Button>
        </>
      }
    >
      <form
        className="tr-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="tr-fields">
          <label>
            列数
            <input type="number" min={4} max={96} value={width} onChange={(e) => setWidth(e.target.value)} />
          </label>
          <label>
            行数
            <input type="number" min={4} max={96} value={height} onChange={(e) => setHeight(e.target.value)} />
          </label>
          <label>
            每格
            <select value={size} onChange={(e) => setSize(Number(e.target.value) as TileSize)}>
              {tileSizes.map((s) => (
                <option key={s} value={s}>
                  {s} px
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>
          成图 {Number(width) * size} × {Number(height) * size} 像素。尺寸从左上角起算，缩小会裁掉右侧或底部，可撤销。
        </p>
        {error && (
          <p className="tr-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

type Popup = "export" | "texture" | "ai" | "size" | null;

export type TerrainPageProps = StudioPageProps & { canLeaveRef?: Ref<() => Promise<boolean>> };

export function TerrainWorkspace({
  context,
  onBack,
  owner,
  generator,
  AtlasDialog,
  atlasJob,
  canLeaveRef,
}: TerrainPageProps & {
  generator?: TextureGenerator; owner?: number | null; atlasJob?: string;
  AtlasDialog?: ComponentType<{ kind: "tileset"; initialJob?: string; onClose: () => void; onUse: (file: File) => Promise<void> }>;
}) {
  const slot = draftKey(context?.localProjectId, owner);
  const [initial] = useState(() => readDraft(slot));
  const { map, change, atlases, canUndo, canRedo } = useTerrain(() => initial.map);
  const [material, setMaterial] = useState(WATER);
  const [radius, setRadius] = useState(0);
  const [panel, setPanel] = useState<"ground" | "objects" | "templates" | "tiles">("ground");
  const [sheetTask, setSheetTask] = useState<{ id?: string }>();
  useEffect(() => {
    if (atlasJob) {
      setPanel("tiles");
      setSheetTask({ id: atlasJob });
    }
  }, [atlasJob]);
  const [objectTool, setObjectTool] = useState<Stamp>("oak");
  const [brush, setBrush] = useState<BrushMode>("brush");
  const [mode, setMode] = useState<"draw" | "pan" | "walk">("draw");
  const walking = mode === "walk";
  const panning = mode === "pan";
  const [grid, setGrid] = useState(false);
  const [zoom, setZoom] = useState(1);
  const view = useRef<HTMLDivElement>(null);
  const center = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ pointer: number; left: number; top: number } | null>(null);
  function magnify(next: number) {
    const el = view.current;
    if (!el || next === zoom) return;
    center.current = {
      x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
      y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
    };
    if (next === 1 && panning) setMode("draw");
    setZoom(next);
  }
  useLayoutEffect(() => {
    const el = view.current;
    if (!el || !center.current) return;
    el.scrollLeft = el.scrollWidth * center.current.x - el.clientWidth / 2;
    el.scrollTop = el.scrollHeight * center.current.y - el.clientHeight / 2;
    center.current = null;
  }, [zoom]);
  const [popup, setPopup] = useState<Popup>(null);
  const [dragging, setDragging] = useState(false);
  const [dropped, setDropped] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [save, setSave] = useState<"default" | "local" | "blocked" | "conflict">(
    initial.blocked ? "blocked" : initial.encoded ? "local" : "default",
  );
  const lastSaved = useRef(initial.encoded);
  const committed = useRef(initial.map);
  const [backedUp, setBackedUp] = useState<TerrainMap>();
  const atRisk = (save === "blocked" || save === "conflict") && map !== backedUp && (initial.encoded !== null || map !== initial.map);
  const loginRisk = owner === null && atRisk;
  const input = useRef<HTMLInputElement>(null);
  const ask = useConfirm();
  const toast = useToast();
  const materialLabel = (id: number) => map.transitions && id <= 1 ? (id === 0 ? "底层" : "上层") : materials[id].label;
  const info = { ...materials[material], label: materialLabel(material) };
  const close = () => {
    setPopup(null);
    setDropped(undefined);
  };
  const failure = (e: unknown) =>
    toast.show({ tone: "error", message: e instanceof Error ? e.message : "操作未完成，请重试。" });

  useEffect(() => {
    const carried = takePreview(owner);
    if (!carried) return;
    if (!initial.encoded) change(carried);
    else
      void ask({
        title: "继续首页试画？",
        message: "此浏览器已有地形草稿。继续试画会替换草稿，可用撤销恢复。",
        confirmLabel: "继续试画",
        cancelLabel: "打开原草稿",
      }).then((ok) => {
        if (ok) change(carried);
      });
  }, [initial, change, ask, owner]);

  // A complete stroke is a single small snapshot. Avoid writing preview-only state
  // or silently overwriting another tab's work.
  useLayoutEffect(() => {
    if (committed.current === map) return;
    committed.current = map;
    const result = saveDraft(slot, lastSaved.current, map);
    lastSaved.current = result.encoded;
    setSave(result.status);
  }, [map, slot]);

  useLayoutEffect(() => {
    const check = (event: StorageEvent) => {
      if (event.key !== null && event.key !== slot) return;
      try {
        if (localStorage.getItem(slot) !== lastSaved.current) setSave("conflict");
      } catch {
        setSave("blocked");
      }
    };
    window.addEventListener("storage", check);
    return () => window.removeEventListener("storage", check);
  }, [slot]);

  // Local drafts can fail on a full disk, in private mode, or if a second tab saved first.
  // A static PNG or playable HTML cannot restore the working map.
  useImperativeHandle(
    canLeaveRef,
    () => async () => {
      if (!atRisk) return true;
      return ask({
        title: "离开地形工坊？",
        message: "本页的修改没有保存。留下来导出可编辑工程或地图 ZIP，就能继续编辑。",
        confirmLabel: "放弃修改并离开",
        cancelLabel: "留下来",
        variant: "danger",
      });
    },
    [ask, atRisk],
  );

  useEffect(() => {
    if (!atRisk) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [atRisk]);

  function pick(id: number) {
    setPanel("ground");
    setMaterial(id);
    setBrush("brush");
    setMode("draw");
  }

  function keys(event: KeyboardEvent<HTMLElement>) {
    if (
      popup ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      (event.target as HTMLElement).matches("input,textarea,select")
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "escape") pick(material);
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (key === "z" || key === "y") {
        event.preventDefault();
        setMode("draw");
        change(event.shiftKey || key === "y" ? "redo" : "undo");
      }
      if (key === "s") {
        event.preventDefault();
        setPopup("export");
      }
    }
  }

  const currentMap = useRef(map);
  currentMap.current = map;
  async function applySheet(file: File) {
    const next = await readTransitions(file, map);
    if (!view.current || currentMap.current !== map) throw Error("地图已变化，请重新选择图集。");
    change(next);
    pick(1);
    toast.show({ tone: "success", message: "图集已应用。选择底层和上层即可绘制，也可以撤销。" });
  }
  function resetSheet() {
    const { transitions: _unused, ...rest } = map;
    change({ ...rest, textures: map.textures.map((tex, i) => i <= 1 ? null : tex) });
    pick(1);
  }
  function applyTexture(image: Pixels | null) {
    const textures = [...map.textures];
    textures[material] = image;
    change({ ...map, textures, transitions: material <= 1 ? undefined : map.transitions });
    setPanel("ground");
    close();
    setMode("draw");
  }

  async function openFile(file: File) {
    if (busy) return;
    if (!/\.(zip|json)$/i.test(file.name)) {
      setDropped(file);
      setPopup("texture");
      return;
    }
    setBusy(true);
    try {
      const incoming = await readMapFile(file);
      if (!view.current) return;
      change(incoming);
      setPanel("ground");
      setMode("draw");
      setZoom(1);
      toast.show({ tone: "success", message: "工程已打开，可撤销回上一张地图。" });
    } catch (e) {
      failure(e);
    } finally {
      setBusy(false);
    }
  }

  function browse(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void openFile(file);
  }

  function drop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void openFile(file);
  }

  async function putOnCanvas() {
    if (!context?.addImages) return;
    setBusy(true);
    try {
      const blob = await canvasToBlob(renderMap(map, atlases));
      if (!view.current) return;
      context.addImages([new File([blob], "terrain.png", { type: "image/png" })]);
      if (atRisk) toast.show({ tone: "info", message: "已放进画布。地形草稿尚未保存，请导出工程再返回。" });
      else onBack();
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="terrain-studio"
      onKeyDown={keys}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.stopPropagation();
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={drop}
    >
      <div className="tr-bar">
        <div className="tr-title">
          <h2>地形画板</h2>
          <button type="button" className="tr-dim" onClick={() => setPopup("size")} title="调整行列和每格像素">
            {map.width} × {map.height} 格 · {map.size} px <Icon name="settings" size={15} />
          </button>
        </div>
        <div className="tr-actions">
          {save === "local" && (
            <span className="tr-saved">
              <Icon name="check" size={14} />
              已存本机
            </span>
          )}
          <input ref={input} type="file" hidden accept=".json,.zip,.png,.jpg,.jpeg,.webp" onChange={browse} />
          <Button onClick={() => input.current?.click()} disabled={busy} title="打开已导出的 ZIP、terrain.json 或导入纹理">
            <Icon name="folder" size={16} />
            打开工程
          </Button>
          {context?.addImages && (
            <Button onClick={() => void putOnCanvas()} disabled={busy}>
              <Icon name="image" size={16} />
              放进画布
            </Button>
          )}
          <Button variant="primary" onClick={() => setPopup("export")} disabled={busy}>
            <Icon name="download" size={16} />
            导出地图
          </Button>
        </div>
      </div>
      {(save === "blocked" || save === "conflict") && (
        <div className="tr-caution" role="alert">
          {save === "conflict" ? "另一页已修改这份草稿，本页暂停自动保存。" : "浏览器无法读写本机草稿。"}
          {atRisk ? "离开前请导出可编辑工程或地图 ZIP。" : "请用工程文件保留修改。"}
          {loginRisk && "登录会切换到账号草稿，请先导出再登录。"}
        </div>
      )}
      <div className="tr-layout">
        <section className="tr-stage" aria-label="地图编辑">
          <div className="tr-strip">
            <div className="tr-group" role="group" aria-label="操作模式">
              <button type="button" aria-pressed={mode === "draw"} onClick={() => setMode("draw")}>
                <Icon name="edit" size={15} />
                绘制
              </button>
              {zoom > 1 && (
                <button type="button" aria-pressed={panning} onClick={() => setMode("pan")}>
                  <Icon name="hand" size={15} />
                  平移
                </button>
              )}
              <button type="button" aria-pressed={walking} onClick={() => setMode("walk")}>
                <Icon name="play" size={15} />
                试走
              </button>
            </div>
            <div className="tr-actions tr-history">
              <IconButton aria-label="撤销" title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={() => change("undo")}>
                <Icon name="undo" />
              </IconButton>
              <IconButton aria-label="重做" title="重做 (Ctrl+Y)" disabled={!canRedo} onClick={() => change("redo")}>
                <Icon name="redo" />
              </IconButton>
              <span className="tr-divider" />
              <IconButton aria-label="缩小" title="缩小" disabled={zoom <= 1} onClick={() => magnify(zoom / 2)}>
                <Icon name="zoomOut" />
              </IconButton>
              <button className="tr-link" type="button" onClick={() => magnify(1)} title="适应窗口">
                {zoom === 1 ? "适应" : zoom + "×"}
              </button>
              <IconButton aria-label="放大" title="放大" disabled={zoom >= 4} onClick={() => magnify(zoom * 2)}>
                <Icon name="zoomIn" />
              </IconButton>
            </div>
          </div>
          <div
            ref={view}
            className="tr-viewport"
            data-zoom={zoom}
            data-dragging={dragging}
            data-panning={panning}
            tabIndex={panning ? 0 : undefined}
            onPointerDown={(e) => {
              if (!panning || !e.isPrimary || e.button !== 0) return;
              const el = e.currentTarget;
              el.setPointerCapture(e.pointerId);
              drag.current = { pointer: e.pointerId, left: el.scrollLeft + e.clientX, top: el.scrollTop + e.clientY };
            }}
            onPointerMove={(e) => {
              if (!panning || drag.current?.pointer !== e.pointerId) return;
              e.currentTarget.scrollLeft = drag.current.left - e.clientX;
              e.currentTarget.scrollTop = drag.current.top - e.clientY;
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
          >
            <div
              className="tr-board-wrap"
              inert={panning}
              style={{
                width: zoom * 100 + "%",
                maxWidth: "calc(" + (map.width / map.height) * zoom + " * var(--tr-height))",
              }}
            >
              <TerrainBoard
                map={map}
                atlases={atlases}
                material={material}
                radius={radius}
                brush={brush}
                objectTool={panel === "objects" ? objectTool : undefined}
                walking={walking}
                grid={grid}
                onChange={change}
                onPick={pick}
              />
            </div>
            {dragging && <div className="tr-drop-hint">松开以打开工程或替换{info.label}纹理</div>}
          </div>
          <div className="tr-strip tr-lower">
            <div className="tr-group" role="group" aria-label="拼接方式">
              <button
                type="button"
                aria-pressed={!map.rounded}
                onClick={() => {
                  if (map.rounded) change({ ...map, rounded: false });
                }}
              >
                普通方格
              </button>
              <button
                type="button"
                aria-pressed={map.rounded}
                onClick={() => {
                  if (!map.rounded) change({ ...map, rounded: true });
                }}
              >
                双网格
              </button>
            </div>
            <div className="tr-actions">
              <button
                type="button"
                className="tr-toggle"
                aria-pressed={grid}
                disabled={walking}
                onClick={() => setGrid(!grid)}
              >
                <Icon name="assets" size={16} />
                网格
              </button>
              <button
                type="button"
                className="tr-toggle"
                title="草丛、碎石与水纹，不影响手动摆放的景物"
                aria-pressed={map.scenery}
                onClick={() => change({ ...map, scenery: !map.scenery })}
              >
                <Icon name="layers" size={16} />
                纹理细节
              </button>
              <button
                type="button"
                className="tr-toggle"
                onClick={() => {
                  setMode("draw");
                  change({ ...map, cells: blankMap(map.width, map.height, map.size).cells, scenery: false, decorations: [] });
                }}
              >
                <Icon name="trash" size={15} />
                清空
              </button>
            </div>
          </div>
          <p className="tr-tip" aria-live="polite">
            {panning
              ? "拖动查看放大后的地图。选择「绘制」继续画，或点倍率回到全图。"
              : walking
                ? "点击地图或用方向键、WASD 移动。可踩水、压草和踏雪，试走不设碰撞。"
                : panel === "objects"
                  ? objectHint(objectTool, map.decorations.length)
                : brush === "line"
                  ? "按住并拖动，松手画出笔直的" + info.label + "。"
                : brush === "rectangle"
                  ? "从一角拖到对角，用" + info.label + "铺满矩形。"
                : brush === "pick"
                  ? "点按地图吸取地形，随后即可绘制。"
                  : brush === "fill"
                    ? "点按一片区域，用" + info.label + "填满相连的同类地形。"
                    : "拖动铺设" + info.label + "，用" + materialLabel(0) + "擦除。点「吸取」后可从地图选取地形。"}
          </p>
        </section>
        <aside className="tr-side">
          <div className="tr-group tr-tabs" role="group" aria-label="绘制内容">
            {([["ground", "地形"], ["objects", "景物"], ["templates", "模板"], ["tiles", "图集"]] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={panel === id}
                onClick={() => { setPanel(id); setMode("draw"); }}
              >{label}</button>
            ))}
          </div>
          {panel === "tiles" ? (
            <TransitionPalette map={map} atlases={atlases} apply={applySheet} reset={resetSheet}>
              {AtlasDialog && <Button variant="ai" className="tr-wide" onClick={() => setSheetTask({})}>
                <Icon name="sparkle" size={16} />AI 生成双地形
              </Button>}
            </TransitionPalette>
          ) : panel === "objects" ? (
            <DecorationPalette
              map={map}
              tool={objectTool}
              onTool={(tool) => { setObjectTool(tool); setMode("draw"); }}
              clear={() => change({ ...map, decorations: [] })}
            />
          ) : panel === "templates" ? (
            <TemplatePalette onPick={(next) => { change(next); pick(WATER); setZoom(1); }} />
          ) : (
          <>
          <section>
            <div className="tr-between">
              <h3>地形笔刷</h3>
              <button
                type="button"
                className="tr-link"
                onClick={() => {
                  pick(WATER);
                  change(valley());
                  setZoom(1);
                }}
              >
                恢复示例
              </button>
            </div>
            <div className="tr-materials">
              {materials.map((m, id) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={id === material && brush !== "pick"}
                  onClick={() => pick(id)}
                >
                  <Swatch atlas={atlases[id]} />
                  {materialLabel(id)}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={brush === "pick"}
                onClick={() => {
                  setMode("draw");
                  setBrush(brush === "pick" ? "brush" : "pick");
                }}
              >
                <span className="tr-pick">
                  <Icon name="cursor" size={19} />
                </span>
                吸取
              </button>
            </div>
            <div className="tr-between">
              <span>笔刷大小</span>
              <div className="tr-group" role="group" aria-label="笔刷大小">
                {[0, 1, 2].map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-pressed={radius === n && (brush === "brush" || brush === "line")}
                    onClick={() => {
                      if (brush !== "line") setBrush("brush");
                      setMode("draw");
                      setRadius(n);
                    }}
                  >
                    {2 * n + 1} 格
                  </button>
                ))}
              </div>
            </div>
            <div className="tr-group tr-shapes" role="group" aria-label="绘制方式">
              {([["brush", "自由"], ["line", "直线"], ["rectangle", "矩形"], ["fill", "填充"]] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={brush === id}
                  onClick={() => { setMode("draw"); setBrush(id); }}
                >{label}</button>
              ))}
            </div>
          </section>
          <section>
            <div className="tr-between">
              <h3>{info.label}图集</h3>
              <button
                className="tr-link"
                type="button"
                onClick={() =>
                  void canvasToBlob(atlases[material])
                    .then((blob) => downloadBlob(blob, info.id + ".png"))
                    .catch(failure)
                }
              >
                <Icon name="download" size={14} />
                保存图集
              </button>
            </div>
            <div className="tr-atlas">
              <div className="tr-sheet">
                <Swatch atlas={atlases[material]} full />
              </div>
              <p>
                4 × 4 图集
                <br />
                {map.size * 4} × {map.size * 4} px
                <br />
                {map.textures[material] ? "自定义纹理" : "内置纹理"}
              </p>
            </div>
            {map.transitions && material <= 1 && <p className="tr-note">替换任意一层纹理会改用自动拼接，可撤销。</p>}
            <Button className="tr-wide" onClick={() => setPopup("texture")}>
              <Icon name="upload" size={16} />
              替换纹理
            </Button>
            {generator && (
              <Button className="tr-wide" variant="ai" disabled={loginRisk} onClick={() => setPopup("ai")}>
                <Icon name="sparkle" size={16} />
                AI 生成纹理
              </Button>
            )}
          </section>
          </>
          )}
        </aside>
      </div>
      {sheetTask && AtlasDialog && <Suspense fallback={<span role="status">正在打开图集生成面板…</span>}>
        <AtlasDialog kind="tileset" initialJob={sheetTask.id} onUse={applySheet} onClose={() => setSheetTask(undefined)} />
      </Suspense>}
      {popup && (
        <Suspense
          fallback={
            <Dialog title="正在打开" onClose={close}>
              正在准备工具…
            </Dialog>
          }
        >
          {popup === "size" && (
            <Dimensions
              map={map}
              close={close}
              onApply={(next) => {
                change(next);
                setMode("draw");
                setZoom(1);
                close();
              }}
            />
          )}
          {popup === "export" && (
            <ExportDialog map={map} atlases={atlases} onBackup={() => setBackedUp(map)} onClose={close} />
          )}
          {(popup === "texture" || popup === "ai") && (
            <TextureDialog
              material={material}
              size={map.size}
              initial={map.textures[material]}
              file={dropped}
              generator={loginRisk ? undefined : generator}
              startAi={popup === "ai"}
              onApply={applyTexture}
              onClose={close}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}
