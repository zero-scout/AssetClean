import "./learning.css";
import { Suspense, useEffect, useState } from "react";
import { HandbookReaderChunk, LessonReaderChunk } from "../../route-chunks";
import { navigateTo } from "../../router";
import { copyText } from "../../shell/clipboard";
import { Icon } from "../Icon";
import { Intro } from "./layout";
import { ARTIST_HANDOFF_MARKDOWN, findHandbook, findLesson, HANDBOOKS, LEARN_FAQ, LEARN_MODULES, LESSONS, NAMING_RULES, searchCurriculum, type LearnModuleId, type LessonTryAction, type NamingRuleCategory } from "./lessons-data";
import { CardGrid, Faq, type PageProps } from "./page-parts";

/* ==========================================================================
   4. 教学中心 2.0（Cupertino Clean 编辑部质感：7 模块 26 课 + 8 手册 + 命名速查表）
   ========================================================================== */

const NAMING_CATS: Array<"全部" | NamingRuleCategory> = ["全部", "交互组件", "图片与九宫格", "文字与字库", "结构与过滤"];

function NamingCheatSheet({ go }: { go: PageProps["go"] }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"全部" | NamingRuleCategory>("全部");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [handoffState, setHandoffState] = useState<"idle" | "ok" | "err">("idle");

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  useEffect(() => {
    if (handoffState === "idle") return;
    const timer = window.setTimeout(() => setHandoffState("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [handoffState]);

  const q = query.trim().toLowerCase();
  const rows = NAMING_RULES.filter((row) => {
    if (category !== "全部" && row.category !== category) return false;
    if (!q) return true;
    return `${row.pattern} ${row.example} ${row.result} ${row.engineMap} ${row.note}`.toLowerCase().includes(q);
  });

  const copyExample = async (id: string, text: string) => {
    const ok = await copyText(text);
    if (ok) setCopiedId(id);
  };

  const copyHandoff = async () => {
    const ok = await copyText(ARTIST_HANDOFF_MARKDOWN);
    setHandoffState(ok ? "ok" : "err");
  };

  return (
    <div className="naming-wrap">
      <div className="naming-handoff">
        <div>
          <strong>PSD 交稿清单</strong>
          <span>复制 Markdown 格式的图层命名规则和自检清单，与美术协作。</span>
        </div>
        <div className="naming-handoff-actions">
          <button type="button" className="btn btn-primary btn-sm cu-pill-btn" onClick={() => void copyHandoff()}>
            <Icon name={handoffState === "ok" ? "check" : "copy"} size={14} />
            {handoffState === "ok" ? "已复制 Markdown 清单" : handoffState === "err" ? "复制失败，请查看完整版" : "复制清单"}
          </button>
          <button type="button" className="btn btn-ghost btn-sm cu-pill-btn" onClick={() => go("learn", "guide-artist-handoff")}>
            查看完整版
          </button>
        </div>
      </div>

      <div className="naming-toolbar">
        <label className="learn-search-box compact">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索 btn_、九宫格、BMFont…"
            aria-label="筛选图层命名规范"
          />
        </label>
        <div className="course-cats" role="group" aria-label="按组件筛选命名规则">
          {NAMING_CATS.map((cat) => (
            <button key={cat} type="button" aria-pressed={cat === category} className={cat === category ? "on" : ""} onClick={() => setCategory(cat)}>
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div className="naming">
        <div className="naming-head">
          <span>PSD 图层写法（点击示例直接复制）</span>
          <span>导入五大引擎后的原生结果</span>
        </div>
        {rows.length === 0 ? (
          <div className="naming-empty">没有匹配「{query}」的规则，试试搜 btn_、sp_ 或 @merge。</div>
        ) : (
          rows.map((row) => (
            <div key={row.id} className="naming-row">
              <div className="naming-left">
                <code>{row.pattern}</code>
                <button
                  type="button"
                  className={`naming-copy-chip ${copiedId === row.id ? "ok" : ""}`}
                  onClick={() => void copyExample(row.id, row.example)}
                  title={`点击复制示例图层名：${row.example}`}
                >
                  <Icon name={copiedId === row.id ? "check" : "copy"} size={12} />
                  <span>{copiedId === row.id ? `已复制 ${row.example}` : `示例：${row.example}`}</span>
                </button>
              </div>
              <div className="naming-right">
                <strong>{row.result}</strong>
                <span>{row.note}</span>
                <small>{row.engineMap}</small>
              </div>
            </div>
          ))
        )}
      </div>

      <CardGrid columns={3} items={[
        { icon: "note", title: "不想改动 PSD 原文件？", body: "在同目录放 <PSD名>.rules.json 映射规则，每次导入自动生效。" },
        { icon: "alert", title: "特殊 PS 样式提示", body: "斜面浮雕、图案叠加与特殊混合模式导入时会列出清单提醒。" },
        { icon: "copy", title: "兼容老项目命名习惯", body: "向下兼容 cocos-psd-prefab-2x 等常见命名，老稿免返工。" },
      ]} />
    </div>
  );
}

export function LearnPage({ go, sub, onEnter }: PageProps) {
  const [moduleId, setModuleId] = useState<"all" | "videos" | LearnModuleId>("all");
  const [search, setSearch] = useState("");

  const lesson = findLesson(sub);
  const handbook = findHandbook(sub);

  const handleTryAction = (action: LessonTryAction) => {
    if (action.kind === "sample") {
      window.location.assign("/workbench?demo=sample");
      return;
    }
    if (action.kind === "skin" || action.kind === "vfx" || action.kind === "sfx" || action.kind === "frames") {
      navigateTo({ page: "studio", tool: action.kind });
      return;
    }
    if (action.kind === "workbench") {
      navigateTo({ page: "workbench", tab: "dashboard" });
      return;
    }
    if (action.kind === "tools") {
      navigateTo({ page: "workbench", tab: "tools" });
      return;
    }
    if (action.kind === "ai") {
      navigateTo({ page: "workbench", tab: "ai" });
      return;
    }
    if (action.kind === "naming") {
      go("learn", "naming");
      return;
    }
    if (action.kind === "engines") {
      go("engines", action.sub);
      return;
    }
    if (action.kind === "docs") {
      go("docs", action.sub);
      return;
    }
    if (action.kind === "pricing") {
      go("pricing");
      return;
    }
    onEnter();
  };

  if (lesson) {
    const LessonReader = LessonReaderChunk.Component();
    return (
      <Suspense fallback={<div className="editor-loading-slot" />}>
        <LessonReader
          lesson={lesson}
          onBack={() => go("learn")}
          onSelectSlug={(slug) => go("learn", slug)}
          onTryAction={handleTryAction}
        />
      </Suspense>
    );
  }

  if (handbook) {
    const HandbookReader = HandbookReaderChunk.Component();
    return (
      <Suspense fallback={<div className="editor-loading-slot" />}>
        <HandbookReader
          handbook={handbook}
          onBack={() => go("learn", "guides")}
          onSelectSlug={(slug) => go("learn", slug)}
        />
      </Suspense>
    );
  }

  const tab = sub === "naming" || sub === "guides" || sub === "faq" ? sub : "lessons";
  const searched = searchCurriculum(search);
  const videoCount = LESSONS.filter((item) => Boolean(item.demoVideo)).length;
  const shownLessons = searched.lessons.filter((item) => {
    if (moduleId === "all") return true;
    if (moduleId === "videos") return Boolean(item.demoVideo);
    return item.moduleId === moduleId;
  });
  const hasSearch = search.trim().length > 0;
  const shortMod: Record<LearnModuleId, string> = {
    quickstart: "快速上手",
    "engines-mcp": "五大引擎",
    "reskin-interop": "换皮互导",
    "vfx-sfx": "特效音效",
    "frames-toolbox": "本地工具",
    "ai-i18n": "AI 创作",
    "cloud-automation": "协作与 CLI",
  };

  return (
    <div className="learn-page-shell">
      <header className="learn-compact-head">
        <div className="learn-compact-title">
          <h1>教学中心</h1>
          <p>{LESSONS.length} 节课程 · {videoCount} 节含视频 · {HANDBOOKS.length} 篇手册</p>
        </div>
        <div className="learn-compact-actions">
          {(tab === "lessons" || tab === "guides") && (
            <label className="learn-search-box learn-search-inline">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索课程或手册"
                aria-label="搜索教学中心内容"
              />
            </label>
          )}
          <a className="btn btn-primary cu-pill-btn learn-sample-btn" href="/workbench?demo=sample">
            <Icon name="play" size={13} />
            打开示例
          </a>
        </div>
      </header>

      <div className="learn-toolbar">
        <div className="learn-tabs" role="group" aria-label="教学内容">
          {([
            ["lessons", "实战课程", "book"],
            ["guides", "专题手册", "sparkle"],
            ["naming", "命名速查", "layers"],
            ["faq", "常见问题", "info"],
          ] as const).map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              className={tab === id ? "on" : ""}
              onClick={() => go("learn", id === "lessons" ? undefined : id)}
            >
              <Icon name={icon} size={14} />
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="link-btn learn-docs-link" onClick={() => go("docs")}>
          文档
          <Icon name="arrowRight" size={13} />
        </button>
      </div>

      {hasSearch && (tab === "lessons" || tab === "guides") ? (
        <section className="v3-section learn-body-sec">
          <div className="learn-search-summary" role="status">
            <span>找到 <b>{searched.lessons.length}</b> 节课程、<b>{searched.handbooks.length}</b> 篇专题手册</span>
            <button type="button" className="btn btn-ghost btn-sm cu-pill-btn" onClick={() => setSearch("")}>清空搜索</button>
          </div>
          {searched.lessons.length > 0 && (
            <div className="course-grid">
              {searched.lessons.map((item) => (
                <button key={item.slug} type="button" className="course-card" onClick={() => go("learn", item.slug)}>
                  <div className="course-card-top">
                    <span className="course-code-plain">{item.code}</span>
                    <span className="course-cat">{shortMod[item.moduleId] ?? item.moduleTitle}</span>
                    {item.demoVideo && (
                      <span className="course-video-badge">
                        <Icon name="play" size={10} />
                        实操视频
                      </span>
                    )}
                    <em>{item.duration}</em>
                  </div>
                  <strong>{item.title}</strong>
                  <span>{item.summary}</span>
                </button>
              ))}
            </div>
          )}
          {searched.handbooks.length > 0 && (
            <div className="handbook-grid">
              {searched.handbooks.map((item) => (
                <button key={item.slug} type="button" className="handbook-card" onClick={() => go("learn", item.slug)}>
                  <div className="handbook-top">
                    <span className="mini-icon"><Icon name={item.icon} size={16} /></span>
                    <em>{item.badge} · {item.readTime}</em>
                  </div>
                  <strong>{item.title}</strong>
                  <span>{item.summary}</span>
                </button>
              ))}
            </div>
          )}
          {searched.lessons.length === 0 && searched.handbooks.length === 0 && (
            <div className="naming-empty">未找到与「{search}」匹配的教程，试试搜 PSD、Cocos、Unity、换皮、音效或 AI。</div>
          )}
        </section>
      ) : tab === "lessons" ? (
        <section className="v3-section learn-body-sec">
          <div className="course-cats" role="group" aria-label="按模块筛选课程">
            <button type="button" aria-pressed={moduleId === "all"} className={moduleId === "all" ? "on" : ""} onClick={() => setModuleId("all")}>
              全部<em>{LESSONS.length}</em>
            </button>
            <button
              type="button"
              aria-pressed={moduleId === "videos"}
              className={`course-cat-video ${moduleId === "videos" ? "on" : ""}`}
              onClick={() => setModuleId("videos")}
            >
              <Icon name="play" size={11} />
              含视频演示<em>{videoCount}</em>
            </button>
            {LEARN_MODULES.map((mod) => {
              const count = LESSONS.filter((item) => item.moduleId === mod.id).length;
              return (
                <button key={mod.id} type="button" aria-pressed={moduleId === mod.id} className={moduleId === mod.id ? "on" : ""} onClick={() => setModuleId(mod.id)}>
                  {shortMod[mod.id] ?? mod.title}<em>{count}</em>
                </button>
              );
            })}
          </div>

          <div className="course-grid">
            {shownLessons.map((item) => (
              <button key={item.slug} type="button" className="course-card" onClick={() => go("learn", item.slug)}>
                <div className="course-card-top">
                  <span className="course-code-plain">{item.code}</span>
                  <span className="course-cat">{item.difficulty} · {shortMod[item.moduleId]}</span>
                  {item.demoVideo && (
                    <span className="course-video-badge">
                      <Icon name="play" size={10} />
                      实操视频
                    </span>
                  )}
                  <em>{item.duration}</em>
                </div>
                <strong>{item.title}</strong>
                <span>{item.summary}</span>
              </button>
            ))}
          </div>

          <div className="v3-subsection">
            <div className="v3-section-bar">
              <Intro title="专题手册" body="查阅工作流选型、引擎坐标系与交付规范。" />
              <button type="button" className="btn btn-ghost cu-pill-btn" onClick={() => go("learn", "guides")}>
                全部 {HANDBOOKS.length} 篇
                <Icon name="arrowRight" size={14} />
              </button>
            </div>
            <div className="handbook-grid">
              {HANDBOOKS.slice(0, 3).map((item) => (
                <button key={item.slug} type="button" className="handbook-card" onClick={() => go("learn", item.slug)}>
                  <div className="handbook-top">
                    <span className="mini-icon"><Icon name={item.icon} size={16} /></span>
                    <em>{item.readTime}</em>
                  </div>
                  <strong>{item.title}</strong>
                  <span>{item.summary}</span>
                </button>
              ))}
            </div>
          </div>
        </section>
      ) : tab === "guides" ? (
        <section className="v3-section learn-body-sec">
          <div className="handbook-grid">
            {HANDBOOKS.map((item) => (
              <button key={item.slug} type="button" className="handbook-card" onClick={() => go("learn", item.slug)}>
                <div className="handbook-top">
                  <span className="mini-icon"><Icon name={item.icon} size={16} /></span>
                  <em>{item.badge} · {item.readTime}</em>
                </div>
                <strong>{item.title}</strong>
                <span>{item.summary}</span>
                <span className="home-learn-more">打开手册阅读<Icon name="arrowRight" size={13} /></span>
              </button>
            ))}
          </div>
        </section>
      ) : tab === "naming" ? (
        <NamingCheatSheet go={go} />
      ) : (
        <Faq items={LEARN_FAQ} />
      )}
    </div>
  );
}
