import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { captureDownload, listCloudVersions, type CloudVersion } from "../cloud/api";
import { revokeProjectUrls } from "../project-lifecycle";
import { CloudThumb } from "../cloud/CloudThumb";
import { pullVersion, useCloud } from "../cloud/sync";
import { Dialog } from "../shell/Dialogs";
import { Icon } from "../ui/Icon";
import { listVersions, loadVersion, type VersionSummary } from "../workbench/storage";
import type { StudioProject } from "../model";

function when(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  const today = new Date();
  const day = date.toDateString() === today.toDateString() ? "今天" : `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function VersionThumb({ blob }: { blob?: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return <span className="hv-thumb checker">{url ? <img src={url} alt="" /> : <Icon name="scene" size={16} />}</span>;
}

/** 文件 › 历史版本：本机保存时留下的快照；关联了云端的项目还能看云端留的版本。 */
export function HistoryDialog({ projectId, onRestore, onClose }: { projectId?: string; onRestore: (project: StudioProject, label: string) => void; onClose: () => void }) {
  const cloud = useCloud(projectId)?.link ?? null;
  const [tab, setTab] = useState<"local" | "cloud">("local");
  const [list, setList] = useState<VersionSummary[]>();
  const [cloudList, setCloudList] = useState<CloudVersion[] | "error">();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const request = useRef(0);
  useLayoutEffect(() => () => { request.current++; }, [projectId]);

  useEffect(() => {
    if (!projectId) {
      setList([]);
      return;
    }
    let active = true;
    void listVersions(projectId).then(items => { if (active) setList(items); }, () => { if (active) setList([]); });
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    if (tab !== "cloud" || !cloud) return;
    setCloudList(undefined);
    let active = true;
    listCloudVersions(cloud.id).then(result => { if (active) setCloudList(result.versions); }, () => { if (active) setCloudList("error"); });
    return () => { active = false; };
  }, [tab, cloud?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const restore = async (version: VersionSummary | CloudVersion) => {
    const local = "vid" in version;
    if (!local && !cloud) return;
    const seq = ++request.current;
    const account = cloud ? captureDownload() : undefined;
    setBusy(local ? version.vid : `cloud-${version.id}`);
    setError(undefined);
    let restored: StudioProject | undefined;
    try {
      account?.check(cloud?.accountId);
      restored = local
        ? await loadVersion(version.vid)
        : (await pullVersion(cloud!.id, version.id, undefined, projectId)).project;
      if (seq !== request.current) return;
      account?.check(cloud?.accountId);
      if (!restored) throw new Error("这个版本已不存在，请重新打开历史版本。");
      onRestore(restored, when(version.createdAt) + (local ? "" : "（云端）"));
      restored = undefined;
    } catch (problem) {
      if (seq === request.current) setError(problem instanceof Error ? problem.message : "恢复失败，请稍后再试");
    } finally {
      if (restored) revokeProjectUrls(restored);
      if (seq === request.current) setBusy(undefined);
    }
  };

  return (
    <Dialog title="历史版本" icon="clock" onClose={onClose} width={560}>
      {cloud && (
        <div className="segmented hv-tabs" role="tablist">
          <button role="tab" disabled={!!busy} aria-selected={tab === "local"} className={tab === "local" ? "on" : ""} onClick={() => { setError(undefined); setTab("local"); }}>本机</button>
          <button role="tab" disabled={!!busy} aria-selected={tab === "cloud"} className={tab === "cloud" ? "on" : ""} onClick={() => { setError(undefined); setTab("cloud"); }}><Icon name="cloud" size={13} />云端</button>
        </div>
      )}
      {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
      {tab === "local" || !cloud ? (
        <>
          <p className="tool-lead">保存时会留一版：手动保存（Ctrl+S）一定留，自动保存每隔 5 分钟留一版，最多留 20 版。存在这台电脑的浏览器里。恢复以后按 Ctrl+Z 可以退回。</p>
          {list === undefined ? (
            <p className="tool-tip">正在读取…</p>
          ) : list.length === 0 ? (
            <p className="tool-tip">还没有历史版本。按 Ctrl+S 保存一次，这里就会出现第一版。</p>
          ) : (
            <div className="hv-list">
              {list.map((version, index) => (
                <div key={version.vid} className="hv-row">
                  <VersionThumb blob={version.thumbnail} />
                  <div className="hv-text">
                    <strong>{when(version.createdAt)}{index === 0 && <em>最新</em>}</strong>
                    <span>{version.label} · {version.nodeCount} 个节点</span>
                  </div>
                  <button className="btn btn-ghost btn-sm" disabled={busy !== undefined} onClick={() => void restore(version)}>
                    <Icon name="reset" size={13} />{busy === version.vid ? "恢复中…" : "恢复这一版"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <p className="tool-lead">云端每次同步时按同样的规则留版本（手动保存一定留，自动保存隔 5 分钟留一版），最多留 30 版。恢复以后会作为新的改动再同步回云端，按 Ctrl+Z 可以退回。</p>
          {cloudList === undefined ? (
            <p className="tool-tip">正在读取云端的版本…</p>
          ) : cloudList === "error" ? (
            <p className="tool-tip">读不到云端的版本，可能是暂时连不上服务或者没有登录。</p>
          ) : (
            <div className="hv-list">
              {cloudList.map((version, index) => (
                <div key={version.id} className="hv-row">
                  <span className="hv-thumb checker"><CloudThumb projectId={cloud.id} hash={version.thumbnail} /></span>
                  <div className="hv-text">
                    <strong>{when(version.createdAt)}{index === 0 && <em>最新</em>}</strong>
                    <span>{version.label} · {version.nodeCount} 个节点{version.author ? ` · ${version.author}` : ""}</span>
                  </div>
                  <button className="btn btn-ghost btn-sm" disabled={busy !== undefined} onClick={() => void restore(version)}>
                    <Icon name="reset" size={13} />{busy === `cloud-${version.id}` ? "下载中…" : "恢复这一版"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
