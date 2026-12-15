import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.mjs";

const call = (path, env = {}, options) => worker.fetch(new Request("https://example.test/api/" + path, options), env);
const github = (path, env) => call("github/" + path, env);
const publicEnv = { GITHUB_PUBLIC_TOKEN: "test-only" };
const aiEnv = { AI_API_KEY: "test-ai", AI_ACCESS_CODE: "long-test-code-1234", AI_BASE_URL: "https://provider.test/v1", AI_MODEL: "demo" };
const ask = (overrides = {}) => call("ai", aiEnv, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ accessCode: aiEnv.AI_ACCESS_CODE, question: "Зачем?", context: { repo: "owner/name" }, ...overrides }),
});

test("liveness requires neither GitHub nor AI", async () => {
  assert.deepEqual(await (await call("health")).json(), { status: "ok" });
  assert.equal(await (await call("health", {}, { method: "HEAD" })).text(), "");
  assert.equal((await call("health", {}, { method: "POST" })).status, 405);
  assert.deepEqual(await (await call("ai")).json(), { enabled: false });
  assert.deepEqual(await (await call("ai", aiEnv)).json(), { enabled: true });
});

test("only the required read-only query shapes are allowed", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  for (const path of ["repos/org/repo/actions/runs?branch=main&event=push&per_page=500",
    "repos/org/repo/actions/runs?branch=a&branch=b&event=push&per_page=5", "repos/org/repo/git/trees/HEAD?recursive=0",
    "user/repos", "repos/org/repo/commits?per_page=2", "search/issues?q=anything&per_page=1"]) {
    assert.equal((await github(path)).status, 400);
  }
  assert.equal((await call("github/repos/org/repo", {}, { method: "POST" })).status, 405);
  assert.equal(mock.mock.callCount(), 0);
  assert.equal((await github("repos/org/repo/commits?per_page=100")).status, 200);
  assert.equal((await github("repos/org/repo/actions/runs?branch=feature%2Fa&event=push&per_page=5")).status, 200);
  assert.equal((await github("repos/org/repo/git/trees/HEAD?recursive=1")).status, 200);
});

test("simultaneous reports use one upstream response, subsequent reports hit the cache", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ language: "JS" }));
  const load = async () => (await github("repos/a/sample/languages")).json();
  const results = await Promise.all(Array.from({ length: 50 }, load));
  assert.equal(results.every(row => row.language === "JS"), true);
  assert.deepEqual(await load(), results[0]);
  assert.equal(mock.mock.callCount(), 1);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 61_000);
  await load();
  assert.equal(mock.mock.callCount(), 2);
});

test("anonymous public confirmation precedes token use; search and metadata remain anonymous", async t => {
  const mock = t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.redirect, "manual");
    if (url.endsWith("/repos/a/public/languages")) {
      assert.equal(opts.headers.Authorization, "Bearer test-only");
      return Response.json({ Python: 1 });
    }
    assert.equal(opts.headers.Authorization, undefined);
    return Response.json({ private: false, visibility: "public", full_name: "a/public" });
  });
  assert.deepEqual(await (await github("repos/a/public/languages", publicEnv)).json(), { Python: 1 });
  await github("repos/a/public", publicEnv);
  await github("search/issues?per_page=1&q=repo%3Aa%2Fpublic%20is%3Aopen%20is%3Apr", publicEnv);
  assert.equal(mock.mock.callCount(), 3);
});

test("private, mismatched and unavailable targets never receive credentials", async t => {
  const mock = t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/missing")) return Response.json({}, { status: 404 });
    if (url.endsWith("/other")) return Response.json({ private: false, visibility: "public", full_name: "b/private" });
    return Response.json({ private: true, visibility: "private", full_name: "a/secret" });
  });
  for (const name of ["secret", "missing", "other"]) {
    assert.equal((await github("repos/a/" + name + "/readme", publicEnv)).status, 404);
  }
  assert.equal(mock.mock.callCount(), 3);
  assert.ok(mock.mock.calls.every(c => !c.arguments[1].headers.Authorization));
});

test("quota failures are forwarded without being cached", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}, { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "13" } }));
  for (let i = 0; i < 2; i++) {
    const response = await github("repos/org/busy");
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "13");
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal(mock.mock.callCount(), 2);
});

test("AI validates input and protects secrets", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: " Ответ " } }] }));
  assert.equal((await ask({ accessCode: "incorrect" })).status, 403);
  assert.equal((await ask({ question: "a".repeat(601) })).status, 400);
  assert.equal((await ask({ context: { repo: "a/b", readme: "a".repeat(28_000) } })).status, 413);
  assert.equal(mock.mock.callCount(), 0);
  assert.deepEqual(await (await ask()).json(), { answer: "Ответ" });
  const [, options] = mock.mock.calls[0].arguments;
  assert.equal(options.body.includes(aiEnv.AI_ACCESS_CODE), false);
  assert.equal(options.body.includes(aiEnv.AI_API_KEY), false);
});

test("AI caps simultaneous requests and releases capacity on failure", async t => {
  const finish = [];
  t.mock.method(globalThis, "fetch", () => new Promise(resolve => finish.push(resolve)));
  const first = ask();
  const second = ask();
  for (let i = 0; i < 200 && finish.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(finish.length, 2);
  assert.equal((await ask()).status, 429);
  finish[0](Response.json({}, { status: 500 }));
  finish[1](Response.json({}, { status: 429 }));
  assert.equal((await first).status, 502);
  assert.equal((await second).status, 429);
});

test("fallback rejects oversized and non-JSON upstream responses", async t => {
  t.mock.method(globalThis, "fetch", async url => url.endsWith("/readme")
    ? Response.json({ content: "a".repeat(2 * 1024 * 1024) })
    : new Response("html", { headers: { "content-type": "text/html" } }));
  assert.equal((await github("repos/example/large/readme")).status, 502);
  assert.equal((await github("repos/example/large")).status, 502);
});

test("GitHub concurrency cap applies only to uncached distinct lookups", async t => {
  const waiters = [];
  t.mock.method(globalThis, "fetch", () => new Promise(resolve => waiters.push(resolve)));
  const lookups = Array.from({ length: 24 }, (_, i) => github("repos/t/r" + i));
  const duplicate = github("repos/t/r0");
  assert.equal((await github("repos/t/full")).status, 429);
  assert.equal(waiters.length, 24);
  for (const resolve of waiters) resolve(Response.json({ ok: true }));
  assert.ok((await Promise.all([...lookups, duplicate])).every(r => r.status === 200));
});
