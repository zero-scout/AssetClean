import { useState } from "react";
import { Icon, type IconName } from "../Icon";
import { McpChatDemo } from "./demos-more";
import { Cta, Feature, Intro, PageHero } from "./layout";
import { RealShot } from "./showcase";
import { CardGrid, Faq, type PageProps } from "./page-parts";

/* ==========================================================================
   五大引擎插件与本机 MCP：Cocos 3.x / Cocos 2.x / Unity / Godot 4 / Unreal 5.3+
   ========================================================================== */

const MCP_TOOLS: Array<{ name: string; body: string; writes: string; level: "read" | "write" }> = [
  { name: "get_studio_info", body: "查看当前工程路径、编辑器状态与已导入界面记录", writes: "只读", level: "read" },
  { name: "list_prefabs", body: "列出工程中的 Prefab / 场景，支持按名称过滤", writes: "只读", level: "read" },
  { name: "preview_psd", body: "预览 PSD 将生成的节点、按钮与九宫格，不改动工程", writes: "只读", level: "read" },
  { name: "import_psd", body: "直导 PSD 为原生界面；同名重导保留已挂脚本", writes: "新建 / 更新", level: "write" },
  { name: "import_package", body: "导入网页导出的 .zip 资产包生成原生 UI", writes: "新建 / 更新", level: "write" },
  { name: "export_skin_psd", body: "将已有界面导出为换皮目录（含分层 PSD 与贴图）", writes: "导出新目录", level: "read" },
  { name: "check_skin_psd", body: "预检换皮包将覆盖哪些贴图及多界面共用影响", writes: "只读", level: "read" },
  { name: "apply_skin_psd", body: "先自动备份原图，再原位覆写新图，GUID 不变", writes: "原位覆写", level: "write" },
];

function ClientSetup({
  serverName,
  firstStep,
  note,
}: {
  serverName: string;
  firstStep: string;
  note: string;
}) {
  const clients: Array<{ id: string; label: string; steps: string[]; code: string }> = [
    {
      id: "claude",
      label: "Claude Code",
      steps: [
        firstStep,
        "点击「写入 .mcp.json」，连接信息自动写入工程根目录 .mcp.json",
        "在工程目录打开 Claude Code，首次调用时允许本机工具即可",
      ],
      code: `// .mcp.json（插件一键写入）\n{\n  "mcpServers": {\n    "${serverName}": {\n      "url": "http://127.0.0.1:2xxxx/mcp/project/<工程标识>/"\n    }\n  }\n}`,
    },
    {
      id: "cursor",
      label: "Cursor",
      steps: [
        firstStep,
        "点击「写入 Cursor 配置」，自动写入 .cursor/mcp.json",
        `在 Cursor MCP 设置中启用 ${serverName}`,
      ],
      code: `// .cursor/mcp.json（插件一键写入）\n{\n  "mcpServers": {\n    "${serverName}": { "url": "http://127.0.0.1:2xxxx/mcp/project/<工程标识>/" }\n  }\n}`,
    },
    {
      id: "other",
      label: "其他 MCP 客户端",
      steps: [
        firstStep,
        "复制面板显示的本机 127.0.0.1 连接地址",
        "在客户端添加 Streamable HTTP 类型的 MCP 服务",
      ],
      code: `# 本机地址格式\nhttp://127.0.0.1:2xxxx/mcp/project/<工程标识>/\n\n# 终端快速检测连通性\nnpm run mcp:check -- <地址>`,
    },
  ];
  const [client, setClient] = useState(clients[0]!.id);
  const current = clients.find((item) => item.id === client) ?? clients[0]!;
  return (
    <div className="setup-wrap">
      <div className="demo-win demo-setup">
        <div className="demo-bar">
          <span className="demo-bar-icon" aria-hidden="true"><Icon name="plug" size={13} /></span>
          <span className="dt-tabs">
            {clients.map((item) => (
              <button key={item.id} type="button" className={item.id === client ? "on" : ""} onClick={() => setClient(item.id)}>
                {item.label}
              </button>
            ))}
          </span>
        </div>
        <ol className="setup-steps" key={current.id}>
          {current.steps.map((step, index) => <li key={step}><span>{index + 1}</span>{step}</li>)}
        </ol>
        <pre className="setup-code"><code>{current.code}</code></pre>
      </div>
      <p className="setup-note"><Icon name="info" size={14} /><span>{note}</span></p>
    </div>
  );
}

function SecurityGrid() {
  return (
    <section className="v3-section">
      <Intro title="纯本机安全边界，只对当前工程生效" body="无需上传工程，不经外部云端，不额外消耗模型费用。" />
      <CardGrid columns={3} items={[
        { icon: "lock", title: "仅监听 127.0.0.1", body: "局域网与外网无法访问，严格拦截浏览器跨域请求。" },
        { icon: "key", title: "单工程独立端口标识", body: "按工程路径哈希分配端口与标识，同时开多工程绝不连错。" },
        { icon: "shield", title: "先预检、再备份写回", body: "所有写操作均有只读预检，换皮覆盖前自动备份原图。" },
      ]} />
    </section>
  );
}

function CocosMcpPage({ onEnter, go }: PageProps) {
  return (
    <>
      <PageHero
        badge="Cocos Creator 3.x 插件 · MCP"
        tag="免费插件"
        title="让 AI 助手直接操作 Cocos 3.x，"
        accent="也能从网页一键导出项目包"
        body="下载即用的 Cocos Creator 3.8 扩展包：面板内直导 PSD、改稿保留脚本重导、无损换皮回流，并内置 8 工具本机 MCP 服务。"
      >
        <div className="hero-actions center">
          <a className="btn btn-primary btn-lg" href="/downloads/assetclean-cocos3x-plugin.zip" download>
            <Icon name="download" size={18} />
            下载 Cocos 3.x 插件（.zip）
          </a>
          <button type="button" className="btn btn-ghost btn-lg" onClick={onEnter}>进入画布直接导出</button>
        </div>
      </PageHero>

      <div className="page-demo narrow"><McpChatDemo /></div>

      <section className="v3-section">
        <Intro title="内置 8 个本机 MCP 工具" body="覆盖预览、导入、增量更新与换皮三步，返回清晰结构化摘要。" />
        <div className="tool-grid">
          {MCP_TOOLS.map((tool) => (
            <div key={tool.name} className="tool-card">
              <code>{tool.name}</code>
              <span>{tool.body}</span>
              <em className={tool.level}>{tool.writes}</em>
            </div>
          ))}
        </div>
      </section>

      <Feature
        eyebrow="一键接入"
        title="解压进工程即用，"
        accent="一键写入 AI 客户端配置"
        body="无需手工编译源码：把 .zip 解压到工程 extensions/cocos-ui-importer/ 目录并启用即可，端口号按工程路径自动固定。"
        points={["重启 Cocos 自动记住 MCP 启停状态", "内置图层命名规范与换皮指南两份 MCP 文档资源", "支持传入 layerNames 规则，无需修改美术 PSD 原文件名"]}
        demo={<ClientSetup serverName="cocos-ui-studio" firstStep="在 Cocos Creator 3.x 扩展面板点击「启动 MCP 服务」" note="已完成 Cocos Creator 3.8.8 实机端到端验收：70 节点 15 秒生成 Prefab，增量重导保留脚本，无损换皮保留 UUID。" />}
      />

      <Feature
        flip
        eyebrow="Cocos Creator 3.8.8 实机截图"
        title="导入引擎的内容，"
        accent="全部是原生节点与组件"
        body="《星港冒险》大厅界面在 Cocos Creator 3.8.8 中的实机导入画面：按钮、九宫格 Sprite 与位图字体 Label 一次配置到位。"
        points={["同名项目再次导入原地刷新同一个 Prefab", "已挂载的业务脚本、粒子特效节点完好保留"]}
        demo={<RealShot image="lobby-editor" title="lobby.prefab · Cocos Creator 3.8.8" alt="在 Cocos Creator 3.8.8 编辑器里打开由 PSD 导入生成的大厅 Prefab" />}
        wide
      />

      <SecurityGrid />
      <Cta
        title="准备接入 Cocos 3.x？"
        accent="现在即可免费下载安装"
        body="解压放进 extensions/ 即可在面板导入项目包或开启本机 MCP。"
        onEnter={onEnter}
        secondary={<button type="button" className="btn btn-ghost btn-lg" onClick={() => go("learn", "l06-cocos-3x")}><Icon name="book" size={17} />看 5 分钟图文教程</button>}
      />
    </>
  );
}

type EnginePluginSpec = {
  id: "cocos2x" | "unity" | "godot" | "unreal";
  badge: string;
  name: string;
  serverName: string;
  downloadUrl: string;
  lessonSlug: string;
  installStep: string;
  installHint: string;
  title: string;
  accent: string;
  body: string;
  output: Array<[string, string]>;
  capabilities: Array<{ icon: IconName; title: string; body: string }>;
  verifySummary: string;
  faq: Array<[string, string]>;
};

const ENGINE_SPECS: Record<"cocos2x" | "unity" | "godot" | "unreal", EnginePluginSpec> = {
  unity: {
    id: "unity",
    badge: "Unity UGUI · UPM 插件包",
    name: "Unity",
    serverName: "assetclean-unity",
    downloadUrl: "/downloads/assetclean-unity-plugin.zip",
    lessonSlug: "l08-unity-ugui",
    installStep: "在 Unity 打开 Window → AssetClean UI Studio，点击「启动 MCP 服务」",
    installHint: "解压 .zip 后在 Unity Package Manager 选择 Add package from disk → package.json 即可安装（导入网页 .zip 包与本机 MCP 均为纯 C# 零外部依赖；仅直读 .psd 需本机 Node.js）。",
    title: "Unity UGUI 双向插件与网页直导，",
    accent: "生成原生 Canvas Prefab",
    body: "网页端直接导出含固定 fileID 与 spriteBorder 九宫格的 .prefab + .meta；安装 UPM 插件更可直读 PSD、增量保留自定义组件、切换 TextMeshProUGUI 与调用 8 工具 MCP。",
    output: [
      ["sp_panel #24", "Image · Type=Sliced（spriteBorder）"],
      ["btn_get", "Button（SpriteSwap / ColorTint）+ Image"],
      ["title", "Text (Legacy) 或 TextMeshProUGUI"],
      ["box_area", "RectTransform（中心锚点 + 坐标换算）"],
      ["opacity < 1", "CanvasGroup.alpha"],
    ],
    capabilities: [
      { icon: "upload", title: "网页直出与 UPM 插件双通道", body: "网页直出原生 .prefab YAML 与 .meta；插件另支持直读 PSD 与一键导入。" },
      { icon: "reset", title: "保留 C# 脚本与子节点重导", body: "通过 AssetCleanNodeTag 精准匹配，改稿重导保留脚本组件且 GUID 不变。" },
      { icon: "swap", title: "无损换皮与主线程 MCP", body: "备份原图后原位覆写 PNG 保留纹理 GUID；内置主线程安全的 8 工具 MCP。" },
    ],
    verifySummary: "已在真实 Unity 6000.3.25f1（-batchmode）跑通全链路实机验收并通过 Roslyn /warnaserror 零警告校验。",
    faq: [
      ["没装 Node.js 也能用 Unity 插件吗？", "导入网页 .zip 包、增量更新 Prefab、导入 .zip 换皮包与本机 MCP 均为纯 C# 实现，不依赖 Node.js；仅直读 .psd 原文件时调用本机 Node.js。"],
      ["支持 TextMeshProUGUI 吗？", "支持。在插件窗口或 MCP 导入参数中一键开启 TextMeshProUGUI 即可。"],
      ["能反向导回网页画布吗？", "可以。在编辑器「导入 → 从 Unity UGUI 导入」选入 .prefab 或含贴图的 .zip 即可还原。"],
    ],
  },
  godot: {
    id: "godot",
    badge: "Godot 4 · EditorPlugin",
    name: "Godot 4",
    serverName: "assetclean-godot",
    downloadUrl: "/downloads/assetclean-godot4-plugin.zip",
    lessonSlug: "l09-godot-4",
    installStep: "启用插件并在右侧 AssetClean UI 面板点击「启动 MCP」",
    installHint: "解压 .zip 到 Godot 4 工程根目录（得到 addons/assetclean_ui/），在 Project Settings → Plugins 启用 AssetClean UI Studio 即可。",
    title: "Godot 4 Control 场景插件与网页直导，",
    accent: "直接生成 .tscn 场景",
    body: "网页零依赖导出/逆向导入 format=3 .tscn；安装 EditorPlugin 支持引擎内直导 PSD、增量保留 GDScript/C# 脚本与 [connection] 信号、无损换皮及本机 MCP。",
    output: [
      ["sp_panel #24", "NinePatchRect（patch_margin_*）"],
      ["btn_get", "TextureButton 或 Button + StyleBoxTexture"],
      ["title", "Label（字号 / 颜色 / 描边 / 阴影）"],
      ["容器组", "Control（layout_mode + offset_*）"],
      ["隐藏图层 keep_", "visible = false"],
    ],
    capabilities: [
      { icon: "upload", title: "原生 Control 节点体系", body: "自动生成 Control、TextureRect、NinePatchRect、Label 与 TextureButton。" },
      { icon: "reset", title: "保留脚本与信号连接", body: "基于 metadata/cus_id 增量合并 .tscn，手挂脚本与信号连接全部保留。" },
      { icon: "plug", title: "无损换皮与本机 MCP", body: "原位覆写 PNG 保留 .import UID；内置 GDScript TCPServer 8 工具 MCP。" },
    ],
    verifySummary: "已在真实 Godot 4.7.2（--headless）跑通全链路实机验收，覆盖导出加载、脚本信号保留、换皮写回与 8 工具 MCP。",
    faq: [
      ["网页直接导出的 .zip 和插件导入有何区别？", "网页导出生成的 .tscn 可直接打开运行；需要改稿增量保留脚本信号、直读 PSD 或让 AI 通过 MCP 操作时安装插件。"],
      ["支持 GDScript 和 C# 工程吗？", "支持。标准 format=3 .tscn 文本场景，挂载的脚本和信号连接均原样保留。"],
      ["支持 Godot 3 吗？", "目前面向 Godot 4.x 系列（format=3 .tscn）。"],
    ],
  },
  cocos2x: {
    id: "cocos2x",
    badge: "Cocos Creator 2.x 扩展",
    name: "Cocos Creator 2.x",
    serverName: "assetclean-cocos2x",
    downloadUrl: "/downloads/assetclean-cocos2x-plugin.zip",
    lessonSlug: "l07-cocos-2x",
    installStep: "在 Cocos 2.x 打开 Developer → AssetClean UI (2.x) 并点击「启动本机 MCP」",
    installHint: "将下载的 .zip 解压到 Cocos Creator 2.4.x 工程 packages/cocos2x-ui-importer/ 目录即用，扩展已自包含全部运行时依赖。",
    title: "Cocos Creator 2.4.x 专用扩展与网页直导，",
    accent: "无缝复用同一套规范",
    body: "为仍在长线运营的 Cocos 2.4 项目打造：网页直出含 _trs TypedArray 与九宫格 subMetas 的 2.4 Prefab；安装扩展支持增量重导、无损换皮与本机 MCP。",
    output: [
      ["sp_panel #24", "cc.Sprite（_type=SLICED + .meta subMetas）"],
      ["btn_get", "cc.Button + cc.Sprite + Label 子节点"],
      ["title", "cc.Label（字号 / 粗斜体 + LabelOutline）"],
      ["坐标体系", "2.4 _contentSize + _trs TypedArray 居中坐标"],
      ["node_ / 容器", "cc.Node（_prefab.fileId = cus-<id>）"],
    ],
    capabilities: [
      { icon: "upload", title: "2.4 原生格式精准适配", body: "生成 2.4 cc.Prefab（_trs 与 0~255 透明度）及 ver 2.3.7 九宫格 subMetas。" },
      { icon: "reset", title: "保留脚本与场景 UUID", body: "重导按 cus- fileId 匹配，保留用户组件、子节点与已有 .meta UUID。" },
      { icon: "plug", title: "自包含 2.x MCP 服务", body: "零额外依赖即可启动 assetclean-cocos2x 本机 MCP 服务与无损换皮。" },
    ],
    verifySummary: "已在真实 Cocos Creator 2.4.15 跑通 20/20 全链路实机验收，覆盖 Prefab 实例化、增量保留、换皮与 8 工具 MCP。",
    faq: [
      ["2.x 和 3.x 的 PSD 设计稿能通用吗？", "100% 通用！导出时选择对应引擎目标，工具会自动适配 2.4 _trs 与 3.x UITransform。"],
      ["需要手动安装 Node 依赖吗？", "不需要，下载的 .zip 已打包全部运行时和 MCP 模块。"],
    ],
  },
  unreal: {
    id: "unreal",
    badge: "Unreal Engine 5.3+ · UMG C++ 插件",
    name: "Unreal Engine",
    serverName: "assetclean-unreal",
    downloadUrl: "/downloads/assetclean-unreal-plugin.zip",
    lessonSlug: "l10-unreal-umg",
    installStep: "在 UE 菜单打开 Tools → AssetClean UI Studio 并点击「启动 MCP 服务」",
    installHint: "解压 .zip 到工程根目录 Plugins/AssetCleanUI/ 下编译启用即可（导入网页 .zip 与本机 MCP 为纯 C++ 实现；仅直读 .psd 时调用本机 Node.js）。",
    title: "Unreal Engine UMG 插件与网页双向包，",
    accent: "生成原生 WidgetBlueprint",
    body: "网页导出自动归一化九宫格 FMargin 的 umg-spec.json 与 T3D；原生 C++ 插件一键生成 UWidgetBlueprint、增量保留蓝图 EventGraph、无损换皮并内置 8 工具 MCP。",
    output: [
      ["sp_panel #24", "UImage · FSlateBrush(DrawAs=Box, 归一化 FMargin)"],
      ["btn_get", "UButton（4 态 Brush）+ 内部 Canvas"],
      ["title", "UTextBlock（字号 / FLinearColor / 描边阴影）"],
      ["容器组", "UCanvasPanel（左上锚点 CanvasPanelSlot）"],
      ["隐藏图层 keep_", "ESlateVisibility::Collapsed · RenderOpacity"],
    ],
    capabilities: [
      { icon: "upload", title: "UMG 原生蓝图生成", body: "自动按 TEXTUREGROUP_UI / 无 Mipmap 导入贴图并换算归一化 FMargin。" },
      { icon: "reset", title: "保留蓝图 EventGraph 重导", body: "通过 UAssetCleanManifestData 原地更新 WidgetTree，事件与变量全保留。" },
      { icon: "plug", title: "无损换皮与 8 工具 MCP", body: "支持 UTexture2D 原位覆写、WBP/T3D 导回画布及 GameThread 安全 MCP。" },
    ],
    verifySummary: "已在真实 Unreal Engine 5.8.4 通过 RunUAT BuildPlugin 编译（0 error/0 warning）并完成 10/10 无头全链路实机验收。",
    faq: [
      ["为什么网页不直接生成 .uasset？", "Unreal 的 .uasset 是版本强绑定二进制格式；网页导出标准 umg-spec.json + T3D + PNG，再由原生插件在目标引擎版本内安全生成原生蓝图。"],
      ["改稿重导会破坏蓝图 OnClicked 事件吗？", "不会。插件原地更新已有 UWidgetBlueprint 与受控节点，EventGraph、变量和手加子控件均完整保留。"],
      ["可以把 UE UMG 贴回网页画布吗？", "支持。可从插件导出 WBP，也可直接在编辑器「导入代码（Ctrl+Shift+K）」粘贴 UMG Designer 的 T3D 文本。"],
    ],
  },
};

function EnginePluginPage({ plan, go, onEnter }: PageProps & { plan: EnginePluginSpec }) {
  return (
    <>
      <PageHero badge={plan.badge} tag="免费插件" title={plan.title} accent={plan.accent} body={plan.body}>
        <div className="hero-actions center">
          <a className="btn btn-primary btn-lg" href={plan.downloadUrl} download>
            <Icon name="download" size={18} />
            下载 {plan.name} 插件（.zip）
          </a>
          <button type="button" className="btn btn-ghost btn-lg" onClick={onEnter}>进入画布直接导出</button>
        </div>
      </PageHero>

      <section className="mkt-plan-map">
        <div className="mkt-plan-map-head">
          <span className="dm-app ps">Ps</span>
          PSD 图层命名
          <span className="mkt-plan-map-arrow"><Icon name="arrowRight" size={14} /></span>
          <span className="dm-app cc"><Icon name="cube" size={11} /></span>
          导入 {plan.name} 生成结果
        </div>
        {plan.output.map(([layer, result]) => (
          <div key={layer} className="mkt-plan-map-row">
            <code>{layer}</code>
            <Icon name="arrowRight" size={13} />
            <span>{result}</span>
          </div>
        ))}
      </section>

      <section className="v3-section">
        <Intro title={`一套规范，直出 ${plan.name} 原生工程资产`} body="网页免插件导出与引擎原生插件任选，同一套图层命名规则无缝打通。" />
        <CardGrid columns={3} items={plan.capabilities} />
      </section>

      <Feature
        eyebrow="插件安装与 MCP 配置"
        title="下载解压进工程，"
        accent="一键写入 AI 客户端配置"
        body={plan.installHint}
        points={["与其余引擎一致的 8 个标准本机 MCP 工具", "纯本地执行，不上传未公开美术资产", "支持反向导入回 Studio 画布跨引擎迁移"]}
        demo={<ClientSetup serverName={plan.serverName} firstStep={plan.installStep} note={plan.verifySummary} />}
      />

      <SecurityGrid />

      <section className="v3-section">
        <Intro title={`关于 ${plan.name} 版的常见疑问`} />
        <Faq items={plan.faq} />
      </section>

      <Cta
        title={`准备用于 ${plan.name} 项目？`}
        accent="立即下载插件或打开画布试用"
        body="本地解析、引擎导出与插件 MCP 不消耗 AI 点数。"
        onEnter={onEnter}
        secondary={<button type="button" className="btn btn-ghost btn-lg" onClick={() => go("learn", plan.lessonSlug)}><Icon name="book" size={17} />看接入图文教程</button>}
      />
    </>
  );
}

const ENGINE_CARDS: Array<{ sub: string; name: string; version: string; body: string; downloadUrl: string }> = [
  { sub: "cocos", name: "Cocos Creator 3.x", version: "3.8.x · .prefab", body: "直出 Prefab、九宫格与 BMFont，改稿保留脚本，内置 8 工具 MCP。", downloadUrl: "/downloads/assetclean-cocos3x-plugin.zip" },
  { sub: "cocos2x", name: "Cocos Creator 2.x", version: "2.4.x · .prefab", body: "精准适配 2.4 _trs 与 subMetas，自包含扩展零依赖开箱即用。", downloadUrl: "/downloads/assetclean-cocos2x-plugin.zip" },
  { sub: "unity", name: "Unity UGUI", version: "2021+ / Unity 6", body: "生成原生 .prefab 与 spriteBorder .meta，支持 TMP 与 UPM 插件。", downloadUrl: "/downloads/assetclean-unity-plugin.zip" },
  { sub: "godot", name: "Godot 4", version: "4.x · .tscn", body: "输出 Control / NinePatchRect .tscn，重导保留脚本与信号连接。", downloadUrl: "/downloads/assetclean-godot4-plugin.zip" },
  { sub: "unreal", name: "Unreal Engine", version: "UE 5.3+ · UMG", body: "C++ 插件生成 UWidgetBlueprint 与归一化九宫格，保留蓝图事件。", downloadUrl: "/downloads/assetclean-unreal-plugin.zip" },
];

function EnginesOverview({ go, onEnter }: PageProps) {
  return (
    <>
      <PageHero
        badge="五大引擎插件与本机 MCP"
        tag="本地运行"
        title="一套设计稿，"
        accent="直通五大游戏引擎"
        body="在网页导出工程包，或安装插件以使用增量重导、换皮和本机 MCP 工具。"
      >
        <div className="hero-actions center">
          <button type="button" className="btn btn-primary btn-lg" onClick={onEnter}>
            进入工作台直接导出
            <Icon name="arrowRight" size={18} />
          </button>
          <button type="button" className="btn btn-ghost btn-lg" onClick={() => go("learn", "l11-mcp-prompts")}>
            查看 6 组 MCP 实战 Prompt
          </button>
        </div>
      </PageHero>

      <section className="v3-section">
        <div className="engine-grid-3">
          {ENGINE_CARDS.map((card) => (
            <div key={card.sub} className="engine-card ready">
              <div className="engine-card-top">
                <span className="mini-icon"><Icon name="cube" size={18} /></span>
                <code>{card.version}</code>
              </div>
              <strong>{card.name}</strong>
              <span>{card.body}</span>
              <div className="engine-card-actions">
                <a className="btn btn-ghost btn-sm" href={card.downloadUrl} download>
                  <Icon name="download" size={14} />
                  下载 .zip
                </a>
                <button type="button" className="engine-link-btn" onClick={() => go("engines", card.sub)}>
                  安装指南<Icon name="arrowRight" size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <Feature
        eyebrow="通用 8 工具工作流"
        title="让 Agent 助手，"
        accent="用对话完成导入与换皮"
        body="五款引擎共用同一套 8 工具协议与文档资源：先只读预览确认规则，再增量写入或安全换皮，不经云端也不扣点数。"
        points={["preview_psd / import_psd / import_package：生成或增量刷新原生 UI", "export_skin_psd / check_skin_psd / apply_skin_psd：无损换皮三步", "连接你自己的 AI 客户端，不向 AssetClean AI 支付额外模型费"]}
        demo={<McpChatDemo />}
      />

      <SecurityGrid />

      <Cta
        title="选好你的游戏引擎，"
        accent="现在下载插件或直接导入 PSD"
        body="支持 Cocos 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal 5.3+（FairyGUI 已支持网页互导）。"
        onEnter={onEnter}
        secondary={<button type="button" className="btn btn-ghost btn-lg" onClick={() => go("docs", "mcp")}><Icon name="note" size={17} />阅读 MCP 文档</button>}
      />
    </>
  );
}

/** 引擎插件页：/engines、/engines/<引擎> */
export function EnginesPage(props: PageProps) {
  if (props.sub === "cocos") return <CocosMcpPage {...props} />;
  if (props.sub === "cocos2x" || props.sub === "unity" || props.sub === "godot" || props.sub === "unreal") {
    return <EnginePluginPage {...props} plan={ENGINE_SPECS[props.sub]} />;
  }
  return <EnginesOverview {...props} />;
}
