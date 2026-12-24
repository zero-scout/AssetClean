import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/account/api";
import { createProject } from "../src/model";
import { getCloud, queueSync, readCloudLink, unlinkLocal } from "../src/cloud/sync";

const state = vi.hoisted(() => ({ save: vi.fn(), link: vi.fn() }));
vi.mock("../src/account/api", async (original) => ({
  ...await original<typeof import("../src/account/api")>(), currentUserId: async () => 1, peekUserId: () => 1,
}));
vi.mock("../src/workbench/storage", async (original) => ({
  ...await original<typeof import("../src/workbench/storage")>(),
  loadProjectMeta: async () => ({ updatedAt: 1, cloud: { id: "project", accountId: 1, dirty: true, syncedAt: 1, revision: 1 } }),
  loadThumbnail: async () => undefined,
  confirmCloudSave: async (_id: string, _link: unknown, next: unknown) => next,
  setCloudLink: state.link,
}));
vi.mock("../src/cloud/api", () => ({ checkBlobs: async () => ({ missing: [] }), saveCloudProject: state.save }));

describe("云同步重试和解绑", () => {
  let id: string;
  let sequence = 0;
  const edit = () => queueSync(id, { savedAt: 1, project: createProject("保存", 800, 600), source: "blank", warnings: [], snapshot: "auto" }, true);
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.resetAllMocks();
    id = "local-" + ++sequence;
    await readCloudLink(id);
  });
  afterEach(async () => {
    await unlinkLocal(id);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([401, 403, 404, 413, 429])("收到 %i 时保留本机改动，停止自动重复请求", async status => {
    state.save.mockRejectedValue(new ApiError("暂时不能写入", status));
    edit();
    await vi.advanceTimersByTimeAsync(10);
    expect(state.save).toHaveBeenCalledTimes(1);
    expect(getCloud(id)?.status.state).toBe(status === 401 ? "signedout" : "error");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("离线延迟重试，同步恢复更新版本号", async () => {
    state.save.mockRejectedValueOnce(new ApiError("离线", 0)).mockResolvedValue({ project: { revision: 2 } });
    edit();
    await vi.advanceTimersByTimeAsync(14999);
    expect(getCloud(id)?.status.state).toBe("offline");
    expect(state.save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(state.save).toHaveBeenCalledTimes(2);
    expect(getCloud(id)?.link?.revision).toBe(2);
  });

  it("请求进行时解除关联，迟到的结果不会重新绑定", async () => {
    let finish!: () => void;
    state.save.mockImplementation(() => new Promise(resolve => { finish = () => resolve({ project: { revision: 2 } }); }));
    edit();
    await vi.advanceTimersByTimeAsync(1);
    await unlinkLocal(id);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(getCloud(id)?.link).toBeNull();
    expect(state.link).toHaveBeenCalledTimes(1);
  });
});
