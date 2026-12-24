import assert from "node:assert/strict";
import { request } from "node:http";
import { readdirSync, existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { blobPath } from "../src/blobs.ts";
import { download, projectBody as body, signUp, start, sha, upload, uploadFile, type Started } from "./helpers.ts";

let current: Started | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});

const DAY = 24 * 60 * 60 * 1000;
let clock = 1_700_000_000_000;

async function server(overrides: Parameters<typeof start>[0] = {}): Promise<Started> {
  clock = 1_700_000_000_000;
  current = await start(overrides, () => clock);
  return current;
}

/** 一个主人 + 他的一个云端项目 + 两个别的账号 */
async function setup(overrides: Parameters<typeof start>[0] = {}) {
  const s = await server(overrides);
  const owner = await signUp(s, "owner@studio.com");
  const alice = await signUp(s, "alice@studio.com");
  const bob = await signUp(s, "bob@studio.com");
  const file = await uploadFile(s, owner, "owner-png");
  const created = await s.call("POST", "/api/projects", body([file]), { cookie: owner });
  const id = created.body.project.id as string;
  const invite = async (role: "viewer" | "editor", extra: Record<string, unknown> = {}) => {
    const result = await s.call("POST", `/api/projects/${id}/invites`, { role, ...extra }, { cookie: owner });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.invite as { id: number; code: string; role: string; requireApproval: boolean; expiresAt: number | null };
  };
  const redeem = (cookie: string, code: string) => s.call("POST", "/api/invites/redeem", { code }, { cookie });
  /** 申请并让主人同意 */
  const join = async (cookie: string, role: "viewer" | "editor") => {
    const { code } = await invite(role);
    const applied = await redeem(cookie, code);
    assert.equal(applied.body.status, "pending");
    const requests = await s.call("GET", "/api/requests", undefined, { cookie: owner });
    const request = (requests.body.incoming as Array<{ id: number }>).at(0)!;
    assert.equal((await s.call("POST", `/api/requests/${request.id}/approve`, {}, { cookie: owner })).status, 200);
  };
  return { s, owner, alice, bob, file, id, invite, redeem, join };
}

describe("邀请码", () => {
  it("只有主人能建、能看、能撤销", async () => {
    const { s, owner, alice, id, invite } = await setup();
    const created = await invite("viewer");
    assert.match(created.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(created.requireApproval, true);

    const list = await s.call("GET", `/api/projects/${id}/invites`, undefined, { cookie: owner });
    assert.equal(list.body.invites.length, 1);

    assert.equal((await s.call("GET", `/api/projects/${id}/invites`, undefined, { cookie: alice })).status, 404);
    assert.equal((await s.call("POST", `/api/projects/${id}/invites`, { role: "editor" }, { cookie: alice })).status, 404);
    assert.equal((await s.call("DELETE", `/api/projects/${id}/invites/${created.id}`, undefined, { cookie: alice })).status, 404);

    assert.equal((await s.call("DELETE", `/api/projects/${id}/invites/${created.id}`, undefined, { cookie: owner })).status, 200);
    assert.equal((await s.call("GET", `/api/projects/${id}/invites`, undefined, { cookie: owner })).body.invites.length, 0);
  });

  it("校验角色、有效期；有效的邀请码最多 20 个", async () => {
    const { s, owner, id } = await setup();
    const post = (extra: Record<string, unknown>) => s.call("POST", `/api/projects/${id}/invites`, extra, { cookie: owner });
    assert.equal((await post({ role: "owner" })).status, 400);
    assert.equal((await post({ role: "editor", requireApproval: "yes" })).status, 400);
    assert.equal((await post({ role: "editor", expiresInDays: 0 })).status, 400);
    assert.equal((await post({ role: "editor", expiresInDays: 400 })).status, 400);
    for (let i = 0; i < 20; i++) assert.equal((await post({ role: "viewer" })).status, 201);
    assert.equal((await post({ role: "viewer" })).status, 409);
  });

  it("过期、被撤销、乱写的邀请码都不能用；格式不挑大小写和横线", async () => {
    const { s, alice, invite, redeem, owner, id } = await setup();
    const expiring = await invite("viewer", { expiresInDays: 1 });
    clock += 2 * DAY;
    assert.equal((await redeem(alice, expiring.code)).status, 404);

    const revoked = await invite("viewer");
    await s.call("DELETE", `/api/projects/${id}/invites/${revoked.id}`, undefined, { cookie: owner });
    assert.equal((await redeem(alice, revoked.code)).status, 404);

    assert.equal((await redeem(alice, "AAAA-AAAA")).status, 404);
    assert.equal((await redeem(alice, "短")).status, 400);
    assert.equal((await redeem(alice, "AB1O-0I1L")).status, 400);

    const ok = await invite("viewer");
    assert.equal((await redeem(alice, ` ${ok.code.toLowerCase().replace("-", " ")} `)).status, 200);
  });

  it("没登录不能用邀请码；尝试次数太多会被限制", async () => {
    const { s, alice, redeem } = await setup();
    assert.equal((await s.call("POST", "/api/invites/redeem", { code: "AAAA-AAAA" })).status, 401);
    for (let i = 0; i < 20; i++) assert.equal((await redeem(alice, "AAAA-AAAA")).status, 404);
    assert.equal((await redeem(alice, "AAAA-AAAA")).status, 429);
  });

  it("自己的项目不能申请；已经是成员再用邀请码提示一下", async () => {
    const { owner, alice, invite, redeem, join } = await setup();
    const { code } = await invite("viewer");
    assert.equal((await redeem(owner, code)).status, 409);
    await join(alice, "viewer");
    const again = await redeem(alice, code);
    assert.equal(again.status, 409);
    assert.match(again.body.error, /已经在这个项目里/);
  });
});

describe("访问申请", () => {
  it("需要同意的邀请码：先变成申请，主人同意后才成为成员", async () => {
    const { s, owner, alice, invite, redeem } = await setup();
    const { code } = await invite("editor");
    const applied = await redeem(alice, code);
    assert.deepEqual(applied.body, { status: "pending", projectName: "签到弹窗" });
    // 重复申请不会多出一条
    assert.equal((await redeem(alice, code)).body.status, "pending");

    const mine = await s.call("GET", "/api/requests", undefined, { cookie: alice });
    assert.deepEqual(mine.body.outgoing.map((r: { status: string; projectName: string }) => [r.status, r.projectName]), [["pending", "签到弹窗"]]);
    assert.equal((await s.call("GET", "/api/shared", undefined, { cookie: alice })).body.projects.length, 0);

    const incoming = (await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming as Array<{ id: number; role: string; requester: { name: string; email: string }; projectName: string }>;
    assert.equal(incoming.length, 1);
    assert.deepEqual([incoming[0]!.role, incoming[0]!.requester.name, incoming[0]!.requester.email, incoming[0]!.projectName], ["editor", "alice", "alice@studio.com", "签到弹窗"]);

    assert.equal((await s.call("POST", `/api/requests/${incoming[0]!.id}/approve`, {}, { cookie: owner })).status, 200);
    const shared = await s.call("GET", "/api/shared", undefined, { cookie: alice });
    assert.equal(shared.body.projects.length, 1);
    assert.equal(shared.body.projects[0].role, "editor");
    assert.equal(shared.body.projects[0].owner.name, "owner");
    assert.equal((await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming.length, 0);
  });

  it("同意时主人可以改权限", async () => {
    const { s, owner, alice, invite, redeem } = await setup();
    await redeem(alice, (await invite("editor")).code);
    const id = ((await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming as Array<{ id: number }>)[0]!.id;
    assert.equal((await s.call("POST", `/api/requests/${id}/approve`, { role: "owner" }, { cookie: owner })).status, 400);
    assert.equal((await s.call("POST", `/api/requests/${id}/approve`, { role: "viewer" }, { cookie: owner })).status, 200);
    assert.equal((await s.call("GET", "/api/shared", undefined, { cookie: alice })).body.projects[0].role, "viewer");
  });

  it("别人处理不了我项目的申请；处理过的不能再处理", async () => {
    const { s, owner, alice, bob, invite, redeem } = await setup();
    await redeem(alice, (await invite("viewer")).code);
    const id = ((await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming as Array<{ id: number }>)[0]!.id;
    assert.equal((await s.call("POST", `/api/requests/${id}/approve`, {}, { cookie: bob })).status, 404);
    assert.equal((await s.call("POST", `/api/requests/${id}/approve`, {}, { cookie: alice })).status, 404);
    assert.equal((await s.call("GET", "/api/requests", undefined, { cookie: bob })).body.incoming.length, 0);
    assert.equal((await s.call("POST", `/api/requests/${id}/reject`, {}, { cookie: owner })).status, 200);
    assert.equal((await s.call("POST", `/api/requests/${id}/approve`, {}, { cookie: owner })).status, 404);
  });

  it("被拒绝后 24 小时内不能再申请，之后可以", async () => {
    const { s, owner, alice, invite, redeem } = await setup();
    const { code } = await invite("viewer");
    await redeem(alice, code);
    const id = ((await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming as Array<{ id: number }>)[0]!.id;
    await s.call("POST", `/api/requests/${id}/reject`, {}, { cookie: owner });

    const mine = await s.call("GET", "/api/requests", undefined, { cookie: alice });
    assert.equal(mine.body.outgoing[0].status, "rejected");
    const blocked = await redeem(alice, code);
    assert.equal(blocked.status, 403);

    clock += 25 * 60 * 60 * 1000;
    assert.equal((await redeem(alice, code)).body.status, "pending");
    assert.equal((await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming.length, 1);
  });

  it("提交访问申请时给项目主人发邮件通知；无需审批或重复 pending 不重复发信", async () => {
    const { s, alice, bob, invite, redeem } = await setup({ publicUrl: "https://assetclean.example.com" });
    s.mail.sent.length = 0;
    const needApproval = await invite("editor");
    assert.equal((await redeem(alice, needApproval.code)).body.status, "pending");
    assert.equal(s.mail.sent.length, 1);
    assert.equal(s.mail.sent[0]!.to, "owner@studio.com");
    assert.match(s.mail.sent[0]!.subject, /签到弹窗/);
    assert.match(s.mail.sent[0]!.text, /alice@studio\.com/);
    assert.equal(s.mail.sent[0]!.links[0], "https://assetclean.example.com/workbench/requests");

    // 重复申请还是 pending，不重复发信
    assert.equal((await redeem(alice, needApproval.code)).body.status, "pending");
    assert.equal(s.mail.sent.length, 1);

    // 不需要同意的邀请码直接加入，不发申请邮件
    const direct = await invite("viewer", { requireApproval: false });
    assert.equal((await redeem(bob, direct.code)).body.status, "joined");
    assert.equal(s.mail.sent.length, 1);
  });

  it("不需要同意的邀请码：直接加入", async () => {
    const { s, alice, invite, redeem, id } = await setup();
    const { code } = await invite("viewer", { requireApproval: false });
    const joined = await redeem(alice, code);
    assert.deepEqual(joined.body, { status: "joined", projectId: id, projectName: "签到弹窗", role: "viewer" });
    assert.equal((await s.call("GET", "/api/shared", undefined, { cookie: alice })).body.projects.length, 1);
  });
});

describe("权限", () => {
  it("没关系的人读不到项目、版本、文件，也看不到成员", async () => {
    const { s, bob, id, file } = await setup();
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: bob })).status, 404);
    assert.equal((await s.call("GET", `/api/projects/${id}/summary`, undefined, { cookie: bob })).status, 404);
    assert.equal((await s.call("GET", `/api/projects/${id}/versions`, undefined, { cookie: bob })).status, 404);
    assert.equal((await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: bob })).status, 404);
    assert.equal((await download(s, bob, id, file.hash)).status, 404);
  });

  it("仅查看：能读、能下载文件；不能改、不能删、不能传文件、不能管理共享", async () => {
    const { s, owner, alice, id, file, join } = await setup();
    await join(alice, "viewer");

    const read = await s.call("GET", `/api/projects/${id}`, undefined, { cookie: alice });
    assert.equal(read.status, 200);
    assert.equal(read.body.role, "viewer");
    assert.equal(read.body.project.revision, 1);
    assert.equal((await download(s, alice, id, file.hash)).text, "owner-png");
    assert.equal((await s.call("GET", `/api/projects/${id}/versions`, undefined, { cookie: alice })).body.versions.length, 1);
    assert.equal((await s.call("GET", `/api/projects/${id}/summary`, undefined, { cookie: alice })).body.role, "viewer");

    const save = await s.call("PUT", `/api/projects/${id}`, { ...body([file], { doc: { project: { n: 2 } } }), baseRevision: 1 }, { cookie: alice });
    assert.equal(save.status, 403);
    assert.match(save.body.error, /只有查看权限/);
    assert.equal((await s.call("DELETE", `/api/projects/${id}`, undefined, { cookie: alice })).status, 403);
    assert.equal((await upload(s, alice, Buffer.from("x"), undefined, "application/octet-stream", id)).status, 403);
    assert.equal((await s.call("POST", "/api/blobs/check", { hashes: [], projectId: id }, { cookie: alice })).status, 403);
    assert.equal((await s.call("POST", `/api/projects/${id}/invites`, { role: "viewer" }, { cookie: alice })).status, 403);
    assert.equal((await s.call("PUT", `/api/projects/${id}/members/2`, { role: "editor" }, { cookie: alice })).status, 403);
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: owner })).body.doc.project.n, 1);
  });

  it("可编辑：能保存（要带版本号）、能往项目里传文件；文件和空间算主人的；不能删项目", async () => {
    const { s, owner, alice, id, file, join } = await setup();
    await join(alice, "editor");

    const added = await uploadFile(s, alice, "alice-png", id);
    assert.ok(existsSync(blobPath(s.blobDir, 1, added.hash)), "文件应该在主人的目录里");
    assert.ok(!existsSync(blobPath(s.blobDir, 2, added.hash)), "不应该在编辑者自己的目录里");
    assert.equal((await s.call("GET", "/api/projects", undefined, { cookie: alice })).body.usage.used, 0);
    assert.equal((await s.call("GET", "/api/projects", undefined, { cookie: owner })).body.usage.used, file.size + added.size);

    const saved = await s.call("PUT", `/api/projects/${id}`, { ...body([file, added], { doc: { project: { n: 2 } } }), baseRevision: 1, snapshot: "force" }, { cookie: alice });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.project.revision, 2);
    assert.equal((await download(s, owner, id, added.hash)).text, "alice-png");

    const stale = await s.call("PUT", `/api/projects/${id}`, { ...body([file], { doc: { project: { n: 3 } } }), baseRevision: 1 }, { cookie: alice });
    assert.equal(stale.status, 409);
    assert.equal((await s.call("DELETE", `/api/projects/${id}`, undefined, { cookie: alice })).status, 403);

    const versions = (await s.call("GET", `/api/projects/${id}/versions`, undefined, { cookie: owner })).body.versions as Array<{ label: string; author: string | null }>;
    assert.deepEqual(versions.map((v) => [v.label, v.author]), [["手动保存", "alice"], ["首次上传", "owner"]]);
  });

  it("可编辑的人不能用别人的文件，空间不够时提示是主人的空间", async () => {
    const { s, alice, bob, id, join } = await setup({ maxBlobBytes: 100, userQuotaBytes: 30 });
    await join(alice, "editor");
    const bobFile = await uploadFile(s, bob, "bob-only");
    const steal = await s.call("PUT", `/api/projects/${id}`, { ...body([bobFile]), baseRevision: 1 }, { cookie: alice });
    assert.equal(steal.status, 400);
    assert.equal(steal.body.code, "missing-files");

    const over = await upload(s, alice, Buffer.alloc(40, 1), undefined, "application/octet-stream", id);
    assert.equal(over.status, 413);
    assert.match(over.body.error, /项目主人的云端空间/);
  });

  it("成员列表：主人看得到邮箱，成员只看得到名字", async () => {
    const { s, owner, alice, bob, id, join } = await setup();
    await join(alice, "editor");
    await join(bob, "viewer");
    const asOwner = (await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: owner })).body;
    assert.equal(asOwner.role, "owner");
    assert.deepEqual(asOwner.owner, { name: "owner", email: "owner@studio.com" });
    assert.deepEqual(asOwner.members.map((m: { name: string; email: string; role: string }) => [m.name, m.email, m.role]), [["alice", "alice@studio.com", "editor"], ["bob", "bob@studio.com", "viewer"]]);

    const asMember = (await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: alice })).body;
    assert.equal(asMember.role, "editor");
    assert.deepEqual(asMember.owner, { name: "owner" });
    assert.ok(asMember.members.every((m: Record<string, unknown>) => !("email" in m)));
  });
});

describe("管理成员", () => {
  it("主人可以改权限、移除成员；被移除的人立刻失去访问", async () => {
    const { s, owner, alice, id, file, join } = await setup();
    await join(alice, "editor");
    const aliceId = ((await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: owner })).body.members as Array<{ userId: number }>)[0]!.userId;

    assert.equal((await s.call("PUT", `/api/projects/${id}/members/${aliceId}`, { role: "viewer" }, { cookie: owner })).status, 200);
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: alice })).body.role, "viewer");
    assert.equal((await s.call("PUT", `/api/projects/${id}/members/${aliceId}`, { role: "boss" }, { cookie: owner })).status, 400);
    assert.equal((await s.call("PUT", `/api/projects/${id}/members/999`, { role: "viewer" }, { cookie: owner })).status, 404);

    assert.equal((await s.call("DELETE", `/api/projects/${id}/members/${aliceId}`, undefined, { cookie: owner })).status, 200);
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: alice })).status, 404);
    assert.equal((await download(s, alice, id, file.hash)).status, 404);
    assert.equal((await s.call("GET", "/api/shared", undefined, { cookie: alice })).body.projects.length, 0);
  });

  it("成员可以自己退出，但不能移除别人；主人不能退出", async () => {
    const { s, owner, alice, bob, id, join } = await setup();
    await join(alice, "editor");
    await join(bob, "viewer");
    const members = (await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: owner })).body.members as Array<{ userId: number; name: string }>;
    const aliceId = members.find((m) => m.name === "alice")!.userId;
    const bobId = members.find((m) => m.name === "bob")!.userId;

    assert.equal((await s.call("DELETE", `/api/projects/${id}/members/${bobId}`, undefined, { cookie: alice })).status, 403);
    assert.equal((await s.call("DELETE", `/api/projects/${id}/members/${aliceId}`, undefined, { cookie: alice })).status, 200);
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: alice })).status, 404);
    assert.equal((await s.call("DELETE", `/api/projects/${id}/members/1`, undefined, { cookie: owner })).status, 400);
  });

  it("被移除的人要重新申请，之前的申请记录不会让他直接回来", async () => {
    const { s, owner, alice, id, invite, redeem, join } = await setup();
    await join(alice, "viewer");
    const aliceId = ((await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: owner })).body.members as Array<{ userId: number }>)[0]!.userId;
    await s.call("DELETE", `/api/projects/${id}/members/${aliceId}`, undefined, { cookie: owner });

    const { code } = await invite("viewer");
    assert.equal((await redeem(alice, code)).body.status, "pending");
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: alice })).status, 404);
  });

  it("项目被删，成员、邀请码、申请一起清掉", async () => {
    const { s, owner, alice, bob, id, invite, redeem, join } = await setup();
    await join(alice, "viewer");
    await redeem(bob, (await invite("viewer")).code);
    assert.equal((await s.call("DELETE", `/api/projects/${id}`, undefined, { cookie: owner })).status, 200);
    assert.equal((await s.call("GET", "/api/shared", undefined, { cookie: alice })).body.projects.length, 0);
    assert.equal((await s.call("GET", "/api/requests", undefined, { cookie: owner })).body.incoming.length, 0);
    for (const table of ["project_members", "project_invites", "access_requests"]) assert.equal((s.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table);
  });

  it("共享项目里的文件：主人删项目后，成员传的文件也一起释放", async () => {
    const { s, owner, alice, id, file, join } = await setup();
    await join(alice, "editor");
    const added = await uploadFile(s, alice, "alice-png", id);
    await s.call("PUT", `/api/projects/${id}`, { ...body([file, added], { doc: { project: { n: 2 } } }), baseRevision: 1 }, { cookie: alice });
    await s.call("DELETE", `/api/projects/${id}`, undefined, { cookie: owner });
    assert.equal((s.app.db.prepare("SELECT COUNT(*) AS n FROM blobs").get() as { n: number }).n, 0);
    assert.ok(!existsSync(blobPath(s.blobDir, 1, added.hash)));
  });
});

it("协作者上传中被移除时，取消提交并释放临时资源", async () => {
  const { s, owner, alice, id, join } = await setup();
  await join(alice, "editor");
  const members = await s.call("GET", `/api/projects/${id}/members`, undefined, { cookie: owner });
  const member = members.body.members[0].userId;
  const data = Buffer.from("shared-asset");
  const hash = sha(data);
  const req = request(s.base + "/api/blobs/" + hash + "?project=" + id, {
    method: "PUT", headers: { cookie: alice, "Content-Type": "application/octet-stream", "Content-Length": data.length },
  });
  const result = new Promise<number | undefined>((resolve, reject) => {
    req.on("response", res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
  });
  const writing = () => readdirSync(s.blobDir, { recursive: true }).some(name => String(name).includes(hash) && String(name).endsWith(".tmp"));
  try {
    req.write(data.subarray(0, 1));
    for (let i = 0; i < 100 && !writing(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(writing());
    assert.equal((await s.call("DELETE", `/api/projects/${id}/members/${member}`, undefined, { cookie: owner })).status, 200);
  } finally {
    req.end(data.subarray(1));
  }
  assert.equal(await result, 404);
  assert.equal(writing(), false);
  assert.equal(s.app.db.prepare("SELECT count(*) AS n FROM blobs WHERE hash = ?").get(hash)?.n, 0);
});

it("共享 Cookie 换账号后拒绝原标签页的项目与素材请求", async () => {
  const { s, alice, file, id, join } = await setup();
  await join(alice, "editor");
  const options = { cookie: alice, headers: { "X-Expected-Account": "1" } };
  for (const [method, path] of [["POST", "/api/blobs/check"], ["PUT", "/api/blobs/" + file.hash], ["POST", "/api/projects"], ["PUT", "/api/projects/" + id]] as const) {
    const result = await s.call(method, path, {}, options);
    assert.equal(result.status, 403);
    assert.equal(result.body.code, "account_changed");
  }
});

it("旧页面不能替另一个账号加入项目、留言或退出会话，当前用户仍可主动加入", async () => {
  const { s, alice, bob, invite, redeem, id, file } = await setup();
  const { code } = await invite("viewer", { requireApproval: false });
  const user = (await s.call("GET", "/api/auth/me", undefined, { cookie: alice })).body.user;
  const switched = { cookie: bob, headers: { "X-Expected-Account": String(user.id) } };
  const denied = [
    await s.call("POST", "/api/invites/redeem", { code }, switched),
    await s.call("GET", "/api/requests", undefined, switched),
    await s.call("GET", "/api/shared", undefined, switched),
    await s.call("GET", `/api/projects/${id}/files/${file.hash}`, undefined, switched),
    await s.call("POST", "/api/contact", { message: "意见反馈", topic: "general" }, switched),
    await s.call("POST", "/api/auth/logout", {}, switched),
  ];
  for (const response of denied) {
    assert.equal(response.status, 403);
    assert.equal(response.body.code, "account_changed");
  }
  assert.deepEqual((await s.call("GET", "/api/shared", undefined, { cookie: bob })).body.projects, []);
  assert.equal((await redeem(bob, code)).status, 200);
  assert.equal((await s.call("GET", "/api/shared", undefined, { cookie: bob })).body.projects[0].project.id, id);
});
