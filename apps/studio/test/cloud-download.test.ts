import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshAccount } from "../src/account/api";
import { fetchCloudFile, type CloudProject } from "../src/cloud/api";
import { ensureLocalCopy, getCloud, hashBlob, loadEditorProject, pullProject, pullVersion, readCloudLink, reconcileOnOpen, resolveConflict, unpack } from "../src/cloud/sync";
import { createProject } from "../src/model";
import * as storage from "../src/workbench/storage";

const cloud: CloudProject = { id: "shared", name: "共享", width: 100, height: 100, nodeCount: 0, source: "blank", revision: 2, thumbnail: null, createdAt: 1, updatedAt: 2 };
const local = { ...cloud, id: "local", cloud: { id: cloud.id, revision: 1, syncedAt: 1, dirty: false, accountId: 1 } };
const changed = { status: 403, code: "account_changed", message: "登录账号已变化，请用原账号重新打开项目。" };

function documentWith(...hashes: string[]) {
  const assets = hashes.map(id => ({ id, fileName: id, relativePath: id, mimeType: "image/png", source: "psd" }));
  return {
    project: { ...createProject(cloud.name, 100, 100), assets },
    files: assets.map(({ id }) => ({ assetId: id, slot: "blob", hash: id, size: 1, type: "image/png" })),
  };
}

describe("云端下载绑定发起账号", () => {
  let user: number | null;
  let reply: (url: string) => Promise<Response>;
  const calls: [string, string | null][] = [];
  async function switchTo(id: number | null) {
    user = id;
    await refreshAccount();
  }
  beforeEach(async () => {
    calls.length = 0;
    reply = async url => new Response(url.split("/").at(-1));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === "/api/auth/me") return Response.json({ user: user === null ? null : { id: user }, features: { mail: false } });
      calls.push([url, new Headers(init.headers).get("X-Expected-Account")]);
      return reply(url);
    });
    await switchTo(1);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("首批四个文件返回前切号，不交付文件，也不以新账号下载第五个", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    reply = async () => { await pending; return new Response("file"); };
    const progress = vi.fn();
    const result = unpack(cloud.id, documentWith("a", "b", "c", "d", "e"), undefined, progress);
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    await switchTo(2);
    release();
    await expect(result).rejects.toMatchObject(changed);
    expect(calls.map(([, id]) => id)).toEqual(["1", "1", "1", "1"]);
    expect(progress.mock.calls).toEqual([[0, 5]]);
  });

  it("单文件响应体读完前退出，即使重新登录原账号也丢弃旧内容", async () => {
    reply = async () => {
      const response = new Response();
      vi.spyOn(response, "arrayBuffer").mockImplementation(async () => {
        await switchTo(null);
        await switchTo(1);
        return new ArrayBuffer(1);
      });
      return response;
    };
    await expect(fetchCloudFile(cloud.id, "a", "image/png")).rejects.toMatchObject(changed);
  });

  it("仅服务器发现切号时，其他并行文件返回后也不能续传", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    reply = async url => {
      if (url.endsWith("/a")) return Response.json({ code: "account_changed" }, { status: 403 });
      await pending;
      return new Response("file");
    };
    const progress = vi.fn();
    await expect(unpack(cloud.id, documentWith("a", "b", "c", "d", "e"), undefined, progress)).rejects.toMatchObject(changed);
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toHaveLength(4);
    expect(progress.mock.calls).toEqual([[0, 5]]);
  });

  it("同一账号刷新不影响五文件下载、类型与进度", async () => {
    reply = async url => {
      if (url.endsWith("/a")) await switchTo(1);
      return new Response(url.slice(-1));
    };
    const progress = vi.fn();
    const { project } = await unpack(cloud.id, documentWith("a", "b", "c", "d", "e"), undefined, progress);
    expect(calls.map(([, id]) => id)).toEqual(["1", "1", "1", "1", "1"]);
    expect(await Promise.all(project.assets.map(asset => asset.blob?.text()))).toEqual(["a", "b", "c", "d", "e"]);
    expect(project.assets.every(asset => asset.blob?.type === "image/png")).toBe(true);
    expect(progress).toHaveBeenLastCalledWith(5, 5);
  });

  it.each(["当前项目", "历史版本"])("%s的文档返回前切号，不查新账号的本机缓存", async kind => {
    vi.stubGlobal("indexedDB", {});
    const lookup = vi.spyOn(storage, "lookupLocalBlobs").mockResolvedValue(new Map());
    reply = async url => {
      if (url.includes("/files/")) return new Response("a");
      await switchTo(2);
      return Response.json({ project: cloud, version: { id: 3 }, doc: documentWith("a") });
    };
    const result = kind === "当前项目" ? pullProject(cloud.id) : pullVersion(cloud.id, 3);
    await expect(result).rejects.toMatchObject(changed);
    expect(lookup).not.toHaveBeenCalled();
    expect(calls.map(([, id]) => id)).toEqual(["1"]);
  });

  it("查询本机缓存期间切号，即使所有文件都能复用也不保存项目", async () => {
    vi.stubGlobal("indexedDB", {});
    const blob = new Blob(["a"], { type: "image/png" });
    const hash = await hashBlob(blob);
    reply = async () => Response.json({ project: cloud, doc: documentWith(hash) });
    vi.spyOn(storage, "listProjects").mockResolvedValue([]);
    const lookup = vi.spyOn(storage, "lookupLocalBlobs").mockImplementation(async () => {
      await switchTo(2);
      return new Map([[hash, blob]]);
    });
    const save = vi.spyOn(storage, "saveProject").mockResolvedValue(2);
    await expect(ensureLocalCopy(cloud)).rejects.toMatchObject(changed);
    expect(lookup).toHaveBeenCalledWith([hash], undefined, 1);
    expect(save).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it("重开时忽略切号后迟到的 404，不误解除关联", async () => {
    vi.stubGlobal("window", globalThis);
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue(local);
    const unlink = vi.spyOn(storage, "setCloudLink").mockResolvedValue();
    reply = async () => {
      await switchTo(2);
      return Response.json({}, { status: 404 });
    };
    await expect(reconcileOnOpen(local.id)).resolves.toBe("otheraccount");
    expect(getCloud(local.id)?.status.message).toBe(changed.message);
    expect(unlink).not.toHaveBeenCalled();
  });

  it("切号后不能向已打开的原账号协作副本恢复历史版本", async () => {
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue(local);
    await readCloudLink(local.id);
    await switchTo(2);
    reply = async () => Response.json({ version: { id: 3 }, doc: documentWith() });
    await expect(pullVersion(cloud.id, 3, undefined, local.id)).rejects.toMatchObject(changed);
    expect(calls).toEqual([]);
  });

  it("解决冲突时在本机快照期间切号，不以新账号拉项目", async () => {
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue(local);
    vi.spyOn(storage, "snapshotProject").mockImplementation(() => switchTo(2));
    await readCloudLink(local.id);
    await expect(resolveConflict(local.id, "cloud")).rejects.toMatchObject(changed);
    expect(calls).toEqual([]);
  });

  it.each(["new", "replace"])("生成缩略图或计算素材哈希时换号，不能提交云副本 %s", async action => {
    vi.stubGlobal("window", globalThis);
    vi.spyOn(storage, "listProjects").mockResolvedValue([]);
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue(local);
    vi.spyOn(storage, "snapshotProject").mockResolvedValue();
    reply = async () => Response.json({ project: cloud, role: "owner", doc: documentWith() });
    const commit = vi.fn();
    vi.spyOn(storage, "saveProject").mockImplementation(async (_id, _project, options) => {
      await switchTo(2);
      options.beforeCommit?.();
      commit();
      return 2;
    });
    await readCloudLink(local.id);
    const pending = action === "new" ? ensureLocalCopy(cloud) : resolveConflict(local.id, "cloud");
    await expect(pending).rejects.toMatchObject(changed);
    expect(commit).not.toHaveBeenCalled();
    expect(getCloud(local.id)?.link?.revision).toBe(1);
  });

  it("打开时已提交新版本再换号，阻止交付且不把缓存回退到旧版本", async () => {
    vi.stubGlobal("window", globalThis);
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue(local);
    reply = async () => Response.json({ project: cloud, role: "owner", doc: documentWith() });
    vi.spyOn(storage, "saveProject").mockImplementation(async (_id, _project, options) => {
      options.beforeCommit?.();
      await switchTo(2);
      return 2;
    });
    await expect(reconcileOnOpen(local.id)).resolves.toBe("otheraccount");
    expect(getCloud(local.id)).toMatchObject({ link: { revision: 2, accountId: 1 }, status: { state: "otheraccount" } });
  });

  it("账号不符或会话已结束时，不把本机云端副本交给编辑器", async () => {
    const read = vi.spyOn(storage, "loadProject");
    for (const state of ["otheraccount", "signedout"] as const) {
      await expect(loadEditorProject(local.id, state)).rejects.toMatchObject({ code: "account_changed" });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("本机读取结束时核对关联账号，即使已经重新登录原账号也不交付旧会话的副本", async () => {
    const cached = { project: createProject("旧项目"), warnings: [], source: "blank" as const, updatedAt: 1, cloud: local.cloud };
    vi.spyOn(storage, "loadProject").mockImplementationOnce(async () => {
      await switchTo(null);
      await switchTo(1);
      return cached;
    }).mockResolvedValue(cached);
    await expect(loadEditorProject(local.id, "ok")).rejects.toMatchObject(changed);
    await expect(loadEditorProject(local.id, "offline")).resolves.toBe(cached);
    await switchTo(2);
    await expect(loadEditorProject(local.id, "offline")).rejects.toMatchObject(changed);
    vi.mocked(storage.loadProject).mockResolvedValue({ ...cached, cloud: undefined });
    await expect(loadEditorProject(local.id, "none")).resolves.toMatchObject({ project: cached.project });
  });

  it("重开未记账号的旧副本，按发起账号拉取并补记归属", async () => {
    vi.stubGlobal("window", globalThis);
    const legacy = { ...local.cloud, accountId: undefined };
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue({ ...local, cloud: legacy });
    const save = vi.spyOn(storage, "saveProject").mockResolvedValue(3);
    reply = async url => url.includes("/files/") ? new Response("a") : Response.json({ project: cloud, role: "owner", doc: documentWith("a") });
    await expect(reconcileOnOpen(local.id)).resolves.toBe("pulled");
    expect(calls).toEqual([["/api/projects/shared/summary", "1"], ["/api/projects/shared", "1"], ["/api/projects/shared/files/a", "1"]]);
    expect(save.mock.calls[0]?.[2]).toMatchObject({ cloud: { accountId: 1, revision: 2 }, expectedLocal: { link: legacy, updatedAt: local.updatedAt } });
  });

  it("游客仍可打开纯本机项目并复用本机文件", async () => {
    await switchTo(null);
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue({ ...local, cloud: undefined });
    await expect(reconcileOnOpen(local.id)).resolves.toBe("none");
    const blob = new Blob(["a"], { type: "image/png" });
    const hash = await hashBlob(blob);
    const result = await unpack(cloud.id, documentWith(hash), undefined, undefined, new Map([[hash, blob]]));
    expect(result.project.assets[0]?.blob).toBe(blob);
    expect(calls).toEqual([]);
  });

  it("已退出的页面不能用其他标签页的新会话下载云端内容", async () => {
    await switchTo(null);
    vi.stubGlobal("window", globalThis);
    const legacy = { ...local, cloud: { ...local.cloud, accountId: undefined } };
    vi.spyOn(storage, "loadProjectMeta").mockResolvedValue(legacy);
    vi.spyOn(storage, "listProjects").mockResolvedValue([legacy]);
    reply = async () => Response.json({ project: cloud, role: "owner", version: { id: 3 }, doc: documentWith() });
    await expect(ensureLocalCopy(cloud)).rejects.toMatchObject({ status: 401 });
    await expect(reconcileOnOpen(local.id)).resolves.toBe("signedout");
    await expect(pullProject(cloud.id)).rejects.toMatchObject({ status: 401 });
    await expect(pullVersion(cloud.id, 3)).rejects.toMatchObject({ status: 401 });
    await expect(fetchCloudFile(cloud.id, "a")).rejects.toMatchObject({ status: 401 });
    expect(calls).toEqual([]);
  });
});
