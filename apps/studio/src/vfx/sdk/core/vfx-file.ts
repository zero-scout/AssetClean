// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { swordsmanDefaultCurve } from "../character/swordsman";
import type {
  CompiledLayer,
  CompiledTraitSlot,
  CompiledVfxProject,
  CustomShapeCurve,
  MotionSpec,
  Point2D,
  RibbonGeometry,
  VfxAssetRegistry,
  VfxEasing,
  VfxFile,
  VfxNode,
  VfxWire,
} from "../types";
import { BEAM_DEFAULTS, beamTotalFrames } from "./beam";
import { ELEMENT_IDS, PIXEL_NODE_TYPES } from "./categories";
import { EMITTER_DEFAULTS } from "./emitter";
import { PROJECTILE_DEFAULTS } from "./projectile";

export const VFX_FILE_FORMAT = "vfx-file/1";

let idCounter = 1;

function randId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid.replace(/-/g, "").slice(0, 8);
  return `vfx${(idCounter++).toString(36)}`;
}

let curveSeq = 1;

export function makeDefaultMotion(preset = "arc", enabled = false): MotionSpec {
  if (preset === "projectile") {
    return {
      enabled,
      points: [[18, 66], [46, 36], [82, 36], [108, 64]],
      easing: "linear",
    };
  }
  if (preset === "emitter") {
    return {
      enabled,
      points: [[36, 68], [52, 42], [76, 94], [92, 68]],
      easing: "easeInOut",
    };
  }
  return {
    enabled,
    points: [[28, 86], [48, 42], [80, 42], [100, 74]],
    easing: "easeOut",
  };
}

export function makeDefaultRibbonNode(id = "n_ribbon_1", x = 340, y = 120, name = "条带容器"): VfxNode {
  return {
    id,
    type: "ribbon",
    x,
    y,
    bypass: false,
    data: {
      name,
      seed: 101,
      frameStart: 5,
      frameEnd: 15,
      peakFrame: 10,
      zSplit: { enabled: false, at: 0.42, backFirst: true },
      geometry: {
        mode: "center",
        center: [[108, 108], [104, 24], [24, 16], [16, 86]],
        inner: [[113, 112], [94, 34], [12, 20], [10, 82]],
        width: { start: 0.08, peak: 15, end: 0.12, peakAt: 0.56 },
        bias: 0.25,
        flip: true,
      },
    },
  };
}

export const makeDefaultCurveNode = makeDefaultRibbonNode;

export function makeDefaultProjectileNode(id = "n_proj_1", x = 340, y = 120, name = "弹道飞行"): VfxNode {
  return {
    id,
    type: "projectile",
    x,
    y,
    bypass: false,
    data: {
      name,
      shape: "orb",
      path: "arc",
      easing: "linear",
      start: [18, 66],
      end: [108, 64],
      arcHeight: 16,
      waveAmp: 10,
      waveCycles: 2,
      frameStart: 1,
      frameEnd: 15,
      headRadius: 6,
      trailLen: 0.42,
      seed: 203,
      motion: makeDefaultMotion("projectile", false),
    },
  };
}

export function makeDefaultBeamNode(id = "n_beam_1", x = 340, y = 120, name = "激光射线"): VfxNode {
  return {
    id,
    type: "beam",
    x,
    y,
    bypass: false,
    data: {
      name,
      start: [14, 64],
      end: [114, 64],
      width: 14,
      frameStart: 1,
      chargeFrames: 4,
      holdFrames: 8,
      fadeFrames: 5,
      jagged: 0.15,
      pulseFreq: 2.0,
      endFlare: true,
      seed: 307,
    },
  };
}

export function makeDefaultEmitterNode(id = "n_emit_1", x = 340, y = 120, name = "循环状态"): VfxNode {
  return {
    id,
    type: "emitter",
    x,
    y,
    bypass: false,
    data: {
      name,
      pattern: "shield",
      count: 14,
      radius: 26,
      squash: 0.85,
      cycles: 1,
      size: 2.2,
      center: [64, 68],
      seed: 409,
      motion: makeDefaultMotion("emitter", false),
    },
  };
}

export interface CreateVfxFileOptions {
  preset?: string;
  id?: string;
  name?: string;
  category?: string;
  subtype?: string;
  elements?: string[];
  playback?: Partial<VfxFile["playback"]>;
  anchor?: Partial<VfxFile["anchor"]>;
  graph?: VfxFile["graph"];
  stage?: Partial<VfxFile["stage"]>;
  source?: string;
  prompt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export function createVfxFile(
  presetOrOpts: string | CreateVfxFileOptions = "curve",
  maybeOpts: CreateVfxFileOptions = {},
): VfxFile {
  const opts: CreateVfxFileOptions =
    typeof presetOrOpts === "object" && presetOrOpts !== null ? presetOrOpts : maybeOpts;
  const preset = typeof presetOrOpts === "string" ? presetOrOpts : opts.preset || "curve";
  const now = new Date().toISOString();

  let defaultGraph: VfxFile["graph"];
  let defaultAnchor = "weapon";
  let defaultPlayback = "oneshot";

  if (opts.graph) {
    defaultGraph = structuredClone(opts.graph);
  } else if (preset === "blank") {
    defaultGraph = { nodes: [], wires: [] };
  } else if (preset === "projectile") {
    defaultAnchor = "caster_to_target";
    defaultPlayback = "travel";
    defaultGraph = {
      nodes: [
        { id: "n_tex_1", type: "texture", x: 70, y: 70, data: { assetId: "flame_ribbon" } },
        { id: "n_pal_1", type: "palette", x: 70, y: 220, data: { assetId: "crimson" } },
        makeDefaultProjectileNode("n_proj_1", 360, 100, "主弹道"),
      ],
      wires: [
        { id: "w_1", from: "n_tex_1", to: "n_proj_1", port: "texture" },
        { id: "w_2", from: "n_pal_1", to: "n_proj_1", port: "palette" },
      ],
    };
  } else if (preset === "beam") {
    defaultAnchor = "caster_to_target";
    defaultPlayback = "travel";
    defaultGraph = {
      nodes: [
        { id: "n_pal_1", type: "palette", x: 70, y: 140, data: { assetId: "aurum" } },
        makeDefaultBeamNode("n_beam_1", 360, 100, "激光射线"),
      ],
      wires: [{ id: "w_1", from: "n_pal_1", to: "n_beam_1", port: "palette" }],
    };
  } else if (preset === "emitter" || preset === "status") {
    defaultAnchor = "body";
    defaultPlayback = "loop";
    defaultGraph = {
      nodes: [
        { id: "n_pal_1", type: "palette", x: 70, y: 140, data: { assetId: "aurum" } },
        makeDefaultEmitterNode("n_emit_1", 360, 100, "循环护盾"),
      ],
      wires: [{ id: "w_1", from: "n_pal_1", to: "n_emit_1", port: "palette" }],
    };
  } else if (preset === "body" || preset === "impact" || preset === "aoe") {
    defaultAnchor = preset === "aoe" ? "ground" : "target";
    const bodyId = preset === "aoe" ? "nuclear_plume" : "hit_burst";
    const palId = preset === "aoe" ? "crimson" : "aurum";
    defaultGraph = {
      nodes: [
        {
          id: "n_body_1",
          type: "body",
          x: 340,
          y: 120,
          data: { assetId: bodyId, frameStart: 0, offsetX: 0, offsetY: 0, scale: 1.0 },
        },
        { id: "n_pal_1", type: "palette", x: 70, y: 140, data: { assetId: palId } },
      ],
      wires: [{ id: "w_1", from: "n_pal_1", to: "n_body_1", port: "palette" }],
    };
  } else {
    defaultGraph = {
      nodes: [
        { id: "n_tex_1", type: "texture", x: 70, y: 80, data: { assetId: "crescent_blade" } },
        { id: "n_pal_1", type: "palette", x: 70, y: 240, data: { assetId: "azure" } },
        makeDefaultRibbonNode("n_ribbon_1", 360, 100, "主条带容器"),
      ],
      wires: [
        { id: "w_1", from: "n_tex_1", to: "n_ribbon_1", port: "texture" },
        { id: "w_2", from: "n_pal_1", to: "n_ribbon_1", port: "palette" },
      ],
    };
  }

  return {
    format: VFX_FILE_FORMAT,
    id: opts.id || randId(),
    name: opts.name || "新建特效",
    category: typeof opts.category === "string" ? opts.category : "",
    subtype: opts.subtype || "",
    elements: Array.isArray(opts.elements) ? [...opts.elements] : ["physical"],
    pipeline: "pixel",
    playback: {
      mode: opts.playback?.mode || defaultPlayback,
      frames: opts.playback?.frames ?? 20,
      fps: opts.playback?.fps ?? 24,
    },
    anchor: {
      type: opts.anchor?.type || defaultAnchor,
      offset: opts.anchor?.offset || [0, 0],
      scale: opts.anchor?.scale ?? 1,
    },
    graph: defaultGraph,
    stage: {
      scene: opts.stage?.scene || "cathedral",
      target: opts.stage?.target || "dummy",
      zoom: opts.stage?.zoom ?? 2,
      triggerFrame: opts.stage?.triggerFrame ?? 6,
    },
    meta: {
      source: opts.source || "user",
      prompt: opts.prompt ?? null,
      createdAt: opts.createdAt || now,
      updatedAt: opts.updatedAt || now,
    },
  };
}

const KNOWN_PRESETS = new Set(["blank", "curve", "ribbon", "projectile", "beam", "emitter", "status", "body", "impact", "aoe"]);

export function createEmptyVfxProject(opts: CreateVfxFileOptions | string = "blank"): VfxFile {
  if (typeof opts === "string") {
    if (KNOWN_PRESETS.has(opts)) {
      return createVfxFile(opts);
    }
    return createVfxFile("curve", { name: opts });
  }
  return createVfxFile(opts.preset || "blank", opts);
}

export function validateVfxFile(
  obj: unknown,
  registry: VfxAssetRegistry | null = null,
): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!obj || typeof obj !== "object") {
    return { ok: false, errors: ["文件内容必须是 JSON 对象"], warnings };
  }
  const f = obj as Partial<VfxFile>;
  if (f.format !== VFX_FILE_FORMAT) {
    errors.push(`format 必须为 "${VFX_FILE_FORMAT}"，当前为 "${String(f.format)}"`);
  }
  if (typeof f.name !== "string" || !f.name.trim()) {
    errors.push("name 必须为非空字符串");
  }
  if (f.pipeline && f.pipeline !== "pixel") {
    errors.push(`仅支持 pixel 管线，当前为 "${f.pipeline}"`);
  }
  if (!Array.isArray(f.elements)) {
    errors.push("elements 必须为数组");
  } else {
    for (const el of f.elements) {
      if (!(ELEMENT_IDS as readonly string[]).includes(el)) warnings.push(`未知元素标签: "${el}"`);
    }
  }
  if (!f.playback || typeof f.playback !== "object") {
    errors.push("缺少 playback 对象");
  } else {
    if (!["oneshot", "loop", "travel"].includes(f.playback.mode)) {
      errors.push(`无效 playback.mode: "${f.playback.mode}"`);
    }
    if (!(f.playback.frames >= 1 && f.playback.frames <= 240)) {
      errors.push("playback.frames 必须在 1..240 之间");
    }
    if (!(f.playback.fps >= 1 && f.playback.fps <= 60)) {
      errors.push("playback.fps 必须在 1..60 之间");
    }
  }
  if (!f.anchor || typeof f.anchor !== "object" || typeof f.anchor.type !== "string") {
    errors.push("缺少 anchor.type");
  }
  const wires = f.graph?.wires || f.graph?.edges;
  if (!f.graph || !Array.isArray(f.graph.nodes) || !Array.isArray(wires)) {
    errors.push("graph 必须包含 nodes 和 wires 数组");
  } else {
    const ids = new Set<string>();
    for (const n of f.graph.nodes) {
      if (!n.id || !n.type) {
        errors.push("节点缺少 id 或 type");
        continue;
      }
      if (ids.has(n.id)) errors.push(`重复节点 id: "${n.id}"`);
      ids.add(n.id);
      if (!PIXEL_NODE_TYPES.has(n.type)) {
        errors.push(`节点 "${n.id}" 类型 "${n.type}" 不受支持`);
      }
      if (registry && ["texture", "body", "trait", "element", "palette"].includes(n.type)) {
        const assetId = n.data?.assetId as string | undefined;
        if (!n.data?.custom && assetId && !registry.get(n.type as "texture", assetId)) {
          errors.push(`节点 "${n.id}" 引用了不存在的 ${n.type} 资产: "${assetId}"`);
        }
      }
    }
    for (const w of wires) {
      if (!ids.has(w.from) || !ids.has(w.to)) {
        errors.push(`连线 "${w.id || "?"}" 引用了不存在的节点 (${w.from} -> ${w.to})`);
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function migrateFromVfxGraph(oldProj: Record<string, unknown>): VfxFile {
  const rawNodes = structuredClone((oldProj?.nodes as Array<Record<string, unknown>>) || []);
  const rawWires = structuredClone((oldProj?.wires as Array<Record<string, unknown>>) || []);
  const stageNode = rawNodes.find(n => (n.type || n.kind) === "stage");
  const stageIds = new Set(rawNodes.filter(n => (n.type || n.kind) === "stage").map(n => n.id as string));

  const cleanNodes: VfxNode[] = rawNodes
    .filter(n => !stageIds.has(n.id as string))
    .map(n => {
      const type = String(n.type || n.kind || "");
      const data: Record<string, unknown> = { ...((n.data as Record<string, unknown>) || {}) };
      if (n.assetId && !data.assetId) data.assetId = n.assetId;
      if (n.params && !data.params) data.params = { ...(n.params as Record<string, unknown>) };
      return {
        id: String(n.id),
        type,
        x: Number(n.x ?? 100),
        y: Number(n.y ?? 100),
        bypass: Boolean(n.bypass),
        data,
      };
    });

  const cleanWires: VfxWire[] = rawWires
    .filter(w => !stageIds.has(String(w.from ?? w.fromNode)) && !stageIds.has(String(w.to ?? w.toNode)))
    .map(w => ({
      id: String(w.id || randId()),
      from: String(w.from ?? w.fromNode),
      to: String(w.to ?? w.toNode),
      port: String(w.port ?? w.toPort ?? w.fromPort ?? ""),
    }));

  const elMap: Record<string, string> = {
    fire: "fire",
    ice: "ice",
    thunder: "lightning",
    venom: "poison",
    void: "dark",
    holy: "holy",
  };
  const elements = [
    ...new Set(
      cleanNodes
        .filter(n => n.type === "element" && elMap[String(n.data?.assetId || "")])
        .map(n => elMap[String(n.data!.assetId)]!),
    ),
  ];

  const stageData = stageNode?.data as Record<string, unknown> | undefined;
  return createVfxFile("curve", {
    id: (oldProj?.id as string) || randId(),
    name: (oldProj?.name as string) || "导入的旧工程",
    elements: elements.length ? elements : ["physical"],
    graph: { nodes: cleanNodes, wires: cleanWires },
    stage: {
      scene: "cathedral",
      target: "dummy",
      zoom: 2,
      triggerFrame: Number(stageData?.triggerFrame ?? 9),
    },
    source: "user",
  });
}

function makeCurveLayerData(name = "主运动曲线", W = 128, H = 128, offset: Point2D = [0, 0]) {
  const base = swordsmanDefaultCurve(W, H).map(
    p => [Number((p[0] + offset[0]).toFixed(1)), Number((p[1] + offset[1]).toFixed(1))] as Point2D,
  );
  const inner: Point2D[] = [
    [base[0]![0] + 5, base[0]![1] + 4],
    [base[1]![0] - 10, base[1]![1] + 10],
    [base[2]![0] - 12, base[2]![1] + 4],
    [base[3]![0] - 6, base[3]![1] - 4],
  ];
  return {
    name,
    seed: 101 + curveSeq++ * 29,
    frameStart: 5,
    frameEnd: 15,
    peakFrame: 10,
    zSplit: { enabled: false, at: 0.42, backFirst: true },
    geometry: {
      mode: "center" as const,
      center: base,
      inner,
      width: { start: 0.08, peak: 14, end: 0.12, peakAt: 0.56 },
      bias: 0.25,
      flip: true,
    },
  };
}

function resolveElementPalette(wires: VfxWire[], byId: Map<string, VfxNode>, elemNodeId: string): string | null {
  const pw = wires.find(x => x.to === elemNodeId && x.port === "palette");
  const pn = pw ? byId.get(pw.from) : null;
  return pn && !pn.bypass && pn.type === "palette" ? ((pn.data?.assetId as string) || null) : null;
}

function collectLayerInputs(wires: VfxWire[], byId: Map<string, VfxNode>, targetId: string) {
  const incoming = wires.filter(w => w.to === targetId);
  let textureId = "crescent_blade";
  let paletteId: string | null = null;
  let elementId: string | null = null;
  let elementPaletteId: string | null = null;
  const traits: CompiledTraitSlot[] = [];

  for (const w of incoming) {
    const src = byId.get(w.from);
    if (!src || src.bypass) continue;
    if (w.port === "texture" && src.type === "texture") {
      textureId = (src.data?.assetId as string) || "crescent_blade";
    } else if (w.port === "palette" && src.type === "palette") {
      paletteId = (src.data?.assetId as string) || null;
    } else if (w.port === "element" && src.type === "element") {
      elementId = (src.data?.assetId as string) || null;
      elementPaletteId = resolveElementPalette(wires, byId, src.id);
    } else if (w.port === "trait" && src.type === "trait") {
      const ew = wires.find(x => x.to === src.id && x.port === "element");
      const en = ew ? byId.get(ew.from) : null;
      const validEl = Boolean(en && !en.bypass && en.type === "element");
      traits.push({
        instanceId: src.id,
        traitId: String(src.data?.assetId || ""),
        elementId: validEl ? ((en!.data?.assetId as string) || null) : null,
        paletteId: validEl ? resolveElementPalette(wires, byId, en!.id) : null,
        params: { ...((src.data?.params as Record<string, number>) || {}) },
      });
    }
  }
  return { textureId, paletteId, elementId, elementPaletteId, traits };
}

export interface CustomShapeEntry {
  id?: string;
  name?: string;
  seed?: number;
  frameCount?: number;
  curves?: CustomShapeCurve[];
}

export type CustomShapesLookup = Map<string, CustomShapeEntry> | Record<string, CustomShapeEntry>;

function lookupCustomShape(
  map: CustomShapesLookup | undefined,
  key: string | undefined,
): CustomShapeEntry | undefined {
  if (!map || !key) return undefined;
  if (map instanceof Map) return map.get(key);
  return map[key];
}

export function compileVfxGraphToProject(
  vfxFile: VfxFile,
  customShapesMap?: CustomShapesLookup,
  registry?: VfxAssetRegistry | null,
): CompiledVfxProject {
  const graph = vfxFile.graph || { nodes: [], wires: [] };
  const rawWires = graph.wires || graph.edges || [];
  const wires: VfxWire[] = rawWires.map(w => {
    const raw = w as unknown as Record<string, unknown>;
    return {
      id: w.id,
      from: String(w.from ?? raw.fromNode ?? ""),
      to: String(w.to ?? raw.toNode ?? ""),
      port: String(w.port ?? raw.toPort ?? raw.fromPort ?? ""),
    };
  });
  const byId = new Map((graph.nodes || []).map(n => [n.id, n]));
  const layers: CompiledLayer[] = [];
  const fps = vfxFile.playback?.fps || 24;
  let frameCount = vfxFile.playback?.frames || 20;

  for (const n of graph.nodes || []) {
    if (n.bypass) continue;
    const d = (n.data || {}) as Record<string, unknown>;

    if (n.type === "custom_shape") {
      const inp = collectLayerInputs(wires, byId, n.id);
      const shapeKey = (d.shapeId || d.customShapeId || d.assetId || n.id) as string;
      const extShape = lookupCustomShape(customShapesMap, shapeKey);
      const curves = ((d.curves as CustomShapeCurve[] | undefined)?.length
        ? (d.curves as CustomShapeCurve[])
        : extShape?.curves) || [];
      for (const c of curves) frameCount = Math.max(frameCount, (c.frameEnd ?? 12) + 3);
      const fc = (d.frameCount as number | undefined) ?? extShape?.frameCount;
      if (fc) frameCount = Math.max(frameCount, fc);
      layers.push({
        id: n.id,
        kind: "custom_shape",
        name: String(d.name || extShape?.name || "自定义形态"),
        hidden: false,
        seed: Number(d.seed || extShape?.seed || 501),
        paletteId: inp.paletteId,
        elementId: inp.elementId,
        elementPaletteId: inp.elementPaletteId,
        curves,
        traits: inp.traits,
      });
    } else if (n.type === "ribbon" || n.type === "curve") {
      const inp = collectLayerInputs(wires, byId, n.id);
      const hasTexWire = wires.some(w => w.to === n.id && w.port === "texture");
      const fEnd = Number(d.frameEnd ?? 15);
      frameCount = Math.max(frameCount, fEnd + 3);
      layers.push({
        id: n.id,
        kind: "ribbon",
        name: String(d.name || "条带斩击"),
        hidden: false,
        seed: Number(d.seed || 101),
        textureId: hasTexWire ? inp.textureId : String(d.brushId || inp.textureId || "crescent_blade"),
        paletteId: inp.paletteId,
        elementId: inp.elementId,
        elementPaletteId: inp.elementPaletteId,
        frameStart: Number(d.frameStart ?? 5),
        frameEnd: fEnd,
        peakFrame: Number(d.peakFrame ?? 10),
        zSplit: (d.zSplit as CompiledLayer["zSplit"]) || { enabled: false, at: 0.42, backFirst: true },
        geometry: (d.geometry as RibbonGeometry) || makeCurveLayerData().geometry,
        traits: inp.traits,
      });
    } else if (n.type === "projectile") {
      const inp = collectLayerInputs(wires, byId, n.id);
      const hasTex = wires.some(w => w.to === n.id && w.port === "texture");
      const fEnd = Number(d.frameEnd ?? PROJECTILE_DEFAULTS.frameEnd);
      frameCount = Math.max(frameCount, fEnd + 4);
      layers.push({
        id: n.id,
        kind: "projectile",
        name: String(d.name || "弹道飞行"),
        hidden: false,
        seed: Number(d.seed || PROJECTILE_DEFAULTS.seed),
        textureId: hasTex ? inp.textureId : null,
        paletteId: inp.paletteId,
        elementId: inp.elementId,
        elementPaletteId: inp.elementPaletteId,
        projectile: d,
        motion: (d.motion as MotionSpec | null) || null,
        frameStart: Number(d.frameStart ?? PROJECTILE_DEFAULTS.frameStart),
        frameEnd: fEnd,
        traits: inp.traits,
      });
    } else if (n.type === "beam") {
      const inp = collectLayerInputs(wires, byId, n.id);
      const hasTex = wires.some(w => w.to === n.id && w.port === "texture");
      const fStart = Number(d.frameStart ?? BEAM_DEFAULTS.frameStart);
      frameCount = Math.max(frameCount, fStart + beamTotalFrames(d) + 2);
      layers.push({
        id: n.id,
        kind: "beam",
        name: String(d.name || "激光射线"),
        hidden: false,
        seed: Number(d.seed || BEAM_DEFAULTS.seed),
        textureId: hasTex ? inp.textureId : null,
        paletteId: inp.paletteId,
        elementId: inp.elementId,
        elementPaletteId: inp.elementPaletteId,
        beam: d,
        frameStart: fStart,
        chargeFrames: Number(d.chargeFrames ?? BEAM_DEFAULTS.chargeFrames),
        holdFrames: Number(d.holdFrames ?? BEAM_DEFAULTS.holdFrames),
        fadeFrames: Number(d.fadeFrames ?? BEAM_DEFAULTS.fadeFrames),
        traits: inp.traits,
      });
    } else if (n.type === "emitter") {
      const inp = collectLayerInputs(wires, byId, n.id);
      layers.push({
        id: n.id,
        kind: "emitter",
        name: String(d.name || "循环状态"),
        hidden: false,
        seed: Number(d.seed || EMITTER_DEFAULTS.seed),
        paletteId: inp.paletteId,
        elementId: inp.elementId,
        elementPaletteId: inp.elementPaletteId,
        emitter: d,
        motion: (d.motion as MotionSpec | null) || null,
        traits: inp.traits,
      });
    } else if (n.type === "body") {
      const inp = collectLayerInputs(wires, byId, n.id);
      const bodyId = String(d.assetId || "hit_burst");
      const def = registry?.get("body", bodyId);
      const bodyFrames = Math.max(12, Math.round((def?.durationSec || 0.8) * fps));
      const fStart = Number(d.frameStart ?? 0);
      frameCount = Math.max(frameCount, fStart + bodyFrames);
      layers.push({
        id: n.id,
        kind: "body",
        name: def?.name || bodyId,
        hidden: false,
        seed: Number(d.seed || 109),
        bodyId,
        paletteId: inp.paletteId,
        elementId: inp.elementId,
        elementPaletteId: inp.elementPaletteId,
        frameStart: fStart,
        offsetX: Number(d.offsetX ?? 0),
        offsetY: Number(d.offsetY ?? 0),
        scale: Number(d.scale ?? 1),
        motion: (d.motion as MotionSpec | null) || null,
        traits: inp.traits,
      });
    }
  }

  return {
    id: vfxFile.id,
    name: vfxFile.name,
    stage: {
      width: vfxFile.stage?.width ?? 128,
      height: vfxFile.stage?.height ?? 128,
    },
    clip: { frameCount: Math.min(96, frameCount), fps },
    layers,
  };
}

export type { VfxEasing };
