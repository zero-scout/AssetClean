// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import type { RgbColor, VfxTextureAsset } from "../types";
import { composeSurface } from "./compositor";
import { IndexSurface } from "./index-surface";
import { buildRibbon, rasterizeRibbon } from "./ribbon";

export function renderTexturePreview(
  texture: VfxTextureAsset,
  w: number,
  h: number,
  paletteRgb: readonly RgbColor[],
): Uint8ClampedArray {
  const surf = new IndexSurface(w, h);
  const geom = {
    mode: "center" as const,
    center: [[3, h * 0.66], [w * 0.33, h * 0.12], [w * 0.66, h * 0.12], [w - 3, h * 0.66]] as [number, number][],
    width: { start: 0.1, peak: h * 0.42, end: 0.2, peakAt: 0.55 },
    bias: 0.25,
    flip: true,
  };
  const tl = texture.timeline(0.52, 0.5);
  rasterizeRibbon(surf, buildRibbon(geom), texture, tl, { seed: 3 });
  const front = new Uint8ClampedArray(w * h * 4);
  const back = new Uint8ClampedArray(w * h * 4);
  composeSurface(surf, [paletteRgb], front, back, 0);
  return front;
}
