export const STUDIO_TOOLS = ["terrain", "vfx", "frames", "skin", "sfx"] as const;
export type StudioTool = typeof STUDIO_TOOLS[number];

export const STUDIO_TITLES: Record<StudioTool, string> = {
  terrain: "像素地形工坊",
  vfx: "技能特效工坊",
  frames: "序列帧工坊",
  skin: "换皮工坊",
  sfx: "预设音效库",
};
