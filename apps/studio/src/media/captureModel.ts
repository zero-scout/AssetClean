import { PerspectiveCamera, Vector3, type Scene, type WebGLRenderer } from "three";
import { canvasToBlob } from "../tools/image";

/** Re-render the geometry from each view before the browser clears its WebGL
 * drawing buffer. No screenshot of the controls or background is involved. */
export function captureModel(renderer: WebGLRenderer, scene: Scene, view: PerspectiveCamera, size: number,
  side: number, count: 1 | 8) {
  if (![128, 256, 512].includes(side) || renderer.getContext().isContextLost()) throw Error("预览不可用，请重新打开模型。");
  const image = document.createElement("canvas");
  const columns = count === 8 ? 4 : 1;
  image.width = columns * side;
  image.height = count === 8 ? 2 * side : side;
  const ctx = image.getContext("2d");
  if (!ctx) throw Error("无法创建图集，请换用较小尺寸。");
  const shot = view.clone();
  shot.aspect = 1;
  shot.updateProjectionMatrix();
  const base = view.position.clone();
  // Same field of view, scale, and elevation in all eight cells. Fit the full
  // bounding sphere at every angle so wide silhouettes cannot clip.
  base.setLength(1.05 * size * 0.5 / Math.sin(view.fov * Math.PI / 360));
  const up = new Vector3(0, 1, 0);
  const ratio = renderer.getPixelRatio();
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(side, side, false);
    for (let n = 0; n < count; n++) {
      shot.position.copy(base).applyAxisAngle(up, -2 * Math.PI * n / count);
      shot.lookAt(0, 0, 0);
      renderer.render(scene, shot);
      ctx.drawImage(renderer.domElement, (n % columns) * side, Math.floor(n / columns) * side, side, side);
    }
  } finally {
    renderer.setPixelRatio(ratio);
  }
  return canvasToBlob(image);
}
