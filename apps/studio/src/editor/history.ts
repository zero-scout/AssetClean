import { useCallback, useLayoutEffect, useReducer, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { StudioProject } from "../model";

const LIMIT = 100;
/** 连续改动（拖动、打字）间隔小于这个毫秒数算同一步。 */
const MERGE_MS = 450;

export type HistoryBuffer<T> = {
  past: T[];
  future: T[];
  last: T;
  lastTime: number;
  transaction?: { initial: T };
};

function pushPast<T>(history: HistoryBuffer<T>, previous: T) {
  history.past.push(previous);
  if (history.past.length > LIMIT) history.past.shift();
}

export function beginHistoryTransaction<T>(history: HistoryBuffer<T>) {
  history.transaction ??= { initial: history.last };
}

export function endHistoryTransaction<T>(history: HistoryBuffer<T>) {
  const edit = history.transaction;
  if (!edit) return;
  delete history.transaction;
  if (edit.initial === history.last) return;
  pushPast(history, edit.initial);
  history.future = [];
  history.lastTime = -Infinity;
}

/** 同步记录一次外部状态变更；当 snapshot 与 last 相同时（如 undo/redo 同步回放），自动跳过。 */
export function recordHistoryChange<T>(history: HistoryBuffer<T>, next: T, now: number): void {
  if (history.last === next) return;
  if (history.transaction) {
    history.last = next;
    return;
  }
  if (now - history.lastTime > MERGE_MS || history.past.length === 0) {
    pushPast(history, history.last);
  }
  history.future = [];
  history.lastTime = now;
  history.last = next;
}

/** 同步推进一步撤销，确保长按 Ctrl+Z 连续触发时不会因 React useEffect 滞后而丢步（AUDIT-P2-09）。 */
export function stepUndo<T>(history: HistoryBuffer<T>): T | undefined {
  const previous = history.past.pop();
  if (previous === undefined) return undefined;
  history.future.push(history.last);
  history.last = previous;
  history.lastTime = 0;
  return previous;
}

/** 同步推进一步重做，确保长按 Ctrl+Shift+Z / Ctrl+Y 连续触发时不丢步（AUDIT-P2-09）。 */
export function stepRedo<T>(history: HistoryBuffer<T>): T | undefined {
  const next = history.future.pop();
  if (next === undefined) return undefined;
  history.past.push(history.last);
  history.last = next;
  history.lastTime = 0;
  return next;
}

/**
 * 撤销 / 重做：记住每一步之前的项目（项目是不可变对象，存引用就行）。
 * 拖动一路下来、连续打字都并成一步。打开另一个项目时编辑器会重建，历史跟着清空。
 */
export function useHistory(project: StudioProject, setProject: Dispatch<SetStateAction<StudioProject | undefined>>) {
  const state = useRef<HistoryBuffer<StudioProject>>({ past: [], future: [], last: project, lastTime: 0 });
  const [info, setInfo] = useState({ canUndo: false, canRedo: false });
  const closing = useRef(false);
  const [commit, requestCommit] = useReducer((n: number) => n + 1, 0);
  const updateInfo = useCallback(() => {
    const canUndo = state.current.past.length > 0;
    const canRedo = state.current.future.length > 0;
    setInfo((current) => current.canUndo === canUndo && current.canRedo === canRedo ? current : { canUndo, canRedo });
  }, []);

  useLayoutEffect(() => {
    const history = state.current;
    recordHistoryChange(history, project, performance.now());
    // 最后一笔预览与松手可能在同一批 React 更新中，先接收最终项目，再提交这一次编辑。
    if (closing.current) {
      endHistoryTransaction(history);
      closing.current = false;
    }
    updateInfo();
  }, [project, commit, updateInfo]);

  const beginTransaction = useCallback(() => beginHistoryTransaction(state.current), []);
  const endTransaction = useCallback(() => {
    if (!state.current.transaction || closing.current) return;
    closing.current = true;
    requestCommit();
  }, []);

  const undo = useCallback(() => {
    const history = state.current;
    const previous = stepUndo(history);
    if (!previous) return;
    updateInfo();
    setProject(previous);
  }, [setProject, updateInfo]);

  const redo = useCallback(() => {
    const history = state.current;
    const next = stepRedo(history);
    if (!next) return;
    updateInfo();
    setProject(next);
  }, [setProject, updateInfo]);

  /** 下一次改动单独算一步（删除、粘贴这类一次性操作，以及每次开始拖动前调用）。 */
  const checkpoint = useCallback(() => {
    if (!state.current.transaction) state.current.lastTime = -Infinity;
  }, []);

  return { undo, redo, checkpoint, beginTransaction, endTransaction, ...info };
}
