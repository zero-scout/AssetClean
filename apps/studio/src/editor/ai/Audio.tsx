import { useEffect, useMemo, useState } from "react";
import { aiAudioUrl, fetchAiResult, type AiJob, type AiQuota } from "../../account/api";
import { Icon } from "../../ui/Icon";
import { relativeTime } from "../../workbench/time";
import { createAiAudio, fetchAiVoices, type AiVoice, type AudioRequest, type AudioType } from "./client";
import { codePoints, hasAudio, isAudio, jobTag, statusText } from "./common";
import type { AiContext } from "./context";
import { useAiJobs, useAiRun, type RunView } from "./jobs";
import { loadPresets, VOICE_PRESETS_KEY } from "../../tools/presets";
import { AiFoot, costLabel, FailCard, nameFromPrompt, useReveal, WorkingCard } from "./ui";
import "./audio.css";

/* ==========================================================================
   AI 声音：音效、配音、音乐。只在已登录且服务端配置了声音（quota.features.audio）时渲染，按需加载。
   提交 → 轮询 → 在线试听（<audio> 取同源的 MP3）→ 下载 MP3。当前编辑器的资源只支持图片，音频不能放进项目。
   音乐要服务端开通（quota.features.music），没开通时这一段禁用。
   ========================================================================== */

const MAX_SFX = 300;
const MAX_VOICE = 1000;
const MAX_MUSIC = 500;
const SFX_SECONDS = [1, 2, 3, 5, 10];
const MUSIC_SECONDS = [10, 30, 60, 120];
const LEGAL = "内容会发送至本站配置的声音服务，提交前请确认处理方和保留规则";

type Meta = { req: AudioRequest; type: AudioType };

const TYPE_LABEL: Record<AudioType, string> = { sfx: "音效", voice: "配音", music: "音乐" };

/** 这一次要消耗的点数：按单价向上取整（音效每 3 秒、配音每 60 字、音乐每 30 秒）。老后端没有单价时用默认值 1 / 1 / 5。 */
export function audioPoints(quota: AiQuota, type: AudioType, amount: number): number {
  const costs = quota.costs;
  if (type === "sfx") return Math.max(1, Math.ceil(amount / 3)) * (costs?.sfxPer3s ?? 1);
  if (type === "voice") return Math.max(1, Math.ceil(amount / 60)) * (costs?.voicePer60Chars ?? 1);
  return Math.max(1, Math.ceil(amount / 30)) * (costs?.musicPer30s ?? 5);
}

const GENDER: Record<string, string> = { female: "女声", male: "男声", neutral: "中性" };

function voiceLabel(voice: AiVoice): string {
  const gender = voice.gender ? GENDER[voice.gender.toLowerCase()] ?? voice.gender : null;
  return [voice.name, gender, voice.description].filter(Boolean).join(" · ");
}

const clamp = (value: string, max: number) => (codePoints(value) > max ? Array.from(value).slice(0, max).join("") : value);

function durationText(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  return seconds < 10 ? `${seconds.toFixed(1)} 秒` : `${Math.round(seconds)} 秒`;
}

export default function Audio({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const musicOn = quota.features?.music === true;
  const voiceOn = quota.features?.voice !== false;
  const [type, setType] = useState<AudioType>("sfx");
  const [sfxPrompt, setSfxPrompt] = useState("");
  const [sfxSeconds, setSfxSeconds] = useState(3);
  const [voiceText, setVoiceText] = useState("");
  const [voiceId, setVoiceId] = useState("");
  const [musicPrompt, setMusicPrompt] = useState("");
  const [musicSeconds, setMusicSeconds] = useState(30);
  const [voices, setVoices] = useState<{ state: "loading" | "ok" | "fail"; list: AiVoice[] }>({ state: "loading", list: [] });
  const [again, setAgain] = useState(false);
  const api = useAiJobs(userId);
  const voicePresets = loadPresets(VOICE_PRESETS_KEY);
  const [appliedVoiceNote, setAppliedVoiceNote] = useState<string>("");
  const run = useAiRun<Meta>({ userId, storeKey: "ai-audio", scope: ctx.project.root.id, api, submit: (item) => createAiAudio(item.meta.req) });
  const resultRef = useReveal<HTMLDivElement>(run.busy);

  // 声音列表：进入面板时取一次（服务端有缓存）；失败时可点“重新加载”再试
  const [voiceAttempt, setVoiceAttempt] = useState(0);
  useEffect(() => {
    if (!voiceOn) return;
    let alive = true;
    fetchAiVoices().then(
      ({ voices: list }) => {
        if (!alive) return;
        const clean = Array.isArray(list) ? list.filter((item) => item && typeof item.id === "string" && typeof item.name === "string") : [];
        setVoices({ state: clean.length > 0 ? "ok" : "fail", list: clean });
        setVoiceId((current) => (clean.some((item) => item.id === current) ? current : clean[0]?.id ?? ""));
      },
      () => {
        if (alive) setVoices({ state: "fail", list: [] });
      },
    );
    return () => {
      alive = false;
    };
  }, [voiceAttempt, voiceOn]);

  const voiceUsed = codePoints(voiceText.trim());
  const points = useMemo(
    () => (type === "sfx" ? audioPoints(quota, "sfx", sfxSeconds) : type === "voice" ? audioPoints(quota, "voice", voiceUsed) : audioPoints(quota, "music", musicSeconds)),
    [quota, type, sfxSeconds, voiceUsed, musicSeconds],
  );

  const request = (): AudioRequest | null => {
    if (type === "sfx") return sfxPrompt.trim() ? { type, prompt: sfxPrompt.trim(), durationSec: sfxSeconds } : null;
    if (type === "voice") return voiceText.trim() && voiceId && voices.state === "ok" ? { type, text: voiceText.trim(), voiceId } : null;
    return musicOn && musicPrompt.trim() ? { type, prompt: musicPrompt.trim(), durationSec: musicSeconds } : null;
  };
  const ready = request();
  const current = run.items[0] as RunView<Meta> | undefined;

  const begin = (req: AudioRequest) => {
    setAgain(false);
    run.start([{ key: `${Date.now()}`, meta: { req, type: req.type } }]);
  };
  const regenerate = () => {
    if (current) begin(current.meta.req);
  };
  const regenPoints = current ? audioPoints(quota, current.meta.type, current.meta.req.type === "voice" ? codePoints(current.meta.req.text) : current.meta.req.durationSec) : 0;

  return (
    <>
      <div className="aigc-body aig-body">
        <p className="tool-lead">制作游戏音频，试听后下载。{musicOn ? "" : "音乐暂未开通。"}</p>
        <div className="aig-stack">
          <div className="fld">
            <span className="fld-label">类型</span>
            <div className="segmented" role="group" aria-label="类型">
              {(["sfx", "voice", "music"] as const).map((item) => {
                const disabled = (item === "music" && !musicOn) || (item === "voice" && !voiceOn);
                return (
                  <button key={item} className={type === item ? "on" : ""} disabled={disabled} title={disabled ? "暂未开通" : undefined} onClick={() => { setType(item); setAgain(false); }}>
                    {TYPE_LABEL[item]}{disabled ? "（暂未开通）" : ""}
                  </button>
                );
              })}
            </div>
          </div>

          {type === "sfx" && (
            <>
              <label className="fld">
                <span className="fld-label">描述<small>{codePoints(sfxPrompt)} / {MAX_SFX}</small></span>
                <textarea className="text-input" rows={3} placeholder="比如：清脆的金币掉落声，短一点" value={sfxPrompt} onChange={(event) => setSfxPrompt(clamp(event.target.value, MAX_SFX))} />
              </label>
              <div className="fld">
                <span className="fld-label">时长</span>
                <div className="segmented" role="group" aria-label="时长">
                  {SFX_SECONDS.map((item) => <button key={item} className={sfxSeconds === item ? "on" : ""} onClick={() => setSfxSeconds(item)}>{item} 秒</button>)}
                </div>
              </div>
              {voicePresets.length > 0 && (
                <div className="fld">
                  <span className="fld-label">我的音色预设</span>
                  <div className="aig-preset-bar">
                    {voicePresets.map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        className="aig-preset-chip"
                        title={preset.desc ? `${preset.tag}：${preset.desc}` : preset.tag}
                        onClick={() => {
                          const detail = [preset.tag, preset.desc.trim()].filter(Boolean).join("，");
                          if (detail && !sfxPrompt.includes(detail)) {
                            const next = sfxPrompt.trim() ? `${sfxPrompt.trim()}，${detail}` : detail;
                            setSfxPrompt(clamp(next, MAX_SFX));
                          }
                        }}
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {type === "voice" && (
            <>
              <label className="fld">
                <span className="fld-label">文本<small>{voiceUsed} / {MAX_VOICE} · 约 {points} 点</small></span>
                <textarea className="text-input" rows={4} placeholder="比如：欢迎回来，今天的签到奖励已经准备好了。" value={voiceText} onChange={(event) => setVoiceText(clamp(event.target.value, MAX_VOICE))} />
              </label>
              <label className="fld">
                <span className="fld-label">声音</span>
                <div className="aig-select-row">
                  <select className="select" value={voiceId} disabled={voices.state !== "ok"} onChange={(event) => setVoiceId(event.target.value)}>
                    {voices.state === "ok"
                      ? voices.list.map((voice) => <option key={voice.id} value={voice.id}>{voiceLabel(voice)}</option>)
                      : <option value="">{voices.state === "loading" ? "正在读取声音列表…" : "声音列表暂时不可用"}</option>}
                  </select>
                  {voices.state === "fail" && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setVoices({ state: "loading", list: [] }); setVoiceAttempt((n) => n + 1); }}>重新加载</button>
                  )}
                </div>
                {voices.state === "fail" && <small className="aig-fineprint">暂时取不到声音列表，请点“重新加载”或稍后再试。</small>}
              </label>
              {voicePresets.length > 0 && (
                <div className="fld">
                  <span className="fld-label">我的音色预设{appliedVoiceNote && <small>{appliedVoiceNote}</small>}</span>
                  <div className="aig-preset-bar">
                    {voicePresets.map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        className="aig-preset-chip"
                        title={preset.desc ? `${preset.tag}：${preset.desc}` : preset.tag}
                        onClick={() => {
                          const wantGender = preset.tag === "少女" ? "female" : preset.tag === "大叔" ? "male" : "";
                          const hit = voices.list.find(
                            (v) =>
                              v.name.includes(preset.tag) ||
                              (v.description ?? "").includes(preset.tag) ||
                              (wantGender && v.gender?.toLowerCase() === wantGender),
                          );
                          if (hit) setVoiceId(hit.id);
                          if (!voiceText.trim() && preset.desc.trim()) setVoiceText(clamp(preset.desc.trim(), MAX_VOICE));
                          setAppliedVoiceNote(`${preset.name}（${preset.tag}）`);
                        }}
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {type === "music" && musicOn && (
            <>
              <label className="fld">
                <span className="fld-label">描述<small>{codePoints(musicPrompt)} / {MAX_MUSIC}</small></span>
                <textarea className="text-input" rows={3} placeholder="比如：轻快的像素风大厅背景音乐，循环感强" value={musicPrompt} onChange={(event) => setMusicPrompt(clamp(event.target.value, MAX_MUSIC))} />
              </label>
              <div className="fld">
                <span className="fld-label">时长</span>
                <div className="segmented" role="group" aria-label="时长">
                  {MUSIC_SECONDS.map((item) => <button key={item} className={musicSeconds === item ? "on" : ""} onClick={() => setMusicSeconds(item)}>{item} 秒</button>)}
                </div>
              </div>
            </>
          )}

          <p className="aig-info">生成后可在线试听、放进项目“资源 › 声音”或下载 MP3。</p>

          {current && (
            <div className="aig-stack" ref={resultRef}>
              <AudioResult view={current} api={api} onAdd={ctx.addAudio} onRetry={() => run.retry(current.key)} onAgain={() => setAgain(true)} />
              {again && current.phase === "done" && (
                <div className="aig-confirm" role="group" aria-label="确认重新生成">
                  <span>重新生成会再消耗 {regenPoints} 点，上一条结果保留在最近任务里。</span>
                  <button className="btn btn-primary btn-sm" disabled={run.busy || quota.available < regenPoints} title={quota.available < regenPoints ? "点数不足" : undefined} onClick={regenerate}>确认生成</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setAgain(false)}>取消</button>
                </div>
              )}
            </div>
          )}
        </div>
        <AudioHistory jobs={api.jobs} onAdd={ctx.addAudio} />
      </div>
      <AiFoot
        quota={quota}
        points={points}
        legal={LEGAL}
        action={
          <button className="btn btn-primary btn-sm" disabled={!ready || run.busy} onClick={() => ready && begin(ready)}>
            <Icon name="play" size={14} />{run.busy ? "生成中…" : costLabel("生成", points)}
          </button>
        }
      />
    </>
  );
}

function AudioPlayer({ job, preload = "none" }: { job: AiJob; preload?: "none" | "metadata" }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="aig-fineprint">音频暂时无法播放，可以稍后重试或直接下载。</p>;
  return <audio className="aig-player" controls preload={preload} src={aiAudioUrl(job.id)} onError={() => setFailed(true)} />;
}

function AddAudioButton({ url, name, kind, durationSec, primary, onAdd }: {
  url: string;
  name: string;
  kind: AudioType;
  durationSec?: number | null;
  primary?: boolean;
  onAdd: AiContext["addAudio"];
}) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "err">("idle");
  const [errMsg, setErrMsg] = useState<string>();
  const add = async () => {
    setState("busy");
    setErrMsg(undefined);
    try {
      const response = await fetchAiResult(url);
      if (!response.ok) throw new Error("读取音频失败，请稍后重试");
      const blob = await response.blob();
      const stem = nameFromPrompt(name, TYPE_LABEL[kind]);
      const file = new File([blob], `${stem}.mp3`, { type: blob.type || "audio/mpeg" });
      onAdd(file, { name: stem, kind, ...(typeof durationSec === "number" ? { durationSec } : {}) });
      setState("done");
    } catch (problem) {
      setState("err");
      setErrMsg(problem instanceof Error ? problem.message : "放入项目失败");
    }
  };
  return (
    <>
      <button type="button" className={`btn ${primary ? "btn-primary" : "btn-ghost"} btn-sm`} disabled={state === "busy"} onClick={() => void add()}>
        <Icon name={state === "done" ? "check" : "plus"} size={14} />
        {state === "busy" ? "放入中…" : state === "done" ? "已放入项目" : "放进项目"}
      </button>
      {state === "err" && errMsg && <span className="aig-fineprint err">{errMsg}</span>}
    </>
  );
}

function AudioResult({ view, api, onAdd, onRetry, onAgain }: { view: RunView<Meta>; api: ReturnType<typeof useAiJobs>; onAdd: AiContext["addAudio"]; onRetry: () => void; onAgain: () => void }) {
  const label = TYPE_LABEL[view.meta.type];
  if (view.phase === "failed") return <FailCard title={`${label}没有成功`} message={view.message ?? "服务暂时没能完成这个任务。"} onRetry={onRetry} />;
  if (view.phase !== "done" || !view.job) {
    return <WorkingCard title="正在生成，通常需要几秒钟" detail="可以先关闭面板，完成后再打开就能看到结果。" slow={view.slow} onWait={() => view.job && api.extend(view.job.id)} />;
  }
  const job = view.job;
  if (!hasAudio(job)) return <p className="aig-info">音频已过期，需要的话可以重新生成。</p>;
  const seconds = durationText(job.durationSec ?? (view.meta.req.type === "voice" ? null : view.meta.req.durationSec));
  const rawName = view.meta.req.type === "voice" ? view.meta.req.text : view.meta.req.prompt;
  return (
    <div className="aig-card">
      <div className="aig-state"><Icon name="check" size={14} />{label}已生成</div>
      <AudioPlayer job={job} preload="metadata" />
      <span className="muted">{seconds ? `时长 ${seconds} · ` : ""}MP3 · 消耗 {job.cost ?? 0} 点 · {relativeTime(job.finishedAt ?? job.createdAt)}</span>
      <div className="aig-actions">
        <AddAudioButton url={aiAudioUrl(job.id)} name={rawName} kind={view.meta.type} durationSec={job.durationSec ?? (view.meta.req.type === "voice" ? null : view.meta.req.durationSec)} primary onAdd={onAdd} />
        <a className="btn btn-ghost btn-sm" href={aiAudioUrl(job.id)} download={`${nameFromPrompt(rawName, label)}.mp3`}><Icon name="download" size={14} />下载 MP3</a>
        <button className="btn btn-ghost btn-sm" onClick={onAgain}><Icon name="reset" size={14} />重新生成</button>
      </div>
    </div>
  );
}

/** 最近的音频任务：带类型标签和播放器；过期的写明已过期。 */
function AudioHistory({ jobs, onAdd }: { jobs: AiJob[]; onAdd: AiContext["addAudio"] }) {
  const recent = useMemo(() => jobs.filter(isAudio).slice(0, 10), [jobs]);
  if (recent.length === 0) return null;
  return (
    <section className="aig-recent" aria-label="最近任务">
      <span className="fld-label">最近任务<small>音频请及时保存</small></span>
      <ul className="aig-audio-list">
        {recent.map((job) => {
          const kind: AudioType = job.task === "voice" || job.task === "music" ? job.task : "sfx";
          return (
            <li key={job.id}>
              <span className="aig-recent-text">
                <strong><em className="aig-tag">{jobTag(job)}</em>{job.prompt}</strong>
                <small>{statusText(job)}{durationText(job.durationSec) ? ` · ${durationText(job.durationSec)}` : ""} · {relativeTime(job.createdAt)}</small>
              </span>
              {hasAudio(job) ? (
                <>
                  <AudioPlayer job={job} preload="metadata" />
                  <div className="aig-actions">
                    <AddAudioButton url={aiAudioUrl(job.id)} name={job.prompt} kind={kind} durationSec={job.durationSec} onAdd={onAdd} />
                    <a className="btn btn-ghost btn-sm" href={aiAudioUrl(job.id)} download={`${nameFromPrompt(job.prompt, jobTag(job))}.mp3`}><Icon name="download" size={14} />下载 MP3</a>
                  </div>
                </>
              ) : job.status === "done" ? (
                <span className="aig-fineprint">音频已过期</span>
              ) : job.status === "failed" ? (
                <span className="aig-fineprint err">{job.error || "没有成功"}（请核对任务记录和额度）</span>
              ) : (
                <span className="aig-fineprint"><span className="spinner tiny" /> {statusText(job)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
