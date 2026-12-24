// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import type { VfxFile, VfxTemplateEntry } from "../types";
import aoeGravity from "./aoe_gravity.vfx.json";
import aoeNuclear from "./aoe_nuclear.vfx.json";
import attackCrescent from "./attack_crescent.vfx.json";
import attackFlameSlash from "./attack_flame_slash.vfx.json";
import castGather from "./cast_gather.vfx.json";
import impactHitBurst from "./impact_hit_burst.vfx.json";
import impactThunderSpark from "./impact_thunder_spark.vfx.json";
import movementDash from "./movement_dash.vfx.json";
import projectileArcaneBolt from "./projectile_arcane_bolt.vfx.json";
import projectileFireball from "./projectile_fireball.vfx.json";
import projectileFrostArrow from "./projectile_frost_arrow.vfx.json";
import projectileLaserBeam from "./projectile_laser_beam.vfx.json";
import statusBurnAura from "./status_burn_aura.vfx.json";
import statusFrostOrbit from "./status_frost_orbit.vfx.json";
import statusHolyShield from "./status_holy_shield.vfx.json";

function entry(fileName: string, raw: unknown): VfxTemplateEntry {
  const vfxFile = raw as VfxFile;
  return {
    id: vfxFile.id,
    fileName,
    name: vfxFile.name,
    category: vfxFile.category || "",
    subtype: vfxFile.subtype || "",
    elements: [...(vfxFile.elements || [])],
    file: vfxFile,
    vfxFile,
  };
}

export const BUILTIN_VFX_TEMPLATES: readonly VfxTemplateEntry[] = [
  entry("aoe_gravity.vfx.json", aoeGravity),
  entry("aoe_nuclear.vfx.json", aoeNuclear),
  entry("attack_crescent.vfx.json", attackCrescent),
  entry("attack_flame_slash.vfx.json", attackFlameSlash),
  entry("cast_gather.vfx.json", castGather),
  entry("impact_hit_burst.vfx.json", impactHitBurst),
  entry("impact_thunder_spark.vfx.json", impactThunderSpark),
  entry("movement_dash.vfx.json", movementDash),
  entry("projectile_arcane_bolt.vfx.json", projectileArcaneBolt),
  entry("projectile_fireball.vfx.json", projectileFireball),
  entry("projectile_frost_arrow.vfx.json", projectileFrostArrow),
  entry("projectile_laser_beam.vfx.json", projectileLaserBeam),
  entry("status_burn_aura.vfx.json", statusBurnAura),
  entry("status_frost_orbit.vfx.json", statusFrostOrbit),
  entry("status_holy_shield.vfx.json", statusHolyShield),
];

export function getBuiltinVfxTemplate(id: string): VfxTemplateEntry | undefined {
  return BUILTIN_VFX_TEMPLATES.find(t => t.id === id || t.fileName === id);
}

export type { VfxTemplateEntry };
