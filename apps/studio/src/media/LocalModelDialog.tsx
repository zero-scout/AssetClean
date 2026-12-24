import { useEffect, useRef, useState } from "react";
import { Button, Dialog } from "@ui";
import { Icon } from "../ui/Icon";
import { checkGlb, maxFileSize } from "../scene3d/assets";
import ModelPreview from "./ModelPreview";
import "./media.css";

const examples = [
  ["登月舱", "space.lander.glb"],
  ["宝箱", "ruins.chest.glb"],
  ["运输车", "space.truck.glb"],
] as const;

export default function LocalModelDialog({ onClose, onInsertIcon }: {
  onClose: () => void; onInsertIcon?: (icon: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [example, setExample] = useState("");
  const [error, setError] = useState("");

  async function read(source: File | typeof examples[number][1]) {
    current.current?.abort();
    const ctrl = new AbortController();
    current.current = ctrl;
    setError("");
    setBusy(true);
    try {
      let next: File;
      if (typeof source === "string") {
        const response = await fetch("/game-lab/kay/" + source, { signal: ctrl.signal });
        if (!response.ok) throw Error();
        next = new File([await response.blob()], source, { type: "model/gltf-binary" });
      } else next = source;
      if (next.size > maxFileSize || !/\.glb$/i.test(next.name)) {
        setError("请选择 32 MiB 以内的 .glb 文件。");
        return;
      }
      checkGlb(await next.arrayBuffer());
      if (ctrl.signal.aborted) return;
      setExample(typeof source === "string" ? source : "");
      setFile(next);
    } catch {
      if (!ctrl.signal.aborted) setError(typeof source === "string" ? "示例未能载入，可选择自己的 GLB 文件。" :
        "无法读取，请使用包含网格、贴图内嵌的 GLB 2.0 文件。");
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    void read(examples[0][1]);
    return () => current.current?.abort();
  }, []);

  return <Dialog size="lg" title="3D 转图标" icon="cube" onClose={onClose}>
    <div className="md-body md-local" data-testid="model-local" onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault();
        e.stopPropagation();
        const dropped = e.dataTransfer.files[0];
        if (dropped) void read(dropped);
      }}>
      <div className="md-local-files">
        <input hidden ref={input} type="file" accept=".glb" aria-label="选择本地模型" onChange={e => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (picked) void read(picked);
        }}/>
        <Button variant="primary" onClick={() => input.current?.click()}><Icon name="upload" size={15}/>打开 GLB</Button>
        <div role="group" aria-label="示例模型">
          {examples.map(([name, src]) => <button type="button" key={src} aria-pressed={example === src}
            onClick={() => void read(src)}>{name}</button>)}
        </div>
      </div>
      <p>{file && !example ? file.name + " · " : ""}可拖入 32 MiB 以内的 GLB。文件只在本机处理。</p>
      {error && <div role="alert" className="md-error">{error}</div>}
      {busy && <span role="status">正在读取模型…</span>}
      {file && <ModelPreview file={file} local onInsertIcon={onInsertIcon} />}
    </div>
  </Dialog>;
}
