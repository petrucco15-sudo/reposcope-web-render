import test from "node:test";
import assert from "node:assert/strict";
import { aiMentions, analyze, healthScore, parseTarget } from "../public/github.mjs";

const now = Date.parse("2026-02-01T00:00:00Z");
const base = {
  repository: { archived: false, license: { name: "MIT" } },
  lastCommit: new Date(now).toISOString(),
  contributorCount: 3, releaseCount: 1, hasReadme: true, hasTests: true,
  ci: { checked: 5, passed: 5, latest: "success" },
};
const score = diff => healthScore({ ...base, ...diff }, now);

test("issue count does not reward backlog or penalize a zero count", () => {
  for (const issueCount of [null, 0, 1, 100, 9999]) assert.equal(score({ issueCount }).total, 100);
});

test("archived projects never receive a positive recommendation", () => {
  const result = score({ repository: { ...base.repository, archived: true } });
  assert.equal(result.total, null);
  assert.match(result.warnings[0], /архиве/);
});

test("missing metrics, zero values and failed CI are distinct", () => {
  assert.equal(score({ ci: null }).coverage, 80);
  assert.equal(score({ ci: null }).preliminary, true);
  assert.equal(score({ hasTests: false }).total, 85);
  assert.equal(score({ ci: null, hasTests: null, lastCommit: undefined }).total, null);
  assert.equal(score({ lastCommit: null }).total, 75);
  const failed = score({ ci: { checked: 5, passed: 2 } });
  assert.equal(failed.coverage, 100);
  assert.equal(failed.total, 88);
  assert.match(failed.warnings[0], /ошибки/);
});

for (const days of [0, 30, 31, 90, 91, 365, 366]) {
  test("activity threshold at " + days + " days", () => {
    const lastCommit = new Date(now - days * 86_400_000).toISOString();
    assert.equal(score({ lastCommit }).total, days <= 30 ? 100 : days <= 90 ? 95 : days <= 365 ? 87 : 79);
  });
}

const target = parseTarget("https://github.com/acme/demo.git");
const responses = {
  "/repos/acme/demo": { full_name: "acme/demo", default_branch: "release/one", has_issues: false, license: null },
  "/repos/acme/demo/commits": [{ sha: "abc", commit: { committer: { date: base.lastCommit } } }],
  "/repos/acme/demo/languages": { Python: 1 },
  "/repos/acme/demo/releases": [],
  "/repos/acme/demo/readme": 404,
  "/repos/acme/demo/contributors": [{ login: "sam" }],
  "/repos/acme/demo/actions/runs": { workflow_runs: [
    { id: 8, status: "completed", conclusion: "failure" },
    { id: 7, status: "in_progress", conclusion: null },
    { id: 6, status: "completed", conclusion: "success" },
  ] },
  "/search/issues": { incomplete_results: false, total_count: 7 },
};

function mockGitHub(t, overrides) {
  const calls = [];
  const data = { ...responses, ...overrides };
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const path = new URL(url, "https://example.test").pathname;
    const value = data[path] ?? 500;
    return typeof value === "number" ? Response.json({}, { status: value }) : Response.json(value);
  });
  return calls;
}

test("reports the actual latest run and signs of tests, skips disabled Issues", async t => {
  const calls = mockGitHub(t, { "/repos/acme/demo/git/trees/HEAD": {
    tree: [{ type: "blob", path: "vendor/tests/test.py" }, { type: "blob", path: "src/auth.test.ts" }],
  } });
  const result = await analyze(target, new AbortController().signal);
  assert.equal(result.issueCount, null);
  assert.equal(result.pullCount, 7);
  assert.equal(result.commitSha, "abc");
  assert.equal(result.hasReadme, false);
  assert.equal(result.testPath, "src/auth.test.ts");
  assert.equal(result.ci.checked, 2);
  assert.equal(result.ci.passed, 1);
  assert.equal(result.ci.latest, "failure");
  assert.ok(calls.some(url => url.endsWith("/actions/runs?branch=release%2Fone&event=push&per_page=5")));
  assert.equal(calls.filter(url => url.includes("/search/issues")).length, 1);
});

test("truncated tree and inaccessible runs remain unknown", async t => {
  mockGitHub(t, { "/repos/acme/demo/git/trees/HEAD": { truncated: true, tree: [] },
    "/repos/acme/demo/actions/runs": 403, "/repos/acme/demo/readme": 403 });
  const result = await analyze(target, new AbortController().signal);
  assert.equal(result.hasTests, null);
  assert.equal(result.ci, null);
  assert.equal(result.hasReadme, undefined);
  assert.equal(result.score.total, null);
});

test("guest quota exhaustion never retries through Render", async t => {
  const calls = mockGitHub(t, { "/repos/acme/demo": 429 });
  await assert.rejects(analyze(target, new AbortController().signal), /Лимит/);
  assert.deepEqual(calls,["https://api.github.com/repos/acme/demo"]);
});

test("oversized tree or broken README does not hide the rest of the report", async t => {
  mockGitHub(t, {
    "/repos/acme/demo/git/trees/HEAD": { tree: [], padding: "x".repeat(5 * 1024 * 1024) },
    "/repos/acme/demo/readme": { content: "#", encoding: "base64" },
  });
  const result = await analyze(target, new AbortController().signal);
  assert.equal(result.hasTests, null);
  assert.equal(result.readme, "");
  assert.equal(result.commitSha, "abc");
});

test('unclassified license is reported as unknown', () => {
  const unknown=score({repository:{license:{spdx_id:'NOASSERTION'}}});
  assert.equal(unknown.coverage,90);
  assert.equal(unknown.breakdown.find(row=>row[0]==='Лицензия')[1],null);
});

test("activity uses the latest 100 commits and keeps the original score", async t => {
  const calls = mockGitHub(t, {});
  const signal = new AbortController().signal;
  const report = await analyze(target, signal, true);
  assert.deepEqual(report.commitDates, [base.lastCommit]);
  assert.ok(calls.some(url => url.endsWith("/commits?per_page=100")));
  const original = await analyze(target, signal);
  assert.deepEqual(report.score, original.score);
  assert.equal(original.commitDates, undefined);
});

test("a failed activity request falls back to the head without drawing a partial chart", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/commits?per_page=100")) return Response.json({}, {status: 500});
    return Response.json(responses[new URL(url).pathname] ?? {});
  });
  const report = await analyze(target, new AbortController().signal, true);
  assert.equal(report.commitSha, "abc");
  assert.equal(report.commitDates, undefined);
});

test("AI mentions use word boundaries, not arbitrary bots or substrings", () => {
  for (const word of ["ИИ", "AI-powered", "нейросетями", "искусственного интеллекта", "ChatGPT", "GitHub Copilot", "GPT-4o", "DeepSeek", "Claude Code", "Gemini", "Cursor AI"]) {
    assert.equal(aiMentions(word, []).length, 1, word);
  }
  for (const login of ["copilot-swe-agent[bot]", "claude[bot]", "cursor[bot]", "github-actions[bot]"]) {
    assert.equal(aiMentions("", [{login}]).length, login === "github-actions[bot]" ? 0 : 1);
  }
  assert.deepEqual(aiMentions("main email available документации cursor: pointer", [{login:"dependabot[bot]"}]), []);
  assert.equal(aiMentions("OpenAI", [{name:"Codex"}]).length, 2);
});

test("README and contributor markers leave all rating fields intact", async t => {
  const data = {content:btoa("ordinary docs"), encoding:"base64"};
  const users = [{login:"person"}];
  mockGitHub(t, {"/repos/acme/demo/readme": data, "/repos/acme/demo/contributors":users});
  const run = () => analyze(target, new AbortController().signal);
  const original = await run();
  assert.deepEqual(original.aiMentions, []);
  data.content = btoa("x".repeat(52000) + " ChatGPT");
  users[0].login = "copilot[bot]";
  const marked = await run();
  assert.equal(marked.aiMentions.length, 2);
  assert.deepEqual(marked.score, original.score);
});

test("Russian declensions and slang work in README and contributor names", () => {
  const cases = [
    "нейронка нейронки нейронке нейронку нейронкой нейронкою нейронок нейронкам нейронками нейронках",
    "нейросеть нейросети нейросетью нейросетей нейросетям нейросетями нейросетях",
    "Клод Клода Клоду Клодом Клоде Грока ГигаЧатом ДипСиком Копайлота Копилотом",
    "нейруха нейрухой нейросеткой нейроночек нейросеточек нейронок ИИшкой ГПТшкой",
    "Джемини Джеминай Квеном Перплексити Миджорни Олламой Антигравити",
    "завайбкодил вайбкодингом навайбкодила вайбкодерами вайбкодить",
    "ЧатГПТ ЧатГПТом ЧатДжиПиТи ЖПТ ЯндексGPT Гига-Чата Дип‑Сиком"
  ].flatMap(line => line.split(" "));
  cases.push("НЕЙРОННЫМИ СЕТЯМИ", "искусственным интеллектом", "большой языковой моделью",
    "Клод Код", "вайб-кодинга", "Алиса AI", "написал в Курсоре", "сделано Кодексом",
    "нейросетевой", "Яндекс Алисы", "Сбер Кандинский", "Джи Пи Ти", "ИИ-агент");
  for (const word of cases) {
    assert.equal(aiMentions("«"+word+"»", [])[0]?.startsWith("README · "), true, word);
    assert.deepEqual(aiMentions("", [{name:word}]), ["Участники · "+word], word);
  }
  assert.deepEqual(aiMentions("Курсор мыши, нейрон мозга, Гражданский кодекс, Алиса в стране чудес, документации, вайб, пилот, сети связи", []), []);
  assert.deepEqual(aiMentions("с Дип‑Сиком", []), ["README · Дип‑Сиком"]);
});

test("a rate limited activity request marks missing data and skips the head retry", async t => {
  const calls = mockGitHub(t, { "/repos/acme/demo/commits": 429 });
  const result = await analyze(target, new AbortController().signal, true);
  assert.equal(result.rateLimited, true);
  assert.equal(result.commitDates, undefined);
  assert.equal(calls.filter(url => url.includes("/commits?")).length, 1);
});
