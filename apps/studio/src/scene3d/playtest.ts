import { defaultRules, type SceneDoc } from "./model";
import { createPhysics, type PlayState } from "./physics";
import { makePlanner, type Plan } from "./route";
import {
  HZ,
  MAX_TICKS,
  checkInputs,
  endReason,
  lastState,
  recordTick,
  startTrace,
  type PlayTrace,
  type Run,
  type TestRequest,
  type Outcome,
} from "./playtrace";

export type RunOptions = {
  reference?: PlayTrace;
  signal?: AbortSignal;
  progress?: (state: PlayState) => void;
  now?: () => number;
  budgetMs?: number;
  localRecording?: boolean;
};

/** Work on a fresh world. Only legal directional input and jump edges reach the controller. */
export async function runPlaytest(doc: SceneDoc, request: TestRequest, options: RunOptions = {}): Promise<Run> {
  const { reference, signal, progress } = options;
  const now = options.now ?? (() => performance.now()),
    start = now();
  if (signal?.aborted) throw new DOMException("已取消测试", "AbortError");
  const mode = request.mode;
  const steps =
    mode === "replay"
      ? reference?.inputs
      : mode === "route"
        ? checkInputs(request.inputs, options.localRecording ? MAX_TICKS : 80)
        : undefined;
  if (mode === "replay" && !steps?.length) throw Error("请先记录一条对照路线。");
  if (mode !== "route" && request.inputs !== undefined) throw Error("只有自定义路线可传入 inputs。");
  const cfg = doc.rules ?? defaultRules;
  const sim = await createPhysics(doc);
  let lastYield = now(),
    target: string | undefined;
  try {
    const trace = startTrace(doc, mode, sim.state());
    const state = () => lastState(trace);
    const done = () => state().won || state().timedOut || trace.states.length > MAX_TICKS;
    const tick = (x: number, z: number, jump: boolean) => {
      sim.step(1 / HZ, x, z, jump);
      recordTick(trace, x, z, jump, sim.state());
    };
    const finish = (outcome: Outcome, reason?: string): Run => ({
      trace,
      outcome,
      target: outcome === "won" ? undefined : target,
      reason,
      elapsedMs: Math.round(now() - start),
    });
    const checkpoint = async () => {
      if (signal?.aborted) throw new DOMException("已取消测试", "AbortError");
      if (now() - lastYield > 12) {
        progress?.(state());
        await new Promise<void>((r) => setTimeout(r, 0));
        lastYield = now();
        if (signal?.aborted) throw new DOMException("已取消测试", "AbortError");
      }
      return now() - start < (options.budgetMs ?? 9000);
    };
    const exhausted = () => {
      trace.truncated = true;
      return finish("limit", "已到本轮计算时限，可以缩短路线再测。");
    };
    if (steps) {
      for (const input of steps) {
        for (let i = 0; i < input.ticks && !done(); i++) {
          if ((trace.states.length & 31) === 1 && !(await checkpoint())) return exhausted();
          tick(input.x, input.z, !!input.jump && i === 0);
        }
        if (done()) break;
      }
      return finish(
        endReason(trace),
        reference?.truncated && mode === "replay" ? "只对比保留下来的前 90 秒输入。" : undefined,
      );
    }

    const groundWait = async (maximum: number) => {
      for (let i = 0; i < maximum && !done() && !state().grounded; i++) {
        if ((i & 31) === 0 && !(await checkpoint())) return false;
        tick(0, 0, false);
      }
      return true;
    };
    if (!(await groundWait(HZ * 2))) return exhausted();
    if (state().won || state().timedOut) return finish(endReason(trace));
    if (!state().grounded || state().falls)
      return finish(state().falls ? "fell" : "blocked", "出生点未能稳定落地，请检查初始高度与脚下碰撞体。");
    if (cfg.goalMode === "explore" || !doc.objects.some((o) => !o.hidden && o.role === "goal")) {
      // An exploration scene has no victory assertion. Exercise a short real movement instead.
      for (let i = 0; i < 60 && !done(); i++) tick(0, i < 30 ? -1 : 0, false);
      if (!(await groundWait(HZ * 2))) return exhausted();
      if (state().falls) return finish("fell", "短程移动后跌落，请检查出生点前方。");
      return finish(
        "explore",
        cfg.goalMode === "explore" ? "自由探索只检查出生和短程移动。" : "没有可见终点，只检查出生和短程移动。",
      );
    }
    const planner = makePlanner(doc);
    while (!done()) {
      const available = planner.remaining(state());
      target = available[0]?.id;
      let plan: Plan | undefined;
      for (const candidate of available) {
        if (!(await checkpoint())) return exhausted();
        const p = planner.route(state(), candidate);
        if (p && (!plan || p.cost < plan.cost)) plan = p;
        if (p && p.path.length === 1) break;
      }
      if (!plan)
        return finish("no-route", "在当前跳跃范围和碰撞体之间没有找到路线。可检查目标下方的地面或换一条手动路线。");
      target = plan.target.id;
      const count = state().collected.length;
      for (const {
        to: [x, z],
        jump,
        floor,
      } of plan.path) {
        let best = Infinity,
          lastGain = 0,
          ticks = 0;
        while (!done()) {
          const a = state();
          if (a.falls) return finish("fell", "移动中跌落。检查上一处落脚点、平台间距和起跳高度。");
          if (a.grounded && a.collected.length > count) break;
          const dx = x - a.position[0],
            dz = z - a.position[2],
            distance = Math.hypot(dx, dz);
          if (
            a.grounded &&
            (!jump || ticks > 5) &&
            distance < 0.06 &&
            Math.hypot(a.velocity[0], a.velocity[2]) < 0.65
          )
            break;
          if (distance < best - 0.025) {
            best = distance;
            lastGain = ticks;
          }
          if (ticks - lastGain > Math.max(1.1, (cfg.jump * 2) / cfg.gravity + 0.4) * HZ)
            return finish(
              "blocked",
              floor
                ? "未到达落脚点 " + floor + "。请检查跳跃范围和上方空间。"
                : "角色未能继续靠近目标，请检查通道宽度和阻挡。",
            );
          if ((ticks & 31) === 0 && !(await checkpoint())) return exhausted();
          // Brake before a corner; use the same acceleration limit as the real player.
          const gain = distance < 0.025 ? 0 : Math.min(1, Math.sqrt(2 * 48 * distance) / cfg.speed) / distance;
          const vx = +(dx * gain).toFixed(4),
            vz = +(dz * gain).toFixed(4);
          for (let k = 0; k < 4 && !done() && !state().falls; k++) {
            tick(vx, vz, !!jump && ticks === 0);
            ticks++;
          }
        }
        if (done() || state().collected.length > count) break;
      }
      if (done()) break;
      if (state().collected.length === count)
        return finish("blocked", "已靠近目标但没有触发，检查目标高度、收集条件和碰撞体。");
    }
    if (!state().won && !state().timedOut) trace.truncated = true;
    return finish(endReason(trace));
  } finally {
    sim.dispose();
  }
}
