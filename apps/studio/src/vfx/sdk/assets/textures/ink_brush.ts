// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { fbm2, hash2 } from "../../core/math";
import { standardTimeline } from "../../core/timeline";
import type { TextureSampleContext, VfxTextureAsset } from "../../types";

const inkBrush: VfxTextureAsset = {
  id: "ink_brush",
  type: "texture",
  name: "水墨飞白",
  description: "浓墨厚涂与干笔飞白留白并存，外刃留锐利亮锋，消散时飞白断丝",
  darkRim: false,
  audio: { material: "air" },
  timeline: (life, revealFrac) => standardTimeline(life, revealFrac, { headPow: 2.3, hold: 0.14, thinOut: 0.32 }),
  sample(ctxOrS: TextureSampleContext | number) {
    const { s, v, rel = 1, life, erode = 0, seed } = ctxOrS as TextureSampleContext;
    const warp = (fbm2(s * 4.5, 1.3, seed) - 0.5) * 0.18;
    const bristle = Math.sin((v + warp) * Math.PI * 6.5) * 0.5 + 0.5;
    const streak = fbm2(s * 3.2 - life * 1.4, v * 16.0, seed + 5);
    const ink = bristle * 0.52 + streak * 0.58 - erode * 0.62 - (1 - rel) * 0.22;

    if (ink < 0.34) return 0;
    if (v < 0.18 && hash2(Math.floor(s * 48), Math.floor(v * 20), seed) < 0.42) return 0;

    if (v > 0.9 && rel > 0.35 && erode < 0.45) return 6;
    if (v > 0.78 && ink > 0.55) return 5;
    if (ink > 0.7) return 3;
    if (ink > 0.52) return 2;
    return 1;
  },
};

export default inkBrush;
