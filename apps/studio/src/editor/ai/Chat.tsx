import { boot } from "../../state/boot";
import { useEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@ui";
import { canvasIntent } from "../../../../../packages/uiir/src/canvas-plan";
import type { AiQuota } from "../../account/api";
import { findNode } from "../../model";
import { useBetaMode } from "../../account/plans";
import { copyText } from "../../shell/clipboard";
import { Icon } from "../../ui/Icon";
import { LoginDialog } from "../../account/LoginDialog";
import {
  bindBridgeContext, getBridgeState, sendBridgeUserMessage, startCanvasBridge, stopCanvasBridge,
  subscribeBridgeState, syncCanvasBridge, type AgentTurnEvent, type BridgeSnapshotState,
} from "./agent-bridge";
import { bridgeScope } from "./bridge-session";
import { CanvasQuickActions } from "./CanvasQuickActions";
import { isByokReady, loadByokConfig, onByokChange } from "./byok";
import { AGENT_PROMPT_CARDS } from "./canvas-agent";
import { artIntent } from "./chat-art";
import { skinIntent, skinReply, skinStyle } from "./chat-skin";
import { ChatSkinActions } from "./ChatSkinActions";
import { visibleNodes } from "./nodes";
import { currentShop } from "./shop";
import { ChatArtwork, type ArtRequest } from "./ChatArtwork";
import { AiSettingsDialog, AgentBridgeDialog } from "./ChatConnections";
import {
  MAX_INPUT, STORAGE_PREFIX, addSkinReply, buildChatContext, loadHistory, saveHistory, startFlight,
  listeners, flights, outcomes, nextId, type EngineMode,
} from "./chat-session";
import { codePoints, featureOn } from "./common";
import type { AiContext } from "./context";
import { ChatMarkdown } from "./markdown";
import "./chat.css";

export { buildChatContext } from "./chat-session";

/* ==========================================================================
   右侧“AI”标签里的对话与画布智能体：
   先分流本地换皮、模板与需要确认的重绘，再按以下优先级处理普通对话。
   1. 若已接入外部免 Key Agent（MCP / 桥接会话），优先与外部 Agent 双向同步画布；
   2. 否则配置了自定义 API Key（BYOK）时，浏览器直连 DeepSeek / OpenAI / Gemini / Ollama；
   3. 否则已登录且服务端开通对话（quota.features.chat）且有剩余条数时，走 /api/ai/chat；
   4. 未连接模型时仍可使用内置示例，登录用户也能在输入框调用本地换皮。
   ========================================================================== */

const IDEAS: Array<{ title: string; sub: string }> = [
  { title: "帮我点评当前图层结构与命名", sub: "基于完整图层树给优化建议" },
  { title: "不改美术 PSD 怎么写 .rules.json？", sub: "外置规则配置步骤" },
  { title: "导出 Unity / Cocos 要注意什么？", sub: "九宫格 · 坐标系 · 增量更新" },
  { title: "怎么发无损换皮包给美术？", sub: "换皮导出与回流流程" },
];

/* ---------- 界面 ---------- */

export default function Chat({
  quota,
  userId,
  ctx,
  projectKey,
  onPlans,
  onAccountSettings,
}: {
  quota?: AiQuota;
  userId?: number;
  ctx: AiContext;
  projectKey: string;
  onPlans?: () => void;
  onAccountSettings?: () => void;
}) {
  const bridgeKey = bridgeScope(projectKey, userId);
  const key = `${STORAGE_PREFIX}:${bridgeKey}`;
  const betaMode = useBetaMode();
  const [, bump] = useReducer((value: number) => value + 1, 0);
  const byok = loadByokConfig(userId);
  const [bridge, setBridge] = useState<BridgeSnapshotState>(() => getBridgeState(bridgeKey));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const [bridgeWaiting, setBridgeWaiting] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [art, setArt] = useState<ArtRequest>();
  const [withContext, setWithContext] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    listeners.add(bump);
    const unsubByok = onByokChange(bump);
    return () => {
      listeners.delete(bump);
      unsubByok();
    };
  }, []);

  useEffect(() => {
    setBridge(getBridgeState(bridgeKey));
    const unsubState = subscribeBridgeState(bridgeKey, () => setBridge(getBridgeState(bridgeKey)));
    const stableCtx: AiContext = {
      get project() {
        return ctxRef.current.project;
      },
      get selection() {
        return ctxRef.current.selection;
      },
      commit: (update) => ctxRef.current.commit(update),
      commitCanvas: ctx.commitCanvas,
      addImages: (files) => ctxRef.current.addImages(files),
      addAudio: (audio) => ctxRef.current.addAudio?.(audio),
      select: (ids) => ctxRef.current.select(ids),
      notify: (notice) => ctxRef.current.notify(notice),
      get preview() {
        return ctxRef.current.preview;
      },
      setPreview: (p) => ctxRef.current.setPreview?.(p),
      openFramesStudio: () => ctxRef.current.openFramesStudio?.(),
      fitBounds: (bounds) => ctxRef.current.fitBounds?.(bounds),
    };
    const handleAgentTurn = (turn: AgentTurnEvent) => {
      const targetKey = keyRef.current;
      const now = Date.now();
      const content =
        turn.message?.trim() ||
        (turn.actionSummary ? `已按要求更新画布：${turn.actionSummary}` : "已完成画布同步。");
      saveHistory(targetKey, [
        ...loadHistory(targetKey),
        {
          id: nextId(),
          role: "assistant",
          content,
          ...(turn.actionSummary ? { actionSummary: turn.actionSummary } : {}),
          at: now,
        },
      ]);
      setBridgeWaiting(false);
      bump();
    };
    const unbind = bindBridgeContext(bridgeKey, stableCtx, handleAgentTurn);
    return () => {
      unbind();
      unsubState();
    };
  }, [bridgeKey]);

  useEffect(() => {
    syncCanvasBridge(bridgeKey);
  }, [bridgeKey, ctx.project, ctx.selection]);

  useEffect(() => {
    if (!bridge.agentConnected) setBridgeWaiting(false);
  }, [bridge.agentConnected]);

  const messages = loadHistory(key);
  const flight = flights.get(key);
  const outcome = outcomes.get(key);
  const busy = !!flight;

  // 失败或取消后，把那条消息的文字放回输入框（只放一次，且不覆盖用户已经在写的新内容）
  useEffect(() => {
    if (outcome && !outcome.restored) {
      outcome.restored = true;
      setDraft((current) => (current ? current : outcome.text));
    }
  }, [outcome]);

  // 新消息或开始等待时滚到底；空白欢迎页保持在顶部完整露出 4 张游戏 UI 生成卡
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = messages.length > 0 || busy || bridgeWaiting ? list.scrollHeight : 0;
  }, [messages.length, busy, bridgeWaiting]);

  useEffect(() => {
    if (!bridge.active) setBridgeWaiting(false);
  }, [bridge.active]);
  const bridgeReady = bridge.active && bridge.agentConnected;
  const byokReady = isByokReady(byok);
  const chat = quota?.chat;
  const generate = quota && featureOn(quota, "generate");
  const edit = quota && featureOn(quota, "edit");
  const matting = quota && featureOn(quota, "matting");
  const imageTools = userId && quota && (generate || edit || matting);
  const shop = currentShop(ctx);
  const cloudEnabled = Boolean(userId && quota && featureOn(quota, "chat"));
  const cloudExhausted = cloudEnabled && Boolean(chat && chat.remaining <= 0);
  const mode: EngineMode = bridgeReady ? "bridge" : byokReady ? "byok" : cloudEnabled && !cloudExhausted ? "cloud" : "none";

  const used = codePoints(draft);
  const pickedCount = ctx.selection.filter((id) => id !== ctx.project.root.id).length;

  const openBridgeDialog = () => {
    if (!userId && boot.channel === "public-beta") { setLoginOpen(true); return; }
    setBridgeOpen(true);
    if (!bridge.active && !bridge.starting && !bridge.error) {
      void startCanvasBridge(bridgeKey);
    }
  };

  const submitPrompt = (rawText: string) => {
    const text = rawText.trim();
    if (!text || busy || flights.has(key)) return;
    const picked = ctx.selection.length === 1 ? findNode(ctx.project.root, ctx.selection[0]!) : undefined;
    const selectedImage = picked?.kind === "image" && !!picked.assetId;
    const skin = skinIntent(text, selectedImage, !!shop);
    if (skin) {
      setConfirmClear(false);
      outcomes.delete(key);
      if (skin === "single" && userId && edit) {
        setArt({ mode: "reskin", prompt: skinStyle(text) });
        return;
      }
      if (rawText === draft) setDraft("");
      if (skin === "shop" && userId) {
        void startFlight({ key, mode: "skin-shop", byok, userId, text, ctx });
        return;
      }
      const hasImages = visibleNodes(ctx.project, null).some(node => !!node.assetId && (node.kind === "image" || node.kind === "button"));
      if (skin === "scene" && hasImages && userId && edit && ctx.openReskin) {
        ctx.openReskin(skinStyle(text));
        return;
      }
      addSkinReply(key, text, skinReply(skin === "scene" && !hasImages ? "choose" : skin, text, hasImages, selectedImage));
      return;
    }
    if (imageTools && mode !== "bridge") {
      const action = artIntent(text, !!shop);
      if (action) {
        setArt({ mode: action, prompt: text });
        return;
      }
    }
    if (mode === "none") {
      outcomes.set(key, { tone: "info", message: "当前可直接体验换皮、下载工程包或创建星港商城。其他对话请连接模型。", text, restored: true });
      bump();
      return;
    }
    setConfirmClear(false);
    if (rawText === draft) setDraft("");
    if (mode === "bridge") {
      outcomes.delete(key);
      saveHistory(key, [...loadHistory(key), { id: nextId(), role: "user", content: text, at: Date.now() }]);
      setBridgeWaiting(true);
      bump();
      const contextStr = withContext ? buildChatContext(ctx.project, ctx.selection) : undefined;
      void sendBridgeUserMessage(bridgeKey, text, contextStr).catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        const message = err instanceof Error ? err.message : "发送给外部 Agent 失败，请重试。";
        outcomes.set(key, { tone: "err", message, text, restored: false });
        setBridgeWaiting(false);
        bump();
      });
      return;
    }
    void startFlight({
      key,
      mode,
      byok,
      userId,
      text,
      context: withContext ? buildChatContext(ctx.project, ctx.selection) : undefined,
      ctx,
    });
  };

  const runStarterCard = (card: (typeof AGENT_PROMPT_CARDS)[number]) => {
    if (!busy) void startFlight({ key, mode: "preset", byok, userId, text: card.prompt, ctx });
  };

  const submit = () => {
    submitPrompt(draft);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  const clear = () => {
    saveHistory(key, []);
    outcomes.delete(key);
    setBridgeWaiting(false);
    setConfirmClear(false);
    bump();
  };

  const modeLabel =
    mode === "bridge"
      ? `Agent · ${bridge.agentName || "已连接"}`
      : mode === "byok"
        ? byok.model
        : mode === "cloud"
          ? "云端"
          : "";
  const modeClass =
    mode === "bridge"
      ? "is-bridge"
      : mode === "byok"
        ? "is-byok"
        : mode === "cloud"
          ? "is-cloud"
          : "";

  return (
    <div className="ai-tab aig-chat">
      {art && userId && quota && <ChatArtwork key={key} projectKey={projectKey} request={art} userId={userId} ctx={ctx} quota={quota}
        onClose={() => setArt(undefined)}
        onApplied={(label, summary) => {
          const at = Date.now();
          saveHistory(key, [...loadHistory(key), { role: "user", id: nextId(), at, content: label },
            { role: "assistant", id: nextId(), at, content: "已应用预览结果。", actionSummary: summary }]);
          setDraft("");
          bump();
        }} />}
      <div className="ai-tab-head">
        <span className="ai-title">
          <Icon name="sparkle" size={15} />
          <span>AI 对话</span>
          {mode !== "none" && (
            <span className={`aig-mode-pill ${modeClass}`} title={`当前对话引擎：${modeLabel}`}>{modeLabel}</span>
          )}
        </span>
        <div className="aig-chat-head-actions">
          {confirmClear ? (
            <span className="aig-chat-confirm" role="group" aria-label="确认清空对话">
              <span>清空 {messages.length} 条？</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={clear}>清空</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmClear(false)}>取消</button>
            </span>
          ) : (
            <>
              <button
                type="button"
                className={`icon-btn aig-bridge-btn ${bridge.active ? (bridge.agentConnected ? "is-connected" : "on") : ""}`}
                onClick={openBridgeDialog}
                title="连接外部 Agent（免 Key · MCP）"
                aria-label="连接外部 Agent"
              >
                <Icon name="plug" size={14} />
              </button>
              <button type="button" className="btn btn-ghost btn-sm aig-head-btn" onClick={() => setSettingsOpen(true)} title="配置自定义 API Key / 兼容模型">
                <Icon name="settings" size={13} />AI 设置
              </button>
              <button
                type="button"
                className="icon-btn aig-clear-btn"
                disabled={messages.length === 0 || busy}
                onClick={() => setConfirmClear(true)}
                title="清空对话"
                aria-label="清空对话"
              >
                <Icon name="trash" size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="ai-tab-body aig-chat-body" ref={listRef} role="log" aria-live="polite" aria-label="对话记录">
        {messages.length === 0 && !flight ? (
          <>
            <div className="aig-gen-section">
              <div className="aig-gen-head">
                <strong>从示例开始</strong>
                <span>本地生成 · 不占对话额度</span>
              </div>
              <div className="aig-gen-grid">
                {AGENT_PROMPT_CARDS.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className="aig-gen-card"
                    disabled={busy}
                    onClick={() => runStarterCard(card)}
                    title={card.prompt}
                  >
                    <strong>{card.title}</strong>
                    <small>{card.sub}</small>
                    <em>{card.badge}</em>
                  </button>
                ))}
              </div>
            </div>
            {!!userId && <div className="aig-skin-links">
              <Button size="sm" disabled={busy} onClick={() => submitPrompt("我想试试换皮，没装 Cocos")}>体验星港换皮</Button>
              <Button size="sm" disabled={busy} onClick={() => submitPrompt("给我一个能拖进工坊的换皮包")}>拿示例工程包</Button>
            </div>}
            <CanvasQuickActions ctx={ctx} />
            {mode !== "none" && (
              <>
                <div className="ai-advisor-divider"><span>开发规范与修改指令示例</span></div>
                <div className="ai-ideas">
                  {IDEAS.map((idea) => (
                    <button key={idea.title} type="button" onClick={() => { setDraft(idea.title); inputRef.current?.focus(); }}>
                      <strong>{idea.title}</strong>
                      <span>{idea.sub}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        ) : (
          <ul className="aig-chat-list">
            {messages.map((message, index) => (
              <li key={message.id} className={`aig-msg ${message.role}`}>
                {message.role === "user" ? (
                  <p className="aig-bubble">{message.content}</p>
                ) : (
                  <div className="aig-bubble">
                    <ChatMarkdown text={message.content} />
                    {message.skin && <ChatSkinActions action={message.skin} />}
                    {message.interrupted && messages[index - 1]?.role === "user" && canvasIntent(messages[index - 1]!.content) === "shop" && (
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void startFlight({
                        key, mode: "local", byok, userId, text: messages[index - 1]!.content, ctx,
                      })}>用原需求重建商店 · 免费</button>
                    )}
                    {message.actionSummary && (
                      <div className="aig-action-badge" role="status">
                        <Icon name="check" size={13} />
                        <span>{message.actionSummary} · Ctrl+Z 可撤销</span>
                      </div>
                    )}
                    <button type="button" className="aig-msg-copy" onClick={() => void copyText(message.content)} aria-label="复制这条回复">
                      <Icon name="copy" size={12} />复制
                    </button>
                  </div>
                )}
              </li>
            ))}
            {flight && (
              <>
                <li className="aig-msg user"><p className="aig-bubble">{flight.text}</p></li>
                <li className="aig-msg assistant" aria-live="polite">
                  <div className="aig-bubble aig-thinking">
                    <span className="aig-thinking-row"><span className="spinner tiny" />{flight.progress ?? "正在规划并应用到画布…"}</span>
                    <span className="aig-chat-bar" role="progressbar" aria-label="正在思考"><i /></span>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => flight.controller.abort()}>取消</button>
                  </div>
                </li>
              </>
            )}
            {bridgeWaiting && mode === "bridge" && (
              <li className="aig-msg assistant" aria-live="polite">
                <div className="aig-bubble aig-thinking">
                  <span className="aig-thinking-row">
                    <span className="spinner tiny" />
                    已发送给 {bridge.agentName || "外部 Agent"}，等待响应…
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setBridgeWaiting(false)}>
                    关闭等待
                  </button>
                </div>
              </li>
            )}
          </ul>
        )}
        {bridge.error && !bridgeOpen && bridge.error !== outcome?.message && (
          <p className="aig-chat-note err" role="alert">
            <Icon name="alert" size={13} /><span>{bridge.error}</span>
            <button type="button" className="link-btn" onClick={openBridgeDialog}>管理连接</button>
          </p>
        )}
        {outcome && (
          <p className={`aig-chat-note ${outcome.tone}`} role={outcome.tone === "err" ? "alert" : "status"}>
            <Icon name={outcome.tone === "err" ? "alert" : "info"} size={13} /><span>{outcome.message}</span>
          </p>
        )}
      </div>

      <div className="aig-chat-foot">
        {imageTools && <div className="aig-art-bar">
          <Button size="sm" disabled={busy} onClick={() => setArt({ mode: generate ? "generate" : matting ? "matting" : "recolor", prompt: draft })}>
            <Icon name="sparkle" size={13} />AI 素材
          </Button>
          {shop && generate ? <Button size="sm" disabled={busy} onClick={() => setArt({ mode: "sheet", prompt: "" })}>绘制商品图标</Button>
            : <span className="muted">{[generate && "生图", edit && "改色 · 换皮", matting && "抠图"].filter(Boolean).join(" · ")}</span>}
        </div>}
        {mode !== "none" || userId ? (
          <>
            {mode !== "none" && <div className="aig-chat-ctx-bar">
              <span className="aig-chat-ctx-label">附带当前选中内容作为上下文</span>
              <span className="aig-chat-ctx-meta">{withContext ? (pickedCount > 0 ? `已选 ${pickedCount} 项` : "全画布摘要") : "已关闭"}</span>
              <button
                type="button"
                className={`switch ${withContext ? "on" : ""}`}
                role="switch"
                aria-checked={withContext}
                aria-label="附带当前选中内容作为上下文"
                onClick={() => setWithContext((value) => !value)}
              >
                <span />
              </button>
            </div>}

            <div className="ai-input">
              <textarea
                ref={inputRef}
                rows={2}
                value={draft}
                placeholder={mode === "none" ? "试试输入「给我一个换皮包」" : "描述要生成的界面、修改选中节点属性，或问导出规范（Enter 发送）"}
                aria-label="对话输入"
                onChange={(event) => {
                  const value = event.target.value;
                  setDraft(codePoints(value) > MAX_INPUT ? Array.from(value).slice(0, MAX_INPUT).join("") : value);
                }}
                onKeyDown={onKeyDown}
              />
              <div className="ai-input-bar">
                <span className="muted aig-chat-count">{used} / {MAX_INPUT}</span>
                <span className="sb-spacer" />
                <button type="button" className="btn btn-primary btn-sm" disabled={!draft.trim() || busy} onClick={submit}>
                  <Icon name="send" size={13} />发送
                </button>
              </div>
            </div>

            <p className={`aig-chat-legal${mode === "cloud" ? " is-cloud" : ""}`}>
              {mode === "none" ? (
                <>
                  {cloudExhausted ? "本站对话额度已用完。" : "当前未连接对话模型。"}换皮示例与模板仍可使用。
                  <button type="button" onClick={openBridgeDialog}>{bridge.active ? "管理连接" : "连接我的 Agent"}</button>
                  {!betaMode && onPlans
                    ? <button type="button" onClick={onPlans}>查看套餐</button>
                    : onAccountSettings && <button type="button" onClick={onAccountSettings}>账号设置</button>}
                </>
              ) : mode === "bridge" ? (
                <>已通过免 Key 桥接直连 {bridge.agentName || "外部 Agent"} · 零额度消耗。<button type="button" onClick={openBridgeDialog}>管理连接</button></>
              ) : mode === "byok" ? (
                <>直连自定义接口 · Key 仅存本机浏览器。<button type="button" onClick={() => setSettingsOpen(true)}>更改</button></>
              ) : (
                <>
                  {chat && <span>{`可用 ${chat.remaining} 条`}</span>}
                  <button type="button" onClick={() => setSettingsOpen(true)}>配置自定义 API Key</button>
                </>
              )}
            </p>
          </>
        ) : bridge.active && !bridge.agentConnected ? (
          <div className="aig-unlock-card is-waiting" role="region" aria-label="等待外部 Agent 连接">
            <div className="aig-unlock-head">
              <span className="aig-unlock-ic" aria-hidden="true"><Icon name="plug" size={15} /></span>
              <div className="aig-unlock-copy">
                <strong>等待外部 Agent 连入画布…</strong>
                <span>把配对指令发给你的 Agent（或添至 Claude / Cursor MCP），握手后自动解锁。</span>
              </div>
            </div>
            <div className="aig-unlock-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={openBridgeDialog}>
                <Icon name="plug" size={13} />查看配对指令
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => stopCanvasBridge(bridgeKey)}>
                断开桥接
              </button>
            </div>
          </div>
        ) : (
          <div className="aig-unlock-card" role="region" aria-label="连接 AI 对话模型">
            <div className="aig-unlock-head">
              <span className="aig-unlock-ic" aria-hidden="true"><Icon name="lock" size={15} /></span>
              <div className="aig-unlock-copy">
                <strong>连接大模型开启 AI 自由对话</strong>
                <span>无需填 Key 也可接入你自己的 Agent（Antigravity / Claude Code / Cursor），或登录账号使用云端额度。</span>
              </div>
            </div>
            <button type="button" className="btn btn-primary btn-sm aig-unlock-bridge-btn" onClick={openBridgeDialog}>
              <Icon name="plug" size={13} />连接我的 Agent（免 Key · MCP）
            </button>
            <div className="aig-unlock-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLoginOpen(true)}>
                登录账号
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSettingsOpen(true)}>
                <Icon name="key" size={13} />配置 API Key
              </button>
            </div>
          </div>
        )}
      </div>

      {bridgeOpen && (
        <AgentBridgeDialog
          bridge={bridge}
          onStart={() => void startCanvasBridge(bridgeKey)}
          onStop={() => stopCanvasBridge(bridgeKey)}
          onClose={() => setBridgeOpen(false)}
        />
      )}
      {settingsOpen && <AiSettingsDialog key={userId ?? "guest"} userId={userId} onClose={() => setSettingsOpen(false)} onAccountSettings={onAccountSettings} />}
      {loginOpen && <LoginDialog onClose={() => setLoginOpen(false)} />}
    </div>
  );
}
