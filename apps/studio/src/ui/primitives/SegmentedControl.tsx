import { useRef, type KeyboardEvent, type ReactNode } from "react";

export type Segment<T extends string> = { value: T; label: ReactNode; disabled?: boolean };

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  role = "radiogroup",
  className = "",
}: {
  value: T;
  options: Segment<T>[];
  onChange: (value: T) => void;
  label: string;
  role?: "radiogroup" | "tablist";
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>) => {
    const enabled = options.filter((option) => !option.disabled);
    const current = enabled.findIndex((option) => option.value === event.currentTarget.dataset.value);
    let next = current;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (current + 1) % enabled.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (current - 1 + enabled.length) % enabled.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = enabled.length - 1;
    else return;
    event.preventDefault();
    onChange(enabled[next].value);
    rootRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled")[next]?.focus();
  };

  const tabStop = options.find((item) => item.value === value && !item.disabled) ?? options.find((item) => !item.disabled);
  return (
    <div ref={rootRef} className={`ui-segmented ${className}`} role={role} aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role={role === "tablist" ? "tab" : "radio"}
          aria-checked={role === "radiogroup" ? value === option.value : undefined}
          aria-selected={role === "tablist" ? value === option.value : undefined}
          tabIndex={tabStop === option ? 0 : -1}
          disabled={option.disabled}
          data-value={option.value}
          onKeyDown={moveFocus}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
