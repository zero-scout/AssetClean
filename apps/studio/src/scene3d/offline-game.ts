// Built as its own browser IIFE by the scene3d-standalone Vite plugin.
import { defaultRules, type SceneDoc } from "./model";
import { GameView } from "./view";

const byId = (name: string) => document.getElementById(name)!;
const status = byId("status");
const restart = byId("restart") as HTMLButtonElement;
const complete = byId("complete") as HTMLDialogElement;
const notices = byId("notices") as HTMLDialogElement;
const score = byId("score"),
  elapsed = byId("elapsed");
const clock = (seconds: number) =>
  [Math.floor(seconds / 60), Math.floor(seconds) % 60].map((n) => String(n).padStart(2, "0")).join(":");
const failure = (error: unknown) => {
  status.hidden = false;
  status.textContent = error instanceof Error ? error.message : String(error);
};
byId("license").onclick = () => notices.showModal();

async function main() {
  const data: { scene: SceneDoc; models: [string, string][] } = JSON.parse(byId("manifest").textContent!);
  const models = new Map(data.models);
  byId("manifest").remove();
  const game = new GameView(
    byId("stage") as HTMLDivElement,
    {
      select() {},
      transform() {},
      error: failure,
    },
    async (id) => {
      const encoded = models.get(id);
      if (!encoded) throw Error("模型数据不完整，请重新导出");
      const raw = atob(encoded);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      return bytes.buffer;
    },
  );
  await game.setDoc(data.scene);
  await game.play();
  // Reading the objective or choosing a control scheme must not cost game time.
  let ready = true;
  game.suspend(true);
  let best: number | undefined;
  let highscoreKey = "";
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(data.scene));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    highscoreKey =
      "ac-personal-best:" + Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
    const saved = Number(localStorage.getItem(highscoreKey));
    if (Number.isFinite(saved) && saved > 0) best = saved;
  } catch {
    highscoreKey = "";
  }
  const { goalMode, timeLimit, jump } = data.scene.rules ?? defaultRules;
  const hasGoal = goalMode !== "explore" && data.scene.objects.some((o) => o.role === "goal");
  const race = hasGoal && goalMode === "race";
  if (!jump) {
    byId("jump").style.display = "none";
    document.querySelector(".guide")!.textContent = "W A S D 或方向键移动　R 重开";
  }
  elapsed.setAttribute("aria-label", timeLimit ? "倒计时" : "用时");
  const pad = [...document.querySelectorAll<HTMLButtonElement>("[data-key]")];
  const held = new Map<string, string>();
  const keys: Record<string, string> = {
    KeyW: "KeyW",
    KeyS: "KeyS",
    KeyA: "KeyA",
    KeyD: "KeyD",
    ArrowUp: "KeyW",
    ArrowDown: "KeyS",
    ArrowLeft: "KeyA",
    ArrowRight: "KeyD",
    Space: "Space",
  };
  const press = (source: string, code?: string) => {
    const prior = held.get(source);
    if (prior === code) return;
    if (code) {
      if (ready && !notices.open && !done) {
        ready = false;
        game.suspend(false);
      }
      if (![...held.values()].includes(code)) game.input(code, true);
      held.set(source, code);
    } else if (prior) {
      held.delete(source);
      if (![...held.values()].includes(prior)) game.input(prior, false);
    }
    const active = new Set(held.values());
    for (const button of pad) button.setAttribute("aria-pressed", String(active.has(button.dataset.key!)));
  };
  const release = () => {
    for (const source of held.keys()) press(source);
  };
  window.addEventListener("blur", release);
  document.addEventListener("visibilitychange", release);
  byId("license").onclick = () => {
    release();
    game.suspend(true);
    notices.showModal();
  };
  notices.onclose = () => game.suspend(ready || done);
  for (const button of pad) {
    button.onpointerdown = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      press(String(event.pointerId), button.dataset.key);
    };
    button.onlostpointercapture = (event) => press(String(event.pointerId));
  }
  let done = false,
    falls = 0,
    recoveredUntil = 0;
  restart.disabled = false;
  const reset = async () => {
    if (restart.disabled) return;
    restart.disabled = true;
    complete.close();
    release();
    try {
      await game.restart();
      ready = true;
      game.suspend(true);
      done = false;
      falls = recoveredUntil = 0;
    } catch (error) {
      failure(error);
    } finally {
      restart.disabled = false;
    }
  };
  restart.onclick = byId("again").onclick = () => void reset();
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || notices.open || restart.disabled) return;
    if (event.repeat) {
      if (keys[event.code]) event.preventDefault();
      return;
    }
    if (event.code === "KeyR") {
      void reset();
      return;
    }
    if (done || !keys[event.code]) return;
    if (event.code === "Space" && event.target instanceof HTMLButtonElement && event.target.matches(":focus-visible"))
      return;
    event.preventDefault();
    press(event.code, keys[event.code]);
  });
  window.addEventListener("keyup", (event) => press(event.code));
  const refresh = () => {
    const s = game.status();
    if (!s || done || restart.disabled) return;
    elapsed.textContent = clock(timeLimit ? Math.ceil(Math.max(0, timeLimit - s.time)) : s.time);
    const count = s.total ? " " + s.collected.length + " / " + s.total : "";
    score.textContent = !hasGoal ? "探索" + count : race ? "竞速" : s.total ? "收集" + count : "抵达终点";
    if (s.falls > falls) {
      falls = s.falls;
      recoveredUntil = s.time + 1.7;
    }
    let message = "";
    const remaining = s.total - s.collected.length;
    status.classList.toggle("ready", ready);
    if (ready)
      message =
        data.scene.objective ||
        (hasGoal ? (race || !s.total ? "抵达终点" : "收齐 " + s.total + " 个物品，抵达终点") : "自由探索");
    else if (s.time < recoveredUntil)
      message = "已跌落 " + s.falls + (s.checkpoint ? " 次，回到最近的复活点" : " 次，回到起点");
    else if (race && s.time < 2) message = "直接前往终点";
    else if (hasGoal && s.nearGoal && remaining) message = "还需要收集 " + remaining + " 个物品";
    else if (hasGoal && !remaining) message = "前往终点";

    status.hidden = !message || s.won || s.timedOut;
    status.textContent = message;
    if (s.won || s.timedOut) {
      done = true;
      release();
      notices.close();
      byId("end-title").textContent = s.timedOut ? "时间到" : data.scene.victory || "挑战完成";
      byId("record").textContent = s.time.toFixed(2) + " 秒　·　跌落 " + s.falls + " 次";
      const improved = s.won && (best === undefined || s.time < best);
      if (improved) {
        best = s.time;
        if (highscoreKey)
          try {
            localStorage.setItem(highscoreKey, String(best));
          } catch {
            highscoreKey = "";
          }
      }
      const captures = s.total ? "收集 " + s.collected.length + "/" + s.total + "　" : "";
      byId("best").textContent =
        captures +
        (best === undefined
          ? ""
          : (improved ? "★ " : "") + (highscoreKey ? "本机最佳 " : "本次最佳 ") + best.toFixed(2) + " 秒");
      complete.showModal();
    }
  };
  refresh();
  window.setInterval(refresh, 100);
}
main().catch(failure);
