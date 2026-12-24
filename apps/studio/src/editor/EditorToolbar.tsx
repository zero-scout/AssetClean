import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { chooseOnboardingEngine } from "../onboarding/onboarding";
import { IMPORT_ITEMS, MENUS, TOOL_MENU_GROUPS, shortcutLabel, type Checked, type Handlers } from "../shell/commands";
import { DropdownButton, MenuList, useDismiss } from "../shell/Menu";
import { TARGET_ENGINES, type TargetEngineMeta } from "../shell/prefs";
import { AppBar } from "../ui/chrome";
import { Icon, type IconName } from "../ui/Icon";
import { t, useLocale } from "../ui/i18n";
import { AccountMenu } from "./aigc";
import type { EditorProps, SaveState } from "./Editor";
import type { useHistory } from "./history";

type ToolbarProps = Pick<EditorProps, "onLeave" | "warnings" | "saveState" | "onSave" | "cloudSlot" | "busy"> & {
  projectName: string;
  renameProject: (name: string) => void;
  handlers: Handlers;
  checked: Checked;
  history: ReturnType<typeof useHistory>;
  engineMeta: TargetEngineMeta;
  aiOpen: boolean;
  onToggleAi: () => void;
  exportMenuOpen: boolean;
  setExportMenuOpen: Dispatch<SetStateAction<boolean>>;
  onMenuOpenChange: (open: boolean) => void;
  onShare: () => void;
  onPlans: () => void;
  onShortcuts: () => void;
};

export function EditorToolbar({
  onLeave, warnings, saveState, onSave, cloudSlot, busy, projectName, renameProject,
  handlers, checked, history, engineMeta, aiOpen, onToggleAi, exportMenuOpen, setExportMenuOpen,
  onMenuOpenChange, onShare, onPlans, onShortcuts,
}: ToolbarProps) {
  const [locale] = useLocale();
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const finishExport = useDismiss(exportMenuRef, exportMenuOpen, () => setExportMenuOpen(false), "menu");
  const onHome = () => onLeave({ page: "workbench", tab: "dashboard" });

  return (
    <AppBar
      onHome={onHome}
      center={
        <div className="ed-center-pill" data-tour-target="center">
          <DropdownButton label="导入" icon="upload" items={IMPORT_ITEMS} handlers={handlers} align="center" hints={false} title="导入 PSD、PNG 或五大引擎资产" />
          <DropdownButton
            label="工具箱"
            icon="zap"
            groups={TOOL_MENU_GROUPS}
            handlers={handlers}
            align="center"
            title="免费本地工具箱"
            footer={{
              hint: "无需打开画布也能在独立页使用",
              label: "打开工作台工具箱",
              onClick: () => onLeave({ page: "workbench", tab: "tools" }),
            }}
          />
          <button
            type="button"
            className={`btn btn-sm ed-ai-create-btn ${aiOpen ? "on" : ""}`}
            onClick={onToggleAi}
            title="打开 AI 对话与无限画布生成助手"
            aria-label="打开 AI 对话"
          >
            <Icon name="sparkle" size={14} />
            <span>AI 对话</span>
          </button>
        </div>
      }
      actions={
        <>
          <SaveIndicator state={saveState} onSave={onSave} />
          {cloudSlot}
          {warnings.length > 0 && (
            <details className="warnings popover">
              <summary className="btn btn-ghost btn-sm" title="导入时没能完全还原的地方"><Icon name="alert" size={15} />说明<span className="count">{warnings.length}</span></summary>
              <div className="popover-panel">
                <h4>这些地方没有完全还原</h4>
                <ul>{warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul>
              </div>
            </details>
          )}
          <div className="ed-split-export dropdown" ref={exportMenuRef} data-tour-target="export">
            <div className="ed-export-buttons">
              <button
                type="button"
                className="btn btn-primary btn-sm ed-export-main"
                onClick={() => handlers[engineMeta.exportCommand]?.()}
                disabled={busy}
                title={`${engineMeta.exportPackageLabel}（${shortcutLabel("Ctrl+Shift+E")}）`}
              >
                <Icon name="download" size={14} />
                <span>导出 {engineMeta.label}</span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm ed-export-caret"
                aria-label="切换目标导出引擎或格式"
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                disabled={busy}
                onClick={() => setExportMenuOpen((v) => !v)}
              >
                <Icon name="chevronDown" size={13} />
              </button>
            </div>
            {exportMenuOpen && (
              <div className="menu-pop align-end ed-export-menu">
                <div className="menu-list" role="menu">
                  <div className="ed-menu-group-label">默认导出引擎（同步 {shortcutLabel("Ctrl+Shift+E")}）</div>
                  {TARGET_ENGINES.map((engine) => {
                    const active = engine.id === engineMeta.id;
                    return (
                      <button
                        key={engine.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className="menu-item"
                        onClick={() => {
                          chooseOnboardingEngine(engine.id);
                          finishExport();
                        }}
                      >
                        <span className="menu-lead">{active ? <Icon name="check" size={14} /> : <Icon name="cube" size={14} />}</span>
                        <span className="menu-label">{engine.label}</span>
                      </button>
                    );
                  })}
                  <div className="menu-sep" role="separator" />
                  <div className="ed-menu-group-label">其他导出格式</div>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { finishExport(); handlers["export.fairygui"]?.(); }}>
                    <span className="menu-lead"><Icon name="cube" size={14} /></span>
                    <span className="menu-label">导出到 FairyGUI</span>
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { finishExport(); handlers["export.psd"]?.(); }}>
                    <span className="menu-lead"><Icon name="image" size={14} /></span>
                    <span className="menu-label">导出为分层 PSD</span>
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { finishExport(); handlers["export.png"]?.(); }}>
                    <span className="menu-lead"><Icon name="image" size={14} /></span>
                    <span className="menu-label">导出切图（PNG）</span>
                  </button>
                </div>
              </div>
            )}
          </div>
          <button className="btn btn-ghost btn-sm share-btn" onClick={onShare} title={t("共享", locale)}><Icon name="share" size={15} /><span>{t("共享", locale)}</span></button>
          <AccountMenu onPlans={onPlans} onShortcuts={onShortcuts} onHome={onHome}
            onSettings={() => onLeave({ page: "workbench", tab: "settings" })}
            onAdmin={() => onLeave({ page: "admin", tab: "overview" })} />
        </>
      }
    >
      <EditorUnifiedMenu handlers={handlers} checked={checked} onOpenChange={onMenuOpenChange} />
      <span className="appbar-sep" />
      <label className="project-field" title={`项目名决定 ${engineMeta.label} 里的目录和界面资源名；同名再次导入会增量更新`}>
        <Icon name="cube" size={15} />
        <input value={projectName} onChange={(event) => renameProject(event.target.value)} aria-label="项目名" spellCheck={false} />
      </label>
      <div className="history-btns">
        <button className="icon-btn" onClick={history.undo} disabled={!history.canUndo} title={`撤销（${shortcutLabel("Ctrl+Z")}）`} aria-label="撤销"><Icon name="undo" size={16} /></button>
        <button className="icon-btn" onClick={history.redo} disabled={!history.canRedo} title={`重做（${shortcutLabel("Ctrl+Shift+Z")}）`} aria-label="重做"><Icon name="redo" size={16} /></button>
      </div>
    </AppBar>
  );
}

const UNIFIED_MENU_ICONS: Record<string, IconName> = {
  file: "folder",
  edit: "edit",
  object: "layers",
  view: "eye",
  plugins: "plug",
  help: "book",
};

/** 顶栏统一「菜单 ▾」：左侧 6 分类 rail + 右侧完整命令表，释放顶栏呼吸空间同时 100% 保留全部菜单命令与快捷键。 */
export function EditorUnifiedMenu({
  handlers,
  checked,
  onOpenChange,
  defaultOpen = false,
  initialCategory,
}: {
  handlers: Handlers;
  checked?: Checked;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  initialCategory?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [activeCat, setActiveCat] = useState<string>(initialCategory ?? MENUS[0]?.id ?? "file");
  const [locale] = useLocale();
  const ref = useRef<HTMLDivElement>(null);

  const updateOpen = useCallback((next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  }, [onOpenChange]);

  const close = useDismiss(ref, open, () => updateOpen(false), "menu");

  const currentMenu = MENUS.find((item) => item.id === activeCat) ?? MENUS[0]!;

  return (
    <div className="dropdown ed-unified-menu" ref={ref}>
      <button
        type="button"
        className={`ed-menu-trigger ${open ? "on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="主菜单"
        title="主菜单（文件 · 编辑 · 对象 · 视图 · 插件 · 帮助）"
        onClick={() => updateOpen(!open)}
      >
        <Icon name="menu" size={15} />
        <span>{t("菜单", locale)}</span>
        <Icon name="chevronDown" size={12} className="chev" />
      </button>
      {open && (
        <div className="menu-pop ed-menu-pop ed-unified-pop" role="region" aria-label="主菜单面板">
          <div className="ed-unified-body">
            <div className="ed-unified-cats" role="tablist" aria-orientation="vertical" aria-label="菜单分类">
              {MENUS.map((entry) => {
                const active = entry.id === currentMenu.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`ed-unified-cat ${active ? "on" : ""}`}
                    onClick={() => setActiveCat(entry.id)}
                    onPointerEnter={() => setActiveCat(entry.id)}
                  >
                    <Icon name={UNIFIED_MENU_ICONS[entry.id] ?? "more"} size={14} />
                    <span>{t(entry.label, locale)}</span>
                    <Icon name="chevronRight" size={12} className="ed-unified-chev" />
                  </button>
                );
              })}
            </div>
            <div className="ed-unified-items" role="tabpanel" aria-label={t(currentMenu.label, locale)}>
              <div className="ed-menu-group-label">{t(currentMenu.label, locale)}</div>
              <MenuList items={currentMenu.items} handlers={handlers} checked={checked} onDone={close} icons />
            </div>
          </div>
          <div className="ed-unified-foot">
            <button
              type="button"
              className="ed-unified-palette-btn"
              onClick={() => {
                close();
                handlers["view.palette"]?.();
              }}
            >
              <Icon name="search" size={13} />
              <span>搜索全部命令…</span>
              <kbd className="menu-kbd">{shortcutLabel("Ctrl+K")}</kbd>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SaveIndicator({ state, onSave }: { state: SaveState; onSave: () => void }) {
  const [locale] = useLocale();
  const view: Record<SaveState, { text: string; tone: string }> = {
    saving: { text: t("保存中…", locale), tone: "" },
    saved: { text: t("已保存", locale), tone: "ok" },
    unsaved: { text: t("未保存", locale), tone: "warn" },
    error: { text: t("保存失败", locale), tone: "err" },
  };
  const item = view[state];
  return (
    <button className={`save-indicator ${item.tone}`} onClick={onSave} title={`保存到本机（${shortcutLabel("Ctrl+S")}）`}>
      {state === "saving" ? <i className="spinner tiny" aria-hidden="true" /> : <i className="save-dot" aria-hidden="true" />}
      <em className="save-label">{item.text}</em>
    </button>
  );
}
