import test from "node:test";
import assert from "node:assert/strict";
import { aiMentions, analyze, healthScore, parseTarget } from "../public/github.mjs";

const now = Date.parse("2026-02-01T00:00:00Z");
const richReadme = "# Demo\n\n## Overview\n\n" + "Detailed project documentation for testing README depth. ".repeat(16);
const base = {
  repository: { archived: false, license: { name: "MIT" } },
  lastCommit: new Date(now).toISOString(),
  contributorCount: 10,
  releaseCount: 2,
  releases: [{ published_at: new Date(now - 10 * 86_400_000).toISOString() }],
  hasReadme: true,
  readme: richReadme,
  hasTests: true,
  testCount: 3,
  ci: { checked: 5, passed: 5, latest: "success" },
};
const score = diff => healthScore({ ...base, ...diff }, now);
const rowOf = (result, label) => result.breakdown.find(row => row[0] === label);

test("web-3 baseline reaches 100 with full 100-point weight distribution", () => {
  const result = score({});
  assert.equal(result.version, "web-3");
  assert.equal(result.total, 100);
  assert.equal(result.coverage, 100);
  assert.equal(result.preliminary, false);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.breakdown.reduce((sum, [, , max]) => sum + max, 0), 100);
  assert.deepEqual(result.breakdown.map(([label, , max]) => [label, max]), [
    ["Активность", 25],
    ["GitHub Actions", 25],
    ["Файлы тестов", 15],
    ["Участники", 10],
    ["Релизы", 10],
    ["README", 8],
    ["Лицензия", 7],
  ]);
});

test("issue count does not reward backlog or penalize a zero count", () => {
  for (const issueCount of [null, 0, 1, 100, 9999]) assert.equal(score({ issueCount }).total, 100);
});

test("archived projects never receive a positive recommendation", () => {
  const result = score({ repository: { ...base.repository, archived: true } });
  assert.equal(result.total, null);
  assert.match(result.warnings[0], /архиве/);
});

test("missing metrics, zero values, coverage <70% and failed CI are distinct", () => {
  const noCiAccess = score({ ci: null });
  assert.equal(noCiAccess.coverage, 75);
  assert.equal(noCiAccess.preliminary, true);
  assert.equal(noCiAccess.total, 100);
  assert.equal(rowOf(noCiAccess, "GitHub Actions")[1], null);

  const noCiRuns = score({ ci: { checked: 0, passed: 0, latest: null } });
  assert.equal(noCiRuns.coverage, 100);
  assert.equal(rowOf(noCiRuns, "GitHub Actions")[1], 0);
  assert.equal(noCiRuns.total, 75);
  assert.ok(noCiRuns.warnings.some(w => /GitHub Actions.*не настроены/.test(w)));

  const below70 = score({ ci: null, repository: { archived: false } });
  assert.equal(below70.coverage, 68);
  assert.equal(below70.total, null);
  assert.ok(below70.warnings.some(w => /70%/.test(w)));

  assert.equal(score({ ci: null, hasTests: null }).total, null);
  assert.equal(score({ lastCommit: null }).total, 75);
  assert.equal(rowOf(score({ lastCommit: null }), "Активность")[3], "В репозитории нет коммитов.");
  assert.equal(score({ lastCommit: undefined }).coverage, 75);

  const pastFailed = score({ ci: { checked: 5, passed: 4, latest: "success" } });
  assert.equal(pastFailed.coverage, 100);
  assert.equal(rowOf(pastFailed, "GitHub Actions")[1], 20);
  assert.equal(pastFailed.total, 95);
  assert.match(pastFailed.warnings[0], /ошибки/);

  const latestFailed = score({ ci: { checked: 5, passed: 4, latest: "failure" } });
  assert.equal(rowOf(latestFailed, "GitHub Actions")[1], 15);
  assert.match(rowOf(latestFailed, "GitHub Actions")[3], /штраф/);
  assert.equal(latestFailed.total, 75);
  assert.match(latestFailed.warnings[0], /ошибки/);

  for (const latest of ["timed_out", "startup_failure"]) {
    const capped = score({ ci: { checked: 5, passed: 4, latest } });
    assert.equal(rowOf(capped, "GitHub Actions")[1], 15);
    assert.equal(capped.total, 75);
  }

  const actionReq = score({ ci: { checked: 5, passed: 4, latest: "action_required" } });
  assert.equal(rowOf(actionReq, "GitHub Actions")[1], 15);
  assert.equal(actionReq.total, 90);
  assert.match(actionReq.warnings[0], /ошибки/);

  const zeroCi = score({ ci: { checked: 5, passed: 0, latest: "failure" } });
  assert.equal(rowOf(zeroCi, "GitHub Actions")[1], 0);
  assert.equal(zeroCi.total, 75);
});

for (const [days, expectedActivity, expectedTotal] of [
  [0, 25, 100],
  [14, 25, 100],
  [15, 20, 95],
  [30, 20, 95],
  [31, 12, 87],
  [90, 12, 87],
  [91, 6, 81],
  [180, 6, 81],
  [181, 2, 77],
  [365, 2, 77],
  [366, 0, 55],
]) {
  test("activity threshold at " + days + " days", () => {
    const lastCommit = new Date(now - days * 86_400_000).toISOString();
    const result = score({ lastCommit });
    assert.equal(rowOf(result, "Активность")[1], expectedActivity);
    assert.equal(result.total, expectedTotal);
    if (days > 365) {
      assert.ok(result.warnings.some(w => /55 баллами/.test(w)));
    } else {
      assert.equal(result.warnings.some(w => /55 баллами/.test(w)), false);
    }
  });
}

test("test file count thresholds and missing test warning", () => {
  const none = score({ hasTests: false, testCount: 0 });
  assert.equal(rowOf(none, "Файлы тестов")[1], 0);
  assert.equal(none.total, 85);
  assert.ok(none.warnings.some(w => /файлы тестов/.test(w)));

  const one = score({ hasTests: true, testCount: 1 });
  assert.equal(rowOf(one, "Файлы тестов")[1], 9);
  assert.match(rowOf(one, "Файлы тестов")[3], /Найдено файлов тестов: 1/);
  assert.equal(one.total, 94);

  const two = score({ hasTests: true, testCount: 2 });
  assert.equal(rowOf(two, "Файлы тестов")[1], 9);

  const three = score({ hasTests: true, testCount: 3 });
  assert.equal(rowOf(three, "Файлы тестов")[1], 15);
  assert.equal(three.total, 100);

  const legacy = score({ hasTests: true, testCount: undefined });
  assert.equal(rowOf(legacy, "Файлы тестов")[1], 12);
  assert.equal(legacy.total, 97);

  const unknown = score({ hasTests: null, testCount: null });
  assert.equal(rowOf(unknown, "Файлы тестов")[1], null);
  assert.equal(unknown.coverage, 85);
});

test("contributor thresholds and single-maintainer bus factor warning", () => {
  for (const [contributorCount, expected] of [
    [0, 0], [1, 2], [2, 4], [3, 6], [4, 6], [5, 8], [9, 8], [10, 10], [25, 10],
  ]) {
    const result = score({ contributorCount });
    assert.equal(rowOf(result, "Участники")[1], expected, `contributors=${contributorCount}`);
    assert.equal(result.warnings.some(w => /bus factor/.test(w)), contributorCount === 1);
  }
  const unknown = score({ contributorCount: null });
  assert.equal(rowOf(unknown, "Участники")[1], null);
  assert.equal(unknown.coverage, 90);
});

test("release count and freshness thresholds", () => {
  const day = 86_400_000;
  assert.equal(rowOf(score({ releaseCount: null, releases: undefined }), "Релизы")[1], null);
  assert.equal(rowOf(score({ releaseCount: 0, releases: [] }), "Релизы")[1], 0);
  assert.equal(rowOf(score({ releaseCount: 2, releases: [{ published_at: new Date(now - 180 * day).toISOString() }] }), "Релизы")[1], 10);
  assert.equal(rowOf(score({ releaseCount: 1, releases: [{ published_at: new Date(now - 10 * day).toISOString() }] }), "Релизы")[1], 7);
  assert.equal(rowOf(score({ releaseCount: 2, releases: [{ published_at: new Date(now - 181 * day).toISOString() }] }), "Релизы")[1], 7);
  assert.equal(rowOf(score({ releaseCount: 2, releases: [{ published_at: new Date(now - 365 * day).toISOString() }] }), "Релизы")[1], 7);
  assert.equal(rowOf(score({ releaseCount: 5, releases: [{ published_at: new Date(now - 366 * day).toISOString() }] }), "Релизы")[1], 3);
  assert.equal(rowOf(score({ releaseCount: 2, releases: undefined }), "Релизы")[1], 7);
  assert.equal(rowOf(score({ releaseCount: 1, releases: undefined }), "Релизы")[1], 5);
});

test("README depth thresholds and missing README warning", () => {
  assert.equal(rowOf(score({ hasReadme: null, readme: undefined }), "README")[1], null);
  const missing = score({ hasReadme: false, readme: "" });
  assert.equal(rowOf(missing, "README")[1], 0);
  assert.ok(missing.warnings.some(w => /Отсутствует README/.test(w)));

  assert.equal(rowOf(score({ hasReadme: true, readme: "# Stub" }), "README")[1], 1);
  assert.equal(rowOf(score({ hasReadme: true, readme: "x".repeat(150) }), "README")[1], 4);
  assert.equal(rowOf(score({ hasReadme: true, readme: "# Single heading\n" + "x".repeat(900) }), "README")[1], 4);
  assert.equal(rowOf(score({ hasReadme: true, readme: "# Title\n## Setup\n" + "x".repeat(800) }), "README")[1], 8);
  assert.equal(rowOf(score({ hasReadme: true, readme: undefined }), "README")[1], 4);
});

test("license warning and unclassified license handling", () => {
  const noLicense = score({ repository: { archived: false, license: null } });
  assert.equal(rowOf(noLicense, "Лицензия")[1], 0);
  assert.equal(noLicense.total, 93);
  assert.ok(noLicense.warnings.some(w => /Лицензия не указана/.test(w)));

  const unknown = score({ repository: { archived: false, license: { spdx_id: "NOASSERTION" } } });
  assert.equal(unknown.coverage, 93);
  assert.equal(rowOf(unknown, "Лицензия")[1], null);
  assert.equal(unknown.warnings.some(w => /Лицензия не указана/.test(w)), false);
});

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

test("reports the actual latest run, testCount and signs of tests, skips disabled Issues", async t => {
  const calls = mockGitHub(t, { "/repos/acme/demo/git/trees/HEAD": {
    tree: [
      { type: "blob", path: "vendor/tests/test.py" },
      { type: "blob", path: "src/auth.test.ts" },
      { type: "blob", path: "tests/api.test.ts" },
      { type: "blob", path: "tests/ui.spec.ts" },
    ],
  } });
  const result = await analyze(target, new AbortController().signal);
  assert.equal(result.issueCount, null);
  assert.equal(result.pullCount, 7);
  assert.equal(result.commitSha, "abc");
  assert.equal(result.hasReadme, false);
  assert.equal(result.testPath, "src/auth.test.ts");
  assert.equal(result.testCount, 3);
  assert.equal(result.ci.checked, 2);
  assert.equal(result.ci.passed, 1);
  assert.equal(result.ci.latest, "failure");
  assert.ok(calls.some(url => url.endsWith("/actions/runs?branch=release%2Fone&event=push&per_page=5")));
  assert.equal(calls.filter(url => url.includes("/search/issues")).length, 1);
});

test("sourceFiles includes manifests/CI with strict priority and excludes secrets and lockfiles", async t => {
  const sha = "a".repeat(40);
  const blob = path => ({ type: "blob", size: 420, sha, path });
  mockGitHub(t, { "/repos/acme/demo/git/trees/HEAD": {
    tree: [
      blob("tests/app.test.js"),
      blob("utils/format.js"),
      blob("package.json"),
      blob("pyproject.toml"),
      blob("Cargo.toml"),
      blob("go.mod"),
      blob("Dockerfile"),
      blob(".github/workflows/ci.yml"),
      blob("src/router.js"),
      blob("index.js"),
      blob("package-lock.json"),
      blob("Cargo.lock"),
      blob("go.sum"),
      blob(".env"),
      blob(".env.production"),
      blob(".eslintrc.js"),
      blob(".github/workflows/secret-sync.yml"),
      blob("node_modules/pkg/package.json"),
      blob("config/credentials.js"),
    ],
  } });
  const result = await analyze(target, new AbortController().signal);
  const paths = result.sourceFiles.map(f => f.path);
  assert.deepEqual(paths, [
    "index.js",
    "src/router.js",
    "go.mod",
    "Cargo.toml",
    "Dockerfile",
    "package.json",
    "pyproject.toml",
    ".github/workflows/ci.yml",
    "utils/format.js",
    "tests/app.test.js",
  ]);
});

test("truncated tree and inaccessible runs remain unknown", async t => {
  mockGitHub(t, { "/repos/acme/demo/git/trees/HEAD": { truncated: true, tree: [] },
    "/repos/acme/demo/actions/runs": 403, "/repos/acme/demo/readme": 403 });
  const result = await analyze(target, new AbortController().signal);
  assert.equal(result.hasTests, null);
  assert.equal(result.testCount, null);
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
  assert.equal(result.testCount, null);
  assert.equal(result.readme, "");
  assert.equal(result.commitSha, "abc");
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

test("AI mentions require usage/authorship context and ignore negations or 'for AI' tools", () => {
  for (const phrase of [
    "Built with Claude Code",
    "Generated by ChatGPT",
    "Проект использует ИИ",
    "Написано с помощью нейросетями",
    "Сделано через DeepSeek",
    "Powered by Gemini",
    "вайбкодинг проект",
    "vibe-coded app",
  ]) {
    assert.equal(aiMentions(phrase, []).length, 1, phrase);
  }
  for (const nonUsage of [
    "OpenAI API client",
    "Library for AI",
    "Инструмент для ИИ",
    "Написан вручную без ИИ",
    "No AI used in this project",
    "Hand-coded without AI",
    "![A vibecoded dashboard unslopping itself](img.webp)",
    "unslop is a skill for Claude Code that turns vibecoded, AI-looking UI into a designed interface.",
    "main email available документации cursor: pointer",
    "ChatGPT",
  ]) {
    assert.deepEqual(aiMentions(nonUsage, []), [], nonUsage);
  }
  for (const login of ["copilot-swe-agent[bot]", "claude[bot]", "cursor[bot]", "github-actions[bot]"]) {
    assert.equal(aiMentions("", [{login}]).length, login === "github-actions[bot]" ? 0 : 1);
  }
  assert.equal(aiMentions("Created with OpenAI", [{name:"Codex"}]).length, 2);
  assert.deepEqual(
    aiMentions("", [{ login: "copilot[bot]" }, { login: "claude[bot]" }, { login: "copilot[bot]" }]),
    ["Участники · copilot[bot]", "Участники · claude[bot]"],
  );
});

test("README and contributor markers leave all rating fields intact", async t => {
  const data = {content:btoa("x".repeat(52000) + " ordinary docs"), encoding:"base64"};
  const users = [{login:"person"}];
  mockGitHub(t, {"/repos/acme/demo/readme": data, "/repos/acme/demo/contributors":users});
  const run = () => analyze(target, new AbortController().signal);
  const original = await run();
  assert.deepEqual(original.aiMentions, []);
  data.content = btoa("x".repeat(52000) + " Generated with ChatGPT");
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
    assert.equal(aiMentions("Написано с помощью «"+word+"»", [])[0]?.startsWith("README · "), true, word);
    assert.deepEqual(aiMentions("", [{name:word}]), ["Участники · "+word], word);
  }
  assert.deepEqual(aiMentions("Курсор мыши, нейрон мозга, Гражданский кодекс, Алиса в стране чудес, документации, вайб, пилот, сети связи", []), []);
  assert.deepEqual(aiMentions("Сделано с Дип‑Сиком", []), ["README · Дип‑Сиком"]);
});

test("a rate limited activity request marks missing data and skips the head retry", async t => {
  const calls = mockGitHub(t, { "/repos/acme/demo/commits": 429 });
  const result = await analyze(target, new AbortController().signal, true);
  assert.equal(result.rateLimited, true);
  assert.equal(result.commitDates, undefined);
  assert.equal(calls.filter(url => url.includes("/commits?")).length, 1);
});

test("guest requests automatically retry transient network drops and 503 responses", async t => {
  let repoAttempts = 0;
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path === "/repos/acme/demo") {
      repoAttempts += 1;
      if (repoAttempts === 1) throw new TypeError("TLS EOF");
      if (repoAttempts === 2) return Response.json({}, { status: 503 });
      return Response.json({ full_name: "acme/demo", default_branch: "main", has_issues: false, license: { spdx_id: "MIT", name: "MIT" } });
    }
    if (path.endsWith("/git/trees/HEAD")) return Response.json({ tree: [] });
    if (path.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
    if (path.endsWith("/readme")) return Response.json({ encoding: "base64", content: btoa("# Demo\n\n## Info\n" + "x".repeat(900)) });
    return Response.json([]);
  });
  const result = await analyze(target, new AbortController().signal, false);
  assert.equal(repoAttempts, 3);
  assert.equal(result.repository.full_name, "acme/demo");
});

test("guest requests reject off-origin redirects", async t => {
  t.mock.method(globalThis, "fetch", async () => {
    const res = Response.json({ full_name: "acme/demo" });
    Object.defineProperty(res, "url", { value: "https://evil.example/repos/acme/demo" });
    return res;
  });
  await assert.rejects(analyze(target, new AbortController().signal, false), /Не удалось связаться с GitHub/);
});
