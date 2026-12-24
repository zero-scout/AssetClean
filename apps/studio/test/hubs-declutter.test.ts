import "./public-release.fixture";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TOOL_CONFIGS } from "../src/shell/tools";
import {
  buildLocalVideoSpritePrompts,
  resolveVideoVisionState,
  VideoReversePromptCard,
} from "../src/shell/VideoReversePromptCard";
import { AiHub, CANVAS_AI_CARDS, STANDALONE_AI_CARDS } from "../src/workbench/AiHub";
import {
  COMPRESS_PRESET_TOOLS,
  HERO_WORKSHOPS,
  IMAGE_PACK_TOOLS,
  ToolsHub,
} from "../src/workbench/ToolsHub";
import type { ProjectSummary } from "../src/workbench/storage";

const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readSrc(relPath: string): string {
  return readFileSync(join(STUDIO_ROOT, "src", relPath), "utf8");
}

function countChineseChars(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

const SAMPLE_RECENT: ProjectSummary[] = [
  {
    id: "proj-1",
    name: "星港冒险主界面",
    updatedAt: 1760000000000,
    width: 1280,
    height: 720,
    nodeCount: 18,
    imageCount: 6,
  },
];

describe("ToolsHub workshops and local tools", () => {
  it("groups the five workshops, four image tools, and three preset tools without duplicates", () => {
    expect(new Set(HERO_WORKSHOPS.map((item) => item.id))).toEqual(new Set([
      "tool.terrain",
      "tool.skillVfx",
      "tool.video2frames",
      "file.openSkin",
      "tool.sfxLibrary",
    ]));
    expect(IMAGE_PACK_TOOLS.map((item) => item.id)).toEqual([
      "tool.matting",
      "tool.bmfont",
      "tool.atlas",
      "tool.nineSlice",
    ]);
    expect(COMPRESS_PRESET_TOOLS.map((item) => item.id)).toEqual([
      "tool.compress",
      "tool.stylePresets",
      "tool.voicePresets",
    ]);

    const allIds = [
      ...HERO_WORKSHOPS.map((i) => i.id),
      ...IMAGE_PACK_TOOLS.map((i) => i.id),
      ...COMPRESS_PRESET_TOOLS.map((i) => i.id),
    ];
    expect(new Set(allIds).size).toBe(12);
    for (const tool of [...IMAGE_PACK_TOOLS, ...COMPRESS_PRESET_TOOLS]) {
      expect(TOOL_CONFIGS[tool.id]).toBeDefined();
    }
  });

  it("keeps every ToolsHub card subtitle concise (<= 12 Chinese chars & <= 14 total chars)", () => {
    const allSubtitles = [
      ...HERO_WORKSHOPS.map((i) => ({ id: i.id, subtitle: i.subtitle })),
      ...IMAGE_PACK_TOOLS.map((i) => ({ id: i.id, subtitle: i.subtitle })),
      ...COMPRESS_PRESET_TOOLS.map((i) => ({ id: i.id, subtitle: i.subtitle })),
    ];
    for (const { subtitle } of allSubtitles) {
      expect(subtitle.length).toBeGreaterThan(0);
      expect(subtitle.length).toBeLessThanOrEqual(14);
      expect(countChineseChars(subtitle)).toBeLessThanOrEqual(12);
    }
  });

  it("renders the 5 + 4 + 3 grids, BYOV disclosure, and canvas controls", () => {
    const html = renderToStaticMarkup(
      createElement(ToolsHub, {
        recentProjects: SAMPLE_RECENT,
        onOpenProject: () => undefined,
        onOpenSample: () => undefined,
        onOpenStudio: () => undefined,
      }),
    );

    expect(html).toContain('data-hub="tools"');
    expect(html).toContain('data-hub-row="workshops"');
    expect(html).toContain('data-hub-row="image-pack"');
    expect(html).toContain('data-hub-row="compress-presets"');

    expect(html.match(/class="hub-grid-3"/g)).toHaveLength(1);
    expect(html.match(/class="hub-grid-4"/g)).toHaveLength(1);
    expect(html.match(/class="hub-workshops"/g)).toHaveLength(1);
    expect(html.match(/class="hub-hero-card"/g)).toHaveLength(5);
    expect(html).toContain('data-tool-id="tool.terrain"');
    expect(html.match(/class="hub-tool-card"/g)).toHaveLength(7);
    expect(html.match(/class="wb-tool-motif-svg"/g)).toHaveLength(5);
    expect(html.match(/class="hub-card-motif-svg"/g)).toHaveLength(7);
    for (const tone of ['data-tone="ai"', 'data-tone="accent"', 'data-tone="warn"', 'data-tone="ok"']) {
      expect(html).toContain(tone);
    }

    // Redundant hero badges removed; BYOV drawer collapsed by default
    expect(html).not.toContain("wb-hub-badge");
    expect(html).not.toContain("hub-byov-panel");
    expect(html).toContain("静图变序列帧（3 步零算力）");
    expect(html).toContain('aria-expanded="false"');

    // Clean canvas strip preserves recent project + sample project CTAs
    expect(html).toContain("批量改图层名 · 多语言文本表");
    expect(html).toContain("星港冒险主界面");
    expect(html).toContain("打开示例项目");
  });
});

describe("Phase 2 AiHub declutter: compact status pill, flat BYOV card & above-the-fold clarity", () => {
  it("defines 3 standalone AI cards and 4 canvas AI cards with concise 1-line copy", () => {
    expect(STANDALONE_AI_CARDS.map((c) => c.id)).toEqual(["ai.image", "ai.matting", "ai.audio"]);
    expect(CANVAS_AI_CARDS.map((c) => c.id)).toEqual([
      "ai.reskin",
      "ai.translate",
      "ai.split",
      "ai.quick",
    ]);

    for (const card of [...STANDALONE_AI_CARDS, ...CANVAS_AI_CARDS]) {
      expect(card.desc.length).toBeGreaterThan(0);
      expect(card.desc.length).toBeLessThanOrEqual(14);
      expect(countChineseChars(card.desc)).toBeLessThanOrEqual(14);
    }
  });

  it("replaces 80px disabled banner with inline status pill and collapses BYOV into a single flat feature card", () => {
    const html = renderToStaticMarkup(
      createElement(AiHub, {
        recentProjects: SAMPLE_RECENT,
        onOpenProject: () => undefined,
        onOpenSample: () => undefined,
        onLogin: () => undefined,
        onPlans: () => undefined,
        onTab: () => undefined,
        onOpenFrames: () => undefined,
      }),
    );

    expect(html).toContain('data-hub="ai"');

    // Legacy 80px status bar removed; inline header status pill present
    expect(html).not.toContain("wb-hub-status-bar");
    expect(html).not.toContain("当前服务器暂未开启云端 AI 生成接口");
    expect(html).toContain('class="hub-status-pill"');
    expect(html).toContain('role="status"');
    expect(html).toContain("本地模式 · 云端 AI 未启用");

    // Featured BYOV card is collapsed by default into one crisp single-surface row
    expect(html).toContain('data-byov-feature="true"');
    expect(html).toContain("静图变序列帧（3 步零算力）");
    expect(html).toContain("展开 3 步向导");
    expect(html).toContain("直接打开拆帧");
    expect(html).toContain("垫底首帧");
    expect(html).toContain("复制提示词");
    expect(html).toContain("抠像拆帧");
    expect(html).not.toContain("wb-hub-byov-wrap");
    expect(html).not.toContain("hub-byov-expanded");

    // All 3 standalone AI cards + 4 canvas AI cards + BYOV pipeline SVG rendered cleanly
    expect(html).toContain('class="hub-byov-motif-svg"');
    expect(html.match(/class="hub-ai-card"/g)).toHaveLength(3);
    expect(html.match(/class="hub-tool-card"/g)).toHaveLength(4);
    expect(html.match(/class="hub-card-motif-svg"/g)).toHaveLength(7);
    for (const tone of ['data-tone="ai"', 'data-tone="accent"', 'data-tone="warn"', 'data-tone="ok"']) {
      expect(html).toContain(tone);
    }
    for (const title of [
      "AI 生图",
      "AI 精细抠图",
      "AI 声音与配音",
      "整套界面换皮",
      "多语言翻译防溢出",
      "效果图原位拆图层",
      "单图快捷三态",
    ]) {
      expect(html).toContain(title);
    }

    // Preserved unauthenticated login CTA
    expect(html).toContain("登录查看 AI 额度");
  });
});

describe("Phase 2 VideoReversePromptCard: flat single-surface wizard & zero regressions", () => {
  it("renders flat zero-nested-border classes in standalone and embedded modes without inline styles", () => {
    const standaloneHtml = renderToStaticMarkup(
      createElement(VideoReversePromptCard, {
        onOpenFramesStudio: () => undefined,
      }),
    );
    expect(standaloneHtml).toContain("byov-card byov-flat");
    expect(standaloneHtml).toContain("byov-head");
    expect(standaloneHtml).toContain("打开序列帧工坊导入 MP4");
    expect(standaloneHtml).not.toContain("style=");

    const embeddedHtml = renderToStaticMarkup(
      createElement(VideoReversePromptCard, {
        embedded: true,
        onOpenFramesStudio: () => undefined,
      }),
    );
    expect(embeddedHtml).toContain("byov-card byov-flat");
    expect(embeddedHtml).toContain("is-embedded");
    expect(embeddedHtml).not.toContain('class="byov-head"');
    expect(embeddedHtml).not.toContain("style=");
  });

  it("preserves offline prompt generation and vision state resolution helpers", () => {
    const prompts = buildLocalVideoSpritePrompts("attack", "green", "机甲猫");
    expect(prompts.promptZh).toContain("#00FF00");
    expect(prompts.promptEn).toContain("#00FF00");
    expect(
      resolveVideoVisionState({
        signedIn: false,
        quota: null,
        catalogLive: false,
      }),
    ).toEqual({ status: "guest", disabled: false });
  });
});

describe("Workbench hub and shared wizard styles", () => {
  it("loads the shared feature styles from the workbench and standalone wizard entry points", () => {
    expect(existsSync(join(STUDIO_ROOT, "src/workbench/hubs-declutter.css"))).toBe(false);
    expect(readSrc("workbench/Workbench.tsx")).toContain('import "./workbench.css"');
    expect(readSrc("shell/VideoReversePromptCard.tsx")).toContain('import "./video-prompt.css"');
    expect(readSrc("shell/shell.css")).not.toMatch(/\.byov-(?:card|step-card)\b/);

    const css = readSrc("workbench/workbench.css");
    const wizard = readSrc("shell/video-prompt.css");
    expect(readSrc("shell/VideoReversePromptCard.tsx")).not.toContain("workbench.css");
    expect(readSrc("ui/site/LessonReader.tsx")).not.toContain("workbench.css");
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "").trimStart()).toMatch(/^@layer feature\s*\{/);
    expect(css).toMatch(/\.wb-main:has\(\.hub-page\)\s*\{[^}]*var\(--bg-2\)/);
    expect(css).toMatch(/:root\[data-theme="dark"\] \.wb-main:has\(\.hub-page\)\s*\{[^}]*var\(--bg\)/);
    expect(css).not.toMatch(/\.wb-hub-(?:hero-card|status-bar|byov-wrap)\b/);
    expect(wizard).toMatch(/\.byov-step-card \+ \.byov-step-card\s*\{[^}]*border-top:\s*1px solid var\(--line\)/);
    expect(wizard).not.toMatch(/\.byov-(?:step-card|step1-out)\s*\{[^}]*\bborder:\s*1px/);
    expect(wizard).toMatch(/\.byov-bg-pills button\s*\{[^}]*border:\s*0/);
    expect(css).toMatch(/\.hub-grid-4\s*\{[^}]*repeat\(4/);
    expect(css).toMatch(/@media \(max-width: 1040px\)\s*\{\s*\.hub-grid-4\s*\{[^}]*repeat\(2/);
    expect(css).toMatch(/@media \(max-width: 720px\)\s*\{\s*\.hub-grid-3[^{}]*\{[^}]*minmax\(0, 1fr\)/);
    expect(css).toMatch(/@media \(max-width: 600px\)\s*\{\s*\.hub-grid-4\s*\{[^}]*minmax\(0, 1fr\)/);
  });
});
