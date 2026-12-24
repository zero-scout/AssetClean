import { Icon } from "../ui/Icon";
import { LOCALES, useLocale, type Locale } from "../ui/i18n";
import { Dialog } from "./Dialog";

export function LanguageDialog({ onClose }: { onClose: () => void }) {
  const [locale, setLocale] = useLocale();
  const titleMap: Record<Locale, string> = {
    "zh-CN": "界面语言",
  };
  const descMap: Record<Locale, string> = {
    "zh-CN": "当前版本统一提供简体中文界面体验。",
  };

  return (
    <Dialog
      title={titleMap[locale]}
      icon="globe"
      onClose={onClose}
      width={400}
      footer={<button type="button" className="btn btn-primary" onClick={onClose}>完成</button>}
    >
      <p className="plans-lead">{descMap[locale]}</p>
      <div className="lang-picker" role="radiogroup" aria-label={titleMap[locale]}>
        {LOCALES.map((item) => {
          const active = item.id === locale;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`lang-option ${active ? "on" : ""}`}
              onClick={() => setLocale(item.id)}
            >
              <span className="lang-badge">{item.short}</span>
              <strong>{item.nativeLabel}</strong>
              {active && <Icon name="check" size={16} />}
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
