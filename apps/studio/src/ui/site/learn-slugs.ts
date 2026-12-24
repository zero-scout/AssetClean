/**
 * 教学中心 2.0 路由清单（纯轻量元数据，零 React/DOM 依赖）。
 * 供 router.ts、seo/routes.ts 和 Vite 构建期 route-meta.json 共用，避免把完整教程正文打进首屏主包。
 */

export const LEARN_SPECIAL_TABS = ["naming", "guides", "faq"] as const;
export type LearnSpecialTab = (typeof LEARN_SPECIAL_TABS)[number];

export const LEARN_LESSON_META = [
  // 模块 1：5 分钟极速上手
  { slug: "l01-sample-tour", moduleNo: 1, title: "30 秒体验内置示例：零素材跑通第一个游戏界面", description: "无需准备任何 PSD，打开内置《星港七日签到》示例项目，在画布中查看九宫格、按钮组件并导出引擎包。" },
  { slug: "l02-psd-to-engine", moduleNo: 1, title: "从分层 PSD 到引擎 UI：导入、核对与一键导出", description: "手把手演示把美术分层 PSD 导入浏览器画布、核对图层与组件，并导出原生游戏引擎 UI 资产包。" },
  { slug: "l03-naming-and-rules", moduleNo: 1, title: "图层命名规范与 .rules.json 无侵入规则", description: "用大白话讲透 btn_、sp_ #24、fnt_、@merge 等命名规则，以及不改 PSD 原文件的 .rules.json 用法。" },
  { slug: "l04-canvas-mastery", moduleNo: 1, title: "画布提效：九宫格、位图字体、多场景与组件实例", description: "掌握对齐吸附、快捷键、九宫格边距预览、BMFont 位图字体、多场景切换和可复用组件实例。" },
  { slug: "l05-incremental-update", moduleNo: 1, title: "改稿无损增量更新：保留程序脚本与节点 UUID", description: "美术第 2 版 PSD 交稿后，如何原地刷新同一个 Prefab / 场景，完整保留已绑定的代码、脚本与特效节点。" },

  // 模块 2：五大引擎接入与 MCP
  { slug: "l06-cocos-3x", moduleNo: 2, title: "Cocos Creator 3.x：插件安装、Prefab 导入与实机核对", description: "下载并启用 Cocos Creator 3.8 扩展，在面板内导入项目包或 PSD，核对 Button、Sliced Sprite 与 BMFont。" },
  { slug: "l07-cocos-2x", moduleNo: 2, title: "Cocos Creator 2.4.x：2.x 扩展与 _trs / 九宫格适配", description: "面向 Cocos Creator 2.4 长线项目：网页直出 2.4 Prefab 与 .meta，及 2.x 扩展包安装和增量重导。" },
  { slug: "l08-unity-ugui", moduleNo: 2, title: "Unity UGUI：UPM 插件安装、Canvas 导出与 TMP 切换", description: "用网页导出或 UPM 插件生成原生 Unity UGUI .prefab 与 spriteBorder 九宫格，支持 TextMeshProUGUI。" },
  { slug: "l09-godot-4", moduleNo: 2, title: "Godot 4：.tscn 场景生成、NinePatchRect 与信号保留", description: "把设计稿转为 Godot 4 Control / NinePatchRect 节点树，安装 EditorPlugin 实现保留脚本与信号的增量更新。" },
  { slug: "l10-unreal-umg", moduleNo: 2, title: "Unreal Engine 5.3+ UMG：C++ 插件与蓝图事件保留", description: "导出 umg-spec.json 与 T3D 文本，通过原生 C++ 插件生成 UWidgetBlueprint 并保留蓝图 EventGraph。" },
  { slug: "l11-mcp-prompts", moduleNo: 2, title: "Agent 助手 MCP 实战与 6 组高频 Prompt", description: "一键写入 .mcp.json 连接五大引擎本机 MCP 服务，附 6 组可直接复制执行的自然语言指令模板。" },

  // 模块 3：换皮回流与跨格式互导
  { slug: "l12-psd-reskin", moduleNo: 3, title: "PS 无损换皮标准三步：导出、检查与安全写回", description: "将线上已有界面导出为分层 PSD 交由美术改图，通过预检确认受影响节点并备份原图后无损写回。" },
  { slug: "l13-web-reskin", moduleNo: 3, title: "免安装 PS：在网页 SkinStudio 批量换图与对比", description: "不会用 Photoshop 也能换皮：把引擎换皮文件夹拖入浏览器，拖入同名切片批量替换并导出写回包。" },
  { slug: "l14-cross-format-import", moduleNo: 3, title: "Figma / FairyGUI / 引擎工程逆向导入画布", description: "除 PSD 外，如何把 Figma 设计稿、FairyGUI 包以及已有五大引擎 UI 资产导入网页画布统一编辑。" },
  { slug: "l15-export-layered-psd", moduleNo: 3, title: "反向导出分层 PSD：把线上界面还原给美术改稿", description: "原始 PSD 丢失了怎么办？从现有界面一键导出标准分层 Photoshop PSD，让美术按真实尺寸继续迭代。" },

  // 模块 4：像素技能特效与游戏音效
  { slug: "l16-vfx-node-forge", moduleNo: 4, title: "4 层组合式节点工坊：主体 / 特性 / 元素零代码出特效", description: "用节点连线实时烘焙 128×128 像素技能动画与同步干声 DSP 音效，一键导出多引擎精灵图与动画配置。" },
  { slug: "l17-vfx-ai-forge", moduleNo: 4, title: "AI 一句话锻造像素特效与局部手绘修改", description: "用自然语言描述技能效果自动生成节点配方与代码，再配合笔刷/局部重绘与 0ms 调色板换色精细打磨。" },
  { slug: "l18-preset-sfx-dsp", moduleNo: 4, title: "32+ 预设音效库与不可变干声 DSP 合成 WAV 导出", description: "浏览 5 大分类 32+ 确定性程序化游戏音效，在线试听、调音高语速，并导出 16-bit WAV 或存入项目资源。" },

  // 模块 5：序列帧、抠图与本地工具箱
  { slug: "l19-frames-studio", moduleNo: 5, title: "序列帧工坊 FramesStudio：视频抽帧、去背与图集打包", description: "导入特效视频或雪碧图，按帧率精准抽帧、绿幕/黑底去背、删冗余帧并一键打包多引擎序列帧图集。" },
  { slug: "l20-byov-workflow", moduleNo: 5, title: "零视频成本 BYOV 流程：用外部免费视频工具做游戏序列帧", description: "自带视频（Bring Your Own Video）：用内置离线提示词生成绿幕/黑底动画视频，回本地免费抽帧打包。" },
  { slug: "l21-local-toolbox-12", moduleNo: 5, title: "本地工具箱速览：像素地形、图集与素材处理", description: "试画河岸和小路，学习导出可编辑地图，并了解抠图、序列帧、字体、图集与预设库。" },

  // 模块 6：AI 创作与多语言
  { slug: "l22-ai-gen-style-split", moduleNo: 6, title: "AI 生图、风格预设库与拆图层 / 精细抠图", description: "固定项目画风批量生成游戏图标与底板，把整张概念图拆分成可编辑图层，或用 AI 抠图处理复杂发丝边缘。" },
  { slug: "l23-ai-reskin-i18n", moduleNo: 6, title: "AI 整套换皮与多语言批量翻译防溢出预览", description: "保持界面布局不变一键重绘主题皮肤；批量翻译英/日/韩等语种并在画布实时开启自动缩字防爆框检查。" },
  { slug: "l24-ai-voice-chat", moduleNo: 6, title: "AI 声音（配音/音效）与画布右侧 AI 对话助手", description: "搭配音色预设生成角色配音与界面音效，用右侧 AI 对话助手附带节点信息排查命名与导出问题。" },

  // 模块 7：团队云协作与工程自动化
  { slug: "l25-cloud-collab", moduleNo: 7, title: "云端项目、邀请共享、节点批注与历史版本回滚", description: "跨电脑自动同步云端项目，通过邀请码分配编辑/查看权限，在具体图层打批注，随时回滚到任意历史版本。" },
  { slug: "l26-cli-openapi", moduleNo: 7, title: "命令行 psd2package 与 Open API v1 密钥自动化流水线", description: "在 CI/CD 或本地构建脚本中无头批量转换 PSD 为项目包，或通过 API 密钥对接团队内部工具链。" },
] as const;

export type LessonSlug = (typeof LEARN_LESSON_META)[number]["slug"];

export const LEARN_HANDBOOK_META = [
  { slug: "guide-choose-workflow", title: "30 秒选对路：功能对比与场景选型", description: "一页看懂本地 vs 云端、无损换皮 vs AI 换皮、本地抠图 vs AI 抠图、像素特效 vs 序列帧怎么选最省心。" },
  { slug: "guide-zero-art-ui", title: "零美术基础一条龙：30 分钟从零拼出可玩游戏主界面", description: "没有专职美术？按这份 30 分钟实操路线，用模板、本地工具和少量 AI 点数搭出能直接进引擎的主界面。" },
  { slug: "guide-engine-coords", title: "五大引擎坐标系与屏幕适配大白话指南", description: "通俗解释 Cocos、Unity、Godot 4 与 Unreal UMG 的原点、Y 轴方向、九宫格与分辨率适配差异。" },
  { slug: "guide-ai-prompts", title: "AI 提示词填空宝典（UI / 图标 / 换皮 / 像素技能特效）", description: "直接套用的游戏美术与像素特效提示词填空公式，减少抽卡浪费，出图风格统一。" },
  { slug: "guide-pricing-security", title: "免费额度、点数计费与本地数据安全一页讲清", description: "了解本地处理范围、内测访问资格、AI 点数扣除顺序和素材上传条件。" },
  { slug: "guide-artist-handoff", title: "发给美术的一页纸交稿规范（可一键复制）", description: "发给外包或团队美术的极简 PSD 整理清单，支持一键复制 Markdown 发到飞书、钉钉或微信群。" },
  { slug: "guide-troubleshooting", title: "常见还原异常与报错速查手册", description: "文字字体变了、九宫格变形、蒙版发黑、PSD 打不开、MCP 连不上？按症状 1 分钟找到解决办法。" },
  { slug: "guide-ui-profiler", title: "上线前 UI 性能体检与瘦身指南（结合 Profiler）", description: "用内置性能分析器查出大图冗余、合批打断、透明边浪费与字库膨胀，上线前把包体和 DrawCall 压下来。" },
] as const;

export type HandbookSlug = (typeof LEARN_HANDBOOK_META)[number]["slug"];

export type LearnSub = LearnSpecialTab | LessonSlug | HandbookSlug;

export const LEARN_SUBS: readonly LearnSub[] = [
  ...LEARN_SPECIAL_TABS,
  ...LEARN_LESSON_META.map((item) => item.slug),
  ...LEARN_HANDBOOK_META.map((item) => item.slug),
];

export function isLessonSlug(value: string | undefined): value is LessonSlug {
  return Boolean(value && LEARN_LESSON_META.some((item) => item.slug === value));
}

export function isHandbookSlug(value: string | undefined): value is HandbookSlug {
  return Boolean(value && LEARN_HANDBOOK_META.some((item) => item.slug === value));
}

export const LEARN_ROUTE_ENTRIES: ReadonlyArray<{ path: string; title: string; description: string }> = [
  { path: "/learn/naming", title: "图层命名速查表 · 教学中心", description: "可搜索、可点击复制的 PSD 图层命名速查表，含一键复制发给美术的一页纸交稿清单。" },
  { path: "/learn/guides", title: "大白话专题手册 · 教学中心", description: "8 篇面向普通开发者与美术的大白话实操手册：场景选型、零美术拼 UI、五大引擎坐标、AI 提示词宝典与性能体检。" },
  { path: "/learn/faq", title: "常见问题解答 · 教学中心", description: "关于本地隐私、五大引擎支持、图层命名、增量重导、无损换皮、MCP 费用与点数计费的常见问题解答。" },
  ...LEARN_LESSON_META.map((item) => ({
    path: `/learn/${item.slug}`,
    title: `${item.title} · 教学中心`,
    description: item.description,
  })),
  ...LEARN_HANDBOOK_META.map((item) => ({
    path: `/learn/${item.slug}`,
    title: `${item.title} · 专题手册`,
    description: item.description,
  })),
];
