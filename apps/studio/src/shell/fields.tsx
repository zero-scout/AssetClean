import { useState, type CSSProperties } from "react";
import { Icon, type IconName } from "../ui/Icon";

/**
 * 表单字段（AIGC 面板、工具箱对话框共用）：按配置画出来，值先存在组件里，
 * 以后接上功能时把 values 交给真正的处理函数。
 */
export type Field =
  | { kind: "textarea"; id: string; label: string; placeholder: string; rows?: number }
  | { kind: "text"; id: string; label: string; placeholder: string; mono?: boolean }
  | { kind: "select"; id: string; label: string; options: string[] }
  | { kind: "segmented"; id: string; label: string; options: string[] }
  | { kind: "chips"; id: string; label: string; options: string[]; multiple?: boolean }
  | { kind: "toggle"; id: string; label: string; hint?: string; on?: boolean }
  | { kind: "slider"; id: string; label: string; min: number; max: number; step?: number; value: number; unit?: string }
  | { kind: "refs"; id: string; label: string; count: number; hint?: string }
  | { kind: "drop"; id: string; label: string; accept: string; hint: string; icon?: IconName; multiple?: boolean }
  | { kind: "actions"; id: string; label: string; options: Array<{ label: string; hint: string; icon: IconName }> };

type Values = Record<string, unknown>;

function initial(fields: Field[]): Values {
  const values: Values = {};
  for (const field of fields) {
    if (field.kind === "select" || field.kind === "segmented") values[field.id] = field.options[0];
    else if (field.kind === "chips") values[field.id] = field.multiple ? [field.options[0]] : field.options[0];
    else if (field.kind === "toggle") values[field.id] = field.on ?? false;
    else if (field.kind === "slider") values[field.id] = field.value;
    else if (field.kind === "drop") values[field.id] = [] as string[];
    else if (field.kind === "refs") values[field.id] = Array.from({ length: field.count }, () => "");
    else values[field.id] = "";
  }
  return values;
}

export function useFieldValues(fields: Field[]) {
  return useState<Values>(() => initial(fields));
}

export function Fields({
  fields,
  values,
  onChange,
  disabled = false,
  onAction,
}: {
  fields: Field[];
  values: Values;
  onChange: (id: string, value: unknown) => void;
  disabled?: boolean;
  onAction?: (optionLabel: string) => void;
}) {
  return (
    <div className="fields">
      {fields.map((field) => (
        <FieldView
          key={field.id}
          field={field}
          value={values[field.id]}
          onChange={(value) => onChange(field.id, value)}
          disabled={disabled}
          onAction={onAction}
        />
      ))}
    </div>
  );
}

function FieldView({
  field,
  value,
  onChange,
  disabled,
  onAction,
}: {
  field: Field;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  onAction?: (optionLabel: string) => void;
}) {
  switch (field.kind) {
    case "textarea":
      return (
        <label className="fld">
          <span className="fld-label">{field.label}</span>
          <textarea className="text-input" rows={field.rows ?? 3} placeholder={field.placeholder} value={String(value ?? "")} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        </label>
      );
    case "text":
      return (
        <label className="fld">
          <span className="fld-label">{field.label}</span>
          <input className={`fld-input ${field.mono ? "mono" : ""}`} placeholder={field.placeholder} value={String(value ?? "")} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        </label>
      );
    case "select":
      return (
        <label className="fld">
          <span className="fld-label">{field.label}</span>
          <select className="select" value={String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
            {field.options.map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      );
    case "segmented":
      return (
        <div className="fld">
          <span className="fld-label">{field.label}</span>
          <div className="segmented">
            {field.options.map((option) => <button type="button" key={option} className={value === option ? "on" : ""} disabled={disabled} onClick={() => onChange(option)}>{option}</button>)}
          </div>
        </div>
      );
    case "chips": {
      const selected = Array.isArray(value) ? (value as string[]) : [String(value)];
      return (
        <div className="fld">
          <span className="fld-label">{field.label}</span>
          <div className="chip-pick">
            {field.options.map((option) => {
              const on = selected.includes(option);
              return (
                <button
                  type="button"
                  key={option}
                  className={on ? "on" : ""}
                  disabled={disabled}
                  onClick={() => onChange(field.multiple ? (on ? selected.filter((item) => item !== option) : [...selected, option]) : option)}
                >
                  {on && field.multiple && <Icon name="check" size={12} />}
                  {option}
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    case "toggle":
      return (
        <div className="fld fld-row">
          <div><span className="fld-label">{field.label}</span>{field.hint && <small>{field.hint}</small>}</div>
          <button type="button" className={`switch ${value ? "on" : ""}`} role="switch" aria-checked={Boolean(value)} aria-label={field.label} disabled={disabled} onClick={() => onChange(!value)}><span /></button>
        </div>
      );
    case "slider":
      return (
        <div className="fld">
          <span className="fld-label">{field.label}<b>{String(value)}{field.unit ?? ""}</b></span>
          <input
            className="range"
            type="range"
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            value={Number(value)}
            disabled={disabled}
            onChange={(event) => onChange(Number(event.target.value))}
            style={{ "--fill": `${((Number(value) - field.min) / (field.max - field.min)) * 100}%` } as CSSProperties}
          />
        </div>
      );
    case "refs": {
      const slots = Array.isArray(value) ? (value as string[]) : Array.from({ length: field.count }, () => "");
      return (
        <div className="fld">
          <span className="fld-label">{field.label}{field.hint && <small>{field.hint}</small>}</span>
          <div className="refs">
            {Array.from({ length: field.count }, (_, index) => {
              const chosen = slots[index] ?? "";
              return (
                <label
                  key={index}
                  className={`ref-slot checker ${disabled ? "disabled" : ""} ${chosen ? "filled" : ""}`}
                  title={disabled ? "暂不可用" : chosen ? `已选：${chosen}（点击更换）` : "添加参考图"}
                >
                  <input
                    type="file"
                    accept="image/*"
                    className="visually-hidden"
                    disabled={disabled}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (!file) return;
                      const next = Array.from({ length: field.count }, (__, i) => (i === index ? file.name : (slots[i] ?? "")));
                      onChange(next);
                    }}
                  />
                  {chosen ? <span className="ref-slot-name">{chosen}</span> : <Icon name="plus" size={16} />}
                </label>
              );
            })}
          </div>
        </div>
      );
    }
    case "drop": {
      const files = (value as string[]) ?? [];
      return (
        <label className={`fld drop-zone ${disabled ? "disabled" : ""}`}>
          <input
            type="file"
            accept={field.accept}
            multiple={field.multiple}
            className="visually-hidden"
            disabled={disabled}
            onChange={(event) => onChange([...(event.target.files ?? [])].map((file) => file.name))}
          />
          <span className="drop-icon"><Icon name={field.icon ?? "upload"} size={22} /></span>
          <strong>{files.length > 0 ? files.join("、") : field.label}</strong>
          <span>{disabled ? "暂不可用" : files.length > 0 ? "点一下重新选择" : field.hint}</span>
        </label>
      );
    }
    case "actions":
      return (
        <div className="fld">
          <span className="fld-label">{field.label}</span>
          <div className="action-list">
            {field.options.map((option) => (
              <button
                type="button"
                key={option.label}
                className="action-item"
                disabled={disabled || !onAction}
                onClick={onAction ? () => onAction(option.label) : undefined}
              >
                <span className="cap-icon"><Icon name={option.icon} size={16} /></span>
                <span><strong>{option.label}</strong><small>{option.hint}</small></span>
                <Icon name="arrowRight" size={14} />
              </button>
            ))}
          </div>
        </div>
      );
  }
}
