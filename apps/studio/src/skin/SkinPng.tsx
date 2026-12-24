import { useRef, useState } from "react";
import { encodePngFast, type Rgba } from "@cocos-ui-studio/psd-import";
import { Button, useToast } from "@ui";
import { Icon } from "../ui/Icon";
import { fileStem } from "./skin-files";
import { downloadBlob } from "./skin-project";

/** Downloads just the displayed frame. No project mutation, uploads or new jobs. */
export function SkinPng({ image, name, preview }: { image: Rgba; name: string; preview?: boolean }) {
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const toast = useToast();
  async function save() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const bytes = await encodePngFast(image);
      const filename = fileStem(name.replace(/\.(?:png|jpe?g|webp)$/i, "")) + "_换肤.png";
      downloadBlob(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/png" }), filename);
    } catch {
      toast.show({ tone: "error", message: "PNG 暂时无法保存，请重试。换肤结果已保留。" });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <Button size="sm" className="skin-save-png" loading={busy} onClick={() => void save()}
      data-testid={preview ? "skin-preview-png" : "skin-frame-png"} title="原尺寸单张 PNG，保留透明度">
      <Icon name="download" size={15} />下载新图 PNG
    </Button>
  );
}
