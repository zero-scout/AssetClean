import { afterEach, expect, it, vi } from "vitest";
import { loadSheet } from "../src/workbench/voyageSheets";
import { voyagePng } from "../src/workbench/voyagePng";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(["success", "timeout", "unsupported", "transfer", "decode", "late", "abort", "null"])("示例贴图保持顺序，编码结束或超时后释放 Worker · %s", async mode => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("OffscreenCanvas", class {});
  const output = [new Blob(["sky"]), new Blob(["coin"])];
  const canvases = output.map(blob => ({
    toBlob: vi.fn((done: BlobCallback) => done(blob)),
  })) as unknown as HTMLCanvasElement[];
  const terminate = vi.fn();
  const transfer = vi.fn();
  const close = vi.fn();
  const controller = new AbortController();
  vi.stubGlobal("createImageBitmap", async (canvas: HTMLCanvasElement) => {
    const index = canvases.indexOf(canvas);
    if (index && mode === "decode") throw new Error("无位图");
    if (index && (mode === "late" || mode === "abort")) await new Promise(done => setTimeout(done, 5100));
    return { index, close };
  });
  vi.stubGlobal("Worker", mode === "unsupported" ? undefined : class {
    terminate = terminate;
    onmessage?: (event: { data: Blob[] | null }) => void;
    postMessage(data: { index: number }[], transfers: unknown[]) {
      transfer(data.map(b => b.index), data === transfers);
      if (mode === "transfer") throw new Error("传输失败");
      if (mode === "null") this.onmessage?.({ data: null });
      if (mode === "success") this.onmessage?.({ data: output });
    }
  });
  const result = voyagePng(canvases, controller.signal);
  if (mode === "abort") {
    const cancelled = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await cancelled;
    await vi.advanceTimersByTimeAsync(5200);
    expect(close).toHaveBeenCalledTimes(2);
    expect(transfer).not.toHaveBeenCalled();
    expect(terminate).toHaveBeenCalledOnce();
    expect(canvases[0]!.toBlob).not.toHaveBeenCalled();
    return;
  }
  await vi.advanceTimersByTimeAsync(5200);
  const blobs = await result;
  expect(blobs[0]).toBe(output[0]);
  expect(blobs[1]).toBe(output[1]);
  if (["unsupported","decode","late"].includes(mode)) expect(transfer).not.toHaveBeenCalled();
  else expect(transfer).toHaveBeenCalledWith([0, 1], true);
  expect(close).toHaveBeenCalledTimes(mode === "decode" ? 1 : ["late","transfer"].includes(mode) ? 2 : 0);
  expect(terminate).toHaveBeenCalledTimes(mode === "unsupported" ? 0 : 1);
  expect(canvases[0]!.toBlob).toHaveBeenCalledTimes(mode === "success" ? 0 : 1);
  expect(vi.getTimerCount()).toBe(0);
});

it("素材传输中断后只重试一次，解码完成即释放临时 URL", async () => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("Image", class { async decode() {} });
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("connection reset"))
    .mockResolvedValueOnce(new Response(new Blob(["image"])));
  vi.stubGlobal("fetch", fetch);
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const image = await loadSheet("sunny");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledWith(image.src);
});

it("资源缺失不重试，服务暂时不可用只重试一次", async () => {
  vi.stubGlobal("window", globalThis);
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await expect(loadSheet("missing")).rejects.toThrow("星港素材");
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(loadSheet("sunny")).rejects.toThrow("星港素材");
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("取消会停止悬挂的传输，不再重试，未取消时也有时限", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  const fetch = vi.fn((_url: string, { signal }: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const first = loadSheet("sunny", controller.signal);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch).toHaveBeenCalledTimes(1);
  const stalled = expect(loadSheet("sunny", new AbortController().signal, 12000)).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(24000);
  await stalled;
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});
