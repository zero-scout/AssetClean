// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

export type Point2D = [number, number];
export type RgbColor = [number, number, number];

export type VfxAssetType = "texture" | "body" | "trait" | "element" | "palette";
export type TraitStage = "trail" | "surface" | "deform" | "overlay";
export type VfxLayerKind =
  | "ribbon"
  | "curve"
  | "body"
  | "projectile"
  | "beam"
  | "emitter"
  | "custom_shape";

export type VfxPlaybackMode = "oneshot" | "loop" | "travel";
export type VfxEasing = "linear" | "accel" | "easeOut" | "easeInOut";

export interface VfxTimelineResult {
  life: number;
  reveal: number;
  head: number;
  tail: number;
  thin: number;
  erode: number;
}

export interface TextureSampleContext {
  s: number;
  v: number;
  rel?: number;
  cross?: number;
  life: number;
  erode?: number;
  reveal?: number;
  seed: number;
  frame?: number;
  u?: number;
  dist?: number;
}

export interface VfxTelemetry {
  headX: number;
  headY: number;
  dirX?: number;
  dirY?: number;
  speed?: number;
  area?: number;
  head?: number;
  tail?: number;
  width?: number;
  maxWidth?: number;
  erode?: number;
  length?: number;
  impact?: number;
  energy?: number;
  layerId?: string;
  frame?: number;
}

export interface VfxAudioFxContext {
  sr: number;
  durationSec: number;
  impacts: Array<{ t: number; strength: number; pan?: number }>;
  peakSec: number;
  env: { data: Float32Array; hop: number; sr: number } | Float32Array;
  seed: number;
  rng: () => number;
  params: Record<string, number>;
}

export type VfxAudioFxFn = (L: Float32Array, R: Float32Array, ctx: VfxAudioFxContext) => void;

export interface VfxParamSpec {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
}

export interface VfxPaletteAsset {
  id: string;
  type: "palette";
  name: string;
  description?: string;
  colors: string[];
  rgb?: RgbColor[];
  custom?: boolean;
  aiGenerated?: boolean;
}

export interface VfxTextureAsset {
  id: string;
  type: "texture";
  name: string;
  description?: string;
  darkRim?: boolean;
  audio?: { material?: string };
  timeline: (life: number, revealFrac: number) => VfxTimelineResult;
  sample: (ctx: TextureSampleContext | number, v?: number, extra?: Record<string, unknown>) => number;
  audioFx?: VfxAudioFxFn;
  aiGenerated?: boolean;
}

export interface VfxElementMotion {
  rise: number;
  jitter: number;
  breakup: number;
  hollowCore: boolean;
}

export interface VfxElementAsset {
  id: string;
  type: "element";
  name: string;
  audioKit?: string;
  description?: string;
  palette: string[];
  rgb?: RgbColor[];
  motion: VfxElementMotion;
  decorate: (surf: IndexSurfaceLike, pts: Point2D[], ctx: ElementDecorateContext) => void;
  audioFx?: VfxAudioFxFn;
  aiGenerated?: boolean;
}

export interface VfxTraitAsset {
  id: string;
  type: "trait";
  stage: TraitStage;
  name: string;
  description?: string;
  params: Record<string, VfxParamSpec>;
  apply: (surf: IndexSurfaceLike, ctx: TraitApplyContext, params: Record<string, number>) => void;
  audioFx?: VfxAudioFxFn;
  aiGenerated?: boolean;
}

export interface VfxBodyAsset {
  id: string;
  type: "body";
  archetype?: string;
  name: string;
  description?: string;
  durationSec: number;
  defaultPalette?: string;
  audio?: { material?: string };
  draw: (surf: IndexSurfaceLike, t: number) => VfxTelemetry | null | void;
  audioFx?: VfxAudioFxFn;
  aiGenerated?: boolean;
}

export interface IndexSurfaceLike {
  w: number;
  h: number;
  level: Uint8Array;
  tint: Uint8Array;
  zone: Uint8Array;
  flowX: Float32Array;
  flowY: Float32Array;
  light: Float32Array;
  lightTint: Uint8Array;
  edgeDist: Uint8Array;
  ucoord: Float32Array;
  activeTint: number;
  activeZone: number;
  edgePoints: Point2D[];
  hotPoints: Point2D[];
  count: number;
  cx: number;
  cy: number;
  clear(): void;
  index(x: number, y: number): number;
  put(x: number, y: number, lv: number, fx?: number, fy?: number, u?: number, zone?: number): void;
  putBehind(x: number, y: number, lv: number, zone?: number): void;
  line(x0: number, y0: number, x1: number, y1: number, lv: number, zone?: number): void;
  addLight(x: number, y: number, r: number, amount: number, tint?: number): void;
  disk(cx: number, cy: number, r: number, lv: number, fx?: number, fy?: number, zone?: number): void;
  glint(cx: number, cy: number, ax: number, ay: number, zone?: number): void;
  poly(pts: Point2D[], lvOrFn: number | ((x: number, y: number) => number), fx?: number, fy?: number, zone?: number): void;
  addDarkRim(minNeighborLv?: number): void;
  computeFields(maxBand?: number): void;
  snapshot(): { level: Uint8Array; tint: Uint8Array; zone: Uint8Array };
}

export interface ElementDecorateContext {
  frame: number;
  life: number;
  impact: number;
  seed: number;
  tele: VfxTelemetry | null;
  stage: { width: number; height: number };
  rng: () => number;
}

export interface TraitApplyContext extends ElementDecorateContext {
  element: VfxElementAsset | null;
  state: Record<string, unknown>;
}

export interface VfxAssetRegistry {
  get(type: "texture", id?: string | null): VfxTextureAsset | null;
  get(type: "body", id?: string | null): VfxBodyAsset | null;
  get(type: "trait", id?: string | null): VfxTraitAsset | null;
  get(type: "element", id?: string | null): VfxElementAsset | null;
  get(type: "palette", id?: string | null): VfxPaletteAsset | null;
  get(type: VfxAssetType, id?: string | null): unknown;
  list(type: "texture"): VfxTextureAsset[];
  list(type: "body"): VfxBodyAsset[];
  list(type: "trait"): VfxTraitAsset[];
  list(type: "element"): VfxElementAsset[];
  list(type: "palette"): VfxPaletteAsset[];
  list(type: VfxAssetType): unknown[];
  register(type: VfxAssetType, asset: Record<string, unknown>): void;
}

export interface RibbonWidthSpec {
  start?: number;
  peak?: number;
  end?: number;
  peakAt?: number;
}

export interface RibbonGeometry {
  mode?: "center" | "dual";
  center: Point2D[];
  inner?: Point2D[];
  width: RibbonWidthSpec;
  bias?: number;
  flip?: boolean;
}

export interface MotionSpec {
  enabled: boolean;
  points: Point2D[];
  easing?: VfxEasing;
}

export interface ZSplitSpec {
  enabled: boolean;
  at?: number;
  backFirst?: boolean;
}

export interface CustomShapeCurve {
  index?: number;
  mode?: "freehand" | "bezier" | "ellipse";
  points?: Point2D[];
  rawPoints?: Point2D[];
  fittedKind?: string;
  cx?: number;
  cy?: number;
  rx?: number;
  ry?: number;
  rotation?: number;
  widthPeak?: number;
  brushId?: string;
  frameStart?: number;
  frameEnd?: number;
  peakFrame?: number;
  note?: string;
}

export interface CompiledTraitSlot {
  instanceId: string;
  traitId: string;
  elementId: string | null;
  paletteId: string | null;
  params: Record<string, number>;
}

export interface CompiledLayer {
  id: string;
  kind: VfxLayerKind;
  name: string;
  hidden?: boolean;
  seed?: number;
  textureId?: string | null;
  paletteId?: string | null;
  elementId?: string | null;
  elementPaletteId?: string | null;
  frameStart?: number;
  frameEnd?: number;
  peakFrame?: number;
  zSplit?: ZSplitSpec;
  geometry?: RibbonGeometry;
  projectile?: Record<string, unknown>;
  beam?: Record<string, unknown>;
  chargeFrames?: number;
  holdFrames?: number;
  fadeFrames?: number;
  emitter?: Record<string, unknown>;
  bodyId?: string;
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  motion?: MotionSpec | null;
  curves?: CustomShapeCurve[];
  customShape?: { curves?: CustomShapeCurve[] };
  traits: CompiledTraitSlot[];
  [key: string]: unknown;
}

export interface CompiledVfxProject {
  id?: string;
  name?: string;
  stage: { width: number; height: number };
  clip: { frameCount: number; fps: number };
  layers: CompiledLayer[];
}

export interface VfxNode {
  id: string;
  type: string;
  x: number;
  y: number;
  bypass?: boolean;
  data?: Record<string, unknown>;
}

export interface VfxWire {
  id?: string;
  from: string;
  to: string;
  port: string;
}

export interface VfxFile {
  format: string;
  id: string;
  name: string;
  category?: string;
  subtype?: string;
  elements?: string[];
  pipeline?: string;
  playback: {
    mode: VfxPlaybackMode | string;
    frames: number;
    fps: number;
  };
  anchor: {
    type: string;
    offset: number[];
    scale: number;
  };
  graph: {
    nodes: VfxNode[];
    wires: VfxWire[];
    edges?: VfxWire[];
  };
  stage: {
    scene: string;
    actor?: string;
    target: string;
    zoom: number;
    triggerFrame: number;
    width?: number;
    height?: number;
  };
  meta?: {
    source: string;
    prompt: string | null;
    createdAt: string;
    updatedAt: string;
  };
  [key: string]: unknown;
}

export interface RenderedFramePair {
  front: Uint8ClampedArray;
  back: Uint8ClampedArray;
}

export interface RenderClipResult {
  width: number;
  height: number;
  frameCount: number;
  fps: number;
  frames: RenderedFramePair[];
  telemetry: VfxTelemetry[];
}

export interface RenderClipAudioResult {
  sampleRate: number;
  durationSec: number;
  left: Float32Array;
  right: Float32Array;
  impacts: Array<{ t: number; strength: number }>;
  dryL: Float32Array;
  dryR: Float32Array;
  wetL: Float32Array;
  wetR: Float32Array;
  dryPeaks: Float32Array;
  wetPeaks: Float32Array;
  bakeMs: number;
}

export interface VfxTemplateEntry {
  id: string;
  fileName: string;
  name: string;
  category: string;
  subtype: string;
  elements: string[];
  file: VfxFile;
  vfxFile: VfxFile;
}
