/** 工作台和工具箱共用的案例缩略图。 */

export type SemanticTone = "ai" | "accent" | "warn" | "ok";

export type StudioMotifKind = "vfx" | "frames" | "sfx" | "skin" | "terrain";

// 《星港冒险》次元斩击 sound.wav，双声道各时间段的最大绝对振幅，按整段峰值归一化。
const SFX_PEAKS = [
  14, 46, 41, 47, 43, 40, 39, 44, 50, 60, 50, 49, 41, 49, 62, 67,
  64, 58, 65, 54, 100, 98, 88, 77, 74, 58, 50, 44, 39, 33, 28, 28,
  22, 23, 17, 13, 10, 6, 4, 4, 3, 2, 2, 2, 1, 1, 1, 1,
];
const waveform = SFX_PEAKS.map((h, i) => `M${212 + i * 15} ${150 - h}v${2 * h}`).join("");

const VOICE_WAVE_BARS = [
  { x: 18, h: 6, peak: false },
  { x: 27, h: 12, peak: false },
  { x: 36, h: 20, peak: true },
  { x: 45, h: 28, peak: true },
  { x: 54, h: 16, peak: false },
  { x: 63, h: 24, peak: true },
  { x: 72, h: 30, peak: true },
  { x: 81, h: 22, peak: true },
  { x: 90, h: 14, peak: false },
  { x: 99, h: 20, peak: false },
  { x: 108, h: 12, peak: false },
  { x: 117, h: 8, peak: false },
  { x: 126, h: 5, peak: false },
] as const;

const BAG_SLOTS = [
  { col: 0, row: 0, tone: "ai" },
  { col: 1, row: 0, tone: "accent" },
  { col: 2, row: 0, tone: "warn" },
  { col: 3, row: 0, tone: "ok" },
  { col: 0, row: 1, tone: "accent" },
  { col: 1, row: 1, tone: "ok" },
  { col: 2, row: 1, tone: "ai" },
  { col: 3, row: 1, tone: "muted" },
  { col: 0, row: 2, tone: "warn" },
  { col: 1, row: 2, tone: "muted" },
  { col: 2, row: 2, tone: "muted" },
  { col: 3, row: 2, tone: "muted" },
] as const;

/** 《星港冒险》的特效、动作、音频和同一大厅的两套皮肤。 */
export function StudioTileMotif({ kind }: { kind: StudioMotifKind }) {
  const base = `${import.meta.env.BASE_URL}starport`;
  return (
    <svg className="wb-tool-motif-svg" viewBox="0 0 960 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {kind === "terrain" ? (
        <image href="/terrain/valley.png" width="960" height="300" preserveAspectRatio="xMidYMid slice" />
      ) : kind === "skin" ? (
        <>
          {/* 两半同心取景，晴天图多铺 8 个视图单位，避免分数像素让主题底色从拼缝透出。 */}
          <image href={`${base}/previews/lobby-sunny.webp`} x="-8" width="496" height="300" preserveAspectRatio="xMidYMid slice" />
          <image href={`${base}/previews/lobby-glacier.webp`} x="480" width="480" height="300" preserveAspectRatio="xMidYMid slice" />
        </>
      ) : kind === "sfx" ? (
        <>
          <rect width="960" height="300" fill="var(--demo-night)" />
          <image href={`${base}/previews/lightning.webp`} x="24" y="60" width="180" height="180" />
          <path d={waveform} stroke="var(--palette-amber-4)" strokeWidth="8" strokeLinecap="round" />
        </>
      ) : (
        <image href={`${base}/${kind === "vfx" ? "cards/vfx-sfx" : "previews/frames-matting"}.webp`} width="960" height="300" />
      )}
    </svg>
  );
}

/** 工具箱 7 项图像/打包/预设卡内嵌矢量示意图。 */
export function LocalToolMotif({ id }: { id: string }) {
  if (id === "tool.matting") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <path d="M20 4 H72 V36 H20 A6 6 0 0 1 14 30 V10 A6 6 0 0 1 20 4 Z" fill="var(--bg-3)" />
        <rect x="72" y="4" width="14" height="10" fill="var(--bg-2)" />
        <rect x="86" y="4" width="14" height="10" fill="var(--card)" />
        <rect x="100" y="4" width="14" height="10" fill="var(--bg-2)" />
        <rect x="114" y="4" width="16" height="10" fill="var(--card)" />
        <rect x="72" y="14" width="14" height="12" fill="var(--card)" />
        <rect x="86" y="14" width="14" height="12" fill="var(--bg-2)" />
        <rect x="100" y="14" width="14" height="12" fill="var(--card)" />
        <rect x="114" y="14" width="16" height="12" fill="var(--bg-2)" />
        <rect x="72" y="26" width="14" height="10" fill="var(--bg-2)" />
        <rect x="86" y="26" width="14" height="10" fill="var(--card)" />
        <rect x="100" y="26" width="14" height="10" fill="var(--bg-2)" />
        <rect x="114" y="26" width="16" height="10" fill="var(--card)" />
        <rect x="14" y="4" width="116" height="32" rx="6" stroke="var(--line-2)" strokeWidth="1.2" />
        <line x1="72" y1="4" x2="72" y2="36" stroke="var(--accent)" strokeWidth="1.3" strokeDasharray="3 2" />
        <path d="M72 9 L86 20 L72 31 L58 20 Z" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" />
        <circle cx="72" cy="20" r="3" fill="var(--accent)" />
      </svg>
    );
  }
  if (id === "tool.bmfont") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <line x1="10" y1="30" x2="134" y2="30" stroke="var(--warn-line)" strokeWidth="1" strokeDasharray="3 2" />
        <rect x="16" y="6" width="30" height="28" rx="5" fill="var(--warn-soft)" stroke="var(--warn-line)" strokeWidth="1.2" />
        <path d="M31 13 V27 M24 20 H38" stroke="var(--warn)" strokeWidth="2.2" strokeLinecap="round" />
        <rect x="57" y="6" width="30" height="28" rx="5" fill="var(--warn-soft)" stroke="var(--warn-line)" strokeWidth="1.2" />
        <path d="M66 13 H78 L70 27" stroke="var(--warn)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="98" y="6" width="30" height="28" rx="5" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
        <path d="M113 13 L115.2 17.8 L120 20 L115.2 22.2 L113 27 L110.8 22.2 L106 20 L110.8 17.8 Z" fill="var(--warn)" opacity="0.85" />
      </svg>
    );
  }
  if (id === "tool.atlas") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <rect x="16" y="4" width="112" height="32" rx="5" fill="var(--bg-2)" stroke="var(--ok-line)" strokeWidth="1.2" />
        <rect x="21" y="8" width="34" height="24" rx="3.5" fill="var(--ok-soft)" stroke="var(--ok)" strokeWidth="1.2" />
        <rect x="59" y="8" width="28" height="11" rx="2.5" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.1" />
        <rect x="59" y="22" width="28" height="10" rx="2.5" fill="var(--ok)" opacity="0.28" />
        <rect x="91" y="8" width="32" height="14" rx="2.5" fill="var(--warn-soft)" stroke="var(--warn-line)" strokeWidth="1.1" />
        <rect x="91" y="25" width="15" height="7" rx="2" fill="var(--ok)" opacity="0.72" />
        <rect x="109" y="25" width="14" height="7" rx="2" fill="var(--accent)" opacity="0.55" />
      </svg>
    );
  }
  if (id === "tool.nineSlice") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <rect x="22" y="5" width="100" height="30" rx="6" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.3" />
        <rect x="24" y="7" width="13" height="6" rx="2" fill="var(--accent)" opacity="0.28" />
        <rect x="107" y="7" width="13" height="6" rx="2" fill="var(--accent)" opacity="0.28" />
        <rect x="24" y="27" width="13" height="6" rx="2" fill="var(--accent)" opacity="0.28" />
        <rect x="107" y="27" width="13" height="6" rx="2" fill="var(--accent)" opacity="0.28" />
        <line x1="40" y1="2" x2="40" y2="38" stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="3 2" />
        <line x1="104" y1="2" x2="104" y2="38" stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="3 2" />
        <line x1="16" y1="14" x2="128" y2="14" stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="3 2" />
        <line x1="16" y1="26" x2="128" y2="26" stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="3 2" />
      </svg>
    );
  }
  if (id === "tool.compress") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <rect x="20" y="6" width="32" height="28" rx="5" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
        <rect x="25" y="11" width="22" height="5" rx="2" fill="var(--text-3)" opacity="0.35" />
        <rect x="25" y="19" width="22" height="5" rx="2" fill="var(--text-3)" opacity="0.35" />
        <rect x="25" y="27" width="14" height="3" rx="1.5" fill="var(--text-3)" opacity="0.25" />
        <path d="M60 20 H80 M75 15 L81 20 L75 25" stroke="var(--ok)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="90" y="13" width="34" height="16" rx="4.5" fill="var(--ok-soft)" stroke="var(--ok)" strokeWidth="1.3" />
        <rect x="95" y="18" width="24" height="6" rx="2.5" fill="var(--ok)" opacity="0.82" />
      </svg>
    );
  }
  if (id === "tool.stylePresets") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <rect x="18" y="8" width="36" height="24" rx="6" fill="var(--ai-soft)" stroke="var(--ai-line)" strokeWidth="1.2" />
        <circle cx="27" cy="17" r="4" fill="var(--ai)" />
        <rect x="34" y="15" width="14" height="4" rx="2" fill="var(--ai)" opacity="0.45" />
        <rect x="23" y="24" width="26" height="3.5" rx="1.75" fill="var(--ai-line)" />
        <rect x="54" y="8" width="36" height="24" rx="6" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.2" />
        <circle cx="63" cy="17" r="4" fill="var(--accent)" />
        <rect x="70" y="15" width="14" height="4" rx="2" fill="var(--accent)" opacity="0.45" />
        <rect x="59" y="24" width="26" height="3.5" rx="1.75" fill="var(--accent-line)" />
        <rect x="90" y="8" width="36" height="24" rx="6" fill="var(--ok-soft)" stroke="var(--ok-line)" strokeWidth="1.2" />
        <circle cx="99" cy="17" r="4" fill="var(--ok)" />
        <rect x="106" y="15" width="14" height="4" rx="2" fill="var(--ok)" opacity="0.45" />
        <rect x="95" y="24" width="26" height="3.5" rx="1.75" fill="var(--ok-line)" />
      </svg>
    );
  }
  return (
    <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
      <line x1="12" y1="20" x2="132" y2="20" stroke="var(--line)" strokeWidth="1" strokeDasharray="2 2" />
      {VOICE_WAVE_BARS.map((bar) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={20 - bar.h / 2}
          width="4"
          height={bar.h}
          rx="2"
          fill={bar.peak ? "var(--warn)" : "var(--warn-line)"}
        />
      ))}
    </svg>
  );
}

/** AI 创作中心专用流水线与能力矢量图示。 */
export function AiToolMotif({ id }: { id: string }) {
  if (id === "byov") {
    return (
      <svg className="hub-byov-motif-svg" viewBox="0 0 212 44" fill="none" aria-hidden="true">
        <rect x="4" y="5" width="44" height="34" rx="6" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
        <circle cx="26" cy="17" r="4.5" fill="var(--accent)" opacity="0.85" />
        <path d="M16 32 C17 25 35 25 36 32" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" opacity="0.7" />
        <path d="M53 22 H66 M62 18 L67 22 L62 26" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="71" y="5" width="44" height="34" rx="6" fill="var(--ok-soft)" stroke="var(--ok-line)" strokeWidth="1.2" />
        <path d="M89 15 L101 22 L89 29 Z" fill="var(--ok)" />
        <path d="M120 22 H133 M129 18 L134 22 L129 26" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="139" y="7" width="21" height="30" rx="4.5" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.1" />
        <circle cx="149.5" cy="22" r="3" fill="var(--ai)" opacity="0.5" />
        <rect x="163" y="7" width="21" height="30" rx="4.5" fill="var(--ai-soft)" stroke="var(--ai-line)" strokeWidth="1.3" />
        <path d="M169 27 C171 19 175 16 179 18" stroke="var(--ai)" strokeWidth="2" strokeLinecap="round" />
        <rect x="187" y="7" width="21" height="30" rx="4.5" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.1" />
        <circle cx="197.5" cy="19" r="3" fill="var(--ai)" opacity="0.75" />
      </svg>
    );
  }
  if (id === "ai.image") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <circle cx="28" cy="20" r="13" fill="var(--ai-soft)" stroke="var(--ai-line)" strokeWidth="1.2" />
        <path d="M28 12 L30.3 17.7 L36 20 L30.3 22.3 L28 28 L25.7 22.3 L20 20 L25.7 17.7 Z" fill="var(--ai)" />
        <path d="M44 20 H58 M54 16 L59 20 L54 24" stroke="var(--ai)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" opacity="0.75" />
        <rect x="66" y="4" width="28" height="14" rx="4" fill="var(--ai-soft)" stroke="var(--ai)" strokeWidth="1.2" />
        <rect x="98" y="4" width="28" height="14" rx="4" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.2" />
        <rect x="66" y="22" width="28" height="14" rx="4" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
        <rect x="98" y="22" width="28" height="14" rx="4" fill="var(--ai-soft)" stroke="var(--ai-line)" strokeWidth="1.2" />
      </svg>
    );
  }
  if (id === "ai.matting") {
    return <LocalToolMotif id="tool.matting" />;
  }
  if (id === "ai.audio") {
    return <LocalToolMotif id="tool.voicePresets" />;
  }
  if (id === "ai.reskin") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <path d="M22 5 H72 V35 H22 A6 6 0 0 1 16 29 V11 A6 6 0 0 1 22 5 Z" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.2" />
        <path d="M72 5 H122 A6 6 0 0 1 128 11 V29 A6 6 0 0 1 122 35 H72 V5 Z" fill="var(--ok-soft)" stroke="var(--ok-line)" strokeWidth="1.2" />
        <rect x="25" y="11" width="38" height="4.5" rx="2.25" fill="var(--accent)" opacity="0.55" />
        <rect x="25" y="22" width="34" height="6.5" rx="3.25" fill="var(--accent)" opacity="0.85" />
        <rect x="81" y="11" width="38" height="4.5" rx="2.25" fill="var(--ok)" opacity="0.55" />
        <rect x="81" y="22" width="34" height="6.5" rx="3.25" fill="var(--ok)" opacity="0.85" />
        <line x1="72" y1="2" x2="72" y2="38" stroke="var(--ok)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="72" cy="20" r="6" fill="var(--card)" stroke="var(--ok)" strokeWidth="1.3" />
      </svg>
    );
  }
  if (id === "ai.translate") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <rect x="20" y="5" width="104" height="13" rx="6.5" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
        <rect x="46" y="9.5" width="52" height="4" rx="2" fill="var(--text-3)" opacity="0.65" />
        <rect x="20" y="22" width="104" height="13" rx="6.5" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.2" />
        <rect x="30" y="26.5" width="24" height="4" rx="2" fill="var(--accent)" />
        <rect x="58" y="26.5" width="30" height="4" rx="2" fill="var(--accent)" opacity="0.78" />
        <rect x="92" y="26.5" width="22" height="4" rx="2" fill="var(--accent)" opacity="0.58" />
      </svg>
    );
  }
  if (id === "ai.split") {
    return (
      <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
        <rect x="22" y="17" width="64" height="18" rx="4.5" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
        <rect x="40" y="11" width="64" height="18" rx="4.5" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.2" />
        <rect x="58" y="5" width="64" height="18" rx="4.5" fill="var(--ai-soft)" stroke="var(--ai)" strokeWidth="1.3" />
        <rect x="65" y="10" width="24" height="4" rx="2" fill="var(--ai)" opacity="0.82" />
        <rect x="93" y="10" width="21" height="8" rx="3" fill="var(--ai-line)" />
      </svg>
    );
  }
  return (
    <svg className="hub-card-motif-svg" viewBox="0 0 144 40" fill="none" aria-hidden="true">
      <rect x="12" y="11" width="34" height="18" rx="9" fill="var(--ok)" />
      <rect x="20" y="18" width="18" height="4" rx="2" fill="var(--on-accent)" opacity="0.9" />
      <rect x="55" y="11" width="34" height="18" rx="9" fill="var(--ok-soft)" stroke="var(--ok)" strokeWidth="1.3" />
      <rect x="63" y="18" width="18" height="4" rx="2" fill="var(--ok)" />
      <rect x="98" y="11" width="34" height="18" rx="9" fill="var(--bg-2)" stroke="var(--line-2)" strokeWidth="1.2" />
      <rect x="106" y="18" width="18" height="4" rx="2" fill="var(--text-3)" opacity="0.45" />
    </svg>
  );
}
