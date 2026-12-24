import { request, type AiJob, type AiQuota, type ChatQuota } from "../../account/api";
import type { AiRecipePayload } from "../../vfx/recipes";

/* AI 改图、翻译、拆图层的接口（接口约定见后端 apps/server 的 AI 说明）。图片一律是 data URL 字符串。 */

export type EditTask = "reskin" | "matting" | "upscale" | "recolor" | "button_state";
export type MattingMode = "general" | "hair" | "glow";
export type ButtonState = "pressed" | "hover" | "disabled";

export type EditParams =
  | { task: "reskin"; style: string; note?: string }
  | { task: "matting"; mode: MattingMode }
  | { task: "upscale"; scale: 2 }
  | { task: "recolor"; color: string }
  | { task: "button_state"; state: ButtonState };

type Created = { job: AiJob; quota: AiQuota };

/** 以图改图（换皮、抠图、放大、换色、按钮状态）。错误：400 长宽比不支持、402 点数不足、429、503，消息由服务器给出。 */
export function createAiEdit(params: EditParams, image: string, refs?: string[], maskOnly = false): Promise<Created> {
  const { task, ...rest } = params;
  // 旧服务无法识别 matting_mask，避免静默降级。
  return request<Created>("POST", "/api/ai/edits", { task: maskOnly && task === "matting" ? "matting_mask" : task, image, ...(refs && refs.length > 0 ? { refs } : {}), params: rest });
}

/** 翻译。texts：节点 id → 原文；每个语言的结果在 job.result[语言][节点 id]。 */
export function createAiTranslate(texts: Record<string, string>, langs: string[], context?: string): Promise<Created> {
  return request<Created>("POST", "/api/ai/translate", { texts, langs, ...(context ? { context } : {}) });
}

export type LayerPart = "button" | "text" | "icon" | "panel" | "background" | "avatar" | "decor";
export type LayerItem = { name: string; type: string; /** [ymin, xmin, ymax, xmax]，归一化到 0..1000 */ box: [number, number, number, number] };

/** 拆图层。结果在 job.result.items。 */
export function createAiLayers(image: string, parts?: LayerPart[]): Promise<Created> {
  return request<Created>("POST", "/api/ai/layers", { image, ...(parts && parts.length > 0 ? { parts } : {}) });
}

export type AudioType = "sfx" | "voice" | "music";
/** 声音请求：音效 / 音乐传描述和时长，配音传文本和声音 id。 */
export type AudioRequest =
  | { type: "sfx"; prompt: string; durationSec: number }
  | { type: "voice"; text: string; voiceId: string }
  | { type: "music"; prompt: string; durationSec: number };
export type AiVoice = { id: string; name: string; gender: string | null; description: string | null; language: string | null };

/** 声音（音效、配音、音乐）。结果是 MP3，用 aiAudioUrl(job.id) 取。错误：400 参数、402 点数不足、429、503（含音乐未开通），消息由服务器给出。 */
export function createAiAudio(body: AudioRequest): Promise<Created> {
  return request<Created>("POST", "/api/ai/audio", body);
}

/** 配音可选的声音列表（服务端缓存 1 小时；取不到时 503）。 */
export const fetchAiVoices = () => request<{ voices: AiVoice[] }>("GET", "/api/ai/voices");

/** 生成像素技能特效 + 不可变干声 AI 配方（复用服务端对话模型与对话条数额度）。 */
export const createAiSkillRecipe = (skillName: string, style?: string) =>
  request<{ recipe: AiRecipePayload; chat: ChatQuota }>("POST", "/api/ai/skill-recipe", {
    skillName,
    ...(style?.trim() ? { style: style.trim() } : {}),
  });

/** 接口约定里翻译支持的语言（固定列表）。 */
export const TRANSLATE_LANGS = ["English", "日本語", "한국어", "繁體中文", "Español", "Français", "Deutsch", "Português", "Русский", "ไทย", "Tiếng Việt", "Bahasa Indonesia", "Türkçe", "العربية"];
export const MAX_TRANSLATE_LANGS = 8;

export const LAYER_PARTS: Array<{ id: LayerPart; label: string }> = [
  { id: "button", label: "按钮" },
  { id: "text", label: "文字" },
  { id: "icon", label: "图标" },
  { id: "panel", label: "面板" },
  { id: "background", label: "背景" },
  { id: "avatar", label: "头像" },
  { id: "decor", label: "装饰" },
];

/** 把任务里的 result 当成拆图层的结果读出来（读不出来返回空数组）。 */
export function readLayerItems(result: unknown): LayerItem[] {
  const items = (result as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: LayerItem[] = [];
  for (const raw of items) {
    const item = raw as Partial<LayerItem> | null;
    const box = item?.box;
    if (!item || typeof item.name !== "string" || !Array.isArray(box) || box.length !== 4 || !box.every((value) => typeof value === "number" && Number.isFinite(value))) continue;
    const [ymin, xmin, ymax, xmax] = box as [number, number, number, number];
    if (ymin < 0 || xmin < 0 || ymax > 1000 || xmax > 1000 || ymax <= ymin || xmax <= xmin) continue;
    out.push({ name: item.name, type: typeof item.type === "string" ? item.type : "decor", box: [ymin, xmin, ymax, xmax] });
  }
  return out;
}

/** 把任务里的 result 当成翻译结果读出来：语言 → 节点 id → 译文。 */
export function readTranslations(result: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!result || typeof result !== "object") return out;
  for (const [lang, texts] of Object.entries(result as Record<string, unknown>)) {
    if (!texts || typeof texts !== "object") continue;
    const table: Record<string, string> = {};
    for (const [id, text] of Object.entries(texts as Record<string, unknown>)) if (typeof text === "string") table[id] = text;
    out[lang] = table;
  }
  return out;
}
