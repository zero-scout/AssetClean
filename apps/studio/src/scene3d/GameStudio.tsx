import { boot, openStudio } from "../state/boot";
import { LoginDialog } from "../account/LoginDialog";
import { useAiQuota } from "../account/ai";
import { takeMedia } from "../media/transfer";
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useRef, useReducer, type ReactNode } from "react";
import { onAccountChange, refreshAccount, useAccount } from "../account/api";
import { ChatMarkdown } from "../editor/ai/markdown";
import {
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Play,
  Pause,
  Square,
  X,
  Move3d,
  Rotate3d,
  Scaling,
  Undo2,
  Redo2,
  Orbit,
  Focus,
  Layers3,
  Check,
  CheckCheck,
  Box,
  Boxes,
  Eye,
  EyeOff,
  Plus,
  Lock,
  LockOpen,
  Trash2,
  RotateCcw,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Upload,
  Cable,
  PanelRightClose,
  PanelRightOpen,
  MessageSquare,
  FileBox,
  Sparkles,
  Link2,
  ListChecks,
  Gamepad2,
  MousePointer2,
  CirclePlay,
  Route,
  Diamond,
  Flag,
  Timer,
  Activity,
  Pencil,
  FolderOpen,
  Clipboard,
  Crosshair,
  CircleHelp,
  Unplug,
} from "lucide-react";
import { BrandMark } from "../ui/BrandMark";
import { Session, buildPrompt } from "./session";
import { templates } from "./worlds";
import { audit, newId, kinds, roles, roleLabel, kindLabel, type Entity, type Vec } from "./model";
import { sceneStorage, type ProjectInfo } from "./storage";
import { supportsBlenderLink } from "./blender-link";
import "./game.css";
import { PlaytestReview, Usage } from "./PlaytestReview";
import { GameKits, KitShortcuts } from "./kits/GameKits";

const playKeys = ["KeyW", "KeyS", "KeyD", "KeyA", "Space", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
const sceneTypes = ["浮岛跳跃", "迷宫寻路", "自由搭建"];
type Dialog = "create" | "library" | "review" | "compare" | "projects" | "connect" | "file" | "check" | "help" | null;
type Panel = "agent" | "objects";
type Tools = { s: Session; refresh: () => void; run: (task: Promise<unknown>) => void };
function Overlay({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="gs-modal"
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <header>
          <h2>{title}</h2>
          <button data-testid="close-dialog" onClick={close} aria-label="关闭">
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
function Coord({ value, name, apply }: { value: number; name: string; apply: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      step=".1"
      aria-label={name}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onBlur={() => {
        setText(String(value));
        if (text && Number.isFinite(+text) && +text !== value) apply(+text);
      }}
    />
  );
}
function Inspector({ s, run, refresh }: Tools) {
  const e = s.entity;
  function update(patch: Partial<Entity>) {
    if (e) run(s.request([{ type: "update", id: e.id, patch }]));
  }
  return (
    <div className="gs-inspect">
      <div className="gs-line">
        <strong>场景对象 · {s.doc.objects.length}</strong>
        <label className="gs-new">
          <Plus />
          添加
          <select
            aria-label="添加游戏对象"
            disabled={s.locked}
            value=""
            onChange={(evt) => {
              const kind = kinds.find((k) => k === evt.target.value);
              if (!kind || kind === "glb") return;
              const object: Entity = {
                id: newId(),
                name: kindLabel[kind],
                kind,
                position: [0, 2, 0],
                scale: kind === "hero" ? [0.8, 1.5, 0.8] : [1, 1, 1],
                rotation: [0, 0, 0],
                color: "#e49845",
                role:
                  kind === "hero"
                    ? "player"
                    : kind === "crystal"
                      ? "pickup"
                      : kind === "gate"
                        ? "goal"
                        : kind === "ball"
                          ? "dynamic"
                          : kind === "tree"
                            ? "prop"
                            : "solid",
              };
              run(s.request([{ type: "add", object }]).then(() => s.choose(object.id)));
            }}
          >
            <option value="" disabled>
              选择类型
            </option>
            {kinds
              .filter((k) => k !== "glb")
              .map((k) => (
                <option key={k} value={k}>
                  {kindLabel[k]}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="gs-tree">
        {s.doc.objects.map((o) => (
          <button
            key={o.id}
            className={e === o ? "on" : ""}
            onClick={() => s.choose(o.id)}
            onDoubleClick={() => s.view?.focus(o.id)}
          >
            <Box style={{ color: o.color }} />
            <span>{o.name}</span>
            {o.locked ? <Lock /> : o.hidden ? <EyeOff /> : <small>{roleLabel[o.role]}</small>}
          </button>
        ))}
      </div>
      {e ? (
        <div className="gs-fields" key={e.id}>
          <div className="gs-line">
            <strong>对象属性</strong>
            <button title="聚焦" onClick={() => s.view?.focus(e.id)}>
              <Crosshair />
            </button>
            <button title={e.locked ? "解锁" : "锁定"} onClick={() => update({ locked: !e.locked })}>
              {e.locked ? <Lock /> : <LockOpen />}
            </button>
            <button
              title={e.hidden ? "显示" : "隐藏"}
              disabled={e.locked}
              onClick={() => update({ hidden: !e.hidden })}
            >
              {e.hidden ? <EyeOff /> : <Eye />}
            </button>
            <button title="移除对象" disabled={e.locked} onClick={() => run(s.request([{ type: "remove", id: e.id }]))}>
              <Trash2 />
            </button>
          </div>
          <fieldset disabled={s.locked || e.locked}>
            <div className="gs-row">
              <input
                aria-label="对象名称"
                maxLength={80}
                key={e.name}
                defaultValue={e.name}
                onBlur={(ev) => {
                  if (ev.target.value.trim() && ev.target.value !== e.name) update({ name: ev.target.value.trim() });
                  else ev.target.value = e.name;
                }}
              />
              <select
                aria-label="玩法角色"
                value={e.role}
                onChange={(ev) => update({ role: ev.target.value as Entity["role"] })}
              >
                {roles.map((r) => (
                  <option value={r} key={r}>
                    {roleLabel[r]}
                  </option>
                ))}
              </select>
            </div>
            {(["position", "rotation", "scale"] as const).map((k, i) => (
              <div className="gs-row" key={k}>
                <span>{["位置", "旋转", "尺寸"][i]}</span>
                {e[k].map((v, axis) => (
                  <Coord
                    key={axis}
                    name={k + "XYZ"[axis]}
                    value={v}
                    apply={(n) => {
                      const arr = [...e[k]] as Vec;
                      arr[axis] = n;
                      update({ [k]: arr });
                    }}
                  />
                ))}
              </div>
            ))}
            <div className="gs-row">
              <span>颜色</span>
              <input
                aria-label="颜色"
                type="color"
                defaultValue={e.color}
                key={e.color}
                onBlur={(ev) => {
                  if (ev.target.value.toLowerCase() !== e.color.toLowerCase()) update({ color: ev.target.value });
                }}
              />
              <input
                aria-label="十六进制颜色"
                maxLength={7}
                key={"t" + e.color}
                defaultValue={e.color}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter") ev.currentTarget.blur();
                }}
                onBlur={(ev) => {
                  if (/^#[a-f0-9]{6}$/i.test(ev.target.value) && ev.target.value !== e.color)
                    update({ color: ev.target.value });
                  else ev.target.value = e.color;
                }}
              />
            </div>
            <div className="gs-row">
              {(
                [
                  ["observe", MousePointer2, "选择"],
                  ["translate", Move3d, "移动"],
                  ["rotate", Rotate3d, "旋转"],
                  ["scale", Scaling, "缩放"],
                ] as const
              ).map(([mode, I, label]) => (
                <button
                  key={mode}
                  aria-pressed={mode === s.mode}
                  title={label}
                  onClick={() => {
                    s.choose(e.id, false, mode);
                    refresh();
                  }}
                >
                  <I />
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      ) : (
        <p>点选画面里的物体，或双击列表中的名称聚焦。</p>
      )}
    </div>
  );
}
function Player({ s, run, refresh }: Tools) {
  const state = s.view?.status();
  if (!state) return null;
  const stepping = s.view?.stepMode;
  const finished = state.won || state.timedOut;
  const clock = s.rules.timeLimit ? Math.max(0, s.rules.timeLimit - state.time) : state.time;
  return (
    <div className="gs-play">
      <div className="gs-float gs-hud">
        <Diamond />
        {state.collected.length} / {state.total} <Timer />
        {clock.toFixed(1)} s
        <button title={s.gamePaused ? "继续试玩" : "暂停试玩"} onClick={() => s.pauseGame(!s.gamePaused)}>
          {s.gamePaused ? <Play /> : <Pause />}
        </button>
        <button
          title="重新开始"
          onClick={() =>
            run(
              s.view!.restart().then(() => {
                s.gamePaused = false;
                refresh();
              }),
            )
          }
        >
          <RotateCcw />
        </button>
      </div>
      {state.nearGoal && s.rules.goalMode === "collect" && !finished && (
        <div className="gs-float gs-tip">还有 {state.total - state.collected.length} 枚晶石</div>
      )}
      {(finished || s.gamePaused) && (
        <div className="gs-result">
          <Flag />
          <h2>{state.won ? s.doc.victory || "挑战完成" : state.timedOut ? "时间到" : "已暂停"}</h2>
          <p>
            {state.time.toFixed(1)} 秒 · 收集 {state.collected.length}/{state.total} · 跌落 {state.falls} 次
          </p>
          <button
            className="primary"
            onClick={() => {
              if (finished)
                run(
                  s.view!.restart().then(() => {
                    s.gamePaused = false;
                    refresh();
                  }),
                );
              else s.pauseGame(false);
            }}
          >
            <Play />
            {finished ? "再玩一次" : "继续"}
          </button>
          <button onClick={() => run(s.request([{ type: "stop" }]))}>退出试玩</button>
        </div>
      )}
      {stepping && !finished && !s.gamePaused ? (
        <div className="gs-float gs-handoff">
          <Activity />
          Agent 逐步试玩
          <button className="primary" onClick={() => s.takeControl()}>
            我来接手
          </button>
        </div>
      ) : null}
      {!stepping && (
        <div className="gs-float gs-keyguide">
          W A S D 移动　{s.rules.jump > 0 ? "空格跳跃　" : ""} R 重开　 Esc 退出
        </div>
      )}
      <div className="gs-touch" hidden={stepping}>
        {(
          [
            ["KeyW", ArrowUp, "前"],
            ["KeyA", ArrowLeft, "左"],
            ["KeyS", ArrowDown, "后"],
            ["KeyD", ArrowRight, "右"],
            ["Space", ArrowUp, "跳跃"],
          ] as const
        ).map(([key, I, label]) => (
          <button
            key={key}
            aria-label={label}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              s.view?.input(key, true);
            }}
            onLostPointerCapture={() => s.view?.input(key, false)}
          >
            {key === "Space" ? label : <I />}
          </button>
        ))}
      </div>
    </div>
  );
}

const MediaDialog = lazy(() => import("../media/MediaDialog"));

export default function GameStudio() {
  const { user, ready, features } = useAccount();
  useEffect(() => {
    // Closed beta already revalidates the entire page when it regains focus.
    if (!ready || (features.betaMode && !openStudio)) return;
    const check = () => void refreshAccount();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [ready, features.betaMode]);
  if (!ready) return <div role="status">正在确认项目所属账号…</div>;
  if (!user && features.betaMode && !openStudio) return <a href="/beta">请先登录内测账号，再打开游戏工作台</a>;
  const owner = user?.id ?? null;
  return <Workspace key={owner ?? "guest"} owner={owner} />;
}

function Workspace({ owner }: { owner: number | null }) {
  const [s] = useState(() => new Session());
  const [media, setMedia] = useState<{ id?: string }>();
  const quota = useAiQuota();
  const modelAvailable = quota?.mediaModels?.some(item => item.kind === "model");
  useEffect(() => {
    if (!owner || !s.ready) return;
    const id = takeMedia(owner, "model");
    if (id) setMedia({ id });
  }, [owner, s.ready]);
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [modal, show] = useState<Dialog>(null);
  const [panel, setPanel] = useState<Panel>("agent");
  const [collapsed, collapse] = useState(false);
  const [text, setText] = useState("");
  const [copied, copyState] = useState("");
  const [exporting, setExporting] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectTitle, setProjectTitle] = useState("");
  const [projectGoal, setProjectGoal] = useState("");
  const [projectVictory, setProjectVictory] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const draft = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const run = (task: Promise<unknown>) => {
    void task.catch(s.fail);
  };
  const tools = { s, run, refresh };
  const open = (dialog: Dialog) => {
    s.problem = "";
    if (dialog === "review" && !s.review.result && !s.review.running && !s.locked) {
      run(s.checkGame({ mode: "auto" }));
    }
    if (dialog === "projects") {
      setProjectTitle(s.doc.title);
      setProjectGoal(s.doc.objective ?? "");
      setProjectVictory(s.doc.victory ?? "");
      run(s.storage.recentProjects().then(setProjects));
    }
    show(dialog);
    copyState("");
  };
  const switched = () => {
    setPanel("agent");
    setText("");
    open(null);
  };
  const createBlank = () => run(s.create().then(switched));
  const send = async () => {
    if (!text.trim()) return;
    if (!s.bridge) {
      open("connect");
      return;
    }
    await s.send(text.trim(), panel === "agent" && !s.playing && !s.hideExternal ? s.externalFrame : undefined);
    setText("");
  };
  const copy = async (str: string, id: string) => {
    await navigator.clipboard.writeText(str);
    copyState(id);
    window.setTimeout(() => copyState(""), 1600);
  };
  useLayoutEffect(() => {
    const controller = new AbortController();
    const unsubscribe = onAccountChange(() => controller.abort());
    void s.attach(host.current!, refresh, sceneStorage(owner, controller.signal)).catch((error) => {
      if (controller.signal.aborted) return;
      s.fail(new Error("无法打开 3D 画布，请检查硬件加速。" + String(error)));
    });
    const timer = window.setInterval(() => {
      if (s.playing && !document.hidden) refresh();
    }, 100);
    return () => {
      unsubscribe();
      controller.abort();
      window.clearInterval(timer);
      s.detach();
    };
  }, [s, owner]);
  useEffect(() => {
    const keys = (ev: KeyboardEvent) => {
      if (
        modal || media ||
        ev.target instanceof HTMLInputElement ||
        ev.target instanceof HTMLTextAreaElement ||
        ev.target instanceof HTMLSelectElement ||
        ev.isComposing
      )
        return;
      if (s.externalFrame && !s.hideExternal && !s.playing && panel === "agent") {
        if (ev.type === "keydown" && ev.code === "Escape") {
          s.hideExternal = true;
          refresh();
        }
        return;
      }
      if (s.playing && playKeys.includes(ev.code)) {
        ev.preventDefault();
        s.view?.input(ev.code, ev.type === "keydown");
        return;
      }
      if (ev.type !== "keydown" || ev.repeat) return;
      if (ev.code === "Escape") {
        if (s.playing) run(s.request([{ type: "stop" }]));
        else if (s.demo >= 0) run(s.showSample(-1));
        else {
          s.choose(null);
          collapse(false);
        }
      }
      if (s.playing && ev.code === "KeyR")
        run(
          s.view!.restart().then(() => {
            s.gamePaused = false;
            refresh();
          }),
        );
      if (!s.locked) {
        if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyZ") {
          ev.preventDefault();
          run(s.restore(ev.shiftKey));
        }
        if (ev.code === "KeyF" && s.selected) s.view?.focus(s.selected);
      }
    };
    window.addEventListener("keydown", keys);
    window.addEventListener("keyup", keys);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener("keyup", keys);
    };
  }, [modal, media, s, panel]);
  useEffect(() => {
    if (bottom.current) bottom.current.scrollTop = bottom.current.scrollHeight;
  }, [s.feed.at(-1)?.id, panel, collapsed]);
  const report = s.ready && modal === "check" ? s.view?.report() : undefined;
  const stats = report?.startsWith("{") ? JSON.parse(report) : null;
  const checks = audit(s.doc);
  const count = s.doc.objects.filter((o) => o.role === "pickup" && !o.hidden).length;
  const title = s.doc.title;
  const r = s.rules;
  const objective =
    r.goalMode === "explore"
      ? "自由探索场景"
      : r.goalMode === "race" || !count
        ? "直接抵达传送门"
        : "收集 " + count + " 枚晶石，抵达传送门";
  const ruleInfo = "速度 " + r.speed + " m/s · 起跳 " + r.jump + " m/s · 重力 " + r.gravity + " m/s²";
  const frame = !s.playing && panel === "agent" && !s.hideExternal ? s.externalFrame : undefined;
  const label = s.bridge
    ? s.agent
      ? s.paused
        ? "已暂停"
        : s.editConfirmed || s.externalFrame
          ? s.agent
          : "已连接 · 待编辑"
      : "等待接入"
    : "连接 Agent";
  const custom = !templates[s.slot];
  const empty = !s.doc.objects.length;
  const play = () => {
    setPanel("agent");
    s.mode = "observe";
    s.view?.select(null);
    run(s.request([{ type: s.playing ? "stop" : "play" }]));
  };
  const suggestion = (v: string) => {
    setText(v);
    draft.current?.focus();
  };
  const feedback = () => {
    collapse(false);
    setPanel("agent");
    window.setTimeout(() => draft.current?.focus(), 10);
  };
  const importFile = () => {
    if (file.current) {
      file.current.value = "";
      file.current.click();
    }
  };
  const playPrompt =
    buildPrompt(s.doc) +
    (text.trim() ? "\n我的游戏需求\n" + text.trim() : "") +
    (s.entity ? "\n关注对象 " + s.entity.id : "");
  const backup = async () => {
    setExporting(true);
    try {
      await s.storage.packProject(s.doc);
      open(null);
    } finally {
      setExporting(false);
    }
  };
  const download = async () => {
    setExporting(true);
    try {
      const { exportGame } = await import("./export-game");
      await exportGame(s.doc, s.storage.getData, s.storage.signal);
      open(null);
    } finally {
      setExporting(false);
    }
  };
  const tabs = () => {
    const objects = panel === "agent";
    if (objects && s.externalFrame) s.hideExternal = true;
    setPanel(objects ? "objects" : "agent");
    collapse(false);
    if (!objects) s.choose(s.selected);
  };
  const story = s.demo >= 0;
  const active = !!s.bridge || s.feed.length > 0;
  const localCodex =
    location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && !!location.port;
  const dot = !!s.agent;
  return (
    <main className={"gs" + (collapsed ? " gs-wide" : "") + (s.playing ? " gs-running" : "")}>
      <header className="gs-top">
        <a className="gs-brand" href="/" aria-label="返回首页">
          <BrandMark size={31} />
          <b>AssetClean</b>
        </a>
        <span className="gs-sep" />
        {frame ? (
          <>
            <strong>外部 HTML</strong>
            <span className="gs-saved">
              <Eye />
              只读试玩
            </span>
            <div className="gs-fill" />
          </>
        ) : (
          <>
            <button className="gs-title" onClick={() => open("projects")} disabled={!s.ready || s.playing || story}>
              <span>{title}</span>
              <ChevronDown />
            </button>
            <span className="gs-saved">
              <CheckCheck />
              {s.draftState}
            </span>
            <div className="gs-fill" />
            <div className="gs-undo">
              <button
                title="撤销 Ctrl Z"
                aria-label="撤销"
                disabled={s.locked || !s.history.length}
                onClick={() => run(s.restore(false))}
              >
                <Undo2 />
              </button>
              <button
                title="重做 Ctrl Shift Z"
                aria-label="重做"
                disabled={s.locked || !s.future.length}
                onClick={() => run(s.restore(true))}
              >
                <Redo2 />
              </button>
            </div>
            {!s.playing && !story && (
              <button
                data-testid="auto-play"
                className="gs-autotest"
                aria-label="自动试玩"
                title="自动试玩与路线回放"
                onClick={() => open("review")}
                disabled={s.locked}
              >
                <Route />
                <span>自动试玩</span>
              </button>
            )}
            <button className="gs-file" aria-label="导入与导出" onClick={() => open("file")} disabled={s.locked}>
              <Download />
              <span>导出</span>
            </button>
          </>
        )}
        {frame ? (
          <button
            className="primary"
            onClick={() => {
              s.hideExternal = true;
              refresh();
            }}
          >
            <Boxes />
            回到场景
          </button>
        ) : (
          <button data-testid="play" onClick={play} disabled={!s.ready || s.busy || story} className="primary">
            {s.playing ? <Square fill="currentColor" /> : <Play fill="currentColor" />}
            {s.playing ? "停止" : "试玩"}
          </button>
        )}
      </header>
      <section className="gs-stage" aria-label="游戏画布">
        <div data-testid="viewport" ref={host} className="gs-host" />
        {!s.ready && !s.problem && <div className="gs-loading">正在构建游戏画面…</div>}
        {frame ? (
          <div className="gs-external" data-testid="external-playback">
            <img
              src={"data:image/jpeg;base64," + frame.jpeg}
              alt={"Agent 在外部 HTML 游戏中试玩的第 " + frame.sequence + " 步"}
            />
            <div>
              <b>
                <Eye />
                外部试玩
              </b>
              <span>{{ desktop: "桌面", landscape: "手机横屏", portrait: "手机竖屏" }[frame.device]}</span>
              <span>
                第 {frame.sequence} 步 ·{" "}
                {
                  { open: "打开", observe: "观察", key: "按键", click: "点击", touch: "触控", wait: "等待" }[
                    frame.action
                  ]
                }
              </span>
              <time title="浏览器脚本时间，含启动阶段"> {(frame.elapsedMs / 1000).toFixed(2)} s</time>
            </div>
          </div>
        ) : s.playing ? (
          <>
            <Player {...tools} />
            <button
              className="gs-feedback"
              aria-label="反馈当前时刻"
              onClick={() => {
                const details = s.view?.report();
                s.pauseGame(true);
                s.lastRun = details || "";
                open("check");
              }}
            >
              <MessageSquare />
              反馈
            </button>
          </>
        ) : (
          <>
            <div className="gs-float gs-scene">
              <button title="切换场景" disabled={!s.ready || story} onClick={() => open("projects")}>
                <Boxes />
                {sceneTypes[s.slot] ?? (empty ? "空白项目" : "我的游戏")}
                <ChevronDown />
              </button>
              <button title="素材库" aria-label="素材库" onClick={() => open("library")} disabled={s.locked}>
                <Box /><span className="gk-tools-text">素材库</span>
              </button>
              <button title="游戏检查" aria-label="游戏检查" onClick={() => open("check")}>
                <Activity />
                {checks.length > 0 && <i>{checks.length}</i>}
              </button>
            </div>
            <div className="gs-float gs-tools">
              <button
                title="场景对象"
                aria-label="场景对象"
                aria-pressed={panel === "objects" && !collapsed}
                onClick={tabs}
                disabled={story}
              >
                <Layers3 />
              </button>
              <button title="重置镜头" aria-label="重置镜头" onClick={() => s.view?.home()}>
                <Focus />
              </button>
              {custom && !empty && (
                <button
                  title="查看关卡全景"
                  aria-label="查看关卡全景"
                  onClick={() => {
                    s.view?.frame();
                    s.choose(null);
                  }}
                >
                  <Crosshair />
                </button>
              )}
              <button title="操作说明" aria-label="操作说明" onClick={() => open("help")}>
                <CircleHelp />
              </button>
              <button title={collapsed ? "展开侧栏" : "收起侧栏"} onClick={() => collapse(!collapsed)}>
                {collapsed ? <PanelRightOpen /> : <PanelRightClose />}
              </button>
            </div>
            {s.entity && !story ? (
              <div className="gs-float gs-pick">
                <button onClick={() => s.view?.focus(s.selected!)}>
                  <Crosshair />
                  <span>{s.entity.name}</span>
                </button>
                <button onClick={feedback} title="反馈选中对象">
                  <MessageSquare />
                </button>
                <button
                  title="查看属性"
                  onClick={() => {
                    setPanel("objects");
                    collapse(false);
                  }}
                >
                  <Pencil />
                </button>
                <button title="取消选择" onClick={() => s.choose(null)}>
                  <X />
                </button>
              </div>
            ) : story ? (
              <div className="gs-float gs-pick">
                <span>
                  演示 {s.demo + 1} / 4 · {s.sampleLabels[s.demo]}
                </span>
                <button title="暂停或继续演示" onClick={() => s.toggleSample()}>
                  {s.demoPause ? <Play /> : <Pause />}
                </button>
                <button title="结束演示" onClick={() => run(s.showSample(-1))}>
                  <X />
                </button>
              </div>
            ) : (
              <div className="gs-float gs-guide">
                <Orbit />
                拖动旋转 <span /> 滚轮缩放 <span /> 点选物体反馈
              </div>
            )}
          </>
        )}
        {s.problem && !modal && (
          <div role="alert" className="gs-toast">
            {s.problem}
            <button
              aria-label="关闭提示"
              onClick={() => {
                s.problem = "";
                refresh();
              }}
            >
              <X />
            </button>
          </div>
        )}
      </section>
      <aside className="gs-side">
        <div className="gs-sidehead">
          {panel === "objects" ? (
            <button onClick={tabs}>
              <ArrowLeft />
              返回创作
            </button>
          ) : (
            <>
              <h2>
                <Sparkles />
                游戏助手
              </h2>
              <button
                className={
                  "gs-connect" +
                  (dot ? ((s.editConfirmed || s.externalFrame) && !s.paused ? " connected" : " waiting") : "")
                }
                title={
                  s.agent
                    ? s.externalFrame
                      ? s.agent + " 已返回外部试玩画面"
                      : s.editConfirmed
                        ? s.agent + " 已成功编辑当前游戏"
                        : s.agent + " 已连接，首次编辑尚未确认"
                    : label
                }
                disabled={story || !s.ready}
                data-testid="connect"
                onClick={() => open("connect")}
              >
                {dot ? <i /> : <Cable />}
                <span>{label}</span>
              </button>
            </>
          )}
          {s.bridge && panel === "agent" && (
            <button
              data-testid="pause-agent"
              aria-label={s.paused ? "允许 Agent 继续" : frame ? "暂停接收试玩画面和场景编辑" : "暂停 Agent"}
              title={s.paused ? "允许 Agent 继续" : frame ? "暂停接收试玩画面和场景编辑" : "暂停 Agent"}
              onClick={() => s.pauseAgent()}
            >
              {s.paused ? <Play /> : <Pause />}
            </button>
          )}
        </div>
        {panel === "objects" ? (
          <Inspector {...tools} />
        ) : (
          <>
            <div className="gs-log" ref={bottom}>
              <div className="gs-objective">
                <div>
                  <Flag />
                  <b>{frame ? "外部 HTML 游戏" : title}</b>
                  <small>
                    {frame
                      ? "逐步试玩"
                      : story
                        ? "示例回放"
                        : s.playing
                          ? "正在试玩"
                          : s.doc.objects.length + " 个对象"}
                  </small>
                </div>
                <p>
                  {frame
                    ? "这里保留最近一步。发送反馈时会附带步数和脚本时钟。外部文件不写入当前场景。"
                    : s.doc.objective ||
                      (empty
                        ? "直接搭建关卡，或连接自己的 Agent 按描述创作。"
                        : (r.timeLimit ? r.timeLimit + " 秒内" : "") +
                          (s.doc.objects.some((o) => o.role === "goal" && !o.hidden) ? objective : "自由探索场景") +
                          "。")}
                </p>
                {s.externalFrame && !frame && !s.playing && (
                  <button
                    className="gs-check"
                    onClick={() => {
                      s.hideExternal = false;
                      refresh();
                    }}
                  >
                    <Eye />
                    查看外部试玩
                    <ChevronRight />
                  </button>
                )}
                {!frame && !s.playing && (s.review.running || s.review.result) && (
                  <button className="gs-check" onClick={() => open("review")}>
                    <Route />
                    {s.review.running
                      ? "正在自动试玩"
                      : s.review.stale(s.doc)
                        ? "玩法已改动 · 待复测"
                        : "查看试玩轨迹"}
                    <ChevronRight />
                  </button>
                )}
                {s.usage && <Usage value={s.usage} />}
                {!frame && s.comparison && (
                  <button className="gs-check" onClick={() => open("compare")}>
                    <Eye />
                    对比上次修改
                    <ChevronRight />
                  </button>
                )}
                {s.playing && (
                  <button
                    className="gs-check"
                    onClick={() => {
                      s.pauseGame(true);
                      suggestion("试玩到这里有个问题，请先看位置和镜头，再复测。");
                      feedback();
                    }}
                  >
                    <MessageSquare />
                    暂停并反馈当前时刻
                  </button>
                )}
              </div>
              {!story && !s.playing && !frame && <KitShortcuts s={s} show={open} />}
              {!story && !s.bridge && !s.playing && !custom && (
                <button className="gs-start" disabled={s.locked} onClick={createBlank}>
                  <Plus /> 从空白开始 <ChevronRight />
                </button>
              )}
              {custom && !s.bridge && !s.playing && (
                <div className="gs-session-start">
                  <button className={empty ? "primary" : "gs-check"} onClick={() => open("connect")}>
                    <Cable />
                    连接自己的 Agent
                  </button>
                  {!empty && (
                    <button className="gs-check" onClick={() => open("check")}>
                      <Activity />
                      {checks.length ? checks.length + " 条待复查" : "查看可玩性检查"} <ChevronRight />
                    </button>
                  )}
                </div>
              )}
              {story || (!custom && !active && !s.playing) ? (
                <div className="gs-walkthrough">
                  <div className="gs-line">
                    <strong>场景搭建示例</strong>
                    {!story ? (
                      <button disabled={!s.ready || s.playing} onClick={() => run(s.showSample(0))}>
                        <CirclePlay />
                        演示搭建
                      </button>
                    ) : (
                      <button onClick={() => run(s.showSample(-1))}>结束演示</button>
                    )}
                  </div>
                  {s.sampleLabels.map((title, i) => (
                    <div
                      className={"gs-step" + (story && i > s.demo ? " waiting" : "") + (s.demo === i ? " current" : "")}
                      key={i}
                    >
                      <i>{!story || i < s.demo ? <Check /> : i + 1}</i>
                      {title}
                    </div>
                  ))}
                  <button className="gs-check" onClick={() => open("check")}>
                    <ListChecks />
                    {checks.length ? checks.length + " 条待复查" : "查看可玩性检查"}
                    <ChevronRight />
                  </button>
                </div>
              ) : null}
              {s.paused && (
                <p role="status">
                  {frame ? "已暂停接收画面和场景编辑。外部模型仍可能运行。" : "已暂停 Agent 操作，你仍可以发送反馈。"}
                </p>
              )}
              {s.bridge && !s.agent && <p>把本次会话地址添加到你的 Agent，连接后即可在这里查看它的进度。</p>}
              {s.bridge && s.agent && !s.editConfirmed && !s.paused && !s.externalFrame && (
                <p className="gs-confirm">
                  首次修改后会显示编辑状态。若一直没有变化，请检查客户端是否允许调用 apply_scene_actions。
                </p>
              )}
              {s.feed.map((item) => (
                <div className={"gs-event" + (item.error ? " error" : "")} key={item.id}>
                  <small>{item.from}</small>
                  {item.from === "我" || item.error ? <p>{item.text}</p> : <ChatMarkdown text={item.text} />}
                  {item.details && <span>{item.details}</span>}
                </div>
              ))}
            </div>
            <div className="gs-composer">
              {!text && !story && !empty && (
                <div className="gs-prompts">
                  <button onClick={() => suggestion("请实际试玩，检查跳跃、碰撞和镜头遮挡，先报告问题，再等我确认。")}>
                    检查玩法
                  </button>
                  <button
                    onClick={() => suggestion("请降低关卡难度，保留场景风格和我的手动修改。先给我看第一处调整。")}
                  >
                    降低难度
                  </button>
                  <button onClick={() => suggestion("请统一环境配色，让目标更醒目，保留所有平台的位置和尺寸。")}>
                    优化画面
                  </button>
                </div>
              )}
              <div className="gs-composebox">
                {!frame && s.entity && (
                  <button className="gs-tag" onClick={() => s.choose(null)}>
                    <Box />
                    {s.entity.name}
                    <X />
                  </button>
                )}
                <textarea
                  ref={draft}
                  aria-label="给 Agent 的反馈"
                  value={text}
                  onChange={(ev) => setText(ev.target.value)}
                  maxLength={1600}
                  placeholder={
                    frame
                      ? "告诉 Agent 想复测的操作…"
                      : s.entity
                        ? "告诉 Agent 这里要怎么改…"
                        : "描述你想做的游戏或修改意见…"
                  }
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
                      ev.preventDefault();
                      run(send());
                    }
                  }}
                />
                <div className="gs-line">
                  {!frame && (
                    <button aria-label="导入模型或项目" disabled={s.locked} onClick={importFile} title="导入模型或项目">
                      <Plus />
                    </button>
                  )}
                  <small>
                    {frame
                      ? "反馈将附带当前步数"
                      : s.sharing
                        ? "已允许取景"
                        : s.bridge
                          ? "通过 MCP 发送"
                          : "使用自己的 Agent"}
                  </small>
                  <button
                    className="primary gs-send"
                    disabled={story || !text.trim()}
                    aria-label="发送反馈"
                    onClick={() => run(send())}
                  >
                    <ArrowUp />
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </aside>
      {media && <Suspense fallback={<span role="status">正在载入模型…</span>}>
        <MediaDialog kind="model" initialJob={media.id} onClose={() => setMedia(undefined)}
          onUse={async file => {
            if (!s.ready || s.locked) throw Error("请等场景加载完成并结束试玩，再导入模型。");
            await s.import(file);
            setPanel("objects");
            collapse(false);
          }} />
      </Suspense>}
      <input
        hidden
        type="file"
        accept=".glb,.acgame"
        ref={file}
        onChange={(ev) => {
          const f = ev.target.files?.[0];
          if (f) run(s.import(f).then(() => (f.name.toLowerCase().endsWith(".acgame") ? switched() : open(null))));
        }}
      />
      {modal === "connect" && !owner && boot.channel === "public-beta" ? <LoginDialog onClose={() => open(null)} /> : modal && (
        <Overlay
          title={
            {
              create: "游戏创作",
              library: "游戏创作",
              review: "自动试玩",
              compare: "上次 Agent 修改",
              projects: "我的游戏",
              connect: "连接自己的 Agent",
              file: "项目与交付",
              check: "游戏检查",
              help: "在游戏画布上协作",
            }[modal]
          }
          close={() => open(null)}
        >
          {(modal === "create" || modal === "library") && (
            <GameKits s={s} which={modal} close={() => open(null)} created={switched} />
          )}
          {modal === "review" && (
            <PlaytestReview
              {...tools}
              feedback={(result) => {
                open(null);
                feedback();
                suggestion(result);
              }}
            />
          )}
          {modal === "compare" && s.comparison && (
            <>
              <h3>{s.comparison.title}</h3>
              <div className="gs-diff">
                <div>
                  <img alt="修改前" src={s.comparison.before} />
                  <span>修改前</span>
                </div>
                <div>
                  <img alt="修改后" src={s.comparison.after} />
                  <span>修改后</span>
                </div>
              </div>
              <button
                className="gs-choice"
                onClick={() => {
                  open(null);
                  feedback();
                  suggestion("针对上次修改「" + s.comparison!.title + "」，请保留…");
                }}
              >
                <MessageSquare />
                针对改动提意见
              </button>
            </>
          )}
          {modal === "projects" && (
            <>
              <button
                className="primary gs-new-game"
                data-testid="blank-project"
                disabled={s.locked}
                onClick={createBlank}
              >
                <Plus />
                从空白开始
              </button>
              <p>项目分别保存在本机。新建或切换会断开当前连接并清空临时历史。</p>
              <form
                className="gs-project-info"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  run(
                    s
                      .request([
                        {
                          type: "project",
                          patch: { title: projectTitle, objective: projectGoal, victory: projectVictory },
                        },
                      ])
                      .then(() => open(null)),
                  );
                }}
              >
                <label>
                  当前游戏名
                  <input
                    aria-label="当前游戏名"
                    maxLength={80}
                    required
                    value={projectTitle}
                    onChange={(e) => setProjectTitle(e.target.value)}
                  />
                </label>
                <label>
                  给玩家的目标说明
                  <input
                    aria-label="给玩家的目标说明"
                    placeholder="跟随玩法自动显示"
                    maxLength={160}
                    value={projectGoal}
                    onChange={(e) => setProjectGoal(e.target.value)}
                  />
                </label>
                <label>
                  通关标题
                  <input
                    aria-label="通关标题"
                    placeholder="挑战完成"
                    maxLength={48}
                    value={projectVictory}
                    onChange={(e) => setProjectVictory(e.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  disabled={
                    s.locked ||
                    !projectTitle.trim() ||
                    (projectTitle === title &&
                      projectGoal === (s.doc.objective ?? "") &&
                      projectVictory === (s.doc.victory ?? ""))
                  }
                >
                  <Check />
                  保存游戏信息
                </button>
              </form>
              {projects.some((info) => !templates[info.slot]) && <h3>最近的作品</h3>}
              {projects
                .filter((info) => !templates[info.slot])
                .map((info) => (
                  <button
                    key={info.slot}
                    className="gs-choice"
                    onClick={() => run(s.switchSlot(info.slot).then(switched))}
                  >
                    <Gamepad2 />
                    <span>
                      {info.title}
                      <small>
                        {info.count} 个对象 · {new Date(info.updated).toLocaleString("zh-CN")}
                      </small>
                    </span>
                    {s.slot === info.slot ? <Check /> : <ChevronRight />}
                  </button>
                ))}
              <h3>示例项目</h3>
              {templates.map((t, i) => (
                <button
                  className="gs-choice"
                  key={i}
                  onClick={() =>
                    run(
                      s.switchSlot(i).then(() => {
                        setText("");
                        open(null);
                      }),
                    )
                  }
                >
                  <Boxes />
                  <span>
                    {projects.find((info) => info.slot === i)?.title ?? t.title}
                    <small>{sceneTypes[i]}</small>
                  </span>
                  {s.slot === i ? <Check /> : <ChevronRight />}
                </button>
              ))}
              {!custom && (
                <button
                  className="gs-choice"
                  disabled={!!s.bridge || !!s.blender}
                  onClick={() =>
                    run(
                      s.replace(templates[s.slot], "恢复初始场景").then(() => {
                        s.view?.home();
                        open(null);
                      }),
                    )
                  }
                >
                  <RotateCcw />
                  恢复本项目的初始场景
                </button>
              )}
              <button className="gs-choice" onClick={() => open("file")}>
                <FolderOpen />
                打开或备份项目
              </button>
              <a className="gs-choice" href="/workbench">
                <Layers3 />
                前往 2D 工作台
              </a>
            </>
          )}
          {modal === "file" && (
            <>
              <button className="gs-choice" disabled={exporting} onClick={() => run(download())}>
                <Gamepad2 />
                <span>
                  导出可玩的 HTML<small>独立运行，打包可见对象和玩法</small>
                </span>
                <Download />
              </button>
              <button className="gs-choice" disabled={exporting} onClick={() => run(backup())}>
                <FileBox />
                <span>
                  下载可编辑项目<small>保留场景和素材，使用 .acgame 格式</small>
                </span>
                <Download />
              </button>
              <button className="gs-choice" onClick={importFile}>
                <Upload />
                <span>
                  导入 GLB 或打开项目
                  <small>模型需内嵌贴图，单个最多 32 MiB。工程会作为新项目打开，保留当前草稿。</small>
                </span>
              </button>
              {modelAvailable && <button className="gs-choice" disabled={s.locked} onClick={() => { open(null); setMedia({}); }}>
                <Sparkles />
                <span>AI 图生 3D<small>从一张图片生成模型，或将历史结果放入当前场景。</small></span>
              </button>}
              <h3>Blender 本机同步</h3>
              <p>
                安装
                <a href="/downloads/assetclean-blender-link.zip" download>
                  同步插件
                </a>
                后，在 Blender 的 AssetClean
                面板选一个专用目录，推送活动物体。这里选择同一目录，页面仅会读取已推送的模型。
              </p>
              <button className="gs-choice" disabled={!supportsBlenderLink()} onClick={() => run(s.toggleBlender())}>
                <Link2 />
                {s.blender ? "断开同步目录" : supportsBlenderLink() ? "选择同步目录" : "请在桌面 Chrome 或 Edge 中配对"}
              </button>
              {exporting && <p role="status">正在打包游戏，请稍候…</p>}
            </>
          )}
          {modal === "connect" && (
            <>
              <p>
                将这个页面与支持 HTTP MCP 的 Agent
                配对。会话会通过本站转发对象名称、位置、玩法状态和反馈。原始模型留在本机，外部服务可能收费。
              </p>
              <label className="gs-permit">
                <input
                  type="checkbox"
                  data-testid="share"
                  checked={s.sharing}
                  onChange={(ev) => {
                    s.sharing = ev.target.checked;
                    s.bridge?.sync();
                    refresh();
                  }}
                />
                允许 Agent 按需查看游戏画布缩略图
              </label>
              {!s.bridge ? (
                <button data-testid="pair" className="primary" disabled={s.pairing} onClick={() => run(s.pair())}>
                  <Cable />
                  {s.pairing ? "正在生成…" : "生成本次连接地址"}
                </button>
              ) : (
                <>
                  <h3>{localCodex ? "连接本机 Codex" : "添加 HTTP MCP 服务"}</h3>
                  {localCodex && (
                    <div className="gs-local">
                      <p>
                        在项目根目录运行以下命令，然后把下方地址粘贴到终端，按回车。待页面提示就绪后，在这里发送需求和修改意见。
                      </p>
                      <button className="gs-choice" onClick={() => run(copy("npm run game:codex", "command"))}>
                        {copied === "command" ? <Check /> : <Copy />}
                        <code>npm run game:codex</code>
                      </button>
                      <details className="gs-external-help">
                        <summary>检查或导出 Agent 写的网页游戏</summary>
                        <p>从本地选择可信的游戏入口。需要 Edge，默认只给模型返回启动摘要。</p>
                        <code>npm run game:codex -- --check ./index.html</code>
                        <p>
                          如果脚本或样式是独立文件，把 <code>--check</code> 换成 <code>--pack</code>，将在源码旁的
                          game-exports 目录生成离线版，保留源文件。
                        </p>
                        <p>
                          <code>--images</code> 允许发送三种尺寸的截图。<code>--play</code>{" "}
                          允许分步试玩，截图会交给模型并在这里显示。两者均可选。
                        </p>
                      </details>
                      <p>需要已登录的 Codex CLI 与 GPT‑6.3 访问权限。发送消息会使用你的额度。关掉终端即可停止。</p>
                    </div>
                  )}
                  <p>连接地址允许修改当前场景，仅交给可信的 Agent。不要公开或截图分享，断开即失效。</p>
                  <div className="gs-row">
                    <input
                      data-testid="mcp-url"
                      aria-label="MCP 连接地址"
                      type="password"
                      readOnly
                      value={s.bridge.url}
                      onFocus={(e) => e.target.select()}
                    />
                    <button className="primary" onClick={() => run(copy(s.bridge!.url, "url"))}>
                      {copied === "url" ? <Check /> : <Copy />}复制地址
                    </button>
                  </div>
                  <details className="gs-mcp-config" open={!localCodex}>
                    <summary>其他 MCP 客户端与手动配置</summary>
                    <button
                      className="gs-choice"
                      onClick={() =>
                        run(
                          copy(
                            JSON.stringify(
                              { mcpServers: { assetclean: { type: "http", url: s.bridge!.url } } },
                              null,
                              2,
                            ),
                            "config",
                          ),
                        )
                      }
                    >
                      <Copy />
                      {copied === "config" ? "已复制配置" : "复制通用 MCP 配置（JSON）"}
                    </button>
                    <button
                      className="gs-choice"
                      onClick={() =>
                        run(copy("[mcp_servers.assetclean]\nurl = " + JSON.stringify(s.bridge!.url) + "\n", "codex"))
                      }
                    >
                      <Copy />
                      {copied === "codex" ? "已复制配置" : "复制 Codex 配置（TOML）"}
                    </button>
                    <p>
                      若客户端询问，请为本次游戏允许 apply_scene_actions 和
                      send_chat_message。连接成功后，画布会单独确认首次编辑。
                    </p>
                    <h3>把游戏任务交给 Agent</h3>
                    <p>其他客户端请复制当前需求和场景说明，发到 Agent 对话里。让它先读取场景，边搭建边检查。</p>
                    <button className="gs-choice" onClick={() => run(copy(playPrompt, "task"))}>
                      <Clipboard />
                      {copied === "task" ? "已复制" : "复制游戏任务与操作指引"}
                    </button>
                  </details>
                  <div className="gs-line">
                    <small>
                      {s.agent
                        ? s.agent + (s.editConfirmed ? " · 已验证编辑" : " · 等待首次编辑")
                        : "正在等待 Agent 连接"}
                    </small>
                    <button
                      onClick={() => {
                        s.disconnect();
                        open(null);
                      }}
                    >
                      <Unplug />
                      断开
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {modal === "check" && (
            <>
              <p>{ruleInfo}</p>
              <p>下方检查根据地形和跳跃范围判断。可以自动试玩一遍，验证路线。</p>
              {!s.locked && (
                <button className="gs-choice" onClick={() => open("review")}>
                  <Route />
                  {s.review.result ? "查看试玩轨迹与复测" : "自动试玩"}
                  <ChevronRight />
                </button>
              )}
              {checks.length ? (
                checks.map((c, i) => <p key={i}>· {c}</p>)
              ) : (
                <p>已找到玩家、可站立的地面与出口。没有发现明显断路。</p>
              )}
              {stats && (
                <div className="gs-stats">
                  <div>{stats.camera}</div>
                  <div>
                    {stats.triangles.toLocaleString()} 个三角面 · {stats.drawCalls} 次绘制
                  </div>
                  {stats.frameP95ms != null && (
                    <div>
                      最近 {stats.frames} 帧的 P95 帧耗时为 {stats.frameP95ms} ms
                    </div>
                  )}
                </div>
              )}
              {s.lastRun && (
                <p>
                  上次试玩 ·{" "}
                  {(() => {
                    const r = JSON.parse(s.lastRun).runtime;
                    return r
                      ? [
                          r.won ? "通关" : r.timedOut ? "时间到" : "未通关",
                          r.time + " 秒",
                          "收集 " + (r.collectedCount ?? r.collected.length) + "/" + r.total,
                          "跌落 " + r.falls + " 次",
                        ].join(" · ")
                      : "未记录";
                  })()}
                </p>
              )}
              <button
                className="primary"
                onClick={() => {
                  const current = (s.playing ? report : s.lastRun || report) || "";
                  if (s.playing) run(s.request([{ type: "stop" }]));
                  suggestion("请根据这次游戏检查与试玩结果复查，说明你会怎样调整。" + current.slice(0, 1000));
                  open(null);
                  feedback();
                }}
              >
                <MessageSquare />
                带上报告反馈
              </button>
            </>
          )}
          {modal === "help" && (
            <>
              <h3>先体验，再指出想改的地方</h3>
              <p>
                点击「自动试玩」可找路并记录轨迹。修改玩法后会按原输入复测。点击首次偏离或跌落事件可以定位到对应时刻。
              </p>
              <p>
                拖动空白处旋转，右键平移，滚轮缩放。点物体后，选中的对象会跟着反馈发送。按 F 聚焦，Esc 取消，Ctrl Z
                撤销。
              </p>
              <p>
                试玩时使用方向键或 WASD 移动，空格跳跃。按画面提示完成目标。Agent
                逐步试玩时，按“我来接手”可继续当前一局。停止后回到编辑状态。
              </p>
              <p>
                连接自己的 Agent
                后，你可以观察每次实际修改。暂停后可继续发消息，待你允许再让它操作。示例演示只分步显示场景。
              </p>
              <p>
                <a href="/game-lab/quickstart.md" download>
                  下载游戏 Agent 指南
                </a>
                　
                <a href="/game-lab/NOTICE.txt" target="_blank" rel="noopener">
                  开源许可
                </a>
              </p>
              <button className="primary" onClick={() => open("connect")}>
                <Cable />
                管理 Agent 连接
              </button>
            </>
          )}
          {modal !== "review" && s.problem && <p role="alert">{s.problem}</p>}
        </Overlay>
      )}
    </main>
  );
}
