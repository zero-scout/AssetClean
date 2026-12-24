import {
  SpotlightTour,
  type SpotlightStep,
  type SpotlightTargetSpec,
} from "../onboarding/SpotlightTour";

export const VFX_GUIDE_STORAGE_KEY = "ac_vfx_guide_done_v1";

export type VfxGuideMode = "composable" | "timeline";

export type VfxGuideStep = {
  id: string;
  short: string;
  title: string;
  desc?: string;
  badge?: string | null;
  done?: boolean;
  primary?: SpotlightTargetSpec | null;
  secondary?: SpotlightTargetSpec | null;
  actionLabel?: string;
  onAction?: () => void;
};

/** VFX sub-modals & popovers that must pause the spotlight mask so users can interact cleanly. */
export const VFX_TOUR_AUTO_PAUSE_SELECTORS: readonly string[] = [
  ".avfx-modal-backdrop",
  ".avfx-sk-dialog",
  ".avfx-pm-dialog",
  ".avfx-gp-popover",
  ".vf-drawer-overlay",
  ".vf-drawer",
  ".avfx-scope-menu",
  "[data-vfx-tour-pause='true']",
];

function readDoneMap(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(VFX_GUIDE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function isVfxGuideDone(mode: VfxGuideMode): boolean {
  return readDoneMap()[mode] === true;
}

export function markVfxGuideDone(mode: VfxGuideMode): void {
  if (typeof window === "undefined") return;
  try {
    const next = { ...readDoneMap(), [mode]: true };
    window.localStorage.setItem(VFX_GUIDE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式静默忽略
  }
}

export function toVfxSpotlightSteps(steps: readonly VfxGuideStep[]): SpotlightStep[] {
  return steps.map((st) => ({
    id: st.id,
    short: st.short,
    title: st.title,
    desc: st.desc,
    badge: st.badge ?? null,
    done: st.done,
    primary: st.primary ?? null,
    secondary: st.secondary ?? null,
    quickAction: st.actionLabel && st.onAction ? { label: st.actionLabel, run: st.onAction } : null,
  }));
}

export type VfxGuideTourProps = {
  open?: boolean;
  modeLabel: string;
  steps: VfxGuideStep[];
  stepIndex: number;
  onStepChange: (next: number) => void;
  onClose: () => void;
  maskPaused?: boolean;
  measureDeps?: ReadonlyArray<unknown>;
};

export function VfxGuideTour({
  open = true,
  modeLabel,
  steps,
  stepIndex,
  onStepChange,
  onClose,
  maskPaused = false,
  measureDeps,
}: VfxGuideTourProps) {
  if (!open || steps.length === 0) return null;
  const spotlightSteps = toVfxSpotlightSteps(steps);

  return (
    <SpotlightTour
      open={open}
      ariaLabel={`${modeLabel}新手引导`}
      kickerPrefix={`${modeLabel}新手引导`}
      steps={spotlightSteps}
      stepIndex={stepIndex}
      onStepChange={onStepChange}
      onClose={onClose}
      showPrevButton={true}
      finishLabel="开始制作"
      skipLabel="跳过"

      maskPaused={maskPaused}
      autoPauseSelectors={[...VFX_TOUR_AUTO_PAUSE_SELECTORS]}
      measureDeps={measureDeps}
    />
  );
}
