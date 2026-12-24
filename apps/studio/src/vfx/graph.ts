import {
  ELEMENT_DEFS,
  ELEMENT_ORDER,
  TRAIT_DEFS,
  TRAIT_ORDER,
  type ConnectionValidation,
  type DspStepReport,
  type ElementId,
  type ElementNodeState,
  type ForgeGraphState,
  type GraphEdge,
  type SkillBodyRecipe,
  type TraitId,
  type TraitNodeState,
} from "./types";
import type { ImmutableDryAudio } from "../audio/wav";

/**
 * 组合式节点图拓扑逻辑（纯函数，无 UI 依赖）：
 * - 元素节点（上方）拥有菱形输出口，只能接入左侧特性节点的菱形输入口，严禁直连右侧主体卡！
 * - 特性节点（左侧纵列）拥有圆形输出口，全部汇入右侧主体卡左侧同一个统一输入口。
 */

export const TRAIT_ELEMENT_COMBO_NAMES: Record<TraitId, Record<ElementId, { title: string; visual: string; dsp: string }>> = {
  afterimage: {
    fire: {
      title: "炽焰回声",
      visual: "点阵残影转为炽焰余烬 + 向上热浮力飘移 + 火星爆裂颗粒",
      dsp: "多抽头立体声延迟注入炽焰过载饱和 + 爆裂火星微粒回声",
    },
    ice: {
      title: "霜雾幻影",
      visual: "冰蓝结晶残影 + 缓慢冷雾下沉 + 霜晶闪烁微屑",
      dsp: "延迟回声叠加高频冰晶谐振泛音 + 清冽高通尾韵",
    },
    lightning: {
      title: "雷掣残影",
      visual: "高压紫蓝残影高频瞬跳 + 残影间电弧微放电",
      dsp: "立体声延迟抽头加入环调电弧嗡鸣 + 静电劈啪闪跳",
    },
    dark: {
      title: "幽影回溯",
      visual: "暗紫虚空残影向心回吸 + 蚀影暗边扩散",
      dsp: "延迟抽头压暗低通 + 反向暗涌回吸尾声",
    },
  },
  glitch: {
    fire: {
      title: "热浪熔裂",
      visual: "横向热浪折射切片 + 熔岩橙红通道撕裂 + 灼烧噪点",
      dsp: "微切片卡顿叠加炽热饱和削波 + 焦灼爆裂降采样",
    },
    ice: {
      title: "晶格断层",
      visual: "冰晶棱镜横向错位 + 寒霜青白断层边沿",
      dsp: "降采样微切片注入玻璃碎裂瞬态颗粒 + 冷硬高频齿感",
    },
    lightning: {
      title: "高压电弧撕裂",
      visual: "撕裂断层间拉出锯齿高压电弧 + 强电磁色差抖动",
      dsp: "微切片卡顿叠加强方波高压脉冲 + 尖锐降采样电击感",
    },
    dark: {
      title: "虚空裂隙",
      visual: "空间切口呈纯黑虚空裂纹 + 暗紫反转扫描带",
      dsp: "卡顿切片伴随降调坍缩 + 空洞梳状滤波器共振",
    },
  },
  hitstop: {
    fire: {
      title: "熔核爆震帧",
      visual: "黑白高反差冲击帧 + 炽红熔核放射速度线爆燃",
      dsp: "撞击前真空抽空 + 超低频重锤叠加爆燃热浪冲击波",
    },
    ice: {
      title: "绝对零度定格",
      visual: "霜白高反差冻结帧 + 寒冰裂纹放射线瞬时定格",
      dsp: "真空急冻静音抽吸 + 冰川重锤与脆裂冰响叠加",
    },
    lightning: {
      title: "雷霆一闪帧",
      visual: "瞬态电白反相冲击帧 + 贯屏高压闪电裂痕",
      dsp: "撞击前静默抽空 + 雷霆重锤伴随近距雷暴裂响",
    },
    dark: {
      title: "黑洞坍缩帧",
      visual: "极暗黑核反转冲击帧 + 向心紫黑引力波纹",
      dsp: "反向引力抽空 + 32Hz 极深渊次低频重锤",
    },
  },
  starburst: {
    fire: {
      title: "日珥星爆",
      visual: "炽白核心过载 + 金红日珥十字星芒爆发",
      dsp: "金属清鸣转为炽亮铜管泛音 + 灼热星辉高频尾音",
    },
    ice: {
      title: "冰晶极光",
      visual: "冰钻冷白核心 + 钻石折射十字星芒与极光彩带",
      dsp: "冰晶风铃清鸣 + 大九度纯晶泛音列星辉拖尾",
    },
    lightning: {
      title: "等离子星芒",
      visual: "白炽电浆核心 + 高频闪烁十字电芒火花",
      dsp: "高能等离子高频振铃 + 调制电光泛音闪耀",
    },
    dark: {
      title: "日蚀星辉",
      visual: "暗核日蚀光环 + 幽紫锐利十字星芒微闪",
      dsp: "神秘暗调金属泛音 + 空灵幽暗日蚀共鸣尾音",
    },
  },
};

export function traitElementComboInfo(traitId: TraitId, elementId: ElementId | null) {
  if (!elementId) {
    const def = TRAIT_DEFS[traitId];
    return { title: def.name, visual: def.visualDesc, dsp: def.dspDesc };
  }
  return TRAIT_ELEMENT_COMBO_NAMES[traitId][elementId];
}

/** 创建 ComfyUI / Blender 风格的默认节点排布（上方元素层、左侧特性纵列、右侧主体卡）。 */
export function createDefaultGraphState(options: { generatedTraits?: boolean } = {}): ForgeGraphState {
  const generated = options.generatedTraits ?? false;
  return {
    bodyPos: { x: 556, y: 192 },
    elements: {
      fire: { id: "fire", intensity: 0.9, x: 24, y: 22 },
      ice: { id: "ice", intensity: 0.85, x: 204, y: 22 },
      lightning: { id: "lightning", intensity: 0.88, x: 384, y: 22 },
      dark: { id: "dark", intensity: 0.86, x: 564, y: 22 },
    },
    traits: {
      afterimage: {
        id: "afterimage",
        generated,
        enabled: true,
        intensity: 0.85,
        connectedToBody: false,
        injectedElement: null,
        x: 34,
        y: 184,
      },
      glitch: {
        id: "glitch",
        generated,
        enabled: true,
        intensity: 0.78,
        connectedToBody: false,
        injectedElement: null,
        x: 34,
        y: 308,
      },
      hitstop: {
        id: "hitstop",
        generated,
        enabled: true,
        intensity: 0.88,
        connectedToBody: false,
        injectedElement: null,
        x: 34,
        y: 432,
      },
      starburst: {
        id: "starburst",
        generated,
        enabled: true,
        intensity: 0.82,
        connectedToBody: false,
        injectedElement: null,
        x: 34,
        y: 556,
      },
    },
  };
}

export type PortKind = "element-out" | "trait-in-diamond" | "trait-out" | "body-in";

export interface PortRef {
  kind: PortKind;
  nodeId: string;
}

/**
 * 校验节点间连线是否符合三层架构拓扑约束：
 * 1. 元素输出口（element-out）严禁直连主体输入口（body-in）！
 * 2. 元素只能注入已生成的特性节点的菱形口（trait-in-diamond）。
 * 3. 特性输出口（trait-out）只能连入主体卡统一输入口（body-in）。
 */
export function validateConnection(from: PortRef, to: PortRef, state: ForgeGraphState): ConnectionValidation {
  // 支持反向拖线（从输入口拖回输出口）自动归一方向
  let src = from;
  let dst = to;
  if (
    (from.kind === "body-in" && (to.kind === "trait-out" || to.kind === "element-out")) ||
    (from.kind === "trait-in-diamond" && to.kind === "element-out")
  ) {
    src = to;
    dst = from;
  }

  if (src.kind === "element-out" && dst.kind === "body-in") {
    return {
      valid: false,
      code: "element_cannot_connect_body",
      reason: "拓扑约束：元素不能直接连主体，请拖入左侧任意特性节点的菱形口（◇），由特性传导至主体。",
    };
  }

  if (src.kind === "element-out" && dst.kind === "trait-in-diamond") {
    const elementId = src.nodeId as ElementId;
    const traitId = dst.nodeId as TraitId;
    if (!ELEMENT_DEFS[elementId] || !TRAIT_DEFS[traitId]) {
      return { valid: false, code: "invalid_port", reason: "无效的元素或特性端口。" };
    }
    const trait = state.traits[traitId];
    if (!trait.generated) {
      return { valid: false, code: "trait_not_generated", reason: "请先点击「批量生成 4 个特性」激活特性节点，再注入元素。" };
    }
    if (trait.injectedElement === elementId) {
      return { valid: false, code: "duplicate", reason: `${ELEMENT_DEFS[elementId].name}已注入「${TRAIT_DEFS[traitId].name}」。` };
    }
    return { valid: true };
  }

  if (src.kind === "trait-out" && dst.kind === "body-in") {
    const traitId = src.nodeId as TraitId;
    if (!TRAIT_DEFS[traitId]) {
      return { valid: false, code: "invalid_port", reason: "无效的特性输出口。" };
    }
    const trait = state.traits[traitId];
    if (!trait.generated) {
      return { valid: false, code: "trait_not_generated", reason: "该特性尚未生成，请先点击「批量生成 4 个特性」。" };
    }
    if (trait.connectedToBody) {
      return { valid: false, code: "duplicate", reason: `「${TRAIT_DEFS[traitId].name}」已接入主体输入口。` };
    }
    return { valid: true };
  }

  return {
    valid: false,
    code: "invalid_port",
    reason: "端口类型不匹配：元素连特性菱形口（◇），特性连主体左侧输入口（●）。",
  };
}

/** 按校验结果安全应用连线，返回新状态（纯函数）。 */
export function applyConnection(
  from: PortRef,
  to: PortRef,
  state: ForgeGraphState,
): { ok: true; next: ForgeGraphState; summary: string } | { ok: false; validation: Extract<ConnectionValidation, { valid: false }> } {
  const validation = validateConnection(from, to, state);
  if (!validation.valid) return { ok: false, validation };

  let src = from;
  let dst = to;
  if (
    (from.kind === "body-in" && to.kind === "trait-out") ||
    (from.kind === "trait-in-diamond" && to.kind === "element-out")
  ) {
    src = to;
    dst = from;
  }

  if (src.kind === "element-out" && dst.kind === "trait-in-diamond") {
    const elementId = src.nodeId as ElementId;
    const traitId = dst.nodeId as TraitId;
    const combo = traitElementComboInfo(traitId, elementId);
    const next: ForgeGraphState = {
      ...state,
      traits: {
        ...state.traits,
        [traitId]: {
          ...state.traits[traitId],
          injectedElement: elementId,
        },
      },
    };
    return {
      ok: true,
      next,
      summary: `${ELEMENT_DEFS[elementId].name}已注入「${TRAIT_DEFS[traitId].name}」→ 升级为【${combo.title}】`,
    };
  }

  const traitId = src.nodeId as TraitId;
  const next: ForgeGraphState = {
    ...state,
    traits: {
      ...state.traits,
      [traitId]: {
        ...state.traits[traitId],
        connectedToBody: true,
        enabled: true,
      },
    },
  };
  const el = next.traits[traitId].injectedElement;
  const combo = traitElementComboInfo(traitId, el);
  return {
    ok: true,
    next,
    summary: `已接入特性【${combo.title}】到主体层`,
  };
}

/** 断开指定连线。 */
export function disconnectEdge(edgeId: string, state: ForgeGraphState): ForgeGraphState {
  if (edgeId.startsWith("trait:")) {
    const traitId = edgeId.slice("trait:".length) as TraitId;
    if (!state.traits[traitId]) return state;
    return {
      ...state,
      traits: {
        ...state.traits,
        [traitId]: { ...state.traits[traitId], connectedToBody: false },
      },
    };
  }
  if (edgeId.startsWith("elem:")) {
    const traitId = edgeId.split("->")[1] as TraitId | undefined;
    if (!traitId || !state.traits[traitId]) return state;
    return {
      ...state,
      traits: {
        ...state.traits,
        [traitId]: { ...state.traits[traitId], injectedElement: null },
      },
    };
  }
  return state;
}

/** 从当前图状态推导所有渲染连线。 */
export function deriveGraphEdges(state: ForgeGraphState): GraphEdge[] {
  const edges: GraphEdge[] = [];
  for (const traitId of TRAIT_ORDER) {
    const trait = state.traits[traitId];
    if (!trait.generated) continue;
    if (trait.injectedElement) {
      const elDef = ELEMENT_DEFS[trait.injectedElement];
      edges.push({
        id: `elem:${trait.injectedElement}->${traitId}`,
        kind: "element-to-trait",
        fromId: trait.injectedElement,
        toId: traitId,
        color: elDef.color,
        secondaryColor: elDef.secondaryColor,
      });
    }
    if (trait.connectedToBody) {
      const traitDef = TRAIT_DEFS[traitId];
      const elDef = trait.injectedElement ? ELEMENT_DEFS[trait.injectedElement] : undefined;
      edges.push({
        id: `trait:${traitId}`,
        kind: "trait-to-body",
        fromId: traitId,
        toId: "body",
        color: elDef ? elDef.color : traitDef.color,
        secondaryColor: elDef ? traitDef.color : undefined,
      });
    }
  }
  return edges;
}

/** 提取已生效（已生成 + 已启用 + 已连入主体）的特性节点列表。 */
export function getActiveTraits(state: ForgeGraphState): TraitNodeState[] {
  return TRAIT_ORDER.map((id) => state.traits[id]).filter((t) => t.generated && t.enabled && t.connectedToBody);
}

/** 统计已生效（被连入有效特性）的独立元素注入数。 */
export function countActiveElementInjections(state: ForgeGraphState): number {
  return getActiveTraits(state).filter((t) => t.injectedElement !== null).length;
}

export interface BakeSignatures {
  /** 仅编码已生效特性及其注入元素的拓扑关系（与节点坐标 x/y 及滑条强度完全解耦）。 */
  topologySignature: string;
  /** 编码已生效特性与注入元素的完整参数（与节点坐标 x/y 及未接入滑条完全解耦）。 */
  fullSignature: string;
}

export interface BakeInput {
  traits: TraitNodeState[];
  elements: Record<ElementId, ElementNodeState>;
}

/** 从节点图派生拓扑签名与完整烘焙签名，用于增量视觉与防抖音频 DSP 调度。 */
export function deriveBakeSignatures(state: ForgeGraphState): BakeSignatures {
  const topoParts: string[] = [];
  const fullParts: string[] = [];
  for (const tid of TRAIT_ORDER) {
    const t = state.traits[tid];
    if (!t.generated || !t.enabled || !t.connectedToBody) {
      topoParts.push("");
      fullParts.push("");
      continue;
    }
    const el = t.injectedElement;
    const elInt = el ? state.elements[el].intensity : 0;
    topoParts.push(`${tid}:${el ?? ""}`);
    fullParts.push(`${tid}:${t.intensity}:${el ?? ""}:${elInt}`);
  }
  return {
    topologySignature: topoParts.join("|"),
    fullSignature: fullParts.join("|"),
  };
}

/**
 * 派生端口几何布局签名（仅依赖节点坐标与卡片结构变化，与强度滑条完全解耦），
 * 避免高频拖动滑条时重复触发端口 DOM 测量与强制回流。
 */
export function derivePortLayoutSignature(state: ForgeGraphState): string {
  const elemParts = ELEMENT_ORDER.map((eid) => {
    const e = state.elements[eid];
    return `${eid}:${e.x},${e.y}`;
  });
  const traitParts = TRAIT_ORDER.map((tid) => {
    const t = state.traits[tid];
    return `${tid}:${t.x},${t.y},${t.generated ? 1 : 0},${t.connectedToBody ? 1 : 0},${t.injectedElement ?? ""}`;
  });
  return `body:${state.bodyPos.x},${state.bodyPos.y}|${elemParts.join(";")}|${traitParts.join(";")}`;
}

/** 将烘焙签名还原为纯烘焙输入，避免节点位置变化引起无意义的对象引用刷新。 */
export function buildBakeInputFromSignature(fullSignature: string): BakeInput {
  const baseState = createDefaultGraphState({ generatedTraits: true });
  const traits: TraitNodeState[] = [];
  const elements: Record<ElementId, ElementNodeState> = { ...baseState.elements };
  for (const entry of fullSignature.split("|")) {
    if (!entry) continue;
    const [tidRaw, intRaw, elRaw, elIntRaw] = entry.split(":");
    const tid = tidRaw as TraitId;
    if (!TRAIT_DEFS[tid]) continue;
    const el = elRaw && ELEMENT_DEFS[elRaw as ElementId] ? (elRaw as ElementId) : null;
    const intensity = Number(intRaw);
    if (el) {
      const parsedElInt = Number(elIntRaw);
      elements[el] = {
        ...elements[el],
        intensity: Number.isFinite(parsedElInt) ? parsedElInt : elements[el].intensity,
      };
    }
    traits.push({
      ...baseState.traits[tid],
      generated: true,
      enabled: true,
      connectedToBody: true,
      intensity: Number.isFinite(intensity) ? intensity : baseState.traits[tid].intensity,
      injectedElement: el,
    });
  }
  return { traits, elements };
}

/** 构造右侧实时状态面板展示的分层 DSP / 视觉信号链说明。 */
export function deriveSignalChain(
  recipe: SkillBodyRecipe,
  dryAudio: ImmutableDryAudio,
  state: ForgeGraphState,
): DspStepReport[] {
  const steps: DspStepReport[] = [
    {
      layer: "dry",
      id: "body-dry",
      title: `${recipe.name} · 原始干声骨架`,
      badge: `只读锁定 #${dryAudio.fingerprint.slice(0, 6)}`,
      color: "#94a3b8",
      visualSummary: `128×128 像素几何场（${recipe.frameCount} 帧 · 命中帧 F${recipe.impactFrame + 1}）`,
      dspSummary: `${dryAudio.description}（不可变干声基底，挂任何特性均不改写原采样）`,
    },
  ];

  for (const trait of getActiveTraits(state)) {
    const tDef = TRAIT_DEFS[trait.id];
    const elDef = trait.injectedElement ? ELEMENT_DEFS[trait.injectedElement] : undefined;
    const combo = traitElementComboInfo(trait.id, trait.injectedElement);
    steps.push({
      layer: elDef ? "element-trait" : "trait",
      id: trait.id,
      title: combo.title,
      badge: elDef ? `${tDef.shortName} × ${elDef.name} · ${Math.round(trait.intensity * 100)}%` : `${tDef.name} · ${Math.round(trait.intensity * 100)}%`,
      color: elDef ? elDef.color : tDef.color,
      secondaryColor: elDef ? tDef.color : undefined,
      visualSummary: combo.visual,
      dspSummary: combo.dsp,
      ...(elDef ? { elementId: elDef.id } : {}),
    });
  }

  return steps;
}

/** 推导随当前渲染链动态变色的波形配色梯度。 */
export function deriveWaveformColors(state: ForgeGraphState): string[] {
  const active = getActiveTraits(state);
  if (active.length === 0) return ["#64748b", "#94a3b8"];
  const colors: string[] = [];
  for (const trait of active) {
    if (trait.injectedElement) {
      const el = ELEMENT_DEFS[trait.injectedElement];
      colors.push(el.color, el.secondaryColor);
    } else {
      colors.push(TRAIT_DEFS[trait.id].color);
    }
  }
  return colors.length === 1 ? [colors[0]!, colors[0]!] : colors;
}

/** 快速构造“三层完全体”演示图状态（4 特性全部生成并接入主体 + 火元素注入残影拖尾 → 炽焰回声）。 */
export function createFullComboGraphState(): ForgeGraphState {
  const base = createDefaultGraphState({ generatedTraits: true });
  return {
    ...base,
    traits: {
      afterimage: { ...base.traits.afterimage, connectedToBody: true, injectedElement: "fire" },
      glitch: { ...base.traits.glitch, connectedToBody: true },
      hitstop: { ...base.traits.hitstop, connectedToBody: true },
      starburst: { ...base.traits.starburst, connectedToBody: true },
    },
  };
}

export { ELEMENT_ORDER, TRAIT_ORDER };
