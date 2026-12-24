import { useEffect, useRef, useState } from "react";
import { Button } from "@ui";
import { routePath } from "../../router";
import { aiPanelSignal } from "./cache-registry";
import type { SkinAction } from "./chat-skin";

export function ChatSkinActions({ action }: { action: SkinAction }) {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => pending.current?.abort(), []);
  const download = async () => {
    if (pending.current || (action.kind !== "package" && action.kind !== "sample")) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, aiPanelSignal()]);
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const [{ createSkinSample }, { buildSkinProjectZip, downloadBlob }] = await Promise.all([
        import("../../skin/skin-assets"), import("../../skin/skin-project"),
      ]);
      const project = await createSkinSample(action.sample, signal);
      signal.throwIfAborted();
      const { blob, fileName } = await buildSkinProjectZip(project);
      signal.throwIfAborted();
      downloadBlob(blob, fileName);
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : "示例打包失败，请重试。");
    } finally {
      pending.current = null;
      setBusy(false);
    }
  };
  return (
    <div className="aig-skin-links">
      {action.kind === "shop" ? (
        <a className="btn btn-primary btn-sm" target="_blank" rel="noopener noreferrer" href={routePath({ page: "editor", id: action.projectId })}>打开商城画布 ↗</a>
      ) : action.kind === "images" ? (
        <a className="btn btn-primary btn-sm" href="/studio/skin?mode=images">打开自己的素材</a>
      ) : action.kind === "guide" ? (
        <a className="btn btn-sm" href="/studio/skin">打开换皮工坊</a>
      ) : (
        <>
          <a className={action.kind === "sample" ? "btn btn-primary btn-sm" : "btn btn-sm"} href={"/studio/skin?sample=" + action.sample}>
            直接打开{action.sample === "shop" ? "商城" : "大厅"}示例
          </a>
          <Button size="sm" variant={action.kind === "package" ? "primary" : "secondary"} disabled={busy} onClick={() => void download()}>
            {busy ? "本地打包中…" : "下载工程 ZIP"}
          </Button>
          {busy
            ? <Button size="sm" variant="ghost" onClick={() => pending.current?.abort()}>取消</Button>
            : <a className="btn btn-ghost btn-sm" href={action.sample === "shop" ? "/studio/skin?sample=lobby" : "/studio/skin?sample=shop"}>
                {action.sample === "shop" ? "体验大厅" : "体验商城"}
              </a>}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
