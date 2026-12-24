import { describe, it, expect } from "vitest";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { fitPlayableCamera, playableBounds } from "../src/scene3d/framing";

const box = (x: number, y: number, z: number, w = 1, h = 1, d = 1) =>
  new Box3().setFromCenterAndSize(new Vector3(x, y, z), new Vector3(w, h, d));
const part = [
  box(0, 0.72, 13.55, 1.2, 1.45, 1.2),
  box(0, 2.35, -12.8, 3, 4, 1),
  box(-2, 1.5, 4, 4, 1, 3),
  box(2, 1, -4, 3, 2, 4),
];
const frames = [
  [1280, 800],
  [844, 390],
  [390, 844],
  [360, 640],
  [667, 375],
  [1512, 858],
];

describe("automatic stage framing", () => {
  it.each(frames)("keeps the player, route and return gate in the frame at %d × %d", (width, height) => {
    const bounds = playableBounds(part)!;
    const cam = new PerspectiveCamera(41, width / height, 0.05, 360);
    fitPlayableCamera(cam, bounds, { width, height });
    for (const p of bounds.offsets) {
      const ndc = p.clone().add(bounds.center).project(cam);
      expect(Math.abs(ndc.x)).toBeLessThan(0.88);
      expect(Math.abs(ndc.y)).toBeLessThan(0.88);
      expect(ndc.z).toBeLessThan(1);
      expect(ndc.z).toBeGreaterThan(-1);
      if (width === 844) expect(((1 - ndc.y) * height) / 2).toBeGreaterThan(67);
      if (width === 390) expect(((1 + ndc.y) * height) / 2).toBeGreaterThan(174);
    }
  });
  it("renders isolated phone views and returns to the same composition on orientation change", () => {
    const bounds = playableBounds(part)!;
    const camera = new PerspectiveCamera(41, 844 / 390, 0.05, 360);
    const landscape = { width: 844, height: 390 },
      portrait = { width: 390, height: 844 };
    fitPlayableCamera(camera, bounds, landscape);
    const original = camera.position.clone();
    const other = camera.clone();
    other.aspect = 390 / 844;
    fitPlayableCamera(other, bounds, portrait);
    expect(camera.position.equals(original)).toBe(true);
    camera.aspect = 390 / 844;
    fitPlayableCamera(camera, bounds, portrait);
    expect(camera.position.equals(other.position)).toBe(true);
    camera.aspect = 844 / 390;
    fitPlayableCamera(camera, bounds, landscape);
    expect(camera.position.equals(original)).toBe(true);
  });
  it("handles an empty world or a distant, off-center stage without silently clipping it", () => {
    expect(playableBounds([])).toBeUndefined();
    const bounds = playableBounds([box(-500, 25, -400), box(700, 25, 800)])!;
    const cam = new PerspectiveCamera(44, 390 / 844, 0.05, 360);
    fitPlayableCamera(cam, bounds, { width: 390, height: 844 });
    for (const p of bounds.offsets) expect(p.clone().add(bounds.center).project(cam).z).toBeLessThan(1);
  });
});
