export const VFX_SIZE = 128;

export type SkillArchetype =
  | "dimensional-slash"
  | "heavy-cleave"
  | "energy-beam"
  | "meteor-impact"
  | "cyclone-flurry"
  | "arcane-circle"
  | "thunder-thrust"
  | "aegis-burst";

export type TraitId = "afterimage" | "glitch" | "hitstop" | "starburst";
export type ElementId = "fire" | "ice" | "lightning" | "dark";

export type Rgb = [number, number, number];

export interface SkillPalette {
  core: Rgb;
  mid: Rgb;
  edge: Rgb;
  accent: Rgb;
}

export interface SkillTimelinePhase {
  kind: "charge" | "strike" | "burst";
  durationMs: number;
}

export interface SkillBodyRecipe {
  name: string;
  description?: string;
  timeline?: SkillTimelinePhase[];
  archetype: SkillArchetype;
  frameCount: number;
  fps: number;
  impactFrame: number;
  seed: number;
  palette: SkillPalette;
  dryPresetId: string;
  dryDescription: string;
  sfxPrompt: string;
  source: "local" | "ai" | "imported";
}

export interface TraitDef {
  id: TraitId;
  name: string;
  shortName: string;
  color: string;
  visualDesc: string;
  dspDesc: string;
}

export interface ElementDef {
  id: ElementId;
  name: string;
  symbol: string;
  color: string;
  secondaryColor: string;
  rgb: Rgb;
  accentRgb: Rgb;
  visualDesc: string;
  audioPackDesc: string;
}

export interface TraitNodeState {
  id: TraitId;
  generated: boolean;
  enabled: boolean;
  intensity: number; // 0.2 .. 1.0
  connectedToBody: boolean;
  injectedElement: ElementId | null;
  x: number;
  y: number;
}

export interface ElementNodeState {
  id: ElementId;
  intensity: number; // 0.2 .. 1.0
  x: number;
  y: number;
}

export interface BodyNodePosition {
  x: number;
  y: number;
}

export interface ForgeGraphState {
  bodyPos: BodyNodePosition;
  traits: Record<TraitId, TraitNodeState>;
  elements: Record<ElementId, ElementNodeState>;
}

export interface GraphEdge {
  id: string;
  kind: "trait-to-body" | "element-to-trait";
  fromId: string;
  toId: string;
  color: string;
  secondaryColor?: string;
}

export type ConnectionValidation =
  | { valid: true }
  | {
      valid: false;
      code: "element_cannot_connect_body" | "trait_not_generated" | "invalid_port" | "duplicate";
      reason: string;
    };

export interface DspStepReport {
  layer: "dry" | "trait" | "element-trait";
  id: string;
  title: string;
  badge: string;
  color: string;
  secondaryColor?: string;
  visualSummary: string;
  dspSummary: string;
  elementId?: ElementId;
}

export interface BakeMetrics {
  visualMs: number;
  audioMs: number;
  totalMs: number;
  activeTraitCount: number;
  activeElementCount: number;
  dryFingerprintBefore: string;
  dryFingerprintAfter: string;
  dryUnchanged: boolean;
  frameCount: number;
  pixelOps: number;
}

export const TRAIT_ORDER: readonly TraitId[] = ["afterimage", "glitch", "hitstop", "starburst"];
export const ELEMENT_ORDER: readonly ElementId[] = ["fire", "ice", "lightning", "dark"];

export const TRAIT_DEFS: Record<TraitId, TraitDef> = {
  afterimage: {
    id: "afterimage",
    name: "残影拖尾",
    shortName: "残影",
    color: "#38bdf8",
    visualDesc: "点阵残影粒子 + 3 帧历史拖尾衰减队列",
    dspDesc: "多抽头立体声残影延迟回声（5-Tap Ping-Pong Delay + 渐进低通）",
  },
  glitch: {
    id: "glitch",
    name: "空间故障撕裂",
    shortName: "故障",
    color: "#e879f9",
    visualDesc: "像素横向切片错位 + RGB 色差撕裂 + 扫描空洞",
    dspDesc: "微切片卡顿（18~35ms Stutter）+ 降采样与位深压碎（Bitcrusher）",
  },
  hitstop: {
    id: "hitstop",
    name: "黑白冲击帧",
    shortName: "冲击帧",
    color: "#64748b",
    visualDesc: "高反差黑白闪帧 + 放射状速度线 + 命中瞬震",
    dspDesc: "撞击前 90ms 真空抽空（Vacuum Duck）+ 超低频重锤（Sub-Bass Drop）",
  },
  starburst: {
    id: "starburst",
    name: "极光星芒",
    shortName: "星芒",
    color: "#fbbf24",
    visualDesc: "炽白核心提亮 + 像素级十字星芒闪点 + 极光晕边",
    dspDesc: "高频金属清鸣（Modal Bells）+ 星辉泛音叠加（Harmonic Shimmer）",
  },
};

export const ELEMENT_DEFS: Record<ElementId, ElementDef> = {
  fire: {
    id: "fire",
    name: "火元素",
    symbol: "火",
    color: "#ff6b35",
    secondaryColor: "#fde047",
    rgb: [255, 110, 42],
    accentRgb: [255, 224, 112],
    visualDesc: "炽焰过载 + 火星爆裂 + 向上热浮力漂移",
    audioPackDesc: "炽焰声学包：暖管饱和过载 + 火星爆燃噼啪 + 低频热浪",
  },
  ice: {
    id: "ice",
    name: "冰元素",
    symbol: "冰",
    color: "#38bdf8",
    secondaryColor: "#e0f2fe",
    rgb: [72, 204, 255],
    accentRgb: [224, 246, 255],
    visualDesc: "寒霜结晶 + 冰棱碎屑 + 冷雾缓慢沉降",
    audioPackDesc: "寒霜声学包：高频晶铃谐振 + 清脆碎冰颗粒 + 冷冽滤波",
  },
  lightning: {
    id: "lightning",
    name: "雷元素",
    symbol: "雷",
    color: "#a855f7",
    secondaryColor: "#67e8f9",
    rgb: [176, 102, 255],
    accentRgb: [165, 243, 252],
    visualDesc: "高压电弧分支 + 瞬态锯齿闪跳 + 紫蓝电晕",
    audioPackDesc: "雷电声学包：环调电弧嗡鸣 + 高压静电火花脉冲",
  },
  dark: {
    id: "dark",
    name: "暗元素",
    symbol: "暗",
    color: "#7c3aed",
    secondaryColor: "#c084fc",
    rgb: [124, 58, 237],
    accentRgb: [216, 180, 254],
    visualDesc: "虚空噬影 + 向心引力坍缩 + 暗紫蚀边",
    audioPackDesc: "虚空声学包：次谐波降调暗涌 + 反向吸气引力塌陷",
  },
};
