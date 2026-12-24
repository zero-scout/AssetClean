export type WebGameFrame = {
  device: "desktop" | "landscape" | "portrait";
  action: "open" | "key" | "click" | "touch" | "wait" | "observe";
  sequence: number;
  elapsedMs: number;
  jpeg: string;
};

// A single brokered JPEG may be delivered to the paired browser. It is never a
// scene object, a persisted project field, a command, an MCP result or a URL.
export function readPlayFrame(value: unknown): WebGameFrame | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { device, action, elapsedMs, sequence, jpeg } = value as WebGameFrame;
  if (!["desktop", "landscape", "portrait"].includes(device)) return;
  if (!["open", "key", "click", "touch", "wait", "observe"].includes(action)) return;
  if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > 1_000_000) return;
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || elapsedMs > 2_000_002_000) return;
  if (
    typeof jpeg !== "string" ||
    jpeg.length > 450_000 ||
    jpeg.length < 8 ||
    !/^\/9j\/[a-zA-Z0-9+/]*={0,2}$/.test(jpeg)
  )
    return;
  const decoded = Buffer.from(jpeg, "base64");
  if (decoded.at(-2) !== 255 || decoded.at(-1) !== 217 || decoded.toString("base64") !== jpeg) return;
  return { device, action, sequence, elapsedMs, jpeg };
}
