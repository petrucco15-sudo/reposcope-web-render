import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.mjs";
import { quota } from "../server/quota.mjs";

const baseContext = {
  repo: "org/neuron-demo",
  privateMode: false,
  commit: "abc1234",
  readme: "# Demo Project\n\n" + "Подробная документация проекта. ".repeat(20),
};

function makeEnv(extra = {}) {
  return {
    CF_ACCOUNT_ID: "a".repeat(32),
    CF_AI_TOKEN: "cf-opt-test",
    CLODEX_FREE_API_KEY: "clodex-opt-test",
    ...extra,
  };
}

function ask(body, env, address = "198.51.100.10") {
  return worker.fetch(
    new Request("https://example.test/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    env,
    address
  );
}

test("dynamic max_tokens right-sizes exact, follow-up, short question and full audit across providers", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: "Короткий ответ по коду." } }] })
  );
  const env = makeEnv();
  const guard = { path: "server/guard.mjs", text: "const rules = {\n  github: [24, 240, 6],\n};", startLine: 1 };

  // 1. Exact lookup -> 260
  const exactRes = await ask({
    model: "flash",
    question: "Назови точное значение github в server/guard.mjs",
    context: { ...baseContext, snippets: [guard] },
  }, env);
  assert.equal(exactRes.status, 200);
  assert.equal(JSON.parse(mock.mock.calls.at(-1).arguments[1].body).max_tokens, 260);

  // 2. Chat follow-up -> 900 for Cloudflare, 800 for CLODEX
  for (const [model, expected] of [["gemma", 900], ["clodex-glm", 800]]) {
    const res = await ask({
      model,
      question: "А как это влияет на задержку?",
      context: { ...baseContext, conversation: [{ question: "Что делает код?", answer: "Проверяет лимиты." }] },
    }, env);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(mock.mock.calls.at(-1).arguments[1].body).max_tokens, expected);
  }

  // 3. Short targeted question (1..160 chars) -> 1100 for Cloudflare, 950 for CLODEX
  for (const [model, expected] of [["gemma", 1100], ["clodex-glm", 950]]) {
    const res = await ask({
      model,
      question: "Какие функции экспортируются?",
      context: { ...baseContext },
    }, env);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(mock.mock.calls.at(-1).arguments[1].body).max_tokens, expected);
  }

  // 4. Full mode audit (empty question) -> 1350 for Cloudflare, 1200 for CLODEX
  for (const [model, expected] of [["flash", 1350], ["clodex-deepseek", 1200]]) {
    const res = await ask({
      model,
      question: "",
      mode: "audit",
      context: { ...baseContext },
    }, env);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(mock.mock.calls.at(-1).arguments[1].body).max_tokens, expected);
  }
});

test("quota.mjs reserves dynamically clamped output tokens and saves neurons vs fixed 2100", async () => {
  const poolLow = quota({ FREE_CF_TOKEN: "quota-opt-test" });
  const poolDefault = quota({ FREE_CF_TOKEN: "quota-opt-test" });
  const poolMax = quota({ FREE_CF_TOKEN: "quota-opt-test" });

  // Exact lookup reservation (260 output tokens) holds far fewer neurons than default (1350) or max (2100)
  await poolLow.reserve("127.0.0.1", "flash", 2000, 260);
  await poolDefault.reserve("127.0.0.1", "flash", 2000); // default 1350
  await poolMax.reserve("127.0.0.1", "flash", 2000, 9999); // clamped to 2100

  const estLow = (await poolLow.status()).estimate;
  const estDefault = (await poolDefault.status()).estimate;
  const estMax = (await poolMax.status()).estimate;

  assert.ok(estLow > estDefault, `260-token hold (${estLow}) should leave more neurons than 1350 default (${estDefault})`);
  assert.ok(estDefault > estMax, `1350 default (${estDefault}) should leave more neurons than 2100 max (${estMax})`);

  // Exact arithmetic checks for flash [5500, 36400]:
  // low: (2000 + 256) * 5500 + 260 * 36400 = 12_408_000 + 9_464_000 = 21_872_000 -> floor(10000 - 21.872) = 9978
  assert.equal(estLow, 9978);
  // default: (2000 + 256) * 5500 + 1350 * 36400 = 12_408_000 + 49_140_000 = 61_548_000 -> floor(10000 - 61.548) = 9938
  assert.equal(estDefault, 9938);
  // max (clamped to 2100): (2000 + 256) * 5500 + 2100 * 36400 = 12_408_000 + 76_440_000 = 88_848_000 -> floor(10000 - 88.848) = 9911
  assert.equal(estMax, 9911);

  // Lower clamp to 128
  const poolClampLow = quota({ FREE_CF_TOKEN: "quota-opt-test" });
  await poolClampLow.reserve("127.0.0.1", "flash", 2000, 10);
  // (2000 + 256) * 5500 + 128 * 36400 = 12_408_000 + 4_659_200 = 17_067_200 -> floor(10000 - 17.0672) = 9982
  assert.equal((await poolClampLow.status()).estimate, 9982);
});

test("omitted upstream result.usage settles conservatively from answer length and refunds unused neurons", async t => {
  const shortAnswer = "Всё чисто.";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: shortAnswer } }] }) // no usage field!
  );
  const pool = quota({ FREE_CF_TOKEN: "usage-fallback-test" });
  const env = makeEnv({ freePool: pool });

  // Spy on reserve to see how much was held vs final remaining estimate
  let heldEstimateAfterReserve = null;
  const origReserve = pool.reserve.bind(pool);
  pool.reserve = async (...args) => {
    const ticket = await origReserve(...args);
    heldEstimateAfterReserve = (await pool.status()).estimate;
    return ticket;
  };

  const res = await ask({ model: "flash", question: "", context: { ...baseContext } }, env);
  assert.equal(res.status, 200);
  const finalEstimate = (await pool.status()).estimate;

  assert.notEqual(heldEstimateAfterReserve, null);
  assert.ok(
    finalEstimate > heldEstimateAfterReserve,
    `Fallback settlement should refund unused reserved neurons (held=${heldEstimateAfterReserve}, final=${finalEstimate})`
  );
  // Full 1350-token reservation holds ~60+ neurons, while short answer settles to ~10 neurons
  assert.ok(finalEstimate - heldEstimateAfterReserve >= 35);
});

test("aiPending deduplicates 10 concurrent identical requests BEFORE pool.reserve() (only 1 reservation)", async t => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    await new Promise(r => setTimeout(r, 30));
    return Response.json({
      choices: [{ message: { content: "Единый ответ для всех." } }],
      usage: { prompt_tokens: 400, completion_tokens: 40 },
    });
  });

  const basePool = quota({ FREE_CF_TOKEN: "dedup-test" });
  let reserveCalls = 0;
  const spyPool = {
    async reserve(...args) {
      reserveCalls++;
      return basePool.reserve(...args);
    },
    status: () => basePool.status(),
  };
  const env = makeEnv({ freePool: spyPool });
  const payload = { model: "flash", question: "Оцени качество проекта", context: { ...baseContext } };

  const responses = await Promise.all(Array.from({ length: 10 }, () => ask(payload, env)));
  for (const r of responses) {
    assert.equal(r.status, 200);
    assert.equal((await r.json()).answer, "Единый ответ для всех.");
  }
  assert.equal(reserveCalls, 1, "pool.reserve must be called exactly once for 10 concurrent identical requests");
  assert.equal(fetchMock.mock.callCount(), 1, "upstream fetch must be called exactly once");
  assert.equal((await basePool.status()).requests, 29, "only 1 minute-budget slot consumed");
});

test("normalized whitespace/case cache hit preserves exact question for model and expands LRU to 128 entries", async t => {
  let seq = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    seq++;
    return Response.json({ choices: [{ message: { content: "Ответ #" + seq } }] });
  });
  const env = makeEnv();

  // First call with extra spaces and uppercase
  const originalQuestion = "  Почему   Падает   Сборка?  ";
  const r1 = await (await ask({ model: "gemma", question: originalQuestion, context: { ...baseContext } }, env)).json();
  assert.equal(r1.answer, "Ответ #1");
  assert.equal(r1.cached, undefined);
  // Model still received exact trimmed question (casing preserved)
  const sent1 = JSON.parse(JSON.parse(mock.mock.calls[0].arguments[1].body).messages[1].content);
  assert.equal(sent1.question, originalQuestion.trim());

  // Second call with normalized whitespace/case hits cache with 0 upstream calls
  const r2 = await (await ask({ model: "gemma", question: "почему падает сборка?", context: { ...baseContext } }, env)).json();
  assert.equal(r2.answer, "Ответ #1");
  assert.equal(r2.cached, true);
  assert.equal(mock.mock.callCount(), 1);

  // Verify 128-entry LRU capacity: fill 127 more distinct entries (total 128) -> entry #1 must still be cached!
  // Use a fresh env to isolate provider rate limit (30/min on Cloudflare) across 128 calls -> mock Date.now or batch across time.
  let fakeNow = Date.now();
  t.mock.method(Date, "now", () => fakeNow);
  const lruEnv = makeEnv();
  for (let i = 0; i < 128; i++) {
    if (i > 0 && i % 25 === 0) fakeNow += 61_000; // advance 61s to reset per-minute budget, well within 3600s TTL
    const res = await ask({ model: "gemma", question: `вопрос номер ${i}`, context: { ...baseContext } }, lruEnv);
    assert.equal(res.status, 200);
  }
  const callsAfterFill = mock.mock.callCount();
  // Entry 0 must still be in the 128-entry cache (and still valid after ~5 minutes, proving TTL > 15 min too)
  fakeNow += 1_500_000; // +25 min (total ~30 min < 60 min TTL)
  const hit0 = await (await ask({ model: "gemma", question: "вопрос номер 0", context: { ...baseContext } }, lruEnv)).json();
  assert.equal(hit0.cached, true);
  assert.equal(mock.mock.callCount(), callsAfterFill, "entry 0 must stay cached within 128-entry capacity and 60-min TTL");

  // Adding a 129th entry evicts the least-recently-used entry (entry 1, since entry 0 was just touched)
  const res128 = await ask({ model: "gemma", question: "вопрос номер 128", context: { ...baseContext } }, lruEnv);
  assert.equal(res128.status, 200);
  assert.equal(mock.mock.callCount(), callsAfterFill + 1);

  const evicted1 = await (await ask({ model: "gemma", question: "вопрос номер 1", context: { ...baseContext } }, lruEnv)).json();
  assert.equal(evicted1.cached, undefined, "entry 1 should be evicted after exceeding 128 entries");
  assert.equal(mock.mock.callCount(), callsAfterFill + 2);
});

test("Valkey shared AI cache hits across separate env objects with 0 upstream calls and 0 neurons spent", async t => {
  const store = new Map();
  const setCalls = [];
  const fakeValkey = {
    isReady: true,
    async get(key) {
      return store.get(key) ?? null;
    },
    async set(key, value, opts) {
      setCalls.push({ key, opts });
      store.set(key, value);
      return "OK";
    },
  };

  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      choices: [{ message: { content: "Общий кэшированный разбор" } }],
      usage: { prompt_tokens: 500, completion_tokens: 50 },
    })
  );

  const snippets = [{ path: "server/worker.mjs", text: "export const ok = true;", startLine: 1, endLine: 1, partial: false }];
  const payload = { model: "gemma", question: "Разбери код", context: { ...baseContext, snippets } };

  // Worker instance A populates shared Valkey cache
  const poolA = quota({ FREE_CF_TOKEN: "valkey-a" });
  const envA = makeEnv({ freePool: poolA, __aiCacheClient: fakeValkey });
  const resA = await (await ask(payload, envA)).json();
  assert.equal(resA.answer, "Общий кэшированный разбор");
  assert.equal(resA.cached, undefined);
  assert.deepEqual(resA.analyzedFiles, [{ path: "server/worker.mjs", startLine: 1, endLine: 1, partial: false }]);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(setCalls.length, 1);
  assert.match(setCalls[0].key, /^rs:ai:v1:[0-9a-f]{64}$/);
  assert.deepEqual(setCalls[0].opts, { EX: 3600 });

  // Separate worker instance B (different env object -> empty in-memory LRU!) hits Valkey BEFORE pool.reserve()
  let reserveCalledOnB = 0;
  const poolB = {
    async reserve() {
      reserveCalledOnB++;
      throw new Error("should not reserve on shared cache hit");
    },
  };
  const envB = makeEnv({ freePool: poolB, __aiCacheClient: fakeValkey });
  const resB = await (await ask({ ...payload, question: "  РАЗБЕРИ   КОД " }, envB)).json();
  assert.equal(resB.answer, "Общий кэшированный разбор");
  assert.equal(resB.cached, true);
  assert.deepEqual(resB.analyzedFiles, resA.analyzedFiles);
  assert.equal(mock.mock.callCount(), 1, "0 upstream calls on Valkey hit");
  assert.equal(reserveCalledOnB, 0, "0 neurons reserved on Valkey hit");

  // Truncated answers (finish_reason === "length") are NOT written to Valkey
  mock.mock.mockImplementationOnce(async () =>
    Response.json({
      choices: [{ finish_reason: "length", message: { content: "Неполный ответ" } }],
      usage: { prompt_tokens: 200, completion_tokens: 200 },
    })
  );
  const truncRes = await (await ask({ ...payload, question: "Другой вопрос" }, envA)).json();
  assert.match(truncRes.answer, /Ответ сокращён/);
  assert.equal(setCalls.length, 1, "truncated answer must not be written to shared cache");

  // Broken/failing Valkey client is silently ignored and does not break inference
  const brokenValkey = {
    isReady: true,
    async get() { throw new Error("ECONNRESET"); },
    async set() { throw new Error("ECONNRESET"); },
  };
  const envC = makeEnv({ __aiCacheClient: brokenValkey });
  const resC = await (await ask({ ...payload, question: "Запрос при сбое Valkey" }, envC)).json();
  assert.equal(resC.answer, "Общий кэшированный разбор");
});

test("post-secret-scan context compaction prunes follow-up README, narrows mentioned files, trims trailing spaces, strips empty fields, and still blocks secrets with 400", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: "Компактный разбор." } }] })
  );
  const env = makeEnv();

  const fileA = { path: "src/auth.mjs", text: "export function login() {   \n  return true;\t \n}", startLine: 10 };
  const fileB = { path: "src/unrelated.mjs", text: "export const big = 'data';\n".repeat(30), startLine: 1 };

  // 1. Follow-up question NOT asking about README + explicitly mentioning src/auth.mjs + null/empty fields
  const res1 = await ask({
    model: "gemma",
    question: "Как работает функция login в src/auth.mjs?",
    context: {
      ...baseContext,
      description: "",
      license: null,
      languages: {},
      files: [],
      conversation: [{ question: "О чём проект?", answer: "Это сервис авторизации." }],
      snippets: [fileA, fileB],
    },
  }, env);
  assert.equal(res1.status, 200);
  const sent1 = JSON.parse(JSON.parse(mock.mock.calls.at(-1).arguments[1].body).messages[1].content);
  assert.equal(sent1.context.readme, undefined, "follow-up should drop README when not asking about README");
  assert.equal(sent1.context.description, undefined, "empty string stripped");
  assert.equal(sent1.context.license, undefined, "null stripped");
  assert.equal(sent1.context.languages, undefined, "empty object stripped");
  assert.equal(sent1.context.files, undefined, "empty array stripped");
  assert.equal(sent1.context.snippets.length, 1, "snippets narrowed to mentioned file");
  assert.equal(sent1.context.snippets[0].path, "src/auth.mjs");
  assert.equal(sent1.context.snippets[0].text, "export function login() {\n  return true;\n}", "trailing spaces trimmed while preserving every newline");
  assert.equal(sent1.context.snippets[0].text.split("\n").length, fileA.text.split("\n").length, "line count unchanged");

  // 2. Follow-up question asking about README keeps README
  const res2 = await ask({
    model: "gemma",
    question: "Что написано в README про установку?",
    context: {
      ...baseContext,
      conversation: [{ question: "О чём проект?", answer: "Это сервис авторизации." }],
    },
  }, env);
  assert.equal(res2.status, 200);
  const sent2 = JSON.parse(JSON.parse(mock.mock.calls.at(-1).arguments[1].body).messages[1].content);
  assert.ok(typeof sent2.context.readme === "string" && sent2.context.readme.includes("Demo Project"), "README kept when question asks about README/установка");

  const callsBeforeSecrets = mock.mock.callCount();

  // 3. Secret inside README that WOULD be pruned on follow-up MUST STILL be blocked with 400!
  const secretReadmeRes = await ask({
    model: "gemma",
    question: "Как работает src/auth.mjs?",
    context: {
      ...baseContext,
      readme: "token: ghp_1234567890abcdefghij1234567890",
      conversation: [{ question: "Первый вопрос", answer: "Ответ" }],
      snippets: [fileA],
    },
  }, env);
  assert.equal(secretReadmeRes.status, 400, "secret in pruned README must still be blocked with 400");

  // 4. Secret inside an unmentioned snippet that WOULD be pruned MUST STILL be blocked with 400!
  const secretSnippetRes = await ask({
    model: "gemma",
    question: "Как работает src/auth.mjs?",
    context: {
      ...baseContext,
      snippets: [
        fileA,
        { path: "src/unrelated.mjs", text: "const api_key = 'sk-proj1234567890abcdefghij123456';" },
      ],
    },
  }, env);
  assert.equal(secretSnippetRes.status, 400, "secret in pruned snippet must still be blocked with 400");
  assert.equal(mock.mock.callCount(), callsBeforeSecrets, "no upstream fetch on secret rejection");
});
