import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_VERSION,
  formatJsonReport,
  formatMarkdownReport,
  formatTerminalReport,
  parseCliArgs,
  runCli,
} from "../cli/reposcope-cli.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const NOW = Date.UTC(2026, 11, 24);
const RECENT_ISO = new Date(NOW - 2 * 86_400_000).toISOString();
const RELEASE_ISO = new Date(NOW - 14 * 86_400_000).toISOString();

function createBufferStream() {
  let text = "";
  return {
    write(chunk) {
      text += String(chunk);
      return true;
    },
    toString() {
      return text;
    },
  };
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function createMockFetch(options = {}) {
  const {
    owner = "acme",
    repo = "widget",
    privateRepo = false,
    archived = false,
    ciPassed = 5,
    ciTotal = 5,
    includeTests = true,
    includeAiCommit = false,
    aiAgentTrailer = "Co-authored-by: Claude Opus 4 <noreply@anthropic.com>",
    contributors = [
      { login: "alice", contributions: 45, avatar_url: "https://avatars.githubusercontent.com/u/1?v=4", html_url: "https://github.com/alice" },
      { login: "bob", contributions: 35, avatar_url: "https://avatars.githubusercontent.com/u/2?v=4", html_url: "https://github.com/bob" },
      { login: "carol", contributions: 20, avatar_url: "https://avatars.githubusercontent.com/u/3?v=4", html_url: "https://github.com/carol" },
      { login: "dave", contributions: 15 },
      { login: "eve", contributions: 12 },
      { login: "frank", contributions: 10 },
      { login: "grace", contributions: 9 },
      { login: "heidi", contributions: 8 },
      { login: "ivan", contributions: 7 },
      { login: "judy", contributions: 6 },
    ],
  } = options;

  const fullName = `${owner}/${repo}`;
  const readmeContent = Buffer.from(
    "# Acme Widget\n\n## Installation\n\n" +
    "Detailed documentation covering installation, configuration, architecture, and usage. ".repeat(15) +
    "\n\n## Usage\n\nRun the CLI to inspect repository health.\n"
  ).toString("base64");

  const calls = [];

  const mockFetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, headers: init.headers ?? {} });

    if (href === `https://api.github.com/repos/${fullName}`) {
      return jsonResponse({
        full_name: fullName,
        private: privateRepo,
        visibility: privateRepo ? "private" : "public",
        archived,
        default_branch: "main",
        has_issues: true,
        stargazers_count: 1450,
        forks_count: 210,
        size: 1280,
        license: { spdx_id: "MIT", name: "MIT License" },
      });
    }

    if (href.startsWith(`https://api.github.com/repos/${fullName}/commits`)) {
      const commits = [
        {
          sha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
          commit: {
            message: includeAiCommit
              ? `feat: automate health checks\n\n${aiAgentTrailer}`
              : "feat: tighten scoring pipeline",
            author: { name: "Alice", email: "alice@example.com", date: RECENT_ISO },
            committer: { name: "Alice", email: "alice@example.com", date: RECENT_ISO },
          },
          author: { login: "alice" },
          committer: { login: "alice" },
        },
        {
          sha: "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3",
          commit: {
            message: "chore: update workflow permissions",
            author: { name: "Bob", email: "bob@example.com", date: RECENT_ISO },
            committer: { name: "Bob", email: "bob@example.com", date: RECENT_ISO },
          },
          author: { login: "bob" },
          committer: { login: "bob" },
        },
      ];
      return jsonResponse(commits);
    }

    if (href === `https://api.github.com/repos/${fullName}/languages`) {
      return jsonResponse({ TypeScript: 18000, JavaScript: 4000 });
    }

    if (href.startsWith(`https://api.github.com/repos/${fullName}/contributors`)) {
      return jsonResponse(contributors);
    }

    if (href.startsWith(`https://api.github.com/repos/${fullName}/releases`)) {
      return jsonResponse([
        { tag_name: "v2.2.0", published_at: RELEASE_ISO },
        { tag_name: "v2.1.0", published_at: RELEASE_ISO },
      ]);
    }

    if (href === `https://api.github.com/repos/${fullName}/readme`) {
      return jsonResponse({ encoding: "base64", content: readmeContent });
    }

    if (href.startsWith("https://api.github.com/search/issues")) {
      return jsonResponse({ incomplete_results: false, total_count: 4 });
    }

    if (href.startsWith(`https://api.github.com/repos/${fullName}/actions/runs`)) {
      const workflow_runs = Array.from({ length: ciTotal }, (_, idx) => {
        const failedCount = ciTotal - ciPassed;
        const conclusion = idx < failedCount ? "failure" : "success";
        return {
          id: 1000 + idx,
          name: "CI",
          status: "completed",
          conclusion,
          head_sha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
          created_at: RECENT_ISO,
        };
      });
      return jsonResponse({ workflow_runs });
    }

    if (href.startsWith(`https://api.github.com/repos/${fullName}/git/trees/HEAD`)) {
      const tree = [
        { type: "blob", path: "package.json", size: 500, sha: "1".repeat(40) },
        { type: "blob", path: "package-lock.json", size: 2000, sha: "2".repeat(40) },
        { type: "blob", path: ".github/SECURITY.md", size: 400, sha: "3".repeat(40) },
        { type: "blob", path: "CONTRIBUTING.md", size: 600, sha: "4".repeat(40) },
        { type: "blob", path: "CHANGELOG.md", size: 700, sha: "5".repeat(40) },
        { type: "blob", path: ".github/dependabot.yml", size: 300, sha: "6".repeat(40) },
        { type: "blob", path: ".github/workflows/ci.yml", size: 500, sha: "7".repeat(40) },
        { type: "blob", path: "tsconfig.json", size: 200, sha: "8".repeat(40) },
        { type: "blob", path: "Dockerfile", size: 250, sha: "9".repeat(40) },
      ];
      if (includeTests) {
        tree.push(
          { type: "blob", path: "tests/unit.test.mjs", size: 350, sha: "a".repeat(40) },
          { type: "blob", path: "tests/integration.test.mjs", size: 450, sha: "b".repeat(40) },
          { type: "blob", path: "tests/cli.test.mjs", size: 550, sha: "c".repeat(40) }
        );
      }
      return jsonResponse({ truncated: false, tree });
    }

    return jsonResponse({ message: "Not Found" }, 404);
  };

  return { mockFetch, calls };
}

async function withMockFetch(mockFetch, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("parseCliArgs parses valid repository, URLs, flags, presets, and env tokens", () => {
  const basic = parseCliArgs(["acme/widget"], {});
  assert.equal(basic.target, "acme/widget");
  assert.equal(basic.preset, "standard");
  assert.equal(basic.minScore, null);
  assert.equal(basic.json, false);
  assert.equal(basic.markdown, false);
  assert.equal(basic.failOnAi, false);
  assert.equal(basic.private, false);
  assert.equal(basic.token, "");

  const full = parseCliArgs(
    [
      "https://github.com/acme/widget",
      "--min-score", "80",
      "--preset", "open_source",
      "--json",
      "--summary-file", "/tmp/summary.md",
      "--fail-on-ai",
      "--private",
      "--token=ghp_explicit_token",
    ],
    { GITHUB_TOKEN: "ghp_env_token" }
  );
  assert.equal(full.target, "https://github.com/acme/widget");
  assert.equal(full.minScore, 80);
  assert.equal(full.preset, "open_source");
  assert.equal(full.json, true);
  assert.equal(full.summaryFile, "/tmp/summary.md");
  assert.equal(full.failOnAi, true);
  assert.equal(full.private, true);
  assert.equal(full.token, "ghp_explicit_token");

  const fromEnv = parseCliArgs(["acme/widget", "--preset=production", "--markdown"], {
    GH_TOKEN: "ghp_from_gh_token",
  });
  assert.equal(fromEnv.preset, "production");
  assert.equal(fromEnv.markdown, true);
  assert.equal(fromEnv.token, "ghp_from_gh_token");

  const help = parseCliArgs(["--help"], {});
  assert.equal(help.help, true);

  const version = parseCliArgs(["-v"], {});
  assert.equal(version.version, true);
});

test("parseCliArgs rejects invalid min-score, invalid preset, missing target, and private without token", () => {
  assert.throws(() => parseCliArgs(["acme/widget", "--min-score", "120"], {}), /--min-score/);
  assert.throws(() => parseCliArgs(["acme/widget", "--min-score", "-5"], {}), /--min-score/);
  assert.throws(() => parseCliArgs(["acme/widget", "--min-score", "abc"], {}), /--min-score/);
  assert.throws(() => parseCliArgs(["acme/widget", "--preset", "invalid"], {}), /--preset/);
  assert.throws(() => parseCliArgs(["acme/widget", "--private"], {}), /--private/);
  assert.throws(() => parseCliArgs(["acme/widget", "--json", "--markdown"], {}), /cannot be used together/);
  assert.throws(() => parseCliArgs([], {}), /Missing required repository/);
  assert.throws(() => parseCliArgs(["octocat"], {}), /owner and repository/);
});

test("runCli returns exit code 0 when score >= --min-score and 1 when score < --min-score", async () => {
  const { mockFetch } = createMockFetch({ ciPassed: 5, ciTotal: 5, includeTests: true });

  await withMockFetch(mockFetch, async () => {
    const stdoutPass = createBufferStream();
    const stderrPass = createBufferStream();
    const passCode = await runCli(["acme/widget", "--min-score", "90"], {
      stdout: stdoutPass,
      stderr: stderrPass,
      env: {},
      isTTY: false,
      now: NOW,
    });
    assert.equal(passCode, 0);
    assert.equal(stderrPass.toString(), "");
    const output = stdoutPass.toString();
    assert.match(output, /Health Score:\s+100\/100/);
    assert.match(output, /Gate:\s+PASS/);
    // Non-TTY output must not include ANSI escape sequences.
    assert.doesNotMatch(output, /\x1b\[/);
  });

  const { mockFetch: lowScoreFetch } = createMockFetch({ ciPassed: 2, ciTotal: 5, includeTests: false });

  await withMockFetch(lowScoreFetch, async () => {
    const stdoutFail = createBufferStream();
    const stderrFail = createBufferStream();
    const failCode = await runCli(["acme/widget", "--min-score", "85"], {
      stdout: stdoutFail,
      stderr: stderrFail,
      env: {},
      isTTY: false,
      now: NOW,
    });
    assert.equal(failCode, 1);
    assert.match(stdoutFail.toString(), /Gate:\s+FAIL/);
    assert.match(stdoutFail.toString(), /below minimum 85/);
  });
});

test("runCli --json outputs valid structured JSON and never leaks GitHub token", async () => {
  const secretToken = "ghp_SUPER_SECRET_TOKEN_987654321";
  const { mockFetch, calls } = createMockFetch();

  await withMockFetch(mockFetch, async () => {
    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(
      ["acme/widget", "--preset", "production", "--min-score", "80", "--json", "--token", secretToken],
      { stdout, stderr, env: {}, isTTY: false, now: NOW }
    );

    assert.equal(code, 0);
    assert.equal(stderr.toString(), "");

    const raw = stdout.toString();
    assert.ok(!raw.includes(secretToken), "JSON output must never leak token");

    const parsed = JSON.parse(raw);
    assert.equal(parsed.version, CLI_VERSION);
    assert.equal(parsed.repository.fullName, "acme/widget");
    assert.equal(parsed.preset, "production");
    assert.match(parsed.score.version, /Production/);
    assert.equal(parsed.score.total, 100);
    assert.equal(parsed.score.coverage, 100);
    assert.equal(parsed.gate.passed, true);
    assert.equal(parsed.ai.detected, false);
    assert.equal(parsed.signals.security, ".github/SECURITY.md");

    // Verify authenticated analyzeSession path sent Bearer token.
    assert.ok(calls.length > 0);
    assert.equal(calls[0].headers.Authorization, `Bearer ${secretToken}`);
  });
});

test("runCli --markdown and --summary-file write clean GitHub Flavored Markdown without emoji spam", async () => {
  const { mockFetch } = createMockFetch();
  const tempDir = await mkdtemp(path.join(tmpdir(), "reposcope-cli-test-"));
  const summaryPath = path.join(tempDir, "summary.md");

  try {
    await withMockFetch(mockFetch, async () => {
      const stdout = createBufferStream();
      const stderr = createBufferStream();
      const code = await runCli(
        ["acme/widget", "--preset", "open_source", "--markdown", "--summary-file", summaryPath],
        { stdout, stderr, env: {}, isTTY: false, now: NOW }
      );

      assert.equal(code, 0);
      assert.equal(stderr.toString(), "");

      const mdStdout = stdout.toString();
      const mdFile = await readFile(summaryPath, "utf8");
      assert.equal(mdFile, mdStdout);

      assert.match(mdFile, /## RepoScope · `acme\/widget`/);
      assert.match(mdFile, /\*\*Health Score \(web-3 · Open Source\):\*\* 100 \/ 100/);
      assert.match(mdFile, /\*\*Preset:\*\* `open_source`/);
      assert.match(mdFile, /\*\*Gate:\*\* \*\*PASS\*\*/);
      assert.match(mdFile, /### Score Breakdown/);
      assert.match(mdFile, /### Engineering Signals/);
      assert.match(mdFile, /\| SECURITY\.md \| Present \| `\.github\/SECURITY\.md` \|/);
      // Unslop: no emoji characters in generated Markdown.
      assert.doesNotMatch(mdFile, /\p{Extended_Pictographic}/u);
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runCli --fail-on-ai exits 1 when Claude or Copilot co-author is detected", async () => {
  for (const trailer of [
    "Co-authored-by: Claude Opus 4 <noreply@anthropic.com>",
    "Co-authored-by: Copilot <198982749+Copilot@users.noreply.github.com>",
  ]) {
    const { mockFetch } = createMockFetch({ includeAiCommit: true, aiAgentTrailer: trailer });

    await withMockFetch(mockFetch, async () => {
      const stdout = createBufferStream();
      const stderr = createBufferStream();
      const code = await runCli(["acme/widget", "--fail-on-ai", "--json"], {
        stdout,
        stderr,
        env: {},
        isTTY: false,
        now: NOW,
      });

      assert.equal(code, 1);
      const parsed = JSON.parse(stdout.toString());
      assert.equal(parsed.ai.detected, true);
      assert.ok(parsed.ai.agents.length >= 1);
      assert.equal(parsed.gate.passed, false);
      assert.ok(parsed.gate.reasons.some(r => /AI coding agents detected/.test(r)));
    });
  }
});

test("runCli --help and --version succeed without network calls and formatters work standalone", async () => {
  const stdoutHelp = createBufferStream();
  const stderrHelp = createBufferStream();
  assert.equal(await runCli(["--help"], { stdout: stdoutHelp, stderr: stderrHelp, env: {} }), 0);
  assert.match(stdoutHelp.toString(), /Usage:/);
  assert.match(stdoutHelp.toString(), /--min-score/);

  const stdoutVer = createBufferStream();
  assert.equal(await runCli(["--version"], { stdout: stdoutVer, stderr: stderrHelp, env: {} }), 0);
  assert.equal(stdoutVer.toString().trim(), `reposcope ${CLI_VERSION}`);

  const sampleReport = {
    repository: { full_name: "acme/demo", stargazers_count: 10, forks_count: 2, license: { spdx_id: "MIT" } },
    lastCommit: RECENT_ISO,
    ci: { checked: 2, passed: 2, latest: "success" },
    hasTests: true,
    testCount: 3,
    aiAgents: [],
    aiMentions: [],
  };
  const sampleEval = { version: "web-3", total: 95, coverage: 100, preliminary: false, breakdown: [["Активность", 25, 25, "ok"]], warnings: [] };
  const sampleSignals = { available: true, workflows: [".github/workflows/ci.yml"], security: "SECURITY.md", busFactor: { coreCount: 2, topAuthor: "alice", topShare: 55 } };

  const ttyText = formatTerminalReport(sampleReport, sampleEval, sampleSignals, { isTTY: true, preset: "standard" });
  assert.match(ttyText, /95\/100/);
  assert.match(ttyText, /█/);

  const jsonText = formatJsonReport(sampleReport, sampleEval, sampleSignals, { preset: "standard" });
  assert.equal(JSON.parse(jsonText).score.total, 95);

  const mdText = formatMarkdownReport(sampleReport, sampleEval, sampleSignals, { preset: "standard" });
  assert.match(mdText, /## RepoScope · `acme\/demo`/);
  assert.doesNotMatch(ttyText, /\p{Extended_Pictographic}/u);
});

test("runCli fails --min-score when score is null (archived) and supports --private with token", async () => {
  const { mockFetch: archivedFetch } = createMockFetch({ archived: true });
  await withMockFetch(archivedFetch, async () => {
    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(["acme/widget", "--min-score", "0"], {
      stdout,
      stderr,
      env: {},
      isTTY: false,
      now: NOW,
    });
    assert.equal(code, 1);
    assert.match(stdout.toString(), /Health Score:\s+N\/A/);
    assert.match(stdout.toString(), /Gate:\s+FAIL/);
  });

  const secretToken = "ghp_PRIVATE_REPO_TOKEN_12345";
  const { mockFetch: privateFetch } = createMockFetch({ privateRepo: true });
  await withMockFetch(privateFetch, async () => {
    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(["acme/widget", "--private", "--token", secretToken, "--json"], {
      stdout,
      stderr,
      env: {},
      isTTY: false,
      now: NOW,
    });
    assert.equal(code, 0);
    assert.ok(!stdout.toString().includes(secretToken));
    const parsed = JSON.parse(stdout.toString());
    assert.equal(parsed.repository.private, true);
    assert.equal(parsed.score.total, 100);
  });
});

test("action.yml is a valid composite GitHub Action with safe env-based shell handling", async () => {
  const actionPath = path.join(REPO_ROOT, "action.yml");
  const content = await readFile(actionPath, "utf8");

  assert.match(content, /^name:\s*"?RepoScope Health Check"?/m);
  assert.match(content, /^description:\s*.+/m);
  assert.match(content, /^branding:\s*$/m);
  assert.match(content, /^\s+icon:\s*"?activity"?/m);
  assert.match(content, /^\s+color:\s*"?green"?/m);

  // Required inputs
  for (const input of ["repository", "min-score", "preset", "fail-on-ai", "private", "token"]) {
    assert.match(content, new RegExp(`^  ${input}:`, "m"), `Missing input: ${input}`);
  }

  // Required outputs
  for (const output of ["score", "passed", "coverage"]) {
    assert.match(content, new RegExp(`^  ${output}:`, "m"), `Missing output: ${output}`);
  }

  // Composite action setup
  assert.match(content, /^runs:\s*$/m);
  assert.match(content, /^\s+using:\s*"?composite"?/m);
  assert.match(content, /actions\/setup-node@v4/);
  assert.match(content, /node-version:\s*"?22"?/);
  assert.match(content, /GITHUB_STEP_SUMMARY/);
  assert.match(content, /GITHUB_OUTPUT/);
  assert.match(content, /^\s+env:\s*$/m);

  // Ensure no unsafe direct `${{ inputs.* }}` (or any `${{ ... }}`) inside `run: |` shell block.
  const runBlockMatch = content.match(/run:\s*\|\n([\s\S]*)$/);
  assert.ok(runBlockMatch, "Expected multiline run block in action.yml");
  const runBody = runBlockMatch[1];
  assert.doesNotMatch(runBody, /\$\{\{\s*inputs\./, "run: shell script must not interpolate ${{ inputs.* }} directly");
  assert.doesNotMatch(runBody, /\$\{\{/, "run: shell script must pass GitHub expressions via env: instead of inline ${{ }}");
});
