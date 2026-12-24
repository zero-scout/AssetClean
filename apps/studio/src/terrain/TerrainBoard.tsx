import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { drawObject } from "./art";
import { stamp, type Stamp } from "./decorations";
import { at, clamp, flood, paint, rectangle, type Point, type TerrainMap } from "./model";
import { drawMap, canvas, pen, type AtlasSet } from "./render";
import { walk } from "./walk.js";
import { walkData } from "./walk-data";

export type BrushMode = "brush" | "fill" | "pick" | "line" | "rectangle";

interface BoardProps {
  map: TerrainMap;
  atlases: AtlasSet;
  material: number;
  radius?: number;
  brush?: BrushMode;
  objectTool?: Stamp;
  grid?: boolean;
  walking?: boolean;
  onChange: (next: TerrainMap) => void;
  onPick: (id: number) => void;
}
type Stroke = { pointer: number; first: Point; last: Point; material: number; map: TerrainMap; tool?: Stamp };

export function TerrainBoard({
  map,
  atlases,
  material,
  onChange,
  onPick,
  radius = 0,
  brush = "brush",
  objectTool,
  grid,
  walking,
}: BoardProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const scene = useRef<HTMLCanvasElement | null>(null);
  const stroke = useRef<Stroke | null>(null);
  const moveOrigin = useRef<Point | null>(null);
  const cursor = useRef<Point | null>(null);
  const queued = useRef(0);
  const { size, width, height } = map;

  const maxX = objectTool ? width - 1 : width;
  const maxY = objectTool ? height - 1 : height;

  function draw() {
    const view = ref.current,
      still = scene.current;
    if (!view || !still || walking) return;
    const p = pen(view);
    p.drawImage(still, 0, 0);
    const line = Math.max(1, Math.round(size / 24));
    if (grid) {
      p.fillStyle = "rgba(10,36,55,.25)";
      const offset = objectTool ? 0 : size / 2;
      for (let x = offset; x < still.width; x += size) p.fillRect(x, 0, line, still.height);
      for (let y = offset; y < still.height; y += size) p.fillRect(0, y, still.width, line);
    }
    const hover = cursor.current;
    if (!hover) return;
    const r = !objectTool && (brush === "brush" || brush === "line") ? radius : 0;
    const shift = objectTool ? 0 : 0.5;
    const x = (hover.x - r - shift) * size,
      y = (hover.y - r - shift) * size,
      n = (r * 2 + 1) * size;
    if (objectTool && !stroke.current && objectTool !== "erase" && objectTool !== "move") {
      p.save();
      p.globalAlpha = 0.7;
      p.scale(size / 16, size / 16);
      drawObject(p, objectTool, hover.x * 16 + 8, hover.y * 16 + 8);
      p.restore();
    }
    if (objectTool && (objectTool === "erase" || objectTool === "move")) {
      p.fillStyle = "rgba(255,255,255,.72)";
      for (const item of (stroke.current?.map ?? map).decorations)
        p.fillRect((item.x + 0.4) * size, (item.y + 0.4) * size, Math.ceil(size / 5), Math.ceil(size / 5));
    }
    p.fillStyle = objectTool === "erase" ? "rgba(252,68,34,.4)" : "rgba(255,255,255,.2)";
    p.fillRect(x, y, n, n);
    for (let i = 0; i < 2; i++) {
      const pad = line * (i + 0.5);
      p.lineWidth = line;
      p.strokeStyle = i === 0 ? "#1a354c" : "#fff";
      p.strokeRect(x + pad, y + pad, n - 2 * pad, n - 2 * pad);
    }
  }

  useLayoutEffect(() => {
    const view = ref.current!;
    const still = (scene.current ??= canvas(width * size, height * size));
    if (still.width !== view.width || still.height !== view.height) {
      still.width = view.width;
      still.height = view.height;
      cursor.current = null;
    }
    if (cursor.current && (cursor.current.x > maxX || cursor.current.y > maxY)) cursor.current = null;
    drawMap(pen(still), map, atlases, size, true);
    let stop: (() => void) | undefined;
    if (walking) {
      cursor.current = null;
      view.focus({ preventScroll: true });
      stop = walk(view, still, walkData(map));
    } else draw();
    return () => {
      stop?.();
      cancelAnimationFrame(queued.current);
      queued.current = 0;
      stroke.current = null;
      moveOrigin.current = null;
      // Keep the keyboard position across edits on the same board.
      if (document.activeElement !== view) cursor.current = null;
    };
  }, [map, atlases, walking, objectTool, brush, radius]);

  useLayoutEffect(() => {
    draw();
  }, [grid]);

  function position(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const snap = objectTool ? Math.floor : Math.round;
    return {
      x: clamp(snap(((event.clientX - rect.left) * width) / rect.width), 0, maxX),
      y: clamp(snap(((event.clientY - rect.top) * height) / rect.height), 0, maxY),
    };
  }

  function queueDraw() {
    if (queued.current) return;
    queued.current = requestAnimationFrame(() => {
      queued.current = 0;
      const current = stroke.current;
      if (current && scene.current) drawMap(pen(scene.current), current.map, atlases, size, true);
      draw();
    });
  }

  function extend(current: Stroke, point: Point) {
    const { first, last, tool, material: id } = current;
    if (tool) {
      const continuous = tool === "erase" || tool === "bridge" || tool === "pier" || tool === "fence";
      current.map = continuous
        ? stamp(current.map, last, point, tool)
        : stamp(map, tool === "move" ? first : point, point, tool);
    } else if (brush === "line") current.map = paint(map, first, point, id, radius);
    else if (brush === "rectangle") current.map = rectangle(map, first, point, id);
    else current.map = paint(current.map, last, point, id, radius);
    current.last = point;
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (walking || !event.isPrimary || stroke.current || event.button === 1) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const point = position(event);
    cursor.current = point;
    if (!objectTool && (brush === "pick" || event.altKey)) {
      onPick(at(map, point.x, point.y));
      return;
    }
    const id = event.button === 2 ? 0 : material;
    if (!objectTool && brush === "fill") {
      onChange(flood(map, point, id));
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const tool = objectTool && event.button === 2 ? "erase" : objectTool;
    stroke.current = { pointer: event.pointerId, first: point, last: point, material: id, map, tool };
    extend(stroke.current, point);
    queueDraw();
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (walking || !event.isPrimary) return;
    const point = position(event);
    if (cursor.current?.x === point.x && cursor.current.y === point.y) return;
    cursor.current = point;
    const current = stroke.current;
    if (current?.pointer === event.pointerId) {
      extend(current, point);
    }
    queueDraw();
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const current = stroke.current;
    if (!current || current.pointer !== event.pointerId) return;
    stroke.current = null;
    cursor.current = null;
    if (event.type === "pointercancel") {
      drawMap(pen(scene.current!), map, atlases, size, true);
    } else {
      if (event.type === "pointerup") extend(current, position(event));
      // A shape dragged back onto unchanged ground may be a no-op in history.
      drawMap(pen(scene.current!), current.map, atlases, size, true);
      onChange(current.map);
    }
    queueDraw();
  }

  function key(event: KeyboardEvent<HTMLCanvasElement>) {
    if (walking || stroke.current || event.ctrlKey || event.metaKey) return;
    const point = cursor.current ?? { x: Math.round(width / 2), y: Math.round(height / 2) };
    switch (event.key) {
      case "ArrowLeft":
        point.x = Math.max(0, point.x - 1);
        break;
      case "ArrowRight":
        point.x = Math.min(maxX, point.x + 1);
        break;
      case "ArrowUp":
        point.y = Math.max(0, point.y - 1);
        break;
      case "ArrowDown":
        point.y = Math.min(maxY, point.y + 1);
        break;
      case " ":
      case "Enter":
        if (objectTool === "move") {
          const moving = moveOrigin.current;
          if (!moving) moveOrigin.current = { ...point };
          else {
            moveOrigin.current = null;
            onChange(stamp(map, moving, point, "move"));
          }
        } else if (objectTool) onChange(stamp(map, point, point, objectTool));
        else if (brush === "pick") onPick(at(map, point.x, point.y));
        else onChange(brush === "fill" ? flood(map, point, material) : paint(map, point, point, material, radius));
        break;
      default:
        return;
    }
    event.preventDefault();
    cursor.current = point;
    queueDraw();
  }

  function hide() {
    if (!stroke.current && !walking) {
      moveOrigin.current = null;
      cursor.current = null;
      queueDraw();
    }
  }

  return (
    <canvas
      ref={ref}
      className="terrain-board"
      tabIndex={0}
      width={width * size}
      height={height * size}
      aria-label={walking ? "地图试走，点按目的地或用方向键移动" : objectTool ? "景物画板，方向键移动，空格操作" : "地形画板，方向键移动，空格绘制"}
      data-brush={walking ? "walk" : objectTool ?? brush}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={key}
      onBlur={hide}
      onPointerDown={start}
      onPointerMove={move}
      onPointerLeave={hide}
      onPointerCancel={finish}
      onPointerUp={finish}
      onLostPointerCapture={finish}
    />
  );
}
