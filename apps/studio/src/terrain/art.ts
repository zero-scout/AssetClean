import type { ObjectKind } from "./decorations";
import { clamp, type TerrainMap } from "./model";

type Pen = CanvasRenderingContext2D;

export function hash(x: number, y: number, salt = 0) {
  let k = Math.imul(x + 73, 1597334677) ^ Math.imul(y + 197, 3812015801) ^ Math.imul(salt + 879, 413158511);
  k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
  k = Math.imul(k ^ (k >>> 15), 0x846ca68b);
  return ((k ^ (k >>> 16)) >>> 0) / 4294967296;
}
export function box(p: Pen, x: number, y: number, w: number, h: number, c: string) {
  p.fillStyle = c;
  p.fillRect(Math.round(x), Math.round(y), w, h);
}
export function dot(p: Pen, x: number, y: number, c: string) {
  box(p, x, y, 1, 1, c);
}

// All decorations are drawn on a 16 px logical grid. Scale by whole pixels when baking a larger tile.
export function oval(p: Pen, x: number, y: number, a: number, b: number, c: string) {
  for (let i = -b; i <= b; i++) {
    const r = Math.floor(a * Math.sqrt(1 - (i / (b + 0.35)) ** 2));
    box(p, x - r, y + i, 2 * r + 1, 1, c);
  }
}
function tree(p: Pen, x: number, y: number, r: number, k: number) {
  const shades =
    k % 3 === 0
      ? ["#235448", "#287356", "#42914b", "#6aac47", "#a2cf55", "#d7e36c"]
      : ["#255851", "#317351", "#529741", "#84bc43", "#acd848", "#e2e965"];
  oval(p, x + 2, y - 1, r - 1, 4, "#507f4999");
  box(p, x - 3, y - r, 7, r, "#624637");
  box(p, x - 1, y - r, 3, r - 1, "#9e693b");
  box(p, x - 5, y - 2, 11, 2, "#674732");
  box(p, x - 1, y - 3, 2, 2, "#d1944f");
  const tufts = [
    [0, -0.75, 1],
    [-0.58, -0.79, 0.56],
    [0.58, -0.87, 0.58],
    [0.1, -1.25, 0.72],
    [-0.44, -1.32, 0.54],
    [0.05, -1.61, 0.55],
  ];
  tufts.forEach(([dx, dy, f], i) => {
    let u = Math.round(x + r * dx),
      v = Math.round(y - 4 + r * dy),
      a = Math.round(r * f),
      b = Math.floor(a * 0.8);
    oval(p, u, v, a + 1, b + 1, shades[i ? 1 : 0]);
    oval(p, u, v, a, b, shades[i < 3 ? 1 : 2]);
    oval(p, u - 1, v - 2, a - 1, b - 1, shades[i < 3 ? 2 : 3]);
    oval(p, u - 2, v - 3, Math.max(2, a - 3), Math.max(2, b - 2), shades[i < 3 ? 3 : 4]);
    for (let j = 0; j < 14; j++) {
      let h = hash(i, k, j),
        l = hash(i + 1, k, j);
      let X = Math.round(u + (h * 2 - 1) * a * 0.8),
        Y = Math.round(v + (l * 2 - 1) * b * 0.7);
      box(p, X, Y, 2, 1, shades[l < 0.38 ? (i < 3 ? 4 : 5) : 2]);
      if (j % 3 === 0) dot(p, X + 1, Y - 1, shades[4]);
    }
  });
}
function cabin(p: Pen, x: number, y: number) {
  const block = (a: number, b: number, w: number, h: number, c: string) => box(p, x + a, y + b, w, h, c);
  oval(p, x, y + 1, 40, 6, "#5476448c");
  block(-33, -32, 66, 33, "#583539");
  block(-30, -28, 60, 26, "#f1c785");
  for (let j = -25; j < -2; j += 5) block(-30, j, 60, 1, "#d9a069");
  for (let a of [-31, -12, 9, 28]) {
    block(a, -30, 4, 30, "#83412e");
    block(a, -25, 1, 24, "#bd6536");
  }
  block(-8, -18, 16, 18, "#593339");
  block(-6, -16, 12, 16, "#9d5631");
  for (let a = -5; a < 6; a += 4) block(a, -14, 1, 14, "#bd7239");
  block(3, -8, 2, 2, "#ffdb6d");
  for (let a of [-25, 14]) {
    block(a, -17, 12, 12, "#673739");
    block(a + 1, -16, 10, 10, "#ffdc6d");
    block(a + 2, -14, 8, 7, "#fff0ae");
    block(a + 5, -16, 2, 10, "#aa6438");
    block(a, -12, 12, 1, "#aa6438");
    block(a - 2, -6, 16, 3, "#8b492d");
    block(a - 1, -7, 14, 1, "#fff4c3");
  }
  block(-37, -27, 74, 5, "#693730");
  block(-38, -25, 76, 1, "#ac5733");
  block(-9, 0, 18, 2, "#d89958");
  block(-10, 2, 20, 2, "#884c31");
  block(-11, 4, 22, 2, "#dfaa64");
  block(16, -54, 10, 22, "#633733");
  block(18, -53, 6, 16, "#bf7950");
  block(14, -55, 14, 4, "#773a34");
  block(15, -55, 12, 1, "#ffba67");
  for (let j = 0; j < 7; j++) {
    let a = 24 + j * 2,
      h = -48 + j * 3;
    block(-a - 2, h - 1, a * 2 + 4, 5, "#633232");
    block(-a, h, a * 2, 3, j % 2 ? "#da4e31" : "#e86130");
    for (let i = -a + 2; i < a - 2; i += 6) {
      block(i, h, 4, 1, "#ff9750");
      block(i + 4, h + 1, 1, 2, "#b3392a");
    }
  }
  block(-26, -50, 52, 3, "#a93222");
  block(-26, -50, 52, 1, "#ffb361");
  for (let j = 0; j <= 15; j++) {
    block(-j, -42 + j, j * 2 + 1, 1, "#6b382d");
    if (j > 2) block(-j + 2, -42 + j, j * 2 - 3, 1, "#f5ce82");
    dot(p, x - j, y - 43 + j, "#ffd077");
    dot(p, x + j, y - 43 + j, "#ffd077");
  }
  block(-4, -34, 9, 8, "#78412d");
  block(-2, -33, 5, 6, "#ffec9a");
  block(0, -32, 1, 5, "#9a5735");
}
function flower(p: Pen, x: number, y: number, j: number) {
  let c = ["#fffbe0", "#ff8066", "#ffe568", "#fffbed"][j % 4];
  box(p, x, y - 2, 1, 3, "#538946");
  box(p, x - 1, y, 3, 1, "#659f40");
  box(p, x - 1, y - 3, 3, 1, c);
  box(p, x, y - 4, 1, 3, c);
  dot(p, x, y - 3, "#ffa438");
}
export function landscape(p: Pen, map: TerrainMap) {
  const { width: W, height: H, cells: land, textures: custom } = map,
    stride = W + 1,
    PW = W * 16,
    PH = H * 16;
  const at = (x: number, y: number) => land[clamp(Math.round(y / 16), 0, H) * stride + clamp(Math.round(x / 16), 0, W)];
  for (let i = 0; i < Math.floor((PW * PH) / 68); i++) {
    const x = Math.floor(hash(i, 16) * PW),
      y = Math.floor(hash(i, 8) * PH),
      k = at(x, y);
    if (k === 0 && at(x + 4, y + 3) === 0 && at(x - 3, y - 3) === 0) {
      if (!custom[0] && i % 3 === 0) {
        box(p, x, y, 3, 1, "#80b950");
        dot(p, x - 1, y - 1, "#75af50");
        dot(p, x + 2, y - 1, "#75af50");
        box(p, x - 1, y + 1, 3, 1, "#b5dc69");
      }
      if (!custom[0] && i % 23 === 0) {
        flower(p, x, y, i);
        flower(p, x + 4, y + 2, i);
        flower(p, x - 3, y + 4, i + 1);
      }
    }
    if (k === 2 && at(x - 5, y - 5) === 2 && at(x + 6, y + 5) === 2 && i % 3 === 0 && !custom[2]) {
      box(p, x, y, 3 + (i % 5), 1, "#73d8d9");
      box(p, x - 3, y + 2, 3, 1, "#65cbd8");
      if (i % 9 === 0) {
        box(p, x, y, 4, 1, "#d3fff1");
        dot(p, x + 2, y - 1, "#ebfff1");
        dot(p, x + 2, y + 1, "#ebfff1");
      }
      if (i % 27 === 0) {
        oval(p, x, y + 1, 4, 2, "#237b79");
        oval(p, x, y, 4, 2, "#67b953");
        box(p, x - 2, y - 1, 4, 1, "#bce558");
        if (i % 2) {
          box(p, x - 1, y - 3, 3, 2, "#ff91a3");
          dot(p, x, y - 4, "#fff2cc");
        }
      }
    }
    if (k === 1 && i % 4 === 0 && !custom[1]) {
      box(p, x, y, 2, 1, "#ce975f");
      box(p, x, y - 1, 2, 1, "#ffe0aa");
    }
  }
}

function fountain(p: Pen, x: number, y: number) {
  for (const [dy, a, b, color] of [
    [6, 24, 12, "#64513b77"],
    [4, 22, 11, "#70524b"],
    [2, 22, 11, "#a06c47"],
    [0, 22, 11, "#fce1aa"],
    [0, 19, 9, "#976048"],
    [1, 18, 8, "#21849b"],
    [2, 17, 7, "#53c4d2"],
  ] as const)
    oval(p, x, y + dy, a, b, color);
  for (let i = -16; i <= 16; i += 8) box(p, x + i, y + Math.round(11 * Math.sqrt(1 - (i / 22) ** 2)), 1, 4, "#7d5441");
  oval(p, x, y + 1, 8, 4, "#e2fbde");
  oval(p, x, y + 1, 7, 3, "#44baca");
  box(p, x - 3, y - 14, 7, 16, "#93523b");
  box(p, x - 2, y - 14, 4, 15, "#fac673");
  oval(p, x, y - 12, 10, 5, "#734239");
  oval(p, x, y - 14, 11, 5, "#f9db9a");
  oval(p, x, y - 14, 9, 4, "#369bbc");
  for (let i = -8; i <= 8; i += 4) {
    box(p, x + i, y - 13, 1, 13 - Math.abs(i) / 2, "#a0f5ee");
    dot(p, x + i + 1, y + 2 - Math.abs(i) / 2, "#fffad7");
  }
  oval(p, x, y - 14, 4, 2, "#c6fcfb");
  box(p, x - 1, y - 23, 3, 9, "#71dcf0");
  box(p, x, y - 22, 1, 9, "#eaffee");
  for (let i of [-1, 1])
    for (let j = 0; j < 6; j++) box(p, x + i * j, y - 23 + Math.floor((j - 2) ** 2 / 3), 1, 2, "#e9fcfe");
}

function planks(p: Pen, x: number, y: number, vertical: boolean) {
  const board = (u: number, v: number, w: number, h: number, c: string) =>
    vertical ? box(p, x + v, y + u, h, w, c) : box(p, x + u, y + v, w, h, c);
  board(-8, -10, 16, 23, "#663e31");
  for (let a = -8; a < 8; a += 4) {
    board(a, -10, 3, 20, "#c38448");
    board(a, -9, 1, 18, "#dda458");
    board(a, -7, 3, 1, "#ad673b");
    board(a, 7, 3, 2, "#edac5a");
  }
  for (const b of [-11, 9]) {
    board(-8, b, 16, 3, "#86452f");
    board(-8, b, 16, 1, "#ffbb5a");
    const px = vertical ? b : -7, py = vertical ? -7 : b;
    box(p, x + px, y + py - 4, 4, 9, "#643727");
    box(p, x + px + 1, y + py - 4, 2, 8, "#ba6a34");
    box(p, x + px, y + py - 4, 4, 2, "#ffcc70");
  }
}

function conifer(p: Pen, x: number, y: number, snow: boolean) {
  oval(p, x + 1, y, 11, 3, "#315e5966");
  box(p, x - 2, y - 16, 5, 17, "#503d40");
  box(p, x - 1, y - 13, 2, 13, "#ae6541");
  for (let k = 0; k < 3; k++) {
    const radius = 13 - k * 3, top = y - 22 - k * 7;
    for (let v = 0; v < radius + 4; v++) {
      const w = Math.min(radius, Math.floor((v + 1) * 0.78));
      const edge = v > radius + 1;
      const light = snow && v < radius - 1;
      box(p, x - w, top + v, w * 2 + 1, 1, edge ? "#194853" : light ? "#589caf" : "#226357");
      if (!edge && w > 0) {
        box(p, x - w + 1, top + v, w, 1, light ? "#d9f7ff" : "#439456");
        if (v % 3 !== 0) box(p, x - w, top + v, 2, 1, light ? "#8ac6db" : "#8dbe51");
      }
    }
    for (let j = -radius; j < radius; j += 5) box(p, x + j, top + radius + 4, 3, 1, "#194853");
  }
}

export function drawObject(p: Pen, kind: ObjectKind, x: number, y: number) {
  const b = (u: number, v: number, w: number, h: number, c: string) => box(p, x + u, y + v, w, h, c);
  const o = (u: number, v: number, w: number, h: number, c: string) => oval(p, x + u, y + v, w, h, c);
  const shade = "#25473e66";
  switch (kind) {
    case "cabin": return cabin(p, x, y + 1);
    case "fountain": return fountain(p, x, y - 3);
    case "oak": return tree(p, x, y + 5, 12 + Math.floor(hash(x, y) * 5), (x + y) / 16);
    case "pine": case "fir": return conifer(p, x, y + 4, kind === "fir");
    case "bridge": case "pier": return planks(p, x, y, kind === "pier");
    case "fence":
      o(0, 4, 8, 2, shade);
      for (const dy of [-5, 0]) {
        b(-8, dy, 16, 3, "#854a32");
        b(-8, dy, 16, 1, "#edac55");
      }
      for (const dx of [-7, 4]) {
        b(dx, -9, 4, 15, "#79452c");
        b(dx, -9, 3, 13, "#b77439");
        b(dx, -9, 4, 2, "#ffcc7e");
      }
      break;
    case "flowers":
      o(0, 3, 7, 2, shade);
      for (const [i, dx] of [-4, 2, -6, -1, 5, 2].entries()) flower(p, x + dx, y - 2 + i, i);
      break;
    case "rocks":
      o(0, 4, 10, 3, shade);
      for (const [u, v, r] of [[-2, -1, 7], [5, 2, 4], [-7, 3, 3]]) {
        o(u, v, r, r - 1, "#465066");
        o(u, v - 1, r - 1, r - 2, "#828998");
        o(u - 1, v - 2, r - 2, Math.max(1, r - 3), "#b9bfbc");
        b(u - r + 2, v - r + 1, r - 1, 1, "#eae3c3");
      }
      break;
    case "lily":
      o(0, 2, 8, 3, "#1b7497");
      o(0, 1, 7, 3, "#28775f");
      o(0, 0, 6, 3, "#75b654");
      b(-5, -1, 4, 1, "#c1df70");
      o(1, -3, 3, 2, "#f47a98");
      b(-2, -5, 1, 2, "#ffe7ea");
      b(3, -5, 1, 2, "#ffe7ea");
      b(0, -6, 2, 3, "#fff4ef");
      b(0, -3, 2, 1, "#ffda58");
      break;
    case "sign":
    case "lantern": {
      const lamp = kind === "lantern";
      o(1, 4, 6, 2, shade);
      b(-2, -16, 4, 21, "#533641");
      b(-1, -14, 2, 18, "#bf703b");
      if (lamp) {
        o(0, -17, 10, 9, "#ffc95648");
        b(-4, -21, 9, 11, "#533641");
        b(-3, -20, 7, 8, "#ffad48");
        b(-2, -19, 5, 6, "#fff4ac");
        b(0, -18, 1, 5, "#ffffff");
        b(-5, -22, 11, 2, "#663d44");
        b(-3, -24, 7, 2, "#ad5641");
        b(-1, -25, 3, 1, "#ffcf65");
      } else {
        b(-7, -13, 14, 8, "#6f3c32");
        b(-6, -12, 12, 5, "#e29b4c");
        b(-6, -12, 12, 1, "#ffe28b");
        b(-3, -10, 6, 1, "#754131");
        b(1, -11, 1, 3, "#754131");
      }
      break;
    }
    case "fire":
      o(0, 1, 9, 5, "#ffbd4077");
      for (let i = 0; i < 10; i++) {
        const dx = Math.round(Math.cos(i * Math.PI / 5) * 7), dy = Math.round(Math.sin(i * Math.PI / 5) * 3);
        o(dx, dy + 1, 2, 2, "#4f485a");
        o(dx, dy, 2, 1, "#9b9189");
      }
      b(-5, -1, 11, 4, "#733a2b");
      o(0, -4, 5, 5, "#d8402b");
      b(-2, -12, 3, 6, "#ef5320");
      b(3, -10, 2, 5, "#ef5320");
      o(0, -4, 3, 4, "#ff9b30");
      o(0, -3, 2, 3, "#fff284");
      b(1, -16, 1, 2, "#ffef72");
      b(-4, -13, 1, 1, "#ff9b30");
      break;
    case "mushrooms":
      o(0, 4, 7, 2, shade);
      for (const [u, v, r] of [[-3, 1, 5], [4, 4, 3]]) {
        b(u - 2, v - 4, 5, 6, "#955740");
        b(u - 1, v - 4, 3, 5, "#ffebbd");
        o(u, v - 5, r, r - 1, "#a73644");
        o(u, v - 6, r - 1, r - 2, "#f64c40");
        b(u - 2, v - 7, 2, 2, "#fff2d5");
        b(u + 1, v - 5, 2, 1, "#fff2d5");
      }
  }
}
