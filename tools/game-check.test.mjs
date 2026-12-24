import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PNG } from "pngjs";
import { checkServerOptions, checkTool, gameCheckInstructions } from "./game-check.mjs";
import { clientOptions, parseGameArgs, verifyGameTools } from "./game-codex.mjs";
import { createGameReview } from "./game-tool-review.mjs";
import { auditHtml, bindHtmlFile, compareFrames } from "./web-game-audit.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const read = (body) => JSON.parse(body.content[0].text);
const browser = {
  skip: process.env.SKIP_GAME_BROWSER === "1" ? "Requires local Microsoft Edge" : false,
  timeout: 150000,
};
const page =
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style>';
const staticCanvas =
  '<canvas></canvas><script>document.querySelector("canvas").getContext("2d").fillRect(20,20,130,80)</script>';
const blank = page + '<canvas></canvas><script>document.querySelector("canvas").getContext("2d")</script>';

it("uses an opt-in, one-file local tool alongside the exact studio inventory", () => {
  const path = resolve("index.html");
  const endpoint = "http://localhost:9876/api/mcp/canvas/acb_" + "b".repeat(24);
  const args = parseGameArgs(["--report", "--check", "index.html"]);
  assert.equal(args.checkFile, path);
  assert.equal(args.report, true);
  assert.equal(parseGameArgs([]).checkFile, undefined);
  for (const invalid of [
    ["--check"],
    ["--check", "https://example.org/demo.html"],
    ["--check", "main.js"],
    ["--check", "a.html", "--check", "b.html"],
    ["--images"],
    [endpoint],
  ])
    assert.throws(() => parseGameArgs(invalid));
  const { config, developerInstructions } = clientOptions(endpoint, "sandbox", args.model, path);
  assert.deepEqual(config.mcp_servers.webcheck, checkServerOptions(path));
  assert.ok(!config.mcp_servers.webcheck.args.includes("--images"));
  assert.ok(!developerInstructions.includes(path));
  const game = {
    name: "assetclean",
    tools: Object.fromEntries(config.mcp_servers.assetclean.enabled_tools.map((t) => [t, {}])),
  };
  const helper = { name: "webcheck", tools: { [checkTool.name]: {} } };
  assert.equal(verifyGameTools([game, helper], path).length, 6);
  assert.equal(verifyGameTools([game, helper]), null);
  assert.equal(verifyGameTools([game], path), null);
  assert.equal(verifyGameTools([game, helper, helper], path), null);
  assert.equal(verifyGameTools([game, helper, { name: "other", tools: { read_file: {} } }], path), null);
  assert.equal(verifyGameTools([game, { name: "webcheck", tools: { run: {} } }], path), null);
  assert.equal(verifyGameTools([{ name: "node_repl", tools: {} }, game]).length, 5);
});

it("separates a static visual from a flat image and rejects incompatible frames", () => {
  function frame(width, rect) {
    const png = new PNG({ width, height: 32 });
    png.data.fill(255);
    if (rect) for (let y = 5; y < 22; y++) for (let x = 8; x < 21; x++) png.data[(y * width + x) * 4] = 0;
    return PNG.sync.write(png);
  }
  const empty = frame(32, false),
    art = frame(32, true);
  assert.deepEqual(compareFrames(empty, empty), { uniformFrames: true, changedPct: 0 });
  assert.deepEqual(compareFrames(art, art), { uniformFrames: false, changedPct: 0 });
  assert.ok(compareFrames(art, empty).changedPct > 10);
  assert.throws(() => compareFrames(art, frame(33, true)));
});

it("bounds the local file and rejects unexpected device values before launching Edge", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "game-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "demo.html");
  await writeFile(file, "");
  const get = await bindHtmlFile(file);
  await assert.rejects(get);
  await writeFile(file, "<html>hello</html>");
  assert.equal((await get()).toString(), "<html>hello</html>");
  await assert.rejects(bindHtmlFile(join(dir, "saved.json")));
  await assert.rejects(bindHtmlFile("https://example.org/real.html"));
  for (const devices of [[], ["desktop", "desktop"], ["__proto__"], [["portrait"]], ["external"], "desktop"])
    await assert.rejects(auditHtml("html", { devices }));
});

it("records only bounded startup counts in private reviews", () => {
  const r = createGameReview();
  r.observe("tool-result", {
    tool: checkTool.name,
    status: "completed",
    secret: "sensitive",
    startup: [
      { flags: ["possible_blank_frame", "no_draw_observed"], title: "sensitive" },
      { flags: ["runtime_error", "layout_overflow"], passThrough: true },
      { flags: ["inspection_inconclusive", "sensitive"] },
    ],
  });
  const stats = r.result().stats;
  assert.equal(stats.htmlAudits, 1);
  assert.equal(stats.screenChecks, 3);
  for (const key of [
    "blankScreens",
    "noDrawScreens",
    "runtimeErrors",
    "layoutWarnings",
    "customTouchChecks",
    "inconclusiveChecks",
  ])
    assert.equal(stats[key], 1);
  assert.match(r.markdown(), /Pixelmatch/);
  assert.doesNotMatch(JSON.stringify(r.result()) + r.markdown(), /sensitive/);
});

it(
  "serves the selected file through stdio MCP, rereads revisions and withholds page text and images",
  browser,
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "game-check-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "private entry.html");
    await writeFile(file, blank);
    const { command, args } = checkServerOptions(file);
    const transport = new StdioClientTransport({ command, args, stderr: "pipe" });
    const client = new Client({ name: "local-game-test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      assert.match(client.getInstructions(), /check_web_game/);
      assert.deepEqual(
        tools.map((t) => t.name),
        [checkTool.name],
      );
      assert.equal(tools[0].annotations.readOnlyHint, true);
      const call = (args = {}, name = checkTool.name) =>
        client.callTool({ name, arguments: args }, undefined, { timeout: 95000 });
      for (const item of [
        { file },
        { url: "https://example.org" },
        { devices: ["unknown"] },
        { images: true },
        { code: "NO" },
      ])
        assert.equal((await call(item)).isError, true);
      assert.equal((await call({}, "other")).isError, true);
      const result = await call();
      assert.equal(result.content.length, 1);
      const data = read(result);
      assert.equal(data.sha256, sha(blank));
      assert.equal(data.devices.length, 3);
      for (const device of data.devices) {
        assert.ok(device.flags.includes("possible_blank_frame"), JSON.stringify(device));
        assert.ok(device.flags.includes("no_draw_observed"));
        assert.ok(device.samplesMs.length === 3 && device.samplesMs[2] >= 3000);
        assert.deepEqual(device.errors, []);
      }
      const next = page + staticCanvas + '<div style="position:fixed;bottom:0">private-marker-7788</div>';
      await writeFile(file, next);
      const ok = await call({ devices: ["desktop"] });
      assert.equal(read(ok).sha256, sha(next));
      assert.equal(read(ok).status, "no_startup_warnings");
      assert.doesNotMatch(JSON.stringify(ok), /private entry|private-marker-7788|base64|data:image/);
      await writeFile(file, "");
      assert.equal(read(await call()).code, "file_unavailable");
    } finally {
      await client.close();
    }
  },
);

it(
  "distinguishes pass-through touch graphics, covered controls, clipped controls and policy errors",
  browser,
  async () => {
    const html =
      page +
      staticCanvas +
      `
   <div id="stick" style="position:fixed;left:10px;bottom:10px;width:62px;height:60px;pointer-events:none;background:red"></div>
   <button style="position:fixed;top:20px;right:-30px">clip-test</button>
   <button style="position:fixed;top:0;left:0">covered</button><div style="position:fixed;inset:0 auto auto 0;width:130px;height:55px;background:red"></div>
   <script src="https://example.invalid/never.js"></script>
   <script>throw new Error("do-not-copy-message")</script>`;
    const { summary, shots } = await auditHtml(html, { devices: ["portrait"], images: true });
    const row = summary.devices[0];
    assert.equal(row.pointerPassThrough, 1);
    assert.equal(row.clipped, 1);
    assert.equal(row.covered, 1);
    assert.equal(row.painted, 1);
    assert.ok(row.flags.includes("runtime_error"));
    assert.ok(row.flags.includes("blocked_resource"));
    assert.ok(!row.flags.includes("possible_blank_frame"));
    assert.doesNotMatch(JSON.stringify(summary), /never.js|do-not-copy|clip-test/);
    assert.equal(shots.length, 1);
    assert.equal(shots[0].device, "portrait");
    assert.ok(shots[0].bytes.length > 200);
  },
);

it("enables interactive play only with explicit launch access", () => {
  assert.throws(() => parseGameArgs(["--play"]));
  const options = parseGameArgs(["--check", "/tmp/index.html", "--play"]);
  assert.ok(options.play);
  const c = checkServerOptions(options.checkFile, false, options.play);
  assert.equal(c.enabled_tools.join(","), "check_web_game,play_web_game");
  assert.ok(c.args.includes("--play"));
  assert.ok(!c.args.includes("--images"));
  const report = createGameReview();
  for (const [action, ms] of [
    ["open", 480],
    ["observe", 0],
    ["key", 127],
    ["wait", 186],
  ]) {
    report.observe("tool-result", {
      tool: "play_web_game",
      status: "completed",
      externalClock: "paused_js",
      externalAction: action,
      externalAdvance: ms,
    });
  }
  assert.equal(report.result().stats.externalInputs, 2);
  assert.equal(report.result().stats.externalMs, 313);
});

it(
  "provides a paused JS clock, identical repeat observations, one-shot inputs and reload checks over real MCP",
  browser,
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "game-play-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "inputs.html");
    const input =
      page +
      `<canvas></canvas>
    <script>
      const ctx=document.querySelector("canvas").getContext("2d");
      let x=0;
      onkeydown=()=>{x+=60};
      onpointerdown=()=>{x+=23};
      function update(){
        ctx.clearRect(0,0,300,150);
        ctx.fillRect(x,0,50,145);
        requestAnimationFrame(update);
      }
      update();
    </script>`;
    await writeFile(file, input);
    const { command, args } = checkServerOptions(file, false, true);
    const client = new Client({ name: "play-session-test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command, args, stderr: "pipe" }));
    try {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ["check_web_game", "play_web_game"],
      );
      const call = (args) => client.callTool({ name: "play_web_game", arguments: args }, undefined, { timeout: 60000 });
      assert.equal(read(await call({ action: "observe" })).code, "not_open");
      const start = await call({ action: "open", device: "portrait" });
      const { receipt } = read(start);
      assert.ok(receipt, JSON.stringify(read(start)));
      assert.equal(read(start).clock, "paused_js");
      assert.equal(start.content[1].type, "image");
      const changed = await call({ action: "key", keys: ["w"], durationMs: 164, receipt });
      assert.equal(read(changed).elapsedMs, 644);
      assert.notEqual(sha(changed.content[1].data), sha(start.content[1].data));
      await new Promise((resolve) => setTimeout(resolve, 405));
      const again = await call({ action: "observe" });
      assert.equal(read(again).elapsedMs, 644);
      assert.equal(read(again).sequence, 1);
      assert.equal(sha(again.content[1].data), sha(changed.content[1].data));
      assert.equal(read(await call({ action: "key", keys: ["w"], receipt })).code, "stale_input");
      const current = read(again).receipt;
      for (const inval of [
        { action: "key", keys: ["Meta"] },
        { action: "touch", points: [[390, 40]] },
        { action: "click", points: [[-1, 33]] },
        {
          action: "touch",
          points: [
            [12, 1],
            [2, 3],
            [4, 5],
          ],
        },
        { action: "wait", durationMs: 999999999 },
        { action: "open", script: "evil" },
      ]) {
        const out = await call({ ...inval, receipt: current });
        assert.equal(read(out).code, "invalid_input");
        assert.equal(read(out).applied, false);
        if (inval.action === "wait") assert.equal(read(out).field, "/durationMs");
      }
      const touch = await call({
        action: "touch",
        receipt: current,
        points: [
          [12, 55],
          [240, 300],
        ],
        durationMs: 220,
      });
      assert.equal(read(touch).elapsedMs, 864);
      assert.notEqual(sha(again.content[1].data), sha(touch.content[1].data));
      const drag = await call({
        action: "touch",
        receipt: read(touch).receipt,
        points: [[21, 40]],
        to: [40, 40],
        durationMs: 90,
      });
      assert.equal(read(drag).elapsedMs, 954);
      await writeFile(file, page);
      assert.equal(read(await call({ action: "wait", receipt: read(drag).receipt })).code, "game_changed");
      assert.equal(read(await call({ action: "close" })).closed, true);
    } finally {
      await client.close();
    }
  },
);

it("bundles local modules and CSS from the selected entry, without running project code or replacing existing output", async (t) => {
  const { bindGameSource } = await import("./web-game-pack.mjs");
  const dir = await mkdtemp(join(tmpdir(), "game-pack-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "index.html"),
    js = join(dir, "main.ts");
  const html = page + '<link href="./game.css" rel="stylesheet"><script type="module" src="./main.ts"></script>';
  await writeFile(file, html);
  await writeFile(join(dir, "game.css"), "body{color:green}");
  await writeFile(join(dir, "value.ts"), "export const value:number=7;");
  await writeFile(
    js,
    'import {value} from "./value.ts"; import {Vector3} from "three"; document.title=String(new Vector3(value,1,1).x)+"</script>";',
  );
  const game = await bindGameSource(file);
  await assert.rejects(game.read);
  const a = await game.compile();
  const out = join(dir, a.artifact.relativeFile);
  assert.deepEqual(a.artifact.libraries, ["three"]);
  assert.equal(a.artifact.sourceFiles, 4);
  assert.ok(a.artifact.created && a.artifact.readBack);
  assert.equal(await (await bindHtmlFile(file))().then((b) => b.toString()), html);
  const txt = a.html.toString();
  assert.equal(txt.match(/<\/script>/gi)?.length, 1);
  assert.ok(txt.includes("color:green") && txt.includes("three.js authors"));
  assert.ok(!txt.includes('src="./main.ts"'));
  const b = await game.compile();
  assert.equal(b.artifact.created, false);
  assert.equal(sha(b.html), sha(a.html));
  await writeFile(out, "user content");
  await assert.rejects(game.read);
  await assert.rejects(game.compile, (e) => e.details?.code === "output_mismatch");
  assert.equal((await readFile(out)).toString(), "user content");
  await writeFile(join(dir, "value.ts"), "export const value:number=42;");
  assert.notEqual((await game.compile()).artifact.relativeFile, a.artifact.relativeFile);
});

it("resolves only studio libraries across worktrees and keeps project modules scoped", async (t) => {
  const { bindGameSource } = await import("./web-game-pack.mjs");
  const dir = await mkdtemp(join(tmpdir(), "game-3d-libs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "index.html");
  await writeFile(file, '<script type="module" src="main.ts"></script>');
  await writeFile(join(dir, "main.ts"),
    'import { OrbitControls } from "three/addons/controls/OrbitControls.js";' +
    'import { World } from "@dimforge/rapier3d-compat";window.testClasses=[OrbitControls,World];');
  const game = await bindGameSource(file);
  const result = await game.compile();
  assert.deepEqual(result.artifact.libraries.slice().sort(), ["@dimforge/rapier3d-compat", "three"]);
  assert.equal(result.artifact.sourceFiles, 2);
  assert.ok(result.artifact.readBack && result.html.includes("testClasses"));
  await writeFile(join(dir, "main.ts"), 'import "./node_modules/three/index.js"');
  await assert.rejects(game.compile, (e) => e.details?.code === "source_scope");
  await writeFile(join(dir, "main.ts"), 'import "three/addons/controls/UnknownTool.js"');
  await assert.rejects(game.compile, (e) =>
    e.details?.code === "missing_library" && !JSON.stringify(e.details).includes(dir));
});

it("refuses external scripts, out-of-scope imports and extra dependencies without sending file paths", async (t) => {
  const { bindGameSource } = await import("./web-game-pack.mjs");
  const dir = await mkdtemp(join(tmpdir(), "game-restricted-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "index.html");
  await writeFile(file, '<script src="https://example.org/external.js"></script>');
  const game = await bindGameSource(file);
  await assert.rejects(game.compile, (e) => e.details?.code === "non_local_reference");
  for (const [ref, code] of [
    ["../not-selected.js", "source_scope"],
    ["fs", "unsupported_library"],
    ["./settings.json", "source_scope"],
    ["./missing.js", "missing_local_file"],
    ["react", "unsupported_library"],
  ]) {
    await writeFile(file, '<script type="module">import "' + ref + '"</script>');
    await assert.rejects(game.compile, (e) => e.details?.code === code && !JSON.stringify(e.details).includes(dir));
  }
});

it("supports a fixed pack entry through MCP without offering arbitrary filesystem actions", browser, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pack-mcp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "index.html");
  await writeFile(file, page + '<canvas></canvas><script src="main.js"></script>');
  await writeFile(join(dir, "main.js"), 'document.querySelector("canvas").getContext("2d").fillRect(25,30,40,50)');
  const opts = parseGameArgs(["--pack", file, "--report"]);
  assert.equal(opts.pack, true);
  assert.throws(() => parseGameArgs(["--check", file, "--pack", file]));
  const { command, args, enabled_tools } = checkServerOptions(file, false, false, true);
  assert.deepEqual(enabled_tools, ["pack_web_game"]);
  const client = new Client({ name: "game-export-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command, args, stderr: "pipe" }));
  try {
    const call = (args) => client.callTool({ name: "pack_web_game", arguments: args }, undefined, { timeout: 95000 });
    assert.equal((await call({ output: "bad.html" })).isError, true);
    const summary = read(await call({ devices: ["desktop"] }));
    assert.equal(summary.status, "no_startup_warnings", JSON.stringify(summary));
    assert.equal(summary.artifact.readBack, true);
    assert.match(summary.artifact.relativeFile, /^game-exports\/game-[a-f0-9]{16}\.html$/);
    assert.equal(sha(await readFile(join(dir, summary.artifact.relativeFile))), summary.sha256);
    assert.ok(!JSON.stringify(summary).includes(dir));
  } finally {
    await client.close();
  }
});

it("bounds server guidance and verifies user-specified startup image sharing", () => {
  for (const play of [false, true])
    for (const images of [false, true])
      for (const pack of [false, true]) {
        const info = gameCheckInstructions({ images, play, pack });
        assert.ok(info.length <= 512);
        assert.equal(info.includes("pack_web_game"), pack);
        assert.equal(info.includes("play_web_game"), play);
        assert.equal(info.includes("JPEGs"), images);
      }
  const args = parseGameArgs(["--images", "--check", "index.html"]);
  assert.equal(args.images, true);
  const u = "http://127.0.0.1:5999/api/mcp/canvas/acb_" + "c".repeat(24);
  const cfg = clientOptions(u, "tmp", args.model, args.checkFile, args.play, args.pack, args.images);
  assert.ok(cfg.config.mcp_servers.webcheck.args.includes("--images"));
});

it("doesn't flag a delayed first frame as a sustained blank", browser, async () => {
  const delayed =
    blank +
    '<script>setTimeout(()=>document.querySelector("canvas").getContext("2d").fillRect(15,10,70,115),1950)</script>';
  const { summary } = await auditHtml(delayed, { devices: ["portrait"] });
  const first = summary.devices[0];
  assert.equal(summary.status, "no_startup_warnings", JSON.stringify(first));
  assert.equal(first.painted, 1);
  assert.ok(!first.uniformFrames);
  if (first.samplesMs.length === 3) assert.equal(first.latePaint, true);
});

it("records observed totals only once and keeps zero-tool turns for comparison", () => {
  const r = createGameReview();
  r.observe("turn-start", "model");
  r.observe("usage-total", { inputTokens: 100, cachedInputTokens: 20, outputTokens: 22 });
  r.observe("usage-total", { inputTokens: 450, cachedInputTokens: 100, outputTokens: 45 });
  r.observe("duration", 1200);
  r.observe("turn-end", "completed");
  r.observe("turn-start", "model");
  r.observe("tool-result", { tool: "play_web_game", status: "failed", issueCode: "invalid_input" });
  r.observe("duration", 3000);
  r.observe("turn-end", "completed");
  const s = r.result().stats;
  assert.equal(s.endedWithoutTools, 1);
  assert.equal(s.turns, 2);
  assert.equal(s.calls, 1);
  assert.equal(s.activeMs, 4200);
  assert.equal(s.nonCached, 395);
  assert.equal(s.invalidPlayInputs, 1);
  assert.match(r.markdown(), /395 token/);
});
