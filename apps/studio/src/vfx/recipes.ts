import type { ElementId, Rgb, SkillArchetype, SkillBodyRecipe, SkillPalette, SkillTimelinePhase, TraitId } from "./types";

export interface SkillQuickSample {
  name: string;
  archetype: SkillArchetype;
  dryPresetId: string;
  dryDescription: string;
  sfxPrompt: string;
  palette: SkillPalette;
  impactFrame: number;
  suggestedTraits: TraitId[];
  suggestedCombo?: { traitId: TraitId; elementId: ElementId };
}

export const SKILL_ARCHETYPES: readonly SkillArchetype[] = [
  "dimensional-slash",
  "heavy-cleave",
  "energy-beam",
  "meteor-impact",
  "cyclone-flurry",
  "arcane-circle",
  "thunder-thrust",
  "aegis-burst",
];

export const SKILL_QUICK_SAMPLES: readonly SkillQuickSample[] = [
  {
    name: "次元斩击",
    archetype: "dimensional-slash",
    dryPresetId: "dimensional-slash",
    dryDescription: "三连破空斩 + 空间裂口重击",
    sfxPrompt: "fast triple katana air slashes followed by a heavy dimensional rift slam, crisp dry game skill SFX",
    palette: { core: [244, 251, 255], mid: [96, 178, 255], edge: [58, 72, 198], accent: [192, 132, 252] },
    impactFrame: 7,
    suggestedTraits: ["afterimage", "glitch", "hitstop", "starburst"],
    suggestedCombo: { traitId: "afterimage", elementId: "fire" },
  },
  {
    name: "霸王裂地斩",
    archetype: "heavy-cleave",
    dryPresetId: "greatsword-cleave",
    dryDescription: "重剑破风蓄力 + 裂地重劈",
    sfxPrompt: "heavy greatsword overhead windup whoosh into massive ground cleave impact, dry combat SFX",
    palette: { core: [255, 248, 224], mid: [245, 158, 11], edge: [154, 52, 18], accent: [253, 224, 71] },
    impactFrame: 6,
    suggestedTraits: ["afterimage", "hitstop"],
    suggestedCombo: { traitId: "hitstop", elementId: "fire" },
  },
  {
    name: "星轨光束炮",
    archetype: "energy-beam",
    dryPresetId: "charged-beam",
    dryDescription: "高频聚能爬升 + 离子束轰鸣",
    sfxPrompt: "sci-fi plasma cannon rising energy charge then powerful laser beam blast, clean dry game SFX",
    palette: { core: [240, 253, 255], mid: [34, 211, 238], edge: [14, 116, 144], accent: [129, 140, 248] },
    impactFrame: 5,
    suggestedTraits: ["glitch", "starburst"],
    suggestedCombo: { traitId: "starburst", elementId: "lightning" },
  },
  {
    name: "天穹星陨",
    archetype: "meteor-impact",
    dryPresetId: "meteor-drop",
    dryDescription: "高空尖啸坠落 + 陨坑震地冲击",
    sfxPrompt: "falling meteor whistling down from sky then massive earth crater explosion impact, dry RPG SFX",
    palette: { core: [255, 244, 214], mid: [249, 115, 22], edge: [136, 19, 55], accent: [251, 146, 60] },
    impactFrame: 6,
    suggestedTraits: ["afterimage", "hitstop", "starburst"],
    suggestedCombo: { traitId: "afterimage", elementId: "fire" },
  },
  {
    name: "疾风乱舞",
    archetype: "cyclone-flurry",
    dryPresetId: "gale-flurry",
    dryDescription: "高速五连风切 + 收招贯刺",
    sfxPrompt: "rapid five-hit whirlwind dagger flurry air cuts ending with crisp thrust, dry action game SFX",
    palette: { core: [236, 253, 245], mid: [52, 211, 153], edge: [6, 95, 70], accent: [167, 243, 208] },
    impactFrame: 8,
    suggestedTraits: ["afterimage", "starburst"],
    suggestedCombo: { traitId: "afterimage", elementId: "ice" },
  },
  {
    name: "秘术星阵",
    archetype: "arcane-circle",
    dryPresetId: "arcane-pulse",
    dryDescription: "水晶法阵展开 + 奥术环波脉冲",
    sfxPrompt: "arcane magic rune circle crystallizing chime followed by resonant spell pulse wave, dry fantasy SFX",
    palette: { core: [250, 245, 255], mid: [168, 85, 247], edge: [76, 29, 149], accent: [244, 114, 182] },
    impactFrame: 6,
    suggestedTraits: ["glitch", "starburst"],
    suggestedCombo: { traitId: "starburst", elementId: "dark" },
  },
  {
    name: "雷光瞬刺",
    archetype: "thunder-thrust",
    dryPresetId: "shadow-blink",
    dryDescription: "瞬步抽空闪现 + 高速雷枪突刺",
    sfxPrompt: "quick vacuum dash blink into piercing spear thrust burst, sharp dry anime combat SFX",
    palette: { core: [245, 243, 255], mid: [139, 92, 246], edge: [49, 46, 129], accent: [103, 232, 249] },
    impactFrame: 6,
    suggestedTraits: ["afterimage", "glitch", "hitstop"],
    suggestedCombo: { traitId: "glitch", elementId: "lightning" },
  },
  {
    name: "圣盾爆震",
    archetype: "aegis-burst",
    dryPresetId: "dragon-roar",
    dryDescription: "六角屏障展开 + 震波弹反爆发",
    sfxPrompt: "energy hexagonal barrier expanding with resonant low hum then bursting outward shockwave, dry SFX",
    palette: { core: [254, 252, 232], mid: [250, 204, 21], edge: [133, 77, 14], accent: [125, 211, 252] },
    impactFrame: 5,
    suggestedTraits: ["hitstop", "starburst"],
    suggestedCombo: { traitId: "starburst", elementId: "ice" },
  },
];

function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function hexToRgb(hex: unknown, fallback: Rgb): Rgb {
  if (typeof hex !== "string") return fallback;
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function timelineStageFrameCount(durationMs: number, fps: number): number {
  return Math.max(1, Math.round(durationMs * fps / 1000));
}

export function validTimeline(value: unknown): SkillTimelinePhase[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 8) return undefined;
  const phases: SkillTimelinePhase[] = [];
  let totalMs = 0;
  for (const phase of value) {
    if (!phase || !["charge", "strike", "burst"].includes(phase.kind)) return undefined;
    if (!Number.isInteger(phase.durationMs) || phase.durationMs < 100 || phase.durationMs > 2000) return undefined;
    totalMs += phase.durationMs;
    if (totalMs > 6000) return undefined;
    phases.push({ kind: phase.kind, durationMs: phase.durationMs });
  }
  return phases;
}

function withTimeline(recipe: SkillBodyRecipe, phases?: SkillTimelinePhase[]): SkillBodyRecipe {
  if (!phases) return recipe;
  let frameCount = 0;
  let lastHit: number | undefined;
  for (const phase of phases) {
    if (phase.kind !== "charge") lastHit = frameCount;
    frameCount += timelineStageFrameCount(phase.durationMs, recipe.fps);
  }
  const title = [...recipe.name].slice(0, 24).join("").trimEnd();
  const dryDescription = recipe.source === "local"
    ? phases.map(({ kind }) => ({ charge: "蓄力", strike: "打击", burst: "爆发" })[kind]).join(" → ")
    : recipe.dryDescription;
  return { ...recipe, name: title, description: recipe.name, dryDescription, timeline: phases, frameCount, impactFrame: lastHit ?? frameCount - 1 };
}

function readNumber(text: string): number {
  if (text === "半") return 0.5;
  if (/^\d/.test(text)) return Number(text);
  let value = 0;
  let digit = 0;
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  for (const ch of text.replaceAll("两", "二")) {
    if (units[ch]) {
      value += (digit || 1) * units[ch];
      digit = 0;
    } else {
      digit = "零一二三四五六七八九".indexOf(ch);
    }
  }
  return value + digit;
}

const durationToken = /(\d+(?:\.\d+)?|半|[零一二两三四五六七八九十百千]+)\s*(毫秒|秒钟?|ms|s)/i;
const durationAfter = new RegExp("^\\s*(?:持续|时长|约)?\\s*" + durationToken.source, "i");
const durationBefore = new RegExp(durationToken.source + "\\s*的?\\s*$", "i");
const hitCount = "(?:\\d+|[一二两三四五六七八九十]+)";
const strikeVerb = "(?:斩击|突刺|刺击|攻击|挥击|挥刀|出刀|横扫|发射|释放|击打|(?<=连)[击打]|斩|砍|劈|刺|打(?=出?\\s*" + hitCount + "))";
const actionToken = new RegExp([
  "(?<charge>蓄力|聚能|蓄能|充能)",
  "(?<burst>爆开|爆炸|爆裂|炸开|引爆|爆发|炸裂)",
  "(?:连续|连出)(?<bare>" + hitCount + ")(?:刀|剑|下)",
  "(?:(?<before>" + hitCount + ")(?:连|次|段))?(?:连续|连)?" + strikeVerb
    + "(?:出?\\s*(?<after>" + hitCount + ")\\s*(?:下|次|刀|击|段|剑))?",
].join("|"), "gu");
const negation = /(?:不要|不需要|不用|去掉|移除|禁用|取消|不带|不加|没有|无)(?:添加|带有|任何|加)?\s*$/u;

/** 离线识别常见中文的蓄力、连击与爆发描述。未指定节奏的技能名沿用原有预设。 */
function parseLocalTimeline(prompt: string): SkillTimelinePhase[] | undefined {
  const text = prompt.normalize("NFKC").replace(/最后(?:的)?一[击刀斩剑段]|收尾一击|尾击/g, "最后一下");
  const phases: SkillTimelinePhase[] = [];
  let previousEnd = 0;
  let hasTiming = false;
  for (const action of text.matchAll(actionToken)) {
    const before = text.slice(previousEnd, action.index);
    const end = action.index + action[0].length;
    const after = durationAfter.exec(text.slice(end));
    const duration = after ?? durationBefore.exec(before);
    previousEnd = end + (after?.[0].length ?? 0);
    if (negation.test(before)) continue;
    const { charge, burst, before: prefix, after: suffix, bare } = action.groups!;
    const kind = charge ? "charge" : burst ? "burst" : "strike";
    const countText = suffix ?? prefix ?? bare;
    const count = countText ? readNumber(countText) : 1;
    hasTiming ||= Boolean(duration || countText);
    let durationMs = { charge: 500, strike: 200, burst: 350 }[kind];
    if (duration) {
      const scale = /^(?:ms|毫秒)$/i.test(duration[2]!) ? 1 : 1000;
      durationMs = Math.round(readNumber(duration[1]!) * scale);
    }
    // “最后一下爆开”描述同一击；“三连斩后再爆炸”另加一段。
    if (kind === "burst" && before.includes("最后一下") && phases.at(-1)?.kind === "strike") phases.pop();
    if (count < 1 || phases.length + count > 8) return undefined;
    for (let index = 0; index < count; index += 1) phases.push({ kind, durationMs });
  }
  const hasSequence = phases.length > 1 && /[,，、。;；\s]|先|再|后|接着/u.test(text);
  return hasTiming || hasSequence ? validTimeline(phases) : undefined;
}

/** 技能名匹配原型与配色，带节奏的说明还会生成对应的分段配方。 */
export function buildLocalSkillRecipe(rawName: string, customSeed?: number): SkillBodyRecipe {
  const name = rawName.trim() || "次元斩击";
  const exact = SKILL_QUICK_SAMPLES.find((s) => s.name === name);
  const seed = customSeed ?? hashText(name);

  if (exact) {
    return {
      name: exact.name,
      archetype: exact.archetype,
      frameCount: 12,
      fps: 14,
      impactFrame: exact.impactFrame,
      seed,
      palette: {
        core: [...exact.palette.core] as Rgb,
        mid: [...exact.palette.mid] as Rgb,
        edge: [...exact.palette.edge] as Rgb,
        accent: [...exact.palette.accent] as Rgb,
      },
      dryPresetId: exact.dryPresetId,
      dryDescription: exact.dryDescription,
      sfxPrompt: exact.sfxPrompt,
      source: "local",
    };
  }

  const lower = name.toLowerCase();
  let archetype: SkillArchetype = "dimensional-slash";
  let dryPresetId = "dimensional-slash";
  let dryDescription = "三连破空斩 + 空间裂口重击";
  let impactFrame = 7;

  if (/炮|光束|激光|射线|beam|laser|cannon/.test(lower)) {
    archetype = "energy-beam";
    dryPresetId = "charged-beam";
    dryDescription = "高频聚能爬升 + 离子释放轰鸣";
    impactFrame = 5;
  } else if (/陨|砸|坠|地裂|锤|meteor|smash|slam|quake/.test(lower)) {
    archetype = "meteor-impact";
    dryPresetId = "meteor-drop";
    dryDescription = "高空呼啸坠落 + 震地重锤冲击";
    impactFrame = 6;
  } else if (/旋风|风暴|乱舞|连刺|飓|cyclone|flurry|whirl/.test(lower)) {
    archetype = "cyclone-flurry";
    dryPresetId = "gale-flurry";
    dryDescription = "高速多连风切 + 收尾回斩";
    impactFrame = 8;
  } else if (/阵|咒|术|圣光|治愈|封印|magic|arcane|rune|circle/.test(lower)) {
    archetype = "arcane-circle";
    dryPresetId = "arcane-pulse";
    dryDescription = "符文法阵展开 + 魔力扩散环波";
    impactFrame = 6;
  } else if (/突刺|枪|闪|雷|瞬|thrust|dash|blink|spear|thunder/.test(lower)) {
    archetype = "thunder-thrust";
    dryPresetId = "shadow-blink";
    dryDescription = "空气瞬时抽空 + 迅捷贯刺爆发";
    impactFrame = 6;
  } else if (/盾|护|壁|震波|吼|shield|aegis|burst|roar/.test(lower)) {
    archetype = "aegis-burst";
    dryPresetId = "dragon-roar";
    dryDescription = "力场共鸣蓄势 + 环形冲击弹反";
    impactFrame = 5;
  } else if (/重劈|巨剑|裂地|劈|cleave|heavy/.test(lower)) {
    archetype = "heavy-cleave";
    dryPresetId = "greatsword-cleave";
    dryDescription = "重型破风蓄力 + 宽幅重劈斩击";
    impactFrame = 6;
  }

  // 根据关键词确定色板，未命中则按种子选协调色板
  let palette: SkillPalette;
  if (/火|炎|焰|焚|烈|熔|fire|flame|blaze/.test(lower)) {
    palette = { core: [255, 250, 224], mid: [255, 118, 44], edge: [153, 27, 27], accent: [253, 224, 71] };
  } else if (/冰|霜|雪|寒|冻|ice|frost|cryo/.test(lower)) {
    palette = { core: [240, 252, 255], mid: [56, 189, 248], edge: [12, 74, 110], accent: [186, 230, 253] };
  } else if (/雷|电|霆|伏特|thunder|volt|lightning/.test(lower)) {
    palette = { core: [250, 245, 255], mid: [168, 85, 247], edge: [59, 7, 100], accent: [103, 232, 249] };
  } else if (/暗|影|虚空|渊|魔|void|dark|shadow/.test(lower)) {
    palette = { core: [243, 232, 255], mid: [124, 58, 237], edge: [38, 12, 78], accent: [232, 121, 249] };
  } else if (/风|疾|翠|毒|林|wind|gale|poison/.test(lower)) {
    palette = { core: [236, 253, 245], mid: [52, 211, 153], edge: [6, 78, 59], accent: [163, 230, 53] };
  } else if (/圣|金|阳|日|光|holy|gold|solar/.test(lower)) {
    palette = { core: [255, 253, 235], mid: [250, 204, 21], edge: [146, 64, 14], accent: [254, 240, 138] };
  } else {
    const sample = SKILL_QUICK_SAMPLES[seed % SKILL_QUICK_SAMPLES.length]!;
    palette = {
      core: [...sample.palette.core] as Rgb,
      mid: [...sample.palette.mid] as Rgb,
      edge: [...sample.palette.edge] as Rgb,
      accent: [...sample.palette.accent] as Rgb,
    };
  }

  return withTimeline({
    name,
    archetype,
    frameCount: 12,
    fps: 14,
    impactFrame,
    seed,
    palette,
    dryPresetId,
    dryDescription,
    sfxPrompt: `${name} game skill sound effect, crisp dry attack skeleton with clear transient impact`,
    source: "local",
  }, parseLocalTimeline(name));
}

export interface AiRecipePayload {
  archetype: SkillArchetype;
  frameCount: number;
  fps: number;
  impactFrame: number;
  palette: { core: string; mid: string; edge: string; accent: string };
  dryPresetId: string;
  dryDescription: string;
  sfxPrompt: string;
  recommendedTraits?: Array<{ id: TraitId; intensity?: number }>;
  recommendedElement?: { traitId: TraitId; elementId: ElementId } | null;
  timeline?: SkillTimelinePhase[];
}

const traitTerms: Array<[TraitId, RegExp]> = [
  ["afterimage", /残影|拖尾|尾迹|afterimage|trail/gi],
  ["glitch", /故障|撕裂|错位|glitch/gi],
  ["hitstop", /冲击帧|打击停顿|顿帧|卡肉|hitstop/gi],
  ["starburst", /星芒|闪星|十字星光|starburst/gi],
];
const elementTerms: Array<[ElementId, RegExp]> = [
  ["fire", /火焰|火元素|烈焰|火|fire|flame/gi],
  ["ice", /冰霜|冰元素|冰|霜|ice|frost/gi],
  ["lightning", /闪电|雷电|雷元素|雷|电弧|lightning|thunder/gi],
  ["dark", /暗影|暗元素|暗属性|暗系|黑暗|虚空|dark|void/gi],
];

function positiveMentions<Id>(text: string, terms: Array<[Id, RegExp]>) {
  return terms.flatMap(([id, pattern]) => {
    const match = [...text.matchAll(pattern)].find((m) => !negation.test(text.slice(0, m.index)));
    return match ? [{ id, index: match.index, end: match.index + match[0].length }] : [];
  }).sort((a, b) => a.index - b.index);
}

export function localSkillConnections(description: string): Pick<AiRecipePayload, "recommendedTraits" | "recommendedElement"> {
  const traits = positiveMentions(description, traitTerms);
  const [element] = positiveMentions(description, elementTerms);
  const recommendedTraits = traits.map(({ id }) => ({ id }));
  if (!element) return { recommendedTraits, recommendedElement: null };

  // 每个元素须经一个特性接入；优先使用描述中靠近该元素的特性。
  const defaultTrait: Record<ElementId, TraitId> = { fire: "afterimage", ice: "starburst", lightning: "glitch", dark: "glitch" };
  const distance = (trait: typeof traits[number]) => Math.max(0, element.index - trait.end, trait.index - element.end);
  const nearest = traits.slice().sort((a, b) => distance(a) - distance(b))[0];
  const traitId = nearest?.id ?? defaultTrait[element.id];
  if (!nearest) recommendedTraits.push({ id: traitId });
  return { recommendedTraits, recommendedElement: { traitId, elementId: element.id } };
}

/** 把后端 /api/ai/skill-recipe 返回的 JSON 安全规整为前端 SkillBodyRecipe。 */
export function applyAiSkillRecipe(raw: AiRecipePayload, skillName: string): SkillBodyRecipe {
  const fallback = buildLocalSkillRecipe(skillName);
  const archetype = SKILL_ARCHETYPES.includes(raw.archetype) ? raw.archetype : fallback.archetype;
  const frameCount = Math.max(8, Math.min(16, Math.round(raw.frameCount || 12)));
  const fps = Math.max(8, Math.min(24, Math.round(raw.fps || 14)));
  const impactFrame = Math.max(1, Math.min(frameCount - 2, Math.round(raw.impactFrame ?? Math.floor(frameCount * 0.55))));
  return withTimeline({
    name: skillName.trim() || fallback.name,
    archetype,
    frameCount,
    fps,
    impactFrame,
    seed: hashText(`${skillName}:${archetype}:${raw.palette?.mid ?? ""}`),
    palette: {
      core: hexToRgb(raw.palette?.core, fallback.palette.core),
      mid: hexToRgb(raw.palette?.mid, fallback.palette.mid),
      edge: hexToRgb(raw.palette?.edge, fallback.palette.edge),
      accent: hexToRgb(raw.palette?.accent, fallback.palette.accent),
    },
    dryPresetId: raw.dryPresetId || fallback.dryPresetId,
    dryDescription: raw.dryDescription?.trim() || fallback.dryDescription,
    sfxPrompt: raw.sfxPrompt?.trim() || fallback.sfxPrompt,
    source: "ai",
  }, validTimeline(raw.timeline) ?? fallback.timeline);
}
