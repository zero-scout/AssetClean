import { useEffect, useMemo, useRef, useState } from "react";
import { CODE_SAMPLES, detectCodeFormat, importCodeSnippet, type CodeImportFormat, type CodeImportResult } from "../engines/code";
import type { StudioAsset } from "../model";
import { Icon } from "../ui/Icon";
import { Dialog } from "./Dialog";

const FORMATS: Array<{ id: CodeImportFormat; label: string }> = [
  { id: "auto", label: "自动识别" },
  { id: "html", label: "HTML + CSS" },
  { id: "svg", label: "SVG" },
  { id: "fairygui", label: "FairyGUI XML" },
  { id: "unreal", label: "UE UMG T3D" },
  { id: "uiir", label: "UIIR JSON" },
];

const FORMAT_LABELS: Record<Exclude<CodeImportFormat, "auto">, string> = {
  html: "HTML + CSS",
  svg: "SVG 矢量图",
  fairygui: "FairyGUI XML",
  unreal: "Unreal UMG T3D / Spec",
  uiir: "UIIR JSON",
};

export function ImportCodeDialog({ availableAssets, onInsert, onClose }: {
  availableAssets: readonly StudioAsset[];
  onInsert: (result: CodeImportResult) => void;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<CodeImportFormat>("auto");
  const [code, setCode] = useState("");
  const [fileName, setFileName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fileRef = useRef<HTMLInputElement>(null);

  const detected = useMemo(() => {
    const trimmed = code.trim();
    if (!trimmed) return null;
    return format === "auto" ? detectCodeFormat(trimmed) : format;
  }, [code, format]);

  useEffect(() => {
    setError(undefined);
  }, [code, format]);

  const handleFile = async (file?: File) => {
    if (!file) return;
    setFileName(file.name);
    setCode(await file.text());
  };

  const handleSubmit = async () => {
    if (!code.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await importCodeSnippet(code, format, fileName || "ImportedCode", availableAssets);
      onInsert(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "解析代码失败，请检查语法");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="导入代码到画布"
      icon="note"
      onClose={onClose}
      width={680}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>取消</button>
          <button type="button" className="btn btn-primary" disabled={!code.trim() || busy} onClick={() => void handleSubmit()}>
            <Icon name="plus" size={14} />{busy ? "解析中…" : "插入到当前画布"}
          </button>
        </>
      }
    >
      <p className="plans-lead">
        支持粘贴或拖入 HTML + CSS 片段、SVG 图形、FairyGUI 组件 XML、Unreal UMG T3D 或 UIIR JSON，直接转换为画布中的图层节点与图片资源。
      </p>

      <div className="code-import-bar">
        <div className="segmented" role="group" aria-label="代码格式">
          {FORMATS.map((item) => (
            <button key={item.id} type="button" className={format === item.id ? "on" : ""} onClick={() => setFormat(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div className="code-import-samples">
          <input
            ref={fileRef}
            type="file"
            accept=".html,.htm,.svg,.xml,.t3d,.json,.txt"
            className="visually-hidden"
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={13} />选文件
          </button>
          {(["html", "svg", "uiir"] as const).map((key) => (
            <button
              key={key}
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setFormat(key);
                setFileName(undefined);
                setCode(CODE_SAMPLES[key].code);
              }}
            >
              示例：{CODE_SAMPLES[key].label}
            </button>
          ))}
        </div>
      </div>

      <textarea
        className="text-input code-import-area"
        rows={12}
        spellCheck={false}
        placeholder="在此粘贴 HTML + CSS、SVG、FairyGUI <component> XML 或 UIIR JSON 代码…"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        aria-label="代码内容"
      />

      <div className="code-import-meta">
        <span>{detected ? `将按「${FORMAT_LABELS[detected]}」解析${fileName ? ` · ${fileName}` : ""}` : "等待输入代码"}</span>
        <span>Ctrl+Shift+K 可随时打开</span>
      </div>

      {error && (
        <div className="tool-problem" role="alert">
          <Icon name="alert" size={14} />{error}
        </div>
      )}
    </Dialog>
  );
}
