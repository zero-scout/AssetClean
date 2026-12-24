// Shared by the downloadable HTML and the isolated phone preview. Only pass escaped titles.
export const style = `
*{box-sizing:border-box}
:root{color-scheme:dark;background:#102439;color:#f3f7fc;font:600 14px/1.5 system-ui,"Microsoft YaHei",sans-serif}
body{margin:0;overscroll-behavior:none;overflow:hidden;user-select:none}
#screen,#stage{position:absolute;inset:0}
#stage{touch-action:none}
#stage canvas{display:block}
header,footer,#pad{position:absolute;left:16px;right:16px;display:flex;align-items:center;justify-content:space-between;gap:10px;pointer-events:none}
header{top:max(16px,env(safe-area-inset-top))}
footer{bottom:max(16px,env(safe-area-inset-bottom));font-size:13px}
button,.stats,.guide,#status{background:#101c2bd9;border-radius:10px;box-shadow:0 1px 5px #02081135;border:1px solid #ffffff24;color:inherit;font:inherit}
button{display:block;cursor:pointer;touch-action:none;pointer-events:auto;min-height:44px;padding:8px 15px}
button:focus-visible{outline:3px solid #a8fff6;outline-offset:3px}
button:active,button[aria-pressed=true]{color:#152636;background:#adffeb}
h1{font-size:15px;line-height:1.4;max-width:32vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0}
.stats{display:flex;align-items:center;gap:17px;padding:10px 15px;font-variant-numeric:tabular-nums}
#score{color:#ffe897}
#status{position:absolute;top:max(80px,calc(48px + env(safe-area-inset-top)));left:50%;transform:translateX(-50%);max-width:85%;width:max-content;padding:8px 16px;text-align:center;pointer-events:none}
.guide{padding:8px 14px}
#pad{display:none;bottom:max(75px,calc(54px + env(safe-area-inset-bottom)));align-items:end}
#pad section{display:grid;grid-template-columns:repeat(3,50px);gap:4px}
#pad button{width:50px;height:50px;padding:0;font-size:22px}
#pad button:first-child{grid-column:2}
#pad button:nth-child(2){grid-column:1}
#pad #jump{width:78px;height:78px;font-size:16px;border-radius:50%}
dialog{max-width:min(90vw,600px);max-height:72dvh;background:#132031;color:#f7fafb;border:1px solid #496276;border-radius:16px;padding:22px}
dialog::backdrop{background:#030c2077}
dialog h2{margin:0 0 16px;font-size:22px}
dialog button{margin:auto;margin-top:20px;background:#adffeb;color:#142638}
#complete{text-align:center}
#notices pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 monospace;max-height:44vh;overflow-y:auto;user-select:text}
@media(pointer:coarse),(max-width:740px){#pad{display:flex}.guide{display:none}footer{justify-content:end}header,footer,#pad{left:9px;right:9px}.stats{gap:10px;padding:10px;font-size:13px}h1{max-width:28vw;font-size:13px}header button{padding:7px 11px}}
#complete{min-width:min(350px,90vw);padding:32px 28px 24px;background:linear-gradient(155deg,#1f374b,#122239 70%);box-shadow:0 22px 90px #070f2444}
#complete h2{overflow-wrap:anywhere;margin:6px 0;font-size:clamp(21px,4.5vw,30px);line-height:1.3}
#complete small{display:block;color:#aff1cb;overflow-wrap:anywhere;font-size:13px}
#record{font-variant-numeric:tabular-nums;color:#ffd684;font-size:18px}
#best{color:#b0c7dd;font-variant-numeric:tabular-nums;font-size:13px}
#again{min-width:70%;font-size:15px}
#status{font-size:13px;overflow-wrap:anywhere;max-width:min(420px,78vw)}
#status.ready{top:auto;bottom:18px;background:#0e1c2bee;max-width:min(480px,39vw);border-radius:12px}
#status.ready::after{content:"按方向键或空格开始";display:block;margin-top:3px;color:#aff1cb;font-size:12px}
@media(pointer:coarse),(max-width:740px){#status.ready{top:74px;bottom:auto;max-width:85vw}#status.ready::after{content:"轻触方向键或跳跃开始"}}
@media(max-height:540px){#pad{bottom:max(12px,env(safe-area-inset-bottom))}footer{bottom:auto;top:calc(max(16px,env(safe-area-inset-top)) + 54px);justify-content:flex-end}footer button{padding:6px 10px;font-size:12px;min-height:36px}.guide{display:none}#status,#status.ready{top:10px;bottom:auto;max-width:38vw;padding:6px 11px}#complete{padding:16px 24px}#complete button{margin-top:12px}}
@media(max-height:540px) and (max-width:775px){#status,#status.ready{top:70px;max-width:58vw}}
@media(max-width:360px){.stats{gap:7px}h1{max-width:21vw}}
`;

export const hudMarkup = (title: string) => `<main id="screen">
  <div id="stage"></div>
  <header>
    <div class="stats"><h1>${title}</h1><span id="score"></span><time id="elapsed">00:00</time></div>
    <button id="restart" disabled>重开</button>
  </header>
  <div id="status" role="status">正在载入场景…</div>
  <div id="pad">
    <section aria-label="移动">
      <button aria-label="前进" data-key="KeyW">↑</button>
      <button aria-label="向左" data-key="KeyA">←</button>
      <button aria-label="后退" data-key="KeyS">↓</button>
      <button aria-label="向右" data-key="KeyD">→</button>
    </section>
    <button id="jump" data-key="Space">跳跃</button>
  </div>
  <footer><div class="guide">W A S D 或方向键移动　空格跳跃　R 重开</div><button id="license">开源许可</button></footer>
</main>`;
