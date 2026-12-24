import { toCanvas } from "html-to-image";
import { hudMarkup, style } from "./game-hud";
import { measureScene, type ScreenRect } from "./visibility";
import { defaultRules, type SceneDoc } from "./model";
import type { GameView, PhoneView } from "./view";

// A sandboxed, script-free HUD only. No editor chrome, chat, connection link, desktop,
// external CSS, assets or model-generated HTML enter the captured root.
async function measureHud(
  view: GameView,
  doc: SceneDoc,
  width: number,
  height: number,
  layout: (controls: ScreenRect[]) => void,
) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  iframe.style.cssText =
    "position:fixed;left:-12000px;top:0;pointer-events:none;border:0;width:" + width + "px;height:" + height + "px";
  const loaded = new Promise<void>((resolve) => {
    iframe.onload = () => resolve();
  });
  // A phone has coarse input even when the host browser has a mouse.
  const touch = style.replace("(pointer:coarse)", "(min-width:1px)");
  iframe.srcdoc =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>' +
    touch +
    "</style><body>" +
    hudMarkup("") +
    "</body></html>";
  document.body.append(iframe);
  let timer = 0;
  try {
    const limit = new Promise<never>((_, fail) => {
      timer = window.setTimeout(() => fail(Error("触控界面渲染超时")), 4000);
    });
    await Promise.race([loaded, limit]);
    const s = view.status();
    if (!s) throw Error("试玩已停止");
    const root = iframe.contentDocument!.getElementById("screen")!;
    const el = (sel: string) => root.querySelector<HTMLElement>(sel)!;
    const r = doc.rules ?? defaultRules;
    el("h1").textContent = doc.title;
    const hasGoal = r.goalMode !== "explore" && doc.objects.some((o) => !o.hidden && o.role === "goal");
    const count = s.total ? " " + s.collected.length + " / " + s.total : "";
    el("#score").textContent = !hasGoal
      ? "探索" + count
      : r.goalMode === "race"
        ? "竞速"
        : s.total
          ? "收集" + count
          : "抵达终点";
    const sec = r.timeLimit ? Math.ceil(Math.max(0, r.timeLimit - s.time)) : s.time;
    el("#elapsed").textContent = [Math.floor(sec / 60), Math.floor(sec) % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    const status = el("#status");
    status.classList.toggle("ready", s.time === 0);
    const remaining = s.total - s.collected.length;
    status.textContent =
      s.time === 0
        ? doc.objective ||
          (hasGoal
            ? r.goalMode === "race" || !s.total
              ? "抵达终点"
              : "收齐 " + s.total + " 个物品，抵达终点"
            : "自由探索")
        : hasGoal && s.nearGoal && remaining
          ? "还需要收集 " + remaining + " 个物品"
          : hasGoal && !remaining
            ? "前往终点"
            : "";
    status.hidden = !status.textContent || s.won || s.timedOut;
    if (!r.jump) el("#jump").style.display = "none";
    el("#restart").removeAttribute("disabled");
    const controls: ScreenRect[] = [];
    for (const e of root.querySelectorAll<HTMLElement>("button,.stats,#status")) {
      const { x, y, width, height } = e.getBoundingClientRect();
      if (width && height) controls.push({ x, y, width, height, control: e.dataset.key ?? (e.id || e.className) });
    }
    if (!controls.some((c) => c.control === "KeyW")) throw Error("没有测到触控区");
    layout(controls);
    const layer = await Promise.race([toCanvas(root, { width, height, pixelRatio: 1, skipFonts: true }), limit]);
    return { layer, controls };
  } finally {
    window.clearTimeout(timer);
    iframe.remove();
  }
}

export async function inspectFrame(view: GameView, doc: SceneDoc, device?: PhoneView, ids?: string[]) {
  const { camera: live, nodes } = view.inspection();
  if (!device) {
    const frame = view.preview();
    const { clientWidth: w, clientHeight: h } = view.inspection().canvas;
    return { frame, summary: JSON.stringify({ device: "current", ...measureScene(nodes, live, w, h, null, ids) }) };
  }
  const [width, height] = device === "phone_landscape" ? [844, 390] : [390, 844];
  let info!: ReturnType<typeof measureScene>;
  let frame!: HTMLCanvasElement;
  const { layer, controls } = await measureHud(view, doc, width, height, (regions) => {
    // Capture coordinates, world transforms and pixels in the same browser task.
    const rendered = view.phoneFrame(device);
    frame = rendered.frame;
    info = measureScene(nodes, rendered.camera, width, height, regions, ids);
  });
  frame.getContext("2d")!.drawImage(layer, 0, 0, frame.width, frame.height);
  return {
    frame: frame.toDataURL("image/jpeg", 0.76),
    summary: JSON.stringify({
      device,
      ...info,
      controls: controls.map((c) => c.control),
      hud: "shared offline HTML/CSS, simulated touch layout",
      physicalDeviceTested: false,
    }),
  };
}
