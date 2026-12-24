import { useEffect, useState } from "react";
import { navigateTo } from "../../router";
import { Icon, type IconName } from "../Icon";
import { WebSwapDemo } from "./demos";
import { Cta, Intro, PageHero, Steps } from "./layout";
import { CardGrid, type PageProps } from "./page-parts";
import { RealReskinCompare, RealShot } from "./showcase";

/* ==========================================================================
   2. 换皮回流（清爽 5 段式，无假红黄绿点）
   ========================================================================== */

type CheckRow = { name: string; note: string; status: "write" | "skip" | "shared"; icon: IconName };
const CHECK_ROWS: CheckRow[] = [
  { name: "shop_bg.png", note: "整张大图", status: "write", icon: "image" },
  { name: "panel_frame.png", note: "九宫格底板，四角保形", status: "write", icon: "slice" },
  { name: "coin.png", note: "图集子图（自动校正旋转）", status: "write", icon: "assets" },
  { name: "btn_buy.png", note: "按钮图片", status: "shared", icon: "button" },
  { name: "icon_gem.png", note: "导出后工程原图已被同事修改", status: "skip", icon: "lock" },
];

function SkinCheckDemo() {
  const [phase, setPhase] = useState<"check" | "writing" | "done">("check");
  useEffect(() => {
    if (phase !== "writing") return;
    const timer = window.setTimeout(() => setPhase("done"), 1200);
    return () => window.clearTimeout(timer);
  }, [phase]);
  const label = { write: "写回", skip: "跳过", shared: "写回" } as const;
  return (
    <div className="demo-win demo-check">
      <div className="demo-bar">
        <span className="demo-bar-icon" aria-hidden="true"><Icon name="swap" size={13} /></span>
        <span className="demo-title">写回前安全预检 · shop_换皮.psd</span>
      </div>
      <div className="dk-list">
        {CHECK_ROWS.map((row) => (
          <div key={row.name} className={`dk-row s-${row.status} ${phase === "done" && row.status !== "skip" ? "done" : ""}`}>
            <span className="dk-thumb" aria-hidden="true"><Icon name={row.icon} size={15} /></span>
            <div><strong>{row.name}</strong><span>{row.note}</span></div>
            {row.status === "shared" && <em className="dk-warn">另有 2 个界面共用</em>}
            <em className={`dk-status s-${row.status}`}>
              {phase === "done" && row.status !== "skip" ? <><Icon name="check" size={11} />已写回</> : label[row.status]}
            </em>
          </div>
        ))}
      </div>
      <div className="dk-foot">
        <span>{phase === "done" ? "原图已自动备份至 skin-backup 目录" : "将写回 4 张 · 跳过 1 张 · UUID 与 Prefab 结构不变"}</span>
        <button type="button" className="btn btn-primary btn-sm cu-pill-btn" onClick={() => setPhase(phase === "done" ? "check" : "writing")} disabled={phase === "writing"}>
          {phase === "writing" ? "正在写回…" : phase === "done" ? "重播演示" : "确认写回"}
        </button>
      </div>
    </div>
  );
}

export function ReskinPage({ go }: PageProps) {
  const [mode, setMode] = useState<"web" | "shot" | "check">("web");

  return (
    <>
      <PageHero
        badge="换皮工坊"
        title="先给星港商城换张图"
        accent="浏览器里就能试"
        body="无需安装 Cocos。免费切换晨曦和冰川预设，或选中商品图，确认点数后用 AI 换肤。下载换皮工程包，下次还能继续编辑。"
      >
        <div className="hero-actions">
          <a className="btn btn-primary btn-lg" href="/studio/skin?sample=shop">体验星港商城</a>
          <a className="btn btn-ghost btn-lg" href="/studio/skin?mode=images">打开自己的素材</a>
        </div>
      </PageHero>

      <div className="page-demo"><RealReskinCompare /></div>

      <section className="v3-section">
        <Steps items={[
          { icon: "swap", title: "体验预设", body: "打开星港大厅或商城，一键切换预设，查看原图与结果。" },
          { icon: "image", title: "换自己的贴图", body: "拖入图片或目录。普通素材包保留原相对路径，不推断代码生成的界面布局。" },
          { icon: "sparkle", title: "用 AI 重绘", body: "在工坊选中原图，点「AI 换肤」选择风格。确认点数后生成，满意再应用，无需准备第二张图。" },
          { icon: "cube", title: "写回已有 Prefab", body: "在 Creator 3.x 插件选择含可用贴图的 Prefab，导出换皮目录后再交给美术。" },
        ]} />
      </section>

      <section className="v3-section">
        <div className="v3-section-bar">
          <Intro
            title="Cocos Prefab 换图与写回演示"
            body="美术可在网页打开导出目录，完成后交回引擎更新包，或编辑随附的 PSD。开发先在原工程检查，共享和冲突项核对无误后再备份写回。"
          />
          <div className="v3-seg" role="tablist" aria-label="切换换皮演示">
            <button type="button" role="tab" aria-selected={mode === "web"} className={mode === "web" ? "on" : ""} onClick={() => setMode("web")}>网页点选换图</button>
            <button type="button" role="tab" aria-selected={mode === "shot"} className={mode === "shot" ? "on" : ""} onClick={() => setMode("shot")}>实机批量换皮</button>
            <button type="button" role="tab" aria-selected={mode === "check"} className={mode === "check" ? "on" : ""} onClick={() => setMode("check")}>写回安全预检</button>
          </div>
        </div>
        <div className="page-demo">
          {mode === "web" && <WebSwapDemo />}
          {mode === "shot" && <RealShot image="lobby-webskin" title="lobby_换皮 · 网页 SkinStudio 实拍" alt="网页换皮模式实拍：将大厅界面批量替换为冰川主题皮肤" />}
          {mode === "check" && <SkinCheckDemo />}
        </div>
      </section>

      <section className="v3-section">
        <Intro title="写回已有工程前，先核对这些细节" />
        <CardGrid columns={3} items={[
          { icon: "cube", title: "保留资源 UUID", body: "只覆盖通过检查的 PNG，不动 .meta、脚本和 Prefab 引用。" },
          { icon: "slice", title: "九宫格边距", body: "按原边距核对不同尺寸下的圆角、边框和装饰。" },
          { icon: "assets", title: "图集子图", body: "有帧映射时检查裁切区域和旋转方向，避免用单个图标覆盖整张图集。" },
          { icon: "shield", title: "覆写前自动备份原图", body: "每次写回前先把原图完整留存到工程备份目录，随时可退。" },
          { icon: "lock", title: "多人修改冲突保护", body: "导出后原图若在工程中被他人改动，写回时自动跳过防覆盖。" },
          { icon: "plug", title: "选对 ZIP", body: "换皮工程包交给工坊继续编辑，引擎更新包交给插件预检。" },
        ]} />
        <p className="page-note"><Icon name="info" size={14} />示例和普通贴图不支持引擎原位写回。Prefab 写回只替换图片，保留文字、坐标和层级。</p>
      </section>

      <Cta
        title="从一次换图开始"
        accent="保存后随时继续编辑"
        body="把下载的换皮工程 ZIP 拖回工坊，就能对比原图、恢复或继续修改。"
        onEnter={() => navigateTo({ page: "studio", tool: "skin" })}
        actionLabel="打开换皮工坊"
        secondary={<button type="button" className="btn btn-ghost btn-lg cu-pill-btn" onClick={() => go("learn", "l12-psd-reskin")}><Icon name="book" size={17} />查看换皮三步教程</button>}
      />
    </>
  );
}
