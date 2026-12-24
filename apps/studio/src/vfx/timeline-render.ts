import { synthesizePresetSfx } from "../audio/sfx-library";
import { createImmutableDryAudio, DEFAULT_SAMPLE_RATE, type ImmutableDryAudio } from "../audio/wav";
import type { Pixels } from "../tools/image";
import { bakeBodyFrames } from "./pixel-engine";
import { timelineStageFrameCount } from "./recipes";
import type { SkillArchetype, SkillBodyRecipe } from "./types";

/** Play one attack from the existing pixel renderer. The two multi-hit bodies use
 * a single cleave so an explicit three-strike timeline really has three attacks. */
const CLEAVE = { body: "heavy-cleave", first: 5, last: 19, sound: "blade-hit", onset: 0.05 } as const;
const ATTACK_CLIPS: Record<SkillArchetype, {
  body: SkillArchetype; first: number; last: number; sound: string; onset: number;
}> = {
  "dimensional-slash": CLEAVE,
  "heavy-cleave": CLEAVE,
  "cyclone-flurry": CLEAVE,
  "energy-beam": { body: "energy-beam", first: 11, last: 22, sound: "pixel-laser", onset: 0.01 },
  "meteor-impact": { body: "meteor-impact", first: 6, last: 22, sound: "heavy-smash", onset: 0.03 },
  "arcane-circle": { body: "arcane-circle", first: 7, last: 22, sound: "metal-parry", onset: 0.01 },
  "thunder-thrust": { body: "thunder-thrust", first: 7, last: 22, sound: "thunder-strike", onset: 0.06 },
  "aegis-burst": { body: "aegis-burst", first: 6, last: 22, sound: "shield-deflect", onset: 0.03 },
};

function sampleClip(clip: Pixels[], first: number, last: number, frame: number, length: number): Pixels {
  const progress = frame / Math.max(1, length - 1);
  return clip[first + Math.round((last - first) * progress)];
}

/** Alpha composite the explosion over the last strike without modifying cached frames. */
function overlayFrame(base: Pixels, overlay: Pixels): Pixels {
  const data = new Uint8ClampedArray(base.data);
  for (let i = 0; i < data.length; i += 4) {
    const over = overlay.data[i + 3] / 255;
    if (!over) continue;
    const under = (data[i + 3] / 255) * (1 - over);
    const alpha = over + under;
    for (let c = 0; c < 3; c += 1) {
      data[i + c] = (overlay.data[i + c] * over + data[i + c] * under) / alpha;
    }
    data[i + 3] = 255 * alpha;
  }
  return { ...base, data };
}

function writeCharge(left: Float32Array, right: Float32Array, start: number, end: number, seed: number, rate: number) {
  let phase = 0;
  const frequency = 145 + (seed >>> 0) % 80;
  for (let i = start; i < end; i += 1) {
    const t = (i - start) / (end - start);
    phase += 2 * Math.PI * frequency * (1 + 2.2 * t * t) / rate;
    const fade = Math.min(1, (end - i - 1) / (rate * 0.006));
    const gain = 0.21 * Math.sqrt(t) * fade;
    left[i] = gain * (Math.sin(phase) + 0.24 * Math.sin(2 * phase));
    right[i] = gain * (Math.sin(phase) + 0.24 * Math.sin(2 * phase + 0.22));
  }
}

/** Place the hit transient on the stage boundary; preserve its natural pitch and
 * decay even if the user leaves a long pause before the next attack. */
function mixHit(left: Float32Array, right: Float32Array, start: number, end: number,
  sound: ImmutableDryAudio, onsetSec: number, gain: number) {
  const onset = Math.round(onsetSec * sound.sampleRate);
  const count = Math.min(end - start, sound.left.length - onset);
  const ramp = Math.max(1, Math.min(Math.round(sound.sampleRate * 0.003), Math.floor(count / 2)));
  for (let i = 0; i < count; i += 1) {
    const fade = Math.min(1, i / ramp, (count - i - 1) / ramp) * gain;
    left[start + i] += sound.left[onset + i] * fade;
    right[start + i] += sound.right[onset + i] * fade;
  }
}

function timedStages(recipe: SkillBodyRecipe) {
  const stages = recipe.timeline ?? [];
  if (!stages.length) throw new Error("技能时间线为空");
  let frame = 0;
  return stages.map(({ kind, durationMs }) => {
    const count = timelineStageFrameCount(durationMs, recipe.fps);
    const startFrame = frame;
    frame += count;
    return { kind, count, startFrame, endFrame: frame };
  });
}

/** Preset-library playback can rebuild just the immutable audio take. */
export function renderTimelineDryAudio(recipe: SkillBodyRecipe, sampleRate = DEFAULT_SAMPLE_RATE): ImmutableDryAudio {
  const stages = timedStages(recipe);
  const rate = Math.max(8000, Math.min(192000, Math.round(sampleRate || DEFAULT_SAMPLE_RATE)));
  const sampleAt = (frame: number) => Math.round(frame * rate / recipe.fps);
  const sampleCount = sampleAt(stages[stages.length - 1].endFrame);
  const left = new Float32Array(sampleCount);
  const right = new Float32Array(sampleCount);
  let hitSound: ImmutableDryAudio | undefined;
  let boomSound: ImmutableDryAudio | undefined;
  const clip = ATTACK_CLIPS[recipe.archetype];
  for (const stage of stages) {
    const start = sampleAt(stage.startFrame);
    const end = sampleAt(stage.endFrame);
    if (stage.kind === "charge") {
      writeCharge(left, right, start, end, recipe.seed, rate);
      continue;
    }
    hitSound ??= synthesizePresetSfx(clip.sound, { seed: recipe.seed, sampleRate: rate });
    const burst = stage.kind === "burst";
    if (burst) {
      boomSound ??= synthesizePresetSfx("fire-burst", { seed: recipe.seed, sampleRate: rate });
      mixHit(left, right, start, end, boomSound, 0.04, 0.62);
    }
    mixHit(left, right, start, end, hitSound, clip.onset, burst ? 0.46 : 0.78);
  }
  return createImmutableDryAudio({
    id: `dry:timeline:${clip.sound}:${recipe.seed}:${recipe.fps}:${stages.map(stage => stage.kind + stage.count).join("-")}`,
    name: recipe.name,
    source: "procedural",
    sampleRate: rate,
    left, right,
    impactTimeSec: recipe.impactFrame / recipe.fps,
    description: recipe.dryDescription,
  });
}

/** Render a validated timeline into the ordinary forge frame and immutable PCM
 * formats so node effects, preview, and asset export all use the same take. */
export function renderTimelineSkill(recipe: SkillBodyRecipe): { frames: Pixels[]; dryAudio: ImmutableDryAudio } {
  const frames: Pixels[] = [];
  const { body, first, last } = ATTACK_CLIPS[recipe.archetype];
  const makeClip = (body: SkillArchetype, impactFrame: number) =>
    bakeBodyFrames({ ...recipe, timeline: undefined, archetype: body, frameCount: 24, impactFrame });
  let attack: Pixels[] | undefined;
  let charge: Pixels[] | undefined;
  let explosion: Pixels[] | undefined;
  for (const stage of timedStages(recipe)) {
    const count = stage.count;
    if (stage.kind === "charge") {
      // Disable the arcane body's impact flash: only its gathering sigil plays.
      charge ??= makeClip("arcane-circle", 25);
      for (let i = 0; i < count; i += 1) frames.push(sampleClip(charge, 1, 16, i, count));
      continue;
    }
    attack ??= makeClip(body, first);
    const burst = stage.kind === "burst";
    if (burst) {
      explosion ??= makeClip("meteor-impact", 0);
    }
    for (let i = 0; i < count; i += 1) {
      const strike = sampleClip(attack, first, last, i, count);
      frames.push(burst && explosion ? overlayFrame(strike, sampleClip(explosion, 2, 22, i, count)) : strike);
    }
  }
  return { frames, dryAudio: renderTimelineDryAudio(recipe) };
}
