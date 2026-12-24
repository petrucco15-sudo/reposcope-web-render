import test from "node:test";
import assert from "node:assert/strict";
import { analyze, analyzeSession, clearGithubCache, codeContext, parseTarget } from "../public/github.mjs";

const target = parseTarget("https://github.com/acme/optdemo");
const commitDate = "2026-02-01T00:00:00Z";

function makeRepoPayload(overrides = {}) {
  return {
    full_name: "acme/optdemo",
    private: false,
    visibility: "public",
    default_branch: "main",
    has_issues: true,
    open_issues_count: 5,
    size: 420,
    license: { spdx_id: "MIT", name: "MIT License" },
    ...overrides,
  };
}

function makeFixtures(overrides = {}) {
  return {
    "/repos/acme/optdemo": makeRepoPayload(overrides.repo),
    "/repos/acme/optdemo/commits": [{ sha: "abcdef1234567890", commit: { committer: { date: commitDate }, message: "feat: init" } }],
    "/repos/acme/optdemo/languages": { JavaScript: 12000 },
    "/repos/acme/optdemo/contributors": [{ login: "alice", contributions: 25 }],
    "/repos/acme/optdemo/releases": [{ tag_name: "v1.0.0", published_at: commitDate }],
    "/repos/acme/optdemo/readme": { encoding: "base64", content: btoa("# OptDemo\n\n## Usage\n\n" + "Detailed docs. ".repeat(70)) },
    "/search/issues": { incomplete_results: false, total_count: 3 },
    "/repos/acme/optdemo/actions/runs": { workflow_runs: [{ id: 101, status: "completed", conclusion: "success" }] },
    "/repos/acme/optdemo/git/trees/HEAD": { tree: [{ type: "blob", path: "tests/app.test.mjs", size: 300, sha: "a".repeat(40) }] },
    ...overrides.paths,
  };
}

function ghJson(data, { status = 200, etag, remaining = "55", extraHeaders = {} } = {}) {
  const headers = {
    "x-ratelimit-remaining": String(remaining),
    ...extraHeaders,
  };
  if (etag) headers.etag = etag;
  return Response.json(data, { status, headers });
}

test("TTL cache hit serves second analyze() with zero extra fetches and clearGithubCache() resets it", async t => {
  const fixtures = makeFixtures();
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    const body = fixtures[parsed.pathname];
    assert.notEqual(body, undefined, "Unexpected path: " + parsed.pathname);
    return ghJson(body, { etag: `W/"${parsed.pathname}-v1"` });
  });

  const first = await analyze(target, new AbortController().signal);
  const firstCount = calls.length;
  assert.ok(firstCount >= 8);
  assert.equal(first.repository.full_name, "acme/optdemo");

  const second = await analyze(target, new AbortController().signal);
  assert.equal(calls.length, firstCount, "2nd analyze() within TTL must make 0 extra fetches");
  assert.deepEqual(second.score, first.score);
  assert.equal(second.commitSha, first.commitSha);

  clearGithubCache();
  await analyze(target, new AbortController().signal);
  assert.equal(calls.length, firstCount * 2, "clearGithubCache() must invalidate cached responses");
});

test("ETag If-None-Match revalidates with 304 Not Modified after TTL expiry and refreshes TTL", async t => {
  let fakeNow = 1_700_000_000_000;
  t.mock.method(Date, "now", () => fakeNow);

  const fixtures = makeFixtures({ repo: { open_issues_count: 0 } });
  const calls = [];
  let notModifiedCount = 0;

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    const etag = `W/"${parsed.pathname}${parsed.search}-v1"`;
    const inm = init?.headers?.["If-None-Match"];
    calls.push({ url, inm });
    if (inm === etag) {
      notModifiedCount += 1;
      return new Response(null, { status: 304, headers: { etag, "x-ratelimit-remaining": "55" } });
    }
    const body = fixtures[parsed.pathname];
    assert.notEqual(body, undefined, "Unexpected path: " + parsed.pathname);
    return ghJson(body, { etag });
  });

  const first = await analyze(target, new AbortController().signal);
  const initialCalls = calls.length;
  assert.equal(notModifiedCount, 0);

  // Advance past 90s general TTL
  fakeNow += 95_000;
  const second = await analyze(target, new AbortController().signal);
  assert.equal(calls.length, initialCalls * 2);
  assert.equal(notModifiedCount, initialCalls, "Every expired endpoint with ETag must revalidate via 304");
  assert.equal(second.commitSha, first.commitSha);
  assert.equal(second.readme, first.readme);
  assert.deepEqual(second.score, first.score);

  // TTL was refreshed by 304, so an immediate 3rd call makes 0 fetches
  const third = await analyze(target, new AbortController().signal);
  assert.equal(calls.length, initialCalls * 2);
  assert.deepEqual(third.score, first.score);
});

test("in-flight deduplication collapses concurrent analyze() calls into one fetch set and isolates per-caller abort", async t => {
  const fixtures = makeFixtures({ repo: { open_issues_count: 0 } });
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    await new Promise(resolve => setTimeout(resolve, 25));
    const parsed = new URL(url);
    return ghJson(fixtures[parsed.pathname], { etag: `W/"${parsed.pathname}"` });
  });

  const [a, b] = await Promise.all([
    analyze(target, new AbortController().signal),
    analyze(target, new AbortController().signal),
  ]);
  assert.equal(a.commitSha, "abcdef1234567890");
  assert.deepEqual(a.score, b.score);

  // Every endpoint path should have been fetched exactly once across both concurrent callers
  const uniqueUrls = new Set(calls);
  assert.equal(calls.length, uniqueUrls.size, `Duplicate concurrent fetches detected: ${calls.length} vs ${uniqueUrls.size}`);

  // Also test aborting one concurrent caller does not abort the sibling caller
  clearGithubCache();
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = analyze(target, c1.signal);
  const p2 = analyze(target, c2.signal);
  c1.abort(new DOMException("Cancelled", "AbortError"));
  await assert.rejects(p1, { name: "AbortError" });
  const survivor = await p2;
  assert.equal(survivor.repository.full_name, "acme/optdemo");
});

test("skips both Search API calls when open_issues_count === 0", async t => {
  const fixtures = makeFixtures({ repo: { has_issues: true, open_issues_count: 0 } });
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    return ghJson(fixtures[parsed.pathname] ?? {});
  });

  const report = await analyze(target, new AbortController().signal);
  assert.equal(calls.filter(u => u.includes("/search/issues")).length, 0);
  assert.equal(report.issueCount, 0);
  assert.equal(report.pullCount, 0);
});

test("skips Search PR call when has_issues === false and open_issues_count is a non-negative integer", async t => {
  const fixtures = makeFixtures({ repo: { has_issues: false, open_issues_count: 4 } });
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    return ghJson(fixtures[parsed.pathname] ?? {});
  });

  const report = await analyze(target, new AbortController().signal);
  assert.equal(calls.filter(u => u.includes("/search/issues")).length, 0);
  assert.equal(report.issueCount, null);
  assert.equal(report.pullCount, 4);
});

test("low-quota guest conservation skips contributor pages 2-3 when x-ratelimit-remaining < 15", async t => {
  const fixtures = makeFixtures({ repo: { open_issues_count: 0 } });
  const page = (from, count) => Array.from({ length: count }, (_, i) => ({ login: "u" + (from + i), contributions: 200 - i }));
  const calls = [];

  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === "/repos/acme/optdemo/contributors") {
      const n = Number(parsed.searchParams.get("page") || 1);
      return ghJson(page((n - 1) * 100, 100), {
        remaining: "10",
        extraHeaders: { link: `<https://api.github.com/repos/acme/optdemo/contributors?page=${n + 1}>; rel="next"` },
      });
    }
    return ghJson(fixtures[parsed.pathname], { remaining: "10" });
  });

  const report = await analyze(target, new AbortController().signal);
  assert.equal(calls.filter(u => u.includes("/contributors")).length, 1, "Must skip pages 2-3 when guest remaining < 15");
  assert.equal(report.contributors.length, 100);
  assert.equal(report.contributorsTruncated, true);
});

test("Search API x-ratelimit-remaining (< 10) does not trigger core low-quota contributor skipping", async t => {
  const fixtures = makeFixtures({ repo: { has_issues: true, open_issues_count: 8 } });
  const page = (from, count) => Array.from({ length: count }, (_, i) => ({ login: "u" + (from + i), contributions: 300 - from - i }));
  const calls = [];

  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === "/search/issues") {
      return ghJson({ incomplete_results: false, total_count: 4 }, {
        remaining: "8",
        extraHeaders: { "x-ratelimit-resource": "search" },
      });
    }
    if (parsed.pathname === "/repos/acme/optdemo/contributors") {
      const n = Number(parsed.searchParams.get("page") || 1);
      return ghJson(page((n - 1) * 100, 100), {
        remaining: "50",
        extraHeaders: {
          "x-ratelimit-resource": "core",
          link: `<https://api.github.com/repos/acme/optdemo/contributors?page=${n + 1}>; rel="next"`,
        },
      });
    }
    return ghJson(fixtures[parsed.pathname], { remaining: "50", extraHeaders: { "x-ratelimit-resource": "core" } });
  });

  const report = await analyze(target, new AbortController().signal);
  assert.equal(calls.filter(u => u.includes("/contributors")).length, 3);
  assert.equal(report.contributors.length, 300);
  assert.equal(report.contributorsTruncated, true);
});

test("empty repository (size === 0) skips commits, languages, readme, tree, and actions/runs cleanly", async t => {
  const fixtures = makeFixtures({ repo: { size: 0, open_issues_count: 0 } });
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    return ghJson(fixtures[parsed.pathname] ?? []);
  });

  const report = await analyze(target, new AbortController().signal);
  const paths = calls.map(u => new URL(u).pathname);
  assert.equal(paths.some(p => p.endsWith("/commits")), false);
  assert.equal(paths.some(p => p.endsWith("/languages")), false);
  assert.equal(paths.some(p => p.endsWith("/readme")), false);
  assert.equal(paths.some(p => p.includes("/git/trees/")), false);
  assert.equal(paths.some(p => p.endsWith("/actions/runs")), false);
  assert.equal(paths.some(p => p.includes("/search/issues")), false);
  assert.equal(report.lastCommit, null);
  assert.equal(report.commitSha, null);
  assert.deepEqual(report.languages, {});
  assert.equal(report.hasReadme, false);
  assert.equal(report.hasTests, null);
  assert.equal(report.ci.checked, 0);
});

test("lightweight option skips extra contributor pages 2-3 while marking contributorsTruncated", async t => {
  const fixtures = makeFixtures({ repo: { open_issues_count: 0 } });
  const page = (from, count) => Array.from({ length: count }, (_, i) => ({ login: "dev" + (from + i), contributions: 100 }));
  const calls = [];

  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === "/repos/acme/optdemo/contributors") {
      const n = Number(parsed.searchParams.get("page") || 1);
      return ghJson(page((n - 1) * 100, 100), {
        remaining: "55",
        extraHeaders: { link: `<https://api.github.com/repos/acme/optdemo/contributors?page=${n + 1}>; rel="next"` },
      });
    }
    return ghJson(fixtures[parsed.pathname], { remaining: "55" });
  });

  const report = await analyze(target, new AbortController().signal, false, { lightweight: true });
  assert.equal(calls.filter(u => u.includes("/contributors")).length, 1);
  assert.equal(report.contributors.length, 100);
  assert.equal(report.contributorsTruncated, true);
});

test("codeContext caches immutable git blobs by SHA for 5 min and revalidates via 304 after expiry", async t => {
  let fakeNow = 1_700_000_000_000;
  t.mock.method(Date, "now", () => fakeNow);

  const sha = "1234567890abcdef1234567890abcdef12345678";
  const etag = `W/"blob-${sha}"`;
  const calls = [];

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const inm = init?.headers?.["If-None-Match"];
    calls.push({ url, inm });
    if (inm === etag) {
      return new Response(null, { status: 304, headers: { etag } });
    }
    return Response.json(
      { encoding: "base64", content: btoa("export function add(a, b) { return a + b; }") },
      { headers: { etag } },
    );
  });

  const reportA = {
    privateMode: false,
    repository: { private: false, full_name: "acme/repo-a" },
    sourceFiles: [{ path: "src/math.js", sha }],
  };
  const reportB = {
    privateMode: false,
    repository: { private: false, full_name: "other/fork-b" },
    sourceFiles: [{ path: "src/math.js", sha }],
  };

  const ctx1 = await codeContext(reportA, new AbortController().signal);
  assert.equal(calls.length, 1);
  assert.match(ctx1.snippets[0].text, /export function add/);

  // 4 minutes later (< 5 min blob TTL), even on another repo with identical blob SHA -> 0 fetches!
  fakeNow += 240_000;
  const ctx2 = await codeContext(reportB, new AbortController().signal);
  assert.equal(calls.length, 1, "Immutable blob SHA should hit cache within 5-minute TTL");
  assert.equal(ctx2.snippets[0].text, ctx1.snippets[0].text);

  // 2 more minutes later (> 5 min blob TTL) -> revalidates with If-None-Match -> 304
  fakeNow += 120_000;
  const ctx3 = await codeContext(reportA, new AbortController().signal);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].inm, etag);
  assert.equal(ctx3.snippets[0].text, ctx1.snippets[0].text);
});

test("authenticated analyzeSession never caches into shared guest cache and never sends If-None-Match", async t => {
  const fixtures = makeFixtures({ repo: { open_issues_count: 0 } });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, headers: { ...init?.headers } });
    const parsed = new URL(url);
    return ghJson(fixtures[parsed.pathname], { etag: `W/"${parsed.pathname}"` });
  });

  const token = "ghu_secretToken";
  await analyzeSession(target, new AbortController().signal, token, true);
  const afterFirstSession = calls.length;
  await analyzeSession(target, new AbortController().signal, token, true);
  assert.equal(calls.length, afterFirstSession * 2, "Authenticated requests must never reuse cached responses");
  for (const call of calls) {
    assert.equal(call.headers.Authorization, "Bearer " + token);
    assert.equal(call.headers["If-None-Match"], undefined);
  }

  // Subsequent guest analyze() must NOT see authenticated data from cache
  const beforeGuest = calls.length;
  await analyze(target, new AbortController().signal);
  assert.ok(calls.length > beforeGuest, "Guest request must not hit authenticated responses");
});
