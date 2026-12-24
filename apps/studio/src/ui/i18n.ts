import { useSyncExternalStore } from "react";

export type Locale = "zh-CN";

export const LOCALES: Array<{ id: Locale; label: string; nativeLabel: string; short: string }> = [
  { id: "zh-CN", label: "简体中文", nativeLabel: "简体中文", short: "简" },
];

const STORAGE_KEY = "ac-locale";

let currentLocale: Locale = "zh-CN";
const listeners = new Set<() => void>();

function applyHtmlLang(locale: Locale) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

applyHtmlLang(currentLocale);

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  if (currentLocale === next) return;
  currentLocale = next;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }
  applyHtmlLang(next);
  for (const listener of listeners) listener();
}

export function useLocale(): [Locale, (next: Locale) => void] {
  const locale = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => currentLocale,
    () => currentLocale,
  );
  return [locale, setLocale];
}

export function t(key: string, _locale: Locale = currentLocale): string {
  return key;
}
