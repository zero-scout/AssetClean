import { Skeleton } from "@ui";
import { useEffect, useMemo, useState } from "react";
import { navigateTo, type StudioTool, type WorkbenchTab } from "../router";
import { copyText } from "../shell/clipboard";
import { Icon, type IconName } from "../ui/Icon";
import type {
  HandbookItem,
  LearnModule,
  LearnModuleId,
  LessonItem,
  LessonStepImage,
  LessonTryAction,
} from "../ui/site/lessons-data";

const READ_STORAGE_KEY = "ac_learn_read_v1";

type CurriculumBundle = {
  modules: LearnModule[];
  lessons: LessonItem[];
  handbooks: HandbookItem[];
  helpers: typeof import("../ui/LessonMedia");
};

type NavSection = "overview" | "videos" | "handbooks" | LearnModuleId;

const FEATURED_VIDEO_SLUGS = [
  "l01-sample-tour",
  "l16-vfx-node-forge",
  "l20-byov-workflow",
  "l13-web-reskin",
  "l24-ai-voice-chat",
  "l08-unity-ugui",
] as const;

const SHORT_MODULE_LABEL: Record<LearnModuleId, string> = {
  quickstart: "快速上手",
  "engines-mcp": "五大引擎与 MCP",
  "reskin-interop": "换皮与跨格式",
  "vfx-sfx": "特效与音效",
  "frames-toolbox": "序列帧与工具箱",
  "ai-i18n": "AI 创作与多语言",
  "cloud-automation": "协作与自动化",
};

function loadReadSlugs(): Record<string, true> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(READ_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, true> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function saveReadSlugs(next: Record<string, true>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式静默忽略
  }
}

export function LearnCenter({
  initialSlug,
  onConsumeInitialSlug,
  onShortcuts,
  onOpenSample,
  onOpenStudio,
  onReplayOnboarding,
  onTab,
}: {
  initialSlug?: string;
  onConsumeInitialSlug: () => void;
  onShortcuts: () => void;
  onOpenSample: () => void;
  onOpenStudio: (tool: StudioTool) => void;
  onReplayOnboarding: () => void;
  onTab: (tab: WorkbenchTab) => void;
}) {
  const [bundle, setBundle] = useState<CurriculumBundle | null>(null);
  const [section, setSection] = useState<NavSection>("overview");
  const [videoOnly, setVideoOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [activeLesson, setActiveLesson] = useState<LessonItem | null>(null);
  const [activeHandbook, setActiveHandbook] = useState<HandbookItem | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LessonStepImage | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [readMap, setReadMap] = useState<Record<string, true>>(() => loadReadSlugs());

  useEffect(() => {
    let alive = true;
    void Promise.all([
      import("../ui/site/lessons-data"),
      import("../ui/LessonMedia"),
    ]).then(([mod, helpers]) => {
      if (!alive) return;
      setBundle({
        modules: mod.LEARN_MODULES,
        lessons: mod.LESSONS,
        handbooks: mod.HANDBOOKS,
        helpers,
      });
    });
    return () => { alive = false; };
  }, []);

  const markRead = (slug: string) => {
    setReadMap((prev) => {
      if (prev[slug]) return prev;
      const next: Record<string, true> = { ...prev, [slug]: true };
      saveReadSlugs(next);
      return next;
    });
  };

  const toggleRead = (slug: string) => {
    setReadMap((prev) => {
      const next: Record<string, true> = { ...prev };
      if (next[slug]) delete next[slug];
      else next[slug] = true;
      saveReadSlugs(next);
      return next;
    });
  };

  const openLesson = (lesson: LessonItem) => {
    setActiveLesson(lesson);
    setActiveHandbook(null);
    setLightboxImage(null);
    setSection(lesson.moduleId);
    markRead(lesson.slug);
  };

  const openHandbook = (book: HandbookItem) => {
    setActiveHandbook(book);
    setActiveLesson(null);
    setLightboxImage(null);
    setSection("handbooks");
    markRead(book.slug);
  };

  useEffect(() => {
    if (!initialSlug || !bundle) return;
    const foundLesson = bundle.lessons.find((item) => item.slug === initialSlug);
    setQuery("");
    setVideoOnly(false);
    if (foundLesson) {
      openLesson(foundLesson);
    } else {
      const foundHandbook = bundle.handbooks.find((item) => item.slug === initialSlug);
      if (foundHandbook) openHandbook(foundHandbook);
    }
    onConsumeInitialSlug();
  }, [initialSlug, bundle, onConsumeInitialSlug]);

  const copySnippet = async (id: string, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    }
  };

  const runTryAction = (action: LessonTryAction) => {
    if (action.kind === "skin" || action.kind === "vfx" || action.kind === "sfx" || action.kind === "frames") {
      onOpenStudio(action.kind);
      return;
    }
    setActiveLesson(null);
    setLightboxImage(null);
    if (action.kind === "sample") onOpenSample();
    else if (action.kind === "tools") onTab("tools");
    else if (action.kind === "ai") onTab("ai");
    else if (action.kind === "workbench") onTab("dashboard");
    else if (action.kind === "naming") navigateTo({ page: "site", name: "learn", sub: "naming" });
    else if (action.kind === "engines") navigateTo({ page: "site", name: "engines", ...(action.sub ? { sub: action.sub } : {}) });
    else if (action.kind === "pricing") navigateTo({ page: "site", name: "pricing" });
    else navigateTo({ page: "site", name: "docs", ...(action.sub ? { sub: action.sub } : {}) });
  };

  const needle = query.trim().toLowerCase();

  const videoLessons = useMemo(
    () => (bundle ? bundle.lessons.filter((l) => Boolean(l.demoVideo)) : []),
    [bundle],
  );

  const featuredVideos = useMemo(() => {
    if (!bundle) return [];
    const bySlug = new Map(bundle.lessons.map((l) => [l.slug, l]));
    return FEATURED_VIDEO_SLUGS.map((slug) => bySlug.get(slug)).filter(
      (item): item is LessonItem => Boolean(item?.demoVideo),
    );
  }, [bundle]);

  const searchResult = useMemo(() => {
    if (!bundle || !needle) return null;
    const lessons = bundle.lessons.filter((l) => {
      if (videoOnly && !l.demoVideo) return false;
      return `${l.code} ${l.title} ${l.summary} ${l.moduleTitle} ${l.audience}`.toLowerCase().includes(needle);
    });
    const handbooks = videoOnly
      ? []
      : bundle.handbooks.filter((h) => `${h.title} ${h.summary} ${h.badge}`.toLowerCase().includes(needle));
    return { lessons, handbooks };
  }, [bundle, needle, videoOnly]);

  const totalCount = bundle ? bundle.lessons.length + bundle.handbooks.length : 34;
  const readCount = useMemo(() => {
    if (!bundle) return 0;
    let n = 0;
    for (const l of bundle.lessons) if (readMap[l.slug]) n += 1;
    for (const h of bundle.handbooks) if (readMap[h.slug]) n += 1;
    return n;
  }, [bundle, readMap]);

  const activeModule = useMemo(
    () =>
      bundle && section !== "overview" && section !== "videos" && section !== "handbooks"
        ? bundle.modules.find((m) => m.id === section) ?? null
        : null,
    [bundle, section],
  );
  const activeModuleLessons = useMemo(() => {
    if (!bundle || !activeModule) return [];
    const list = bundle.lessons.filter((l) => l.moduleId === activeModule.id);
    return videoOnly ? list.filter((l) => Boolean(l.demoVideo)) : list;
  }, [bundle, activeModule, videoOnly]);

  const activeLessonIndex = activeLesson && bundle ? bundle.lessons.findIndex((i) => i.slug === activeLesson.slug) : -1;
  const prevLesson = activeLessonIndex > 0 && bundle ? bundle.lessons[activeLessonIndex - 1] : null;
  const nextLesson = activeLessonIndex >= 0 && bundle && activeLessonIndex < bundle.lessons.length - 1 ? bundle.lessons[activeLessonIndex + 1] : null;

  const starterTrio = useMemo(() => {
    if (!bundle) return [];
    const l01 = bundle.lessons.find((l) => l.slug === "l01-sample-tour");
    const choose = bundle.handbooks.find((h) => h.slug === "guide-choose-workflow");
    const handoff = bundle.handbooks.find((h) => h.slug === "guide-artist-handoff");
    const items: Array<{
      step: string;
      title: string;
      desc: string;
      meta: string;
      icon: IconName;
      tone: "accent" | "ai" | "ok";
      read: boolean;
      hasVideo?: boolean;
      onClick: () => void;
    }> = [];
    if (l01) {
      items.push({
        step: "01",
        title: "导出第一个示例",
        desc: "打开《星港七日签到》，选择图层并导出工程。",
        meta: l01.duration,
        icon: "play",
        tone: "accent",
        read: Boolean(readMap[l01.slug]),
        hasVideo: Boolean(l01.demoVideo),
        onClick: () => openLesson(l01),
      });
    }
    if (choose) {
      items.push({
        step: "02",
        title: "选择制作工具",
        desc: "比较本地抠图、AI 创作与换皮工坊的用途。",
        meta: choose.readTime,
        icon: "swap",
        tone: "ai",
        read: Boolean(readMap[choose.slug]),
        onClick: () => openHandbook(choose),
      });
    }
    if (handoff) {
      items.push({
        step: "03",
        title: "整理美术交稿",
        desc: "核对 6 个常用图层前缀，复制交稿清单。",
        meta: handoff.readTime,
        icon: "layers",
        tone: "ok",
        read: Boolean(readMap[handoff.slug]),
        onClick: () => openHandbook(handoff),
      });
    }
    return items;
  }, [bundle, readMap]);

  const selectSection = (next: NavSection) => {
    setSection(next);
    setActiveLesson(null);
    setActiveHandbook(null);
    setLightboxImage(null);
    if (next === "videos") setVideoOnly(true);
    else if (next === "overview" || next === "handbooks") setVideoOnly(false);
    if (query) setQuery("");
  };

  const toggleVideoFilter = () => {
    setActiveLesson(null);
    setActiveHandbook(null);
    setLightboxImage(null);
    if (videoOnly) {
      setVideoOnly(false);
      if (section === "videos") setSection("overview");
    } else {
      setVideoOnly(true);
      if (section === "overview" || section === "handbooks") setSection("videos");
    }
  };

  const RichText = bundle?.helpers.RichText;
  const LessonVideoCard = bundle?.helpers.LessonVideoCard;
  const LessonStepFigure = bundle?.helpers.LessonStepFigure;
  const LessonImageLightbox = bundle?.helpers.LessonImageLightbox;

  return (
    <div className="wb-page wb-lc-page">
      <header className="wb-lc-head">
        <div className="wb-lc-title-wrap">
          <h1>教学中心</h1>
          <span className="wb-lc-progress-pill" title="已阅读的课程与手册保存在本地浏览器">
            <Icon name="check" size={12} />
            已读 {readCount} / {totalCount}
          </span>
        </div>
        <div className="wb-lc-head-actions">
          <label className="wb-lc-search">
            <Icon name="search" size={14} />
            <input
              type="search"
              placeholder="搜索课程、引擎或手册"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (activeLesson || activeHandbook) {
                  setActiveLesson(null);
                  setActiveHandbook(null);
                  setLightboxImage(null);
                }
              }}
              aria-label="搜索教学中心内容"
            />
            {query && (
              <button type="button" className="icon-btn tiny" onClick={() => setQuery("")} aria-label="清空搜索">
                <Icon name="close" size={12} />
              </button>
            )}
          </label>
          <button
            type="button"
            className={`wb-lc-filter-chip ${videoOnly || section === "videos" ? "on" : ""}`}
            onClick={toggleVideoFilter}
            aria-pressed={videoOnly || section === "videos"}
          >
            <Icon name="play" size={11} />
            <span>含视频演示</span>
            {bundle && <em>{videoLessons.length}</em>}
          </button>
          <button type="button" className="btn btn-primary btn-sm wb-lc-sample-btn" onClick={onOpenSample}>
            <Icon name="play" size={13} />
            体验示例
          </button>
        </div>
      </header>

      {!bundle || !RichText || !LessonVideoCard || !LessonStepFigure || !LessonImageLightbox ? (
        <div className="wb-lc-shell" role="status" aria-label="正在加载教学中心">
          <aside className="wb-lc-rail" aria-hidden="true"><Skeleton variant="sidebar" count={8} /></aside>
          <div className="wb-lc-main" aria-hidden="true">
            {initialSlug ? <Skeleton className="wb-lc-reader" count={8} /> : (
              <div className="wb-lc-overview">
                <section className="wb-lc-section">
                  <Skeleton count={2} />
                  <div className="wb-lc-starter-grid">
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="wb-lc-starter-card" count={3} />)}
                  </div>
                </section>
                <section className="wb-lc-section">
                  <Skeleton count={2} />
                  <div className="wb-lc-video-grid">
                    {Array.from({ length: 6 }, (_, i) => <div className="wb-lc-video-card" key={i}><Skeleton variant="media" /><Skeleton count={2} /></div>)}
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="wb-lc-shell">
          <aside className="wb-lc-rail" aria-label="教学导航">
            <select className="wb-lc-nav-select" aria-label="切换教学内容"
              value={searchResult || activeLesson || activeHandbook ? "" : section}
              onChange={e=>selectSection(e.target.value as NavSection)}>
              <option value="" disabled>切换教学内容</option>
              <option value="overview">新手路线</option>
              <option value="videos">含视频演示 · {videoLessons.length}</option>
              <option value="handbooks">专题手册 · {bundle.handbooks.length}</option>
              {bundle.modules.map(mod=><option key={mod.id} value={mod.id}>{mod.no} · {SHORT_MODULE_LABEL[mod.id]}</option>)}
            </select>
            <div className="wb-lc-nav-group">
              <div className="wb-lc-nav-label">快速导航</div>
              <button
                type="button"
                className={`wb-lc-nav-item ${!searchResult && !activeLesson && !activeHandbook && section === "overview" ? "on" : ""}`}
                onClick={() => selectSection("overview")}
              >
                <Icon name="sparkle" size={14} />
                <span>新手路线</span>
              </button>
              <button
                type="button"
                className={`wb-lc-nav-item ${!searchResult && !activeLesson && !activeHandbook && section === "videos" ? "on" : ""}`}
                onClick={() => selectSection("videos")}
              >
                <Icon name="film" size={14} />
                <span>含视频演示</span>
                <em>{videoLessons.length}</em>
              </button>
              <button
                type="button"
                className={`wb-lc-nav-item ${!searchResult && (activeHandbook || (!activeLesson && section === "handbooks")) ? "on" : ""}`}
                onClick={() => selectSection("handbooks")}
              >
                <Icon name="book" size={14} />
                <span>专题手册</span>
                <em>{bundle.handbooks.length}</em>
              </button>
            </div>

            <div className="wb-lc-nav-group">
              <div className="wb-lc-nav-label">实战模块</div>
              {bundle.modules.map((mod) => {
                const modLessons = bundle.lessons.filter((l) => l.moduleId === mod.id);
                const done = modLessons.filter((l) => readMap[l.slug]).length;
                const isOn = !searchResult && !activeHandbook && section === mod.id;
                return (
                  <button
                    key={mod.id}
                    type="button"
                    className={`wb-lc-nav-item ${isOn ? "on" : ""}`}
                    onClick={() => selectSection(mod.id)}
                  >
                    <span className="wb-lc-mod-no">{mod.no}</span>
                    <span>{SHORT_MODULE_LABEL[mod.id] ?? mod.title}</span>
                    <em className={done === modLessons.length && modLessons.length > 0 ? "all-done" : ""}>
                      {done > 0 ? `${done}/${modLessons.length}` : modLessons.length}
                    </em>
                  </button>
                );
              })}
            </div>

            <div className="wb-lc-rail-foot">
              <button type="button" className="wb-lc-rail-link" onClick={onReplayOnboarding}>
                <Icon name="reset" size={13} />
                <span>重播新手引导</span>
              </button>
              <a className="wb-lc-rail-link" href="/learn/naming">
                <Icon name="layers" size={13} />
                <span>图层命名速查</span>
              </a>
              <button type="button" className="wb-lc-rail-link" onClick={onShortcuts}>
                <Icon name="settings" size={13} />
                <span>快捷键表</span>
              </button>
            </div>
          </aside>

          <main className="wb-lc-main">
            {activeLesson ? (
              <article className="wb-lc-reader">
                <div className="wb-lc-reader-bar">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setActiveLesson(null);
                      setLightboxImage(null);
                    }}
                  >
                    <Icon name="arrowLeft" size={14} />
                    返回目录
                  </button>
                  <span className="wb-lc-crumb">
                    {activeLesson.moduleTitle} / {activeLesson.code}
                  </span>
                  <div className="wb-lc-reader-tools">
                    <button
                      type="button"
                      className={`wb-lc-read-toggle ${readMap[activeLesson.slug] ? "done" : ""}`}
                      onClick={() => toggleRead(activeLesson.slug)}
                    >
                      <Icon name="check" size={12} />
                      {readMap[activeLesson.slug] ? "已读" : "标为已读"}
                    </button>
                    <a className="btn btn-ghost btn-sm" href={`/learn/${activeLesson.slug}`}>
                      独立页打开
                    </a>
                  </div>
                </div>

                <div className="wb-lc-article-head">
                  <div className="wb-lc-article-meta">
                    <span className="wb-lc-code-pill">{activeLesson.code}</span>
                    <span>{activeLesson.difficulty}</span>
                    {activeLesson.demoVideo && (
                      <span className="wb-lc-video-badge">
                        <Icon name="play" size={10} />
                        实操视频
                      </span>
                    )}
                    <span>约 {activeLesson.duration}</span>
                    <span>适合 {activeLesson.audience}</span>
                  </div>
                  <h2><RichText text={activeLesson.title} /></h2>
                  <p className="wb-lc-outcome">
                    <strong>学习目标　</strong>
                    <RichText text={activeLesson.outcome} />
                  </p>
                </div>

                {activeLesson.demoVideo && <LessonVideoCard video={activeLesson.demoVideo} compact />}

                <div className="wb-lesson-steps">
                  {activeLesson.steps.map((step, index) => (
                    <div key={step.title} className="wb-lesson-step">
                      <h4>
                        <span className="wb-lc-step-no">{String(index + 1).padStart(2, "0")}</span>
                        <RichText text={step.title} />
                      </h4>
                      <p><RichText text={step.detail} /></p>
                      {step.tip && (
                        <div className="wb-lesson-tip">
                          提示：<RichText text={step.tip} />
                        </div>
                      )}
                      {step.image && <LessonStepFigure image={step.image} onPreview={setLightboxImage} />}
                      {step.code && (
                        <div>
                          <pre className="wb-lesson-code"><code>{step.code}</code></pre>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ marginTop: 6 }}
                            onClick={() => void copySnippet(`code-${index}`, step.code!)}
                          >
                            <Icon name={copiedId === `code-${index}` ? "check" : "copy"} size={13} />
                            {copiedId === `code-${index}` ? "已复制代码" : "复制代码"}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {activeLesson.prompts && activeLesson.prompts.length > 0 && (
                  <div className="wb-lesson-steps">
                    {activeLesson.prompts.map((prompt, idx) => (
                      <div key={prompt.label} className="wb-lesson-step">
                        <h4>实战提示词 · {prompt.label}</h4>
                        <pre className="wb-lesson-code"><code>{prompt.text}</code></pre>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ justifySelf: "start" }}
                          onClick={() => void copySnippet(`prompt-${idx}`, prompt.text)}
                        >
                          <Icon name={copiedId === `prompt-${idx}` ? "check" : "copy"} size={13} />
                          {copiedId === `prompt-${idx}` ? "已复制提示词" : "复制提示词"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {activeLesson.pitfalls.length > 0 && (
                  <div className="wb-lesson-step wb-lc-pitfalls">
                    <h4>常见避坑</h4>
                    {activeLesson.pitfalls.map((pit) => (
                      <p key={pit.issue}>
                        <strong><RichText text={pit.issue} /></strong>：<RichText text={pit.fix} />
                      </p>
                    ))}
                  </div>
                )}

                <footer className="wb-lc-reader-foot">
                  <div className="wb-lc-pager">
                    {prevLesson && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLesson(prevLesson)}>
                        <Icon name="arrowLeft" size={13} />
                        {prevLesson.code}
                      </button>
                    )}
                    {nextLesson && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLesson(nextLesson)}>
                        下一课：{nextLesson.code}
                        <Icon name="arrowRight" size={13} />
                      </button>
                    )}
                  </div>
                  {activeLesson.tryAction && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm wb-lc-sample-btn"
                      onClick={() => runTryAction(activeLesson.tryAction!)}
                    >
                      {activeLesson.tryAction.label}
                    </button>
                  )}
                </footer>
              </article>
            ) : activeHandbook ? (
              <article className="wb-lc-reader">
                <div className="wb-lc-reader-bar">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setActiveHandbook(null)}
                  >
                    <Icon name="arrowLeft" size={14} />
                    返回手册
                  </button>
                  <span className="wb-lc-crumb">大白话专题手册 / {activeHandbook.badge}</span>
                  <div className="wb-lc-reader-tools">
                    <button
                      type="button"
                      className={`wb-lc-read-toggle ${readMap[activeHandbook.slug] ? "done" : ""}`}
                      onClick={() => toggleRead(activeHandbook.slug)}
                    >
                      <Icon name="check" size={12} />
                      {readMap[activeHandbook.slug] ? "已读" : "标为已读"}
                    </button>
                    <a className="btn btn-ghost btn-sm" href={`/learn/${activeHandbook.slug}`}>
                      独立页打开
                    </a>
                  </div>
                </div>

                <div className="wb-lc-article-head">
                  <div className="wb-lc-article-meta">
                    <span className="wb-lc-code-pill">{activeHandbook.badge}</span>
                    <span>阅读约 {activeHandbook.readTime}</span>
                  </div>
                  <h2><RichText text={activeHandbook.title} /></h2>
                  <p className="wb-lc-outcome"><RichText text={activeHandbook.summary} /></p>
                </div>

                <div className="wb-lesson-steps">
                  {activeHandbook.sections.map((sec, idx) => (
                    <div key={sec.heading} className="wb-lesson-step">
                      <h4><RichText text={sec.heading} /></h4>
                      {sec.body && <p><RichText text={sec.body} /></p>}
                      {sec.bullets && (
                        <ul className="wb-lc-bullets">
                          {sec.bullets.map((line) => (
                            <li key={line}><RichText text={line} /></li>
                          ))}
                        </ul>
                      )}
                      {sec.table && (
                        <div className="wb-lc-table-wrap">
                          <table className="wb-lc-table">
                            <thead>
                              <tr>
                                {sec.table.headers.map((h) => <th key={h}>{h}</th>)}
                              </tr>
                            </thead>
                            <tbody>
                              {sec.table.rows.map((row, rIdx) => (
                                <tr key={rIdx}>
                                  {row.map((cell, cIdx) => (
                                    <td key={cIdx}><RichText text={cell} /></td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {sec.code && (
                        <div>
                          <pre className="wb-lesson-code"><code>{sec.code}</code></pre>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ marginTop: 6 }}
                            onClick={() => void copySnippet(`hb-code-${idx}`, sec.code!)}
                          >
                            <Icon name={copiedId === `hb-code-${idx}` ? "check" : "copy"} size={13} />
                            {copiedId === `hb-code-${idx}` ? "已复制" : sec.copyLabel ?? "复制内容"}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {activeHandbook.copyMarkdown && (
                  <footer className="wb-lc-reader-foot">
                    <span />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm wb-lc-sample-btn"
                      onClick={() => void copySnippet("handbook-md", activeHandbook.copyMarkdown!.content)}
                    >
                      <Icon name={copiedId === "handbook-md" ? "check" : "copy"} size={14} />
                      {copiedId === "handbook-md" ? "已复制整页清单" : activeHandbook.copyMarkdown.label}
                    </button>
                  </footer>
                )}
              </article>
            ) : searchResult ? (
              <div className="wb-lc-section">
                <div className="wb-lc-sec-head">
                  <div>
                    <h2>搜索结果{videoOnly ? "（仅含视频演示）" : ""}</h2>
                    <p>找到 {searchResult.lessons.length} 节课程、{searchResult.handbooks.length} 篇专题手册</p>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQuery("")}>清空搜索</button>
                </div>

                {searchResult.lessons.length === 0 && searchResult.handbooks.length === 0 ? (
                  <div className="wb-empty">
                    <span className="empty-icon"><Icon name="search" size={22} /></span>
                    <strong>没有匹配“{query}”的内容</strong>
                    <p>试试搜「九宫格」「Unity」「换皮」「特效」「MCP」{videoOnly ? "，或取消「含视频演示」筛选" : ""}。</p>
                  </div>
                ) : (
                  <>
                    {searchResult.lessons.length > 0 && (
                      <div className="wb-lc-syllabus">
                        {searchResult.lessons.map((lesson) => (
                          <button key={lesson.slug} type="button" className="wb-lc-row" onClick={() => openLesson(lesson)}>
                            <span className={`wb-lc-row-code ${readMap[lesson.slug] ? "done" : ""}`}>
                              {readMap[lesson.slug] ? <Icon name="check" size={12} /> : lesson.code}
                            </span>
                            <span className="wb-lc-row-copy">
                              <span className="wb-lc-row-title">
                                <strong>{lesson.title}</strong>
                                {lesson.demoVideo && (
                                  <span className="wb-lc-video-badge">
                                    <Icon name="play" size={10} />
                                    实操视频
                                  </span>
                                )}
                              </span>
                              <span>{lesson.summary}</span>
                            </span>
                            <span className="wb-lc-row-meta">
                              {SHORT_MODULE_LABEL[lesson.moduleId] ?? lesson.moduleTitle} · {lesson.duration}
                            </span>
                            <Icon name="arrowRight" size={14} className="wb-lc-row-arrow" />
                          </button>
                        ))}
                      </div>
                    )}
                    {searchResult.handbooks.length > 0 && (
                      <div className="wb-lc-handbook-grid">
                        {searchResult.handbooks.map((book) => (
                          <button key={book.slug} type="button" className="wb-lc-hb-card" onClick={() => openHandbook(book)}>
                            <div className="wb-lc-hb-top">
                              <span className="wb-lc-hb-ic"><Icon name={book.icon} size={15} /></span>
                              <span className="wb-lc-hb-meta">{book.badge} · {book.readTime}</span>
                              {readMap[book.slug] && <Icon name="check" size={13} className="wb-lc-done-ic" />}
                            </div>
                            <strong>{book.title}</strong>
                            <span>{book.summary}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : section === "videos" ? (
              <section className="wb-lc-section">
                <div className="wb-lc-sec-head">
                  <div>
                    <h2>视频课程</h2>
                    <p>共 {videoLessons.length} 节，可按章节播放操作实录。</p>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => selectSection("overview")}>
                    返回新手路线
                  </button>
                </div>
                <div className="wb-lc-syllabus">
                  {videoLessons.map((lesson) => {
                    const done = Boolean(readMap[lesson.slug]);
                    return (
                      <button key={lesson.slug} type="button" className="wb-lc-row" onClick={() => openLesson(lesson)}>
                        <span className={`wb-lc-row-code ${done ? "done" : ""}`}>
                          {done ? <Icon name="check" size={13} /> : lesson.code}
                        </span>
                        <span className="wb-lc-row-copy">
                          <span className="wb-lc-row-title">
                            <strong>{lesson.title}</strong>
                            <span className="wb-lc-video-badge">
                              <Icon name="play" size={10} />
                              实操视频 · {lesson.demoVideo!.duration}
                            </span>
                          </span>
                          <span>{lesson.summary}</span>
                        </span>
                        <span className="wb-lc-row-meta">
                          {SHORT_MODULE_LABEL[lesson.moduleId] ?? lesson.moduleTitle} · {lesson.steps.length} 步
                        </span>
                        <Icon name="arrowRight" size={14} className="wb-lc-row-arrow" />
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : section === "overview" ? (
              <div className="wb-lc-overview">
                <section className="wb-lc-section">
                  <div className="wb-lc-sec-head">
                    <div>
                      <h2>快速上手</h2>
                    </div>
                  </div>
                  <div className="wb-lc-starter-grid">
                    {starterTrio.map((card) => (
                      <button key={card.step} type="button" className="wb-lc-starter-card" data-tone={card.tone} onClick={card.onClick}>
                        <div className="wb-lc-starter-top">
                          <span className="wb-lc-starter-lead">
                            <span className="wb-lc-starter-ic"><Icon name={card.icon} size={15} /></span>
                            <span className="wb-lc-step-tag">{card.step}</span>
                          </span>
                          {card.hasVideo && (
                            <span className="wb-lc-video-badge">
                              <Icon name="play" size={10} />
                              实操视频
                            </span>
                          )}
                          <span className="wb-lc-starter-time">
                            {card.read ? <Icon name="check" size={12} className="wb-lc-done-ic" /> : null}
                            {card.meta}
                          </span>
                        </div>
                        <strong>{card.title}</strong>
                        <span>{card.desc}</span>
                      </button>
                    ))}
                  </div>
                </section>

                {featuredVideos.length > 0 && (
                  <section className="wb-lc-section">
                    <div className="wb-lc-sec-head">
                      <div>
                        <h2>操作实录</h2>
                      </div>
                      <button type="button" className="link-btn" onClick={() => selectSection("videos")}>
                        全部 {videoLessons.length} 节视频课
                        <Icon name="arrowRight" size={13} />
                      </button>
                    </div>
                    <div className="wb-lc-video-grid">
                      {featuredVideos.map((lesson) => (
                        <button
                          key={lesson.slug}
                          type="button"
                          className="wb-lc-video-card"
                          onClick={() => openLesson(lesson)}
                        >
                          <div className="wb-lc-video-thumb">
                            <img
                              src={lesson.demoVideo!.poster}
                              alt={lesson.demoVideo!.title}
                              loading="lazy"
                              decoding="async"
                            />
                            <span className="wb-lc-video-thumb-play" aria-hidden="true">
                              <Icon name="play" size={12} />
                            </span>
                            <span className="wb-lc-video-thumb-dur">{lesson.demoVideo!.duration}</span>
                          </div>
                          <div className="wb-lc-video-meta">
                            <span className="wb-lc-video-code">{lesson.code}</span>
                            <span className="wb-lc-video-mod">{SHORT_MODULE_LABEL[lesson.moduleId]}</span>
                          </div>
                          <strong>{lesson.title}</strong>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                <section className="wb-lc-section">
                  <div className="wb-lc-sec-head">
                    <div>
                      <h2>按主题选课</h2>
                    </div>
                  </div>
                  <div className="wb-lc-mod-grid">
                    {bundle.modules.map((mod, modIdx) => {
                      const modLessons = bundle.lessons.filter((l) => l.moduleId === mod.id);
                      const modVideos = modLessons.filter((l) => Boolean(l.demoVideo)).length;
                      const done = modLessons.filter((l) => readMap[l.slug]).length;
                      const modTone = (["accent", "ok", "warn", "ai"] as const)[modIdx % 4];
                      return (
                        <button key={mod.id} type="button" className="wb-lc-mod-card" data-tone={modTone} onClick={() => selectSection(mod.id)}>
                          <span className="wb-lc-mod-ic"><Icon name={mod.icon} size={16} /></span>
                          <span className="wb-lc-mod-copy">
                            <span className="wb-lc-mod-head">
                              <strong>{mod.no} · {mod.title}</strong>
                              <em>
                                {done > 0 ? `${done}/${modLessons.length} 课` : `${modLessons.length} 课`}
                                {modVideos > 0 ? ` · ${modVideos} 视频` : ""}
                              </em>
                            </span>
                            <span className="wb-lc-mod-sub">{mod.subtitle}</span>
                          </span>
                          <Icon name="arrowRight" size={14} className="wb-lc-row-arrow" />
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="wb-lc-section">
                  <div className="wb-lc-sec-head">
                    <div>
                      <h2>专题手册</h2>
                    </div>
                    <button type="button" className="link-btn" onClick={() => selectSection("handbooks")}>
                      全部 {bundle.handbooks.length} 篇
                      <Icon name="arrowRight" size={13} />
                    </button>
                  </div>
                  <div className="wb-lc-handbook-grid">
                    {bundle.handbooks.slice(0, 4).map((book) => (
                      <button key={book.slug} type="button" className="wb-lc-hb-card" onClick={() => openHandbook(book)}>
                        <div className="wb-lc-hb-top">
                          <span className="wb-lc-hb-ic"><Icon name={book.icon} size={15} /></span>
                          <span className="wb-lc-hb-meta">{book.badge} · {book.readTime}</span>
                          {readMap[book.slug] && <Icon name="check" size={13} className="wb-lc-done-ic" />}
                        </div>
                        <strong>{book.title}</strong>
                        <span>{book.summary}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            ) : section === "handbooks" ? (
              <section className="wb-lc-section">
                <div className="wb-lc-sec-head">
                  <div>
                    <h2>专题手册</h2>
                    <p>共 {bundle.handbooks.length} 篇 · 选型对比、引擎坐标系、提示词模板与上线自检。</p>
                  </div>
                </div>
                <div className="wb-lc-handbook-grid">
                  {bundle.handbooks.map((book) => (
                    <button key={book.slug} type="button" className="wb-lc-hb-card" onClick={() => openHandbook(book)}>
                      <div className="wb-lc-hb-top">
                        <span className="wb-lc-hb-ic"><Icon name={book.icon} size={15} /></span>
                        <span className="wb-lc-hb-meta">{book.badge} · {book.readTime}</span>
                        {readMap[book.slug] && <Icon name="check" size={13} className="wb-lc-done-ic" />}
                      </div>
                      <strong>{book.title}</strong>
                      <span>{book.summary}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : activeModule ? (
              <section className="wb-lc-section">
                <div className="wb-lc-sec-head">
                  <div>
                    <h2>{activeModule.no} · {activeModule.title}</h2>
                    <p>{activeModule.subtitle}</p>
                  </div>
                  <span className="wb-lc-mod-stat">
                    已读 {activeModuleLessons.filter((l) => readMap[l.slug]).length} / {activeModuleLessons.length} 课
                  </span>
                </div>
                {activeModuleLessons.length === 0 ? (
                  <div className="wb-empty">
                    <span className="empty-icon"><Icon name="film" size={22} /></span>
                    <strong>本模块暂无实操视频演示课</strong>
                    <p>可点右上角关闭「含视频演示」筛选查看本模块图文课，或切换至全部视频课。</p>
                  </div>
                ) : (
                  <div className="wb-lc-syllabus">
                    {activeModuleLessons.map((lesson) => {
                      const done = Boolean(readMap[lesson.slug]);
                      return (
                        <button key={lesson.slug} type="button" className="wb-lc-row" onClick={() => openLesson(lesson)}>
                          <span className={`wb-lc-row-code ${done ? "done" : ""}`}>
                            {done ? <Icon name="check" size={13} /> : lesson.code}
                          </span>
                          <span className="wb-lc-row-copy">
                            <span className="wb-lc-row-title">
                              <strong>{lesson.title}</strong>
                              {lesson.demoVideo && (
                                <span className="wb-lc-video-badge">
                                  <Icon name="play" size={10} />
                                  实操视频
                                </span>
                              )}
                            </span>
                            <span>{lesson.summary}</span>
                          </span>
                          <span className="wb-lc-row-meta">
                            {lesson.difficulty} · {lesson.duration} · {lesson.steps.length} 步
                          </span>
                          <Icon name="arrowRight" size={14} className="wb-lc-row-arrow" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            ) : null}
          </main>

          <LessonImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
        </div>
      )}
    </div>
  );
}
