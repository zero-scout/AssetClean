import { assetPath, type StudioAnimation, type StudioAsset } from "../model";
import { loadSheet, loadVoyageSheets, type SampleSheets } from "./voyageSheets";
import { voyagePng } from "./voyagePng";

export type Skin = "sunny" | "glacier";

const items = [
  "coin", "gem", "energy", "compass", "calendar", "bag", "shop", "mail",
  "chest", "open", "star", "trophy", "scope", "potion", "hat", "ship",
];

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

function drawIcon(ctx: CanvasRenderingContext2D, atlas: HTMLImageElement, name: string) {
  const i = items.indexOf(name);
  const row = Math.floor(i / 4);
  // 两套图集底行中帽子和帆船较宽，沿透明间隙拆分。
  const xs = row === 3 ? [0, 310, 598, 929, 1254] : [0, 314, 619, 935, 1254];
  const ys = [0, 323, 617, 930, 1254];
  const col = i % 4;
  const x = xs[col]!, y = ys[row]!;
  const w = xs[col + 1]! - x, h = ys[row + 1]! - y;
  const scale = ctx.canvas.width / Math.max(w, h);
  ctx.drawImage(atlas, x, y, w, h, (ctx.canvas.width - w * scale) / 2, (ctx.canvas.height - h * scale) / 2, w * scale, h * scale);
}

function panel(kind: string, ice: boolean) {
  const bar = kind === "fill" || kind === "track";
  const ctx = bar ? surface(48, 16) : surface(192, 96);
  const rim = ice ? "#94ddff" : "#ebbc71";
  const pairs: Record<string, string[]> = {
    panel: ice ? ["#284276", "#111f46"] : ["#253e59", "#101e33"],
    slot: ice ? ["#344c85", "#1c3264"] : ["#36516c", "#1a304c"],
    active: ice ? ["#2971a3", "#173965"] : ["#237482", "#154052"],
    light: ice ? ["#f8ffff", "#b8eaff"] : ["#fffbeb", "#f1d7a4"],
    primary: ice ? ["#f3ffff", "#4dd6ff"] : ["#fff0a2", "#ed921f"],
    pressed: ice ? ["#32b3e3", "#b4edff"] : ["#df8317", "#ffda75"],
    disabled: ["#8998a8", "#607185"],
    fill: ice ? ["#aefffd", "#3896ff"] : ["#abfff9", "#20b4ce"],
    track: ["#071626", "#11273d"],
    danger: ["#874151", "#49273a"],
  };
  const [top, bottom] = pairs[kind]!;
  const gradient = ctx.createLinearGradient(0, 0, 0, ctx.canvas.height);
  gradient.addColorStop(0, top!);
  gradient.addColorStop(1, bottom!);
  if (bar) {
    ctx.beginPath();
    ctx.roundRect(0, 0, 48, 16, 6);
    ctx.fillStyle = gradient;
    ctx.fill();
    return ctx;
  }
  const edge = kind === "active" ? "#72ffff" : kind === "slot" ? "#758aa2" : rim;
  function bevel(d: number, r: number, stroke: string, line: number, fill?: string | CanvasGradient) {
    const x = 192 - d, y = 96 - d;
    ctx.beginPath();
    ctx.moveTo(d + r, d);
    for (const [a,b] of [[x-r,d],[x,d+r],[x,y-r],[x-r,y],[d+r,y],[d,y-r],[d,d+r]] as const) ctx.lineTo(a,b);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = line;
    ctx.stroke();
  }
  bevel(2, 14, "#091526", 4, gradient);
  bevel(3, 13, edge, 3);
  bevel(8, 10, kind === "primary" ? "#fff6c7" : edge + "85", 1.5);
  if (kind === "panel" || kind === "primary" || kind === "light") {
    for (const x of [17,175]) for (const y of [17,79]) {
      ctx.fillStyle = edge;
      ctx.beginPath();
      ctx.moveTo(x, y - 7); ctx.lineTo(x + 4, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 4, y);
      ctx.fill();
    }
  }
  return ctx;
}

export async function voyageAssets(keys: string[], skin: Skin, portrait: boolean, sample?: SampleSheets) {
  const ice = skin === "glacier";
  const { scene, atlas, cats, ports, deck } = sample ?? await loadVoyageSheets(skin, keys.includes("captain"));
  const canvases = new Map<string, HTMLCanvasElement>();
  const layers = keys.map(key => {
    let ctx: CanvasRenderingContext2D;
    let inset = 0;
    if (key === "sky") {
      ctx = portrait ? surface(720,1280) : surface(1672,941);
      if (portrait) ctx.drawImage(scene, 1100,0,529,941,0,0,720,1280);
      else ctx.drawImage(scene,0,0);
    } else if (key === "port") {
      ctx = surface(887,887);
      ctx.drawImage(ports!,ice ? 887 : 0,0,887,887,0,0,887,887);
    } else if (key === "deck") {
      ctx = surface(1577,887);
      if (ice) ctx.filter = "brightness(0.78) saturate(0.55)";
      ctx.drawImage(deck!,-105,0);
    } else if (key === "avatar_frame") {
      ctx = surface(192,192);
      ctx.beginPath(); ctx.arc(96,96,90,0,2*Math.PI);
      ctx.strokeStyle = ice ? "#c7ffff" : "#ffda84"; ctx.lineWidth = 8; ctx.stroke();
    } else if (key === "captain" || key === "avatar") {
      const avatar = key === "avatar";
      ctx = avatar ? surface(192,192) : surface(887,887);
      const x = ice ? 887 : 0;
      if (avatar) {
        ctx.beginPath(); ctx.arc(96,96,91,0,2*Math.PI);
        ctx.fillStyle = "#17263e"; ctx.fill(); ctx.clip();
        ctx.drawImage(cats!, x+248,0,505,505,0,0,192,192);
      } else ctx.drawImage(cats!,x,0,887,887,0,0,887,887);
    } else if (items.includes(key)) {
      ctx = surface(256,256);
      drawIcon(ctx, atlas, key);
    } else if (key === "shade") {
      ctx = surface(4,4);
      ctx.fillStyle = "#06163099"; ctx.fillRect(0,0,4,4);
    } else {
      ctx = panel(key, ice);
      inset = key === "fill" || key === "track" ? 7 : 24;
    }
    canvases.set(key, ctx.canvas);
    return { key, inset, canvas: ctx.canvas };
  });
  const blobs = await voyagePng(layers.map(layer => layer.canvas), sample?.signal);
  sample?.signal?.throwIfAborted();
  const assets = layers.map(({ key, inset, canvas }, i): StudioAsset => {
    const id = "voyage_" + key;
    const fileName = key + ".png";
    const { width, height } = canvas;
    const blob = blobs[i]!;
    return {
      id, fileName, relativePath: assetPath(fileName, id), source: "manual", width, height,
      mimeType: "image/png", blob, previewUrl: URL.createObjectURL(blob),
      ...(inset ? { slice: { top: inset, bottom: inset, left: inset, right: inset } } : {}),
    };
  });
  return { assets, canvases };
}

export async function voyageAnimations(images: Map<string, HTMLCanvasElement>, source?: HTMLImageElement, signal?: AbortSignal): Promise<StudioAnimation[]> {
  const slash = source ?? await loadSheet("slash.png");
  function clip(id: string, name: string, size: number, count: number, fps: number, draw: (ctx: CanvasRenderingContext2D, i: number) => void) {
    const width = size, height = id === "slash" ? 88 : size;
    const frames = Array.from({ length: count }, (_, i) => {
      const ctx = surface(width, height);
      draw(ctx, i);
      return ctx.canvas;
    });
    return { id, name, width, height, frames, fps };
  }
  function burst(ctx: CanvasRenderingContext2D, i: number) {
    if (i < 0) return;
    for (let k = 0; k < 12; k++) {
      const t = i / 13, a = k * Math.PI / 6;
      const r = 28 + (1 - (1 - t) ** 3) * (k % 2 ? 60 : 88);
      const s = (k % 2 ? 21 : 38) * Math.sin(Math.PI * t);
      ctx.drawImage(images.get("star")!, 128 + r * Math.cos(a) - s/2, 128 + r * Math.sin(a) - s/2, s, s);
    }
  }
  const clips = [
    clip("slash", "次元斩击", 192, 45, 30, (ctx, i) => ctx.drawImage(slash, i%5*192, Math.floor(i/5)*88, 192,88,0,0,192,88)),
    clip("reward", "奖励星芒", 256, 14, 20, burst),
    clip("unlock", "开启宝箱", 256, 20, 20, (ctx, i) => {
      const size = i < 6 ? 180 - i*3 : 180 + Math.max(0, 22 - (i-6)*4);
      ctx.drawImage(images.get(i < 6 ? "chest" : "open")!, (256-size)/2, 220-size, size, size);
      burst(ctx, i-6);
    }),
  ];
  const blobs = await voyagePng(clips.flatMap(c => c.frames), signal);
  signal?.throwIfAborted();
  let index = 0;
  return clips.map(({ id, name, width, height, frames, fps }) => ({
    id, name, width, height, fps, loop: "once", createdAt: Date.now(),
    frames: frames.map((_, i) => {
      const blob = blobs[index++]!;
      return { id: id + i, name: id + "_" + i, width, height, blob, previewUrl: URL.createObjectURL(blob) };
    }),
  }));
}
