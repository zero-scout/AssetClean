import { useEffect, useState } from "react";
import { ApiError, useAccount } from "../account/api";
import { Dialog } from "../shell/Dialogs";
import { Icon, type IconName } from "../ui/Icon";
import { LoginDialog } from "../account/LoginDialog";
import "./cloud.css";
import { readCloudLink, resolveConflict, retrySync, unlinkLocal, uploadLocalProject, useCloud, type SyncState } from "./sync";

const VIEW: Record<SyncState, { icon?: IconName; text: string; tone: string }> = {
  synced: { icon: "cloud", text: "已同步到云端", tone: "ok" },
  pending: { text: "等待同步…", tone: "" },
  syncing: { text: "同步中…", tone: "" },
  offline: { icon: "alert", text: "离线，稍后自动同步", tone: "warn" },
  signedout: { icon: "alert", text: "登录后同步", tone: "warn" },
  conflict: { icon: "alert", text: "云端有冲突", tone: "warn" },
  error: { icon: "alert", text: "同步失败，重试", tone: "err" },
  readonly: { icon: "eye", text: "只读，改动不会同步", tone: "warn" },
  otheraccount: { icon: "alert", text: "关联的是另一个账号", tone: "warn" },
};

type ProjectState = { projectId: string; saved: boolean; onReload: () => Promise<void> };

/** 编辑器顶栏里的云端状态：没关联就给一个“上传到云端”，关联了就显示同步状态。 */
export function CloudIndicator({ projectId, saved, onReload }: ProjectState) {
  const info = useCloud(projectId);
  const { user } = useAccount();
  const [uploading, setUploading] = useState<string>();
  const [dialog, setDialog] = useState<"conflict" | "login" | "menu" | null>(null);
  const [failure, setFailure] = useState<string>();

  // 还没读过这个项目的云端关联（新建、导入后直接进编辑器）：读一次，读完才知道该不该显示“上传到云端”
  const unread = !info;
  useEffect(() => {
    if (unread) void readCloudLink(projectId).catch(() => undefined);
  }, [unread, projectId]);

  if (!info) return null;

  if (!info.link) {
    if (!user) return null;
    const upload = async () => {
      setFailure(undefined);
      setUploading("上传中…");
      try {
        await uploadLocalProject(projectId, (done, total) => setUploading(total > 0 ? `上传中 ${done}/${total}` : "上传中…"));
      } catch (error) {
        setFailure(error instanceof ApiError || error instanceof Error ? error.message : "上传失败");
      } finally {
        setUploading(undefined);
      }
    };
    const label = uploading ?? (failure ? "上传失败，重试" : "上传到云端");
    return (
      <button className={`save-indicator ${failure ? "err" : ""}`} onClick={() => void upload()}
        aria-label={label} disabled={!saved || uploading !== undefined}
        title={!saved ? "请先将项目保存到本机" : failure ?? "把这个项目存到云端，换台电脑登录也能接着做"}>
        {uploading ? <span className="spinner tiny" /> : <Icon name="cloud" size={14} />}
        <span>{label}</span>
      </button>
    );
  }

  const status = info.status;
  const view = VIEW[status.state];
  const busy = status.state === "syncing" || status.state === "pending";
  const click = () => {
    if (status.state === "conflict") setDialog("conflict");
    else if (status.state === "signedout") setDialog("login");
    else if (status.state === "offline" || status.state === "error") void retrySync(projectId);
    else setDialog("menu");
  };
  const title = status.message ?? `云端版本 ${info.link.revision} · ${new Date(info.link.syncedAt).toLocaleString("zh-CN")}`;
  return (
    <>
      <button className={`save-indicator ${view.tone}`} onClick={click} title={title} aria-label={view.text}>
        {busy ? <span className="spinner tiny" /> : view.icon && <Icon name={view.icon} size={14} />}
        <span>{view.text}</span>
      </button>
      {dialog === "conflict" && <ConflictDialog projectId={projectId} saved={saved} cloudRevision={status.cloudRevision} onClose={() => setDialog(null)} onReload={onReload} />}
      {dialog === "login" && <LoginDialog onClose={() => setDialog(null)} />}
      {dialog === "menu" && <CloudMenuDialog projectId={projectId} otherAccount={status.state === "otheraccount"} revision={info.link.revision} role={info.link.role} ownerName={info.link.ownerName} onClose={() => setDialog(null)} />}
    </>
  );
}

function CloudMenuDialog({ projectId, otherAccount, revision, role, ownerName, onClose }: { projectId: string; otherAccount: boolean; revision: number; role?: "owner" | "editor" | "viewer"; ownerName?: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={role && role !== "owner" ? "共享项目" : "云端项目"} icon="cloud" onClose={onClose} width={440}>
      {otherAccount ? (
        <p className="tool-lead">这个项目关联的是另一个账号的云端项目，当前登录的账号没法同步它。改动先保存在这台电脑里；登录原账号后会自动继续同步。</p>
      ) : role === "viewer" ? (
        <p className="tool-lead">这是{ownerName ?? "别人"}共享给你的项目，你只有查看权限（当前云端第 {revision} 版）。你在这里做的改动只保存在这台电脑里，不会同步到云端；云端有新版本时，下次打开会自动换成最新的，你的改动会先留一版本机历史。</p>
      ) : role === "editor" ? (
        <p className="tool-lead">这是{ownerName ?? "别人"}共享给你的项目，你可以编辑（当前云端第 {revision} 版）。改动会先存在这台电脑里，再自动同步给大家；两个人同时改同一处时，会提示你选用哪一边。</p>
      ) : (
        <p className="tool-lead">这个项目已经和云端同步，当前云端版本是第 {revision} 版。改动会先存在这台电脑里，再自动同步到云端；云端会留最近 30 个历史版本（文件 › 历史版本）。</p>
      )}
      <p className="tool-tip">解除关联后，这份项目只存在这台电脑里，云端那份保留不动{role && role !== "owner" ? "，之后可以在“共享给我”里重新打开" : "，可以在工作台的“云端项目”里找到"}。</p>
      <div className="dialog-actions">
        <button className="btn btn-ghost" disabled={busy} onClick={() => { setBusy(true); void unlinkLocal(projectId).then(onClose); }}>解除云端关联</button>
        <button className="btn btn-primary" onClick={onClose}>好的</button>
      </div>
    </Dialog>
  );
}

function ConflictDialog({ projectId, saved, cloudRevision, onClose, onReload }: ProjectState & { cloudRevision?: number; onClose: () => void }) {
  const [busy, setBusy] = useState<"cloud" | "local">();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string>();
  // 两种选择都读取本机已落盘的版本。写入未完成时不能快照或提交上一稿。
  const disabled = !saved || busy !== undefined;
  const choose = async (choice: "cloud" | "local") => {
    if (disabled) return;
    setBusy(choice);
    setError(undefined);
    try {
      await resolveConflict(projectId, choice, (done, total) => setProgress(total > 0 ? `${done}/${total}` : ""));
      if (choice === "cloud") await onReload();
      onClose();
    } catch (problem) {
      setError(problem instanceof ApiError || problem instanceof Error ? problem.message : "操作失败，请稍后再试");
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Dialog title="云端和本机的改动对不上" icon="alert" onClose={busy ? () => undefined : onClose} width={500}>
      <p className="tool-lead">这个项目在云端被改过{cloudRevision ? `（现在是第 ${cloudRevision} 版）` : ""}，可能是在别的电脑上；这台电脑上也有没同步的改动。选一边作为最新版本，另一边被丢掉的内容都还留在各自的历史版本里，可以找回。</p>
      {!saved && <p className="tool-tip" role="status">当前画布还没有保存到本机。请等保存完成，或关闭窗口手动保存后再选择版本。</p>}
      {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
      <div className="dialog-choices">
        <button className="btn btn-ghost wide" disabled={disabled} onClick={() => void choose("cloud")}>
          {busy === "cloud" ? `正在下载云端版本… ${progress}` : "用云端的版本"}
          <small>本机这份先留一版历史，再换成云端的</small>
        </button>
        <button className="btn btn-primary wide" disabled={disabled} onClick={() => void choose("local")}>
          {busy === "local" ? `正在上传… ${progress}` : "用这台电脑的版本"}
          <small>覆盖云端当前版本，云端旧版本留在历史里</small>
        </button>
      </div>
    </Dialog>
  );
}
