import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshAccount } from "../src/account/api";
import { getCloud, queueSync, readCloudLink, reconcileOnOpen, unlinkLocal } from "../src/cloud/sync";
import { createProject } from "../src/model";
import * as storage from "../src/workbench/storage";

describe("重开正在保存的云端项目", () => {
  const id = "local";
  const project = createProject("保存", 800, 600);
  const writes: Array<{ baseRevision: number; snapshot: string }> = [];
  let link: storage.CloudLink;
  let savedAt: number;
  let user: number;
  let summary: () => Promise<Response>;
  let finish: (response: Response) => void;
  const remote = (revision: number) => Response.json({ project: { id: "project", revision }, role: "owner" });
  function edit() {
    link = { ...link, dirty: true };
    queueSync(id, { savedAt: ++savedAt, project, source: "blank", warnings: [], snapshot: "force" }, true);
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    writes.length = 0;
    user = 1;
    savedAt = 1;
    link = { id: "project", revision: 1, accountId: 1, syncedAt: 1, dirty: false };
    summary = async () => remote(2);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === "/api/auth/me") return Response.json({ user: { id: user }, features: { mail: false } });
      if (url === "/api/blobs/check") return Response.json({ missing: [] });
      if (url === "/api/projects/project/summary") return summary();
      if (url === "/api/projects/project" && init.method === "PUT") {
        const { baseRevision, snapshot } = JSON.parse(String(init.body));
        writes.push({ baseRevision, snapshot });
        if (writes.length === 1) return new Promise<Response>(resolve => { finish = resolve; });
        return remote(baseRevision + 1);
      }
      throw new Error(url);
    });
    await refreshAccount();
    vi.spyOn(storage, "loadProjectMeta").mockImplementation(async () => ({
      id, name: project.name, width: 800, height: 600, source: "blank", nodeCount: 0, createdAt: 1, updatedAt: savedAt, cloud: link,
    }));
    vi.spyOn(storage, "loadProject").mockImplementation(async () => ({ project, source: "blank", warnings: [], updatedAt: savedAt, cloud: link }));
    vi.spyOn(storage, "loadThumbnail").mockResolvedValue(undefined);
    vi.spyOn(storage, "setCloudLink").mockResolvedValue();
    vi.spyOn(storage, "confirmCloudSave").mockImplementation(async (_id, previous, next, time) => {
      if (previous.id !== link.id || previous.accountId !== link.accountId || previous.revision !== link.revision || previous.role !== link.role) return;
      link = { ...next, dirty: next.dirty || time !== savedAt };
      return link;
    });
    await readCloudLink(id);
    edit();
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toEqual([{ baseRevision: 1, snapshot: "force" }]);
  });

  afterEach(async () => {
    await unlinkLocal(id);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([1, 2])("请求或回执延迟，摘要仍为 r%i，先打开，收到确认后仅为新编辑再保存", async revision => {
    summary = async () => remote(revision);
    await expect(reconcileOnOpen(id)).resolves.toBe("ok");
    expect(getCloud(id)?.status.state).toBe("syncing");
    finish(remote(2));
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(1);
    expect(link).toMatchObject({ revision: 2, dirty: false });
    expect(getCloud(id)?.status.state).toBe("synced");
    edit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toEqual([{ baseRevision: 1, snapshot: "force" }, { baseRevision: 2, snapshot: "force" }]);
    expect(link).toMatchObject({ revision: 3, dirty: false });
  });

  it.each([1, 2])("回执先于 r%i 摘要到达，不回退、不重复提交", async revision => {
    summary = async () => {
      finish(remote(2));
      await vi.advanceTimersByTimeAsync(1);
      return remote(revision);
    };
    await expect(reconcileOnOpen(id)).resolves.toBe("ok");
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(1);
    expect(getCloud(id)).toMatchObject({ link: { revision: 2, dirty: false }, status: { state: "synced" } });
  });

  it("读取本机记录期间收到回执，旧记录不能覆盖已确认的版本", async () => {
    const stale = await storage.loadProjectMeta(id);
    vi.mocked(storage.loadProjectMeta).mockImplementationOnce(async () => {
      finish(remote(2));
      await vi.advanceTimersByTimeAsync(1);
      return stale;
    });
    await expect(reconcileOnOpen(id)).resolves.toBe("ok");
    expect(getCloud(id)).toMatchObject({ link: { revision: 2, dirty: false }, status: { state: "synced" } });
  });

  it("有更新的本机编辑在排队，重开后仍按 r2 提交一次新编辑", async () => {
    edit();
    await vi.advanceTimersByTimeAsync(1);
    await expect(reconcileOnOpen(id)).resolves.toBe("ok");
    finish(remote(2));
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toEqual([{ baseRevision: 1, snapshot: "force" }, { baseRevision: 2, snapshot: "force" }]);
    expect(link).toMatchObject({ revision: 3, dirty: false });
  });

  it.each([true, false])("重开时摘要暂不可用，回执是否先到 %s，都不重复提交", async first => {
    summary = async () => {
      if (first) {
        finish(remote(2));
        await vi.advanceTimersByTimeAsync(1);
      }
      return Response.json({}, { status: 503 });
    };
    await expect(reconcileOnOpen(id)).resolves.toBe("offline");
    if (!first) finish(remote(2));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(writes).toHaveLength(1);
    expect(getCloud(id)).toMatchObject({ link: { revision: 2, dirty: false }, status: { state: "synced" } });
  });

  it("另一客户端抢先保存到 r2，延迟的 409 仍会阻止覆盖", async () => {
    await reconcileOnOpen(id);
    finish(Response.json({ code: "conflict", revision: 2 }, { status: 409 }));
    await vi.advanceTimersByTimeAsync(1);
    edit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(getCloud(id)?.status).toMatchObject({ state: "conflict", cloudRevision: 2 });
    expect(link).toMatchObject({ revision: 1, dirty: true });
    expect(writes).toHaveLength(1);
  });

  it("还在准备素材时其他客户端已写入下一版，不能当成本机的回执", async () => {
    finish(remote(2));
    await vi.advanceTimersByTimeAsync(1);
    let release!: () => void;
    vi.mocked(storage.loadThumbnail).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(undefined); }));
    edit();
    await vi.advanceTimersByTimeAsync(1);
    summary = async () => remote(3);
    await expect(reconcileOnOpen(id)).resolves.toBe("conflict");
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(getCloud(id)?.status).toMatchObject({ state: "conflict", cloudRevision: 3 });
    expect(link).toMatchObject({ revision: 2, dirty: true });
    expect(writes).toHaveLength(1);
  });

  it("另一客户端抢先保存，409 先于过期的 r1 摘要到达，不能自动重试", async () => {
    summary = async () => {
      finish(Response.json({ code: "conflict", revision: 2 }, { status: 409 }));
      await vi.advanceTimersByTimeAsync(1);
      return remote(1);
    };
    await expect(reconcileOnOpen(id)).resolves.toBe("conflict");
    await vi.advanceTimersByTimeAsync(5000);
    expect(getCloud(id)?.status).toMatchObject({ state: "conflict", cloudRevision: 2 });
    expect(writes).toHaveLength(1);
  });

  it("一笔在途请求无法解释云端多出的两个版本，仍报冲突", async () => {
    summary = async () => remote(3);
    await expect(reconcileOnOpen(id)).resolves.toBe("conflict");
    finish(remote(2));
    await vi.advanceTimersByTimeAsync(1);
    expect(getCloud(id)?.status).toMatchObject({ state: "conflict", cloudRevision: 3 });
    expect(link).toMatchObject({ revision: 1, dirty: true });
  });

  it("对账时换号，原账号的回执不能提交给新账号", async () => {
    summary = async () => {
      user = 2;
      await refreshAccount();
      return remote(2);
    };
    await expect(reconcileOnOpen(id)).resolves.toBe("otheraccount");
    finish(remote(2));
    await vi.advanceTimersByTimeAsync(5000);
    expect(getCloud(id)?.status.state).toBe("otheraccount");
    expect(storage.confirmCloudSave).not.toHaveBeenCalled();
    expect(link).toMatchObject({ revision: 1, accountId: 1, dirty: true });
    expect(writes).toHaveLength(1);
  });
});
