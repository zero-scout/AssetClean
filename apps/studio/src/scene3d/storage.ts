import { createStore, get, getMany, keys, set, setMany, type UseStore } from "idb-keyval";
import { checkGlb, maxFileSize } from "./assets";
import { validate, type SceneDoc } from "./model";
import { byHash, modelCredit } from "../../../../packages/game-kit";

const key = (hash: string) => "asset-" + hash;
export type ProjectInfo = { slot: number; title: string; count: number; updated: number };
export function sceneStorage(owner: number | null, signal: AbortSignal) {
  // Never guess ownership of the old, shared "assetclean-game" database.
  const name = owner === null ? "guest" : "user-" + owner;
  const store = createStore("assetclean-game-" + name, "projects");
  const db: UseStore = async (mode, operation) => {
    signal.throwIfAborted();
    const result = await store(mode, (table) => {
      signal.throwIfAborted();
      return operation(table);
    });
    signal.throwIfAborted();
    return result;
  };
  const loading = new Map<string, Promise<ArrayBuffer>>();
  const getData = (hash: string) => {
    const active = loading.get(hash);
    if (active) return active;
    const task = loadModel(hash, db, signal).finally(() => loading.delete(hash));
    loading.set(hash, task);
    return task;
  };
  return {
    signal,
    getData,
    readDoc: (slot: number) => get<SceneDoc>("doc-" + slot, db),
    lastSlot: () => get<number>("slot", db),
    recentProjects: () => recentProjects(db),
    saveDoc: (slot: number, doc: SceneDoc) => saveDoc(slot, doc, db),
    putFile: (file: File) => putFile(file, db),
    openProject: (file: File) => openProject(file, db, signal),
    packProject: (doc: SceneDoc) => packProject(doc, getData, signal),
  };
}
async function recentProjects(db: UseStore): Promise<ProjectInfo[]> {
  // Only fetch tiny summaries. The same store can contain many large GLBs.
  const meta = (await keys(db)).filter((k) => typeof k === "string" && /^info-\d+$/.test(k));
  return (await getMany<ProjectInfo>(meta, db))
    .filter(
      (entry): entry is ProjectInfo => !!entry && Number.isSafeInteger(entry.slot) && typeof entry.title === "string",
    )
    .sort((a, b) => b.updated - a.updated);
}
export function newSlot() {
  // Two open tabs creating projects in the same millisecond must get independent slots.
  const [a, b] = crypto.getRandomValues(new Uint32Array(2));
  return 100 + a * 65536 + (b & 65535);
}
const saveDoc = (slot: number, doc: SceneDoc, db: UseStore) =>
  setMany(
    [
      ["slot", slot],
      ["doc-" + slot, doc],
      ["info-" + slot, { slot, title: doc.title, count: doc.objects.length, updated: Date.now() }],
    ],
    db,
  );
async function loadModel(hash: string, db: UseStore, signal: AbortSignal) {
  const buf = await get<ArrayBuffer>(key(hash), db);
  if(buf)return buf;
  // Only the built-in allowlist can trigger a network read. Project paths never become URLs.
  const model=byHash.get(hash);
  if(!model)throw Error("找不到项目中的本地模型");
  const res=await fetch("/game-lab/kay/"+model.id+".glb",{redirect:"error",credentials:"same-origin",signal});
  if(!res.ok)throw Error("素材未加载 · "+model.label);
  const data=await res.arrayBuffer();
  if(await digest(data)!==hash)throw Error("素材校验失败 · "+model.label);
  checkGlb(data);
  await set(key(hash),data,db);
  return data;
}
async function digest(data: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}
async function putFile(file: File, db: UseStore) {
  if (file.size > maxFileSize) throw Error("每个模型限 32 MiB");
  const buf = await file.arrayBuffer(),
    scale = checkGlb(buf);
  const asset = await digest(buf);
  await set(key(asset), buf, db);
  return { scale, asset };
}
const assets = (doc: SceneDoc) => new Set(doc.objects.flatMap((e) => (e.asset ? [e.asset] : [])));
async function packProject(doc: SceneDoc, getData: (hash: string) => Promise<ArrayBuffer>, signal: AbortSignal) {
  const { default: Zip } = await import("jszip");
  const zip = new Zip();
  zip.file("project.json", JSON.stringify({ format: "assetclean.game/1", doc }));
  const hashes = assets(doc);
  for (const hash of hashes) zip.file("models/" + hash + ".glb", await getData(hash));
  const credit = modelCredit(hashes);
  if (credit) zip.file("credits.txt", credit);
  const blob = await zip.generateAsync({ type: "blob" });
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = doc.title.replace(/[\\/:*?"<>|]/g, "-") + ".acgame";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function openProject(file: File, db: UseStore, signal: AbortSignal) {
  const { default: Zip } = await import("jszip");
  if (file.size > 256 * 1024 * 1024) throw Error("工程过大，请选择不超过 256 MiB 的工程");
  const zip = await Zip.loadAsync(file);
  const read = (path: string, limit: number) => {
    signal.throwIfAborted();
    const f = zip.file(path);
    if (!f) throw Error("缺少项目资源 " + path);
    return new Promise<Uint8Array>((ok, fail) => {
      // JSZip exposes a streaming reader at runtime but omits it from its object type.
      interface Reader {
        on(event: "data", fn: (chunk: Uint8Array) => void): Reader;
        on(event: "error", fn: (error: Error) => void): Reader;
        on(event: "end", fn: () => void): Reader;
        pause(): void;
        resume(): void;
      }
      const stream = (f as unknown as { internalStream(t: "uint8array"): Reader }).internalStream("uint8array");
      const chunks: Uint8Array[] = [];
      let n = 0;
      stream
        .on("data", (chunk) => {
          n += chunk.length;
          if (n > limit) {
            stream.pause();
            fail(Error("项目资源超出限制"));
            return;
          }
          chunks.push(chunk);
        })
        .on("error", fail)
        .on("end", () => {
          const joined = new Uint8Array(n);
          let pos = 0;
          for (const c of chunks) {
            joined.set(c, pos);
            pos += c.length;
          }
          ok(joined);
        })
        .resume();
    });
  };
  const meta = JSON.parse(new TextDecoder().decode(await read("project.json", 512 * 1024)));
  if (meta.format !== "assetclean.game/1") throw Error("请选择本工作台保存的 .acgame 项目");
  const doc = validate(meta.doc);
  let left = 256 * 1024 * 1024;
  for (const hash of assets(doc)) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("项目模型索引无效");
    const buf = (await read("models/" + hash + ".glb", Math.min(left, maxFileSize))).buffer as ArrayBuffer;
    left -= buf.byteLength;
    checkGlb(buf);
    if ((await digest(buf)) !== hash) throw Error("项目模型内容已损坏");
    await set(key(hash), buf, db);
  }
  signal.throwIfAborted();
  return doc;
}
