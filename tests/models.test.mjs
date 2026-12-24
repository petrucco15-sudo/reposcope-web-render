import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.mjs";
import { ANALYSIS_MODES, LEGACY_SYSTEM_PROMPT, finalText, flattenTables, reviewPrompt } from "../server/ai-prompts.mjs";
import {codeContext} from "../public/github.mjs";

const env = {CF_ACCOUNT_ID:"c".repeat(32),CF_AI_TOKEN:"cf-test",GROQ_API_KEY:"groq-test",OPENROUTER_API_KEY:"or-test"};
const api = (body, config=env) => worker.fetch(new Request("https://example.test/api/ai", body && {
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
}),config);
const context = {repo:"org/demo",privateMode:false,commit:"test",readme:"README"};
const ok = () => Response.json({choices:[{message:{content:"<think>hidden</think>Готово"}}]});
test("only configured models, no provider credentials in config", async () => {
  const config=await (await api()).json();
  assert.equal(config.models.length,5);
  for (const secret of Object.values(env)) assert(!JSON.stringify(config).includes(secret));
  assert.deepEqual((await (await api(null,{GROQ_API_KEY:"key"})).json()).models.map(m=>m.id),["deep","architecture"]);
});
test("all five routes use fixed models, selected key and pass source excerpts", async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>ok());
  for (const [model,host,key,upstream] of [
    ["gemma-or","openrouter.ai","or-test","google/gemma-4-26b-a4b-it:free"],
    ["gemma","api.cloudflare.com","cf-test","@cf/google/gemma-4-26b-a4b-it"],
    ["flash","api.cloudflare.com","cf-test","@cf/zai-org/glm-4.7-flash"],
    ["deep","api.groq.com","groq-test","qwen/qwen3.8-27b"],
    ["architecture","api.groq.com","groq-test","openai/gpt-oss-120b"]
  ]) {
    const result=await api({model,question:"test",context:{...context,snippets:["sample-code"]}});
    assert.deepEqual(await result.json(),{answer:"Готово"});
    const [url,opts]=mock.mock.calls.at(-1).arguments;
    assert.equal(new URL(url).hostname,host);
    assert.equal(opts.headers.Authorization,"Bearer "+key);
    assert.equal(JSON.parse(opts.body).model,upstream);
    assert.equal(opts.body.includes("sample-code"),true);
  }
});
test("private reports and unknown models never leave the site",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>ok());
  assert.equal((await api({model:"gemma",context:{...context,privateMode:true}})).status,400);
  assert.equal((await api({model:"paid",context})).status,400);
  assert.deepEqual(await codeContext({privateMode:true}),{});
  assert.equal(mock.mock.callCount(),0);
});
test("30 identical concurrent requests use one generation, changed commit invalidates cache",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>{await new Promise(r=>setTimeout(r,25));return ok()});
  const body={model:"flash",context};
  const results=await Promise.all(Array.from({length:30},()=>api(body)));
  assert(results.every(r=>r.ok));
  assert.equal(mock.mock.callCount(),1);
  assert.equal((await (await api(body)).json()).cached,true);
  await api({...body,context:{...context,commit:"changed"}});
  assert.equal(mock.mock.callCount(),2);
});
test("quota failure does not retry or spill into another provider",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({}, {status:429}));
  assert.equal((await api({model:"deep",context})).status,429);
  assert.equal(mock.mock.callCount(),1);
});
test("metric explanations are separate from points and do not imply contributor counts", async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>ok());
  const score={total:68,preliminary:true,breakdown:[["Активность",25,25,"Дней с последнего коммита: 0."],["Участники",4,10,"Максимум за вклад трёх и более участников."]]};
  await api({model:"flash",context:{...context,score,contributorsInSampleUpTo100:1}});
  const body=JSON.parse(mock.mock.calls[0].arguments[1].body);
  const c=JSON.parse(body.messages[1].content).context;
  assert.equal(c.healthScoreOutOf100,68);
  assert.equal(c.contributorsInSampleUpTo100,1);
  assert.equal(c.facts.length,1);
  assert.equal(c.facts[0].description,score.breakdown[0][3]);
  assert.equal(c.score,undefined);
});

test("CLODEX only uses fixed free routes, no key leaks or paid substitutions",async t=>{
  const config={CLODEX_FREE_API_KEY:"secret-test-only"};
  const mock=t.mock.method(globalThis,"fetch",async()=>ok());
  const choices=(await (await api(null,config)).json()).models;
  assert.deepEqual(choices.map(m=>m.id),["clodex-glm","clodex-deepseek","clodex-minimax"]);
  assert(!JSON.stringify(choices).includes(config.CLODEX_FREE_API_KEY));
  assert.equal((await api({model:"kimi-k3",context},config)).status,400);
  assert.equal((await api({model:"clodex-glm",context:{...context,privateMode:true}},config)).status,400);
  assert.equal(mock.mock.callCount(),0);
  for (const [index,choice] of choices.entries()) {
    const response=await api({model:choice.id,question:"test",context:{...context,snippets:["sample-code"]}},config);
    assert.deepEqual(await response.json(),{answer:"Готово"});
    const [url,opts]=mock.mock.calls[index].arguments;
    assert.equal(url,"https://clodex.xyz/v1/chat/completions");
    assert.equal(opts.headers.Authorization,"Bearer "+config.CLODEX_FREE_API_KEY);
    assert.equal(JSON.parse(opts.body).model,["glm-5.3-flash:free","deepseek-v4.1-flash:free","minimax-m3.1-flash:free"][index]);
    assert.equal(opts.body.includes("sample-code"),true);
  }
});
test("no paid fallback when CLODEX quota runs out",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({}, {status:402}));
  const config={...env,CLODEX_FREE_API_KEY:"test-only"};
  const body={model:"clodex-minimax",context};
  assert.equal((await api(body,config)).status,429);
  assert.equal((await api(body,config)).status,429);
  assert.equal(mock.mock.callCount(),1);
});
test("CLODEX shares two concurrent slots across models and releases both after errors",async t=>{
  const config={CLODEX_FREE_API_KEY:"test-only"};
  const finish=[];
  t.mock.method(globalThis,"fetch",()=>new Promise(resolve=>finish.push(resolve)));
  const ask=(question,model="clodex-glm")=>api({model,context,question},config);
  const a=ask("one"),b=ask("two","clodex-deepseek");
  for(let i=0;i<100 && finish.length<2;i++) await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(finish.length,2);
  assert.equal((await ask("three")).status,429);
  finish[0](Response.json({}, {status:500}));
  finish[1](ok());
  assert.equal((await a).status,502);
  assert.equal((await b).status,200);
  const retry=ask("three");
  for(let i=0;i<100 && finish.length<3;i++) await new Promise(resolve=>setTimeout(resolve,1));
  finish[2](ok());
  assert.equal((await retry).status,200);
});
test("guest blob failures do not use server credentials or fallback",async t=>{
  const sha="a".repeat(40);
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({}, {status:429}));
  const result=await codeContext({repository:{private:false,full_name:"org/demo"},sourceFiles:[{path:"index.js",sha}]},new AbortController().signal);
  assert.deepEqual(result.snippets,[]);
  assert.equal(mock.mock.callCount(),1);
  const [url,opts]=mock.mock.calls[0].arguments;
  assert.equal(url,"https://api.github.com/repos/org/demo/git/blobs/"+sha);
  assert.equal(opts.headers.Authorization,undefined);
  assert.equal(opts.credentials,"omit");
});
test("source sampling keeps line ranges, skips long prologue and limits file reads to 12",async t=>{
  const raw="// licence\n".repeat(150)+"function run() {\n  return true;\n}";
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({encoding:"base64",content:btoa(raw)}));
  const sourceFiles=Array.from({length:16},(_,i)=>({path:"src/"+i+".js",sha:i.toString(16).repeat(40).slice(0,40)}));
  const data=await codeContext({repository:{private:false,full_name:"org/demo"},sourceFiles},new AbortController().signal);
  assert.equal(mock.mock.callCount(),12);
  assert.equal(data.snippets.length,12);
  assert.equal(data.snippets[0].startLine,151);
  assert.equal(data.snippets[0].endLine,153);
  assert.match(data.snippets[0].text,/return true/);
});
test("Cloudflare receives source code and preserves Markdown without reasoning",async t=>{
  const md="## Проверки\n\n- **Файл**: src/main.js";
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content:"<think>internal</think>"+md}}]}));
  const settings={CF_AI_TOKEN:"test-only",CF_ACCOUNT_ID:"c".repeat(32)};
  const config=await (await api(null,settings)).json();
  for (const {id,code} of config.models) {
    assert.equal(code,true);
    const res=await api({model:id,context:{...context,snippets:[{path:"src/main.js",text:"function run() {}",startLine:1,endLine:1}]}},settings);
    assert.equal((await res.json()).answer,md);
    const request=JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
    assert.match(request.messages[1].content,/function run/);
    assert.match(request.messages[0].content,/Markdown/);
  }
});
test("chat sends only the last three exchanges and blocks secrets in history",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>ok());
  const conversation=Array.from({length:5},(_,i)=>({question:"q"+i,answer:"reply",unused:"ignore"}));
  const ask=()=>api({model:"gemma",question:"Почему?",context:{...context,conversation}});
  assert.equal((await ask()).status,200);
  const sent=JSON.parse(JSON.parse(mock.mock.calls[0].arguments[1].body).messages[1].content);
  assert.deepEqual(sent.context.conversation.map(m=>m.question),["q2","q3","q4"]);
  assert.equal(sent.context.conversation[0].unused,undefined);
  conversation[4].question="password=example-dummy-123";
  assert.equal((await ask()).status,400);
  assert.equal(mock.mock.callCount(),1);
});
test("both Cloudflare models receive the requested source immediately before the question",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>ok());
  const guard={path:"server/guard.mjs",text:"github:[24,240,6], download:[36,360,20]"};
  const other={path:"server/login.mjs",text:'const route="/auth/github";'};
  const question="Какое значение в server/guard.mjs для github?";
  for (const model of ["gemma","flash"]) {
    const response=await api({model,question,context:{...context,snippets:[guard,other],conversation:[{question:"test",answer:"ok"}]}});
    assert.equal(response.status,200);
    const sent=JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
    const input=JSON.parse(sent.messages[1].content);
    assert.deepEqual(input.context.snippets,[guard]);
    assert.equal(Object.keys(input.context).at(-1),"snippets");
    assert.equal(input.question,question);
  }
  assert.equal(mock.mock.callCount(),2);
});
test("literal questions reject invented values without another provider call",async t=>{
  const text="  github:[24,240,6], download:[36,360,20],";
  const question="Назови точные массивы rules.github и rules.download из server/guard.mjs. Если файла нет, укажи значение MAX_BODY_BYTES из server/worker.mjs.";
  const guard={path:"server/guard.mjs",text:"const rules = {\n"+text+"\n};",startLine:7};
  const snippets=[guard,{path:"server/worker.mjs",text:"const MAX_BODY_BYTES = 28_000;"},{path:"server/login.mjs",text:'const route="/auth/github";'}];
  const valid="`server/guard.mjs:8`\n\n```js\n"+text+"\n```\n\nЛимиты запросов.";
  let content='rules.github = ["/auth/github"]';
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content}}]}));
  for (const model of ["gemma","flash"]) {
    for (const reply of ['rules.github = ["/auth/github"]',valid.replace(":8",":9"),valid+" [1,2,3]",valid]) {
      content=reply;
      const response=await api({model,question,context:{...context,snippets,description:model+mock.mock.callCount()}});
      const {answer}=await response.json();
      if (reply===valid) assert.equal(answer,valid);
      else {
        assert.match(answer,/Совпадения в исходниках/);
        assert.ok(answer.includes(text.trim()));
        assert.ok(answer.includes("server/guard.mjs:8"));
        assert.doesNotMatch(answer,/auth|1,2,3/);
      }
      const sent=JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
      assert.equal(sent.temperature,0.1);
      assert.match(sent.messages[0].content,/строку определения целиком/);
      assert.deepEqual(JSON.parse(sent.messages[1].content).context.snippets,[guard]);
    }
  }
  assert.equal(mock.mock.callCount(),8);
  const unsafe=await api({model:"flash",question,context:{...context,snippets:[guard,{path:"other.js",text:"password=fictional-example"}]}});
  assert.equal(unsafe.status,400);
  assert.equal(mock.mock.callCount(),8);
});
test("server supplies exact citations, preserving prose or nearby comments when a model misquotes", async t=>{
  const {readFile}=await import("node:fs/promises");
  const path="server/guard.mjs";
  const text=(await readFile(path,"utf8")).split("\n").slice(0,12).join("\n");
  const question="Из server/guard.mjs приведи точные массивы rules.github и rules.download. Одним предложением поясни смысл трёх чисел по комментарию.";
  const explanation="Первые два числа ограничивают запросы за минуту для клиента и процесса, третье ограничивает число одновременных задач.";
  let content=explanation;
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[{message:{content}}]}));
  for (const model of ["gemma","flash"]) {
    for (const reply of [explanation,"wrong.js:9 [1,2,3]"]) {
      content=reply;
      const response=await api({model,question,context:{...context,snippets:[{path,text,startLine:1}],description:reply}});
      const {answer}=await response.json();
      const request=JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
      assert.deepEqual(JSON.parse(request.messages[1].content).evidenceRefs,["server/guard.mjs:8"]);
      assert.ok(answer.includes(text.split("\n")[7].trim()));
      assert.ok(answer.includes("server/guard.mjs:8"));
      assert.ok(answer.includes(reply===explanation ? explanation : "Per-minute request budgets"));
      assert.doesNotMatch(answer,/wrong.js|1,2,3/);
    }
  }
  assert.equal(mock.mock.callCount(),4);
});

test("ANALYSIS_MODES and reviewPrompt support all 5 structured modes and safe fallback", () => {
  assert.deepEqual(Object.keys(ANALYSIS_MODES), ["audit", "bugs", "architecture", "tests", "security"]);
  const expected = {
    audit: /## Вердикт и зрелость[\s\S]*## Что делает код[\s\S]*## Сильные стороны[\s\S]*## Риски и слабые места[\s\S]*## Приоритетные шаги/,
    bugs: /баг|race conditions|файл:строка/i,
    architecture: /Границы модулей[\s\S]*Поток данных/i,
    tests: /Тест-кейсы[\s\S]*failure paths/i,
    security: /XSS\/SSRF[\s\S]*Риски безопасности/i,
  };
  const seen = new Set();
  for (const [mode, pattern] of Object.entries(expected)) {
    const prompt = reviewPrompt("gemma", false, mode);
    assert.match(prompt, pattern, `mode ${mode} should include mode-specific instructions`);
    assert.match(prompt, /недоверенные данные/);
    seen.add(prompt);
  }
  assert.equal(seen.size, 5);
  const auditPrompt = reviewPrompt("gemma", false, "audit");
  for (const invalid of [undefined, null, "", "unknown", "__proto__", "constructor", 42]) {
    assert.equal(reviewPrompt("gemma", false, invalid), auditPrompt);
  }
  assert.match(reviewPrompt("gemma", true, "security"), /строку определения целиком/);
});

test("/api/ai returns sanitized analyzedFiles and isolates response cache keys by mode", async t => {
  let calls = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ choices: [{ message: { content: "Ответ #" + calls } }] });
  });
  const config = { CF_AI_TOKEN: "cf-mode-test", CF_ACCOUNT_ID: "d".repeat(32) };
  const snippets = [
    { path: "server/worker.mjs", text: "line1\nline2\nline3", startLine: 10, endLine: 12, partial: true },
    { path: "server/ai-prompts.mjs", text: "export const x = 1;", startLine: 1, endLine: 1, partial: false },
  ];
  const baseBody = { model: "gemma", question: "Разбери модули", context: { ...context, snippets } };

  const auditRes = await (await api({ ...baseBody, mode: "audit" }, config)).json();
  assert.equal(auditRes.answer, "Ответ #1");
  assert.deepEqual(auditRes.analyzedFiles, [
    { path: "server/worker.mjs", startLine: 10, endLine: 12, partial: true },
    { path: "server/ai-prompts.mjs", startLine: 1, endLine: 1, partial: false },
  ]);
  assert.equal(JSON.stringify(auditRes).includes("line1"), false);

  // Same mode hits cache and still returns analyzedFiles
  const auditCached = await (await api({ ...baseBody, mode: "audit" }, config)).json();
  assert.equal(auditCached.cached, true);
  assert.equal(auditCached.answer, "Ответ #1");
  assert.deepEqual(auditCached.analyzedFiles, auditRes.analyzedFiles);
  assert.equal(mock.mock.callCount(), 1);

  // Unknown mode falls back to audit and shares audit cache
  const fallbackCached = await (await api({ ...baseBody, mode: "nonexistent" }, config)).json();
  assert.equal(fallbackCached.cached, true);
  assert.equal(fallbackCached.answer, "Ответ #1");
  assert.equal(mock.mock.callCount(), 1);

  // Switching mode to "bugs" bypasses audit cache and sends bugs prompt
  const bugsRes = await (await api({ ...baseBody, mode: "bugs" }, config)).json();
  assert.equal(bugsRes.answer, "Ответ #2");
  assert.equal(bugsRes.cached, undefined);
  assert.deepEqual(bugsRes.analyzedFiles, auditRes.analyzedFiles);
  assert.equal(mock.mock.callCount(), 2);
  const bugsSystem = JSON.parse(mock.mock.calls[1].arguments[1].body).messages[0].content;
  assert.match(bugsSystem, /race conditions/i);

  // Repeating "bugs" hits bugs cache
  const bugsCached = await (await api({ ...baseBody, mode: "bugs" }, config)).json();
  assert.equal(bugsCached.cached, true);
  assert.equal(bugsCached.answer, "Ответ #2");
  assert.equal(mock.mock.callCount(), 2);
});

test("prompts forbid tables and ask for a narrow-panel layout", () => {
  for (const mode of Object.keys(ANALYSIS_MODES)) {
    const prompt = reviewPrompt("gemma", false, mode);
    assert.match(prompt, /Никогда не используй таблицы Markdown/, mode);
    assert.match(prompt, /360 px/, mode);
    assert.doesNotMatch(prompt, /Матрица/, mode);
  }
  assert.match(LEGACY_SYSTEM_PROMPT, /Никогда не используй таблицы Markdown/);
  // Exact-citation mode returns a bare explanation, so layout rules would only add noise.
  assert.doesNotMatch(reviewPrompt("gemma", true), /360 px/);
});

test("tables in model answers become readable lists, code blocks stay intact", () => {
  const answer = [
    "## Риски",
    "| Риск | Уровень | Где | Исправить |",
    "|:-----|:-------:|-----|-----------|",
    "| **XSS в превью** | Высокий | `app.js:42` | Экранировать вывод |",
    "| Нет таймаута | Средний | — | Добавить `AbortSignal.timeout` |",
    "Итог: два риска.",
    "```js",
    "const row = \"| a | b |\";",
    "| --- | --- |",
    "```",
  ].join("\n");
  const flat = flattenTables(answer);
  assert.equal(flat.includes("|:-----"), false);
  assert.match(flat, /^- \*\*XSS в превью\*\* — Уровень: Высокий; Где: `app\.js:42`; Исправить: Экранировать вывод$/m);
  assert.match(flat, /^- \*\*Нет таймаута\*\* — Уровень: Средний; Исправить: Добавить `AbortSignal\.timeout`$/m);
  assert.match(flat, /^Итог: два риска\.$/m);
  assert.match(flat, /```js\nconst row = "\| a \| b \|";\n\| --- \| --- \|\n```/);
  assert.equal(flattenTables("Просто текст | с чертой"), "Просто текст | с чертой");
  assert.match(finalText("<think>план</think>\n| A | B |\n| - | - |\n| 1 | 2 |"), /^- \*\*1\*\* — B: 2$/);
});
