import { beforeEach, expect, it, vi } from "vitest";
import { sceneStorage } from "../src/scene3d/storage";
import type { SceneDoc } from "../src/scene3d/model";

// Exercise the actual account binding and asynchronous store callback without a browser.
type Table = Map<string, unknown>;
type Store = (mode: string, op: (table: Table) => unknown) => Promise<unknown>;
const databases = new Map<string, Table>();
vi.mock("idb-keyval", () => ({
  createStore(name: string) {
    if (!databases.has(name)) databases.set(name, new Map());
    return async (_mode: string, op: (table: Table) => unknown) => {
      await Promise.resolve();
      return op(databases.get(name)!);
    };
  },
  keys: (db: Store) => db("readonly", (table) => [...table.keys()]),
  get: (key: string, db: Store) => db("readonly", (table) => table.get(key)),
  getMany: (keys: string[], db: Store) => db("readonly", (table) => keys.map((key) => table.get(key))),
  set: (key: string, value: unknown, db: Store) => db("readwrite", (table) => table.set(key, value)),
  setMany: (pairs: [string, unknown][], db: Store) =>
    db("readwrite", (table) => pairs.forEach(([key, value]) => table.set(key, value))),
}));
beforeEach(() => { databases.clear(); });

const scene: SceneDoc = { title: "个人作品", theme: "grid", objects: [] };
const open = (owner: number | null) => sceneStorage(owner, new AbortController().signal);

function modelFile() {
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, buffers: [{}], accessors: [{ count: 3 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  }));
  const bytes = new Uint8Array(20 + json.length);
  const header = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, json.length, 0x4e4f534a].forEach((n, i) => header.setUint32(i * 4, n, true));
  bytes.set(json, 20);
  return new File([bytes], "local.glb");
}

it("isolates documents, last slot and project summaries even when template slots coincide", async () => {
  databases.set("assetclean-game", new Map<string, unknown>([["slot", 0], ["doc-0", scene]]));
  for (const owner of [7, 8, null]) {
    const user = open(owner);
    expect(await user.lastSlot()).toBeUndefined();
    expect(await user.readDoc(0)).toBeUndefined();
    expect(await user.recentProjects()).toEqual([]);
    await user.saveDoc(0, { ...scene, title: String(owner) });
  }
  for (const owner of [7, 8, null]) {
    const restored = open(owner);
    expect(await restored.lastSlot()).toBe(0);
    expect(await restored.readDoc(0)).toMatchObject({ title: String(owner) });
    expect(await restored.recentProjects()).toEqual([expect.objectContaining({ slot: 0, title: String(owner) })]);
  }
});

it("keeps private GLBs and pending loads separate even if another account knows the digest", async () => {
  const user = open(7);
  const file = modelFile();
  const { asset } = await user.putFile(file);
  const mine = user.getData(asset);
  expect(user.getData(asset)).toBe(mine);
  await expect(open(8).getData(asset)).rejects.toThrow("找不到");
  await expect(open(null).getData(asset)).rejects.toThrow("找不到");
  expect(await mine).toEqual(await file.arrayBuffer());
  expect(await open(7).getData(asset)).toEqual(await file.arrayBuffer());
});

it("cancels pending reads, writes and model imports on session change", async () => {
  const session = new AbortController();
  const user = sceneStorage(7, session.signal);
  await user.saveDoc(11, scene);
  const pending = [user.readDoc(11), user.saveDoc(12, scene), user.putFile(modelFile()), user.recentProjects()];
  session.abort();
  await Promise.all(pending.map((task) => expect(task).rejects.toMatchObject({ name: "AbortError" })));
  expect(await open(7).lastSlot()).toBe(11);
  expect(await open(8).lastSlot()).toBeUndefined();
  await expect(user.saveDoc(12, scene)).rejects.toMatchObject({ name: "AbortError" });
});

it("stops an old session's project download even if the scene contains no models", async () => {
  const session = new AbortController();
  const pending = sceneStorage(7, session.signal).packProject(scene);
  session.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
