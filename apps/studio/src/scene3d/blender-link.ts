// The site reads a manifest in a user-picked folder. It cannot instruct Blender
// to run code or write to the folder. Only fixed filenames and UUIDs are used.
type Picker = (options: { mode: "read"; id: string }) => Promise<FileSystemDirectoryHandle>;
type LinkObject = { id: string; name: string; file: File };
type Revision = { name: string; revision: number; size: number; sha256: string };

function picker(): Picker | undefined {
  return (window as Window & { showDirectoryPicker?: Picker }).showDirectoryPicker;
}

export function supportsBlenderLink(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && typeof picker() === "function";
}

async function readIndex(dir: FileSystemDirectoryHandle): Promise<[string, Revision][]> {
  let handle: FileSystemFileHandle;
  try {
    handle = await dir.getFileHandle("assetclean-link.json");
  } catch (error) {
    // A newly paired directory can be empty until Blender's first push.
    if ((error as DOMException).name === "NotFoundError") return [];
    throw error;
  }
  const file = await handle.getFile();
  if (file.size > 128 * 1024) throw new Error("同步索引过大，请更换专用目录");
  const data = JSON.parse(await file.text());
  if (
    data?.format !== "assetclean.link/1" ||
    !data.objects ||
    typeof data.objects !== "object" ||
    Array.isArray(data.objects)
  ) {
    throw new Error("同步目录的格式不匹配，请更新 Blender 插件");
  }
  const entries = Object.entries<Revision>(data.objects);
  if (entries.length > 128) throw new Error("同步目录超过 128 个物体，请更换目录");
  for (const [id, entry] of entries) {
    if (
      !/^[0-9a-f]{32}$/.test(id) ||
      typeof entry?.name !== "string" ||
      !entry.name.trim() ||
      entry.name.length > 256 ||
      !Number.isSafeInteger(entry.revision) ||
      entry.revision < 1 ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 20 ||
      entry.size > 32 * 1024 * 1024 ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256)
    ) {
      throw new Error("Blender 物体索引无效，请重新发送");
    }
  }
  return entries;
}

async function verifiedFile(dir: FileSystemDirectoryHandle, id: string, entry: Revision) {
  const file = await (await dir.getFileHandle("assetclean-" + id + ".glb")).getFile();
  const mismatch = "正在等待 " + entry.name + " 的完整模型";
  if (file.size !== entry.size) throw new Error(mismatch);
  const bytes = await file.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, (value) => value.toString(16).padStart(2, "0")).join("") !== entry.sha256) {
    throw new Error(mismatch);
  }
  // Make a stable snapshot even when Blender replaces this file on the next tick.
  return new File([bytes], file.name, { type: "model/gltf-binary" });
}

export async function connectBlenderLink(
  onObject: (data: LinkObject) => Promise<void>,
  onError: (message: string) => void,
): Promise<() => void> {
  if (!supportsBlenderLink()) throw new Error("请用桌面版 Chrome 或 Edge 在 HTTPS 或本机打开");
  const dir = await picker()!.call(window, { mode: "read", id: "assetclean-link" });
  const seen = new Map<string, number>();
  let stopped = false;
  let timer: number;
  let previousError = "";
  function report(error: unknown) {
    if (stopped) return;
    const message =
      error instanceof DOMException
        ? "无法读取 Blender 同步文件，请检查目录权限或重新连接"
        : error instanceof Error
          ? error.message
          : "无法同步 Blender 物体";
    if (previousError !== message) onError(message);
    previousError = message;
  }
  async function poll() {
    try {
      const entries = await readIndex(dir);
      for (const [id, entry] of entries) {
        if (stopped) break;
        if ((seen.get(id) ?? 0) >= entry.revision) continue;
        try {
          const file = await verifiedFile(dir, id, entry);
          if (stopped) break;
          // A rejected edit (e.g. a locked object) must not retry on every poll.
          seen.set(id, entry.revision);
          await onObject({ id, name: entry.name, file });
          previousError = "";
        } catch (error) {
          report(error);
        }
      }
    } catch (error) {
      report(error);
    } finally {
      if (!stopped) timer = window.setTimeout(poll, document.hidden ? 1800 : 450);
    }
  }
  timer = window.setTimeout(poll, 0);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}
