import { useRef, useState, type DragEvent } from "react";
import { importFigmaFile, importFigmaFromUrl, parseFigmaUrl } from "../engines/figma";
import type { ImportedProject } from "../project-package";
import { Icon } from "../ui/Icon";
import { Dialog } from "./Dialog";

const TOKEN_STORAGE_KEY = "cus-figma-token";

function readCachedToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveCachedToken(token: string): void {
  try {
    if (token) window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function FigmaImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (result: ImportedProject) => void;
}) {
  const [tab, setTab] = useState<"file" | "url">("file");
  const [dragOver, setDragOver] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState(readCachedToken);
  const [scale, setScale] = useState<1 | 2>(2);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const parsedLink = parseFigmaUrl(url);

  async function handleFile(file: File) {
    setBusy(true);
    setError("");
    setProgress(`正在解析「${file.name}」…`);
    try {
      const result = await importFigmaFile(file, file.name);
      onImported(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Figma 文件解析失败");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function handleUrlImport() {
    setBusy(true);
    setError("");
    setProgress("正在连接 Figma…");
    saveCachedToken(token.trim());
    try {
      const result = await importFigmaFromUrl({
        url,
        token,
        scale,
        onProgress: setProgress,
      });
      onImported(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "从 Figma 链接导入失败");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file && !busy) void handleFile(file);
  }

  return (
    <Dialog
      title="从 Figma 导入"
      icon="upload"
      onClose={() => !busy && onClose()}
      width={540}
      footer={
        tab === "url" ? (
          <>
            <button className="btn btn-ghost" disabled={busy} onClick={onClose}>取消</button>
            <button
              className="btn btn-primary"
              disabled={busy || !parsedLink || !token.trim()}
              onClick={() => void handleUrlImport()}
            >
              {busy ? "导入中…" : "开始导入"}
            </button>
          </>
        ) : (
          <button className="btn btn-ghost" disabled={busy} onClick={onClose}>关闭</button>
        )
      }
    >
      <div className="segmented plugin-tabs" role="tablist" aria-label="Figma 导入方式">
        <button role="tab" aria-selected={tab === "file"} className={tab === "file" ? "on" : ""} onClick={() => { setTab("file"); setError(""); }}>
          本地文件（JSON / SVG / ZIP）
        </button>
        <button role="tab" aria-selected={tab === "url"} className={tab === "url" ? "on" : ""} onClick={() => { setTab("url"); setError(""); }}>
          链接在线导入
        </button>
      </div>

      {tab === "file" ? (
        <div style={{ display: "grid", gap: 12 }}>
          <input
            ref={fileRef}
            className="visually-hidden"
            type="file"
            accept=".json,.svg,.zip,application/json,image/svg+xml,application/zip"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleFile(file);
            }}
          />
          <div
            className={`drop-zone ${dragOver ? "over" : ""}`}
            style={{ display: "grid", gap: 8 }}
            role="button"
            tabIndex={0}
            onClick={() => !busy && fileRef.current?.click()}
            onKeyDown={(event) => event.key === "Enter" && !busy && fileRef.current?.click()}
            onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <span className="drop-icon"><Icon name="upload" size={20} /></span>
            <strong>{busy ? progress || "正在解析…" : "点击选择或拖入 Figma 文件"}</strong>
            <span>支持 Figma 导出的 .svg 矢量图、REST / 插件导出的 .json，或包含 .json + 切图的 .zip</span>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: "var(--text-sm)", lineHeight: 1.6 }}>
            小提示：图层命名为 <code>btn_xxx</code> 会识别为按钮，含 <code>#12</code> 或 <code>#上,右,下,左</code> 会自动设为九宫格。所有文件只在浏览器本地解析。
          </p>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          <label className="form-field" style={{ marginBottom: 0 }}>
            <span>Figma 设计链接或 File Key</span>
            <input
              autoFocus
              placeholder="https://www.figma.com/design/xxxx/MyUI?node-id=1-23"
              value={url}
              disabled={busy}
              onChange={(event) => setUrl(event.target.value)}
            />
            {url.trim() && (
              <small className="muted" style={{ fontSize: "var(--text-sm)" }}>
                {parsedLink
                  ? `已识别 File Key: ${parsedLink.fileKey}${parsedLink.nodeId ? `，指定节点: ${parsedLink.nodeId}` : "（将导入首页首个画板）"}`
                  : "未识别出有效的 figma.com/design/... 或 figma.com/file/... 链接"}
              </small>
            )}
          </label>

          <label className="form-field" style={{ marginBottom: 0 }}>
            <span>Personal Access Token</span>
            <input
              type="password"
              placeholder="figd_..."
              value={token}
              disabled={busy}
              onChange={(event) => setToken(event.target.value)}
            />
            <small className="muted" style={{ fontSize: "var(--text-sm)" }}>
              在 Figma → Settings → Security 生成，仅随本次会话保存在浏览器 sessionStorage，直接向 Figma 官方接口拉取设计稿。
            </small>
          </label>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span className="form-label">切图导出倍率</span>
            <div className="segmented" style={{ width: 160 }}>
              <button type="button" className={scale === 1 ? "on" : ""} disabled={busy} onClick={() => setScale(1)}>1×</button>
              <button type="button" className={scale === 2 ? "on" : ""} disabled={busy} onClick={() => setScale(2)}>2× 高清</button>
            </div>
          </div>

          {busy && progress && (
            <div className="muted" style={{ fontSize: "var(--text-sm)" }}>{progress}</div>
          )}
        </div>
      )}

      {error && (
        <div className="hero-error" role="alert" style={{ marginTop: 14 }}>
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
    </Dialog>
  );
}
