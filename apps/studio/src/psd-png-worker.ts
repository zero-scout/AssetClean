// 直接引用纯算法子模块，避免经由 @cocos-ui-studio/psd-import 入口把 ~290 KB 的 ag-psd 打进 PNG Worker
import { sha256Hex } from "../../../packages/psd-import/src/hash";
import { encodePngFast } from "../../../packages/psd-import/src/png";

export type PngWorkerRequest = {
  id: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
};

export type PngWorkerResponse =
  | { id: number; ok: true; png: ArrayBuffer; hash: string }
  | { id: number; ok: false; error: string };

self.addEventListener("message", (event: MessageEvent<PngWorkerRequest>) => {
  const { id, width, height, buffer } = event.data;
  void (async () => {
    try {
      const data = new Uint8Array(buffer);
      const pngBytes = await encodePngFast({ width, height, data });
      const hash = await sha256Hex(pngBytes);
      const pngBuffer =
        pngBytes.byteOffset === 0 &&
        pngBytes.byteLength === pngBytes.buffer.byteLength &&
        pngBytes.buffer instanceof ArrayBuffer
          ? pngBytes.buffer
          : (pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength) as ArrayBuffer);
      const response: PngWorkerResponse = { id, ok: true, png: pngBuffer, hash };
      self.postMessage(response, { transfer: [pngBuffer] });
    } catch (err: unknown) {
      const response: PngWorkerResponse = {
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(response);
    }
  })();
});
