// The exported offline HTML runs this same small player with no app or network dependencies.
export function walk(view, background, data) {
  const p = view.getContext("2d");
  p.imageSmoothingEnabled = false;
  const { width, height, masks, lookup } = data;
  const w = width * 16,
    h = height * 16,
    scale = view.width / w;
  const near = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const player = { x: Math.floor(w * 0.21), y: Math.floor(h * 0.52) };
  const keys = new Set();
  const steps = [];
  const arrows = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    KeyA: [-1, 0],
    KeyD: [1, 0],
    KeyW: [0, -1],
    KeyS: [0, 1],
  };
  let target,
    frame = 0,
    lastTime = 0,
    distance = 0,
    foot = 1,
    facing = 1;
  function ground(x, y) {
    if (x < 0 || x >= w || y < 0 || y >= h) return -1;
    const index = ((y >> 4) * width + (x >> 4)) * 4;
    const offset = (y & 15) * 16 + (x & 15);
    for (let i = 3; i >= 0; i--) if (lookup[masks[index + i] * 256 + offset]) return i + 1;
    return 0;
  }
  function rectangle(x, y, a, b, color) {
    p.fillStyle = color;
    p.fillRect(Math.round(x), Math.round(y), a, b);
  }
  function trail(step, now) {
    const age = (now - step.time) / step.duration;
    if (age >= 1) return;
    const { x, y, id } = step;
    p.globalAlpha = Math.max(0, 1 - age);
    if (id === 2) {
      for (let i = 0; i < 62; i++) {
        const a = Math.round(x + (3 + age * 14) * Math.sin(i * 0.102));
        const b = Math.round(y + (1.5 + age * 7) * Math.cos(i * 0.102));
        if (ground(a, b) === 2) rectangle(a, b, 1, 1, "#ecfffb");
      }
    } else if (id === 4) {
      const a = x + step.side * 2;
      if (ground(a, y) === 4) {
        rectangle(a, y - 2, 2, 3, "#7898c0");
        rectangle(a, y - 2, 2, 1, "#506f99");
        rectangle(a, y + 1, 2, 1, "#fff");
      }
    } else if (id === 0) {
      for (const sign of [-1, 1]) {
        const a = x + sign * (3 + Math.sin(age * Math.PI) * 3);
        if (ground(a, y) !== 0) continue;
        rectangle(a, y, 2, 1, "#659a45");
        rectangle(a + sign, y - 1, 2, 1, "#54803b");
        rectangle(a + 2 * sign, y - 2, 1, 1, "#d4f086");
      }
    }
  }
  const hero = [
    "...kkkkk...",
    "..koooork..",
    ".koooorrrk.",
    "kooorrrrrrk",
    "krrkkkkkrrk",
    "krksssssksk",
    "krkskskskrk",
    ".ksssssssk.",
    "..kwwwrrk..",
    ".krbbbbbrk.",
    ".ksbwwwbsk.",
    "..kbbbbbk..",
    "...kk.kk...",
  ];
  const colors = { k: "#412938", r: "#ce3435", o: "#ff6a36", s: "#ffd194", w: "#fff5d9", b: "#294354" };
  function draw(now, moving) {
    p.setTransform(1, 0, 0, 1, 0, 0);
    p.globalAlpha = 1;
    p.drawImage(background, 0, 0, view.width, view.height);
    p.setTransform(scale, 0, 0, scale, 0, 0);
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if (now - s.time >= s.duration) steps.splice(i, 1);
      else trail(s, now);
    }
    p.globalAlpha = 1;
    const x = Math.round(player.x),
      y = Math.round(player.y);
    rectangle(x - 6, y - 1, 13, 3, "#23353261");
    for (let j = 0; j < hero.length; j++)
      for (let i = 0; i < hero[j].length; i++) {
        const c = colors[hero[j][i]];
        if (c) rectangle(x + (i - 5) * facing, y + j - 13 + (moving && j === 12 && i < 5 === foot > 0 ? -1 : 0), 1, 1, c);
      }
    p.resetTransform();
  }
  function start() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  function update(now) {
    frame = 0;
    const budget = Math.min(40, Math.max(0, now - lastTime)) * 0.12;
    lastTime = now;
    let dx = 0,
      dy = 0;
    for (const key of keys) {
      dx += arrows[key][0];
      dy += arrows[key][1];
    }
    if (target) {
      dx = target.x - player.x;
      dy = target.y - player.y;
    }
    const length = Math.hypot(dx, dy);
    const ratio = length ? (target ? Math.min(1, budget / length) : budget / length) : 0;
    const x = near(player.x + dx * ratio, 5, w - 6),
      y = near(player.y + dy * ratio, 14, h - 2);
    if (target && length <= budget) target = undefined;
    const moved = Math.hypot(player.x - x, player.y - y);
    distance += moved;
    if (dx) facing = Math.sign(dx);
    player.x = x;
    player.y = y;
    if (distance >= 7) {
      distance %= 7;
      foot *= -1;
      const id = ground(x, y);
      if (id === 0 || id === 2 || id === 4) {
        steps.push({ x, y, id, side: foot, time: now, duration: id === 4 ? 3800 : id === 2 ? 690 : 310 });
        if (steps.length > 72) steps.shift();
      }
    }
    draw(now, moved > 0 && !!(keys.size || target));
    if (target || keys.size || steps.length) start();
  }
  function down(e) {
    if (!e.isPrimary || e.button !== 0) return;
    const rect = view.getBoundingClientRect();
    target = {
      x: near(((e.clientX - rect.left) * w) / rect.width, 5, w - 6),
      y: near(((e.clientY - rect.top) * h) / rect.height, 14, h - 2),
    };
    keys.clear();
    view.focus({ preventScroll: true });
    start();
  }
  function key(e) {
    if (e.type === "keyup") {
      keys.delete(e.code);
      return;
    }
    if (!(e.code in arrows) || e.metaKey || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    target = undefined;
    keys.add(e.code);
    start();
  }
  function stop() {
    keys.clear();
    target = undefined;
  }
  view.addEventListener("pointerdown", down);
  view.addEventListener("keydown", key);
  view.addEventListener("keyup", key);
  view.addEventListener("blur", stop);
  window.addEventListener("blur", stop);
  draw(performance.now(), false);
  return () => {
    cancelAnimationFrame(frame);
    view.removeEventListener("pointerdown", down);
    view.removeEventListener("keydown", key);
    view.removeEventListener("keyup", key);
    view.removeEventListener("blur", stop);
    window.removeEventListener("blur", stop);
  };
}
