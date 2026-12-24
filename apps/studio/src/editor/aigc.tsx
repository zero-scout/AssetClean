import { editionLabel, openStudio } from "../state/boot";
import { ModalPortal } from "../ui/primitives/ModalPortal";
import { useDialogFocus } from "../ui/primitives/focus";
import { Suspense, lazy, useEffect, useRef, useState, type ComponentType, type LazyExoticComponent } from "react";
import { quotaHasPoints, refreshAiQuota, useAiQuota } from "../account/ai";
import { accountInitial, accountName, isSigningOut, peekUserId, useAccount, type AiQuota } from "../account/api";
import { catalogHasAiPoints, planName, useBetaMode, usePlans, useReleaseMode } from "../account/plans";
import type { StudioAnnotation, UiNode } from "../model";
import type { CommandId } from "../shell/commands";
import { Fields, useFieldValues, type Field } from "../shell/fields";
import { useDismiss } from "../shell/Menu";
import { Icon, type IconName } from "../ui/Icon";
import { LoginDialog, useSignOut } from "../account/LoginDialog";
import { InviteDialog } from "../account/InviteDialog";
import { CanvasQuickActions } from "./ai/CanvasQuickActions";
import { LAYER_PARTS, TRANSLATE_LANGS } from "./ai/client";
import { featureOn } from "./ai/common";
import type { AiContext } from "./ai/context";
import { projectScopeId } from "./ai/nodes";
import { STYLES } from "./ai/styles";

/* ==========================================================================
   AIGC 面板：浮在底部工具条上方，按账号和站点能力显示对应工具
   ========================================================================== */

type AiTool = { id: CommandId; label: string; icon: IconName; lead: string; fields: Field[]; action: string; cost: string; comingSoon?: boolean };

export const AI_TOOLS: AiTool[] = [
  {
    id: "ai.image",
    label: "生图",
    icon: "sparkle",
    lead: "写一句描述，生成图标、按钮、背景。可附带参考图让风格更一致。",
    fields: [
      { kind: "textarea", id: "prompt", label: "想要什么", placeholder: "比如：Q 版金币图标，金色描边，透明背景", rows: 3 },
      { kind: "refs", id: "refs", label: "参考图", count: 3, hint: "可选，最多 3 张" },
      { kind: "select", id: "style", label: "风格", options: STYLES },
      { kind: "segmented", id: "ratio", label: "比例", options: ["1:1", "3:2", "2:3"] },
      { kind: "segmented", id: "count", label: "数量", options: ["1", "2", "4"] },
      { kind: "toggle", id: "alpha", label: "透明背景", hint: "图标、按钮一般都要", on: true },
    ],
    action: "生成",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.reskin",
    label: "换皮",
    icon: "swap",
    lead: "先核对图片范围和点数，确认后交给 AI 重绘。预览满意后再应用到当前画布。",
    fields: [
      { kind: "select", id: "style", label: "换成什么风格", options: STYLES.slice(1) },
      { kind: "textarea", id: "prompt", label: "补充说明", placeholder: "比如：主色换成翠绿，边框用金色，按钮更圆", rows: 2 },
      { kind: "refs", id: "refs", label: "风格参考图", count: 2, hint: "可选，最多 2 张" },
      { kind: "segmented", id: "scope", label: "范围", options: ["整个场景", "选中的节点"] },
    ],
    action: "生成新皮",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.matting",
    label: "抠图",
    icon: "image",
    lead: "分离主体与背景，输出透明 PNG，可替换画布上的图片。",
    fields: [
      { kind: "drop", id: "file", label: "选择图片", accept: "image/*", hint: "或者先在画布上选中一张图" },
      { kind: "segmented", id: "mode", label: "方式", options: ["通用", "人物发丝", "光效 / 半透明"] },
    ],
    action: "开始抠图",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.translate",
    label: "翻译",
    icon: "globe",
    lead: "把整个场景的文字翻成别的语言，字太长时自动缩小字号，不会撑出框。",
    fields: [
      { kind: "chips", id: "langs", label: "翻成", options: TRANSLATE_LANGS, multiple: true },
      { kind: "text", id: "context", label: "游戏背景（可选）", placeholder: "比如：二次元奇幻 RPG，语气活泼" },
      { kind: "segmented", id: "scope", label: "范围", options: ["整个场景", "选中的节点"] },
      { kind: "toggle", id: "fit", label: "超出时自动缩小字号", on: true },
    ],
    action: "翻译",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.split",
    label: "拆图层",
    icon: "layers",
    lead: "只有一张效果图也能用：原位拆成按钮、文字、图标、背景等图层，位置不变。",
    fields: [
      { kind: "drop", id: "file", label: "选择效果图", accept: "image/*", hint: "或者先在画布上选中一张图" },
      { kind: "chips", id: "parts", label: "要拆出来的", options: LAYER_PARTS.map((p) => p.label), multiple: true },
      { kind: "toggle", id: "hideOrigin", label: "拆分后隐藏原图", on: true },
    ],
    action: "开始拆分",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.audio",
    label: "声音",
    icon: "play",
    lead: "输入描述制作游戏音频，可用类型由本站配置决定。",
    fields: [
      { kind: "segmented", id: "type", label: "类型", options: ["音效", "配音"] },
      { kind: "textarea", id: "prompt", label: "描述", placeholder: "比如：清脆的金币掉落声，短一点", rows: 2 },
      { kind: "segmented", id: "duration", label: "时长", options: ["1 秒", "2 秒", "3 秒", "5 秒", "10 秒"] },
    ],
    action: "生成",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.quick",
    label: "快捷功能",
    icon: "zap",
    lead: "选中一张图，点一下就处理。",
    fields: [
      {
        kind: "actions",
        id: "actions",
        label: "常用",
        options: [
          { label: "去背景", hint: "输出透明 PNG", icon: "image" },
          { label: "变清晰", hint: "放大 2× 并去掉压缩痕迹", icon: "zoomIn" },
          { label: "换配色", hint: "整体换一个主色", icon: "sparkle" },
          { label: "生成按钮三态", hint: "按下、悬停、禁用各来一张", icon: "button" },
        ],
      },
    ],
    action: "",
    cost: "",
  },
  {
    id: "ai.upscale",
    label: "高清放大",
    icon: "zoomIn",
    lead: "放大素材并预览细节。可选倍率与点数按当前通道显示。",
    fields: [
      { kind: "drop", id: "file", label: "选择图片", accept: "image/*", hint: "或者先在画布上选中一张图" },
      { kind: "segmented", id: "scale", label: "放大倍数", options: ["2×"] },
    ],
    action: "开始放大",
    cost: "消耗 AI 点数",
  },
  {
    id: "ai.video",
    label: "静图转序列帧",
    icon: "film",
    lead: "图生视频按所选通道计费。已有视频可以直接在本地拆帧。",
    fields: [
      { kind: "refs", id: "refs", label: "首帧", count: 1 },
      { kind: "textarea", id: "prompt", label: "怎么动", placeholder: "比如：宝箱打开，金光从里面涌出来", rows: 2 },
      { kind: "segmented", id: "duration", label: "时长", options: ["3 秒", "5 秒"] },
      { kind: "segmented", id: "ratio", label: "比例", options: ["16:9", "9:16", "1:1"] },
    ],
    action: "生成",
    cost: "零视频算力 · 反推提示词",
  },
  {
    id: "ai.3d",
    label: "图生 3D",
    icon: "cube",
    lead: "用图片做模型，或把现有 GLB 转成透明图标。",
    fields: [
      { kind: "refs", id: "refs", label: "原图", count: 1 },
    ],
    action: "生成模型",
    cost: "按所选模型计费",
  },
];

// 各 AI 工具的真实界面按需加载：只有已登录、服务端开通了对应能力才会下载，不进首屏包
type ToolProps = { quota: AiQuota; userId: number; ctx: AiContext };
type RealTool = { feature: Parameters<typeof featureOn>[1]; Component: LazyExoticComponent<ComponentType<ToolProps>> };
const REAL_TOOLS: Partial<Record<CommandId, RealTool>> = {
  "ai.image": { feature: "generate", Component: lazy(() => import("./AiImage")) },
  "ai.split": { feature: "layers", Component: lazy(() => import("./ai/Layers")) },
  "ai.reskin": { feature: "edit", Component: lazy(() => import("./ai/Reskin")) },
  "ai.translate": { feature: "translate", Component: lazy(() => import("./ai/Translate")) },
  "ai.matting": { feature: "matting", Component: lazy(() => import("./ai/Matting")) },
  "ai.upscale": { feature: "upscale", Component: lazy(() => import("./ai/Upscale")) },
  "ai.quick": { feature: "edit", Component: lazy(() => import("./ai/Quick")) },
  "ai.audio": { feature: "audio", Component: lazy(() => import("./ai/Audio")) },
};

const LocalModelDialog = lazy(() => import("../media/LocalModelDialog"));
const MediaDialog = lazy(() => import("../media/MediaDialog"));
const VideoReversePromptCard = lazy(() => import("../shell/VideoReversePromptCard"));

export function AigcPanel({ toolId, onTool, onClose, onOpenAi, ctx }: { toolId: CommandId; onTool: (id: CommandId) => void; onClose: () => void; onOpenAi: () => void; ctx: AiContext }) {
  const tool = AI_TOOLS.find((item) => item.id === toolId) ?? AI_TOOLS[0]!;
  // 翻译结果写入全项目共享的 project.i18n，切换场景时不能卸载组件丢失在途轮询；其余按场景根切换重置陈旧选项
  const scopeKey = tool.id === "ai.translate" ? projectScopeId(ctx.project) : ctx.project.root.id;
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, onClose, true, onClose);

  const coreTools = AI_TOOLS.filter((item) => !item.comingSoon && item.id !== "ai.video");
  const helperTools = AI_TOOLS.filter((item) => item.id === "ai.video");
  const soonTools = AI_TOOLS.filter((item) => item.comingSoon);

  const renderNavBtn = (item: AiTool) => (
    <button
      key={item.id}
      type="button"
      className={`${item.id === tool.id ? "on" : ""} ${item.comingSoon ? "is-soon" : ""}`}
      onClick={() => onTool(item.id)}
    >
      <Icon name={item.icon} size={14} />
      <span className="aigc-nav-label">{item.label}</span>
      {item.comingSoon && <span className="aigc-soon-tag">即将上线</span>}
    </button>
  );

  return (
    <ModalPortal><div ref={dialogRef} tabIndex={-1} data-tour-pause="true" className="aigc" role="dialog" aria-modal="true" aria-label={`AI ${tool.label}`}>
      <aside className="aigc-tabs" aria-label="AI 工具导航">
        <div className="aigc-nav-group">
          <span className="aigc-nav-title">AI 创作</span>
          {coreTools.map(renderNavBtn)}
        </div>
        <div className="aigc-nav-group">
          <span className="aigc-nav-title">辅助工具</span>
          {helperTools.map(renderNavBtn)}
        </div>
        {soonTools.length > 0 && (
          <div className="aigc-nav-group aigc-nav-soon">
            <span className="aigc-nav-title">规划中</span>
            {soonTools.map(renderNavBtn)}
          </div>
        )}
        <a
          className="aigc-nav-hub-link"
          href="/workbench/ai"
          onClick={(e) => {
            e.preventDefault();
            onClose();
            onOpenAi();
          }}
        >
          <span>独立 AI 创作页</span>
          <Icon name="arrowRight" size={12} />
        </a>
      </aside>
      <div className="aigc-main">
        <header className="aigc-main-head">
          <div className="aigc-main-title">
            <span className="aigc-main-ic"><Icon name={tool.icon} size={15} /></span>
            <div>
              <strong>{tool.label}</strong>
              <span>{tool.lead}</span>
            </div>
          </div>
          <button type="button" className="icon-btn tiny aigc-close" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={14} />
          </button>
        </header>
        <AiToolBody key={`${tool.id}:${scopeKey}`} tool={tool} ctx={ctx} closePanel={onClose} />
      </div>
    </div></ModalPortal>
  );
}

type ShellStatus = "guest" | "loading" | "unavailable" | "coming_soon";

/**
 * 已登录且服务端开通了这个工具要用的能力时是真实界面；
 * 未上线 / 服务端未配置 / 点数加载中则明确禁用并展示原因，绝不留“能点但没反应”的假按钮（AUDIT-UX-01）；
 * 未登录点“生成”或快捷操作卡片先弹登录。
 */
function AiToolBody({ tool, ctx, closePanel }: { tool: AiTool; ctx: AiContext; closePanel: () => void }) {
  const { user } = useAccount();
  const quota = useAiQuota(true);
  const [login, setLogin] = useState(false);
  const [localModel, setLocalModel] = useState(false);
  const [media, setMedia] = useState(false);
  if (tool.id === "ai.3d") {
    const insertIcon = (file: File) => {
      if (isSigningOut() || (peekUserId() ?? null) !== (user?.id ?? null)) return;
      ctx.addImages([file]);
      closePanel();
    };
    const enabled = quota?.mediaModels?.some(item => item.kind === "model");
    const status = !user ? "guest" : !quota ? "loading" : !enabled ? "unavailable" : null;
    return <>
      <div className="aigc-body aig-body">
        {status && <div className={`aigc-status-banner s-${status}`} role="status">
          <Icon name={status === "guest" ? "lock" : "alert"} size={14} />
          <span>{status === "guest" ? "登录后查看可用模型和点数。本地转图标无需登录。"
            : status === "loading" ? "正在读取可用模型和账号额度…"
            : "当前站点暂未开通图生 3D，仍可查看记录或用本地模型转图标。"}</span>
        </div>}
        <section className="aigc-model-source">
          <img src="/showcase/lander-icon.png" alt="登月舱模型导出的透明图标" width="128" height="128" />
          <div>
            <strong>把模型变成游戏图标</strong>
            <p>打开 GLB 或试用登月舱，转到喜欢的角度。可以直接放进画布，也能导出八方向图集。</p>
            <button type="button" className="btn btn-sm" onClick={() => setLocalModel(true)}>本地 GLB 转图标</button>
          </div>
        </section>
        <div className="aigc-model-detail">
          <strong>从图片生成模型</strong>
          <p>选择图层或本地图片，建议使用轮廓清晰的单个物体。GLB 可旋转预览，FBX 可下载后用建模工具打开。</p>
          {status === "unavailable" && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMedia(true)}>查看生成记录</button>}
        </div>
        {status === "loading" && user && <button type="button" className="btn btn-ghost"
          onClick={() => void refreshAiQuota(user.id, true)}>刷新额度</button>}
        {localModel && <Suspense fallback={<span role="status">正在打开本地工具…</span>}>
          <LocalModelDialog onClose={() => setLocalModel(false)} onInsertIcon={insertIcon} />
        </Suspense>}
        {media && <Suspense fallback={<span role="status">正在打开模型面板…</span>}>
          <MediaDialog kind="model" ctx={ctx} onInsertIcon={insertIcon} onClose={() => setMedia(false)} />
        </Suspense>}
      </div>
      <div className="aigc-foot">
        <span className="muted">{enabled ? "选择模型后确认点数" : "本地转图标免费"}</span>
        <button type="button" className="btn btn-primary btn-sm aigc-cta"
          disabled={status === "loading" || status === "unavailable"} onClick={() => setMedia(true)}>
          <Icon name="cube" size={16} />{status === "guest" ? "登录查看图生 3D" : status === "loading" ? "加载中…"
            : status === "unavailable" ? "图生 3D 暂未开通" : "打开图生 3D"}
        </button>
      </div>
    </>;
  }
  if (tool.id === "ai.video") {
    return (
      <div className="aigc-body aig-body">
        {quota?.mediaModels?.some(item => item.kind === "video") &&
          <button type="button" className="btn btn-primary" onClick={() => setMedia(true)}>
            <Icon name="film" size={16} />直接生成视频
          </button>}
        {media && <Suspense fallback={<span role="status">正在打开视频面板…</span>}>
          <MediaDialog kind="video" ctx={ctx} onClose={() => setMedia(false)} onForward={ctx.openFramesStudio} />
        </Suspense>}
        <Suspense fallback={<span className="muted">正在加载视频反推向导…</span>}>
          <VideoReversePromptCard ctx={ctx} compact />
        </Suspense>
      </div>
    );
  }
  const dedicated = tool.id === "ai.upscale" ? "upscale" : tool.id === "ai.matting" ? "matting" :
    tool.id === "ai.audio" ? "voice" : undefined;
  const enhanced = dedicated && quota?.mediaModels?.some(m => m.kind === dedicated) ? <>
    <button type="button" className="btn btn-ghost" onClick={() => setMedia(true)}>
      <Icon name="sparkle" size={15} />{dedicated === "upscale" ? "专用超分放大" : dedicated === "voice" ? "MiniMax 中文配音" : "云端精细抠图"}
    </button>
    {media && <Suspense fallback={<span role="status">正在打开工具…</span>}>
      <MediaDialog kind={dedicated} ctx={ctx} onClose={() => setMedia(false)}
        onUse={file => dedicated === "voice" ? ctx.addAudio(file, { kind: "voice" }) : ctx.addImages([file])} />
    </Suspense>}
  </> : null;
  const real = REAL_TOOLS[tool.id];
  if (real && user && quota && (featureOn(quota, real.feature) || (tool.id === "ai.quick" && featureOn(quota, "matting")))) {
    return (
      <Suspense fallback={<div className="aigc-body"><span className="muted">正在加载…</span></div>}>
        {enhanced}
        <real.Component key={user.id} quota={quota} userId={user.id} ctx={ctx} />
      </Suspense>
    );
  }
  if (enhanced) return <div className="aigc-body aig-body">{enhanced}</div>;
  const status: ShellStatus = tool.comingSoon || !real
    ? "coming_soon"
    : !user
      ? "guest"
      : !quota
        ? "loading"
        : "unavailable";
  return (
    <>
      <AigcForm
        tool={tool}
        status={status}
        onAction={status === "guest" ? () => setLogin(true) : undefined}
      />
      {login && <LoginDialog onClose={() => setLogin(false)} />}
    </>
  );
}

function AigcForm({ tool, status, onAction }: { tool: AiTool; status: ShellStatus; onAction?: () => void }) {
  const [values, setValues] = useFieldValues(tool.fields);
  const mode = useReleaseMode();
  const disabled = status !== "guest";
  const bannerText = status === "coming_soon"
    ? `「${tool.label}」仍在开发中，即将上线，当前仅展示界面规划。`
    : status === "loading"
      ? "正在读取服务器 AI 能力与账号额度…"
      : status === "unavailable"
        ? `当前账号或站点未开放「${tool.label}」能力，暂不可用。`
        : mode === "standard"
          ? `登录后即可使用「${tool.label}」，消耗每月赠送或已购 AI 点数，失败自动退点。`
          : `登录后可查看「${tool.label}」的使用权限和可用额度。`;
  const buttonLabel = status === "coming_soon"
    ? "即将上线"
    : status === "loading"
      ? "加载中…"
      : status === "unavailable"
        ? "当前暂不可用"
        : openStudio ? "登录查看权限" : `登录后${tool.action}`;
  return (
    <>
      <div className="aigc-body">
        <div className={`aigc-status-banner s-${status}`} role="status">
          <Icon name={status === "guest" ? "lock" : "alert"} size={14} />
          <span>{bannerText}</span>
        </div>
        <Fields
          fields={tool.fields}
          values={values}
          disabled={disabled}
          onAction={onAction ? () => onAction() : undefined}
          onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))}
        />
      </div>
      {tool.action && (
        <div className="aigc-foot">
          <span className="muted">
            {status === "coming_soon"
              ? "功能开发中"
              : status === "unavailable"
                ? "当前环境未开启该能力"
                : status === "loading"
                  ? "正在同步额度…"
                  : <><Icon name="sparkle" size={12} />{mode === "standard" ? tool.cost : "使用 AI 额度"}</>}
          </span>
          <button type="button" className="btn btn-primary btn-sm aigc-cta" disabled={disabled || !onAction} onClick={onAction}>
            <Icon name="sparkle" size={14} />
            {buttonLabel}
          </button>
        </div>
      )}
    </>
  );
}

/* ==========================================================================
   右侧“助手”标签：上方突出 4 项免登录本地画布动作；
   已登录且服务端开通对话（quota.features.chat）时按需加载完整对话界面（ai/Chat.tsx）；
   未登录时底部仅保留 1 张极简单卡登录解锁条（彻底移除禁用灰色卡片、大锁框与禁用输入框）。
   ========================================================================== */

const ChatPanel = lazy(() => import("./ai/Chat"));

export function AiTab({ onSettings, onPlans, ctx, projectKey }: { onSettings: () => void; onPlans: () => void; ctx: AiContext; projectKey: string }) {
  const { user } = useAccount();
  const quota = useAiQuota(Boolean(user));
  return (
    <Suspense fallback={<div className="ai-tab"><div className="ai-tab-body"><span className="muted">正在加载 AI 对话…</span></div></div>}>
      <ChatPanel key={`${user?.id ?? "guest"}:${projectKey}`} quota={quota ?? undefined} userId={user?.id} ctx={ctx} projectKey={projectKey} onPlans={onPlans} onAccountSettings={onSettings} />
    </Suspense>
  );
}

export function AiTabShell({ status, ctx, onSettings, onPlans }: { status: "guest" | "loading" | "unavailable"; ctx: AiContext; onSettings: () => void; onPlans: () => void }) {
  const [login, setLogin] = useState(false);
  const betaMode = useBetaMode();
  const isGuest = status === "guest";
  const stripTitle = isGuest
    ? "云端对话与批量 AI"
    : status === "loading"
      ? "云端对话与批量 AI"
      : "云端对话暂未开启";
  const stripSub = isGuest
    ? openStudio ? "登录后查看云端 AI 权限与额度" : "登录后解锁多轮对话、智能换皮与多语言翻译"
    : status === "loading"
      ? "正在同步账号 AI 能力与额度状态…"
      : "当前环境未开启云端对话，上方 4 项本地动作均可直接使用。";
  return (
    <div className="ai-tab ai-tab-shell">
      <div className="ai-tab-head">
        <span className="ai-title"><Icon name="sparkle" size={15} />画布助手</span>
        <button type="button" className="ai-settings-link" onClick={onSettings}><Icon name="settings" size={13} />设置</button>
      </div>
      <div className="ai-tab-body">
        <CanvasQuickActions ctx={ctx} />
      </div>
      <div className={`ai-cloud-strip ${isGuest ? "" : "is-muted"}`} role="region" aria-label={stripTitle}>
        <div className="ai-cloud-strip-head">
          <span className="ai-cloud-strip-ic" aria-hidden="true">
            <Icon name={status === "unavailable" ? "info" : "sparkle"} size={14} />
          </span>
          <div className="ai-cloud-strip-copy">
            <strong>{stripTitle}</strong>
            <span>{stripSub}</span>
          </div>
        </div>
        {isGuest ? (
          <div className="ai-cloud-strip-actions">
            <button type="button" className="btn btn-primary btn-sm ai-cloud-login-btn" onClick={() => setLogin(true)}>
              登录解锁
            </button>
            {!betaMode && (
              <button type="button" className="link-btn ai-cloud-plans-link" onClick={onPlans}>
                了解点数
              </button>
            )}
          </div>
        ) : status === "unavailable" && !betaMode ? (
          <div className="ai-cloud-strip-actions">
            <button type="button" className="link-btn ai-cloud-plans-link" onClick={onPlans}>
              查看套餐
            </button>
          </div>
        ) : null}
      </div>
      {login && <LoginDialog onClose={() => setLogin(false)} />}
    </div>
  );
}

/* ==========================================================================
   右侧“笔记”标签：图层批注（绑定到节点，随项目包与云端保存）+ 项目备注（存本机）
   ========================================================================== */

export function NotesTab({
  projectKey,
  annotations = [],
  nodes = [],
  selectedNode,
  onAddAnnotation,
  onToggleResolved,
  onDeleteAnnotation,
  onSelectNode,
}: {
  projectKey: string;
  annotations?: StudioAnnotation[];
  nodes?: UiNode[];
  selectedNode?: UiNode;
  onAddAnnotation?: (nodeId: string, text: string) => void;
  onToggleResolved?: (id: string) => void;
  onDeleteAnnotation?: (id: string) => void;
  onSelectNode?: (nodeId: string) => void;
}) {
  const [view, setView] = useState<"annotations" | "project">("annotations");
  const [filter, setFilter] = useState<"open" | "all" | "selected">("open");
  const [draft, setDraft] = useState("");

  const storageKey = `cus-notes:${projectKey}`;
  const readStoredNote = (key: string) => {
    try {
      return window.localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  };
  const [noteState, setNoteState] = useState<{ key: string; text: string; dirty: boolean }>(() => ({
    key: storageKey,
    text: readStoredNote(storageKey),
    dirty: false,
  }));
  useEffect(() => {
    setNoteState({ key: storageKey, text: readStoredNote(storageKey), dirty: false });
  }, [storageKey]);
  const text = noteState.key === storageKey ? noteState.text : readStoredNote(storageKey);
  const setText = (next: string) => setNoteState({ key: storageKey, text: next, dirty: true });
  useEffect(() => {
    if (!noteState.dirty || noteState.key !== storageKey) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(storageKey, noteState.text);
      } catch {
        // 存不了就算了
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [storageKey, noteState]);

  const nodeNameById = new Map(nodes.map((node) => [node.id, node.name]));
  const openCount = annotations.filter((item) => !item.resolved).length;
  const shown = annotations
    .filter((item) => {
      if (filter === "open") return !item.resolved;
      if (filter === "selected") return selectedNode ? item.nodeId === selectedNode.id : false;
      return true;
    })
    .sort((a, b) => Number(Boolean(a.resolved)) - Number(Boolean(b.resolved)) || b.createdAt - a.createdAt);

  const submitAnnotation = () => {
    const clean = draft.trim();
    if (!selectedNode || !clean || !onAddAnnotation) return;
    onAddAnnotation(selectedNode.id, clean);
    setDraft("");
  };

  return (
    <div className="notes-tab">
      <div className="segmented notes-switch" role="tablist" aria-label="笔记分类">
        <button type="button" role="tab" aria-selected={view === "annotations"} className={view === "annotations" ? "on" : ""} onClick={() => setView("annotations")}>
          图层批注{openCount > 0 ? ` (${openCount})` : ""}
        </button>
        <button type="button" role="tab" aria-selected={view === "project"} className={view === "project" ? "on" : ""} onClick={() => setView("project")}>
          项目备注
        </button>
      </div>

      {view === "annotations" ? (
        <>
          <div className="anno-compose">
            <div className="anno-target">
              <Icon name="note" size={13} />
              {selectedNode ? (
                <span>目标图层：<strong>{selectedNode.name}</strong></span>
              ) : (
                <span className="muted">先在画布或图层树选中一个节点，再添加批注</span>
              )}
            </div>
            <textarea
              className="text-input anno-input"
              rows={2}
              value={draft}
              disabled={!selectedNode}
              placeholder={selectedNode ? `给「${selectedNode.name}」写修改意见（Ctrl+Enter 发送）` : "选中节点后可写批注…"}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                  event.preventDefault();
                  submitAnnotation();
                }
              }}
            />
            <button type="button" className="btn btn-primary btn-sm wide" disabled={!selectedNode || !draft.trim()} onClick={submitAnnotation}>
              <Icon name="plus" size={13} />添加图层批注
            </button>
          </div>

          <div className="anno-filters">
            <button type="button" className={filter === "open" ? "on" : ""} onClick={() => setFilter("open")}>未解决 ({openCount})</button>
            <button type="button" className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>全部 ({annotations.length})</button>
            <button type="button" className={filter === "selected" ? "on" : ""} onClick={() => setFilter("selected")}>当前节点</button>
          </div>

          <div className="anno-list">
            {shown.length === 0 ? (
              <p className="muted anno-empty">
                {filter === "selected" && !selectedNode
                  ? "未选中节点。"
                  : filter === "open" && annotations.length > 0
                    ? "所有批注都已解决。"
                    : "还没有图层批注。"}
              </p>
            ) : (
              shown.map((item) => {
                const targetName = nodeNameById.get(item.nodeId) ?? "已删除节点";
                const exists = nodeNameById.has(item.nodeId);
                return (
                  <div key={item.id} className={`anno-card ${item.resolved ? "resolved" : ""}`}>
                    <div className="anno-card-head">
                      <button
                        type="button"
                        className="anno-node-link"
                        disabled={!exists}
                        title={exists ? `定位到「${targetName}」` : "该节点已被删除"}
                        onClick={() => exists && onSelectNode?.(item.nodeId)}
                      >
                        <Icon name="layers" size={12} />{targetName}
                      </button>
                      <span className="muted">{item.author}</span>
                    </div>
                    <p className="anno-body">{item.text}</p>
                    <div className="anno-card-foot">
                      <span>{new Date(item.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                      <div className="anno-card-actions">
                        <button type="button" className="icon-btn tiny" title={item.resolved ? "重新打开" : "标记已解决"} onClick={() => onToggleResolved?.(item.id)}>
                          <Icon name={item.resolved ? "reset" : "check"} size={13} />
                        </button>
                        <button type="button" className="icon-btn tiny" title="删除批注" onClick={() => onDeleteAnnotation?.(item.id)}>
                          <Icon name="trash" size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          <p className="tool-lead">给自己或同事留个备注：哪些图还要换、按钮回调叫什么、哪个版本给了程序。只存在这台电脑上。</p>
          <textarea className="text-input notes-area" value={text} placeholder={"比如：\n· 领取按钮的回调是 onClaimReward\n· 第 7 天的宝箱图下周换\n· 这版已经给小王导进 Cocos 了"} onChange={(event) => setText(event.target.value)} />
          <span className="muted">{text.length} 字 · 自动保存</span>
        </>
      )}
    </div>
  );
}

/* ==========================================================================
   顶栏右上角：头像菜单
   ========================================================================== */

export function AccountMenu({ onPlans, onSettings, onShortcuts, onHome, onAdmin }: { onPlans: () => void; onSettings: () => void; onShortcuts: () => void; onHome: () => void; onAdmin: () => void }) {
  const { logout } = useSignOut();
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(false);
  const [invite, setInvite] = useState(false);
  const { user } = useAccount();
  const catalog = usePlans();
  const betaMode = useBetaMode();
  const aiQuota = useAiQuota(true);
  const ref = useRef<HTMLDivElement>(null);
  const finish = useDismiss(ref, open, () => setOpen(false), "menu");
  const initial = user ? accountInitial(user) : "本";
  const purchasedPoints = aiQuota?.purchased ?? 0;
  const showAiPoints = catalogHasAiPoints(catalog) || quotaHasPoints(aiQuota) || purchasedPoints > 0;
  const pointsDisplay = !user || !aiQuota
    ? "—"
    : quotaHasPoints(aiQuota)
      ? aiQuota.available
      : purchasedPoints > 0
        ? purchasedPoints
        : "—";
  const item = (icon: IconName, label: string, run?: () => void, extra?: string) => (
    <button className="menu-item" role="menuitem" onClick={() => { finish(); run?.(); }}>
      <span className="menu-lead"><Icon name={icon} size={15} /></span>
      <span className="menu-label">{label}</span>
      {extra && <kbd className="menu-kbd">{extra}</kbd>}
    </button>
  );
  return (
    <div className="dropdown" ref={ref}>
      <button className="avatar avatar-btn" onClick={() => setOpen((value) => !value)} title="账户" aria-label="账户" aria-haspopup="menu" aria-expanded={open}>{initial}</button>
      {login && <LoginDialog onClose={() => setLogin(false)} />}
      {invite && <InviteDialog onClose={() => setInvite(false)} onPlans={onPlans} onLogin={() => { setInvite(false); setLogin(true); }} />}
      {open && (
        <div className="menu-pop align-end account-pop">
          <div className="account-head">
            <span className="avatar">{initial}</span>
            {user ? <div><strong>{accountName(user)}</strong><span>{user.email}</span></div> : <div><strong>本机用户</strong><span>未登录</span></div>}
          </div>
          <div className="account-meters" style={showAiPoints ? undefined : { gridTemplateColumns: "1fr" }}>
            <div><span>{betaMode ? "版本" : "套餐"}</span><b>{betaMode ? editionLabel : planName(user?.plan ?? "free")}</b></div>
            {showAiPoints && <div><span>{betaMode ? "AI 额度" : "AI 点数"}</span><b>{pointsDisplay}</b></div>}
          </div>
          <div className="menu-list" role="menu">
            {!betaMode && item("crown", "升级套餐", onPlans)}
            {!betaMode && showAiPoints && item("gift", "邀请好友得点数", () => setInvite(true))}
            {!betaMode && <div className="menu-sep" />}
            {user?.admin && item("shield", "运营后台", onAdmin)}
            {item("settings", "设置", onSettings)}
            {item("key", "AI 设置", onSettings)}
            {item("note", "快捷键", onShortcuts, "Ctrl+/")}
            <div className="menu-sep" />
            {item("home", "回到工作台", onHome)}
            {user ? item("users", "退出登录", () => void logout()) : item("users", "登录 / 注册", () => setLogin(true))}
          </div>
        </div>
      )}
    </div>
  );
}
