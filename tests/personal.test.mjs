import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {personalAI} from "../server/personal.mjs";
import worker from "../server/worker.mjs";
const origin="https://example.test";
const api=personalAI(origin,worker);
const call=(path,cookie="",data,from=origin)=>{
  const body=JSON.stringify(data);
  return api.route(new Request(origin+path,{method:body?"POST":"GET",body,
    headers:{origin:from,cookie,"content-type":"application/json","content-length":String(body?.length??0)}}));
};
const connect=(provider,key,account)=>call("/api/personal","",{action:"connect",provider,key,account});
const cookie=res=>res.headers.get("set-cookie").split(";")[0];
const ask=(sid,model="clodex-glm")=>call("/api/ai",sid,{model,context:{privateMode:false,repo:"org/demo"}});
const list=async sid=>(await call("/api/ai",sid)).json();
test("isolate credentials, answers and cooldowns, reject cross-origin, clear on disconnect",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async(url,opts)=>opts.headers.Authorization==="Bearer first-key" ?
    Response.json({},{status:429,headers:{"retry-after":"90"}}) :
    Response.json({choices:[{message:{content:"ok"}}]},{headers:{"x-ratelimit-remaining":"4"}}));
  const first=await connect("CLODEX","first-key");
  assert.match(first.headers.get("set-cookie"),/HttpOnly; SameSite=Lax; Secure/);
  const a=cookie(first),b=cookie(await connect("CLODEX","second-key"));
  assert.equal((await ask(a)).status,429);
  assert.equal((await ask(a)).status,429);
  assert.equal((await ask(b)).status,200);
  assert.equal((await (await ask(b)).json()).cached,true);
  assert.equal((await list(b)).remaining.CLODEX,4);
  assert.equal((await list(a)).paused.length,1);
  assert.equal(mock.mock.callCount(),2);
  assert.equal((await call("/api/ai",a,{},"https://other.test")).status,403);
  assert.equal((await list()).enabled,false);
  await call("/api/personal",b,{action:"disconnect",provider:"CLODEX"});
  assert.equal((await ask(b)).status,503);
  assert.equal(mock.mock.callCount(),2);
});
test("OpenRouter PKCE binds one callback to one session and caches credit check",async t=>{
  const res=await connect("OpenRouter");
  const sid=cookie(res);
  const params=new URL((await res.json()).url).searchParams;
  const mock=t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(url.endsWith("/key")) return Response.json({data:{limit_remaining:0}});
    const {code_verifier}=JSON.parse(opts.body);
    assert.equal(createHash("sha256").update(code_verifier).digest("base64url"),params.get("code_challenge"));
    return Response.json({key:"secret-123"});
  });
  const path="/api/personal/callback?code=example";
  for(const [id,result] of [["","failed"],[sid,"connected"],[sid,"failed"]])
    assert.equal((await call(path,id)).headers.get("location"),"/analyzer#"+result);
  assert(!JSON.stringify(await list(sid)).includes("secret-123"));
  for(let i=0;i<2;i++) assert.equal((await (await call("/api/personal",sid,{action:"limits",provider:"OpenRouter"})).json()).credit,0);
  assert.equal(mock.mock.callCount(),2);
  api.forget(new Headers({cookie:sid}));
  assert.equal((await list(sid)).enabled,false);
});
test("Cloudflare validates account locally, expires session without inference",async t=>{
  const mock=t.mock.method(globalThis,"fetch",()=>{throw Error()});
  assert.equal((await connect("Cloudflare","token-123","bad")).status,400);
  const sid=cookie(await connect("Cloudflare","token-123","f".repeat(32)));
  assert.equal((await list(sid)).models.length,2);
  const now=Date.now();
  t.mock.method(Date,"now",()=>now+3600001);
  assert.equal((await ask(sid,"flash")).status,503);
  assert.equal(mock.mock.callCount(),0);
});
test("two free models share a budget but personal tokens and cached answers stay isolated",async t=>{
  const service=personalAI(origin,worker,{FREE_CF_TOKEN:"shared-test",FREE_CF_ACCOUNT_ID:"c".repeat(32)});
  const request=async(cookie="",body,path="/api/ai")=>{
    const data=JSON.stringify(body);
    return service.route(new Request(origin+path,{method:data?"POST":"GET",body:data,
      headers:{origin,cookie,"content-type":"application/json","content-length":String(data?.length??0)}}));
  };
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"ok"}}],usage:{prompt_tokens:1000,completion_tokens:100}}));
  const config=await (await request()).json();
  assert.deepEqual(config.models.map(m=>m.id),["gemma","flash"]);
  assert.deepEqual(config.connected,[]);
  assert.equal(mock.mock.callCount(),0);
  assert(!JSON.stringify(config).includes("shared-test"));
  const body={model:"gemma",context:{repo:"org/demo",privateMode:false}};
  const first=await request("",body);
  const sid=cookie(first);
  assert.equal((await first.json()).free.estimate,9988);
  assert.equal((await (await request(sid,body)).json()).cached,true);
  assert.equal((await (await request("",{...body,model:"flash"})).json()).free.requests,28);
  assert.equal(mock.mock.callCount(),2);
  const newSid=cookie(await request(sid,{action:"connect",provider:"Cloudflare",key:"personal-test",account:"b".repeat(32)},"/api/personal"));
  assert.notEqual(newSid,sid);
  assert.deepEqual((await (await request(sid)).json()).connected,[]);
  assert.equal((await (await request(newSid,body)).json()).free,undefined);
  assert.equal(mock.mock.calls.at(-1).arguments[1].headers.Authorization,"Bearer personal-test");
  assert.equal((await (await request()).json()).free.requests,28);
});
test("missing production quota store fails closed before AI, personal keys stay usable",async t=>{
  const service=personalAI(origin,worker,{RENDER:"true",FREE_CF_ACCOUNT_ID:"c".repeat(32),FREE_CF_TOKEN:"shared-test"});
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"ok"}}]}));
  const post=(path,payload,sid="")=>{
    const body=JSON.stringify(payload);
    return service.route(new Request(origin+path,{method:"POST",body,headers:{
      origin,cookie:sid,"content-type":"application/json","content-length":String(body.length)}}));
  };
  const ai={model:"flash",context:{repo:"org/demo",privateMode:false}};
  const rejected=await post("/api/ai",ai);
  assert.equal(rejected.status,503);
  assert.equal((await rejected.json()).free.unavailable,true);
  assert.equal(mock.mock.callCount(),0);
  const sid=cookie(await post("/api/personal",{action:"connect",provider:"Cloudflare",key:"test-personal",account:"b".repeat(32)}));
  assert.equal((await post("/api/ai",ai,sid)).status,200);
  const removed=await post("/api/personal",{action:"disconnect",provider:"Cloudflare"},sid);
  assert.match(removed.headers.get("set-cookie"),/Max-Age=0/);
  assert.equal((await post("/api/ai",ai,sid)).status,503);
  assert.equal(mock.mock.callCount(),1);
});
