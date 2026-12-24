import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { createEnvironment, createVisual, batchScenery } from "./worlds";
import { audit, type Entity, type SceneDoc, type Vec } from "./model";
import type { Simulation, PlayState } from "./physics";
import { startTrace, recordTick, type PlayTrace } from "./playtrace";
import { readEmbeddedModel } from "./embedded-model";
import { fitPlayableCamera, playableBounds, type PlayableBounds } from "./framing";

type Callbacks = {
  select: (id: string | null) => void;
  transform: (id: string, patch: Partial<Entity>) => void;
  error: (message: string) => void;
};
export type PhoneView = "phone_portrait" | "phone_landscape";
export const viewScale = (aspect: number, follow: boolean) =>
  follow ? Math.max(1, Math.min(2, 1.02 / aspect)) : Math.max(1, 1.26 / aspect);
export type Mode = "observe" | "translate" | "scale" | "rotate";
const rad = Math.PI / 180;
function disposeMesh(root: T.Object3D) {
  root.removeFromParent();
  root.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.LineSegments || o instanceof T.Points) {
      o.geometry.dispose();
      for (const m of [o.material].flat()) {
        for (const val of Object.values(m))
          if (val instanceof T.Texture) {
            if (typeof ImageBitmap !== "undefined" && val.image instanceof ImageBitmap) val.image.close();
            val.dispose();
          }
        m.dispose();
      }
    }
  });
}
function pose(o: T.Object3D, e: Pick<Entity, "position" | "rotation">) {
  o.position.set(...e.position);
  o.rotation.set(...(e.rotation.map((n) => n * rad) as Vec));
}
const round = (v: number[]) => v.slice(0, 3).map((n) => Math.round(n * 1000) / 1000) as Vec;

async function model(data: ArrayBuffer) {
  const asset = await readEmbeddedModel(data);
  const bounds = new T.Box3().setFromObject(asset);
  if (bounds.isEmpty()) throw Error("GLB 没有可见的网格");
  const size = bounds.getSize(new T.Vector3()).toArray();
  asset.position.sub(bounds.getCenter(new T.Vector3()));
  const group = new T.Group();
  group.add(asset);
  group.scale.set(...(size.map((s) => 1 / Math.max(0.001, s)) as Vec));
  asset.traverse((o) => {
    if (o instanceof T.Light) o.visible = false;
    if (o instanceof T.Mesh) {
      o.castShadow = o.receiveShadow = true;
      for (const material of [o.material].flat()) {
        if (material.color) material.userData.baseColor = material.color.getHex();
      }
    }
  });
  return group;
}

export class GameView {
  recording?: PlayTrace;
  private renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
  private scene = new T.Scene();
  private camera = new T.PerspectiveCamera(42, 1, 0.05, 360);
  private skyCamera = new T.PerspectiveCamera();
  private framed = false;
  private stage?: PlayableBounds;
  private unbatch?: () => void;
  private orbit: OrbitControls;
  private transform: TransformControls;
  private env?: ReturnType<typeof createEnvironment>;
  private highlight = new T.Box3Helper(new T.Box3(), 0xffed8c);
  private ray = new T.Raycaster();
  private nodes = new Map<string, { entity: Entity; root: T.Group }>();
  private doc?: SceneDoc;
  private selection: string | null = null;
  private mode: Mode = "observe";
  private dirty = true;
  private frameId = 0;
  private resizeObserver: ResizeObserver;
  private down?: [number, number];
  private keys = new Set<string>();
  private jump = false;
  private sim?: Simulation;
  private generation = 0;
  private last = 0;
  private dead = false;
  private timings: number[] = [];
  // A bounded timeline helps a remote agent diagnose what happened just before failure.
  private trail: { t: number; p: Vec; event: string; inFrame: boolean }[] = [];
  private previous?: PlayState;
  private auto?: { x: number; z: number; remaining: number; done: () => void };
  private startView?: { position: T.Vector3; target: T.Vector3; far: number; maxDistance: number; framed: boolean };
  private suspended = false;
  private stepping = false;
  get stepMode() {
    return this.stepping;
  }
  takeControl() {
    this.stepping = false;
    this.auto?.done();
    this.auto = undefined;
    this.suspend(false);
  }
  constructor(
    private host: HTMLDivElement,
    private callbacks: Callbacks,
    private load: (id: string) => Promise<ArrayBuffer>,
  ) {
    const r = this.renderer,
      el = r.domElement;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    r.info.autoReset = false;
    r.shadowMap.enabled = true;
    r.shadowMap.type = T.PCFShadowMap;
    el.style.cssText = "display:block;width:100%;height:100%;touch-action:none";
    el.setAttribute("aria-label", "三维游戏场景");
    host.appendChild(el);
    this.orbit = new OrbitControls(this.camera, el);
    this.orbit.maxPolarAngle = Math.PI * 0.88;
    this.orbit.minDistance = 0.3;
    this.orbit.maxDistance = 130;
    this.orbit.addEventListener("start", () => {
      this.framed = false;
    });
    this.orbit.addEventListener("change", () => {
      this.dirty = true;
    });
    this.transform = new TransformControls(this.camera, el);
    this.transform.setSize(0.86);
    this.scene.add(this.transform.getHelper(), this.highlight);
    this.highlight.visible = false;
    this.transform.addEventListener("change", () => {
      this.dirty = true;
    });
    this.transform.addEventListener("dragging-changed", (evt) => {
      this.orbit.enabled = !evt.value;
      this.down = undefined;
      if (!evt.value) {
        const o = this.transform.object;
        if (o && this.selection) {
          const scale = round(o.scale.toArray()).map((n) => T.MathUtils.clamp(n, 0.01, 100)) as Vec;
          this.callbacks.transform(this.selection, {
            position: round(o.position.toArray()),
            rotation: round([o.rotation.x / rad, o.rotation.y / rad, o.rotation.z / rad]),
            scale,
          });
        }
      }
    });
    el.addEventListener("pointerdown", this.pointerDown);
    el.addEventListener("pointerup", this.pointerUp);
    el.addEventListener("webglcontextlost", this.onLoss);
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(host);
    this.resize();
    document.addEventListener("visibilitychange", this.release);
    window.addEventListener("blur", this.release);
    this.frameId = requestAnimationFrame(this.tick);
  }
  private onLoss = () => this.callbacks.error("图形上下文丢失，请保存项目后刷新页面");
  private resize = () => {
    const w = this.host.clientWidth,
      h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    const prev = this.camera.aspect;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.sim && this.stage) this.showPlayable(this.stage, { width: w, height: h });
    else if (this.framed && !this.sim) this.frame();
    else if (this.env && Math.abs(prev - w / h) > 0.01) {
      const follow = !!this.sim && this.doc?.camera?.mode === "follow";
      const ratio = viewScale(w / h, follow) / viewScale(prev, follow);
      this.camera.position.sub(this.orbit.target).multiplyScalar(ratio).add(this.orbit.target);
    }
    this.dirty = true;
  };
  private pointerDown = (e: PointerEvent) => {
    if (!this.sim && e.button === 0 && e.isPrimary && !this.transform.dragging) this.down = [e.clientX, e.clientY];
  };
  private pointerUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = undefined;
    if (!d || this.sim || !e.isPrimary || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 5) return;
    const b = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(
      new T.Vector2((2 * (e.clientX - b.left)) / b.width - 1, 1 - (2 * (e.clientY - b.top)) / b.height),
      this.camera,
    );
    const hits = this.ray.intersectObjects([...this.nodes.values()].filter((n) => n.root.visible).map((n) => n.root));
    let o: T.Object3D | null = hits[0]?.object;
    while (o && o.parent !== this.scene) o = o.parent;
    this.callbacks.select(o?.userData.entityId ?? null);
  };
  private release = () => {
    this.keys.clear();
    this.jump = false;
    this.last = 0;
  };
  home() {
    if (!this.env) return;
    this.framed = false;
    this.orbit.target.set(...this.env.target);
    this.camera.position
      .set(...this.env.eye)
      .sub(this.orbit.target)
      .multiplyScalar(Math.max(1, 1.26 / this.camera.aspect))
      .add(this.orbit.target);
    this.camera.fov = this.env.fov;
    this.camera.updateProjectionMatrix();
    this.orbit.update();
    this.dirty = true;
  }
  // Props can extend far beyond both the camera and the playable level.
  private measureLevel() {
    const parts: T.Box3[] = [];
    for (const { root, entity } of this.nodes.values()) {
      if (!entity.hidden && entity.role !== "prop") parts.push(new T.Box3().setFromObject(root));
    }
    return playableBounds(parts);
  }
  private showPlayable(bounds: PlayableBounds, screen?: { width: number; height: number }) {
    const d = fitPlayableCamera(this.camera, bounds, screen);
    this.orbit.maxDistance = Math.max(130, d * 1.1);
    this.orbit.target.copy(bounds.center);
    this.orbit.update();
    this.dirty = true;
  }
  frame() {
    if (this.sim) return;
    const bounds = this.measureLevel();
    if (!bounds) return this.home();
    this.framed = true;
    this.showPlayable(bounds);
  }
  private follow(pos: Vec, dt?: number) {
    const config = this.doc?.camera;
    if (config?.mode !== "follow") return;
    const [x, y, z] = pos;
    // Keep the aim point inside the lower part of the viewport even for short, steep rigs.
    const lead = Math.min(config.lead, (config.distance * 0.26) / Math.sin(config.pitch * rad));
    const aim = new T.Vector3(x, y, z - lead);
    if (dt === undefined) {
      const d = config.distance * viewScale(this.camera.aspect, true);
      this.orbit.target.copy(aim);
      this.camera.position.set(0, Math.sin(config.pitch * rad) * d, Math.cos(config.pitch * rad) * d).add(aim);
      this.orbit.update();
    } else {
      const shift = aim.sub(this.orbit.target);
      // Follow the ground more slowly than the player so the horizon stays steady on jumps.
      const amount = 1 - Math.exp(-dt * 10);
      shift.x *= amount;
      shift.z *= amount;
      shift.y *= 1 - Math.exp(-dt * 3.2);
      this.orbit.target.add(shift);
      this.camera.position.add(shift);
    }
    this.dirty = true;
  }
  focus(id: string) {
    const o = this.nodes.get(id)?.root;
    if (!o) return;
    this.framed = false;
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(o.position);
    this.camera.position.copy(o.position).addScaledVector(dir, Math.max(3, o.scale.length() * 2.1));
    this.orbit.update();
    this.dirty = true;
  }
  select(id: string | null, mode: Mode = "observe") {
    this.selection = id;
    this.mode = mode;
    this.transform.detach();
    const n = id ? this.nodes.get(id) : undefined;
    this.highlight.visible = !!(n?.root.visible && !this.sim);
    if (n && !n.entity.locked && mode !== "observe" && this.highlight.visible) {
      this.transform.setMode(mode);
      this.transform.attach(n.root);
    }
    this.dirty = true;
  }
  private refresh(e: Entity, root: T.Group) {
    pose(root, e);
    root.scale.set(...e.scale);
    root.visible = !e.hidden;
    if (e.kind === "glb")
      root.traverse((o) => {
        if (o instanceof T.Mesh)
          for (const m of [o.material].flat()) {
            if (m.color && m.userData.baseColor != null)
              m.color.setHex(m.userData.baseColor).multiply(new T.Color(e.color));
          }
      });
  }
  async setDoc(doc: SceneDoc) {
    if (this.dead) return;
    const version = ++this.generation;
    if (this.sim) this.stop();
    const themeChanged = this.doc?.theme !== doc.theme;
    const additions = new Map<string, T.Group>();
    try {
      for (const e of doc.objects) {
        const old = this.nodes.get(e.id)?.entity;
        if (
          old &&
          old.kind === e.kind &&
          old.asset === e.asset &&
          (e.kind === "glb" || (!themeChanged && old.color === e.color))
        )
          continue;
        const root = new T.Group();
        root.userData.entityId = e.id;
        root.name = e.name;
        additions.set(e.id, root);
        root.add(e.kind === "glb" ? await model(await this.load(e.asset!)) : createVisual(e, doc.theme));
        if (this.dead || version !== this.generation) return;
      }
      this.transform.detach();
      for (const [id, n] of this.nodes)
        if (additions.has(id) || !doc.objects.some((o) => o.id === id)) {
          disposeMesh(n.root);
          this.nodes.delete(id);
        }
      if (themeChanged) {
        this.env?.dispose();
        this.scene.fog = null;
        this.scene.background = null;
        this.env = createEnvironment(doc.theme, this.scene);
        this.home();
      }
      for (const e of doc.objects) {
        const root = additions.get(e.id) || this.nodes.get(e.id)!.root;
        if (additions.has(e.id)) this.scene.add(root);
        this.refresh(e, root);
        this.nodes.set(e.id, { root, entity: e });
      }
      additions.clear();
      this.doc = doc;
      this.select(this.selection, this.mode);
      this.draw();
    } finally {
      additions.forEach((o) => disposeMesh(o));
    }
  }
  async play(stepping = false) {
    if (!this.doc) throw Error("场景尚未载入");
    if (this.sim) this.stop();
    const doc = this.doc;
    const version = ++this.generation;
    const { createPhysics } = await import("./physics");
    let trace: PlayTrace | undefined;
    const sim: Simulation = await createPhysics(doc, (x, z, jump) => {
      if (trace && !trace.truncated) recordTick(trace, x, z, jump, sim.state());
    });
    if (this.dead || version !== this.generation) {
      sim.dispose();
      throw Error("场景已切换");
    }
    this.sim = sim;
    this.recording = trace = startTrace(doc, "manual", sim.state());
    this.unbatch = batchScenery(this.scene, this.nodes.values());
    this.stepping = stepping;
    this.startView = {
      position: this.camera.position.clone(),
      target: this.orbit.target.clone(),
      far: this.camera.far,
      maxDistance: this.orbit.maxDistance,
      framed: this.framed,
    };
    this.home();
    this.stage = doc.camera?.mode === "follow" ? undefined : this.measureLevel();
    if (this.stage) this.showPlayable(this.stage, { width: this.host.clientWidth, height: this.host.clientHeight });
    else this.follow(sim.state().position);
    this.select(this.selection, this.mode);
    this.release();
    this.timings = [];
    this.trail = [];
    this.previous = undefined;
    this.advance(0);
    this.draw();
  }
  async restart() {
    await this.play(this.stepping);
  }
  status() {
    return this.sim?.state();
  }
  stop() {
    this.recording = undefined;
    ++this.generation;
    this.auto?.done();
    this.auto = undefined;
    this.unbatch?.();
    this.unbatch = undefined;
    this.sim?.dispose();
    this.sim = undefined;
    this.stepping = false;
    this.suspended = false;
    for (const { root, entity } of this.nodes.values()) this.refresh(entity, root);
    this.stage = undefined;
    if (this.startView) {
      this.orbit.maxDistance = this.startView.maxDistance;
      this.camera.far = this.startView.far;
      this.camera.updateProjectionMatrix();
      this.framed = this.startView.framed;
      this.orbit.target.copy(this.startView.target);
      this.camera.position.copy(this.startView.position);
      this.orbit.update();
      this.startView = undefined;
    }
    this.release();
    this.select(this.selection, this.mode);
  }
  suspend(value: boolean) {
    this.suspended = value;
    this.release();
    if (value) {
      this.auto?.done();
      this.auto = undefined;
    }
  }
  input(code: string, down: boolean) {
    if (!this.sim || this.suspended || this.stepping) return;
    if (down) {
      if (code === "Space" && !this.keys.has(code)) this.jump = true;
      this.keys.add(code);
    } else this.keys.delete(code);
  }
  async drive(x: number, z: number, jump: boolean, ms: number) {
    if (!this.sim || this.suspended || this.sim.state().won || this.sim.state().timedOut || document.hidden)
      throw Error("请在可见的试玩画面中继续");
    if (this.auto) throw Error("上次输入尚未完成");
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.auto = undefined;
        reject(Error("试玩暂停或页面不可见，请重新读取场景"));
      }, 4200);
      this.auto = {
        x,
        z,
        remaining: ms / 1000,
        done: () => {
          window.clearTimeout(timeout);
          resolve();
        },
      };
      this.jump = jump;
    });
  }
  private advance(dt: number) {
    const sim = this.sim!;
    const key = (a: string, b: string) => Number(this.keys.has(a) || this.keys.has(b));
    const x = key("KeyD", "ArrowRight") - key("KeyA", "ArrowLeft");
    const z = key("KeyS", "ArrowDown") - key("KeyW", "ArrowUp");
    if (this.auto) {
      const t = Math.min(dt, this.auto.remaining);
      sim.step(t, this.auto.x, this.auto.z, this.jump);
      this.auto.remaining -= t;
      if (this.auto.remaining < 0.00001 || sim.state().won || sim.state().timedOut) {
        this.auto.done();
        this.auto = undefined;
      }
    } else sim.step(dt, x, z, this.jump);
    this.jump = false;
    const state = sim.state();
    for (const [id, { entity, root }] of this.nodes) {
      if (entity.hidden) continue;
      const p = sim.pose(id);
      if (p) pose(root, p);
      if (entity.role === "pickup") {
        root.visible = !state.collected.includes(id);
        root.rotation.y = entity.rotation[1] * rad + state.time * 1.4;
        root.position.y = entity.position[1] + 0.065 * Math.sin(state.time * 2.3);
      }
    }
    // Keep manual orbit. Recenter only if the avatar reaches the outer safe area.
    const a = new T.Vector3(...state.position);
    const screen = a.clone().project(this.camera);
    const prev = this.previous;
    const event = !prev
      ? "spawn"
      : state.falls > prev.falls
        ? "fall"
        : state.collected.length > prev.collected.length
          ? "pickup"
          : state.won && !prev.won
            ? "won"
            : state.timedOut && !prev.timedOut
              ? "timeout"
              : prev.grounded !== state.grounded
                ? state.grounded
                  ? "land"
                  : "air"
                : "";
    if (event || state.time - (this.trail.at(-1)?.t ?? 0) > 0.45) {
      this.trail.push({
        t: +state.time.toFixed(2),
        p: round(state.position),
        event,
        inFrame: Math.max(Math.abs(screen.x), Math.abs(screen.y), Math.abs(screen.z)) <= 1,
      });
      if (this.trail.length > 10) this.trail.shift();
    }
    this.previous = state;
    if (this.doc?.camera?.mode === "follow") {
      if (event === "fall" || !prev) this.follow(state.position);
      else this.follow(state.position, dt);
    } else if (Math.max(Math.abs(screen.x), Math.abs(screen.y)) > 0.8 && state.position[1] > -1) {
      const shift = a.sub(this.orbit.target).multiplyScalar(Math.min(dt * 3, 0.3));
      this.orbit.target.add(shift);
      this.camera.position.add(shift);
    }
    this.dirty = true;
  }
  private draw(camera = this.camera) {
    const o = this.selection ? this.nodes.get(this.selection) : null;
    if (this.highlight.visible && o) this.highlight.box.setFromObject(o.root);
    const r = this.renderer;
    r.info.reset();
    const background = this.env?.background;
    if (background) {
      // Keep distant terrain outside the player's coordinate system, including on phones and long levels.
      const sky = this.skyCamera.copy(camera);
      sky.position.sub(this.orbit.target).setLength(21);
      sky.position.x += Math.tanh(this.orbit.target.x / 25) * 2;
      sky.position.z += Math.tanh(this.orbit.target.z / 25) * 2;
      r.render(background, sky);
      r.clearDepth();
      r.autoClear = false;
    }
    try {
      r.render(this.scene, camera);
    } finally {
      r.autoClear = true;
    }
    this.dirty = false;
  }
  private tick = (now: number) => {
    if (this.dead) return;
    const dt = this.last ? (now - this.last) / 1000 : 1 / 60;
    this.last = now;
    if (!document.hidden && this.sim && !this.suspended && (!this.stepping || this.auto)) {
      this.timings.push(dt * 1000);
      if (this.timings.length > 240) this.timings.shift();
      this.advance(Math.min(0.25, dt));
    }
    if (this.dirty) this.draw();
    this.frameId = requestAnimationFrame(this.tick);
  };
  inspection() {
    return { camera: this.camera, nodes: this.nodes, canvas: this.renderer.domElement };
  }
  phoneFrame(device: PhoneView) {
    if (!this.sim) throw Error("请先开始试玩再检查手机取景");
    const wide = device === "phone_landscape";
    const width = wide ? 844 : 390,
      height = wide ? 390 : 844;
    const camera = this.camera.clone();
    const follow = this.doc?.camera?.mode === "follow";
    camera.aspect = width / height;
    if (this.stage) fitPlayableCamera(camera, this.stage, { width, height });
    else
      camera.position
        .sub(this.orbit.target)
        .multiplyScalar(viewScale(camera.aspect, follow) / viewScale(this.camera.aspect, follow))
        .add(this.orbit.target);
    camera.updateProjectionMatrix();
    const frame = document.createElement("canvas");
    const scale = 0.74;
    frame.width = Math.round(width * scale);
    frame.height = Math.round(height * scale);
    const g = frame.getContext("2d")!;
    const r = this.renderer;
    // Render with a separate camera and framebuffer. Never resize the live editor or read the surrounding DOM.
    const target = new T.WebGLRenderTarget(frame.width, frame.height, { colorSpace: T.SRGBColorSpace });
    const saved = r.getRenderTarget();
    try {
      r.setRenderTarget(target);
      this.draw(camera);
      const pixels = new Uint8Array(frame.width * frame.height * 4);
      r.readRenderTargetPixels(target, 0, 0, frame.width, frame.height, pixels);
      const img = g.createImageData(frame.width, frame.height);
      const stride = 4 * frame.width;
      for (let i = 0; i < frame.height; i++)
        img.data.set(pixels.subarray(i * stride, (i + 1) * stride), (frame.height - i - 1) * stride);
      g.putImageData(img, 0, 0);
    } finally {
      r.setRenderTarget(saved);
      target.dispose();
      this.dirty = true;
    }
    return { frame, width, height, camera };
  }
  preview() {
    if (!this.doc || this.dead || document.hidden) return;
    this.draw();
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = Math.round(512 / this.camera.aspect);
    if (c.height > 400) {
      c.height = 400;
      c.width = Math.round(400 * this.camera.aspect);
    }
    c.getContext("2d")!.drawImage(this.renderer.domElement, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.67);
  }
  report() {
    if (!this.doc) return "场景载入中";
    const info = this.renderer.info.render;
    const state = this.status();
    const p = this.doc.objects.find((o) => o.role === "player" && !o.hidden);
    let camera = "无玩家";
    if (p) {
      const pos = new T.Vector3(...(state?.position ?? p.position));
      const ndc = pos.clone().project(this.camera);
      camera = Math.max(Math.abs(ndc.x), Math.abs(ndc.y), Math.abs(ndc.z)) > 1 ? "玩家不在镜头内" : "玩家中心在镜头内";
      const dir = pos.sub(this.camera.position);
      const ray = new T.Raycaster(this.camera.position, dir.clone().normalize(), 0, Math.max(0.01, dir.length() - 0.4));
      const hit = ray.intersectObjects(
        [...this.nodes.values()]
          .filter((n) => n.entity !== p && n.root.visible && ["solid", "prop", "dynamic"].includes(n.entity.role))
          .map((n) => n.root),
      )[0];
      if (hit) {
        let o: T.Object3D = hit.object;
        while (o.parent && o.parent !== this.scene) o = o.parent;
        camera += "，中心视线可能被 " + o.userData.entityId + " 遮挡";
      }
    }
    const times = [...this.timings].sort((a, b) => a - b);
    const report = {
      checks: audit(this.doc),
      camera,
      triangles: info.triangles,
      drawCalls: info.calls,
      ...(times.length > 10
        ? { frameP95ms: Math.round(times[Math.floor(times.length * 0.95)]), frames: times.length }
        : {}),
      ...(state
        ? {
            runtime: {
              ...state,
              clock: this.stepping ? "step" : "realtime",
              paused: this.suspended,
              position: round(state.position),
              velocity: round(state.velocity),
              time: +state.time.toFixed(2),
              collectedCount: state.collected.length,
            },
            recent: this.trail,
          }
        : {}),
    };
    if (JSON.stringify(report).length > 3400 && report.runtime) {
      report.runtime.collected = report.runtime.collected.slice(-3);
      report.checks = report.checks.slice(0, 3);
    }
    return JSON.stringify(report);
  }
  dispose() {
    this.dead = true;
    cancelAnimationFrame(this.frameId);
    this.stop();
    this.resizeObserver.disconnect();
    window.removeEventListener("blur", this.release);
    document.removeEventListener("visibilitychange", this.release);
    this.orbit.dispose();
    this.transform.dispose();
    this.highlight.dispose();
    this.env?.dispose();
    this.nodes.forEach((n) => disposeMesh(n.root));
    this.nodes.clear();
    const el = this.renderer.domElement;
    el.removeEventListener("pointerdown", this.pointerDown);
    el.removeEventListener("pointerup", this.pointerUp);
    el.removeEventListener("webglcontextlost", this.onLoss);
    this.renderer.dispose();
    el.remove();
  }
}
