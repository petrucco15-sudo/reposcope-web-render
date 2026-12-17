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

test("retired proxy never reaches GitHub, even with a legacy token", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  for (const path of ["repos/org/demo","repos/org/demo/readme","users/org/repos","search/issues","repos/org/demo/git/blobs/"+"a".repeat(40)]) {
    for (const config of [{},publicEnv]) assert.equal((await github(path,config)).status,410);
  }
  assert.equal(mock.mock.callCount(),0);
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
  // Authorization digests may finish in either order.
  const results = await Promise.all([first,second]);
  assert.deepEqual(results.map(r=>r.status).sort(),[429,502]);
  t.mock.restoreAll();
  t.mock.method(globalThis,"fetch", async()=>Response.json({choices:[{message:{content:"ОК"}}]}));
  assert.equal((await ask()).status,200);
});

test("only the final answer is displayed and code indentation survives",async t=>{
  let content = "<THINK>internal</THINK>\n## **Вывод**\nВывод\n\n\n\x60\x60\x60js\n  a();\n  a();\n\x60\x60\x60";
  t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content,reasoning:"hidden"}}]}));
  assert.deepEqual(await (await ask()).json(),{answer:"## **Вывод**\nВывод\n\n\x60\x60\x60js\n  a();\n  a();\n\x60\x60\x60"});
  content="<analysis>unfinished";
  assert.equal((await ask()).status,502);
  content="<|channel|>analysis<|message|>private<|end|><|start|>assistant<|channel|>final<|message|>Ответ<|return|>";
  assert.deepEqual(await (await ask()).json(),{answer:"Ответ"});
});
