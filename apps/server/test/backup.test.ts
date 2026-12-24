import { loadConfig } from "../src/config.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { checkBackupHealth, listBackups, restoreBackup, runBackup, verifyBackup } from "../src/backup.ts";
import { openDatabase } from "../src/db.ts";

let root: string;
let dbFile: string;
let blobDir: string;
let db: DatabaseSync;

const sha = (data: string) => createHash("sha256").update(data).digest("hex");
function putBlob(userId: number, data: string): string {
  const hash = sha(data);
  const path = join(blobDir, String(userId), hash.slice(0, 2), hash);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  return hash;
}
const at = (n: number) => () => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
const count = (file: string, table: string) => {
  const d = new DatabaseSync(file, { readOnly: true });
  try {
    return Number((d.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  } finally {
    d.close();
  }
};

before(() => {
  root = mkdtempSync(join(tmpdir(), "assetclean-backup-"));
  dbFile = join(root, "data", "community.db");
  blobDir = join(root, "data", "blobs");
  mkdirSync(dirname(dbFile), { recursive: true });
  db = openDatabase(dbFile); // WAL 模式，保持打开，模拟运行中的服务
  db.prepare("INSERT INTO waitlist (email, topic, created_at) VALUES (?, ?, ?)").run("a@example.com", "x", 1);
});
after(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe("备份", () => {
  it("对运行中的库做快照，能打开且数据一致", async () => {
    const target = join(root, "out1");
    const result = await runBackup({ dbFile, blobDir, target, now: at(0) });
    assert.equal(count(join(result.dir, "community.db"), "waitlist"), 1);
    assert.equal(result.manifest.blobs.count, 0);
    // 备份之后库里再写入，不影响已有快照
    db.prepare("INSERT INTO waitlist (email, topic, created_at) VALUES (?, ?, ?)").run("b@example.com", "x", 2);
    assert.equal(count(join(result.dir, "community.db"), "waitlist"), 1);
    const check = await verifyBackup(result.dir);
    assert.deepEqual(check.problems, []);
    assert.equal(check.ok, true);
  });

  it("文件按内容增量复制，已有的不重复拷", async () => {
    const target = join(root, "out2");
    const h1 = putBlob(1, "第一张图");
    const h2 = putBlob(2, "第二张图");
    writeFileSync(join(blobDir, "1", "ignored.tmp"), "上传中");
    const first = await runBackup({ dbFile, blobDir, target, now: at(1) });
    assert.deepEqual([first.manifest.blobs.copied, first.manifest.blobs.reused, first.manifest.blobs.count], [2, 0, 2]);
    const h3 = putBlob(1, "第三张图");
    const second = await runBackup({ dbFile, blobDir, target, now: at(2) });
    assert.deepEqual([second.manifest.blobs.copied, second.manifest.blobs.reused, second.manifest.blobs.count], [1, 2, 3]);
    for (const [user, hash] of [[1, h1], [2, h2], [1, h3]] as const) {
      assert.ok(existsSync(join(target, "blobs", String(user), hash.slice(0, 2), hash)));
    }
    assert.equal((await verifyBackup(second.dir)).ok, true);
  });

  it("只保留最近 N 份，并清掉不再被引用的文件", async () => {
    const target = join(root, "out3");
    const gone = putBlob(3, "会被删除的图");
    await runBackup({ dbFile, blobDir, target, keep: 2, now: at(10) });
    rmSync(join(blobDir, "3", gone.slice(0, 2), gone));
    await runBackup({ dbFile, blobDir, target, keep: 2, now: at(11) });
    assert.ok(existsSync(join(target, "blobs", "3", gone.slice(0, 2), gone)), "还有备份引用它");
    const last = await runBackup({ dbFile, blobDir, target, keep: 2, now: at(12) });
    assert.equal(listBackups(target).length, 2);
    assert.equal(last.removed.length, 1);
    assert.equal(last.prunedFiles >= 1, true);
    assert.ok(!existsSync(join(target, "blobs", "3", gone.slice(0, 2), gone)));
    await assert.rejects(runBackup({ dbFile, blobDir, target, keep: 0 }), /不小于 1/);
  });

  it("目标目录不存在：上一级存在就创建最后一级，上一级不存在就报错", async () => {
    const created = join(root, "new-target");
    await runBackup({ dbFile, blobDir, target: created, now: at(20) });
    assert.equal(listBackups(created).length, 1);
    const missing = join(root, "no-such-mount", "backups");
    await assert.rejects(runBackup({ dbFile, blobDir, target: missing, now: at(21) }), /上一级不存在/);
    assert.ok(!existsSync(join(root, "no-such-mount")));
    await assert.rejects(runBackup({ dbFile, blobDir, target: join(root, "data", "blobs", "inner"), now: at(22) }), /不能放在数据目录/);
  });

  it("失败时不留下半成品", async () => {
    await assert.rejects(runBackup({ dbFile: join(root, "none.db"), blobDir, target: join(root, "out2"), now: at(30) }), /找不到数据库/);
    assert.ok(!listBackups(join(root, "out2")).some((n) => n.endsWith(".partial")));
  });
});

describe("校验与恢复", () => {
  it("校验能发现损坏的文件和缺失的文件", async () => {
    const target = join(root, "out4");
    const hash = putBlob(4, "要损坏的图");
    const { dir } = await runBackup({ dbFile, blobDir, target, now: at(40) });
    const pooled = join(target, "blobs", "4", hash.slice(0, 2), hash);
    writeFileSync(pooled, "要损坏的垃");
    const bad = await verifyBackup(dir);
    assert.equal(bad.ok, false);
    rmSync(pooled);
    assert.match((await verifyBackup(dir)).problems.join("\n"), /缺少文件/);
    writeFileSync(join(dir, "community.db"), "not a database");
    assert.match((await verifyBackup(dir)).problems.join("\n"), /数据库/);
    assert.equal((await verifyBackup(join(root, "nothing"))).ok, false);
  });

  it("恢复到空目录得到可用的库和文件，非空目录拒绝", async () => {
    const target = join(root, "out5");
    const hash = putBlob(5, "恢复用的图");
    const { dir } = await runBackup({ dbFile, blobDir, target, now: at(50) });
    const dataDir = join(root, "restored");
    const { files } = await restoreBackup(dir, dataDir);
    assert.ok(files >= 1);
    assert.equal(readFileSync(join(dataDir, "blobs", "5", hash.slice(0, 2), hash), "utf8"), "恢复用的图");
    const reopened = openDatabase(loadConfig({DATA_DIR:dataDir}).dbFile);
    assert.equal(Number((reopened.prepare("SELECT COUNT(*) AS n FROM waitlist").get() as { n: number }).n >= 1), 1);
    reopened.close();
    await assert.rejects(restoreBackup(dir, dataDir), /已有数据库/);
  });
});

it("告警检查主副本、超龄、数据库摘要及等长文件损坏，重备份可修复文件池", async () => {
  const target = join(root, "health");
  const replica = join(root, "replica");
  const hash = putBlob(1, "probe");
  const now = at(3)().getTime();
  await assert.rejects(checkBackupHealth(target), /没有已完成/);
  const first = await runBackup({ dbFile, blobDir, target, now: at(3) });
  await assert.rejects(checkBackupHealth(target, replica, now), /不完整/);
  symlinkSync(target, join(root, "alias"), "junction");
  await assert.rejects(checkBackupHealth(target, join(root, "alias"), now), /指向主备份/);
  cpSync(target, replica, { recursive: true });
  if (process.platform !== "win32") {
    // Node 22 的 cpSync 可能按 umask 新建目录，不能假设副本保留了源目录的模式。
    const checked = [replica, join(replica, "blobs"), join(replica, "20260101-000003-000")];
    for (const path of checked) chmodSync(path, 0o700);
    for (const path of checked) {
      chmodSync(path, 0o750);
      await assert.rejects(checkBackupHealth(target, replica, now), /权限过宽/);
      chmodSync(path, 0o700);
    }
  }
  assert.equal(await checkBackupHealth(target, replica, now), "20260101-000003-000");
  await assert.rejects(checkBackupHealth(target, replica, now + 27 * 3600_000), /26 小时/);
  const changed = new DatabaseSync(join(replica, "20260101-000003-000", "community.db"));
  changed.exec("PRAGMA user_version=123");
  changed.close();
  await assert.rejects(checkBackupHealth(target, replica, now), /损坏/);
  writeFileSync(join(target, "blobs", "1", hash.slice(0, 2), hash), "other");
  assert.equal((await verifyBackup(first.dir)).ok, false);
  await runBackup({ dbFile, blobDir, target, now: at(4) });
  assert.equal((await verifyBackup(first.dir)).ok, true);
});
