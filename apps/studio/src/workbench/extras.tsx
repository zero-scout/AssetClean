import { editionLabel, openStudio } from "../state/boot";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { accountInitial, accountName, fetchBilling, onBeforeSignOut, useAccount } from "../account/api";
import { quotaHasPoints, useAiQuota } from "../account/ai";
import { catalogHasAiPoints, planName, useReleaseMode, usePlans } from "../account/plans";
import { navigateTo, routePath } from "../router";
import { InviteDialog } from "../account/InviteDialog";
import { SignOutButton } from "../account/LoginDialog";
import { useDismiss } from "../shell/Menu";
import { ThemeToggle } from "../ui/chrome";
import { t, useLocale } from "../ui/i18n";
import { Icon, type IconName } from "../ui/Icon";

export { PlansDialog } from "../account/plan-dialog";

export function PageHead({ title, subtitle, children }: { title: string; subtitle: ReactNode; children?: ReactNode }) {
  return (
    <header className="wb-page-head">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {children && <div className="wb-page-actions">{children}</div>}
    </header>
  );
}

export function EmptyBlock({ icon, tone = "accent", title, body, children }: { icon: IconName; tone?: "accent" | "ai" | "warn" | "ok"; title: string; body: string; children?: ReactNode }) {
  return (
    <div className="wb-empty">
      <span className="empty-icon" data-tone={tone}><Icon name={icon} size={22} /></span>
      <strong>{title}</strong>
      <p>{body}</p>
      {children && <div className="wb-empty-actions">{children}</div>}
    </div>
  );
}

/** 新建项目：主按钮 + 下拉（空白、从 PSD、从模板、打开换皮工坊）。 */
export function NewProjectMenu({ onNew, onImport, onTemplates, onOpenSkin }: { onNew: () => void; onImport: () => void; onTemplates: () => void; onOpenSkin: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const items: Array<{ icon: IconName; label: string; hint: string; run: () => void }> = [
    { icon: "plus", label: "空白项目", hint: "直达 100% 无限画布，随时放入预设画板", run: onNew },
    { icon: "upload", label: "从 PSD / PNG 新建", hint: "按图层名自动生成节点", run: onImport },
    { icon: "template", label: "从模板新建", hint: "签到、商城、背包等常见界面", run: onTemplates },
    { icon: "swap", label: "打开换皮工坊", hint: "从星港示例、图片或换皮工程包开始", run: onOpenSkin },
  ];
  return (
    <div className="dropdown split-btn" ref={ref}>
      <button className="btn btn-primary split-main" onClick={onNew}><Icon name="plus" size={15} />新建项目</button>
      <button className="btn btn-primary split-arrow" onClick={() => setOpen((value) => !value)} aria-label="更多新建方式" aria-expanded={open}><Icon name="chevronDown" size={14} /></button>
      {open && (
        <div className="menu-pop align-end">
          <div className="menu-list" role="menu">
            {items.map((item) => (
              <button key={item.label} className="menu-item" role="menuitem" onClick={() => { setOpen(false); item.run(); }}>
                <span className="menu-lead"><Icon name={item.icon} size={15} /></span>
                <span className="menu-label">{item.label}<small>{item.hint}</small></span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** 侧栏底部：极简单行账号区（未登录合为单一登录入口；已登录单行头像 + 名称 + 套餐/点数触发器）与底部轻量工具条。 */
export function SidebarAccount({
  onLogin,
  onPlans,
  onSettings,
  support,
}: {
  onLogin: () => void;
  onPlans: () => void;
  onSettings: () => void;
  support?: ReactNode;
}) {
  const { user, ready } = useAccount();
  const userId = user?.id;
  const catalog = usePlans();
  const mode = useReleaseMode();
  const betaMode = mode !== "standard";
  const aiQuota = useAiQuota(true);
  const [inviteInfo, setInviteInfo] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [locale] = useLocale();
  useDismiss(menuRef, menuOpen, () => setMenuOpen(false));

  useEffect(() => {
    if (userId === undefined) return;
    const controller = new AbortController();
    const offBefore = onBeforeSignOut(() => controller.abort());
    void fetchBilling(controller.signal).catch(() => undefined);
    return () => {
      controller.abort();
      offBefore();
    };
  }, [userId]);

  const purchasedPoints = aiQuota?.purchased ?? 0;
  const showAiMeter = catalogHasAiPoints(catalog) || quotaHasPoints(aiQuota) || purchasedPoints > 0;
  const pointsValue = !user || aiQuota === null
    ? null
    : quotaHasPoints(aiQuota)
      ? aiQuota.available
      : purchasedPoints;
  const pointsDisplay = pointsValue === null ? "—" : pointsValue.toLocaleString("zh-CN");

  return (
    <div className="wb-account">
      {user ? (
        <>
          {!betaMode && (
            <button
              type="button"
              className="wb-recharge-btn"
              onClick={onPlans}
              title={user.plan === "free" ? "查看套餐与永久点数" : "充值永久点数或续费套餐"}
            >
              <Icon name="crown" size={14} />
              <span className="wb-recharge-label">{user.plan === "free" ? "升级套餐 / 充值点数" : "充值点数 / 续费"}</span>
              <Icon name="chevronRight" size={13} className="wb-recharge-arrow" />
            </button>
          )}
          <div className="wb-acct-row">
            <button
              type="button"
              className="wb-acct-avatar-btn"
              onClick={onSettings}
              title={mode === "pending" ? "个人资料" : betaMode ? "个人资料与AI 额度" : "个人资料与订单"}
              aria-label={mode === "pending" ? "打开个人资料" : betaMode ? "打开个人资料与AI 额度" : "打开个人资料与订单"}
            >
              <span className="avatar">{accountInitial(user)}</span>
            </button>
            <div className="wb-acct-copy">
              <button
                type="button"
                className="wb-acct-name-btn"
                onClick={onSettings}
                title={betaMode ? `${user.email} · 个人资料与设置` : `${user.email} · 个人资料与订单`}
              >
                <strong>{accountName(user)}</strong>
              </button>
              <button
                type="button"
                className="wb-acct-meta-btn"
                onClick={betaMode ? onSettings : onPlans}
                title={mode === "pending" ? "个人资料" : betaMode ? "查看 AI 额度" : "查看套餐与永久点数"}
              >
                <span>{mode === "pending" ? "个人资料" : betaMode ? editionLabel : planName(user.plan)}</span>
                {(!betaMode || showAiMeter) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="wb-acct-pts">{betaMode ? `剩余 ${pointsDisplay} 点` : `${pointsDisplay} 点`}</span>
                  </>
                )}
              </button>
            </div>
            <div className="wb-acct-menu-wrap" ref={menuRef}>
              <button
                type="button"
                className={`icon-btn wb-acct-more ${menuOpen ? "on" : ""}`}
                onClick={() => setMenuOpen((value) => !value)}
                title="账号操作"
                aria-label="账号操作"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
              >
                <Icon name="more" size={15} />
              </button>
              {menuOpen && (
                <div className="wb-acct-pop" role="menu" aria-label="账号菜单">
                  <div className="wb-acct-pop-head">
                    <strong>{accountName(user)}</strong>
                    <span>{user.email}</span>
                  </div>
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onSettings(); }}>
                    <Icon name="user" size={14} />个人资料
                  </button>
                  {!betaMode && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          navigateTo({ page: "workbench", tab: "settings" }, { hash: "orders" });
                          document.getElementById("orders")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
                        }}
                      >
                        <Icon name="note" size={14} />我的订单
                      </button>
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onPlans(); }}>
                        <Icon name="crown" size={14} />{user.plan !== "free" ? "套餐与用量" : "升级套餐 / 点数"}
                      </button>
                      {showAiMeter && (
                        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setInviteInfo(true); }}>
                          <Icon name="gift" size={14} />{t("邀请得点数", locale)}
                        </button>
                      )}
                    </>
                  )}
                  {user.admin && (
                    <a role="menuitem" href={routePath({ page: "admin", tab: "overview" })} onClick={() => setMenuOpen(false)}>
                      <Icon name="shield" size={14} />运营后台
                    </a>
                  )}
                  <div className="wb-acct-pop-sep" role="separator" />
                  <SignOutButton className="wb-acct-signout" />
                </div>
              )}
            </div>
          </div>
        </>
      ) : ready ? (
        <button type="button" className="wb-acct-entry" aria-label="登录 / 注册" title="登录 / 注册" onClick={onLogin}>
          <span className="avatar avatar-guest" aria-hidden="true">本</span>
          <span className="wb-acct-copy">
            <strong>{t("登录 / 注册", locale)}</strong>
            <span>{mode === "pending" ? "本地工作台" : betaMode ? openStudio ? "本地工作台" : "内测需取得资格" : "免费版"}</span>
          </span>
          <Icon name="chevronRight" size={14} className="wb-acct-chevron" />
        </button>
      ) : null}
      <div className="wb-side-tools">
        <div className="wb-side-tools-group">
          {support}
          <ThemeToggle />
          <button type="button" className="icon-btn" title={t("设置", locale)} aria-label={t("设置", locale)} onClick={onSettings}>
            <Icon name="settings" size={16} />
          </button>
        </div>
        {!user && mode === "standard" && (
          <button type="button" className="wb-plan-link" onClick={onPlans} title="查看套餐与永久点数">
            <Icon name="crown" size={13} />
            <span>{t("套餐", locale)}</span>
          </button>
        )}
      </div>
      {inviteInfo && !betaMode && (
        <InviteDialog
          onClose={() => setInviteInfo(false)}
          onLogin={() => { setInviteInfo(false); onLogin(); }}
          onPlans={() => { setInviteInfo(false); onPlans(); }}
        />
      )}
    </div>
  );
}

export { SupportButton, type SupportButtonVariant } from "./extras-lite";
