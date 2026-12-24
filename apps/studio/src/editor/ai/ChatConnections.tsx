import { useEffect, useRef, useState } from "react";
import { Button, Dialog, Input, Select } from "@ui";
import { copyText } from "../../shell/clipboard";
import { Icon } from "../../ui/Icon";
import type { BridgeSnapshotState } from "./agent-bridge";
import {
  BYOK_PROVIDERS, byokError, byokOrigin, clearByokConfig, getProviderPreset, loadByokConfig, saveByokConfig, testByokConnection,
  type ByokConfig, type ByokProviderId,
} from "./byok";

/* ---------- AI 设置弹窗（BYOK 自定义 API Key） ---------- */

export function AiSettingsDialog({
  userId,
  onClose,
  onAccountSettings,
}: {
  userId?: number;
  onClose: () => void;
  onAccountSettings?: () => void;
}) {
  const saved = loadByokConfig(userId);
  const [draft, setDraft] = useState<ByokConfig>(saved);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const preset = getProviderPreset(draft.providerId);

  const test = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => test.current?.abort(), []);

  const update = (patch: Partial<ByokConfig>) => {
    test.current?.abort();
    test.current = undefined;
    setTesting(false);
    setTestResult(null);
    setDraft((cur) => {
      const origin = byokOrigin(cur.baseUrl);
      const resetKey = (patch.providerId && patch.providerId !== cur.providerId) ||
        (patch.baseUrl !== undefined && (!origin || byokOrigin(patch.baseUrl) !== origin));
      return { ...cur, ...patch, ...(resetKey ? { apiKey: "" } : {}) };
    });
  };

  const selectProvider = (id: ByokProviderId) => {
    if (id === draft.providerId) return;
    const { baseUrl, model } = getProviderPreset(id);
    update({ providerId: id, baseUrl, model });
  };

  const runTest = async () => {
    if (test.current) return;
    const controller = new AbortController();
    test.current = controller;
    setTesting(true);
    setTestResult(null);
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await testByokConnection(draft, controller.signal);
    clearTimeout(timeout);
    if (test.current !== controller) return;
    test.current = undefined;
    setTesting(false);
    if (res.ok) {
      setTestResult({ ok: true, text: `连接成功（${res.latencyMs} ms）。${draft.enabled ? "保存后生效。" : "直连尚未开启。"}` });
    } else {
      setTestResult({ ok: false, text: controller.signal.aborted ? "连接超时，请检查服务地址或网络。" : res.error });
    }
  };

  const save = () => {
    const issue = (draft.enabled || draft.apiKey || (draft.baseUrl && !byokOrigin(draft.baseUrl))) && byokError(draft);
    if (issue) {
      setTestResult({ ok: false, text: issue });
      return;
    }
    saveByokConfig(draft, userId);
    onClose();
  };

  const clearSaved = () => {
    clearByokConfig(userId);
    onClose();
  };

  return (
    <Dialog
      title="AI 设置"
      icon="settings"
      onClose={onClose}
      footer={
        <div className="aig-byok-foot">
          <Button size="sm" variant="ghost" onClick={clearSaved} disabled={!saved.apiKey && !saved.enabled}>清除配置</Button>
          <span className="sb-spacer" />
          <Button size="sm" disabled={testing} onClick={() => void runTest()}>
            {testing ? "测试中…" : "测试连接"}
          </Button>
          <Button size="sm" variant="primary" disabled={testing} onClick={save}>
            {draft.enabled ? "保存并启用" : "保存设置"}
          </Button>
        </div>
      }
    >
      <div className="aig-byok-form">
        <div className="fld fld-row">
          <div>
            <span className="fld-label">启用自定义 API Key 直连</span>
            <small>开启后对话直连所选服务商，测试连接也可能计费。关闭后使用账号云端额度。</small>
          </div>
          <button
            type="button"
            className={`switch ${draft.enabled ? "on" : ""}`}
            role="switch"
            aria-checked={draft.enabled}
            aria-label="启用自定义 API Key 直连"
            onClick={() => update({ enabled: !draft.enabled })}
          >
            <span />
          </button>
        </div>

        <div className="aig-byok-row">
          <label htmlFor="byok-provider">模型服务商</label>
          <Select id="byok-provider" value={draft.providerId} onChange={e => selectProvider(e.target.value as ByokProviderId)}>
            {BYOK_PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
          <small>{preset.hint}</small>
        </div>

        <div className="aig-byok-row">
          <label htmlFor="byok-base-url">API 地址（Base URL）</label>
          <Input
            id="byok-base-url"
            className="fld-input mono"
            value={draft.baseUrl}
            onChange={(e) => update({ baseUrl: e.target.value })}
            placeholder="https://api.deepseek.com/v1"
            spellCheck={false}
          />
        </div>

        <div className="aig-byok-row">
          <label htmlFor="byok-api-key">{preset.requiresKey ? "API Key" : "API Key（本地 Ollama 可留空）"}</label>
          <Input
            id="byok-api-key"
            type="password"
            className="fld-input mono"
            value={draft.apiKey}
            onChange={(e) => update({ apiKey: e.target.value })}
            placeholder={preset.requiresKey ? "sk-..." : "本地运行可不填"}
            autoComplete="off"
            spellCheck={false}
          />
          <small>密钥按账号保存在本机，仅发送给模型服务商。更换服务商或域名需重新填写。请勿在共用设备保存。</small>
        </div>

        <div className="aig-byok-row">
          <label htmlFor="byok-model">模型名称（Model）</label>
          <Input
            id="byok-model"
            className="fld-input mono"
            value={draft.model}
            onChange={(e) => update({ model: e.target.value })}
            placeholder={preset.model || "gpt-4o-mini"}
            spellCheck={false}
          />
        </div>

        {testResult && (
          <div className={`aig-byok-test ${testResult.ok ? "ok" : "err"}`} role="status">
            <Icon name={testResult.ok ? "check" : "alert"} size={14} />
            <span>{testResult.text}</span>
          </div>
        )}

        {onAccountSettings && (
          <div className="aig-byok-row">
            <button type="button" className="link-btn" onClick={() => { onClose(); onAccountSettings(); }}>
              账号与云端设置 →
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/* ---------- 外部 Agent 免 Key 配对弹窗 ---------- */

export function AgentBridgeDialog({
  bridge,
  onStart,
  onStop,
  onClose,
}: {
  bridge: BridgeSnapshotState;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"prompt" | "claude" | "json">("prompt");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8787";
  const token = bridge.agentToken;
  const stateUrl = token ? `${origin}/api/agent-bridge/agent/${token}/state` : "";
  const executeUrl = token ? `${origin}/api/agent-bridge/agent/${token}/execute` : "";
  const mcpUrl = token ? `${origin}/api/mcp/canvas/${token}` : "";

  const promptText = token
    ? [
        "请接入我当前打开的 AssetClean Studio 网页画布（免 Key 实时同步，支持 Ctrl+Z 撤销）：",
        `1. 先读取画布与动作协议：GET ${stateUrl}`,
        `2. 生成 UI 画板、修改图层或回复我：POST ${executeUrl}`,
        `3. 标准 HTTP MCP 地址（Claude Code / Cursor / Antigravity）：${mcpUrl}`,
      ].join("\n")
    : "";

  const claudeText = token ? `claude mcp add --transport http assetclean-canvas ${mcpUrl}` : "";

  const jsonText = token
    ? JSON.stringify(
        {
          mcpServers: {
            "assetclean-canvas": {
              type: "http",
              url: mcpUrl,
            },
          },
        },
        null,
        2,
      )
    : "";

  const activeText = tab === "prompt" ? promptText : tab === "claude" ? claudeText : jsonText;
  const copyLabel =
    tab === "prompt" ? "复制接入指令" : tab === "claude" ? "复制 Claude Code 命令" : "复制 MCP JSON";

  const copySnippet = () => {
    if (!activeText) return;
    void copyText(activeText).then(() => setCopied(true));
  };

  return (
    <Dialog
      title="连接我的 Agent（免 Key · 实时画布桥）"
      icon="plug"
      onClose={onClose}
      footer={
        <div className="aig-byok-foot">
          {(bridge.active || bridge.starting) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                onStop();
                onClose();
              }}
            >
              {bridge.starting ? "取消连接" : "断开桥接"}
            </button>
          )}
          <span className="sb-spacer" />
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            完成
          </button>
        </div>
      }
    >
      <div className="aig-bridge-dialog">
        <div className={`aig-bridge-status ${bridge.agentConnected ? "is-ok" : ""}`} role="status">
          <span className="aig-bridge-dot" aria-hidden="true" />
          <div className="aig-bridge-status-copy">
            <strong>
              {bridge.agentConnected
                ? `已连接外部 Agent：${bridge.agentName || "External Agent"}`
                : bridge.error ? "画布连接已断开"
                : bridge.starting ? "正在生成画布配对会话…"
                : "等待外部 Agent 握手连入…"}
            </strong>
            <span>
              {bridge.agentConnected
                ? "右侧对话输入框已解锁，你可以直接在这里发消息，或继续在你的 Agent 中操作当前画布。"
                : bridge.error ? "重试成功后，请使用新的配对指令。"
                : "直接把下方配对指令发给你当前使用的 Agent（如 Antigravity / Claude Code / Cursor），免填 API Key 且不消耗服务器点数。"}
            </span>
          </div>
        </div>

        {bridge.error && (
          <div className="aig-byok-test err" role="alert">
            <Icon name="alert" size={14} />
            <span>{bridge.error}</span>
            <span className="sb-spacer" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={onStart}>
              重试
            </button>
          </div>
        )}

        {token && !bridge.starting && (
          <>
            <div className="segmented aig-bridge-tabs" role="tablist" aria-label="Agent 接入方式">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "prompt"}
                className={tab === "prompt" ? "on" : ""}
                onClick={() => setTab("prompt")}
              >
                发给当前 Agent（最快）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "claude"}
                className={tab === "claude" ? "on" : ""}
                onClick={() => setTab("claude")}
              >
                Claude Code
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "json"}
                className={tab === "json" ? "on" : ""}
                onClick={() => setTab("json")}
              >
                Cursor / MCP JSON
              </button>
            </div>

            <pre className="aig-bridge-code">{activeText}</pre>

            <div className="aig-bridge-copy-row">
              <button type="button" className="btn btn-primary btn-sm" onClick={copySnippet}>
                <Icon name={copied ? "check" : "copy"} size={13} />
                {copied ? "已复制到剪贴板" : copyLabel}
              </button>
              <span>当前网页关闭后配对码自动失效</span>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
