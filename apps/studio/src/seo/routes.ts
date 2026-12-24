/**
 * 可被搜索引擎收录的官网网址及其标题、描述（纯数据：不依赖 React 和浏览器 API）。
 * 两个用途：构建时由 vite.config.ts 写成 dist/route-meta.json（后端据此注入页面元信息、生成站点地图、判断 404）；
 * 运行时前端换页面时更新 <title> 和 meta（懒加载，不进首屏主包）。
 * 文案只写已经做到的：生图 / 换皮 / 抠图 / 翻译 / 拆图层 / 声音（配音、音效） / 对话助手已上线，放大 / 音乐 / 视频 / 3D / 多人协作仍在开发中。
 */
import { DOC_IDS, ENGINE_IDS, type DocId, type EngineId } from "./ids";
import { STUDIO_TOOLS } from "../studio-tools";
import { LEARN_ROUTE_ENTRIES } from "../ui/site/learn-slugs";

export const SITE_NAME = "AssetClean AI";
export const DEFAULT_DESCRIPTION = "AssetClean AI 面向游戏团队：导入分层 PSD，在网页画布中调整布局并导出 Cocos Creator 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal Engine (UMG) 原生 UI 资产，同时提供 AI 生图、换皮、抠图、翻译、拆图层、配音音效和对话助手。";
export const OG_IMAGE = "/og-cover.png";
/** /studio 自身是官网页，只有登记的工坊子路径属于应用。 */
export const APP_PREFIXES = ["/game", "/workbench", "/editor", "/admin", "/account", ...STUDIO_TOOLS.map((tool) => `/studio/${tool}`)] as const;

export type RouteMeta = { path: string; title: string; description: string };

const title = (name: string) => `${name} · ${SITE_NAME}`;

const DOC_META: Record<DocId, { title: string; description: string }> = {
  start: { title: "快速上手", description: "从拿到分层 PSD 到在 Cocos Creator 中运行 Prefab 的四步流程：导入、在画布中核对、导出项目包、在引擎扩展面板中生成 Prefab。" },
  editor: { title: "网页编辑器操作指南", description: "网页画布的常用操作与快捷键：选择与移动、多选与对齐、编组、吸附与标尺、撤销重做。每一步修改都会自动保存到本机浏览器，不必手动存盘。" },
  naming: { title: "PSD 图层命名规范", description: "把生成规则直接写在 PSD 图层名中：按钮、九宫格、位图字体、合并与忽略等前缀和修饰符的写法，让美术出图时就决定节点的组件类型。" },
  skin: { title: "换皮回流", description: "已有 Prefab 的换皮方法：导出分层 PSD、美术改图、检查后写回，只覆盖有改动的原图，UUID 与 Prefab 结构保持不变，并说明备份与跳过规则。" },
  ai: { title: "AI 创作与对话助手", description: "全面说明 AI 生图、AI 整套换皮、AI 多语言翻译、AI 拆图层与抠图、AI 声音（配音与音效）以及 AI 对话助手的使用方法、点数消耗与预设库联动。" },
  cloud: { title: "账号、云端项目与共享", description: "登录账号后把本机项目转为云端项目、在其他电脑继续编辑，并通过邀请码共享给同事编辑或查看。了解邮箱验证、云端额度与历史版本。" },
  mcp: { title: "MCP", description: "在 Cocos 扩展面板中启动本机 MCP 服务，让 Claude Code、Cursor 等 AI 客户端在引擎内调用导入与换皮；列出全部工具和配置方法。" },
  cli: { title: "命令行工具（CLI）", description: "无需打开网页，也无需启动 Cocos 编辑器，在终端运行一行命令即可把 PSD 转为标准项目包；列出常用命令、参数与输出目录结构。" },
  package: { title: "项目包格式说明", description: "项目包的目录结构与数据字段：无论由网页编辑器导出还是由命令行生成，结构完全一致，便于在构建流水线中检查、归档与二次处理，也方便排查导入问题。" },
  limits: { title: "当前已知限制", description: "如实列出当前版本尚未支持或需要注意的地方，包括文字样式、组件前缀、改稿重导、共享方式与云端空间等，方便团队在导入前评估。" },
};

const ENGINE_META: Record<EngineId, { title: string; description: string }> = {
  cocos: { title: "Cocos Creator 3.x 插件", description: "Cocos Creator 3.x 扩展提供下载，内置本机 8 工具 MCP 服务，AI 助手可在引擎内预览与导入 PSD、重导改稿并完成换皮。" },
  cocos2x: { title: "Cocos Creator 2.x 插件", description: "面向 Cocos Creator 2.4.x：支持网页直接导出 2.4 Prefab 与 .meta，并提供 2.x 扩展包下载、增量重导、换皮回流与 8 个本机 MCP 工具。" },
  unity: { title: "Unity UGUI 插件", description: "支持网页直接导出与反向导入 Unity UGUI .prefab，同时提供 UPM 插件包下载，内置增量保留组件重导、换皮回流与 Unity 本机 MCP 服务。" },
  godot: { title: "Godot 4 插件", description: "支持网页直接生成与导回 Godot 4 Control / NinePatchRect .tscn 场景，并提供 EditorPlugin 插件下载，保留脚本与信号且内置本机 MCP 服务。" },
  unreal: { title: "Unreal Engine (UMG) 插件", description: "面向 UE 5.3+ 标准 UMG：支持网页导出 umg-spec.json / T3D 与反向导入，并提供 C++ 编辑器插件下载，支持增量保留蓝图事件、无损换皮与 8 工具本机 MCP 服务。" },
};

export const ROUTE_META: RouteMeta[] = [
  { path: "/", title: `一站式 AI 游戏开发平台 · ${SITE_NAME}`, description: "AssetClean AI 面向游戏团队：导入分层 PSD，在网页画布中调整布局、导出 Cocos Creator 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal Engine (UMG) UI 资产与图集字库，并提供 AI 生图、换皮、抠图、翻译、拆图层、配音音效和对话助手。" },
  { path: "/studio", title: title("Studio 画布"), description: "为游戏 UI 设计的网页画布：导入 PSD、PNG 或已有 Prefab / .tscn / UMG，调整位置尺寸与组件类型，在画布内使用 AI 生图、换皮、翻译、拆图层、声音与对话助手，并导出 Cocos、Unity、Godot 4、Unreal Engine 工程包。" },
  { path: "/reskin", title: title("换皮工坊与 Prefab 回流"), description: "可在浏览器用星港示例切换预设，导入贴图目录，保存并重开换皮工程包。AI 重绘先确认点数。已有 Cocos Creator 3.x Prefab 可经插件导出、检查和备份后写回贴图。" },
  { path: "/engines", title: title("多引擎 MCP 插件"), description: "在 Cocos 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal Engine (UMG) 引擎内提供本地 MCP 服务与插件包下载，并支持在网页直接导出与导入多引擎 UI 工程包。" },
  ...ENGINE_IDS.map((id) => ({ path: `/engines/${id}`, title: title(ENGINE_META[id].title), description: ENGINE_META[id].description })),
  { path: "/matting", title: title("AI 抠图"), description: "从带底色的图片中分离装备图标、道具与技能特效：纯色底快抠和黑底光效抠图可在浏览器本机免费处理；AI 精细抠图（通用、人物发丝、半透明光效）已在编辑器内上线。" },
  { path: "/tools", title: title("工具箱"), description: "界面制作中的常用处理集中在编辑器工具箱：抠图、视频转序列帧、位图字体、图集打包、九宫格识别、图片压缩与批量改名，均在浏览器本机完成。" },
  { path: "/learn", title: title("教学中心"), description: "面向普通游戏开发者与美术的 7 大模块 26 节实战教程 + 8 篇大白话专题手册：PSD 导入、五大引擎与 MCP、无损换皮、像素技能特效、32+ 预设音效、本地工具箱与 AI 创作。" },
  ...LEARN_ROUTE_ENTRIES.map((item) => ({ path: item.path, title: title(item.title), description: item.description })),
  { path: "/pricing", title: title("版本与权益"), description: "查看当前版本的功能、云端项目空间与 AI 体验额度。功能以本站当前开放范围为准。" },
  { path: "/docs", title: title("文档中心"), description: "AssetClean AI 的配置方法与运行机制：四步快速上手、画布快捷键、PSD 图层命名规范、换皮回流、账号与云端、MCP 工具、命令行与项目包格式。" },
  // /docs 就是第一章“快速上手”，不再单列 /docs/start
  ...DOC_IDS.filter((id) => id !== "start").map((id) => ({ path: `/docs/${id}`, title: title(`${DOC_META[id].title} · 文档中心`), description: DOC_META[id].description })),
  { path: "/changelog", title: title("更新日志"), description: "网页画布、AI 创作、Cocos 扩展与 MCP 工具每个版本的改动与新增，按日期记录；路线图中规划中的功能完成并通过测试后会更新到这里。" },
  { path: "/contact", title: title("联系我们"), description: "通过留言表单咨询使用方法、反馈问题或联系站点管理者。请勿在留言中填写密码或密钥。" },
  { path: "/privacy", title: title("隐私说明"), description: "设计稿和项目文件默认只在你的电脑上处理，转成云端项目或使用 AI 时才会发送。本页说明账号、留言、云端与 AI 功能的数据处理和删除规则。" },
  { path: "/terms", title: title("服务条款"), description: "了解 AssetClean AI 的账号使用规范、素材授权、授权期限与用量规则。" },
];

/** 按路径找元信息（路径不带末尾斜杠）。 */
export function findRouteMeta(path: string): RouteMeta | undefined {
  return ROUTE_META.find((item) => item.path === path);
}
