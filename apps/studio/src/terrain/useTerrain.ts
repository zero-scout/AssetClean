import { sameDecorations } from "./decorations";
import { useMemo, useReducer } from "react";
import { type TerrainMap } from "./model";
import { makeAtlases } from "./render";

export interface Timeline {
  map: TerrainMap;
  past: TerrainMap[];
  future: TerrainMap[];
}

type Edit = "undo" | "redo" | TerrainMap;

export function step(state: Timeline, op: Edit): Timeline {
  const { map, past, future } = state;
  if (op === "undo") {
    if (!past.length) return state;
    return { past: past.slice(0, -1), map: past[past.length - 1], future: [map, ...future] };
  }
  if (op === "redo") {
    if (!future.length) return state;
    return { past: [...past, map], map: future[0], future: future.slice(1) };
  }
  // Clearing an empty board or restoring the unchanged demo must not discard redo.
  if (
    op === map ||
    (op.width === map.width &&
      op.height === map.height &&
      op.size === map.size &&
      op.rounded === map.rounded &&
      op.scenery === map.scenery &&
      op.transitions === map.transitions &&
      sameDecorations(op.decorations, map.decorations) &&
      op.textures.every((tile, i) => tile === map.textures[i]) &&
      op.cells.every((cell, i) => cell === map.cells[i]))
  ) return state;
  return { past: [...past.slice(-59), map], map: op, future: [] };
}

export function useTerrain(initial: () => TerrainMap) {
  const [{ map, past, future }, change] = useReducer(step, null, () => ({ map: initial(), past: [], future: [] }));
  const atlases = useMemo(
    () => (typeof document === "undefined" ? [] : makeAtlases(map.textures, map.size, map.rounded, map.transitions)),
    [map.textures, map.size, map.rounded, map.transitions],
  );
  return { map, change, atlases, canUndo: past.length > 0, canRedo: future.length > 0 };
}
