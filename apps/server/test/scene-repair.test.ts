import assert from "node:assert/strict";
import { it } from "node:test";
import { prepareEdits, type RepairSession } from "../src/scene-repair.ts";
import { sceneProblems, validateSceneActions, sceneDetail } from "../src/scene-agent.ts";
import { start } from "./helpers.ts";

const good = (n: number) => ({ type: "update", id: "part" + n, patch: { scale: [1, 2, 1] } });
const bad = (n: number) => ({ ...good(n), patch: { scale: [1, 0, 1] } });
const group = { type: "group", ids: ["one", "two"], translate: [1, 0, 0] };
const readError = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return JSON.parse((e as Error).message);
  }
  throw Error("Expected a validation failure");
};

it("Ajv returns the specific field of an invalid item, repairs just one of 30 and never applies a preview", () => {
  const batch = Array.from({ length: 30 }, (_, i) => good(i));
  batch[2] = bad(2);
  const s: RepairSession = {};
  const now = Date.now();
  const rejected = readError(() => prepareEdits(s, batch, 1, undefined, true, now));
  assert.equal(rejected.code, "invalid_scene_actions");
  assert.equal(rejected.applied, false);
  assert.equal(rejected.validateOnly, true);
  assert.deepEqual(rejected.failedActions, [3]);
  assert.equal(rejected.issues[0].path, "/actions/2/patch/scale/1");
  assert.equal(rejected.issues[0].rule, "minimum");
  const key = rejected.repairId;
  assert.ok(key);
  assert.equal(s.repair?.actions[2], null);
  assert.throws(() => prepareEdits({}, [good(2)], 1, key, true, now));
  assert.throws(() => prepareEdits(s, [good(2)], 1, key, false, now));
  assert.throws(() => prepareEdits(s, [good(2)], 2, key, true, now));
  assert.throws(() => prepareEdits(s, [good(2)], 1, key, true, now + 300001));
  assert.throws(() => prepareEdits(s, [good(2), good(2)], 1, key, true, now));
  const recovered = prepareEdits(s, [good(2)], 1, key, true, now);
  assert.deepEqual(
    recovered,
    Array.from({ length: 30 }, (_, i) => good(i)),
  );
  assert.throws(() => prepareEdits(s, [good(2)], 1, key, true, now));
});

it("batch validation enforces action boundaries, groups and field ranges even while repairing", () => {
  validateSceneActions([group, { type: "group", groupId: "one", asGroup: "renamed" }]);
  assert.deepEqual(sceneProblems([good(1), bad(2), bad(3)]).failedActions, [2, 3]);
  for (const x of [
    { ...group, ids: [] },
    { ...group, ids: ["one", "one"] },
    { ...group, groupId: "both" },
    { ...group, scaleBy: [1, 1, -1] },
    { ...group, rotateY: 1e5 },
    { ...group, clonePrefix: "M /" },
    { ...group, asset: "file" },
    { type: "group", ids: ["a"] },
    { type: "unknown" },
    { type: "camera", patch: { mode: "bad" } },
    { type: "project", patch: { title: "   " } },
    { type: "update", id: "a", patch: { hidden: false } },
    { type: "play", script: "x" },
  ])
    assert.throws(() => validateSceneActions([x]));
  for (const control of ["frame", "input", "play", "undo", "stop", "focus"]) {
    assert.throws(() => prepareEdits({}, [{ type: control }], 1, undefined, true, 0));
    assert.throws(() => validateSceneActions([good(1), { type: control }]));
  }
  const draft: RepairSession = {};
  const failed = readError(() => prepareEdits(draft, [good(1), bad(2)], 1, undefined, false, 0));
  const again = readError(() => prepareEdits(draft, [{ type: "play" }], 1, failed.repairId, false, 1));
  assert.equal(again.repairId, undefined);
});

it("real MCP transport keeps preflight, repair and opt-in image receipts separate", async () => {
  const server = await start();
  try {
    const snapshot = { revision: 1, theme: "grid", objects: [], playing: false };
    const { body: s } = await server.call("POST", "/api/agent-bridge/sessions", {
      source: "3d",
      gameToolsVersion: 2,
      canvas: snapshot,
    });
    const b = "/api/agent-bridge/browser/" + s.browserToken;
    const endpoint = "/api/mcp/canvas/" + s.agentToken;
    const send = async (actions: unknown[], extra: Record<string, unknown> = {}) => {
      const res = await server.call("POST", endpoint, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "apply_scene_actions", arguments: { baseRevision: 1, actions, ...extra } },
      });
      return res.body.result;
    };
    const poll = async () => (await server.call("GET", b + "/poll?waitMs=0&cursor=0")).body.commands;
    const received = async () => {
      for (let i = 0; i < 80; i++) {
        const cmds = await poll();
        if (cmds.length) return cmds[0];
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      throw Error("Command missing");
    };
    const failed = await send([good(1), bad(2)], { validateOnly: true });
    const detail = JSON.parse(failed.content[0].text);
    assert.equal(failed.isError, true);
    assert.ok(detail.repairId);
    assert.deepEqual(await poll(), []);
    assert.equal((await send([good(2)], { repairId: detail.repairId })).isError, true);
    const ok = send([good(2)], { repairId: detail.repairId, validateOnly: true });
    const cmd = await received();
    assert.deepEqual(cmd.actions, [good(1), good(2)]);
    assert.equal(cmd.validateOnly, true);
    await server.call("POST", b + "/sync", {
      canvas: snapshot,
      results: [{ id: cmd.id, executed: false, summary: "checked" }],
    });
    const data = JSON.parse((await ok).content[0].text);
    assert.equal(data.applied, false);
    assert.equal(data.validated, true);
    assert.equal(data.canvas.revision, 1);
    assert.equal((await send([{ type: "play" }], { capture: true })).isError, true);
    assert.deepEqual(await poll(), []);
    const jpeg = Buffer.from([255, 216, 255, 224, 255, 217]).toString("base64");
    for (const enabled of [true, false]) {
      await server.call("POST", b + "/sync", { canvas: { ...snapshot, viewAvailable: true, playing: true } });
      const move = send([{ type: "input", x: 0, z: 0, ms: 100, jump: false }], { capture: true });
      const live = await received();
      assert.equal(live.capture, true);
      await server.call("POST", b + "/sync", {
        canvas: { ...snapshot, playing: true, viewAvailable: enabled, persistence: "verified" },
        results: [{ id: live.id, executed: true, frame: "data:image/jpeg;base64," + jpeg }],
      });
      const result = await move;
      const receipt = JSON.parse(result.content[0].text);
      assert.equal(receipt.captured, enabled);
      assert.equal(receipt.canvas.persistence, "verified");
      assert.equal(receipt.execution.image, undefined);
      assert.equal(receipt.execution.executed, true);
      assert.equal(result.content.length, enabled ? 2 : 1);
      if (enabled) assert.equal(result.content[1].data, jpeg);
    }
  } finally {
    await server.close();
  }
});

it("content identity ignores play state, but covers public fields and filters never change the hash", () => {
  const doc = {
    revision: 2,
    theme: "grid",
    objects: [
      { id: "a", name: "Gold rim", groupId: "g", role: "prop" },
      { id: "b", name: "Tile", role: "solid" },
    ],
  };
  const full = sceneDetail(doc, false, true, undefined, "one")!;
  const brief = sceneDetail({ ...doc, playing: true, revision: 4, report: "busy" }, true, true, undefined, "one")!;
  const one = sceneDetail(doc, false, true, { nameIncludes: "GOLD", groupId: "g", ids: ["a"] }, "one")!;
  assert.ok("objects" in one);
  assert.deepEqual(one.objects, [doc.objects[0]]);
  assert.equal(one.contentHash, full.contentHash);
  assert.equal(brief.contentHash, full.contentHash);
  assert.ok(!("objects" in brief));
  assert.notEqual(sceneDetail({ ...doc, theme: "sky" }, true, true, undefined, "one")!.contentHash, full.contentHash);
  assert.notEqual(sceneDetail(doc, true, true, undefined, "two")!.contentHash, full.contentHash);
  assert.throws(() => sceneDetail(doc, false, true, { ids: ["a", "a"] }));
  assert.throws(() => sceneDetail(doc, true, true, { role: "solid" }));
  assert.throws(() => sceneDetail(doc, false, true, { file: "x" }));
});

it("an old browser cannot accidentally apply a request meant for preview", async () => {
  const server = await start();
  try {
    const { body: s } = await server.call("POST", "/api/agent-bridge/sessions", {
      source: "3d",
      canvas: { revision: 1, theme: "grid", objects: [] },
    });
    const req = await server.call("POST", "/api/mcp/canvas/" + s.agentToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "apply_scene_actions", arguments: { baseRevision: 1, actions: [good(1)], validateOnly: true } },
    });
    assert.equal(req.body.result.isError, true);
    assert.match(req.body.result.content[0].text, /版本/);
    const { body: poll } = await server.call(
      "GET",
      "/api/agent-bridge/browser/" + s.browserToken + "/poll?waitMs=0&cursor=0",
    );
    assert.deepEqual(poll.commands, []);
  } finally {
    await server.close();
  }
});
