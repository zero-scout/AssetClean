import { useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Boxes,
  Check,
  ChevronRight,
  Dices,
  Globe2,
  Library,
  MapPin,
  Plus,
  Search,
  WandSparkles,
} from "lucide-react";
import {
  catalog,
  category,
  byHash,
  findAssets,
  starts,
  themeName,
  shapeName,
  levelName,
  goalName,
  worlds,
  levels,
  layouts,
  goals,
  design,
  type Blueprint,
  type World,
  type KitAsset,
  type KitAction,
} from "../../../../../packages/game-kit";
import { newId, type Entity, type Vec } from "../model";
import type { Session } from "../session";
import { assemble } from "./assemble";
import { parseBrief } from "./brief";
import "./kits.css";

export type KitPanel = "create" | "library";
type Props = { s: Session; which: KitPanel; close: () => void; created: () => void };

export function KitShortcuts({ s, show }: { s: Session; show: (which: KitPanel) => void }) {
  return (
    <div className="gk-shortcuts">
      <button type="button" disabled={s.locked} data-testid="kit-new" onClick={() => show("create")}>
        <WandSparkles />
        <span>快速搭建</span>
      </button>
      <button type="button" disabled={s.locked} data-testid="kit-library" onClick={() => show("library")}>
        <Boxes />
        素材库 <small>{catalog.length}</small>
      </button>
    </div>
  );
}

const output = (e: unknown) => (e instanceof Error ? e.message : "请稍后重试");
const src = "/game-lab/kay/";
const imageFor = (w: World) => src + "start-" + w + ".webp";
function recipe(s: Session): Blueprint | undefined {
  try {
    if (s.doc.recipe) return design(s.doc.recipe);
  } catch {
    /* Ignore metadata in incompatible imports. */
  }
  return undefined;
}

function Creation({ s, created }: Pick<Props, "s" | "created">) {
  const [spec, set] = useState<Blueprint>(() => recipe(s) ?? starts.forest);
  const [text, setText] = useState("");
  const [applied, setApplied] = useState("");
  const pendingBrief = !!text.trim() && text !== applied;
  const [message, status] = useState("");
  const [error, warn] = useState("");
  const [working, progress] = useState(false);
  const pending = useRef(false);
  const current = s.doc.objects.length === 0 && s.slot >= 3;
  const change = (v: Partial<Blueprint>) => {
    let base = spec;
    if (pendingBrief) {
      try {
        base = parseBrief(text, spec);
      } catch {
        /* Explicit settings can replace an unrecognized request. */
      }
      setApplied(text);
    }
    set({ ...base, ...v });
    if (v.world) {
      setText("");
      setApplied("");
    }
    warn("");
    status("");
  };
  const analyze = () => {
    try {
      const draft = parseBrief(text, spec);
      set(draft);
      setApplied(text);
      warn("");
      status(
        [
          themeName[draft.world],
          shapeName[draft.layout],
          goalName[draft.goal],
          draft.count + (draft.goal === "collect" ? " 枚" : " 段"),
          levelName[draft.level],
          draft.timeLimit ? draft.timeLimit + " 秒" : "不限时",
        ].join(" · "),
      );
    } catch (e) {
      status("");
      warn(output(e));
    }
  };
  const build = async () => {
    if (pending.current || s.locked) return;
    pending.current = true;
    progress(true);
    warn("");
    try {
      const final = pendingBrief ? parseBrief(text, spec) : design(spec);
      if (current) await s.request([{ type: "build", spec: final }]);
      else await s.create(assemble(final));
      created();
      if (final.goal !== "explore") void s.checkGame({ mode: "auto" }, "background").catch(s.fail);
    } catch (e) {
      warn(output(e));
    } finally {
      pending.current = false;
      progress(false);
    }
  };
  return (
    <div className="gk-content gk-create" aria-busy={working}>
      <form
        className="gk-brief"
        onSubmit={(e) => {
          e.preventDefault();
          analyze();
        }}
      >
        <label htmlFor="gk-brief-text">用一句话设置关卡</label>
        <div>
          <WandSparkles />
          <input
            id="gk-brief-text"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              status("");
              warn("");
            }}
            placeholder="太空迷宫，收集 5 颗晶石"
            maxLength={180}
            autoComplete="off"
          />
          <button type="submit" disabled={!text.trim() || working}>
            填入设置 <ArrowRight />
          </button>
        </div>
        <small role="status">
          {message ||
            (pendingBrief
              ? "创建时会读取这句话。也可点「填入设置」先核对参数。"
              : "本地识别主题、玩法、数量和时间。也可直接选下面的预设。")}
        </small>
      </form>
      <div className="gk-presets" role="group" aria-label="场景预设">
        {worlds.map((w) => (
          <button
            type="button"
            key={w}
            data-world={w}
            aria-pressed={spec.world === w}
            onClick={() => change(starts[w])}
          >
            <img src={imageFor(w)} width={640} height={400} alt="" />
            <span>
              <b>{themeName[w]}</b>
              <small>
                {shapeName[starts[w].layout]} · {goalName[starts[w].goal]}
              </small>
            </span>
            {spec.world === w && (
              <i>
                <Check />
              </i>
            )}
          </button>
        ))}
      </div>
      <fieldset className="gk-options" disabled={working}>
        <label className="gk-name">
          游戏名称
          <input value={spec.title} maxLength={80} onChange={(e) => change({ title: e.target.value })} />
        </label>
        <label>
          地图
          <select value={spec.layout} onChange={(e) => change({ layout: e.target.value as Blueprint["layout"] })}>
            {layouts.map((v) => (
              <option key={v} value={v}>
                {shapeName[v]}
              </option>
            ))}
          </select>
        </label>
        <label>
          游戏目标
          <select
            value={spec.goal}
            onChange={(e) =>
              change({
                goal: e.target.value as Blueprint["goal"],
                checkpoints: e.target.value === "collect",
                ...(e.target.value === "explore" ? { timeLimit: 0 } : {}),
              })
            }
          >
            {goals.map((v) => (
              <option key={v} value={v}>
                {goalName[v]}
              </option>
            ))}
          </select>
        </label>
        <label>
          难度
          <select value={spec.level} onChange={(e) => change({ level: e.target.value as Blueprint["level"] })}>
            {levels.map((v) => (
              <option key={v} value={v}>
                {levelName[v]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {spec.goal === "collect" ? "晶石数量" : "路线长度"}
          <select value={spec.count} onChange={(e) => change({ count: +e.target.value })}>
            {Array.from({ length: 8 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
                {spec.goal === "collect" ? " 枚" : " 段"}
              </option>
            ))}
          </select>
        </label>
        <label>
          限时秒数 · 0 不限
          <input
            type="number"
            min={0}
            max={600}
            step={1}
            value={spec.timeLimit || ""}
            placeholder="0"
            disabled={spec.goal === "explore"}
            onChange={(e) => change({ timeLimit: +e.target.value })}
          />
        </label>
        <label>
          地图编号
          <span className="gk-seed">
            <input
              type="number"
              min={1}
              max={999999}
              value={spec.seed || ""}
              onChange={(e) => change({ seed: +e.target.value })}
            />
            <button
              type="button"
              onClick={() => change({ seed: 1 + Math.floor(Math.random() * 999999) })}
              aria-label="随机地图编号"
              title="随机地图编号"
            >
              <Dices />
            </button>
          </span>
        </label>
        <label className="gk-check">
          <input
            type="checkbox"
            checked={spec.goal === "collect" && spec.checkpoints}
            disabled={spec.goal !== "collect"}
            onChange={(e) => change({ checkpoints: e.target.checked })}
          />
          晶石作复活点
        </label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="gk-actions">
        <small>
          {current
            ? "搭建到当前空白项目，可撤销。"
            : s.bridge
              ? "保留原项目。新建会断开当前 Agent。"
              : "保留原项目，新游戏另存到本机。"}
          {spec.goal !== "explore" ? "生成后自动试玩。" : ""}
        </small>
        <button
          className="primary"
          type="button"
          disabled={s.locked || working}
          onClick={build}
          data-testid="kit-generate"
        >
          {working ? "正在搭建…" : pendingBrief ? "按描述创建" : current ? "搭建到当前项目" : "创建可玩游戏"}
          <ChevronRight />
        </button>
      </div>
    </div>
  );
}

type Place = Extract<KitAction, { type: "place" }>;
function anchor(s: Session) {
  return (
    s.entity ??
    s.doc.objects.find((o) => o.role === "player" && !o.hidden) ??
    s.doc.objects.find((o) => o.role === "solid" && !o.hidden)
  );
}

function initialPosition(s: Session): Vec {
  const a = anchor(s);
  if (!a) return [0, 0, 0];
  const [x, y, z] = a.position,
    [w, h] = a.scale;
  if (a.role === "solid") return [x, +(y + h / 2).toFixed(3), z];
  const px = +(x + Math.min(4, Math.max(1.25, w / 2 + 1))).toFixed(3);
  const found = s.doc.objects
    .filter(
      (o) =>
        !o.hidden &&
        o.role === "solid" &&
        Math.abs(o.position[0] - px) <= o.scale[0] / 2 &&
        Math.abs(o.position[2] - z) <= o.scale[2] / 2 &&
        o.position[1] + o.scale[1] / 2 <= y + 0.25,
    )
    .map((o) => o.position[1] + o.scale[1] / 2);
  return [px, +(found.length ? Math.max(...found) : y - h / 2).toFixed(3), z];
}
function Thumb({ item }: { item: KitAsset }) {
  const pos = ((item.index % 9) / 8) * 100 + "% " + (Math.floor(item.index / 9) / 7) * 100 + "%";
  return <span className="gk-thumb" aria-hidden="true" style={{ backgroundPosition: pos }} />;
}
function changeable(entity?: Entity) {
  return entity && !entity.locked && !entity.hidden && entity.role === "prop";
}

function LibraryPanel({ s, close }: Pick<Props, "s" | "close">) {
  const [world, filter] = useState<World>();
  const [query, search] = useState("");
  const [selected, pick] = useState(s.entity?.asset ? byHash.get(s.entity.asset)?.id : undefined);
  const [override, resize] = useState<string>();
  const [at, move] = useState(() => initialPosition(s).map(String));
  const [role, useAs] = useState<Place["role"]>("prop");
  const [error, warn] = useState("");
  const [working, progress] = useState(false);
  const pending = useRef(false);
  const results = useMemo(() => findAssets(query, world), [query, world]);
  const item = results.find((v) => v.id === selected) ?? results[0];
  const position = anchor(s);
  const size = override ?? (item ? String(Math.max(...item.scale)) : "");
  const e = s.entity;
  const list = useRef<HTMLDivElement>(null);
  function reset() {
    warn("");
    pick(undefined);
    resize(undefined);
    if (list.current) list.current.scrollTop = 0;
  }
  const apply = async (swap: boolean) => {
    if (!item || pending.current || s.locked) return;
    pending.current = true;
    progress(true);
    warn("");
    try {
      if (swap) {
        if (!e || !changeable(e) || s.entity !== e) throw Error("请先选中可编辑的装饰物");
        await s.request([{ type: "swap", id: e.id, key: item.id }]);
        s.choose(e.id);
      } else {
        if (at.some((v) => !v.trim())) throw Error("请填入 X、Y、Z 三个坐标");
        const id = newId();
        await s.request([{ type: "place", id, key: item.id, at: at.map(Number) as Vec, size: +size, role }]);
        s.choose(id, true);
      }
      close();
    } catch (e) {
      warn(output(e));
    } finally {
      pending.current = false;
      progress(false);
    }
  };
  return (
    <div className="gk-content" aria-busy={working}>
      <div className="gk-catalog-head">
        <label className="gk-search">
          <Search />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              reset();
            }}
            placeholder="搜索风车、载具、太空…"
            aria-label="搜索素材"
            maxLength={64}
          />
          <small>{results.length}</small>
        </label>
        <div className="gk-worlds" role="group" aria-label="素材主题">
          <button
            onClick={() => {
              filter(undefined);
              reset();
            }}
            aria-pressed={!world}
          >
            全部
          </button>
          {worlds.map((w) => (
            <button
              key={w}
              aria-pressed={world === w}
              onClick={() => {
                filter(w);
                reset();
              }}
            >
              {themeName[w]}
            </button>
          ))}
        </div>
      </div>
      {item ? (
        <div className="gk-catalog">
          <div className="gk-grid" ref={list} aria-label="素材列表">
            {results.map((m) => (
              <button
                type="button"
                key={m.id}
                aria-pressed={item === m}
                onClick={() => {
                  pick(m.id);
                  resize(undefined);
                  warn("");
                }}
                data-asset={m.id}
              >
                <Thumb item={m} />
                <span>{m.label}</span>
              </button>
            ))}
          </div>
          <div className="gk-inspect">
            <div className="gk-desc">
              <Thumb item={item} />
              <div>
                <b>{item.label}</b>
                <small>
                  {themeName[item.world]} · {category[item.type]}
                </small>
                <code>{item.id}</code>
              </div>
            </div>
            <div className="gk-fields">
              <label>
                用途
                <select aria-label="素材用途" value={role} onChange={(e) => useAs(e.target.value as Place["role"])}>
                  <option value="prop">装饰</option>
                  <option value="solid">实体碰撞</option>
                  <option value="pickup">收集物</option>
                </select>
              </label>
              <label>
                最长边 (米)
                <input
                  type="number"
                  min=".15"
                  max="20"
                  step=".1"
                  value={size}
                  onChange={(e) => resize(e.target.value)}
                />
              </label>
            </div>
            <div className="gk-anchor">
              <MapPin />
              <span title={position?.name}>
                底部坐标 · {position?.name ?? "原点"}
                {position && position.role !== "solid" ? "旁" : ""}
              </span>
            </div>
            <div className="gk-fields">
              {["X", "Y", "Z"].map((label, i) => (
                <label key={label}>
                  {label}
                  <input
                    type="number"
                    aria-label={"素材坐标 " + label}
                    step=".1"
                    min="-1000"
                    max="1000"
                    value={at[i]}
                    onChange={(e) => move(at.map((v, j) => (j === i ? e.target.value : v)))}
                  />
                </label>
              ))}
            </div>
            {error && <p role="alert">{error}</p>}
            <button
              className="primary"
              type="button"
              disabled={s.locked || working}
              onClick={() => apply(false)}
              data-testid="kit-place"
            >
              <Plus />
              {working ? "处理中…" : "放入场景"}
            </button>
            {changeable(e) && (
              <button
                className="gk-swap"
                type="button"
                disabled={s.locked || working || e?.asset === item.hash}
                title="保留原对象位置、朝向和最长边，仅换外观"
                onClick={() => apply(true)}
                data-testid="kit-replace"
              >
                <span>替换「{e?.name}」外观</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="gk-nothing">
          <Search />
          <b>没有找到匹配素材</b>
          <button
            onClick={() => {
              search("");
              filter(undefined);
              reset();
            }}
          >
            清空筛选
          </button>
        </div>
      )}
      <div className="gk-credit">
        <Globe2 />
        <span>KayKit · CC0 · 模型随项目一起导出</span>
        <a href={src + "NOTICE.txt"} target="_blank" rel="noreferrer">
          来源与许可
        </a>
      </div>
    </div>
  );
}

export function GameKits(props: Props) {
  const [tab, select] = useState(props.which);
  return (
    <div className="gs-kits">
      <div className="gk-tab" role="group" aria-label="创作方式">
        <button
          type="button"
          onClick={() => select("create")}
          disabled={props.s.locked}
          aria-pressed={tab === "create"}
        >
          <WandSparkles />
          搭建关卡
        </button>
        <button
          type="button"
          onClick={() => select("library")}
          disabled={props.s.locked}
          aria-pressed={tab === "library"}
        >
          <Library />
          素材库 · {catalog.length}
        </button>
      </div>
      {tab === "create" ? <Creation {...props} /> : <LibraryPanel {...props} />}
    </div>
  );
}
