import test from "node:test";
import assert from "node:assert/strict";
import {
  CRIT_PRESETS,
  defaultCriteriaProfile,
  evaluateScore,
  isStandardProfile,
  normalizeCriteriaProfile,
} from "../public/criteria.mjs";

const now = Date.UTC(2026, 11, 23);

function sampleReport(overrides = {}) {
  return {
    repository: {
      full_name: "acme/lib",
      stargazers_count: 1200,
      archived: false,
      license: { spdx_id: "MIT", name: "MIT License" },
    },
    lastCommit: new Date(now - 3 * 86_400_000).toISOString(),
    contributorCount: 12,
    releaseCount: 4,
    releases: [{ published_at: new Date(now - 10 * 86_400_000).toISOString() }],
    hasReadme: true,
    readme: "# Acme\n\n## Install\n\n" + "x".repeat(900) + "\n\n## Usage\n\nExample.",
    hasTests: true,
    testCount: 6,
    ci: { checked: 5, passed: 5, latest: "success" },
    languages: { TypeScript: 9000, JavaScript: 1000 },
    aiAgents: [],
    treePaths: [
      "package.json",
      "pnpm-lock.yaml",
      "Dockerfile",
      ".github/SECURITY.md",
      "tests/e2e/app.spec.ts",
    ],
    repoSignals: {
      available: true,
      security: ".github/SECURITY.md",
      lockfile: "pnpm-lock.yaml",
      dependencyBot: null,
      linter: "tsconfig.json",
      docker: "Dockerfile",
      contributing: "CONTRIBUTING.md",
      changelog: null,
      busFactor: { coreCount: 3, topShare: 35, topAuthor: "alice" },
    },
    ...overrides,
  };
}

test("default standard profile matches exact web-3 score", () => {
  const profile = defaultCriteriaProfile();
  assert.equal(isStandardProfile(profile), true);
  const res = evaluateScore(sampleReport(), profile, now);
  assert.equal(res.version, "web-3");
  assert.equal(res.total, 100);
  assert.equal(res.breakdown.length, 7);
});

test("presets and extra engineering criteria adjust breakdown and total accurately", () => {
  const prod = {
    preset: "production",
    weights: { ...CRIT_PRESETS.production.weights },
    extras: { ...CRIT_PRESETS.production.extras },
    custom: [],
  };
  assert.equal(isStandardProfile(prod), false);
  const res = evaluateScore(sampleReport(), prod, now);
  assert.match(res.version, /Production/);
  // Missing dependencyBot (6 pts) out of total weight 130 -> ~95
  assert.ok(res.total >= 94 && res.total <= 96, `Expected ~95, got ${res.total}`);
  assert.ok(res.breakdown.some(([name]) => name === "SECURITY.md"));
  assert.ok(res.breakdown.some(([name]) => name === "Bus factor ≥ 2"));
});

test("user custom rules evaluate files, stars, language, license, freshness and no_ai", () => {
  const profile = normalizeCriteriaProfile({
    preset: "custom",
    weights: { activity: 20, ci: 20, tests: 10, contributors: 0, releases: 0, readme: 0, license: 0 },
    extras: {},
    custom: [
      { id: "c1", label: "Есть Dockerfile", type: "file", value: "Dockerfile", weight: 10 },
      { id: "c2", label: "Есть Playwright", type: "file", value: "playwright.config.*", weight: 10 },
      { id: "c3", label: "Популярный (≥500★)", type: "stars", value: "500", weight: 10 },
      { id: "c4", label: "Стек TS", type: "language", value: "TypeScript", weight: 10 },
      { id: "c5", label: "MIT/Apache", type: "license", value: "MIT, Apache-2.0", weight: 5 },
      { id: "c6", label: "Без ИИ", type: "no_ai", value: "", weight: 5 },
    ],
  });
  const res = evaluateScore(sampleReport(), profile, now);
  const byName = Object.fromEntries(res.breakdown.map(([name, pts, max]) => [name, [pts, max]]));
  assert.deepEqual(byName["Есть Dockerfile"], [10, 10]);
  assert.deepEqual(byName["Есть Playwright"], [0, 10]);
  assert.deepEqual(byName["Популярный (≥500★)"], [10, 10]);
  assert.deepEqual(byName["Стек TS"], [10, 10]);
  assert.deepEqual(byName["MIT/Apache"], [5, 5]);
  assert.deepEqual(byName["Без ИИ"], [5, 5]);
  // 90 out of 100 total weight
  assert.equal(res.total, 90);
});

test("no_ai custom rule scores 0 when AI agents are detected", () => {
  const profile = normalizeCriteriaProfile({
    preset: "custom",
    weights: { activity: 25, ci: 25, tests: 15, contributors: 10, releases: 10, readme: 8, license: 7 },
    extras: {},
    custom: [{ id: "noai", label: "Только люди", type: "no_ai", value: "", weight: 20 }],
  });
  const res = evaluateScore(sampleReport({ aiAgents: [{ id: "claude", label: "Claude" }] }), profile, now);
  const row = res.breakdown.find(([name]) => name === "Только люди");
  assert.equal(row[1], 0);
  assert.equal(row[2], 20);
  assert.equal(res.total, Math.round((100 / 120) * 100));
});
