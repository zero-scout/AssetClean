import { Box3, PerspectiveCamera, Vector3 } from "three";

// Bounds are sampled once at spawn. Moving a character must not zoom the camera.
export function playableBounds(parts: Box3[]) {
  const bounds = new Box3();
  const corners: Vector3[] = [];
  for (const part of parts) {
    if (part.isEmpty()) continue;
    bounds.union(part);
    for (const x of [part.min.x, part.max.x])
      for (const y of [part.min.y, part.max.y])
        for (const z of [part.min.z, part.max.z]) corners.push(new Vector3(x, y, z));
  }
  if (!corners.length) return;
  const center = bounds.getCenter(new Vector3());
  return { center, offsets: corners.map((v) => v.sub(center)) };
}

export type PlayableBounds = NonNullable<ReturnType<typeof playableBounds>>;

export function fitPlayableCamera(
  camera: PerspectiveCamera,
  bounds: PlayableBounds,
  screen?: { width: number; height: number },
) {
  const direction = new Vector3(0.18, 1.05, 1).normalize();
  const right = new Vector3().crossVectors(camera.up, direction).normalize();
  const up = new Vector3().crossVectors(direction, right).normalize();
  const slope = Math.tan((Math.PI * camera.getEffectiveFOV()) / 360);
  const margin = 1 / 1.14;
  // Leave the initial task above the level on phones and the desktop
  // instructions below the level. The starting camera uses the actual CSS viewport.
  let top = margin,
    bottom = margin;
  if (screen) {
    const { width, height } = screen;
    const narrow = width <= 740;
    const short = height <= 540;
    const header = short ? (width <= 775 ? 126 : 69) : narrow ? 137 : 64;
    const footer = short ? 24 : narrow ? Math.min(176, height * 0.23) : 85;
    top = Math.max(0.38, Math.min(margin, 1 - (2 * header) / height));
    bottom = Math.max(0.46, Math.min(margin, 1 - (2 * footer) / height));
  }
  let distance = 3;
  let behind = 0;
  for (const offset of bounds.offsets) {
    const y = up.dot(offset);
    const depth = direction.dot(offset);
    const edge = Math.max(Math.abs(right.dot(offset)) / (camera.aspect * margin), Math.abs(y) / (y > 0 ? top : bottom));
    distance = Math.max(distance, depth + edge / slope, depth + 0.5);
    behind = Math.max(behind, -depth);
  }
  camera.position.copy(bounds.center).addScaledVector(direction, distance);
  camera.far = Math.max(360, distance + behind + 20);
  camera.lookAt(bounds.center);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return distance;
}
