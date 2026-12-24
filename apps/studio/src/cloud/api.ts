import { ApiError, accountHeaders, onAccountChange, peekAccountReady, peekUserId, request, send } from "../account/api";

/* ==========================================================================
   云端项目的接口封装（对应 apps/server 的 /api/projects 和 /api/blobs）
   ========================================================================== */

/** 我在一个云端项目里的权限：主人 > 可编辑 > 仅查看 */
export type CloudRole = "owner" | "editor" | "viewer";
export type MemberRole = "editor" | "viewer";

export type CloudProject = {
  id: string;
  name: string;
  width: number;
  height: number;
  nodeCount: number;
  source: "psd" | "png" | "blank";
  /** 每次保存加 1：本机记下的版本号和云端对不上，就说明别处改过了 */
  revision: number;
  /** 缩略图的文件哈希（用 fetchCloudFile 取） */
  thumbnail: string | null;
  createdAt: number;
  updatedAt: number;
};

export type CloudUsage = { used: number; quota: number };
export type CloudFile = { hash: string; size: number };
export type CloudVersion = { id: number; label: string; nodeCount: number; thumbnail: string | null; createdAt: number; /** 谁保存的这一版 */ author?: string | null };

export type Invite = { id: number; code: string; role: MemberRole; requireApproval: boolean; createdAt: number; expiresAt: number | null };
export type Member = { userId: number; name: string; email?: string; role: MemberRole; joinedAt: number };
export type SharedProject = { project: CloudProject; role: MemberRole; owner: { name: string } };
export type IncomingRequest = { id: number; projectId: string; projectName: string; role: MemberRole; createdAt: number; requester: { name: string; email: string } };
export type OutgoingRequest = { id: number; projectName: string; status: "pending" | "rejected"; createdAt: number; decidedAt: number | null };
export type Redeemed = { status: "joined"; projectId: string; projectName: string; role: MemberRole } | { status: "pending"; projectName: string };

export type SaveBody = {
  name: string;
  meta: { width: number; height: number; nodeCount: number; source: string };
  doc: unknown;
  files: CloudFile[];
  thumbnail: string | null;
  snapshot?: "auto" | "force";
};

export const listCloudProjects = () => request<{ projects: CloudProject[]; usage: CloudUsage }>("GET", "/api/projects");

// 已退出的页面不能靠其他标签页后来设置的 Cookie 读取项目。
async function downloadProjectData<T>(path: string): Promise<T> {
  const expectedAccount = peekUserId();
  if (expectedAccount === null) throw new ApiError("请先登录", 401);
  return request<T>("GET", path, undefined, { expectedAccount });
}

export const getCloudProject = (id: string) => downloadProjectData<{ project: CloudProject; role: CloudRole; doc: unknown; files: CloudFile[] }>(`/api/projects/${id}`);

/** 只看版本号和我的权限，不带项目内容：打开项目时用它对账。 */
export const getCloudSummary = (id: string) => downloadProjectData<{ project: CloudProject; role: CloudRole }>(`/api/projects/${id}/summary`);

export const createCloudProject = (body: SaveBody, expectedAccount: number) => request<{ project: CloudProject }>("POST", "/api/projects", body, { expectedAccount });

export const saveCloudProject = (id: string, baseRevision: number, body: SaveBody, expectedAccount: number) => request<{ project: CloudProject }>("PUT", `/api/projects/${id}`, { ...body, baseRevision }, { expectedAccount });

export const deleteCloudProject = (id: string) => request<{ ok: true }>("DELETE", `/api/projects/${id}`);

export const listCloudVersions = (id: string) => request<{ versions: CloudVersion[] }>("GET", `/api/projects/${id}/versions`);

export const getCloudVersion = (id: string, versionId: number) => downloadProjectData<{ version: CloudVersion; doc: unknown; files: CloudFile[] }>(`/api/projects/${id}/versions/${versionId}`);

/** projectId：往已有的云端项目里传文件时带上（共享项目里，文件算项目主人的空间） */
export const checkBlobs = (hashes: string[], expectedAccount: number, projectId?: string) => request<{ missing: string[]; usage: CloudUsage }>("POST", "/api/blobs/check", projectId ? { hashes, projectId } : { hashes }, { expectedAccount });

export function putBlob(hash: string, blob: Blob, expectedAccount: number, projectId?: string): Promise<{ ok: true; size: number }> {
  return send(`/api/blobs/${hash}${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream", "X-Expected-Account": String(expectedAccount) }, body: blob });
}

/* ---------- 共享 ---------- */

export const listInvites = (projectId: string) => request<{ invites: Invite[] }>("GET", `/api/projects/${projectId}/invites`);
export const createInvite = (projectId: string, body: { role: MemberRole; requireApproval: boolean; expiresInDays: number | null }) => request<{ invite: Invite }>("POST", `/api/projects/${projectId}/invites`, body);
export const deleteInvite = (projectId: string, inviteId: number) => request<{ ok: true }>("DELETE", `/api/projects/${projectId}/invites/${inviteId}`);

export const redeemInvite = (code: string) => request<Redeemed>("POST", "/api/invites/redeem", { code });

export const listRequests = () => request<{ incoming: IncomingRequest[]; outgoing: OutgoingRequest[] }>("GET", "/api/requests");
export const approveRequest = (id: number, role?: MemberRole) => request<{ ok: true }>("POST", `/api/requests/${id}/approve`, role ? { role } : {});
export const rejectRequest = (id: number) => request<{ ok: true }>("POST", `/api/requests/${id}/reject`, {});

export const listShared = () => request<{ projects: SharedProject[] }>("GET", "/api/shared");

export const listMembers = (projectId: string) => request<{ role: CloudRole; owner: { name: string; email?: string }; members: Member[] }>("GET", `/api/projects/${projectId}/members`);
export const setMemberRole = (projectId: string, userId: number, role: MemberRole) => request<{ ok: true }>("PUT", `/api/projects/${projectId}/members/${userId}`, { role });
export const removeMember = (projectId: string, userId: number) => request<{ ok: true }>("DELETE", `/api/projects/${projectId}/members/${userId}`);

// 即使中途退出又登录了同一账号，也不能继续交付上一次登录发起的下载。
let accountRevision = 0;
onAccountChange(() => { accountRevision++; });

export function captureDownload(accountId = peekUserId()) {
  const revision = accountRevision;
  let stopped = false;
  function check(ownerId?: number) {
    if (stopped || revision !== accountRevision || (peekAccountReady() && accountId !== peekUserId()) ||
        (ownerId !== undefined && ownerId !== accountId)) {
      throw new ApiError("登录账号已变化，请用原账号重新打开项目。", 403, { code: "account_changed" });
    }
  }
  async function read<T>(start: () => Promise<T>): Promise<T> {
    check();
    try {
      return await start();
    } catch (error) {
      // 其他标签页换号时，本页可能还未刷新。任一文件收到拒绝就停止整个下载队列。
      if (error instanceof ApiError && error.code === "account_changed") stopped = true;
      throw error;
    } finally {
      check();
    }
  }
  return { accountId, check, read };
}

/** 取云端项目里的一个文件。类型由调用方按项目内容里记的 type 补上。 */
export async function fetchCloudFile(projectId: string, hash: string, type = "application/octet-stream"): Promise<Blob> {
  const download = captureDownload();
  if (download.accountId === null) throw new ApiError("请先登录", 401);
  let response: Response;
  try {
    response = await fetch(`/api/projects/${projectId}/files/${hash}`, { credentials: "same-origin", headers: accountHeaders(undefined, download.accountId), redirect: "error" });
  } catch {
    download.check();
    throw new ApiError("暂时连不上服务，请稍后再试。本地功能不受影响。", 0);
  }
  download.check();
  if (response.status === 403) {
    const data = await response.json().catch(() => null);
    download.check();
    if (data?.code === "account_changed") throw new ApiError("登录账号已变化，请用原账号重新打开项目。", 403, data);
  }
  if (!response.ok) throw new ApiError(response.status === 404 ? "云端找不到这个文件" : "下载文件失败", response.status);
  try {
    return new Blob([await response.arrayBuffer()], { type });
  } finally {
    download.check();
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
