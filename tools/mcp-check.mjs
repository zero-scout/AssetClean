#!/usr/bin/env node
// 检查 Cocos UI Studio 的 MCP 服务能不能连上：列出工具，再调用 get_studio_info。
//
//   node tools/mcp-check.mjs <地址> [--json]
//
// 地址在 Cocos 面板“AI 助手（MCP）”里（http://127.0.0.1:<端口>/mcp/project/<标识>/）。
// 用的是官方 MCP SDK 的客户端，和 Claude Code、Cursor 走同一套协议。

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const url = args.find((arg) => !arg.startsWith("--"));
if (!url) {
  console.error("用法：node tools/mcp-check.mjs <MCP 地址> [--json]");
  process.exit(2);
}

const client = new Client({ name: "cocos-ui-studio-check", version: "1.0.0" });
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  const { tools } = await client.listTools();
  const info = await client.callTool({ name: "get_studio_info", arguments: {} });
  const result = {
    server: client.getServerVersion(),
    tools: tools.map((tool) => tool.name),
    info: info.structuredContent?.data ?? null,
    isError: Boolean(info.isError),
  };
  if (json) {
    console.log(JSON.stringify(result));
  } else {
    console.log(`已连上：${result.server?.name}（${result.server?.version}）`);
    console.log(`工具 ${result.tools.length} 个：${result.tools.join("、")}`);
    console.log(info.content?.[0]?.text ?? "");
  }
} catch (error) {
  console.error(`连不上 ${url}：${error.message}`);
  console.error("确认 Cocos 已打开这个工程，并且面板“AI 助手（MCP）”显示“运行中”。");
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
