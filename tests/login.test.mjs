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
    if(path==="/repos/alex/test")return Response.json({full_name:"alex/test",private:true});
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
  assert(!JSON.stringify(report.data).includes(token));
  await send("logout",sid,"POST");
  assert.equal((await send("analyze",sid,"POST","alex/test")).status,401);
});
