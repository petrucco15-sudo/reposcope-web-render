import test from "node:test";
import assert from "node:assert/strict";
import {createGuard} from "../server/guard.mjs";
import worker from "../server/worker.mjs";
const path="/api/ai";
const req={url:path,method:"POST",headers:{},socket:{remoteAddress:"192.0.2.1"}};
test("local client budget, separate health checks and reset after one minute",t=>{
  const guard=createGuard();
  for(let i=0;i<8;i++) guard(req,path).release();
  assert.equal(guard(req,path).status,429);
  assert.ok(guard(req,path).retry>0);
  guard({...req,method:"GET"},"/api/health").release();
  guard(req,"/auth/logout").release();
  const now=Date.now();
  t.mock.method(Date,"now",()=>now+61000);
  guard(req,path).release();
});
test("global concurrency is bounded without proxy metadata; releases are idempotent",()=>{
  const guard=createGuard(true);
  const slots=Array.from({length:8},()=>guard(req,path));
  assert.equal(guard(req,path).status,429);
  slots[0].release();
  slots[0].release();
  assert.ok(guard(req,path).release);
  assert.equal(guard(req,path).status,429);
});
test("guard rejects oversized and cross-site submissions before processing",()=>{
  const guard=createGuard();
  assert.equal(guard({...req,headers:{"content-length":"28001"}},path).status,413);
  assert.equal(guard({...req,headers:{"sec-fetch-site":"cross-site"}},path).status,403);
});
test("secret detection stops outgoing AI requests and avoids reflecting sensitive input",async t=>{
  const mock=t.mock.method(globalThis,"fetch",()=>{throw Error()});
  const env={CF_AI_TOKEN:"test-only",CF_ACCOUNT_ID:"c".repeat(32)};
  for(const readme of ["-----BEGIN PRIVATE KEY-----","password=fictional-example","Bearer "+"a".repeat(24)]){
    const res=await worker.fetch(new Request("https://example.test/api/ai",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({model:"gemma",context:{repo:"org/demo",privateMode:false,readme}})}),env);
    assert.equal(res.status,400);
    assert.ok(!(await res.text()).includes(readme));
  }
  assert.equal(mock.mock.callCount(),0);
});
