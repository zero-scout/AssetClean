import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import * as account from "../src/account/api";
import * as ai from "../src/account/ai";
import { useAiRun, type JobsApi, type RunItem } from "../src/editor/ai/jobs";
import { clearAiPanelCaches } from "../src/editor/ai/cache-registry";

// 无 DOM 的测试中显式运行挂载效果，每次重开面板都从真实的 useKeptState 恢复队列。
const effects: Array<() => void> = [];
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => void) => effects.push(effect),
}));

afterEach(() => {
  clearAiPanelCaches();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function queue(serial: boolean, status: number) {
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.spyOn(account, "peekUserId").mockReturnValue(17);
  vi.spyOn(ai, "refreshAiQuota").mockResolvedValue(null);
  vi.spyOn(ai, "applyAiQuota").mockImplementation(() => {});
  const byId = new Map<string, account.AiJob>();
  const api = { byId, timedOut: new Set(), track: (job: account.AiJob) => byId.set(job.id, job) } as unknown as JobsApi;
  const submit = vi.fn(async ({ key }: RunItem<string>) => {
    if (key === "b") throw new account.ApiError("请稍后再试", status);
    return { job: { id: key, status: "running" } as account.AiJob, quota: {} as account.AiQuota };
  });
  function open() {
    let run!: ReturnType<typeof useAiRun<string>>;
    function Panel() {
      run = useAiRun({ userId: 17, storeKey: "ai-reskin", scope: "shop", api, serial, submit });
      return null;
    }
    renderToStaticMarkup(createElement(Panel));
    for (const effect of effects.splice(0)) effect();
    return run;
  }
  open().start(["a", "b", "c", "d"].map(key => ({ key, meta: key })));
  return { open, byId, submit };
}

it.each([429, 402])("内测串行换皮收到 %i 后保留已受理任务，剩余项只有手动重试才提交", async status => {
  const { open, byId, submit } = queue(true, status);
  open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(open().counts.running).toBe(1);
  expect(submit).toHaveBeenCalledTimes(1);
  byId.get("a")!.status = "done";
  open();
  await vi.advanceTimersByTimeAsync(600_000);
  const paused = open();
  expect(paused.busy).toBe(false);
  expect(paused.items[0]).toMatchObject({ jobId: "a", phase: "done" });
  expect(paused.items.slice(1).every(item => item.deferred && item.message === "请稍后再试")).toBe(true);
  expect(submit).toHaveBeenCalledTimes(2);
  paused.retry("c");
  open();
  await vi.advanceTimersByTimeAsync(0);
  expect(submit.mock.calls.map(([item]) => item.key)).toEqual(["a", "b", "c"]);
  expect(open().items[2]).toMatchObject({ phase: "running", meta: "c" });
});

it("普通队列仍可并行，遇到 429 只延后受限项", async () => {
  const { open, submit } = queue(false, 429);
  open();
  await vi.advanceTimersByTimeAsync(0);
  expect(open().counts).toMatchObject({ running: 3, pending: 1 });
  await vi.advanceTimersByTimeAsync(6000);
  open();
  expect(submit.mock.calls.map(([item]) => item.key)).toEqual(["a", "b", "c", "d", "b"]);
});
