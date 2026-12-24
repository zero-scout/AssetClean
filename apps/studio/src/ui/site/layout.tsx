import { editionLabel } from "../../state/boot";
import "./site-shell.css";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { navigateTo, routePath, type Route, type SitePage } from "../../router";
import { STUDIO_TITLES, STUDIO_TOOLS, type StudioTool } from "../../studio-tools";
import { useDismiss } from "../../shell/useDismiss";
import { accountInitial, accountName, useAccount, type AccountUser } from "../../account/api";
import { planName, usePlans, useReleaseMode } from "../../account/plans";
import { LoginDialog, SignOutButton, useSignOut } from "../../account/LoginDialog";
import { BRAND } from "../brand";
import { BrandMark } from "../BrandMark";
import { ThemeToggle } from "../chrome";
import { t, useLocale } from "../i18n";
import { Icon, type IconName } from "../Icon";
import { Words } from "./Words";

/* ==========================================================================
   官网导航、页脚、章节与页面抬头
   ========================================================================== */

export type Go = (name: SitePage, sub?: string) => void;

export function isPlainLeftClick(event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "button">): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

export function siteHref(name: SitePage, sub?: string): string {
  return routePath({ page: "site", name, ...(sub ? { sub } : {}) });
}

function handleSpaClick(event: ReactMouseEvent<HTMLAnchorElement>, run: () => void): void {
  if (!isPlainLeftClick(event)) return;
  event.preventDefault();
  run();
}

export function routeHref(target: Route): string {
  return routePath(target);
}

type ProductMenuChild = { page: SitePage; sub?: string; label: string; hint: string; icon: IconName };

export const PRODUCT_LINKS: ProductMenuChild[] = [
  { page: "studio", label: "Studio 画布", hint: "导入 PSD / PNG，还原组件与九宫格并导出", icon: "layers" },
  { page: "reskin", label: "换皮回流", hint: "线上老界面无损替换贴图，UUID 不变", icon: "swap" },
  { page: "matting", label: "AI 抠图", hint: "图标快抠与黑底光效本机免费，AI 精抠发丝", icon: "image" },
  { page: "tools", label: "工具箱", hint: "像素地形、序列帧、特效等 13 项本地工具", icon: "zap" },
];

export const ENGINE_LINKS: Array<{ sub?: string; label: string; hint: string; icon: IconName }> = [
  { label: "引擎插件总览", hint: "了解 MCP 原理与各引擎适配情况", icon: "plug" },
  { sub: "cocos", label: "Cocos Creator 3.x", hint: "内置 8 个工具 · 覆盖导入与换皮", icon: "cube" },
  { sub: "cocos2x", label: "Cocos Creator 2.x", hint: "2.4 Prefab / .meta 增量导入与 MCP", icon: "cube" },
  { sub: "unity", label: "Unity", hint: "直接生成 UGUI Prefab 与 .meta + MCP", icon: "cube" },
  { sub: "godot", label: "Godot 4", hint: "直接生成 Control .tscn 场景与 MCP", icon: "cube" },
  { sub: "unreal", label: "Unreal Engine", hint: "UE 5.3+ UMG WidgetBlueprint 与 MCP", icon: "cube" },
];

type PrimaryNavItem = { name: SitePage; label: string; key: string };

export const SITE_PRIMARY_LINKS: PrimaryNavItem[] = [
  { key: "engines", name: "engines", label: "引擎插件" },
  { key: "learn", name: "learn", label: "教学中心" },
  { key: "docs", name: "docs", label: "文档" },
  { key: "pricing", name: "pricing", label: "套餐与点数" },
];

const workshopInfo: Record<StudioTool, { icon: IconName; hint: string }> = {
  terrain: { icon: "terrain", hint: "画河岸和小路，导出可编辑地图" },
  vfx: { icon: "zap", hint: "组合光效、粒子和拖尾" },
  frames: { icon: "film", hint: "从视频和雪碧图拆帧" },
  skin: { icon: "swap", hint: "替换贴图，保留节点和引用" },
  sfx: { icon: "headset", hint: "试听、调节并导出 WAV" },
};

const PRODUCT_PAGES = new Set<SitePage>(["reskin", "matting"]);

function ProductDropdown({ current, go }: { current: SitePage | null; go: Go }) {
  const [open, setOpen] = useState(false);
  const [locale] = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const isProductActive = current !== null && PRODUCT_PAGES.has(current);

  return (
    <div
      className={`site-drop ${open ? "open" : ""}`}
      ref={ref}
    >
      <button
        type="button"
        className={`site-drop-trigger ${isProductActive ? "on" : ""}`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((value) => !value)}
      >
        {t("创作工坊", locale)}
        <Icon name="chevronDown" size={13} />
      </button>
      <div className="site-drop-menu" role="menu" aria-hidden={!open}>
        {STUDIO_TOOLS.map(tool => (
          <a key={tool} role="menuitem" tabIndex={open ? 0 : -1} href={routePath({ page: "studio", tool })}>
            <span className="mini-icon"><Icon name={workshopInfo[tool].icon} size={15} /></span>
            <span className="site-drop-text">
              <strong>{t(STUDIO_TITLES[tool], locale)}</strong>
              <span>{workshopInfo[tool].hint}</span>
            </span>
          </a>
        ))}
        {PRODUCT_LINKS.filter(child => PRODUCT_PAGES.has(child.page)).map((child) => (
          <a
            key={child.page}
            role="menuitem"
            tabIndex={open ? 0 : -1}
            href={siteHref(child.page, child.sub)}
            className={current === child.page ? "on" : ""}
            onClick={(event) => handleSpaClick(event, () => { setOpen(false); go(child.page, child.sub); })}
          >
            <span className="mini-icon"><Icon name={child.icon} size={15} /></span>
            <span className="site-drop-text">
              <strong>{t(child.label, locale)}</strong>
              <span>{child.hint}</span>
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}

function SiteAccountMenu({ user, onEnter }: { user: AccountUser; onEnter: () => void }) {
  const [open, setOpen] = useState(false);
  const { signingOut, logout } = useSignOut();
  const [locale] = useLocale();
  const catalog = usePlans();
  const mode = useReleaseMode();
  const betaMode = mode !== "standard";
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));

  const name = accountName(user);
  const planLabel = mode === "pending" ? "个人资料" : betaMode ? editionLabel : planName(user.plan, catalog.plans);
  const settingsHref = routePath({ page: "workbench", tab: "settings" });
  const ordersHref = `${settingsHref}#orders`;
  const workbenchHref = routePath({ page: "workbench", tab: "dashboard" });
  const adminHref = routePath({ page: "admin", tab: "overview" });

  return (
    <div className={`site-acct ${open ? "open" : ""}`} ref={ref}>
      <button
        type="button"
        className="site-acct-trigger"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${name} 账号菜单`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="avatar site-acct-avatar" aria-hidden="true">{accountInitial(user)}</span>
        <span className="site-acct-name">{name}</span>
        <Icon name="chevronDown" size={13} className="site-acct-caret" />
      </button>
      <div className="site-acct-menu" role="menu" aria-label="账号菜单" aria-hidden={!open}>
        <div className="site-acct-head">
          <div className="site-acct-head-row">
            <strong title={name}>{name}</strong>
            <span className="site-acct-plan">{planLabel}</span>
          </div>
          <span className="site-acct-email" title={user.email}>{user.email}</span>
        </div>
        <a
          role="menuitem"
          tabIndex={open ? 0 : -1}
          href={settingsHref}
          onClick={(event) => handleSpaClick(event, () => {
            setOpen(false);
            navigateTo({ page: "workbench", tab: "settings" });
          })}
        >
          <Icon name="user" size={15} />
          <span>{t("个人资料", locale)}</span>
        </a>
        {!betaMode && (
          <a
            role="menuitem"
            tabIndex={open ? 0 : -1}
            href={ordersHref}
            onClick={(event) => handleSpaClick(event, () => {
              setOpen(false);
              navigateTo({ page: "workbench", tab: "settings" }, { hash: "orders" });
            })}
          >
            <Icon name="note" size={15} />
            <span>{t("我的订单", locale)}</span>
          </a>
        )}
        <a
          role="menuitem"
          tabIndex={open ? 0 : -1}
          href={workbenchHref}
          onClick={(event) => handleSpaClick(event, () => {
            setOpen(false);
            onEnter();
          })}
        >
          <Icon name="home" size={15} />
          <span>{t("进入工作台", locale)}</span>
        </a>
        {user.admin && (
          <a
            role="menuitem"
            tabIndex={open ? 0 : -1}
            href={adminHref}
            onClick={(event) => handleSpaClick(event, () => {
              setOpen(false);
              navigateTo({ page: "admin", tab: "overview" });
            })}
          >
            <Icon name="shield" size={15} />
            <span>{t("运营后台", locale)}</span>
          </a>
        )}
        <div className="site-acct-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          tabIndex={open ? 0 : -1}
          className="site-acct-signout"
          disabled={signingOut}
          onClick={() => {
            setOpen(false);
            void logout();
          }}
        >
          <span>{signingOut ? "正在退出…" : t("退出登录", locale)}</span>
        </button>
      </div>
    </div>
  );
}

export function SiteNav({ current, go, onEnter }: { current: SitePage | null; go: Go; onEnter: () => void }) {
  const [menu, setMenu] = useState(false);
  const header = useRef<HTMLElement>(null);
  useDismiss(header, menu, () => setMenu(false));
  const [login, setLogin] = useState<"login" | "signup" | null>(null);
  const { user, ready } = useAccount();
  const catalog = usePlans();
  const mode = useReleaseMode();
  const betaMode = mode !== "standard";
  const [locale] = useLocale();
  const [scrolled, setScrolled] = useState(false);
  const primaryLinks = mode !== "standard" ? SITE_PRIMARY_LINKS.filter((item) => item.name !== "pricing") : SITE_PRIMARY_LINKS;
  const settingsHref = routePath({ page: "workbench", tab: "settings" });
  const ordersHref = `${settingsHref}#orders`;

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => setMenu(false), [current]);

  return (
    <>
      <header ref={header} className={`site-nav ${scrolled ? "scrolled" : ""}`}>
      <a
        className="site-brand"
        href={siteHref("home")}
        onClick={(event) => handleSpaClick(event, () => go("home"))}
        title={t("返回首页", locale)}
      >
        <BrandMark size={34} />
        <span className="brand-name">{BRAND.name}</span>
      </a>

      <nav className="site-links" aria-label="主导航栏">
        <a href="/studio" aria-current={current === "studio" ? "page" : undefined} onClick={event => handleSpaClick(event, () => go("studio"))}>Studio</a>
        <ProductDropdown current={current} go={go} />
        <a href="/game">3D 游戏实验室</a>
        <a href="/workbench/ai">AI 创作</a>
        <a href="/tools" aria-current={current === "tools" ? "page" : undefined} onClick={event => handleSpaClick(event, () => go("tools"))}>工具箱</a>
        {primaryLinks.map((item) => (
          <a
            key={item.key}
            href={siteHref(item.name)}
            className={item.name === current ? "on" : ""}
            aria-current={item.name === current ? "page" : undefined}
            onClick={(event) => handleSpaClick(event, () => go(item.name))}
          >
            {t(item.label, locale)}
          </a>
        ))}
      </nav>

      <div className="site-actions">
        <ThemeToggle />
        {user ? (
          <SiteAccountMenu user={user} onEnter={onEnter} />
        ) : ready ? (
          <button type="button" className="btn btn-ghost site-login" onClick={() => setLogin("login")}>
            {t("登录", locale)}
          </button>
        ) : null}
        <a
          className="btn btn-primary site-enter"
          href={routePath({ page: "workbench", tab: "dashboard" })}
          onClick={(event) => handleSpaClick(event, onEnter)}
        >
          {t("进入工作台", locale)}<Icon name="arrowRight" />
        </a>
        <button
          type="button"
          className="icon-btn site-menu-btn"
          onClick={() => setMenu((value) => !value)}
          aria-label={t("展开菜单", locale)}
          aria-expanded={menu}
        >
          <Icon name={menu ? "close" : "menu"} size={18} />
        </button>
      </div>

      {menu && (
        <div className="site-drawer">
          <div className="site-drawer-group">
            <span className="site-drawer-label">创作工坊</span>
            <a href="/game">3D 游戏实验室</a>
            <a href="/workbench/ai">AI 创作</a>
            {STUDIO_TOOLS.map(tool => (
              <a key={tool} className="sub" href={routePath({ page: "studio", tool })}>
                {t(STUDIO_TITLES[tool], locale)}
                <Icon name="chevronRight" size={14} />
              </a>
            ))}
            {PRODUCT_LINKS.map((child) => (
              <a
                key={child.page}
                href={siteHref(child.page)}
                className={`sub ${current === child.page ? "on" : ""}`}
                onClick={(event) => handleSpaClick(event, () => { setMenu(false); go(child.page); })}
              >
                {t(child.label, locale)}
                <Icon name="chevronRight" size={14} />
              </a>
            ))}
          </div>
          {primaryLinks.map((item) => (
            <div key={item.key} className="site-drawer-group">
              <a
                href={siteHref(item.name)}
                className={item.name === current ? "on" : ""}
                aria-current={item.name === current ? "page" : undefined}
                onClick={(event) => handleSpaClick(event, () => { setMenu(false); go(item.name); })}
              >
                {t(item.label, locale)}
                <Icon name="chevronRight" size={15} />
              </a>
            </div>
          ))}
          {user && (
            <div className="site-drawer-group">
              <span className="site-drawer-label">{accountName(user)} · {mode === "pending" ? "个人资料" : betaMode ? editionLabel : planName(user.plan, catalog.plans)}</span>
              <a
                href={settingsHref}
                className="sub"
                onClick={(event) => handleSpaClick(event, () => {
                  setMenu(false);
                  navigateTo({ page: "workbench", tab: "settings" });
                })}
              >
                {t("个人资料", locale)}
                <Icon name="chevronRight" size={14} />
              </a>
              {!betaMode && (
                <a
                  href={ordersHref}
                  className="sub"
                  onClick={(event) => handleSpaClick(event, () => {
                    setMenu(false);
                    navigateTo({ page: "workbench", tab: "settings" }, { hash: "orders" });
                  })}
                >
                  {t("我的订单", locale)}
                  <Icon name="chevronRight" size={14} />
                </a>
              )}
              {user.admin && (
                <a
                  href={routePath({ page: "admin", tab: "overview" })}
                  className="sub"
                  onClick={(event) => handleSpaClick(event, () => {
                    setMenu(false);
                    navigateTo({ page: "admin", tab: "overview" });
                  })}
                >
                  {t("运营后台", locale)}
                  <Icon name="chevronRight" size={14} />
                </a>
              )}
            </div>
          )}
          <div className="site-drawer-actions">
            {user ? (
              <SignOutButton className="btn btn-ghost" />
            ) : ready ? (
              <button type="button" className="btn btn-ghost" onClick={() => setLogin("login")}>
                {t("登录", locale)}
              </button>
            ) : null}
          </div>
          <a
            className="btn btn-primary wide"
            href={routePath({ page: "workbench", tab: "dashboard" })}
            onClick={(event) => handleSpaClick(event, () => { setMenu(false); onEnter(); })}
          >
            {t("进入工作台", locale)}
            <Icon name="arrowRight" size={15} />
          </a>
        </div>
      )}
      </header>
      {login && <LoginDialog initialMode={login} onClose={() => setLogin(null)} />}
    </>
  );
}

export function SiteFooter({ go, onEnter }: { go: Go; onEnter: () => void }) {
  const [locale] = useLocale();
  const mode = useReleaseMode();
  return (
    <footer className="site-foot">
      <div className="site-foot-grid">
        <div className="site-foot-brand">
          <div className="site-brand static">
            <BrandMark size={26} />
            <span className="brand-name">{BRAND.name}</span>
          </div>
          <p>{t("本地工具在浏览器中处理素材。使用 AI 或云同步时，相关内容会发送至服务端。", locale)}</p>
        </div>
        <div>
          <h4>{t("产品", locale)}</h4>
          <a href={siteHref("engines")} onClick={(event) => handleSpaClick(event, () => go("engines"))}>{t("游戏引擎插件", locale)}</a>
          <a href={siteHref("studio")} onClick={(event) => handleSpaClick(event, () => go("studio"))}>{t("AI Studio 画布", locale)}</a>
          <a href={siteHref("reskin")} onClick={(event) => handleSpaClick(event, () => go("reskin"))}>{t("AI 无损换皮", locale)}</a>
          <a href={siteHref("matting")} onClick={(event) => handleSpaClick(event, () => go("matting"))}>{t("AI 智能抠图", locale)}</a>
          <a href={siteHref("tools")} onClick={(event) => handleSpaClick(event, () => go("tools"))}>{t("本地工具箱", locale)}</a>
        </div>
        <div>
          <h4>{t("资源", locale)}</h4>
          <a href={siteHref("learn")} onClick={(event) => handleSpaClick(event, () => go("learn"))}>{t("教学中心", locale)}</a>
          <a href={siteHref("learn", "guides")} onClick={(event) => handleSpaClick(event, () => go("learn", "guides"))}>{t("专题手册", locale)}</a>
          <a href={siteHref("learn", "naming")} onClick={(event) => handleSpaClick(event, () => go("learn", "naming"))}>{t("图层命名规范", locale)}</a>
          <a href={siteHref("docs")} onClick={(event) => handleSpaClick(event, () => go("docs"))}>{t("文档与 API", locale)}</a>
          <a href={siteHref("changelog")} onClick={(event) => handleSpaClick(event, () => go("changelog"))}>{t("更新日志", locale)}</a>
        </div>
        <div>
          <h4>{t("服务", locale)}</h4>
          <a href={routePath({ page: "workbench", tab: "dashboard" })} onClick={(event) => handleSpaClick(event, onEnter)}>{t("在线工作台", locale)}</a>
          {mode === "standard" && <a href={siteHref("pricing")} onClick={(event) => handleSpaClick(event, () => go("pricing"))}>{t("套餐与定价", locale)}</a>}
          <a href={siteHref("learn", "faq")} onClick={(event) => handleSpaClick(event, () => go("learn", "faq"))}>{t("常见问题", locale)}</a>
          <a href={siteHref("contact")} onClick={(event) => handleSpaClick(event, () => go("contact"))}>{t("反馈问题 / 联系我们", locale)}</a>
        </div>
      </div>
      <div className="site-foot-bar">
        <div className="site-foot-bottom">
          <span>{t("版权所有", locale)} © {new Date().getFullYear()} {BRAND.name}. {t("保留所有权利", locale)}</span>
          <div className="site-foot-legal">
            <a href={siteHref("privacy")} onClick={(event) => handleSpaClick(event, () => go("privacy"))}>{t("隐私政策", locale)}</a>
            <i aria-hidden="true">|</i>
            <a href={siteHref("terms")} onClick={(event) => handleSpaClick(event, () => go("terms"))}>{t("服务条款", locale)}</a>
          </div>
          <div className="site-foot-meta">
            <a href={siteHref("engines", "cocos")} onClick={(event) => handleSpaClick(event, () => go("engines", "cocos"))}>Cocos 3.x / 2.x</a>
            <i aria-hidden="true">|</i>
            <a href={siteHref("engines", "unity")} onClick={(event) => handleSpaClick(event, () => go("engines", "unity"))}>Unity</a>
            <i aria-hidden="true">|</i>
            <a href={siteHref("engines", "godot")} onClick={(event) => handleSpaClick(event, () => go("engines", "godot"))}>Godot 4</a>
            <i aria-hidden="true">|</i>
            <a href={siteHref("engines", "unreal")} onClick={(event) => handleSpaClick(event, () => go("engines", "unreal"))}>Unreal</a>
            <i aria-hidden="true">|</i>
            <strong className="site-foot-locale-active">简体中文</strong>
          </div>
        </div>
      </div>
    </footer>
  );
}

/** 帮助入口已收口至 SiteFooter，公共官网不再在右下角挂载全局悬浮球。 */
export function SiteSupport(_props: { go: Go }): null {
  return null;
}

/** 图文区块：一边简洁说明，一边可交互演示（去除冗余胶囊，保持宽松呼吸感）。 */
export function Feature({ id, eyebrow, tag, title, accent, body, points, demo, flip = false, wide = false, children }: {
  id?: string;
  eyebrow?: string;
  tag?: string;
  title: string;
  accent?: string;
  body: ReactNode;
  points?: Array<string | [IconName, string]>;
  demo: ReactNode;
  flip?: boolean;
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <section id={id} className={`feat ${flip ? "flip" : ""} ${wide ? "wide" : ""}`}>
      <div className="feat-copy">
        {(eyebrow || tag) && (
          <div className="section-kicker">
            {eyebrow && <span>{eyebrow}</span>}
            {tag && <em className="status-tag">{tag}</em>}
          </div>
        )}
        <h2>
          <Words>{title}</Words>
          {accent && <><br /><em className="accent-text"><Words>{accent}</Words></em></>}
        </h2>
        <p>{body}</p>
        {points && (
          <ul className="feat-points">
            {points.map((point) => {
              const [icon, text] = typeof point === "string" ? (["check", point] as const) : point;
              return <li key={text}><Icon name={icon} size={15} />{text}</li>;
            })}
          </ul>
        )}
        {children && <div className="feat-actions">{children}</div>}
      </div>
      <div className="feat-demo">{demo}</div>
    </section>
  );
}

/** 清爽的小节标题（无负外边距、无装饰胶囊）。 */
export function Intro({ eyebrow, title, accent, body, tag, align = "left", children }: {
  eyebrow?: string;
  title: string;
  accent?: string;
  body?: ReactNode;
  tag?: string;
  align?: "left" | "center";
  children?: ReactNode;
}) {
  return (
    <div className={`intro ${align === "center" ? "is-center" : ""}`}>
      {(eyebrow || tag) && (
        <div className="section-kicker">
          {eyebrow && <span>{eyebrow}</span>}
          {tag && <em className="status-tag">{tag}</em>}
        </div>
      )}
      <h2>
        <Words>{title}</Words>
        {accent && <em className="accent-text"><Words>{accent}</Words></em>}
      </h2>
      {body && <p>{body}</p>}
      {children}
    </div>
  );
}

/** 子页面抬头：去掉冗余外框胶囊，回归干净编辑部层级。 */
export function PageHero({ badge, title, accent, body, tag, children }: {
  badge?: string;
  icon?: IconName;
  title: string;
  accent: string;
  body: ReactNode;
  tag?: string;
  children?: ReactNode;
}) {
  return (
    <section className="page-hero">
      {(badge || tag) && (
        <div className="section-kicker">
          {badge && <span>{badge}</span>}
          {tag && <em className="status-tag">{tag}</em>}
        </div>
      )}
      <h1>
        <Words>{title}</Words>
        <br />
        <em className="accent-text"><Words>{accent}</Words></em>
      </h1>
      <p>{body}</p>
      {children}
    </section>
  );
}

export function Stats({ items }: { items: Array<[string, string]> }) {
  return (
    <div className="stats">
      {items.map(([value, label]) => (
        <div key={label}>
          <b>{value}</b>
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

export function Steps({ items }: { items: Array<{ icon: IconName; title: string; body: string }> }) {
  return (
    <div className="steps" data-columns={Math.min(items.length, 4)}>
      {items.map((item, index) => (
        <div key={item.title} className="step">
          <div className="step-top">
            <span className="step-icon"><Icon name={item.icon} size={17} /></span>
            <span className="step-no">{String(index + 1).padStart(2, "0")}</span>
          </div>
          <strong>{item.title}</strong>
          <span>{item.body}</span>
        </div>
      ))}
    </div>
  );
}

export function Cta({ title, accent, body, onEnter, actionLabel = "进入工作台", secondary }: {
  title: string;
  accent: string;
  body: string;
  onEnter: () => void;
  actionLabel?: string;
  secondary?: ReactNode;
}) {
  return (
    <section className="cta">
      <div>
        <h2>
          <Words>{title}</Words>
          <em className="accent-text"><Words>{accent}</Words></em>
        </h2>
        <p>{body}</p>
      </div>
      <div className="cta-actions">
        <button type="button" className="btn btn-primary btn-lg" onClick={onEnter}>
          {actionLabel}
          <Icon name="arrowRight" size={18} />
        </button>
        {secondary}
      </div>
    </section>
  );
}
