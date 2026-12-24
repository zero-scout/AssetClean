import { openStudio } from "../state/boot";
import { Suspense, lazy, useState } from "react";
import { useAccount, type MediaKind } from "../account/api";
import { navigateTo, navigateToStudio } from "../router";
import { quotaHasPoints, useAiQuota } from "../account/ai";
import { usePlans, useReleaseMode } from "../account/plans";
import { Skeleton } from "@ui";
import { Icon, type IconName } from "../ui/Icon";
import type { CommandId } from "../shell/commands";
import type { ProjectSummary } from "./storage";
import type { WorkbenchTab } from "../router";
import { AiToolMotif, type SemanticTone } from "./WorkbenchMotifs";

const LocalModelDialog = lazy(() => import("../media/LocalModelDialog"));
const AssetHistory = lazy(() => import("../media/AssetHistory"));
const MediaDialog = lazy(() => import("../media/MediaDialog"));
const mediaActions: Array<{ kind: MediaKind; label: string; icon: IconName; hint: string }> = [
  { kind: "model", label: "图生 3D", icon: "cube", hint: "旋转查看，放进游戏场景" },
  { kind: "video", label: "图生视频", icon: "film", hint: "5 秒视频，送入工坊拆帧" },
  { kind: "matting", label: "精细抠图", icon: "image", hint: "保留原色与透明边缘" },
  { kind: "upscale", label: "高清放大", icon: "zoomIn", hint: "2 倍或 4 倍增强" },
  { kind: "tileset", label: "双地形图集", icon: "terrain", hint: "生成 16 块自动拼接的地形" },
  { kind: "sprite", label: "像素动作", icon: "frame", hint: "从首帧生成 8 帧动作" },
  { kind: "pixel", label: "图片像素化", icon: "assets", hint: "生成像素风角色与道具" },
  { kind: "vector", label: "转矢量图", icon: "edit", hint: "绘制可编辑的 SVG 路径" },
  { kind: "voice", label: "中文配音", icon: "headset", hint: "选择音色，生成角色台词" },
];
const VideoReversePromptCard = lazy(() => import("../shell/VideoReversePromptCard"));

type CanvasTool = Extract<CommandId, `ai.${string}`>;
export type CanvasAiEntry = (command: CanvasTool | "view.ai", projectId?: string) => void;

export type AiCapCard = {
  id: CanvasTool;
  title: string;
  desc: string;
  icon: IconName;
  tone?: SemanticTone;
  scope: "standalone" | "canvas";
  featureKey?: "generate" | "edit" | "matting" | "audio" | "layers" | "translate";
  localCta?: string;
};

export const STANDALONE_AI_CARDS: AiCapCard[] = [
  {
    id: "ai.image",
    title: "AI 生图",
    desc: "文生图标道具，支持风格参考",
    icon: "sparkle",
    tone: "ai",
    scope: "standalone",
    featureKey: "generate",
    localCta: "先用本地工具",
  },
  {
    id: "ai.matting",
    title: "AI 精细抠图",
    desc: "分离主体，输出透明 PNG",
    icon: "image",
    tone: "accent",
    scope: "standalone",
    featureKey: "matting",
    localCta: "改用本地抠图",
  },
  {
    id: "ai.audio",
    title: "AI 声音与配音",
    desc: "游戏音效，配音按配置开放",
    icon: "headset",
    tone: "warn",
    scope: "standalone",
    featureKey: "audio",
    localCta: "改用预设音效",
  },
];

export const CANVAS_AI_CARDS: AiCapCard[] = [
  {
    id: "ai.reskin",
    title: "整套界面换皮",
    desc: "按图重绘，先核对范围和点数",
    icon: "swap",
    tone: "ok",
    scope: "canvas",
    featureKey: "edit",
  },
  {
    id: "ai.translate",
    title: "多语言翻译防溢出",
    desc: "整页翻译并自动调字号",
    icon: "globe",
    tone: "accent",
    scope: "canvas",
    featureKey: "translate",
  },
  {
    id: "ai.split",
    title: "效果图原位拆图层",
    desc: "扁平稿自动拆出各图层",
    icon: "layers",
    tone: "ai",
    scope: "canvas",
    featureKey: "layers",
  },
  {
    id: "ai.quick",
    title: "单图快捷三态",
    desc: "一键补齐按下悬停禁用态",
    icon: "zap",
    tone: "ok",
    scope: "canvas",
    featureKey: "edit",
  },
];

export function AiHub({
  recentProjects,
  onOpenProject,
  onOpenSample,
  onOpenCanvasAi,
  onLogin,
  onPlans,
  onTab,
  onOpenFrames,
}: {
  recentProjects: ProjectSummary[];
  onOpenProject: (id: string) => void;
  onOpenSample: () => void;
  onOpenCanvasAi?: CanvasAiEntry;
  onLogin: () => void;
  onPlans: () => void;
  onTab: (tab: WorkbenchTab) => void;
  onOpenFrames: () => void;
}) {
  const { user, ready } = useAccount();
  const quota = useAiQuota(true);
  const catalog = usePlans();
  const mode = useReleaseMode();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [recordsOwner, setRecordsOwner] = useState<number>();
  const [media, setMedia] = useState<MediaKind>();
  const [localModel, setLocalModel] = useState(false);
  const availableMedia = mediaActions.flatMap(action => {
    const models = quota?.mediaModels?.filter(model => model.kind === action.kind);
    if (!models?.length) return [];
    const accessible = models.filter(m => !m.paidOnly || user?.plan !== "free");
    const options = accessible.length ? accessible : models;
    const minimum = Math.min(...options.map(m => m.cost));
    const variable = options.some(m => !!m.scale || m.cost !== minimum);
    const price = (accessible.length ? "" : "会员 · ") + minimum + " 点" + (variable ? "起" : "");
    return [{ ...action, price }];
  });

  const features = quota?.features ?? catalog.features;
  const anyCloudAiOn = Boolean(
    availableMedia.length || features?.generate || features?.edit || features?.matting || features?.audio || features?.layers || features?.translate || features?.chat || features?.vfxForge,
  );
  const latestProject = recentProjects[0];

  const openCanvasEntry = (command: CanvasTool | "view.ai") => {
    if (onOpenCanvasAi) onOpenCanvasAi(command, latestProject?.id);
    else if (latestProject) onOpenProject(latestProject.id);
    else onOpenSample();
  };

  return (
    <div className="wb-page hub-page" data-hub="ai">
      <header className="hub-head">
        <div className="hub-head-main">
          <div className="hub-head-title-row">
            <h1>AI 创作中心</h1>
            {features && !anyCloudAiOn && (
              <button
                type="button"
                className="hub-status-pill"
                role="status"
                onClick={() => onTab("tools")}
                title="当前账号或站点未开放云端 AI，本地工具与静图转序列帧向导仍可用，点击前往工具箱"
              >
                <span className="hub-status-dot" aria-hidden="true" />
                <span>本地模式 · 云端 AI 未启用</span>
              </button>
            )}
          </div>
          <p>直接制作游戏素材，或在项目画布里编辑图层。</p>
        </div>
        <div className="hub-head-acts">
          {user && features?.chat && onOpenCanvasAi && (
            <button type="button" className="btn btn-primary btn-sm wb-hub-pill-btn" onClick={() => openCanvasEntry("view.ai")} title={latestProject ? "在最近的项目中打开 AI 对话" : "打开内置示例并进入 AI 对话"}>
              <Icon name="sparkle" size={14} />画布 AI 对话
            </button>
          )}
          {user && <button type="button" className="btn btn-ghost btn-sm wb-hub-pill-btn" onClick={() => setRecordsOwner(user.id)}>
            <Icon name="clock" size={15} />素材生成记录
          </button>}
          {!ready ? null : !user ? (
            <button type="button" className="btn btn-primary btn-sm wb-hub-pill-btn" onClick={onLogin}>
              登录查看 AI 额度
            </button>
          ) : mode !== "standard" ? (
            <button type="button" className="btn btn-ghost btn-sm wb-hub-pill-btn" onClick={() => onTab("settings")}>
              <Icon name="sparkle" size={14} />
              {mode === "beta" && !openStudio ? "内测额度" : "AI 额度"}{quotaHasPoints(quota) ? ` · 剩余 ${quota.available} 点` : ""}
            </button>
          ) : (
            <button type="button" className="btn btn-ghost btn-sm wb-hub-pill-btn" onClick={onPlans}>
              <Icon name="crown" size={14} />
              点数与套餐
            </button>
          )}
        </div>
      </header>

      {user && user.id === recordsOwner && <Suspense fallback={<span role="status">正在打开素材记录…</span>}>
        <AssetHistory owner={user.id} onClose={() => setRecordsOwner(undefined)} onOpenFrames={onOpenFrames} />
      </Suspense>}
      {availableMedia.length > 0 && <section className="hub-media" aria-label="生成游戏素材">
        {availableMedia.map(item => <button type="button" key={item.kind} onClick={() => setMedia(item.kind)}>
          <Icon name={item.icon} size={20} />
          <span><strong>{item.label}</strong><em>{item.price}</em><small>{item.hint}</small></span>
        </button>)}
        <button type="button" className="hub-local-model" onClick={() => setLocalModel(true)}>
          <Icon name="cube" size={20} />
          <span><strong>3D 转图标</strong><em>本地免费</em><small>导出透明图标和八方向图集</small></span>
        </button>
      </section>}
      {localModel && <Suspense fallback={<span role="status">正在打开 3D 预览…</span>}>
        <LocalModelDialog onClose={() => setLocalModel(false)} />
      </Suspense>}
      {media && <Suspense fallback={<span role="status">正在打开创作面板…</span>}>
        <MediaDialog kind={media} onClose={() => setMedia(undefined)}
          onForward={media === "video" ? onOpenFrames : media === "model" ? () => navigateTo({ page: "game" })
            : media === "tileset" ? () => navigateToStudio("terrain") : media === "sprite" ? () => navigateToStudio("frames") : undefined} />
      </Suspense>}

      {/* 单平面折叠式特色卡片：静图变序列帧（3 步零算力），零嵌套边框 */}
      <section className="hub-byov-feature" data-byov-feature="true" aria-label="静图变序列帧 3 步零算力">
        <div className="hub-byov-banner">
          <div className="hub-byov-lead" data-tone="ai">
            <span className="hub-ic ai"><Icon name="film" size={18} /></span>
            <div className="hub-byov-copy">
              <div className="hub-byov-title-row">
                <strong>静图变序列帧（3 步零算力）</strong>
                <span className="hub-tag-ok">本地拆帧免费</span>
              </div>
              <p className="hub-byov-summary">用已有视频可直接拆帧。使用外部服务生成视频时，对方可能收费。</p>
              <div className="hub-byov-steps" aria-label="三步流程">
                <span><b>01</b> 垫底首帧</span>
                <span><b>02</b> 复制提示词</span>
                <span><b>03</b> 抠像拆帧</span>
              </div>
            </div>
          </div>
          <div className="hub-byov-visual" aria-hidden="true">
            <AiToolMotif id="byov" />
          </div>
          <div className="hub-byov-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm wb-hub-pill-btn"
              aria-expanded={wizardOpen}
              onClick={() => setWizardOpen((v) => !v)}
            >
              {wizardOpen ? "收起 3 步向导" : "展开 3 步向导"}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm wb-hub-pill-btn"
              onClick={onOpenFrames}
            >
              <Icon name="film" size={14} />
              直接打开拆帧
            </button>
          </div>
        </div>

        {wizardOpen && (
          <div className="hub-byov-expanded">
            <Suspense fallback={<Skeleton variant="list" count={3} />}>
              <VideoReversePromptCard embedded onOpenFramesStudio={onOpenFrames} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 云端 AI 素材能力（3 列对称） */}
      <section className="hub-sec" data-hub-row="standalone-ai">
        <div className="hub-sec-head">
          <h2>画布素材工具</h2>
          <span className="hub-entry-project">{latestProject ? "打开最近的项目「" + latestProject.name + "」" : "没有本地项目时会打开内置示例"}</span>
        </div>
        <div className="hub-grid-3">
          {STANDALONE_AI_CARDS.map((card) => {
            const matting = card.featureKey === "matting";
            const extra = availableMedia.some(item => matting ? item.kind === "matting" : card.featureKey === "audio" && item.kind === "voice");
            const standard = matting ? features?.matting ?? features?.edit : card.featureKey && features?.[card.featureKey];
            const available = standard || extra;
            return (
              <div key={card.id} className="hub-ai-card" data-ai-id={card.id} data-tone={card.tone ?? "ai"}>
                <div className="hub-ai-top">
                  <span className="hub-ic ai"><Icon name={card.icon} size={17} /></span>
                  <span className={`hub-ai-state ${available ? "on" : ""}`}>
                    <i className="hub-ai-dot" aria-hidden="true" />
                    {standard ? "画布可用" : extra ? matting ? "云端抠图可用" : "中文配音可用" : "画布未开通"}
                  </span>
                </div>
                <div className="hub-card-motif" aria-hidden="true">
                  <AiToolMotif id={card.id} />
                </div>
                <strong>{card.featureKey === "audio" && standard && !extra && features?.voice === false ? "AI 音效" : card.title}</strong>
                <p>{extra && !standard && !matting ? "选择中文音色朗读游戏台词" : card.desc}</p>
                <div className="hub-ai-foot">
                  {available ? (
                    <button type="button" className="btn btn-primary btn-sm wb-hub-pill-btn" onClick={() => openCanvasEntry(card.id)}>
                      在画布中打开
                    </button>
                  ) : (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => card.featureKey === "audio" ? navigateToStudio("sfx") : onTab("tools")}>
                      {card.localCta ?? "先用本地工具"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 画布协同 AI（4 列对称 / 2×2） */}
      <section className="hub-sec" data-hub-row="canvas-ai">
        <div className="hub-sec-head">
          <h2>画布协同 AI</h2>
          <span>只换一张图？<a href="/studio/skin">直接打开换皮工坊</a></span>
        </div>
        <div className="hub-grid-4">
          {CANVAS_AI_CARDS.map((card) => {
            const available = card.featureKey ? Boolean(features?.[card.featureKey]) : false;
            return (
              <button
                key={card.id}
                type="button"
                className="hub-tool-card"
                data-ai-id={card.id}
                data-tone={card.tone ?? "ai"}
                onClick={() => openCanvasEntry(card.id)}
              >
                <div className="hub-tool-top">
                  <span className="hub-ic sm ai"><Icon name={card.icon} size={16} /></span>
                  {available ? (
                    <span className="hub-tool-state">已开通</span>
                  ) : (
                    <Icon name="arrowRight" size={14} className="hub-card-arrow" />
                  )}
                </div>
                <div className="hub-card-motif" aria-hidden="true">
                  <AiToolMotif id={card.id} />
                </div>
                <strong>{card.title}</strong>
                <span className="hub-card-sub">{card.desc}</span>
              </button>
            );
          })}
        </div>
      </section>

    </div>
  );
}
