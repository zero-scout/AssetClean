import { useId, type MouseEvent, type ReactNode } from "react";

/* ==========================================================================
   官网演示用的游戏界面（矢量画的“七日签到”弹窗）
   - 四套皮：换皮演示里切换；文字不变（和真实换皮一样只换图）
   - 每个部件可以点：data-part 对应演示里的图层名
   ========================================================================== */

export type ArtTheme = "violet" | "festival" | "ocean" | "night";
export type PartId = "bg" | "hud_gold" | "sp_panel" | "title" | "btn_close" | "days" | "btn_day3" | "btn_get";

type Pair = [string, string];
export type Palette = {
  sky: Pair;
  hill: Pair;
  bokeh: [string, string, string];
  rim: Pair;
  rimDark: string;
  panel: Pair;
  lattice: string;
  ribbon: Pair;
  ribbonDark: string;
  title: string;
  card: Pair;
  cardHead: string;
  cardHeadText: string;
  cardText: string;
  special: Pair;
  button: Pair;
  buttonDark: string;
  close: Pair;
  closeDark: string;
};

export const THEMES: Record<ArtTheme, { label: string; palette: Palette }> = {
  violet: {
    label: "紫金（原皮）",
    palette: {
      sky: ["#1d1540", "#51307f"], hill: ["#33205f", "#150d2c"], bokeh: ["#ff9ad5", "#8fb8ff", "#ffd36e"],
      rim: ["#ffe9a8", "#dc9a32"], rimDark: "#7a4b12", panel: ["#7048b8", "#3a226f"], lattice: "#ffffff",
      ribbon: ["#ff7d5c", "#de3d4e"], ribbonDark: "#86182b", title: "#fffbea",
      card: ["#fffaf0", "#f2d9ac"], cardHead: "#f0c070", cardHeadText: "#4a2505", cardText: "#663a0a",
      special: ["#ffd76e", "#ff8f3d"], button: ["#86e86e", "#2ea34b"], buttonDark: "#1b6630", close: ["#ff7272", "#c62a3b"], closeDark: "#6e1220",
    },
  },
  festival: {
    label: "新春",
    palette: {
      sky: ["#3b0910", "#8f1d25"], hill: ["#5e111a", "#270508"], bokeh: ["#ffcf5a", "#ff7a5a", "#ffe9a8"],
      rim: ["#fff2b8", "#e6a024"], rimDark: "#7a4708", panel: ["#d0362f", "#8a1418"], lattice: "#ffd36e",
      ribbon: ["#ffdc72", "#e9a11c"], ribbonDark: "#8a4c00", title: "#fff9ea",
      card: ["#fff7e6", "#ffd89c"], cardHead: "#c81e1e", cardHeadText: "#fff7e6", cardText: "#8a220c",
      special: ["#ffe27a", "#ff8a2a"], button: ["#ffd84f", "#f08a18"], buttonDark: "#93470a", close: ["#ffd84f", "#e0891a"], closeDark: "#7a3c04",
    },
  },
  ocean: {
    label: "夏日",
    palette: {
      sky: ["#05344d", "#1ba3ba"], hill: ["#0e6378", "#052f3f"], bokeh: ["#9ff3ff", "#ffffff", "#ffe08a"],
      rim: ["#effdff", "#5ec9e0"], rimDark: "#1a6a80", panel: ["#2fa3c8", "#135c84"], lattice: "#ffffff",
      ribbon: ["#ffa36e", "#ff5a4d"], ribbonDark: "#a12f29", title: "#ffffff",
      card: ["#f4fdff", "#c9edf6"], cardHead: "#0e7490", cardHeadText: "#ffffff", cardText: "#0c4a6e",
      special: ["#ffe57a", "#ffad38"], button: ["#ffdc4f", "#ff9f1c"], buttonDark: "#9c5800", close: ["#ff8070", "#e0473a"], closeDark: "#7c1d16",
    },
  },
  night: {
    label: "暗夜",
    palette: {
      sky: ["#0a0a14", "#2c2042"], hill: ["#1d1629", "#07060c"], bokeh: ["#ff8a2a", "#b07cff", "#ffd36e"],
      rim: ["#e2d2ff", "#7a5ccb"], rimDark: "#33245f", panel: ["#33294f", "#17111f"], lattice: "#b07cff",
      ribbon: ["#ff9a3c", "#c44e0a"], ribbonDark: "#4f1c03", title: "#fff3e3",
      card: ["#40345e", "#271e3b"], cardHead: "#ff8a2a", cardHeadText: "#1c0c02", cardText: "#ffd9a8",
      special: ["#ff9a3d", "#b04aff"], button: ["#b583ff", "#6a3fd1"], buttonDark: "#33197a", close: ["#ff9a3c", "#c44e0a"], closeDark: "#4f1c03",
    },
  },
};

const W0 = 1280;
const H = 720;
const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

/** 部件在 1280×720 设计稿里的位置（画布更宽时弹窗居中、左上角的 HUD 贴边）。 */
const FRAMES: Record<PartId, { x: number; y: number; w: number; h: number; anchor: "center" | "left" | "full" }> = {
  bg: { x: 0, y: 0, w: W0, h: H, anchor: "full" },
  hud_gold: { x: 36, y: 28, w: 212, h: 50, anchor: "left" },
  sp_panel: { x: 290, y: 118, w: 700, h: 520, anchor: "center" },
  title: { x: 392, y: 74, w: 496, h: 92, anchor: "center" },
  btn_close: { x: 944, y: 100, w: 68, h: 68, anchor: "center" },
  days: { x: 340, y: 214, w: 600, h: 294, anchor: "center" },
  btn_day3: { x: 648, y: 214, w: 138, h: 140, anchor: "center" },
  btn_get: { x: 520, y: 532, w: 240, h: 78, anchor: "center" },
};

export function partFrame(id: PartId, width = W0) {
  const frame = FRAMES[id];
  if (frame.anchor === "full") return { x: 0, y: 0, w: width, h: H };
  if (frame.anchor === "left") return { x: frame.x, y: frame.y, w: frame.w, h: frame.h };
  return { x: frame.x + (width - W0) / 2, y: frame.y, w: frame.w, h: frame.h };
}

type Reward = "coins" | "gems" | "heart" | "gift" | "chest";
const DAYS: Array<{ day: number; reward: Reward; amount: string; state: "got" | "today" | "next" }> = [
  { day: 1, reward: "coins", amount: "×100", state: "got" },
  { day: 2, reward: "gems", amount: "×20", state: "got" },
  { day: 3, reward: "coins", amount: "×300", state: "today" },
  { day: 4, reward: "heart", amount: "×5", state: "next" },
  { day: 5, reward: "gift", amount: "×1", state: "next" },
  { day: 6, reward: "gems", amount: "×50", state: "next" },
  { day: 7, reward: "chest", amount: "神秘宝箱", state: "next" },
];

/* ---------- 小图标 ---------- */

function starPath(cx: number, cy: number, outer: number, inner: number, points = 5) {
  let d = "";
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI / points) * i - Math.PI / 2;
    d += `${i === 0 ? "M" : "L"}${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
  }
  return `${d}Z`;
}

function Coin({ k, cx, cy, r }: { k: string; cx: number; cy: number; r: number }) {
  return (
    <g>
      <ellipse cx={cx} cy={cy + r * 0.16} rx={r} ry={r * 0.98} fill="#b8650a" />
      <circle cx={cx} cy={cy} r={r} fill={`url(#${k}coin)`} stroke="#b8650a" strokeWidth={r * 0.08} />
      <circle cx={cx} cy={cy} r={r * 0.7} fill="none" stroke="#fff3c0" strokeOpacity={0.55} strokeWidth={r * 0.07} />
      <path d={starPath(cx, cy + r * 0.02, r * 0.44, r * 0.2)} fill="#f2a218" stroke="#c4780a" strokeWidth={r * 0.06} strokeLinejoin="round" />
      <ellipse cx={cx - r * 0.36} cy={cy - r * 0.42} rx={r * 0.26} ry={r * 0.14} fill="#fff" opacity={0.7} transform={`rotate(-32 ${cx - r * 0.36} ${cy - r * 0.42})`} />
    </g>
  );
}

function CoinPile({ k, cx, cy, s }: { k: string; cx: number; cy: number; s: number }) {
  const r = s * 0.36;
  return (
    <g>
      <Coin k={k} cx={cx - s * 0.3} cy={cy + s * 0.12} r={r} />
      <Coin k={k} cx={cx + s * 0.3} cy={cy + s * 0.14} r={r} />
      <Coin k={k} cx={cx} cy={cy - s * 0.12} r={r * 1.05} />
    </g>
  );
}

export function Gem({ k, cx, cy, s }: { k: string; cx: number; cy: number; s: number }) {
  const p = (x: number, y: number) => `${(cx + x * s).toFixed(1)} ${(cy + y * s).toFixed(1)}`;
  return (
    <g strokeLinejoin="round">
      <path d={`M${p(-0.5, -0.18)}L${p(-0.26, -0.46)}L${p(0.26, -0.46)}L${p(0.5, -0.18)}L${p(0, 0.52)}Z`} fill={`url(#${k}gem)`} stroke="#1d4fb8" strokeWidth={s * 0.05} />
      <path d={`M${p(-0.5, -0.18)}L${p(0.5, -0.18)}`} stroke="#e8fbff" strokeOpacity={0.7} strokeWidth={s * 0.03} />
      <path d={`M${p(-0.26, -0.46)}L${p(-0.14, -0.18)}L${p(0, 0.52)}L${p(-0.5, -0.18)}Z`} fill="#0b2f7a" opacity={0.22} />
      <path d={`M${p(0.26, -0.46)}L${p(0.14, -0.18)}L${p(0, 0.52)}L${p(0.5, -0.18)}Z`} fill="#ffffff" opacity={0.18} />
      <path d={`M${p(-0.14, -0.18)}L${p(-0.06, -0.46)}L${p(0.06, -0.46)}L${p(0.14, -0.18)}Z`} fill="#ffffff" opacity={0.45} />
      <path d={`M${p(-0.36, -0.22)}L${p(-0.22, -0.4)}`} stroke="#fff" strokeWidth={s * 0.05} strokeLinecap="round" opacity={0.85} />
    </g>
  );
}

function Heart({ k, cx, cy, s }: { k: string; cx: number; cy: number; s: number }) {
  const d = `M${cx} ${cy + s * 0.42} C${cx - s * 0.62} ${cy + s * 0.02} ${cx - s * 0.56} ${cy - s * 0.5} ${cx - s * 0.2} ${cy - s * 0.42} C${cx - s * 0.06} ${cy - s * 0.4} ${cx} ${cy - s * 0.28} ${cx} ${cy - s * 0.2} C${cx} ${cy - s * 0.28} ${cx + s * 0.06} ${cy - s * 0.4} ${cx + s * 0.2} ${cy - s * 0.42} C${cx + s * 0.56} ${cy - s * 0.5} ${cx + s * 0.62} ${cy + s * 0.02} ${cx} ${cy + s * 0.42}Z`;
  return (
    <g>
      <path d={d} fill={`url(#${k}heart)`} stroke="#9e1030" strokeWidth={s * 0.05} strokeLinejoin="round" />
      <ellipse cx={cx - s * 0.24} cy={cy - s * 0.2} rx={s * 0.12} ry={s * 0.07} fill="#fff" opacity={0.75} transform={`rotate(-35 ${cx - s * 0.24} ${cy - s * 0.2})`} />
    </g>
  );
}

function Gift({ cx, cy, s }: { cx: number; cy: number; s: number }) {
  return (
    <g strokeLinejoin="round">
      <rect x={cx - s * 0.4} y={cy - s * 0.08} width={s * 0.8} height={s * 0.5} rx={s * 0.06} fill="#4b9cf0" stroke="#1f5fb0" strokeWidth={s * 0.045} />
      <rect x={cx - s * 0.47} y={cy - s * 0.24} width={s * 0.94} height={s * 0.2} rx={s * 0.05} fill="#6cb6ff" stroke="#1f5fb0" strokeWidth={s * 0.045} />
      <rect x={cx - s * 0.08} y={cy - s * 0.24} width={s * 0.16} height={s * 0.66} fill="#ff5c7c" stroke="#b01e44" strokeWidth={s * 0.035} />
      <path d={`M${cx} ${cy - s * 0.24} C${cx - s * 0.36} ${cy - s * 0.6} ${cx - s * 0.46} ${cy - s * 0.26} ${cx} ${cy - s * 0.24} C${cx + s * 0.46} ${cy - s * 0.26} ${cx + s * 0.36} ${cy - s * 0.6} ${cx} ${cy - s * 0.24}Z`} fill="#ff6f8b" stroke="#b01e44" strokeWidth={s * 0.04} />
      <rect x={cx - s * 0.4} y={cy - s * 0.21} width={s * 0.3} height={s * 0.05} rx={s * 0.025} fill="#fff" opacity={0.5} />
    </g>
  );
}

export function Chest({ k, cx, cy, s, glow = true }: { k: string; cx: number; cy: number; s: number; glow?: boolean }) {
  const w = s * 1.24;
  const h = s * 0.62;
  const x = cx - w / 2;
  const y = cy - h * 0.25;
  return (
    <g strokeLinejoin="round">
      {glow && <circle cx={cx} cy={cy - s * 0.05} r={s * 0.9} fill={`url(#${k}rays)`} />}
      <path d={`M${x} ${y} Q${cx} ${y - h * 1.05} ${x + w} ${y} Z`} fill={`url(#${k}wood)`} stroke="#5c2c0c" strokeWidth={s * 0.04} />
      <rect x={x} y={y} width={w} height={h} rx={s * 0.06} fill={`url(#${k}wood)`} stroke="#5c2c0c" strokeWidth={s * 0.04} />
      <rect x={x - s * 0.02} y={y - s * 0.04} width={w + s * 0.04} height={s * 0.1} rx={s * 0.03} fill={`url(#${k}goldband)`} stroke="#8a5408" strokeWidth={s * 0.03} />
      {[0.12, 0.88].map((t) => (
        <rect key={t} x={x + w * t - s * 0.06} y={y - h * 0.5} width={s * 0.12} height={h * 1.5} rx={s * 0.03} fill={`url(#${k}goldband)`} stroke="#8a5408" strokeWidth={s * 0.03} />
      ))}
      <rect x={cx - s * 0.11} y={y - s * 0.02} width={s * 0.22} height={s * 0.26} rx={s * 0.05} fill={`url(#${k}goldband)`} stroke="#8a5408" strokeWidth={s * 0.03} />
      <circle cx={cx} cy={y + s * 0.1} r={s * 0.035} fill="#5c2c0c" />
      <path d={`M${x + w * 0.22} ${y - h * 0.42} Q${cx} ${y - h * 0.86} ${x + w * 0.78} ${y - h * 0.42}`} fill="none" stroke="#fff" strokeOpacity={0.35} strokeWidth={s * 0.04} strokeLinecap="round" />
      {glow && (
        <>
          <path d={starPath(cx + s * 0.62, cy - s * 0.5, s * 0.12, s * 0.035, 4)} fill="#fff6c8" className="art-twinkle" />
          <path d={starPath(cx - s * 0.66, cy - s * 0.2, s * 0.09, s * 0.03, 4)} fill="#fff6c8" className="art-twinkle d2" />
        </>
      )}
    </g>
  );
}

function RewardIcon({ k, reward, cx, cy, s }: { k: string; reward: Reward; cx: number; cy: number; s: number }) {
  if (reward === "coins") return <CoinPile k={k} cx={cx} cy={cy} s={s} />;
  if (reward === "gems") return <Gem k={k} cx={cx} cy={cy} s={s * 0.9} />;
  if (reward === "heart") return <Heart k={k} cx={cx} cy={cy} s={s * 0.95} />;
  if (reward === "gift") return <Gift cx={cx} cy={cy + s * 0.04} s={s} />;
  return <Chest k={k} cx={cx} cy={cy + s * 0.06} s={s} />;
}

/* ---------- 共用的渐变 ---------- */

function Defs({ k, p }: { k: string; p: Palette }) {
  const v = (id: string, [a, b]: Pair) => (
    <linearGradient id={k + id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stopColor={a} />
      <stop offset="1" stopColor={b} />
    </linearGradient>
  );
  return (
    <defs>
      {v("sky", p.sky)}
      {v("hill", p.hill)}
      {v("rim", p.rim)}
      {v("panel", p.panel)}
      {v("ribbon", p.ribbon)}
      {v("card", p.card)}
      {v("btn", p.button)}
      {v("wood", ["#cf7d3e", "#8a481c"])}
      {v("goldband", ["#ffe792", "#d5961c"])}
      {v("digits", ["#fff6c4", "#ffb41f"])}
      <linearGradient id={`${k}special`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor={p.special[0]} />
        <stop offset="1" stopColor={p.special[1]} />
      </linearGradient>
      <radialGradient id={`${k}close`} cx="0.4" cy="0.35" r="0.7">
        <stop offset="0" stopColor={p.close[0]} />
        <stop offset="1" stopColor={p.close[1]} />
      </radialGradient>
      <radialGradient id={`${k}coin`} cx="0.35" cy="0.3" r="0.75">
        <stop offset="0" stopColor="#fff4b8" />
        <stop offset="0.45" stopColor="#ffcf3a" />
        <stop offset="1" stopColor="#ea920c" />
      </radialGradient>
      <linearGradient id={`${k}gem`} x1="0" y1="0" x2="0.4" y2="1">
        <stop offset="0" stopColor="#c4f6ff" />
        <stop offset="0.5" stopColor="#45b6ff" />
        <stop offset="1" stopColor="#2a5fd6" />
      </linearGradient>
      <radialGradient id={`${k}heart`} cx="0.4" cy="0.35" r="0.75">
        <stop offset="0" stopColor="#ffa3b2" />
        <stop offset="0.5" stopColor="#ff3d5f" />
        <stop offset="1" stopColor="#c4143a" />
      </radialGradient>
      <radialGradient id={`${k}rays`}>
        <stop offset="0" stopColor="#fff6c8" stopOpacity="0.85" />
        <stop offset="0.45" stopColor={p.special[0]} stopOpacity="0.35" />
        <stop offset="1" stopColor={p.special[0]} stopOpacity="0" />
      </radialGradient>
      <radialGradient id={`${k}bokeh`}>
        <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </radialGradient>
      <pattern id={`${k}lattice`} width="36" height="36" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <path d="M0 0H36M0 0V36" stroke={p.lattice} strokeWidth="1.5" />
      </pattern>
      <filter id={`${k}soft`} x="-20%" y="-20%" width="140%" height="160%">
        <feGaussianBlur stdDeviation="16" />
      </filter>
      <filter id={`${k}glow`} x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur stdDeviation="5" result="b" />
        <feMerge>
          <feMergeNode in="b" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    </defs>
  );
}

/* ---------- 各部件 ---------- */

function Background({ k, p, width }: { k: string; p: Palette; width: number }) {
  const bokeh = [
    [0.08, 0.22, 46, 0], [0.18, 0.62, 30, 1], [0.86, 0.18, 54, 2], [0.93, 0.56, 34, 0], [0.72, 0.84, 26, 1],
    [0.3, 0.12, 22, 2], [0.62, 0.1, 18, 0], [0.04, 0.84, 38, 2], [0.5, 0.92, 20, 1],
  ] as const;
  return (
    <g>
      <rect width={width} height={H} fill={`url(#${k}sky)`} />
      <g opacity={0.1}>
        {[-3, -1.5, 0, 1.5, 3].map((t) => (
          <path key={t} d={`M${width / 2} -60 L${width / 2 + t * 160 - 70} ${H} L${width / 2 + t * 160 + 70} ${H} Z`} fill="#fff" />
        ))}
      </g>
      {bokeh.map(([x, y, r, c], index) => (
        <circle key={index} cx={x * width} cy={y * H} r={r} fill={p.bokeh[c]} opacity={0.32} />
      ))}
      <path d={`M0 560 Q${width * 0.18} 492 ${width * 0.38} 556 T${width * 0.76} 540 T${width} 520 V${H} H0 Z`} fill={`url(#${k}hill)`} opacity={0.85} />
      <path d={`M0 618 Q${width * 0.28} 566 ${width * 0.54} 624 T${width} 600 V${H} H0 Z`} fill={p.hill[1]} opacity={0.9} />
      <rect width={width} height={H} fill="#0a0518" opacity={0.3} />
      {[[0.16, 0.36], [0.82, 0.32], [0.9, 0.74], [0.1, 0.66]].map(([x, y], index) => (
        <path key={index} d={starPath(x * width, y * H, 9, 2.6, 4)} fill="#fff7d6" className={`art-twinkle d${index % 3}`} />
      ))}
    </g>
  );
}

function Hud({ k }: { k: string }) {
  const digits = { fontFamily: FONT, fontWeight: 900, paintOrder: "stroke" as const, strokeLinejoin: "round" as const };
  return (
    <g>
      <rect x={36} y={28} width={212} height={50} rx={25} fill="#140a28" fillOpacity={0.55} stroke="#ffffff" strokeOpacity={0.18} strokeWidth={2} />
      <Coin k={k} cx={62} cy={52} r={19} />
      <text x={90} y={63} fontSize={27} fill={`url(#${k}digits)`} stroke="#5a3205" strokeWidth={5} style={digits}>12,345</text>
      <circle cx={226} cy={53} r={14} fill="#3fbf55" stroke="#1d6a2a" strokeWidth={2.5} />
      <path d="M226 46v14M219 53h14" stroke="#fff" strokeWidth={3.5} strokeLinecap="round" />
      <rect x={264} y={28} width={168} height={50} rx={25} fill="#140a28" fillOpacity={0.55} stroke="#ffffff" strokeOpacity={0.18} strokeWidth={2} />
      <Gem k={k} cx={290} cy={53} s={36} />
      <text x={316} y={63} fontSize={25} fill="#ffffff" stroke="#1d2a5a" strokeWidth={5} style={digits}>860</text>
    </g>
  );
}

function Panel({ k, p }: { k: string; p: Palette }) {
  const { x, y, w, h } = FRAMES.sp_panel;
  return (
    <g>
      <rect x={x + 6} y={y + 22} width={w - 12} height={h} rx={36} fill="#000" opacity={0.45} filter={`url(#${k}soft)`} />
      <rect x={x} y={y} width={w} height={h} rx={36} fill={`url(#${k}rim)`} stroke={p.rimDark} strokeWidth={4} />
      <rect x={x + 5} y={y + 4} width={w - 10} height={h * 0.3} rx={32} fill="#fff" opacity={0.18} />
      <rect x={x + 13} y={y + 13} width={w - 26} height={h - 26} rx={26} fill={`url(#${k}panel)`} stroke={p.rimDark} strokeWidth={3} />
      <rect x={x + 13} y={y + 13} width={w - 26} height={h - 26} rx={26} fill={`url(#${k}lattice)`} opacity={0.07} />
      <ellipse cx={x + w / 2} cy={y + 70} rx={w * 0.42} ry={70} fill="#fff" opacity={0.07} />
      {[[x + 24, y + 24], [x + w - 24, y + 24], [x + 24, y + h - 24], [x + w - 24, y + h - 24]].map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={8} fill={`url(#${k}special)`} stroke={p.rimDark} strokeWidth={2} />
      ))}
      <text x={x + w / 2} y={y + 80} textAnchor="middle" fontSize={19} fill="#fff" opacity={0.78} style={{ fontFamily: FONT }}>连续签到 7 天，第 7 天必得宝箱</text>
    </g>
  );
}

function Ribbon({ p, k }: { k: string; p: Palette }) {
  const cx = W0 / 2;
  const y = 82;
  return (
    <g strokeLinejoin="round">
      <path d={`M${cx - 248} ${y + 22} H${cx - 176} V${y + 86} H${cx - 248} L${cx - 226} ${y + 54} Z`} fill={p.ribbonDark} />
      <path d={`M${cx + 248} ${y + 22} H${cx + 176} V${y + 86} H${cx + 248} L${cx + 226} ${y + 54} Z`} fill={p.ribbonDark} />
      <path d={`M${cx - 200} ${y + 72} L${cx - 176} ${y + 86} V${y + 66} Z M${cx + 200} ${y + 72} L${cx + 176} ${y + 86} V${y + 66} Z`} fill="#000" opacity={0.35} />
      <path d={`M${cx - 204} ${y} Q${cx} ${y - 16} ${cx + 204} ${y} L${cx + 204} ${y + 72} Q${cx} ${y + 56} ${cx - 204} ${y + 72} Z`} fill={`url(#${k}ribbon)`} stroke={p.ribbonDark} strokeWidth={4} />
      <path d={`M${cx - 192} ${y + 10} Q${cx} ${y - 4} ${cx + 192} ${y + 10}`} fill="none" stroke="#fff" strokeOpacity={0.4} strokeWidth={3} strokeLinecap="round" />
      <text x={cx} y={y + 49} textAnchor="middle" fontSize={42} letterSpacing={6} fill={p.title} stroke={p.ribbonDark} strokeWidth={8} style={{ fontFamily: FONT, fontWeight: 900, paintOrder: "stroke", strokeLinejoin: "round" }}>七日签到</text>
    </g>
  );
}

function CloseButton({ k, p }: { k: string; p: Palette }) {
  const cx = 978;
  const cy = 134;
  return (
    <g>
      <circle cx={cx} cy={cy + 4} r={33} fill={p.closeDark} />
      <circle cx={cx} cy={cy} r={33} fill={`url(#${k}close)`} stroke={p.closeDark} strokeWidth={4} />
      <ellipse cx={cx - 8} cy={cy - 14} rx={16} ry={8} fill="#fff" opacity={0.4} />
      <path d={`M${cx - 11} ${cy - 11} L${cx + 11} ${cy + 11} M${cx + 11} ${cy - 11} L${cx - 11} ${cy + 11}`} stroke={p.closeDark} strokeWidth={11} strokeLinecap="round" />
      <path d={`M${cx - 11} ${cy - 11} L${cx + 11} ${cy + 11} M${cx + 11} ${cy - 11} L${cx - 11} ${cy + 11}`} stroke="#fff" strokeWidth={6.5} strokeLinecap="round" />
    </g>
  );
}

function DayCard({ k, p, day, reward, amount, state, x, y, w, h, onPick }: {
  k: string; p: Palette; day: number; reward: Reward; amount: string; state: "got" | "today" | "next";
  x: number; y: number; w: number; h: number; onPick?: (event: MouseEvent) => void;
}) {
  const big = day === 7;
  const clip = `${k}card${day}`;
  const cx = x + w / 2;
  return (
    <g className={onPick ? "art-part" : undefined} data-part={onPick ? "btn_day3" : undefined} onClick={onPick}>
      <clipPath id={clip}><rect x={x} y={y} width={w} height={h} rx={18} /></clipPath>
      <rect x={x} y={y + 4} width={w} height={h} rx={18} fill="#000" opacity={0.25} />
      <rect x={x} y={y} width={w} height={h} rx={18} fill={big ? `url(#${k}special)` : `url(#${k}card)`} />
      {big && <circle cx={cx} cy={y + 84} r={92} fill={`url(#${k}rays)`} clipPath={`url(#${clip})`} />}
      <rect x={x} y={y} width={w} height={32} fill={big ? p.ribbon[1] : p.cardHead} clipPath={`url(#${clip})`} />
      <text x={cx} y={y + 22} textAnchor="middle" fontSize={17} fill={big ? "#fff" : p.cardHeadText} style={{ fontFamily: FONT, fontWeight: 700 }}>第 {day} 天</text>
      <RewardIcon k={k} reward={reward} cx={cx} cy={y + 80} s={big ? 74 : 54} />
      <text x={cx} y={y + 126} textAnchor="middle" fontSize={big ? 20 : 19} fill={big ? "#fff" : p.cardText} stroke={big ? p.ribbonDark : "none"} strokeWidth={big ? 4 : 0} style={{ fontFamily: FONT, fontWeight: 800, paintOrder: "stroke" }}>{amount}</text>
      <rect x={x + 1.5} y={y + 1.5} width={w - 3} height={h - 3} rx={17} fill="none" stroke="#fff" strokeOpacity={0.5} strokeWidth={2} />
      {state === "got" && (
        <g>
          <rect x={x} y={y + 32} width={w} height={h - 32} fill="#1a0c30" opacity={0.48} clipPath={`url(#${clip})`} />
          <circle cx={cx} cy={y + 84} r={22} fill="#15803d" stroke="#fff" strokeWidth={3.5} />
          <path d={`M${cx - 10} ${y + 84} l7 7 l13 -14`} fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {state === "today" && (
        <g>
          <rect x={x - 3} y={y - 3} width={w + 6} height={h + 6} rx={21} fill="none" stroke="#fff6a8" strokeWidth={5} filter={`url(#${k}glow)`} className="art-pulse-ring" />
          <rect x={x + w - 50} y={y - 12} width={56} height={26} rx={13} fill="#ff4d5e" stroke="#fff" strokeWidth={2.5} />
          <text x={x + w - 22} y={y + 6} textAnchor="middle" fontSize={14} fill="#fff" style={{ fontFamily: FONT, fontWeight: 800 }}>今日</text>
        </g>
      )}
    </g>
  );
}

function ClaimButton({ k, p }: { k: string; p: Palette }) {
  const { x, y, w } = FRAMES.btn_get;
  const h = 70;
  return (
    <g className="art-breathe">
      <rect x={x} y={y + 7} width={w} height={h} rx={35} fill={p.buttonDark} />
      <rect x={x} y={y} width={w} height={h} rx={35} fill={`url(#${k}btn)`} stroke={p.buttonDark} strokeWidth={3.5} />
      <rect x={x + 12} y={y + 6} width={w - 24} height={h * 0.4} rx={22} fill="#fff" opacity={0.3} />
      <text x={x + w / 2} y={y + 47} textAnchor="middle" fontSize={32} letterSpacing={10} fill="#fff" stroke={p.buttonDark} strokeWidth={7} style={{ fontFamily: FONT, fontWeight: 900, paintOrder: "stroke", strokeLinejoin: "round" }}>领取</text>
    </g>
  );
}

/* ---------- 整张图 ---------- */

export function SignInArt({ theme = "violet", palette, width = W0, onPick, className }: {
  theme?: ArtTheme;
  /** 局部覆盖（网页换图演示用） */
  palette?: Partial<Palette>;
  width?: number;
  onPick?: (part: PartId) => void;
  className?: string;
}) {
  const k = `a${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const p = { ...THEMES[theme].palette, ...palette };
  const dx = (width - W0) / 2;
  const part = (id: PartId, children: ReactNode) => (
    <g
      className={onPick ? "art-part" : undefined}
      data-part={id}
      onClick={onPick ? (event) => { event.stopPropagation(); onPick(id); } : undefined}
    >
      {children}
    </g>
  );
  const pickDay = onPick ? (event: MouseEvent) => { event.stopPropagation(); onPick("btn_day3"); } : undefined;
  return (
    <svg className={`sign-art ${className ?? ""}`} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="游戏界面示例：七日签到弹窗" preserveAspectRatio="xMidYMid slice">
      <Defs k={k} p={p} />
      {part("bg", <Background k={k} p={p} width={width} />)}
      {part("hud_gold", <Hud k={k} />)}
      <g transform={`translate(${dx} 0)`}>
        {part("sp_panel", <Panel k={k} p={p} />)}
        {part("days", (
          <g>
            {DAYS.map((item, index) => {
              const row = index < 4 ? 0 : 1;
              const col = index < 4 ? index : index - 4;
              const big = item.day === 7;
              return (
                <DayCard
                  key={item.day}
                  k={k}
                  p={p}
                  {...item}
                  x={340 + col * 154}
                  y={214 + row * 154}
                  w={big ? 292 : 138}
                  h={140}
                  onPick={item.state === "today" ? pickDay : undefined}
                />
              );
            })}
          </g>
        ))}
        {part("title", <Ribbon k={k} p={p} />)}
        {part("btn_close", <CloseButton k={k} p={p} />)}
        {part("btn_get", <ClaimButton k={k} p={p} />)}
      </g>
    </svg>
  );
}

/** 单独的宝箱（抠图与视频演示用）。 */
export function ChestArt({ background }: { background: boolean }) {
  return (
    <img
      className="sign-art"
      src={background ? "/showcase/matting-chest-bg.webp" : "/showcase/matting-chest-cutout.webp"}
      alt={background ? "原图：带暗色背景的精致宝箱" : "抠好的宝箱：透明背景 PNG"}
      loading="lazy"
      decoding="async"
      draggable={false}
      style={{ objectFit: "cover" }}
    />
  );
}
