/** 文件夹与 ZIP 都只索引元数据，用户选定模板后才解开它实际引用的文件。 */
export interface SkinInput {
  path: string;
  size: number;
  read(): Promise<Uint8Array>;
}

export const MAX_ENTRIES = 8192;
export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

export class SkinLimitError extends Error {}

export function checkedPath(path: string) {
  if (typeof path !== "string" || path.length > 1024 || /[\\:*?"<>|\x00-\x1f]/.test(path)
    || path.split("/").some((part) => !part || part.length > 255 || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`文件路径不安全或无效：${String(path).slice(0, 160)}`);
  }
  return path;
}

/** 解压后会落在同一个 Windows 路径的文件也不能互相覆盖。 */
export class SkinPaths {
  private files = new Set<string>();
  private dirs = new Set<string>();
  private explicit = new Set<string>();

  add(path: string, directory = false) {
    const key = checkedPath(path).normalize("NFC").toLowerCase();
    const conflict = () => { throw new Error(`重复文件或路径冲突：${path}`); };
    if (this.explicit.has(key) || (!directory && this.dirs.has(key))) conflict();
    this.explicit.add(key);
    for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) {
      const parent = key.slice(0, i);
      if (this.files.has(parent)) conflict();
      this.dirs.add(parent);
    }
    (directory ? this.dirs : this.files).add(key);
  }
}

function checkCount(count: number) {
  if (count > MAX_ENTRIES) throw new SkinLimitError(`文件数量超过 ${MAX_ENTRIES}，请仅选择需要的素材目录。`);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i;
});

export function crc32(data: Uint8Array): number {
  let sum = 0xffffffff;
  for (let i = 0; i < data.length; i++) sum = crcTable[(sum ^ data[i]!) & 255]! ^ (sum >>> 8);
  return (sum ^ 0xffffffff) >>> 0;
}

async function unpack(file: Blob, path: string, size: number, compressed: boolean, crc: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const output = new Uint8Array(size);
  const source = compressed ? file.stream().pipeThrough(new DecompressionStream("deflate-raw")) : file.stream();
  const reader = source.getReader();
  let offset = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new SkinLimitError(`ZIP 解压超出声明的大小：${path}`);
      output.set(value, offset);
      offset += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    signal?.throwIfAborted();
    if (error instanceof SkinLimitError) throw error;
    throw new Error(`ZIP 中的文件损坏：${path}`);
  }
  if (offset !== size || crc32(output) !== crc) throw new Error(`ZIP 文件长度或 CRC 校验失败：${path}`);
  return output;
}

/** 不先用按规范化路径建索引的库，避免重复项、越界名称被覆盖或静默改写。
 * 只接受单卷 ZIP32 的 STORE/DEFLATE，先核对中央目录与本地头，再按需限长读取。
 */
async function zipIndex(file: File, signal?: AbortSignal): Promise<SkinInput[]> {
  if (file.size > MAX_ARCHIVE_BYTES) throw new SkinLimitError("ZIP 超过 256 MiB，请拆分后重新选择。");
  const data = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  const view = new DataView(data.buffer);
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  const bad = () => new Error(`ZIP 已损坏或无法读取：${file.name}。请选择完整的单卷 ZIP 文件。`);
  let end = data.length - 22;
  const min = Math.max(0, end - 65535);
  for (; end >= min; end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === data.length) break;
  }
  if (end < min || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) throw bad();
  const count = u16(end + 10);
  checkCount(count);
  const start = u32(end + 16);
  if (start + u32(end + 12) !== end) throw bad();
  const inputs: SkinInput[] = [];
  const paths = new SkinPaths();
  const spans: Array<[number, number]> = [];
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let at = start;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(at) !== 0x02014b50 || u16(at + 34) !== 0) throw bad();
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const length = u16(at + 28);
    const local = u32(at + 42);
    if ((flags & ~0x080e) || (method !== 0 && method !== 8)) throw new Error("仅支持未加密的标准 ZIP（存储或 Deflate）。");
    if ((u32(at + 38) >>> 28) === 10) throw new Error("请移除 ZIP 里的符号链接。");
    const next = at + 46 + length + u16(at + 30) + u16(at + 32);
    if (next > end || length > 4096 || local + 30 > start || u32(local) !== 0x04034b50) throw bad();
    const name = data.subarray(at + 46, at + 46 + length);
    if (u16(local + 6) !== flags || u16(local + 8) !== method || u16(local + 26) !== length
      || name.some((value, n) => value !== data[local + 30 + n])) throw bad();
    if (!(flags & 8) && (u32(local + 14) !== crc || u32(local + 18) !== packed || u32(local + 22) !== size)) throw bad();
    const offset = local + 30 + length + u16(local + 28);
    if (offset + packed > start || (!method && size !== packed)) throw bad();
    let finish = offset + packed;
    if (flags & 8) {
      // 流式 ZIP 可把 CRC 和长度放在文件数据后，签名是可选的。
      if (finish + 12 > start) throw bad();
      if (u32(finish) === 0x08074b50) finish += 4;
      if (finish + 12 > start || u32(finish) !== crc || u32(finish + 4) !== packed || u32(finish + 8) !== size) throw bad();
      finish += 12;
    }
    spans.push([local, finish]);
    let path: string;
    try {
      try { path = utf8.decode(name); }
      catch (error) {
        if (flags & 0x800) throw error;
        // 部分简体中文 Windows 压缩工具没有设置 UTF-8 标志。
        path = new TextDecoder("gb18030", { fatal: true }).decode(name);
      }
    }
    catch { throw new Error("ZIP 文件名无法读取，请用 UTF-8 文件名重新压缩。"); }
    const directory = path.endsWith("/");
    paths.add(directory ? path.slice(0, -1) : path, directory);
    total += size;
    if (total > MAX_ARCHIVE_BYTES) throw new SkinLimitError("ZIP 解压后超过 256 MiB，请移除 PSD 或拆分素材。");
    if (directory && size) throw bad();
    if (!directory) inputs.push({
      path, size, read: () => unpack(file.slice(offset, offset + packed), path, size, method === 8, crc, signal),
    });
    at = next;
  }
  if (at !== end) throw bad();
  spans.sort(([a], [b]) => a - b);
  for (let i = 1; i < spans.length; i++) if (spans[i]![0] < spans[i - 1]![1]) throw bad();
  return inputs;
}

type LocalInput = { file: File; path: string };

/** Creator 工程的 library、temp 和依赖目录可能有数万项，目录导入时无需逐项读取。 */
function creatorRoots(names: string[]) {
  return names.includes("assets") && names.some((name) => name === "package.json" || name === "project.json")
    && !names.includes("template.json") && !names.includes("skin-project.json");
}

const inCreatorRoot = (name: string) => name === "assets" || name === "package.json" || name === "project.json";

export async function indexSkinFiles(files: LocalInput[], signal?: AbortSignal): Promise<SkinInput[]> {
  signal?.throwIfAborted();
  if (files.length === 1 && /\.zip$/i.test(files[0]!.file.name)) return zipIndex(files[0]!.file, signal);
  if (files.some(({ path }) => !path.includes("/") && /\.zip$/i.test(path))) {
    throw new Error("请单独打开一个 ZIP，不能与其他文件或目录混选。");
  }
  const paths = new SkinPaths();
  // 选择文件夹时去掉用户选中的外层目录，保留其中的每一级子路径。
  const root = files[0]?.path.split("/")[0] + "/";
  const strip = files.every(({ path }) => path.startsWith(root));
  if (strip) {
    const names = files.map(({ path }) => path.slice(root.length).split("/", 1)[0]!);
    if (creatorRoots(names)) files = files.filter((_, i) => inCreatorRoot(names[i]!));
  }
  checkCount(files.length);
  return files.map(({ file, path }) => {
    paths.add(path);
    return { path: strip ? path.slice(root.length) : path, size: file.size, read: async () => {
      signal?.throwIfAborted();
      const bytes = new Uint8Array(await file.arrayBuffer());
      signal?.throwIfAborted();
      return bytes;
    } };
  });
}

export function pickedFiles(files: File[]): LocalInput[] {
  return files.map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

export async function droppedFiles(transfer: DataTransfer, signal?: AbortSignal): Promise<LocalInput[]> {
  const entries = Array.from(transfer.items ?? [], (item) => item.webkitGetAsEntry?.());
  if (!entries.some((entry) => entry?.isDirectory)) return pickedFiles(Array.from(transfer.files));
  const files: LocalInput[] = [];
  let count = 0;
  async function collect(entry: FileSystemEntry, top = false) {
    signal?.throwIfAborted();
    checkCount(++count);
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      files.push({ file, path: entry.fullPath.replace(/^\//, "") });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const children: FileSystemEntry[] = [];
    for (;;) {
      signal?.throwIfAborted();
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      checkCount(count + children.length + batch.length);
      children.push(...batch);
    }
    const creator = top && creatorRoots(children.map((child) => child.name));
    for (const child of children) if (!creator || inCreatorRoot(child.name)) await collect(child);
  }
  for (const entry of entries) if (entry) await collect(entry, true);
  return files;
}
