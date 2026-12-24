// SPDX-License-Identifier: MIT
// Ported from AlanUncommon/anormal-vfx-pix (MIT License)

export * from "./types";

export { IndexSurface, MAX_LEVEL } from "./core/index-surface";
export { ArcCurve, cubicPoint, cubicTangent } from "./core/bezier";
export { standardTimeline } from "./core/timeline";
export type { TimelineOptions } from "./core/timeline";

export {
  BAYER4,
  clamp,
  easeInOutCubic,
  easeOutCubic,
  fbm2,
  hash2,
  hexToRgb,
  hslToHex,
  lerp,
  mulberry32,
  noise2,
  rgbToHex,
  smoothstep,
} from "./core/math";

export { buildRibbon, edgesAt, envelope, rasterizeRibbon, ribbonOutline } from "./core/ribbon";
export type { BuiltRibbon } from "./core/ribbon";

export { evalProjectilePoint, PROJECTILE_DEFAULTS, renderProjectileFrame } from "./core/projectile";
export type { ProjectileConfig } from "./core/projectile";

export { BEAM_DEFAULTS, beamTotalFrames, renderBeamFrame } from "./core/beam";
export type { BeamConfig } from "./core/beam";

export { EMITTER_DEFAULTS, renderEmitterFrame } from "./core/emitter";
export type { EmitterConfig } from "./core/emitter";

export {
  correctFreehandStroke,
  CURVE_COLORS,
  fitCubicBezier,
  fitCurveToBezier,
  renderCustomShapeFrame,
  sampleCatmullRom,
  sampleEllipsePoints,
  simplifyAndSmoothStroke,
  smoothExistingCurve,
  stabilizePoint,
  summarizeCurveGeometry,
} from "./core/custom-shape";

export { composeSurface } from "./core/compositor";
export {
  DEFAULT_TEXTURE,
  layerLife,
  renderClip,
  renderClipFrame,
  resolveLayerPalette,
  sortedTraitSlots,
  TRAIT_STAGES,
  traitParams,
  WHITE_BOX_PALETTE,
} from "./core/pipeline";
export type { CachedLayerResult } from "./core/pipeline";

export {
  compileVfxGraphToProject,
  createEmptyVfxProject,
  createVfxFile,
  makeDefaultBeamNode,
  makeDefaultCurveNode,
  makeDefaultEmitterNode,
  makeDefaultMotion,
  makeDefaultProjectileNode,
  makeDefaultRibbonNode,
  migrateFromVfxGraph,
  validateVfxFile,
  VFX_FILE_FORMAT,
} from "./core/vfx-file";
export type { CreateVfxFileOptions, CustomShapeEntry, CustomShapesLookup } from "./core/vfx-file";

export {
  ANCHOR_LABELS,
  ASSET_ROLE_LABELS,
  ELEMENT_IDS,
  ELEMENTS,
  getElement,
  LAYER_NODE_TYPES,
  PIXEL_NODE_TYPES,
  PLAYBACK_LABELS,
} from "./core/categories";

export { renderTexturePreview } from "./core/preview";

export { ASSET_TYPES, BUILTIN, createRegistry } from "./assets/registry";
export { generateMonotonicPalette } from "./assets/palettes/index";

export { bakeClipAudio, buildDryStem, composeAudio, MATERIALS, renderClipAudio } from "./audio/clip-audio";
export type { DryStemResult, MaterialSpec, WiredAudioTrait } from "./audio/clip-audio";
export { buildWavePeaks, encodeStereoWavBlob, SR } from "./audio/dsp_core";
export { getElementKit, renderElementAudition } from "./audio/element_kits";
export { TRAIT_AUDIO_FX } from "./audio/trait_fx";

export { drawTrainingDummy } from "./character/dummy";
export {
  renderSwordsmanFrames,
  SWORDSMAN_FPS,
  SWORDSMAN_FRAMES,
  swordsmanDefaultCurve,
  swordsmanPose,
} from "./character/swordsman";

export { drawStageBackdrop, renderStageBackdropAndCharacter, STAGE_SCENES } from "./stage/scenes";
export type { StageRenderOptions, StageSceneId } from "./stage/scenes";

export { BUILTIN_VFX_TEMPLATES, getBuiltinVfxTemplate } from "./templates/index";

export { SDK_CORE_ESM_SOURCES, SDK_SANDBOX_RUNNER_JS } from "./sdk-worker-bundle";
export type { SdkCoreEsmFile } from "./sdk-worker-bundle";
