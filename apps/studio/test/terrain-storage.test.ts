import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshAccount, type AiQuota } from "../src/account/api";
import { submitTexture, terrainPrompt, terrainQuote } from "../src/terrain/AiTexture";
import { blankMap, valley } from "../src/terrain/model";
import { carryPreview, draftKey, encodeMap, readDraft, saveDraft, takePreview } from "../src/terrain/project";
import { step, type Timeline } from "../src/terrain/useTerrain";

afterEach(() => vi.unstubAllGlobals());

function storage() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

describe("地形草稿与撤销", () => {
  it("keeps offline, guest, account and project edits separate, including old drafts with no owner", () => {
    const values = storage();
    const slots = [undefined, "user.7.local", "a"].flatMap((project) =>
      [undefined, null, 7, 8].map((owner) => draftKey(project, owner)),
    );
    expect(new Set(slots).size).toBe(slots.length);
    values.set("assetclean.terrain.v1.local", encodeMap(blankMap()));
    expect(readDraft(draftKey()).map).toEqual(blankMap());
    expect(readDraft(draftKey(undefined, null)).encoded).toBeNull();
    expect(readDraft(draftKey(undefined, 7)).encoded).toBeNull();
    const slot = draftKey("a", 7);
    expect(saveDraft(slot, null, blankMap(4, 5)).status).toBe("local");
    expect(readDraft(slot).map).toEqual(blankMap(4, 5));
    expect(readDraft(draftKey("a", 8)).encoded).toBeNull();
  });

  it("consumes a preview exactly once, discarding mismatched accounts", () => {
    const map = valley();
    carryPreview(map, 7);
    expect(takePreview(null)).toBeUndefined();
    expect(takePreview(7)).toBeUndefined();
    carryPreview(map, null);
    expect(takePreview(8)).toBeUndefined();
    carryPreview(map, 8);
    expect(takePreview(8)).toBe(map);
    expect(takePreview(8)).toBeUndefined();
  });

  it("never replaces a corrupted draft, another tab's edit or an external deletion", () => {
    const values = storage();
    const slot = draftKey("a", 7);
    values.set(slot, "broken");
    const initial = readDraft(slot);
    expect(initial.blocked).toBe(true);
    expect(saveDraft(slot, initial.encoded, valley()).status).toBe("conflict");
    expect(values.get(slot)).toBe("broken");
    values.clear();
    const first = saveDraft(slot, null, blankMap());
    const second = saveDraft(slot, first.encoded, valley());
    expect(saveDraft(slot, first.encoded, blankMap(7, 7)).status).toBe("conflict");
    expect(values.get(slot)).toBe(second.encoded);
    values.clear();
    expect(saveDraft(slot, second.encoded, blankMap()).status).toBe("conflict");
    expect(values.size).toBe(0);
  });

  it("keeps the previous snapshot after storage failures, allowing undo", () => {
    const previous = encodeMap(valley());
    vi.stubGlobal("localStorage", {
      getItem: () => previous,
      setItem: () => { throw new Error("full"); },
    });
    expect(saveDraft("slot", previous, blankMap())).toEqual({ encoded: previous, status: "blocked" });
    expect(saveDraft("slot", previous, valley()).status).toBe("local");
    vi.stubGlobal("localStorage", undefined);
    expect(readDraft("slot").blocked).toBe(true);
    expect(saveDraft("slot", null, blankMap()).status).toBe("blocked");
  });

  it("limits history to 60 edits, keeps redo on a no-op and discards redo after branching", () => {
    let state: Timeline = { map: valley(), past: [], future: [] };
    for (let i = 0; i < 65; i++) state = step(state, blankMap(4 + i, 5));
    expect(state.past).toHaveLength(60);
    const undone = step(state, "undo");
    expect(step(undone, undone.map)).toBe(undone);
    expect(step(undone, blankMap(undone.map.width, undone.map.height))).toBe(undone);
    expect(step(undone, "redo").map).toBe(state.map);
    const branch = step(undone, valley());
    expect(step(branch, "redo")).toBe(branch);
  });
});

const quota: AiQuota = {
  enabled: true, cost: 3, size: "1024x1024", available: 5, purchased: 0,
  monthly: { limit: 5, used: 0, remaining: 5, resetsAt: 1 },
  budget: { exhausted: false },
};
const free = { ...quota, betaFreeImage: { limit: 1, used: 0, remaining: 1, resetsAt: 1 } };

describe("地形纹理 AI（模拟接口）", () => {
  it("shows the regular ceiling even with a free credit and blocks unknown or exhausted quotes", () => {
    expect(terrainQuote({ ...free, available: 0 })).toEqual({ free: true, cost: 3, reason: "" });
    expect(terrainQuote({ ...quota, available: 0 }).reason).toContain("不足");
    expect(terrainQuote({ ...quota, cost: NaN }).reason).toBeTruthy();
    expect(terrainQuote({ ...free, budget: { exhausted: true } }).reason).toBeTruthy();
    expect(terrainQuote({ ...quota, features: { generate: false } }).reason).toBeTruthy();
  });

  it("posts one text-only square image with account binding for four candidates and simultaneous clicks", async () => {
    const api = vi.fn()
      .mockResolvedValueOnce(Response.json({ user: { id: 7 } }))
      .mockResolvedValueOnce(Response.json(quota))
      .mockResolvedValueOnce(Response.json({ job: { id: "test" }, quota }));
    vi.stubGlobal("fetch", api);
    await refreshAccount();
    const prompt = terrainPrompt("雪地", true);
    const task = submitTexture(7, prompt, terrainQuote(quota));
    expect(submitTexture(7, prompt, terrainQuote(quota))).toBe(task);
    await expect(task).resolves.toMatchObject({ id: "test" });
    expect(api).toHaveBeenCalledTimes(3);
    const [path, init] = api.mock.calls[2];
    expect(path).toBe("/api/ai/images");
    expect(init.headers.get("X-Expected-Account")).toBe("7");
    expect(JSON.parse(init.body)).toEqual({ prompt, transparent: false, size: "1024x1024" });
  });

  it("does not submit when a free slot disappears or the price changes", async () => {
    const api = vi.fn()
      .mockResolvedValueOnce(Response.json({ user: { id: 7 } }))
      .mockResolvedValueOnce(Response.json(quota))
      .mockResolvedValueOnce(Response.json({ ...quota, cost: 4 }));
    vi.stubGlobal("fetch", api);
    await refreshAccount();
    await expect(submitTexture(7, "test", terrainQuote(free))).rejects.toThrow("费用已变化");
    await expect(submitTexture(7, "test", terrainQuote(quota))).rejects.toThrow("费用已变化");
    expect(api.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it("does not submit if the account changes during the quota check", async () => {
    let finish!: (response: Response) => void;
    const api = vi.fn()
      .mockResolvedValueOnce(Response.json({ user: { id: 7 } }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ user: { id: 8 } }));
    vi.stubGlobal("fetch", api);
    await refreshAccount();
    const task = submitTexture(7, "test", terrainQuote(quota));
    await refreshAccount();
    finish(Response.json(quota));
    await expect(task).rejects.toThrow("登录状态已变化");
    expect(api.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });
});
