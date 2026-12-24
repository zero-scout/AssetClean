import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.ts";
import { loadConfig } from "../src/config.ts";
import { projectBody, signUp, start } from "./helpers.ts";
import type { ComputePlugin, Job } from "../src/compute.ts";

test("fresh host keeps local tools available, requires a session for stored data and has no paid provider", async (t) => {
  const s = await start();
  t.after(()=>s.close());
  assert.deepEqual((await s.call("GET","/api/beta/status")).body,{closed:false,channel:"community"});
  assert.equal((await s.call("GET","/api/plans")).body.purchase.online,false);
  assert.equal((await s.call("GET","/api/projects")).status,401);
  assert.equal((await s.call("POST","/api/ai/images",{})).status,401);
  const cookie = await signUp(s,"owner@example.test");
  const quota = await s.call("GET","/api/ai/quota",undefined,{cookie});
  assert.equal(quota.body.enabled,false);
  assert.equal(quota.body.features.chat,false);
  assert.deepEqual((await s.call("GET","/api/ai/jobs",undefined,{cookie})).body,{jobs:[]});
  assert.equal((await s.call("POST","/api/ai/images",{prompt:"example"},{cookie})).status,503);
  assert.equal((await s.call("POST","/api/billing/checkout",{},{cookie})).status,404);
  assert.equal((await s.call("GET","/api/billing",undefined,{cookie})).body.usage.projects,0);
  assert.equal((await s.call("GET","/api/billing",undefined,{cookie})).body.entitlements.storageBytes,s.config.userQuotaBytes);
});

test("workspace store rejects foreign databases before migrations", () => {
  const root=mkdtempSync(join(tmpdir(),"community-test-"));
  try {
    const file=join(root,"foreign.db");
    const db=new DatabaseSync(file);
    db.exec("CREATE TABLE external_app(x); PRAGMA user_version = 1");
    db.close();
    assert.throws(()=>openDatabase(file), /Community/);
    const check=new DatabaseSync(file,{readOnly:true});
    assert.equal(check.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get()?.n,1);
    check.close();
    const cfg=loadConfig({DATA_DIR:root,CSP:"0"});
    assert.equal(cfg.dbFile,join(root,"community.db"));
    assert.equal(cfg.csp,true);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("a cloud project survives a restart with version and viewer permissions intact", async () => {
  const dir=mkdtempSync(join(tmpdir(),"community-restart-"));
  const dbFile=join(dir,"store.db");
  let s=await start({dbFile});
  try {
    const owner=await signUp(s,"owner@example.test");
    const viewer=await signUp(s,"viewer@example.test");
    const created=await s.call("POST","/api/projects",projectBody([]),{cookie:owner});
    assert.equal(created.status,201);
    const url="/api/projects/"+created.body.project.id;
    const invite=await s.call("POST",url+"/invites",{role:"viewer",requireApproval:false},{cookie:owner});
    assert.equal((await s.call("POST","/api/invites/redeem",{code:invite.body.invite.code},{cookie:viewer})).status,200);
    assert.equal((await s.call("PUT",url,{...projectBody([],{doc:{project:{n:2}}}),baseRevision:1,snapshot:"force"},{cookie:owner})).status,200);
    await s.close();
    s=await start({dbFile});
    assert.equal((await s.call("GET",url,undefined,{cookie:viewer})).body.project.revision,2);
    assert.equal((await s.call("GET",url+"/versions",undefined,{cookie:owner})).body.versions.length,2);
    assert.equal((await s.call("PUT",url,{...projectBody([]),baseRevision:2},{cookie:viewer})).status,403);
  } finally { await s.close(); rmSync(dir,{recursive:true,force:true}); }
});

test("compute adapter receives a server identity, rejects disabled operations and isolates quota", async (t) => {
  const example = new URL("../../../examples/compute/echo.mjs",import.meta.url);
  const plugin: ComputePlugin = (await import(example.href)).default();
  const s=await start({},undefined,{compute:plugin});
  t.after(()=>s.close());
  const a=await signUp(s,"a@example.test");
  const b=await signUp(s,"b@example.test");
  const body={userId:2,messages:[{role:"user",content:"Hi"}]};
  const reply=await s.call("POST","/api/ai/chat",body,{cookie:a});
  assert.equal(reply.body.reply,"Local echo (2 characters)");
  assert.equal(reply.body.chat.remaining,29);
  assert.equal((await s.call("GET","/api/ai/quota",undefined,{cookie:b})).body.chat.remaining,30);
  assert.equal((await s.call("POST","/api/ai/images",{},{cookie:a})).status,503);
  assert.equal((await s.call("POST","/api/ai/chat",body,{cookie:a,headers:{"X-Expected-Account":"2"}})).status,403);
  assert.equal((await s.call("POST","/api/ai/chat",body,{cookie:a,headers:{Origin:"https://example.invalid"}})).status,403);
  assert.equal((await s.call("POST","/api/account/delete",{password:"correct horse battery"},{cookie:a})).status,200);
  assert.equal(plugin.allowance(1).chat?.used,0);
});

test("asset SDK checks individual capabilities, ownership, task identifiers and result types", async t => {
  const id = "aj_"+"0123456789abcdef01234567";
  const png = readFileSync(new URL("../../studio/public/starport/avatar_cat.png",import.meta.url));
  let owner=0, submits=0, valid=true, wrongType=false;
  const job: Job = { id, kind:"edit", task:"recolor", prompt:"fixture", createdAt:1, finishedAt:1, status:"done",
    media:"image", width:null, height:null, transparent:false, imageExpired:false, error:null };
  const service: ComputePlugin = {
    apiVersion:1, features:{edit:true,audio:true,layers:true,translate:true},
    allowance:()=>({
      available:0, cost:0, costs:{generate:1,sfxPer3s:2},
      monthly: {limit:3,used:3,remaining:0,resetsAt:1,operatorOnly:"private"},
      chat: {limit:1,used:0,remaining:1,resetsAt:2,operatorOnly:"private"},
    }), forget:async()=>{},
    async submit(input) {
      owner=input.userId;
      submits++;
      return {job:valid ? job : {...job,id:"test-job-7"}};
    },
    async list(userId) { return userId===owner ? [job] : []; },
    async get(userId,key) { return userId===owner && id===key ? job : null; },
    async file(userId) { return userId===owner ? {contentType:wrongType ? "audio/mpeg" : "image/png", bytes:png} : null; },
  };
  const s=await start({},undefined,{compute:service});
  t.after(()=>s.close());
  const cookie=await signUp(s,"owner@example.test");
  const viewer=await signUp(s,"unrelated@example.test");
  const submit=(path:string,body:object)=>s.call("POST","/api/ai/"+path,body,{cookie});
  const q=(await s.call("GET","/api/ai/quota",undefined,{cookie})).body;
  assert.equal(q.enabled,true);
  assert.equal(q.features.edit,true);
  assert.equal(q.features.voice,false);
  assert.deepEqual(q.monthly,{limit:3,used:3,remaining:0,resetsAt:1});
  assert.deepEqual(q.chat,{limit:1,used:0,remaining:1,resetsAt:2,enabled:false});
  assert.deepEqual(q.costs,{generate:1,edit:0,layers:0,translate:0,sfxPer3s:2,voicePer60Chars:0,musicPer30s:0});
  assert.equal(q.features.generate,false);
  assert.deepEqual(q.mediaModels,[]);
  for (const task of ["matting","matting_mask","upscale"]) assert.equal((await submit("edits",{task})).status,503);
  for (const type of ["voice","music"]) assert.equal((await submit("audio",{type})).status,503);
  for (const op of ["media","images","chat"]) assert.equal((await submit(op,{})).status,503);
  assert.equal((await submit("edits",{task:"unexpected"})).status,400);
  assert.equal(submits,0);
  const result=await submit("edits",{task:"recolor",userId:777});
  assert.equal(result.status,202);
  assert.equal(result.body.job.id,id);
  assert.notEqual(owner,777);
  const path="/api/ai/jobs/"+id;
  assert.equal((await s.call("GET",path,undefined,{cookie})).body.job.status,"done");
  assert.deepEqual((await s.call("GET","/api/ai/jobs",undefined,{cookie:viewer})).body.jobs,[]);
  const get=(who:string,kind="image")=>fetch(s.base+path+"/"+kind,{headers:{cookie:who}});
  assert.equal((await get(viewer)).status,404);
  assert.equal((await get(cookie,"audio")).status,404);
  const r=await get(cookie);
  assert.equal(r.headers.get("content-type"),"image/png");
  assert.match(r.headers.get("cache-control")!,/no-store/);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),png);
  wrongType=true;
  assert.equal((await get(cookie)).status,404);
  valid=false;
  assert.equal((await submit("edits",{task:"reskin"})).status,502);
  assert.equal(submits,2);
});

test("mask history is normalized and private fields, non-PNG files and mismatched dimensions stay out", async t => {
  const id="aj_"+"a".repeat(24);
  const png=readFileSync(new URL("../../studio/public/starport/avatar_cat.png",import.meta.url));
  const job={id,kind:"edit" as const,task:"matting_mask",prompt:"mask",status:"done" as const,media:"image" as const,
    transparent:true,width:png.readUInt32BE(16),height:png.readUInt32BE(20),imageExpired:false,error:null,
    createdAt:1,finishedAt:1,operatorOnly:"private fixture",result:{operatorOnly:true}};
  let wrongType=true;
  const plugin: ComputePlugin={
    apiVersion:1,features:{matting:true},allowance:()=>({available:0,cost:0}),
    forget:async()=>{},submit:async()=>({job}),get:async()=>job,list:async()=>[job],
    file:async()=>({contentType:wrongType ? "image/webp" : "image/png",bytes:png}),
  };
  const s=await start({},undefined,{compute:plugin});
  t.after(()=>s.close());
  const cookie=await signUp(s,"mask@example.test");
  const path="/api/ai/jobs/"+id;
  const result=await s.call("POST","/api/ai/edits",{task:"matting_mask"},{cookie});
  const history=await s.call("GET","/api/ai/jobs",undefined,{cookie});
  const details=await s.call("GET",path,undefined,{cookie});
  for (const item of [result.body.job, history.body.jobs[0],details.body.job]) {
    assert.equal(item.task,"matting");
    assert.ok(!("operatorOnly" in item) && !("result" in item));
  }
  const get=()=>fetch(s.base+path+"/image",{headers:{cookie}});
  assert.equal((await get()).status,502);
  wrongType=false;
  job.width++;
  assert.equal((await get()).status,502);
  job.width--;
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()),png);
});
