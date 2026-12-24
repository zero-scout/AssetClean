import { useEffect, useRef, useState } from "react";
import { ACESFilmicToneMapping, AmbientLight, Box3, DirectionalLight, Light, Mesh,
  PerspectiveCamera, Scene, SRGBColorSpace, Texture, Vector3, WebGLRenderer, type Object3D } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Button } from "@ui";
import { downloadBlob } from "../tools/download";
import { baseName } from "../tools/image";
import { captureModel } from "./captureModel";
import { readEmbeddedModel } from "../scene3d/embedded-model";

function dispose(object?: Object3D) {
  object?.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      for (const map of Object.values(material)) if (map instanceof Texture) {
        map.dispose();
        if (typeof ImageBitmap !== "undefined" && map.image instanceof ImageBitmap) map.image.close();
      }
      material.dispose();
    }
  });
}

export default function ModelPreview({ file, local = false, onInsertIcon }: {
  file: File; local?: boolean; onInsertIcon?: (icon: File) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState<1 | 8 | "canvas">();
  const [side, setSide] = useState(256);
  const [ready, setReady] = useState(false);
  const api = useRef<{ capture: (side: number, count: 1 | 8) => Promise<Blob>; reset: () => void } | null>(null);

  async function save(target: 1 | 8 | "canvas") {
    const session = api.current;
    if (!session || saving) return;
    setSaving(target);
    const count = target === "canvas" ? 1 : target;
    setSaveError("");
    try {
      const output = await session.capture(side, count);
      if (session !== api.current) return;
      const name = baseName(file.name) + (count === 1 ? "-icon-" : "-8way-4x2-") + side + ".png";
      if (target === "canvas") onInsertIcon?.(new File([output], name, { type: "image/png" }));
      else downloadBlob(output, name);
    } catch {
      if (session === api.current) setSaveError("生成 PNG 失败，请改用较小尺寸或重新载入模型。");
    } finally {
      if (session === api.current) setSaving(undefined);
    }
  }
  useEffect(() => {
    let closed = false, renderer: WebGLRenderer | undefined, controls: OrbitControls | undefined;
    let ro: ResizeObserver | undefined, model: Object3D | undefined;
    const host = ref.current!;
    setReady(false);
    setSaving(undefined);
    setSaveError("");
    setError("");
    async function show() {
      const data = await file.arrayBuffer();
      if (closed) return;
      const asset = await readEmbeddedModel(data);
      if (closed) { dispose(asset); return; }
      model = asset;
      model.traverse(obj => { if (obj instanceof Light) obj.visible = false; });
      const bounds = new Box3().setFromObject(model);
      if (bounds.isEmpty()) throw Error("模型中没有可见网格");
      const size = bounds.getSize(new Vector3()).length();
      if (!Number.isFinite(size) || size <= 0) throw Error("模型范围无效");
      model.position.sub(bounds.getCenter(new Vector3()));
      const scene = new Scene();
      const sun = new DirectionalLight(0xfff0cb, 3.1);
      sun.position.set(4, 6, 5);
      const fill = new DirectionalLight(0xbfe7ff, 2);
      fill.position.set(-3, 3, -4);
      scene.add(model, sun, fill, new AmbientLight(0xffffff, 1.7));
      const camera = new PerspectiveCamera(35, 1, size / 1000, size * 100);
      camera.position.set(1, 0.65, 1.55).normalize().multiplyScalar(size * 1.52);
      renderer = new WebGLRenderer({ antialias: true, alpha: true });
      renderer.toneMapping = ACESFilmicToneMapping;
      renderer.outputColorSpace = SRGBColorSpace;
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      host.appendChild(renderer.domElement);
      controls = new OrbitControls(camera, renderer.domElement);
      controls.enablePan = false;
      controls.minDistance = size * 0.3;
      controls.maxDistance = size * 6;
      controls.addEventListener("change", () => renderer?.render(scene, camera));
      const resize = () => {
        if (!renderer || !host.clientWidth || !host.clientHeight) return;
        const ratio = host.clientWidth / host.clientHeight;
        if (camera.aspect !== ratio) {
          camera.position.multiplyScalar(Math.min(1, camera.aspect) / Math.min(1, ratio));
          camera.aspect = ratio;
        }
        camera.updateProjectionMatrix();
        renderer.setSize(host.clientWidth, host.clientHeight);
        controls?.update();
        renderer.render(scene, camera);
      };
      const stage = renderer, orbit = controls;
      api.current = {
        capture(side, count) {
          try { return captureModel(stage, scene, camera, size, side, count); }
          finally { resize(); }
        },
        reset() {
          orbit.reset();
          camera.position.set(1, 0.65, 1.55).normalize().multiplyScalar(size * 1.52 / Math.min(camera.aspect, 1));
          orbit.update();
          resize();
        },
      };
      ro = new ResizeObserver(resize);
      ro.observe(host);
      resize();
      setReady(true);
    }
    void show().catch(() => {
      if (!closed) setError(local ? "无法预览，请使用内嵌贴图的未压缩 GLB 2.0，并确认浏览器支持 WebGL 2。" :
        "当前浏览器无法预览此模型，可下载 GLB 后打开。");
    });
    return () => {
      closed = true;
      api.current = null;
      ro?.disconnect();
      controls?.dispose();
      renderer?.domElement.remove();
      renderer?.dispose();
      dispose(model);
    };
  }, [file, local]);
  return <div className="md-model-panel">
    <div className="md-model" aria-label="模型预览，拖动旋转，滚轮缩放" ref={ref}>
      {error ? <p role="alert">{error}</p> : !ready && <p role="status">正在载入贴图…</p>}
    </div>
    {ready && <>
      <div className="md-capture" role="group" aria-label="本地模型导出">
        <Button variant="ghost" size="sm" onClick={() => api.current?.reset()}>重置视角</Button>
        <label>单帧
          <select value={side} onChange={e => setSide(Number(e.target.value))} disabled={!!saving}>
            {[128, 256, 512].map(n => <option key={n} value={n}>{n} px</option>)}
          </select>
        </label>
        <Button size="sm" loading={saving === 1} disabled={!!saving} onClick={() => void save(1)}>保存透明图标</Button>
        <Button size="sm" loading={saving === 8} disabled={!!saving} onClick={() => void save(8)}>导出八方向图集</Button>
        {onInsertIcon && <Button size="sm" className="md-place-icon" variant="primary" loading={saving === "canvas"}
          disabled={!!saving} onClick={() => void save("canvas")}>把图标放进画布</Button>}
      </div>
      <p className="md-caption">拖动旋转，滚轮缩放。导出保留当前角度并自动留边。图集为 4 列 × 2 行，每格旋转 45°，本地导出不扣点。</p>
    </>}
    {saveError && <p className="md-error" role="alert">{saveError}</p>}
  </div>;
}
