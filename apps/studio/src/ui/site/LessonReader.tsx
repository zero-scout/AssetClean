import { useEffect, useState } from "react";
import { copyText } from "../../shell/clipboard";
import { Icon } from "../Icon";
import { LessonImageLightbox, LessonStepFigure, LessonVideoCard, RichText } from "../LessonMedia";
import {
  getAdjacentLessons,
  getModuleLessons,
  HANDBOOKS,
  type HandbookItem,
  type LessonItem,
  type LessonStepImage,
  type LessonTryAction,
} from "./lessons-data";

/* ==========================================================================
   教学中心 2.0 独立阅读器：支持单节步骤教程（L01–L26）、实操微视频、步骤截图与 8 篇专题手册。
   官网 /learn/<slug> 与工作台「教学中心」共用同一套微视频播放器、截图放大与富文本排版。
   ========================================================================== */

function CopyButton({ text, label = "复制", className = "btn btn-ghost btn-sm" }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<"idle" | "ok" | "err">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const run = async () => {
    const ok = await copyText(text);
    setState(ok ? "ok" : "err");
  };
  return (
    <button type="button" className={className} onClick={() => void run()}>
      <Icon name={state === "ok" ? "check" : state === "err" ? "alert" : "copy"} size={14} />
      {state === "ok" ? "已复制" : state === "err" ? "复制失败，请手动选中" : label}
    </button>
  );
}

export type LessonReaderProps = {
  lesson: LessonItem;
  onBack: () => void;
  onSelectSlug: (slug: string) => void;
  onTryAction?: (action: LessonTryAction) => void;
  compact?: boolean;
};

function PracticeFiles() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const download = async (psd: boolean) => {
    setBusy(true);
    setError(false);
    try {
      const sample = await import("../../onboarding/SampleProject");
      if (psd) return await sample.downloadSamplePsd();
      const [{ downloadProjectArchive }, { revokeProjectUrls }] = await Promise.all([
        import("../../project-package"), import("../../project-lifecycle"),
      ]);
      const project = await sample.createStarportSampleProject();
      try {
        await downloadProjectArchive(project);
      } finally {
        revokeProjectUrls(project);
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="lr-section" aria-label="签到练习文件">
      <h2>用《星港七日签到》跟做</h2>
      <p>用 PSD 练习分层导入。要切换晨曦和冰川两套贴图，请打开工程包。两份文件都在浏览器里生成。</p>
      <div className="lr-cta-strip">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void download(false)}>下载签到工程包</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void download(true)}>下载分层 PSD</button>
      </div>
      {busy && <p role="status">正在生成练习文件…</p>}
      {error && <p role="alert">文件生成失败。请检查网络和可用空间后重试，也可以从工作台打开签到示例。</p>}
    </section>
  );
}

export function LessonReader({ lesson, onBack, onSelectSlug, onTryAction, compact = false }: LessonReaderProps) {
  const { prev, next } = getAdjacentLessons(lesson.slug);
  const siblings = getModuleLessons(lesson.moduleId);
  const [lightboxImage, setLightboxImage] = useState<LessonStepImage | null>(null);

  useEffect(() => {
    setLightboxImage(null);
  }, [lesson.slug]);

  return (
    <div className={`lr-shell ${compact ? "is-compact" : ""}`}>
      <div className="lr-top-bar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
          <Icon name="undo" size={14} />
          返回教学目录
        </button>
        <div className="lr-crumb" aria-label="课程路径">
          <span>教学中心</span>
          <Icon name="chevronRight" size={13} />
          <span>{lesson.moduleTitle}</span>
          <Icon name="chevronRight" size={13} />
          <b>{lesson.code}</b>
        </div>
      </div>

      <div className="lr-layout">
        <div className="lr-main-col">
          <article className="lr-article">
            <header className="lr-header">
              <div className="lr-meta-row">
                <span className="lr-code">{lesson.code}</span>
                <span className="lr-diff">{lesson.difficulty}</span>
                {lesson.demoVideo && (
                  <span className="lr-video-meta-badge">
                    <Icon name="play" size={11} />
                    含实操视频
                  </span>
                )}
                <span className="lr-meta-item"><Icon name="clock" size={13} />约 {lesson.duration}</span>
                <span className="lr-meta-item"><Icon name="users" size={13} />适合：{lesson.audience}</span>
              </div>
              <h1><RichText text={lesson.title} /></h1>
              <p className="lr-summary"><RichText text={lesson.summary} /></p>
              <div className="lr-outcome">
                <Icon name="check" size={16} />
                <div>
                  <strong>学习目标</strong>
                  <span><RichText text={lesson.outcome} /></span>
                </div>
              </div>
            </header>

            {lesson.demoVideo && <LessonVideoCard video={lesson.demoVideo} compact={compact} />}

            {lesson.code === "L02" && <PracticeFiles />}

            <section className="lr-section" aria-label="操作步骤">
              <h2>跟着做（共 {lesson.steps.length} 步）</h2>
              <ol className="lr-steps">
                {lesson.steps.map((step, index) => (
                  <li key={step.title} className="lr-step">
                    <div className="lr-step-head">
                      <span className="lr-step-num">{String(index + 1).padStart(2, "0")}</span>
                      <h3><RichText text={step.title} /></h3>
                    </div>
                    <p><RichText text={step.detail} /></p>
                    {step.tip && (
                      <div className="lr-tip">
                        <Icon name="info" size={14} />
                        <span><RichText text={step.tip} /></span>
                      </div>
                    )}
                    {step.image && <LessonStepFigure image={step.image} onPreview={setLightboxImage} />}
                    {step.code && (
                      <div className="lr-code-wrap">
                        <div className="lr-code-bar">
                          <span>命令 / 配置示例</span>
                          <CopyButton text={step.code} label="复制代码" />
                        </div>
                        <pre className="setup-code"><code>{step.code}</code></pre>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </section>

            {lesson.prompts && lesson.prompts.length > 0 && (
              <section className="lr-section" aria-label="可直接复制的提示词">
                <h2>可直接复制的实战 Prompt</h2>
                <div className="lr-prompts">
                  {lesson.prompts.map((item) => (
                    <div key={item.label} className="lr-prompt-card">
                      <div className="lr-prompt-head">
                        <strong>{item.label}</strong>
                        <CopyButton text={item.text} label="复制指令" />
                      </div>
                      <p><RichText text={item.text} /></p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {lesson.pitfalls.length > 0 && (
              <section className="lr-section" aria-label="常见避坑">
                <h2>新手常踩的坑</h2>
                <div className="lr-pitfalls">
                  {lesson.pitfalls.map((item) => (
                    <div key={item.issue} className="lr-pitfall">
                      <strong><Icon name="alert" size={14} /><RichText text={item.issue} /></strong>
                      <p><RichText text={item.fix} /></p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {lesson.tryAction && (
              <div className="lr-cta-strip">
                <div>
                  <strong>练习本节内容</strong>
                  <span>打开本节对应的示例、工具或参考资料。</span>
                </div>
                {lesson.tryAction.kind === "sample" && !onTryAction ? (
                  <a href="/workbench?demo=sample" className="btn btn-primary">
                    <Icon name="play" size={15} />
                    {lesson.tryAction.label}
                  </a>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => onTryAction?.(lesson.tryAction!)}>
                    {lesson.tryAction.label}
                    <Icon name="arrowRight" size={15} />
                  </button>
                )}
              </div>
            )}
          </article>

          <nav className="lr-pager" aria-label="上下节导航">
            {prev ? (
              <button type="button" className="lr-page-btn prev" onClick={() => onSelectSlug(prev.slug)}>
                <span>上一节 · {prev.code}</span>
                <strong>{prev.title}</strong>
              </button>
            ) : <span />}
            {next ? (
              <button type="button" className="lr-page-btn next" onClick={() => onSelectSlug(next.slug)}>
                <span>下一节 · {next.code}</span>
                <strong>{next.title}</strong>
              </button>
            ) : <span />}
          </nav>
        </div>

        {!compact && (
          <aside className="lr-aside" aria-label="同模块课程目录">
            <div className="lr-aside-card">
              <div className="lr-aside-title">{lesson.moduleTitle}</div>
              <div className="lr-aside-list">
                {siblings.map((item) => (
                  <button
                    key={item.slug}
                    type="button"
                    className={`lr-aside-link ${item.slug === lesson.slug ? "on" : ""}`}
                    onClick={() => onSelectSlug(item.slug)}
                  >
                    <code>{item.code}</code>
                    <span>{item.title}</span>
                    {item.demoVideo && <Icon name="play" size={11} className="lr-aside-video-ic" />}
                  </button>
                ))}
              </div>
            </div>
          </aside>
        )}
      </div>

      <LessonImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}

export type HandbookReaderProps = {
  handbook: HandbookItem;
  onBack: () => void;
  onSelectSlug: (slug: string) => void;
  compact?: boolean;
};

export function HandbookReader({ handbook, onBack, onSelectSlug, compact = false }: HandbookReaderProps) {
  return (
    <div className={`lr-shell ${compact ? "is-compact" : ""}`}>
      <div className="lr-top-bar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
          <Icon name="undo" size={14} />
          返回专题手册
        </button>
        <div className="lr-crumb" aria-label="手册路径">
          <span>教学中心</span>
          <Icon name="chevronRight" size={13} />
          <span>大白话专题手册</span>
          <Icon name="chevronRight" size={13} />
          <b>{handbook.badge}</b>
        </div>
      </div>

      <div className="lr-layout">
        <div className="lr-main-col">
          <article className="lr-article">
            <header className="lr-header">
              <div className="lr-meta-row">
                <span className="lr-code">{handbook.badge}</span>
                <span className="lr-meta-item"><Icon name="clock" size={13} />阅读约 {handbook.readTime}</span>
              </div>
              <h1><RichText text={handbook.title} /></h1>
              <p className="lr-summary"><RichText text={handbook.summary} /></p>
              {handbook.copyMarkdown && (
                <div className="lr-copy-banner">
                  <span>支持直接复制到飞书 / 钉钉 / 微信群发给团队成员</span>
                  <CopyButton text={handbook.copyMarkdown.content} label={handbook.copyMarkdown.label} className="btn btn-primary btn-sm" />
                </div>
              )}
            </header>

            {handbook.sections.map((section) => (
              <section key={section.heading} className="lr-section">
                <h2><RichText text={section.heading} /></h2>
                {section.body && <p className="lr-para"><RichText text={section.body} /></p>}
                {section.bullets && (
                  <ul className="lr-bullets">
                    {section.bullets.map((bullet) => (
                      <li key={bullet}><RichText text={bullet} /></li>
                    ))}
                  </ul>
                )}
                {section.table && (
                  <div className="lr-table-wrap">
                    <table className="lr-table">
                      <thead>
                        <tr>
                          {section.table.headers.map((header) => <th key={header}>{header}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {section.table.rows.map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {row.map((cell, cellIndex) => (
                              <td key={cellIndex}>
                                {cellIndex === 0 ? <strong><RichText text={cell} /></strong> : <RichText text={cell} />}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {section.code && (
                  <div className="lr-code-wrap">
                    <div className="lr-code-bar">
                      <span>可复制模板</span>
                      <CopyButton text={section.code} label={section.copyLabel ?? "复制内容"} />
                    </div>
                    <pre className="setup-code"><code>{section.code}</code></pre>
                  </div>
                )}
              </section>
            ))}
          </article>
        </div>

        {!compact && (
          <aside className="lr-aside" aria-label="全部专题手册">
            <div className="lr-aside-card">
              <div className="lr-aside-title">8 篇大白话专题手册</div>
              <div className="lr-aside-list">
                {HANDBOOKS.map((item) => (
                  <button
                    key={item.slug}
                    type="button"
                    className={`lr-aside-link ${item.slug === handbook.slug ? "on" : ""}`}
                    onClick={() => onSelectSlug(item.slug)}
                  >
                    <code>{item.badge}</code>
                    <span>{item.title}</span>
                  </button>
                ))}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
