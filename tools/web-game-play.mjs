// Optional interactive state. One human-like input per acknowledgement, no autoplay,
// no game-specific coordinates, program injection, state mutation or solution data.
import Ajv from "ajv";
import { createHash, randomUUID } from "node:crypto";
import { launchBrowser, offlinePage, screens } from "./web-game-audit.mjs";
const keyNames = [
  ..."abcdefghijklmnopqrstuvwxyz0123456789",
  "ArrowUp",
  "ArrowLeft",
  "ArrowDown",
  "ArrowRight",
  "Space",
  "Enter",
  "Escape",
  "Shift",
  "Tab",
  "Backspace",
];
const point = { type: "array", items: { type: "integer", minimum: 0, maximum: 1279 }, minItems: 2, maxItems: 2 };
export const playTool = {
  name: "play_web_game",
  title: "分步试玩这个 HTML 游戏",
  description:
    "Offline Edge playtest with a paused Playwright clock. open(device) loads the current user-selected HTML and returns a screenshot. Inspect it and decide ONE input. Use the latest receipt for each key chord, touch, click or wait. Use observe to recover a receipt without advancing. durationMs advances JS time including animation frames; input is released afterwards. CSS/worker clocks may differ. Each reply contains a JPEG and a new receipt. No scripts, URLs or sequences. close ends the run.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["open", "observe", "key", "touch", "click", "wait", "close"] },
      device: { type: "string", enum: Object.keys(screens), description: "For open only, defaults to desktop." },
      receipt: {
        type: "string",
        maxLength: 36,
        description: "Required for key, touch, click or wait. Use the latest value.",
      },
      durationMs: {
        type: "integer",
        minimum: 16,
        maximum: 2000,
        description: "How much to advance JS time. Defaults to 160 ms, or 480 ms at startup.",
      },
      keys: { type: "array", minItems: 1, maxItems: 4, uniqueItems: true, items: { type: "string", enum: keyNames } },
      points: {
        type: "array",
        items: point,
        minItems: 1,
        maxItems: 2,
        description: "One [x,y] for a click, one or two simultaneous [x,y] for touch. CSS pixels.",
      },
      to: { ...point, description: "Optional endpoint for a single-finger drag in CSS pixels." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};
function error(code, hint) {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ code, hint }) }] };
}
const actionFields = {
  open: ["device", "durationMs"],
  observe: ["receipt"],
  close: ["receipt"],
  wait: ["receipt", "durationMs"],
  key: ["receipt", "durationMs", "keys"],
  click: ["receipt", "durationMs", "points"],
  touch: ["receipt", "durationMs", "points", "to"],
};
const validateInput = new Ajv({ strict: true }).compile(playTool.inputSchema);
function invalidField(args, device) {
  if (!validateInput(args)) {
    const problem = validateInput.errors[0];
    const field = problem.instancePath || (problem.keyword === "required" ? "/action" : "/");
    return { field, reason: problem.keyword };
  }
  if (Object.keys(args).some((k) => k !== "action" && !actionFields[args.action].includes(k)))
    return { field: "/", reason: "unexpected_field_for_action", allowed: ["action", ...actionFields[args.action]] };
  if (args.action === "key" && !args.keys) return { field: "/keys", reason: "required" };
  if (args.action === "touch" && device === "desktop") return { field: "/action", reason: "touch_requires_mobile" };
  if (args.action === "touch" || args.action === "click") {
    if (!args.points) return { field: "/points", reason: "required" };
    if (args.points.length > 1 && (args.action === "click" || args.to))
      return { field: "/points", reason: "single_point_only" };
    const inBounds = (p) => p.every((n, i) => n < screens[device][i]);
    const invalid = args.points.findIndex((p) => !inBounds(p));
    if (invalid >= 0) return { field: "/points/" + invalid, reason: "outside_viewport", cssPixels: screens[device] };
    if (args.to && !inBounds(args.to)) return { field: "/to", reason: "outside_viewport", cssPixels: screens[device] };
  }
}
const fingerprint = (buf) => createHash("sha256").update(buf).digest("hex");
async function input(run, args, ms) {
  const { page, cdp } = run;
  if (args.action === "key") {
    try {
      for (const key of args.keys) await page.keyboard.down(key);
      await page.clock.runFor(ms);
    } finally {
      for (const key of [...args.keys].reverse()) await page.keyboard.up(key).catch(() => {});
    }
  } else if (args.action === "touch") {
    const tx = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const points = args.points.map(([x, y], id) => ({ x, y, id }));
    await tx("touchStart", points);
    try {
      if (args.to) {
        const [{ x, y }] = points;
        const slices = Math.min(6, Math.ceil(ms / 16));
        for (let i = 1; i <= slices; i++) {
          await tx("touchMove", [
            { id: 0, x: x + ((args.to[0] - x) * i) / slices, y: y + ((args.to[1] - y) * i) / slices },
          ]);
          await page.clock.runFor(Math.floor((ms * i) / slices) - Math.floor((ms * (i - 1)) / slices));
        }
      } else await page.clock.runFor(ms);
    } finally {
      await tx("touchEnd", []);
    }
  } else {
    if (args.action === "click") await page.mouse.click(...args.points[0]);
    await page.clock.runFor(ms);
  }
}

export function createPlaySession(read, { channel, idleMs = 300000 } = {}) {
  let run,
    browser,
    idle,
    busy = false,
    calls = 0;
  async function close() {
    clearTimeout(idle);
    run = undefined;
    const prev = browser;
    browser = undefined;
    await prev?.close().catch(() => {});
  }
  function expire() {
    clearTimeout(idle);
    idle = setTimeout(() => void close(), idleMs);
    idle.unref();
  }
  async function step(args) {
    const invalid = invalidField(args, run?.device ?? "desktop");
    if (invalid) {
      const hint =
        invalid.field === "/durationMs"
          ? "Use 16–2000 milliseconds. For longer movement inspect the next frame first."
          : "Check this field. No input was applied. Reuse the current receipt.";
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ code: "invalid_input", ...invalid, applied: false, hint }) }],
      };
    }
    if (args.action === "close") {
      if (run && args.receipt !== undefined && args.receipt !== run.receipt)
        return error("stale_input", "Session unchanged. Observe the latest step before closing.");
      await close();
      return { content: [{ type: "text", text: '{"closed":true}' }] };
    }
    if (!run && args?.action !== "open")
      return error("not_open", "Start with open. Sessions expire after five idle minutes.");
    const start = args.action === "open",
      observing = args.action === "observe";
    if (!start && !observing && args.receipt !== run.receipt)
      return error("stale_input", "No input applied. Use observe to recover the current receipt.");
    const bytes = await read().catch(() => null);
    if (!bytes) {
      await close();
      return error("file_unavailable", "Verify the user-selected HTML.");
    }
    const sha256 = fingerprint(bytes);
    const ms = observing ? 0 : (args.durationMs ?? (start ? 480 : 160));
    if (start) {
      await close();
      const device = args.device ?? "desktop";
      browser = await launchBrowser(channel);
      const session = await offlinePage(browser, bytes, device, { step: true });
      const cdp = await session.ctx.newCDPSession(session.page);
      run = { ...session, device, sha256, cdp, elapsedMs: 0, sequence: 0, receipt: randomUUID() };
      run.origin = await run.page.evaluate(() => performance.now());
    } else if (sha256 !== run.sha256) {
      await close();
      return error("game_changed", "The HTML changed. No input applied. Use open for the new version.");
    }
    const before = await run.page.evaluate(() => performance.now());
    if (Math.abs(before - run.origin - run.elapsedMs) > 1) throw Error("clock");
    if (ms) {
      await input(run, args, ms);
      run.elapsedMs += ms;
      run.receipt = randomUUID();
      if (!start) run.sequence++;
    }
    const stamp = await run.page.evaluate(() => performance.now());
    if (Math.abs(stamp - run.origin - run.elapsedMs) > 1) throw Error("clock");
    const shot = await run.page.screenshot({ type: "jpeg", quality: 68, timeout: 8000 });
    const meta = {
      sha256,
      device: run.device,
      cssPixels: screens[run.device],
      receipt: run.receipt,
      sessionToolCalls: calls,
      sequence: run.sequence,
      elapsedMs: run.elapsedMs,
      advancedMs: ms,
      clock: "paused_js",
      ...run.diagnostics(),
    };
    return {
      content: [
        { type: "text", text: JSON.stringify(meta) },
        { type: "image", mimeType: "image/jpeg", data: shot.toString("base64") },
      ],
    };
  }
  async function call(args) {
    calls++;
    if (busy) return error("input_pending", "Wait for the preceding step.");
    clearTimeout(idle);
    busy = true;
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("timeout")), 45000);
      });
      return await Promise.race([step(args), deadline]);
    } catch (e) {
      await close();
      return error(
        e.message === "clock" ? "clock_drift" : "play_inconclusive",
        "Could not verify or advance this run. Session closed. Check a real-time preview before drawing conclusions.",
      );
    } finally {
      clearTimeout(timer);
      busy = false;
      if (run) expire();
    }
  }
  return { call, close };
}
