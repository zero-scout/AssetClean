import { useRef, useState } from "react";
import { Icon, type IconName } from "../ui/Icon";
import { t, useLocale } from "../ui/i18n";
import { useDismiss } from "./useDismiss";
import { MENUS, command, commandShortcut, type Checked, type CommandId, type Handlers, type MenuEntry } from "./commands";
import { getTargetEngineMeta, useTargetEngine } from "./prefs";

/** 一列菜单项：有处理函数的会执行，还没接功能的先不响应。 */
export function MenuList({ items, handlers, checked, onDone, icons = false, hints = false }: {
  items: MenuEntry[];
  handlers: Handlers;
  checked?: Checked;
  onDone: () => void;
  icons?: boolean;
  hints?: boolean;
}) {
  const [locale] = useLocale();
  const [target] = useTargetEngine();
  const { exportCommand } = getTargetEngineMeta(target);
  return (
    <div className="menu-list" role="menu">
      {items.map((entry, index) => {
        if (entry === "-") return <div key={`sep-${index}`} className="menu-sep" role="separator" />;
        const def = command(entry);
        const shortcut = commandShortcut(entry, def, exportCommand);
        const handler = handlers[entry];
        const isChecked = checked?.[entry];
        return (
          <button
            key={entry}
            role={isChecked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={isChecked}
            data-command={entry}
            className={`menu-item ${handler ? "" : "todo"}`}
            onClick={() => {
              onDone();
              handler?.();
            }}
          >
            <span className="menu-lead">
              {isChecked ? <Icon name="check" size={14} /> : icons && def.icon ? <Icon name={def.icon} size={15} /> : null}
            </span>
            <span className="menu-label">
              {t(def.label, locale)}
              {hints && def.hint && <small>{def.hint}</small>}
            </span>
            {!handler ? <span className="todo-tag">规划中</span> : shortcut ? <kbd className="menu-kbd">{shortcut}</kbd> : null}
          </button>
        );
      })}
    </div>
  );
}

/** 顶部菜单栏：文件 / 编辑 / 对象 / 视图 / 插件 / 帮助。打开一个后，鼠标移到别的菜单上直接切过去。 */
export function MenuBar({ handlers, checked }: { handlers: Handlers; checked?: Checked }) {
  const [open, setOpen] = useState<string | null>(null);
  const openedByHoverRef = useRef<string | null>(null);
  const [locale] = useLocale();
  const ref = useRef<HTMLElement>(null);
  const finish = useDismiss(ref, open !== null, () => {
    openedByHoverRef.current = null;
    setOpen(null);
  }, "menu");
  return (
    <nav className="menubar" ref={ref} role="menubar" aria-label="主菜单">
      {MENUS.map((menu) => (
        <div key={menu.id} className="menubar-item">
          <button
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === menu.id}
            className={open === menu.id ? "on" : ""}
            onClick={() => {
              // 鼠标滑入已自动切到本菜单时，首次点击保留展开而非瞬间关掉（对齐桌面原生菜单栏手感）
              if (openedByHoverRef.current === menu.id && open === menu.id) {
                openedByHoverRef.current = null;
                return;
              }
              openedByHoverRef.current = null;
              setOpen(open === menu.id ? null : menu.id);
            }}
            onPointerEnter={() => {
              if (open && open !== menu.id) {
                openedByHoverRef.current = menu.id;
                setOpen(menu.id);
              }
            }}
          >
            {t(menu.label, locale)}
          </button>
          {open === menu.id && (
            <div className="menu-pop">
              <MenuList
                items={menu.items}
                handlers={handlers}
                checked={checked}
                onDone={finish}
                icons
              />
            </div>
          )}
        </div>
      ))}
    </nav>
  );
}

/** 带下拉的按钮：导入、导出、工具箱（支持 3 列分组网格）、AIGC。 */
export function DropdownButton({ label, icon, items, groups, footer, handlers, checked, align = "start", direction = "down", hints = true, className = "btn btn-ghost btn-sm", title }: {
  label: string;
  icon?: IconName;
  items?: MenuEntry[];
  groups?: Array<{ title: string; items: CommandId[] }>;
  footer?: { label: string; hint?: string; onClick: () => void };
  handlers: Handlers;
  checked?: Checked;
  align?: "start" | "center" | "end";
  direction?: "down" | "up";
  hints?: boolean;
  className?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [locale] = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const finish = useDismiss(ref, open, () => setOpen(false), "menu");
  const shownLabel = label ? t(label, locale) : label;
  return (
    <div className="dropdown" ref={ref}>
      <button className={`${className} ${open ? "on" : ""}`} onClick={() => setOpen((value) => !value)} aria-haspopup="menu" aria-expanded={open} title={title ?? shownLabel} aria-label={shownLabel || title}>
        {icon && <Icon name={icon} size={15} />}
        <span className="dropdown-label">{shownLabel}</span>
        <Icon name="chevronDown" size={12} className="chev" />
      </button>
      {open && (
        <div className={`menu-pop align-${align} ${direction === "up" ? "up" : ""} ${groups ? "toolbox-grid-pop" : ""}`}>
          {groups ? (
            <div className="toolbox-grid" role="menu">
              {groups.map((group) => (
                <div key={group.title} className="toolbox-col">
                  <div className="toolbox-col-title">{group.title}</div>
                  {group.items.map((id) => {
                    const def = command(id);
                    const run = handlers[id];
                    return (
                      <button
                        key={id}
                        type="button"
                        className="menu-item toolbox-item"
                        role="menuitem"
                        disabled={!run}
                        onClick={() => {
                          finish();
                          run?.();
                        }}
                      >
                        <span className="toolbox-item-ic">{def.icon && <Icon name={def.icon} size={15} />}</span>
                        <span className="toolbox-item-copy">
                          <strong>{t(def.label, locale)}</strong>
                          {hints && "hint" in def && def.hint && <span>{def.hint}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <MenuList items={items ?? []} handlers={handlers} checked={checked} onDone={finish} icons hints={hints} />
          )}
          {footer && (
            <div className="toolbox-pop-foot">
              {footer.hint && <span>{footer.hint}</span>}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  finish();
                  footer.onClick();
                }}
              >
                {footer.label}
                <Icon name="arrowRight" size={12} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 一排图标按钮（对齐等）。 */
export function IconRow({ ids, handlers }: { ids: CommandId[]; handlers: Handlers }) {
  const [locale] = useLocale();
  return (
    <div className="icon-row">
      {ids.map((id) => {
        const def = command(id);
        const label = t(def.label, locale);
        return (
          <button key={id} className="icon-btn" title={label} aria-label={label} data-command={id} onClick={() => handlers[id]?.()}>
            {def.icon && <Icon name={def.icon} size={16} />}
          </button>
        );
      })}
    </div>
  );
}

export { useDismiss };
