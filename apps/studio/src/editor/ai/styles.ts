/** AI 生图、换皮共用的风格下拉。“跟项目一致”不往提示词里加任何描述。 */
export const STYLES = ["跟项目一致", "Q 版卡通", "国风", "赛博朋克", "像素", "暗黑写实", "清新休闲"];

/** 风格名对应的描述（不重复风格名本身）。 */
export const STYLE_DETAIL: Readonly<Record<string, string>> = {
  "Q 版卡通": "圆润的粗描边，饱和明快的配色",
  "国风": "传统纹样与金红配色，笔触细腻",
  "赛博朋克": "霓虹青紫配色，金属质感与发光边缘",
  "像素": "清晰的像素点阵，有限的调色板",
  "暗黑写实": "低饱和配色，金属与石质质感，强对比光影",
  "清新休闲": "明亮柔和的色彩，简洁圆润的造型",
};

/** 生图：拼在提示词末尾的风格描述（“跟项目一致”或不认识的风格返回空）。 */
export function styleSuffix(style: string): string {
  const detail = STYLE_DETAIL[style];
  return detail ? `，${style}风格，${detail}` : "";
}

/** 换皮：发给服务器的风格描述（最多 200 字），如“国风：传统纹样与金红配色，笔触细腻”。 */
export function styleParam(style: string): string {
  const detail = STYLE_DETAIL[style];
  return (detail ? `${style}：${detail}` : style).slice(0, 200);
}
