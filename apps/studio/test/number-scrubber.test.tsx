import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NumberScrubber } from "@ui";
import { advanceScrub, parseNumberDraft } from "../src/ui/primitives/NumberScrubber";
import { beginHistoryTransaction, endHistoryTransaction, recordHistoryChange, stepRedo, stepUndo, type HistoryBuffer } from "../src/editor/history";

describe("NumberScrubber", () => {
  it("前缀支持指针调节，原生数字输入保留可访问名称、范围和禁用状态", () => {
    const html = renderToStaticMarkup(<NumberScrubber prefix="W" label="画布宽度" value={480} min={64} max={8192} integer disabled onChange={vi.fn()} />);
    expect(html).toContain("ui-scrub-label");
    expect(html).toMatch(/<input[^>]*type="number"[^>]*aria-label="画布宽度"/);
    for (const attribute of ['min="64"', 'max="8192"', 'disabled=""', 'value="480"']) expect(html).toContain(attribute);
  });

  it("保留不足一步的位移，在任意位置切换 Shift 或 Alt 连续调值", () => {
    const start = { x: 12, value: 8 };
    const first = advanceScrub(start, 15, 1, false, false, {});
    expect(first).toEqual(start);
    const normal = advanceScrub(first, 21, 1, false, false, {});
    expect(normal).toEqual({ x: 20, value: 10 });
    const fast = advanceScrub(normal, 24, 1, true, false, {});
    expect(fast.value).toBe(20);
    expect(advanceScrub(fast, 16, 1, false, true, {}).value).toBe(19.8);
  });

  it("拖动可达上下限，反向一格立即离开边界", () => {
    const limit = { min: 0, max: 100 };
    const max = advanceScrub({ x: 0, value: 90 }, 80, 1, true, false, limit);
    expect(max.value).toBe(100);
    expect(advanceScrub(max, 76, 1, false, false, limit).value).toBe(99);
    expect(advanceScrub(max, 0, 1, true, false, limit).value).toBe(0);
  });

  it("键盘草稿提交时处理小数、范围、空白和无效输入", () => {
    expect(parseNumberDraft("-1.25", 8, {})).toBe(-1.25);
    expect(parseNumberDraft("80000", 480, { min: 64, max: 8192 })).toBe(8192);
    expect(parseNumberDraft("100.8", 64, { integer: true })).toBe(101);
    for (const draft of ["", "  ", "-", "Infinity"]) expect(parseNumberDraft(draft, 12, {})).toBe(12);
  });

  it("长拖、停顿和相邻键盘提交分别只占一个可撤销步骤，空编辑保留重做", () => {
    const history: HistoryBuffer<number> = { past: [], future: [], last: 0, lastTime: 0 };
    beginHistoryTransaction(history);
    [500, 1800, 2450].forEach((time, i) => recordHistoryChange(history, 8 + i, time));
    expect(history.past).toEqual([]);
    endHistoryTransaction(history);
    beginHistoryTransaction(history);
    recordHistoryChange(history, parseNumberDraft("11.5", 10, {}), 2451);
    endHistoryTransaction(history);
    expect(history.past).toEqual([0, 10]);
    expect(stepUndo(history)).toBe(10);
    beginHistoryTransaction(history);
    endHistoryTransaction(history);
    expect(stepRedo(history)).toBe(11.5);
    expect(stepUndo(history)).toBe(10);
    expect(stepUndo(history)).toBe(0);
  });
});
