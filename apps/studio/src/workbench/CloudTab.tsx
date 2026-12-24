import { useEffect, useRef, useState } from "react";
import { ApiError, useAccount } from "../account/api";
import { deleteCloudProject, formatBytes, listCloudProjects, type CloudProject, type CloudUsage } from "../cloud/api";
import { CloudThumb } from "../cloud/CloudThumb";
import "../cloud/cloud.css";
import { ensureLocalCopy, unlinkByCloudId } from "../cloud/sync";
import { Dialog } from "../shell/Dialogs";
import { Icon, type IconName } from "../ui/Icon";
import { EmptyBlock, PageHead } from "./extras";
import { Menu, useConfirm, Skeleton } from "@ui";
import type { ProjectSummary } from "./storage";
import { relativeTime } from "./time";

type Load =
  | { state: "loading" }
  | { state: "ready"; projects: CloudProject[]; usage: CloudUsage }
  | { state: "error"; message: string };

const message = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : "操作失败，请稍后再试");

/** 工作台 · 云端项目：列出云端的项目，打开、删除，或者把本地项目转成云端。 */
export function CloudTab({ local, refreshKey, onLogin, onOpenLocal, onChanged, onConvert, onLocal }: {
  /** 本机项目库里没进回收站的项目（用来看哪些云端项目在本机有副本、哪些本机项目可以上传） */
  local: ProjectSummary[];
  /** 变一次就重新读一遍云端列表 */
  refreshKey: number;
  onLogin: () => void;
  onOpenLocal: (id: string) => void;
  /** 本机项目库有变化（下载了副本、解除了关联） */
  onChanged: () => void;
  onConvert: (localId: string) => void;
  onLocal: () => void;
}) {
  const askConfirm = useConfirm();
  const { user, ready } = useAccount();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const [convert, setConvert] = useState(false);
  const [opening, setOpening] = useState<{ id: string; text: string }>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();

  useEffect(() => {
    if (!user) return;
    let alive = true;
    setLoad({ state: "loading" });
    listCloudProjects().then(
      (result) => alive && setLoad({ state: "ready", projects: result.projects, usage: result.usage }),
      (error: unknown) => alive && setLoad({ state: "error", message: message(error) }),
    );
    return () => {
      alive = false;
    };
  }, [user?.id, refreshKey, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async (project: CloudProject) => {
    setOpening({ id: project.id, text: "准备中…" });
    setFailure(undefined);
    try {
      const localId = await ensureLocalCopy(project, (done, total) => setOpening({ id: project.id, text: total > 0 ? `下载中 ${done}/${total}` : "准备中…" }));
      onChanged();
      onOpenLocal(localId);
    } catch (error) {
      setFailure({ id: project.id, message: message(error) });
    } finally {
      setOpening(undefined);
    }
  };

  const remove = async (project: CloudProject) => {
    const accepted = await askConfirm({
      title: "删除云端项目？",
      message: `「${project.name}」及云端历史版本会被永久删除。本机副本会保留，但不再同步。`,
      confirmLabel: "删除云端项目",
      variant: "danger",
    });
    if (!accepted) return;
    setFailure(undefined);
    try {
      await deleteCloudProject(project.id);
      await unlinkByCloudId(project.id);
      onChanged();
      setTick((value) => value + 1);
    } catch (error) {
      setFailure({ id: project.id, message: message(error) });
    }
  };

  const convertible = local.filter((item) => !item.cloud);

  let body;
  if (!ready) {
    body = <Skeleton variant="cards" />;
  } else if (!user) {
    body = (
      <EmptyBlock icon="cloud" title="登录后查看云端项目" body="登录后可以跨设备打开同步的设计稿和图片。本地项目保存在当前浏览器中。">
        <button className="btn btn-primary" onClick={onLogin}>登录 / 注册</button>
        <button className="btn btn-ghost" onClick={onLocal}><Icon name="folder" size={15} />看本地项目</button>
      </EmptyBlock>
    );
  } else if (load.state === "loading") {
    body = <><div className="cloud-usage"><Skeleton count={2} /></div><Skeleton variant="cards" /></>;
  } else if (load.state === "error") {
    body = (
      <EmptyBlock icon="alert" title="读不到云端项目" body={load.message}>
        <button className="btn btn-primary" onClick={() => setTick((value) => value + 1)}>重试</button>
      </EmptyBlock>
    );
  } else {
    const { projects, usage } = load;
    const percent = usage.quota > 0 ? Math.min(100, Math.round((usage.used / usage.quota) * 100)) : 0;
    body = (
      <>
        <div className="cloud-usage">
          <div className="cloud-usage-top"><span>云端空间</span><span>{formatBytes(usage.used)} / {formatBytes(usage.quota)}</span></div>
          <div className={`cloud-usage-bar ${percent >= 95 ? "full" : ""}`}><i style={{ width: `${percent}%` }} /></div>
        </div>
        {projects.length === 0 ? (
          <>
            <EmptyBlock icon="cloud" title="还没有云端项目" body="把本地项目转成云端项目，设计稿和图片会存到服务器上，换台电脑登录也能接着做。云端会保留最近 30 个历史版本。">
              <button className="btn btn-primary" onClick={() => setConvert(true)} disabled={convertible.length === 0}><Icon name="cloud" size={15} />把本地项目转成云端</button>
              <button className="btn btn-ghost" onClick={onLocal}><Icon name="folder" size={15} />看本地项目</button>
            </EmptyBlock>
            <div className="wb-feature-row">
              {([
                { icon: "cloud", title: "换电脑接着做", body: "公司、家里登录同一个账号，打开就是上次的样子。" },
                { icon: "clock", title: "历史版本", body: "每次保存都留一版，改坏了可以退回去。" },
                { icon: "shield", title: "改动先存在本机", body: "换设备前，请确认项目已同步到云端。" },
              ] as Array<{ icon: IconName; title: string; body: string }>).map((item) => (
                <div key={item.title} className="wb-feature">
                  <span className="cap-icon"><Icon name={item.icon} size={17} /></span>
                  <strong>{item.title}</strong>
                  <span>{item.body}</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="project-grid">
            {projects.map((project) => (
              <CloudCard
                key={project.id}
                project={project}
                hasLocal={local.some((item) => item.cloud?.id === project.id)}
                opening={opening?.id === project.id ? opening.text : undefined}
                failure={failure?.id === project.id ? failure.message : undefined}
                onOpen={() => void open(project)}
                onRemove={() => void remove(project)}
              />
            ))}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="wb-page">
      <PageHead title="云端项目" subtitle="存在云端的项目，换台电脑登录也能接着做。改动先存在这台电脑里，再自动同步。">
        <button className="btn btn-primary" onClick={() => setConvert(true)} disabled={!user || convertible.length === 0} title={convertible.length === 0 ? "没有可以上传的本地项目" : undefined}><Icon name="cloud" size={15} />把本地项目转成云端</button>
      </PageHead>
      {body}
      {convert && (
        <ConvertDialog
          items={convertible}
          onClose={() => setConvert(false)}
          onPick={(id) => {
            setConvert(false);
            onConvert(id);
          }}
        />
      )}
    </div>
  );
}

/** 云端项目卡片：“云端项目”和“共享给我”两个页面共用 */
export function CloudCard({ project, hasLocal, opening, failure, onOpen, onRemove, removeLabel = "删除云端项目", role, owner }: {
  project: CloudProject;
  hasLocal: boolean;
  opening?: string;
  failure?: string;
  onOpen: () => void;
  onRemove: () => void;
  removeLabel?: string;
  /** 共享给我的项目：我的权限 */
  role?: "editor" | "viewer";
  /** 共享给我的项目：主人的名字 */
  owner?: string;
}) {
  const [menu, setMenu] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <article className="project-card">
      <button className="project-thumb checker" onClick={onOpen} disabled={opening !== undefined} title={`打开「${project.name}」`}>
        <CloudThumb projectId={project.id} hash={project.thumbnail} />
        <span className={`source-badge s-${project.source}`}>{project.source === "psd" ? "PSD" : project.source === "png" ? "PNG" : "空白"}</span>
        {role && <span className="cloud-role"><Icon name={role === "viewer" ? "eye" : "edit"} size={11} />{role === "viewer" ? "仅查看" : "可编辑"}</span>}
        {opening !== undefined && <span className="cloud-busy"><span className="spinner tiny" />{opening}</span>}
      </button>
      <div className="project-meta">
        <strong title={project.name}>{project.name}</strong>
        <span className="muted">{project.width}×{project.height} · {project.nodeCount} 个节点 · {relativeTime(project.updatedAt)} · {owner ? `${owner} 的项目 · ` : ""}{hasLocal ? "本机有副本" : "只在云端"}</span>
      </div>
      <div className="project-menu">
        <button ref={triggerRef} type="button" className="icon-btn" onClick={() => setMenu((value) => !value)} aria-label="更多操作" aria-haspopup="menu" aria-expanded={menu}><Icon name="more" size={16} /></button>
        <Menu open={menu} label="项目操作" anchorRef={triggerRef} onClose={() => setMenu(false)} items={[
          { id: "open", label: <><Icon name="folder" size={15} />打开</>, onSelect: onOpen },
          { id: "remove", label: <><Icon name="trash" size={15} />{removeLabel}</>, danger: true, onSelect: onRemove },
        ]} />
      </div>
      {failure && <div className="tool-problem cloud-card-error" role="alert"><Icon name="alert" size={14} />{failure}</div>}
    </article>
  );
}

function ConvertDialog({ items, onPick, onClose }: { items: ProjectSummary[]; onPick: (id: string) => void; onClose: () => void }) {
  return (
    <Dialog title="把本地项目转成云端项目" icon="cloud" onClose={onClose} width={480}>
      <p className="tool-lead">选一个项目上传。上传后这台电脑上的项目会和云端关联：以后的改动先存本机，再自动同步。图片和设计稿会存到服务器上。</p>
      {items.length === 0 ? (
        <p className="tool-tip">没有可以上传的本地项目（已经上传过的不会再出现在这里）。</p>
      ) : (
        <ul className="convert-list">
          {items.map((item) => (
            <li key={item.id}>
              <button onClick={() => onPick(item.id)}>
                <strong title={item.name}>{item.name}</strong>
                <span className="muted">{item.width}×{item.height} · {item.nodeCount} 个节点 · {relativeTime(item.updatedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
