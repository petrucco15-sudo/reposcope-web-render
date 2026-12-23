import test from "node:test";
import assert from "node:assert/strict";
import { extractRepoSignals } from "../public/github.mjs";
import {
  linguistColor,
  formatRepoSize,
  buildCloneCommand,
  buildMarkdownSummary,
} from "../public/insights.mjs";

test("extractRepoSignals detects governance, DevOps, workflows and bus factor accurately", () => {
  const tree = {
    truncated: false,
    tree: [
      { type: "blob", path: ".github/SECURITY.md" },
      { type: "blob", path: "CONTRIBUTING.md" },
      { type: "blob", path: "CHANGELOG.md" },
      { type: "blob", path: ".github/dependabot.yml" },
      { type: "blob", path: ".github/workflows/ci.yml" },
      { type: "blob", path: ".github/workflows/release.yaml" },
      { type: "blob", path: "package.json" },
      { type: "blob", path: "pnpm-lock.yaml" },
      { type: "blob", path: "tsconfig.json" },
      { type: "blob", path: "Dockerfile" },
    ],
  };
  const contributors = [
    { login: "alice", contributions: 80 },
    { login: "bob", contributions: 15 },
    { login: "carol", contributions: 5 },
  ];
  const signals = extractRepoSignals(tree, contributors);
  assert.equal(signals.available, true);
  assert.equal(signals.security, ".github/SECURITY.md");
  assert.equal(signals.contributing, "CONTRIBUTING.md");
  assert.equal(signals.changelog, "CHANGELOG.md");
  assert.equal(signals.dependencyBot, ".github/dependabot.yml");
  assert.equal(signals.lockfile, "pnpm-lock.yaml");
  assert.equal(signals.linter, "tsconfig.json");
  assert.equal(signals.docker, "Dockerfile");
  assert.deepEqual(signals.workflows, [".github/workflows/ci.yml", ".github/workflows/release.yaml"]);
  assert.deepEqual(signals.manifests, ["package.json"]);
  assert.equal(signals.busFactor.coreCount, 1);
  assert.equal(signals.busFactor.topShare, 80);
  assert.equal(signals.busFactor.topAuthor, "alice");
});

test("extractRepoSignals calculates multi-author bus factor when commits are distributed", () => {
  const signals = extractRepoSignals(null, [
    { login: "dev1", contributions: 30 },
    { login: "dev2", contributions: 25 },
    { login: "dev3", contributions: 25 },
    { login: "dev4", contributions: 20 },
  ]);
  assert.equal(signals.available, false);
  assert.equal(signals.busFactor.coreCount, 2);
  assert.equal(signals.busFactor.topShare, 30);
});

test("linguistColor, formatRepoSize, buildCloneCommand and buildMarkdownSummary format cleanly", () => {
  assert.equal(linguistColor("TypeScript"), "#3178c6");
  assert.equal(linguistColor("Rust"), "#dea584");
  assert.match(linguistColor("CustomLang", 0), /^#[0-9a-f]{6}$/i);

  assert.equal(formatRepoSize(512), "512 КБ");
  assert.equal(formatRepoSize(2048), "2,0 МБ");
  assert.equal(formatRepoSize(25600), "25 МБ");

  const report = {
    repository: {
      full_name: "vitejs/vite",
      stargazers_count: 85000,
      forks_count: 8200,
      license: { spdx_id: "MIT" },
    },
    lastCommit: "2026-12-23T15:00:00Z",
    ci: { checked: 5, passed: 5 },
    hasTests: true,
    testCount: 42,
    score: { total: 100, coverage: 100, warnings: [] },
    repoSignals: { busFactor: { coreCount: 4, topShare: 22, topAuthor: "patak-dev" } },
    aiMentions: [],
  };
  assert.equal(buildCloneCommand(report), "git clone https://github.com/vitejs/vite.git");
  const md = buildMarkdownSummary(report, {
    formatNumber: v => String(v),
    formatDate: () => "23 дек. 2026 г.",
  });
  assert.match(md, /## RepoScope · `vitejs\/vite`/);
  assert.match(md, /Health Score \(web-3\):\*\* 100 \/ 100/);
  assert.match(md, /Bus factor:\*\* 4 \(топ-1: patak-dev, 22%\)/);
  assert.match(md, /https:\/\/github\.com\/vitejs\/vite/);
});
