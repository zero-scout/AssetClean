import { useEffect, useMemo, useState } from "react";
import { fetchAiJob, type AiJob, type AiQuota } from "../../account/api";
import { createId, createNode, findNode, type StudioAsset, type UiNode } from "../../model";
import { Icon } from "../../ui/Icon";
import { costOf, problemText } from "./common";
import type { AiContext } from "./context";
import { createAiLayers, LAYER_PARTS, readLayerItems, type LayerItem, type LayerPart } from "./client";
import { assetBlob, cropRegions, imageSizeOf, prepareUpload } from "./images";
import { useAiJobs, useAiRun } from "./jobs";
import { addLayerGroup, newAsset, uniqueNames } from "./nodes";
import { registerAiPanelCache } from "./cache-registry";
import { AiFoot, costLabel, FailCard, Note, RecentJobs, useImageSource, useReveal, WorkingCard } from "./ui";

/* ==========================================================================
   AI 拆图层：一张效果图 → 看图模型给出每个元素的名字、类型和框 → 在浏览器里按框从原图裁切成多个图片节点，
   放进以原图命名的新分组，位置和尺寸与原图上的位置对应；整个操作是一个撤销步骤。
   ========================================================================== */

const isLayers = (job: AiJob) => job.kind === "layers";
const TYPE_LABEL = Object.fromEntries(LAYER_PARTS.map((part) => [part.id, part.label])) as Record<string, string>;

type Meta = { name: string; nodeId?: string; fromUpload: boolean; parts: LayerPart[] };

/** 准备好的图片 data URL。放在模块里，关闭再打开面板时还能接着提交。 */
let layerImage = "";
registerAiPanelCache(() => {
  layerImage = "";
});

type Row = LayerItem & { on: boolean };

export default function Layers({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const { source, picker } = useImageSource(ctx, "效果图");
  const [parts, setParts] = useState<LayerPart[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [hideOrigin, setHideOrigin] = useState(true);
  const [loaded, setLoaded] = useState<AiJob | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const api = useAiJobs(userId);
  const run = useAiRun<Meta>({
    userId,
    storeKey: "ai-layers",
    scope: ctx.project.root.id,
    api,
    submit: async (item) => {
      if (!layerImage) throw new Error("关闭面板时图片没有保存下来，请重新提交。");
      return createAiLayers(layerImage, item.meta.parts);
    },
  });

  const workRef = useReveal<HTMLDivElement>(run.busy);
  const cost = costOf(quota, "layers");
  const current = run.items[0];
  // 要显示结果的任务：从最近任务里载入的，或者这次提交的
  const resultJob = loaded ?? (current?.phase === "done" ? current.job ?? null : null);
  const items = useMemo(() => (resultJob ? readLayerItems(resultJob.result) : []), [resultJob]);
  const resultId = resultJob?.id ?? null;
  useEffect(() => {
    setRows(items.map((item) => ({ ...item, on: true })));
    // 只在换了一个结果时重置勾选和名字
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultId]);

  // 原图：这次提交时用的画布节点还在就用它；否则用当前选中的 / 上传的图
  const origin = useMemo(() => {
    const fromRun = !loaded && current?.meta.nodeId ? findNode(ctx.project.root, current.meta.nodeId) : undefined;
    const asset = fromRun?.assetId ? ctx.project.assets.find((entry) => entry.id === fromRun.assetId) : undefined;
    if (fromRun && asset) {
      return { kind: "node" as const, nodeId: fromRun.id, name: fromRun.name, frame: fromRun.frame, previewUrl: asset.previewUrl ?? "", width: asset.width ?? fromRun.frame.width, height: asset.height ?? fromRun.frame.height, getBlob: () => assetBlob(asset) };
    }
    if (!source) return null;
    const node = source.nodeId ? findNode(ctx.project.root, source.nodeId) : undefined;
    return { kind: source.kind, nodeId: source.nodeId, name: source.name, frame: node?.frame, previewUrl: source.previewUrl, width: source.width, height: source.height, getBlob: source.getBlob };
  }, [ctx.project, current, loaded, source]);

  const begin = async () => {
    if (!source) return;
    setPreparing(true);
    setMessage(null);
    setLoaded(null);
    try {
      layerImage = await prepareUpload(await source.getBlob());
      run.start([{ key: `${Date.now()}`, meta: { name: source.name, nodeId: source.nodeId, fromUpload: source.kind === "upload", parts } }]);
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能准备图片，请稍后再试。") });
    } finally {
      setPreparing(false);
    }
  };

  const reload = async (job: AiJob) => {
    setMessage(null);
    try {
      const full = job.result !== undefined && job.result !== null ? job : (await fetchAiJob(job.id)).job;
      if (full.status !== "done") {
        setMessage({ tone: "err", text: full.status === "failed" ? "这个任务没有成功，没有结果可以载入。" : "这个任务还没有完成。" });
        return;
      }
      if (readLayerItems(full.result).length === 0) {
        setMessage({ tone: "err", text: "这个任务里没有可以拆出的图层。" });
        return;
      }
      setLoaded(full);
      setMessage({ tone: "ok", text: "已载入这次的检测框。请先在画布上选中、或上传当时用的那张图，再点“生成图层”。" });
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能读取这个任务的结果，请稍后再试。") });
    }
  };

  const chosenCount = rows.filter((row) => row.on).length;

  const generate = async () => {
    if (!origin || chosenCount === 0 || generating) return;
    setGenerating(true);
    setMessage(null);
    try {
      const blob = await origin.getBlob();
      const size = await imageSizeOf(blob);
      // 叠放顺序：背景在最下面，其余大的在下、小的在上（小件压在大件上才看得见）
      const area = (row: Row) => (row.box[2] - row.box[0]) * (row.box[3] - row.box[1]);
      const chosen = rows.filter((row) => row.on).sort((a, b) => (a.type === "background" ? 0 : 1) - (b.type === "background" ? 0 : 1) || area(b) - area(a));
      const names = uniqueNames(chosen.map((row) => row.name.trim() || TYPE_LABEL[row.type] || "图层"));
      // 在原图上的位置（归一化到 0..1000）→ 像素区域；原图节点在画布上的矩形 → 图层节点的矩形
      const regions = chosen.map((row) => {
        const [ymin, xmin, ymax, xmax] = row.box;
        const x0 = Math.min(size.width - 1, Math.max(0, Math.round((xmin / 1000) * size.width)));
        const y0 = Math.min(size.height - 1, Math.max(0, Math.round((ymin / 1000) * size.height)));
        const x1 = Math.min(size.width, Math.max(x0 + 1, Math.round((xmax / 1000) * size.width)));
        const y1 = Math.min(size.height, Math.max(y0 + 1, Math.round((ymax / 1000) * size.height)));
        return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      });
      const crops = await cropRegions(blob, regions);

      // 原图是上传的：先把它按“添加图片”的规则放进画布（居中，最大占画布的 80%）
      let frame = origin.frame;
      let upload: { node: UiNode; asset: StudioAsset } | undefined;
      if (!frame || !origin.nodeId) {
        const { width: canvasWidth, height: canvasHeight } = ctx.project.canvas;
        const scale = Math.min(1, (canvasWidth * 0.8) / size.width, (canvasHeight * 0.8) / size.height);
        const width = Math.max(1, Math.round(size.width * scale));
        const height = Math.max(1, Math.round(size.height * scale));
        frame = { x: Math.round((canvasWidth - width) / 2), y: Math.round((canvasHeight - height) / 2), width, height };
        const ext = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
        const asset = newAsset(createId("asset"), `${origin.name}.${ext}`, blob, URL.createObjectURL(blob), size.width, size.height);
        upload = { asset, node: { ...createNode("image"), name: origin.name, assetId: asset.id, frame } };
      }
      const base = frame!;
      const layers = chosen.map((row, index) => {
        const [ymin, xmin, ymax, xmax] = row.box;
        const x = Math.round(base.x + (xmin / 1000) * base.width);
        const y = Math.round(base.y + (ymin / 1000) * base.height);
        const width = Math.max(1, Math.round(base.x + (xmax / 1000) * base.width) - x);
        const height = Math.max(1, Math.round(base.y + (ymax / 1000) * base.height) - y);
        const id = createId("asset");
        const crop = crops[index]!;
        return { nodeId: createId("node"), name: names[index]!, asset: newAsset(id, `${names[index]}.png`, crop, URL.createObjectURL(crop), regions[index]!.width, regions[index]!.height), frame: { x, y, width, height } };
      });
      const groupId = createId("node");
      ctx.commit((project) => addLayerGroup(project, { groupId, groupName: origin.name, frame: base, layers, originId: origin.nodeId, upload, hideOrigin }));
      ctx.select([groupId]);
      setMessage({ tone: "ok", text: `已生成 ${layers.length} 个图层，放在分组“${origin.name}”里，位置和原图对应。按 Ctrl+Z 可以一次退回。` });
    } catch (failure) {
      setMessage({ tone: "err", text: problemText(failure, "没能生成图层，请稍后再试。") });
    } finally {
      setGenerating(false);
    }
  };

  const togglePart = (id: LayerPart) => setParts((value) => (value.includes(id) ? value.filter((item) => item !== id) : [...value, id]));
  const setRow = (index: number, patch: Partial<Row>) => setRows((value) => value.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const stageRatio = origin && origin.height > 0 ? origin.width / origin.height : 1;
  const showResult = rows.length > 0;
  const needOrigin = showResult && !origin;

  return (
    <>
      <div className="aigc-body aig-body">
        <p className="tool-lead">只有一张效果图也能用：把它拆成按钮、文字、图标、面板、背景几层，裁成图片节点，位置不变。</p>
        <div className="aig-stack">
          {picker}
          <div className="fld">
            <span className="fld-label">要拆出来的<small>不选就是全部类型</small></span>
            <div className="chip-pick">
              {LAYER_PARTS.map((part) => {
                const on = parts.includes(part.id);
                return <button key={part.id} className={on ? "on" : ""} aria-pressed={on} onClick={() => togglePart(part.id)}>{on && <Icon name="check" size={12} />}{part.label}</button>;
              })}
            </div>
          </div>
          <Note note={message} />
          <div ref={workRef}>
            {current && current.phase !== "done" && !loaded && (
              current.phase === "failed"
                ? <FailCard title="拆分没有成功" message={current.message ?? "服务暂时没能完成这次拆分。"} onRetry={() => run.retry(current.key)} />
                : <WorkingCard title="拆分中，通常需要 1 到 2 分钟" slow={current.slow} onWait={() => current.job && api.extend(current.job.id)} prompt={current.meta.name} detail="可以先关闭面板，完成后再打开就能看到结果。" />
            )}
          </div>
          {resultJob && !showResult && <p className="aig-info">没有识别到可以拆出的图层，可以换一张图，或者把类型都取消勾选再试。</p>}
          {showResult && (
            <div className="aig-stack">
              {origin ? (
                <div className="aig-stage checker" style={{ aspectRatio: String(stageRatio), width: `min(100%, ${Math.round(280 * stageRatio)}px)`, margin: "0 auto" }}>
                  {origin.previewUrl && <img src={origin.previewUrl} alt="效果图" />}
                  {rows.map((row, index) => {
                    const [ymin, xmin, ymax, xmax] = row.box;
                    return (
                      <button
                        key={index}
                        className={`aig-box ${row.on ? "on" : "off"}`}
                        style={{ left: `${xmin / 10}%`, top: `${ymin / 10}%`, width: `${(xmax - xmin) / 10}%`, height: `${(ymax - ymin) / 10}%` }}
                        onClick={() => setRow(index, { on: !row.on })}
                        aria-pressed={row.on}
                        title={`${row.name}（${TYPE_LABEL[row.type] ?? row.type}）`}
                      >
                        <span>{row.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="aig-info">要把拆出的图层放回画布，请先在画布上选中、或上传当时用的那张图。</p>
              )}
              {loaded && origin && <span className="aig-fineprint">框是按比例画的：选的图和当时用的不是同一张时，位置会对不上。</span>}
              <div className="fld">
                <span className="fld-label">检测到 {rows.length} 个图层<small>已选 {chosenCount} 个</small></span>
                <div className="aig-actions">
                  <button className="btn btn-ghost btn-sm" onClick={() => setRows((value) => value.map((row) => ({ ...row, on: true })))}>全选</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setRows((value) => value.map((row) => ({ ...row, on: false })))}>全不选</button>
                </div>
                <ul className="aig-list">
                  {rows.map((row, index) => (
                    <li key={index} className="aig-layer">
                      <input type="checkbox" checked={row.on} aria-label={`选择 ${row.name}`} onChange={() => setRow(index, { on: !row.on })} />
                      <input className="fld-input" value={row.name} aria-label="图层名称" spellCheck={false} onChange={(event) => setRow(index, { name: event.target.value })} />
                      <em className="aig-tag">{TYPE_LABEL[row.type] ?? row.type}</em>
                    </li>
                  ))}
                </ul>
              </div>
              <label className="aig-check"><input type="checkbox" checked={hideOrigin} onChange={(event) => setHideOrigin(event.target.checked)} />隐藏原图（原图本身不会改动）</label>
              <div className="aig-actions">
                <button className="btn btn-primary btn-sm" disabled={needOrigin || chosenCount === 0 || generating} onClick={() => void generate()}>
                  <Icon name="layers" size={14} />{generating ? "正在生成…" : `生成图层（${chosenCount} 个）`}
                </button>
                <span className="aig-fineprint">在浏览器里从原图裁切，不再消耗点数。</span>
              </div>
            </div>
          )}
        </div>
        <RecentJobs jobs={api.jobs} filter={isLayers} onPick={(job) => void reload(job)} hint="点击重新载入检测框" />
      </div>
      <AiFoot
        quota={quota}
        points={cost}
        action={
          <button className="btn btn-primary btn-sm" disabled={!source || preparing || run.busy} onClick={() => void begin()}>
            <Icon name="layers" size={14} />{preparing ? "正在准备…" : run.busy ? "拆分中…" : costLabel("开始拆分", cost)}
          </button>
        }
      />
    </>
  );
}
