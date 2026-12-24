// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import type {
  CompiledLayer,
  CompiledTraitSlot,
  CompiledVfxProject,
  CustomShapeCurve,
  MotionSpec,
  RenderClipResult,
  RenderedFramePair,
  RgbColor,
  TraitStage,
  VfxAssetRegistry,
  VfxBodyAsset,
  VfxElementAsset,
  VfxTelemetry,
  VfxTextureAsset,
  VfxTraitAsset,
} from "../types";
import { renderBeamFrame } from "./beam";
import { ArcCurve } from "./bezier";
import { composeSurface } from "./compositor";
import { renderCustomShapeFrame } from "./custom-shape";
import { renderEmitterFrame } from "./emitter";
import { IndexSurface } from "./index-surface";
import { clamp, easeInOutCubic, easeOutCubic, mulberry32 } from "./math";
import { renderProjectileFrame } from "./projectile";
import { buildRibbon, rasterizeRibbon, type BuiltRibbon } from "./ribbon";

export const TRAIT_STAGES: readonly TraitStage[] = ["trail", "surface", "deform", "overlay"];
export const DEFAULT_TEXTURE = "crescent_blade";
export const WHITE_BOX_PALETTE = "mono";

const NEEDS_FIELDS_TRAITS = new Set(["edge_crackle", "fbm_erosion"]);
const STATEFUL_TRAITS = new Set(["afterimage"]);

export function resolveLayerPalette(layer: CompiledLayer, registry: VfxAssetRegistry): readonly RgbColor[] {
  if (layer.paletteId) {
    const p = registry.get("palette", layer.paletteId);
    if (p?.rgb) return p.rgb;
  }
  return registry.get("palette", WHITE_BOX_PALETTE)!.rgb!;
}

export function layerLife(layer: CompiledLayer, frame: number): { life: number; revealFrac: number } {
  const fStart = layer.frameStart ?? 0;
  const fEnd = layer.frameEnd ?? fStart;
  const peak = layer.peakFrame ?? Math.round((fStart + fEnd) * 0.5);
  const n = Math.max(1, fEnd - fStart + 1);
  const i = frame - fStart;
  return {
    life: (i + 0.55) / n,
    revealFrac: clamp((peak - fStart + 0.55) / n, 0.08, 0.95),
  };
}

export function sortedTraitSlots(layer: CompiledLayer, registry: VfxAssetRegistry) {
  return (layer.traits || [])
    .map(slot => ({ slot, def: registry.get("trait", slot.traitId) }))
    .filter((x): x is { slot: CompiledTraitSlot; def: VfxTraitAsset } => Boolean(x.def))
    .sort((a, b) => TRAIT_STAGES.indexOf(a.def.stage) - TRAIT_STAGES.indexOf(b.def.stage));
}

export function traitParams(def: VfxTraitAsset, slot: CompiledTraitSlot): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, spec] of Object.entries(def.params || {})) {
    out[k] = slot.params?.[k] ?? spec.value;
  }
  return out;
}

function blendOver(dst: Uint8ClampedArray, src: Uint8ClampedArray): void {
  for (let i = 0; i < dst.length; i += 4) {
    const sa = src[i + 3]!;
    if (sa === 0) continue;
    if (sa === 255 || dst[i + 3] === 0) {
      dst[i] = src[i]!;
      dst[i + 1] = src[i + 1]!;
      dst[i + 2] = src[i + 2]!;
      dst[i + 3] = sa;
      continue;
    }
    const a = sa / 255;
    const da = dst[i + 3]! / 255;
    const oa = a + da * (1 - a);
    const inv = 1 / oa;
    dst[i] = (src[i]! * a + dst[i]! * da * (1 - a)) * inv;
    dst[i + 1] = (src[i + 1]! * a + dst[i + 1]! * da * (1 - a)) * inv;
    dst[i + 2] = (src[i + 2]! * a + dst[i + 2]! * da * (1 - a)) * inv;
    dst[i + 3] = oa * 255;
  }
}

interface PreparedTrait {
  slot: CompiledTraitSlot;
  def: VfxTraitAsset;
  params: Record<string, number>;
  bound: VfxElementAsset | null;
  boundPal: readonly RgbColor[] | null;
  needsFields: boolean;
}

interface PreparedLayer {
  layer: CompiledLayer;
  kind: string;
  isBody: boolean;
  isRibbon: boolean;
  body: VfxBodyAsset | null;
  tex: VfxTextureAsset | null;
  ribbon: BuiltRibbon | null;
  motionObj: MotionSpec | null;
  motionCurve: ArcCurve | null;
  basePal: readonly RgbColor[];
  baseElement: VfxElementAsset | null;
  baseElementPal: readonly RgbColor[] | null;
  traits: PreparedTrait[];
  hasStateful: boolean;
}

function prepareLayer(layer: CompiledLayer, registry: VfxAssetRegistry): PreparedLayer {
  const basePal = resolveLayerPalette(layer, registry);
  const baseElement = layer.elementId ? registry.get("element", layer.elementId) : null;
  const baseElementPal = layer.elementPaletteId ? registry.get("palette", layer.elementPaletteId)?.rgb || null : null;
  const traits: PreparedTrait[] = sortedTraitSlots(layer, registry).map(({ slot, def }) => ({
    slot,
    def,
    params: traitParams(def, slot),
    bound: slot.elementId ? registry.get("element", slot.elementId) : null,
    boundPal: slot.paletteId ? registry.get("palette", slot.paletteId)?.rgb || null : null,
    needsFields: NEEDS_FIELDS_TRAITS.has(def.id),
  }));
  const kind = layer.kind || "ribbon";
  const isBody = kind === "body";
  const isRibbon = kind === "ribbon" || kind === "curve";
  const body = isBody ? registry.get("body", layer.bodyId) : null;
  const tex = isRibbon
    ? registry.get("texture", layer.textureId) || registry.get("texture", DEFAULT_TEXTURE)
    : (kind === "projectile" || kind === "beam") && layer.textureId
      ? registry.get("texture", layer.textureId)
      : null;
  const ribbon = isRibbon && layer.geometry ? buildRibbon(layer.geometry) : null;
  const projMotion = (layer.projectile as { motion?: MotionSpec } | undefined)?.motion;
  const emitMotion = (layer.emitter as { motion?: MotionSpec } | undefined)?.motion;
  const motionObj = layer.motion || projMotion || emitMotion || null;
  const projPath = (layer.projectile as { path?: string } | undefined)?.path;
  const motionCurve =
    motionObj && motionObj.points?.length === 4 && (motionObj.enabled || projPath === "curve")
      ? new ArcCurve(motionObj.points)
      : null;
  const hasStateful = traits.some(t => STATEFUL_TRAITS.has(t.def.id));
  return {
    layer,
    kind,
    isBody,
    isRibbon,
    body,
    tex,
    ribbon,
    motionObj,
    motionCurve,
    basePal,
    baseElement,
    baseElementPal,
    traits,
    hasStateful,
  };
}

function applyMotionEasing(u: number, easing?: string): number {
  const t = clamp(u, 0, 1);
  if (easing === "accel") return t * t;
  if (easing === "easeOut") return easeOutCubic(t);
  if (easing === "easeInOut") return easeInOutCubic(t);
  return t;
}

function isPreparedLayerActiveOnFrame(prep: PreparedLayer, f: number, fps: number): boolean {
  const { layer, kind, isBody, body, ribbon, tex } = prep;
  if (kind === "custom_shape") {
    const curves = (layer.curves || layer.customShape?.curves || []) as CustomShapeCurve[];
    if (!curves.length) return false;
    for (let i = 0; i < curves.length; i++) {
      const c = curves[i]!;
      const fStart = c.frameStart ?? 0;
      const fEnd = Math.max(fStart + 1, c.frameEnd ?? 12);
      if (f >= fStart && f <= fEnd) return true;
    }
    return false;
  }
  if (kind === "projectile") {
    const cfg = (layer.projectile || layer) as { frameStart?: number; frameEnd?: number };
    const fStart = cfg.frameStart ?? 1;
    const fEnd = Math.max(fStart + 1, cfg.frameEnd ?? 15);
    return f >= fStart && f <= fEnd;
  }
  if (kind === "beam") {
    const cfg = (layer.beam || layer) as {
      frameStart?: number;
      chargeFrames?: number;
      holdFrames?: number;
      fadeFrames?: number;
    };
    const fStart = cfg.frameStart ?? 1;
    const chargeF = Math.max(0, cfg.chargeFrames ?? 4);
    const holdF = Math.max(1, cfg.holdFrames ?? 8);
    const fadeF = Math.max(1, cfg.fadeFrames ?? 5);
    const localF = f - fStart;
    return localF >= 0 && localF < chargeF + holdF + fadeF;
  }
  if (kind === "emitter") {
    return true;
  }
  if (isBody) {
    if (!body) return false;
    const localT = (f - (layer.frameStart || 0)) / fps;
    return localT >= 0 && localT <= body.durationSec;
  }
  if (!ribbon || !tex) return false;
  return f >= (layer.frameStart ?? 0) && f <= (layer.frameEnd ?? 0);
}

function renderPreparedLayerFrame(
  prep: PreparedLayer,
  f: number,
  project: CompiledVfxProject,
  surf: IndexSurface,
  tmpSurf: IndexSurface,
  layerStates: Record<string, Record<string, unknown>>,
  outFront: Uint8ClampedArray | null,
  outBack: Uint8ClampedArray | null,
  registry: VfxAssetRegistry,
  skipCompose = false,
  outFrameHolder: { pair: RenderedFramePair | null } | null = null,
): VfxTelemetry | null {
  const { layer, kind, isBody, body, tex, ribbon, motionObj, motionCurve, basePal, baseElement, baseElementPal, traits } =
    prep;
  const { width: W, height: H } = project.stage;
  const fps = project.clip.fps || 24;
  if (!isPreparedLayerActiveOnFrame(prep, f, fps)) return null;
  let tele: VfxTelemetry | null = null;
  let impact = 0;
  let life = 0;

  surf.clear();
  if (kind === "custom_shape") {
    tele = renderCustomShapeFrame(surf, layer as unknown as Record<string, unknown>, registry, f);
    if (!tele) return null;
    life = clamp(f / Math.max(1, project.clip.frameCount - 1));
    impact = tele.impact || 0;
  } else if (kind === "projectile") {
    tele = renderProjectileFrame(surf, layer as unknown as Record<string, unknown>, tex, f, motionCurve);
    if (!tele) return null;
    const fS = layer.frameStart ?? 1;
    const fE = Math.max(fS + 1, layer.frameEnd ?? 15);
    life = clamp((f - fS) / Math.max(1, fE - fS));
    impact = tele.impact || 0;
  } else if (kind === "beam") {
    tele = renderBeamFrame(surf, layer as unknown as Record<string, unknown>, tex, f);
    if (!tele) return null;
    const fS = layer.frameStart ?? 1;
    const tot = Math.max(4, (layer.chargeFrames ?? 4) + (layer.holdFrames ?? 8) + (layer.fadeFrames ?? 5));
    life = clamp((f - fS) / tot);
    impact = tele.impact || 0;
  } else if (kind === "emitter") {
    tele = renderEmitterFrame(
      surf,
      layer as unknown as Record<string, unknown>,
      f,
      project.clip.frameCount,
      motionCurve,
    );
    if (!tele) return null;
    life = (f % Math.max(1, project.clip.frameCount)) / Math.max(1, project.clip.frameCount);
    impact = tele.impact || 0;
  } else if (isBody) {
    if (!body) return null;
    const localT = (f - (layer.frameStart || 0)) / fps;
    if (localT < 0 || localT > body.durationSec) return null;
    life = clamp(localT / Math.max(0.01, body.durationSec));
    let ox = layer.offsetX || 0;
    let oy = layer.offsetY || 0;
    if (motionCurve && motionObj?.enabled) {
      const mu = applyMotionEasing(life, motionObj.easing);
      const mp = motionCurve.at(mu);
      ox += mp.x - W * 0.5;
      oy += mp.y - H * 0.5;
    }
    const sc = clamp(layer.scale ?? 1, 0.25, 2.5);
    if (ox === 0 && oy === 0 && Math.abs(sc - 1) < 0.01) {
      tele = (body.draw(surf, localT) as VfxTelemetry | null | undefined) || null;
    } else {
      tmpSurf.clear();
      tele = (body.draw(tmpSurf, localT) as VfxTelemetry | null | undefined) || null;
      if (tele) {
        const cx = W * 0.5;
        const cy = H * 0.5;
        const inv = 1 / sc;
        for (let y = 1; y < H - 1; y++) {
          const sy = Math.round((y - cy - oy) * inv + cy);
          if (sy < 1 || sy >= H - 1) continue;
          const sRow = sy * W;
          const dRow = y * W;
          for (let x = 1; x < W - 1; x++) {
            const sx = Math.round((x - cx - ox) * inv + cx);
            if (sx < 1 || sx >= W - 1) continue;
            const si = sRow + sx;
            const lv = tmpSurf.level[si]!;
            if (lv > 0) surf.put(x, y, lv, tmpSurf.flowX[si], tmpSurf.flowY[si], -1, tmpSurf.zone[si]);
            if (tmpSurf.light[si]! > 0.05) surf.light[dRow + x] = surf.light[dRow + x]! + tmpSurf.light[si]!;
          }
        }
        tele = {
          ...tele,
          headX: clamp((tele.headX - cx) * sc + cx + ox, 0, W),
          headY: clamp((tele.headY - cy) * sc + cy + oy, 0, H),
        };
      }
    }
    if (!tele) return null;
    impact = tele.impact || 0;
  } else {
    if (!ribbon || !tex) return null;
    if (f < (layer.frameStart ?? 0) || f > (layer.frameEnd ?? 0)) return null;
    const ll = layerLife(layer, f);
    life = ll.life;
    const tl = tex.timeline(life, ll.revealFrac);
    tele = rasterizeRibbon(surf, ribbon, tex, tl, { seed: layer.seed, zSplit: layer.zSplit });
    if (!tele) return null;
    impact = f === layer.peakFrame ? 1 : f === (layer.peakFrame ?? -99) + 1 ? 0.65 : 0;
  }

  const palettes: (readonly RgbColor[])[] = [basePal];
  const ctxBase = { frame: f, life, impact, seed: layer.seed || 101, tele, stage: project.stage };
  let fieldsDirty = true;

  if (baseElement) {
    surf.computeFields(10);
    fieldsDirty = false;
    let elTint = 0;
    if (baseElementPal) {
      elTint = palettes.length;
      palettes.push(baseElementPal);
    }
    surf.activeTint = elTint;
    baseElement.decorate(surf, surf.edgePoints, { ...ctxBase, rng: mulberry32((layer.seed || 7) * 31 + f * 977) });
    fieldsDirty = true;
  }

  for (const t of traits) {
    if (t.needsFields && fieldsDirty) {
      surf.computeFields(10);
      fieldsDirty = false;
    }
    const element = t.bound || baseElement;
    let tintSlot = 0;
    if (t.boundPal) {
      tintSlot = palettes.length;
      palettes.push(t.boundPal);
    }
    surf.activeTint = tintSlot;
    surf.activeZone = 0;
    t.def.apply(
      surf,
      {
        ...ctxBase,
        element,
        state: layerStates[t.slot.instanceId] || (layerStates[t.slot.instanceId] = {}),
        rng: mulberry32((layer.seed || 7) * 131 + f * 7919 + tintSlot * 17),
      },
      t.params,
    );
    fieldsDirty = true;
  }

  if (!skipCompose) {
    const front = outFront ?? new Uint8ClampedArray(W * H * 4);
    const back = outBack ?? new Uint8ClampedArray(W * H * 4);
    composeSurface(surf, palettes, front, back, 0.85);
    if (outFrameHolder) outFrameHolder.pair = { front, back };
  }
  return { ...tele, layerId: layer.id, frame: f, impact };
}

function paletteRgbSignature(rgb: readonly RgbColor[] | null | undefined): string {
  if (!rgb || rgb.length === 0) return "";
  let out = "";
  for (let i = 0; i < rgb.length; i++) {
    const c = rgb[i]!;
    out += (i > 0 ? ";" : "") + `${c[0]},${c[1]},${c[2]}`;
  }
  return out;
}

function layerCacheKey(
  layer: CompiledLayer,
  W: number,
  H: number,
  N: number,
  fps: number,
  registry: VfxAssetRegistry,
): string {
  const pal = resolveLayerPalette(layer, registry);
  let palSig = paletteRgbSignature(pal);
  if (layer.elementPaletteId) {
    palSig += `|e:${paletteRgbSignature(registry.get("palette", layer.elementPaletteId)?.rgb)}`;
  }
  if (layer.traits?.length) {
    for (let i = 0; i < layer.traits.length; i++) {
      const pid = layer.traits[i]!.paletteId;
      if (pid) palSig += `|t${i}:${paletteRgbSignature(registry.get("palette", pid)?.rgb)}`;
    }
  }
  return `${W}x${H}@${N}/${fps}|${JSON.stringify(layer)}|${palSig}`;
}

export interface CachedLayerResult {
  frames: Array<RenderedFramePair | null>;
  telemetry: VfxTelemetry[];
}

export function renderClip(
  project: CompiledVfxProject,
  registry: VfxAssetRegistry,
  layerCache: Map<string, CachedLayerResult> | null = null,
): RenderClipResult {
  const { width: W, height: H } = project.stage;
  const N = project.clip.frameCount;
  const fps = project.clip.fps || 24;
  const layers = project.layers.filter(l => !l.hidden);

  const surf = new IndexSurface(W, H);
  const tmpSurf = new IndexSurface(W, H);
  const frames: RenderedFramePair[] = Array.from({ length: N }, () => ({
    front: new Uint8ClampedArray(W * H * 4),
    back: new Uint8ClampedArray(W * H * 4),
  }));
  const telemetry: VfxTelemetry[] = [];

  for (const layer of layers) {
    const key = layerCache ? layerCacheKey(layer, W, H, N, fps, registry) : null;
    let cached = key && layerCache ? layerCache.get(key) || null : null;

    if (!cached) {
      const prep = prepareLayer(layer, registry);
      const layerStates: Record<string, Record<string, unknown>> = {};
      const lFrames: Array<RenderedFramePair | null> = new Array(N);
      const lTele: VfxTelemetry[] = [];
      const outFrameHolder: { pair: RenderedFramePair | null } = { pair: null };
      for (let f = 0; f < N; f++) {
        if (!isPreparedLayerActiveOnFrame(prep, f, fps)) {
          lFrames[f] = null;
          continue;
        }
        outFrameHolder.pair = null;
        const t = renderPreparedLayerFrame(
          prep,
          f,
          project,
          surf,
          tmpSurf,
          layerStates,
          null,
          null,
          registry,
          false,
          outFrameHolder,
        );
        if (t && outFrameHolder.pair) {
          lFrames[f] = outFrameHolder.pair;
          lTele.push(t);
        } else {
          lFrames[f] = null;
        }
      }
      cached = { frames: lFrames, telemetry: lTele };
      if (layerCache && key) {
        layerCache.set(key, cached);
        if (layerCache.size > 48) {
          const oldest = layerCache.keys().next().value;
          if (oldest !== undefined) layerCache.delete(oldest);
        }
      }
    } else if (layerCache && key) {
      layerCache.delete(key);
      layerCache.set(key, cached);
    }

    for (let f = 0; f < N; f++) {
      const cf = cached.frames[f];
      if (!cf) continue;
      blendOver(frames[f]!.front, cf.front);
      blendOver(frames[f]!.back, cf.back);
    }
    for (const t of cached.telemetry) telemetry.push(t);
  }

  return { width: W, height: H, frameCount: N, fps, frames, telemetry };
}

export function renderClipFrame(
  project: CompiledVfxProject,
  registry: VfxAssetRegistry,
  targetFrame: number,
): RenderedFramePair {
  const { width: W, height: H } = project.stage;
  const N = project.clip.frameCount;
  const fTarget = clamp(targetFrame, 0, N - 1);
  const layers = project.layers.filter(l => !l.hidden);
  const surf = new IndexSurface(W, H);
  const tmpSurf = new IndexSurface(W, H);
  const front = new Uint8ClampedArray(W * H * 4);
  const back = new Uint8ClampedArray(W * H * 4);

  const fps = project.clip.fps || 24;
  for (const layer of layers) {
    const prep = prepareLayer(layer, registry);
    if (!isPreparedLayerActiveOnFrame(prep, fTarget, fps)) continue;
    const layerStates: Record<string, Record<string, unknown>> = {};
    if (prep.hasStateful) {
      const startF = Math.max(layer.frameStart || 0, fTarget - 3);
      for (let f = startF; f < fTarget; f++) {
        if (!isPreparedLayerActiveOnFrame(prep, f, fps)) continue;
        renderPreparedLayerFrame(prep, f, project, surf, tmpSurf, layerStates, null, null, registry, true);
      }
    }
    renderPreparedLayerFrame(prep, fTarget, project, surf, tmpSurf, layerStates, front, back, registry, false);
  }

  return { front, back };
}
