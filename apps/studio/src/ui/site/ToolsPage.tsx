import { Icon, type IconName } from "../Icon";
import { ToolTabsDemo } from "./demos-more";
import { Cta, Intro, PageHero } from "./layout";
import { type PageProps } from "./page-parts";
import { TerrainShowcase } from "./TerrainShowcase";

/* ==========================================================================
   工具箱：地形试画与三组常用工具
   ========================================================================== */

const TOOL_GROUPS: Array<{ title: string; lead: string; items: Array<{ icon: IconName; title: string; body: string; tag?: string }> }> = [
  {
    title: "图像与动效制作（4 项）",
    lead: "图标去背、序列帧抽帧、像素技能特效与程序化游戏音效，全在本地浏览器实时运算。",
    items: [
      { icon: "image", title: "去背抠图（纯色 / 黑底）", body: "纯色底图标与黑底技能光效一键出透明 PNG，支持批量打包。", tag: "本地免费" },
      { icon: "film", title: "序列帧工坊 FramesStudio", body: "视频与雪碧图精准抽帧、绿幕去背并打包多引擎图集 + plist。", tag: "本地免费" },
      { icon: "sparkle", title: "像素技能特效节点工坊", body: "4 层节点实时烘焙 128×128 像素动画与同步 DSP 音效，直出五大引擎。", tag: "本地免费" },
      { icon: "play", title: "32+ 预设音效库", body: "覆盖技能、打击、魔法、复古与 UI 交互，支持变调变速与 WAV 导出。", tag: "本地免费" },
    ],
  },
  {
    title: "UI 工程与打包优化（4 项）",
    lead: "美术字库、图集合批、九宫格测距与资源瘦身，出图前一站搞定。",
    items: [
      { icon: "font", title: "位图字体生成器", body: "拖入单字 PNG 切片自动拼合标准 BMFont（.fnt + .png）字库。", tag: "本地免费" },
      { icon: "assets", title: "图集打包", body: "将零散小图标自动打包成整图与 .plist 坐标文件，大幅降 DrawCall。", tag: "本地免费" },
      { icon: "slice", title: "九宫格自动识别", body: "智能测算底板圆角与可拉伸区域，直接给出准确的 #边距参数。", tag: "本地免费" },
      { icon: "download", title: "图片批量压缩", body: "一键批量转 WebP 瘦身；体积反增的图片会自动保留原图。", tag: "本地免费" },
    ],
  },
  {
    title: "效率与项目规范（4 项）",
    lead: "批量改名、多语言本地化表格与 AI 风格/音色预设库，团队协作不跑偏。",
    items: [
      { icon: "text", title: "批量重命名图层", body: "按规则批量补全 btn_、sp_、ref_ 前缀，预览清单确认再生效。", tag: "本地免费" },
      { icon: "globe", title: "多语言文本表", body: "一键导出界面全部文案为 CSV / JSON，翻译校对后原位导回。", tag: "本地免费" },
      { icon: "layers", title: "UI 风格预设库", body: "保存项目标准色板与画风词，在 AI 生图和换皮面板一键套用。", tag: "本地免费" },
      { icon: "headset", title: "音频音色预设库", body: "沉淀角色声线与音效风格描述，在 AI 声音面板随时一键复用。", tag: "本地免费" },
    ],
  },
];

export function ToolsPage({ onEnter, go }: PageProps) {
  return (
    <>
      <PageHero
        badge="浏览器本地处理"
        title="游戏素材"
        accent="本地工具箱"
        body="用 13 项工具绘制地形、处理图标、序列帧、像素特效、音效、字库和图集。"
      />

      <TerrainShowcase />
      <div className="page-demo narrow"><ToolTabsDemo /></div>

      {TOOL_GROUPS.map((group) => (
        <section key={group.title} className="v3-section">
          <Intro title={group.title} body={group.lead} />
          <div className="tool-group-grid">
            {group.items.map((item) => (
              <div key={item.title} className="mini-card">
                <span className="mini-icon"><Icon name={item.icon} size={17} /></span>
                <strong>{item.title}</strong>
                <span>{item.body}</span>
              </div>
            ))}
          </div>
        </section>
      ))}

      <Cta
        title="在工作台打开"
        accent="本地工具箱"
        body="按 Ctrl+K 搜索工具，可将处理好的图标、字库、特效和音效加入当前项目。"
        onEnter={onEnter}
        secondary={<button type="button" className="btn btn-ghost btn-lg cu-pill-btn" onClick={() => go("learn", "l21-local-toolbox-12")}><Icon name="book" size={17} />看工具箱速览课</button>}
      />
    </>
  );
}
