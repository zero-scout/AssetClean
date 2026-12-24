import type { StudioAudio, StudioProject } from "../../model";
import type { Notice } from "../../ui/chrome";

/** 翻译预览：画布上的文本节点显示这种语言的译文（只影响画面，不改原文，也不进导出） */
export type TranslatePreview = { lang: string; fit: boolean } | null;

/** 编辑器交给各个 AI 工具面板的东西。 */
export type AiContext = {
  project: StudioProject;
  /** 画布上选中的节点 id（最后一个是最后选的） */
  selection: string[];
  /** 改项目：一次调用 = 一个撤销步骤。update 必须是纯函数（拿到当前项目、返回新项目）。 */
  commit: (update: (project: StudioProject) => StudioProject) => void;
  /** 远程动作完成时，仅允许写回仍打开的那个项目版本。 */
  commitCanvas?: (base: StudioProject, next: StudioProject) => boolean;
  /** 把图片作为新图片节点放在画布中间（编辑器现有的“添加图片”） */
  addImages: (files: File[]) => void;
  /** 把声音文件放入项目资源列表（支持试听、随项目备份与云端同步） */
  addAudio: (file: File, meta?: { name?: string; kind?: StudioAudio["kind"]; durationSec?: number }) => void;
  select: (ids: string[]) => void;
  notify: (notice: Notice) => void;
  preview: TranslatePreview;
  setPreview: (preview: TranslatePreview) => void;
  /** 打开工具箱中的序列帧工坊（默认切到「视频拆帧」页签，供 AI 视频反推向导闭环跳转） */
  openFramesStudio?: () => void;
  /** 从对话预填整套换皮面板，提交仍由用户在面板中确认。 */
  openReskin?: (style: string) => void;
  reskinStyle?: string;
  /** 生成画板或大范围调整后，自动缩放视口以居中完整展示 */
  fitBounds?: (bounds: { x: number; y: number; width: number; height: number }) => void;
};
