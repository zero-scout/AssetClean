import { boot, openStudio } from "./state/boot";

type Feature = {
  tool: "game" | "terrain" | "skin";
  title: string;
  summary: string;
  caption: string;
  changes: { kind: "新增" | "优化" | "修复" | "实验性"; title: string; items: string[] }[];
  limits: string;
};

type Release = {
  build: string;
  date: string;
  time: string;
  label: string;
  title: string;
  features: Feature[];
};

// 按北京时间倒序排列。首条的构建号同时用于区分各账号的已读记录。
const archive: Release[] = [
  {
    build: "618cbe2",
    date: "2026-12-17",
    time: "11:07",
    label: "3D 关卡与像素地形",
    title: "3D 游戏工作台与像素地形工坊",
    features: [
      {
        tool: "game",
        title: "3D 游戏工作台",
        summary: "支持手动搭建 3D 关卡、连接自己的 AI 协作编辑，以及自动试玩、轨迹回放和同路线复测。",
        caption: "月面接力 · 自动试玩收集了全部 5 枚晶石，10.79 秒抵达终点。",
        changes: [
          {
            kind: "实验性", title: "观看 AI 搭建与试玩",
            items: [
              "通过「连接 Agent」接入自己的 AI，在场景里逐步看到它放置和调整物体。选中某个平台就能要求它缩短跳跃距离，也可暂停或撤销修改。",
              "AI 逐步试玩时，点击「我来接手」可从当前位置继续这一局。外部模型可能消耗你自己账号的额度。",
            ],
          },
          {
            kind: "新增", title: "自动试玩与问题复测",
            items: [
              "点「自动试玩」即可在本机寻路，无需连接 AI。结果包含通关用时、收集数量和跌落次数，回放时可跳到具体事件。",
              "修改关卡后，用「同路线复测」重放原操作，查看首次偏离的位置。可导出试玩记录，下次载入复测。",
            ],
          },
          {
            kind: "新增", title: "关卡搭建与工程导出",
            items: [
              "从空白场景开始，或打开 .acgame 工程继续编辑。内置 66 个模型，也可导入 GLB 模型，调整位置、旋转和缩放。",
              "「快速搭建」支持收集、竞速和探索。输入「太空迷宫，收集 5 颗晶石，限时 60 秒」即可按本地预设创建关卡。",
              "保存 .acgame 可继续编辑，导出独立 HTML 可在浏览器里离线游玩。",
            ],
          },
        ],
        limits: "工作台直接打开 .acgame 工程，GLB 仅导入模型。外部 HTML 游戏需用本机连接器分步试玩。暂不支持上传 EXE 或 APK 直接测试。",
      },
      {
        tool: "terrain",
        title: "像素地形工坊",
        summary: "新增双网格地形绘制、贴图替换和角色试走，可向 Tiled、Cocos Creator、Godot 和 Unity 导出地图。",
        caption: "溪谷地图 · 双网格拼接河岸，切到「试走」查看角色经过不同地形的效果。",
        changes: [
          {
            kind: "新增", title: "绘制地形与替换纹理",
            items: [
              "可绘制草地、沙路、水面、石板和雪地。切换普通方格与双网格，查看河岸和道路如何拼接。",
              "支持取样、填充、撤销与重做。地图宽高各为 4 至 96 格，每格可选 16、32 或 64 像素。",
              "拖入不透明的 PNG、JPEG 或 WebP 图片即可替换纹理，预览平铺接缝。",
            ],
          },
          {
            kind: "新增", title: "角色试走与地图交付",
            items: [
              "点击目的地，或用方向键、WASD 控制角色，预览水波、草丛摆动和雪地脚印。",
              "可导出 Tiled / Cocos Creator 使用的 TMX、Godot 4.3+ 场景或 Unity 6 Tilemap 地图包。从编辑器进入时，还能将地图作为 PNG 放回画布。",
            ],
          },
        ],
        limits: "试走只预览画面效果，不检查碰撞或寻路。若要保留可编辑的地形，请另外导出工程。",
      },
    ],
  },
  {
    build: "c5e44d2",
    date: "2026-12-17",
    time: "09:40",
    label: "换皮工坊",
    title: "换皮工坊与工程回流",
    features: [
      {
        tool: "skin",
        title: "换皮工坊",
        summary: "新增星港大厅和商城示例，支持整套换肤、单张替换、图片目录导入和换皮工程 ZIP 重开。",
        caption: "星港商城 · 切换至「冰川星港」后，右侧可对比药剂图标的原图与新图。",
        changes: [
          {
            kind: "新增", title: "直接体验整套换皮",
            items: [
              "打开星港大厅或商城，在「晨曦星港」和「冰川星港」之间切换。无需安装 Cocos Creator，切换预设和本地换图不消耗 AI 点数。",
              "从节点树选中单个控件，即可替换贴图、对比原图或恢复。多个节点使用同一张图时，可先查看受影响的节点。",
            ],
          },
          {
            kind: "新增", title: "从贴图目录到可编辑工程",
            items: [
              "拖入自己的图片文件夹即可进入贴图模式。由代码动态创建界面的项目，也能先整理和替换图片。",
              "下载「换皮工程包」保存本次修改，下次把 ZIP 拖回工坊继续编辑。",
            ],
          },
          {
            kind: "优化", title: "Cocos Creator 项目回流",
            items: [
              "需要保留原工程结构时，用配套插件导出含 template.json 和 images 的目录，完成换图后再通过插件写回。",
              "运行时界面可用 Creator 预览快照对照。普通贴图目录无法还原脚本生成的布局。",
            ],
          },
        ],
        limits: "预览快照不能原位写回。要更新真实 Prefab，请使用配套插件导出的换皮目录。",
      },
    ],
  },
];

export const workshopReleases: Release[] = openStudio ? [{
  build: boot.channel === "community" ? "community-17" : "public-beta-17",
  date: "2026-12-24",
  time: "18:10",
  label: "本地工作台与单图换皮",
  title: "打开工作台即可创作",
  features: [{
    tool: "skin",
    title: "换皮工坊",
    summary: "拖入贴图目录或引擎导出的换皮包，先对比替换效果，再导出修改过的文件。",
    caption: "换皮工坊 · 检查原图、替换图和导出目录。",
    changes: [
      { kind: "优化", title: "本地项目免登录", items: [
        "直接创建项目、导入 PSD 或贴图、编辑并导出。登录后可把项目上传到云端，与其他账号协作。",
        "运行时创建的界面可以先试贴图目录模式。需要查看界面布局时，再使用引擎插件采集运行快照。",
      ] },
      { kind: "新增", title: "单张贴图换肤", items: [
        "选择一张贴图，先预览新图再应用。已经手动修改的贴图不会被较晚返回的结果直接覆盖。",
        boot.channel === "community" ? "本地替换可直接使用，云端生图需要部署方接入。"
          : "云端任务按账号开放，提交前请查看可用额度。原账号的云端项目和历史记录可以继续使用。",
      ] },
    ],
    limits: "本地项目保存在当前浏览器。更换设备或清理缓存前，请导出备份或确认云端同步已完成。",
  }],
}, ...archive] : archive;
