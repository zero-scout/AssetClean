import type { Deps, Route } from "./types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export type Feature = "generate" | "edit" | "matting" | "layers" | "translate" | "upscale" | "chat" | "audio" | "music";
export type Operation = "images" | "edits" | "layers" | "translate" | "audio" | "chat";
export type Allowance = { limit: number; used: number; remaining: number; resetsAt: number };
export type Costs = Record<"generate" | "edit" | "translate" | "layers" | "sfxPer3s" | "voicePer60Chars" | "musicPer30s", number>;
export type ComputeRequest = {
  userId: number;
  operation: Operation;
  data: Record<string, unknown>;
  idempotencyKey?: string;
  signal: AbortSignal;
};
export type Job = {
  id: string; status: "queued" | "running" | "done" | "failed"; kind: "generate" | "edit" | "translate" | "layers" | "audio";
  prompt: string; transparent: boolean; task?: string | null; error: string | null; createdAt: number; finishedAt: number | null;
  width: number | null; height: number | null; imageExpired: boolean; media: "image" | "audio" | "none";
  result?: unknown; cost?: number; durationSec?: number | null;
};
export type Voice = { id: string; name: string; gender: string | null; description: string | null; language: string | null };
export type ResultFile = { contentType: "image/png" | "image/jpeg" | "image/webp" | "audio/mpeg"; bytes: Uint8Array };

/** A trusted, operator-installed module. Lookups MUST be scoped to userId.
 * Implement per-job authorization, limits, persistence and deduplication in the adapter.
 * Treat data as untrusted input. Never follow client-supplied URLs or trust embedded identity fields. */
export interface ComputePlugin {
  apiVersion: 1;
  features: Partial<Record<Feature, boolean>>;
  allowance(userId: number): { monthly?: Allowance; chat?: Allowance; available?: number; cost?: number; costs?: Partial<Costs> };
  submit(input: ComputeRequest): Promise<{ job: Job } | { reply: string; actions?: unknown[] }>;
  list?(userId: number, limit: number): Promise<Job[]>;
  get?(userId: number, id: string): Promise<Job | null>;
  voices?(userId: number): Promise<Voice[]>;
  file?(userId: number, id: string, kind: "image" | "audio"): Promise<ResultFile | null>;
  forget(userId: number): Promise<void>;
  close?(): Promise<void>;
}

const empty = { limit: 0, used: 0, remaining: 0, resetsAt: 0 };

function publicAllowance(value?: Allowance): Allowance {
  const { limit, used, remaining, resetsAt } = value ?? empty;
  return { limit, used, remaining, resetsAt };
}
export function createCompute(plugin?: ComputePlugin) {
  if (plugin && (plugin.apiVersion !== 1 || typeof plugin.submit !== "function" || typeof plugin.allowance !== "function" || typeof plugin.forget !== "function"))
    throw new Error("Invalid AssetClean compute plugin");
  const f = plugin?.features;
  const features = {
    generate: f?.generate === true, edit: f?.edit === true, matting: f?.matting === true,
    upscale: f?.edit === true && f.upscale === true, chat: f?.chat === true,
    layers: f?.layers === true, translate: f?.translate === true, audio: f?.audio === true,
    voice: f?.audio === true && typeof plugin?.voices === "function",
    music: f?.audio === true && f.music === true, vfxForge: false, videoPrompt: false,
  };
  const enabled = features.generate || features.edit || features.matting || features.layers || features.translate;
  if ((enabled || features.audio) && (!plugin?.get || !plugin.list || !plugin.file))
    throw new Error("Asset adapters require list, get and file methods");
  function quota(userId: number) {
    const info = plugin?.allowance(userId);
    const price = (key: keyof Costs) => {
      const value = info?.costs?.[key] ?? info?.cost ?? 0;
      if (!Number.isSafeInteger(value) || value < 0) throw new HttpError(502,"任务点数配置无效");
      return value;
    };
    const costs = {
      generate:price("generate"), edit:price("edit"), layers:price("layers"), translate:price("translate"),
      sfxPer3s:price("sfxPer3s"), voicePer60Chars:price("voicePer60Chars"), musicPer30s:price("musicPer30s"),
    };
    return {
      enabled, features, mediaModels: [], size: "1024x1024", cost: costs.generate, costs,
      monthly: publicAllowance(info?.monthly), purchased: 0, available: info?.available ?? 0,
      budget: { exhausted: false }, chat: { ...publicAllowance(info?.chat), enabled: features.chat },
    };
  }
  return { features, quota, plugin, forget: (id: number) => plugin?.forget(id), close: () => plugin?.close?.() };
}
export type Compute = ReturnType<typeof createCompute>;

const operations: Record<Operation,Feature> = {
  images: "generate", edits: "edit", layers: "layers", translate: "translate", audio: "audio", chat: "chat",
};
const images = new Set(["image/png","image/jpeg","image/webp"]);
const kinds = { images: "generate", edits: "edit", translate: "translate", layers: "layers", audio: "audio" } as const;

function checked(job: Job): Job {
  if (!job || !/^aj_[a-f0-9]{24}$/.test(job.id) || !["queued","running","done","failed"].includes(job.status)
    || !Object.values(kinds).includes(job.kind) || typeof job.prompt !== "string" || !Number.isSafeInteger(job.createdAt)
    || job.media !== (job.kind==="audio" ? "audio" : job.kind==="edit" || job.kind==="generate" ? "image" : "none"))
    throw new HttpError(502, "算力服务返回了无效的任务");
  const {id,status,kind,prompt,transparent,task,error,createdAt,finishedAt,width,height,imageExpired,media,cost,durationSec}=job;
  return {id,status,kind,prompt,transparent,task:task==="matting_mask"?"matting":task,error,createdAt,finishedAt,
    width,height,imageExpired,media,cost,durationSec,
    ...(kind==="translate" || kind==="layers" ? {result:job.result} : {})};
}

function capability(operation: Operation, data: Record<string, unknown>): Feature {
  if (operation==="edits") {
    if (data.task==="matting" || data.task==="matting_mask") return "matting";
    if (data.task==="upscale") return "upscale";
    if (data.task!=="reskin" && data.task!=="recolor" && data.task!=="button_state") throw new HttpError(400,"未知编辑任务");
  }
  if (operation==="audio") {
    if (data.type==="music") return "music";
    if (data.type!=="sfx" && data.type!=="voice") throw new HttpError(400,"未知声音任务");
  }
  return operations[operation];
}

export function computeRoutes(deps: Deps): Route[] {
  const { ai, limiter } = deps;
  return [
    { method: "GET", pattern: /^\/api\/ai\/quota$/, handler({req,res}) {
      sendJson(res, 200, ai.quota(deps.requireUser(req).id));
    } },
    { method: "GET", pattern: /^\/api\/ai\/jobs$/, async handler({req,res}) {
      const {id} = deps.requireUser(req);
      const limit = Math.min(100, Math.max(1, Number.parseInt(new URL(req.url!, "http://localhost").searchParams.get("limit") ?? "20",10) || 20));
      const jobs = await ai.plugin?.list?.(id,limit) ?? [];
      sendJson(res, 200, { jobs: jobs.slice(0,limit).map(checked) });
    } },
    { method: "GET", pattern: /^\/api\/ai\/voices$/, async handler({req,res}) {
      const user = deps.requireUser(req);
      const rows = ai.features.voice ? await ai.plugin!.voices!(user.id) : [];
      sendJson(res,200,{voices:rows.map(({id,name,gender,description,language})=>({id,name,gender,description,language}))});
    } },
    { method: "GET", pattern: /^\/api\/ai\/jobs\/(aj_[a-f0-9]{24})(?:\/(image|audio))?$/, async handler({req,res}, [key,kind]) {
      const {id} = deps.requireUser(req);
      const row = await ai.plugin?.get?.(id,key!);
      if (!row || row.id !== key) throw new HttpError(404,"找不到任务");
      const job = checked(row);
      if (!kind) return sendJson(res,200,{ job });
      if (job.status!=="done" || job.media!==kind || job.imageExpired) throw new HttpError(404,"找不到文件");
      const file = await ai.plugin?.file?.(id,key,kind as "image" | "audio");
      if (!file?.bytes?.length || (kind==="audio" ? file.contentType!=="audio/mpeg" : !images.has(file.contentType))) throw new HttpError(404,"找不到文件");
      if (job.kind==="edit" && job.task==="matting") {
        const raw=Buffer.from(file.bytes);
        if (file.contentType!=="image/png" || raw.length<24 || raw.subarray(0,8).toString("hex")!=="89504e470d0a1a0a" ||
          raw.toString("ascii",12,16)!=="IHDR" || raw.readUInt32BE(16)!==job.width || raw.readUInt32BE(20)!==job.height)
          throw new HttpError(502,"抠图结果必须是与原图等大的 PNG");
      }
      res.writeHead(200,{"Content-Type":file.contentType,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"});
      res.end(file.bytes);
    } },
    { method: "POST", pattern: /^\/api\/ai\/(images|edits|layers|translate|audio|media|chat)$/, async handler({req,res}, [name]) {
      const user=deps.requireUser(req);
      deps.requireVerified(user);
      if (name==="media") throw new HttpError(503,"本站没有配置媒体模型");
      const operation=name as Operation;
      const plugin=ai.plugin;
      if (!plugin) throw new HttpError(503,"此站点尚未接入算力服务，本地工具仍可使用。");
      if (!limiter.take("compute:"+user.id,20,60_000)) throw new HttpError(429,"请稍后再试");
      const data=await readJson(req,operation==="chat" ? 512*1024 : 16*1024*1024);
      const feature = capability(operation,data);
      if (!ai.features[feature] || (operation==="audio" && data.type==="voice" && !ai.features.voice)) throw new HttpError(503,"此站点未启用这项功能");
      const key=req.headers["idempotency-key"];
      if (key !== undefined && (typeof key!=="string" || !/^[a-zA-Z0-9_-]{16,96}$/.test(key))) throw new HttpError(400,"请求标识无效");
      const ctrl=new AbortController();
      res.once("close",()=>ctrl.abort());
      const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(120_000)]);
      try {
        const result=await plugin.submit({ userId:user.id, operation, data, idempotencyKey:key, signal });
        const quota=ai.quota(user.id);
        if ("reply" in result && operation==="chat" && typeof result.reply==="string") return sendJson(res,200,{ reply:result.reply, actions:result.actions, chat:quota.chat });
        if ("job" in result && operation!=="chat" && result.job.kind===kinds[operation]) {
          const job=checked(result.job);
          if (operation==="edits" && job.task!==(data.task==="matting_mask"?"matting":data.task)) throw new Error("Wrong task");
          return sendJson(res,202,{job,quota});
        }
        throw new Error("Unexpected adapter result");
      } catch {
        throw new HttpError(502,"算力服务没有返回可用结果，请检查任务记录");
      }
    } },
  ];
}
