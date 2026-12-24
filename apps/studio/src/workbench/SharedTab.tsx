import { useEffect, useState } from "react";
import { ApiError, useAccount } from "../account/api";
import { listRequests, listShared, removeMember, type OutgoingRequest, type SharedProject } from "../cloud/api";
import "../cloud/cloud.css";
import { ensureLocalCopy, unlinkByCloudId } from "../cloud/sync";
import { Icon } from "../ui/Icon";
import { CloudCard } from "./CloudTab";
import { EmptyBlock, PageHead } from "./extras";
import { useConfirm, Skeleton } from "@ui";
import type { ProjectSummary } from "./storage";
import { relativeTime } from "./time";

type Load =
  | { state: "loading" }
  | { state: "ready"; shared: SharedProject[]; outgoing: OutgoingRequest[] }
  | { state: "error"; message: string };

const message = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : "操作失败，请稍后再试");

/** 工作台 · 共享给我：别人共享给我的云端项目，和我发出的、还在等主人同意的申请。 */
export function SharedTab({ local, refreshKey, onJoin, onLogin, onOpenLocal, onChanged }: {
  local: ProjectSummary[];
  refreshKey: number;
  onJoin: () => void;
  onLogin: () => void;
  onOpenLocal: (id: string) => void;
  onChanged: () => void;
}) {
  const askConfirm = useConfirm();
  const { user, ready } = useAccount();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const [opening, setOpening] = useState<{ id: string; text: string }>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();

  useEffect(() => {
    if (!user) return;
    let alive = true;
    setLoad({ state: "loading" });
    Promise.all([listShared(), listRequests()]).then(
      ([shared, requests]) => alive && setLoad({ state: "ready", shared: shared.projects, outgoing: requests.outgoing }),
      (error: unknown) => alive && setLoad({ state: "error", message: message(error) }),
    );
    return () => {
      alive = false;
    };
  }, [user?.id, refreshKey, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async (item: SharedProject) => {
    const { project } = item;
    setOpening({ id: project.id, text: "准备中…" });
    setFailure(undefined);
    try {
      const localId = await ensureLocalCopy(project, (done, total) => setOpening({ id: project.id, text: total > 0 ? `下载中 ${done}/${total}` : "准备中…" }), { role: item.role, ownerName: item.owner.name });
      onChanged();
      onOpenLocal(localId);
    } catch (error) {
      setFailure({ id: project.id, message: message(error) });
    } finally {
      setOpening(undefined);
    }
  };

  const leave = async (item: SharedProject) => {
    if (!user) return;
    const accepted = await askConfirm({
      title: "退出这个项目？",
      message: `退出「${item.project.name}」后，本机副本会保留，但不再同步。之后需要重新申请加入。`,
      confirmLabel: "退出项目",
      variant: "danger",
    });
    if (!accepted) return;
    setFailure(undefined);
    try {
      await removeMember(item.project.id, user.id);
      await unlinkByCloudId(item.project.id);
      onChanged();
      setTick((value) => value + 1);
    } catch (error) {
      setFailure({ id: item.project.id, message: message(error) });
    }
  };

  let body;
  if (!ready) {
    body = <Skeleton variant="cards" />;
  } else if (!user) {
    body = (
      <EmptyBlock icon="users" title="登录后才能看到共享给你的项目" body="别人邀请你参与的云端项目会出现在这里，需要先登录。">
        <button className="btn btn-primary" onClick={onLogin}>登录 / 注册</button>
      </EmptyBlock>
    );
  } else if (load.state === "loading") {
    body = <Skeleton variant="cards" />;
  } else if (load.state === "error") {
    body = (
      <EmptyBlock icon="alert" title="读不到共享的项目" body={load.message}>
        <button className="btn btn-primary" onClick={() => setTick((value) => value + 1)}>重试</button>
      </EmptyBlock>
    );
  } else {
    const { shared, outgoing } = load;
    body = (
      <>
        {shared.length === 0 ? (
          <EmptyBlock icon="users" title="还没有人共享项目给你" body="收到邀请码或者邀请链接后，点“用邀请码加入”。项目主人同意后，项目就会出现在这里。">
            <button className="btn btn-primary" onClick={onJoin}><Icon name="link" size={15} />加入项目</button>
          </EmptyBlock>
        ) : (
          <div className="project-grid">
            {shared.map((item) => (
              <CloudCard
                key={item.project.id}
                project={item.project}
                role={item.role}
                owner={item.owner.name}
                hasLocal={local.some((entry) => entry.cloud?.id === item.project.id)}
                opening={opening?.id === item.project.id ? opening.text : undefined}
                failure={failure?.id === item.project.id ? failure.message : undefined}
                onOpen={() => void open(item)}
                onRemove={() => void leave(item)}
                removeLabel="退出这个项目"
              />
            ))}
          </div>
        )}
        {outgoing.length > 0 && (
          <>
            <h2 className="request-section">我发出的申请</h2>
            <div className="request-list">
              {outgoing.map((request) => (
                <div key={request.id} className="request-row" style={{ gridTemplateColumns: "1.6fr 1fr 1fr" }}>
                  <strong>{request.projectName}</strong>
                  <span className="muted">{request.status === "pending" ? "等待项目主人同意" : "申请被拒绝"}</span>
                  <span className="muted">{relativeTime(request.createdAt)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <div className="wb-page">
      <PageHead title="共享给我" subtitle="同事邀请你参与的云端项目会出现在这里。">
        <button className="btn btn-ghost" onClick={onJoin} disabled={!user}><Icon name="link" size={15} />用邀请码加入</button>
      </PageHead>
      {body}
    </div>
  );
}
