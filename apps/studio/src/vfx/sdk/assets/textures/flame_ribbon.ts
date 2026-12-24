// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { fbm2 } from "../../core/math";
import { standardTimeline } from "../../core/timeline";
import type { TextureSampleContext, VfxTextureAsset } from "../../types";

const flameRibbon: VfxTextureAsset = {
  id: "flame_ribbon",
  type: "texture",
  name: "炽焰火舌",
  description: "翻涌对流焰舌与卷曲暗烟涡洞，前沿白热核心，消散时冷却断焰",
  darkRim: true,
  audio: { material: "flame" },
  timeline: (life, revealFrac) => standardTimeline(life, revealFrac, { headPow: 2.2, hold: 0.12, thinOut: 0.42 }),
  sample(ctxOrS: TextureSampleContext | number) {
    const { s, v, rel = 1, life, erode = 0, seed } = ctxOrS as TextureSampleContext;
    const warp = (fbm2(s * 8 - life * 5.2, v * 4.5, seed) - 0.5) * 0.36;
    const n = fbm2(s * 11 - life * 6.5, (v + warp) * 5.0, seed + 11);
    const curl = fbm2(s * 22 - life * 8.0, v * 7.5, seed + 29);

    const core = 1 - Math.abs(v - 0.68) * 1.85;
    const heat = core + (n - 0.46) * 1.05 + (curl - 0.5) * 0.35 - erode * 0.72 - (1 - rel) * 0.18;

    if (heat < 0.18) return 0;
    if (heat > 0.88 && rel > 0.25) return 6;
    if (heat > 0.68) return 5;
    if (heat > 0.5) return 4;
    if (heat > 0.36) return 3;
    if (heat > 0.25) return 2;
    return 1;
  },
};

export default flameRibbon;
