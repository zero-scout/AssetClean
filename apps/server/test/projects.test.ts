import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { blobPath } from "../src/blobs.ts";
import { download, projectBody as body, sha, signUp, start, upload, uploadFile, type Started } from "./helpers.ts";

let current: Started | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});

const HOUR = 60 * 60 * 1000;
let clock = 1_700_000_000_000;

async function server(overrides: Parameters<typeof start>[0] = {}): Promise<Started> {
  clock = 1_700_000_000_000;
  current = await start(overrides, () => clock);
  return current;
}

describe("文件上传", () => {
  it("没登录不能传、不能查", async () => {
    const s = await server();
    assert.equal((await upload(s, undefined, Buffer.from("x"))).status, 401);
    assert.equal((await s.call("POST", "/api/blobs/check", { hashes: [] })).status, 401);
    assert.equal((await s.call("GET", "/api/projects")).status, 401);
  });

  it("按内容哈希上传；已有的不重复存；校验值对不上就拒绝", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const data = Buffer.from("a-png-would-be-here");
    const hash = sha(data);

    const before = await s.call("POST", "/api/blobs/check", { hashes: [hash, hash] }, { cookie });
    assert.deepEqual(before.body.missing, [hash]);

    assert.deepEqual(await upload(s, cookie, data), { status: 200, body: { ok: true, size: data.length } });
    const again = await upload(s, cookie, data);
    assert.equal(again.body.existed, true);
    assert.ok(existsSync(blobPath(s.blobDir, 1, hash)));

    const after = await s.call("POST", "/api/blobs/check", { hashes: [hash] }, { cookie });
    assert.deepEqual(after.body.missing, []);
    assert.equal(after.body.usage.used, data.length);

    const wrong = await upload(s, cookie, Buffer.from("different content"), sha("what the client claimed"));
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /校验值对不上/);
  });

  it("只收 octet-stream", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    assert.equal((await upload(s, cookie, Buffer.from("x"), undefined, "image/png")).status, 415);
  });

  it("单个文件超过上限返回 413", async () => {
    const s = await server({ maxBlobBytes: 100 });
    const cookie = await signUp(s, "a@studio.com");
    const result = await upload(s, cookie, Buffer.alloc(101, 1));
    assert.equal(result.status, 413);
    assert.equal(result.body.code, "too-large");
  });

  it("超过账号空间返回 413，别的账号不受影响", async () => {
    const s = await server({ maxBlobBytes: 100, userQuotaBytes: 150 });
    const a = await signUp(s, "a@studio.com");
    const b = await signUp(s, "b@studio.com");
    assert.equal((await upload(s, a, Buffer.alloc(100, 1))).status, 200);
    const over = await upload(s, a, Buffer.alloc(100, 2));
    assert.equal(over.status, 413);
    assert.equal(over.body.code, "quota");
    assert.equal((await upload(s, b, Buffer.alloc(100, 2))).status, 200);
  });

  it("已知长度的文件超过剩余配额时，客户端完整收到 413，后续小文件仍可上传", async () => {
    const mb = 1024 * 1024;
    const s = await server({ maxBlobBytes: 10 * mb, userQuotaBytes: 3 * mb, betaMode: true });
    const cookie = await signUp(s, "large-upload@example.test");
    const data = Buffer.alloc(4 * mb, 7);
    const hash = sha(data);
    const result = await fetch(s.base + "/api/blobs/" + hash, {
      method: "PUT", headers: { Cookie: cookie, "Content-Type": "application/octet-stream" }, body: data,
    });
    assert.equal(result.status, 413);
    assert.deepEqual(await result.json(), { code: "quota", error: "云端空间不足，请释放空间后重试。" });
    assert.notEqual(result.headers.get("connection"), "close");
    assert.equal(existsSync(blobPath(s.blobDir, 1, hash)), false);
    assert.equal((await upload(s, cookie, Buffer.alloc(3 * mb, 1))).status, 200);
  });

  it("没写 Content-Length 的超大请求也能收到 413，不是连接重置", async () => {
    const s = await server({ maxBlobBytes: 100 });
    const cookie = await signUp(s, "a@studio.com");
    const data = Buffer.alloc(500, 7);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: s.address.port, method: "PUT", path: `/api/blobs/${sha(data)}`, headers: { "Content-Type": "application/octet-stream", Cookie: cookie, "Transfer-Encoding": "chunked" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.write(data);
      req.end();
    });
    assert.equal(status, 413);
  });

  it("传到一半失败不会留下文件", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const data = Buffer.from("abc");
    await upload(s, cookie, data, sha("other"));
    assert.equal((await s.call("POST", "/api/blobs/check", { hashes: [sha(data), sha("other")] }, { cookie })).body.missing.length, 2);
    const leftovers = readdirSync(join(s.blobDir, "1"), { recursive: true }).filter((name) => String(name).endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
  });
});

describe("云端项目", () => {
  it("创建、列出、读取", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const file = await uploadFile(s, cookie, "png-1");

    const created = await s.call("POST", "/api/projects", body([file]), { cookie });
    assert.equal(created.status, 201);
    const project = created.body.project;
    assert.match(project.id, /^pr_[\w-]{16}$/);
    assert.equal(project.revision, 1);
    assert.equal(project.nodeCount, 5);
    assert.equal(project.thumbnail, file.hash);

    const list = await s.call("GET", "/api/projects", undefined, { cookie });
    assert.equal(list.body.projects.length, 1);
    assert.equal(list.body.usage.used, file.size);
    assert.equal(list.body.usage.quota, 4 * 1024 * 1024);

    const read = await s.call("GET", `/api/projects/${project.id}`, undefined, { cookie });
    assert.deepEqual(read.body.files, [file]);
    assert.equal(read.body.doc.project.name, "签到弹窗");
  });

  it("引用了没上传的文件就拒绝，并告诉客户端缺哪些", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const ghost = { hash: sha("never uploaded"), size: 14 };
    const result = await s.call("POST", "/api/projects", body([ghost]), { cookie });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "missing-files");
    assert.deepEqual(result.body.missing, [ghost.hash]);
  });

  it("校验项目内容", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const file = await uploadFile(s, cookie, "png-1");
    const post = (extra: Record<string, unknown>) => s.call("POST", "/api/projects", body([file], extra), { cookie });
    assert.equal((await post({ name: "" })).status, 400);
    assert.equal((await post({ name: "x".repeat(121) })).status, 400);
    assert.equal((await post({ meta: { width: 0, height: 720, nodeCount: 1, source: "psd" } })).status, 400);
    assert.equal((await post({ meta: { width: 10, height: 10, nodeCount: 1, source: "word" } })).status, 400);
    assert.equal((await post({ doc: [] })).status, 400);
    assert.equal((await post({ thumbnail: sha("not in files") })).status, 400);
    assert.equal((await post({ files: [{ hash: "xyz", size: 1 }] })).status, 400);
    assert.equal((await post({ doc: { big: "x".repeat(5 * 1024 * 1024) } })).status, 413);
  });

  it("保存：版本号对得上才能写，对不上返回 409 和最新版本号", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const file = await uploadFile(s, cookie, "png-1");
    const id = (await s.call("POST", "/api/projects", body([file]), { cookie })).body.project.id as string;

    const saved = await s.call("PUT", `/api/projects/${id}`, { ...body([file], { name: "改名后", doc: { project: { n: 2 } } }), baseRevision: 1 }, { cookie });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.project.revision, 2);
    assert.equal(saved.body.project.name, "改名后");

    const stale = await s.call("PUT", `/api/projects/${id}`, { ...body([file], { doc: { project: { n: 3 } } }), baseRevision: 1 }, { cookie });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "conflict");
    assert.equal(stale.body.revision, 2);
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie })).body.doc.project.n, 2);
  });

  it("别的账号看不到、改不了、删不了，也不能引用别人的文件", async () => {
    const s = await server();
    const a = await signUp(s, "a@studio.com");
    const b = await signUp(s, "b@studio.com");
    const file = await uploadFile(s, a, "secret-png");
    const id = (await s.call("POST", "/api/projects", body([file]), { cookie: a })).body.project.id as string;

    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie: b })).status, 404);
    assert.equal((await s.call("PUT", `/api/projects/${id}`, { ...body([file]), baseRevision: 1 }, { cookie: b })).status, 404);
    assert.equal((await s.call("DELETE", `/api/projects/${id}`, undefined, { cookie: b })).status, 404);
    assert.equal((await s.call("GET", "/api/projects", undefined, { cookie: b })).body.projects.length, 0);
    assert.equal((await download(s, b, id, file.hash)).status, 404);
    // b 没上传过这个文件，所以也不能在自己的项目里引用它
    const steal = await s.call("POST", "/api/projects", body([file]), { cookie: b });
    assert.equal(steal.status, 400);
    assert.equal(steal.body.code, "missing-files");
    // b 查询时，这个文件对 b 来说是“没有”，不会泄露 a 有没有
    assert.deepEqual((await s.call("POST", "/api/blobs/check", { hashes: [file.hash] }, { cookie: b })).body.missing, [file.hash]);
  });

  it("下载文件：只有主人、只能下载项目用到的文件", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const used = await uploadFile(s, cookie, "used-png");
    const stray = await uploadFile(s, cookie, "uploaded-but-unused");
    const id = (await s.call("POST", "/api/projects", body([used]), { cookie })).body.project.id as string;

    const ok = await download(s, cookie, id, used.hash);
    assert.equal(ok.status, 200);
    assert.equal(ok.text, "used-png");
    assert.equal(ok.headers.get("content-type"), "application/octet-stream");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await download(s, cookie, id, stray.hash)).status, 404);
    assert.equal((await download(s, undefined, id, used.hash)).status, 401);
  });

  it("删除项目", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const file = await uploadFile(s, cookie, "png-1");
    const id = (await s.call("POST", "/api/projects", body([file]), { cookie })).body.project.id as string;
    assert.equal((await s.call("DELETE", `/api/projects/${id}`, undefined, { cookie })).status, 200);
    assert.equal((await s.call("GET", `/api/projects/${id}`, undefined, { cookie })).status, 404);
    assert.equal((await s.call("GET", "/api/projects", undefined, { cookie })).body.projects.length, 0);
  });

  it("删项目时它独占的文件立刻删掉，别的项目还在用的不删", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const shared = await uploadFile(s, cookie, "shared");
    const onlyA = await uploadFile(s, cookie, "only-a");
    const a = (await s.call("POST", "/api/projects", body([shared, onlyA]), { cookie })).body.project.id as string;
    const b = (await s.call("POST", "/api/projects", body([shared], { doc: { project: { n: 2 } } }), { cookie })).body.project.id as string;
    await s.call("DELETE", `/api/projects/${a}`, undefined, { cookie });
    const left = (s.app.db.prepare("SELECT hash FROM blobs").all() as Array<{ hash: string }>).map((row) => row.hash);
    assert.deepEqual(left, [shared.hash]);
    assert.ok(!existsSync(blobPath(s.blobDir, 1, onlyA.hash)));
    assert.equal((await download(s, cookie, b, shared.hash)).text, "shared");
    assert.equal((await s.call("GET", "/api/projects", undefined, { cookie })).body.usage.used, shared.size);
  });

  it("没人用的文件在宽限期之后被清理，还在用的不会", async () => {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const keep = await uploadFile(s, cookie, "keep");
    const drop = await uploadFile(s, cookie, "drop");
    const stray = await uploadFile(s, cookie, "stray");
    const keepId = (await s.call("POST", "/api/projects", body([keep]), { cookie })).body.project.id as string;
    const dropId = (await s.call("POST", "/api/projects", body([drop], { doc: { project: { n: 9 } } }), { cookie })).body.project.id as string;

    // 删项目会立刻删掉它独占的文件；上传了但没人用的文件要等宽限期
    await s.call("DELETE", `/api/projects/${dropId}`, undefined, { cookie });
    assert.equal((s.app.db.prepare("SELECT COUNT(*) AS n FROM blobs").get() as { n: number }).n, 2);

    clock += 2 * HOUR;
    const saved = await s.call("PUT", `/api/projects/${keepId}`, { ...body([keep], { doc: { project: { n: 2 } } }), baseRevision: 1 }, { cookie });
    assert.equal(saved.status, 200);
    const left = (s.app.db.prepare("SELECT hash FROM blobs").all() as Array<{ hash: string }>).map((row) => row.hash);
    assert.deepEqual(left, [keep.hash]);
    assert.ok(stray.hash && drop.hash);
    assert.equal((await download(s, cookie, keepId, keep.hash)).text, "keep");
  });
});

describe("历史版本", () => {
  async function setup() {
    const s = await server();
    const cookie = await signUp(s, "a@studio.com");
    const file = await uploadFile(s, cookie, "png-1");
    const id = (await s.call("POST", "/api/projects", body([file]), { cookie })).body.project.id as string;
    let revision = 1;
    const save = async (n: number, snapshot: "auto" | "force" = "auto", files = [file]) => {
      const result = await s.call("PUT", `/api/projects/${id}`, { ...body(files, { doc: { project: { n } } }), baseRevision: revision, snapshot }, { cookie });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      revision = result.body.project.revision;
      return result.body.project;
    };
    const versions = async () => (await s.call("GET", `/api/projects/${id}/versions`, undefined, { cookie })).body.versions as Array<{ id: number; label: string }>;
    return { s, cookie, file, id, save, versions, revision: () => revision };
  }

  it("创建时留第一版；自动保存 5 分钟内不再留，过了才留；内容没变不留", async () => {
    const { save, versions } = await setup();
    assert.deepEqual((await versions()).map((v) => v.label), ["首次上传"]);

    clock += 60_000;
    await save(2);
    assert.equal((await versions()).length, 1);

    clock += 5 * 60_000;
    await save(3);
    assert.deepEqual((await versions()).map((v) => v.label), ["自动保存", "首次上传"]);

    clock += 10 * 60_000;
    await save(3);
    assert.equal((await versions()).length, 2);
  });

  it("手动保存一定留，内容没变则不重复留", async () => {
    const { save, versions } = await setup();
    await save(2, "force");
    assert.deepEqual((await versions()).map((v) => v.label), ["手动保存", "首次上传"]);
    await save(2, "force");
    assert.equal((await versions()).length, 2);
  });

  it("最多留 30 个，旧的被删掉", async () => {
    const { save, versions } = await setup();
    for (let n = 2; n <= 40; n++) await save(n, "force");
    const list = await versions();
    assert.equal(list.length, 30);
    assert.equal(list[0]!.label, "手动保存");
  });

  it("读取某一版，别的项目的版本号读不到", async () => {
    const { s, cookie, id, save, versions } = await setup();
    await save(2, "force");
    const list = await versions();
    const old = await s.call("GET", `/api/projects/${id}/versions/${list[1]!.id}`, undefined, { cookie });
    assert.equal(old.body.doc.project.n, 1);
    assert.equal((await s.call("GET", `/api/projects/${id}/versions/999999`, undefined, { cookie })).status, 404);
  });

  it("历史版本用到的文件在版本被删掉之前一直能下载", async () => {
    const { s, cookie, id, save, versions } = await setup();
    const second = await uploadFile(s, cookie, "png-2");
    await save(2, "force", [second]);
    const first = (await versions())[1]!;
    const old = await s.call("GET", `/api/projects/${id}/versions/${first.id}`, undefined, { cookie });
    const oldHash = old.body.files[0].hash as string;
    assert.equal((await download(s, cookie, id, oldHash)).text, "png-1");

    for (let n = 3; n <= 40; n++) await save(n, "force", [second]);
    // 最早那几版被挤掉以后，只有它们用过的文件马上被删掉
    assert.equal((await download(s, cookie, id, oldHash)).status, 404);
    assert.equal((await s.call("GET", "/api/projects", undefined, { cookie })).body.usage.used, "png-2".length);
  });
});
