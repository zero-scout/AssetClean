import { randomBytes } from "node:crypto";
import { HttpError } from "./http.ts";
import { validateSceneActions, isControl } from "./scene-agent.ts";

type Repair = {
  id: string;
  revision: number;
  until: number;
  preview: boolean;
  actions: unknown[];
  failed: number[];
};
export type RepairSession = { repair?: Repair; readonly gameToolsVersion?: number };

// Only the most recent rejected edit is eligible. Valid entries stay in this session's
// memory only. Never retry controls, replay a stale version or retain an invalid payload.
export function prepareEdits(
  session: RepairSession,
  actions: unknown[],
  revision: number,
  repairId: unknown,
  preview: boolean,
  now: number,
) {
  if (repairId !== undefined) {
    const cached = session.repair;
    if (
      !cached ||
      cached.id !== repairId ||
      cached.revision !== revision ||
      cached.until <= now ||
      cached.preview !== preview
    )
      throw new HttpError(409, "修复编号已失效或校验模式不匹配，请重新读取场景");
    if (actions.length !== cached.failed.length)
      throw new HttpError(400, "按 failedActions 的顺序提交 " + cached.failed.length + " 个完整的替换动作");
    const combined = cached.actions.slice();
    cached.failed.forEach((k, i) => {
      combined[k - 1] = actions[i];
    });
    actions = combined;
  }
  if (preview && actions.some(isControl)) throw new HttpError(400, "预检只适用于场景编辑，不能试玩或更改历史");
  try {
    validateSceneActions(actions, (session.gameToolsVersion ?? 1) >= 4);
  } catch (error) {
    if (!(error instanceof HttpError) || error.extra?.code !== "invalid_scene_actions") throw error;
    const { failedActions, issues } = error.extra as { failedActions: number[]; issues: unknown[] };
    const partial = actions.length > failedActions.length && !actions.some(isControl);
    const id = partial ? randomBytes(10).toString("hex") : undefined;
    if (id) {
      session.repair = {
        id,
        revision,
        until: now + 300_000,
        preview,
        actions: actions.map((a, i) => (failedActions.includes(i + 1) ? null : a)),
        failed: failedActions,
      };
    }
    throw new HttpError(
      400,
      JSON.stringify({
        code: "invalid_scene_actions",
        applied: false,
        revision,
        failedActions,
        issues,
        ...(id
          ? {
              repairId: id,
              validateOnly: preview,
              expiresInSeconds: 300,
              next: "failedActions is 1-based. Resend just those corrected whole actions in order, with repairId, same validateOnly and baseRevision. Paths are zero-based JSON pointers.",
            }
          : {}),
      }),
    );
  }
  session.repair = undefined;
  return actions;
}
