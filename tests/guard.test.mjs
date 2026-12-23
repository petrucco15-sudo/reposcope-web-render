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
test("mask environment references in excerpts, still block literal credentials and fallback values",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"ok"}}]}));
  const env={CF_AI_TOKEN:"test-only",CF_ACCOUNT_ID:"c".repeat(32)};
  const ask=text=>worker.fetch(new Request("https://example.test/api/ai",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:"gemma",context:{repo:"org/demo",privateMode:false,snippets:[{path:"worker.mjs",text}]}})}),env);
  assert.equal((await ask("return { apiKey: env.AI_API_KEY, model: env.AI_MODEL };")).status,200);
  assert.match(mock.mock.calls[0].arguments[1].body, /apiKey: <env>/);
  for (const text of ['apiKey: "test-credential-123"','apiKey: env.AI_API_KEY || "test-credential-123"','apiKey: env.AI_API_KEY, password: "example-only"']) {
    assert.equal((await ask(text)).status,400);
  }
  assert.equal(mock.mock.callCount(),1);
});
test("sensitive field names and credentials in model answers do not reach the other side",async t=>{
  const sample="ghp_"+"x".repeat(32);
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:sample}}]}));
  const env={CF_AI_TOKEN:"test-only",CF_ACCOUNT_ID:"c".repeat(32)};
  const ask=languages=>worker.fetch(new Request("https://example.test/api/ai",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:"gemma",context:{repo:"org/demo",privateMode:false,languages}})}),env);
  assert.equal((await ask({[sample]:1})).status,400);
  assert.equal(mock.mock.callCount(),0);
  const response=await ask(["JS"]);
  assert.equal(response.status,502);
  assert.ok(!(await response.text()).includes(sample));
});

test("guard allows OPTIONS, 2048B bodies, and cross-site POST only on cross-surface sync endpoints",()=>{
  const guard=createGuard();
  const corsPaths=["/auth/sync/extension","/auth/desktop/exchange","/auth/client/refresh","/auth/client/logout"];
  for (const p of corsPaths) {
    const slot=guard({...req,url:p,method:"OPTIONS",headers:{origin:"chrome-extension://abcdef"}},p);
    assert.ok(slot.release, "OPTIONS should be allowed on " + p);
    slot.release();
  }
  for (const p of ["/api/ai","/auth/session","/auth/projects","/auth/sync/code"]) {
    assert.equal(guard({...req,url:p,method:"OPTIONS",headers:{}},p).status,405);
  }

  for (const p of ["/auth/desktop/exchange","/auth/sync/code","/auth/sync/extension","/auth/client/refresh","/auth/client/logout"]) {
    const ok=guard({...req,url:p,method:"POST",headers:{"content-length":"2048"}},p);
    assert.ok(ok.release, "2048B POST should be allowed on " + p);
    ok.release();
    assert.equal(guard({...req,url:p,method:"POST",headers:{"content-length":"2049"}},p).status,413);
  }
  assert.equal(guard({...req,url:"/auth/projects",method:"POST",headers:{"content-length":"513"}},"/auth/projects").status,413);

  // sec-fetch-site cross-site checks
  const extSyncOk=guard({...req,url:"/auth/sync/extension",method:"POST",headers:{"sec-fetch-site":"cross-site",origin:"chrome-extension://abcdef"}},"/auth/sync/extension");
  assert.ok(extSyncOk.release);
  extSyncOk.release();
  const mozSyncOk=guard({...req,url:"/auth/sync/extension",method:"POST",headers:{"sec-fetch-site":"cross-site",origin:"moz-extension://1234-abcd"}},"/auth/sync/extension");
  assert.ok(mozSyncOk.release);
  mozSyncOk.release();
  assert.equal(guard({...req,url:"/auth/sync/extension",method:"POST",headers:{"sec-fetch-site":"cross-site",origin:"https://evil.test"}},"/auth/sync/extension").status,403);
  assert.equal(guard({...req,url:"/auth/sync/extension",method:"POST",headers:{"sec-fetch-site":"same-site",origin:"chrome-extension://abcdef"}},"/auth/sync/extension").status,403);

  for (const p of ["/auth/desktop/exchange","/auth/client/refresh","/auth/client/logout"]) {
    const ok=guard({...req,url:p,method:"POST",headers:{"sec-fetch-site":"cross-site"}},p);
    assert.ok(ok.release, "cross-site POST should be allowed on " + p);
    ok.release();
  }
  assert.equal(guard({...req,url:"/auth/projects",method:"POST",headers:{"sec-fetch-site":"cross-site",origin:"chrome-extension://abcdef"}},"/auth/projects").status,403);
  assert.equal(guard({...req,url:"/auth/sync/code",method:"POST",headers:{"sec-fetch-site":"cross-site"}},"/auth/sync/code").status,403);
});
