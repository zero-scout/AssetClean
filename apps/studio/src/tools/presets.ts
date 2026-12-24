export const STYLE_PRESETS_KEY = "cus-style-presets";
export const VOICE_PRESETS_KEY = "cus-voice-presets";

export type LocalPreset = {
  name: string;
  tag: string;
  desc: string;
};

function storage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function loadPresets(key: string): LocalPreset[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LocalPreset =>
        Boolean(item && typeof item === "object" && typeof item.name === "string" && typeof item.tag === "string" && typeof item.desc === "string"),
    );
  } catch {
    return [];
  }
}

export function savePresets(key: string, list: LocalPreset[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(list));
  } catch {
    // 隐私模式存不了也不影响当前会话
  }
}
