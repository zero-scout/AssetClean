import { defaultRules, type Entity, type SceneDoc, type Vec } from "./model";
import type { PlayState } from "./physics";

type Point = [number, number];
type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };
type Floor = Rect & { id: string; top: number; bottom: number; center: Point };
export type Waypoint = { to: Point; jump?: boolean; floor?: string };
export type Plan = { target: Entity; path: Waypoint[]; cost: number };
const flat = (p: Vec): Point => [p[0], p[2]];
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const within = ([x, z]: Point, r: Rect) => x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;
const clamp = (x: number, min: number, max: number) =>
  min > max ? (min + max) / 2 : Math.min(max, Math.max(min, x));
const closest = ([x, z]: Point, r: Rect, pad = 0): Point => [
  clamp(x, r.minX + pad, r.maxX - pad),
  clamp(z, r.minZ + pad, r.maxZ - pad),
];

// A coarse horizontal navigation graph only proposes inputs. It never resolves contacts or awards a win.
function footprint(o: Entity): Floor {
  const [x, y, z] = o.position,
    [w, h, d] = o.scale,
    t = (o.rotation[1] * Math.PI) / 180;
  const a = Math.abs(Math.cos(t)),
    b = Math.abs(Math.sin(t));
  const rx = (w * a + d * b) / 2,
    rz = (d * a + w * b) / 2;
  return {
    id: o.id,
    top: y + h / 2,
    bottom: y - h / 2,
    center: [x, z],
    minX: x - rx,
    maxX: x + rx,
    minZ: z - rz,
    maxZ: z + rz,
  };
}

function crosses(a: Point, b: Point, r: Rect) {
  let enter = 0,
    exit = 1;
  for (let i = 0; i < 2; i++) {
    const from = a[i],
      d = b[i] - from;
    const lo = i === 0 ? r.minX : r.minZ,
      hi = i === 0 ? r.maxX : r.maxZ;
    if (Math.abs(d) < 1e-8) {
      if (from < lo || from > hi) return false;
      continue;
    }
    const u = (lo - from) / d,
      v = (hi - from) / d;
    enter = Math.max(enter, Math.min(u, v));
    exit = Math.min(exit, Math.max(u, v));
    if (enter > exit) return false;
  }
  return true;
}

/** Dijkstra, lazily evaluating line-of-sight or platform-to-platform edges. */
function shortest(count: number, cost: (a: number, b: number) => number): number[] | undefined {
  const seen = new Uint8Array(count),
    prev = new Int32Array(count).fill(-1),
    dist = new Float64Array(count).fill(Infinity);
  dist[0] = 0;
  while (true) {
    let picked = -1,
      best = Infinity;
    for (let i = 0; i < count; i++)
      if (!seen[i] && dist[i] < best) {
        picked = i;
        best = dist[i];
      }
    if (picked < 0) return;
    if (picked === 1) {
      const result: number[] = [];
      for (let at = 1; at !== 0; at = prev[at]) result.push(at);
      return result.reverse();
    }
    seen[picked] = 1;
    for (let j = 1; j < count; j++)
      if (!seen[j] && dist[j] > best) {
        const next = best + cost(picked, j);
        if (next < dist[j]) {
          dist[j] = next;
          prev[j] = picked;
        }
      }
  }
}

export function makePlanner(doc: SceneDoc) {
  const objects = doc.objects.filter((o) => !o.hidden);
  const player = objects.find((o) => o.role === "player")!;
  const cfg = doc.rules ?? defaultRules;
  const height = player.scale[1];
  const radius = Math.min(height / 2, player.scale[0] * 0.43, player.scale[2] * 0.43);
  const floors = objects.filter((o) => o.role === "solid").map(footprint);
  const goals = objects.filter((o) => o.role === "goal"),
    pickups = objects.filter((o) => o.role === "pickup");

  function floorNear(p: Vec, allowance: number) {
    const point = flat(p);
    return floors.filter((f) => within(point, f) && f.top <= p[1] + allowance).sort((a, b) => b.top - a.top)[0];
  }

  function walk(a: Point, b: Point, f: Floor): Point[] | undefined {
    if (distance(a, b) < 0.07) return [];
    const walls = floors
      .filter(
        (w) =>
          w !== f &&
          w.top > f.top + 0.085 &&
          w.bottom < f.top + height &&
          w.minX < f.maxX + radius &&
          w.maxX > f.minX - radius &&
          w.minZ < f.maxZ + radius &&
          w.maxZ > f.minZ - radius,
      )
      .map((w) => ({
        minX: w.minX - radius - 0.024,
        maxX: w.maxX + radius + 0.024,
        minZ: w.minZ - radius - 0.024,
        maxZ: w.maxZ + radius + 0.024,
      }));
    const clear = (from: Point, to: Point) => !walls.some((w) => crosses(from, to, w));
    if (clear(a, b)) return [b];
    // Bound the visibility graph on dense user scenes. Partial plans are never reported as wins.
    if (walls.length > 45) return;
    const nodes: Point[] = [a, b],
      pad = 0.16;
    for (const w of walls)
      for (const x of [w.minX - pad, w.maxX + pad])
        for (const z of [w.minZ - pad, w.maxZ + pad]) {
          const p: Point = [x, z];
          if (within(p, f) && !walls.some((other) => within(p, other))) nodes.push(p);
        }
    const ids = shortest(nodes.length, (i, j) =>
      clear(nodes[i], nodes[j]) ? distance(nodes[i], nodes[j]) : Infinity,
    );
    return ids?.map((i) => nodes[i]);
  }

  // A ballistic bound selects candidates. Rapier performs the actual jump.
  function crossing(a: Floor, b: Floor) {
    const rise = b.top - a.top,
      discriminant = cfg.jump ** 2 - 2 * cfg.gravity * rise;
    const edge = closest(b.center, a),
      other = closest(edge, b);
    if (distance(edge, other) < 0.025 && Math.abs(rise) < 0.035) {
      return { from: closest(other, a, 0.2), to: closest(edge, b, 0.25), jump: false };
    }
    if (discriminant < 0 || !cfg.jump) return;
    const seconds = (cfg.jump + Math.sqrt(discriminant)) / cfg.gravity;
    const gap = distance(edge, other);
    const allowance = Math.max(0.12, Math.min(0.6, (seconds * cfg.speed - gap) * 0.33));
    const from = closest(other, a, allowance),
      to = closest(edge, b, allowance);
    if (distance(from, to) > cfg.speed * seconds + 0.06) return;
    return { from, to, jump: true };
  }

  function route(state: PlayState, target: Entity): Plan | undefined {
    const start = floors.find((f) => f.id === state.support) ?? floorNear(state.position, 0);
    const dest = floorNear(target.position, 0.03);
    if (!start || !dest) return;
    const stops = [start, dest, ...floors.filter((f) => f !== start && f !== dest)];
    const stages =
      start === dest
        ? []
        : shortest(stops.length, (a, b) => {
            const f = stops[a],
              g = stops[b];
            if (Math.abs(g.top - f.top) < 0.04 && within(f.center, g) && within(g.center, f)) return Infinity;
            const jump = crossing(f, g);
            return jump ? distance(f.center, g.center) + (jump.jump ? 0.35 : 0) : Infinity;
          });
    if (!stages) return;
    const path: Waypoint[] = [];
    let origin = flat(state.position),
      current = start,
      length = 0;
    function line(target: Point) {
      const walkPath = walk(origin, target, current);
      if (!walkPath) return false;
      for (const to of walkPath) {
        path.push({ to });
        length += distance(origin, to);
        origin = to;
      }
      return true;
    }
    for (const stage of stages) {
      const next = stops[stage],
        link = crossing(current, next);
      if (!link || !line(link.from)) return;
      path.push({ to: link.to, jump: link.jump, floor: next.id });
      length += distance(link.from, link.to);
      origin = link.to;
      current = next;
    }
    if (!line(flat(target.position))) return;
    if (!path.length) path.push({ to: flat(target.position) });
    return { target, path, cost: length };
  }

  function remaining(state: PlayState) {
    const left = cfg.goalMode === "collect" ? pickups.filter((o) => !state.collected.includes(o.id)) : [];
    return (left.length ? left : goals)
      .slice()
      .sort(
        (a, b) =>
          distance(flat(state.position), flat(a.position)) - distance(flat(state.position), flat(b.position)),
      );
  }
  return { remaining, route };
}
