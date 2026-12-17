import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createLogin} from "../server/login.mjs";
import {Readable} from "node:stream";

const origin = "https://example.test";
const env = {SITE_URL:origin,GITHUB_CLIENT_ID:"test",GITHUB_CLIENT_SECRET:"testSecret",GITHUB_APP_SLUG:"app"};
function harness(config=env) {
  const handler = createLogin(config);
  return async (path,cookie="",method="GET",body="",source=origin) => {
    const req = Object.assign(Readable.from([body]),{method,headers:{cookie,origin:source,"x-reposcope":"1"}});
    const res = new Readable({read(){}});
    res.writeHead = (status,headers)=>Object.assign(res,{status,headers});
    res.end = text=>res.data=JSON.parse(text);
    await handler(req,res,new URL("/auth/"+path,origin));
    assert.match(res.headers["Cache-Control"],/no-store/);
    return res;
  };
}
test("login is off without app secrets",async()=>{
  const send = harness({});
  assert.equal((await send("session")).data.enabled,false);
  assert.equal((await send("github")).status,503);
});
test("OAuth binds state and PKCE, isolates sessions and invalidates logout",async t=>{
  const send=harness();
  const start=await send("github");
  const params=new URL(start.headers.Location).searchParams;
  const cookie=start.headers["Set-Cookie"].split(";")[0];
  const callback="github/callback?code=example&state="+params.get("state");
  assert.equal((await send(callback,"")).headers.Location,"/analyzer?login=failed");
  assert.equal((await send(callback+"bad",cookie)).headers.Location,"/analyzer?login=failed");
  const token="ghu_fake";
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(url==="https://github.com/login/oauth/access_token"){
      assert.equal(createHash("sha256").update(opts.body.get("code_verifier")).digest("base64url"),params.get("code_challenge"));
      return Response.json({access_token:token,token_type:"bearer"});
    }
    assert.equal(opts.headers.Authorization,"Bearer "+token);
    assert.equal(new URL(url).origin,"https://api.github.com");
    const path=new URL(url).pathname;
    if(path==="/user")return Response.json({login:"alex"});
    if(path==="/user/installations")return Response.json({installations:[{id:7}]});
    if(path==="/user/installations/7/repositories")return Response.json({repositories:[{private:true,full_name:"alex/test"}]});
    if(path==="/repos/alex/test")return Response.json({full_name:"alex/test",private:true,permissions:{admin:true},owner:{email:"unused@example.test"}});
    if(path.endsWith("/contributors")) return Response.json([{login:"dev",email:"unused@example.test",contributions:5}]);
    if(path.endsWith("/releases")) return Response.json([{tag_name:"v1",body:"internal details"}]);
    return Response.json([]);
  });
  const result=await send(callback,cookie);
  assert.equal(result.headers.Location,"/analyzer?login=ok");
  assert.equal((await send(callback,cookie)).headers.Location,"/analyzer?login=failed");
  const header=result.headers["Set-Cookie"][1];
  assert.match(header,/Secure; HttpOnly; SameSite=Lax/);
  const sid=header.split(";")[0];
  assert(!sid.includes(token));
  assert.equal((await send("session",sid)).data.login,"alex");
  assert.equal((await send("projects","","POST")).status,401);
  assert.equal((await send("projects",sid,"POST","","https://other.test")).status,403);
  assert.deepEqual((await send("projects",sid,"POST")).data.projects,["alex/test"]);
  const report=await send("analyze",sid,"POST","alex/test");
  assert.equal(report.data.privateMode,true);
  assert.doesNotMatch(JSON.stringify(report.data),/unused@example|internal details|permissions/);
  assert.equal(report.data.contributors[0].login,"dev");
  assert(!JSON.stringify(report.data).includes(token));
  await send("logout",sid,"POST");
  assert.equal((await send("analyze",sid,"POST","alex/test")).status,401);
});

test("two accounts use only their own quota, including profile and code, with no guest fallback", async t=>{
  const send=harness({...env,GITHUB_PUBLIC_TOKEN:"never-use"});
  const calls=[];
  let hidden=false;
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    if(url.endsWith("/login/oauth/access_token")) return Response.json({token_type:"bearer",access_token:"user-"+opts.body.get("code")});
    const auth=opts.headers.Authorization;
    calls.push(auth);
    const path=new URL(url).pathname;
    if(path==="/user")return Response.json({login:auth.split("-")[1]});
    if(path==="/users/org/repos")return Response.json([{private:false,visibility:"public",full_name:"org/demo"},{private:true,full_name:"org/hidden"}]);
    if(path==="/repos/org/limited")return Response.json({}, {status:403,headers:{"x-ratelimit-remaining":"0"}});
    if(path==="/repos/org/demo")return Response.json({full_name:"org/demo",private:hidden,visibility:hidden?"private":"public"});
    if(path.endsWith("trees/HEAD"))return Response.json({tree:[{type:"blob",size:20,path:"main.js",sha:"a".repeat(40)}]});
    if(path.includes("/git/blobs/"))return Response.json({encoding:"base64",content:btoa("const ok = true;")});
    return Response.json([]);
  });
  async function login(name){
    const start=await send("github?mode=public");
    const state=new URL(start.headers.Location).searchParams.get("state");
    const done=await send("github/callback?code="+name+"&state="+state,start.headers["Set-Cookie"].split(";")[0]);
    assert.equal(done.headers.Location,"/analyzer?login=public");
    return done.headers["Set-Cookie"][1].split(";")[0];
  }
  const a=await login("alice"),b=await login("bob");
  for (const [sid,name] of [[a,"alice"],[b,"bob"]]) {
    calls.length=0;
    assert.equal((await send("public","","POST","org/demo")).status,401);
    assert.equal((await send("code",sid,"POST","org/demo")).status,409);
    assert.equal(calls.length,0);
    assert.deepEqual((await send("profile",sid,"POST","org:1")).data.repositories,["org/demo"]);
    const report=await send("public",sid,"POST","org/demo");
    assert.equal(report.data.privateMode,false);
    assert(!JSON.stringify(report.data).includes("user-"+name));
    assert.equal((await send("code",sid,"POST","org/demo")).data.snippets.length,1);
    assert(calls.length>5 && calls.every(v=>v==="Bearer user-"+name));
    calls.length=0;
    assert.equal((await send("public",sid,"POST","org/limited")).status,429);
    assert.deepEqual(calls,["Bearer user-"+name]);
  }
  hidden=true;
  calls.length=0;
  assert.equal((await send("code",a,"POST","org/demo")).status,404);
  assert.equal((await send("public",b,"POST","org/demo")).status,404);
  assert.deepEqual(calls,["Bearer user-alice","Bearer user-bob"]);
});
