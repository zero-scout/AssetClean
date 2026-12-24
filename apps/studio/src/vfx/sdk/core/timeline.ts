// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

import type { VfxTimelineResult } from "../types";
import { clamp, easeInOutCubic } from "./math";

export interface TimelineOptions {
  headPow?: number;
  hold?: number;
  tailReach?: number;
  thinOut?: number;
}

export function standardTimeline(life: number, revealFrac: number, o: TimelineOptions = {}): VfxTimelineResult {
  const reveal = clamp(life / Math.max(0.02, revealFrac));
  const head = 1 - Math.pow(1 - reveal, o.headPow ?? 2.4);
  const hold = o.hold ?? 0.12;
  const tailStart = revealFrac + hold * (1 - revealFrac);
  const erode = clamp((life - tailStart) / Math.max(0.05, 1 - tailStart));
  const tail = Math.min(head - 0.002, easeInOutCubic(erode) * (o.tailReach ?? 1));
  const thin = 1 - (o.thinOut ?? 0.55) * erode;
  return { life, reveal, head, tail: Math.max(0, tail), thin, erode };
}
