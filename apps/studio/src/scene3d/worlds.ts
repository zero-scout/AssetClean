import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import type { Entity, SceneDoc, Vec } from "./model";

type Tint = string | number | T.Color;
type XYZ = [number, number, number];
const PI = Math.PI;
const TAU = PI * 2;
const zero: XYZ = [0, 0, 0];

// Stable decoration when reloading, undoing or changing a material.
function seeded(seed: number) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}
function tint(color: Tint, strength: number) {
  return new T.Color(color).multiplyScalar(strength);
}

// Disposable CPU templates, never attached to the renderer. Each editable
// object owns one solid batch and optionally one self-lit batch.
const unitBox = new T.BoxGeometry().toNonIndexed();
const bevel = new RoundedBoxGeometry(1, 1, 1, 1, 0.085);
const rock = new T.DodecahedronGeometry(0.5);
const gem = new T.OctahedronGeometry(0.5);
const ball = new T.IcosahedronGeometry(0.5, 1);
const pillar = new T.CylinderGeometry(0.5, 0.5, 1, 10).toNonIndexed();
const spike = new T.ConeGeometry(0.5, 1, 7).toNonIndexed();

class Batch {
  private solid: T.BufferGeometry[] = [];
  private bright: T.BufferGeometry[] = [];
  private matrix = new T.Matrix4();
  private rotation = new T.Euler();
  private q = new T.Quaternion();
  private p = new T.Vector3();
  private s = new T.Vector3();

  piece(form: T.BufferGeometry, color: Tint, pos: XYZ, size: XYZ, angle: XYZ = zero, glow = false) {
    const g = form.index ? form.toNonIndexed() : new T.BufferGeometry().copy(form);
    g.deleteAttribute("uv");
    const c = new T.Color(color);
    const rgb = new Float32Array(g.getAttribute("position").count * 3);
    for (let i = 0; i < rgb.length; i += 3) c.toArray(rgb, i);
    g.setAttribute("color", new T.BufferAttribute(rgb, 3));
    this.matrix.compose(
      this.p.fromArray(pos),
      this.q.setFromEuler(this.rotation.set(...angle)),
      this.s.fromArray(size),
    );
    g.applyMatrix4(this.matrix);
    (glow ? this.bright : this.solid).push(g);
  }

  beam(a: XYZ, b: XYZ, w: number, color: Tint, glow = false) {
    const d = new T.Vector3(...b).sub(new T.Vector3(...a));
    const length = d.length();
    const center: XYZ = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const angles = new T.Euler().setFromQuaternion(this.q.setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize()));
    this.piece(pillar, color, center, [w, length, w], [angles.x, angles.y, angles.z], glow);
  }

  finish(shadows = true) {
    const root = new T.Group();
    for (const pile of [this.solid, this.bright]) {
      if (!pile.length) continue;
      const lit = pile === this.solid;
      const geometry = mergeGeometries(pile);
      pile.forEach((g) => g.dispose());
      pile.length = 0;
      const mat = lit
        ? new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.87, metalness: 0.02 })
        : new T.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
      const mesh = new T.Mesh(geometry, mat);
      mesh.castShadow = mesh.receiveShadow = lit && shadows;
      root.add(mesh);
    }
    return root;
  }
}

type Theme = SceneDoc["theme"];
function entity(
  id: string,
  name: string,
  kind: Entity["kind"],
  role: Entity["role"],
  position: Vec,
  scale: Vec,
  color: string,
  yaw = 0,
): Entity {
  return { id, name, kind, role, position, scale, color, rotation: [0, yaw, 0] };
}

const hero = (x: number, y: number, z: number) =>
  entity("traveler", "旅人", "hero", "player", [x, y + 0.765, z], [0.8, 1.5, 0.8], "#f54733", 18);
const jewel = (n: number, x: number, y: number, z: number, color = "#ffaa16") =>
  entity("shard-" + n, "晶石 0" + n, "crystal", "pickup", [x, y + 0.84, z], [0.85, 1.22, 0.85], color);
const gate = (x: number, y: number, z: number, color = "#34ffed") =>
  entity("gate", "星环传送门", "gate", "goal", [x, y + 1.77, z], [3.6, 3.54, 1.05], color, 13);

function skyIsles(): SceneDoc {
  const island = (n: number, name: string, x: number, y: number, z: number, w: number, d: number, col: string) =>
    entity("isle-" + n, name, "island", "solid", [x, y - 0.49, z], [w, 0.98, d], col);
  return {
    title: "云海遗迹",
    theme: "sky",
    objects: [
      hero(-4.45, 0, 4.35),
      island(1, "晨曦起点", -4.45, 0, 4.35, 4.9, 4.6, "#99ce56"),
      island(2, "松林断崖", -4.45, 0.48, -0.6, 4.26, 3.64, "#8cca60"),
      island(3, "遗迹踏石", 0.2, 0.93, -0.6, 2.84, 3.04, "#acd55c"),
      island(4, "落星石台", 4.6, 0.55, -0.6, 3.76, 3.5, "#86c652"),
      island(5, "神殿浮岛", 4.6, 1.21, -5.89, 5.2, 4.34, "#9ace5e"),
      jewel(1, -4.45, 0.48, -0.6),
      jewel(2, 0.2, 0.93, -0.6),
      jewel(3, 4.6, 0.55, -0.6),
      gate(4.6, 1.21, -6.12),
      entity("pine-1", "山松", "tree", "prop", [-6.1, 1.92, 3.32], [1.92, 3.85, 1.92], "#12805e"),
      entity("pine-2", "青杉", "tree", "prop", [-5.88, 1.89, -1.45], [1.58, 2.84, 1.58], "#2a9965"),
      entity("pine-3", "神殿古杉", "tree", "prop", [6.41, 3.17, -6.81], [1.96, 3.93, 1.96], "#208462"),
      entity("arch-1", "风蚀石柱", "ruin", "prop", [-3.15, 1.8, -1.84], [0.87, 2.64, 0.87], "#bdb9a8"),
      entity("arch-2", "遗迹灯柱", "ruin", "prop", [5.88, 1.4, 0.41], [0.74, 1.7, 0.74], "#d1c8b7"),
      entity("arch-3", "古老路标", "ruin", "prop", [-2.74, 0.92, 5.26], [0.74, 1.84, 0.74], "#ccbda1"),
    ],
  };
}

function starport(): SceneDoc {
  const objects: Entity[] = [
    hero(-6, 0, 5),
    entity("dock", "星港地台", "island", "solid", [0, -0.5, 0], [16, 1, 14], "#224874"),
    { ...gate(6.52, 0, -5.4, "#ff9052"), position: [6.52, 1.39, -5.4], scale: [2.64, 2.78, 0.93] },
    jewel(1, -6, 0, -5, "#24dafa"),
    jewel(2, 0, 0, 4.97, "#24dafa"),
    jewel(3, 6, 0, 4.97, "#24dafa"),
  ];
  const walls: [number, number, number, number][] = [
    [-4, 2.08, 0.76, 9.8],
    [-4, -6.5, 0.76, 1],
    [-1, -1.6, 0.76, 10.8],
    [2, 1.24, 0.76, 11.5],
    [5, -1.9, 0.76, 10.2],
    [-3.2, 2, 1.2, 0.7],
    [1.2, -1.4, 1.2, 0.7],
    [2.8, 1, 1.2, 0.7],
  ];
  for (const [i, [x, z, w, d]] of walls.entries()) {
    objects.push(entity("barrier-" + (i + 1), "隔离墙 " + (i + 1), "box", "solid", [x, 1, z], [w, 2, d], "#69a4d1"));
  }
  return { title: "星港迷阵", theme: "dusk", objects };
}

export const templates: SceneDoc[] = [
  skyIsles(),
  starport(),
  {
    title: "基础场地",
    theme: "grid",
    objects: [
      hero(0, 0, 3),
      entity("floor", "地面", "box", "solid", [0, -0.3, 0], [14, 0.6, 12], "#dce5ee"),
      jewel(1, 0, 0, 0),
      gate(0, 0, -4),
    ],
  },
];

// Local origin is the centre of a one-unit silhouette. Positive Z faces the viewer.
function traveler(b: Batch, cloth: Tint) {
  const ink = 0x213348,
    boots = 0x53323b,
    trim = 0xffdf92;
  for (const sign of [-1, 1]) {
    b.piece(pillar, ink, [0.115 * sign, -0.311, 0], [0.13, 0.18, 0.13]);
    b.piece(bevel, boots, [0.115 * sign, -0.425, 0.021], [0.168, 0.14, 0.216]);
    b.piece(bevel, trim, [0.115 * sign, -0.377, 0.021], [0.176, 0.03, 0.22]);
    b.beam([0.15 * sign, 0.04, 0], [0.242 * sign, -0.17, 0.03], 0.117, tint(cloth, 0.68));
    b.piece(rock, boots, [0.245 * sign, -0.164, 0.045], [0.13, 0.14, 0.13]);
  }
  b.piece(new T.CylinderGeometry(0.146, 0.225, 0.306, 12), cloth, [0, -0.113, 0], [1, 1, 0.82]);
  b.piece(pillar, trim, [0, -0.249, 0], [0.454, 0.026, 0.38]);
  b.piece(rock, trim, [0, -0.063, 0.169], [0.064, 0.078, 0.035]);
  b.piece(bevel, boots, [0, -0.05, -0.172], [0.28, 0.276, 0.122]);
  b.piece(pillar, 0xe7b37a, [0, 0.057, -0.228], [0.106, 0.367, 0.106], [0, 0, PI / 2]);
  b.piece(ball, cloth, [0, 0.249, 0], [0.58, 0.5, 0.54]);
  b.piece(ball, trim, [0, 0.233, 0.106], [0.51, 0.398, 0.382]);
  b.piece(ball, 0x132338, [0, 0.22, 0.147], [0.45, 0.336, 0.334]);
  b.piece(pillar, 0xffac34, [0, 0.058, 0.025], [0.44, 0.087, 0.407]);
  for (const side of [-1, 1]) {
    b.piece(bevel, 0xb4ffff, [0.087 * side, 0.22, 0.306], [0.037, 0.079, 0.034], zero, true);
    b.piece(rock, trim, [0.252 * side, 0.254, -0.01], [0.083, 0.16, 0.12]);
  }
  b.piece(unitBox, 0xff7828, [-0.262, 0.057, -0.207], [0.298, 0.085, 0.025], [0.22, 0.42, 0.16]);
  b.piece(unitBox, 0xffbc40, [-0.481, 0.046, -0.146], [0.174, 0.08, 0.025], [0.11, 0.1, -0.36]);
}

function tree(b: Batch, color: Tint) {
  b.piece(pillar, 0x6e4638, [0, -0.286, 0], [0.16, 0.425, 0.16]);
  b.piece(rock, 0x544943, [0, -0.463, 0], [0.31, 0.106, 0.322]);
  for (let i = 0; i < 4; i++) {
    const w = 0.96 - i * 0.174,
      y = -0.115 + i * 0.136;
    b.piece(spike, tint(color, 0.43 + 0.18 * i), [0, y - 0.055, 0], [w, 0.32, w], [0, i, 0]);
    b.piece(spike, tint(color, 0.64 + 0.29 * i), [0, y - 0.008, 0], [0.924 * w, 0.381, 0.924 * w], [0, i, 0]);
  }
}

function ruin(b: Batch, color: Tint) {
  b.piece(bevel, 0x435362, [0, -0.46, 0], [1, 0.08, 1]);
  b.piece(bevel, color, [0, -0.388, 0], [0.887, 0.087, 0.887]);
  b.piece(pillar, tint(color, 0.91), [0, -0.021, 0], [0.676, 0.734, 0.676]);
  for (let i = 0; i < 8; i++) {
    const angle = (TAU * i) / 8;
    b.piece(
      unitBox,
      tint(color, 0.73),
      [0.34 * Math.sin(angle), -0.015, 0.34 * Math.cos(angle)],
      [0.125, 0.604, 0.055],
      [0, angle, 0],
    );
  }
  for (const y of [-0.31, 0.254, 0.33]) {
    b.piece(pillar, 0x685038, [0, y, 0], [0.812, 0.055, 0.812]);
    b.piece(pillar, 0xfee286, [0, y + 0.01, 0], [0.827, 0.015, 0.827], zero, true);
  }
  b.piece(bevel, color, [0, 0.384, 0], [0.931, 0.096, 0.931]);
  b.piece(bevel, 0x6b9143, [0, 0.444, 0], [0.87, 0.038, 0.853]);
  b.piece(rock, 0x9ec644, [0.14, 0.47, 0.1], [0.43, 0.088, 0.58]);
  for (const x of [-0.24, -0.153, -0.09, 0.094]) {
    b.piece(unitBox, 0x419963, [x, 0.379, 0.482], [0.058, 0.22 + x * 0.6, 0.065]);
  }
}

// The top sits exactly on the Rapier surface. Lower rock strata and trails
// of ivy are visual only and extend below the support.
function island(b: Batch, color: Tint, id: string) {
  const rand = seeded(id.split("").reduce((v, c) => v * 31 + c.charCodeAt(0), 27));
  const slate = [0x43455a, 0x685563, 0x7a6362, 0x564c60, 0x445267];
  b.piece(bevel, 0x585566, [0, -0.3, 0], [0.97, 1.2, 0.97]);
  b.piece(rock, 0x464856, [0, -1.05, 0], [1.16, 2.3, 1.07]);
  for (let i = 0; i < 22; i++) {
    const a = (TAU * i) / 22,
      radius = 0.433 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    const x = radius * Math.sin(a),
      z = radius * Math.cos(a),
      h = 0.93 + rand() * 1.54;
    b.piece(
      rock,
      slate[i % slate.length],
      [x * 0.91, 0.27 - h * 0.42, z * 0.91],
      [0.23 + rand() * 0.108, h, 0.19 + rand() * 0.144],
      [0.032, rand() * PI, 0.024],
    );
    b.piece(rock, 0x725c54, [x, 0.251, z], [0.173, 0.319, 0.179]);
    const grass = tint(color, 0.57 + 0.67 * rand());
    b.piece(rock, grass, [x, 0.363, z], [0.197, 0.238 + rand() * 0.04, 0.19], [0, rand() * TAU, 0]);
    if (rand() > 0.45) {
      const length = 0.33 + rand() * 1.25;
      const dx = x * 1.207,
        dz = z * 1.207;
      b.piece(pillar, 0x174f50, [dx, 0.32 - length * 0.5, dz], [0.012, length, 0.012]);
      for (let j = 0; j < 6; j++) {
        const q = 1 - j * 0.081;
        b.piece(
          rock,
          tint(0x2c9a46, 0.49 + rand()),
          [dx + rand() * 0.017, 0.263 - (j * length) / 6, dz],
          [0.063 * q, 0.194 * q, 0.069 * q],
          [0, rand(), 0.18],
        );
      }
    }
    if (i % 4 === 0)
      b.piece(
        rock,
        slate[(i + 2) % 5],
        [x * 1.15, -1.59 - rand() * 1.19, z * 1.18],
        [0.095, 0.415, 0.088],
        [0, rand(), 0.15],
      );
  }
  b.piece(bevel, tint(color, 0.25), [0, 0.265, 0], [1, 0.291, 1]);
  b.piece(bevel, color, [0, 0.404, 0], [1, 0.19, 1]);
  for (let i = 0; i < 10; i++) {
    const a = (i * TAU) / 10;
    b.piece(
      bevel,
      tint(0xc9c69f, 0.78 + rand() * 0.27),
      [Math.sin(a) * 0.235, 0.486, Math.cos(a) * 0.235],
      [0.132, 0.066, 0.092],
      [0, a, 0],
    );
  }
  b.piece(pillar, 0xded6ad, [0, 0.497, 0], [0.357, 0.042, 0.357]);
  b.piece(pillar, 0xb8a989, [0, 0.523, 0], [0.295, 0.013, 0.295]);
  b.piece(pillar, 0xd8d3ba, [0, 0.532, 0], [0.242, 0.017, 0.242]);
  b.piece(unitBox, 0xe3ab58, [0, 0.544, 0], [0.116, 0.011, 0.116], [0, 0.785, 0]);
  for (let i = 0; i < 38; i++) {
    const a = rand() * TAU;
    const r = (0.32 + rand() * 0.13) / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    const x = r * Math.sin(a),
      z = r * Math.cos(a);
    if (i % 8 === 0) {
      b.piece(rock, 0x86908b, [x, 0.513, z], [0.061, 0.13, 0.063]);
      b.piece(rock, 0xb9afa3, [x - 0.032, 0.52, z], [0.034, 0.077, 0.044]);
    } else {
      for (let j = -1; j <= 1; j++)
        b.piece(
          spike,
          j === 0 ? 0x52a74a : 0x75b34d,
          [x + j * 0.011, 0.554, z],
          [0.018, 0.134 + rand() * 0.161, 0.021],
          [0, rand(), -j * 0.22],
        );
      if (i % 3 === 0) b.piece(rock, i % 2 ? 0xffc220 : 0xfff6d8, [x, 0.628, z], [0.026, 0.084, 0.023]);
    }
  }
}

function arch(b: Batch, color: Tint, lit: boolean) {
  const dark = lit ? 0x283b63 : 0x43505d,
    gold = lit ? 0xd27243 : 0xd69849;
  b.piece(bevel, dark, [0, -0.462, 0], [0.875, 0.075, 1]);
  b.piece(bevel, gold, [0, -0.424, 0], [0.799, 0.035, 0.813]);
  const segments = 16;
  for (let i = 0; i < segments; i++) {
    const a = (i * TAU) / segments,
      dx = Math.sin(a),
      dy = Math.cos(a);
    const r = i % 4 === 0 ? 0.427 : 0.406;
    b.piece(
      bevel,
      i % 4 === 0 ? dark : lit ? 0x52688d : 0xbca98c,
      [dx * r, dy * r, 0],
      [0.151, 0.119, 0.52],
      [0, 0, -a],
    );
    b.piece(unitBox, gold, [dx * 0.392, dy * 0.392, 0.278], [0.149, 0.025, 0.046], [0, 0, -a]);
    b.piece(unitBox, color, [dx * 0.339, dy * 0.339, 0.196], [0.123, 0.028, 0.12], [0, 0, -a], true);
    if (i % 4 === 0) {
      b.piece(unitBox, 0xfff7cc, [dx * 0.446, dy * 0.446, 0.29], [0.051, 0.051, 0.12], [0, 0, -a + PI / 4], true);
    }
  }
  b.piece(new T.TorusGeometry(0.308, 0.006, 6, 52), color, [0, 0, 0.025], [1, 1, 1], zero, true);
  b.piece(new T.TorusGeometry(0.264, 0.002, 5, 42), 0xf3ffe1, [0, 0, 0.036], [1, 1, 1], zero, true);
  b.piece(gem, 0xffffff, [0, 0, 0.08], [0.054, 0.143, 0.179], zero, true);
  for (let i = 0; i < 21; i++) {
    const a = (i * TAU) / 21;
    b.piece(
      gem,
      i % 3 ? 0xfff3b1 : 0xffffff,
      [0.286 * Math.sin(a), 0.286 * Math.cos(a), 0.152],
      [0.01, 0.027, 0.019],
      [0, 0, -a],
      true,
    );
  }
}

function station(b: Batch, color: Tint) {
  b.piece(unitBox, color, zero, [1, 1, 1]);
  for (let i = 0; i < 8; i++)
    for (let j = 0; j < 7; j++) {
      const x = (i - 3.5) / 8,
        z = (j - 3) / 7;
      b.piece(bevel, tint(color, 0.56 + 0.15 * ((i + j) % 2)), [x, 0.496, z], [0.121, 0.014, 0.138]);
      b.piece(unitBox, 0x648bad, [x - 0.047, 0.504, z - 0.055], [0.021, 0.003, 0.003]);
      if (i === 0 || i === 7)
        b.piece(unitBox, 0x42efff, [x + 0.056 * Math.sign(x), 0.504, z], [0.003, 0.008, 0.124], zero, true);
      if (j === 0 || j === 6)
        b.piece(unitBox, 0xffbe6b, [x, 0.504, z + 0.064 * Math.sign(z)], [0.109, 0.008, 0.003], zero, true);
    }
  for (let i = 0; i < 8; i++)
    for (const z of [-0.502, 0.502]) {
      b.piece(bevel, 0x112342, [(i - 3.5) / 8, -0.018, z], [0.115, 0.64, 0.009]);
      b.piece(unitBox, 0x15dbe7, [(i - 3.5) / 8, 0.06, z * 1.013], [0.089, 0.09, 0.006], zero, true);
    }
}

export function createVisual(entity: Entity, theme: Theme): T.Object3D {
  const b = new Batch(),
    c = entity.color;
  switch (entity.kind) {
    case "hero":
      traveler(b, c);
      break;
    case "tree":
      tree(b, c);
      break;
    case "ruin":
      ruin(b, c);
      break;
    case "crystal":
      b.piece(gem, c, zero, [0.79, 0.97, 0.79], [0, PI / 4, 0]);
      b.piece(gem, tint(c, 1.67), [0, 0.03, 0.062], [0.48, 0.85, 0.56], [0, PI / 4, 0], true);
      for (const side of [-1, 1])
        b.piece(gem, 0xfff9b5, [side * 0.42, -side * 0.144, 0.119], [0.108, 0.184, 0.126], zero, true);
      b.piece(new T.TorusGeometry(0.421, 0.016, 5, 22), 0xffeb91, zero, [1, 1, 1], [1.28, 0.11, 0.32], true);
      break;
    case "gate":
      arch(b, c, theme === "dusk");
      break;
    case "island":
      if (theme === "dusk") station(b, c);
      else island(b, c, entity.id);
      break;
    case "cone":
      b.piece(new T.ConeGeometry(0.5, 1, 24), c, zero, [1, 1, 1]);
      break;
    case "ball":
      b.piece(new T.SphereGeometry(0.5, 28, 18), c, zero, [1, 1, 1]);
      break;
    case "cylinder":
      b.piece(new T.CylinderGeometry(0.5, 0.5, 1, 28), c, zero, [1, 1, 1]);
      break;
    default:
      if (theme === "dusk") {
        b.piece(bevel, c, zero, [1, 1, 1]);
        b.piece(bevel, tint(c, 0.26), [0, 0.235, 0], [1.008, 0.362, 1.008]);
        b.piece(unitBox, 0x40e3fe, [0, 0.36, 0], [1.009, 0.025, 1.009], zero, true);
        b.piece(bevel, tint(c, 0.56), [0, 0.461, 0], [0.87, 0.084, 0.87]);
        const strip: XYZ = entity.scale[2] > entity.scale[0] ? [0.06, 0.02, 0.81] : [0.81, 0.02, 0.06];
        b.piece(unitBox, 0x8be7ff, [0, 0.503, 0], strip, zero, true);
      } else b.piece(bevel, c, zero, [1, 1, 1]);
  }
  const obj = b.finish();
  if (entity.kind === "hero") obj.scale.set(1.53, 1, 1.66);
  if (entity.kind === "gate") {
    const disk = new T.Mesh(
      new T.CircleGeometry(0.344, 48),
      new T.MeshBasicMaterial({
        color: c,
        transparent: true,
        opacity: 0.52,
        side: T.DoubleSide,
        depthWrite: false,
      }),
    );
    obj.add(disk);
  }
  // Leave the outer transform untouched for world-space editor gizmos.
  const item = new T.Group();
  item.add(obj);
  return item;
}

function distantIsles(b: Batch) {
  const rand = seeded(79);
  const peak = (x: number, y: number, z: number, w: number, h: number) => {
    b.piece(rock, 0x447e8e, [x, y - h * 0.37, z], [w, h * 0.87, w], [0.07, rand(), 0.032]);
    b.piece(rock, 0x51959a, [x, y - h * 0.12, z], [w * 1.03, h * 0.31, w], [0.01, rand(), 0.02]);
    b.piece(rock, 0x76b876, [x, y, z], [w, 0.144 * h, w]);
    for (let j = 0; j < 7; j++) {
      const angle = TAU * rand(),
        r = rand() * w * 0.235,
        height = (0.23 + rand() * 0.31) * w;
      const dx = x + Math.sin(angle) * r,
        dz = z + Math.cos(angle) * r;
      b.piece(spike, 0x237b72, [dx, y + height * 0.5, dz], [0.178 * w, height, 0.178 * w]);
      b.piece(spike, 0x368969, [dx, y + height * 0.77, dz], [0.163 * w, height * 0.92, 0.163 * w]);
    }
    const fall = x * 0.99;
    for (let j = -1; j <= 1; j++) {
      b.piece(
        unitBox,
        j === 0 ? 0xb6faff : 0x66c8e6,
        [fall + 0.18 * j, y - 14, z + w * 0.49],
        [0.24, 28, 0.076],
        zero,
        true,
      );
    }
    for (let j = 0; j < 6; j++) {
      const span = rand() + 0.28;
      b.piece(
        rock,
        0x689a9e,
        [x + (rand() - 0.5) * w * 1.25, y - h * (0.55 + 0.46 * rand()), z + rand() * w * 0.72],
        [span, span * 1.55, span],
      );
    }
  };
  for (let i = 0; i < 18; i++) {
    const a = (i * TAU) / 18,
      r = 20 + rand() * 20;
    peak(r * Math.sin(a), -7 + rand() * 7, r * Math.cos(a), 5 + rand() * 11, 11 + rand() * 15);
  }
  peak(-18, -5, -8, 6, 10);
  peak(14, -4, -10, 6, 11);
  peak(-7, -7, -10, 3, 9);
  for (let i = 0; i < 19; i++) {
    const a = (TAU * i) / 19;
    b.piece(ball, 0x91bbdf, [Math.sin(a) * 10, -19 + rand() * 3, Math.cos(a) * 12], [13, 9, 13]);
  }
  for (let i = 0; i < 35; i++) {
    const a = (i * TAU) / 35,
      r = 13 + rand() * 35;
    const x = Math.sin(a) * r,
      z = Math.cos(a) * r;
    const y = -10.5 + rand() * 5;
    for (let j = 0; j < 7; j++) {
      const s = rand() * 3.25 + 2;
      b.piece(
        ball,
        0xb3d2eb,
        [x + (rand() - 0.5) * 11, y - rand() * 2, z + (rand() - 0.5) * 6],
        [s * 1.76, s * 1.2, s * 1.52],
      );
    }
  }
}

function city(b: Batch) {
  const rand = seeded(112);
  for (let i = 0; i < 84; i++) {
    const a = (i / 84) * TAU,
      d = 19 + rand() * 26;
    const x = Math.cos(a) * d,
      z = Math.sin(a) * d,
      w = 1.25 + rand() * 4;
    const y = (d < 27 ? -5 : 0) + rand() * 8 - 5;
    const c = [0x162c55, 0x213058, 0x1c365d, 0x283d64][i % 4];
    const strip = [0x58dcff, 0xffa164, 0x498def, 0xff6652][i % 4];
    b.piece(unitBox, c, [x, y - 16, z], [w, 32, w]);
    b.piece(unitBox, 0x172d54, [x, y + 0.28, z], [w * 0.76, 0.7, w * 0.76]);
    b.piece(unitBox, strip, [x, y - 0.27, z], [w + 0.032, 0.13, w + 0.032], zero, true);
    if (i % 3 === 0) {
      b.piece(pillar, 0x1e3768, [x, y + 1.92, z], [0.1, 3, 0.1]);
      b.piece(rock, 0xff7259, [x, y + 3.52, z], [0.218, 0.202, 0.218], zero, true);
    }
    for (let j = 0; j < 10; j++) {
      const floor = y - 1.62 - j * 1.22;
      b.piece(unitBox, tint(strip, 0.58 * rand()), [x - w * 0.24, floor, z], [w * 0.24, 0.207, w + 0.01], zero, true);
      b.piece(unitBox, tint(strip, 0.53 * rand()), [x, floor, z - w * 0.21], [w + 0.01, 0.19, w * 0.39], zero, true);
    }
  }
}

export function createEnvironment(theme: Theme, scene: T.Scene) {
  const environment = new T.Group();
  environment.name = "Environment";
  scene.add(environment);
  const dusk = theme === "dusk",
    neutral = theme === "grid";
  // Scenery has its own depth buffer. A wide editor view must never put a cloud in front of a level.
  const background = neutral ? undefined : new T.Scene();
  const sky = new T.SphereGeometry(116, 48, 42);
  const points = sky.getAttribute("position");
  const rgb = new Float32Array(points.count * 3);
  const high = new T.Color(dusk ? 0x07172c : 0x5abbdc);
  const mid = new T.Color(dusk ? 0x193766 : 0xffead1);
  const low = new T.Color(dusk ? 0x071a36 : 0x76b0d4);
  for (let i = 0; i < points.count; i++) {
    const y = points.getY(i) / 116;
    const color = mid.clone().lerp(y > 0 ? high : low, Math.min(1, Math.abs(y) * 1.86));
    color.toArray(rgb, 3 * i);
  }
  sky.setAttribute("color", new T.BufferAttribute(rgb, 3));
  const dome = new T.Mesh(
    sky,
    new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide, fog: false, depthWrite: false }),
  );
  dome.renderOrder = -1000;
  if (neutral) {
    scene.background = new T.Color(0x394651);
    scene.fog = new T.Fog(0x394651, 24, 68);
    const grid = new T.GridHelper(120, 120, 0x81949c, 0x596772);
    grid.position.y = -0.31;
    environment.add(grid);
    dome.geometry.dispose();
    dome.material.dispose();
  } else {
    background!.add(dome);
    background!.background = mid;
    background!.fog = new T.Fog(dusk ? 0x163058 : 0xc1e5eb, dusk ? 24 : 23, dusk ? 57 : 58);
    const far = new Batch();
    if (dusk) city(far);
    else distantIsles(far);
    background!.add(far.finish(false));
  }
  const ambient = new T.HemisphereLight(dusk ? 0xc4dbff : 0xfffbe5, dusk ? 0x474ebb : 0x8686bd, dusk ? 1.72 : 1.66);
  const key = new T.DirectionalLight(dusk ? 0x92d1fe : 0xffefd6, dusk ? 1.9 : 2.08);
  key.position.set(-9, 15, 5);
  key.castShadow = true;
  Object.assign(key.shadow.camera, { left: -13, right: 13, bottom: -13, top: 13, near: 0.2, far: 46 });
  key.shadow.mapSize.set(1536, 1536);
  key.shadow.bias = -0.00034;
  key.shadow.normalBias = 0.027;
  key.shadow.camera.updateProjectionMatrix();
  const rim = new T.DirectionalLight(dusk ? 0xfe9361 : 0xffedb6, dusk ? 2.9 : 1.39);
  rim.position.set(2, 5, -9);
  environment.add(ambient, key, rim);
  if (background) {
    const sun = new T.DirectionalLight(key.color, key.intensity);
    sun.position.copy(key.position);
    background.add(ambient.clone(), sun, rim.clone());
  }
  const eye: Vec = dusk ? [4, 20, 15] : neutral ? [9.4, 10.6, 16.5] : [4.5, 13.55, 18.8];
  const target: Vec = [0, 0.32, 0];
  return {
    eye,
    target,
    background,
    fov: neutral || dusk ? 44 : 41,
    dispose() {
      environment.removeFromParent();
      if (background) environment.add(background);
      environment.traverse((o) => {
        if (o instanceof T.Mesh || o instanceof T.LineSegments) {
          o.geometry.dispose();
          for (const m of [o.material].flat()) m.dispose();
        }
      });
      key.shadow.dispose();
    },
  };
}

// Merge built-in, static decorative meshes only while playing. Editing retains per-entity
// geometry and ray targets. Imported materials, triggers and all physics actors stay independent.
export function batchScenery(scene: T.Scene, entries: Iterable<{ entity: Entity; root: T.Group }>) {
  const meshes: T.Mesh[] = [];
  for (const { entity, root } of entries) {
    if (entity.hidden || entity.role !== "prop" || entity.kind === "glb" || entity.kind === "gate") continue;
    root.updateMatrixWorld(true);
    root.traverse((node) => {
      if (node instanceof T.Mesh && node.visible && !node.material.transparent && node.material.vertexColors)
        meshes.push(node);
    });
  }
  if (meshes.length < 12) return;
  const groups: T.Mesh[] = [];
  for (const lit of [true, false]) {
    const items = meshes.filter((m) => m.castShadow === lit);
    if (!items.length) continue;
    const parts = items.map((m) => m.geometry.clone().applyMatrix4(m.matrixWorld));
    const combined = mergeGeometries(parts);
    for (const g of parts) g.dispose();
    if (!combined) continue;
    const merged = new T.Mesh(combined, items[0].material);
    merged.castShadow = merged.receiveShadow = lit;
    groups.push(merged);
    scene.add(merged);
    for (const mesh of items) mesh.visible = false;
  }
  return () => {
    for (const m of meshes) m.visible = true;
    for (const m of groups) {
      m.removeFromParent();
      m.geometry.dispose();
    }
  };
}
