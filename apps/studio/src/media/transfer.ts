import { aiAudioUrl, aiImageUrl, aiMediaUrl, fetchAiResult, isSigningOut, peekUserId, type AiJob, type MediaKind } from "../account/api";

export function mediaKind(job: AiJob): MediaKind | undefined {
  if (job.kind === "model" || job.kind === "video" || job.kind === "vector") return job.kind;
  if (job.kind === "audio" && job.task === "minimax-voice") return "voice";
  if (job.kind === "edit" && (job.task === "pixel" || job.task === "sprite" || job.task === "tileset")) return job.task;
  if (job.kind === "edit" && (job.task === "birefnet" || job.task === "bria")) return "matting";
  if (job.kind === "edit" && (job.task === "clarity" || job.task === "clarity-4x")) return "upscale";
  return undefined;
}

export async function readMediaFile(job: AiJob, owner: number, signal: AbortSignal) {
  const kind = mediaKind(job);
  const current = () => !signal.aborted && !isSigningOut() && owner === peekUserId();
  if (!kind || !current() || job.status !== "done" || job.imageExpired) throw new Error("当前结果不可用，请刷新任务记录。");
  const image = job.media === "image";
  const response = await fetchAiResult(image ? aiImageUrl(job.id) : kind === "voice" ? aiAudioUrl(job.id) : aiMediaUrl(job.id), signal);
  if (!response.ok) throw new Error("暂时无法获取结果，文件可能已过期。");
  const blob = await response.blob();
  if (!current()) throw new Error("当前账号已变更，请重新打开任务。");
  const [ext, mime] = image ? ["png", "image/png"] : kind === "voice" ? ["mp3", "audio/mpeg"]
    : kind === "vector" ? ["svg", "image/svg+xml"] : job.task === "tripo-fbx" ? ["fbx", "application/octet-stream"]
    : kind === "model" ? ["glb", "model/gltf-binary"] : ["mp4", "video/mp4"];
  if (!blob.size || blob.type !== mime) throw new Error("文件格式异常，请重新读取。");
  return new File([blob], (job.task ?? kind) + "-" + job.id.slice(-8) + "." + ext, { type: mime });
}

// /game opens a separate WebAssembly document. Keep only a short-lived,
// account-specific task reference in this tab. The destination asks the
// server for the owned result again and lets the user confirm the import.
function key(owner: number, kind: MediaKind) { return "ac.media.pending." + owner + "." + kind; }

export function passMedia(owner: number, kind: MediaKind, jobId: string) {
  if (isSigningOut() || peekUserId() !== owner) throw new Error("请重新确认登录状态。");
  try {
    sessionStorage.setItem(key(owner, kind), JSON.stringify({ id: jobId, time: Date.now() }));
  } catch {
    throw new Error("浏览器禁止临时存储。请先下载文件，再在工坊内导入。");
  }
}

export function takeMedia(owner: number, kind: MediaKind): string | undefined {
  try {
    const id = key(owner, kind), value = sessionStorage.getItem(id);
    if (!value) return;
    sessionStorage.removeItem(id);
    const pending = JSON.parse(value);
    const elapsed = Date.now() - pending.time;
    if (elapsed >= 0 && elapsed < 180000 && typeof pending.id === "string" && /^aj_[a-f0-9]{24}$/.test(pending.id))
      return pending.id;
  } catch { /* The normal file picker and account job history remain available. */ }
}
