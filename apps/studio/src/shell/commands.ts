import type { IconName } from "../ui/Icon";
import type { TargetEngineMeta } from "./prefs";

/**
 * 全部功能的登记表：菜单、工具条下拉、命令面板都从这里取。
 * 做好一个功能 = 在编辑器的 handlers 里给它的 id 接上处理函数；没接的按钮先摆着，点了不响应，
 * 命令面板（Ctrl+K）里标“待做”。
 */
export type CommandDef = { label: string; icon?: IconName; shortcut?: string; hint?: string };

export const COMMANDS = {
  // 文件
  "file.new": { label: "新建项目…", icon: "plus", shortcut: "Alt+N", hint: "创建空白项目" },
  "file.newScene": { label: "新建场景", icon: "scene", hint: "一个项目里放多个界面" },
  "insert.rect": { label: "矩形", icon: "shape", shortcut: "R", hint: "生成一张圆角矩形图，导入后是 Sprite" },
  "insert.ellipse": { label: "椭圆", icon: "ellipse", shortcut: "O", hint: "生成一张椭圆图，导入后是 Sprite" },
  "file.open": { label: "打开项目…", icon: "folder", shortcut: "Ctrl+O", hint: "回到工作台选项目" },
  "file.save": { label: "保存", shortcut: "Ctrl+S", hint: "保存到本机（浏览器里）" },
  "file.saveAs": { label: "另存为副本", shortcut: "Ctrl+Shift+S" },
  "file.autosave": { label: "自动保存到本机" },
  "file.importPsd": { label: "导入 PSD / PNG…", icon: "upload" },
  "file.openSkin": { label: "打开换皮工坊…", icon: "swap" },
  "file.importPackage": { label: "导入项目包（.zip）…", icon: "download" },
  "file.exportCocos3": { label: "导出 Cocos 3.x 项目包", icon: "cube", shortcut: "Ctrl+Shift+E" },
  "file.home": { label: "回到工作台", icon: "home" },
  "file.share": { label: "共享…", icon: "share" },
  "file.history": { label: "历史版本…", icon: "clock", hint: "云端项目每次保存留一版，可以退回" },
  "file.importCode": { label: "导入代码…", shortcut: "Ctrl+Shift+K" },
  "project.sample": { label: "载入《星港七日签到》示例项目", icon: "folder", hint: "打开内置完整示例" },
  "nav.dashboard": { label: "跳转：工作台首页", icon: "home" },
  "nav.local": { label: "跳转：本地项目", icon: "folder" },
  "nav.cloud": { label: "跳转：云端项目", icon: "cloud" },
  "nav.shared": { label: "跳转：协作项目", icon: "share" },
  "nav.tools": { label: "跳转：工具箱", icon: "settings" },
  "nav.ai": { label: "跳转：AI 创作", icon: "sparkle" },
  "nav.templates": { label: "跳转：项目模板", icon: "layers" },
  "nav.learn": { label: "跳转：教学中心", icon: "info" },
  "nav.settings": { label: "跳转：设置", icon: "settings" },
  "workbench.terrain": { label: "打开：像素地形工坊", icon: "terrain", hint: "无缝纹理 · 双网格地图 · Tiled" },
  "workbench.vfx": { label: "打开：技能特效工坊", icon: "sparkle" },
  "workbench.frames": { label: "打开：序列帧工坊", icon: "film" },
  "workbench.skin": { label: "打开换皮工坊", icon: "swap" },
  "workbench.sfx": { label: "打开：预设音效库", icon: "play" },
  "learn.replay": { label: "重播新手引导", icon: "info" },

  // 编辑
  "edit.undo": { label: "撤销", icon: "undo", shortcut: "Ctrl+Z" },
  "edit.redo": { label: "重做", icon: "redo", shortcut: "Ctrl+Shift+Z" },
  "edit.copy": { label: "复制", icon: "copy", shortcut: "Ctrl+C" },
  "edit.paste": { label: "粘贴", shortcut: "Ctrl+V" },
  "edit.duplicate": { label: "创建副本", shortcut: "Ctrl+D" },
  "edit.delete": { label: "删除", icon: "trash", shortcut: "Delete" },
  "edit.selectAll": { label: "全选", shortcut: "Ctrl+A" },
  "edit.find": { label: "查找图层", shortcut: "Ctrl+F" },

  // 对象
  "object.group": { label: "编组", shortcut: "Ctrl+G" },
  "object.ungroup": { label: "取消编组", shortcut: "Ctrl+Shift+G" },
  "object.component": { label: "创建组件", shortcut: "Ctrl+Alt+K" },
  "object.detach": { label: "分离组件实例" },
  "object.bringFront": { label: "移到最前", shortcut: "]" },
  "object.sendBack": { label: "移到最后", shortcut: "[" },
  "object.lock": { label: "锁定 / 解锁", icon: "lock", shortcut: "Ctrl+Shift+L" },
  "object.toggleVisible": { label: "显示 / 隐藏", icon: "eye", shortcut: "Ctrl+Shift+H" },
  "object.alignLeft": { label: "左对齐", icon: "alignLeft" },
  "object.alignCenter": { label: "水平居中", icon: "alignCenter" },
  "object.alignRight": { label: "右对齐", icon: "alignRight" },
  "object.alignTop": { label: "顶对齐", icon: "alignTop" },
  "object.alignMiddle": { label: "垂直居中", icon: "alignMiddle" },
  "object.alignBottom": { label: "底对齐", icon: "alignBottom" },
  "object.distributeH": { label: "水平等距分布", icon: "distributeH" },
  "object.distributeV": { label: "垂直等距分布", icon: "distributeV" },

  // 视图
  "view.fit": { label: "缩放至适合", icon: "fit", shortcut: "Shift+1" },
  "view.actual": { label: "实际大小", shortcut: "Shift+0" },
  "view.zoomIn": { label: "放大", icon: "zoomIn", shortcut: "Ctrl+=" },
  "view.zoomOut": { label: "缩小", icon: "zoomOut", shortcut: "Ctrl+-" },
  "view.rulers": { label: "标尺", icon: "ruler", shortcut: "Shift+R" },
  "view.pixelGrid": { label: "像素网格" },
  "view.snapPixel": { label: "对齐像素网格" },
  "view.dots": { label: "背景点阵" },
  "view.layers": { label: "图层面板", icon: "layers" },
  "view.assets": { label: "资源面板", icon: "assets" },
  "view.ai": { label: "AI 助手", icon: "sparkle" },
  "view.theme": { label: "切换深色 / 浅色", icon: "moon" },
  "view.language": { label: "语言" },
  "view.palette": { label: "命令面板", icon: "search", shortcut: "Ctrl+K" },
  "view.shortcuts": { label: "快捷键", shortcut: "Ctrl+/" },
  "view.notes": { label: "笔记", icon: "note" },
  "view.profiler": { label: "性能分析器" },
  "view.resetPanels": { label: "还原所有面板" },

  // 插件：各引擎导入导出
  "plugin.manage": { label: "插件管理" },
  "import.cocos3": { label: "从 Cocos Creator 3.x 导入 Prefab", icon: "cube" },
  "import.cocos2": { label: "从 Cocos Creator 2.x 导入", icon: "cube" },
  "import.unity": { label: "从 Unity UGUI 导入", icon: "cube" },
  "import.godot": { label: "从 Godot 4.x 导入", icon: "cube" },
  "import.unreal": { label: "从 Unreal Engine (UMG) 导入", icon: "cube" },
  "import.fairygui": { label: "从 FairyGUI 导入", icon: "cube" },
  "import.figma": { label: "从 Figma 导入", icon: "cube" },
  "export.cocos2": { label: "导出到 Cocos Creator 2.x", icon: "cube" },
  "export.unity": { label: "导出到 Unity UGUI", icon: "cube" },
  "export.godot": { label: "导出到 Godot 4.x", icon: "cube" },
  "export.unreal": { label: "导出到 Unreal Engine (UMG)", icon: "cube" },
  "export.fairygui": { label: "导出到 FairyGUI", icon: "cube" },
  "export.psd": { label: "导出为 Photoshop PSD", icon: "image" },
  "export.png": { label: "导出切图（PNG）", icon: "image" },

  // 工具箱
  "tool.terrain": { label: "像素地形工坊", icon: "terrain", hint: "画河岸、铺路并导出地图" },
  "tool.matting": { label: "抠图去背", icon: "image", hint: "纯色/黑底一键出透明 PNG" },
  "tool.video2frames": { label: "序列帧工坊", icon: "film", hint: "视频拆帧 · 雪碧图切分" },
  "tool.skillVfx": { label: "技能特效工坊", icon: "sparkle", hint: "128×128 像素特效与音效" },
  "tool.sfxLibrary": { label: "预设音效库", icon: "play", hint: "32+ 干声调音与 WAV 导出" },
  "tool.bmfont": { label: "位图字体", icon: "font", hint: "单字 PNG 自动拼 .fnt" },
  "tool.atlas": { label: "图集打包", icon: "assets", hint: "多图合图集 + .plist" },
  "tool.nineSlice": { label: "九宫格识别", icon: "slice", hint: "自动测算 #边距参数" },
  "tool.compress": { label: "图片压缩", icon: "download", hint: "批量转 WebP / JPEG 瘦身" },
  "tool.rename": { label: "批量重命名", icon: "text", hint: "按规则补 btn_ / sp_ 前缀" },
  "tool.i18n": { label: "多语言文本表", icon: "globe", hint: "CSV / JSON 双向导文本" },
  "tool.stylePresets": { label: "风格预设库", icon: "sparkle", hint: "固定全套配色与画风" },
  "tool.voicePresets": { label: "音色预设库", icon: "play", hint: "统一配音与音效音色" },

  // AIGC
  "ai.image": { label: "AI 生图", icon: "sparkle", shortcut: "I", hint: "按提示词生成图片，可加参考图、选比例和数量" },
  "ai.split": { label: "AI 拆分图层", icon: "layers", hint: "把效果图按元素裁成图片图层，位置不变" },
  "ai.reskin": { label: "AI 换皮", icon: "swap", hint: "按一个风格重绘界面里的图片，布局不变" },
  "ai.translate": { label: "AI 翻译", icon: "globe", hint: "翻译界面文字，存进文本表，可预览、可导出" },
  "ai.matting": { label: "AI 抠图", icon: "image", hint: "分离主体与背景，输出透明 PNG" },
  "ai.upscale": { label: "AI 高清放大", icon: "zoomIn", hint: "按可用倍率放大图片，预览后再使用" },
  "ai.audio": { label: "AI 声音", icon: "play", hint: "配音、音效（音乐暂未开通）" },
  "ai.video": { label: "AI 图生视频与提示词", icon: "film", shortcut: "J", hint: "生成视频或准备首帧与提示词，送入序列帧工坊拆帧" },
  "ai.3d": { label: "AI 3D", icon: "cube", shortcut: "K", hint: "单图生成模型，或用本地 GLB 导出透明图标和八方向图集" },
  "ai.quick": { label: "AI 快捷功能", icon: "zap", shortcut: "Q", hint: "去背景、换配色、生成按钮三态" },

  // 帮助
  "help.docs": { label: "使用说明" },
  "help.psdRules": { label: "图层命名规范" },
  "help.mcp": { label: "连接 AI 助手（MCP）" },
  "help.changelog": { label: "更新日志" },
  "help.contact": { label: "联系我们" },
  "help.about": { label: "关于" },
} satisfies Record<string, CommandDef>;

export type CommandId = keyof typeof COMMANDS;
export type MenuEntry = CommandId | "-";
export type Handlers = Partial<Record<CommandId, () => void>>;
export type Checked = Partial<Record<CommandId, boolean>>;

export const MENUS: Array<{ id: string; label: string; items: MenuEntry[] }> = [
  { id: "file", label: "文件", items: ["file.new", "file.newScene", "file.open", "-", "file.save", "file.saveAs", "file.autosave", "-", "file.importPsd", "file.openSkin", "file.importPackage", "file.importCode", "-", "file.exportCocos3", "file.share", "file.history", "-", "file.home"] },
  { id: "edit", label: "编辑", items: ["edit.undo", "edit.redo", "-", "edit.copy", "edit.paste", "edit.duplicate", "edit.delete", "-", "edit.selectAll", "edit.find"] },
  { id: "object", label: "对象", items: ["object.group", "object.ungroup", "-", "object.component", "object.detach", "-", "object.bringFront", "object.sendBack", "object.toggleVisible", "-", "object.alignLeft", "object.alignCenter", "object.alignRight", "object.alignTop", "object.alignMiddle", "object.alignBottom", "object.distributeH", "object.distributeV", "-", "object.lock"] },
  { id: "view", label: "视图", items: ["view.fit", "view.actual", "view.zoomIn", "view.zoomOut", "-", "view.layers", "view.assets", "view.ai", "view.notes", "-", "view.rulers", "view.pixelGrid", "view.snapPixel", "view.dots", "-", "view.theme", "-", "view.palette", "view.shortcuts", "view.profiler", "view.resetPanels"] },
  { id: "plugins", label: "插件", items: ["plugin.manage", "-", "import.cocos3", "import.cocos2", "import.unity", "import.godot", "import.unreal", "import.fairygui", "import.figma", "-", "file.exportCocos3", "export.cocos2", "export.unity", "export.godot", "export.unreal", "export.fairygui", "export.psd", "export.png"] },
  { id: "help", label: "帮助", items: ["help.docs", "help.psdRules", "help.mcp", "-", "view.shortcuts", "help.changelog", "help.contact", "help.about"] },
];

export const IMPORT_ITEMS: MenuEntry[] = ["file.importPsd", "file.openSkin", "file.importPackage", "file.importCode", "-", "import.cocos3", "import.cocos2", "import.unity", "import.godot", "import.unreal", "import.fairygui", "import.figma"];
export const EXPORT_ITEMS: MenuEntry[] = ["file.exportCocos3", "-", "export.cocos2", "export.unity", "export.godot", "export.unreal", "export.fairygui", "export.psd", "export.png"];
export const SHAPE_ITEMS: MenuEntry[] = ["insert.rect", "insert.ellipse"];
export const TOOL_ITEMS: MenuEntry[] = ["tool.matting", "tool.video2frames", "tool.skillVfx", "tool.sfxLibrary", "tool.terrain", "-", "tool.bmfont", "tool.atlas", "tool.nineSlice", "tool.compress", "-", "tool.rename", "tool.i18n", "tool.stylePresets", "tool.voicePresets"];
export const TOOL_MENU_GROUPS: Array<{ title: string; items: CommandId[] }> = [
  { title: "图像与动效", items: ["tool.matting", "tool.video2frames", "tool.skillVfx", "tool.sfxLibrary", "tool.terrain"] },
  { title: "UI 与打包", items: ["tool.bmfont", "tool.atlas", "tool.nineSlice", "tool.compress"] },
  { title: "规范与预设", items: ["tool.rename", "tool.i18n", "tool.stylePresets", "tool.voicePresets"] },
];
export const AI_ITEMS: MenuEntry[] = ["ai.image", "ai.split", "ai.reskin", "ai.translate", "ai.matting", "ai.upscale", "-", "ai.audio", "ai.video", "ai.3d", "-", "ai.quick"];
export const ALIGN_ITEMS: CommandId[] = ["object.alignLeft", "object.alignCenter", "object.alignRight", "object.alignTop", "object.alignMiddle", "object.alignBottom"];

export const NODE_CONTEXT_ITEMS: MenuEntry[] = ["edit.copy", "edit.paste", "edit.duplicate", "edit.delete", "-", "object.bringFront", "object.sendBack", "object.toggleVisible", "-", "object.alignCenter", "object.alignMiddle", "-", "object.group", "object.ungroup", "object.component", "object.lock"];
export const CANVAS_CONTEXT_ITEMS: MenuEntry[] = ["edit.paste", "edit.undo", "edit.redo", "-", "view.fit", "view.actual", "-", "view.rulers", "view.pixelGrid", "-", "file.exportCocos3"];

export function command(id: CommandId): CommandDef {
  return COMMANDS[id];
}

export function shortcutLabel(keys: string, platform = typeof navigator === "undefined" ? "" : navigator.platform) {
  if (!/Mac|iPhone|iPad|iPod/.test(platform)) return keys;
  return keys.replace("Ctrl+Shift+", "⇧⌘").replace("Ctrl+Alt+", "⌥⌘").replace("Ctrl+", "⌘").replace("Alt+", "⌥");
}

export function commandShortcut(id: string, def: CommandDef, target: TargetEngineMeta["exportCommand"]) {
  const keys = id === target ? COMMANDS["file.exportCocos3"].shortcut : id === "file.exportCocos3" ? undefined : def.shortcut;
  return keys && shortcutLabel(keys);
}
