import { lazy, type ComponentType } from "react";
import type { Route, SitePage } from "./router";
import { isHandbookSlug, isLessonSlug } from "./ui/site/learn-slugs";
import type { PageProps } from "./ui/site/page-parts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = ComponentType<any>;
type ModuleLoader<T extends AnyComponent> = () => Promise<{ default: T }>;

export interface PreloadableComponent<T extends AnyComponent> {
  /**
   * 仅在挂载前即已预加载完成时同步返回真实组件（彻底规避 React 19 Suspense 300ms 揭示节流）；
   * 一旦曾向 React 返回过 Lazy，则永久锁定返回同一个 Lazy 引用，防止解析后因 element.type 变化导致整棵子树卸载重挂载。
   */
  Component: () => T;
  /** 触发后台加载；多次调用与 React.lazy 共享同一 Promise，失败后自动复位供重试。 */
  preload: () => Promise<void>;
  /** 仅用于测试与诊断：查询组件是否已同步就绪。 */
  isReady: () => boolean;
}

export function createPreloadable<T extends AnyComponent>(loader: ModuleLoader<T>): PreloadableComponent<T> {
  let resolved: T | null = null;
  let inflight: Promise<{ default: T }> | null = null;
  let lockedToLazy = false;

  const loadModule = (): Promise<{ default: T }> => {
    if (resolved) return Promise.resolve({ default: resolved });
    if (!inflight) {
      inflight = loader().then(
        (mod) => {
          resolved = mod.default;
          return mod;
        },
        (err) => {
          inflight = null;
          throw err;
        },
      );
    }
    return inflight;
  };

  const Lazy = lazy(loadModule);

  const preload = (): Promise<void> =>
    loadModule().then(
      () => undefined,
      () => undefined,
    );

  return {
    Component: () => {
      if (resolved && !lockedToLazy) return resolved;
      lockedToLazy = true;
      return Lazy as unknown as T;
    },
    preload,
    isReady: () => resolved !== null,
  };
}

// 顶层路由懒加载块：官网 / 工作台 / 编辑器 / 账号页 / 后台彻底互相解耦
export const SiteChunk = createPreloadable(() =>
  import("./ui/site/Site").then((module) => ({ default: module.Site })),
);
export const WorkbenchChunk = createPreloadable(() =>
  import("./workbench/Workbench").then((module) => ({ default: module.Workbench })),
);
export const EditorChunk = createPreloadable(() => import("./editor/EditorEntry"));
export const AccountPageChunk = createPreloadable(() =>
  import("./ui/site/AccountPages").then((module) => ({ default: module.AccountPage })),
);


export const STUDIO_CHUNKS = {
  terrain: createPreloadable(() => import("./terrain/TerrainStudio")),
  vfx: createPreloadable(() => import("./vfx/SkillVfxForge").then((mod) => ({ default: mod.VfxStudioPage }))),
  frames: createPreloadable(() => import("./shell/FramesStudio").then((mod) => ({ default: mod.FramesStudioPage }))),
  skin: createPreloadable(() => import("./skin/SkinStudioPage").then((mod) => ({ default: mod.SkinStudioPage }))),
  sfx: createPreloadable(() => import("./audio/PresetSfxBrowser").then((mod) => ({ default: mod.SfxStudioPage }))),
};

// 官网二级页面按所在文件分块并支持与 Site 并行预热，消除二级路由嵌套 Suspense 瀑布流
const loadCore = () => import("./ui/site/pages-core");
const loadEngines = () => import("./ui/site/pages-engines");
const loadMore = () => import("./ui/site/pages-more");
const loadLessonReader = () => import("./ui/site/LessonReader");

export const LessonReaderChunk = createPreloadable(() =>
  loadLessonReader().then((mod) => ({ default: mod.LessonReader })),
);
export const HandbookReaderChunk = createPreloadable(() =>
  loadLessonReader().then((mod) => ({ default: mod.HandbookReader })),
);

function createSitePage<K extends string, M extends Record<K, ComponentType<PageProps>>>(
  load: () => Promise<M>,
  exportName: K,
): PreloadableComponent<ComponentType<PageProps>> {
  return createPreloadable<ComponentType<PageProps>>(() =>
    load().then((mod) => ({ default: mod[exportName] })),
  );
}

export const SITE_SUBPAGE_CHUNKS: Record<SitePage, PreloadableComponent<ComponentType<PageProps>>> = {
  home: createSitePage(() => import("./ui/site/pages"), "HomePage"),
  studio: createSitePage(loadCore, "StudioPage"),
  reskin: createSitePage(() => import("./ui/site/ReskinPage"), "ReskinPage"),
  engines: createSitePage(loadEngines, "EnginesPage"),
  matting: createSitePage(loadMore, "MattingPage"),
  tools: createSitePage(() => import("./ui/site/ToolsPage"), "ToolsPage"),
  learn: createSitePage(() => import("./ui/site/LearnPage"), "LearnPage"),
  pricing: createSitePage(() => import("./ui/site/PricingPage"), "PricingPage"),
  docs: createSitePage(loadMore, "DocsPage"),
  changelog: createSitePage(loadMore, "ChangelogPage"),
  contact: createSitePage(loadMore, "ContactPage"),
  privacy: createSitePage(loadMore, "PrivacyPage"),
  terms: createSitePage(loadMore, "TermsPage"),
};

/**
 * 首屏挂载前并行预热当前路由对应的懒加载分块（设上限超时防止弱网阻断挂载）。
 * - 命中缓存或快网时 15-40ms 内同步就绪，首帧直接渲染真实页面、零 Suspense 300ms 揭示延迟；
 * - /editor/:id 仅触发后台预热而不等待，让 App 立即并行执行 openProject 与 300ms 真实进度遮罩。
 */
export function preloadInitialRoute(route: Route, maxWaitMs = 240): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (route.page === "site") {
    tasks.push(SiteChunk.preload());
    tasks.push(SITE_SUBPAGE_CHUNKS[route.name].preload());
    if (route.name === "learn" && route.sub) {
      if (isLessonSlug(route.sub)) tasks.push(LessonReaderChunk.preload());
      else if (isHandbookSlug(route.sub)) tasks.push(HandbookReaderChunk.preload());
    }
  } else if (route.page === "workbench") {
    tasks.push(WorkbenchChunk.preload());
  } else if (route.page === "studio") {
    tasks.push(STUDIO_CHUNKS[route.tool].preload());
  } else if (route.page === "account") {
    tasks.push(AccountPageChunk.preload());
  } else if (route.page === "editor") {
    void EditorChunk.preload();
    return Promise.resolve();
  } else {
    return Promise.resolve();
  }

  const all = Promise.all(tasks).then(() => undefined);
  if (maxWaitMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, maxWaitMs);
    void all.finally(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}
