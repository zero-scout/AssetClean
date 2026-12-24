import { convertPsdBytes, safeName, stableId, type ConvertResult, type ConvertStats } from "@cocos-ui-studio/psd-import";
import type { PsdImportResult, StudioAsset, StudioProject, UiNode } from "./model";
import { assetPath, createProject, safeFileStem } from "./model";
import { enqueuePendingPngs } from "./pending-png";

let workerSeq = 0;

/**
 * 浏览器环境优先在专用 Web Worker 中解析大型 PSD（避免阻塞渲染主线程，见 AUDIT-P2-19），
 * 启用 deferPngEncode 跳过同步单线程 PNG 压缩并零拷贝 Transfer 原始 RGBA 与输入 ArrayBuffer；
 * Worker 不可用或异步启动失败时自动平滑回退到主线程标准 convertPsdBytes。
 */
async function convertPsdOffThread(
  readBuffer: () => Promise<ArrayBuffer>,
  name: string,
  deferPngEncode: boolean,
): Promise<ConvertResult> {
  const buffer = await readBuffer();
  if (typeof Worker === "undefined") {
    return convertPsdBytes(buffer, { name });
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL("./psd-worker.ts", import.meta.url), { type: "module" });
  } catch {
    return convertPsdBytes(buffer, { name });
  }
  const id = ++workerSeq;
  try {
    return await new Promise<ConvertResult>((resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        worker.terminate();
      };
      const onMessage = (event: MessageEvent<{ id: number; ok: boolean; result?: ConvertResult; error?: string }>) => {
        const data = event.data;
        if (!data || data.id !== id) return;
        cleanup();
        if (data.ok && data.result) resolve(data.result);
        else reject(new Error(data.error || "PSD 解析失败"));
      };
      const onError = (event: ErrorEvent) => {
        cleanup();
        const err = new Error(event.message || "PSD 解析 Worker 异常退出");
        err.name = "WorkerBootError";
        reject(err);
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage({ id, buffer, name, deferPngEncode }, [buffer]);
    });
  } catch (err) {
    if (err instanceof Error && err.name === "WorkerBootError") {
      return convertPsdBytes(await readBuffer(), { name });
    }
    throw err;
  }
}

/**
 * PSD 转换与命令行 psd2package 共用 @cocos-ui-studio/psd-import：
 * 同一份 PSD 在浏览器和命令行得到同样的节点 id 和资源文件名，Cocos 端据此更新同一个 Prefab。
 */
export async function importPsd(file: File): Promise<PsdImportResult & { stats: ConvertStats }> {
  const name = safeName(safeFileStem(file.name)) || "ui-project";
  const result = await convertPsdOffThread(() => file.arrayBuffer(), name, true);
  const blobs = new Map(
    result.files.map((item) => [item.relativePath, new Blob([item.bytes as Uint8Array<ArrayBuffer>], { type: item.mimeType })]),
  );
  const canPreview = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const assets: StudioAsset[] = result.project.assets.map((asset) => {
    const blob = blobs.get(asset.relativePath);
    const textureBlob = asset.texturePath ? blobs.get(asset.texturePath) : undefined;
    const preview = asset.kind === "bitmap-font" ? textureBlob : blob;
    return {
      ...asset,
      ...(blob ? { blob } : {}),
      ...(textureBlob ? { textureBlob } : {}),
      ...(canPreview && preview ? { previewUrl: URL.createObjectURL(preview) } : {}),
    };
  });
  if (result.pendingPngs && result.pendingPngs.length > 0) {
    enqueuePendingPngs(assets, result.pendingPngs);
  }
  const project: StudioProject = { ...result.project, assets };
  return { project, warnings: result.warnings, stats: result.stats };
}

export async function importPng(file: File): Promise<PsdImportResult> {
  const { width, height } = await readImageDimensions(file);
  const name = safeFileStem(file.name);
  const project = createProject(name, width, height);
  const relativePath = assetPath(file.name, "png");
  const asset: StudioAsset = {
    id: stableId("a", relativePath),
    fileName: file.name,
    relativePath,
    mimeType: file.type || "image/png",
    width,
    height,
    source: "png",
    blob: file,
    previewUrl: URL.createObjectURL(file),
  };
  const node: UiNode = {
    id: stableId("n", `/${name}`),
    name: name || "Background",
    kind: "image",
    frame: { x: 0, y: 0, width, height },
    visible: true,
    opacity: 1,
    source: "png",
    assetId: asset.id,
    children: [],
  };
  project.assets = [asset];
  project.root.children = [node];
  return { project, warnings: ["PNG 没有原始图层：已作为背景图片导入，可继续新增或标记节点。"] };
}

function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("无法读取 PNG 尺寸，请确认文件未损坏。"));
    };
    image.src = url;
  });
}
