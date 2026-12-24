import { useEffect, useMemo, useState, useRef, memo } from "react";
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Download,
  Flag,
  MessageSquare,
  Pause,
  Play,
  Repeat2,
  Route,
  Square,
  Upload,
} from "lucide-react";
import type { GameUsage } from "./bridge";
import type { Session } from "./session";
import { advice, fields, outcomes, reportLine } from "./play-review";
import {
  HZ,
  compareTrace,
  lastState,
  resultInfo,
  readRecording,
  MAX_RECORD_BYTES,
  type Marker,
  type PlayTrace,
  type Run,
} from "./playtrace";
import "./playtest.css";

const labels = {
  jump: "跳跃",
  land: "落地",
  collect: "收集",
  fall: "跌落",
  win: "通关",
  timeout: "超时",
  early: "提前到达终点",
};
const modes = { auto: "自动寻路", route: "指定输入", replay: "同路线复测", manual: "手动试玩" };
const seconds = (tick: number) => (tick / HZ).toFixed(3);
const point = ([x, , z]: number[]) => (-z).toFixed(3) + " " + x.toFixed(3);

function routePath(trace: PlayTrace) {
  let path = "";
  const stride = Math.max(1, Math.floor(trace.states.length / 900));
  for (let i = 0; i < trace.states.length; i++) {
    const state = trace.states[i];
    const start = !i || state.falls !== trace.states[i - 1].falls;
    if (start || i % stride === 0 || state.falls !== trace.states[i + 1]?.falls) {
      path += (start ? "M" : "L") + point(state.position);
    }
  }
  return path;
}

// Horizontal axis points forward (-Z). Never join a fall to the respawn location.
function projection(trace: PlayTrace, previous?: PlayTrace) {
  const objects = trace.doc.objects.filter((o) => !o.hidden && o.role !== "prop");
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  function include([x, , z]: number[], w = 0, h = 0) {
    left = Math.min(left, -z - w);
    right = Math.max(right, -z + w);
    top = Math.min(top, x - h);
    bottom = Math.max(bottom, x + h);
  }
  for (const o of objects) {
    const yaw = (o.rotation[1] * Math.PI) / 180,
      c = Math.abs(Math.cos(yaw)),
      s = Math.abs(Math.sin(yaw));
    include(o.position, (o.scale[2] * c + o.scale[0] * s) / 2, (o.scale[0] * c + o.scale[2] * s) / 2);
  }
  for (const t of [trace, previous]) if (t) for (const s of t.states) include(s.position);
  const unit = Math.max(0.02, (right - left) / 470, (bottom - top) / 195);
  const pad = unit * 18;
  return {
    objects,
    unit,
    viewBox: [left - pad, top - pad, right - left + 2 * pad, bottom - top + 2 * pad].join(" "),
    path: routePath(trace),
    before: previous ? routePath(previous) : undefined,
  };
}

const Plan = memo(function Plan({ map, trace }: { map: ReturnType<typeof projection>; trace: PlayTrace }) {
  const { unit, objects, path, before } = map;
  const r = unit * 5;
  return (
    <>
      {objects
        .filter((o) => o.role === "solid" || o.role === "dynamic")
        .sort((a, b) => a.position[1] - b.position[1])
        .map((o) => {
          const [w, h] = [o.scale[2], o.scale[0]];
          const round = ["ball", "cone", "cylinder"].includes(o.kind);
          return (
            <rect
              key={o.id}
              x={-w / 2}
              y={-h / 2}
              rx={round ? Math.min(w, h) / 2 : Math.min(r * 0.6, w / 6, h / 6)}
              width={w}
              height={h}
              transform={"translate(" + point(o.position) + ") rotate(" + -o.rotation[1] + ")"}
              fill={o.color}
              fillOpacity={o.scale[1] > 1.8 ? 0.45 : 0.2}
              stroke={o.color}
              strokeOpacity=".65"
              vectorEffect="non-scaling-stroke"
              strokeWidth="1"
            >
              <title>{o.name}</title>
            </rect>
          );
        })}
      <g fill="none" strokeLinejoin="round" strokeLinecap="round">
        {before && (
          <path
            vectorEffect="non-scaling-stroke"
            d={before}
            stroke="var(--g-muted)"
            strokeWidth="3"
            strokeDasharray="4 6"
          />
        )}
        <path d={path} stroke="var(--g-accent)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      </g>
      <g stroke="var(--g-sunk)" strokeWidth={unit * 1.6}>
        <circle transform={"translate(" + point(trace.states[0].position) + ")"} r={r} fill="var(--g-fg)">
          <title>起点</title>
        </circle>
        {objects
          .filter((o) => o.role === "pickup" || o.role === "goal")
          .map((o) => (
            <g key={o.id} transform={"translate(" + point(o.position) + ") scale(" + unit + ")"} strokeWidth={1.5}>
              <title>{o.name}</title>
              {o.role === "pickup" ? (
                <path d="M0 -7 6 0 0 7 -6 0Z" fill="var(--g-reward)" />
              ) : (
                <path d="M-1 1V-17H14L10 -12L14 -7H2V1Z" fill="var(--g-fg)" />
              )}
            </g>
          ))}
      </g>
      {trace.events
        .filter((e) => e.kind === "fall")
        .map((e) => (
          <path
            key={e.tick}
            transform={"translate(" + point(trace.states[e.tick - 1].position) + ") scale(" + unit + ")"}
            d="M-5 -5L5 5M5 -5L-5 5"
            stroke="var(--g-error)"
            strokeWidth={3}
          />
        ))}
    </>
  );
});

function Playback({
  trace,
  previous,
  lastGround,
}: {
  trace: PlayTrace;
  previous?: PlayTrace;
  lastGround?: number;
}) {
  const map = useMemo(() => projection(trace, previous), [trace, previous]);
  const change = useMemo(() => previous && compareTrace(previous, trace), [trace, previous]);
  const end = trace.states.length - 1;
  const [at, seek] = useState(end);
  const [playing, play] = useState(false);
  const tick = Math.min(at, end);
  const state = trace.states[tick];
  const base = previous?.states[tick];
  const support = trace.doc.objects.find((o) => o.id === state.support);
  const marks = useMemo(() => {
    const spots = trace.events.filter((e) => e.kind !== "land" && e.kind !== "jump");
    return spots.length ? spots : trace.events.filter((e) => e.kind === "jump" || e.kind === "land");
  }, [trace]);
  const go = (i: number) => {
    play(false);
    seek(Math.min(i, end));
  };
  useEffect(() => {
    play(false);
    seek(end);
  }, [trace, end]);
  useEffect(() => {
    if (!playing) return;
    const start = performance.now();
    const from = tick === end ? 0 : tick;
    let id = 0;
    function advance(time: number) {
      const next = from + Math.max(0, Math.floor(((time - start) * HZ) / 1000));
      seek(Math.min(next, end));
      if (next < end) id = requestAnimationFrame(advance);
      else play(false);
    }
    id = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(id);
    // Capture the starting tick exactly once per play action.
  }, [playing, trace, end]);
  const marker = (m: Marker, index: number) => (
    <button
      key={index}
      aria-pressed={tick === (m.kind === "fall" ? m.tick - 1 : m.tick)}
      onClick={() => go(m.kind === "fall" ? m.tick - 1 : m.tick)}
      title={(trace.doc.objects.find((o) => o.id === m.id)?.name || labels[m.kind]) + " · 第 " + m.tick + " 帧"}
      className={m.kind === "fall" || m.kind === "timeout" ? "incident" : ""}
    >
      {labels[m.kind]} {(m.tick / HZ).toFixed(2)}s
    </button>
  );
  return (
    <div className="gs-trace">
      <div className="gs-trace-plot">
        <svg role="img" aria-label="本次试玩俯视轨迹" viewBox={map.viewBox} className="gs-route-map">
          <Plan map={map} trace={trace} />
          {base && (
            <circle
              transform={"translate(" + point(base.position) + ")"}
              r={map.unit * 9}
              fill="none"
              stroke="var(--g-muted)"
              strokeWidth={map.unit * 1.8}
            />
          )}
          <g transform={"translate(" + point(state.position) + ") scale(" + map.unit + ")"}>
            <circle r="12" fill="var(--g-accent)" opacity=".2" />
            <circle r="6" fill="var(--g-accent)" stroke="var(--g-on-accent)" strokeWidth={2} />
          </g>
        </svg>
        <div className="gs-map-key">
          <span>● 角色</span>
          {state.total > 0 && <span>◆ 晶石</span>}
          {trace.doc.objects.some((o) => o.role === "goal" && !o.hidden) && (
            <span>
              <Flag /> 终点
            </span>
          )}
          {previous && <span>┄ 对照</span>}
        </div>
        <div className="gs-trace-controls">
          <button aria-label={playing ? "暂停回放" : "播放轨迹"} disabled={!end} onClick={() => play(!playing)}>
            {playing ? <Pause /> : <Play fill="currentColor" />}
          </button>
          <input
            type="range"
            min={0}
            step={1}
            value={tick}
            max={end}
            aria-label="回放位置"
            aria-valuetext={seconds(tick) + " 秒"}
            onChange={(e) => go(+e.target.value)}
          />
          <output>{seconds(tick)} s</output>
        </div>
      </div>
      <div className="gs-trace-position">
        <span title={support?.name}>
          {state.won
            ? "已到达终点"
            : state.timedOut
              ? "已超时"
              : state.grounded
                ? support?.name || "已落地"
                : "空中"}
        </span>
        <span>{state.position.map((v, i) => "XYZ"[i] + " " + v.toFixed(2)).join("  ")}</span>
      </div>
      {change && (
        <button data-testid="first-change" className="gs-first-change" onClick={() => go(change.tick)}>
          <CircleAlert />
          首次偏离 · {seconds(change.tick)} 秒 · {fields[change.field]} <ArrowRight />
        </button>
      )}
      {marks.length > 0 && (
        <div className="gs-route-events" aria-label="关键事件">
          {lastGround !== undefined && (
            <button aria-pressed={tick === lastGround} onClick={() => go(lastGround)}>
              最后落脚 {(lastGround / HZ).toFixed(2)}s
            </button>
          )}
          {marks.map(marker)}
        </div>
      )}
    </div>
  );
}

function download(run: Run, previous?: PlayTrace) {
  const payload = {
    version: 1,
    report: resultInfo(run, previous),
    inputs: run.trace.inputs,
    events: run.trace.events,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "playtest-" + Date.now() + ".json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function Usage({ value }: { value: GameUsage }) {
  const count = (n: number) => n.toLocaleString("zh-CN");
  return (
    <details className="gs-usage" data-testid="game-usage">
      <summary>本次连接 · {count(value.input + value.output)} tokens</summary>
      <div>
        <span>输入 {count(value.input)}</span>
        <span>其中缓存 {count(value.cached)}</span>
      </div>
      <div>
        <span>输出 {count(value.output)}</span>
        <span>活跃 {(value.ms / 1000).toFixed(1)} 秒</span>
      </div>
      <small>
        {value.turns} 轮 · {value.calls} 次调用 · {value.retries} 次重试
      </small>
      <small>来自客户端用量统计，含缓存输入，仅供参考。</small>
    </details>
  );
}

export function PlaytestReview({
  s,
  run,
  refresh,
  feedback,
}: {
  s: Session;
  run: (p: Promise<unknown>) => void;
  refresh: () => void;
  feedback: (text: string) => void;
}) {
  const review = s.review;
  const recording = useRef<HTMLInputElement>(null);
  const loadRecording = async (file: File) => {
    const doc = s.doc;
    if (file.size > MAX_RECORD_BYTES) throw Error("试玩记录不能超过 4 MB");
    const inputs = readRecording(await file.text());
    if (!recording.current || doc !== s.doc || review !== s.review)
      throw new DOMException("项目已变更", "AbortError");
    s.problem = "";
    await s.checkGame({ mode: "route", inputs });
  };
  const { result, compared, reference, running, manual, progress } = review;
  const trace = result?.trace;
  const final = trace && lastState(trace);
  const old = compared && lastState(compared);
  const stale = review.stale(s.doc);
  const pinned = trace && trace === reference;
  const busy = s.locked || !!running;
  const info = useMemo(() => result && resultInfo(result, compared), [result, compared]);
  const choose = (input: PlayTrace) => {
    review.remember(input);
    refresh();
    if (input.source === "manual") run(s.checkGame({ mode: "replay" }));
  };
  return (
    <section className="gs-review" data-testid="playtest-review">
      {running && (
        <div className="gs-route-status" role="status">
          <Route />
          <span>正在模拟{progress ? " · 已走过 " + progress.time.toFixed(1) + " 秒" : ""}</span>
          <button
            onClick={() => {
              review.stop();
              refresh();
            }}
          >
            <Square />
            中止
          </button>
        </div>
      )}
      {s.problem && (
        <p className="gs-route-warning" role="alert">
          {s.problem}
        </p>
      )}
      {result && trace && final && info && (
        <>
          <div className="gs-review-grid">
            <Playback trace={trace} previous={compared} lastGround={info.firstIncident?.lastGround?.tick} />
            <div className="gs-route-summary">
              <small>
                {modes[trace.source]}
                {trace.source !== "manual" && " · 计算 " + result.elapsedMs + " ms"}
              </small>
              <strong data-testid="test-outcome" className={stale ? "gs-route-warning" : final.won ? "pass" : ""}>
                {final.won && !stale ? <CheckCircle2 /> : <CircleAlert />}
                {stale ? "待复测" : outcomes[result.outcome]}
              </strong>
              {stale && <small>玩法已变，显示的是上次轨迹。</small>}
              <dl>
                <div>
                  <dt>游戏用时</dt>
                  <dd>{final.time.toFixed(2)} 秒</dd>
                </div>
                <div>
                  <dt>收集晶石</dt>
                  <dd>
                    {final.collected.length} / {final.total}
                  </dd>
                </div>
                <div>
                  <dt>跌落次数</dt>
                  <dd>{final.falls}</dd>
                </div>
              </dl>
              {old && (
                <div className="gs-reference">
                  <b>{info.comparison?.identical ? "玩家状态一致" : "与对照有偏差"}</b>
                  <small>
                    对照 · {old.won ? "通关" : "未通关"} · {old.time.toFixed(2)} 秒
                  </small>
                </div>
              )}
              <p>{advice(result, compared)}</p>
            </div>
          </div>
          <div className="gs-route-settings">
            <label>
              <input
                type="checkbox"
                checked={review.autoRepeat}
                onChange={(e) => {
                  review.autoRepeat = e.target.checked;
                  refresh();
                  if (e.target.checked && reference && stale && !busy) run(s.checkGame({ mode: "replay" }));
                }}
              />
              玩法改动后自动复测
            </label>
            {pinned ? (
              <small>本次已设为对照</small>
            ) : (
              trace.states.length > 1 &&
              !trace.truncated && (
                <button disabled={busy || stale} onClick={() => choose(trace)}>
                  将本次设为对照
                </button>
              )
            )}
            {manual && !manual.truncated && manual !== reference && (
              <button disabled={busy} data-testid="use-manual" onClick={() => choose(manual)}>
                改用上次试玩操作
              </button>
            )}
            {manual?.truncated && <small>上次试玩超过 90 秒，无法用作对照。</small>}
          </div>
        </>
      )}
      {!result && !running && !s.problem && <p>可自动寻找路线，或用上次试玩的输入做对照。</p>}
      <div className="gs-route-actions">
        <input
          hidden
          type="file"
          ref={recording}
          data-testid="playtest-file"
          accept="application/json,.json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) run(loadRecording(file));
          }}
        />
        <button
          aria-label="载入试玩记录"
          title="载入试玩记录，在当前场景重新模拟"
          disabled={busy}
          onClick={() => recording.current?.click()}
        >
          <Upload />
        </button>
        {result && (
          <>
            <button
              aria-label="导出试玩记录"
              title="导出试玩记录 JSON"
              disabled={!result.trace.inputs.length}
              onClick={() => download(result, compared)}
            >
              <Download />
            </button>
            <button
              aria-label="带结果反馈"
              title="带结果反馈"
              className="gs-trace-feedback"
              disabled={!!running || stale}
              onClick={() =>
                feedback(
                  "请复查这次" +
                    modes[result.trace.source] +
                    "的结果，先说明原因和最小修改建议。" +
                    reportLine(result, compared) +
                    "。" +
                    advice(result, compared) +
                    (info?.firstIncident
                      ? " 首次异常前的位置 [" + info.firstIncident.from.join(", ") + "]。"
                      : "") +
                    (info?.firstIncident?.lastGround
                      ? " 跌落前最后落脚点 [" + info.firstIncident.lastGround.position.join(", ") + "]。"
                      : ""),
                )
              }
            >
              <MessageSquare />
              <span>带结果反馈</span>
            </button>
          </>
        )}
        <div className="gs-fill" />
        <button
          data-testid="plan-again"
          disabled={busy}
          onClick={() => {
            s.problem = "";
            run(s.checkGame({ mode: "auto" }));
          }}
        >
          <Route />
          {result ? "重新寻路" : "自动寻路"}
        </button>
        <button
          className="primary"
          data-testid="test-again"
          disabled={busy || !reference}
          onClick={() => {
            s.problem = "";
            run(s.checkGame({ mode: "replay" }));
          }}
        >
          <Repeat2 />
          同路线复测
        </button>
      </div>
      <small>本机以 120 Hz 检查移动、碰撞与目标。镜头与触控需手测。刷新前可导出记录，之后载入重跑。</small>
    </section>
  );
}
