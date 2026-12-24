// Read-only checks for a single game the user designates. The page runs in a
// disposable, offline browser, never inside the authenticated Studio origin.
import { chromium } from "playwright-core";
import { readFile, stat, lstat, realpath } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

const LIMIT = 24 * 1024 * 1024;
export const screens = {
  desktop: [1280, 800],
  landscape: [844, 390],
  portrait: [390, 844],
};
const entry = "https://game-audit.invalid/index.html";
const csp =
  "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; connect-src data: blob:; worker-src blob:; img-src data: blob:; font-src data: blob:; media-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";
export async function bindHtmlFile(file) {
  if (!file || ![".html", ".htm"].includes(extname(file).toLowerCase()))
    throw Error("请在启动时选择单个本机 HTML 游戏文件。");
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|\\\\|\/\/)/i.test(file)) throw Error("仅支持本地文件路径。");
  const path = resolve(file);
  if ((await lstat(path)).isSymbolicLink()) throw Error("请选择原始 HTML 文件。");
  const canonical = await realpath(path);
  return async () => {
    if ((await realpath(path)) !== canonical || (await lstat(path)).isSymbolicLink())
      throw Error("所选文件位置已改变，请重新连接。");
    const s = await stat(canonical);
    if (!s.isFile() || s.size > LIMIT) throw Error("仅支持 24 MiB 以内的单个 HTML 文件。");
    const content = await readFile(canonical);
    if (!content.length || content.length > LIMIT) throw Error("所选 HTML 文件为空或过大。");
    return content;
  };
}

function sample(png) {
  // Compare the entire frame against the corner color. A static menu on its
  // own is not a failure. A second sample guards against an early loading frame.
  const { data, width, height } = png;
  const background = Buffer.alloc(data.length, data.subarray(0, 4));
  return pixelmatch(data, background, null, width, height, { threshold: 0.03, includeAA: true }) / (width * height);
}
export function compareFrames(before, after) {
  const a = PNG.sync.read(before),
    b = PNG.sync.read(after);
  const width = a.width,
    height = a.height;
  if (width !== b.width || height !== b.height) throw Error("需要相同尺寸的帧");
  const ratio =
    pixelmatch(a.data, b.data, null, width, height, { threshold: 0.04, includeAA: true }) / (width * height);
  const flat = sample(a) < 0.0005 && sample(b) < 0.0005;
  return { uniformFrames: flat, changedPct: +(ratio * 100).toFixed(2) };
}

// Observe first draws without copying pixels or exposing the page to a host callback.
// Offscreen, worker and GPU canvases deliberately report "unknown".
function observeSurfaces() {
  const observed = new WeakSet();
  const drawn = new WeakSet();
  const c = HTMLCanvasElement.prototype;
  const get = c.getContext;
  c.getContext = function (...args) {
    const context = Reflect.apply(get, this, args);
    if (context && ["webgl", "webgl2", "experimental-webgl", "2d"].includes(args[0])) observed.add(this);
    return context;
  };
  const hooks = [
    [
      window.CanvasRenderingContext2D,
      [
        "fillRect",
        "strokeRect",
        "fill",
        "stroke",
        "fillText",
        "strokeText",
        "putImageData",
        "drawImage",
        "drawFocusIfNeeded",
      ],
    ],
    [window.WebGLRenderingContext, ["drawElements", "drawArrays"]],
    [
      window.WebGL2RenderingContext,
      [
        "drawElements",
        "drawArrays",
        "drawElementsInstanced",
        "drawArraysInstanced",
        "drawRangeElements",
        "blitFramebuffer",
      ],
    ],
  ];
  for (const [type, methods] of hooks) {
    if (!type) continue;
    for (const name of methods) {
      const original = type.prototype[name];
      if (typeof original !== "function") continue;
      type.prototype[name] = function (...args) {
        const result = Reflect.apply(original, this, args);
        if (this.canvas) drawn.add(this.canvas);
        return result;
      };
    }
  }
  Object.defineProperty(window, "__acSurfaceDrawn", {
    value: (canvas) => (observed.has(canvas) ? drawn.has(canvas) : null),
  });
}

export async function offlinePage(browser, html, name, { step = false, draws = false } = {}) {
  const [width, height] = screens[name],
    touch = name !== "desktop";
  const ctx = await browser.newContext({
    viewport: { width, height },
    locale: "zh-CN",
    isMobile: touch,
    hasTouch: touch,
    deviceScaleFactor: 1,
    acceptDownloads: false,
    offline: true,
    serviceWorkers: "block",
    permissions: [],
  });
  let blocked = 0,
    loaded = false;
  const errors = [];
  try {
    if (draws) await ctx.addInitScript(observeSurfaces);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await ctx.route("**/*", (route) => {
      if (!loaded && route.request().url() === entry && route.request().isNavigationRequest()) {
        loaded = true;
        return route.fulfill({
          status: 200,
          body: html,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": csp,
            "Cache-Control": "no-store",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
          },
        });
      }
      blocked++;
      return route.abort();
    });
    page.on("popup", (child) => void child.close().catch(() => {}));
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
    page.on("pageerror", (e) => {
      if (errors.length < 4)
        errors.push({
          category: ["ReferenceError", "TypeError", "SyntaxError", "RangeError"].includes(e.name) ? e.name : "Error",
          line: String(e.stack || "")
            .match(/index\.html:(\d+):(\d+)/)
            ?.slice(1, 3)
            .map(Number),
        });
    });
    let policyBlocks = 0;
    page.on("console", (m) => {
      if (m.type() === "error" && /content security policy|refused to load|refused to connect/i.test(m.text()))
        policyBlocks++;
    });
    // Use a fresh context for each file and device. Install before any game timers.
    if (step) {
      const now = Date.now();
      await page.clock.install({ time: new Date(now - 60000) });
      await page.clock.pauseAt(new Date(now));
    }
    await page.goto(entry, { waitUntil: "domcontentloaded", timeout: 10000 });
    return { page, ctx, diagnostics: () => ({ blocked, policyBlocks, errors: [...errors] }) };
  } catch (e) {
    await ctx.close().catch(() => {});
    throw e;
  }
}

async function inspectScreen(browser, html, name, images) {
  const [width] = screens[name],
    touch = name !== "desktop";
  const { ctx, page, diagnostics } = await offlinePage(browser, html, name, { draws: true });
  try {
    const loadedAt = performance.now();
    const samplesMs = [];
    async function sampleAfter(ms) {
      const elapsed = performance.now() - loadedAt;
      if (elapsed < ms) await page.waitForTimeout(Math.ceil(ms - elapsed));
      const buffer = await page.screenshot({ type: "png" });
      samplesMs.push(Math.round(performance.now() - loadedAt));
      return buffer;
    }
    const first = await sampleAfter(480);
    const second = await sampleAfter(samplesMs[0] + 750);
    let comparison = compareFrames(first, second);
    let latePaint = false;
    if (comparison.uniformFrames) {
      // Distinguish a slow initial render from a sustained flat frame.
      const later = await sampleAfter(Math.max(3000, samplesMs[1] + 600));
      comparison = compareFrames(first, later);
      latePaint = !comparison.uniformFrames;
    }
    const metrics = await page.evaluate(() => {
      const shown = (el) => {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return false;
        return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true });
      };
      // Include common touch divs, also in titles with a window-level pointer listener.
      // These are hit-test candidates. Absence of a button is not evidence of missing input.
      const native = 'button,[role="button"],[role="slider"],input,a[href],[data-key],[data-action],[tabindex="0"]';
      const custom = "[id],[class],[onpointerdown],[ontouchstart]";
      const buttons = [...document.querySelectorAll(native + "," + custom)].filter((el) => {
        if (!el.matches(native)) {
          if (
            !matchMedia("(pointer:coarse)").matches ||
            (!/(?:^|[-_\s])(stick|joystick|jump|dpad|touchpad|thumbstick)(?:$|[-_\s])/i.test(
              el.id + " " + el.getAttribute("class"),
            ) &&
              !el.matches("[onpointerdown],[ontouchstart]"))
          )
            return false;
          if (el.closest(native)) return false;
        }
        return shown(el) && !el.matches(":disabled");
      });
      let clipped = 0,
        covered = 0,
        pointerPassThrough = 0;
      const suspect = [];
      for (const [index, el] of buttons.entries()) {
        const rect = el.getBoundingClientRect();
        const mid = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        let reason;
        if (rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) {
          clipped++;
          reason = "clipped";
        } else if (!el.matches(native) && getComputedStyle(el).pointerEvents === "none") {
          // A virtual stick may only visualize coordinates handled on the window.
          pointerPassThrough++;
        } else if (!mid || !el.contains(mid)) {
          covered++;
          reason = "covered";
        }
        if (reason && suspect.length < 4)
          suspect.push({ index, reason, xywh: [rect.left, rect.top, rect.width, rect.height].map(Math.round) });
      }
      const surfaces = [...document.querySelectorAll("canvas")].filter(shown);
      const main = surfaces.filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          Math.max(0, Math.min(innerWidth, r.right) - Math.max(0, r.left)) *
            Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top)) >=
          0.4 * innerWidth * innerHeight
        );
      });
      const draws = main.map((el) => window.__acSurfaceDrawn(el));
      return {
        canvas: surfaces.length,
        majorCanvases: main.length,
        painted: draws.filter((x) => x === true).length,
        unpainted: draws.filter((x) => x === false).length,
        visibleControls: buttons.length,
        clipped,
        covered,
        pointerPassThrough,
        ...(suspect.length ? { suspect } : {}),
        overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        cssPixels: [innerWidth, innerHeight],
      };
    });
    const { errors, blocked, policyBlocks } = diagnostics();
    const flags = [];
    if (errors.length) flags.push("runtime_error");
    if (comparison.uniformFrames) flags.push("possible_blank_frame");
    if (metrics.unpainted && !metrics.painted) flags.push("no_draw_observed");
    if (blocked || policyBlocks) flags.push("blocked_resource");
    if (metrics.clipped || metrics.overflowX > 1) flags.push("layout_overflow");
    if (metrics.covered) flags.push("possible_obscured_control");
    if (touch && metrics.cssPixels[0] !== width) flags.push("viewport_width_mismatch");
    return {
      report: {
        device: name,
        ...metrics,
        ...comparison,
        samplesMs,
        ...(latePaint ? { latePaint: true } : {}),
        errors,
        blocked,
        policyBlocks,
        flags,
      },
      ...(images ? { image: await page.screenshot({ type: "jpeg", quality: 68 }) } : {}),
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function launchBrowser(channel = "msedge") {
  return chromium.launch({ headless: true, channel, chromiumSandbox: true, timeout: 18000 });
}

export async function auditHtml(html, { devices = Object.keys(screens), images = false, channel = "msedge" } = {}) {
  if (!Buffer.isBuffer(html)) html = Buffer.from(html);
  if (!html.length || html.length > LIMIT) throw Error("请选择完整单文件 HTML，大小限制为 24 MiB");
  if (
    !Array.isArray(devices) ||
    !devices.length ||
    devices.length > 3 ||
    new Set(devices).size !== devices.length ||
    devices.some((k) => typeof k !== "string" || !Object.hasOwn(screens, k))
  )
    throw Error("请选择 1–3 个不同的内置窗口尺寸");
  const browser = await launchBrowser(channel);
  const results = [],
    shots = [];
  try {
    for (const device of devices) {
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("timeout")), 20000);
        });
        const result = await Promise.race([inspectScreen(browser, html, device, images), timeout]);
        results.push(result.report);
        if (result.image) shots.push({ device, bytes: result.image });
      } catch (e) {
        results.push({
          device,
          flags: ["inspection_inconclusive"],
          reason: e?.message === "timeout" ? "timeout" : "browser_or_measurement_error",
        });
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  const flags = new Set(results.flatMap((r) => r.flags));
  const tips = [];
  if (flags.has("possible_blank_frame"))
    tips.push(
      "The frame was still nearly uniform after the delayed check (at least 3 seconds after DOM ready). Check that initialization reaches the renderer. Longer load times are possible.",
    );
  if (results.some((r) => r.latePaint))
    tips.push("At least one view was nearly uniform in both early samples but showed content on delayed recheck.");
  if (flags.has("no_draw_observed"))
    tips.push(
      "A large 2D or WebGL surface exists without observed draw calls. Check initialization and the render loop. Worker and GPU rendering are not covered.",
    );
  if (flags.has("blocked_resource"))
    tips.push("Recheck the standalone bundle for external or policy-blocked dependencies.");
  if (flags.has("viewport_width_mismatch")) tips.push("Check the viewport meta tag and mobile layout.");
  if (flags.has("inspection_inconclusive")) tips.push("At least one check did not complete. Do not claim it passed.");
  if (flags.has("runtime_error"))
    tips.push("Check the first reported error location in the bundled HTML. Rebuild before evaluating layout.");
  if (flags.has("layout_overflow") || flags.has("possible_obscured_control"))
    tips.push("Inspect the affected viewport and confirm controls can be reached.");
  if (results.some((r) => r.pointerPassThrough))
    tips.push(
      "Some custom touch indicators pass pointer events through. Input may be handled globally. Test touch before diagnosing control failure.",
    );
  return {
    summary: {
      version: 1,
      sha256: createHash("sha256").update(html).digest("hex"),
      bytes: html.length,
      status: flags.size ? "review" : "no_startup_warnings",
      devices: results,
      tips,
      scope:
        "Offline startup only. Visual samples after DOM ready (samplesMs). Recheck after 3s if both are uniform. Instrumented 2D/WebGL draws and likely DOM control bounds. No player inputs, no win/lose assertions, no physical device. Scripts, networks or media blocked by the offline policy can alter behavior.",
    },
    shots,
  };
}
