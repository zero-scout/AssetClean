import type { DatabaseSync } from "node:sqlite";
import { HttpError } from "./http.ts";

/** 主人 > 可编辑 > 仅查看。成员（可编辑 / 仅查看）存在 project_members 里，主人就是 projects.user_id。 */
export type Role = "owner" | "editor" | "viewer";
const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

export const PROJECT_COLS = "id, name, width, height, node_count, source, revision, thumb_hash, created_at, updated_at";

export type ProjectRow = {
  id: string;
  name: string;
  width: number;
  height: number;
  node_count: number;
  source: string;
  revision: number;
  thumb_hash: string | null;
  created_at: number;
  updated_at: number;
};

export const summarize = (row: ProjectRow) => ({
  id: row.id,
  name: row.name,
  width: Number(row.width),
  height: Number(row.height),
  nodeCount: Number(row.node_count),
  source: row.source,
  revision: Number(row.revision),
  thumbnail: row.thumb_hash,
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
});

/** 界面上显示的名字：昵称，没有就用邮箱 @ 前面那段。 */
export const nameOf = (row: { display_name: string | null; email: string }): string => row.display_name || row.email.split("@")[0] || row.email;

export type Access = {
  /** 项目的主人：文件存在他的目录里、占他的空间 */
  ownerId: number;
  role: Role;
};

/**
 * 查某个用户对某个项目有什么权限，不够就抛错：
 * 完全没关系的人一律 404（不透露项目存不存在），是成员但权限不够才是 403。
 */
export function createAccess(db: DatabaseSync): (projectId: string, userId: number, need: Role) => Access {
  const stmt = db.prepare("SELECT p.user_id AS owner_id, CASE WHEN p.user_id = ? THEN 'owner' ELSE m.role END AS role FROM projects p LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ? WHERE p.id = ?");
  return (projectId, userId, need) => {
    const row = stmt.get(userId, userId, projectId) as unknown as { owner_id: number; role: Role | null } | undefined;
    if (!row || !row.role) throw new HttpError(404, "找不到这个云端项目");
    if (RANK[row.role] < RANK[need]) throw new HttpError(403, need === "owner" ? "只有项目主人能这样做" : "你只有查看权限，改不了这个项目");
    return { ownerId: Number(row.owner_id), role: row.role };
  };
}
