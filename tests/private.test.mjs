import test from "node:test";
import assert from "node:assert/strict";
import { analyzeSession, analyze } from "../public/github.mjs";

const target = {owner:"sample", repo:"hidden"};
const token = "ghu_testOnly";
const signal = new AbortController().signal;

test("private analysis keeps every request, including extra pages, on GitHub", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({url, options});
    const path = new URL(url).pathname;
    if (path === "/repos/sample/hidden") return Response.json({
      full_name:"sample/hidden", private:true, default_branch:"main", has_issues:true
    });
    if (path.endsWith("contributors")) return Response.json([], {headers:{link:'<https://api.github.com/>; rel="next"'}});
    if (path.endsWith("readme")) return Response.json({encoding:"base64",content:btoa("Private text")});
    if (path.endsWith("/runs")) return Response.json({}, {status:403});
    if (path.includes("/trees/")) return Response.json({tree:[]});
    return Response.json([]);
  });
  const result = await analyzeSession(target, signal, token);
  assert.equal(result.privateMode, true);
  assert.equal(result.readme, "Private text");
  assert.ok(!JSON.stringify(result).includes(token));
  assert.ok(calls.some(({url})=>url.endsWith("&page=3")));
  for (const {url,options} of calls) {
    assert.equal(new URL(url).origin,"https://api.github.com");
    assert.ok(!url.includes(token));
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(options.redirect,"error");
    assert.equal(options.cache,"no-store");
    assert.equal(options.credentials,"omit");
  }
});

test("errors and rate limits never retry through the site", async t => {
  for (const status of [401,403,404,429,500,0]) {
    const mock = t.mock.method(globalThis,"fetch",async () => {
      if (!status) throw new Error("offline");
      return Response.json({}, {status});
    });
    await assert.rejects(analyzeSession(target,signal,token), /GitHub|токен/);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});

test("private mode requires a specific project and a session token", async t => {
  const mock = t.mock.method(globalThis,"fetch",async()=>Response.json({private:true}));
  assert.throws(() => analyzeSession({owner:"sample"},signal,token), /Нет доступа/);
  assert.throws(() => analyzeSession(target,signal,""), /Нет доступа/);
  assert.equal(mock.mock.callCount(),0);
  await assert.rejects(analyze(target,signal), /Приватный/);
  assert.equal(mock.mock.callCount(),1);
});
