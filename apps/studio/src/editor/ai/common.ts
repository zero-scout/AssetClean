import { ApiError, type AiJob, type AiQuota } from "../../account/api";

export const isActive = (job: AiJob) => job.status === "queued" || job.status === "running";
export const hasImage = (job: AiJob) => job.status === "done" && !job.imageExpired && (job.media === "image" || (job.media === undefined && (!job.kind || job.kind === "edit" || job.kind === "generate")));
/** 音频任务（配音、音效、音乐） */
export const isAudio = (job: AiJob) => job.kind === "audio" || job.media === "audio";
export const hasAudio = (job: AiJob) => job.status === "done" && !job.imageExpired && isAudio(job);

const STATUS_TEXT: Record<AiJob["status"], string> = { queued: "排队中", running: "生成中", done: "已完成", failed: "失败" };

export function statusText(job: AiJob): string {
  return job.status === "done" && job.imageExpired ? (isAudio(job) ? "音频已过期" : job.kind === "video" || job.kind === "model" ? "文件已过期" : "图片已过期") : STATUS_TEXT[job.status];
}

const TASK_TAG: Record<string, string> = { "minimax-voice": "配音", "clarity-4x": "高清放大", pixel: "像素画", tileset: "双地形", sprite: "像素动作", bria: "精细抠图", birefnet: "精细抠图", clarity: "高清放大", reskin: "换皮", matting: "抠图", upscale: "放大", recolor: "换色", button_state: "按钮状态", sfx: "音效", voice: "配音", music: "音乐" };

/** 任务类别的标签：生图、换皮、翻译、拆图层、抠图、放大、换色、按钮状态。 */
export function jobTag(job: AiJob): string {
  const kind = job.kind ?? "generate";
  if (kind === "vector") return "矢量图";
  if (kind === "model") return "3D 模型";
  if (kind === "video") return "图生视频";
  if (kind === "translate") return "翻译";
  if (kind === "layers") return "拆图层";
  if (kind === "edit") return TASK_TAG[job.task ?? ""] ?? "改图";
  if (kind === "audio") return TASK_TAG[job.task ?? ""] ?? "声音";
  return "生图";
}

export function codePoints(text: string): number {
  return Array.from(text).length;
}

export function problemText(problem: unknown, fallback: string): string {
  return problem instanceof ApiError || problem instanceof Error ? problem.message : fallback;
}

/** 把两份任务列表合并：以 id 为准，已经结束的状态不被更旧的快照盖回去；新的在前。 */
export function mergeJobs(current: AiJob[], incoming: AiJob[]): AiJob[] {
  const byId = new Map(current.map((job) => [job.id, job]));
  for (const job of incoming) {
    const old = byId.get(job.id);
    byId.set(job.id, old && !isActive(old) && isActive(job) ? old : job);
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export type CostKind = "generate" | "edit" | "layers" | "translate";

/** 一个任务多少点。老后端没有 costs 字段时，生图用 quota.cost，其余按 1 点。 */
export function costOf(quota: AiQuota, kind: CostKind): number {
  const value = quota.costs?.[kind];
  if (typeof value === "number" && value >= 0) return value;
  return kind === "generate" && typeof quota.cost === "number" ? quota.cost : 1;
}

/** 各工具在服务端是否开通。upscale 要图像能力和放大都开着；对话和声音不依赖图片点数的 enabled 开关，只看 features。 */
export function featureOn(quota: AiQuota, feature: "generate" | "edit" | "matting" | "layers" | "translate" | "upscale" | "audio" | "chat"): boolean {
  const features = quota.features;
  // 仅旧版服务与改图共用开关。专用模型停用时不得切到第三方重绘。
  if (feature === "matting") return features?.matting === undefined ? quota.enabled && features?.edit === true : features.matting === true;
  if (feature === "generate") return quota.enabled && features?.generate !== false;
  if (feature === "upscale") return quota.enabled && features?.edit === true && features.upscale === true;
  if (feature === "audio" || feature === "chat") return features?.[feature] === true;
  return quota.enabled && features?.[feature] === true;
}

export function costText(points: number, count = 1): string {
  return count > 1 ? `共 ${count} 张 · 消耗 ${points} 点` : `消耗 ${points} 点`;
}

export function failedCostText(cost?: number): string {
  if (typeof cost !== "number") return "请查看最近任务和剩余额度，再决定是否重试。";
  return cost === 0 ? "本次未扣点。" : `本次计入 ${cost} 点。`;
}
