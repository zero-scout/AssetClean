import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { start, type Started } from "./helpers.ts";

let s: Started;

before(async () => {
  s = await start();
});

after(async () => {
  await s.close();
});

describe("Agent 实时画布桥接与 Streamable HTTP MCP", () => {
  it("创建会话、跨源防护与 Agent REST 状态/指令/双向对话全链路", async () => {
    // 1. 浏览器创建桥接会话
    const created = await s.call("POST", "/api/agent-bridge/sessions", {
      projectName: "星海背包界面",
      canvas: {
        projectName: "星海背包界面",
        canvasMode: "freeform",
        designSize: { width: 1280, height: 720, backgroundColor: "#0F172A" },
        selection: [],
        frames: [],
        nodes: [],
      },
    });
    assert.equal(created.status, 200);
    assert.match(created.body.browserToken, /^[a-f0-9]{32}$/);
    assert.match(created.body.agentToken, /^acb_[a-f0-9]{24}$/);
    assert.equal(created.body.agentConnected, false);

    const { browserToken, agentToken, rev: initialRev } = created.body as {
      browserToken: string;
      agentToken: string;
      rev: number;
    };

    // 浏览器写接口拒绝跨站 Origin
    const crossOriginRes = await fetch(`${s.base}/api/agent-bridge/browser/${browserToken}/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({ projectName: "bad" }),
    });
    assert.equal(crossOriginRes.status, 403);

    // 2. 浏览器先发起长轮询，外部 Agent 读取 /state 后长轮询立即被唤醒并返回连接状态
    const pollPromise = s.call(
      "GET",
      `/api/agent-bridge/browser/${browserToken}/poll?cursor=${initialRev}&waitMs=4000`,
    );
    const stateRes = await s.call("GET", `/api/agent-bridge/agent/${agentToken}/state?agentName=Claude%20Code`);
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.body.ok, true);
    assert.equal(stateRes.body.projectName, "星海背包界面");
    assert.equal(stateRes.body.agentName, "Claude Code");
    assert.ok(stateRes.body.protocol.actionTypes.includes("add_nodes"));

    const pollWake = await pollPromise;
    assert.equal(pollWake.status, 200);
    assert.equal(pollWake.body.agentConnected, true);
    assert.equal(pollWake.body.agentName, "Claude Code");

    // 3. 外部 Agent 发送画布动作：服务端等待浏览器 poll 取走并 sync 回传执行结果
    const execPromise = s.call("POST", `/api/agent-bridge/agent/${agentToken}/execute`, {
      agentName: "Claude Code",
      message: "已为你创建背包画板",
      actions: [
        {
          type: "create_frame",
          name: "暗黑装备背包",
          width: 1280,
          height: 720,
          nodes: [{ name: "txt_title", kind: "text", x: 40, y: 24, width: 240, height: 36, text: "背包" }],
        },
      ],
    });

    const cmdPoll = await s.call(
      "GET",
      `/api/agent-bridge/browser/${browserToken}/poll?cursor=${pollWake.body.rev}&waitMs=3000`,
    );
    assert.equal(cmdPoll.status, 200);
    assert.equal(cmdPoll.body.commands.length, 1);
    const cmdId = cmdPoll.body.commands[0].id as string;

    const syncRes = await s.call("POST", `/api/agent-bridge/browser/${browserToken}/sync`, {
      projectName: "星海背包界面",
      canvas: {
        projectName: "星海背包界面",
        canvasMode: "freeform",
        designSize: { width: 1280, height: 720, backgroundColor: "#0F172A" },
        selection: ["frame_1"],
        frames: [{ id: "frame_1", name: "暗黑装备背包", x: 80, y: 80, width: 1280, height: 720, backgroundColor: "#0F172A" }],
        nodes: [{ id: "frame_1", parentId: null, name: "暗黑装备背包", kind: "container", x: 80, y: 80, width: 1280, height: 720, visible: true }],
      },
      results: [
        {
          id: cmdId,
          executed: true,
          summary: "已生成画板「暗黑装备背包」",
          createdFrameId: "frame_1",
          affectedCount: 1,
        },
      ],
    });
    assert.equal(syncRes.status, 200);

    const execDone = await execPromise;
    assert.equal(execDone.status, 200);
    assert.equal(execDone.body.ok, true);
    assert.equal(execDone.body.execution.createdFrameId, "frame_1");
    assert.equal(execDone.body.canvas.frames[0].name, "暗黑装备背包");

    // 4. 网页输入框 -> 外部 Agent /inbox
    const inboxPromise = s.call("GET", `/api/agent-bridge/agent/${agentToken}/inbox?waitMs=4000`);
    const userMsgRes = await s.call("POST", `/api/agent-bridge/browser/${browserToken}/user-message`, {
      text: "把背包标题改成装备库",
      context: "当前选中 1 项",
    });
    assert.equal(userMsgRes.status, 200);

    const inboxDone = await inboxPromise;
    assert.equal(inboxDone.status, 200);
    assert.equal(inboxDone.body.message.text, "把背包标题改成装备库");
    assert.equal(inboxDone.body.message.context, "当前选中 1 项");

    const disconnect = await s.call("POST", `/api/agent-bridge/agent/${agentToken}/disconnect`, {});
    assert.equal(disconnect.status, 200);
    assert.equal(disconnect.body.ok, true);
    const afterDisconnect = await s.call("GET", `/api/agent-bridge/browser/${browserToken}/poll?cursor=0&waitMs=0`);
    assert.equal(afterDisconnect.status, 200);
    assert.equal(afterDisconnect.body.agentConnected, false);

    // 5. 关闭会话并允许浏览器携带 preferredAgentToken 恢复固定配对码
    const delRes = await s.call("DELETE", `/api/agent-bridge/browser/${browserToken}`);
    assert.equal(delRes.status, 200);

    const recreated = await s.call("POST", "/api/agent-bridge/sessions", {
      preferredAgentToken: agentToken,
      projectName: "恢复后的项目",
    });
    assert.equal(recreated.status, 200);
    assert.equal(recreated.body.agentToken, agentToken);

    await s.call("DELETE", `/api/agent-bridge/browser/${recreated.body.browserToken}`);
  });

  it("Streamable HTTP MCP (/api/mcp/canvas/:agentToken) 握手、工具列表与调用", async () => {
    const created = await s.call("POST", "/api/agent-bridge/sessions", {
      projectName: "MCP 验证画布",
    });
    const { browserToken, agentToken } = created.body as { browserToken: string; agentToken: string };
    const mcpPath = `/api/mcp/canvas/${agentToken}`;

    // GET 返回 405
    const getRes = await fetch(`${s.base}${mcpPath}`, { method: "GET" });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get("allow"), "POST, DELETE");

    // initialize（即使带异源 Origin 也允许外部 MCP 客户端接入）
    const initRes = await s.call(
      "POST",
      mcpPath,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "Antigravity", version: "1.0.0" },
        },
      },
      { headers: { Origin: "https://external-agent.local" } },
    );
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers.get("mcp-protocol-version"), "2025-03-26");
    assert.equal(initRes.body.result.serverInfo.name, "assetclean-canvas");

    // notifications/initialized 返回 202
    const notifRes = await fetch(`${s.base}${mcpPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(notifRes.status, 202);

    // tools/list
    const listRes = await s.call("POST", mcpPath, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(listRes.status, 200);
    const toolNames = (listRes.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    assert.deepEqual(toolNames, [
      "get_canvas_state",
      "apply_canvas_actions",
      "send_chat_message",
      "wait_user_message",
      "list_ui_presets",
    ]);

    // tools/call list_ui_presets
    const presetsRes = await s.call("POST", mcpPath, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_ui_presets", arguments: {} },
    });
    assert.equal(presetsRes.status, 200);
    assert.ok(presetsRes.body.result.content[0].text.includes("1280"));

    // tools/call apply_canvas_actions -> 浏览器 poll & sync
    const pre = await s.call("GET", `/api/agent-bridge/browser/${browserToken}/poll?cursor=0&waitMs=0`);
    const callExec = s.call("POST", mcpPath, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "apply_canvas_actions",
        arguments: {
          message: "MCP 已更新画板",
          actions: [{ type: "rename_layers" }],
        },
      },
    });
    const poll = await s.call("GET", `/api/agent-bridge/browser/${browserToken}/poll?cursor=${pre.body.rev}&waitMs=3000`);
    assert.equal(poll.body.commands.length, 1);
    await s.call("POST", `/api/agent-bridge/browser/${browserToken}/sync`, {
      results: [{ id: poll.body.commands[0].id, executed: true, summary: "已规范化 2 个图层命名", affectedCount: 2 }],
    });
    const callDone = await callExec;
    assert.equal(callDone.status, 200);
    assert.ok(!callDone.body.result.isError);
    assert.ok(callDone.body.result.content[0].text.includes("已规范化 2 个图层命名"));

    // DELETE 断开外部 Agent
    const mcpDel = await fetch(`${s.base}${mcpPath}`, { method: "DELETE" });
    assert.equal(mcpDel.status, 204);

    await s.call("DELETE", `/api/agent-bridge/browser/${browserToken}`);
  });

  it("单 IP 活跃会话上限保护仅淘汰同 IP 最早会话，不影响其他 IP 的活跃会话，且外部 Agent 接口有速率保护", async () => {
    const trusted = await start({ trustProxy: true });
    try {
      const makeSession = async (ip: string, name: string) => {
        const res = await fetch(`${trusted.base}/api/agent-bridge/sessions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": ip,
          },
          body: JSON.stringify({ projectName: name }),
        });
        assert.equal(res.status, 200);
        return (await res.json()) as { browserToken: string; agentToken: string };
      };

      // IP B 创建一个正常活跃会话
      const ipBSession = await makeSession("198.51.100.20", "正常用户画布");

      // IP A 连续创建 6 个会话（超过 MAX_SESSIONS_PER_IP=5）
      const ipASessions: Array<{ browserToken: string; agentToken: string }> = [];
      for (let i = 0; i < 6; i += 1) {
        ipASessions.push(await makeSession("203.0.113.10", `A-${i}`));
      }

      // IP A 最早的第 0 个会话被淘汰（404），第 1~5 个会话仍存活，且 IP B 的会话完好无损
      const evicted = await fetch(`${trusted.base}/api/agent-bridge/agent/${ipASessions[0]!.agentToken}/state`, {
        headers: { "X-Forwarded-For": "203.0.113.10" },
      });
      assert.equal(evicted.status, 404);

      const keptA = await fetch(`${trusted.base}/api/agent-bridge/agent/${ipASessions[5]!.agentToken}/state`, {
        headers: { "X-Forwarded-For": "203.0.113.10" },
      });
      assert.equal(keptA.status, 200);

      const keptB = await fetch(`${trusted.base}/api/agent-bridge/agent/${ipBSession.agentToken}/state`, {
        headers: { "X-Forwarded-For": "198.51.100.20" },
      });
      assert.equal(keptB.status, 200);

      // 同一外部 Agent IP 连续超出 240 次/分钟限额时返回 429
      let hit429 = false;
      for (let i = 0; i < 245; i += 1) {
        const r = await fetch(`${trusted.base}/api/agent-bridge/agent/${ipBSession.agentToken}/state`, {
          headers: { "X-Forwarded-For": "198.51.100.99" },
        });
        if (r.status === 429) {
          hit429 = true;
          break;
        }
        assert.equal(r.status, 200);
      }
      assert.equal(hit429, true);
    } finally {
      await trusted.close();
    }
  });
});
