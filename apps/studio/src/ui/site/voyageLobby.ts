import type { IconName } from "../Icon";

// 同一份大厅节点供首页和 Studio 使用。坐标与 templates.ts 的大厅工程对齐。
function layer<Id extends string>(
  id: Id, tag: string, kindLabel: string, icon: IconName,
  x: number, y: number, w: number, h: number, engineComp: string, spec: string,
) {
  return {
    id, name: id, tag, kindLabel, icon, rect: { x, y, w, h }, engineComp, spec,
    tone: id === "btn_start" ? "blue" : "muted",
    boxLabel: id + " · " + tag, tagBelow: y < 110,
    box: { left: x / 19.2 + "%", top: y / 10.8 + "%", width: w / 19.2 + "%", height: h / 10.8 + "%" },
  };
}

export const lobbyLayers = [
  layer("btn_start", "Button", "按钮", "button", 1274, 890, 609, 139, "Button + Sprite", "开始冒险按钮保留按下、悬停和禁用三种状态图。"),
  layer("chest", "Sprite", "图像", "image", 748, 742, 244, 244, "Sprite", "宝箱使用独立透明贴图，可以单独移动或替换。"),
  layer("coin_value", "Label", "文本", "font", 1229, 26, 132, 60, "Label", "金币数值保留可编辑文本，图标和数字分别导出。"),
  layer("nav_bag", "Group", "分组", "layers", 214, 910, 155, 146, "Node + Sprite + Label", "背包入口保留图标与文字两个子节点。"),
] as const;
