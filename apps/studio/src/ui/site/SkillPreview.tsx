import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";

// 取自 sound.wav 的 96 个峰值。播放时只改变高亮层的裁切宽度。
const peaks = [8, 14, 29, 46, 41, 33, 41, 47, 43, 42, 40, 40, 39, 32, 40, 44, 50, 45, 60, 51, 50, 42, 49, 46, 41, 35, 39, 49, 56, 62, 67, 59, 64, 56, 58, 57, 65, 57, 54, 49, 53, 100, 98, 94, 78, 88, 77, 70, 69, 74, 58, 56, 45, 50, 44, 40, 39, 28, 29, 33, 28, 25, 28, 15, 16, 22, 23, 20, 17, 14, 13, 10, 10, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8];

// 5 列、9 行的像素图集。静止时展示命中后的第 22 帧。
function showFrame(sprite: HTMLDivElement, index: number) {
  sprite.style.backgroundPosition = `${(index % 5) * 25}% ${Math.floor(index / 5) * 12.5}%`;
}

export function SkillPreview() {
  const audio = useRef<HTMLAudioElement>(null);
  const sprite = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const sound = audio.current!;
    sound.volume = 0.32;
    const hide = () => { if (document.hidden) sound.pause(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      sound.pause();
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    const sound = audio.current!;
    const wave = progress.current!;
    const sheet = sprite.current!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let last = -1;
    let frame: number;
    function tick() {
      const amount = sound.currentTime / sound.duration || 0;
      const index = reduced.matches ? 21 : Math.min(44, Math.floor(amount * 45));
      if (index !== last) {
        showFrame(sheet, index);
        last = index;
      }
      wave.style.clipPath = `inset(0 ${100 - amount * 100}% 0 0)`;
      frame = requestAnimationFrame(tick);
    }
    tick();
    return () => {
      cancelAnimationFrame(frame);
      wave.style.clipPath = "";
      showFrame(sheet, 21);
    };
  }, [playing]);

  function toggle() {
    const sound = audio.current!;
    if (!sound.paused) return sound.pause();
    sound.currentTime = 0;
    setUnavailable(false);
    void sound.play().catch(error => { if (error.name !== "AbortError") setUnavailable(true); });
  }

  const bars = peaks.map((v, index) => <b key={index} style={{ height: v + "%" }} />);
  return (
    <div className="magic">
      <div className={`fx-view${playing ? " is-playing" : ""}`}>
        <div className="between"><span className="inline"><Icon name="zap" />次元斩击</span><span className="mono">像素动画 · 30 fps</span></div>
        <div ref={sprite} className="pixel-slash" aria-hidden="true" />
        <div className="wave row">
          <audio ref={audio} src="/starport/sound.wav" preload="none" onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
          <button className="player-btn" onClick={toggle} aria-pressed={playing}>
            <Icon name="play" />{playing ? "停止播放" : "试听特效"}
          </button>
          <div className="bars" aria-hidden="true"><div className="between">{bars}</div><div ref={progress} className="between played">{bars}</div></div>
          <span className="mono">1.50 s</span>
        </div>
      </div>
      <div className="legend between">
        <span className="inline">{unavailable ? "音频未能播放，请重试" : "斩击　＋　残影拖尾　＋　碎光"}</span>
        <b>PNG + WAV</b>
      </div>
    </div>
  );
}
