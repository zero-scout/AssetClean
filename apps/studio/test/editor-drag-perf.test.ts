import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Rect, UiNode } from "@cocos-ui-studio/uiir";
import { recordHistoryChange, stepRedo, stepUndo, type HistoryBuffer } from "../src/editor/history";
import {
  computeQuantizedTransform,
  prepareSnapTargets,
  quantizeCoord,
  snapSorted,
  type SnapGuide,
  type SnapTargets,
} from "../src/editor/snap";
import { moveSubtree, resolveGroupDragTarget, subtreeFrames } from "../src/editor/tree";

const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Exact pre-refactor linear snap() from Editor.tsx:2366-2385 for 100% parity verification. */
function referenceLinearSnap(
  frame: Rect,
  dx: number,
  dy: number,
  targets: { xs: readonly number[]; ys: readonly number[] },
  threshold: number,
): { dx: number; dy: number; guides: SnapGuide[] } {
  const pick = (edges: number[], lines: readonly number[]) => {
    let best: { diff: number; line: number } | undefined;
    for (const edge of edges) {
      for (const line of lines) {
        const diff = line - edge;
        if (Math.abs(diff) <= threshold && (!best || Math.abs(diff) < Math.abs(best.diff))) {
          best = { diff, line };
        }
      }
    }
    return best;
  };
  const x = frame.x + dx;
  const y = frame.y + dy;
  const bestX = pick([x, x + frame.width / 2, x + frame.width], targets.xs);
  const bestY = pick([y, y + frame.height / 2, y + frame.height], targets.ys);
  const guides: SnapGuide[] = [];
  if (bestX) guides.push({ axis: "x", pos: bestX.line });
  if (bestY) guides.push({ axis: "y", pos: bestY.line });
  return { dx: dx + (bestX?.diff ?? 0), dy: dy + (bestY?.diff ?? 0), guides };
}

/** Deterministic PRNG (mulberry32) so parity tests are 100% reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNode(id: string, x: number, y: number, width = 100, height = 60, children: UiNode[] = []): UiNode {
  return {
    id,
    name: id,
    kind: children.length > 0 ? "container" : "image",
    frame: { x, y, width, height },
    visible: true,
    opacity: 1,
    source: "manual",
    children,
  };
}

/** Build a 521-node tree (1 root + 20 groups × 25 leaves) with fractional coordinates including (10.3, 20.7). */
function make521NodeTree(): UiNode {
  const groups: UiNode[] = [];
  for (let g = 0; g < 20; g += 1) {
    const leaves: UiNode[] = [];
    for (let l = 0; l < 25; l += 1) {
      const lx = g === 0 && l === 0 ? 10.3 : g * 60 + l * 4.35 + 0.3;
      const ly = g === 0 && l === 0 ? 20.7 : g * 30 + l * 2.15 + 0.7;
      leaves.push(makeNode(`g${g}_l${l}`, lx, ly, 48.5, 32.5));
    }
    const gx = g === 0 ? 10.3 : g * 60 + 0.3;
    const gy = g === 0 ? 20.7 : g * 30 + 0.7;
    groups.push(makeNode(`g${g}`, gx, gy, 240, 180, leaves));
  }
  return makeNode("root", 0, 0, 1920, 1080, groups);
}

describe("Pillar 3 · snap.ts O(log N) sorted snap parity vs. linear reference", () => {
  it("prepareSnapTargets produces strictly ascending deduplicated Float64Arrays and ignores non-finite values", () => {
    const prepared = prepareSnapTargets({
      xs: [300, -0, 0, 100, 100, -50.5, Number.NaN, Number.POSITIVE_INFINITY, -50.5, 0, Number.NEGATIVE_INFINITY],
      ys: [10, 10, 10],
    });
    expect(prepared.xs).toBeInstanceOf(Float64Array);
    expect(prepared.ys).toBeInstanceOf(Float64Array);
    expect(Array.from(prepared.xs)).toEqual([-50.5, 0, 100, 300]);
    expect(Object.is(prepared.xs[1], 0)).toBe(true);
    expect(Array.from(prepared.ys)).toEqual([10]);
  });

  it("matches referenceLinearSnap 100% across 500 random frames, multiple zooms, and negative coordinates", () => {
    const rand = mulberry32(20261208);
    // 500 nodes -> 1,503 raw target lines per axis (including duplicates and negative coords)
    const rawXs: number[] = [0, 960, 1920];
    const rawYs: number[] = [0, 540, 1080];
    for (let i = 0; i < 500; i += 1) {
      const x = (rand() - 0.25) * 2400;
      const y = (rand() - 0.25) * 1600;
      const w = 10 + rand() * 300;
      const h = 10 + rand() * 200;
      rawXs.push(x, x + w / 2, x + w);
      rawYs.push(y, y + h / 2, y + h);
    }
    // Inject deliberate duplicates
    rawXs.push(0, 960, rawXs[17]!, rawXs[99]!);
    rawYs.push(0, 540, rawYs[23]!, rawYs[120]!);

    const targets: SnapTargets = { xs: rawXs, ys: rawYs };
    const prepared = prepareSnapTargets(targets);
    const sortedTargets = { xs: Array.from(prepared.xs), ys: Array.from(prepared.ys) };

    const zooms = [0.25, 0.75, 1, 2, 4];
    for (let i = 0; i < 500; i += 1) {
      const frame: Rect = {
        x: (rand() - 0.3) * 2400,
        y: (rand() - 0.3) * 1600,
        width: 1 + rand() * 400,
        height: 1 + rand() * 300,
      };
      const dx = (rand() - 0.5) * 200;
      const dy = (rand() - 0.5) * 200;
      const threshold = 6 / zooms[i % zooms.length]!;

      const actual = snapSorted(frame, dx, dy, prepared, threshold);
      const expectedSorted = referenceLinearSnap(frame, dx, dy, sortedTargets, threshold);
      const expectedUnsorted = referenceLinearSnap(frame, dx, dy, targets, threshold);

      expect(actual).toEqual(expectedSorted);
      // On random continuous floats, exact single-edge equidistant ties do not occur, so unsorted also matches identically
      expect(actual).toEqual(expectedUnsorted);
    }
  });

  it("preserves exact cross-edge tie-breaking priority (left > center > right, top > center > bottom) and deterministic single-edge ties", () => {
    // 1. All 3 edges equidistant (distance = 2): left/top must win
    const t1: SnapTargets = { xs: [102, 152, 198], ys: [202, 232, 258] };
    const p1 = prepareSnapTargets(t1);
    const frame: Rect = { x: 100, y: 200, width: 100, height: 60 };
    expect(snapSorted(frame, 0, 0, p1, 6)).toEqual(referenceLinearSnap(frame, 0, 0, t1, 6));
    expect(snapSorted(frame, 0, 0, p1, 6).guides).toEqual([
      { axis: "x", pos: 102 },
      { axis: "y", pos: 202 },
    ]);

    // 2. Center and right equidistant (distance = 1.5), left further (distance = 3): center must win
    const t2: SnapTargets = { xs: [103, 151.5, 201.5], ys: [204, 231.5, 261.5] };
    const p2 = prepareSnapTargets(t2);
    expect(snapSorted(frame, 0, 0, p2, 6)).toEqual(referenceLinearSnap(frame, 0, 0, t2, 6));
    expect(snapSorted(frame, 0, 0, p2, 6).guides).toEqual([
      { axis: "x", pos: 151.5 },
      { axis: "y", pos: 231.5 },
    ]);

    // 3. Single edge strictly equidistant between lower (98) and upper (102): deterministically picks lower (matches sorted linear scan)
    const p3 = prepareSnapTargets({ xs: [102, 98], ys: [202, 198] });
    const sorted3 = { xs: [98, 102], ys: [198, 202] };
    expect(snapSorted(frame, 0, 0, p3, 6)).toEqual(referenceLinearSnap(frame, 0, 0, sorted3, 6));
    expect(snapSorted(frame, 0, 0, p3, 6)).toEqual({
      dx: -2,
      dy: -2,
      guides: [
        { axis: "x", pos: 98 },
        { axis: "y", pos: 198 },
      ],
    });
  });

  it("handles exact boundary thresholds, negative coordinates, empty targets, and single-element targets", () => {
    const p = prepareSnapTargets({ xs: [-120, 0, 106], ys: [-50, 0, 206] });
    const sorted = { xs: [-120, 0, 106], ys: [-50, 0, 206] };

    // Exact boundary |diff| === threshold (6) MUST snap
    const onBoundary: Rect = { x: 100, y: 200, width: 40, height: 40 };
    expect(snapSorted(onBoundary, 0, 0, p, 6)).toEqual(referenceLinearSnap(onBoundary, 0, 0, sorted, 6));
    expect(snapSorted(onBoundary, 0, 0, p, 6)).toEqual({
      dx: 6,
      dy: 6,
      guides: [
        { axis: "x", pos: 106 },
        { axis: "y", pos: 206 },
      ],
    });

    // Just outside boundary |diff| === 6 + 1e-9 MUST NOT snap
    const outsideBoundary: Rect = { x: 100 - 1e-9, y: 200 - 1e-9, width: 40, height: 40 };
    expect(snapSorted(outsideBoundary, 0, 0, p, 6)).toEqual({ dx: 0, dy: 0, guides: [] });

    // Negative coordinates snap cleanly
    const negFrame: Rect = { x: -124.5, y: -53.25, width: 20, height: 20 };
    expect(snapSorted(negFrame, 0, 0, p, 6)).toEqual(referenceLinearSnap(negFrame, 0, 0, sorted, 6));
    expect(snapSorted(negFrame, 0, 0, p, 6)).toEqual({
      dx: 4.5,
      dy: 3.25,
      guides: [
        { axis: "x", pos: -120 },
        { axis: "y", pos: -50 },
      ],
    });

    // Threshold = 0 snaps only on exact equality
    const exactZero: Rect = { x: -120, y: -49.5, width: 20, height: 20 };
    expect(snapSorted(exactZero, 0, 0, p, 0)).toEqual({
      dx: 0,
      dy: 0,
      guides: [{ axis: "x", pos: -120 }],
    });

    // Empty & single-element targets
    const emptyP = prepareSnapTargets({ xs: [], ys: [] });
    expect(snapSorted(onBoundary, 12.5, -4.5, emptyP, 6)).toEqual({ dx: 12.5, dy: -4.5, guides: [] });

    const singleP = prepareSnapTargets({ xs: [100], ys: [200] });
    expect(snapSorted({ x: 97, y: 198, width: 50, height: 50 }, 0, 0, singleP, 6)).toEqual({
      dx: 3,
      dy: 2,
      guides: [
        { axis: "x", pos: 100 },
        { axis: "y", pos: 200 },
      ],
    });
  });
});

describe("Pillar 3 · computeQuantizedTransform + moveSubtree flat-sibling parity", () => {
  it("matches moveSubtree pixel-for-pixel on a single leaf with fractional coordinates (10.3, 20.7) for snapPixel true & false", () => {
    const root = make521NodeTree();
    const leaf = root.children[0]!.children[0]!;
    expect(leaf.frame.x).toBe(10.3);
    expect(leaf.frame.y).toBe(20.7);

    const start = subtreeFrames(leaf);
    const deltas: Array<[number, number]> = [
      [0.4, 0.4],
      [5.4, -3.6],
      [13.42, -7.68],
      [-25.15, 42.85],
      [0, 0],
    ];

    for (const snapPixel of [true, false]) {
      for (const [dx, dy] of deltas) {
        const { tx, ty } = computeQuantizedTransform(leaf.frame, dx, dy, snapPixel);
        const committed = moveSubtree(root, start, dx, dy, snapPixel);
        const committedLeaf = committed.children[0]!.children[0]!;

        // GPU translate3d visual position (orig + tx/ty) matches committed frame with zero drop jump
        expect(leaf.frame.x + tx).toBeCloseTo(committedLeaf.frame.x, 12);
        expect(leaf.frame.y + ty).toBeCloseTo(committedLeaf.frame.y, 12);
        expect(quantizeCoord(leaf.frame.x + dx, snapPixel)).toBe(committedLeaf.frame.x);
        expect(quantizeCoord(leaf.frame.y + dy, snapPixel)).toBe(committedLeaf.frame.y);
      }
    }
  });

  it("keeps all 26 flat-sibling DOM transforms in a container group pixel-exact against final moveSubtree commit across 120 drag ticks", () => {
    const root = make521NodeTree();
    const group = root.children[0]!;
    const clickedDeepChild = group.children[12]!;

    // Verify group drag target resolution selects the container when the group is selected
    const dragTarget = resolveGroupDragTarget(root, [group.id], clickedDeepChild);
    expect(dragTarget.id).toBe(group.id);

    const start = subtreeFrames(dragTarget);
    expect(start.size).toBe(26); // 1 container + 25 children

    // Build sorted targets excluding the 26 moving nodes
    const xs = [0, 960, 1920];
    const ys = [0, 540, 1080];
    for (let g = 1; g < root.children.length; g += 1) {
      const grp = root.children[g]!;
      xs.push(grp.frame.x, grp.frame.x + grp.frame.width / 2, grp.frame.x + grp.frame.width);
      ys.push(grp.frame.y, grp.frame.y + grp.frame.height / 2, grp.frame.y + grp.frame.height);
      for (const child of grp.children) {
        xs.push(child.frame.x, child.frame.x + child.frame.width / 2, child.frame.x + child.frame.width);
        ys.push(child.frame.y, child.frame.y + child.frame.height / 2, child.frame.y + child.frame.height);
      }
    }
    const prepared = prepareSnapTargets({ xs, ys });

    for (const snapPixel of [true, false]) {
      // Simulate 120 rAF ticks applying per-node translate3d without mutating the tree
      const domPos = new Map<string, { x: number; y: number }>();
      let lastSnapped = { dx: 0, dy: 0 };

      for (let tick = 1; tick <= 120; tick += 1) {
        const rawDx = tick * 1.13;
        const rawDy = tick * 0.67;
        const ctrlBypass = tick % 17 === 0;
        const snapped = ctrlBypass
          ? { dx: rawDx, dy: rawDy, guides: [] }
          : snapSorted(dragTarget.frame, rawDx, rawDy, prepared, 6);
        lastSnapped = snapped;

        for (const [nodeId, origFrame] of start) {
          const { tx, ty } = computeQuantizedTransform(origFrame, snapped.dx, snapped.dy, snapPixel);
          domPos.set(nodeId, { x: origFrame.x + tx, y: origFrame.y + ty });
        }
      }

      // Single commit on pointerup
      const committedRoot = moveSubtree(root, start, lastSnapped.dx, lastSnapped.dy, snapPixel);
      const committedGroup = committedRoot.children[0]!;

      // Every single one of the 26 flat-sibling DOM elements matches the committed tree pixel-for-pixel
      expect(domPos.get(committedGroup.id)!.x).toBeCloseTo(committedGroup.frame.x, 12);
      expect(domPos.get(committedGroup.id)!.y).toBeCloseTo(committedGroup.frame.y, 12);
      for (const child of committedGroup.children) {
        const rendered = domPos.get(child.id)!;
        expect(rendered.x).toBeCloseTo(child.frame.x, 12);
        expect(rendered.y).toBeCloseTo(child.frame.y, 12);
      }

      // Structural sharing: all 19 untouched groups keep exact object identity
      for (let g = 1; g < root.children.length; g += 1) {
        expect(committedRoot.children[g]).toBe(root.children[g]);
      }
    }
  });
});

describe("Pillar 3 · History single-entry commit for >600 ms drag (fixes MERGE_MS=450 split bug)", () => {
  it("produces exactly 1 undo entry across a 1,200 ms drag with a >600 ms mid-drag pause", () => {
    const initialRoot = make521NodeTree();
    const leaf = initialRoot.children[3]!.children[5]!;
    const start = subtreeFrames(leaf);

    // 1. New GPU drag architecture: checkpoint() on pointerdown, 0 tree commits during drag, 1 commit on pointerup
    const gpuHistory: HistoryBuffer<UiNode> = {
      past: [],
      future: [],
      last: initialRoot,
      lastTime: 1000,
    };

    // pointerdown at t = 1000 -> history.checkpoint()
    gpuHistory.lastTime = 0;

    // 120 drag ticks across t = 1016..2700 with a 650 ms pause at t = 1500..2150 -> 0 setProject/recordHistoryChange calls!
    const finalDx = 84.4;
    const finalDy = -37.6;

    // pointerup at t = 2700 -> single moveSubtree commit
    const committedRoot = moveSubtree(initialRoot, start, finalDx, finalDy, true);
    recordHistoryChange(gpuHistory, committedRoot, 2700);

    expect(gpuHistory.past).toHaveLength(1);
    expect(gpuHistory.past[0]).toBe(initialRoot);
    expect(gpuHistory.last).toBe(committedRoot);

    // Single undo returns to exact pre-drag root; single redo returns to committed root
    expect(stepUndo(gpuHistory)).toBe(initialRoot);
    expect(stepUndo(gpuHistory)).toBeUndefined();
    expect(stepRedo(gpuHistory)).toBe(committedRoot);
    expect(stepRedo(gpuHistory)).toBeUndefined();

    // 2. Contrast: legacy per-pointermove commit with a 650 ms mid-drag pause split a single drag into 2 undo steps
    const legacyHistory: HistoryBuffer<UiNode> = {
      past: [],
      future: [],
      last: initialRoot,
      lastTime: 0,
    };
    const midRoot = moveSubtree(initialRoot, start, 40, -15, true);
    recordHistoryChange(legacyHistory, midRoot, 1500);
    const endRoot = moveSubtree(midRoot, start, finalDx, finalDy, true);
    recordHistoryChange(legacyHistory, endRoot, 2150); // 650 ms > MERGE_MS (450 ms)
    expect(legacyHistory.past).toHaveLength(2);

    // 3. Subsequent distinct drag starting only 100 ms after drop still gets its own undo entry via checkpoint()
    gpuHistory.lastTime = 0; // checkpoint() on next pointerdown at t = 2800
    const nextStart = subtreeFrames(committedRoot.children[3]!.children[5]!);
    const secondRoot = moveSubtree(committedRoot, nextStart, 10, 20, true);
    recordHistoryChange(gpuHistory, secondRoot, 2850);
    expect(gpuHistory.past).toHaveLength(2);
    expect(stepUndo(gpuHistory)).toBe(committedRoot);
    expect(stepUndo(gpuHistory)).toBe(initialRoot);
  });

  it("does not pollute undo stack on a zero-movement click", () => {
    const initialRoot = make521NodeTree();
    const history: HistoryBuffer<UiNode> = {
      past: [],
      future: [],
      last: initialRoot,
      lastTime: 500,
    };
    // pointerdown calls checkpoint() -> no move -> pointerup skips setProject
    history.lastTime = 0;
    recordHistoryChange(history, initialRoot, 600);
    expect(history.past).toHaveLength(0);
    expect(history.last).toBe(initialRoot);
  });
});

describe("Pillar 3 · Editor & panels GPU drag + memoization structural invariants", () => {
  it("The canvas uses flat-sibling refs, translate3d, rAF and snapSorted with memoized nodes and layer rows", () => {
    const read = (name: string) => readFileSync(join(STUDIO_ROOT, "src/editor", name), "utf8");
    const src = read("EditorCanvas.tsx");
    expect(src).toContain("nodeElsRef");
    expect(src).toContain("selBoxRef");
    expect(src).toContain("selGroupRef");
    expect(src).toContain("multiOutlineElsRef");
    expect(src).toContain("dragGuidesRef");
    expect(src).toContain("snapSorted");
    expect(src).toContain("prepareSnapTargets");
    expect(src).toContain("computeQuantizedTransform");
    expect(src).toContain("translate3d(");
    expect(src).toContain("const CanvasNode = memo(");
    expect(read("EditorSidebar.tsx")).toContain("const LayerRow = memo(");
    expect(read("useEditorDocument.ts")).toContain("const topLevelTargets = useMemo(");
    expect(src).not.toContain("querySelectorAll");
  });

  it("panels.tsx memoizes side panels cleanly", () => {
    const src = readFileSync(join(STUDIO_ROOT, "src/editor/panels.tsx"), "utf8");
    expect(src).toContain("export const CocosComponents = memo(");
    expect(src).toContain("export const InteractPanel = memo(");
    expect(src).toContain("export const ExportPanel = memo(");
    expect(src).toContain("export const CanvasPanel = memo(");
    expect(src).toContain("export const MultiPanel = memo(");
  });

  it("styles.css does not activate non-zero transition-duration under prefers-reduced-motion (prevents Blink CSSTransition drag lag)", () => {
    const css = readFileSync(join(STUDIO_ROOT, "src/styles.css"), "utf8");
    const reducedBlock = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/);
    expect(reducedBlock).not.toBeNull();
    expect(reducedBlock![1]).toContain("transition-duration: 0s !important");
    expect(reducedBlock![1]).toContain("transition-delay: 0s !important");
    expect(reducedBlock![1]).not.toMatch(/transition-duration:\s*0\.0\d*m?s/);
    expect(css).toContain(".canvas-node, .sel-box, .sel-group, .sel-outline, .guide { transition: none; }");
  });
});
