import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImmutableDryAudio } from "../audio/wav";
import type { Pixels } from "../tools/image";
import { AUDIO_SLIDER_DEBOUNCE_MS, createDebouncedAudioBaker, type AudioBakeRequest, type AudioBakeResult, type DebouncedAudioBaker } from "./audio-dsp";
import { buildBakeInputFromSignature, createDefaultGraphState, deriveBakeSignatures, getActiveTraits } from "./graph";
import { bakeCompositeFrames } from "./pixel-engine";
import type { ForgeGraphState, SkillBodyRecipe } from "./types";

export function useTimelineBake(recipe: SkillBodyRecipe, baseFrames: Pixels[], dryAudio: ImmutableDryAudio) {
  const [graph, setGraph] = useState<ForgeGraphState>(() => createDefaultGraphState({ generatedTraits: false }));
  const graphRef = useRef(graph);
  graphRef.current = graph;

  // ---------- 实时增量烘焙（严格与节点坐标 x/y、未接入滑条解耦；仅已接入滑条高频拖动时对音频 DSP 做轻量防抖） ----------
  const { topologySignature, fullSignature } = deriveBakeSignatures(graph);
  const bakeInput = useMemo(() => buildBakeInputFromSignature(fullSignature), [fullSignature]);
  const activeTraits = useMemo(() => getActiveTraits(graph), [graph]);

  // 128×128 视觉始终同步实时无滞后
  const visualBake = useMemo(
    () => bakeCompositeFrames(baseFrames, recipe, bakeInput.traits, bakeInput.elements),
    [baseFrames, recipe, bakeInput],
  );

  const audioReq = useMemo<AudioBakeRequest>(
    () => ({
      dry: dryAudio,
      traits: bakeInput.traits,
      elements: bakeInput.elements,
      seed: recipe.seed,
      topologySignature,
      fullSignature,
    }),
    [dryAudio, bakeInput, recipe.seed, topologySignature, fullSignature],
  );
  const latestAudioReqRef = useRef(audioReq);
  latestAudioReqRef.current = audioReq;
  const dryAudioRef = useRef(dryAudio);
  dryAudioRef.current = dryAudio;
  const recipeSeedRef = useRef(recipe.seed);
  recipeSeedRef.current = recipe.seed;

  const audioBakerRef = useRef<DebouncedAudioBaker | null>(null);
  if (!audioBakerRef.current) {
    audioBakerRef.current = createDebouncedAudioBaker({ delayMs: AUDIO_SLIDER_DEBOUNCE_MS });
  }
  const [, setAudioBakeRev] = useState(0);
  const audioSnapshot = audioBakerRef.current.resolveRender(audioReq);
  const audioBake = audioSnapshot.result;
  const audioBakePending = audioSnapshot.pending;

  useEffect(() => {
    audioBakerRef.current!.schedule(audioReq, () => {
      setAudioBakeRev((rev) => rev + 1);
    });
  }, [audioReq]);

  useEffect(() => {
    return () => {
      audioBakerRef.current?.dispose();
    };
  }, []);

  const updateSliderGraph = useCallback((updater: (prev: ForgeGraphState) => ForgeGraphState) => {
    const next = updater(graphRef.current);
    graphRef.current = next;
    setGraph(next);
  }, []);

  const flushAudioBake = useCallback((): AudioBakeResult => {
    const curReq = latestAudioReqRef.current;
    const latestDry = dryAudioRef.current;
    const latestSeed = recipeSeedRef.current;
    const latestSigs = deriveBakeSignatures(graphRef.current);
    const req: AudioBakeRequest =
      curReq.dry === latestDry &&
      curReq.seed === latestSeed &&
      curReq.fullSignature === latestSigs.fullSignature
        ? curReq
        : (() => {
            const input = buildBakeInputFromSignature(latestSigs.fullSignature);
            return {
              dry: latestDry,
              traits: input.traits,
              elements: input.elements,
              seed: latestSeed,
              topologySignature: latestSigs.topologySignature,
              fullSignature: latestSigs.fullSignature,
            };
          })();
    return audioBakerRef.current!.flush(req).result;
  }, []);

  return { graph, graphRef, setGraph, updateSliderGraph, activeTraits, visualBake, audioBake, audioBakePending, flushAudioBake };
}

export type TimelineBake = ReturnType<typeof useTimelineBake>;
