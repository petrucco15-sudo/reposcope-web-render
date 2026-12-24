import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createLogin} from "../server/login.mjs";
import {Readable} from "node:stream";

const origin = "https://example.test";
const env = {SITE_URL:origin,GITHUB_CLIENT_ID:"test",GITHUB_CLIENT_SECRET:"testSecret",GITHUB_APP_SLUG:"app"};
function harness(config=env) {
  const handler = createLogin(config);
  return async (path,cookie="",method="GET",body="",source=origin,extraHeaders={}) => {
    const reqHeaders = {cookie,origin:source,"x-reposcope":"1",...extraHeaders};
    if (source === null) delete reqHeaders.origin;
    const req = Object.assign(Readable.from(body === "" ? [] : [body]),{method,headers:reqHeaders});
    const res = new Readable({read(){}});
    res.writeHead = (status,headers)=>Object.assign(res,{status,headers});
    res.end = text=>{ res.data = text ? JSON.parse(text) : null; };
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

test("sealed session cookie survives Render restart (new createLogin instance) and rejects wrong secret/tampering", async t => {
  const cfg = { ...env, SESSION_SECRET: "render-persist-secret-1" };
  const server1 = harness(cfg);
  const server2 = harness(cfg);
  const otherServer = harness({ ...env, SESSION_SECRET: "different-secret-2" });

  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "ghu_persist_1", token_type: "bearer" });
    }
    const p = new URL(url).pathname;
    if (p === "/user") return Response.json({ login: "maria", avatar_url: "https://avatars.githubusercontent.com/u/42" });
    if (p === "/user/installations") return Response.json({ installations: [{ id: 9 }] });
    if (p === "/user/installations/9/repositories") return Response.json({ repositories: [{ private: true, full_name: "maria/core" }] });
    return Response.json([]);
  });

  const start = await server1("github");
  const state = new URL(start.headers.Location).searchParams.get("state");
  const done = await server1("github/callback?code=c1&state=" + state, start.headers["Set-Cookie"].split(";")[0]);
  const setCookie = done.headers["Set-Cookie"][1];
  assert.match(setCookie, /Max-Age=31536000/);
  assert.match(setCookie, /Secure; HttpOnly; SameSite=Lax/);
  const cookiePair = setCookie.split(";")[0];
  assert(!cookiePair.includes("ghu_persist_1"));

  // Brand-new createLogin instance (simulating Render restart) accepts the sealed cookie!
  const sess = await server2("session", cookiePair);
  assert.equal(sess.status, 200);
  assert.equal(sess.data.login, "maria");
  assert.equal(sess.data.avatarUrl, "https://avatars.githubusercontent.com/u/42");
  assert.equal(sess.data.persistent, true);
  assert.equal(sess.data.syncSupported, true);

  const projects = await server2("projects", cookiePair, "POST");
  assert.equal(projects.status, 200);
  assert.deepEqual(projects.data.projects, ["maria/core"]);

  // Wrong secret or tampered cookie is rejected
  assert.equal((await otherServer("projects", cookiePair, "POST")).status, 401);
  assert.equal((await server2("projects", cookiePair + "X", "POST")).status, 401);

  // Logout on server2 revokes sid even though cookie is sealed
  assert.equal((await server2("logout", cookiePair, "POST")).status, 200);
  assert.equal((await server2("projects", cookiePair, "POST")).status, 401);
  assert.equal((await server2("session", cookiePair)).data.login, undefined);
});

test("automatic refresh_token rotation on expiry and on GitHub 401 retry", async t => {
  const send = harness();
  let now = 1_700_000_000_000;
  t.mock.method(Date, "now", () => now);

  let refreshCount = 0;
  let forceApi401Once = false;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "https://github.com/login/oauth/access_token") {
      if (opts.body.get("grant_type") === "refresh_token") {
        refreshCount++;
        const rt = opts.body.get("refresh_token");
        if (rt === "ghr_initial") {
          return Response.json({
            access_token: "ghu_rotated_1",
            token_type: "bearer",
            expires_in: 28800,
            refresh_token: "ghr_rotated_1",
            refresh_token_expires_in: 15552000,
          });
        }
        if (rt === "ghr_rotated_1") {
          return Response.json({
            access_token: "ghu_rotated_2",
            token_type: "bearer",
            expires_in: 28800,
            refresh_token: "ghr_rotated_2",
            refresh_token_expires_in: 15552000,
          });
        }
        return Response.json({ error: "bad_refresh_token" }, { status: 400 });
      }
      return Response.json({
        access_token: "ghu_initial",
        token_type: "bearer",
        expires_in: 3600,
        refresh_token: "ghr_initial",
        refresh_token_expires_in: 15552000,
      });
    }
    const p = new URL(url).pathname;
    const auth = opts.headers.Authorization;
    if (p === "/user") return Response.json({ login: "dev", avatar_url: "https://avatars.githubusercontent.com/u/1" });
    if (p === "/user/installations") {
      if (forceApi401Once && auth === "Bearer ghu_rotated_1") {
        forceApi401Once = false;
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      return Response.json({ installations: [{ id: 1 }] });
    }
    if (p === "/user/installations/1/repositories") {
      return Response.json({ repositories: [{ private: true, full_name: "dev/" + auth.split(" ")[1] }] });
    }
    return Response.json([]);
  });

  const start = await send("github");
  const state = new URL(start.headers.Location).searchParams.get("state");
  const done = await send("github/callback?code=c1&state=" + state, start.headers["Set-Cookie"].split(";")[0]);
  let cookiePair = done.headers["Set-Cookie"][1].split(";")[0];

  // Advance clock past 1-hour access token expiry -> /auth/session auto-refreshes and rotates Set-Cookie
  now += 3700 * 1000;
  const sess = await send("session", cookiePair);
  assert.equal(sess.status, 200);
  assert.equal(sess.data.login, "dev");
  assert.equal(refreshCount, 1);
  assert.ok(sess.headers["Set-Cookie"]);
  assert.match(sess.headers["Set-Cookie"], /Max-Age=31536000/);
  cookiePair = sess.headers["Set-Cookie"].split(";")[0];

  // Trigger a GitHub 401 mid-session -> /auth/projects force-refreshes and retries once cleanly!
  forceApi401Once = true;
  const proj = await send("projects", cookiePair, "POST");
  assert.equal(proj.status, 200);
  assert.equal(refreshCount, 2);
  assert.deepEqual(proj.data.projects, ["dev/ghu_rotated_2"]);
  assert.ok(proj.headers["Set-Cookie"]);
  cookiePair = proj.headers["Set-Cookie"].split(";")[0];

  // When refresh fails after expiry, session returns 401 and clears cookie
  now += 29000 * 1000;
  const failed = await send("projects", cookiePair, "POST");
  assert.equal(failed.status, 401);
  assert.match(failed.headers["Set-Cookie"], /Max-Age=0/);
});

test("desktop connect supports both already-logged-in zero-relogin and full OAuth + exchange and pairing codes", async t => {
  const send = harness();
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({
        access_token: "ghu_desk_1",
        token_type: "bearer",
        expires_in: 28800,
        refresh_token: "ghr_desk_1",
        refresh_token_expires_in: 15552000,
      });
    }
    const p = new URL(url).pathname;
    if (p === "/user") return Response.json({ login: "deskuser", avatar_url: "https://avatars.githubusercontent.com/u/99" });
    return Response.json([]);
  });

  // Parameter validation
  assert.equal((await send("desktop/connect?port=80&state=valid_state_123456")).status, 400);
  assert.equal((await send("desktop/connect?port=45678&state=short")).status, 400);

  // Case 1: Not signed in yet -> starts GitHub OAuth, callback sets 1-year cookie AND redirects to 127.0.0.1
  const desktopState1 = "desktop_state_0123456789abcdef";
  const connect1 = await send(`desktop/connect?port=43210&state=${desktopState1}`);
  assert.equal(connect1.status, 303);
  const ghUrl = new URL(connect1.headers.Location);
  assert.equal(ghUrl.origin, "https://github.com");
  const loginCookie = connect1.headers["Set-Cookie"].split(";")[0];

  const cb = await send("github/callback?code=dc1&state=" + ghUrl.searchParams.get("state"), loginCookie);
  assert.equal(cb.status, 303);
  const localCb1 = new URL(cb.headers.Location);
  assert.equal(localCb1.origin, "http://127.0.0.1:43210");
  assert.equal(localCb1.pathname, "/callback");
  assert.equal(localCb1.searchParams.get("state"), desktopState1);
  const handoffCode1 = localCb1.searchParams.get("code");
  assert.ok(handoffCode1 && handoffCode1.length > 10);
  const webCookie = cb.headers["Set-Cookie"][1].split(";")[0];
  assert.match(cb.headers["Set-Cookie"][1], /Max-Age=31536000/);

  // Wrong state fails exchange and consumes the code
  const wrongState = await send("desktop/exchange", "", "POST", JSON.stringify({ code: handoffCode1, state: "wrong_state_value_000" }), null);
  assert.equal(wrongState.status, 401);

  // Case 2: Already logged in on web -> zero-relogin instant redirect to localhost!
  const desktopState2 = "desktop_state_fedcba9876543210";
  const connect2 = await send(`desktop/connect?port=43211&state=${desktopState2}`, webCookie);
  assert.equal(connect2.status, 303);
  const localCb2 = new URL(connect2.headers.Location);
  assert.equal(localCb2.origin, "http://127.0.0.1:43211");
  assert.equal(localCb2.searchParams.get("state"), desktopState2);
  const handoffCode2 = localCb2.searchParams.get("code");

  // Exchange succeeds once and returns syncToken + githubToken
  const ex = await send("desktop/exchange", "", "POST", JSON.stringify({ code: handoffCode2, state: desktopState2 }), null);
  assert.equal(ex.status, 200);
  assert.equal(ex.data.login, "deskuser");
  assert.equal(ex.data.avatarUrl, "https://avatars.githubusercontent.com/u/99");
  assert.equal(ex.data.githubToken, "ghu_desk_1");
  assert.ok(ex.data.syncToken && !ex.data.syncToken.includes("ghu_desk_1"));
  assert.ok(ex.data.expiresAt > Date.now());

  // Replaying same one-time code fails with 401
  assert.equal((await send("desktop/exchange", "", "POST", JSON.stringify({ code: handoffCode2, state: desktopState2 }), null)).status, 401);

  // Pairing code flow via POST /auth/sync/code -> POST /auth/desktop/exchange
  const pair = await send("sync/code", webCookie, "POST");
  assert.equal(pair.status, 200);
  assert.match(pair.data.pairingCode, /^RS-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(pair.data.expiresIn, 300);

  const pairEx = await send("desktop/exchange", "", "POST", JSON.stringify({ pairingCode: "  " + pair.data.pairingCode.toLowerCase() + "  " }), null);
  assert.equal(pairEx.status, 200);
  assert.equal(pairEx.data.login, "deskuser");
  assert.equal(pairEx.data.githubToken, "ghu_desk_1");

  // Replaying pairing code fails with 401
  assert.equal((await send("desktop/exchange", "", "POST", JSON.stringify({ pairingCode: pair.data.pairingCode }), null)).status, 401);
});

test("extension sync CORS, client=extension redirect, client refresh, and client logout revocation", async t => {
  const send = harness();
  let refreshed = false;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "https://github.com/login/oauth/access_token") {
      if (opts.body.get("grant_type") === "refresh_token") {
        refreshed = true;
        return Response.json({
          access_token: "ghu_ext_refreshed",
          token_type: "bearer",
          expires_in: 28800,
          refresh_token: "ghr_ext_2",
          refresh_token_expires_in: 15552000,
        });
      }
      return Response.json({
        access_token: "ghu_ext_1",
        token_type: "bearer",
        expires_in: 28800,
        refresh_token: "ghr_ext_1",
        refresh_token_expires_in: 15552000,
      });
    }
    const p = new URL(url).pathname;
    if (p === "/user") return Response.json({ login: "extuser", avatar_url: "https://avatars.githubusercontent.com/u/7" });
    return Response.json([]);
  });

  const extOrigin = "chrome-extension://abcdefghijklmnop";

  // Extension OAuth redirect target
  const start = await send("github?client=extension");
  const state = new URL(start.headers.Location).searchParams.get("state");
  const done = await send("github/callback?code=e1&state=" + state, start.headers["Set-Cookie"].split(";")[0]);
  assert.equal(done.headers.Location, "/analyzer?login=extension");
  const webCookie = done.headers["Set-Cookie"][1].split(";")[0];

  // OPTIONS preflight returns 204 with extension CORS headers
  const preflight = await send("sync/extension", "", "OPTIONS", "", extOrigin);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["Access-Control-Allow-Origin"], extOrigin);
  assert.equal(preflight.headers["Access-Control-Allow-Credentials"], "true");
  assert.equal(preflight.headers["Cross-Origin-Resource-Policy"], "cross-origin");

  // GET /auth/session includes extension CORS headers when called from extension origin
  const extSess = await send("session", webCookie, "GET", "", extOrigin);
  assert.equal(extSess.status, 200);
  assert.equal(extSess.data.login, "extuser");
  assert.equal(extSess.headers["Access-Control-Allow-Origin"], extOrigin);

  // POST /auth/sync/extension rejects untrusted origin (403) and missing cookie (401)
  assert.equal((await send("sync/extension", webCookie, "POST", "", "https://evil.test")).status, 403);
  const noCookie = await send("sync/extension", "", "POST", "", extOrigin);
  assert.equal(noCookie.status, 401);
  assert.equal(noCookie.headers["Access-Control-Allow-Origin"], extOrigin);

  // POST /auth/sync/extension succeeds with valid cookie & extension origin
  const synced = await send("sync/extension", webCookie, "POST", "", extOrigin);
  assert.equal(synced.status, 200);
  assert.equal(synced.data.login, "extuser");
  assert.equal(synced.data.githubToken, "ghu_ext_1");
  assert.equal(synced.headers["Access-Control-Allow-Origin"], extOrigin);
  assert.equal(synced.headers["Access-Control-Allow-Credentials"], "true");
  const syncToken = synced.data.syncToken;

  // Cross-kind isolation: syncToken cannot be used as web cookie, and web cookie cannot be used as syncToken
  assert.equal((await send("session", "__Host-reposcope=" + syncToken)).data.login, undefined);
  const webVal = webCookie.split("=")[1];
  assert.equal((await send("client/refresh", "", "POST", "", extOrigin, { authorization: "Bearer " + webVal })).status, 401);

  // POST /auth/client/refresh with empty body works without forcing refresh
  const r1 = await send("client/refresh", "", "POST", "", extOrigin, { authorization: "Bearer " + syncToken });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.githubToken, "ghu_ext_1");
  assert.equal(refreshed, false);

  // POST /auth/client/refresh with { force: true } rotates GitHub token
  const r2 = await send("client/refresh", "", "POST", JSON.stringify({ force: true }), extOrigin, { authorization: "Bearer " + syncToken });
  assert.equal(r2.status, 200);
  assert.equal(refreshed, true);
  assert.equal(r2.data.githubToken, "ghu_ext_refreshed");
  const syncToken2 = r2.data.syncToken;

  // POST /auth/client/logout revokes sid across BOTH client and website!
  const out = await send("client/logout", "", "POST", "", extOrigin, { authorization: "Bearer " + syncToken2 });
  assert.equal(out.status, 200);
  assert.deepEqual(out.data, { ok: true });
  assert.equal(out.headers["Access-Control-Allow-Origin"], extOrigin);

  assert.equal((await send("client/refresh", "", "POST", "", extOrigin, { authorization: "Bearer " + syncToken2 })).status, 401);
  assert.equal((await send("session", webCookie)).data.login, undefined);
});

test("/auth/projects caches for 60s and bypasses on X-RepoScope-Refresh: 1", async t => {
  const send = harness();
  let now = 1_750_000_000_000;
  t.mock.method(Date, "now", () => now);

  let apiPaths = [];
  let repoList = [{ private: true, full_name: "carol/alpha" }];
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "ghu_carol", token_type: "bearer" });
    }
    const p = new URL(url).pathname;
    apiPaths.push(p);
    if (p === "/user") return Response.json({ login: "carol" });
    if (p === "/user/installations") return Response.json({ installations: [{ id: 11 }] });
    if (p === "/user/installations/11/repositories") return Response.json({ repositories: repoList });
    return Response.json([]);
  });

  const start = await send("github");
  const state = new URL(start.headers.Location).searchParams.get("state");
  const done = await send("github/callback?code=c1&state=" + state, start.headers["Set-Cookie"].split(";")[0]);
  const sid = done.headers["Set-Cookie"][1].split(";")[0];

  // 1st call fetches installations + repositories
  apiPaths = [];
  const p1 = await send("projects", sid, "POST");
  assert.equal(p1.status, 200);
  assert.deepEqual(p1.data.projects, ["carol/alpha"]);
  assert.equal(apiPaths.length, 2);

  // 2nd call within 60s hits per-session cache with 0 GitHub calls
  now += 30_000;
  apiPaths = [];
  repoList = [{ private: true, full_name: "carol/alpha" }, { private: true, full_name: "carol/beta" }];
  const p2 = await send("projects", sid, "POST");
  assert.equal(p2.status, 200);
  assert.deepEqual(p2.data.projects, ["carol/alpha"]);
  assert.equal(apiPaths.length, 0);

  // X-RepoScope-Refresh: 1 bypasses cache immediately
  apiPaths = [];
  const p3 = await send("projects", sid, "POST", "", origin, { "X-RepoScope-Refresh": "1" });
  assert.equal(p3.status, 200);
  assert.deepEqual(p3.data.projects, ["carol/alpha", "carol/beta"]);
  assert.equal(apiPaths.length, 2);

  // After 60s TTL expires, cache refreshes automatically
  now += 61_000;
  apiPaths = [];
  repoList = [{ private: true, full_name: "carol/gamma" }];
  const p4 = await send("projects", sid, "POST");
  assert.equal(p4.status, 200);
  assert.deepEqual(p4.data.projects, ["carol/gamma"]);
  assert.equal(apiPaths.length, 2);
});

test("/auth/code caches immutable blob SHAs and /auth/public caches report while enforcing fresh public visibility", async t => {
  const send = harness();
  let now = 1_760_000_000_000;
  t.mock.method(Date, "now", () => now);

  let hidden = false;
  let apiPaths = [];
  const shas = ["1", "2", "3", "4", "5"].map(ch => ch.repeat(40));
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "ghu_dave", token_type: "bearer" });
    }
    const p = new URL(url).pathname;
    apiPaths.push(p);
    if (p === "/user") return Response.json({ login: "dave" });
    if (p === "/repos/org/sample") {
      return Response.json({
        full_name: "org/sample",
        private: hidden,
        visibility: hidden ? "private" : "public",
        default_branch: "main",
        pushed_at: "2026-12-24T00:00:00Z",
      });
    }
    if (p === "/repos/org/sample/git/trees/HEAD") {
      return Response.json({
        tree: shas.map((sha, idx) => ({
          type: "blob",
          size: 40,
          path: `src/file${idx + 1}.js`,
          sha,
        })),
      });
    }
    if (p.startsWith("/repos/org/sample/git/blobs/")) {
      const sha = p.split("/").pop();
      return Response.json({ encoding: "base64", content: btoa(`export const id = "${sha.slice(0, 6)}";`) });
    }
    return Response.json([]);
  });

  const start = await send("github?mode=public");
  const state = new URL(start.headers.Location).searchParams.get("state");
  const done = await send("github/callback?code=c1&state=" + state, start.headers["Set-Cookie"].split(";")[0]);
  const sid = done.headers["Set-Cookie"][1].split(";")[0];

  // 1st /auth/public does full analysis (~10 calls)
  apiPaths = [];
  const pub1 = await send("public", sid, "POST", "org/sample");
  assert.equal(pub1.status, 200);
  assert.ok(apiPaths.length >= 6, `expected full analysis calls, got ${apiPaths.length}`);

  // 2nd /auth/public within 60s only makes 1 fresh visibility check (instead of ~10 calls)
  now += 15_000;
  apiPaths = [];
  const pub2 = await send("public", sid, "POST", "org/sample");
  assert.equal(pub2.status, 200);
  assert.deepEqual(apiPaths, ["/repos/org/sample"]);

  // X-RepoScope-Refresh: 1 forces full refresh on /auth/public
  apiPaths = [];
  const pub3 = await send("public", sid, "POST", "org/sample", origin, { "X-RepoScope-Refresh": "1" });
  assert.equal(pub3.status, 200);
  assert.ok(apiPaths.length >= 6);

  // 1st /auth/code fetches 1 visibility check + 5 immutable blobs = 6 GitHub calls
  apiPaths = [];
  const code1 = await send("code", sid, "POST", "org/sample");
  assert.equal(code1.status, 200);
  assert.equal(code1.data.snippets.length, 5);
  assert.equal(apiPaths.length, 6);
  assert.equal(apiPaths.filter(p => p.includes("/git/blobs/")).length, 5);

  // 2nd /auth/code reuses all 5 immutable blob SHAs -> ONLY 1 visibility check, 0 blob calls!
  apiPaths = [];
  const code2 = await send("code", sid, "POST", "org/sample");
  assert.equal(code2.status, 200);
  assert.deepEqual(code2.data, code1.data);
  assert.deepEqual(apiPaths, ["/repos/org/sample"]);

  // If repo flips to private, BOTH /auth/code and /auth/public MUST return 404 immediately (1 check each, 0 blobs)
  hidden = true;
  apiPaths = [];
  assert.equal((await send("code", sid, "POST", "org/sample")).status, 404);
  assert.deepEqual(apiPaths, ["/repos/org/sample"]);

  apiPaths = [];
  assert.equal((await send("public", sid, "POST", "org/sample")).status, 404);
  assert.deepEqual(apiPaths, ["/repos/org/sample"]);
});
