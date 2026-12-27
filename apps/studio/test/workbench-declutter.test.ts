import "./public-release.fixture";
import { boot } from "../src/state/boot";
import { ConfirmProvider, ToastProvider } from "@ui";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseRoute, routePath, type WorkbenchTab } from "../src/router";
import { buildFramesGuideSteps } from "../src/shell/FramesStudio";
import { SidebarAccount, SupportButton } from "../src/workbench/extras";
import { SupportButton as LiteSupportButton } from "../src/workbench/extras-lite";
import {
  DashboardTab,
  isProjectsFamilyTab,
  PROJECTS_FAMILY_TABS,
  ProjectsTab,
  resolveActiveNavId,
  shouldCollapseDashboardIntro,
  Workbench,
  WORKBENCH_PRIMARY_NAV,
} from "../src/workbench/Workbench";

const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readSrc(relPath: string): string {
  return readFileSync(join(STUDIO_ROOT, "src", relPath), "utf8");
}

function renderWorkbench(tab: WorkbenchTab): string {
  const noop = () => undefined;
  const workbench = createElement(Workbench, {
      tab,
      onTab: noop,
      onLanding: noop,
      busy: false,
      onNew: noop,
      onImport: noop,
      onImportPackage: noop,
      onCreateTemplate: noop,
      onOpenSample: noop,
      onOpenStudio: noop,
      onDropFile: noop,
      onOpenProject: noop,
  });
  return renderToStaticMarkup(createElement(ToastProvider, { children: createElement(ConfirmProvider, { children: workbench }) }));
}

describe("Workbench 侧栏极简 6 项导航与项目簇完整路由兼容", () => {
  it("侧栏主导航精确精简为 6 项且零分组标题噪音", () => {
    expect(WORKBENCH_PRIMARY_NAV).toHaveLength(6);
    expect(WORKBENCH_PRIMARY_NAV.map((item) => [item.id, item.label])).toEqual([
      ["dashboard", "工作台"],
      ["local", "我的项目"],
      ["tools", "工具箱"],
      ["ai", "AI 创作"],
      ["templates", "界面模板"],
      ["learn", "教学中心"],
    ]);

    const html = renderWorkbench("dashboard");
    const navButtons = html.match(/class="wb-nav-item(?:\s+on)?"/g) ?? [];
    expect(navButtons).toHaveLength(6);
    expect(html).not.toContain("wb-nav-group");
  });

  it("local / cloud / shared / requests / trash 全量路由保持兼容，侧栏统一高亮「我的项目」并展示页内切换栏", () => {
    expect(PROJECTS_FAMILY_TABS).toEqual(["local", "cloud", "shared", "requests", "trash"]);

    for (const projectTab of PROJECTS_FAMILY_TABS) {
      expect(isProjectsFamilyTab(projectTab)).toBe(true);
      expect(resolveActiveNavId(projectTab)).toBe("local");

      const path = routePath({ page: "workbench", tab: projectTab });
      expect(path).toBe(`/workbench/${projectTab}`);
      expect(parseRoute(path)).toEqual({ page: "workbench", tab: projectTab });

      const html = renderWorkbench(projectTab);
      expect(html).toContain('class="wb-projects-bar"');
      expect(html).toContain("本地项目");
      expect(html).toContain("云端项目");
      expect(html).toContain("共享给我");
      expect(html).toContain("访问申请");
      expect(html).toContain("回收站");
      expect(html).toMatch(/class="wb-nav-item on"[^>]*aria-current="page"[^>]*>.*?我的项目<\/span>/);
    }

    // 邀请深链保持 100% 兼容
    expect(parseRoute("/workbench/shared/AB12CD34")).toEqual({
      page: "workbench",
      tab: "shared",
      join: "AB12CD34",
    });
    expect(routePath({ page: "workbench", tab: "shared", join: "AB12CD34" })).toBe("/workbench/shared/AB12CD34");

    // 非项目簇路由独立高亮或返回 null（settings）
    expect(isProjectsFamilyTab("dashboard")).toBe(false);
    expect(isProjectsFamilyTab("tools")).toBe(false);
    expect(resolveActiveNavId("tools")).toBe("tools");
    expect(resolveActiveNavId("ai")).toBe("ai");
    expect(resolveActiveNavId("settings")).toBeNull();
  });
});

describe("全局悬浮蓝色 .support 浮球彻底移除与侧栏单行账号区", () => {
  it("workbench.css 不再包含 fixed 悬浮 .support 规则与圆形蓝色 .support-btn 样式", () => {
    const css = readSrc("workbench/workbench.css");
    expect(css).not.toMatch(/\.support\s*\{[^}]*position\s*:\s*fixed/i);
    expect(css).not.toMatch(/\.support-btn\b/);
    expect(css).toContain(".support { position: relative;");
    expect(css).toContain(".support-sidebar .support-card");
  });

  it("SupportButton 支持 sidebar / inline 两种非悬浮形态，Workbench 仅在侧栏工具条中挂载", () => {
    expect(SupportButton).toBe(LiteSupportButton);

    const sidebarHtml = renderToStaticMarkup(
      createElement(SupportButton, {
        variant: "sidebar",
        onLearn: () => undefined,
        onOpenSample: () => undefined,
        onReplayOnboarding: () => undefined,
      }),
    );
    expect(sidebarHtml).toContain("support support-sidebar");
    expect(sidebarHtml).toContain("icon-btn support-trigger");
    expect(sidebarHtml).not.toContain("support-btn");

    const inlineHtml = renderToStaticMarkup(
      createElement(SupportButton, {
        variant: "inline",
        onLearn: () => undefined,
      }),
    );
    expect(inlineHtml).toContain("support support-inline");
    expect(inlineHtml).toContain("support-trigger-inline");
    expect(inlineHtml).not.toContain("support-btn");

    const wbHtml = renderWorkbench("dashboard");
    expect(wbHtml).toContain("support support-sidebar");
    expect(wbHtml).not.toContain("support-btn");
    // 确认 Workbench.tsx 仅在 SidebarAccount 的 support 插槽里挂载一次 SupportButton
    const wbSrc = readSrc("workbench/Workbench.tsx");
    const supportMatches = wbSrc.match(/<SupportButton\b/g) ?? [];
    expect(supportMatches).toHaveLength(1);
    expect(wbSrc).toContain('variant="sidebar"');
  });

  it("未登录 SidebarAccount 收敛为单行登录入口与无框工具条，彻底移除双层边框「套餐 免费版」盒", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarAccount, {
        onLogin: () => undefined,
        onPlans: () => undefined,
        onSettings: () => undefined,
        support: createElement(SupportButton, { variant: "sidebar", onLearn: () => undefined }),
      }),
    );
    expect(html).toContain("wb-acct-entry");
    expect(html).toContain("登录 / 注册");
    expect(html).toContain("wb-side-tools");
    if (boot.channel === "community") {
      expect(html).not.toContain("wb-plan-link");
      expect(html).not.toContain("查看套餐与永久点数");
      expect(html).not.toContain("套餐");
    } else {
      expect(html).toContain("wb-plan-link");
    }
    expect(html).not.toContain("wb-meter");
    expect(html).not.toContain("本机离线模式");
  });
});

describe("Dashboard 有项目时收起顶部引导/快捷横条与 FramesStudio 干净步骤标题", () => {
  it("shouldCollapseDashboardIntro 在 0 项目时返回 false，在 >=1 项目时返回 true，并控制首屏渲染结构", () => {
    expect(shouldCollapseDashboardIntro(0)).toBe(false);
    expect(shouldCollapseDashboardIntro(1)).toBe(true);
    expect(shouldCollapseDashboardIntro(5)).toBe(true);

    const noop = () => undefined;
    const actions = {
      open: noop,
      rename: noop,
      toCloud: noop,
      unlink: noop,
      duplicate: noop,
      exportFile: noop,
      trash: noop,
      restore: noop,
      remove: noop,
    };

    // 还没有项目时提供四个创作入口、可编辑模板、工坊与引导。
    const emptyDashHtml = renderToStaticMarkup(
      createElement(DashboardTab, {
        busy: false,
        items: [],
        thumbs: new Map(),
        actions,
        onNew: noop,
        onImport: noop,
        onImportPackage: noop,
        onOpenSample: noop,
        onOpenSkin: noop,
        onTab: noop,
        onJoin: noop,
        onOpenVfx: noop,
        onOpenFrames: noop,
        onOpenSfx: noop,
        onOpenLesson: noop,
      }),
    );
    expect(emptyDashHtml).not.toContain("ob-welcome");
    expect(emptyDashHtml).toContain("wb-bento-stage");
    expect(emptyDashHtml).toContain("wb-primary-pair");
    for (const entry of ["导入 PSD / 图片", "新建项目", "从模板创建", "打开内置示例"]) {
      expect(emptyDashHtml).toContain(entry);
    }
    expect(emptyDashHtml).toContain("星港七日签到");
    expect(emptyDashHtml).toContain("wb-template-trio");
    expect(emptyDashHtml).toContain("wb-tool-strip");
    expect(emptyDashHtml).toContain("wb-tool-tile ai");
    expect(emptyDashHtml).toContain("wb-tool-tile accent");
    expect(emptyDashHtml).toContain("wb-tool-tile warn");
    expect(emptyDashHtml).toContain("wb-tool-tile ok");
    expect(emptyDashHtml.match(/class="wb-tool-motif-svg"/g) ?? []).toHaveLength(4);
    expect(emptyDashHtml).toContain("wb-tool-title");
    expect(emptyDashHtml).toContain("wb-tool-spec");
    expect(emptyDashHtml).toContain("wb-starter-drop");
    expect(emptyDashHtml).toContain("wb-starter-drop-cluster");
    expect(emptyDashHtml.match(/class="wb-starter-card(?:\s+[^"]*)?"/g) ?? []).toHaveLength(4);
    for (const img of ["lobby-sunny.webp", "market-glacier.webp", "market-sunny.webp", "result-sunny.webp"]) {
      expect(emptyDashHtml).toContain(img);
    }
    // 让首次打开示例所需的原图独占更多带宽。卡片只能请求对应的小图。
    const originals = [
      "chest.png", "lightning.png", "cards/frames-matting.webp",
      "voyage/lobby-sunny.webp", "voyage/lobby-glacier.webp", "voyage/market-sunny.webp", "voyage/market-glacier.webp",
    ];
    const asset = (path: string) => readFileSync(join(STUDIO_ROOT, "public/starport", path));
    let thumbnailBytes = 0;
    for (const path of originals) {
      const preview = "previews/" + path.split("/").pop()!.replace(/\.png$/, ".webp");
      expect(emptyDashHtml).toContain("starport/" + preview);
      expect(emptyDashHtml).not.toContain("starport/" + path);
      const thumbnail = asset(preview);
      expect(thumbnail.toString("ascii", 8, 12)).toBe("WEBP");
      thumbnailBytes += thumbnail.length;
    }
    expect(thumbnailBytes).toBeLessThan(originals.reduce((sum, path) => sum + asset(path).length, 0) / 3);
    expect(emptyDashHtml).toContain("lesson-grid");
    expect(emptyDashHtml.match(/class="lesson-icon"/g) ?? []).toHaveLength(3);
    expect(emptyDashHtml).not.toContain("lesson-body");
    expect(emptyDashHtml).not.toContain("wb-compact-tools");

    // 显式重播新手引导时仍支持展示 WelcomeGuide
    const replayDashHtml = renderToStaticMarkup(
      createElement(DashboardTab, {
        busy: false,
        items: [],
        thumbs: new Map(),
        actions,
        replayWelcome: true,
        onNew: noop,
        onImport: noop,
        onImportPackage: noop,
        onOpenSample: noop,
        onOpenSkin: noop,
        onTab: noop,
        onJoin: noop,
        onOpenVfx: noop,
        onOpenFrames: noop,
        onOpenSfx: noop,
        onOpenLesson: noop,
      }),
    );
    expect(replayDashHtml).toContain("ob-welcome");

    // >=1 项目时：收起顶部 WelcomeGuide 与快捷横条，大项目卡片直出首屏 + 底部轻量工坊入口
    const populatedDashHtml = renderToStaticMarkup(
      createElement(DashboardTab, {
        busy: false,
        items: [
          {
            id: "proj-1",
            name: "星港七日签到",
            width: 1280,
            height: 720,
            source: "psd",
            nodeCount: 24,
            createdAt: Date.now() - 60_000,
            updatedAt: Date.now(),
          },
        ],
        thumbs: new Map(),
        actions,
        onNew: noop,
        onImport: noop,
        onImportPackage: noop,
        onOpenSample: noop,
        onOpenSkin: noop,
        onTab: noop,
        onJoin: noop,
        onOpenVfx: noop,
        onOpenFrames: noop,
        onOpenSfx: noop,
        onOpenLesson: noop,
      }),
    );
    expect(populatedDashHtml).not.toContain("ob-welcome");
    expect(populatedDashHtml).not.toContain("wb-bento-stage");
    expect(populatedDashHtml).not.toContain("wb-tool-strip");
    expect(populatedDashHtml).toContain("wb-section-lead");
    expect(populatedDashHtml).toContain("project-card");
    expect(populatedDashHtml).toContain("星港七日签到");
    expect(populatedDashHtml).toContain("wb-compact-tools");
  });

  it("FramesStudio buildFramesGuideSteps 去除冗余数字前缀，避免与 SpotlightTour 圆圈序号重复", () => {
    const steps = buildFramesGuideSteps({
      hasFrames: false,
      frameCount: 0,
      onLoadDemoFromUpload: vi.fn(),
      onLoadDemoForPreview: vi.fn(),
    });
    expect(steps.map((s) => s.short)).toEqual([
      "选择来源模式",
      "导入或试玩",
      "去背与对齐",
      "筛选与导出",
    ]);
    for (const step of steps) {
      expect(step.short).not.toMatch(/^\d+\s*[.、]/);
    }
  });

  it("教学中心、实操视频流、侧栏新手任务与设置页均彻底拆除外层嵌套边框盒（零盒套盒）", () => {
    const wbCss = readSrc("workbench/workbench.css");
    const obCss = readSrc("onboarding/onboarding.css");
    const siteCss = readSrc("ui/site/learning.css");
    const baseCss = readSrc("styles.css");

    // 教学中心二级目录、阅读器外层、步骤流、视频卡片外层全部无框无白盒
    expect(wbCss).toMatch(/\.wb-lc-rail\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    expect(wbCss).toMatch(/\.wb-lc-reader\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    expect(wbCss).toMatch(/\.wb-lesson-step\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    expect(readSrc("ui/lesson-media.css")).toMatch(/\.lr-video-card\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    expect(wbCss).toMatch(/\.wb-lc-video-card\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);

    // 侧栏新手任务不再是独立带框白盒
    expect(obCss).toMatch(/\.ob-side-card\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);

    // 官网教学阅读器外层与侧栏目录去掉卡片外框
    expect(siteCss).toMatch(/\.lr-article\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    expect(siteCss).toMatch(/\.lr-aside-card\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);

    // 设置页分区去掉外层白底卡片盒，空状态去掉虚线边框
    expect(baseCss).toMatch(/\.settings-card\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    expect(baseCss).toMatch(/\.wb-empty\s*\{[^}]*border:\s*0;/);
  });

  it("templates / local(0项目) / settings 等其余工作台页同步应用 Bento、双皮肤实图模板与双栏设置布局", () => {
    const noop = () => undefined;
    const actions = {
      open: noop,
      rename: noop,
      toCloud: noop,
      unlink: noop,
      duplicate: noop,
      exportFile: noop,
      trash: noop,
      restore: noop,
      remove: noop,
    };
    const localZeroHtml = renderToStaticMarkup(
      createElement(ProjectsTab, {
        title: "本地项目",
        subtitle: "保存在这台电脑浏览器里的全部项目",
        loading: false,
        items: [],
        thumbs: new Map(),
        actions,
        onNew: noop,
        onImport: noop,
        onImportPackage: noop,
        onOpenSample: noop,
        showTools: true,
      }),
    );
    expect(localZeroHtml).toContain('aria-label="搜索项目"');
    expect(localZeroHtml).toContain("wb-local-zero");
    expect(localZeroHtml).toContain("wb-starter-drop-cluster");
    expect(localZeroHtml).toContain("/starport/voyage/signin-sunny.webp");
    expect(localZeroHtml).toContain("星港七日签到");
    expect(localZeroHtml).not.toContain("星港冒险主界面");
    expect(localZeroHtml.match(/class="wb-local-perk-row"/g) ?? []).toHaveLength(3);

    const templatesHtml = renderWorkbench("templates");
    expect(templatesHtml).toContain("wb-templates-grid");
    expect(templatesHtml.match(/class="wb-template-ic"/g) ?? []).toHaveLength(6);
    expect(templatesHtml).toContain("晨曦星港");
    expect(templatesHtml).toContain("冰川星港");
    for (const img of ["lobby-sunny.webp", "market-sunny.webp", "result-sunny.webp", "signin-sunny.webp", "bag-sunny.webp", "settings-sunny.webp"]) {
      expect(templatesHtml).toContain(img);
    }
    expect(templatesHtml).not.toContain("ta-panel");

    const settingsHtml = renderWorkbench("settings");
    expect(settingsHtml).toContain("wb-settings-grid");
    expect(settingsHtml).toContain("wb-setting-sec-ic");
  });
});
