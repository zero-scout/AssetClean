import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EditorTour, type TourFocusZone } from "../src/onboarding/EditorTour";
import {
  buildGuardRects,
  computeDialogPlacement,
  intersectWithViewport,
  padAndClamp,
  SpotlightTour,
  type SpotlightBox,
  type SpotlightStep,
  type SpotlightTargetSpec,
  type SpotlightTourProps,
} from "../src/onboarding/SpotlightTour";

const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Rect2D = { left: number; top: number; width: number; height: number };

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top };
    },
  } as DOMRect;
}

function rectsOverlap(a: Rect2D, b: Rect2D): boolean {
  const ax2 = a.left + a.width;
  const ay2 = a.top + a.height;
  const bx2 = b.left + b.width;
  const by2 = b.top + b.height;
  return a.left < bx2 && ax2 > b.left && a.top < by2 && ay2 > b.top;
}

function rectArea(r: Rect2D): number {
  return r.width * r.height;
}

/** 精确计算视口内一组矩形并集面积，用于校验 2D 网格剖分无遗漏且无重叠 */
function unionAreaInViewport(vw: number, vh: number, rects: Rect2D[]): number {
  const clamped = rects
    .map((r) => ({
      x1: Math.max(0, Math.min(vw, r.left)),
      y1: Math.max(0, Math.min(vh, r.top)),
      x2: Math.max(0, Math.min(vw, r.left + r.width)),
      y2: Math.max(0, Math.min(vh, r.top + r.height)),
    }))
    .filter((b) => b.x2 > b.x1 && b.y2 > b.y1);
  if (clamped.length === 0) return 0;

  const xs = Array.from(new Set(clamped.flatMap((b) => [b.x1, b.x2]))).sort((a, b) => a - b);
  const ys = Array.from(new Set(clamped.flatMap((b) => [b.y1, b.y2]))).sort((a, b) => a - b);
  let total = 0;
  for (let r = 0; r < ys.length - 1; r++) {
    const cy = (ys[r]! + ys[r + 1]!) / 2;
    const h = ys[r + 1]! - ys[r]!;
    for (let c = 0; c < xs.length - 1; c++) {
      const cx = (xs[c]! + xs[c + 1]!) / 2;
      if (clamped.some((b) => cx >= b.x1 && cx <= b.x2 && cy >= b.y1 && cy <= b.y2)) {
        total += (xs[c + 1]! - xs[c]!) * h;
      }
    }
  }
  return total;
}

function assertExactGuardPartition(vw: number, vh: number, cutouts: SpotlightBox[], guards: Rect2D[]): void {
  // 所有保护条均合法且完全位于视口内
  for (const g of guards) {
    expect(g.width).toBeGreaterThan(0);
    expect(g.height).toBeGreaterThan(0);
    expect(g.left).toBeGreaterThanOrEqual(0);
    expect(g.top).toBeGreaterThanOrEqual(0);
    expect(g.left + g.width).toBeLessThanOrEqual(vw);
    expect(g.top + g.height).toBeLessThanOrEqual(vh);
  }

  // 任意两条保护带互不重叠
  for (let i = 0; i < guards.length; i++) {
    for (let j = i + 1; j < guards.length; j++) {
      expect(rectsOverlap(guards[i]!, guards[j]!)).toBe(false);
    }
  }

  // 保护带绝不侵入任何亮窗
  for (const g of guards) {
    for (const c of cutouts) {
      if (c.width > 0 && c.height > 0) {
        expect(rectsOverlap(g, c)).toBe(false);
      }
    }
  }

  // 面积守恒：保护带总面积 + 亮窗并集面积 === 视口面积
  const guardSum = guards.reduce((acc, g) => acc + rectArea(g), 0);
  const cutoutUnion = unionAreaInViewport(vw, vh, cutouts);
  expect(guardSum + cutoutUnion).toBe(vw * vh);
}

describe("SpotlightTour 几何工具：padAndClamp", () => {
  it("正常外扩 pad 并保留圆角", () => {
    const box = padAndClamp(makeDomRect(100, 80, 200, 120), 6, 12, 1280, 800);
    expect(box).toEqual({ left: 94, top: 74, width: 212, height: 132, radius: 12 });
  });

  it("贴边元素自动钳制到视口边界内，负 pad 可向内收拢", () => {
    const edge = padAndClamp(makeDomRect(2, 3, 1276, 795), 10, 14, 1280, 800);
    expect(edge).toEqual({ left: 0, top: 0, width: 1280, height: 800, radius: 14 });

    const shrunk = padAndClamp(makeDomRect(50, 40, 200, 100), -6, 8, 1280, 800);
    expect(shrunk).toEqual({ left: 56, top: 46, width: 188, height: 88, radius: 8 });
  });

  it("对零尺寸、完全越界、视口无效或过小目标返回 null", () => {
    expect(padAndClamp(makeDomRect(10, 10, 0, 50), 4, 8, 1280, 800)).toBeNull();
    expect(padAndClamp(makeDomRect(10, 10, 50, 0), 4, 8, 1280, 800)).toBeNull();
    expect(padAndClamp(makeDomRect(1400, 100, 100, 100), 6, 8, 1280, 800)).toBeNull();
    expect(padAndClamp(makeDomRect(100, 100, 100, 100), 6, 8, 0, 800)).toBeNull();
    expect(padAndClamp(makeDomRect(100, 100, 10, 10), -4, 8, 1280, 800)).toBeNull();
  });
});

describe("SpotlightTour 几何工具：intersectWithViewport", () => {
  it("把目标框精确裁剪到容器内（含 4px 内边距）与视口交集", () => {
    const canvas = makeDomRect(200, 40, 1200, 900);
    const clip = makeDomRect(264, 50, 700, 720);
    const box = intersectWithViewport(canvas, clip, 0, 6, 1280, 800);
    expect(box).toEqual({ left: 268, top: 54, width: 692, height: 712, radius: 6 });
  });

  it("当交集小于 24×24、互不相交或矩形退化时返回 null", () => {
    const clip = makeDomRect(264, 50, 700, 720);
    // 完全在 clip 左侧之外
    expect(intersectWithViewport(makeDomRect(0, 100, 200, 200), clip, 0, 6, 1280, 800)).toBeNull();
    // 交集宽度仅 16px（< 24）
    expect(intersectWithViewport(makeDomRect(268, 100, 16, 200), clip, 0, 6, 1280, 800)).toBeNull();
    // 退化尺寸
    expect(intersectWithViewport(makeDomRect(300, 100, 0, 200), clip, 0, 6, 1280, 800)).toBeNull();
    expect(intersectWithViewport(makeDomRect(300, 100, 200, 200), makeDomRect(0, 0, 0, 0), 0, 6, 1280, 800)).toBeNull();
  });
});

describe("SpotlightTour 几何剖分：buildGuardRects", () => {
  it("0 个亮窗时返回覆盖全屏的单条保护带；空视口返回空数组", () => {
    expect(buildGuardRects(0, 800, [])).toEqual([]);
    expect(buildGuardRects(1280, 0, [])).toEqual([]);
    expect(buildGuardRects(1280, 800, [])).toEqual([{ left: 0, top: 0, width: 1280, height: 800 }]);
  });

  it("1 个居中亮窗：水平合并后仅产出 4 条最优保护带且面积守恒", () => {
    const cutouts: SpotlightBox[] = [{ left: 300, top: 150, width: 400, height: 300, radius: 12 }];
    const guards = buildGuardRects(1280, 800, cutouts);
    expect(guards).toHaveLength(4);
    assertExactGuardPartition(1280, 800, cutouts, guards);
  });

  it("2 个水平分离亮窗（如左侧图层栏 + 中间画布）：精确挖空且无重叠", () => {
    const cutouts: SpotlightBox[] = [
      { left: 0, top: 50, width: 264, height: 722, radius: 12 },
      { left: 320, top: 110, width: 580, height: 520, radius: 6 },
    ];
    const guards = buildGuardRects(1280, 800, cutouts);
    assertExactGuardPartition(1280, 800, cutouts, guards);
    expect(guards.length).toBeLessThanOrEqual(10);
  });

  it("2 个垂直堆叠亮窗（如 VFX 时间轴顶部提示栏 + 中间主体卡片）：上下两窗均 100% 穿透不被误遮", () => {
    const cutouts: SpotlightBox[] = [
      { left: 200, top: 64, width: 880, height: 92, radius: 14 },
      { left: 280, top: 220, width: 720, height: 380, radius: 16 },
    ];
    const guards = buildGuardRects(1280, 800, cutouts);
    assertExactGuardPartition(1280, 800, cutouts, guards);
    // 顶部、中间缝隙、底部与两侧保护带精简合并
    expect(guards.length).toBeLessThanOrEqual(8);
  });

  it("2 个部分重叠或嵌套亮窗：按并集精准镂空，不侵入任意亮窗", () => {
    const overlapping: SpotlightBox[] = [
      { left: 100, top: 100, width: 320, height: 240, radius: 12 },
      { left: 280, top: 220, width: 360, height: 260, radius: 12 },
    ];
    const guardsOverlap = buildGuardRects(1280, 800, overlapping);
    assertExactGuardPartition(1280, 800, overlapping, guardsOverlap);

    const nested: SpotlightBox[] = [
      { left: 120, top: 80, width: 500, height: 400, radius: 12 },
      { left: 200, top: 160, width: 180, height: 140, radius: 8 },
    ];
    const guardsNested = buildGuardRects(1280, 800, nested);
    assertExactGuardPartition(1280, 800, nested, guardsNested);
  });

  it("越界亮窗、全屏亮窗及退化亮窗均能安全处理", () => {
    const outOfBounds: SpotlightBox[] = [{ left: -40, top: -20, width: 240, height: 220, radius: 10 }];
    const guardsOob = buildGuardRects(1280, 800, outOfBounds);
    assertExactGuardPartition(1280, 800, outOfBounds, guardsOob);

    const fullScreen: SpotlightBox[] = [{ left: 0, top: 0, width: 1280, height: 800, radius: 0 }];
    expect(buildGuardRects(1280, 800, fullScreen)).toEqual([]);

    const withDegenerate: SpotlightBox[] = [
      { left: 100, top: 100, width: 0, height: 200, radius: 8 },
      { left: 200, top: 120, width: 300, height: 200, radius: 12 },
    ];
    const guardsDeg = buildGuardRects(1280, 800, withDegenerate);
    expect(guardsDeg).toHaveLength(4);
    assertExactGuardPartition(1280, 800, withDegenerate, guardsDeg);
  });
});

describe("SpotlightTour 导出契约、SSR 渲染与 EditorTour / CSS 集成", () => {
  const sampleTarget: SpotlightTargetSpec = {
    selector: '[data-demo="target"]',
    clipSelector: '[data-demo="clip"]',
    pad: 8,
    radius: 14,
  };

  const sampleSteps: SpotlightStep[] = [
    {
      id: "step-1",
      short: "1. 挑模板",
      title: "挑 1 套内置模板",
      desc: "先选一套模板快速看实时效果",
      badge: "已就绪",
      done: true,
      primary: sampleTarget,
      quickAction: { label: "切换到模板库", run: vi.fn() },
    },
    {
      id: "step-2",
      short: "2. 调参数",
      title: "调整节点连线与色板",
      desc: "色板 / 修饰 / 元素连入主体",
      primary: { selector: '[data-demo="graph"]' },
    },
    {
      id: "step-3",
      short: "3. 导出",
      title: "试听音效并一键导出",
      primary: { selector: '[data-demo="export"]' },
    },
  ];

  it("open=false 时不渲染任何 DOM", () => {
    const props: SpotlightTourProps = {
      open: false,
      ariaLabel: "测试引导",
      steps: sampleSteps,
      stepIndex: 0,
      onStepChange: vi.fn(),
      onClose: vi.fn(),
    };
    expect(renderToStaticMarkup(createElement(SpotlightTour, props))).toBe("");
  });

  it("支持自定义 zIndex、desc 副标题、上一步按钮、步骤数自适应与完成文案", () => {
    const step0Html = renderToStaticMarkup(
      createElement(SpotlightTour, {
        open: true,
        ariaLabel: "特效工坊引导",
        kickerPrefix: "特效向导",
        steps: sampleSteps,
        stepIndex: 0,
        onStepChange: vi.fn(),
        onClose: vi.fn(),
        showPrevButton: true,
        skipLabel: "跳过",
        finishLabel: "开始制作",
        zIndex: 1400,
      }),
    );
    expect(step0Html).toContain('aria-label="特效工坊引导"');
    expect(step0Html).toContain("特效向导 · 第 1 / 3 步");
    expect(step0Html).toContain("挑 1 套内置模板");
    expect(step0Html).toContain('class="ob-tour-desc"');
    expect(step0Html).toContain("先选一套模板快速看实时效果");
    expect(step0Html).toContain("切换到模板库");
    expect(step0Html).toContain("跳过");
    expect(step0Html).toContain("下一步");
    expect(step0Html).not.toContain("ob-tour-prev"); // 第 1 步隐藏上一步按钮
    expect(step0Html).toContain("--ob-spot-z:1400");
    expect(step0Html).toContain("--ob-step-cols:3");

    const lastStepHtml = renderToStaticMarkup(
      createElement(SpotlightTour, {
        open: true,
        ariaLabel: "特效工坊引导",
        steps: sampleSteps,
        stepIndex: 2,
        onStepChange: vi.fn(),
        onClose: vi.fn(),
        showPrevButton: true,
        finishLabel: "开始制作",
      }),
    );
    expect(lastStepHtml).toContain("ob-tour-prev");
    expect(lastStepHtml).toContain("上一步");
    expect(lastStepHtml).toContain("开始制作");
    expect(lastStepHtml).not.toContain("下一步");
  });

  it("celebrating=true 且提供 celebration 时渲染庆祝卡片", () => {
    const html = renderToStaticMarkup(
      createElement(SpotlightTour, {
        open: true,
        ariaLabel: "画布互动向导",
        steps: sampleSteps,
        stepIndex: 2,
        onStepChange: vi.fn(),
        onClose: vi.fn(),
        celebrating: true,
        celebration: {
          kicker: "已完成 4 步核心流程",
          title: "你已跑通从图层编辑到原生引擎导出的完整工作流！",
          ctaLabel: "开始自由创作",
          onCta: vi.fn(),
        },
      }),
    );
    expect(html).toContain("ob-tour-done");
    expect(html).toContain("已完成 4 步核心流程");
    expect(html).toContain("开始自由创作");
  });

  it("EditorTour 消费 SpotlightTour、保留 TourFocusZone 与全部 4 步及菜单自动暂停选择器", () => {
    const zoneCheck: TourFocusZone = "layers";
    expect(zoneCheck).toBe("layers");
    expect(typeof EditorTour).toBe("function");

    const editorTourSrc = readFileSync(join(STUDIO_ROOT, "src/onboarding/EditorTour.tsx"), "utf8");
    expect(editorTourSrc).toContain('from "./SpotlightTour"');
    expect(editorTourSrc).toContain("<SpotlightTour");
    expect(editorTourSrc).toContain(".menu-pop");
    expect(editorTourSrc).toContain(".ed-menu-pop");
    expect(editorTourSrc).toContain(".ed-pop");
    expect(editorTourSrc).toContain(".modal-backdrop");
    expect(editorTourSrc).toContain(".ed-modal-backdrop");
  });

  it("onboarding.css 配置 --ob-spot-z 继承全局引导层、.ob-tour-desc、.ob-tour-prev 及明暗主题对比度", () => {
    const css = readFileSync(join(STUDIO_ROOT, "src/onboarding/onboarding.css"), "utf8");
    expect(css).toContain("var(--ob-spot-z, var(--z-tour))");
    expect(css).toContain("calc(var(--ob-spot-z, var(--z-tour)) + 1)");
    expect(css).toContain("calc(var(--ob-spot-z, var(--z-tour)) + 2)");
    expect(css).toContain(".ob-tour-desc");
    expect(css).toContain(".ob-tour-prev");
    expect(css).toContain("color-mix(in srgb, var(--palette-slate-2) 56%, transparent)");
    expect(css).toContain("color-mix(in srgb, var(--palette-slate-1) 72%, transparent)");
    // RPG 大字号与探出立绘样式校验
    expect(css).toContain("font-size: 19px;");
    expect(css).toContain("font-size: 15px;");
    expect(css).toContain(".ob-rpg-portrait");
    expect(css).toContain(".ob-rpg-tail");
  });

  it("computeDialogPlacement 按亮窗形状智能贴身锚定（下/右/左/上），零遮挡主/副亮窗且不越界", () => {
    // 1. 顶部横向页签（如 FramesStudio Step 1）-> 优先贴紧正下方 bottom
    const topTabs: SpotlightBox = { left: 260, top: 180, width: 760, height: 56, radius: 12 };
    const pBottom = computeDialogPlacement(1280, 800, topTabs, null, 520, 240);
    expect(pBottom.placement).toBe("bottom");
    expect(pBottom.top).toBeGreaterThanOrEqual(topTabs.top + topTabs.height + 20);
    expect(pBottom.top + 240).toBeLessThanOrEqual(780);

    // 2. 左侧竖栏（如 VFX 节点库 + 右侧实时舞台）-> 贴紧右侧 right 且不遮挡右侧舞台
    const leftRail: SpotlightBox = { left: 10, top: 60, width: 270, height: 720, radius: 12 };
    const rightStage: SpotlightBox = { left: 950, top: 60, width: 318, height: 320, radius: 12 };
    const pRight = computeDialogPlacement(1280, 800, leftRail, rightStage, 520, 240);
    expect(pRight.placement).toBe("right");
    expect(pRight.left).toBeGreaterThanOrEqual(leftRail.left + leftRail.width + 20);
    expect(pRight.left + 520).toBeLessThanOrEqual(rightStage.left);

    // 3. 右侧竖栏（如画布属性栏）-> 贴紧左侧 left
    const rightPanel: SpotlightBox = { left: 960, top: 56, width: 310, height: 700, radius: 12 };
    const pLeft = computeDialogPlacement(1280, 800, rightPanel, null, 520, 240);
    expect(pLeft.placement).toBe("left");
    expect(pLeft.left + 520).toBeLessThanOrEqual(rightPanel.left - 20);

    // 4. 底部操作区 -> 贴紧正上方 top 且顶部为探出立绘留足 >= 44px 空间
    const bottomBar: SpotlightBox = { left: 340, top: 640, width: 600, height: 90, radius: 12 };
    const pTop = computeDialogPlacement(1280, 800, bottomBar, null, 520, 240);
    expect(pTop.placement).toBe("top");
    expect(pTop.top + 240).toBeLessThanOrEqual(bottomBar.top - 20);
    expect(pTop.top).toBeGreaterThanOrEqual(44);
  });
});
