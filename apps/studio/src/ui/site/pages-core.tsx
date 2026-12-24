import { useState } from "react";
import { Icon } from "../Icon";
import { EditorDemo, LayerMapDemo, NineSliceDemo, ReimportDemo, SemanticDemo } from "./demos";
import { StudioAllAnimatedShowcases } from "./StudioAnimatedShowcases";
import { Cta, Intro } from "./layout";
import { type PageProps } from "./page-parts";

/* ==========================================================================
   1. Studio 画布（首屏对齐 apple-2-studio-ai.png 恢复 6 合一 AI 创作与协作展台）
   ========================================================================== */

type StudioDemoTab = "editor" | "naming" | "semantic" | "slice" | "reimport";

export function StudioPage({ go, busy, onEnter, onImport }: PageProps) {
  const [demoTab, setDemoTab] = useState<StudioDemoTab>("editor");

  return (
    <>
      <StudioAllAnimatedShowcases busy={busy} onEnter={onEnter} onImport={onImport} go={go} />

      {/* 核心画布交互机制（5 页签亲手点点看，保留交互实操体验） */}
      <section className="home-band tone-base">
        <div className="home-band-inner v3-section">
          <div className="v3-section-bar">
            <Intro
              title="从图层命名到无损重导，亲手点点看"
              body="切换标签查看节点、图层命名、组件、九宫格拉伸与增量重导。"
            />
            <div className="v3-seg" role="tablist" aria-label="Studio 核心能力演示">
              {([
                ["editor", "画布与节点树"],
                ["naming", "图层命名映射"],
                ["semantic", "组件语义"],
                ["slice", "九宫格拉伸"],
                ["reimport", "改稿无损重导"],
              ] as const).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={demoTab === id} className={demoTab === id ? "on" : ""} onClick={() => setDemoTab(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="page-demo">
            {demoTab === "editor" && <EditorDemo />}
            {demoTab === "naming" && <LayerMapDemo />}
            {demoTab === "semantic" && <SemanticDemo />}
            {demoTab === "slice" && <NineSliceDemo />}
            {demoTab === "reimport" && <ReimportDemo />}
          </div>
        </div>
      </section>

      <section className="home-band tone-soft">
        <div className="home-band-inner">
          <Cta
            title="已有分层 PSD 或想先看示例？"
            accent="现在就可以在浏览器打开"
            body="用户可在本机解析并导出多引擎工程，不额外扣点。"
            onEnter={onEnter}
            secondary={<button type="button" className="btn btn-ghost cu-pill-btn" onClick={() => go("learn", "naming")}><Icon name="layers" size={17} />查看命名速查表</button>}
          />
        </div>
      </section>
    </>
  );
}
