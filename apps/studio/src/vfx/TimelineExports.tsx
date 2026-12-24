import { loadCustomSfxPresets, saveCustomSfxPresets, type CustomSfxPreset } from "../audio/sfx-library";
import { encodeWav, type ImmutableDryAudio } from "../audio/wav";
import { safeFileStem } from "../model";
import { downloadBlob, downloadFiles } from "../tools/download";
import { toPngBlob } from "../tools/image";
import { Icon } from "../ui/Icon";
import { buildStudioAnimationFromVfx, buildVfxBundleFiles, buildWavFileFromPcm, composeSpriteSheetPixels } from "./export";
import { traitElementComboInfo } from "./graph";
import type { ForgeNotice, SkillVfxForgeProps } from "./SkillVfxForge";
import type { ElementId, SkillBodyRecipe } from "./types";
import type { TimelineBake } from "./useTimelineBake";

export type DrySourceMeta = {
  timelineRecipe?: SkillBodyRecipe;
  basePresetId: string;
  pitchSemitones: number;
  speed: number;
  drySeed?: number;
  impactRatio?: number;
  isExternal: boolean;
};

export function saveTimelinePreset(
  recipe: SkillBodyRecipe, dryAudio: ImmutableDryAudio, dryMeta: DrySourceMeta,
  { graph, activeTraits }: Pick<TimelineBake, "graph" | "activeTraits">,
): ForgeNotice {
  const existing = loadCustomSfxPresets();
  const label = activeTraits.length > 0
    ? `${recipe.name} · ${activeTraits.map((t) => traitElementComboInfo(t.id, t.injectedElement).title).join("+")}`
    : `${recipe.name} · 干声`;
  const elementIntensities: Partial<Record<ElementId, number>> = {};
  for (const t of activeTraits) {
    if (t.injectedElement) {
      elementIntensities[t.injectedElement] = graph.elements[t.injectedElement].intensity;
    }
  }
  const needVfxMeta = activeTraits.length > 0 || dryMeta.drySeed !== undefined || dryMeta.impactRatio !== undefined;
  const entry: CustomSfxPreset = {
    id: `forge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: label.slice(0, 40),
    basePresetId: dryMeta.basePresetId,
    category: "skill-dry",
    pitchSemitones: dryMeta.pitchSemitones,
    speed: dryMeta.speed,
    description: `${dryAudio.description}${activeTraits.length > 0 ? ` + ${activeTraits.length} 特性链` : ""}`,
    createdAt: Date.now(),
    ...(needVfxMeta
      ? {
          vfxChain: {
            seed: recipe.seed,
            ...(dryMeta.timelineRecipe ? { timelineRecipe: dryMeta.timelineRecipe } : {}),
            ...(dryMeta.drySeed !== undefined ? { drySeed: dryMeta.drySeed } : {}),
            ...(dryMeta.impactRatio !== undefined ? { impactRatio: dryMeta.impactRatio } : {}),
            ...(Object.keys(elementIntensities).length > 0 ? { elementIntensities } : {}),
            traits: activeTraits.map((t) => ({ id: t.id, intensity: t.intensity, elementId: t.injectedElement })),
          },
        }
      : {}),
  };
  saveCustomSfxPresets([entry, ...existing]);
  return {
    tone: dryMeta.isExternal ? "info" : "ok",
    text: dryMeta.isExternal
      ? `已保存 DSP 组合配方「${entry.name}」到“我的预设”（外部/AI 干声不存本地缓存，重放时使用骨架干声；保留原声请导出 WAV 或入声音库）`
      : `已将「${entry.name}」收藏到预设音效库「我的预设」`,
  };
}

export function TimelineExports({ recipe, dryAudio, bake, project, busy, setBusyLabel, setToast }: {
  recipe: SkillBodyRecipe;
  dryAudio: ImmutableDryAudio;
  bake: Pick<TimelineBake, "graph" | "visualBake" | "flushAudioBake" | "activeTraits">;
  project: Pick<SkillVfxForgeProps, "addAnimation" | "addAudio" | "addImages">;
  busy: boolean;
  setBusyLabel: (label: string | null) => void;
  setToast: (notice: ForgeNotice) => void;
}) {
  const { graph, visualBake, flushAudioBake, activeTraits } = bake;
  const { addAnimation, addAudio, addImages } = project;

  const canCommitProject = Boolean(addAnimation || addAudio || addImages);

  const handleDownloadBundle = async () => {
    setBusyLabel("正在打包技能素材包…");
    try {
      const freshAudio = flushAudioBake();
      const files = await buildVfxBundleFiles(recipe, visualBake.frames, freshAudio.pcm, dryAudio, graph);
      const stem = safeFileStem(recipe.name) || "skill_vfx";
      await downloadFiles(files, `${stem}_vfx_sfx_pack.zip`);
      setToast({ tone: "ok", text: `已导出 ${stem}_vfx_sfx_pack.zip（128×128 精灵图 + 图集/plist + 合成 WAV + 干声 WAV + 配方）` });
    } catch (err) {
      setToast({ tone: "warn", text: err instanceof Error ? err.message : "导出失败" });
    } finally {
      setBusyLabel(null);
    }
  };

  const handleDownloadSheet = async () => {
    const sheet = composeSpriteSheetPixels(visualBake.frames, 4);
    const blob = await toPngBlob(sheet);
    const stem = safeFileStem(recipe.name) || "skill_vfx";
    downloadBlob(blob, `${stem}_128x128_sheet.png`);
    setToast({ tone: "ok", text: `已下载 ${stem}_128x128_sheet.png（${sheet.width}×${sheet.height}）` });
  };

  const handleDownloadWav = () => {
    const freshAudio = flushAudioBake();
    const wav = encodeWav(freshAudio.pcm);
    const stem = safeFileStem(recipe.name) || "skill_sfx";
    const srLabel = `${(freshAudio.pcm.sampleRate / 1000).toFixed(1)}kHz`;
    downloadBlob(new Blob([wav as BlobPart], { type: "audio/wav" }), `${stem}_sfx.wav`);
    setToast({ tone: "ok", text: `已下载合成音效 ${stem}_sfx.wav（${srLabel} 立体声）` });
  };

  const handleCommitToProject = async (mode: "both" | "anim" | "audio" | "sheet") => {
    setBusyLabel("正在写入项目资源…");
    try {
      const stem = safeFileStem(recipe.name) || "skill_vfx";
      if ((mode === "both" || mode === "anim") && addAnimation) {
        const anim = await buildStudioAnimationFromVfx(recipe, visualBake.frames);
        addAnimation(anim, true);
      }
      if ((mode === "both" || mode === "audio") && addAudio) {
        const freshAudio = flushAudioBake();
        const comboSuffix = activeTraits.length > 0 ? `_${activeTraits.length}特性` : "_原干声";
        const file = buildWavFileFromPcm(`${stem}${comboSuffix}`, freshAudio.pcm);
        addAudio(file, {
          name: `${recipe.name}${activeTraits.length > 0 ? ` (${activeTraits.length}特性合成)` : " (干声)"}`,
          kind: "sfx",
          durationSec: Number(freshAudio.pcm.durationSec.toFixed(2)),
        });
      }
      if (mode === "sheet" && addImages) {
        const sheet = composeSpriteSheetPixels(visualBake.frames, 4);
        const blob = await toPngBlob(sheet);
        addImages([new File([blob], `${stem}_sheet.png`, { type: "image/png" })]);
      }
      setToast({
        tone: "ok",
        text:
          mode === "both"
            ? `已把「${recipe.name}」序列帧放入画布播放，并将合成音效写入「资源 › 声音」！`
            : mode === "anim"
              ? `已将 128×128 序列帧「${recipe.name}」写入项目并放置到画布！`
              : mode === "audio"
                ? `已将合成音效写入项目「资源 › 声音」！`
                : `已将 128×128 雪碧图放入项目画布！`,
      });
    } catch (err) {
      setToast({ tone: "warn", text: err instanceof Error ? err.message : "写入项目失败" });
    } finally {
      setBusyLabel(null);
    }
  };

  return (
    <section className="vf-card">
      <div className="vf-card-head">
        <h3><Icon name="download" size={13} />导出与入库</h3>
        <span className="vf-node-badge">PNG + WAV + Plist</span>
      </div>
      <div className="vf-export-grid">
        {canCommitProject ? (
          <button
            type="button"
            className="vf-btn primary vf-export-full"
            disabled={busy}
            onClick={() => void handleCommitToProject("both")}
          >
            <Icon name="plus" size={13} />一键写入项目（动画 + 音效）
          </button>
        ) : (
          <button
            type="button"
            className="vf-btn primary vf-export-full"
            disabled={busy}
            onClick={() => void handleDownloadBundle()}
          >
            <Icon name="download" size={13} />导出完整技能包 (.zip)
          </button>
        )}
        <button type="button" className="vf-btn sm" onClick={() => void handleDownloadSheet()}>
          <Icon name="image" size={11} />精灵图 PNG
        </button>
        <button type="button" className="vf-btn sm" onClick={handleDownloadWav}>
          <Icon name="download" size={11} />合成音效 WAV
        </button>
        {canCommitProject && (
          <details className="vf-more-exports vf-export-full">
            <summary>更多分项入库与 .zip 打包</summary>
            <div className="vf-more-exports-grid">
              {addAnimation && (
                <button type="button" className="vf-btn sm" disabled={busy} onClick={() => void handleCommitToProject("anim")}>
                  <Icon name="film" size={11} />仅动画入画布
                </button>
              )}
              {addAudio && (
                <button type="button" className="vf-btn sm" disabled={busy} onClick={() => void handleCommitToProject("audio")}>
                  <Icon name="play" size={11} />仅音效入库
                </button>
              )}
              {addImages && (
                <button type="button" className="vf-btn sm" disabled={busy} onClick={() => void handleCommitToProject("sheet")}>
                  <Icon name="image" size={11} />精灵图入素材
                </button>
              )}
              <button type="button" className="vf-btn sm" disabled={busy} onClick={() => void handleDownloadBundle()}>
                <Icon name="download" size={11} />完整包 (.zip)
              </button>
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
