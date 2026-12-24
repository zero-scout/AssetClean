import { boot, openStudio } from "../../state/boot";
import type { IconName } from "../Icon";
import {
  HANDBOOKS,
  ARTIST_HANDOFF_MARKDOWN,
  type HandbookItem,
  type HandbookSection,
} from "./handbooks-data";
import {
  LEARN_HANDBOOK_META,
  LEARN_LESSON_META,
  LEARN_ROUTE_ENTRIES,
  LEARN_SPECIAL_TABS,
  LEARN_SUBS,
  isHandbookSlug,
  isLessonSlug,
  type HandbookSlug,
  type LearnSpecialTab,
  type LearnSub,
  type LessonSlug,
} from "./learn-slugs";

export {
  ARTIST_HANDOFF_MARKDOWN,
  HANDBOOKS,
  LEARN_HANDBOOK_META,
  LEARN_LESSON_META,
  LEARN_ROUTE_ENTRIES,
  LEARN_SPECIAL_TABS,
  LEARN_SUBS,
  isHandbookSlug,
  isLessonSlug,
};
export type { HandbookItem, HandbookSection, HandbookSlug, LearnSpecialTab, LearnSub, LessonSlug };

export type LearnModuleId =
  | "quickstart"
  | "engines-mcp"
  | "reskin-interop"
  | "vfx-sfx"
  | "frames-toolbox"
  | "ai-i18n"
  | "cloud-automation";

export type LessonDifficulty = "入门" | "进阶" | "实战";

export type LessonStepImage = {
  src: string;
  alt: string;
  caption?: string;
};

export type LessonStep = {
  title: string;
  detail: string;
  tip?: string;
  code?: string;
  image?: LessonStepImage;
};

export type LessonPrompt = {
  label: string;
  text: string;
};

export type LessonVideoChapter = {
  seconds: number;
  label: string;
};

export type LessonDemoVideo = {
  src: string;
  poster: string;
  duration: string;
  title: string;
  caption: string;
  chapters?: LessonVideoChapter[];
};

export type LessonTryActionKind =
  | "sample"
  | "workbench"
  | "tools"
  | "ai"
  | "vfx"
  | "frames"
  | "sfx"
  | "skin"
  | "engines"
  | "pricing"
  | "docs"
  | "naming";

export type LessonTryAction = {
  label: string;
  kind: LessonTryActionKind;
  sub?: string;
};

export type LessonItem = {
  slug: LessonSlug;
  code: string;
  moduleId: LearnModuleId;
  moduleTitle: string;
  title: string;
  summary: string;
  duration: string;
  difficulty: LessonDifficulty;
  icon: IconName;
  audience: string;
  outcome: string;
  demoVideo?: LessonDemoVideo;
  steps: LessonStep[];
  pitfalls: Array<{ issue: string; fix: string }>;
  prompts?: LessonPrompt[];
  tryAction?: LessonTryAction;
};

export type LearnModule = {
  id: LearnModuleId;
  no: string;
  title: string;
  subtitle: string;
  icon: IconName;
};

export const LEARN_MODULES: LearnModule[] = [
  { id: "quickstart", no: "01", title: "5 分钟极速上手", subtitle: "从内置示例到 PSD 导入、命名规则与改稿无损更新", icon: "play" },
  { id: "engines-mcp", no: "02", title: "五大引擎接入与 MCP", subtitle: "Cocos 3.x / 2.4 / Unity / Godot 4 / Unreal 5.3+ 与 AI 客户端直连", icon: "plug" },
  { id: "reskin-interop", no: "03", title: "换皮回流与跨格式互导", subtitle: "线上界面无损换皮、免 PS 网页换图、Figma / FairyGUI 互导与反导 PSD", icon: "swap" },
  { id: "vfx-sfx", no: "04", title: "像素技能特效与游戏音效", subtitle: "4 层组合式节点工坊、AI 一句话锻造与 32+ 预设 DSP 音效", icon: "sparkle" },
  { id: "frames-toolbox", no: "05", title: "序列帧、抠图与本地工具箱", subtitle: "FramesStudio 抽帧、零成本 BYOV 与 13 合一永久免费本地工具", icon: "zap" },
  { id: "ai-i18n", no: "06", title: "AI 创作与多语言", subtitle: "AI 生图、风格预设、拆图层抠图、整套换皮、翻译防溢出与声音对话", icon: "globe" },
  { id: "cloud-automation", no: "07", title: "团队云协作与工程自动化", subtitle: "云端同步、邀请共享、节点批注、CLI 批量构建与 Open API v1", icon: "cloud" },
];

export const LESSONS: LessonItem[] = [
  /* ===================== 模块 01：5 分钟极速上手 ===================== */
  {
    slug: "l01-sample-tour",
    code: "L01",
    moduleId: "quickstart",
    moduleTitle: "5 分钟极速上手",
    title: "30 秒体验内置示例：零素材跑通第一个游戏界面",
    summary: "手里还没准备 PSD？直接打开内置《星港七日签到》示例，体验九宫格、按钮组件和一键导出引擎包。",
    duration: "3 分钟",
    difficulty: "入门",
    icon: "play",
    audience: "首次访问的新手 / 策划 / 程序",
    outcome: "在 3 分钟内亲手选中图层、查看九宫格与按钮配置，并导出一份可直接放进游戏引擎的原生 UI 包。",
    demoVideo: {
      src: "/learn-media/demo-psd-quickstart.mp4",
      poster: "/learn-media/demo-psd-quickstart.webp",
      duration: "0:22",
      title: "实机演示：签到示例的图层检查与引擎导出",
      caption: "从内置七日签到画布开始，检查图层与组件，再选择目标引擎。",
      chapters: [
        { seconds: 0, label: "打开七日签到示例" },
        { seconds: 6, label: "核对图层与组件" },
        { seconds: 16, label: "查看引擎导出菜单" },
      ],
    },
    tryAction: { label: "立即打开内置示例", kind: "sample" },
    steps: [
      {
        title: "一键进入内置示例项目",
        detail: "点击本课下方的「立即打开内置示例」，或从工作台打开《星港七日签到》。浏览器会创建独立的 1280×720 本机项目。" + (openStudio ? "" : "封闭内测期间需先登录并获得资格。"),
        tip: "首次打开会显示操作引导，点「跳过引导」或按 Esc 可以退出。",
      },
      {
        title: "在左侧图层树点选 btn_claim 与 bg_panel",
        detail: "点击左侧的 `btn_claim`（立即领取按钮），观察右侧「属性」面板：它的组件映射已经自动设为 `Button`，包含尺寸坐标和交互状态；再点 `bg_panel`，可以看到四边 24px 的九宫格边距预览。",
      },
      {
        title: "试着微调布局或换一句文案",
        detail: "直接拖动按钮或双击文字节点修改标题文案，感受与设计软件一致的智能吸附参考线。按 `Ctrl+Z` 随时撤销；每一步改动都会自动保存到你电脑的浏览器本地库。",
      },
      {
        title: "点右上角导出你的目标引擎包",
        detail: "点击右上角导出按钮旁边的 `▾` 箭头，切换你常用的引擎（Cocos 3.x / Cocos 2.x / Unity UGUI / Godot 4 / Unreal UMG），再点主按钮即可下载对应的原生资产压缩包。",
      },
    ],
    pitfalls: [
      { issue: "点了示例项目，担心会覆盖我自己的本地工程？", fix: "不会。示例项目会作为一个独立的新本地项目创建，你随时可以在工作台回收站删除它。" },
      { issue: "没有 PSD 能测试本地拖入导入吗？", fix: "可以！在工作台右上角 `···` 菜单里点「下载示例 PSD」，会立即生成一份真实分层 `starport-checkin-sample.psd` 供你拖入测试。" },
    ],
  },
  {
    slug: "l02-psd-to-engine",
    code: "L02",
    moduleId: "quickstart",
    moduleTitle: "5 分钟极速上手",
    title: "从分层 PSD 到引擎 UI：导入、核对与一键导出",
    summary: "拿一份真实美术 PSD，在画布上检查组件，再用配套工程练习换皮、导出与回流。",
    duration: "6 分钟",
    difficulty: "入门",
    icon: "upload",
    audience: "UI 程序 / 美术 / 独立开发者",
    outcome: "用同一套签到素材练习 PSD 导入、编辑工程、切换贴图、导出 Godot 4 场景，再将引擎包导回画布核对。",
    demoVideo: {
      src: "/learn-media/demo-checkin-godot.mp4",
      poster: "/learn-media/demo-checkin-godot.webp",
      duration: "0:30",
      title: "实录 · 从签到 PSD 到 Godot 4 再回到画布",
      caption: "先下载下方两份文件。视频演示浏览器操作，引擎内的场景检查见第 5 步。",
      chapters: [
        { seconds: 0, label: "导入 PSD" },
        { seconds: 5.7, label: "打开签到工程" },
        { seconds: 9.4, label: "移动标题" },
        { seconds: 13.35, label: "切换冰川贴图" },
        { seconds: 18.65, label: "导出 Godot 4" },
        { seconds: 24.35, label: "重新导入核对" },
      ],
    },
    tryAction: { label: "进入工作台导入 PSD", kind: "workbench" },
    steps: [
      {
        title: "导入分层 PSD，找到领取按钮",
        detail: "在工作台点「导入 PSD / 图片」，打开刚下载的 starport-checkin-sample.psd。选中 btn_claim，核对按钮组件。解析在浏览器本机完成，不消耗 AI 点数。",
        tip: "PSD 保留了分层。工程包还保留模板关联和动画，所以两次导入的图层数可能不同。",
      },
      {
        title: "切换到可换皮的签到工程",
        detail: "点编辑器左上角的返回按钮，在工作台点「打开项目包」，选择星港七日签到.assetclean.zip。展开图层找 title_text，按一次右方向键，确认横坐标从 190 变成 191。按 Ctrl+S 保存。",
      },
      {
        title: "换一套贴图，保留自己的改动",
        detail: "在左栏点「资源」→「冰川星港」。领取按钮从金色切换到蓝色。回到图层，核对标题位置和 bg_panel 的四边九宫格边距（均为 24）。",
        tip: "这是签到模板内置的本地换皮，无需调用 AI。没有看到两套贴图时，检查打开的是否为第二步的工程包。",
      },
      {
        title: "导出 Godot 4 原生场景",
        detail: "点右上角导出按钮旁的箭头，选「Godot 4」，再点主按钮。保留下载的 ZIP 原件，解压一份用于引擎检查。",
      },
      {
        title: "在 Godot 检查，再将压缩包导回工作台",
        detail: "在 Godot 4 新建一个空项目，将解压后的 assets 和 scenes 文件夹原样放在 project.godot 同级。等待贴图导入，打开 scenes 下的签到场景。检查 btn_claim 是 Button，title_text 是 Label，横坐标为 191。回到网页工作台点「打开项目包」，选择原始 Godot ZIP，核对标题与冰川贴图。",
        tip: "如果编辑器报缺少 res://assets/，检查是否多套了一层目录。请先在空工程验证，避免覆盖已有资源。单独导入 .tscn 时可能缺少贴图，回流优先用完整包。",
      },
    ],
    pitfalls: [
      { issue: "换皮或回流后想回到原稿？", fix: "换皮后可以立即按 Ctrl+Z，也可以重新打开下载的签到工程包。引擎 ZIP 用来检查导出结果，保留原工程包便于恢复。" },
      { issue: "导入后发现整个界面只有一张合图？", fix: "检查美术给的 PSD 是否把所有图层合并成背景层了；正常应保留分层与文字层。" },
      { issue: "PSD 里有很多参考图也被导出来了？", fix: "把参考图层名改成 `ref_` 或 `//` 开头，或在网页画布里直接选中按 Delete 删除后再导出。" },
    ],
  },
  {
    slug: "l03-naming-and-rules",
    code: "L03",
    moduleId: "quickstart",
    moduleTitle: "5 分钟极速上手",
    title: "图层命名规范与 .rules.json 无侵入规则",
    summary: "用大白话记住最常用的 6 个图层前缀，并学会用外部 .rules.json 在不修改美术 PSD 的情况下自动配组件。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "layers",
    audience: "UI 美术 / 技术美术 / UI 程序",
    outcome: "美术出图一次到位，程序导入不再手动挨个挂 Button、设九宫格或删参考图。",
    tryAction: { label: "打开命名速查表", kind: "naming" },
    steps: [
      {
        title: "先记牢最高频的 4 个命名写法",
        detail: "`btn_名称` 识别为按钮（图层组内放 `normal`/`pressed`/`disabled` 自动绑定三态）；`sp_底板 #24` 识别为四边 24px 九宫格；`xxx @merge` 把整组合并成单张切图；`ref_` / `tmp_` / `//` 开头自动跳过不导入。",
      },
      {
        title: "了解进阶标记：位图字体、空节点与隐藏层",
        detail: "`fnt_gold` 图层组里放 0-9 单字切片，文字层写 `gold_num @fnt=gold` 自动生成 BMFont；`node_slot` 只导出位置宽高空节点；`keep_tips` 让 PS 里隐藏的红点/提示层依然导出并默认隐藏。",
      },
      {
        title: "不想动美术原稿？用同目录 .rules.json",
        detail: "如果美术 PSD 来自外包或老项目不便改名，在 PSD 同目录下放一个同名 `<设计稿名>.rules.json`，把图层名映射到按钮、九宫格或跳过规则，之后每次 CLI、插件或 MCP 导入都会自动套用。",
        code: `// shop.rules.json（与 shop.psd 放在同一目录）\n{\n  "layerNames": {\n    "购买按钮": "btn_buy",\n    "弹窗底板": "sp_panel #24",\n    "参考底图": "ref_mock"\n  }\n}`,
      },
      {
        title: "在画布里也可以批量补前缀",
        detail: "已经导进网页编辑器也没关系：打开「工具箱 → 批量重命名图层」，按关键词一次性给多个图层加上 `btn_` 或 `sp_` 前缀，预览清单无误后生效。",
      },
    ],
    pitfalls: [
      { issue: "九宫格上下和左右边距不同怎么写？", fix: "写 `#20,30` 表示上下留 20px、左右留 30px；四边各不相同可写 `#上,右,下,左`。" },
      { issue: "老项目之前用过 cocos-psd-prefab-2x 的命名习惯兼容吗？", fix: "兼容！常见命名习惯直接识别，老 PSD 无需推倒重改。" },
    ],
  },
  {
    slug: "l04-canvas-mastery",
    code: "L04",
    moduleId: "quickstart",
    moduleTitle: "5 分钟极速上手",
    title: "画布提效：九宫格、位图字体、多场景与组件实例",
    summary: "用对画布快捷键、对齐吸附、九宫格实时拉伸、BMFont 拼接、多场景管理与组件复用，调 UI 像 Figma 一样顺手。",
    duration: "5 分钟",
    difficulty: "进阶",
    icon: "cursor",
    audience: "UI 美术 / 独立开发者",
    outcome: "在网页画布中高效维护多弹窗工程，复用的按钮和商品卡一处修改、处处同步。",
    tryAction: { label: "进入工作台练习", kind: "workbench" },
    steps: [
      {
        title: "熟记 6 组最高频画布快捷键",
        detail: "空格 + 拖动平移画布、`Ctrl + 滚轮` 缩放、`Shift + 点击` 多选、`Ctrl+G / Ctrl+Shift+G` 编组解组、方向键 1px 微调（按住 Shift 移动 10px）、`Ctrl+K` 召唤全局命令面板搜索任何功能。",
      },
      {
        title: "实时核对九宫格与位图字体",
        detail: "给图片打开九宫格后，直接在画布里拖拽边框拉宽，圆角和花纹会实时按 Sliced 规则渲染；若需要美术数字字库，打开「工具箱 → 位图字体生成器」拖入单字 PNG 即可生成 `.fnt + .png` 并直接绑定给文字层。",
      },
      {
        title: "单项目多场景管理（一套弹窗放一起）",
        detail: "项目只有 1 个场景时，左侧场景栏会自动折叠成一行省出图层空间；点击 `+` 新建第 2 个场景（如“领奖成功弹窗”）后场景列表自动展开，多个关联界面共享同一套图片与声音资源库。",
      },
      {
        title: "把高频卡片做成可复用组件实例",
        detail: "选中一组商品卡或奖励格子，右键选择「创建组件」；复制出的组件实例支持覆写文字和图标，改主组件结构时实例同步更新，必要时可右键「分离组件实例」独立修改。",
      },
    ],
    pitfalls: [
      { issue: "拖动节点时总是差 1 像素对不齐？", fix: "在菜单「视图」开启「标尺」与「对齐像素网格」，或选中多个节点后点右侧属性栏的对齐/等距分布按钮。" },
    ],
  },
  {
    slug: "l05-incremental-update",
    code: "L05",
    moduleId: "quickstart",
    moduleTitle: "5 分钟极速上手",
    title: "改稿无损增量更新：保留程序脚本与节点 UUID",
    summary: "美术发来第 2 版、第 3 版 PSD 时怎么重新导入？确保你在引擎里写好的脚本、绑定和粒子特效毫发无伤。",
    duration: "4 分钟",
    difficulty: "入门",
    icon: "reset",
    audience: "客户端 UI 程序 / 美术",
    outcome: "彻底告别“美术每改一次稿，程序就要重新挂一遍脚本”的痛苦循环。",
    tryAction: { label: "查看五大引擎插件", kind: "engines" },
    steps: [
      {
        title: "理解增量更新的匹配原理（一句话讲清）",
        detail: "导入引擎时，工具会按「父级路径 + 图层名」给每个节点算一个稳定标识（如 Cocos 的 `cus-` fileId、Unity 的 `AssetCleanNodeTag`、Godot 的 `metadata/cus_id`、Unreal 的 `UAssetCleanManifestData`）。只要项目名和图层路径没变，再导多少次都是原地更新。",
      },
      {
        title: "第 2 版 PSD 交稿后的标准操作",
        detail: "拿到美术新版 PSD 后，用**完全相同的项目名**重新导出项目包（或直接在引擎插件 / MCP 里指向新版 PSD），点击导入。系统会自动比对差异：只刷新修改过的贴图、坐标和文字，新增图层插入对应层级。",
      },
      {
        title: "核对保留下来的程序内容",
        detail: "你在引擎里手动挂载的业务逻辑脚本（TS/C#/GDScript/蓝图 EventGraph）、手动新增的粒子特效子节点、按钮点击回调、以及 Prefab / 场景文件本身的 UUID 都会 100% 原样保留。",
      },
    ],
    pitfalls: [
      { issue: "美术把某按钮重命名或挪进了新分组，重导会发生什么？", fix: "路径变了会被当成“删旧建新”，旧节点上手挂的脚本会丢失。改稿时建议约定不改已交付节点的名字；或者先在引擎用预览模式检查变更列表。" },
    ],
  },

  /* ===================== 模块 02：五大引擎接入与 MCP ===================== */
  {
    slug: "l06-cocos-3x",
    code: "L06",
    moduleId: "engines-mcp",
    moduleTitle: "五大引擎接入与 MCP",
    title: "Cocos Creator 3.x：插件安装、Prefab 导入与实机核对",
    summary: "免费下载 Cocos 3.x 扩展包，3 步装进工程，在引擎内直接导入项目包或 PSD 并生成原生 Prefab。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "cube",
    audience: "Cocos Creator 3.8+ 开发者",
    outcome: "在 Cocos Creator 3.x 工程中 15 秒生成原生可运行 Prefab，含 Button、九宫格与位图字体。",
    demoVideo: {
      src: "/learn-media/demo-engines-mcp.mp4",
      poster: "/learn-media/demo-engines-mcp.webp",
      duration: "0:21",
      title: "实机演示：引擎插件、MCP 配置与导出入口",
      caption: "从五个插件下载入口进入 MCP 配置手册，最后回到签到画布查看导出选项。",
      chapters: [
        { seconds: 0, label: "查看引擎插件" },
        { seconds: 5, label: "阅读本机 MCP 配置" },
        { seconds: 15, label: "回到画布查看导出菜单" },
      ],
    },
    tryAction: { label: "下载 Cocos 3.x 插件", kind: "engines", sub: "cocos" },
    steps: [
      {
        title: "下载并解压插件包到工程目录",
        detail: "前往官网「五大引擎插件 → Cocos Creator 3.x」免费下载 `assetclean-cocos3x-plugin.zip`，解压后放到 Cocos 工程的 `extensions/cocos-ui-importer/` 目录（无需自己编译源码）。",
      },
      {
        title: "在 Cocos 扩展管理器中启用",
        detail: "打开 Cocos Creator 3.x，在顶部菜单「扩展 → 扩展管理器 → 项目」中找到插件并启用，然后点击「扩展 / Develop → Cocos UI Studio → 打开面板」。",
      },
      {
        title: "导入项目包或直读 PSD",
        detail: "在扩展面板里选择网页导出的解压目录（或直接选一份 `.psd` 文件），填好项目名点击「导入到 Cocos」。生成的资产位于 `assets/cocos-ui-studio/<项目名>/`。",
        code: "assets/cocos-ui-studio/<项目名>/<项目名>.prefab\nassets/cocos-ui-studio/<项目名>/assets/   # 去重后的切片与 BMFont",
      },
      {
        title: "拖进场景核对原生组件",
        detail: "双击打开生成的 `.prefab`：按钮已自动挂载 `Button` 组件与点击回调示例，带 `#边距` 的底板已设为 `Sprite Type = SLICED`，文字自动带 `LabelOutline / LabelShadow`。",
      },
    ],
    pitfalls: [
      { issue: "启用插件后菜单里没看到面板？", fix: "确认解压路径是 `extensions/cocos-ui-importer/package.json`，不要多套了一层同名文件夹。" },
    ],
  },
  {
    slug: "l07-cocos-2x",
    code: "L07",
    moduleId: "engines-mcp",
    moduleTitle: "五大引擎接入与 MCP",
    title: "Cocos Creator 2.4.x：2.x 扩展与 _trs / 九宫格适配",
    summary: "面向维护 Cocos 2.4 长线项目的团队：网页免插件直出 2.4 Prefab，或安装自包含 2.x 扩展实现增量重导与 MCP。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "cube",
    audience: "Cocos Creator 2.4.x 开发者",
    outcome: "无需升级引擎版本，直接在 2.4.x 工程中生成标准 cc.Prefab 与九宫格 subMetas。",
    tryAction: { label: "下载 Cocos 2.x 插件", kind: "engines", sub: "cocos2x" },
    steps: [
      {
        title: "方式 A（免装插件）：网页直接导出 2.4 压缩包",
        detail: "在网页画布顶栏把目标引擎切到「Cocos Creator 2.x」，点击导出。下载的 `.zip` 已包含 2.4 原生 `_trs` TypedArray 坐标的 `.prefab` 及带九宫格 `subMetas` 的 `.png.meta`，直接解压进 `assets/` 即可在编辑器拖进场景运行。",
      },
      {
        title: "方式 B（推荐）：安装 2.x 扩展获得增量更新与换皮",
        detail: "下载 `assetclean-cocos2x-plugin.zip`，解压到工程 `packages/cocos2x-ui-importer/`（扩展已自包含全部依赖）。在 Cocos 顶部菜单打开「Developer → AssetClean UI (2.x)」。",
      },
      {
        title: "改稿重导与本机 MCP",
        detail: "用扩展面板导入时，系统按 `cus-` fileId 识别受控节点，改稿重导会保留你手挂的自定义组件和子节点，且不改变已有 `.meta` UUID；同一面板支持一键开启 `assetclean-cocos2x` MCP 服务。",
      },
    ],
    pitfalls: [
      { issue: "2.x 和 3.x 的 PSD 设计稿需要做两套吗？", fix: "不需要！PSD 设计稿与命名规则 100% 通用，只需在导出时选择对应的 2.x 或 3.x 目标即可。" },
    ],
  },
  {
    slug: "l08-unity-ugui",
    code: "L08",
    moduleId: "engines-mcp",
    moduleTitle: "五大引擎接入与 MCP",
    title: "Unity UGUI：UPM 插件安装、Canvas 导出与 TMP 切换",
    summary: "网页直出原生 UGUI .prefab + .meta，或通过 UPM 安装 C# 插件实现保留自定义组件重导、TMP 文字与本机 MCP。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "cube",
    audience: "Unity 2021.3+ / Unity 6 开发者",
    outcome: "把分层 PSD 一键变成带 RectTransform、Image Sliced 与 Button 的原生 Unity Prefab。",
    demoVideo: {
      src: "/learn-media/demo-engines-mcp.mp4",
      poster: "/learn-media/demo-engines-mcp.webp",
      duration: "0:21",
      title: "实机演示：引擎插件、MCP 配置与导出入口",
      caption: "从五个插件下载入口进入 MCP 配置手册，最后回到签到画布查看导出选项。",
      chapters: [
        { seconds: 0, label: "查看引擎插件" },
        { seconds: 5, label: "阅读本机 MCP 配置" },
        { seconds: 15, label: "回到画布查看导出菜单" },
      ],
    },
    tryAction: { label: "下载 Unity 插件", kind: "engines", sub: "unity" },
    steps: [
      {
        title: "免插件速试：网页直接导出 Unity UGUI 包",
        detail: "在网页编辑器右上角将目标引擎设为「Unity UGUI」并导出。生成的 `.zip` 内含完整 `.prefab` YAML 和带 `spriteBorder` 九宫格参数的 TextureImporter `.meta`，拖进 `Assets/AssetCleanUI/<项目名>/` 即可使用。",
      },
      {
        title: "通过 UPM 安装原生 Unity 插件",
        detail: "下载 `assetclean-unity-plugin.zip` 并解压，在 Unity 打开「Window → Package Manager → + → Add package from disk」，选中解压目录中的 `package.json` 即可安装。",
      },
      {
        title: "按需启用 TextMeshProUGUI 与增量导入",
        detail: "打开「Window → AssetClean UI Studio」，勾选是否使用 `TextMeshProUGUI` 替代 Legacy Text，选择网页导出的 `.zip` 或本地 `.psd` 执行导入。插件通过 `AssetCleanNodeTag` 保留你挂的 C# 脚本与 `AudioSource` 等自定义组件。",
      },
      {
        title: "启动 Unity 本机 MCP 服务",
        detail: "在插件窗口点击「启动 MCP 服务」（服务名 `assetclean-unity`），全部资产写入都会在 Unity 主线程安全调度 `AssetDatabase` 与 `PrefabUtility`。",
      },
    ],
    pitfalls: [
      { issue: "Unity 电脑上没装 Node.js，插件还能用吗？", fix: "导入网页导出的 `.zip` 包、增量更新 Prefab、导入 `.zip` 换皮包和本机 MCP 均为纯 C# 实现，不依赖 Node.js；仅让插件直接读 `.psd` 文件时才调用本机 Node.js。" },
    ],
  },
  {
    slug: "l09-godot-4",
    code: "L09",
    moduleId: "engines-mcp",
    moduleTitle: "五大引擎接入与 MCP",
    title: "Godot 4：.tscn 场景生成、NinePatchRect 与信号保留",
    summary: "将分层 UI 转为原生 Control / NinePatchRect / TextureButton .tscn 场景，增量更新完好保留 GDScript 与 [connection] 信号。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "cube",
    audience: "Godot 4.x 开发者",
    outcome: "在 Godot 4 中直接打开可运行的 format=3 `.tscn` 场景，改稿重导绝不断信号。",
    tryAction: { label: "下载 Godot 4 插件", kind: "engines", sub: "godot" },
    steps: [
      {
        title: "网页一键导出 .tscn 与贴图包",
        detail: "在画布把目标引擎选为「Godot 4」点击导出，将完整包解压到项目根目录，确认贴图位于 `res://assets/`，再打开 `res://scenes/<项目名>.tscn`。底板自动转为 `NinePatchRect`，按钮转为 `TextureButton / Button`，隐藏层设为 `visible = false`。",
      },
      {
        title: "安装 Godot 4 EditorPlugin",
        detail: "下载 `assetclean-godot4-plugin.zip`，解压到工程根目录得到 `addons/assetclean_ui/`，进入「Project → Project Settings → Plugins」勾选启用 `AssetClean UI Studio`。",
      },
      {
        title: "增量保留脚本与信号连接",
        detail: "通过右侧面板导入更新时，插件基于 `metadata/cus_id` 原地合并节点，你挂在根节点或按钮上的 GDScript / C# 脚本、非受控子节点以及全部 `[connection]` 信号都会原封不动保留。",
      },
      {
        title: "无损换皮与本机 MCP",
        detail: "换皮写回前自动备份原图到 `.godot/assetclean-ui/skin-backup/`，覆写 PNG 时完整保留 `.import` UID；同面板可启动基于 GDScript `TCPServer` 的 `assetclean-godot` 本机 MCP 服务。",
      },
    ],
    pitfalls: [
      { issue: "支持 Godot 3.x 吗？", fix: "当前插件与导出的 `.tscn` 为 Godot 4.x（format=3）规范，暂不支持 Godot 3。" },
    ],
  },
  {
    slug: "l10-unreal-umg",
    code: "L10",
    moduleId: "engines-mcp",
    moduleTitle: "五大引擎接入与 MCP",
    title: "Unreal Engine 5.3+ UMG：C++ 插件与蓝图事件保留",
    summary: "导出自动归一化九宫格的 umg-spec.json / T3D，用原生 C++ 插件生成 UWidgetBlueprint 且完整保留蓝图 EventGraph。",
    duration: "6 分钟",
    difficulty: "进阶",
    icon: "cube",
    audience: "Unreal Engine 5.3+ 开发者",
    outcome: "在 UE5 编辑器内生成标准 UMG WidgetBlueprint，支持增量更新与 T3D 双向互导。",
    tryAction: { label: "下载 Unreal 插件", kind: "engines", sub: "unreal" },
    steps: [
      {
        title: "了解网页导出内容（umg-spec.json + T3D + PNG）",
        detail: "因为 UE 的 `.uasset` 是版本绑定的二进制格式，网页端会为你导出结构化 `umg-spec.json`（已自动把像素九宫格换算为 0~1 归一化 `FMargin` 与 `FLinearColor`）、UMG Designer T3D 文本与贴图。",
      },
      {
        title: "安装原生 C++ 编辑器插件",
        detail: "下载 `assetclean-unreal-plugin.zip`，解压至工程目录 `Plugins/AssetCleanUI/`，重新打开工程或编译启用插件，从顶栏「Tools → AssetClean UI Studio」打开面板。",
      },
      {
        title: "生成并增量更新 UWidgetBlueprint",
        detail: "在面板选择网页 `.zip` 包或 `.psd`，在 `/Game/AssetCleanUI/<安全名>/` 生成 `UWidgetBlueprint`。贴图按 `TEXTUREGROUP_UI` 导入并关闭 Mipmap。插件通过 `UAssetCleanManifestData` 记录节点映射，后续重导会完整保留蓝图 EventGraph、`OnClicked` 绑定、变量勾选和手加子控件。",
      },
      {
        title: "反向把 UMG 导回网页画布",
        detail: "既可以在 UE 插件里点「导出 WBP 回 Studio」，也可以在 UMG Designer 里 `Ctrl+C` 复制控件树，直接切到网页画布按 `Ctrl+Shift+K`（导入代码）粘贴 T3D 还原布局。",
      },
    ],
    pitfalls: [
      { issue: "导入按钮后在 UE 里怎么看 4 态？", fix: "带多状态图层的 `btn_` 组会自动映射到 `UButton` 的 Normal / Hovered / Pressed / Disabled 四个 SlateBrush。" },
    ],
  },
  {
    slug: "l11-mcp-prompts",
    code: "L11",
    moduleId: "engines-mcp",
    moduleTitle: "五大引擎接入与 MCP",
    title: "Agent 助手 MCP 实战与 6 组高频 Prompt",
    summary: "1 分钟接好本地免费 MCP 服务，直接用自然语言让 AI 助手帮你预览 PSD、自动补命名规则、导入引擎和执行安全换皮。",
    duration: "5 分钟",
    difficulty: "实战",
    icon: "send",
    audience: "使用 AI Agent 助手的游戏开发者",
    outcome: "打通 AI 编程助手与五大游戏引擎，资产导入和业务代码在同一个对话窗口闭环推进。",
    demoVideo: {
      src: "/learn-media/demo-engines-mcp.mp4",
      poster: "/learn-media/demo-engines-mcp.webp",
      duration: "0:21",
      title: "实机演示：引擎插件、MCP 配置与导出入口",
      caption: "从五个插件下载入口进入 MCP 配置手册，最后回到签到画布查看导出选项。",
      chapters: [
        { seconds: 0, label: "查看引擎插件" },
        { seconds: 5, label: "阅读本机 MCP 配置" },
        { seconds: 15, label: "回到画布查看导出菜单" },
      ],
    },
    tryAction: { label: "查看 MCP 插件配置", kind: "engines" },
    steps: [
      {
        title: "在引擎插件面板启动本机 MCP 服务",
        detail: "在任意一款已安装的引擎插件面板中点击「启动 MCP 服务」。服务仅监听本机 `127.0.0.1` 且按工程路径计算固定端口，不经过我们的云端，也不额外收取任何模型费用。",
      },
      {
        title: "一键写入 Claude Code 或 Cursor 配置",
        detail: "在面板直接点「写入 Claude Code 配置（.mcp.json）」或「写入 Cursor 配置（.cursor/mcp.json）」。重启或刷新客户端的 MCP 面板，就能看到 8 个标准工具已就绪。",
        code: `// 终端快速校验连通性\nnpm run mcp:check -- http://127.0.0.1:2xxxx/mcp/project/<工程标识>/`,
      },
      {
        title: "遵循「先只读预览、确认后再写入」的黄金习惯",
        detail: "8 个工具分成只读检查（`get_studio_info`、`list_prefabs`、`preview_psd`、`check_skin_psd`）与写入执行（`import_psd`、`import_package`、`export_skin_psd`、`apply_skin_psd`）。让 AI 先预览再动手，零返工风险。",
      },
      {
        title: "直接复制下方 6 组高频 Prompt 开工",
        detail: "下方每一条指令都已按真实生产习惯调好，把路径换成你电脑上的实际路径即可让 AI 自动串联工具。",
      },
    ],
    prompts: [
      { label: "Prompt 1 · 首次预览并自动补按钮规则导入", text: "先调用 preview_psd 预览 D:/Art/shop.psd，帮我检查哪些疑似按钮或九宫格底板漏加了前缀；先列出建议的 layerNames 映射让我确认，不要直接修改 PSD 原文件。" },
      { label: "Prompt 2 · 确认规则后正式导入引擎", text: "按刚才确认的 layerNames 规则调用 import_psd，项目名设为 shop_panel，导入完成后告诉我生成的 Prefab/场景路径以及节点统计。" },
      { label: "Prompt 3 · 第 2 版设计稿无损增量更新", text: "美术更新了 D:/Art/shop.psd，请先用 preview_psd 确认能否匹配已有项目 shop_panel，确认不会新建重复资产后执行增量重导，并汇总这次更新了哪些图片和文字。" },
      { label: "Prompt 4 · 导出线上界面换皮包给美术", text: "先用 list_prefabs 查出工程里名字包含 lobby 的界面，然后调用 export_skin_psd 把大厅主界面导出到 D:/Reskin 目录。" },
      { label: "Prompt 5 · 换皮写回前安全预检", text: "美术已经改好 D:/Reskin/lobby_换皮/lobby.psd，请调用 check_skin_psd 检查会覆盖工程里哪些贴图、有没有其他界面共用或冲突跳过项，先给我看清单。" },
      { label: "Prompt 6 · 导入网页导出的 .zip 并帮写按钮绑定代码", text: "调用 import_package 把 D:/Downloads/signin_package.zip 导入工程，然后读取生成的节点结构，帮我写一段绑定 btn_claim 点击事件的逻辑代码。" },
    ],
    pitfalls: [
      { issue: "同时开了两个工程，AI 会不会导错工程？", fix: "不会。每个工程的 MCP 地址带有独立工程路径哈希，发往错误工程的请求会被拒绝。" },
    ],
  },

  /* ===================== 模块 03：换皮回流与跨格式互导 ===================== */
  {
    slug: "l12-psd-reskin",
    code: "L12",
    moduleId: "reskin-interop",
    moduleTitle: "换皮回流与跨格式互导",
    title: "PS 无损换皮标准三步：导出、检查与安全写回",
    summary: "已有 Cocos Creator 3.x Prefab 时，导出分层 PSD 交给美术，检查共享贴图与冲突后备份写回。",
    duration: "6 分钟",
    difficulty: "入门",
    icon: "swap",
    audience: "UI 美术 / 运营活动开发 / 客户端程序",
    outcome: "识别可以写回的原图，保留 Prefab 引用、UUID 和脚本。",
    demoVideo: {
      src: "/learn-media/demo-skin-studio.mp4",
      poster: "/learn-media/demo-skin-studio.webp",
      duration: "0:19",
      title: "实机演示：商城换皮与新旧图对比",
      caption: "用 Cocos 导出的《星港冒险》商城换皮目录，按文件名替换冰川贴图并核对预览。",
      chapters: [
        { seconds: 0, label: "打开商城换皮目录" },
        { seconds: 5, label: "选中商城图层" },
        { seconds: 12, label: "对比冰川贴图与原图" },
        { seconds: 17, label: "查看写回包导出入口" },
      ],
    },
    tryAction: { label: "立即打开换皮工作台", kind: "skin" },
    steps: [
      {
        title: "第 1 步 · 从 Cocos 3.x 导出已有 Prefab",
        detail: "在插件中选择含可用 SpriteFrame 的 Prefab，点「导出换皮 PSD」。把生成的 `<界面名>_换皮` 完整目录交给美术，保留 `template.json`、`images/` 和分层 PSD。没有 Prefab 时可先按下一课打开贴图目录或星港示例。",
      },
      {
        title: "第 2 步：美术在 Photoshop 中只改画面不动层级名",
        detail: "请美术在对应图层重绘质感、配色和花纹，保留图层名和画布尺寸。改好后交回 PSD。若使用网页工坊，则在工坊打开完整目录，导出「引擎更新包」交给开发。",
      },
      {
        title: "第 3 步：写回前预检 → 自动备份并安全写回",
        detail: "回到原工程，在插件中选择改好的 PSD 或引擎更新包。先检查即将覆盖的原图、共享引用和冲突。若导出后原图已被修改，先处理冲突再重新检查。确认备份后写回通过检查的 PNG，保留 UUID。",
      },
    ],
    pitfalls: [
      { issue: "原图是图集里的子图怎么办？", fix: "先核对帧映射和旋转方向。不要用单个子图覆盖整张图集，缺少可靠映射时请保留原图。" },
      { issue: "在 PSD 里改了文字，为什么写回后文字没变？", fix: "插件只替换通过检查的 PNG，不改动 Label 文案、坐标或节点层级。" },
    ],
  },
  {
    slug: "l13-web-reskin",
    code: "L13",
    moduleId: "reskin-interop",
    moduleTitle: "换皮回流与跨格式互导",
    title: "网页换皮工坊 · 从星港示例到自己的贴图",
    summary: "没有 Cocos、Photoshop 或现成素材也能换图。用星港示例切换预设，再试试导入自己的目录和工程包。",
    duration: "4 分钟",
    difficulty: "入门",
    icon: "image",
    audience: "程序 / 策划 / 不装 PS 的美术",
    outcome: "在浏览器完成一次真实换图，并区分换皮工程包、普通素材包和引擎更新包。",
    demoVideo: {
      src: "/learn-media/demo-skin-studio.mp4",
      poster: "/learn-media/demo-skin-studio.webp",
      duration: "0:19",
      title: "实机演示：商城换皮与新旧图对比",
      caption: "用 Cocos 导出的《星港冒险》商城换皮目录，按文件名替换冰川贴图并核对预览。",
      chapters: [
        { seconds: 0, label: "打开商城换皮目录" },
        { seconds: 5, label: "选中商城图层" },
        { seconds: 12, label: "对比冰川贴图与原图" },
        { seconds: 17, label: "查看写回包导出入口" },
      ],
    },
    tryAction: { label: "立即打开 SkinStudio 换皮", kind: "skin" },
    steps: [
      {
        title: "先在星港示例换一张图",
        detail: (openStudio ? "" : "内测用户") + "进入「工作台 → 工具箱 → 换皮工坊」，打开星港大厅或商城。切换到冰川预设，点选商品图标，查看引用和原图对比，再恢复。预设切换和工程打包都在本地完成，不扣 AI 点数。",
      },
      {
        title: "打开自己的图片或 Cocos 模板",
        detail: "纯代码界面没有 Prefab 时，直接拖入 PNG、JPG、WebP 或贴图目录。按相对路径核对同名图片，工坊无法从贴图推断完整布局。已有 Creator 3.x Prefab 时，在插件中选择带可用 SpriteFrame 的 Prefab，点「导出换皮 PSD」，把含 `template.json` 和 `images/` 的目录或 ZIP 拖入工坊。",
      },
      {
        title: "根据接收方选择 ZIP",
        detail: "「换皮工程包」保留原图和修改，拖回工坊可继续编辑。「普通素材包」按原相对路径交付修改。只有来自真实 Prefab 的可验证映射才用于「引擎更新包」，交给原工程插件检查和备份后再写回。",
      },
    ],
    pitfalls: [
      { issue: "只有原图，还要再上传一张新图吗？", fix: "选中原图点「AI 换肤」，选风格并确认点数。生成后点「应用到贴图」。如果手头已经有新图，点「从本地选新图」即可免费替换。" },
      { issue: "多个按钮共用了同一张底图，需要换好几次吗？", fix: "不需要。换一次这张共用贴图，画布里所有引用它的节点会立刻同步更新。" },
    ],
  },
  {
    slug: "l14-cross-format-import",
    code: "L14",
    moduleId: "reskin-interop",
    moduleTitle: "换皮回流与跨格式互导",
    title: "Figma / FairyGUI / 引擎工程逆向导入画布",
    summary: "不止 PSD：学会把 Figma 设计稿、FairyGUI 包和 Cocos / Unity / Godot / Unreal 已有界面直接拉进网页画布编辑或跨引擎搬家。",
    duration: "5 分钟",
    difficulty: "进阶",
    icon: "folder",
    audience: "跨引擎移植团队 / Figma 设计师",
    outcome: "打破格式孤岛：一套界面从 Figma 进画布，或从 Cocos/Unity 老工程导出再转成 Godot/Unreal 工程。",
    tryAction: { label: "进入工作台导入文件", kind: "workbench" },
    steps: [
      {
        title: "导入 Figma 设计稿（API 直连或 SVG）",
        detail: "在编辑器顶部「导入 → 从 Figma 导入」填入文件链接与访问令牌读取节点树，或直接把 Figma 导出的 `.svg` 拖进浏览器，自动解析图层与文本节点。",
      },
      {
        title: "导入 FairyGUI 与五大引擎已有 UI",
        detail: "点「导入」菜单按来源选择 Cocos 3.x / Cocos 2.x / Unity UGUI / Godot 4 / Unreal UMG / FairyGUI，选入对应的 `.prefab`、`.tscn`、`.t3d`、`.xml` 或连带贴图的 `.zip` 压缩包，瞬间还原到网页画布。",
      },
      {
        title: "跨引擎移植（比如 Unity UGUI 转 Cocos / Godot）",
        detail: "老引擎界面导入画布后，检查一遍字号与九宫格边距，把右上角目标引擎切到新引擎直接导出，即可把老项目 UI 资产平滑迁移到新引擎。",
      },
    ],
    pitfalls: [
      { issue: "只拖了单个 .prefab 没带图片文件夹会怎样？", fix: "节点结构和文字会正常还原，但图片显示占位框；把 `.prefab`、`.meta` 和对应 PNG 打成一个 `.zip` 一起导入就能连贴图完整还原。" },
    ],
  },
  {
    slug: "l15-export-layered-psd",
    code: "L15",
    moduleId: "reskin-interop",
    moduleTitle: "换皮回流与跨格式互导",
    title: "反向导出分层 PSD：把线上界面还原给美术改稿",
    summary: "原始 PSD 早就找不到了，或程序在引擎里调过很多遍位置？从画布一键反向导出标准分层 PSD 交给美术。",
    duration: "3 分钟",
    difficulty: "入门",
    icon: "download",
    audience: "接手老项目的程序 / 美术",
    outcome: "几秒钟把引擎线上界面或 AI 拼出来的网页草稿变成 Photoshop 可编辑分层 PSD。",
    tryAction: { label: "打开工作台试试导出", kind: "workbench" },
    steps: [
      {
        title: "把现有界面加载到网页画布",
        detail: "无论是当前正在编辑的网页项目，还是刚从五大引擎逆向导入的线上界面，确认画布尺寸和各图层显示正常。",
      },
      {
        title: "一键导出分层 Photoshop PSD",
        detail: "在编辑器顶栏点击「文件 / 导出 → 导出为 Photoshop PSD」。浏览器会在本地直接合成标准 `.psd` 文件下载，保留图层分组、图层名、透明通道和可编辑坐标。",
      },
      {
        title: "交给美术二次精修再无损导回",
        detail: "美术在 PS 打开这份 PSD，坐标尺寸和线上实机 1:1 严丝合缝，改完直接拖回工具就能增量刷新引擎。",
      },
    ],
    pitfalls: [
      { issue: "导出分层 PSD 需要上传服务器或扣点数吗？", fix: "完全不需要。分层 PSD 编码全部在浏览器本地免费完成。" },
    ],
  },

  /* ===================== 模块 04：像素技能特效与游戏音效 ===================== */
  {
    slug: "l16-vfx-node-forge",
    code: "L16",
    moduleId: "vfx-sfx",
    moduleTitle: "像素技能特效与游戏音效",
    title: "4 层组合式节点工坊：主体 / 特性 / 元素零代码出特效",
    summary: "像搭积木一样连线主体、材质、特性和元素节点，实时烘焙 128×128 像素技能动画和同步音效，一键导出全引擎。",
    duration: "6 分钟",
    difficulty: "入门",
    icon: "sparkle",
    audience: "独立开发者 / 像素游戏团队 / 策划",
    outcome: "零手绘、零写 Shader，5 分钟做出带匹配音效的像素斩击、火球、雷暴或护盾特效。",
    demoVideo: {
      src: "/learn-media/demo-vfx-forge.mp4",
      poster: "/learn-media/demo-vfx-forge.webp",
      duration: "0:26",
      title: "实机演示：特效工坊与时间轴切换",
      caption: "从工具箱进入特效工坊，查看新手引导、组合式节点和白模预览，再切换时间轴。",
      chapters: [
        { seconds: 0, label: "进入工坊与新手引导" },
        { seconds: 6, label: "查看组合式节点" },
        { seconds: 17, label: "检查白模预览" },
        { seconds: 21, label: "切换时间轴模式" },
      ],
    },
    tryAction: { label: "立即打开技能特效工坊", kind: "vfx" },
    steps: [
      {
        title: "从「工具箱」独立页进入，先跟着内置「新手引导」点一遍",
        detail: "无需先建 UI 项目：点击工作台顶部导航 **「工具箱」（`/workbench/tools`）** → 独立工坊 **「技能特效工坊」**（或在编辑器顶栏「工具箱 → 技能特效工坊」）即可打开。首次进入会自动展示聚光灯交互式 **「新手引导」**（随时可点顶栏右上角 **「新手引导」** 重播），左侧「节点库」提供 4 层色标直达，「模板 (15)」自带 5 大中文分类精选像素技能模板，点一下就能在木桩/剑士舞台上实时预览。",
        tip: "工坊顶栏提供两种制作模式切换：**「组合式 4 层工坊」**适合用模板与节点积木精细控形控色；**「一句话时间轴工坊」**（时间轴模式）适合写一句动作描述或点「一键三层」快速出招。",
      },
      {
        title: "掌握「组合式 4 层工坊」的积木连线与参数调节",
        detail: "在默认的 **「组合式 4 层工坊」** 中，特效由 4 类积木协作：色板、动态修饰、元素粒子分别连进「主体」（剑气 / 弹道 / 光束 / 发射器 / 自定义曲线）左侧端口；点击任意节点即可在右侧展开参数滑条，点击连线可快速断开，元素同步驱动视觉颗粒与对应 DSP 音效滤镜。",
      },
      {
        title: "0ms 实时换色、前后景 Z-穿插与白盒构型检查",
        detail: "切换 13 套内置调色板（熔岩、寒霜、赛博青、暗影紫等）可以 0 毫秒即时重绘 128×128 像素帧并同步重算立体声音效；右侧舞台支持切换前景/后景、木桩/剑士 Z-穿插预览，点「白盒模式」可剥离颜色专注核对剪影与打击节奏。",
      },
      {
        title: "一键「写入当前项目」或「多引擎打包下载」",
        detail: "满意后点右下角蓝色 **「写入当前项目」** 直接把序列帧动画与立体声音效写进画布，或点 **「多引擎打包下载」** 一次性导出 `spritesheet.png`、前后景分层图、Cocos `.plist/.anim.json`、Unity Sprite 动画、Godot `.tres`、Unreal Flipbook、同步 16-bit WAV 音效与 `.vfx.json` 配方。",
      },
    ],
    pitfalls: [
      { issue: "「组合式 4 层工坊」和「一句话时间轴工坊」该怎么选？", fix: "需要精细调色板、前景/后景分离、手绘曲线或复用 15 套模板时选 **「组合式 4 层工坊」**；想按“蓄力→连斩→爆发”三段节奏写一句话快速出招并点「一键三层」叠特性时，切顶栏 **「一句话时间轴工坊」**。两种模式各自配备专属交互式「新手引导」。" },
      { issue: "时间轴模式下为什么元素节点拉线连不到主体节点？", fix: "在时间轴模式中，特性卡右侧圆口 `○` 连入主体，元素菱形口 `◇` 必须接入特性卡顶部才能同时驱动特性视觉材质与对应的 DSP 音效滤镜；想省事可直接点顶栏橙色「一键三层」。" },
    ],
  },
  {
    slug: "l17-vfx-ai-forge",
    code: "L17",
    moduleId: "vfx-sfx",
    moduleTitle: "像素技能特效与游戏音效",
    title: "AI 一句话锻造像素特效与局部手绘修改",
    summary: "切换「一句话时间轴工坊」配合内置新手引导一句话出招，或在组合式工坊里用自定义曲线手绘轨迹与局部精修。",
    duration: "5 分钟",
    difficulty: "进阶",
    icon: "edit",
    audience: "需要定制原创技能特效的开发者",
    outcome: "把文字脑洞直接变成可调节奏、可改帧率、可换配色的程序化像素特效。",
    demoVideo: {
      src: "/learn-media/demo-vfx-forge.mp4",
      poster: "/learn-media/demo-vfx-forge.webp",
      duration: "0:26",
      title: "实机演示：特效工坊与时间轴切换",
      caption: "从工具箱进入特效工坊，查看新手引导、组合式节点和白模预览，再切换时间轴。",
      chapters: [
        { seconds: 0, label: "进入工坊与新手引导" },
        { seconds: 6, label: "查看组合式节点" },
        { seconds: 17, label: "检查白模预览" },
        { seconds: 21, label: "切换时间轴模式" },
      ],
    },
    tryAction: { label: "立即进入特效工坊试用", kind: "vfx" },
    steps: [
      {
        title: "切至「一句话时间轴工坊」，跟着 3 步「新手引导」极速出招",
        detail: "从工作台顶部 **「工具箱」（`/workbench/tools`）** 打开 **「技能特效工坊」**，在顶栏模式切换中点 **「一句话时间轴工坊」**。若第一次用，点顶栏 **「新手引导」** 展开 3 步交互导览：选上方「快速技能」标签（如「星轨光束炮」）或在顶部输入框写一句中文描述（如“蓄力半秒，连斩三下，最后爆开”）后点 **「生成」**，AI / 本地配方会在隔离沙盒 Worker 中校验帧数与画面非空后立即生成时间轴。",
        tip: "点顶栏橙色 **「一键三层」** 可瞬间把 4 项特性全部连入主体并注入元素，无需手工拉线；点舞台下方 **「同步播放」** 同时预览像素动画与随渲染链变色的 DSP 音效波形。",
        image: {
          src: "/learn-media/shot-vfx-guide.webp",
          alt: "技能特效工坊内置新手引导与组合式/时间轴模式切换界面截图",
          caption: "技能特效工坊顶栏支持「组合式 4 层工坊」与「一句话时间轴工坊」一键切换，右侧可随时开启交互式「新手引导」。",
        },
      },
      {
        title: "回「组合式 4 层工坊」用自定义曲线手绘专属刀光轨迹",
        detail: "想精细雕琢剑气弧度或局部形态？切回顶栏 **「组合式 4 层工坊」** 的自定义形状节点，用鼠标直接画出弧线或轨迹，内置平滑拟合算法会自动转为贝塞尔曲线并重新烘焙 128×128 像素帧，并可在工坊内随时打开「音效库」替换不可变干声。",
      },
      {
        title: "一键写入画布或保存进特效库长期复用",
        detail: "时间轴模式与组合式模式均支持右下角 **「一键写入项目」** / **「写入当前项目」** 以及导出精灵图 PNG + 16-bit WAV 音效；调好的配方可存入资产库（容量与共享能力以当前账号为准），以后换个色板就是另一属性的新技能。",
      },
    ],
    prompts: [
      { label: "火系大招斩击", text: "双手重剑斜向炽热火焰大斩击，起手短促蓄力红光，斩出宽厚熔岩弧光并伴随火星残影与一帧黑白冲击闪光" },
      { label: "雷电连锁爆发", text: "从天劈落的青白色高压闪电光柱，命中地面炸开锯齿状电弧环与轻微空间撕裂故障抖动，干脆利落" },
    ],
    pitfalls: [
      { issue: "未配置服务端 AI 时特效工坊还能用吗？", fix: "可以。内置模板、组合式节点、时间轴本地配方、手绘曲线、换色、DSP 音效与导出都在本地处理。" + (openStudio ? "" : "封闭内测期间需联网核验资格。") },
    ],
  },
  {
    slug: "l18-preset-sfx-dsp",
    code: "L18",
    moduleId: "vfx-sfx",
    moduleTitle: "像素技能特效与游戏音效",
    title: "32+ 预设音效库与不可变干声 DSP 合成 WAV 导出",
    summary: "无需四处找版权不明的免费素材：32+ 确定性程序化游戏音效在线试听、调音高语速，一键导出 16-bit 立体声 WAV。",
    duration: "4 分钟",
    difficulty: "入门",
    icon: "play",
    audience: "独立开发者 / 策划 / UI 制作",
    outcome: "3 分钟配齐游戏的点击音、领奖音、打击受击与技能魔法音效，且 100% 原创无版权纠纷。",
    tryAction: { label: "立即打开预设音效库", kind: "sfx" },
    steps: [
      {
        title: "从「工具箱」独立页直接打开，按 5 大游戏分类试听",
        detail: "无需先新建 UI 项目：点工作台顶部导航 **「工具箱」（`/workbench/tools`）** → 独立工坊 **「预设音效库」**（也可在编辑器顶栏「工具箱 → 预设音效库」或特效工坊顶栏「音效库」进入）。内置技能干声、打击受击、元素魔法、像素复古、界面交互 5 大分类共 32+ 程序化音效，点击即刻播放实时波形。",
        image: {
          src: "/learn-media/shot-tools-hub.webp",
          alt: "工具箱中的独立工坊与图像打包工具",
          caption: "工作台「工具箱」（/workbench/tools）把技能特效工坊、序列帧工坊、预设音效库与 7 项本地工具收进独立主页，点开即用。",
        },
      },
      {
        title: "调节音高与语速衍生变体",
        detail: "同一声剑击或按钮音，通过 `±12 半音` 音高与 `0.6×–1.6×` 语速滑块，可以瞬间变出轻攻击、重攻击、暴击或升级连击等一套不重复的听感，满意后点星标收藏。",
      },
      {
        title: "联动特效工坊或导出 WAV 入库",
        detail: "你可以直接下载 16-bit 立体声 `.wav` 放进游戏工程，也可以点「写入当前项目声音库」，或在技能特效工坊里一键设为某技能的不可变基础干声，叠加火/冰/雷/暗实时 DSP 混响与滤波。",
      },
    ],
    pitfalls: [
      { issue: "预设音效库要扣 AI 点数吗？", fix: "预设音效与 DSP 合成在浏览器本地完成，不消耗 AI 点数。" + (openStudio ? "" : "封闭内测期间需联网核验资格。") },
    ],
  },

  /* ===================== 模块 05：序列帧、抠图与本地工具箱 ===================== */
  {
    slug: "l19-frames-studio",
    code: "L19",
    moduleId: "frames-toolbox",
    moduleTitle: "序列帧、抠图与本地工具箱",
    title: "序列帧工坊 FramesStudio：视频抽帧、去背与图集打包",
    summary: "把 MP4/WebM 特效视频或外部雪碧图导入浏览器，借助本地 WebCodecs 高速顺序拆帧、去绿幕/黑底并打包引擎图集。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "film",
    audience: "2D 动效师 / UI 开发 / 独立开发者",
    outcome: "几分钟把任意动画视频转成游戏可直接播放的透明序列帧图集与动画配置文件。",
    demoVideo: {
      src: "/learn-media/demo-byov-frames.mp4",
      poster: "/learn-media/demo-byov-frames.webp",
      duration: "0:27",
      title: "实机演示：静图提示词与本地视频拆帧",
      caption: "在画布按 J 打开向导，选择纯色底与动作预设，再将示例视频带入序列帧工坊。",
      chapters: [
        { seconds: 0, label: "按 J 打开向导" },
        { seconds: 8, label: "选择动作与提示词" },
        { seconds: 16, label: "进入序列帧工坊" },
        { seconds: 21, label: "检查拆帧与去背效果" },
      ],
    },
    tryAction: { label: "打开序列帧工坊", kind: "frames" },
    steps: [
      {
        title: "从「工具箱」独立页进入并选择对应模式",
        detail: "点击工作台顶部导航 **「工具箱」（`/workbench/tools`）** → 独立工坊 **「序列帧工坊」**（或在编辑器顶栏「工具箱 → 序列帧工坊」打开），支持三大页签：**「视频拆帧」**（导入 `.mp4`/`.webm`）、**「雪碧图 / PNG 序列」**（网格切分或散图合并）与 **「AI 生成序列帧」**。",
      },
      {
        title: "本地 WebCodecs 高速解码 MP4 并筛选循环区间",
        detail: "拖入标准 `.mp4` 后，浏览器会优先启用零依赖 ISO-BMFF 解复用 + **WebCodecs (`VideoDecoder`) 单遍高速顺序解码**，彻底告别传统逐帧随机 seek 卡顿；若遇分片 MP4、WebM 或旧版浏览器，则自动无损回退至 `<video>` 精确 seek + Worker 并行清理。拖动起止时间、选择 `6 / 8 / 12 / 15 / 24 fps` 采样帧率后即可逐帧剔除多余帧。",
        tip: "所有视频解码、绿幕抠像与打包都在你的电脑本地完成，视频文件绝不上传服务器。",
      },
      {
        title: "一键去背（绿幕 / 纯色 / 黑底光效）与统一包围盒裁切",
        detail: "如果原视频带 `#00FF00` 纯绿幕或 `#000000` 纯黑背景，开启内置去背与去溢色，再勾选「统一裁剪透明边」，确保每一帧角色脚底或技能中心对齐不抖动。",
      },
      {
        title: "导出图集 + .plist 或直接写入画布项目",
        detail: "点击导出即可打包为大图集 + `.plist` / 引擎动画描述，或下载单张 PNG 序列；从编辑器内打开时还可直接作为动画资源放进当前画布项目。",
      },
    ],
    pitfalls: [
      { issue: "导出的序列帧播起来人物忽左忽右抖动？", fix: "开启「统一锚点包围盒裁切」而非每帧各自紧裁，保证所有帧中心点严格重合。" },
    ],
  },
  {
    slug: "l20-byov-workflow",
    code: "L20",
    moduleId: "frames-toolbox",
    moduleTitle: "序列帧、抠图与本地工具箱",
    title: "零视频成本 BYOV 流程：3 步线性「静图转序列帧」向导",
    summary: "无需站内视频算力！按新版 3 步线性向导给透明 PNG 垫纯色底、复制固定机位提示词去即梦/可灵出 MP4，回本地免费拆帧。",
    duration: "4 分钟",
    difficulty: "实战",
    icon: "zap",
    audience: "想低成本做角色待机/攻击/宝箱/特效动画的独立开发者",
    outcome: "0 站内点数稳定量产边缘干净、机位锁定不晃动的透明 2D 游戏序列帧图集。",
    demoVideo: {
      src: "/learn-media/demo-byov-frames.mp4",
      poster: "/learn-media/demo-byov-frames.webp",
      duration: "0:27",
      title: "实机演示：静图提示词与本地视频拆帧",
      caption: "在画布按 J 打开向导，选择纯色底与动作预设，再将示例视频带入序列帧工坊。",
      chapters: [
        { seconds: 0, label: "按 J 打开向导" },
        { seconds: 8, label: "选择动作与提示词" },
        { seconds: 16, label: "进入序列帧工坊" },
        { seconds: 21, label: "检查拆帧与去背效果" },
      ],
    },
    tryAction: { label: "前往 AI 创作打开 3 步向导", kind: "ai" },
    steps: [
      {
        title: "第 1 步：上传透明角色/特效 PNG，选纯绿或纯黑底导出垫底首帧",
        detail: "打开工作台顶部 **「AI 创作」（`/workbench/ai`）**（首屏顶部卡片点 **「展开 3 步向导」** 即可使用 **「静态图变动画序列帧（3 步零算力向导）」**，也可在 **「工具箱」（`/workbench/tools`）** 点顶部「静图变序列帧（3 步零算力）」展开）。点击 **「上传透明角色 / 特效 PNG」**（画布编辑器内还支持一键「用选中节点」），角色/道具选 **「纯绿幕 #00FF00」**、火焰/光效选 **「纯黑底 #000000」**，浏览器纯本地合成带 12% 安全边距的首帧图后点 **「下载垫底首帧 PNG」**。",
        tip: "为什么必须先垫纯色底？外部视频 AI 看到透明 PNG 会自动脑补地板阴影和复杂背景，提前垫平纯绿/纯黑底可让后续抠像干净一个量级。",
        image: {
          src: "/learn-media/shot-byov-wizard.webp",
          alt: "静图变动画序列帧 3 步零算力向导界面截图",
          caption: "新版 3 步线性向导：免费本地 · 0 点数，按 1→2→3 顺序完成首帧垫底、提示词复制与 FramesStudio 拆帧跳转。",
        },
      },
      {
        title: "第 2 步：选动作预设并复制固定机位中英提示词去即梦 / 可灵出 MP4",
        detail: "点选 5 个游戏动作预设（**待机呼吸 / 跑步循环 / 挥砍攻击 / 宝箱开启 / 火焰特效**），按需要切换 **「中文（即梦/可灵）」** 或 **「English」** 提示词，并可填写动作补充细节（若服务端开启视觉能力还可点「AI 看图反推」识别外观细节）。点 **「一键复制提示词」**（下方可展开高级负面词防运镜/防阴影），前往即梦、可灵等外部图生视频工具上传第 1 步首帧并粘贴生成 3–5 秒 MP4。",
        tip: "进入工作台后，复制本地提示词模板不消耗点数。外部视频工具的收费规则以对应服务为准。",
      },
      {
        title: "第 3 步：点击跳转 FramesStudio 本地抽帧去背打图集",
        detail: "拿到外部生成的 `.mp4` 后，直接点向导第 3 步的 **「打开序列帧工坊导入 MP4」**，在 `FramesStudio` 本地通过 WebCodecs 高速抽帧、开启绿幕/黑底去背与消溢色，10 秒导出透明精灵图集与引擎动画配置，全程零站内扣点！",
      },
    ],
    pitfalls: [
      { issue: "绿幕视频抠完角色边缘发绿怎么办？", fix: "生成视频时务必上传第 1 步导出的 `#00FF00` 垫底首帧，并保留提示词里的“零地面阴影、零渐变反光”；在 FramesStudio 里适当调高容差与去绿溢边即可干净消除。" },
    ],
  },
  {
    slug: "l21-local-toolbox-12",
    code: "L21",
    moduleId: "frames-toolbox",
    moduleTitle: "序列帧、抠图与本地工具箱",
    title: "本地工具箱速览：像素地形、图集与素材处理",
    summary: "无需先创建 UI 项目！工作台新增独立「工具箱」主页，把日常抠图、特效、音效、字库、图集、九宫格与压缩全收进浏览器。",
    duration: "4 分钟",
    difficulty: "入门",
    icon: "assets",
    audience: "所有游戏美术、策划与程序",
    outcome: "能从工具箱打开地形工坊，导出地图并重新打开工程继续编辑。",
    tryAction: { label: "立即打开本地工具箱", kind: "tools" },
    steps: [
      {
        title: "直达工作台独立「工具箱」（/workbench/tools），免建项目即开即用",
        detail: "点击工作台顶部导航 **「工具箱」（`/workbench/tools`）**，无需先新建或打开任何 UI 项目，即可直接进入五个独立工坊（**像素地形工坊**、**技能特效工坊**、**序列帧工坊**、**预设音效库**、**换皮工坊**）、顶部「静图变序列帧（3 步零算力）」向导以及 7 项本地图像与打包工具。",
        image: {
          src: "/learn-media/shot-tools-hub.webp",
          alt: "工作台独立工具箱 /workbench/tools 页面截图",
          caption: "独立「工具箱」页面（/workbench/tools）：本地操作在浏览器中完成。" + (openStudio ? "" : "封闭内测期间需联网核验资格。"),
        },
      },
      {
        title: "用像素地形工坊画一条河",
        detail: "在工具箱点「像素地形工坊」，选择水面，拖动画笔画一条支流。切换「普通方格」与「双网格」比较转角，点「试走」让角色踩进水里。选择「替换纹理」可导入自己的图片并检查接缝。点「导出地图」选择格式。工坊可以重新打开地图 ZIP 或 terrain.json 继续绘制，单张 PNG 只保留最终画面。",
      },
      {
        title: "图像、动效与 UI 工程打包类（8 项，全可独立运行）",
        detail: "① 技能特效工坊（15 模板 + 4 层节点 + DSP 音效）；② 序列帧工坊 FramesStudio（WebCodecs 视频拆帧 + 雪碧图切分）；③ 预设音效库（32+ 程序化 WAV）；④ 抠图去背（纯色底快抠 + 黑底光效）；⑤ 位图字体生成器（单字 PNG 合成 `.fnt + .png`）；⑥ 图集打包（合图 + `.plist`）；⑦ 九宫格自动识别（自动测圆角算出 `#边距`）；⑧ 图片批量压缩（转 WebP/JPEG，变大自动留原图）。",
      },
      {
        title: "预设库与画布专属规范工具（4 项）",
        detail: "⑨ UI 配色与画风预设库、⑩ 音频配音与音效预设库（在「工具箱」独立页即可管理）；⑪ **批量重命名图层**（按规则加 `btn_`/`sp_`/`ref_` 前缀）与 ⑫ **多语言文本表**（CSV/JSON 导出导回）直接作用于 UI 节点树，打开任意画布项目后在顶部「工具箱」或 `Ctrl+K` 命令面板一键运行。",
      },
    ],
    pitfalls: [
      { issue: "怎么最快打开某个工具，不用一层层翻菜单？", fix: "日常零碎素材直接点工作台顶部 **「工具箱」**；在画布编辑器里按 `Ctrl+K` 打开命令面板，输入“抠图”“九宫格”“图集”等关键词回车即开。" },
    ],
  },

  /* ===================== 模块 06：AI 创作与多语言 ===================== */
  {
    slug: "l22-ai-gen-style-split",
    code: "L22",
    moduleId: "ai-i18n",
    moduleTitle: "AI 创作与多语言",
    title: "AI 生图、风格预设库与拆图层 / 精细抠图",
    summary: "从工作台独立「AI 创作」中心统筹生图、拆层与抠图，配合风格预设锁定画风，未开通云端服务时也能无缝衔接本地免费替代工具。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "sparkle",
    audience: "独立开发者 / 美术 / 策划",
    outcome: "在工作台 AI 创作中心与画布内一站完成从概念草图到可编辑分层 UI 元素的生产，提交前核对权限与用量。",
    tryAction: { label: "前往 AI 创作中心", kind: "ai" },
    steps: [
      {
        title: "从工作台顶部「AI 创作」（/workbench/ai）总览全部 AI 与零算力能力",
        detail: "点击工作台顶部导航 **「AI 创作」（`/workbench/ai`）** 进入 **「AI 创作中心」**，首屏顶部卡片点「展开 3 步向导」即可使用零算力「静图变序列帧 3 步向导」，下方清晰展示「云端素材生成」（AI 生图、AI 精细抠图、AI 声音与配音）与「画布协同 AI」的实时开通状态；若当前服务器未开启云端接口，卡片会自动给出对应的本地免费替代入口。",
        image: {
          src: "/learn-media/shot-ai-hub.webp",
          alt: "工作台 AI 创作中心 /workbench/ai 页面截图",
          caption: "工作台「AI 创作」（/workbench/ai）聚合零算力 3 步序列帧向导、云端素材生成与画布协同 AI，状态透明可查。",
        },
      },
      {
        title: "先建风格预设，再在画布一键生图放进场景",
        detail: "在「工具箱 → 配色与画风预设」填入项目主色板、笔触与禁止项。进入画布底部「AIGC → AI 生图」点一下预设芯片即可自动拼入提示词（支持附带最多 3 张参考图），按比例提交生成（点数以任务面板为准），完成后点「放进画布」即成为可编辑节点，请及时下载结果。",
      },
      {
        title: "把整张概念效果图原位拆成独立图层",
        detail: "手里只有一张扁平概念效果图？在画布协同 AI 中使用「效果图原位拆图层 / AI 拆分图层」（费用以本站面板为准），系统会按背景、底板、按钮、图标拆出多层独立节点并保持原坐标，方便继续排版和导出引擎。",
      },
      {
        title: "复杂发丝与半透明薄纱用「AI 精细抠图」",
        detail: "选中图片，打开「AIGC → 抠图」，按内容选择通用、人物发丝或光效。专用模型只调整原图透明度。使用前核对面板上的处理方式与点数，完成后检查预览中的边缘，再替换画布图片或下载 PNG。纯色底装备图标或黑底光效优先用 **「工具箱」（`/workbench/tools`）** 的本地免费「抠图去背」。",
      },
    ],
    pitfalls: [
      { issue: "生成失败或超时会白扣点数吗？", fix: "请查看任务记录与余额。扣退规则请向本站部署者确认。" },
    ],
  },
  {
    slug: "l23-ai-reskin-i18n",
    code: "L23",
    moduleId: "ai-i18n",
    moduleTitle: "AI 创作与多语言",
    title: "AI 整套换皮与多语言批量翻译防溢出预览",
    summary: "不动布局坐标一键重绘新主题皮肤；出海前批量翻译全界面文字并在画布实时检查英文/德文超长爆框。",
    duration: "5 分钟",
    difficulty: "进阶",
    icon: "globe",
    audience: "出海游戏团队 / 活动运营开发",
    outcome: "10 分钟完成活动换皮方案探索，以及多语种界面翻译与文本防溢出自查。",
    tryAction: { label: "前往 AI 创作中心体验", kind: "ai" },
    steps: [
      {
        title: "在「AI 创作」中心直达画布协同 AI：整套换皮与单图三态",
        detail: "打开 **「AI 创作」（`/workbench/ai`）** 的 **「整套界面换皮」**，选择当前场景或选中节点，描述目标风格。先核对可处理图片、去重数量和预计点数，确认后才提交。结果预览后再应用到画布。只想免费切换预设时，请打开换皮工坊的星港示例。",
        image: {
          src: "/learn-media/shot-ai-hub.webp",
          alt: "AI 创作中心画布协同 AI 区域截图",
          caption: "从工作台「AI 创作」（/workbench/ai）一键进入画布协同 AI：整套界面换皮、多语言翻译防溢出、原位拆层与单图快捷三态。",
        },
      },
      {
        title: "一键扫描全场景文字并批量翻译",
        detail: "在画布打开「AIGC → AI 翻译」（或从「AI 创作」点 **「多语言翻译防溢出」**），自动收集当前场景所有 Label 和按钮文字，选好目标语种（英/日/韩/繁中/德/法等）批量翻译（每 100 条仅 1 点），结果自动写入项目 `i18n` 多语言表。",
      },
      {
        title: "画布实时切换语种 + 开启自动缩字防爆框",
        detail: "在翻译面板开启「画布预览」和「自动缩字防止撑爆」，瞬间把整屏界面切到英文或德文，一眼发现哪些按钮太窄装不下长单词，提前调宽控件再导出引擎。",
      },
      {
        title: "导出 CSV / JSON 交由本地化校对",
        detail: "随时可在画布顶部「工具箱 → 多语言文本表」把文本导出为标准 CSV/JSON 发给母语校对，改完再一键导回画布。",
      },
    ],
    pitfalls: [
      { issue: "AI 换皮和无损换皮有什么区别？", fix: "AI 换皮适合在网页画布里快速探索主题皮肤或补图；已经上线、需要精准保留引擎贴图 UUID 的正式换皮请走 SkinStudio / PSD 无损换皮流程。" },
    ],
  },
  {
    slug: "l24-ai-voice-chat",
    code: "L24",
    moduleId: "ai-i18n",
    moduleTitle: "AI 创作与多语言",
    title: "画布一键动作（0 点数）、AI 对话与声音配音",
    summary: "在「AI 对话」中用 4 项本地动作规范命名、检查导出或插入商城与战斗 HUD 骨架。按需连接模型、修改画布或使用云端配音。",
    duration: "4 分钟",
    difficulty: "入门",
    icon: "headset",
    audience: "独立开发者 / 策划 / 新手用户",
    outcome: "在画布上完成命名修复、导出体检与界面骨架搭建，了解 AI 对话和配音会使用哪些数据与额度。",
    demoVideo: {
      src: "/learn-media/demo-canvas-assistant.mp4",
      poster: "/learn-media/demo-canvas-assistant.webp",
      duration: "0:19",
      title: "实机演示：画布助手的本地操作",
      caption: "打开右侧助手，查看导出体检、补齐图层命名，再插入商城与战斗 HUD 骨架。",
      chapters: [
        { seconds: 0, label: "打开右侧画布助手" },
        { seconds: 5, label: "导出体检与命名修复" },
        { seconds: 13, label: "查看插入的商城骨架" },
        { seconds: 17, label: "插入战斗 HUD" },
      ],
    },
    tryAction: { label: "打开示例体验画布助手", kind: "sample" },
    steps: [
      {
        title: "先用本地「画布一键动作」（0 点数 · 支持撤销）",
        detail: "在画布中打开 **「AI 对话」**，找到 **「画布一键动作」**。这些操作在浏览器本地运行，不消耗 AI 点数。① **「补齐图层命名」** 一键补全 `btn_` / `sp_` 等规范前缀；② **「场景导出体检」** 实时排查命名、隐藏层（提示 `keep_` 前缀）与缺失图片引用，点任意条目直接选中定位画布节点；③ **「插入商城骨架」** 一键生成带标题、3 列商品卡与 `btn_buy` 的可编辑商城弹窗；④ **「插入战斗 HUD」** 一键生成含血蓝条、顶部危险提示与 3 个技能槽的战斗 HUD。",
        tip: (openStudio ? "" : "封闭内测期间需先登录并获得资格。") + "进入画布后，即使云端对话暂停，也可以使用这 4 项本地动作。",
        image: {
          src: "/learn-media/shot-assistant-actions.webp",
          alt: "画布右侧画布助手的画布一键动作与 AI 文本顾问界面截图",
          caption: "演示中的「画布一键动作」在本机执行。当前版本从「AI 对话」打开这些动作。",
        },
      },
      {
        title: "用 AI 对话咨询问题或修改画布",
        detail: "演示中的「AI 文本顾问」现已整合到「AI 对话」。可以询问命名规则，也可要求生成界面或修改选中节点，用 `Ctrl+Z` 撤销改动。发送前检查所连接的服务和上下文开关。开启时会附带选中内容或画布摘要。本站云端对话单独按条计算，自定义模型按服务商规则计费。",
      },
      {
        title: "按需使用云端「AI 声音与配音」或免费本地「预设音效库」",
        detail: "在工作台顶部 **「AI 创作」（`/workbench/ai`）** 或编辑器底部「AIGC → AI 声音」中，可结合「工具箱 → 音色预设库」生成角色台词配音（每 60 字 1 点）与定制音效（每 3 秒 1 点），试听后可下载 MP3 或写入项目「资源 → 声音」。常规点击、打击、魔法等游戏干声则可直接用 **「工具箱 → 预设音效库」** 在本机生成，不消耗 AI 点数。",
      },
    ],
    pitfalls: [
      { issue: "点了「插入商城骨架」或「补齐图层命名」想反悔怎么办？", fix: "所有本地「画布一键动作」都写入标准历史栈，直接按 `Ctrl+Z` 即可瞬间完整撤销。" },
      { issue: "存入项目资源的声音会随备份一起保存吗？", fix: "会的！导出 `.assetclean.zip` 项目备份或同步云端时，声音资源会一起归档保存。" },
    ],
  },

  /* ===================== 模块 07：团队云协作与工程自动化 ===================== */
  {
    slug: "l25-cloud-collab",
    code: "L25",
    moduleId: "cloud-automation",
    moduleTitle: "团队云协作与工程自动化",
    title: "云端项目、邀请共享、节点批注与历史版本回滚",
    summary: "换电脑无缝接着画，发一个 8 位邀请码拉美术、策划和程序一起看稿打批注，改坏了随时一键回滚。",
    duration: "5 分钟",
    difficulty: "入门",
    icon: "cloud",
    audience: "2–10 人小游戏与独立团队",
    outcome: "建立不靠微信群传几百 MB 压缩包的轻量 UI 协作与评审流程。",
    tryAction: { label: "查看当前版本与权益", kind: "pricing" },
    steps: [
      {
        title: "把本地项目一键转为云端项目",
        detail: "登录账号后，在编辑器顶栏点「上传到云端」（或在工作台「云端项目」选已有本地项目转换）。改动先存本地，再自动同步。" + (openStudio ? "离线时请保留本机数据，联网后检查同步状态。" : "封闭内测期间断网会暂停操作，请重新联网核验资格后继续编辑。"),
      },
      {
        title: "生成邀请码与同事共享（可编辑 / 仅查看）",
        detail: "点顶栏「共享」，选好权限（可编辑或仅查看）、有效期以及是否需要审批，生成 8 位邀请码（如 `AB12-CD34`）或直接复制邀请链接。同事在「共享给我」填入即可加入，待审批申请可在「访问申请」里通过。",
      },
      {
        title: "直接在具体图层节点上打批注评审",
        detail: "选中某按钮或标题，在右侧批注区留下一句“这里英文会超框，请加宽 30px”，节点右上角会亮起角标，点击即精准定位，告别截图画红圈来回沟通。",
      },
      {
        title: "随时查看与恢复云端历史版本",
        detail: "每次 `Ctrl+S` 手动保存都会留一版历史（自动保存每 5 分钟留一版，保留数量以项目所有者的额度为准）。从「文件 → 历史版本」可一键回滚；若两人同时改了同一版本产生冲突，弹窗支持自由选边且被替换的那份也会留在历史里不丢失。",
      },
    ],
    pitfalls: [
      { issue: "共享项目里同事上传的图片占谁的云端空间？", fix: "共享项目使用项目所有者的云端空间和历史版本额度；如果解除云端关联或退出共享，本地副本依然完整保留在你电脑上。" },
    ],
  },
  {
    slug: "l26-cli-openapi",
    code: "L26",
    moduleId: "cloud-automation",
    moduleTitle: "团队云协作与工程自动化",
    title: "命令行 psd2package 与 Open API v1 密钥自动化流水线",
    summary: "把 PSD 转换、换皮打包接入 Git / Jenkins / CI 脚本，并用个人 API 密钥对接团队内部美术管线。",
    duration: "5 分钟",
    difficulty: "实战",
    icon: "note",
    audience: "技术美术（TA）/ 自动化构建工程师",
    outcome: "无需打开网页或手动点击，一行命令批量产出标准 UIIR 项目包与换皮包。",
    tryAction: { label: "查看完整 CLI 文档", kind: "docs", sub: "cli" },
    steps: [
      {
        title: "一行命令无头把 PSD 转为标准项目包",
        detail: "在工作区终端运行 `psd2package`，输出目录结构与网页编辑器导出的完全一致；如未传 `--rules`，会自动读取 PSD 同目录下的同名 `.rules.json`。",
        code: `# 单个 PSD 转项目包\nnpm run psd2package -- ./art/lobby.psd ./out/lobby --name lobby\n\n# 指定外部规则并保留隐藏图层\nnpm run psd2package -- ./art/shop.psd ./out/shop --name shop --keep-hidden --rules ./art/shop.rules.json`,
      },
      {
        title: "用命令行自动化换皮打包",
        detail: "配合换皮模板目录，在脚本中批量生成美术用 PSD 或将改好的 PSD 打成换皮写回包：",
        code: `npm run skin -- psd  ./reskin/lobby_template ./reskin/lobby.psd\nnpm run skin -- pack ./reskin/lobby_new.psd ./reskin/lobby_template ./reskin/lobby_pack`,
      },
      {
        title: "创建与管理 Open API v1 密钥",
        detail: "登录账号后进入「工作台 → 设置 → 开发者 → API 密钥」创建专属密钥（支持单独吊销与查看调用状态），在团队脚本中通过标准 Bearer Token 调用云端项目列表与构建接口。",
      },
    ],
    pitfalls: [
      { issue: "API 密钥忘记保存了还能再看明文吗？", fix: "出于安全原因，密钥明文仅在创建瞬间展示一次；如忘记请直接吊销旧密钥并新建一条。" },
    ],
  },
];

// 类型级完整性守护：漏写任意一课或手册都会在 tsc 报错
const ALL_LESSONS_PRESENT: [Exclude<LessonSlug, (typeof LESSONS)[number]["slug"]>] extends [never] ? true : never = true;
const ALL_HANDBOOKS_PRESENT: [Exclude<HandbookSlug, (typeof HANDBOOKS)[number]["slug"]>] extends [never] ? true : never = true;
void ALL_LESSONS_PRESENT;
void ALL_HANDBOOKS_PRESENT;

/* ===================== 升级版图层命名速查表 ===================== */

export type NamingRuleCategory = "交互组件" | "图片与九宫格" | "文字与字库" | "结构与过滤";

export type NamingRuleItem = {
  id: string;
  category: NamingRuleCategory;
  pattern: string;
  example: string;
  result: string;
  engineMap: string;
  note: string;
};

export const NAMING_RULES: NamingRuleItem[] = [
  {
    id: "btn-single",
    category: "交互组件",
    pattern: "btn_<名称>",
    example: "btn_claim",
    result: "Button 单图按钮",
    engineMap: "Cocos Button / Unity Button / Godot TextureButton / UE UButton",
    note: "按下时自动带缩放反馈，并附带点击事件绑定槽位。",
  },
  {
    id: "btn-states",
    category: "交互组件",
    pattern: "btn_<名称>（图层组）",
    example: "btn_close",
    result: "Button 多状态按钮",
    engineMap: "normal / pressed / hover / disabled 自动绑定",
    note: "组内放置 normal、pressed、disabled 图层，按默认态尺寸裁切，状态切换绝不跳动。",
  },
  {
    id: "slice-uniform",
    category: "图片与九宫格",
    pattern: "sp_<名称> #<边距>",
    example: "sp_panel #24",
    result: "Sprite 九宫格（四边等距）",
    engineMap: "Cocos Sliced / Unity spriteBorder / Godot NinePatchRect / UE Box FMargin",
    note: "四边各留 24 像素保护圆角与花纹，拉宽拉高中间平滑拉伸不变形。",
  },
  {
    id: "slice-xy",
    category: "图片与九宫格",
    pattern: "sp_<名称> #<上下>,<左右>",
    example: "sp_bar #16,28",
    result: "Sprite 九宫格（分别设边距）",
    engineMap: "支持 2 值（上下,左右）或 4 值（上,右,下,左）",
    note: "适合长条状血条、进度条底框和标题横幅。",
  },
  {
    id: "merge",
    category: "图片与九宫格",
    pattern: "<名称> @merge",
    example: "card_hero @merge",
    result: "整组合并为单张 PNG",
    engineMap: "单个 Sprite / Image 节点",
    note: "把由十几层光效、装饰拼成的静态卡片合成一张图，省 DrawCall、避免碎切片。",
  },
  {
    id: "text-plain",
    category: "文字与字库",
    pattern: "（任意普通文字图层）",
    example: "txt_title",
    result: "原生 Label / Text",
    engineMap: "Cocos Label / Unity Text·TMP / Godot Label / UE UTextBlock",
    note: "字号、颜色、对齐、粗斜体、描边和阴影参数自动带入引擎。",
  },
  {
    id: "bmfont",
    category: "文字与字库",
    pattern: "fnt_<字库名> 组 + @fnt=<字库名>",
    example: "gold_num @fnt=gold",
    result: "BMFont 位图字体",
    engineMap: "自动生成 .fnt + .png 图集并绑定到文字节点",
    note: "适用于战力、金币、伤害飘字、倒计时等炫酷美术字。",
  },
  {
    id: "empty-node",
    category: "结构与过滤",
    pattern: "node_<名称>",
    example: "node_fx_slot",
    result: "纯空占位节点",
    engineMap: "仅含坐标与宽高的空 Node / RectTransform / Control",
    note: "不带渲染图片，专门预留给程序挂粒子特效、Spine 或动态列表。",
  },
  {
    id: "keep-hidden",
    category: "结构与过滤",
    pattern: "keep_<名称>",
    example: "keep_red_dot",
    result: "隐藏图层照常导出",
    engineMap: "导入引擎后默认 active/visible = false",
    note: "红点、锁定遮罩、已领取章在 PS 里藏着不挡视线，进引擎由代码按需显示。",
  },
  {
    id: "skip-ref",
    category: "结构与过滤",
    pattern: "ref_ / tmp_ / // 开头",
    example: "ref_mockup",
    result: "导出时自动跳过",
    engineMap: "不生成节点、不切图",
    note: "参考效果图、标注红线和草稿层可安心留在 PSD 中，不会污染工程。",
  },
];

/* ===================== 常见问题 ===================== */

export const LEARN_FAQ: Array<[string, string]> = [
  ["使用工作台需要登录吗？", openStudio ? "本机项目、工具箱和插件下载无需登录。云端项目和协作需要账号，云端 AI 以当前账号权限和站点配置为准。" : "封闭内测期间，访客可以查看产品演示和教学实录。登录并获得资格后，才能进入工作台、画布和工坊。PSD 解析、画布编辑和本地导出不消耗 AI 点数。"],
  ["现在具体支持哪五大引擎？插件要收费吗？", "已全部开放并实机验证：Cocos Creator 3.x（3.8.8）、Cocos Creator 2.x（2.4.15）、Unity UGUI（Unity 2021+ / 6）、Godot 4（4.7.2）与 Unreal Engine 5.3+（UE 5.8.4 UMG）。" + (openStudio ? "可直接下载引擎插件，" : "封闭内测期间，获得资格后可以下载引擎插件，") + "使用本机 MCP 工具不消耗 AI 点数。"],
  ["美术没按规范命名图层，还能直接导入吗？", "完全可以！未加前缀的普通图层默认转为图片，文字图层转为 Label，图层组转为容器。你既可以在网页画布右侧点一下改组件类型，也可以放一份 `.rules.json` 在不改 PSD 原文件的前提下补规则。"],
  ["美术改稿后重新导入，我在引擎里挂的脚本会被覆盖吗？", "不会。只要项目名和图层路径不变，再次导入只会原地增量刷新有变动的切片与文本，你在引擎里绑定的脚本、信号、蓝图 EventGraph、自定义子节点和 Prefab UUID 全部完好保留。"],
  ["线上老界面换皮会丢资源引用吗？", "不会。无损换皮只在原位置替换修改过的 PNG 文件，UUID、.meta 和 Prefab 结构保持不变；覆盖前自动备份原图，如果原图在导出后被同事修改过还会自动跳过保护。"],
  ["AI 点数如何扣除？", boot.channel === "community" ? "本站可接入独立算力服务。请在使用前向部署者确认额度、扣费和数据处理规则。" : "创作任务先扣每日点数，再扣月度点数，最后使用账号内的额外点数。异常任务退点受每日上限等规则限制，请核对任务记录。AI 对话单独按条计算。可在工作台个人资料中查看剩余额度和刷新时间。"],
  ["在本机连接 MCP 会消耗点数吗？", "本机 MCP 工具不消耗本站 AI 点数。使用外部编程助手时，模型费用和数据传输取决于你选择的客户端与服务商。"],
];

/* ===================== 查询辅助函数（供官网与工作台共用） ===================== */

export function findLesson(slug: string | undefined): LessonItem | undefined {
  if (!slug) return undefined;
  return LESSONS.find((item) => item.slug === slug);
}

export function findHandbook(slug: string | undefined): HandbookItem | undefined {
  if (!slug) return undefined;
  return HANDBOOKS.find((item) => item.slug === slug);
}

export function getModuleLessons(moduleId: LearnModuleId): LessonItem[] {
  return LESSONS.filter((item) => item.moduleId === moduleId);
}

export function getAdjacentLessons(slug: LessonSlug): { prev?: LessonItem; next?: LessonItem } {
  const index = LESSONS.findIndex((item) => item.slug === slug);
  if (index < 0) return {};
  return {
    prev: index > 0 ? LESSONS[index - 1] : undefined,
    next: index + 1 < LESSONS.length ? LESSONS[index + 1] : undefined,
  };
}

export function searchCurriculum(rawQuery: string): { lessons: LessonItem[]; handbooks: HandbookItem[] } {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return { lessons: LESSONS, handbooks: HANDBOOKS };
  const lessons = LESSONS.filter((item) =>
    `${item.code} ${item.moduleTitle} ${item.title} ${item.summary} ${item.audience} ${item.outcome}`.toLowerCase().includes(q),
  );
  const handbooks = HANDBOOKS.filter((item) =>
    `${item.badge} ${item.title} ${item.summary}`.toLowerCase().includes(q),
  );
  return { lessons, handbooks };
}
