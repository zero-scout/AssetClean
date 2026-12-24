import { boot, openStudio } from "../../state/boot";
import { SegmentedControl } from "@ui";
import { workshopReleases } from "../../workshopReleases";
import { useReleaseMode } from "../../account/plans";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { ApiError, sendContact, useAccount, type ContactTopic } from "../../account/api";
import { TurnstileWidget } from "../TurnstileWidget";
import { Icon, type IconName } from "../Icon";
import { downloadBlob } from "../../tools/download";
import { baseName } from "../../tools/image";
import { MattingDemo } from "./demos-more";
import type { DocId } from "../../seo/ids";
import { Cta, Feature, Intro, PageHero } from "./layout";
import { CardGrid, Faq, type PageProps } from "./page-parts";

/* ==========================================================================
   AI 抠图：纯色底快抠与黑底光效本机免费；复杂发丝用编辑器 AIGC 里的 AI 抠图
   ========================================================================== */

const MATTING_MODES: Array<{ id: "fine" | "fast" | "fx"; icon: IconName; title: string; body: string; ready: boolean }> = [
  { id: "fast", icon: "zap", title: "纯色底快抠", body: "单色或近似纯色背景的装备、道具图标", ready: true },
  { id: "fx", icon: "film", title: "黑底光效抠图", body: "纯黑底技能光效、刀光、粒子与法阵", ready: true },
  { id: "fine", icon: "sparkle", title: "AI 精细抠图", body: "复杂背景与发丝薄纱，请在编辑器 AIGC 中使用", ready: false },
];

function MattingTool() {
  const [mode, setMode] = useState<"fine" | "fast" | "fx">("fast");
  const [trim, setTrim] = useState(true);
  const [file, setFile] = useState<{ name: string; url: string; blob: File }>();
  const [result, setResult] = useState<{ url: string; blob: Blob; size: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);
  const current = MATTING_MODES.find((item) => item.id === mode)!;
  const pick = (picked?: File) => {
    if (!picked || !picked.type.startsWith("image/")) return;
    setFile({ name: picked.name, url: URL.createObjectURL(picked), blob: picked });
    setResult(undefined);
    setError(undefined);
  };
  const loadSample = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}showcase/matting-chest-bg.webp`);
      if (!res.ok) throw new Error("示例图载入失败，请拖入本地图片重试。");
      const blob = await res.blob();
      const sampleFile = new File([blob], "treasure_chest_sample.webp", { type: blob.type || "image/webp" });
      setMode("fast");
      pick(sampleFile);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    if (!file || mode === "fine") return;
    setBusy(true);
    setError(undefined);
    try {
      const { runMatting } = await import("../../shell/toolPanels");
      const out = await runMatting(file.blob, mode === "fast" ? "solid" : "glow", 32, trim);
      setResult({ url: URL.createObjectURL(out.blob), blob: out.blob, size: `${out.pixels.width}×${out.pixels.height}` });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="demo-win matting-tool">
      <div className="demo-bar">
        <span className="demo-bar-icon" aria-hidden="true"><Icon name="image" size={13} /></span>
        <span className="demo-title">去背抠图</span>
        <em className="demo-saved">本地浏览器计算 · 原图不上传</em>
      </div>
      <div className="mt-body">
        <aside className="mt-side">
          <span className="ds-label">选择模式</span>
          {MATTING_MODES.map((item) => (
            <button key={item.id} type="button" className={`mt-mode ${item.id === mode ? "on" : ""}`} onClick={() => { setMode(item.id); setResult(undefined); }}>
              <span className="mini-icon"><Icon name={item.icon} size={15} /></span>
              <span><strong>{item.title}</strong><span>{item.body}</span></span>
            </button>
          ))}
          <span className="ds-label">输出尺寸</span>
          <div className="segmented">
            <button type="button" className={trim ? "on" : ""} onClick={() => setTrim(true)}>自动裁剪透明边</button>
            <button type="button" className={!trim ? "on" : ""} onClick={() => setTrim(false)}>保持原图尺寸</button>
          </div>
          <p className="mt-spec"><Icon name="info" size={13} />支持 PNG / JPG / WebP，纯本机计算输出透明 PNG。</p>
        </aside>
        <div className="mt-main">
          <label
            className={`mt-drop ${dragging ? "drag" : ""} ${file ? "has" : ""}`}
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setDragging(false); pick(event.dataTransfer.files[0]); }}
          >
            <input type="file" accept="image/png,image/jpeg,image/webp" className="visually-hidden" onChange={(event) => { pick(event.target.files?.[0]); event.target.value = ""; }} />
            {file ? (
              <div className="mt-pair">
                <figure><img src={file.url} alt="处理前原图" /><figcaption>原图 · {file.name}</figcaption></figure>
                <figure className="checker">
                  {result ? <img src={result.url} alt="去背抠图结果" /> : <div className="mt-wait"><Icon name={current.ready ? "sparkle" : "clock"} size={20} /><span>{current.ready ? "点击右下角「开始抠图」查看结果" : "发丝与复杂背景请进编辑器「AIGC → AI 抠图」（登录后可用）"}</span></div>}
                  <figcaption>抠图结果 · 透明背景{result && ` · ${result.size}`}</figcaption>
                </figure>
              </div>
            ) : (
              <span className="mt-drop-empty"><Icon name="upload" size={28} /><strong>拖入图片到这里，或点击选择文件</strong><span>试一张纯色底道具图标或黑底技能光效</span></span>
            )}
          </label>
          {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
          <div className="mt-actions">
            {!file && (
              <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => void loadSample()}>
                <Icon name="gift" size={13} />
                载入内置宝箱示例图
              </button>
            )}
            {file && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setFile(undefined); setResult(undefined); }}><Icon name="reset" size={13} />换一张图</button>}
            {result && <button type="button" className="btn btn-ghost btn-sm" onClick={() => file && downloadBlob(result.blob, `${baseName(file.name)}_抠图.png`)}><Icon name="download" size={13} />下载透明 PNG</button>}
            <button type="button" className="btn btn-primary" disabled={!file || !current.ready || busy} onClick={() => void run()} title={current.ready ? undefined : "请在编辑器里使用 AI 抠图"}><Icon name="sparkle" size={15} />{busy ? "正在抠图…" : "开始抠图"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function MattingPage({ onEnter, go }: PageProps) {
  return (
    <>
      <PageHero
        badge="抠图与去背"
        title="道具图标与黑底特效，"
        accent="抠完直接进引擎做 Sprite"
        body="纯色背景和黑底光效在浏览器本机处理。发丝、薄纱等复杂区域可在编辑器内另选 AI 抠图。"
      />
      <div className="page-demo"><MattingTool /></div>
      <Feature
        eyebrow="拖动对比"
        title="边缘干净不留白边，"
        accent="自动还原半透明光晕"
        body="按住滑块左右拖动查看暗底宝箱去背前后的边缘细节。在编辑器「工具箱 → 抠图」中还支持批量导入打包 zip 并一键写入项目资源。"
        points={["纯色背景一键去背并可选自动裁剪透明边", "黑底技能光效按亮度精准还原 Alpha 通道", "复杂背景与发丝立绘可切编辑器 AI 抠图（提交前可查看所需点数）"]}
        demo={<div className="demo-win"><MattingDemo /></div>}
        wide
      />
      <section className="v3-section">
        <Intro title="覆盖最常见的三类游戏抠图需求" />
        <CardGrid columns={3} items={[
          { icon: "gift", title: "道具与装备图标", body: "纯色背景宝箱、货币、武器图标，硬边缘干净利落且本地免费。", tag: "本地免费" },
          { icon: "film", title: "黑底技能光效", body: "纯黑底发光法阵、刀光与粒子，自动还原平滑半透明渐变。", tag: "本地免费" },
          { icon: "users", title: "角色立绘与复杂宣传图", body: "发丝、毛领、薄纱与复杂渐变底，在编辑器 AIGC 面板一键精抠。", tag: "编辑器 AI" },
        ]} />
      </section>
      <section className="v3-section">
        <Intro title="关于抠图的常见疑问" />
        <Faq items={[
          ["现在打开就能免费用吗？", "「纯色底快抠」与「黑底光效抠图」在浏览器本地运行，不额外扣点。云端抠图的可用范围和点数以提交前的提示为准。"],
          ["未公开项目美术图会上传服务器吗？", "两种本地算法在浏览器中运行。编辑器「AI 抠图」会上传所选图片，处理方式见提交面板。在线处理服务由部署者配置，使用前请确认数据去向和保留规则。透明区域仍有颜色，请勿用来遮挡敏感内容。"],
          ["和编辑器工具箱里的抠图有什么区别？", "底层算法一致；编辑器工具箱支持多图批量处理、自动打包 zip 并一键加入当前画布资源库。"],
        ]} />
      </section>
      <Cta
        title="需要批量抠图并直接放进界面？"
        accent="在编辑器工具箱一步完成"
        body="打开工作台进入编辑器顶部工具箱，多张图标一次抠完直接进资源库。"
        onEnter={onEnter}
        secondary={<button type="button" className="btn btn-ghost btn-lg" onClick={() => go("tools")}><Icon name="zap" size={17} />查看 13 合一工具箱</button>}
      />
    </>
  );
}

/* ==========================================================================
   文档中心（准确同步当前五大引擎插件、本机 MCP、云端协作、CLI 与已知边界）
   ========================================================================== */

type Block = { h?: string; p?: string; list?: string[]; code?: string; rows?: Array<[string, string]> };
type DocSection = { id: DocId; icon: IconName; title: string; lead: string; blocks: Block[] };

const docsFor = (standard: boolean) => [
  {
    id: "start", icon: "upload", title: "快速上手", lead: "从分层 PSD 到五大引擎原生可运行 UI，标准四步完成。",
    blocks: [
      { h: "1. 在浏览器解析 PSD 并导出项目包", list: ["方式 A（网页画布）：直接拖入 .psd / .png → 核对按钮、九宫格与位图字体 → 在右上角选择目标引擎（Cocos 3.x / 2.x / Unity / Godot 4 / Unreal）一键导出 .zip", "方式 B（免素材试用）：在首页点击「打开内置示例」，打开《星港七日签到》工程", "方式 C（命令行）：运行 npm run psd2package -- 设计稿.psd 输出目录 --name 项目名"] },
      { h: "2. 免费下载并安装对应引擎插件（可选，用于直导 PSD / 增量重导 / MCP）", list: ["Cocos Creator 3.x：在 /engines/cocos 下载 assetclean-cocos3x-plugin.zip，解压到工程 extensions/cocos-ui-importer/ 并在扩展管理器中启用", "Cocos Creator 2.4.x：在 /engines/cocos2x 下载 assetclean-cocos2x-plugin.zip，解压到工程 packages/cocos2x-ui-importer/ 即可使用（已自包含依赖）", "Unity UGUI：在 /engines/unity 下载 assetclean-unity-plugin.zip，解压后在 Package Manager 选择 Add package from disk → package.json", "Godot 4：在 /engines/godot 下载 assetclean-godot4-plugin.zip，解压到工程根目录 addons/assetclean_ui/ 并在 Project Settings → Plugins 启用", "Unreal Engine 5.3+：在 /engines/unreal 下载 assetclean-unreal-plugin.zip，解压到工程 Plugins/AssetCleanUI/ 编译启用"] },
      { h: "3. 在引擎内生成原生 UI 资产", p: "打开对应引擎扩展面板，选择网页导出的项目包（或直接选 .psd 文件），填写项目名点击导入；也可直接开启本机 MCP 让 Claude Code / Cursor 帮您执行。" },
      { h: "4. 典型生成路径", code: "Cocos 3.x / 2.x:  assets/cocos-ui-studio/<项目名>/<项目名>.prefab\nUnity UGUI:       Assets/AssetCleanUI/<项目名>/\nGodot 4:          解压至项目根目录\n                  res://scenes/<项目名>.tscn\n                  res://assets/\nUnreal 5.3+ UMG:  /Game/AssetCleanUI/<安全名>/" },
      { h: "设计稿改稿后的无损增量更新", p: "美术更新 PSD 后，使用相同的项目名重新导入即可原地刷新：节点按「父级路径 + 图层名」稳定匹配，切片按文件名对应，您在引擎中挂载的脚本、蓝图 EventGraph、信号连接与手动新增子节点均完整保留。" },
    ],
  },
  {
    id: "editor", icon: "cursor", title: "网页编辑器操作指南", lead: openStudio ? "画布常用操作与快捷键。改动自动保存在当前浏览器，清理站点数据前请先导出备份。" : "画布常用操作与快捷键。改动自动保存到当前浏览器，封闭内测期间需要联网核验资格。",
    blocks: [
      { rows: [["鼠标拖动 / 四角控制点", "移动位置与调整尺寸，靠近边缘、中心线与相邻节点自动吸附对齐"], ["Shift + 左键点击", "加选或减选多个节点"], ["空白处拖动", "框选多个节点"], ["Ctrl + A", "全选当前场景节点"], ["Ctrl + G / Ctrl + Shift + G", "编组 / 取消编组"], ["Ctrl + Z / Ctrl + Shift + Z", "撤销 / 重做"], ["Ctrl + C / V / D", "复制 / 粘贴 / 原地复制"], ["方向键（按住 Shift）", "每次微调 1 像素（按住 Shift 为 10 像素）"], ["空格键 + 左键拖动", "平移画布"], ["Ctrl + 鼠标滚轮", "缩放画布视图"], ["Ctrl + K", "打开全局命令面板，快速搜索工具、AI 功能与性能分析器"], ["Ctrl + Shift + K", "打开导入代码面板（支持 UMG T3D 等粘贴导入）"]] },
      { h: "手动修正组件语义与多场景", p: "选中任意元素即可在右侧属性栏切换为图片、文本、按钮或容器；单项目仅 1 个场景时左侧场景区自动精简为一行，新增第 2 个场景后自动展开管理。" },
    ],
  },
  {
    id: "naming", icon: "layers", title: "PSD 图层命名规范", lead: "把组件规则直接写在 PS 图层名里，美术出图即定好按钮、九宫格与位图字体。",
    blocks: [
      { rows: [["btn_xxx", "单图按钮：按下自动缩放并附带点击事件绑定槽位"], ["btn_xxx（图层组）", "多状态按钮：组内 normal / pressed / hover / disabled 自动绑定为按钮状态图"], ["sp_xxx #24 / #20,30", "九宫格图片：#24 为四边等距；#20,30 为上下 20、左右 30；也支持 #上,右,下,左"], ["fnt_xxx 组 + 文字层 @fnt=xxx", "自动拼合 BMFont 位图字体并绑定至该文字节点"], ["node_xxx", "生成不带图片的空占位节点，保留坐标和宽高便于程序挂特效"], ["keep_xxx", "PS 中隐藏的图层依然导出，导入引擎后默认隐藏"], ["xxx @merge", "整组合并为单张 PNG，避免零散碎切片"], ["ref_ / tmp_ / // 开头", "导出时自动跳过，参考图与草稿可安心留在 PSD 内"]] },
      { h: "不改 PSD 原文件：使用 .rules.json", p: "在 PSD 同目录放一份同名 <PSD名>.rules.json 即可在导入时自动映射规则；通过 MCP 调用 import_psd 时也可直接传 layerNames 参数。" },
      { h: "导入时自动完成的优化", list: ["图层蒙版与常用图层样式（颜色/渐变叠加、投影、外发光、描边）自动栅格化进 PNG", "自动裁剪超出画布边界的像素并按像素哈希去重相同切片", "同父级下重名图层自动追加 _2、_3 避免冲突"] },
      { h: "暂不还原的 PS 特性", p: "斜面和浮雕、光泽、图案叠加、直接加在图层组上的样式、正片叠底等特殊混合模式及变形文字暂不还原，导入时会在顶部「说明」中逐条提示。" },
    ],
  },
  {
    id: "skin", icon: "swap", title: "换皮回流", lead: "工程中任何已有界面都可以无损换皮：导出分层 PSD 或网页换图 → 预检 → 备份并原位写回。",
    blocks: [
      { h: "标准三步", list: ["1. 导出：在引擎扩展面板选择目标界面，一键导出「<名称>_换皮」目录（内含分层 PSD 与贴图模板）", "2. 预检：美术在 PS 改完 PSD，或在网页 SkinStudio 批量替换同名图并导出 .zip 后，先执行检查确认影响范围", "3. 写回：自动把原图备份至工程临时目录（如 temp/cocos-ui-studio/skin-backup/），再原位覆写修改过的图片"] },
      { h: "免 PS 网页换图（SkinStudio）", p: "在工作台点击「换皮目录」打开引擎导出的换皮文件夹，即可按引擎真实九宫格与旋转状态预览，支持单节点点换或整批同名切片一键拖入替换。" },
      { h: "安全保障与边界", list: ["原图 UUID / GUID / .meta 与 Prefab / 场景结构 100% 保持不变", "九宫格底板四角保形，图集中旋转 90 度的子图自动准确写回原坐标", "导出后原图在工程中被他人修改过的，写回时自动识别跳过防止误覆盖", "换皮只替换 PNG 贴图资源，不改动 Label 文案、节点坐标或增删节点"] },
    ],
  },
  {
    id: "ai", icon: "sparkle", title: "AI 创作与对话助手", lead: "了解生图、换皮、翻译、拆图层、抠图、声音和画布对话。可用服务及消耗点数以提交前的提示为准。",
    blocks: [
      { h: "1. AI 生图与风格预设库", list: ["在编辑器「AIGC → AI 生图」输入描述，可附带最多 3 张画布参考图并选择比例与透明底", "先在「工具箱 → UI 风格预设库」固定项目画风，生图与换皮时一键套用保持全套统一", "请及时保存生成结果，可一键放进当前画布"] },
      { h: "2. AI 整套换皮、快捷改图与多语言翻译", list: ["「AIGC → AI 换皮」保持布局坐标与文字不变重绘整套皮肤；快捷功能支持一键换配色与生成按钮三态", "「AIGC → AI 翻译」批量翻译全场景文本并支持画布实时切换语种 + 自动缩字防溢出检查"] },
      { h: "3. AI 拆图层、精细抠图与声音合成", list: ["「AIGC → AI 拆分图层」把整张效果图拆为独立节点。「AI 抠图」用于分离主体与复杂背景，纯色底和黑底光效请优先使用本地免费抠图。", "「AIGC → AI 声音」搭配音色预设生成角色配音与音效，支持存入项目「资源 → 声音」；纯本地另有 32+ 永久免费预设音效库"] },
      { h: "4. AI 对话与画布修改", list: ["打开「AI 对话」可咨询导出步骤，也可要求生成界面或修改选中节点。画布改动可用 Ctrl+Z 撤销。", "发送前核对当前模型和上下文开关。开启时，选中内容或画布摘要会随问题发送至所连接的服务。本站云端对话单独按条计算，自定义模型按服务商规则计费。"] },
      { h: "点数与额度", rows: [
        ["扣点顺序", standard ? "每日刷新点 → 每 30 天周期点 → 永不过期加油包点数" : boot.channel === "community" ? "本地工具不扣点。自带模型的使用量和费用由你所选的服务商统计。" : "先用每日点数，再用月度点数，最后使用额外点数。每日和月度额度分别在北京时间每天零点和每月 1 日零点刷新。"],
        ["任务失败", "请先查看任务记录及余额，避免重复提交。返还规则请向本站部署者确认。"],
      ] },
    ],
  },
  {
    id: "cloud", icon: "cloud", title: "账号、云端项目与共享", lead: "登录后可将本地项目转为云端项目跨电脑同步，并生成邀请码与团队共享编辑、打批注和回滚历史版本。",
    blocks: [
      { h: "注册登录与账号安全", list: [openStudio ? "本地项目无需登录。使用云端项目时，请先注册并按页面提示完成验证。" : "使用邮箱和密码注册，按页面提示完成邮箱或人机验证。封闭内测期间，登录后还需获得资格。", "可在个人资料中管理登录设备或自助注销。"] },
      { h: "本机转云端与自动同步", list: [openStudio ? "在编辑器顶栏点「上传到云端」，改动先保存在本机。请在关闭页面前确认同步已完成。" : "在编辑器顶栏点「上传到云端」，改动先存本机，再自动同步。封闭内测期间断网会暂停操作，重新联网核验资格后可继续编辑。", "支持按 SHA-256 复用已有图片与声音资源减少上传耗时；解除云端关联后本机副本完整保留", "两端同时修改产生版本冲突时，顶栏提示「云端有冲突」，选边后被替换的一方仍留存历史版本可找回"] },
      { h: "邀请共享、节点批注与访问申请", list: ["在云端项目顶栏点「共享」，选择可编辑/仅查看、有效期及是否需要审批，生成 8 位邀请码（如 AB12-CD34）或链接", "支持绑定到具体图层的节点批注，点角标即定位；项目主人可随时调整成员权限或移除成员", "当服务器已开通邮件服务时，新提交的需审批访问申请会发送提醒邮件给项目主人；未配置发信时也可随时在工作台「访问申请」页处理（侧栏会显示待处理红点数字），被拒后 24 小时内不可重复申请"] },
      { h: "云端空间与历史版本上限", list: [
        standard ? "免费版：1 GB · 30 版历史 · 200 项目；独立版：10 GB · 60 版 · 500 项目；专业版：20 GB · 100 版 · 1,000 项目；团队版：100 GB · 200 版 · 5,000 项目" : "云端空间、项目数量和历史版本上限以当前账号的额度为准。",
        "共享项目使用项目所有者的云端空间和历史版本额度。单个上传文件上限为 50 MB。",
      ] },
    ],
  },
  {
    id: "mcp", icon: "plug", title: "五大引擎 MCP", lead: "Cocos 3.x / 2.x、Unity UGUI、Godot 4 与 Unreal 5.3+ 全部内置 8 工具本机 MCP，免费连接 Claude Code 与 Cursor。",
    blocks: [
      { h: "五款引擎服务名与一键连接", list: ["Cocos Creator 3.x：`cocos-ui-studio`（/engines/cocos 下载）", "Cocos Creator 2.4.x：`assetclean-cocos2x`（/engines/cocos2x 下载）", "Unity UGUI：`assetclean-unity`（/engines/unity 下载 UPM 包）", "Godot 4：`assetclean-godot`（/engines/godot 下载 EditorPlugin）", "Unreal Engine 5.3+ UMG：`assetclean-unreal`（/engines/unreal 下载 C++ 插件）", "在任意引擎面板点击「启动 MCP 服务」→「写入 Claude Code / Cursor 配置」，命令行可用 npm run mcp:check -- <地址> 自检"] },
      { rows: [["get_studio_info", "查询当前工程路径、编辑器状态与已导入记录"], ["list_prefabs", "列出工程内全部 Prefab / .tscn / UMG 蓝图"], ["preview_psd", "只读预览 PSD 识别结果与建议规则"], ["import_psd", "导入 PSD 生成或增量更新原生 UI 资产"], ["import_package", "导入网页导出的 .zip 项目包"], ["export_skin_psd", "换皮第 1 步：导出已有界面为分层 PSD 与模板"], ["check_skin_psd", "换皮第 2 步：只读检查将覆盖的原图与共用引用"], ["apply_skin_psd", "换皮第 3 步：备份原图后原位覆写（UUID/GUID 不变）"]] },
      { h: "安全边界", list: ["仅监听 127.0.0.1 本机地址，外网与局域网无法访问", "请求路径绑定工程唯一标识，防止多工程误操作", "拒绝浏览器网页 Origin 跨域请求（403），写回前自动备份原图"] },
    ],
  },
  {
    id: "cli", icon: "note", title: "命令行工具（CLI）", lead: "无需打开浏览器或引擎编辑器，一行命令无头把 PSD 转为标准项目包，便于接入 CI/CD。",
    blocks: [
      { code: "npm run psd2package -- 设计稿.psd 输出目录 --name 项目名 [--keep-hidden] [--rules 规则.json]" },
      { p: "未传 --rules 时，自动查找并套用 PSD 同目录下的同名 .rules.json 文件。" },
      { h: "命令行换皮与 MCP 连通检测", code: "npm run skin -- psd  <模板目录> [输出.psd]\nnpm run skin -- pack <改好的.psd> <模板目录> <换皮包目录>\nnpm run mcp:check -- <本机MCP服务地址>" },
    ],
  },
  {
    id: "package", icon: "cube", title: "项目包格式说明", lead: "网页编辑器导出与命令行 psd2package 生成的包结构完全一致，便于归档与自动化脚本检查。",
    blocks: [
      { code: "manifest.json\nuiir.json            # UIIR v2（向下兼容 v1 包）\nassets/\n  <图层名>.png\n  fonts/<字体名>.fnt + .png" },
      { p: "画布统一以左上角为原点（0, 0），children 数组从前到后即实际渲染由底到顶的层级顺序；节点 id 按「父级路径 + 图层名」哈希生成，确保多次增量导入标识稳定一致。" },
    ],
  },
  {
    id: "limits", icon: "alert", title: "当前已知边界", lead: "如实列出当前版本尚未支持或使用中需要注意的细节，方便团队提前评估。",
    blocks: [
      { list: ["文字图层导入后默认使用引擎系统/内置字体，如需特定商用字库请将 .ttf 放入工程绑定；单文字层混排多色多字号时取首段样式", "tog_（复选框）、prog_（进度条）、mask_（遮罩）及 @2x/@flipx 修饰符暂未内置自动映射", "改稿重导时如修改图层名或挪入其他分组，会因路径变化被视为删旧建新", "九宫格贴图按原尺寸导出，暂不自动裁掉中间拉伸区（上线前可结合 Profiler 精简原图尺寸）", "多份独立 PSD 之间相同的切片暂不跨 PSD 自动合并共用", "Cocos 3.x（3.8.8）、Cocos 2.x（2.4.15）、Unity UGUI（6000.3.25f1）、Godot 4（4.7.2）与 Unreal 5.3+（5.8.4）均已跑通自动化端到端验收；FairyGUI 支持网页直接互导，原生引擎扩展规划中", "共享项目支持邀请编辑/查看、节点批注与版本回滚；多人同屏实时游标编辑仍在规划中", "AI 生成图片、音频、翻译与拆图层结果在服务端请及时保存，请及时放进项目或下载保存", "AI 高清放大、背景音乐、视频直出与 3D 模型生成按上游接入进度分批开放，以当前功能状态和更新日志为准"] },
    ],
  },
] satisfies DocSection[];
const DOCS_COMPLETE: [Exclude<DocId, ReturnType<typeof docsFor>[number]["id"]>] extends [never] ? true : never = true;
void DOCS_COMPLETE;

function DocBlock({ block }: { block: Block }) {
  return (
    <div className="doc-block">
      {block.h && <h3>{block.h}</h3>}
      {block.p && <p>{block.p}</p>}
      {block.list && <ul>{block.list.map((item) => <li key={item}>{item}</li>)}</ul>}
      {block.code && <pre className="setup-code"><code>{block.code}</code></pre>}
      {block.rows && (
        <div className="doc-table">
          {block.rows.map(([key, value]) => <div key={key}><code>{key}</code><span>{value}</span></div>)}
        </div>
      )}
    </div>
  );
}

export function DocsPage({ go, sub }: PageProps) {
  const DOCS = docsFor(useReleaseMode() === "standard");
  const section = DOCS.find((item) => item.id === sub) ?? DOCS[0]!;
  const index = DOCS.indexOf(section);
  const next = DOCS[index + 1];
  return (
    <>
      <PageHero
        badge="文档中心"
        title="配置方法与运行机制，"
        accent="一处查清全部参数"
        body="涵盖快速上手、快捷键、图层命名、换皮回流、五大引擎 MCP、CLI 与已知边界。如果你更喜欢按步骤跟着做，欢迎移步教学中心。"
      />
      <div className="docs">
        <nav className="docs-nav" aria-label="文档章节目录">
          {DOCS.map((item) => (
            <button key={item.id} type="button" className={item.id === section.id ? "on" : ""} onClick={() => go("docs", item.id === "start" ? undefined : item.id)}>
              <Icon name={item.icon} size={15} />
              {item.title}
            </button>
          ))}
        </nav>
        <article className="docs-body" key={section.id}>
          <h2>{section.title}</h2>
          <p className="docs-lead">{section.lead}</p>
          {section.blocks.map((block, blockIndex) => <DocBlock key={blockIndex} block={block} />)}
          {next && (
            <button type="button" className="docs-next" onClick={() => go("docs", next.id)}>
              <span>下一篇</span>
              <strong>{next.title}</strong>
              <Icon name="arrowRight" size={16} />
            </button>
          )}
        </article>
      </div>
    </>
  );
}

/* ==========================================================================
   更新日志
   ========================================================================== */

const RELEASES: Array<{ date: string; product: string; title: string; items: string[]; commercialNote?: string }> = [
  ...workshopReleases.map(({ date, title, features }) => ({
    date, title, product: "工坊", items: features.map(feature => feature.summary),
  })),
  { date: "2026-12-06", product: "Studio 画布", title: "全新极简浅色改版、6 合一 AI 展台、教学中心 2.0", items: ["官网、工作台与画布编辑器全面升级为极简浅色默认视觉体系与机甲猫品牌标识，零多余框线与零假窗口装饰，大幅降低界面密度", "Studio 画布页面完整上线 6 合一 AI 创作与协作交互展台（AI Agent / 图层悬浮 AI 条 / 引擎反向回流 / AI 序列帧 / AI 音频音效 / 多人批注）", "上线全新教学中心 2.0：7 大模块 26 节独立可阅读步骤课程 + 8 篇大白话专题手册 + 可搜索可复制命名速查表与一键转发美术交稿清单", "新增内置《星港七日签到》零素材示例项目、可下载真实分层示例 PSD 与画布底部 4 步交互式新手引导"], commercialNote: "同步新版单次买断定价体系（无自动续费）：新增独立版 Indie、季卡主推周期、每日刷新点数、¥9.9 新人 7 天专业体验卡与 3 档永不过期点数加油包" },
  { date: "2026-11-29", product: "Studio 画布", title: "新增像素技能特效 + 音效组合式节点工坊与 32+ 预设音效库", items: ["新增 4 层组合式像素技能特效与音效节点工坊，实时烘焙 128×128 像素动画与同步 DSP 音效，一键导出五大引擎可用精灵图与 16-bit WAV", "新增 32+ 确定性程序化预设音效库，覆盖 5 大游戏分类，支持变调变速试听、收藏、下载 WAV 与设为工坊不可变干声"] },
  { date: "2026-11-29", product: "MCP", title: "新增 Unreal Engine 5.3+ (UMG) 全链路适配与 C++ 插件", items: ["Studio 支持双向导入导出 umg-spec.json（自动归一化九宫格 FMargin）与 UMG T3D 文本", "上线原生 UE 5.3+ C++ 编辑器插件，支持生成 UWidgetBlueprint、保留蓝图 EventGraph 增量重导、无损换皮与 8 工具本机 MCP"] },
  { date: "2026-11-18", product: "MCP", title: "开放 Unity UGUI、Godot 4 与 Cocos Creator 2.x 多引擎双向支持", items: ["网页免插件本地直出并逆向导入 Unity UGUI、Godot 4 与 Cocos Creator 2.4.x 原生 UI", "上线三套原生引擎插件与本机 8 工具 MCP，补齐 .assetclean.zip 备份与多倍率切图导出"] },
  { date: "2026-11-14", product: "Studio 画布", title: "上线 AI 换皮、翻译、拆图层、抠图、声音与对话助手", items: ["编辑器底部 AIGC 菜单上线整套换皮、多语言翻译防溢出预览、拆图层、重绘式抠图、声音合成与右侧 AI 对话助手，失败任务自动退点"] },
  { date: "2026-11-11", product: "Studio 画布", title: "上线云端项目、邀请共享与节点批注", items: ["支持本地项目转云端自动同步、历史版本回滚、8 位邀请码共享（可编辑 / 仅查看）与图层节点批注"] },
  { date: "2026-11-06", product: "Studio 画布", title: "内置工具箱全量本地可用", items: ["去背抠图、视频转序列帧、位图字体、图集打包、九宫格识别、WebP 压缩、批量改名与多语言表全部在浏览器本地免费运行"] },
  { date: "2026-10-29", product: "MCP", title: "上线 Cocos 3.x 本机 MCP 服务与无损换皮回流", items: ["Cocos 3.x 扩展内置 8 工具本机 MCP 与一键写入 Claude Code / Cursor 配置，支持 UUID 不变的无损换皮回流"] },
];
const PRODUCTS = ["全部", "工坊", "Studio 画布", "MCP"];

export function ChangelogPage(_: PageProps) {
  const standard = useReleaseMode() === "standard";
  const [product, setProduct] = useState("全部");
  const shown = RELEASES.filter((item) => product === "全部" || item.product === product);
  return (
    <>
      <PageHero badge="更新日志" title="每个版本的改动与新增，" accent="按日期公开记录" body="网页画布、五大引擎插件、MCP 工具同步迭代，每项上线改动都会记录在此。" />
      <SegmentedControl className="release-filter" label="按产品筛选更新" value={product} onChange={setProduct}
        options={PRODUCTS.map(value => ({ value, label: value }))} />
      <ol className="releases">
        {shown.map((release) => (
          <li key={`${release.date}-${release.title}`} className="release">
            <time>{release.date}</time>
            <div className="release-card">
              <div className="release-head"><strong>{release.title}</strong><em>{release.product}</em></div>
              <ul>
                {release.items.map((item) => <li key={item}>{item}</li>)}
                {standard && release.commercialNote && <li>{release.commercialNote}</li>}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

/* ==========================================================================
   联系我们
   ========================================================================== */

export function ContactPage({ go }: PageProps) {
  const standard = useReleaseMode() === "standard";
  const sending = useRef(false);
  const { user, features } = useAccount();
  const siteKey = features.turnstileSiteKey;
  const [topic, setTopic] = useState<ContactTopic>("product");
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [message, setMessage] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending.current) return;
    if (siteKey && !turnstileToken) {
      setError("请先完成人机验证");
      return;
    }
    sending.current = true;
    setBusy(true);
    setSent(false);
    setError(undefined);
    try {
      await sendContact({
        topic,
        name: name.trim(),
        contact: contact.trim(),
        message: message.trim(),
        turnstileToken: turnstileToken || undefined,
      });
      setSent(true);
      setMessage(current => current === message ? "" : current);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "发送失败，请稍后再试");
    } finally {
      sending.current = false;
      if (siteKey) {
        setTurnstileToken("");
        setTurnstileResetKey((k) => k + 1);
      }
      setBusy(false);
    }
  };
  return (
    <>
      <PageHero badge="联系我们" title={standard ? "使用咨询与企业采购，" : "使用咨询与问题反馈，"} accent="欢迎随时留言沟通" body="请描述你的使用场景和遇到的问题。称呼、联系方式和留言由本站部署者保存。账号注销不会自动删除留言，请联系部署者申请清除。" />
      <div className="contact">
        <div className="contact-channels">
          {([["users", "开发者交流与反馈", "交流图层命名、多引擎适配与日常工作流技巧"], standard ? ["send", "团队采购与对公开票", "对接工作室多席位采购、兑换码团购与私有部署评估"] : ["send", "团队协作", "咨询项目共享、编辑权限与云端版本管理"], ["note", "报错排查与兼容支持", "遇到导入异常时可附上报错信息与图层结构协助定位"]] as Array<[IconName, string, string]>).map(([icon, title, body]) => (
            <div key={title} className="contact-channel">
              <span className="mini-icon"><Icon name={icon} size={18} /></span>
              <div><strong>{title}</strong><span>{body}</span></div>
            </div>
          ))}
          <button type="button" className="contact-faq" onClick={() => go("learn", "guide-troubleshooting")}><Icon name="info" size={16} />先查常见报错速查手册<Icon name="arrowRight" size={14} /></button>
        </div>
        <form className="demo-win contact-form" onSubmit={submit}>
          <div className="demo-bar"><span className="demo-title">在线留言</span></div>
          <div className="contact-fields">
            <label className="form-field"><span>咨询类型</span>
              <select className="select" value={topic} onChange={(event) => setTopic(event.target.value as ContactTopic)}>
                <option value="product">产品功能咨询</option>
                <option value="business">商务与渠道合作</option>
                <option value="bug">问题反馈</option>
                {standard && <option value="billing">套餐、加油包与开票</option>}
                <option value="team">{standard ? "团队版 / 企业私有部署咨询" : "团队协作咨询"}</option>
              </select>
            </label>
            <label className="form-field"><span>称呼</span><input placeholder="姓名或昵称" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label className="form-field"><span>联系方式</span><input placeholder={user ? "不填则使用账号邮箱" : "常用邮箱或微信号，便于回复"} required={!user} maxLength={200} value={contact} onChange={(event) => setContact(event.target.value)} /></label>
            <label className="form-field"><span>具体内容</span><textarea rows={5} required minLength={5} maxLength={5000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder={topic === "bug" ? "问题出现在哪一步？控制台有什么报错？" : topic === "billing" ? "退款或对公开票请写明账号邮箱与订单号" : "请描述你的需求或团队当前使用的游戏引擎"} /></label>
            {siteKey && (
              <TurnstileWidget siteKey={siteKey} action="contact" resetKey={turnstileResetKey} onToken={setTurnstileToken} />
            )}
            {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
            {sent && <p className="dialog-note" role="status"><Icon name="check" size={14} />留言已保存到本站，供部署者查看。</p>}
            <button className="btn btn-primary wide" type="submit" disabled={busy || (Boolean(siteKey) && !turnstileToken)}>{busy ? "正在发送…" : "发送留言"}</button>
          </div>
        </form>
      </div>
    </>
  );
}

/* ==========================================================================
   隐私说明、服务条款
   ========================================================================== */

function Article({ badge, title, accent, intro, sections }: { badge: string; title: string; accent: string; intro: string; sections: Array<[string, ReactNode]> }) {
  return (
    <>
      <PageHero badge={badge} title={title} accent={accent} body={intro} />
      <article className="legal">
        <p className="legal-date">最近更新日期：2026-12-06</p>
        {sections.map(([heading, body]) => (
          <section key={heading}><h2>{heading}</h2>{body}</section>
        ))}
      </article>
    </>
  );
}

export function PrivacyPage(_: PageProps) {
  return (
    <Article
      badge="隐私说明"
      title="设计稿默认只保存在你的电脑上，"
      accent="转成云端项目或使用 AI 才会发送"
      intro="我们理解游戏项目未公开美术资产的保密要求。设计稿和项目文件默认只在你的电脑上处理；只有你主动注册账号、提交留言、使用 AI 功能，或者把项目转成云端项目时，对应的信息才会发送到我们的服务器。"
      sections={[
        ["网页编辑器与 13 合一工具箱", <ul key="web"><li>导入的 PSD、PNG、引擎包与视频文件全部在本地浏览器中解析和计算，不会上传；仅在你主动触发云端 AI 功能时才发送所选素材。</li><li>本地项目保存在你电脑的 IndexedDB 数据库中；手动清理浏览器站点数据会一并清除本地项目。</li><li>画布笔记、引导进度与主题/引擎偏好仅保存在本机 LocalStorage。</li></ul>],
        ["五大引擎插件与本地 MCP 服务", <ul key="mcp"><li>Cocos 3.x / 2.x、Unity、Godot 4 与 Unreal 插件只在你的本地工程目录读写文件，换皮写回前自动备份原图。</li><li>本机 MCP 服务只监听回环地址 127.0.0.1 并拦截浏览器跨域请求；插件本身不调用任何云端模型。</li></ul>],
        ["账号、云端项目与 AI 服务（服务端处理）", <ul key="server"><li>账号保存邮箱、昵称与加盐口令哈希，不存明文密码；登录会话存于 HttpOnly Cookie（30 天有效）。</li>{boot.channel === "community" ? <li>自带模型直接接收你发送的对话内容。站点接入其他服务时，请先向部署方确认数据流向与保留时间。</li> : <><li>使用 AI 创作功能时，所选素材和提示词经 HTTPS 上传。专用抠图模型在本站服务器运行，透明区域仍保留解码后的 8 位 sRGB 颜色。使用第三方 AI 服务的功能会将相应内容发送给服务商。具体处理方式见提交面板。服务器不另存输入原图，创作结果请及时保存后自动清理，不会将你的素材用于模型训练。</li><li>使用 AI 对话助手时，服务器仅统计对话条数与 token 用量，对话内容仅留在你的本地浏览器。</li></>}<li>主动转为云端项目后，仅你与受邀成员可访问；{openStudio ? "历史版本数量以当前账号显示为准" : "按套餐保留最近 30 / 60 / 100 / 200 版历史"}，删除云端项目后独占图片会立即从服务器清理。</li><li>在工作台自助注销可删除所属云端项目与文件。联系表单的留言由部署者保存，请另行申请删除。</li></ul>],
      ]}
    />
  );
}

const LEGAL_GAP: CSSProperties = { marginTop: 10 };
const LEGAL_LIST: CSSProperties = { display: "grid", gap: 6, margin: 0, paddingLeft: 22, color: "var(--text-2)", fontSize: 15, lineHeight: 1.8 };
const LEGAL_SUB: CSSProperties = { marginTop: 6 };

export function TermsPage({ go }: PageProps) {
  const mode = useReleaseMode();
  const contact = <button type="button" className="link-btn" onClick={() => go("contact")}>联系我们</button>;
  return (
    <Article
      badge="服务条款"
      title="使用服务前，"
      accent="请先阅读本条款"
      intro={openStudio ? "本地创作无需登录。使用云端服务时请遵守当前站点的使用条款和隐私说明，仅处理你有权使用的内容。" : (mode === "beta" ? "本轮封闭内测需要资格。申请与付费资格权益相同，统一至本轮结束。套餐、充值及兑换均未开放。 " : "") + "欢迎使用 AssetClean AI。创建账号、使用云端功能、购买时长会员卡或点数加油包，即表示你同意本条款和《隐私说明》。本地处理功能同样遵循当前准入规则。"}
      sections={[
        ["一、服务内容", <p key="s1">本服务包括网页画布编辑器、13 合一本地工具箱、像素技能特效工坊与预设音效库、五大引擎插件与本机 MCP、账号与云端共享、AI 创作与对话功能{mode === "standard" ? "，以及时长会员卡、体验卡与永久点数加油包" : "。云端服务以站点配置和账号实际开放范围为准"}。</p>],
        ["二、账号与使用规范", <p key="s2">请使用真实邮箱注册并妥善保管密码。不得上传违法侵权内容，不得攻击服务或绕过限流与权限边界，不得未经许可转售服务。你可以随时在「设置 → 账户」自助注销账号。</p>],
        ["三、你的内容与成果归属", <p key="s3">你导入、编辑或导出的 PSD、贴图、UI 资产包、像素特效与音效权利归你或原权利人所有。你授予我们在你使用云端同步或 AI 功能时的必要有限存储与处理许可；我们不会未经允许将你的内容用于广告或训练 AI 模型。</p>],
        ...((mode === "standard" ? [
        ["四、套餐、体验卡、永久点数包与单次买断", <ul key="s4"><li>我们提供免费版（Free）、独立版（Indie）、专业版（Pro）与团队版（Team），支持月卡（30 天）、季卡（90 天）与年卡（365 天）单次买断，<strong>绝无隐藏自动续费</strong>。</li><li>周期点数每 30 天发放一次、周期末清零；每日刷新点数按北京时间次日刷新；永久点数加油包永不过期。</li><li>新人 7 天专业体验卡每账号限购 1 次，含 50 点与 7 天专业版权益；7 天内升级季卡或年卡支持全额抵扣。</li><li>套餐到期后账号自动回到免费版，已有云端数据完整保留，超出免费版空间上限时仅限制上传新文件。</li><li>企业对公采购与开票请通过「{contact}」沟通。</li></ul>],
        ["五、兑换码（CDK）与退款规则", <ol key="s5" style={LEGAL_LIST}>
          <li>兑换码一经兑换立即生效、不可撤销且不折现。</li>
          <li>可申请退款的情形：<ul style={LEGAL_SUB}><li>重复支付退还多收款项；</li><li>支付成功但 5 个工作日内未能开通的全额退款；</li><li>首次购买某档时长卡 7 日内且未超出免费版云端额度、未消耗对应点数的可申请全额退款（每档限 1 次）。</li></ul></li>
          <li>已消耗的 AI 点数、已生成的素材与非官方渠道兑换码不适用退款。退款请通过「{contact}」提交邮箱与订单号。</li>
        </ol>],
        ] : [["四、使用额度与反馈", <p key="s4">本地编辑与导出无需付费。提交云端任务前，请确认可用额度及数据处理方式。对历史订单或账号有疑问，可通过「{contact}」提交反馈。</p>]]) as Array<[string, ReactNode]>),
        [mode === "standard" ? "六、AI 功能与开源声明" : "五、AI 功能与开源声明", <div key="s6"><p>AI 生成结果需由你自行审核后使用。{boot.channel !== "community" && "失败任务的退点情况以任务明细为准，部分异常和媒体任务有每日退点上限。"}本服务包含基于 MIT 许可的开源组件（含 Funplay MCP for Cocos 协议模块与 anormal-vfx-pix 像素特效核心算法），完整声明见仓库 THIRD_PARTY_NOTICES.md。</p><p style={LEGAL_GAP}>如有任何疑问，欢迎随时通过「{contact}」与我们联系。</p></div>],
      ]}
    />
  );
}
