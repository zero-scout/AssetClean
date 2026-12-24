// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import { fbm2 } from "../../core/math";
import { standardTimeline } from "../../core/timeline";
import type { TextureSampleContext, VfxTextureAsset } from "../../types";

const crescentBlade: VfxTextureAsset = {
  id: "crescent_blade",
  type: "texture",
  name: "月牙斩刃",
  description: "锐利锯齿白刃前沿 + 流速刻槽体块 + 暗影收边与尾部噪声撕裂",
  darkRim: true,
  audio: { material: "steel" },
  timeline: (life, revealFrac) => standardTimeline(life, revealFrac, { headPow: 2.8, hold: 0.08, thinOut: 0.52 }),
  sample(ctxOrS: TextureSampleContext | number) {
    const { s, v, rel = 1, life, erode = 0, seed } = ctxOrS as TextureSampleContext;
    const trailNoise = fbm2(s * 18 - life * 3.2, v * 4.5, seed);
    const trailCut = 0.24 + (1 - rel) * 0.28 + erode * 0.42;
    if (v < trailCut && trailNoise < 0.64 - v * 1.4) return 0;

    if (erode > 0.04) {
      const bite = fbm2(s * 14 + 4.1, v * 6.5 - life * 4.0, seed + 13);
      if (bite < erode * 0.78 + (1 - rel) * erode * 0.35) return 0;
    }

    const groove = fbm2(s * 5.5 - life * 2.0, v * 14.0, seed + 7);
    const tooth = (fbm2(s * 28, life * 4.0, seed + 3) - 0.5) * 0.14;
    const ve = v + tooth;

    if (ve > 0.9 && rel > 0.22 && erode < 0.52) return 6;
    if (ve > 0.74 || (rel > 0.93 && v > 0.45 && erode < 0.45)) return 5;
    if (ve > 0.48) return groove > 0.56 ? 4 : 3;
    if (ve > 0.24) return groove > 0.52 ? 3 : 2;
    return 1;
  },
};

export default crescentBlade;
