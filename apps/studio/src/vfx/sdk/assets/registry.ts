// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { hexToRgb } from "../core/math";
import type {
  VfxAssetRegistry,
  VfxAssetType,
  VfxBodyAsset,
  VfxElementAsset,
  VfxPaletteAsset,
  VfxTextureAsset,
  VfxTraitAsset,
} from "../types";
import bodies from "./bodies/index";
import elements from "./elements/index";
import palettes from "./palettes/index";
import arcLightning from "./textures/arc_lightning";
import crescentBlade from "./textures/crescent_blade";
import flameRibbon from "./textures/flame_ribbon";
import inkBrush from "./textures/ink_brush";
import shardEdge from "./textures/shard_edge";
import afterimage from "./traits/afterimage";
import crossFlare from "./traits/cross_flare";
import edgeCrackle from "./traits/edge_crackle";
import fbmErosion from "./traits/fbm_erosion";
import glitchTear from "./traits/glitch_tear";
import impactFrame from "./traits/impact_frame";
import shockRings from "./traits/shock_rings";

export const ASSET_TYPES: readonly VfxAssetType[] = ["texture", "body", "trait", "element", "palette"];

function prepareAsset<T extends object>(a: T): T {
  const rec = a as Record<string, unknown>;
  const base: Record<string, unknown> = { ...rec };
  const pal = (rec.palette || rec.colors) as string[] | undefined;
  if (Array.isArray(pal)) base.rgb = pal.map(hexToRgb);
  return base as T;
}

export const BUILTIN = {
  texture: [crescentBlade, inkBrush, arcLightning, flameRibbon, shardEdge].map(prepareAsset) as VfxTextureAsset[],
  body: bodies.map(prepareAsset) as VfxBodyAsset[],
  trait: [afterimage, edgeCrackle, fbmErosion, glitchTear, impactFrame, crossFlare, shockRings].map(
    prepareAsset,
  ) as VfxTraitAsset[],
  element: elements.map(prepareAsset) as VfxElementAsset[],
  palette: palettes.map(prepareAsset) as VfxPaletteAsset[],
};

export function createRegistry(
  customPalettes: readonly object[] = [],
  extraAssets: readonly object[] = [],
): VfxAssetRegistry {
  const maps: Record<VfxAssetType, Map<string, Record<string, unknown>>> = {
    texture: new Map(BUILTIN.texture.map(a => [a.id, a as unknown as Record<string, unknown>])),
    body: new Map(BUILTIN.body.map(a => [a.id, a as unknown as Record<string, unknown>])),
    trait: new Map(BUILTIN.trait.map(a => [a.id, a as unknown as Record<string, unknown>])),
    element: new Map(BUILTIN.element.map(a => [a.id, a as unknown as Record<string, unknown>])),
    palette: new Map(BUILTIN.palette.map(a => [a.id, a as unknown as Record<string, unknown>])),
  };

  const register = (type: VfxAssetType, asset: Record<string, unknown>) => {
    const id = asset?.id;
    if (!maps[type] || typeof id !== "string" || !id) return;
    maps[type].set(id, prepareAsset({ ...asset, type }));
  };

  for (const cp of customPalettes) {
    register("palette", { ...(cp as Record<string, unknown>), custom: true });
  }
  for (const ex of extraAssets) {
    const rec = ex as Record<string, unknown>;
    const t = rec?.type as VfxAssetType | undefined;
    if (t && rec?.id) register(t, { ...rec, aiGenerated: true });
  }

  return {
    get: ((type: VfxAssetType, id?: string | null) =>
      id ? maps[type]?.get(id) || null : null) as VfxAssetRegistry["get"],
    list: ((type: VfxAssetType) => [...(maps[type]?.values() || [])]) as VfxAssetRegistry["list"],
    register,
  };
}
