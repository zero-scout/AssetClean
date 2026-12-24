import { sha256Hex } from "../engines/hash";

type HashWorkerRequest = {
  id: number;
  buffer: ArrayBuffer;
};

type HashWorkerResponse =
  | { id: number; ok: true; hash: string }
  | { id: number; ok: false; error: string };

self.addEventListener("message", (event: MessageEvent<HashWorkerRequest>) => {
  const { id, buffer } = event.data;
  try {
    const hash = sha256Hex(new Uint8Array(buffer));
    const response: HashWorkerResponse = { id, ok: true, hash };
    self.postMessage(response);
  } catch (err: unknown) {
    const response: HashWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
});
