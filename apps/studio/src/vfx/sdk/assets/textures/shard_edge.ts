// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { fbm2, hash2 } from "../../core/math";
import { standardTimeline } from "../../core/timeline";
import type { TextureSampleContext, VfxTextureAsset } from "../../types";

const shardEdge: VfxTextureAsset = {
  id: "shard_edge",
  type: "texture",
  name: "晶刃破片",
  description: "硬切面棱晶锯齿带，明暗双切面立体反光，消散时整块碎晶崩落",
  darkRim: true,
  audio: { material: "glass" },
  timeline: (life, revealFrac) => standardTimeline(life, revealFrac, { headPow: 2.9, hold: 0.12, thinOut: 0.22 }),
  sample(ctxOrS: TextureSampleContext | number) {
    const { s, v, rel = 1, erode = 0, seed } = ctxOrS as TextureSampleContext;
    const pos = s * 15 + fbm2(s * 3.5, 0.5, seed) * 1.6;
    const seg = Math.floor(pos);
    const local = pos - seg;
    const h = hash2(seg, 7, seed);
    if (h < erode * 1.15 - rel * 0.18) return 0;

    const apex = 0.35 + h * 0.35;
    const slope = local < apex ? local / apex : (1 - local) / Math.max(0.01, 1 - apex);
    const toothDepth = 0.28 + slope * (0.52 + h * 0.24);
    const distFromOuter = 1 - v;
    if (distFromOuter > toothDepth) return 0;

    const leadingFace = local >= apex;
    if (distFromOuter < 0.08 || Math.abs(local - apex) < 0.06) return 6;
    if (distFromOuter > toothDepth - 0.12) return 1;
    return leadingFace ? (distFromOuter < 0.35 ? 5 : 4) : distFromOuter < 0.32 ? 3 : 2;
  },
};

export default shardEdge;
