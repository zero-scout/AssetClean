import { Suspense, useEffect, useRef, useState, type ComponentType, type DragEvent } from "react";
import { SITE_SUBPAGE_CHUNKS } from "../../route-chunks";
import { RouteFallback } from "../../stale";
import type { SitePage } from "../../router";
import type { Notice } from "../chrome";
import { Icon } from "../Icon";
import { isHandbookSlug, isLessonSlug } from "./learn-slugs";
import { SiteFooter, SiteNav, SiteSupport, type Go } from "./layout";
import type { PageProps } from "./page-parts";
import { useReveal } from "./reveal";
import "./site.css";

type Props = {
  name: SitePage;
  sub?: string;
  busy: boolean;
  notice?: Notice;
  go: Go;
  onEnter: () => void;
  onImport: () => void;
  onDropFile: (file: File) => void;
};

/** 官网：全站支持拖入 PSD/PNG 直接进画布。 */
export function Site({ name, sub, busy, notice, go, onEnter, onImport, onDropFile }: Props) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const mainRef = useRef<HTMLElement>(null);
  const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");
  const Page: ComponentType<PageProps> = SITE_SUBPAGE_CHUNKS[name].Component();

  // 换页面、切引擎子页、或进入单节教程/专题手册时回到顶部
  const isLearnReader = name === "learn" && (isLessonSlug(sub) || isHandbookSlug(sub));
  const pageKey = name === "engines" || isLearnReader ? `${name}/${sub ?? ""}` : name;
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [pageKey, name]);
  useReveal(mainRef, pageKey);

  return (
    <div
      className="site"
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => hasFiles(event) && event.preventDefault()}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        const file = event.dataTransfer.files[0];
        if (file && !busy) onDropFile(file);
      }}
    >
      <SiteNav current={name} go={go} onEnter={onEnter} />
      <main ref={mainRef} className={`site-main page-${name}`} key={pageKey}>
        <Suspense fallback={<RouteFallback><div style={{ minHeight: "100vh" }} /></RouteFallback>}>
          <Page go={go} sub={sub} busy={busy} notice={notice} onEnter={onEnter} onImport={onImport} />
        </Suspense>
      </main>
      <SiteFooter go={go} onEnter={onEnter} />
      <SiteSupport go={go} />
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <Icon name="upload" size={30} />
            <strong>松手直接导入画布</strong>
            <span>支持拖入 .psd、.png 文件。换皮工程 ZIP 和贴图目录请在「换皮工坊」打开</span>
          </div>
        </div>
      )}
    </div>
  );
}
