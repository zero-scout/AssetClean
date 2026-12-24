import RAPIER, { type RigidBody } from "@dimforge/rapier3d-compat";
import { Euler, Quaternion } from "three";
import { HZ } from "./playtrace";
import { defaultRules, type Entity, type SceneDoc, type Vec } from "./model";

export interface PlayState {
  position: Vec;
  grounded: boolean;
  velocity: Vec;
  support: string | null;
  collected: string[];
  total: number;
  won: boolean;
  timedOut: boolean;
  falls: number;
  time: number;
  nearGoal: boolean;
  checkpoint?:string;
}

export interface Simulation {
  step(dt: number, x: number, z: number, jump: boolean): void;
  pose(id: string): { position: Vec; rotation: Vec } | undefined;
  state(): PlayState;
  dispose(): void;
}

const STEPS_PER_SECOND = HZ;
const FIXED = 1 / STEPS_PER_SECOND;
const DEG = Math.PI / 180;
let wasm: Promise<void> | undefined;

function colliderFor(e: Entity) {
  const [x, y, z] = e.scale.map((n) => n / 2);
  const shape = RAPIER.ColliderDesc;
  if (e.kind === "ball") return shape.ball(Math.min(x, y, z));
  if (e.kind === "cylinder") return shape.cylinder(y, Math.min(x, z));
  if (e.kind === "cone") return shape.cone(y, Math.min(x, z));
  return shape.cuboid(x, y, z);
}

/** An input edge belongs to the next simulated tick, even when a UI frame is shorter than one tick. */
export async function createPhysics(
  doc: SceneDoc,
  onTick?: (x: number, z: number, jump: boolean) => void,
): Promise<Simulation> {
  const { speed, jump: launchSpeed, gravity, timeLimit, goalMode } = doc.rules ?? defaultRules;
  const objects = doc.objects.filter((o) => !o.hidden);
  const actors = objects.filter((o) => o.role === "player");
  const solids = objects.filter((o) => o.role === "solid");
  if (actors.length !== 1) throw new Error("请保留一名可见的玩家，再开始试玩");
  if (!solids.length) throw new Error("请添加地面，并将其设为固定碰撞体");
  await (wasm ??= RAPIER.init().catch((error) => {
    wasm = undefined;
    throw error;
  }));

  const actor = actors[0];
  const pickups = objects.filter((o) => o.role === "pickup");
  const goals = objects.filter((o) => o.role === "goal");
  const surfaces = new Map<number, string>();
  const moving = new Map<string, RigidBody>();
  const world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
  world.timestep = FIXED;
  for (const o of objects) {
    const moves = o.role === "dynamic";
    if (!moves && o.role !== "solid") continue;
    const [a, b, c] = o.rotation;
    const rotation = new Quaternion().setFromEuler(new Euler(a * DEG, b * DEG, c * DEG));
    const desc = moves ? RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true) : RAPIER.RigidBodyDesc.fixed();
    const body = world.createRigidBody(desc.setTranslation(...o.position).setRotation(rotation));
    const surface = world.createCollider(
      colliderFor(o)
        .setFriction(0.72)
        .setRestitution(moves ? 0.18 : 0),
      body,
    );
    surfaces.set(surface.handle, o.id);
    if (moves) moving.set(o.id, body);
  }

  const half = actor.scale[1] / 2;
  const radius = Math.min(half, actor.scale[0] * 0.43, actor.scale[2] * 0.43);
  let spawn = { x: actor.position[0], y: actor.position[1], z: actor.position[2] };
  let pendingCheckpoint:string|undefined,checkpoint:string|undefined;
  const deathY = Math.min(spawn.y, ...solids.map((o) => o.position[1] - o.scale[1] / 2)) - 4;
  const avatar = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(...actor.position));
  const shape = world.createCollider(RAPIER.ColliderDesc.capsule(half - radius, radius), avatar);
  const controller = world.createCharacterController(Math.min(0.015, radius * 0.17));
  controller.enableSnapToGround(0.065);
  controller.setApplyImpulsesToDynamicBodies(true);
  controller.setCharacterMass(1.5);
  world.step(); // Populate Rapier's broad phase before the first movement query.
  const onGround = () => {
    controller.computeColliderMovement(shape, { x: 0, y: -0.04, z: 0 });
    return controller.computedGrounded();
  };

  function groundContact() {
    for (let i = 0; i < controller.numComputedCollisions(); i++) {
      const hit = controller.computedCollision(i);
      if (hit?.collider && hit.normal1.y > 0.45) return surfaces.get(hit.collider.handle) ?? null;
    }
    return null;
  }
  const taken = new Set<string>();
  let position: Vec = [...actor.position];
  let yaw = actor.rotation[1];
  let grounded = onGround(),
    won = false,
    timedOut = false,
    nearGoal = false,
    disposed = false;
  let support = grounded ? groundContact() : null;
  let velocity: Vec = [0, 0, 0];
  let ticks = 0,
    time = 0,
    falls = 0,
    vx = 0,
    vy = 0,
    vz = 0,
    lag = 0;
  let jumpPending = false;
  let buffered = 0,
    grace = 0;
  const near = (obj: Entity) => {
    const [w, h, d] = obj.scale;
    const reach = obj.role === "goal" ? Math.max(w, d) * 0.3 : Math.max(w, d) * 0.5;
    const [x, y, z] = obj.position;
    return Math.abs(y - position[1]) < half + h * 0.5 && Math.hypot(x - position[0], z - position[2]) <= radius + reach;
  };

  const substep = (x: number, z: number) => {
    time = ++ticks / STEPS_PER_SECOND;
    const norm = Math.max(1, Math.hypot(x, z));
    const dx = (speed * x) / norm - vx,
      dz = (speed * z) / norm - vz;
    const gain = Math.min(1, (FIXED * 56) / Math.max(0.001, Math.hypot(dx, dz)));
    vx += dx * gain;
    vz += dz * gain;
    if (x || z) yaw = Math.atan2(x, z) / DEG;
    // Short input buffer before landing and grace period after leaving a ledge.
    grace = grounded ? 0.095 : grace - FIXED;
    if (buffered > 0 && grace > 0) {
      vy = launchSpeed;
      buffered = grace = 0;
    }
    buffered = Math.max(0, buffered - FIXED);
    vy = Math.max(-48, vy - gravity * FIXED);
    controller.computeColliderMovement(shape, { x: vx * FIXED, y: vy * FIXED, z: vz * FIXED });
    const delta = controller.computedMovement();
    grounded = vy <= 0 && controller.computedGrounded();
    if (grounded || (vy > 0 && delta.y < vy * FIXED * 0.1)) vy = 0;
    const next = { x: position[0] + delta.x, y: position[1] + delta.y, z: position[2] + delta.z };
    const fell = next.y < deathY;
    if (fell) {
      falls++;
      pendingCheckpoint=undefined;
      vx = vy = vz = grace = buffered = 0;
      yaw = actor.rotation[1];
      avatar.setTranslation(spawn, true);
    }
    avatar.setNextKinematicTranslation(fell ? spawn : next);
    world.step();
    const p = avatar.translation();
    position = [p.x, p.y, p.z];
    if (fell) grounded = onGround();
    support = grounded ? groundContact() : null;
    velocity = fell ? [0, 0, 0] : [delta.x / FIXED, delta.y / FIXED, delta.z / FIXED];
    for (const o of pickups) if (!taken.has(o.id) && near(o)) {
      taken.add(o.id);
      if (doc.rules?.checkpoints) pendingCheckpoint=o.id;
    }
    // Airborne pickups only become safe respawns after landing on a fixed surface.
    if (pendingCheckpoint && !fell && grounded && support && solids.some(o=>o.id===support)){
      spawn={x:p.x,y:p.y,z:p.z};
      checkpoint=pendingCheckpoint;
      pendingCheckpoint=undefined;
    }
    nearGoal = goals.some(near);
    won = nearGoal && (goalMode === "race" || (goalMode === "collect" && taken.size === pickups.length));
    // The last tick is playable. A win on the deadline takes priority.
    if (timeLimit > 0 && time >= timeLimit) {
      time = timeLimit;
      timedOut = !won;
    }
  };

  return {
    step(dt, x, z, jump) {
      if (disposed || won || timedOut || !Number.isFinite(dt + x + z) || dt < 0) return;
      if (jump) {
        buffered = 0.13;
        jumpPending = true;
      }
      lag += Math.min(dt, 0.25);
      while (lag + 1e-9 >= FIXED && !won && !timedOut) {
        substep(x, z);
        lag -= FIXED;
        onTick?.(x, z, jumpPending);
        jumpPending = false;
      }
    },
    pose(id) {
      if (disposed) return;
      if (id === actor.id) return { position: [...position], rotation: [0, yaw, 0] };
      const body = moving.get(id);
      if (!body) return;
      const p = body.translation(),
        q = body.rotation();
      const r = new Euler().setFromQuaternion(new Quaternion(q.x, q.y, q.z, q.w));
      return { position: [p.x, p.y, p.z], rotation: [r.x / DEG, r.y / DEG, r.z / DEG] };
    },
    state() {
      return {
        position: [...position],
        grounded,
        support,
        velocity: [...velocity],
        collected: [...taken],
        total: pickups.length,
        won,
        timedOut,
        falls,
        time,
        nearGoal,
        ...(checkpoint?{checkpoint}:{}),
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      world.free();
      moving.clear();
    },
  };
}
