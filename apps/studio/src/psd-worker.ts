import { convertPsdBytes, type ConvertResult } from "@cocos-ui-studio/psd-import";

type PsdWorkerRequest = {
  id: number;
  buffer: ArrayBuffer;
  name: string;
  deferPngEncode?: boolean;
};

type PsdWorkerResponse =
  | { id: number; ok: true; result: ConvertResult }
  | { id: number; ok: false; error: string };

self.addEventListener("message", (event: MessageEvent<PsdWorkerRequest>) => {
  const { id, buffer, name, deferPngEncode } = event.data;
  void convertPsdBytes(buffer, { name, deferPngEncode: Boolean(deferPngEncode) })
    .then((result) => {
      const transfers: ArrayBuffer[] = [];
      const seen = new Set<ArrayBuffer>();
      const pushTransfer = (bytes: Uint8Array) => {
        if (bytes.buffer instanceof ArrayBuffer && !seen.has(bytes.buffer)) {
          seen.add(bytes.buffer);
          transfers.push(bytes.buffer);
        }
      };
      for (const file of result.files) {
        pushTransfer(file.bytes);
      }
      if (result.pendingPngs) {
        for (const pending of result.pendingPngs) {
          pushTransfer(pending.data);
        }
      }
      const response: PsdWorkerResponse = { id, ok: true, result };
      self.postMessage(response, { transfer: transfers });
    })
    .catch((err: unknown) => {
      const response: PsdWorkerResponse = {
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(response);
    });
});
