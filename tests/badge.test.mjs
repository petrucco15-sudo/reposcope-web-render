import test from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import {
  renderBadgeSvg,
  buildBadgeMarkdown,
  buildBadgeHtml,
  createBadgeHandler,
} from "../server/badge.mjs";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function mockGitHubApi({
  owner = "vitejs",
  repo = "vite",
  archived = false,
  isPrivate = false,
  runs = [
    { id: 1, name: "CI", status: "completed", conclusion: "success", head_sha: "abcdef1234567", created_at: "2026-12-23T10:00:00Z" },
    { id: 2, name: "CI", status: "completed", conclusion: "success", head_sha: "abcdef2234567", created_at: "2026-12-22T10:00:00Z" },
    { id: 3, name: "CI", status: "completed", conclusion: "success", head_sha: "abcdef3234567", created_at: "2026-12-21T10:00:00Z" },
    { id: 4, name: "CI", status: "completed", conclusion: "success", head_sha: "abcdef4234567", created_at: "2026-12-20T10:00:00Z" },
    { id: 5, name: "CI", status: "completed", conclusion: "failure", head_sha: "abcdef5234567", created_at: "2026-12-19T10:00:00Z" },
  ],
  testFiles = ["tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.mjs"],
  contributors = Array.from({ length: 12 }, (_, i) => ({
    login: `dev${i + 1}`,
    contributions: 50 - i,
    avatar_url: `https://avatars.githubusercontent.com/u/${i + 1}?v=4`,
    html_url: `https://github.com/dev${i + 1}`,
  })),
  readme = "# Vite\n\n## Overview\n\n" + "Fast frontend build tool. ".repeat(40) + "\n\n## Usage\n\nRun vite.",
  statusOverride = null,
  statusHeaders = {},
} = {}) {
  let calls = 0;
  const fullName = `${owner}/${repo}`;
  const nowIso = new Date().toISOString();

  const fn = async url => {
    calls++;
    const parsed = new URL(String(url));
    const path = parsed.pathname;

    if (statusOverride) {
      return jsonResponse({ message: "error" }, statusOverride, statusHeaders);
    }

    if (path === `/repos/${owner}/${repo}`) {
      return jsonResponse({
        full_name: fullName,
        private: isPrivate,
        visibility: isPrivate ? "private" : "public",
        archived,
        default_branch: "main",
        has_issues: true,
        license: { spdx_id: "MIT", name: "MIT License" },
      });
    }
    if (path === `/repos/${owner}/${repo}/commits`) {
      return jsonResponse([
        {
          sha: "0123456789abcdef0123456789abcdef01234567",
          commit: {
            message: "feat: improve build",
            author: { name: "Evan", date: nowIso },
            committer: { name: "Evan", date: nowIso },
          },
          author: { login: "dev1" },
        },
      ]);
    }
    if (path === `/repos/${owner}/${repo}/languages`) {
      return jsonResponse({ TypeScript: 90000, JavaScript: 10000 });
    }
    if (path === `/repos/${owner}/${repo}/contributors`) {
      return jsonResponse(contributors);
    }
    if (path === `/repos/${owner}/${repo}/releases`) {
      return jsonResponse([
        { tag_name: "v6.0.0", published_at: nowIso },
        { tag_name: "v5.9.0", published_at: nowIso },
      ]);
    }
    if (path === `/repos/${owner}/${repo}/readme`) {
      return jsonResponse({
        encoding: "base64",
        content: Buffer.from(readme, "utf8").toString("base64"),
      });
    }
    if (path === "/search/issues") {
      return jsonResponse({ incomplete_results: false, total_count: 10 });
    }
    if (path === `/repos/${owner}/${repo}/actions/runs`) {
      return jsonResponse({ workflow_runs: runs });
    }
    if (path === `/repos/${owner}/${repo}/git/trees/HEAD`) {
      return jsonResponse({
        truncated: false,
        tree: [
          { type: "blob", path: "package.json", size: 500, sha: "a".repeat(40) },
          { type: "blob", path: "src/index.js", size: 1200, sha: "b".repeat(40) },
          ...testFiles.map((file, i) => ({
            type: "blob",
            path: file,
            size: 600,
            sha: String(i).repeat(40).slice(0, 40),
          })),
        ],
      });
    }
    return jsonResponse({ message: "Not Found" }, 404);
  };

  return { fn, getCalls: () => calls };
}

async function invoke(handler, path, { method = "GET", headers = {} } = {}) {
  const chunks = [];
  let status = null;
  let resHeaders = null;
  const res = new Writable({
    write(chunk, _, done) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      done();
    },
  });
  res.writeHead = (code, hdrs = {}) => {
    status = code;
    resHeaders = new Headers(hdrs);
    return res;
  };
  const url = new URL(path, "http://127.0.0.1:8787");
  await handler.handle({ method, url: path, headers }, res, url);
  return {
    status,
    headers: resHeaders,
    body: Buffer.concat(chunks).toString("utf8"),
    byteLength: Buffer.concat(chunks).byteLength,
  };
}

test("renderBadgeSvg escapes XSS, omits style/script/gradients, and supports styles & Primer colors", () => {
  const xss = renderBadgeSvg({
    label: '<script>alert("x")</script>',
    value: `5/5 & 'ok' > <img src=x>`,
    color: "high",
  });
  assert.ok(xss.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(!xss.includes("<script"), "must never contain raw <script>");
  assert.ok(!xss.includes("<style"), "must never contain <style> for strict CSP");
  assert.ok(!xss.includes("<linearGradient"), "must never contain gradients (flat Primer style)");
  assert.ok(!xss.includes("<filter"), "must never contain glow/shadow filters");
  assert.ok(xss.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(xss.includes("5/5 &amp; &#39;ok&#39; &gt; &lt;img src=x&gt;"));
  assert.ok(xss.includes('fill="#24292f"'));
  assert.ok(xss.includes('fill="#238636"'));
  assert.ok(xss.includes('rx="3"'));

  const square = renderBadgeSvg({
    label: "RepoScope",
    value: "95/100",
    color: "good",
    style: "flat-square",
  });
  assert.ok(square.includes('rx="0"'));
  assert.ok(!square.includes('rx="3"'));
  assert.ok(square.includes('fill="#1f6feb"'));

  const tierColors = [
    ["high", "#238636"],
    ["good", "#1f6feb"],
    ["mid", "#9e6a03"],
    ["low", "#da3633"],
    ["muted", "#6e7681"],
    ["unknown-color", "#6e7681"],
  ];
  for (const [tier, hex] of tierColors) {
    const svg = renderBadgeSvg({ label: "Test", value: tier, color: tier });
    assert.ok(svg.includes(`fill="${hex}"`), `expected ${tier} to map to ${hex}`);
  }

  // Length clamping and width growth
  const shortSvg = renderBadgeSvg({ label: "CI", value: "ok", color: "high" });
  const longSvg = renderBadgeSvg({ label: "A".repeat(80), value: "B".repeat(90), color: "high" });
  const shortW = Number(/width="(\d+)"/.exec(shortSvg)?.[1]);
  const longW = Number(/width="(\d+)"/.exec(longSvg)?.[1]);
  assert.ok(longW > shortW);
  assert.ok(longSvg.includes("A".repeat(32)));
  assert.ok(!longSvg.includes("A".repeat(33)));
  assert.ok(longSvg.includes("B".repeat(48)));
  assert.ok(!longSvg.includes("B".repeat(49)));
});

test("buildBadgeMarkdown and buildBadgeHtml generate clean links and escape HTML", () => {
  assert.equal(
    buildBadgeMarkdown("vitejs/vite"),
    "[![RepoScope](https://reposcope-5z6p.onrender.com/badge/vitejs/vite.svg)](https://reposcope-5z6p.onrender.com/?repo=vitejs/vite)",
  );
  assert.equal(
    buildBadgeHtml("vitejs/vite", "https://example.org/"),
    '<a href="https://example.org/?repo=vitejs/vite"><img src="https://example.org/badge/vitejs/vite.svg" alt="RepoScope" /></a>',
  );
  assert.equal(
    buildBadgeHtml("vitejs/vite", "https://example.org", { metric: "ci", style: "flat-square", label: 'CI <"test">' }),
    '<a href="https://example.org/?repo=vitejs/vite"><img src="https://example.org/badge/vitejs/vite.svg?metric=ci&amp;label=CI+%3C%22test%22%3E&amp;style=flat-square" alt="CI &lt;&quot;test&quot;&gt;" /></a>',
  );
  assert.throws(() => buildBadgeMarkdown("onlyowner"));
});

test("handle() serves /badge/vitejs/vite.svg for all metrics, custom label, and caches across calls", async t => {
  const api = mockGitHubApi({ owner: "vitejs", repo: "vite" });
  t.mock.method(globalThis, "fetch", api.fn);

  const handler = createBadgeHandler({});
  t.after(() => handler.close());

  // 1. Default score metric
  const scoreRes = await invoke(handler, "/badge/vitejs/vite.svg");
  assert.equal(scoreRes.status, 200);
  assert.equal(scoreRes.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.equal(scoreRes.headers.get("cache-control"), "public, max-age=900, stale-while-revalidate=1800");
  assert.match(scoreRes.headers.get("etag") ?? "", /^W\/"[0-9a-f]{16}"$/);
  assert.equal(scoreRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(scoreRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(scoreRes.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.ok(scoreRes.body.includes(">RepoScope</text>"));
  assert.ok(scoreRes.body.includes(">95/100</text>"));
  assert.ok(scoreRes.body.includes('fill="#238636"'));

  const callsAfterFirst = api.getCalls();
  assert.ok(callsAfterFirst > 0);

  // 2. Subsequent requests (same repo, different case, different metrics & custom label) must hit cache with 0 extra fetch calls
  const cachedRes = await invoke(handler, "/badge/ViteJS/VITE.svg");
  assert.equal(cachedRes.status, 200);
  assert.equal(cachedRes.body, scoreRes.body);
  assert.equal(api.getCalls(), callsAfterFirst, "2nd call must hit cache with 0 extra fetch calls");

  const ciRes = await invoke(handler, "/badge/vitejs/vite.svg?metric=ci");
  assert.equal(ciRes.status, 200);
  assert.ok(ciRes.body.includes(">CI</text>"));
  assert.ok(ciRes.body.includes(">Actions: 4/5</text>"));
  assert.equal(api.getCalls(), callsAfterFirst);

  const testsRes = await invoke(handler, "/badge/vitejs/vite.svg?metric=tests");
  assert.equal(testsRes.status, 200);
  assert.ok(testsRes.body.includes(">Tests</text>"));
  assert.ok(testsRes.body.includes(">found</text>"));
  assert.ok(testsRes.body.includes('fill="#238636"'));
  assert.equal(api.getCalls(), callsAfterFirst);

  const aiRes = await invoke(handler, "/badge/vitejs/vite.svg?metric=ai");
  assert.equal(aiRes.status, 200);
  assert.ok(aiRes.body.includes(">AI</text>"));
  assert.ok(aiRes.body.includes(">human</text>"));
  assert.ok(aiRes.body.includes('fill="#238636"'));
  assert.equal(api.getCalls(), callsAfterFirst);

  const customRes = await invoke(handler, "/badge/vitejs/vite.svg?label=Health%20Score&style=flat-square");
  assert.equal(customRes.status, 200);
  assert.ok(customRes.body.includes(">Health Score</text>"));
  assert.ok(customRes.body.includes(">95/100</text>"));
  assert.ok(customRes.body.includes('rx="0"'));
  assert.equal(api.getCalls(), callsAfterFirst);

  // 3. If-None-Match -> 304 Not Modified
  const etag = scoreRes.headers.get("etag");
  const notModified = await invoke(handler, "/badge/vitejs/vite.svg", {
    headers: { "if-none-match": etag },
  });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.byteLength, 0);
  assert.equal(notModified.headers.get("etag"), etag);

  // 4. HEAD returns empty body with headers & Content-Length
  const headRes = await invoke(handler, "/badge/vitejs/vite.svg", { method: "HEAD" });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.byteLength, 0);
  assert.equal(Number(headRes.headers.get("content-length")), scoreRes.byteLength);
  assert.equal(headRes.headers.get("etag"), etag);
});

test("handle() renders CI passing/failing/none, missing tests, and AI detected states", async t => {
  const api = mockGitHubApi({
    owner: "acme",
    repo: "ai-app",
    runs: [{ id: 1, name: "CI", status: "completed", conclusion: "success", head_sha: "abcdef1234567", created_at: "2026-12-23T10:00:00Z" }],
    testFiles: [],
    contributors: [
      { login: "claude[bot]", contributions: 25 },
      { login: "human-dev", contributions: 5 },
    ],
  });
  t.mock.method(globalThis, "fetch", api.fn);

  const handler = createBadgeHandler({});
  t.after(() => handler.close());

  const ciPass = await invoke(handler, "/badge/acme/ai-app.svg?metric=ci");
  assert.ok(ciPass.body.includes(">passing</text>"));
  assert.ok(ciPass.body.includes('fill="#238636"'));

  const testsMissing = await invoke(handler, "/badge/acme/ai-app.svg?metric=tests");
  assert.ok(testsMissing.body.includes(">missing</text>"));
  assert.ok(testsMissing.body.includes('fill="#da3633"'));

  const aiDetected = await invoke(handler, "/badge/acme/ai-app.svg?metric=ai");
  assert.ok(aiDetected.body.includes(">AI detected</text>"));
  assert.ok(aiDetected.body.includes('fill="#1f6feb"'));

  // Failing & none CI
  const apiFail = mockGitHubApi({
    owner: "acme",
    repo: "broken",
    runs: [{ id: 1, name: "CI", status: "completed", conclusion: "failure", head_sha: "abcdef1234567", created_at: "2026-12-23T10:00:00Z" }],
  });
  t.mock.method(globalThis, "fetch", apiFail.fn);
  const ciFail = await invoke(handler, "/badge/acme/broken.svg?metric=ci");
  assert.ok(ciFail.body.includes(">failing</text>"));
  assert.ok(ciFail.body.includes('fill="#da3633"'));

  const apiNone = mockGitHubApi({ owner: "acme", repo: "no-ci", runs: [] });
  t.mock.method(globalThis, "fetch", apiNone.fn);
  const ciNone = await invoke(handler, "/badge/acme/no-ci.svg?metric=ci");
  assert.ok(ciNone.body.includes(">none</text>"));
  assert.ok(ciNone.body.includes('fill="#6e7681"'));
});

test("handle() returns 200 muted SVG fallback on 404/private and rate-limit, with 2-minute cache TTL", async t => {
  let now = Date.UTC(2026, 11, 24, 6, 0, 0);
  t.mock.method(Date, "now", () => now);

  const notFoundApi = mockGitHubApi({ owner: "ghost", repo: "missing", statusOverride: 404 });
  t.mock.method(globalThis, "fetch", notFoundApi.fn);

  const handler = createBadgeHandler({});
  t.after(() => handler.close());

  const res404 = await invoke(handler, "/badge/ghost/missing.svg");
  assert.equal(res404.status, 200);
  assert.equal(res404.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.ok(res404.body.includes(">not found</text>"));
  assert.ok(res404.body.includes('fill="#6e7681"'));
  const calls404 = notFoundApi.getCalls();

  // Cached within 2 minutes
  now += 60_000;
  const res404Cached = await invoke(handler, "/badge/ghost/missing.svg");
  assert.equal(res404Cached.status, 200);
  assert.equal(notFoundApi.getCalls(), calls404);

  // Expires after 2 minutes
  now += 61_000;
  await invoke(handler, "/badge/ghost/missing.svg");
  assert.ok(notFoundApi.getCalls() > calls404);

  // Private repo must also render muted "not found" without leaking data
  const privateApi = mockGitHubApi({ owner: "corp", repo: "secret", isPrivate: true });
  t.mock.method(globalThis, "fetch", privateApi.fn);
  const resPriv = await invoke(handler, "/badge/corp/secret.svg");
  assert.equal(resPriv.status, 200);
  assert.ok(resPriv.body.includes(">not found</text>"));
  assert.ok(resPriv.body.includes('fill="#6e7681"'));

  // Rate limit (403 with x-ratelimit-remaining: 0)
  const limitApi = mockGitHubApi({
    owner: "vitejs",
    repo: "limited",
    statusOverride: 403,
    statusHeaders: { "x-ratelimit-remaining": "0" },
  });
  t.mock.method(globalThis, "fetch", limitApi.fn);
  const resLimit = await invoke(handler, "/badge/vitejs/limited.svg");
  assert.equal(resLimit.status, 200);
  assert.ok(resLimit.body.includes(">rate limited</text>"));
  assert.ok(resLimit.body.includes('fill="#6e7681"'));
});

test("handle() rejects invalid paths with 400 SVG badge and non-GET/HEAD with 405", async t => {
  const handler = createBadgeHandler({});
  t.after(() => handler.close());

  for (const badPath of [
    "/badge/onlyowner.svg",
    "/badge/a/b/c.svg",
    "/badge/vitejs/vite",
    "/badge/bad!owner/repo.svg",
    "/badge/owner/%2e%2e.svg",
    "/badge/owner/repo.git.svg",
  ]) {
    const res = await invoke(handler, badPath);
    assert.equal(res.status, 400, `expected 400 for ${badPath}`);
    assert.equal(res.headers.get("content-type"), "image/svg+xml; charset=utf-8");
    assert.ok(res.body.includes(">RepoScope</text>"));
    assert.ok(res.body.includes(">invalid</text>"));
    assert.ok(res.body.includes('fill="#6e7681"'));
  }

  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const res = await invoke(handler, "/badge/vitejs/vite.svg", { method });
    assert.equal(res.status, 405, `expected 405 for ${method}`);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
    assert.equal(res.byteLength, 0);
  }
});

test("handle() falls back silently to memory when QUOTA_URL is unavailable", async t => {
  const api = mockGitHubApi({ owner: "vitejs", repo: "vite" });
  t.mock.method(globalThis, "fetch", api.fn);

  const handler = createBadgeHandler({ QUOTA_URL: "unix:/tmp/nonexistent-reposcope-valkey.sock" });
  t.after(() => handler.close());

  const first = await invoke(handler, "/badge/vitejs/vite.svg");
  assert.equal(first.status, 200);
  assert.ok(first.body.includes(">95/100</text>"));
  const count = api.getCalls();

  const second = await invoke(handler, "/badge/vitejs/vite.svg");
  assert.equal(second.status, 200);
  assert.equal(api.getCalls(), count);
});

test("handle() uses minimal targeted GitHub fetches (<=2 calls) for uncached ci and tests badges", async t => {
  const ciPaths = [];
  const ciApi = mockGitHubApi({ owner: "light", repo: "ci-only" });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    ciPaths.push(new URL(String(url)).pathname);
    return ciApi.fn(url, opts);
  });

  const handler = createBadgeHandler({});
  t.after(() => handler.close());

  const ciFirst = await invoke(handler, "/badge/light/ci-only.svg?metric=ci");
  assert.equal(ciFirst.status, 200);
  assert.ok(ciFirst.body.includes(">CI</text>"));
  assert.ok(ciFirst.body.includes(">Actions: 4/5</text>"));
  assert.ok(ciApi.getCalls() <= 2, `expected <=2 GitHub calls for ?metric=ci, got ${ciApi.getCalls()}`);
  assert.deepEqual(ciPaths, ["/repos/light/ci-only", "/repos/light/ci-only/actions/runs"]);

  // Repeat ?metric=ci hits dedicated ci:<repo> cache with 0 extra GitHub calls
  const ciSecond = await invoke(handler, "/badge/LIGHT/CI-ONLY.svg?metric=ci");
  assert.equal(ciSecond.status, 200);
  assert.equal(ciSecond.body, ciFirst.body);
  assert.equal(ciApi.getCalls(), 2);

  // Uncached ?metric=tests makes at most 2 GitHub calls (/repos + /git/trees/HEAD)
  const testPaths = [];
  const testsApi = mockGitHubApi({ owner: "light", repo: "tests-only" });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    testPaths.push(new URL(String(url)).pathname);
    return testsApi.fn(url, opts);
  });

  const testsFirst = await invoke(handler, "/badge/light/tests-only.svg?metric=tests");
  assert.equal(testsFirst.status, 200);
  assert.ok(testsFirst.body.includes(">Tests</text>"));
  assert.ok(testsFirst.body.includes(">found</text>"));
  assert.ok(testsFirst.body.includes('fill="#238636"'));
  assert.ok(testsApi.getCalls() <= 2, `expected <=2 GitHub calls for ?metric=tests, got ${testsApi.getCalls()}`);
  assert.deepEqual(testPaths, ["/repos/light/tests-only", "/repos/light/tests-only/git/trees/HEAD"]);

  // Repeat ?metric=tests hits dedicated tests:<repo> cache with 0 extra GitHub calls
  const testsSecond = await invoke(handler, "/badge/light/tests-only.svg?metric=tests");
  assert.equal(testsSecond.status, 200);
  assert.equal(testsSecond.body, testsFirst.body);
  assert.equal(testsApi.getCalls(), 2);

  // Private repo for ?metric=ci or ?metric=tests stops after 1 call and renders muted "not found"
  const privPaths = [];
  const privApi = mockGitHubApi({ owner: "corp", repo: "hidden-ci", isPrivate: true });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    privPaths.push(new URL(String(url)).pathname);
    return privApi.fn(url, opts);
  });

  const privCi = await invoke(handler, "/badge/corp/hidden-ci.svg?metric=ci");
  assert.equal(privCi.status, 200);
  assert.ok(privCi.body.includes(">not found</text>"));
  assert.ok(privCi.body.includes('fill="#6e7681"'));
  assert.equal(privApi.getCalls(), 1);
  assert.deepEqual(privPaths, ["/repos/corp/hidden-ci"]);
});
