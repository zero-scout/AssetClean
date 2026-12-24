import { createGameReview } from "./game-tool-review.mjs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { clientOptions, localGameEndpoint, verifyGameTools } from "./game-codex.mjs";

const suffix = "/api/mcp/canvas/" + "acb_" + "a".repeat(24);
const endpoint = "http://127.0.0.1:8787" + suffix;

it("local game connector accepts only a loopback HTTP canvas address", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const input = "http://" + host + ":8787" + suffix;
    const { url, base } = localGameEndpoint(input);
    assert.equal(url, input);
    assert.equal(base, input.replace("/api/mcp/canvas/", "/api/agent-bridge/agent/"));
  }
  for (const input of [
    "file:///not-a-canvas",
    "https://example.org:443" + suffix,
    "http://user@localhost:8787" + suffix,
    "http://localhost:8787.example.org" + suffix,
    "http://localhost:65536" + suffix,
    "http://127.0.0.1:8787/other" + suffix,
    endpoint + "?x=1",
    endpoint + "#x",
    endpoint.slice(0, -1),
  ])
    assert.throws(
      () => localGameEndpoint(input),
      (e) => !e.message.includes("acb_"),
    );
});

it("session is temporary, model fallback is disabled and write approvals only cover game tools", () => {
  const opts = clientOptions(endpoint, "fixture");
  assert.equal(opts.model, "gpt-6.3-astra");
  assert.equal(opts.modelProvider, "openai");
  assert.equal(opts.allowProviderModelFallback, false);
  assert.equal(opts.ephemeral, true);
  assert.equal(opts.sandbox, "read-only");
  assert.equal(opts.config.web_search, "disabled");
  assert.equal(opts.config.features.shell_tool, false);
  assert.equal(opts.config.mcp_servers.node_repl.enabled, false);
  const game = opts.config.mcp_servers.assetclean;
  assert.deepEqual(Object.keys(game.tools).sort(), ["apply_scene_actions", "send_chat_message"]);
  assert.equal(game.url, endpoint);
  assert.ok(!game.enabled_tools.includes("wait_user_message"));
  assert.throws(() => clientOptions(endpoint, "fixture", "unlisted/provider"));
});

it("v3 diagnostics extend the verified read tools only when the browser supports them", () => {
  const enabled = (v3) =>
    clientOptions(endpoint, "fixture", undefined, undefined, false, false, false, v3).config.mcp_servers.assetclean;
  const old = enabled(false);
  const current = enabled(true);
  const list = (toolNames) => [{ name: "assetclean", tools: Object.fromEntries(toolNames.map((t) => [t, {}])) }];
  assert.deepEqual(current.enabled_tools, [...old.enabled_tools, "test_gameplay"]);
  assert.deepEqual(current.tools, old.tools);
  assert.equal(verifyGameTools(list(current.enabled_tools)), null);
  assert.deepEqual(
    verifyGameTools(list(current.enabled_tools), undefined, false, false, true),
    current.enabled_tools,
  );
  assert.equal(verifyGameTools(list(old.enabled_tools), undefined, false, false, true), null);
  assert.equal(verifyGameTools(list([...current.enabled_tools, "extra"]), undefined, false, false, true), null);
});

it("the meter only displays reported totals and keeps test evidence separate from manual runs", () => {
  const r = createGameReview();
  assert.equal(r.usage(), undefined);
  r.observe("turn-start", "fixture");
  r.observe("tool-result", { tool: "test_gameplay", status: "completed", playtest: { won: true } });
  r.observe("tool-result", {
    tool: "test_gameplay",
    status: "completed",
    playtest: { won: false, replayed: true, changed: true },
  });
  r.observe("usage-total", { inputTokens: 90, cachedInputTokens: 12, outputTokens: 11 });
  r.observe("usage-total", { inputTokens: 100, cachedInputTokens: 50, outputTokens: 22 });
  r.observe("usage-total", { inputTokens: 9, cachedInputTokens: 10, outputTokens: 1 });
  r.observe("duration", 341);
  r.observe("turn-end", "completed");
  assert.deepEqual(r.usage(), { input: 100, cached: 50, output: 22, turns: 1, calls: 2, retries: 0, ms: 341 });
  const { stats } = r.result();
  assert.deepEqual(
    [stats.automaticChecks, stats.checkWins, stats.routeReplays, stats.routeDifferences, stats.wonRuns],
    [2, 1, 1, 1, 0],
  );
  assert.match(r.markdown(), /自动试玩.*2 次/);
  r.observe("tool-result", { tool: "test_gameplay", status: "completed", playtest: { won: true, reused: true } });
  assert.equal(r.result().stats.reusedChecks, 1);
  assert.equal(r.result().stats.automaticChecks, 2);
  assert.equal(r.result().stats.checkWins, 1);
});

it("the retrospective separates failures and never saves prompts, connection addresses or objects", () => {
  const r = createGameReview();
  const privateText = "a-private-game-name";
  r.observe("answer", privateText);
  r.observe("tool-result", {
    summary: privateText,
    tool: "apply_scene_actions",
    status: "failed",
    issueCode: "invalid_scene_actions",
    preview: true,
    failedCount: 1,
    error: endpoint,
  });
  r.observe("tool-result", { summary: privateText, status: "completed", preview: true, repairing: true });
  r.observe("tool-result", {
    status: "completed",
    tool: "get_game_view",
    device: "phone_landscape",
    view: true,
    projections: [{ blocked: true, clear: 2, overlaps: 1 }],
  });
  r.observe("tool-result", {
    status: "completed",
    ops: ["input"],
    captured: true,
    view: true,
    evidence: { report: JSON.stringify({ runtime: { clock: "step", won: true, privateText } }) },
  });
  const { stats } = r.result();
  assert.equal(stats.previewRejections, 1);
  assert.equal(stats.nonPreviewErrors, 0);
  assert.equal(stats.patchPreviews, 1);
  assert.equal(stats.capturedWithState, 1);
  assert.equal(stats.partialOcclusions, 1);
  assert.equal(stats.wonRuns, 1);
  assert.match(r.markdown(), /three-mesh-bvh/);
  assert.match(r.markdown(), /2879/);
  assert.doesNotMatch(r.markdown() + JSON.stringify(r.result()), /a-private-game-name|acb_|127.0.0.1/);
});
