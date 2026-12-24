import { useCallback, useEffect, useState } from "react";
import { ApiError, useAccount } from "../account/api";
import { routePath } from "../router";
import { copyText } from "../shell/clipboard";
import { Dialog } from "../shell/Dialogs";
import { Icon } from "../ui/Icon";
import { useConfirm } from "@ui";
import { LoginDialog } from "../account/LoginDialog";
import { createInvite, deleteInvite, listInvites, listMembers, removeMember, setMemberRole, type CloudRole, type Invite, type Member, type MemberRole } from "./api";
import "./cloud.css";
import { unlinkLocal, uploadLocalProject, useCloud } from "./sync";

const ROLE_LABEL: Record<MemberRole, string> = { editor: "可编辑", viewer: "仅查看" };
const message = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : "操作失败，请稍后再试");

function expiry(time: number | null): string {
  if (time === null) return "不过期";
  const date = new Date(time);
  return `${date.getMonth() + 1}月${date.getDate()}日前有效`;
}

/** 邀请链接：打开后会自动弹出“用邀请码加入”。 */
function inviteLink(code: string): string {
  return `${window.location.origin}${routePath({ page: "workbench", tab: "shared", join: code.replace("-", "") })}`;
}

/** 编辑器顶栏的“共享”：项目主人管理邀请码和成员；被邀请的人看到自己的权限和其他成员。 */
export function ShareDialog({ projectId, projectName, onClose }: { projectId?: string; projectName: string; onClose: () => void }) {
  const link = useCloud(projectId)?.link ?? null;
  const { user } = useAccount();
  const role: CloudRole = link?.role ?? "owner";
  return (
    <Dialog title={`共享「${projectName}」`} icon="share" onClose={onClose} width={560}>
      {!link || !projectId ? (
        <UploadPrompt projectId={projectId} signedIn={user !== null} />
      ) : role === "owner" ? (
        <OwnerPanel cloudId={link.id} />
      ) : (
        <MemberPanel cloudId={link.id} projectId={projectId} role={role} myId={user?.id} ownerName={link.ownerName} onLeft={onClose} />
      )}
    </Dialog>
  );
}

function UploadPrompt({ projectId, signedIn }: { projectId?: string; signedIn: boolean }) {
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<string>();
  const [login, setLogin] = useState(false);
  const upload = async () => {
    if (!projectId) return;
    setError(undefined);
    setProgress("上传中…");
    try {
      await uploadLocalProject(projectId, (done, total) => setProgress(total > 0 ? `上传中 ${done}/${total}` : "上传中…"));
    } catch (problem) {
      setError(message(problem));
    } finally {
      setProgress(undefined);
    }
  };
  return (
    <>
      <div className="share-note">
        <Icon name="shield" size={16} />
        <span>这个项目现在只存在这台电脑上。转成云端项目后，才能生成邀请码，邀请同事一起改或者只给他们看。</span>
      </div>
      {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
      {signedIn ? (
        <button className="btn btn-primary wide" onClick={() => void upload()} disabled={progress !== undefined || !projectId}>
          <Icon name="cloud" size={15} />{progress ?? "转为云端项目"}
        </button>
      ) : (
        <button className="btn btn-primary wide" onClick={() => setLogin(true)}>登录 / 注册后才能转成云端项目</button>
      )}
      {login && <LoginDialog onClose={() => setLogin(false)} />}
    </>
  );
}

function OwnerPanel({ cloudId }: { cloudId: string }) {
  const askConfirm = useConfirm();
  const [invites, setInvites] = useState<Invite[]>();
  const [members, setMembers] = useState<Member[]>();
  const [error, setError] = useState<string>();
  const [role, setRole] = useState<MemberRole>("editor");
  const [days, setDays] = useState(0);
  const [approval, setApproval] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string>();

  const load = useCallback(async () => {
    try {
      const [inviteResult, memberResult] = await Promise.all([listInvites(cloudId), listMembers(cloudId)]);
      setInvites(inviteResult.invites);
      setMembers(memberResult.members);
    } catch (problem) {
      setError(message(problem));
    }
  }, [cloudId]);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>) => {
    setError(undefined);
    setBusy(true);
    try {
      await run();
      await load();
    } catch (problem) {
      setError(message(problem));
    } finally {
      setBusy(false);
    }
  };

  const flash = async (key: string, text: string) => {
    setError(undefined);
    if (await copyText(text)) {
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? undefined : current)), 1500);
    } else {
      setError("复制失败，请手动选中上方链接或邀请码复制");
    }
  };

  return (
    <>
      {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}

      <section className="share-section">
        <h3>邀请别人</h3>
        <div className="share-form">
          <select className="select" value={role} onChange={(event) => setRole(event.target.value as MemberRole)} aria-label="权限">
            <option value="editor">可编辑</option>
            <option value="viewer">仅查看</option>
          </select>
          <select className="select" value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label="有效期">
            <option value={0}>不过期</option>
            <option value={1}>1 天内有效</option>
            <option value={7}>7 天内有效</option>
            <option value={30}>30 天内有效</option>
          </select>
          <label className="share-check"><input type="checkbox" checked={approval} onChange={(event) => setApproval(event.target.checked)} />需要我同意</label>
          <button className="btn btn-primary" disabled={busy} onClick={() => void act(() => createInvite(cloudId, { role, requireApproval: approval, expiresInDays: days === 0 ? null : days }))}>生成邀请码</button>
        </div>
        {invites === undefined ? (
          <p className="tool-tip">正在读取…</p>
        ) : invites.length === 0 ? (
          <p className="tool-tip">还没有有效的邀请码。生成一个，把邀请码或者链接发给同事就行；对方用它加入时，{approval ? "会先出现在“访问申请”里等你同意" : "会直接成为项目成员"}。</p>
        ) : (
          <ul className="invite-list">
            {invites.map((invite) => {
              const url = inviteLink(invite.code);
              return (
                <li key={invite.id} className="invite-row">
                  <code className="invite-code">{invite.code}</code>
                  <span className="muted">{ROLE_LABEL[invite.role]} · {invite.requireApproval ? "需要同意" : "直接加入"} · {expiry(invite.expiresAt)}</span>
                  <input
                    type="text"
                    readOnly
                    className="invite-url-input"
                    value={url}
                    aria-label="共享邀请链接"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <span className="invite-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => void flash(`l${invite.id}`, url)}><Icon name="link" size={13} />{copied === `l${invite.id}` ? "已复制" : "复制链接"}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void flash(`c${invite.id}`, invite.code)}><Icon name="copy" size={13} />{copied === `c${invite.id}` ? "已复制" : "复制邀请码"}</button>
                    <button className="icon-btn" disabled={busy} onClick={() => void act(() => deleteInvite(cloudId, invite.id))} aria-label="撤销这个邀请码" title="撤销"><Icon name="close" size={14} /></button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="share-section">
        <h3>项目成员</h3>
        {members === undefined ? (
          <p className="tool-tip">正在读取…</p>
        ) : members.length === 0 ? (
          <p className="tool-tip">还没有别的成员。</p>
        ) : (
          <ul className="member-list">
            {members.map((member) => (
              <li key={member.userId} className="member-row">
                <span className="avatar">{Array.from(member.name)[0]?.toUpperCase()}</span>
                <span className="member-name"><strong>{member.name}</strong><span className="muted">{member.email}</span></span>
                <select className="select" value={member.role} disabled={busy} onChange={(event) => void act(() => setMemberRole(cloudId, member.userId, event.target.value as MemberRole))} aria-label={`${member.name} 的权限`}>
                  <option value="editor">可编辑</option>
                  <option value="viewer">仅查看</option>
                </select>
                <button className="icon-btn" disabled={busy} aria-label={`移除 ${member.name}`} title="移除" onClick={() => void askConfirm({
                  title: `移除 ${member.name}？`,
                  message: `移除后，对方的本机副本会保留，但不能继续同步。之后需要重新申请加入。`,
                  confirmLabel: "移除成员",
                  variant: "danger",
                }).then((accepted) => { if (accepted) void act(() => removeMember(cloudId, member.userId)); })}><Icon name="trash" size={14} /></button>
              </li>
            ))}
          </ul>
        )}
        <p className="tool-tip">可编辑的成员改的内容、上传的图片都会占用你的云端空间。要看谁申请加入，去工作台的“访问申请”。</p>
      </section>
    </>
  );
}

function MemberPanel({ cloudId, projectId, role, myId, ownerName, onLeft }: { cloudId: string; projectId: string; role: CloudRole; myId?: number; ownerName?: string; onLeft: () => void }) {
  const askConfirm = useConfirm();
  const [members, setMembers] = useState<{ owner: string; list: Member[] }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    listMembers(cloudId).then((result) => setMembers({ owner: result.owner.name, list: result.members }), (problem) => setError(message(problem)));
  }, [cloudId]);
  const leave = async () => {
    if (myId === undefined) return;
    const accepted = await askConfirm({
      title: "退出这个项目？",
      message: "退出后，本机副本会保留，但不再同步。之后需要重新申请加入。",
      confirmLabel: "退出项目",
      variant: "danger",
    });
    if (!accepted) return;
    setBusy(true);
    setError(undefined);
    try {
      await removeMember(cloudId, myId);
      await unlinkLocal(projectId);
      onLeft();
    } catch (problem) {
      setError(message(problem));
      setBusy(false);
    }
  };
  return (
    <>
      <div className="share-note">
        <Icon name="users" size={16} />
        <span>这是{ownerName ?? members?.owner ?? "别人"}的项目，你的权限是<strong>{role === "editor" ? "可编辑" : "仅查看"}</strong>。{role === "editor" ? "你的改动会同步给所有人。" : "你的改动只保存在这台电脑里，不会同步。"}</span>
      </div>
      {error && <div className="tool-problem" role="alert"><Icon name="alert" size={14} />{error}</div>}
      <section className="share-section">
        <h3>项目成员</h3>
        <ul className="member-list">
          {members && (
            <li className="member-row"><span className="avatar">{Array.from(members.owner)[0]?.toUpperCase()}</span><span className="member-name"><strong>{members.owner}</strong></span><span className="muted">主人</span></li>
          )}
          {members?.list.map((member) => (
            <li key={member.userId} className="member-row"><span className="avatar">{Array.from(member.name)[0]?.toUpperCase()}</span><span className="member-name"><strong>{member.name}</strong></span><span className="muted">{ROLE_LABEL[member.role]}</span></li>
          ))}
        </ul>
      </section>
      <button className="btn btn-ghost wide" disabled={busy} onClick={() => void leave()}>退出这个项目</button>
    </>
  );
}
