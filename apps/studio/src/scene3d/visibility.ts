import {
  Box3,
  Matrix4,
  Raycaster,
  Vector2,
  Vector3,
  type Object3D,
  type PerspectiveCamera,
  type Group,
  type Intersection,
} from "three";
import { ObjectBVH } from "three-mesh-bvh";
import type { Entity } from "./model";

type Nodes = ReadonlyMap<string, { root: Group; entity: Entity }>;
export type ScreenRect = { x: number; y: number; width: number; height: number; control: string };
export function measureScene(
  nodes: Nodes,
  camera: PerspectiveCamera,
  width: number,
  height: number,
  controls: ScreenRect[] | null,
  targets?: string[],
) {
  camera.updateMatrixWorld();
  const entries = [...nodes.values()].filter((n) => n.root.visible);
  for (const n of entries) n.root.updateWorldMatrix(true, true);
  const obstacles = entries.filter((n) => ["solid", "prop", "dynamic"].includes(n.entity.role)).map((n) => n.root);
  const owners = new Map<Object3D, string>();
  for (const root of obstacles) root.traverse((child) => owners.set(child, root.userData.entityId));
  // Batch rendering hides source meshes during play. Query their original geometry so a hit
  // still resolves to the actual editable part rather than to an anonymous merged mesh.
  const tree = obstacles.length ? new ObjectBVH(obstacles, { includeInstances: false }) : undefined;
  const player = entries.find((n) => n.entity.role === "player");
  const from = player?.root.position ?? camera.position;
  const next = entries
    .filter((n) => n.entity.role === "pickup")
    .sort((a, b) => from.distanceToSquared(a.root.position) - from.distanceToSquared(b.root.position))[0];
  const goal = entries.find((n) => n.entity.role === "goal");
  const ids = targets?.length ? targets : [player, next, goal].flatMap((n) => (n ? [n.entity.id] : []));
  const projection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const objects = ids.map((id) => {
    const n = nodes.get(id);
    if (!n || !n.root.visible) return { id, status: n ? "hidden" : "missing" };
    const bounds = new Box3().setFromObject(n.root);
    const midpoint = bounds.getCenter(new Vector3());
    const center = midpoint.clone().applyMatrix4(projection);
    const visible = Math.max(Math.abs(center.x), Math.abs(center.y), Math.abs(center.z)) <= 1;
    const pixel = [Math.round(((center.x + 1) * width) / 2), Math.round(((1 - center.y) * height) / 2)];
    const projected = bounds.clone().applyMatrix4(projection);
    const left = ((projected.min.x + 1) * width) / 2,
      right = ((projected.max.x + 1) * width) / 2;
    const top = ((1 - projected.max.y) * height) / 2,
      bottom = ((1 - projected.min.y) * height) / 2;
    const overlap =
      controls
        ?.filter((c) => c.x < right && c.x + c.width > left && c.y < bottom && c.y + c.height > top)
        .map((c) => c.control) ?? null;
    const blocker = (ray: Raycaster) => {
      if (!tree) return null;
      const hits: Intersection[] = [];
      tree.shapecast({
        intersectsBounds: (box) => ray.ray.intersectsBox(box),
        intersectsObject: (obj) => {
          if (owners.get(obj) !== id) ray.intersectObject(obj, false, hits);
          return false;
        },
      });
      const first = hits.find((hit) => {
        const material = (hit.object as import("three").Mesh).material;
        const mat = Array.isArray(material) ? material[hit.face?.materialIndex ?? 0] : material;
        return mat?.visible !== false && !(mat?.transparent && mat.opacity < 0.9);
      });
      return first ? (owners.get(first.object) ?? null) : null;
    };
    const d = midpoint.sub(camera.position);
    const blockedBy = visible
      ? blocker(
          new Raycaster(camera.position, d.clone().normalize(), camera.near, Math.max(camera.near, d.length() - 0.001)),
        )
      : null;
    // Sample *on the mesh*, not in the empty corners of its projected bounding box.
    // A lid hiding the midpoint of a jar is different from hiding the entire jar.
    const samples = { surface: 0, unobstructed: 0, underHud: controls ? 0 : (null as number | null) };
    const ray = new Raycaster();
    for (const u of [0.12, 0.32, 0.5, 0.68, 0.88])
      for (const v of [0.12, 0.32, 0.5, 0.68, 0.88]) {
        const px = left + (right - left) * u,
          py = top + (bottom - top) * v;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        ray.near = camera.near;
        ray.far = camera.far;
        ray.setFromCamera(new Vector2((2 * px) / width - 1, 1 - (2 * py) / height), camera);
        const front = ray.intersectObject(n.root, true)[0];
        if (!front) continue;
        samples.surface++;
        ray.far = front.distance - 0.001;
        if (blocker(ray)) continue;
        samples.unobstructed++;
        if (controls && controls.some((c) => c.x <= px && c.x + c.width >= px && c.y <= py && c.y + c.height >= py))
          samples.underHud!++;
      }
    return {
      id,
      role: n.entity.role,
      centerPx: pixel,
      centerInFrame: visible,
      centerBlockedBy: blockedBy,
      projectedBoxPx: [left, top, right, bottom].map(Math.round),
      overlapsHud: overlap,
      samples,
    };
  });
  return {
    width,
    height,
    objects,
    method:
      "Projected bounds in pixels. A blocked center may still have visible surface. Up to 25 on-screen mesh samples against solid, prop and dynamic geometry. underHud counts clear samples under a control box. Zero samples is inconclusive. Null HUD is unmeasured.",
  };
}
