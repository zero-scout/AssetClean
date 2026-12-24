import { useState } from "react";
import type { SitePage } from "../../router";
import { Icon } from "../Icon";
import { DemoWindow } from "./DemoWindow";

/* ---------- MCP 配置窗口（首页与引擎页共用） ---------- */

const CONFIGS: Array<{ id: string; label: string; file: string; lines: string[] }> = [
  {
    id: "project",
    label: "项目 .mcp.json",
    file: ".mcp.json",
    lines: ["{", '  "mcpServers": {', '    "cocos-ui-studio": {', '      "type": "http",', '      "url": "http://127.0.0.1:2xxxx/mcp/project/<工程标识>/"', "    }", "  }", "}"],
  },
  {
    id: "generic",
    label: "通用 mcp.json",
    file: "mcp.json",
    lines: ["{", '  "mcpServers": {', '    "cocos-ui-studio": {', '      "url": "http://127.0.0.1:2xxxx/mcp/project/<工程标识>/"', "    }", "  }", "}"],
  },
];

function highlight(line: string) {
  const parts = line.split(/("[^"]*")/g);
  return parts.map((part, index) => {
    if (!part.startsWith('"')) return <span key={index}>{part}</span>;
    const isKey = parts[index + 1]?.trimStart().startsWith(":");
    return <span key={index} className={isKey ? "k" : "s"}>{part}</span>;
  });
}

export function McpConfigDemo({ go }: { go: (page: SitePage, sub?: string) => void }) {
  const [client, setClient] = useState(CONFIGS[0]!.id);
  const current = CONFIGS.find((item) => item.id === client) ?? CONFIGS[0]!;
  return (
    <DemoWindow
      title={current.file}
      extra={
        <span className="dt-tabs">
          {CONFIGS.map((item) => (
            <button key={item.id} type="button" className={item.id === client ? "on" : ""} onClick={() => setClient(item.id)}>
              {item.label}
            </button>
          ))}
        </span>
      }
      className="demo-config"
    >
      <pre className="cfg-code" key={current.id}>
        {current.lines.map((line, index) => <div key={index}><i>{index + 1}</i><code>{highlight(line)}</code></div>)}
      </pre>
      <div className="cfg-foot">
        <span className="cfg-name"><Icon name="plug" size={14} /><span><strong>本机 MCP 配置（仅监听 127.0.0.1）</strong><em>免费 · 不扣 AI 点数 · 点下方前往各引擎插件页</em></span></span>
        <span className="cfg-engines" aria-label="前往各引擎插件安装页">
          <button type="button" onClick={() => go("engines", "cocos")} title="前往 Cocos 3.x 插件安装页">Cocos 3.x →</button>
          <button type="button" onClick={() => go("engines", "cocos2x")} title="前往 Cocos 2.x 插件安装页">Cocos 2.x →</button>
          <button type="button" onClick={() => go("engines", "unity")} title="前往 Unity UGUI 插件安装页">Unity →</button>
          <button type="button" onClick={() => go("engines", "godot")} title="前往 Godot 4 插件安装页">Godot 4 →</button>
          <button type="button" onClick={() => go("engines", "unreal")} title="前往 Unreal UMG 插件安装页">Unreal →</button>
        </span>
      </div>
      <p className="cfg-note"><Icon name="info" size={13} />在引擎插件面板点一下「一键写入配置」即可生成，按工程路径分配固定端口，同时开多个工程也不会连错。</p>
    </DemoWindow>
  );
}
