import { GameView, type Mode } from "./view";
import { templates } from "./worlds";
import {
  blankProject,
  defaultRules,
  newId,
  validate,
  type SceneDoc,
  type Entity,
} from "./model";
import { newSlot, type sceneStorage } from "./storage";
import { connectSceneBridge, type SceneBridge, type WebGameFrame } from "./bridge";
import { connectBlenderLink } from "./blender-link";
import { PlayReview, reportLine } from "./play-review";
import type { TestRequest } from "./playtrace";
import type { GameUsage } from "./bridge";
import {editProject,type StudioAction} from "./kits/assemble";

type RecordStep = { title: string; before: SceneDoc; after: SceneDoc; agent: boolean };
type Entry = { id: number; from: string; text: string; details?: string; error?: boolean };
const errorText = (e: unknown) => (e instanceof Error ? e.message : "操作失败，请重试");
const sampleLabels = ["放置地形与碰撞体", "放置玩家与出生点", "设置目标与出口", "布置环境细节"];
const group = (e: Entity) =>
  e.role === "solid" ? 0 : e.role === "player" || e.role === "dynamic" ? 1 : e.role === "prop" ? 3 : 2;
export function buildPrompt(doc: SceneDoc) {
  return (
    "请在已连接的 AssetClean 游戏画布中" +
    (doc.objects.length ? "继续制作" : "从零创作，不加载示例。当前项目为") +
    "《" +
    doc.title +
    "》。先调用 get_game_guidance(start) 和 get_scene_state，读取我的反馈、选中项和锁定对象。每次只完成一个可见步骤，向 apply_scene_actions 提交最新 baseRevision、中文 summary 和 detail=brief。保留人工修改。协议含 build 时可用它一次搭出空项目的可玩初版。素材用 get_game_guidance(topic=kits) 按需查找。若有 test_gameplay，先自动试玩，修改后用 replay 复测原路线。必要时用 play 的 step 模式逐步检查碰撞和镜头，停止后再修改。分清实测结果和推断，通过 wait_user_message 等待我的下一条反馈。"
  );
}

export class Session {
  storage!: ReturnType<typeof sceneStorage>;
  doc = templates[0];
  slot = 0;
  view?: GameView;
  selected: string | null = null;
  mode: Mode = "observe";
  history: RecordStep[] = [];
  future: RecordStep[] = [];
  feed: Entry[] = [];
  playing = false;
  gamePaused = false;
  ready = false;
  busy = false;
  paused = false;
  sharing = false;
  agent = "";
  editConfirmed = false;
  private stepInputs = 0;
  bridge?: SceneBridge;
  externalFrame?: WebGameFrame;
  hideExternal = false;
  blender?: () => void;
  pairing = false;
  draftState = "正在打开";
  persistence = "unverified";
  problem = "";
  demo = -1;
  demoPause = false;
  lastRun = "";
  review = new PlayReview();
  usage?: GameUsage;
  comparison?: { before: string; after: string; title: string };
  private serial = 0;
  private disconnectId = 0;
  private timer = 0;
  private saveRevision = 0;
  private attached = 0;
  private invalidate = () => {};
  get entity() {
    return this.doc.objects.find((o) => o.id === this.selected);
  }
  get locked() {
    return !this.ready || this.busy || this.demo >= 0 || this.playing;
  }
  private changed() {
    this.invalidate();
    this.bridge?.sync();
  }
  note(from: string, text: string, details?: string, error = false) {
    this.feed = [...this.feed.slice(-49), { id: ++this.serial, from, text, details, error }];
    this.invalidate();
  }
  fail = (e: unknown) => {
    if (e instanceof DOMException && e.name === "AbortError") return;
    this.problem = errorText(e);
    this.note("工作台", this.problem, undefined, true);
  };
  private save() {
    if (this.storage.signal.aborted) return;
    const rev = ++this.saveRevision;
    this.draftState = "保存中";
    const { slot, doc } = this;
    const { saveDoc, readDoc } = this.storage;
    this.persistence = "pending";
    void saveDoc(slot, doc)
      .then(() => readDoc(slot))
      .then((saved) => {
        if (rev !== this.saveRevision) return;
        if (JSON.stringify(saved) !== JSON.stringify(doc)) throw Error("本机项目与内存内容不一致");
        this.persistence = "verified";
        this.draftState = "已保存到本机";
        this.changed();
      })
      .catch(() => {
        if (rev !== this.saveRevision) return;
        this.persistence = "failed";
        this.draftState = "未验证存档";
        this.fail(Error("本机存档回读失败，请下载项目备份"));
        this.changed();
      });
  }
  async attach(host: HTMLDivElement, render: () => void, storage: ReturnType<typeof sceneStorage>) {
    this.storage = storage;
    const { lastSlot, readDoc, getData } = storage;
    const version = ++this.attached;
    this.invalidate = render;
    let slot = 0,
      doc = templates[0];
    try {
      slot = (await lastSlot()) ?? 0;
      if (!Number.isSafeInteger(slot) || slot < 0) slot = 0;
      const local = await readDoc(slot);
      doc = validate(local ?? templates[slot]);
      if (local && version === this.attached) this.persistence = "loaded";
    } catch {
      if (version !== this.attached || storage.signal.aborted) return;
      slot = newSlot();
      this.problem = "未能读取本机存档，正在单独预览样例";
    }
    if (version !== this.attached || storage.signal.aborted) return;
    const view = new GameView(
      host,
      {
        select: (id) => {
          if (!this.playing && this.demo < 0) this.choose(id);
        },
        error: this.fail,
        transform: (id, patch) =>
          void this.request([{ type: "update", id, patch }]).catch(async (error) => {
            await view.setDoc(this.doc);
            this.fail(error);
          }),
      },
      getData,
    );
    this.view = view;
    this.doc = doc;
    this.slot = slot;
    try {
      await view.setDoc(doc);
    } catch (e) {
      if (version !== this.attached || storage.signal.aborted) return;
      this.fail(e);
      this.slot = newSlot();
      this.doc = templates[0];
      await view.setDoc(this.doc);
    }
    if (version !== this.attached || storage.signal.aborted) return;
    this.draftState = this.problem ? "样例预览" : "本机项目";
    if (!templates[this.slot] && this.doc.objects.length) view.frame();
    this.ready = true;
    this.invalidate();
  }
  detach() {
    this.ready = false;
    this.saveRevision++;
    this.review.stop();
    this.attached++;
    this.invalidate = () => {};
    window.clearTimeout(this.timer);
    this.disconnect();
    this.blender?.();
    this.view?.dispose();
    this.view = undefined;
  }
  choose(id: string | null, focus = false, mode: Mode = "observe") {
    this.mode = mode;
    this.selected = id;
    this.view?.select(id, mode);
    if (focus && id) this.view?.focus(id);
    this.changed();
  }
  async create(doc: SceneDoc = blankProject()) {
    await this.switchSlot(newSlot(), doc);
  }
  async switchSlot(slot: number, initial?: SceneDoc) {
    if (this.locked || slot === this.slot) return;
    this.review.stop();
    this.busy = true;
    this.invalidate();
    try {
      const doc = validate(initial ?? (await this.storage.readDoc(slot)) ?? templates[slot]);
      await this.view!.setDoc(doc);
      this.storage.signal.throwIfAborted();
      this.disconnect();
      this.blender?.();
      this.blender = undefined;
      this.slot = slot;
      this.doc = doc;
      this.review = new PlayReview();
      this.history = [];
      this.future = [];
      this.feed = [];
      this.lastRun = "";
      this.comparison = undefined;
      this.view!.home();
      if (!templates[slot] && doc.objects.length) this.view!.frame();
      this.choose(null);
      this.save();
    } finally {
      this.busy = false;
      this.changed();
    }
  }
  async replace(doc: SceneDoc, title: string, agent = false) {
    if (this.locked) throw Error("请先结束运行或演示");
    this.review.stop();
    this.busy = true;
    this.invalidate();
    try {
      const prev = agent ? this.view?.preview() : undefined;
      await this.view!.setDoc(validate(doc));
      this.storage.signal.throwIfAborted();
      if (prev) {
        const after = this.view?.preview();
        if (after) this.comparison = { before: prev, after, title };
      }
      this.history = [...this.history.slice(-49), { title, before: this.doc, after: doc, agent }];
      this.future = [];
      this.doc = doc;
      this.retest();
      if (!this.entity) this.choose(null);
      if (!agent) this.note("我", title);
      this.save();
    } finally {
      this.busy = false;
      this.changed();
    }
  }
  async restore(redo: boolean, agent = false) {
    if (this.locked) throw Error("先结束当前操作");
    this.review.stop();
    const from = redo ? this.future : this.history,
      to = redo ? this.history : this.future;
    const step = from[from.length - 1];
    if (!step) throw Error(redo ? "没有可重做的步骤" : "没有可撤销的步骤");
    if (agent && !step.agent) throw Error("仅用户可以撤回或重做手动修改");
    this.busy = true;
    try {
      const next = redo ? step.after : step.before;
      await this.view!.setDoc(next);
      this.storage.signal.throwIfAborted();
      this.doc = next;
      this.retest();
      from.pop();
      to.push(step);
      this.choose(null);
      this.save();
      const result = (redo ? "已重做 · " : "已撤回 · ") + step.title;
      if (!agent) this.note("我", result);
      return result;
    } finally {
      this.busy = false;
      this.changed();
    }
  }
  private retest() {
    const doc = this.doc;
    this.review.schedule(doc, () => {
      if (this.locked || this.paused || this.doc !== doc || !this.view) return;
      void this.checkGame({ mode: "replay" }, "background").catch(this.fail);
    });
  }
  async checkGame(request: TestRequest, owner: "user" | "agent" | "background" = "user") {
    if (this.locked) throw Error("请先结束当前试玩或搭建演示");
    if (owner === "agent" && this.paused) throw Error("用户已暂停操作");
    const review = this.review,
      doc = this.doc;
    const info = await review.run(doc, request, owner, () => this.invalidate());
    if (review !== this.review || doc !== this.doc || !review.result)
      throw new DOMException("场景已变化", "AbortError");
    if (info.reused) return info;
    if (owner !== "background" || !info.comparison?.identical)
      this.note(
        request.mode === "replay" ? "路线复测" : "自动试玩",
        reportLine(review.result, review.compared),
        info.reason,
      );
    this.changed();
    return info;
  }
  async request(actions: StudioAction[], agent = false): Promise<string> {
    if (!this.ready || this.busy || this.demo >= 0 || !actions.length) throw Error("请等待当前步骤完成");
    if (agent && this.paused) throw Error("用户暂时停止了编辑");
    const cmd = actions[0];
    if (actions.length === 1) {
      if (cmd.type === "undo" || cmd.type === "redo") return this.restore(cmd.type === "redo", agent);
      if (cmd.type === "stop") {
        if (this.playing) {
          this.lastRun = this.view!.report();
          const status = this.view!.status();
          if (status && !agent)
            this.note(
              "试玩",
              (status.won ? "通关" : status.timedOut ? "时间到" : "结束试玩") + " · " + status.time.toFixed(1) + " 秒",
              "收集 " + status.collected.length + "/" + status.total + " · 跌落 " + status.falls + " 次",
            );
          if (this.view?.recording && this.view.recording.states.length > 1)
            this.review.manual = this.view.recording;
          this.view!.stop();
          this.playing = false;
          this.gamePaused = false;
          this.changed();
        }
        return "已回到编辑画布";
      }
      if (cmd.type === "play") {
        if (this.playing) throw Error("已在试玩中");
        this.review.stop();
        this.busy = true;
        this.invalidate();
        try {
          await this.view!.play(cmd.clock === "step");
          this.stepInputs = 0;
          this.playing = true;
          this.gamePaused = false;
          return "试玩已启动";
        } finally {
          this.busy = false;
          this.changed();
        }
      }
      if (cmd.type === "frame") {
        if (this.playing) throw Error("请先停止试玩后查看全景");
        this.view!.frame();
        this.choose(null);
        return "查看关卡全景";
      }
      if (cmd.type === "input") {
        if (!this.playing) throw Error("请先开始试玩");
        await this.view!.drive(cmd.x, cmd.z, cmd.jump, cmd.ms);
        const state = this.view!.status();
        if (!state || this.gamePaused || this.paused) throw Error("输入被用户中断");
        this.changed();
        return (
          "试玩位置 " +
          state.position.map((n) => n.toFixed(1)).join(", ") +
          " · 收集 " +
          state.collected.length +
          "/" +
          state.total
        );
      }
    }
    if (this.playing) throw Error("停止试玩后才能修改");
    const { next, affected, focus } = editProject(this.doc, actions, agent);
    const names = affected.map(
      (id) => (next.objects.find((o) => o.id === id) || this.doc.objects.find((o) => o.id === id))?.name,
    );
    const text =
      cmd.type==="build"?"搭建「"+next.title+"」 · "+affected.length+" 个对象":
      cmd.type==="place"?"放置 "+names.slice(0,2).join("、")+(names.length>2?" 等 "+names.length+" 个素材":""):
      cmd.type==="swap"?"替换外观 · "+names.slice(0,2).join("、")+(names.length>2?" 等 "+names.length+" 个素材":""):
      focus && next === this.doc
        ? "聚焦 " + next.objects.find((o) => o.id === focus)?.name
        : names.length
          ? (cmd.type === "remove" ? "移除 " : cmd.type === "add" ? "添加 " : "更新 ") +
            names.slice(0, 3).join("、") +
            (names.length > 3 ? " 等 " + names.length + " 个对象" : "")
          : actions.some((a) => a.type === "project")
            ? "更新游戏信息 · " + next.title
            : actions.some((a) => a.type === "camera")
              ? "调整试玩镜头"
              : actions.some((a) => a.type === "rules")
                ? "调整玩法参数"
                : "切换环境";
    if (next !== this.doc) await this.replace(next, text, agent);
    if (cmd.type==="build")this.view?.frame();
    if (focus) this.choose(focus, true);
    else if (agent && affected.length === 1)
      this.choose(next.objects.some((o) => o.id === affected[0]) ? affected[0] : null);
    return text;
  }
  async pair() {
    if (this.pairing || this.bridge) return;
    if (!this.ready || this.demo >= 0) throw Error("请先结束搭建演示");
    this.pairing = true;
    this.invalidate();
    const generation = ++this.disconnectId;
    try {
      const bridge = await connectSceneBridge({
        test: (req) => this.checkGame(req, "agent"),
        usage: (usage) => {
          if (generation !== this.disconnectId) return;
          this.usage = usage;
          this.invalidate();
        },
        inspectFrame: async (device, ids) => {
          const { inspectFrame } = await import("./inspect-frame");
          if (generation !== this.disconnectId || !this.sharing || !this.view || document.hidden)
            throw Error("取景已停用或窗口不可见");
          return inspectFrame(this.view, this.doc, device, ids);
        },
        snapshot: (capture) => ({
          sharing: this.sharing,
          doc: this.doc,
          selectedId: this.selected,
          playing: this.playing,
          paused: this.paused,
          review: this.review.snapshot(this.doc),
          report: this.view?.report(),
          persistence: this.persistence,
          frame: capture && this.sharing ? this.view?.preview() : undefined,
        }),
        apply: async (actions) => {
          const result = await this.request(actions, true);
          if (
            generation === this.disconnectId &&
            actions.some((a) =>
              ["add", "remove", "update", "group", "project", "rules", "camera", "environment","build","place","swap"].includes(a.type),
            )
          )
            this.editConfirmed = true;
          return result;
        },
        playFrame: (frame) => {
          if (generation !== this.disconnectId || this.paused) return;
          if (!this.externalFrame) {
            this.hideExternal = this.playing || this.mode !== "observe";
            this.note("外部 HTML", "已收到试玩画面。可以发反馈，或返回当前场景。");
          }
          this.externalFrame = frame;
          this.invalidate();
        },
        status: (active, name, error) => {
          if (generation !== this.disconnectId) return;
          const next = active ? name || "Agent" : "";
          if (next && !this.agent) this.note("连接", next + " 已接入");
          if (!next) {
            this.editConfirmed = false;
            this.review.stop(true);
            this.usage = undefined;
            this.externalFrame = undefined;
          }
          this.agent = next;
          if (error && error !== this.problem) {
            this.fail(Error(error));
            if (error.includes("失效")) this.disconnect();
          }
          this.invalidate();
        },
        message: (turn) => {
          if (generation !== this.disconnectId) return;
          if (!turn.error && turn.input && this.playing) {
            const state = this.view!.status();
            if (state) {
              const name = turn.agentName || "Agent";
              const n = ++this.stepInputs;
              const text =
                (state.won ? "通关" : state.timedOut ? "时间到" : "正在试玩") +
                " · 收集 " +
                state.collected.length +
                "/" +
                state.total +
                " · 跌落 " +
                state.falls +
                " 次";
              if (n > 1 && this.feed.at(-1)?.from === name && this.feed.at(-1)?.details?.startsWith("已操作 "))
                this.feed = this.feed.slice(0, -1);
              this.note(
                name,
                text,
                "已操作 " +
                  n +
                  " 次 · 游戏时间 " +
                  state.time.toFixed(2) +
                  " 秒" +
                  (turn.message ? "\n" + turn.message : ""),
              );
              return;
            }
          }
          this.note(
            turn.agentName || "Agent",
            turn.message || turn.summary || turn.error || "读取了场景",
            turn.error || (turn.message ? turn.summary : undefined),
            !!turn.error,
          );
        },
      });
      if (generation === this.disconnectId) this.bridge = bridge;
      else bridge.close();
    } finally {
      this.pairing = false;
      this.invalidate();
    }
  }
  disconnect() {
    this.review.stop(true);
    this.usage = undefined;
    this.disconnectId++;
    this.bridge?.close();
    this.bridge = undefined;
    this.externalFrame = undefined;
    this.hideExternal = false;
    this.agent = "";
    this.editConfirmed = false;
    if (this.view?.stepMode) {
      this.view.takeControl();
      this.pauseGame(true);
    }
    this.paused = false;
    this.sharing = false;
    this.comparison = undefined;
    this.invalidate();
  }
  get rules() {
    return this.doc.rules ?? defaultRules;
  }
  takeControl() {
    if (!this.view?.stepMode) return;
    this.paused = !!this.bridge;
    this.view.takeControl();
    this.gamePaused = false;
    this.note("我", "接管试玩，Agent 编辑已暂停");
    this.changed();
  }
  pauseAgent() {
    this.paused = !this.paused;
    if (this.paused) this.review.stop(true);
    if (this.playing) this.pauseGame(this.paused);
    this.note("我", this.paused ? "已暂停 Agent 修改" : "允许 Agent 继续修改");
    this.changed();
  }
  pauseGame(value: boolean) {
    this.gamePaused = value;
    this.view?.suspend(value);
    this.changed();
  }
  async send(text: string, external?: WebGameFrame) {
    if (!this.bridge) throw Error("请先连接你的 Agent");
    const target = external ? undefined : this.entity;
    const details = [
      external
        ? "外部 HTML 试玩 " +
          external.device +
          " 第 " +
          external.sequence +
          " 步，脚本时钟 " +
          external.elapsedMs +
          " ms"
        : "",
      target ? "对象 " + target.name + " (" + target.id + ")" : "",
      this.playing ? "试玩 " + this.view?.report() : "",
    ]
      .filter(Boolean)
      .join(" · ");
    await this.bridge.send([text, details].filter(Boolean).join("\n").slice(0, 3900));
    this.note(
      "我",
      text,
      external ? "外部试玩 · 第 " + external.sequence + " 步" : target ? "关联 " + target.name : undefined,
    );
  }
  async import(file: File, sourceId?: string, name?: string) {
    if (this.locked || (sourceId && this.paused)) throw Error("请结束演示、暂停或试玩后重新配对同步目录");
    const original = this.doc;
    const stillCurrent = () => {
      if (original !== this.doc || this.locked || (sourceId && (!this.blender || this.paused)))
        throw Error("场景已变更，请重新导入");
    };
    if (!sourceId && file.name.toLowerCase().endsWith(".acgame")) {
      const next = await this.storage.openProject(file);
      stillCurrent();
      if (this.bridge || this.blender) throw Error("打开其他项目之前请断开连接");
      await this.create(next);
      return;
    }
    const { scale, asset } = await this.storage.putFile(file);
    stillCurrent();
    const id = sourceId ? "bl_" + sourceId : newId();
    const existing = this.doc.objects.find((o) => o.id === id);
    if (existing?.locked) throw Error(existing.name + " 已锁定，请解锁后重新配对同步目录");
    if (existing?.asset === asset) return;
    if (existing) {
      if (existing.kind !== "glb") throw Error("同步标识与本地对象冲突");
      await this.replace(
        { ...this.doc, objects: this.doc.objects.map((o) => (o === existing ? { ...existing, asset } : o)) },
        "更新 " + existing.name,
      );
    } else {
      const e: Entity = {
        id,
        kind: "glb",
        name: (name || file.name).slice(0, 80),
        role: "prop",
        asset,
        scale,
        position: [0, 1 + scale[1] / 2, 0],
        rotation: [0, 0, 0],
        color: "#ffffff",
      };
      await this.request([{ type: "add", object: e }]);
    }
    this.choose(id, !sourceId);
    if (sourceId) this.note("Blender", "同步 " + (name || file.name));
  }
  async toggleBlender() {
    if (this.blender) {
      this.blender();
      this.blender = undefined;
      this.invalidate();
      return;
    }
    const version = this.attached;
    const close = await connectBlenderLink(
      ({ id, name, file }) => this.import(file, id, name),
      (message) => this.fail(Error(message)),
    );
    if (version !== this.attached) {
      close();
      return;
    }
    this.blender = close;
    this.note("Blender", "已连接只读同步目录");
  }
  sampleLabels = sampleLabels;
  async showSample(step: number) {
    window.clearTimeout(this.timer);
    if (step < 0 || step >= 4) {
      this.demo = -1;
      this.demoPause = false;
      await this.view?.setDoc(this.doc);
      this.choose(null);
      return;
    }
    if (this.bridge || this.playing || this.busy) throw Error("演示前请先结束当前操作");
    this.review.stop();
    if (step === 0) {
      this.choose(null);
      this.view?.home();
    }
    this.demo = step;
    this.invalidate();
    await this.view?.setDoc({ ...this.doc, objects: this.doc.objects.filter((e) => group(e) <= step) });
    if (this.demo === step && !this.demoPause)
      this.timer = window.setTimeout(() => void this.showSample(step + 1).catch(this.fail), 2200);
  }
  toggleSample() {
    this.demoPause = !this.demoPause;
    window.clearTimeout(this.timer);
    if (!this.demoPause) void this.showSample(this.demo + 1).catch(this.fail);
    this.invalidate();
  }
}
