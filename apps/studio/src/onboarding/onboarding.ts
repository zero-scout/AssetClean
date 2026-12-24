import { useSyncExternalStore } from "react";
import { isTargetEngineId, loadTargetEngine, saveTargetEngine, type TargetEngineId } from "../shell/prefs";

export const ONBOARDING_STORAGE_KEY = "ac_onboarding_v1";

export type OnboardingIntent = "psd" | "reskin" | "vfx";
export type ChecklistKey = "enginePicked" | "projectOpened" | "toolTried" | "exportedOnce";

export type OnboardingChecklist = Record<ChecklistKey, boolean>;

export type OnboardingState = {
  version: 1;
  welcomeDismissed: boolean;
  chosenEngine: TargetEngineId | null;
  chosenIntent: OnboardingIntent | null;
  editorTourDone: boolean;
  /** 主动点击示例项目或重播引导时置为 true，让编辑器打开后立即展示互动引导条 */
  tourRequested: boolean;
  checklist: OnboardingChecklist;
  checklistHidden: boolean;
  seenTips: Record<string, boolean>;
};

export const CHECKLIST_STEPS: Array<{ key: ChecklistKey; title: string; hint: string }> = [
  { key: "enginePicked", title: "选择目标游戏引擎", hint: "让默认导出按钮与目录规范对齐你的引擎" },
  { key: "projectOpened", title: "体验示例或导入设计稿", hint: "30 秒打开《星港七日签到》或拖入 PSD / PNG" },
  { key: "toolTried", title: "试用工具箱 / 特效 / 换皮", hint: "体验 13 合一免费工具箱或像素技能特效工坊" },
  { key: "exportedOnce", title: "导出一次引擎资产包", hint: "生成可直接导入引擎的原生 UI 资源包" },
];

function createDefaultState(): OnboardingState {
  return {
    version: 1,
    welcomeDismissed: false,
    chosenEngine: null,
    chosenIntent: null,
    editorTourDone: false,
    tourRequested: false,
    checklist: {
      enginePicked: false,
      projectOpened: false,
      toolTried: false,
      exportedOnce: false,
    },
    checklistHidden: false,
    seenTips: {},
  };
}

function normalizeState(raw: unknown): OnboardingState {
  const base = createDefaultState();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Record<string, unknown>;
  const rawChecklist = obj.checklist && typeof obj.checklist === "object" ? (obj.checklist as Record<string, unknown>) : {};
  const rawTips = obj.seenTips && typeof obj.seenTips === "object" ? (obj.seenTips as Record<string, unknown>) : {};
  const seenTips: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(rawTips)) {
    if (v === true) seenTips[k] = true;
  }
  const intent = obj.chosenIntent === "psd" || obj.chosenIntent === "reskin" || obj.chosenIntent === "vfx" ? obj.chosenIntent : null;
  return {
    version: 1,
    welcomeDismissed: obj.welcomeDismissed === true,
    chosenEngine: isTargetEngineId(obj.chosenEngine) ? obj.chosenEngine : null,
    chosenIntent: intent,
    editorTourDone: obj.editorTourDone === true,
    tourRequested: obj.tourRequested === true,
    checklist: {
      enginePicked: rawChecklist.enginePicked === true,
      projectOpened: rawChecklist.projectOpened === true,
      toolTried: rawChecklist.toolTried === true,
      exportedOnce: rawChecklist.exportedOnce === true,
    },
    checklistHidden: obj.checklistHidden === true,
    seenTips,
  };
}

export function loadOnboarding(): OnboardingState {
  if (typeof window === "undefined") return createDefaultState();
  try {
    const text = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (!text) return createDefaultState();
    return normalizeState(JSON.parse(text));
  } catch {
    return createDefaultState();
  }
}

let currentState: OnboardingState = loadOnboarding();
const listeners = new Set<() => void>();

function persist(next: OnboardingState): OnboardingState {
  currentState = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式或存储受限时降级为当前会话内存态
    }
  }
  for (const listener of listeners) listener();
  return next;
}

export function updateOnboarding(updater: Partial<OnboardingState> | ((prev: OnboardingState) => OnboardingState)): OnboardingState {
  const next = typeof updater === "function" ? updater(currentState) : { ...currentState, ...updater };
  return persist(next);
}

export function useOnboarding(): OnboardingState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => currentState,
    () => currentState,
  );
}

export function chooseOnboardingEngine(engine: TargetEngineId): OnboardingState {
  saveTargetEngine(engine);
  return updateOnboarding((prev) => ({
    ...prev,
    chosenEngine: engine,
    checklist: { ...prev.checklist, enginePicked: true },
  }));
}

export function chooseOnboardingIntent(intent: OnboardingIntent): OnboardingState {
  return updateOnboarding((prev) => ({
    ...prev,
    chosenIntent: intent,
  }));
}

export function dismissWelcome(): OnboardingState {
  return updateOnboarding({ welcomeDismissed: true });
}

export function markChecklistDone(key: ChecklistKey): OnboardingState {
  if (currentState.checklist[key]) return currentState;
  return updateOnboarding((prev) => ({
    ...prev,
    checklist: { ...prev.checklist, [key]: true },
  }));
}

export function hideChecklist(hidden = true): OnboardingState {
  return updateOnboarding({ checklistHidden: hidden });
}

export function completeEditorTour(): OnboardingState {
  return updateOnboarding({ editorTourDone: true, tourRequested: false });
}

export function requestEditorTour(): OnboardingState {
  return updateOnboarding({ editorTourDone: false, tourRequested: true });
}

export function clearTourRequest(): OnboardingState {
  if (!currentState.tourRequested) return currentState;
  return updateOnboarding({ tourRequested: false });
}

export function markTipSeen(tipId: string): OnboardingState {
  if (currentState.seenTips[tipId]) return currentState;
  return updateOnboarding((prev) => ({
    ...prev,
    seenTips: { ...prev.seenTips, [tipId]: true },
  }));
}

/** 重置新手引导，让老用户或演示场景随时重播工作台欢迎卡、画布 4 步交互引导与微提示。 */
export function resetOnboarding(): OnboardingState {
  const engine = loadTargetEngine();
  return persist({
    ...createDefaultState(),
    chosenEngine: engine,
    tourRequested: true,
  });
}

export function checklistProgress(state: OnboardingState): {
  done: number;
  total: number;
  allDone: boolean;
  nextStep: (typeof CHECKLIST_STEPS)[number] | null;
} {
  let done = 0;
  let nextStep: (typeof CHECKLIST_STEPS)[number] | null = null;
  for (const step of CHECKLIST_STEPS) {
    if (state.checklist[step.key]) {
      done += 1;
    } else if (!nextStep) {
      nextStep = step;
    }
  }
  return {
    done,
    total: CHECKLIST_STEPS.length,
    allDone: done === CHECKLIST_STEPS.length,
    nextStep,
  };
}

export function shouldShowWelcome(state: OnboardingState): boolean {
  return !state.welcomeDismissed && !checklistProgress(state).allDone;
}

export const SAMPLE_PROJECT_NAME = "星港七日签到";

export function isSampleProjectName(name: string | undefined): boolean {
  return Boolean(name && name.includes(SAMPLE_PROJECT_NAME));
}
