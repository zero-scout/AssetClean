import { createImmutableDryAudio, DEFAULT_SAMPLE_RATE, softClip, type ImmutableDryAudio } from "./wav";
import { SKILL_ARCHETYPES, timelineStageFrameCount, validTimeline } from "../vfx/recipes";
import type { SkillBodyRecipe } from "../vfx/types";

/**
 * 预设音效库（32 个开箱即用的游戏程序化音效 + 技能干声合成器 + 收藏 / 自定义保存）。
 * 全部基于确定性 PCM 合成，离线可用、零上传，可试听、调音高/速度、下载 WAV、写入项目或直接作为节点工坊干声。
 */

export type SfxCategory = "skill-dry" | "combat" | "elemental" | "retro" | "ui";

export interface SfxPresetDef {
  id: string;
  name: string;
  category: SfxCategory;
  tags: string[];
  durationSec: number;
  impactRatio: number;
  description: string;
  accentColor: string;
}

export interface SfxRenderOptions {
  pitchSemitones?: number;
  speed?: number;
  gain?: number;
  seed?: number;
  sampleRate?: number;
}

export interface CustomSfxChainTrait {
  id: "afterimage" | "glitch" | "hitstop" | "starburst";
  intensity: number;
  elementId: "fire" | "ice" | "lightning" | "dark" | null;
}

export interface CustomSfxPreset {
  id: string;
  name: string;
  basePresetId: string;
  category: SfxCategory;
  pitchSemitones: number;
  speed: number;
  description: string;
  createdAt: number;
  /** 由节点工坊保存时携带的特性 + 元素 DSP 链，试听与下载时完整重放 */
  vfxChain?: {
    seed: number;
    drySeed?: number;
    impactRatio?: number;
    timelineRecipe?: SkillBodyRecipe;
    elementIntensities?: Partial<Record<"fire" | "ice" | "lightning" | "dark", number>>;
    traits: CustomSfxChainTrait[];
  };
}

export const SFX_CATEGORIES: Array<{ id: SfxCategory; label: string }> = [
  { id: "skill-dry", label: "技能干声" },
  { id: "combat", label: "打击受击" },
  { id: "elemental", label: "元素魔法" },
  { id: "retro", label: "像素复古" },
  { id: "ui", label: "界面交互" },
];

export const SFX_PRESETS: readonly SfxPresetDef[] = [
  // ---- 技能干声（8 个，专为节点工坊主体干声骨架设计） ----
  {
    id: "dimensional-slash",
    name: "次元三连斩",
    category: "skill-dry",
    tags: ["斩击", "次元", "连斩", "空间"],
    durationSec: 1.05,
    impactRatio: 0.62,
    description: "三连破空斩 + 空间裂口重击",
    accentColor: "#60a5fa",
  },
  {
    id: "greatsword-cleave",
    name: "重剑裂空斩",
    category: "skill-dry",
    tags: ["重剑", "劈砍", "近战", "重击"],
    durationSec: 1.1,
    impactRatio: 0.56,
    description: "沉重蓄力破风 + 宽幅裂地斩击",
    accentColor: "#f59e0b",
  },
  {
    id: "charged-beam",
    name: "蓄力光束炮",
    category: "skill-dry",
    tags: ["光束", "激光", "蓄力", "科幻"],
    durationSec: 1.35,
    impactRatio: 0.44,
    description: "高频聚能爬升 + 离子释放轰鸣",
    accentColor: "#38bdf8",
  },
  {
    id: "meteor-drop",
    name: "星陨坠击",
    category: "skill-dry",
    tags: ["陨石", "砸地", "大招", "震波"],
    durationSec: 1.3,
    impactRatio: 0.52,
    description: "高空呼啸降调 + 撼地冲击波",
    accentColor: "#fb7185",
  },
  {
    id: "gale-flurry",
    name: "疾风乱舞刺",
    category: "skill-dry",
    tags: ["连刺", "疾风", "快攻", "突袭"],
    durationSec: 0.98,
    impactRatio: 0.72,
    description: "高速五连锐刺风切 + 收尾回斩",
    accentColor: "#34d399",
  },
  {
    id: "arcane-pulse",
    name: "奥术法阵脉冲",
    category: "skill-dry",
    tags: ["法阵", "魔法", "脉冲", "奥术"],
    durationSec: 1.18,
    impactRatio: 0.5,
    description: "水晶谐振展开 + 魔力扩散环波",
    accentColor: "#a78bfa",
  },
  {
    id: "shadow-blink",
    name: "瞬步闪袭",
    category: "skill-dry",
    tags: ["瞬移", "刺客", "闪现", "收刀"],
    durationSec: 0.88,
    impactRatio: 0.58,
    description: "空气瞬时抽空 + 交叉拔刀闪切",
    accentColor: "#818cf8",
  },
  {
    id: "dragon-roar",
    name: "龙息震波",
    category: "skill-dry",
    tags: ["震波", "咆哮", "护盾", "霸体"],
    durationSec: 1.25,
    impactRatio: 0.42,
    description: "低频共鸣蓄势 + 环形冲击气浪",
    accentColor: "#f97316",
  },

  // ---- 打击与受击（6 个） ----
  {
    id: "blade-hit",
    name: "利刃命中",
    category: "combat",
    tags: ["刀剑", "命中", "受击"],
    durationSec: 0.42,
    impactRatio: 0.14,
    description: "锐利切入瞬间 + 紧凑打击质感",
    accentColor: "#ef4444",
  },
  {
    id: "metal-parry",
    name: "金属格挡弹反",
    category: "combat",
    tags: ["弹反", "格挡", "打铁", "兵器"],
    durationSec: 0.72,
    impactRatio: 0.08,
    description: "双刃碰撞高亢金鸣 + 火花高频余震",
    accentColor: "#fbbf24",
  },
  {
    id: "heavy-smash",
    name: "钝器破甲重锤",
    category: "combat",
    tags: ["重锤", "破防", "钝击"],
    durationSec: 0.68,
    impactRatio: 0.16,
    description: "厚重低频下沉 + 护甲碎裂脆响",
    accentColor: "#d97757",
  },
  {
    id: "crit-break",
    name: "暴击弱点碎裂",
    category: "combat",
    tags: ["暴击", "破盾", "弱点"],
    durationSec: 0.65,
    impactRatio: 0.2,
    description: "玻璃晶壳崩裂 + 锐利高亮提示音",
    accentColor: "#f43f5e",
  },
  {
    id: "shield-deflect",
    name: "能量护盾弹射",
    category: "combat",
    tags: ["护盾", "力场", "弹开"],
    durationSec: 0.58,
    impactRatio: 0.15,
    description: "弹性力场共振 + 频率回弹扫频",
    accentColor: "#06b6d4",
  },
  {
    id: "enemy-vanish",
    name: "敌人击破消散",
    category: "combat",
    tags: ["击杀", "消散", "死亡"],
    durationSec: 0.78,
    impactRatio: 0.18,
    description: "核心崩解气爆 + 像素微粒散逸尾音",
    accentColor: "#94a3b8",
  },

  // ---- 元素与魔法（6 个） ----
  {
    id: "fire-burst",
    name: "烈焰爆燃",
    category: "elemental",
    tags: ["火", "爆炸", "火焰", "灼烧"],
    durationSec: 0.95,
    impactRatio: 0.18,
    description: "炽热气浪轰鸣 + 火星噼啪余烬",
    accentColor: "#ff6b35",
  },
  {
    id: "ice-shatter",
    name: "寒冰冻结碎裂",
    category: "elemental",
    tags: ["冰", "冻结", "碎冰", "寒霜"],
    durationSec: 0.85,
    impactRatio: 0.32,
    description: "高频霜晶凝结 + 清脆冰棱崩碎",
    accentColor: "#38bdf8",
  },
  {
    id: "thunder-strike",
    name: "高压落雷劈击",
    category: "elemental",
    tags: ["雷", "闪电", "电弧", "雷击"],
    durationSec: 0.96,
    impactRatio: 0.12,
    description: "高压电弧瞬爆 + 滚雷低频拖尾",
    accentColor: "#a855f7",
  },
  {
    id: "void-collapse",
    name: "虚空坍缩吞噬",
    category: "elemental",
    tags: ["暗", "虚空", "黑洞", "引力"],
    durationSec: 1.08,
    impactRatio: 0.58,
    description: "反向引力抽吸 + 幽深次低频塌陷",
    accentColor: "#7c3aed",
  },
  {
    id: "holy-heal",
    name: "圣光治愈吟唱",
    category: "elemental",
    tags: ["治疗", "圣光", "增益", "回血"],
    durationSec: 1.05,
    impactRatio: 0.35,
    description: "温暖大调琶音 + 柔亮星辉泛音",
    accentColor: "#fde047",
  },
  {
    id: "poison-acid",
    name: "剧毒腐蚀冒泡",
    category: "elemental",
    tags: ["毒", "酸液", "减益", "腐蚀"],
    durationSec: 0.86,
    impactRatio: 0.25,
    description: "酸液沸腾气泡音 + 嘶嘶腐蚀噪声",
    accentColor: "#22c55e",
  },

  // ---- 像素复古 8-Bit（6 个） ----
  {
    id: "pixel-jump",
    name: "像素跳跃",
    category: "retro",
    tags: ["8bit", "跳跃", "FC", "像素"],
    durationSec: 0.28,
    impactRatio: 0.1,
    description: "经典 8-Bit 方波上扬滑音",
    accentColor: "#4ade80",
  },
  {
    id: "pixel-coin",
    name: "像素拾取金币",
    category: "retro",
    tags: ["金币", "道具", "8bit", "奖励"],
    durationSec: 0.38,
    impactRatio: 0.24,
    description: "经典 B5→E6 阶跃方波清脆双音",
    accentColor: "#facc15",
  },
  {
    id: "pixel-levelup",
    name: "像素升级凯旋",
    category: "retro",
    tags: ["升级", "胜利", "8bit", "成就"],
    durationSec: 0.88,
    impactRatio: 0.68,
    description: "四连阶梯大调分解和弦凯旋号角",
    accentColor: "#fbbf24",
  },
  {
    id: "pixel-laser",
    name: "像素激光射击",
    category: "retro",
    tags: ["射击", "激光", "8bit", "弹幕"],
    durationSec: 0.32,
    impactRatio: 0.08,
    description: "高转低脉冲扫频复古光弹",
    accentColor: "#22d3ee",
  },
  {
    id: "pixel-explode",
    name: "像素复古爆炸",
    category: "retro",
    tags: ["爆炸", "8bit", "降采样", "破坏"],
    durationSec: 0.65,
    impactRatio: 0.1,
    description: "LFSR 降采样阶梯白噪低频爆破",
    accentColor: "#f97316",
  },
  {
    id: "pixel-alarm",
    name: "像素低血警报",
    category: "retro",
    tags: ["警报", "警告", "8bit", "提示"],
    durationSec: 0.56,
    impactRatio: 0.5,
    description: "双拍方波急促警示哔声",
    accentColor: "#ef4444",
  },

  // ---- 界面交互（6 个） ----
  {
    id: "ui-click",
    name: "清脆按钮点击",
    category: "ui",
    tags: ["按钮", "点击", "UI", "确认"],
    durationSec: 0.14,
    impactRatio: 0.08,
    description: "紧凑低延迟短促敲击手感",
    accentColor: "#d97757",
  },
  {
    id: "ui-popup",
    name: "弹窗丝滑展开",
    category: "ui",
    tags: ["弹窗", "打开", "面板", "UI"],
    durationSec: 0.34,
    impactRatio: 0.4,
    description: "轻快气声拂过 + 柔和双音上扬",
    accentColor: "#60a5fa",
  },
  {
    id: "ui-chest",
    name: "宝箱开启金光",
    category: "ui",
    tags: ["宝箱", "奖励", "开箱", "抽奖"],
    durationSec: 0.96,
    impactRatio: 0.32,
    description: "锁扣弹开 + 璀璨金光五声音阶绽放",
    accentColor: "#f59e0b",
  },
  {
    id: "ui-gacha",
    name: "抽卡星芒揭示",
    category: "ui",
    tags: ["抽卡", "SSR", "星芒", "揭示"],
    durationSec: 1.15,
    impactRatio: 0.48,
    description: "悬念上升扫频 + 璀璨晶钟和弦盛放",
    accentColor: "#e879f9",
  },
  {
    id: "ui-quest",
    name: "任务完成清铃",
    category: "ui",
    tags: ["任务", "完成", "通关", "提示"],
    durationSec: 0.64,
    impactRatio: 0.28,
    description: "明快三连钟琴和弦完成音",
    accentColor: "#10b981",
  },
  {
    id: "ui-error",
    name: "操作禁止提示",
    category: "ui",
    tags: ["错误", "失败", "禁用", "UI"],
    durationSec: 0.28,
    impactRatio: 0.15,
    description: "低沉双短震提示音，不刺耳",
    accentColor: "#dc2626",
  },
];

const PRESET_MAP = new Map(SFX_PRESETS.map((p) => [p.id, p]));

export function getSfxPreset(id: string): SfxPresetDef | undefined {
  return PRESET_MAP.get(id);
}

/* ---------- 确定性随机数 & 合成基础原语 ---------- */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface SynthBuffer {
  sr: number;
  left: Float32Array;
  right: Float32Array;
  pitchMul: number;
  timeScale: number;
  rand: () => number;
}

function addStereo(buf: SynthBuffer, index: number, sample: number, pan: number) {
  if (index < 0 || index >= buf.left.length) return;
  const clampedPan = Math.max(-1, Math.min(1, pan));
  const angle = (clampedPan + 1) * 0.25 * Math.PI;
  buf.left[index] = buf.left[index]! + sample * Math.cos(angle);
  buf.right[index] = buf.right[index]! + sample * Math.sin(angle);
}

/** 破空斩击 / 挥舞气声：带通扫描噪声 + 锋利高频刃风啸叫。 */
function addWhoosh(
  buf: SynthBuffer,
  opts: {
    startSec: number;
    durSec: number;
    freqStart: number;
    freqEnd: number;
    panStart?: number;
    panEnd?: number;
    amp?: number;
    bladeHarmonic?: number;
  },
) {
  const start = Math.floor(opts.startSec * buf.timeScale * buf.sr);
  const len = Math.max(16, Math.floor(opts.durSec * buf.timeScale * buf.sr));
  const amp = opts.amp ?? 0.55;
  const pan0 = opts.panStart ?? -0.45;
  const pan1 = opts.panEnd ?? 0.45;
  const blade = opts.bladeHarmonic ?? 0.25;
  let lp = 0;
  let hp = 0;
  let prev = 0;
  let phase = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / len;
    // 急促起音、平滑收尾的斩风包络
    const env = Math.sin(Math.pow(t, 0.65) * Math.PI) * (1 - 0.18 * t);
    const fc = Math.min(buf.sr * 0.42, (opts.freqStart + (opts.freqEnd - opts.freqStart) * t) * buf.pitchMul);
    const alpha = Math.min(0.95, (2 * Math.PI * fc) / (2 * Math.PI * fc + buf.sr));
    const white = buf.rand() * 2 - 1;
    lp += alpha * (white - lp);
    hp = 0.96 * (hp + lp - prev);
    prev = lp;
    // 刀锋共鸣丝鸣
    const whistleFreq = Math.min(buf.sr * 0.44, (opts.freqStart * 1.15 + (opts.freqEnd - opts.freqStart) * 0.8 * t) * buf.pitchMul);
    phase += (2 * Math.PI * whistleFreq) / buf.sr;
    const whistle = Math.sin(phase) * 0.6 + Math.sin(phase * 2.03) * 0.25;
    const sample = (hp * 1.55 + whistle * blade) * env * amp;
    const pan = pan0 + (pan1 - pan0) * t;
    addStereo(buf, start + i, sample, pan);
  }
}

/** 撞击重锤：低频指数滑落 + 中频实体冲击 + 瞬态点击。 */
function addImpactSlam(
  buf: SynthBuffer,
  opts: {
    startSec: number;
    durSec: number;
    startHz?: number;
    endHz?: number;
    amp?: number;
    punchNoise?: number;
    pan?: number;
  },
) {
  const start = Math.floor(opts.startSec * buf.timeScale * buf.sr);
  const len = Math.max(32, Math.floor(opts.durSec * buf.timeScale * buf.sr));
  const f0 = (opts.startHz ?? 165) * Math.pow(buf.pitchMul, 0.55);
  const f1 = (opts.endHz ?? 38) * Math.pow(buf.pitchMul, 0.55);
  const amp = opts.amp ?? 0.85;
  const punchNoise = opts.punchNoise ?? 0.45;
  const pan = opts.pan ?? 0;
  let phase = 0;
  let lp = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / len;
    const freq = f1 + (f0 - f1) * Math.exp(-t * 11);
    phase += (2 * Math.PI * freq) / buf.sr;
    const bodyEnv = Math.exp(-t * 5.2) * Math.min(1, i / (buf.sr * 0.0025));
    const sub = Math.sin(phase) * 0.85 + Math.tanh(Math.sin(phase * 2) * 1.6) * 0.25;
    const click = Math.exp(-t * 48) * (buf.rand() * 2 - 1);
    const white = buf.rand() * 2 - 1;
    lp += 0.16 * (white - lp);
    const noiseBurst = lp * Math.exp(-t * 14) * punchNoise;
    const sample = (sub * bodyEnv + click * 0.42 + noiseBurst) * amp;
    addStereo(buf, start + i, sample, pan);
  }
}

/** 金属 / 晶簇非谐波清鸣（适合兵器弹反、冰晶、宝箱、奥术）。 */
function addModalRing(
  buf: SynthBuffer,
  opts: {
    startSec: number;
    durSec: number;
    baseHz: number;
    ratios?: readonly number[];
    amp?: number;
    decay?: number;
    pan?: number;
  },
) {
  const start = Math.floor(opts.startSec * buf.timeScale * buf.sr);
  const len = Math.max(32, Math.floor(opts.durSec * buf.timeScale * buf.sr));
  const ratios = opts.ratios ?? [1, 2.756, 4.07, 5.404];
  const amp = opts.amp ?? 0.36;
  const decay = opts.decay ?? 6.5;
  const pan = opts.pan ?? 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / len;
    const sec = i / buf.sr;
    const attack = Math.min(1, i / (buf.sr * 0.002));
    let sum = 0;
    for (let r = 0; r < ratios.length; r += 1) {
      const hz = Math.min(buf.sr * 0.45, opts.baseHz * ratios[r]! * buf.pitchMul);
      const env = Math.exp(-t * decay * (1 + r * 0.42));
      sum += Math.sin(2 * Math.PI * hz * sec) * env * (1 / (1 + r * 0.65));
    }
    addStereo(buf, start + i, sum * attack * amp, pan + Math.sin(t * 9) * 0.15);
  }
}

/** 调频 / 扫频合成音（适合聚能、激光、升级、圣光、UI）。 */
function addToneSweep(
  buf: SynthBuffer,
  opts: {
    startSec: number;
    durSec: number;
    hzStart: number;
    hzEnd: number;
    wave?: "sine" | "triangle" | "square" | "saw";
    amp?: number;
    pan?: number;
    attackSec?: number;
    fmDepth?: number;
    fmRatio?: number;
  },
) {
  const start = Math.floor(opts.startSec * buf.timeScale * buf.sr);
  const len = Math.max(16, Math.floor(opts.durSec * buf.timeScale * buf.sr));
  const amp = opts.amp ?? 0.42;
  const pan = opts.pan ?? 0;
  const wave = opts.wave ?? "sine";
  const attackSamples = Math.max(4, Math.floor((opts.attackSec ?? 0.006) * buf.sr));
  const fmDepth = opts.fmDepth ?? 0;
  const fmRatio = opts.fmRatio ?? 2;
  let phase = 0;
  let fmPhase = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / len;
    const hz = Math.min(buf.sr * 0.45, Math.max(20, (opts.hzStart + (opts.hzEnd - opts.hzStart) * t) * buf.pitchMul));
    phase += (2 * Math.PI * hz) / buf.sr;
    fmPhase += (2 * Math.PI * hz * fmRatio) / buf.sr;
    const p = phase + (fmDepth > 0 ? Math.sin(fmPhase) * fmDepth : 0);
    let osc = 0;
    if (wave === "sine") {
      osc = Math.sin(p);
    } else if (wave === "triangle") {
      const norm = ((p / (2 * Math.PI)) % 1 + 1) % 1;
      osc = 4 * Math.abs(norm - 0.5) - 1;
    } else if (wave === "square") {
      osc = Math.sin(p) >= 0 ? 0.82 : -0.82;
    } else {
      const norm = ((p / (2 * Math.PI)) % 1 + 1) % 1;
      osc = 2 * norm - 1;
    }
    const attack = Math.min(1, i / attackSamples);
    const release = Math.pow(1 - t, 1.35);
    addStereo(buf, start + i, osc * attack * release * amp, pan);
  }
}

/** 离散高频火花 / 冰晶 / 电弧噼啪微粒。 */
function addCrackles(
  buf: SynthBuffer,
  opts: { startSec: number; durSec: number; count: number; freqHz: number; amp?: number },
) {
  const amp = opts.amp ?? 0.34;
  for (let k = 0; k < opts.count; k += 1) {
    const localSec = opts.startSec + buf.rand() * opts.durSec;
    const pan = buf.rand() * 1.4 - 0.7;
    const start = Math.floor(localSec * buf.timeScale * buf.sr);
    const grainLen = Math.max(24, Math.floor((0.008 + buf.rand() * 0.018) * buf.sr));
    const hz = Math.min(buf.sr * 0.45, opts.freqHz * (0.7 + buf.rand() * 0.8) * buf.pitchMul);
    for (let i = 0; i < grainLen; i += 1) {
      const t = i / grainLen;
      const env = Math.exp(-t * 9);
      const val = (Math.sin((2 * Math.PI * hz * i) / buf.sr) * 0.5 + (buf.rand() * 2 - 1) * 0.5) * env * amp;
      addStereo(buf, start + i, val, pan);
    }
  }
}

/** 反向抽吸（空间裂口 / 虚空蓄势）。 */
function addReverseSuck(buf: SynthBuffer, opts: { startSec: number; durSec: number; amp?: number }) {
  const start = Math.floor(opts.startSec * buf.timeScale * buf.sr);
  const len = Math.max(32, Math.floor(opts.durSec * buf.timeScale * buf.sr));
  const amp = opts.amp ?? 0.48;
  let lp = 0;
  let phase = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / len;
    const env = Math.pow(t, 2.6) * (t > 0.94 ? (1 - t) / 0.06 : 1);
    const hz = (120 + t * 960) * buf.pitchMul;
    phase += (2 * Math.PI * hz) / buf.sr;
    const alpha = Math.min(0.85, 0.02 + t * 0.35);
    lp += alpha * (buf.rand() * 2 - 1 - lp);
    const sample = (lp * 1.4 + Math.sin(phase) * 0.35) * env * amp;
    addStereo(buf, start + i, sample, Math.sin(t * Math.PI * 2) * 0.25);
  }
}

/* ---------- 32 个预设的具体配方实现 ---------- */

function renderPresetRecipe(id: string, buf: SynthBuffer) {
  switch (id) {
    case "dimensional-slash": {
      // 三连破空斩 + 空间裂口重击（标志性默认干声骨架）
      addWhoosh(buf, { startSec: 0.02, durSec: 0.2, freqStart: 780, freqEnd: 2650, panStart: -0.6, panEnd: 0.45, amp: 0.52, bladeHarmonic: 0.36 });
      addModalRing(buf, { startSec: 0.06, durSec: 0.18, baseHz: 1180, amp: 0.16, decay: 9, pan: -0.35 });
      addWhoosh(buf, { startSec: 0.21, durSec: 0.2, freqStart: 980, freqEnd: 3100, panStart: 0.55, panEnd: -0.5, amp: 0.58, bladeHarmonic: 0.4 });
      addModalRing(buf, { startSec: 0.25, durSec: 0.18, baseHz: 1420, amp: 0.18, decay: 9, pan: 0.35 });
      addWhoosh(buf, { startSec: 0.4, durSec: 0.22, freqStart: 1200, freqEnd: 3800, panStart: -0.5, panEnd: 0.65, amp: 0.64, bladeHarmonic: 0.44 });
      // 空间裂口瞬间抽空 + 重击撕裂
      addReverseSuck(buf, { startSec: 0.52, durSec: 0.12, amp: 0.32 });
      addImpactSlam(buf, { startSec: 0.64, durSec: 0.38, startHz: 190, endHz: 36, amp: 0.92, punchNoise: 0.58 });
      addModalRing(buf, { startSec: 0.64, durSec: 0.36, baseHz: 940, ratios: [1, 2.31, 3.87, 5.12], amp: 0.24, decay: 6.2 });
      break;
    }
    case "greatsword-cleave": {
      addWhoosh(buf, { startSec: 0.04, durSec: 0.48, freqStart: 240, freqEnd: 1180, panStart: -0.7, panEnd: 0.65, amp: 0.65, bladeHarmonic: 0.24 });
      addToneSweep(buf, { startSec: 0.12, durSec: 0.42, hzStart: 140, hzEnd: 88, wave: "saw", amp: 0.22 });
      addImpactSlam(buf, { startSec: 0.58, durSec: 0.48, startHz: 145, endHz: 32, amp: 0.96, punchNoise: 0.65 });
      addModalRing(buf, { startSec: 0.6, durSec: 0.35, baseHz: 420, amp: 0.22, decay: 6 });
      break;
    }
    case "charged-beam": {
      addToneSweep(buf, { startSec: 0.02, durSec: 0.54, hzStart: 180, hzEnd: 1320, wave: "saw", amp: 0.34, fmDepth: 1.4, fmRatio: 1.5 });
      addToneSweep(buf, { startSec: 0.08, durSec: 0.48, hzStart: 360, hzEnd: 2400, wave: "sine", amp: 0.24 });
      addImpactSlam(buf, { startSec: 0.57, durSec: 0.52, startHz: 220, endHz: 48, amp: 0.88, punchNoise: 0.55 });
      addWhoosh(buf, { startSec: 0.56, durSec: 0.72, freqStart: 2400, freqEnd: 520, panStart: 0, panEnd: 0, amp: 0.58, bladeHarmonic: 0.42 });
      addToneSweep(buf, { startSec: 0.58, durSec: 0.68, hzStart: 540, hzEnd: 145, wave: "saw", amp: 0.32, fmDepth: 2.2, fmRatio: 2.02 });
      break;
    }
    case "meteor-drop": {
      addToneSweep(buf, { startSec: 0.02, durSec: 0.62, hzStart: 1450, hzEnd: 210, wave: "triangle", amp: 0.34 });
      addWhoosh(buf, { startSec: 0.02, durSec: 0.62, freqStart: 1850, freqEnd: 380, panStart: -0.35, panEnd: 0.1, amp: 0.54, bladeHarmonic: 0.16 });
      addImpactSlam(buf, { startSec: 0.65, durSec: 0.62, startHz: 155, endHz: 30, amp: 0.98, punchNoise: 0.78 });
      addCrackles(buf, { startSec: 0.68, durSec: 0.48, count: 22, freqHz: 1400, amp: 0.32 });
      break;
    }
    case "gale-flurry": {
      for (let k = 0; k < 5; k += 1) {
        const s = 0.02 + k * 0.135;
        const p = k % 2 === 0 ? -0.55 : 0.55;
        addWhoosh(buf, { startSec: s, durSec: 0.14, freqStart: 1100 + k * 140, freqEnd: 3400 + k * 160, panStart: p, panEnd: -p, amp: 0.48 + k * 0.04, bladeHarmonic: 0.38 });
      }
      addImpactSlam(buf, { startSec: 0.69, durSec: 0.27, startHz: 210, endHz: 52, amp: 0.76, punchNoise: 0.44 });
      break;
    }
    case "arcane-pulse": {
      addModalRing(buf, { startSec: 0.03, durSec: 0.52, baseHz: 523.25, ratios: [1, 1.5, 2, 3.01], amp: 0.32, decay: 4.5, pan: -0.25 });
      addModalRing(buf, { startSec: 0.14, durSec: 0.5, baseHz: 659.25, ratios: [1, 1.5, 2.5], amp: 0.28, decay: 4.5, pan: 0.25 });
      addReverseSuck(buf, { startSec: 0.34, durSec: 0.24, amp: 0.36 });
      addImpactSlam(buf, { startSec: 0.58, durSec: 0.52, startHz: 240, endHz: 58, amp: 0.78, punchNoise: 0.32 });
      addModalRing(buf, { startSec: 0.58, durSec: 0.56, baseHz: 784, ratios: [1, 1.5, 2, 2.99, 4.02], amp: 0.34, decay: 4.2 });
      break;
    }
    case "shadow-blink": {
      addReverseSuck(buf, { startSec: 0.02, durSec: 0.22, amp: 0.54 });
      addWhoosh(buf, { startSec: 0.25, durSec: 0.18, freqStart: 2600, freqEnd: 650, panStart: -0.75, panEnd: 0.75, amp: 0.64, bladeHarmonic: 0.48 });
      addImpactSlam(buf, { startSec: 0.49, durSec: 0.34, startHz: 230, endHz: 42, amp: 0.84, punchNoise: 0.4 });
      addModalRing(buf, { startSec: 0.5, durSec: 0.32, baseHz: 1620, ratios: [1, 2.15, 3.9], amp: 0.22, decay: 7.5 });
      break;
    }
    case "dragon-roar": {
      addToneSweep(buf, { startSec: 0.02, durSec: 0.46, hzStart: 95, hzEnd: 240, wave: "saw", amp: 0.34, fmDepth: 3.1, fmRatio: 1.41 });
      addImpactSlam(buf, { startSec: 0.48, durSec: 0.68, startHz: 150, endHz: 34, amp: 0.94, punchNoise: 0.72 });
      addWhoosh(buf, { startSec: 0.46, durSec: 0.72, freqStart: 920, freqEnd: 260, panStart: -0.2, panEnd: 0.2, amp: 0.6, bladeHarmonic: 0.18 });
      break;
    }
    case "blade-hit": {
      addWhoosh(buf, { startSec: 0.01, durSec: 0.12, freqStart: 1400, freqEnd: 4200, amp: 0.55, bladeHarmonic: 0.45 });
      addImpactSlam(buf, { startSec: 0.05, durSec: 0.32, startHz: 260, endHz: 56, amp: 0.84, punchNoise: 0.5 });
      break;
    }
    case "metal-parry": {
      addImpactSlam(buf, { startSec: 0.01, durSec: 0.18, startHz: 340, endHz: 110, amp: 0.62, punchNoise: 0.45 });
      addModalRing(buf, { startSec: 0.01, durSec: 0.66, baseHz: 1380, ratios: [1, 2.18, 3.64, 5.19, 6.82], amp: 0.52, decay: 4.8 });
      addCrackles(buf, { startSec: 0.02, durSec: 0.22, count: 14, freqHz: 4800, amp: 0.26 });
      break;
    }
    case "heavy-smash": {
      addImpactSlam(buf, { startSec: 0.03, durSec: 0.58, startHz: 130, endHz: 30, amp: 0.96, punchNoise: 0.68 });
      addCrackles(buf, { startSec: 0.05, durSec: 0.26, count: 12, freqHz: 1200, amp: 0.34 });
      break;
    }
    case "crit-break": {
      addImpactSlam(buf, { startSec: 0.04, durSec: 0.32, startHz: 280, endHz: 48, amp: 0.82, punchNoise: 0.42 });
      addModalRing(buf, { startSec: 0.03, durSec: 0.52, baseHz: 1860, ratios: [1, 1.49, 2.67, 3.91], amp: 0.44, decay: 5.5 });
      addCrackles(buf, { startSec: 0.06, durSec: 0.34, count: 18, freqHz: 5400, amp: 0.32 });
      break;
    }
    case "shield-deflect": {
      addToneSweep(buf, { startSec: 0.02, durSec: 0.42, hzStart: 280, hzEnd: 920, wave: "sine", amp: 0.44, fmDepth: 1.8, fmRatio: 2.5 });
      addModalRing(buf, { startSec: 0.03, durSec: 0.48, baseHz: 720, ratios: [1, 1.5, 2.25], amp: 0.36, decay: 5.8 });
      break;
    }
    case "enemy-vanish": {
      addImpactSlam(buf, { startSec: 0.02, durSec: 0.34, startHz: 190, endHz: 46, amp: 0.72, punchNoise: 0.45 });
      addToneSweep(buf, { startSec: 0.08, durSec: 0.58, hzStart: 620, hzEnd: 95, wave: "triangle", amp: 0.32 });
      addCrackles(buf, { startSec: 0.14, durSec: 0.52, count: 24, freqHz: 2900, amp: 0.24 });
      break;
    }
    case "fire-burst": {
      addImpactSlam(buf, { startSec: 0.04, durSec: 0.52, startHz: 140, endHz: 36, amp: 0.88, punchNoise: 0.78 });
      addWhoosh(buf, { startSec: 0.02, durSec: 0.78, freqStart: 1200, freqEnd: 280, panStart: -0.3, panEnd: 0.3, amp: 0.68, bladeHarmonic: 0.1 });
      addCrackles(buf, { startSec: 0.08, durSec: 0.78, count: 32, freqHz: 3600, amp: 0.36 });
      break;
    }
    case "ice-shatter": {
      addToneSweep(buf, { startSec: 0.01, durSec: 0.24, hzStart: 1200, hzEnd: 3400, wave: "sine", amp: 0.26 });
      addModalRing(buf, { startSec: 0.22, durSec: 0.56, baseHz: 2200, ratios: [1, 1.38, 2.09, 3.17, 4.44], amp: 0.46, decay: 5.2 });
      addCrackles(buf, { startSec: 0.2, durSec: 0.55, count: 30, freqHz: 6400, amp: 0.38 });
      break;
    }
    case "thunder-strike": {
      addCrackles(buf, { startSec: 0.01, durSec: 0.26, count: 26, freqHz: 5200, amp: 0.46 });
      addToneSweep(buf, { startSec: 0.02, durSec: 0.28, hzStart: 1900, hzEnd: 110, wave: "saw", amp: 0.38, fmDepth: 3.5, fmRatio: 2.3 });
      addImpactSlam(buf, { startSec: 0.06, durSec: 0.82, startHz: 165, endHz: 32, amp: 0.94, punchNoise: 0.82 });
      break;
    }
    case "void-collapse": {
      addReverseSuck(buf, { startSec: 0.02, durSec: 0.56, amp: 0.62 });
      addToneSweep(buf, { startSec: 0.04, durSec: 0.54, hzStart: 280, hzEnd: 74, wave: "sine", amp: 0.34, fmDepth: 1.9, fmRatio: 0.5 });
      addImpactSlam(buf, { startSec: 0.6, durSec: 0.44, startHz: 110, endHz: 28, amp: 0.96, punchNoise: 0.42 });
      break;
    }
    case "holy-heal": {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((hz, idx) => {
        addModalRing(buf, { startSec: 0.04 + idx * 0.11, durSec: 0.62, baseHz: hz, ratios: [1, 2, 3], amp: 0.28, decay: 4.2, pan: (idx - 1.5) * 0.25 });
      });
      addWhoosh(buf, { startSec: 0.05, durSec: 0.72, freqStart: 1600, freqEnd: 4600, amp: 0.22, bladeHarmonic: 0.2 });
      break;
    }
    case "poison-acid": {
      addWhoosh(buf, { startSec: 0.02, durSec: 0.74, freqStart: 2600, freqEnd: 1400, amp: 0.38, bladeHarmonic: 0.08 });
      for (let b = 0; b < 9; b += 1) {
        const s = 0.05 + b * 0.08 + buf.rand() * 0.03;
        addToneSweep(buf, { startSec: s, durSec: 0.08, hzStart: 220 + buf.rand() * 180, hzEnd: 620 + buf.rand() * 340, wave: "sine", amp: 0.24, pan: buf.rand() - 0.5 });
      }
      break;
    }
    case "pixel-jump": {
      addToneSweep(buf, { startSec: 0.01, durSec: 0.24, hzStart: 240, hzEnd: 760, wave: "square", amp: 0.42, attackSec: 0.002 });
      break;
    }
    case "pixel-coin": {
      addToneSweep(buf, { startSec: 0.01, durSec: 0.085, hzStart: 987.77, hzEnd: 987.77, wave: "square", amp: 0.4, attackSec: 0.002 });
      addToneSweep(buf, { startSec: 0.09, durSec: 0.26, hzStart: 1318.51, hzEnd: 1318.51, wave: "square", amp: 0.42, attackSec: 0.002 });
      break;
    }
    case "pixel-levelup": {
      const melody = [523.25, 659.25, 783.99, 1046.5];
      melody.forEach((hz, idx) => {
        const dur = idx === melody.length - 1 ? 0.36 : 0.13;
        addToneSweep(buf, { startSec: 0.02 + idx * 0.13, durSec: dur, hzStart: hz, hzEnd: hz, wave: "square", amp: 0.36, attackSec: 0.003 });
        addToneSweep(buf, { startSec: 0.02 + idx * 0.13, durSec: dur, hzStart: hz * 0.5, hzEnd: hz * 0.5, wave: "triangle", amp: 0.26, attackSec: 0.003 });
      });
      break;
    }
    case "pixel-laser": {
      addToneSweep(buf, { startSec: 0.01, durSec: 0.28, hzStart: 1680, hzEnd: 190, wave: "square", amp: 0.44, attackSec: 0.002 });
      break;
    }
    case "pixel-explode": {
      const start = Math.floor(0.01 * buf.timeScale * buf.sr);
      const len = Math.floor(0.6 * buf.timeScale * buf.sr);
      let hold = 0;
      for (let i = 0; i < len; i += 1) {
        const t = i / len;
        const holdStep = Math.max(4, Math.floor(6 + t * 28));
        if (i % holdStep === 0) hold = buf.rand() * 2 - 1;
        const env = Math.pow(1 - t, 1.5);
        addStereo(buf, start + i, hold * env * 0.72, (buf.rand() - 0.5) * 0.2);
      }
      addImpactSlam(buf, { startSec: 0.01, durSec: 0.35, startHz: 110, endHz: 32, amp: 0.52, punchNoise: 0.2 });
      break;
    }
    case "pixel-alarm": {
      addToneSweep(buf, { startSec: 0.02, durSec: 0.18, hzStart: 880, hzEnd: 740, wave: "square", amp: 0.38, attackSec: 0.002 });
      addToneSweep(buf, { startSec: 0.28, durSec: 0.2, hzStart: 880, hzEnd: 740, wave: "square", amp: 0.38, attackSec: 0.002 });
      break;
    }
    case "ui-click": {
      addToneSweep(buf, { startSec: 0.004, durSec: 0.06, hzStart: 1200, hzEnd: 460, wave: "triangle", amp: 0.45, attackSec: 0.001 });
      addModalRing(buf, { startSec: 0.004, durSec: 0.09, baseHz: 2400, ratios: [1, 1.8], amp: 0.24, decay: 16 });
      break;
    }
    case "ui-popup": {
      addWhoosh(buf, { startSec: 0.01, durSec: 0.16, freqStart: 700, freqEnd: 2400, amp: 0.24, bladeHarmonic: 0.1 });
      addToneSweep(buf, { startSec: 0.04, durSec: 0.24, hzStart: 440, hzEnd: 660, wave: "sine", amp: 0.34, attackSec: 0.01 });
      break;
    }
    case "ui-chest": {
      addModalRing(buf, { startSec: 0.02, durSec: 0.18, baseHz: 680, ratios: [1, 2.3], amp: 0.32, decay: 12 });
      const penta = [587.33, 659.25, 783.99, 880, 1174.66];
      penta.forEach((hz, idx) => {
        addModalRing(buf, { startSec: 0.16 + idx * 0.08, durSec: 0.56, baseHz: hz, ratios: [1, 2, 3], amp: 0.3, decay: 4.5, pan: (idx - 2) * 0.22 });
      });
      break;
    }
    case "ui-gacha": {
      addToneSweep(buf, { startSec: 0.02, durSec: 0.48, hzStart: 320, hzEnd: 1280, wave: "sine", amp: 0.28, fmDepth: 0.8, fmRatio: 2 });
      addImpactSlam(buf, { startSec: 0.52, durSec: 0.38, startHz: 210, endHz: 64, amp: 0.62, punchNoise: 0.22 });
      const chord = [523.25, 659.25, 783.99, 987.77, 1318.51];
      chord.forEach((hz, idx) => {
        addModalRing(buf, { startSec: 0.52 + idx * 0.025, durSec: 0.6, baseHz: hz, ratios: [1, 2, 3.01], amp: 0.26, decay: 3.6, pan: (idx - 2) * 0.24 });
      });
      break;
    }
    case "ui-quest": {
      addModalRing(buf, { startSec: 0.02, durSec: 0.36, baseHz: 659.25, ratios: [1, 2], amp: 0.34, decay: 6.5, pan: -0.2 });
      addModalRing(buf, { startSec: 0.13, durSec: 0.36, baseHz: 783.99, ratios: [1, 2], amp: 0.34, decay: 6.5, pan: 0 });
      addModalRing(buf, { startSec: 0.24, durSec: 0.4, baseHz: 1046.5, ratios: [1, 2, 3], amp: 0.38, decay: 5.2, pan: 0.2 });
      break;
    }
    case "ui-error": {
      addToneSweep(buf, { startSec: 0.01, durSec: 0.1, hzStart: 240, hzEnd: 210, wave: "triangle", amp: 0.44, attackSec: 0.004 });
      addToneSweep(buf, { startSec: 0.13, durSec: 0.13, hzStart: 195, hzEnd: 155, wave: "triangle", amp: 0.44, attackSec: 0.004 });
      break;
    }
    default: {
      // 回退到次元三连斩
      renderPresetRecipe("dimensional-slash", buf);
      break;
    }
  }
}

/** 合成指定预设音效，返回不可变干声对象（带锁定的 PCM 指纹）。 */
export function synthesizePresetSfx(presetId: string, options: SfxRenderOptions = {}): ImmutableDryAudio {
  const def = PRESET_MAP.get(presetId) ?? SFX_PRESETS[0]!;
  const sr = Math.max(8000, Math.round(options.sampleRate ?? DEFAULT_SAMPLE_RATE));
  const pitchSemitones = Math.max(-12, Math.min(12, options.pitchSemitones ?? 0));
  const speed = Math.max(0.5, Math.min(2.0, options.speed ?? 1));
  const gain = Math.max(0.1, Math.min(2.0, options.gain ?? 1));
  const timeScale = 1 / speed;
  const totalSec = Math.max(0.12, def.durationSec * timeScale);
  const length = Math.ceil(totalSec * sr);

  const buf: SynthBuffer = {
    sr,
    left: new Float32Array(length),
    right: new Float32Array(length),
    pitchMul: Math.pow(2, pitchSemitones / 12),
    timeScale,
    rand: mulberry32(options.seed ?? hashString(`${def.id}:${pitchSemitones}:${speed}`)),
  };

  renderPresetRecipe(def.id, buf);

  // 归一化 + 柔化首尾 3ms 防爆音
  let peak = 0;
  for (let i = 0; i < length; i += 1) {
    const a = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
    if (a > peak) peak = a;
  }
  const norm = peak > 0.001 ? Math.min(1.6, 0.88 / peak) * gain : gain;
  const fadeSamples = Math.min(Math.floor(sr * 0.004), Math.floor(length * 0.1));
  for (let i = 0; i < length; i += 1) {
    let env = 1;
    if (i < fadeSamples) env = i / Math.max(1, fadeSamples);
    else if (i > length - fadeSamples) env = (length - i) / Math.max(1, fadeSamples);
    buf.left[i] = softClip(buf.left[i]! * norm * env);
    buf.right[i] = softClip(buf.right[i]! * norm * env);
  }

  return createImmutableDryAudio({
    id: `preset:${def.id}:${pitchSemitones}:${speed}`,
    name: def.name,
    source: "preset",
    sampleRate: sr,
    left: buf.left,
    right: buf.right,
    impactTimeSec: totalSec * def.impactRatio,
    description: def.description,
  });
}

/** 按技能名种子计算确定性微调音高（±1.4 半音），供工坊与预设重放保持一致。 */
export function computeSkillMicroPitch(seed: number): number {
  return Number(((((seed % 31) - 15) / 15) * 1.4).toFixed(3));
}

/** 根据技能名与干声骨架原型生成不可变原始干声（节点工坊主体层专用）。 */
export function synthesizeSkillDryAudio(input: {
  skillName: string;
  presetId: string;
  description: string;
  seed: number;
  impactRatio?: number;
  sampleRate?: number;
}): ImmutableDryAudio {
  // 按技能名种子微调 ±1.4 半音，使不同技能听感各有辨识度同时保留清晰干声骨架
  const microPitch = computeSkillMicroPitch(input.seed);
  const base = synthesizePresetSfx(input.presetId, {
    pitchSemitones: microPitch,
    speed: 1,
    seed: input.seed,
    sampleRate: input.sampleRate,
  });
  const impactTimeSec = input.impactRatio !== undefined ? base.durationSec * input.impactRatio : base.impactTimeSec;
  return createImmutableDryAudio({
    id: `dry:${hashString(`${input.skillName}:${input.presetId}:${input.seed}`).toString(16)}`,
    name: `${input.skillName} · 原干声`,
    source: "procedural",
    sampleRate: base.sampleRate,
    left: base.left,
    right: base.right,
    impactTimeSec,
    description: input.description || base.description,
  });
}

/* ---------- 收藏与自定义预设持久化（localStorage） ---------- */

const FAVORITES_KEY = "cus-sfx-favorites-v1";
const CUSTOM_SFX_KEY = "cus-sfx-custom-v1";

function getStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function loadFavoriteSfxIds(): string[] {
  const store = getStorage();
  if (!store) return [];
  try {
    const raw = JSON.parse(store.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function saveFavoriteSfxIds(ids: string[]): void {
  const store = getStorage();
  if (!store) return;
  try {
    store.setItem(FAVORITES_KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    // 忽略存储限制
  }
}

function validSavedTimelineRecipe(recipe: SkillBodyRecipe | undefined): boolean {
  if (recipe === undefined) return true;
  if (!recipe || typeof recipe !== "object") return false;
  const stages = validTimeline(recipe.timeline);
  if (!stages || !Number.isInteger(recipe.fps) || recipe.fps < 8 || recipe.fps > 24) return false;
  const frameCount = stages.reduce((sum, stage) => sum + timelineStageFrameCount(stage.durationMs, recipe.fps), 0);
  return recipe.frameCount === frameCount && Number.isInteger(recipe.impactFrame) &&
    recipe.impactFrame >= 0 && recipe.impactFrame < frameCount && Number.isSafeInteger(recipe.seed) &&
    SKILL_ARCHETYPES.includes(recipe.archetype) && typeof recipe.name === "string" &&
    typeof recipe.dryDescription === "string" && typeof recipe.dryPresetId === "string" &&
    typeof recipe.sfxPrompt === "string" && ["local", "ai", "imported"].includes(recipe.source) &&
    [recipe.palette?.core, recipe.palette?.mid, recipe.palette?.edge, recipe.palette?.accent]
      .every(rgb => Array.isArray(rgb) && rgb.length === 3 && rgb.every(c => Number.isInteger(c) && c >= 0 && c <= 255));
}

export function loadCustomSfxPresets(): CustomSfxPreset[] {
  const store = getStorage();
  if (!store) return [];
  try {
    const raw = JSON.parse(store.getItem(CUSTOM_SFX_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is CustomSfxPreset =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof item.id === "string" &&
            typeof item.name === "string" &&
            typeof item.basePresetId === "string" &&
            validSavedTimelineRecipe(item.vfxChain?.timelineRecipe),
        ),
    );
  } catch {
    return [];
  }
}

export function saveCustomSfxPresets(list: CustomSfxPreset[]): void {
  const store = getStorage();
  if (!store) return;
  try {
    store.setItem(CUSTOM_SFX_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {
    // 忽略
  }
}
