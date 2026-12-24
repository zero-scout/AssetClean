import { useState } from "react";
import { Icon, type IconName } from "../ui/Icon";
import type { CommandId } from "./commands";
import { Dialog } from "./Dialogs";
import { ToolPanel, type ToolContext } from "./toolPanels";
import "./shell.css";

/* ==========================================================================
   工具箱：每个工具一个对话框，都在浏览器里处理（toolPanels.tsx）
   ========================================================================== */

type ToolConfig = { icon: IconName; title: string; lead: string };

export const TOOL_CONFIGS: Partial<Record<CommandId, ToolConfig>> = {
  "tool.terrain": { icon: "terrain", title: "像素地形工坊", lead: "画河岸和小路，试走后导出地图和图集。" },
  "tool.matting": { icon: "image", title: "抠图去背", lead: "纯色背景或黑底光效一键转透明 PNG，本机离线处理。" },
  "tool.video2frames": { icon: "film", title: "序列帧工坊", lead: "雪碧图切分、视频抽帧或 AI 帧动画，可预览并直接入库。" },
  "tool.skillVfx": { icon: "sparkle", title: "技能特效工坊", lead: "实时烘焙 128×128 像素动画与同步 DSP 合成音效。" },
  "tool.sfxLibrary": { icon: "play", title: "预设音效库", lead: "32+ 程序化游戏音效，支持变调变速、试听与 WAV 导出。" },
  "tool.bmfont": { icon: "font", title: "位图字体生成器", lead: "拖入单字 PNG，自动拼合标准 BMFont（.fnt + .png）。" },
  "tool.atlas": { icon: "assets", title: "图集打包", lead: "多张小图自动合批成整图与 .plist，降低 DrawCall。" },
  "tool.nineSlice": { icon: "slice", title: "九宫格识别", lead: "自动测算底板圆角拉伸边距，直接生成 #边距后缀。" },
  "tool.compress": { icon: "download", title: "图片压缩", lead: "批量转 WebP / JPEG 瘦身，体积反增时自动保留原图。" },
  "tool.rename": { icon: "text", title: "批量改图层名", lead: "按规则批量补全 btn_ / sp_ 前缀，节点 ID 不变。" },
  "tool.i18n": { icon: "globe", title: "多语言文本表", lead: "导出 CSV / JSON 翻译后再按节点 ID 精准回填。" },
  "tool.stylePresets": { icon: "sparkle", title: "风格预设库", lead: "保存配色与边框风格，在 AI 生图与换皮中一键复用。" },
  "tool.voicePresets": { icon: "play", title: "音色预设库", lead: "沉淀角色与音效声线描述，在 AI 声音面板一键复用。" },
};

export function ToolDialog({ id, onClose, context = {} }: { id: CommandId; onClose: () => void; context?: ToolContext }) {
  const config = TOOL_CONFIGS[id]!;
  return (
    <Dialog allowCommands title={config.title} icon={config.icon} onClose={onClose} width={600}>
      <p className="tool-lead">{config.lead}</p>
      <div className="tool-body"><ToolPanel id={id} ctx={{ ...context, onClose }} /></div>
    </Dialog>
  );
}

/* ==========================================================================
   插件管理
   ========================================================================== */

const PLUGINS: Array<{ name: string; desc: string; icon: IconName; version: string; state: "builtin" | "download"; downloadUrl?: string }> = [
  { name: "PSD / PSB 导入", desc: "按图层名生成节点，九宫格、位图字体、按钮状态图", icon: "upload", version: "1.2", state: "builtin" },
  { name: "Cocos Creator 3.x 导入 / 导出 + MCP", desc: "项目包 ↔ Cocos 3.x Prefab，增量重导保留修改，支持换皮与 MCP", icon: "cube", version: "1.2", state: "builtin" },
  { name: "Cocos Creator 2.x 导入 / 导出 + MCP", desc: "支持 2.4 Prefab 与 .meta，增量保留脚本与子节点，含 MCP", icon: "cube", version: "0.5", state: "builtin" },
  { name: "Unity UGUI 导入 / 导出 + MCP", desc: "生成 UGUI .prefab 与 Sprite 九宫格 .meta，支持 TMP 与 MCP", icon: "cube", version: "0.5", state: "builtin" },
  { name: "Godot 4 导入 / 导出 + MCP", desc: "生成 Control / NinePatchRect .tscn 场景，保留脚本与信号，含 MCP", icon: "cube", version: "0.5", state: "builtin" },
  { name: "Unreal Engine (UMG) 导入 / 导出 + MCP", desc: "生成 UE 5.3+ UMG WidgetBlueprint、归一化九宫格、增量保留蓝图事件与 8 工具 MCP", icon: "cube", version: "0.5", state: "builtin" },
  { name: "换皮回流", desc: "导出换皮文件夹、网页换图、无损写回原图", icon: "swap", version: "1.0", state: "builtin" },
  { name: "FairyGUI 导入 / 导出", desc: "支持 FairyGUI .zip 包与组件 .xml 互转（九宫格、按钮多态与文本样式）", icon: "swap", version: "0.5", state: "builtin" },
  { name: "Figma 导入", desc: "支持 Figma .svg / .json / .zip 离线导入及链接在线拉取", icon: "upload", version: "0.5", state: "builtin" },
  { name: "风格预设库", desc: "保存配色、字体与风格描述，在 AI 生图和换皮面板直接套用", icon: "sparkle", version: "0.5", state: "builtin" },
  { name: "Photoshop PSD 导出", desc: "把画布导回分层 PSD（含图层组、九宫格后缀、按钮多态与文本样式）", icon: "image", version: "0.5", state: "builtin" },
  // 官方原生引擎扩展下载包
  { name: "Cocos Creator 3.8 原生扩展", desc: "一键导入项目包、增量重导、换皮回流与 8 个本机 MCP 工具", icon: "cube", version: "1.2", state: "download", downloadUrl: "/downloads/assetclean-cocos3x-plugin.zip" },
  { name: "Cocos Creator 2.4 原生扩展", desc: "生成 2.4 Prefab 与 .meta，支持增量重导、换皮与 MCP", icon: "cube", version: "0.5", state: "download", downloadUrl: "/downloads/assetclean-cocos2x-plugin.zip" },
  { name: "Unity UGUI 原生扩展 (2021.3+ / 6)", desc: "导入生成 UGUI Prefab 与 Sprite 九宫格 .meta，支持 TMP 与 MCP", icon: "cube", version: "0.5", state: "download", downloadUrl: "/downloads/assetclean-unity-plugin.zip" },
  { name: "Godot 4 原生插件 (addons/assetclean_ui)", desc: "导入生成 .tscn 场景、NinePatchRect 九宫格，保留脚本信号与 MCP", icon: "cube", version: "0.5", state: "download", downloadUrl: "/downloads/assetclean-godot4-plugin.zip" },
  { name: "Unreal Engine 5.3+ UMG 原生插件", desc: "生成原生 UWidgetBlueprint 与归一化九宫格，保留蓝图事件与 MCP", icon: "cube", version: "0.5", state: "download", downloadUrl: "/downloads/assetclean-unreal-plugin.zip" },
];

export function PluginDialog({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<"installed" | "market">("installed");
  const list = PLUGINS.filter((plugin) => (tab === "installed" ? plugin.state === "builtin" : plugin.state === "download"));
  return (
    <Dialog title="插件管理" icon="plug" onClose={onClose} width={640}>
      <div className="segmented plugin-tabs">
        <button className={tab === "installed" ? "on" : ""} onClick={() => setTab("installed")}>已内置（网页端）</button>
        <button className={tab === "market" ? "on" : ""} onClick={() => setTab("market")}>引擎扩展下载</button>
      </div>
      <div className="plugin-list">
        {list.map((plugin) => (
          <div key={plugin.name} className="plugin-row">
            <span className="cap-icon"><Icon name={plugin.icon} size={17} /></span>
            <div className="plugin-text"><strong>{plugin.name}</strong><span>{plugin.desc}</span></div>
            {plugin.state === "builtin" ? (
              <>
                <span className="chip">v{plugin.version}</span>
                <span className="plugin-on"><Icon name="check" size={13} />已启用</span>
              </>
            ) : (
              <>
                <span className="chip">v{plugin.version}</span>
                <a className="btn btn-primary btn-sm" href={plugin.downloadUrl} download>
                  <Icon name="download" size={13} />下载扩展
                </a>
              </>
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
