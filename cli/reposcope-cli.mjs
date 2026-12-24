#!/usr/bin/env node
import { appendFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  analyze,
  analyzeSession,
  extractRepoSignals,
  parseTarget,
} from "../public/github.mjs";
import {
  CRIT_PRESETS,
  defaultCriteriaProfile,
  evaluateScore,
} from "../public/criteria.mjs";
import {
  buildMarkdownSummary,
  formatRepoSize,
} from "../public/insights.mjs";

export const CLI_VERSION = "2.2.0";

const PRESET_MAP = {
  standard: { cliName: "standard", key: "standard" },
  open_source: { cliName: "open_source", key: "opensource" },
  opensource: { cliName: "open_source", key: "opensource" },
  "open-source": { cliName: "open_source", key: "opensource" },
  production: { cliName: "production", key: "production" },
};

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
};

const SIGNAL_DEFINITIONS = [
  ["security", "SECURITY.md"],
  ["contributing", "CONTRIBUTING.md"],
  ["changelog", "CHANGELOG"],
  ["codeOfConduct", "CODE_OF_CONDUCT"],
  ["templates", "Issue/PR Templates"],
  ["dependencyBot", "Dependabot / Renovate"],
  ["lockfile", "Lockfile"],
  ["linter", "Linter / Types"],
  ["docker", "Docker / Devcontainer"],
];

export const HELP_TEXT = [
  `reposcope ${CLI_VERSION}`,
  "",
  "Usage:",
  "  reposcope <owner/repo | github-url> [options]",
  "",
  "Options:",
  "  --min-score <0..100>                  CI gate: fail (exit 1) if score is missing or below threshold",
  "  --preset <standard|open_source|production>",
  "                                        Scoring profile from criteria engine (default: standard)",
  "  --token <token>                       GitHub API token (auto-reads GITHUB_TOKEN or GH_TOKEN)",
  "  --private                             Allow private repository analysis (requires token)",
  "  --json                                Print structured JSON report to stdout",
  "  --markdown                            Print GitHub Flavored Markdown report to stdout",
  "  --summary-file <path>                 Write Markdown summary to file (e.g. $GITHUB_STEP_SUMMARY)",
  "  --fail-on-ai                          Fail (exit 1) if AI coding agents are detected",
  "  -v, --version                         Show CLI version",
  "  -h, --help                            Show this help message",
].join("\n");

export function resolvePresetProfile(presetName = "standard") {
  const key = String(presetName ?? "standard").trim().toLowerCase();
  const mapped = PRESET_MAP[key];
  if (!mapped) {
    throw new Error(`Invalid --preset value "${presetName}". Expected: standard, open_source, production.`);
  }
  const preset = CRIT_PRESETS[mapped.key];
  if (!preset) return defaultCriteriaProfile();
  return {
    preset: preset.id,
    weights: { ...preset.weights },
    extras: { ...preset.extras },
    custom: [...(preset.custom ?? [])],
  };
}

function parseMinScore(raw) {
  const str = String(raw ?? "").trim();
  if (!str || !/^-?\d+(?:\.\d+)?$/.test(str)) {
    throw new Error(`Invalid --min-score value "${raw}". Expected a number between 0 and 100.`);
  }
  const num = Number(str);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new Error(`Invalid --min-score value "${raw}". Expected a number between 0 and 100.`);
  }
  return num;
}

export function parseCliArgs(argv = [], env = process.env) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const opts = {
    target: null,
    minScore: null,
    preset: "standard",
    token: "",
    private: false,
    json: false,
    markdown: false,
    summaryFile: null,
    failOnAi: false,
    help: false,
    version: false,
  };

  let positionalOnly = false;

  const takeValue = (index, flag, inlineValue) => {
    if (inlineValue !== undefined) {
      if (!inlineValue.length) throw new Error(`Option ${flag} requires a value.`);
      return { value: inlineValue, nextIndex: index };
    }
    const next = args[index + 1];
    if (next === undefined || (next.startsWith("-") && flag !== "--min-score")) {
      throw new Error(`Option ${flag} requires a value.`);
    }
    return { value: next, nextIndex: index + 1 };
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!positionalOnly && arg === "--") {
      positionalOnly = true;
      continue;
    }

    if (!positionalOnly && arg.startsWith("-")) {
      const eq = arg.indexOf("=");
      const flag = eq === -1 ? arg : arg.slice(0, eq);
      const inlineValue = eq === -1 ? undefined : arg.slice(eq + 1);

      switch (flag) {
        case "-h":
        case "--help":
          opts.help = true;
          break;
        case "-v":
        case "--version":
          opts.version = true;
          break;
        case "--private":
          opts.private = true;
          break;
        case "--json":
          opts.json = true;
          break;
        case "--markdown":
          opts.markdown = true;
          break;
        case "--fail-on-ai":
          opts.failOnAi = true;
          break;
        case "--min-score": {
          const taken = takeValue(i, flag, inlineValue);
          opts.minScore = parseMinScore(taken.value);
          i = taken.nextIndex;
          break;
        }
        case "--preset": {
          const taken = takeValue(i, flag, inlineValue);
          const mapped = PRESET_MAP[taken.value.trim().toLowerCase()];
          if (!mapped) {
            throw new Error(`Invalid --preset value "${taken.value}". Expected: standard, open_source, production.`);
          }
          opts.preset = mapped.cliName;
          i = taken.nextIndex;
          break;
        }
        case "--token": {
          const taken = takeValue(i, flag, inlineValue);
          if (!taken.value.trim()) throw new Error("Option --token requires a non-empty value.");
          opts.token = taken.value.trim();
          i = taken.nextIndex;
          break;
        }
        case "--summary-file": {
          const taken = takeValue(i, flag, inlineValue);
          if (!taken.value.trim()) throw new Error("Option --summary-file requires a file path.");
          opts.summaryFile = taken.value.trim();
          i = taken.nextIndex;
          break;
        }
        default:
          throw new Error(`Unknown option: ${flag}`);
      }
      continue;
    }

    if (opts.target !== null) {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
    opts.target = arg.trim();
  }

  if (!opts.token) {
    const envToken = env?.GITHUB_TOKEN || env?.GH_TOKEN || "";
    opts.token = String(envToken).trim();
  }

  if (opts.help || opts.version) return opts;

  if (!opts.target) {
    throw new Error("Missing required repository argument (<owner/repo | github-url>). Run with --help for usage.");
  }

  const parsed = parseTarget(opts.target);
  if (!parsed.repo) {
    throw new Error(`Target "${opts.target}" must include both owner and repository (owner/repo).`);
  }

  if (opts.private && !opts.token) {
    throw new Error("Option --private requires a GitHub token (--token, GITHUB_TOKEN, or GH_TOKEN).");
  }

  if (opts.json && opts.markdown) {
    throw new Error("Options --json and --markdown cannot be used together (use --summary-file with --json instead).");
  }

  return opts;
}

export function evaluateGate(report, evaluation, options = {}) {
  const minScore = options.minScore ?? null;
  const failOnAi = Boolean(options.failOnAi);
  const reasons = [];
  const total = evaluation?.total ?? null;
  const aiAgents = Array.isArray(report?.aiAgents) ? report.aiAgents : [];

  if (minScore !== null) {
    if (total === null) {
      reasons.push(`Health Score unavailable (required >= ${minScore}).`);
    } else if (total < minScore) {
      reasons.push(`Health Score ${total}/100 is below minimum ${minScore}.`);
    }
  }

  if (failOnAi && aiAgents.length > 0) {
    const names = aiAgents.map(agent => agent.label || agent.id).slice(0, 5).join(", ");
    reasons.push(`AI coding agents detected: ${names}.`);
  }

  return {
    passed: reasons.length === 0,
    minScore,
    failOnAi,
    reasons,
  };
}

function formatNumber(value) {
  return Number.isFinite(value) ? Number(value).toLocaleString("en-US") : "N/A";
}

function formatIsoDate(value) {
  if (!value) return "N/A";
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return "N/A";
  return new Date(ts).toISOString().slice(0, 10);
}

function formatCiSummary(ci) {
  if (!ci) return "Unavailable";
  if (ci.checked === 0) return "No completed runs on default branch";
  const latest = ci.latest ? `, latest: ${ci.latest}` : "";
  return `${ci.passed}/${ci.checked} passing${latest}`;
}

function formatTestsSummary(report) {
  if (report?.hasTests == null) return "Unavailable";
  if (!report.hasTests) return "Not found";
  if (Number.isFinite(report.testCount)) {
    return `${report.testCount} file${report.testCount === 1 ? "" : "s"}${report.testPath ? ` (e.g. ${report.testPath})` : ""}`;
  }
  return report.testPath ? `Found (${report.testPath})` : "Found";
}

function formatBusFactorSummary(signals) {
  const bf = signals?.busFactor;
  if (!bf) return "Unavailable";
  return `${bf.coreCount} (top contributor: ${bf.topAuthor}, ${bf.topShare}%)`;
}

function formatAiAgentLine(agent) {
  const name = agent.vendor && !agent.generic && !String(agent.label).includes(agent.vendor)
    ? `${agent.label} (${agent.vendor})`
    : String(agent.label || agent.id);
  const parts = [];
  if (agent.commits) {
    const roles = [
      ["author", agent.roles?.author],
      ["co-author", agent.roles?.coauthor],
      ["committer", agent.roles?.committer],
      ["signature", agent.roles?.signature],
    ].filter(([, count]) => count > 0).map(([role, count]) => `${role} ${count}`);
    parts.push(`${agent.commits} commit${agent.commits === 1 ? "" : "s"}${roles.length ? ` (${roles.join(", ")})` : ""}`);
  }
  if (agent.contributor) {
    parts.push(`contributor${agent.contributions ? ` (${agent.contributions})` : ""}`);
  }
  return parts.length ? `${name}: ${parts.join("; ")}` : name;
}

function resolveInputs(report, evaluation, signals) {
  const evalScore = evaluation ?? report?.score ?? evaluateScore(report ?? {}, defaultCriteriaProfile());
  const sig = signals ?? report?.repoSignals ?? null;
  return { evalScore, sig };
}

function paint(text, code, useColor) {
  return useColor ? code + text + ANSI.reset : text;
}

function scoreBar(total, width = 20) {
  if (total == null) return "░".repeat(width);
  const filled = Math.max(0, Math.min(width, Math.round((total / 100) * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function escapeMdCell(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function formatTerminalReport(report, evaluation, signals, options = {}) {
  const { evalScore, sig } = resolveInputs(report, evaluation, signals);
  const useColor = Boolean(options.isTTY ?? options.color ?? false);
  const presetName = options.preset ?? (evalScore.profileLabel ? evalScore.profileLabel : "standard");
  const gate = options.gate ?? { passed: true, minScore: null, failOnAi: false, reasons: [] };
  const repo = report?.repository ?? {};
  const fullName = repo.full_name || "unknown/repository";
  const visibility = repo.private ? "private" : "public";
  const sizeText = formatRepoSize(repo.size);
  const aiAgents = Array.isArray(report?.aiAgents) ? report.aiAgents : [];
  const scoreColor = evalScore.total == null
    ? ANSI.dim
    : evalScore.total >= 80
      ? ANSI.green
      : evalScore.total >= 50
        ? ANSI.yellow
        : ANSI.red;

  const lines = [];
  const rule = useColor ? paint("─".repeat(64), ANSI.dim, true) : "-".repeat(64);

  lines.push(paint(`RepoScope ${CLI_VERSION}`, ANSI.bold + ANSI.cyan, useColor));
  lines.push(rule);

  const metaTags = [visibility, repo.archived ? "archived" : null, repo.default_branch || null, sizeText || null].filter(Boolean);
  lines.push(`Repo:         ${paint(fullName, ANSI.bold, useColor)}${metaTags.length ? ` (${metaTags.join(", ")})` : ""}`);

  const scoreText = evalScore.total == null ? "N/A" : `${evalScore.total}/100`;
  const scoreDisplay = useColor
    ? `${paint(scoreText, ANSI.bold + scoreColor, true)}  ${paint(scoreBar(evalScore.total, 16), scoreColor, true)}`
    : scoreText;
  lines.push(`Health Score: ${scoreDisplay}`);
  lines.push(`Preset:       ${presetName}${evalScore.version ? ` (${evalScore.version})` : ""}`);
  lines.push(`Coverage:     ${evalScore.coverage ?? 0}%${evalScore.preliminary ? " (preliminary)" : ""}`);
  lines.push(`CI Status:    ${formatCiSummary(report?.ci)}`);
  lines.push(`Tests:        ${formatTestsSummary(report)}`);
  lines.push(`Bus Factor:   ${formatBusFactorSummary(sig)}`);
  lines.push(`License:      ${repo.license?.spdx_id || "None"}`);
  lines.push(`Last Commit:  ${formatIsoDate(report?.lastCommit)}`);

  if (Array.isArray(evalScore.breakdown) && evalScore.breakdown.length > 0) {
    lines.push("");
    lines.push(paint("Breakdown", ANSI.bold, useColor));
    for (const [label, points, max] of evalScore.breakdown) {
      const pts = points == null ? "N/A" : `${points}/${max}`;
      lines.push(`  ${String(label).padEnd(24)} ${pts.padStart(7)}`);
    }
  }

  lines.push("");
  lines.push(paint("Engineering Signals", ANSI.bold, useColor));
  if (sig?.available) {
    for (const [key, label] of SIGNAL_DEFINITIONS) {
      const foundPath = sig[key];
      const mark = foundPath
        ? paint("+", ANSI.green, useColor)
        : paint("-", ANSI.dim, useColor);
      lines.push(`  ${mark} ${label.padEnd(22)} ${foundPath || "missing"}`);
    }
    const wfCount = Array.isArray(sig.workflows) ? sig.workflows.length : 0;
    const wfList = wfCount ? sig.workflows.map(p => p.split("/").pop()).join(", ") : "none";
    lines.push(`  ${wfCount ? paint("+", ANSI.green, useColor) : paint("-", ANSI.dim, useColor)} ${"Workflows".padEnd(22)} ${wfCount ? `${wfCount} (${wfList})` : "none"}`);
  } else {
    lines.push("  File tree unavailable.");
  }

  lines.push("");
  lines.push(paint("AI Contributors", ANSI.bold, useColor));
  if (aiAgents.length > 0) {
    for (const agent of aiAgents) {
      lines.push(`  - ${formatAiAgentLine(agent)}`);
    }
  } else {
    lines.push("  None detected");
  }

  if (Array.isArray(evalScore.warnings) && evalScore.warnings.length > 0) {
    lines.push("");
    lines.push(paint("Warnings", ANSI.bold + ANSI.yellow, useColor));
    for (const warning of evalScore.warnings) {
      lines.push(`  - ${warning}`);
    }
  }

  lines.push(rule);
  const gateBadge = gate.passed
    ? paint("PASS", ANSI.bold + ANSI.green, useColor)
    : paint("FAIL", ANSI.bold + ANSI.red, useColor);
  const gateDetails = [];
  if (gate.minScore !== null) gateDetails.push(`min-score=${gate.minScore}`);
  if (gate.failOnAi) gateDetails.push("fail-on-ai=true");
  lines.push(`Gate:         ${gateBadge}${gateDetails.length ? ` (${gateDetails.join(", ")})` : ""}`);
  for (const reason of gate.reasons ?? []) {
    lines.push(`  - ${reason}`);
  }

  return lines.join("\n");
}

export function formatJsonReport(report, evaluation, signals, options = {}) {
  const { evalScore, sig } = resolveInputs(report, evaluation, signals);
  const presetName = options.preset ?? "standard";
  const gate = options.gate ?? { passed: true, minScore: null, failOnAi: false, reasons: [] };
  const repo = report?.repository ?? {};
  const fullName = repo.full_name || null;
  const aiAgents = Array.isArray(report?.aiAgents)
    ? report.aiAgents.map(agent => ({
        id: agent.id,
        label: agent.label,
        vendor: agent.vendor ?? null,
        login: agent.login ?? null,
        contributor: Boolean(agent.contributor),
        contributions: agent.contributions ?? null,
        commits: agent.commits ?? 0,
        roles: agent.roles ?? null,
        models: Array.isArray(agent.models) ? agent.models : [],
      }))
    : [];

  const payload = {
    version: CLI_VERSION,
    repository: {
      fullName,
      url: fullName ? `https://github.com/${fullName}` : null,
      private: Boolean(repo.private || report?.privateMode),
      archived: Boolean(repo.archived),
      defaultBranch: repo.default_branch ?? null,
      stars: Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : null,
      forks: Number.isFinite(repo.forks_count) ? repo.forks_count : null,
      sizeKb: Number.isFinite(repo.size) ? repo.size : null,
      license: repo.license?.spdx_id ?? null,
      lastCommit: report?.lastCommit ?? null,
    },
    preset: presetName,
    score: {
      version: evalScore.version ?? "web-3",
      total: evalScore.total ?? null,
      coverage: evalScore.coverage ?? 0,
      preliminary: Boolean(evalScore.preliminary),
      breakdown: Array.isArray(evalScore.breakdown)
        ? evalScore.breakdown.map(([label, points, max, explanation]) => ({
            label,
            points,
            max,
            explanation: explanation ?? null,
          }))
        : [],
      warnings: Array.isArray(evalScore.warnings) ? [...evalScore.warnings] : [],
    },
    metrics: {
      ci: report?.ci ?? null,
      tests: {
        hasTests: report?.hasTests ?? null,
        testCount: report?.testCount ?? null,
        testPath: report?.testPath ?? null,
      },
      contributors: {
        count: report?.contributorCount ?? null,
        truncated: Boolean(report?.contributorsTruncated),
      },
      releases: {
        count: report?.releaseCount ?? null,
      },
      readme: {
        present: report?.hasReadme ?? null,
      },
      issues: report?.issueCount ?? null,
      pulls: report?.pullCount ?? null,
      languages: report?.languages ?? null,
    },
    signals: sig ?? null,
    ai: {
      detected: aiAgents.length > 0,
      agents: aiAgents,
      mentions: Array.isArray(report?.aiMentions) ? [...report.aiMentions] : [],
      commitSample: report?.aiCommitSample ?? null,
    },
    gate: {
      passed: Boolean(gate.passed),
      minScore: gate.minScore ?? null,
      failOnAi: Boolean(gate.failOnAi),
      reasons: Array.isArray(gate.reasons) ? [...gate.reasons] : [],
    },
  };

  return JSON.stringify(payload, null, 2);
}

export function formatMarkdownReport(report, evaluation, signals, options = {}) {
  const { evalScore, sig } = resolveInputs(report, evaluation, signals);
  const presetName = options.preset ?? "standard";
  const gate = options.gate ?? { passed: true, minScore: null, failOnAi: false, reasons: [] };
  const repo = report?.repository ?? {};
  const fullName = repo.full_name || "unknown/repository";

  const baseSummary = buildMarkdownSummary(
    { ...report, repository: { ...repo, full_name: fullName }, score: evalScore, repoSignals: sig },
    { formatNumber, formatDate: formatIsoDate }
  );

  const rawLines = baseSummary ? baseSummary.split("\n") : [`## RepoScope · \`${fullName}\``];
  const sourceIdx = rawLines.findIndex(line => line.startsWith("Источник:"));
  const footerLines = sourceIdx >= 0 ? rawLines.slice(sourceIdx) : [`Источник: https://github.com/${fullName}`];
  const headerLines = (sourceIdx >= 0 ? rawLines.slice(0, sourceIdx) : rawLines)
    .map(line => line.replace(
      "**Health Score (web-3):**",
      `**Health Score (${evalScore.version || "web-3"}):**`
    ));

  while (headerLines.length > 0 && headerLines[headerLines.length - 1] === "") {
    headerLines.pop();
  }

  const gateStatus = gate.passed ? "PASS" : "FAIL";
  const gateMeta = [];
  if (gate.minScore !== null) gateMeta.push(`min-score >= ${gate.minScore}`);
  if (gate.failOnAi) gateMeta.push("fail-on-ai");

  const lines = [
    ...headerLines,
    `- **Preset:** \`${presetName}\``,
    `- **Gate:** **${gateStatus}**${gateMeta.length ? ` (${gateMeta.join(", ")})` : ""}`,
  ];

  if (gate.reasons?.length) {
    for (const reason of gate.reasons) {
      lines.push(`  - ${reason}`);
    }
  }

  if (Array.isArray(evalScore.breakdown) && evalScore.breakdown.length > 0) {
    lines.push("", "### Score Breakdown", "", "| Criterion | Score | Weight | Notes |", "| --- | ---: | ---: | --- |");
    for (const [label, points, max, explanation] of evalScore.breakdown) {
      const pts = points == null ? "N/A" : String(points);
      lines.push(`| ${escapeMdCell(label)} | ${pts} | ${max} | ${escapeMdCell(explanation || "")} |`);
    }
  }

  if (sig?.available) {
    lines.push("", "### Engineering Signals", "", "| Signal | Status | Path |", "| --- | --- | --- |");
    for (const [key, label] of SIGNAL_DEFINITIONS) {
      const foundPath = sig[key];
      lines.push(`| ${escapeMdCell(label)} | ${foundPath ? "Present" : "Missing"} | ${foundPath ? `\`${escapeMdCell(foundPath)}\`` : "—"} |`);
    }
    const wfCount = Array.isArray(sig.workflows) ? sig.workflows.length : 0;
    const wfText = wfCount ? sig.workflows.map(p => `\`${escapeMdCell(p.split("/").pop())}\``).join(", ") : "—";
    lines.push(`| GitHub Workflows | ${wfCount ? `${wfCount} file${wfCount === 1 ? "" : "s"}` : "Missing"} | ${wfText} |`);
  }

  const aiAgents = Array.isArray(report?.aiAgents) ? report.aiAgents : [];
  if (aiAgents.length > 0) {
    lines.push("", "### AI Contributors", "");
    for (const agent of aiAgents) {
      lines.push(`- ${formatAiAgentLine(agent)}`);
    }
  }

  lines.push("", ...footerLines);
  return lines.join("\n");
}

function sanitizeErrorMessage(message, token) {
  let text = String(message ?? "Unknown error");
  if (token) {
    text = text.split(token).join("[REDACTED]");
  }
  return text;
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const signal = io.signal ?? new AbortController().signal;
  const isTTY = typeof io.isTTY === "boolean" ? io.isTTY : Boolean(stdout?.isTTY);
  const now = io.now ?? Date.now();

  let opts;
  try {
    opts = parseCliArgs(argv, env);
  } catch (error) {
    stderr.write(`Error: ${error.message}\n`);
    return 2;
  }

  if (opts.help) {
    stdout.write(HELP_TEXT + "\n");
    return 0;
  }

  if (opts.version) {
    stdout.write(`reposcope ${CLI_VERSION}\n`);
    return 0;
  }

  let report;
  try {
    const target = parseTarget(opts.target);
    report = opts.token
      ? await analyzeSession(target, signal, opts.token, Boolean(opts.private))
      : await analyze(target, signal, true);
  } catch (error) {
    stderr.write(`Error: ${sanitizeErrorMessage(error?.message || error, opts.token)}\n`);
    return 1;
  }

  const profile = resolvePresetProfile(opts.preset);
  const evaluation = evaluateScore(report, profile, now);
  const signals = report.repoSignals ?? extractRepoSignals(null, report.contributors);
  const gate = evaluateGate(report, evaluation, opts);
  const fmtOptions = { preset: opts.preset, gate, isTTY };

  if (opts.summaryFile) {
    try {
      const md = formatMarkdownReport(report, evaluation, signals, fmtOptions);
      if (env?.GITHUB_STEP_SUMMARY && opts.summaryFile === env.GITHUB_STEP_SUMMARY) {
        await appendFile(opts.summaryFile, md + "\n\n", "utf8");
      } else {
        await writeFile(opts.summaryFile, md + "\n", "utf8");
      }
    } catch (error) {
      stderr.write(`Error writing summary file: ${sanitizeErrorMessage(error?.message || error, opts.token)}\n`);
      return 1;
    }
  }

  if (opts.json) {
    stdout.write(formatJsonReport(report, evaluation, signals, fmtOptions) + "\n");
  } else if (opts.markdown) {
    stdout.write(formatMarkdownReport(report, evaluation, signals, fmtOptions) + "\n");
  } else {
    stdout.write(formatTerminalReport(report, evaluation, signals, fmtOptions) + "\n");
  }

  return gate.passed ? 0 : 1;
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  if (import.meta.url === pathToFileURL(entry).href) return true;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
