function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法生成星港贴图")), "image/png"));
}

export async function voyagePng(canvases: HTMLCanvasElement[], signal?: AbortSignal): Promise<Blob[]> {
  signal?.throwIfAborted();
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return Promise.all(canvases.map(png));
  }
  let worker: Worker | undefined;
  let timer: number | undefined;
  let abort: (() => void) | undefined;
  const owned: ImageBitmap[] = [];
  try {
    const encoder = new Worker(new URL("./voyage-png-worker.ts", import.meta.url), { type: "module" });
    worker = encoder;
    return await new Promise<Blob[]>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      timer = window.setTimeout(reject, 5000);
      encoder.onerror = event => { event.preventDefault(); reject(); };
      encoder.onmessageerror = reject;
      encoder.onmessage = ({ data }) => data ? resolve(data) : reject();
      Promise.all(canvases.map(async canvas => {
        const bitmap = await createImageBitmap(canvas);
        if (worker) owned.push(bitmap);
        else bitmap.close();
        return bitmap;
      })).then(bitmaps => {
        if (!worker) return;
        worker.postMessage(bitmaps, bitmaps);
        owned.length = 0;
      }).catch(reject);
    });
  } catch {
    signal?.throwIfAborted();
    // 旧浏览器或脚本请求中断时，仍可用原画布完成本地创建。
    return Promise.all(canvases.map(png));
  } finally {
    window.clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    worker?.terminate();
    worker = undefined;
    for (const bitmap of owned) bitmap.close();
  }
}
