import { useSyncExternalStore } from "react";
import { safeEngineName, unrealProjectName } from "../engines/hash";

/** 本机偏好（存在浏览器 localStorage，读不到就用默认值）。 */
export type TargetEngineId = "cocos3" | "cocos2" | "unity" | "godot" | "unreal";

export type TargetEngineMeta = {
  id: TargetEngineId;
  label: string;
  exportCommand: "file.exportCocos3" | "export.cocos2" | "export.unity" | "export.godot" | "export.unreal";
  exportButtonLabel: string;
  exportPackageLabel: string;
  dirLabel: string;
  dirHint: (projectName: string) => string;
  exportNote: string;
};

export const TARGET_ENGINES: TargetEngineMeta[] = [
  {
    id: "cocos3",
    label: "Cocos 3.x",
    exportCommand: "file.exportCocos3",
    exportButtonLabel: "导出到 Cocos 3.x",
    exportPackageLabel: "导出 Cocos 3.x 项目包",
    dirLabel: "Cocos 3.x 目录",
    // Cocos 3.x 的目录由扩展 importer.js 的 safeSegment 生成。
    dirHint: (name) => `assets/cocos-ui-studio/${name.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "untitled-ui"}/`,
    exportNote: "项目包可在 Cocos Creator 3.x 面板导入生成 Prefab；下方也可导出其他引擎包或 PSD。",
  },
  {
    id: "cocos2",
    label: "Cocos 2.x",
    exportCommand: "export.cocos2",
    exportButtonLabel: "导出到 Cocos 2.x",
    exportPackageLabel: "导出 Cocos 2.x 项目包",
    dirLabel: "Cocos 2.x 目录",
    dirHint: (name) => `assets/cocos-ui-studio/${safeEngineName(name)}/`,
    exportNote: "包含 Cocos Creator 2.4 .prefab 与 .png.meta 九宫格信息，可在 2.x 插件面板中增量导入。",
  },
  {
    id: "unity",
    label: "Unity UGUI",
    exportCommand: "export.unity",
    exportButtonLabel: "导出到 Unity",
    exportPackageLabel: "导出 Unity UGUI 项目包",
    dirLabel: "Unity 目录",
    dirHint: (name) => `Assets/AssetCleanUI/${safeEngineName(name)}/`,
    exportNote: "包含 UGUI .prefab、Sprite 贴图与九宫格 .meta，可直接放入 Unity Assets 或由插件导入。",
  },
  {
    id: "godot",
    label: "Godot 4",
    exportCommand: "export.godot",
    exportButtonLabel: "导出到 Godot 4",
    exportPackageLabel: "导出 Godot 4 项目包",
    dirLabel: "Godot 场景",
    dirHint: (name) => `res://scenes/${safeEngineName(name)}.tscn`,
    exportNote: "将 scenes/ 和 assets/ 解压到 Godot 4 项目根目录，打开 .tscn 场景即可加载贴图。",
  },
  {
    id: "unreal",
    label: "Unreal UMG",
    exportCommand: "export.unreal",
    exportButtonLabel: "导出到 Unreal",
    exportPackageLabel: "导出 Unreal UMG 项目包",
    dirLabel: "Unreal 路径",
    dirHint: (name) => `/Game/AssetCleanUI/${unrealProjectName(name)}/`,
    exportNote: "包含 umg-spec.json、UMG T3D 剪贴板文本与贴图资源，可在 UE 5.3+ 插件或 MCP 中生成 WBP。",
  },
];

export const TARGET_ENGINE_KEY = "cus-target-engine";

export function isTargetEngineId(value: unknown): value is TargetEngineId {
  return value === "cocos3" || value === "cocos2" || value === "unity" || value === "godot" || value === "unreal";
}

export function getTargetEngineMeta(id: TargetEngineId): TargetEngineMeta {
  return TARGET_ENGINES.find((item) => item.id === id) ?? TARGET_ENGINES[0]!;
}

export function loadTargetEngine(): TargetEngineId {
  if (typeof window === "undefined") return "cocos3";
  try {
    const raw = window.localStorage.getItem(TARGET_ENGINE_KEY);
    if (isTargetEngineId(raw)) return raw;
  } catch {
    // 隐私模式或无存储权限时使用默认值
  }
  return "cocos3";
}

let currentTargetEngine: TargetEngineId = loadTargetEngine();
const targetEngineListeners = new Set<() => void>();

export function saveTargetEngine(next: TargetEngineId): TargetEngineId {
  const safe: TargetEngineId = isTargetEngineId(next) ? next : "cocos3";
  currentTargetEngine = safe;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(TARGET_ENGINE_KEY, safe);
    } catch {
      // 忽略存储异常
    }
  }
  for (const listener of targetEngineListeners) listener();
  return safe;
}

export function useTargetEngine(): [TargetEngineId, (next: TargetEngineId) => void] {
  const value = useSyncExternalStore(
    (listener) => {
      targetEngineListeners.add(listener);
      return () => targetEngineListeners.delete(listener);
    },
    () => currentTargetEngine,
    () => currentTargetEngine,
  );
  return [value, saveTargetEngine];
}

export type Prefs = {
  canvasWidth: number;
  canvasHeight: number;
  autosave: boolean;
};

const KEY = "cus-prefs";
const DEFAULTS: Prefs = { canvasWidth: 1280, canvasHeight: 720, autosave: true };

export function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>;
    return { ...DEFAULTS, ...saved };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePrefs(update: Partial<Prefs>): Prefs {
  const next = { ...loadPrefs(), ...update };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 存不了就只在这次打开时生效
  }
  return next;
}

export const CANVAS_PRESETS: Array<{ label: string; width: number; height: number; note: string }> = [
  { label: "横屏 720p", width: 1280, height: 720, note: "默认横屏设计分辨率" },
  { label: "横屏 1080p", width: 1920, height: 1080, note: "高清横屏" },
  { label: "竖屏 720p", width: 720, height: 1280, note: "常见竖屏手游" },
  { label: "竖屏 1080p", width: 1080, height: 1920, note: "高清竖屏" },
  { label: "平板", width: 2048, height: 1536, note: "iPad 横屏" },
  { label: "小游戏", width: 750, height: 1334, note: "微信小游戏常用" },
];
