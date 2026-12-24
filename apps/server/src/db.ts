import { DatabaseSync } from "node:sqlite";

export const MIGRATIONS: string[] = [
  `
  CREATE TABLE community_schema (edition TEXT PRIMARY KEY);
  INSERT INTO community_schema VALUES ('community');
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT    NOT NULL UNIQUE,          -- 小写
    password_hash TEXT    NOT NULL,                 -- scrypt$N$r$p$salt$hash
    display_name  TEXT,
    created_at    INTEGER NOT NULL,                 -- 毫秒时间戳
    last_login_at INTEGER
  );

  CREATE TABLE sessions (
    id         TEXT    PRIMARY KEY,                 -- 令牌的 SHA-256，库里不存令牌本身
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_expires ON sessions(expires_at);

  CREATE TABLE contact_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    topic      TEXT    NOT NULL,
    name       TEXT,
    contact    TEXT    NOT NULL,
    message    TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE waitlist (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT    NOT NULL,
    topic      TEXT    NOT NULL,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (email, topic)
  );
  `,
  `
  CREATE TABLE projects (
    id         TEXT    PRIMARY KEY,                 -- pr_ + 随机串
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT    NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    node_count INTEGER NOT NULL,
    source     TEXT    NOT NULL,                    -- psd | png | blank
    revision   INTEGER NOT NULL,                    -- 每次保存加 1，用来发现“别处改过了”
    thumb_hash TEXT,
    doc        TEXT    NOT NULL,                    -- 项目内容（JSON，服务器不解读）
    files      TEXT    NOT NULL,                    -- 当前版本用到的文件 [{hash,size}]
    doc_hash   TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX projects_user ON projects(user_id, updated_at);

  CREATE TABLE project_versions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    label      TEXT    NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    node_count INTEGER NOT NULL,
    source     TEXT    NOT NULL,
    thumb_hash TEXT,
    doc        TEXT    NOT NULL,
    files      TEXT    NOT NULL,
    doc_hash   TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX project_versions_project ON project_versions(project_id, id);

  -- 项目（当前版本和所有历史版本）用到的文件：既用来判断谁能下载，也用来清理没人用的文件
  CREATE TABLE project_files (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    hash       TEXT NOT NULL,
    PRIMARY KEY (project_id, hash)
  );

  CREATE TABLE blobs (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    hash       TEXT    NOT NULL,
    size       INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, hash)
  );
  `,
  `
  CREATE TABLE project_members (
    project_id TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT    NOT NULL,                    -- viewer | editor（主人不在这张表里）
    created_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE INDEX project_members_user ON project_members(user_id);

  CREATE TABLE project_invites (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id       TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code             TEXT    NOT NULL UNIQUE,       -- 8 位大写字母数字（去掉容易看错的）
    role             TEXT    NOT NULL,
    require_approval INTEGER NOT NULL,
    created_by       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at       INTEGER NOT NULL,
    expires_at       INTEGER                        -- NULL = 不过期
  );
  CREATE INDEX project_invites_project ON project_invites(project_id);

  CREATE TABLE access_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT    NOT NULL,                    -- 邀请码给的角色，同意时主人可以改
    status     TEXT    NOT NULL,                    -- pending | approved | rejected
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    UNIQUE (project_id, user_id)
  );
  CREATE INDEX access_requests_project ON access_requests(project_id, status);

  ALTER TABLE project_versions ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
  `,
  `
  ALTER TABLE users ADD COLUMN email_verified_at INTEGER;       -- NULL = 还没验证

  ALTER TABLE sessions ADD COLUMN public_id TEXT;                -- 随机 16 位十六进制，和令牌无关
  UPDATE sessions SET public_id = lower(hex(randomblob(8)));
  CREATE UNIQUE INDEX sessions_public ON sessions(public_id);

  CREATE TABLE auth_tokens (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL,                    -- verify | reset
    token_hash TEXT    NOT NULL UNIQUE,             -- 令牌的 SHA-256，库里不存令牌本身
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  );
  CREATE INDEX auth_tokens_user ON auth_tokens(user_id, kind);
  `,
  `
  ALTER TABLE users ADD COLUMN disabled_at INTEGER;             -- NULL = 正常；有值 = 已停用

  ALTER TABLE contact_messages ADD COLUMN handled_at INTEGER;   -- NULL = 待处理
  ALTER TABLE contact_messages ADD COLUMN handled_by TEXT;      -- 处理人的邮箱（管理员账号以后被删也不丢）
  ALTER TABLE contact_messages ADD COLUMN note TEXT;

  CREATE TABLE admin_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id    INTEGER NOT NULL,                   -- 不设外键：管理员账号被删除后记录仍要保留
    admin_email TEXT    NOT NULL,
    action      TEXT    NOT NULL,
    target      TEXT    NOT NULL,
    detail      TEXT,                               -- JSON 文本
    created_at  INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE api_keys (
    id           TEXT    PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT    NOT NULL,
    key_prefix   TEXT    NOT NULL,
    key_hash     TEXT    NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at   INTEGER
  );
  CREATE INDEX api_keys_user ON api_keys(user_id, revoked_at);
  `,
  `
  CREATE TABLE vfx_workspace_files (
    id         TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT    REFERENCES projects(id) ON DELETE CASCADE,
    path       TEXT    NOT NULL,
    is_folder  INTEGER NOT NULL DEFAULT 0,
    name       TEXT    NOT NULL,
    content    TEXT    NOT NULL,
    revision   INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX vfx_workspace_files_personal_path ON vfx_workspace_files(user_id, path) WHERE project_id IS NULL;
  CREATE UNIQUE INDEX vfx_workspace_files_project_path ON vfx_workspace_files(project_id, path) WHERE project_id IS NOT NULL;
  CREATE INDEX vfx_workspace_files_user ON vfx_workspace_files(user_id, project_id);

  CREATE TABLE vfx_tenant_assets (
    id           TEXT    PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id   TEXT    REFERENCES projects(id) ON DELETE CASCADE,
    kind         TEXT    NOT NULL,
    slug         TEXT    NOT NULL,
    name         TEXT    NOT NULL,
    description  TEXT    NOT NULL DEFAULT '',
    payload      TEXT    NOT NULL,
    prev_payload TEXT,
    sketch_json  TEXT,
    meta_json    TEXT,
    verified     INTEGER NOT NULL DEFAULT 0,
    ai_job_id    TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX vfx_tenant_assets_personal_slug ON vfx_tenant_assets(user_id, kind, slug) WHERE project_id IS NULL;
  CREATE UNIQUE INDEX vfx_tenant_assets_project_slug ON vfx_tenant_assets(project_id, kind, slug) WHERE project_id IS NOT NULL;
  CREATE INDEX vfx_tenant_assets_user ON vfx_tenant_assets(user_id, project_id, kind);

  CREATE TABLE vfx_catalog_prefs (
    user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    hidden_json TEXT    NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  `,
  `
  ALTER TABLE vfx_tenant_assets ADD COLUMN prev_verified INTEGER NOT NULL DEFAULT 0;
  `,
  `
  CREATE TABLE email_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    kind TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX email_codes_lookup ON email_codes(email, kind, used_at, expires_at);
  `,
];

/** 写事务内的操作必须同步完成。 */
export function writeTransaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  if ((tables.size && !tables.has("community_schema")) || tables.has("beta_settings") || tables.has("release_events")
      || Number(db.prepare("PRAGMA user_version").get()?.user_version) > MIGRATIONS.length) {
    db.close();
    throw new Error("Expected a new or supported AssetClean Community database");
  }
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA cache_size = -64000");
  db.exec("PRAGMA temp_store = MEMORY");
  db.exec("PRAGMA mmap_size = 268435456");
  if (process.env.SQLITE_SYNCHRONOUS?.toUpperCase() === "NORMAL") {
    db.exec("PRAGMA synchronous = NORMAL");
  }
  const current = (db.prepare("PRAGMA user_version").get() as unknown as { user_version: number }).user_version;
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return db;
}
