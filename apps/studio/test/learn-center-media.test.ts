import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  HANDBOOKS,
  LEARN_HANDBOOK_META,
  LEARN_LESSON_META,
  LEARN_MODULES,
  LESSONS,
  findHandbook,
  findLesson,
  type LessonTryActionKind,
} from "../src/ui/site/lessons-data";
import { LessonVideoCard } from "../src/ui/LessonMedia";
import { LessonReader } from "../src/ui/site/LessonReader";

const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readSrc(relPath: string): string {
  return readFileSync(join(STUDIO_ROOT, "src", relPath), "utf8");
}

function lessonCorpus(slug: string): string {
  const lesson = findLesson(slug);
  if (!lesson) throw new Error(`Missing lesson: ${slug}`);
  return [
    lesson.title,
    lesson.summary,
    lesson.outcome,
    lesson.demoVideo?.title ?? "",
    lesson.demoVideo?.caption ?? "",
    ...(lesson.demoVideo?.chapters?.map((c) => c.label) ?? []),
    ...lesson.steps.flatMap((s) => [s.title, s.detail, s.tip ?? "", s.image?.alt ?? "", s.image?.caption ?? ""]),
    ...lesson.pitfalls.flatMap((p) => [p.issue, p.fix]),
  ].join("\n");
}

function handbookCorpus(slug: string): string {
  const hb = findHandbook(slug);
  if (!hb) throw new Error(`Missing handbook: ${slug}`);
  return [
    hb.title,
    hb.summary,
    ...hb.sections.flatMap((s) => [
      s.heading,
      s.body ?? "",
      ...(s.bullets ?? []),
      ...(s.table?.rows.flat() ?? []),
    ]),
  ].join("\n");
}

describe("教学中心课程与专题手册完整性（26 课 + 8 手册）", () => {
  it("完整包含 26 节课程与 8 篇专题手册，slug 与路由元数据 100% 一致", () => {
    expect(LESSONS).toHaveLength(26);
    expect(HANDBOOKS).toHaveLength(8);
    expect(LEARN_MODULES).toHaveLength(7);

    const moduleIds = new Set(LEARN_MODULES.map((m) => m.id));
    expect(LESSONS.map((l) => l.slug)).toEqual(LEARN_LESSON_META.map((m) => m.slug));
    expect(HANDBOOKS.map((h) => h.slug)).toEqual(LEARN_HANDBOOK_META.map((m) => m.slug));

    for (const [idx, lesson] of LESSONS.entries()) {
      expect(lesson.code).toBe(`L${String(idx + 1).padStart(2, "0")}`);
      expect(moduleIds.has(lesson.moduleId)).toBe(true);
      expect(lesson.steps.length).toBeGreaterThanOrEqual(3);
      expect(lesson.pitfalls.length).toBeGreaterThanOrEqual(1);
    }

    for (const book of HANDBOOKS) {
      expect(book.sections.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("教学中心 /learn-media/ 资产契约校验（6 组视频 + 5 张步骤截图）", () => {
  it("所有 demoVideo 与 step.image 路径均严格遵循 /learn-media/ + .mp4/.webp 规范", () => {
    const videos = new Set<string>();
    const posters = new Set<string>();
    const shots = new Set<string>();

    for (const lesson of LESSONS) {
      if (lesson.demoVideo) {
        const { src, poster, duration, title, caption, chapters } = lesson.demoVideo;
        expect(src.startsWith("/learn-media/")).toBe(true);
        expect(src.endsWith(".mp4")).toBe(true);
        expect(poster.startsWith("/learn-media/")).toBe(true);
        expect(poster.endsWith(".webp")).toBe(true);
        expect(src.replace(/\.mp4$/, ".webp")).toBe(poster);
        expect(duration.trim().length).toBeGreaterThan(0);
        expect(title.trim().length).toBeGreaterThan(0);
        expect(caption.trim().length).toBeGreaterThan(0);
        if (chapters) {
          expect(chapters.length).toBeGreaterThanOrEqual(2);
          let lastSec = -1;
          for (const ch of chapters) {
            expect(ch.seconds).toBeGreaterThanOrEqual(0);
            expect(ch.seconds).toBeGreaterThanOrEqual(lastSec);
            expect(ch.label.trim().length).toBeGreaterThan(0);
            lastSec = ch.seconds;
          }
        }
        const track = readFileSync(join(STUDIO_ROOT, "public", src.replace(/\.mp4$/, ".vtt")), "utf8");
        expect(track).toMatch(/^WEBVTT/);
        const cues = [...track.matchAll(/^(\d+:\d+:\d+\.\d+) --> (\d+:\d+:\d+\.\d+)\r?\n([^\r\n]+)/gm)];
        const seconds = (value: string) => value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
        expect(cues.length).toBeGreaterThanOrEqual(chapters?.length ?? 1);
        let end = 0;
        for (const cue of cues) {
          expect(seconds(cue[1]!)).toBeCloseTo(end);
          end = seconds(cue[2]!);
          expect(end).toBeGreaterThan(seconds(cue[1]!));
        }
        expect(Math.abs(end - seconds(lesson.demoVideo.duration))).toBeLessThanOrEqual(1);
        for (const chapter of chapters ?? []) expect(cues.some(cue => seconds(cue[1]!) === chapter.seconds)).toBe(true);
        videos.add(src);
        posters.add(poster);
      }

      for (const step of lesson.steps) {
        if (step.image) {
          expect(step.image.src.startsWith("/learn-media/")).toBe(true);
          expect(step.image.src.endsWith(".webp")).toBe(true);
          expect(step.image.alt.trim().length).toBeGreaterThan(0);
          shots.add(step.image.src);
        }
      }
    }

    expect([...videos].sort()).toEqual([
      "/learn-media/demo-byov-frames.mp4",
      "/learn-media/demo-canvas-assistant.mp4",
      "/learn-media/demo-checkin-godot.mp4",
      "/learn-media/demo-engines-mcp.mp4",
      "/learn-media/demo-psd-quickstart.mp4",
      "/learn-media/demo-skin-studio.mp4",
      "/learn-media/demo-vfx-forge.mp4",
    ]);
    expect(posters.size).toBe(7);

    expect([...shots].sort()).toEqual([
      "/learn-media/shot-ai-hub.webp",
      "/learn-media/shot-assistant-actions.webp",
      "/learn-media/shot-byov-wizard.webp",
      "/learn-media/shot-tools-hub.webp",
      "/learn-media/shot-vfx-guide.webp",
    ]);
  });

  it("6 组视频与 5 张静态截图精准挂载到指定课程", () => {
    const videoBinding: Array<[string, string]> = [
      ["l01-sample-tour", "/learn-media/demo-psd-quickstart.mp4"],
      ["l02-psd-to-engine", "/learn-media/demo-checkin-godot.mp4"],
      ["l06-cocos-3x", "/learn-media/demo-engines-mcp.mp4"],
      ["l08-unity-ugui", "/learn-media/demo-engines-mcp.mp4"],
      ["l11-mcp-prompts", "/learn-media/demo-engines-mcp.mp4"],
      ["l12-psd-reskin", "/learn-media/demo-skin-studio.mp4"],
      ["l13-web-reskin", "/learn-media/demo-skin-studio.mp4"],
      ["l16-vfx-node-forge", "/learn-media/demo-vfx-forge.mp4"],
      ["l17-vfx-ai-forge", "/learn-media/demo-vfx-forge.mp4"],
      ["l19-frames-studio", "/learn-media/demo-byov-frames.mp4"],
      ["l20-byov-workflow", "/learn-media/demo-byov-frames.mp4"],
      ["l24-ai-voice-chat", "/learn-media/demo-canvas-assistant.mp4"],
    ];

    for (const [slug, expectedSrc] of videoBinding) {
      const lesson = findLesson(slug);
      expect(lesson?.demoVideo?.src).toBe(expectedSrc);
      expect(lesson?.demoVideo?.poster).toBe(expectedSrc.replace(/\.mp4$/, ".webp"));
    }

    const shotBinding: Array<[string, string]> = [
      ["l18-preset-sfx-dsp", "/learn-media/shot-tools-hub.webp"],
      ["l21-local-toolbox-12", "/learn-media/shot-tools-hub.webp"],
      ["l22-ai-gen-style-split", "/learn-media/shot-ai-hub.webp"],
      ["l23-ai-reskin-i18n", "/learn-media/shot-ai-hub.webp"],
      ["l17-vfx-ai-forge", "/learn-media/shot-vfx-guide.webp"],
      ["l20-byov-workflow", "/learn-media/shot-byov-wizard.webp"],
      ["l24-ai-voice-chat", "/learn-media/shot-assistant-actions.webp"],
    ];

    for (const [slug, expectedShot] of shotBinding) {
      const lesson = findLesson(slug);
      const stepImages = lesson?.steps.map((s) => s.image?.src).filter(Boolean) ?? [];
      expect(stepImages).toContain(expectedShot);
    }
  });
});

describe("LessonTryAction 深链跳转完整性", () => {
  const VALID_KINDS: LessonTryActionKind[] = [
    "sample",
    "workbench",
    "tools",
    "ai",
    "vfx",
    "frames",
    "sfx",
    "skin",
    "engines",
    "pricing",
    "docs",
    "naming",
  ];

  it("所有课程 tryAction.kind 合法且每种跳转类型均被覆盖", () => {
    const validSet = new Set<string>(VALID_KINDS);
    const seen = new Set<string>();

    for (const lesson of LESSONS) {
      expect(lesson.tryAction).toBeDefined();
      expect(validSet.has(lesson.tryAction!.kind)).toBe(true);
      expect(lesson.tryAction!.label.trim().length).toBeGreaterThan(0);
      seen.add(lesson.tryAction!.kind);
    }

    for (const kind of VALID_KINDS) {
      expect(seen.has(kind)).toBe(true);
    }
  });

  it("L12/L13/L16/L17/L18/L19/L20/L21/L22/L23/L24 精准直达目标工坊或工作台页", () => {
    expect(findLesson("l12-psd-reskin")?.tryAction?.kind).toBe("skin");
    expect(findLesson("l13-web-reskin")?.tryAction?.kind).toBe("skin");
    expect(findLesson("l16-vfx-node-forge")?.tryAction?.kind).toBe("vfx");
    expect(findLesson("l17-vfx-ai-forge")?.tryAction?.kind).toBe("vfx");
    expect(findLesson("l18-preset-sfx-dsp")?.tryAction?.kind).toBe("sfx");
    expect(findLesson("l19-frames-studio")?.tryAction?.kind).toBe("frames");
    expect(findLesson("l20-byov-workflow")?.tryAction?.kind).toBe("ai");
    expect(findLesson("l21-local-toolbox-12")?.tryAction?.kind).toBe("tools");
    expect(findLesson("l22-ai-gen-style-split")?.tryAction?.kind).toBe("ai");
    expect(findLesson("l23-ai-reskin-i18n")?.tryAction?.kind).toBe("ai");
    expect(findLesson("l24-ai-voice-chat")?.tryAction?.kind).toBe("sample");
  });
});

describe("5 项核心内容同步（对齐线上工具箱 / AI 创作 / VFX 引导 / 3 步 BYOV / 本地画布助手）", () => {
  it("L16 & L17 覆盖内置交互式「新手引导」并清晰对比「组合式 4 层工坊」与「一句话时间轴工坊」", () => {
    for (const slug of ["l16-vfx-node-forge", "l17-vfx-ai-forge"]) {
      const text = lessonCorpus(slug);
      expect(text).toContain("/workbench/tools");
      expect(text).toContain("新手引导");
      expect(text).toContain("组合式 4 层工坊");
      expect(text).toContain("一句话时间轴工坊");
    }
  });

  it("L19 覆盖工作台独立「工具箱」与本地 WebCodecs 高速 MP4 解码", () => {
    const text = lessonCorpus("l19-frames-studio");
    expect(text).toContain("/workbench/tools");
    expect(text).toContain("WebCodecs");
    expect(text).toContain("VideoDecoder");
  });

  it("L20 严格对齐 3 步线性「静图变序列帧」向导（#00FF00 / #000000 / 即梦可灵 / FramesStudio）", () => {
    const text = lessonCorpus("l20-byov-workflow");
    expect(text).toContain("/workbench/ai");
    expect(text).toContain("3 步");
    expect(text).toContain("#00FF00");
    expect(text).toContain("#000000");
    expect(text).toContain("下载垫底首帧 PNG");
    expect(text).toContain("即梦");
    expect(text).toContain("可灵");
    expect(text).toContain("FramesStudio");
    expect(text).toContain("打开序列帧工坊导入 MP4");
  });

  it("L21/L22/L23 同步工作台左侧独立「工具箱」与「AI 创作」入口", () => {
    expect(lessonCorpus("l21-local-toolbox-12")).toContain("/workbench/tools");
    expect(lessonCorpus("l22-ai-gen-style-split")).toContain("/workbench/ai");
    expect(lessonCorpus("l23-ai-reskin-i18n")).toContain("/workbench/ai");

    expect(handbookCorpus("guide-choose-workflow")).toContain("/workbench/tools");
    expect(handbookCorpus("guide-choose-workflow")).toContain("/workbench/ai");
    expect(handbookCorpus("guide-choose-workflow")).toContain("画布一键动作");
    expect(handbookCorpus("guide-zero-art-ui")).toContain("/workbench/tools");
    expect(handbookCorpus("guide-zero-art-ui")).toContain("/workbench/ai");
  });

  it("课程、手册与公开路由标题明确区分本地处理和内测联网准入", () => {
    const corpus = [
      ...LESSONS.map(item => lessonCorpus(item.slug)),
      ...HANDBOOKS.map(item => handbookCorpus(item.slug)),
      ...LEARN_LESSON_META.map(item => item.title + item.description),
    ].join("\n");
    expect(corpus).not.toMatch(/全离线|离线可用|离线运行|断网可改|断网也能照常画|零登录|免登录|只给文字建议/);
    expect(lessonCorpus("l25-cloud-collab")).toContain("联网核验");
    expect(handbookCorpus("guide-choose-workflow")).toContain("联网核验");
    expect(handbookCorpus("guide-choose-workflow")).toContain("项目和素材同步至服务器");
    expect(lessonCorpus("l24-ai-voice-chat")).toContain("画布摘要");
  });

  it("L24 完整介绍本地 0 点数「画布一键动作」并与云端 AI 文本顾问和声音配音区分", () => {
    const text = lessonCorpus("l24-ai-voice-chat");
    expect(text).toContain("画布一键动作");
    expect(text).toContain("0 点数");
    expect(text).toContain("补齐图层命名");
    expect(text).toContain("场景导出体检");
    expect(text).toContain("插入商城骨架");
    expect(text).toContain("插入战斗 HUD");
    expect(text).toContain("AI 文本顾问");
    expect(text).toContain("AI 声音与配音");
  });
});

describe("懒加载视频播放器与阅读器渲染守卫（首屏零 .mp4 挂载 + 截图懒加载）", () => {
  it("LessonVideoCard 未点击播放前只渲染海报门面与章节芯片，绝不挂载 <video> 元素", () => {
    const lesson = findLesson("l16-vfx-node-forge")!;
    const html = renderToStaticMarkup(createElement(LessonVideoCard, { video: lesson.demoVideo! }));
    expect(html).toContain("/learn-media/demo-vfx-forge.webp");
    expect(html).toContain("播放实操演示");
    expect(html).toContain("lr-video-chapter");
    expect(html).not.toContain("<video");
    expect(html).not.toContain(".mp4");
  });

  it("LessonReader 渲染 L24 包含视频海报门面与步骤懒加载截图", () => {
    const lesson = findLesson("l24-ai-voice-chat")!;
    const html = renderToStaticMarkup(
      createElement(LessonReader, {
        lesson,
        onBack: () => undefined,
        onSelectSlug: () => undefined,
      }),
    );
    expect(html).toContain("/learn-media/demo-canvas-assistant.webp");
    expect(html).toContain("/learn-media/shot-assistant-actions.webp");
    expect(html).toContain('loading="lazy"');
    expect(html).not.toContain("<video");
  });

  it("教学中心透传工坊导航，并提供视频徽章与筛选", () => {
    const wbSrc = readSrc("workbench/Workbench.tsx");
    expect(wbSrc.split("<LearnCenter")[1]?.split("/>")[0]).toContain("onOpenStudio={onOpenStudio}");

    const lcSrc = readSrc("workbench/LearnCenter.tsx");
    expect(lcSrc).toContain("实操视频");
    expect(lcSrc).toContain("含视频演示");

    const siteCoreSrc = readSrc("ui/site/LearnPage.tsx");
    expect(siteCoreSrc).toContain("实操视频");
    expect(siteCoreSrc).toContain("含视频演示");
  });
});
