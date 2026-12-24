import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/Icon";
import { IconButton } from "@ui";
import { useDialogFocus } from "../ui/primitives/focus";
import { t, useLocale } from "../ui/i18n";
import { COMMANDS, commandShortcut, type CommandDef, type CommandId, type Handlers } from "./commands";
import { getTargetEngineMeta, useTargetEngine } from "./prefs";

export type PaletteExtraCommand = { id: string; def: CommandDef; onSelect: () => void };

type PaletteResult = { id: string; def: CommandDef; onSelect?: () => void; score: number };

export function fuzzyScore(query: string, candidate: string): number | null {
  const text = candidate.toLowerCase();
  const needle = query.toLowerCase();
  let cursor = -1;
  let gaps = 0;
  let score = 0;
  for (const character of needle) {
    const next = text.indexOf(character, cursor + 1);
    if (next < 0) return null;
    gaps += next - cursor - 1;
    score += next === cursor + 1 ? 4 : 1;
    cursor = next;
  }
  return score - gaps - Math.max(0, text.indexOf(needle)) * 0.2;
}

export function searchPalette(query: string, handlers: Handlers, locale: Parameters<typeof t>[1], extraCommands: PaletteExtraCommand[], includeEditor: boolean): PaletteResult[] {
  const needle = query.trim().toLowerCase();
  const registered: Omit<PaletteResult, "score">[] = (Object.entries(COMMANDS) as Array<[CommandId, CommandDef]>).filter(([id]) => includeEditor || handlers[id]).map(([id, def]) => ({ id, def }));
  // 空查询给最近项目留八个位置；按名字搜索时可打开整个本机项目库。
  const choices = needle ? [...registered, ...extraCommands] : [
    ...extraCommands.filter((item) => item.id.startsWith("local:")).slice(0, 8),
    ...registered,
    ...extraCommands.filter((item) => !item.id.startsWith("local:")),
  ];
  return choices
    .map((item) => {
      const candidates = [item.def.label, t(item.def.label, locale), item.def.hint ?? "", item.id];
      const scores = needle ? candidates.map((candidate) => fuzzyScore(needle, candidate)).filter((value): value is number => value !== null) : [0];
      return { ...item, score: scores.length ? Math.max(...scores) : null };
    })
    .filter((item): item is PaletteResult => item.score !== null)
    .sort((a, b) => b.score - a.score || Number(Boolean(handlers[b.id as CommandId] || b.onSelect)) - Number(Boolean(handlers[a.id as CommandId] || a.onSelect)));
}

/** 全站 Ctrl+K：已接入的动作可直接执行，其余编辑器命令仍保留原来的占位状态。 */
export function CommandPalette({ handlers, onClose, extraCommands = [], includeEditor = true }: {
  handlers: Handlers;
  onClose: () => void;
  extraCommands?: PaletteExtraCommand[];
  includeEditor?: boolean;
}) {
  const [locale] = useLocale();
  const [target] = useTargetEngine();
  const { exportCommand } = getTargetEngineMeta(target);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const listRef = useRef<HTMLDivElement>(null);
  const paletteRef = useRef<HTMLDivElement>(null);
  useDialogFocus(paletteRef, onClose);

  const listId = useId();
  const results = useMemo(() => searchPalette(query, handlers, locale, extraCommands, includeEditor), [query, handlers, locale, extraCommands, includeEditor]);

  // 最近项目可能在用户开始选择后才读完，按命令 ID 保持当前项。
  const active = Math.max(0, results.findIndex(item => item.id === selectedId));
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function run(result: PaletteResult) {
    const handler = result.onSelect ?? handlers[result.id as CommandId];
    if (!handler) return;
    onClose();
    handler();
  }

  const overlay = (
    <div className="dialog-overlay palette-overlay" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={paletteRef} className="palette" role="dialog" aria-modal="true" aria-label="命令面板" tabIndex={-1} data-tour-pause="true">
        <div className="palette-search">
          <Icon name="search" size={16} />
          <input
            data-dialog-initial=""
            role="combobox" aria-label="搜索命令" aria-expanded="true" aria-controls={listId}
            aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
            placeholder="搜索功能，比如“导出”“对齐”“抠图”"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setSelectedId(undefined); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !results.length) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelectedId(results[(active + 1) % results.length]?.id);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedId(results[(active - 1 + results.length) % results.length]?.id);
              } else if (event.key === "Enter" && results[active]) {
                event.preventDefault();
                run(results[active]);
              }
            }}
          />
          <kbd>Esc</kbd>
          <IconButton aria-label="关闭命令面板" title="关闭命令面板" onClick={onClose}><Icon name="close" size={14} /></IconButton>
        </div>
        <div className="palette-list" id={listId} role="listbox" aria-label="命令" ref={listRef}>
          {results.length === 0 && <div className="tree-empty">没有找到“{query}”</div>}
          {results.map((result, index) => {
            const ready = Boolean(result.onSelect ?? handlers[result.id as CommandId]);
            const shortcut = commandShortcut(result.id, result.def, exportCommand);
            return (
              <button key={result.id} id={`${listId}-${index}`} role="option" aria-selected={index === active} aria-disabled={!ready} tabIndex={-1} data-index={index} className={`palette-row ${index === active ? "on" : ""} ${ready ? "" : "todo"}`} onPointerMove={() => setSelectedId(result.id)} onClick={() => run(result)}>
                <span className="palette-icon">{result.def.icon && <Icon name={result.def.icon} size={15} />}</span>
                <span className="palette-label">{t(result.def.label, locale)}{result.def.hint && <small>{result.def.hint}</small>}</span>
                {!ready && <span className="todo-tag">待做</span>}
                {shortcut && <kbd>{shortcut}</kbd>}
              </button>
            );
          })}
        </div>
        <div className="palette-foot muted">
          共 {results.length} 项命令 · ↑↓ 选择，回车执行
        </div>
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay;
}
