import { useEffect, useState } from "react";
import { ApiError, useAccount } from "../account/api";
import { approveRequest, listRequests, rejectRequest, type IncomingRequest, type MemberRole } from "../cloud/api";
import "../cloud/cloud.css";
import { Icon } from "../ui/Icon";
import { EmptyBlock, PageHead } from "./extras";
import { relativeTime } from "./time";

const message = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : "操作失败，请稍后再试");

/** 工作台 · 访问申请：别人用邀请码申请加入我的云端项目，在这里同意（可以改权限）或拒绝。 */
export function RequestsTab({ refreshKey, onLogin, onHandled }: { refreshKey: number; onLogin: () => void; /** 处理完一个申请（要刷新导航上的数量） */ onHandled: () => void }) {
  const { user, ready } = useAccount();
  const [requests, setRequests] = useState<IncomingRequest[]>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  const [roles, setRoles] = useState<Record<number, MemberRole>>({});
  const [busy, setBusy] = useState<number>();

  useEffect(() => {
    if (!user) return;
    let alive = true;
    setError(undefined);
    listRequests().then(
      (result) => alive && setRequests(result.incoming),
      (problem: unknown) => alive && setError(message(problem)),
    );
    return () => {
      alive = false;
    };
  }, [user?.id, refreshKey, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const decide = async (request: IncomingRequest, approve: boolean) => {
    setBusy(request.id);
    setError(undefined);
    try {
      if (approve) await approveRequest(request.id, roles[request.id] ?? request.role);
      else await rejectRequest(request.id);
      setTick((value) => value + 1);
      onHandled();
    } catch (problem) {
      setError(message(problem));
    } finally {
      setBusy(undefined);
    }
  };

  let body;
  if (!ready) {
    body = null;
  } else if (!user) {
    body = (
      <EmptyBlock icon="inbox" title="登录后才能处理访问申请" body="别人申请加入你的云端项目时，会出现在这里。">
        <button className="btn btn-primary" onClick={onLogin}>登录 / 注册</button>
      </EmptyBlock>
    );
  } else if (requests === undefined && !error) {
    body = <p className="muted">正在读取…</p>;
  } else if (requests === undefined) {
    body = (
      <EmptyBlock icon="alert" title="读不到访问申请" body={error ?? ""}>
        <button className="btn btn-primary" onClick={() => setTick((value) => value + 1)}>重试</button>
      </EmptyBlock>
    );
  } else if (requests.length === 0) {
    body = <EmptyBlock icon="inbox" title="没有待处理的申请" body="把项目转成云端并在“共享”里生成邀请码后，别人用邀请码申请加入会出现在这里。" />;
  } else {
    body = (
      <>
        <div className="wb-request-head"><span>申请人</span><span>项目</span><span>权限</span><span>时间</span><span /></div>
        <div className="request-list">
          {requests.map((request) => (
            <div key={request.id} className="request-row">
              <span><strong>{request.requester.name}</strong><br /><span className="muted">{request.requester.email}</span></span>
              <span title={request.projectName}>{request.projectName}</span>
              <select className="select" aria-label="授予的权限" value={roles[request.id] ?? request.role} onChange={(event) => setRoles((current) => ({ ...current, [request.id]: event.target.value as MemberRole }))}>
                <option value="editor">可编辑</option>
                <option value="viewer">仅查看</option>
              </select>
              <span className="muted">{relativeTime(request.createdAt)}</span>
              <span className="request-actions">
                <button className="btn btn-primary btn-sm" disabled={busy !== undefined} onClick={() => void decide(request, true)}><Icon name="check" size={13} />同意</button>
                <button className="btn btn-ghost btn-sm" disabled={busy !== undefined} onClick={() => void decide(request, false)}>拒绝</button>
              </span>
            </div>
          ))}
        </div>
      </>
    );
  }

  return (
    <div className="wb-page">
      <PageHead title="访问申请" subtitle="别人申请加入你的云端项目时，在这里同意或拒绝。" />
      {error && requests !== undefined && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
      {body}
    </div>
  );
}
