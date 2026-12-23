// GitHub-style engineering insights: Linguist bar, 12-week commit heatmap,
// live CI runs, recent commits, engineering readiness checklist, bus factor,
// and Markdown summary export. Zero inline style attributes (CSP-safe).

const INS_DAY_MS = 86_400_000;
const INS_SHORT_DATE = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", timeZone: "UTC" });

export const LINGUIST_COLORS = {
  TypeScript: "#3178c6",
  JavaScript: "#f1e05a",
  Python: "#3572a5",
  Rust: "#dea584",
  Go: "#00add8",
  HTML: "#e34c26",
  CSS: "#663399",
  SCSS: "#c6538c",
  Vue: "#41b883",
  Svelte: "#ff3e00",
  Shell: "#89e051",
  "C++": "#f34b7d",
  C: "#555555",
  "C#": "#178600",
  Java: "#b07219",
  Kotlin: "#a97bff",
  Swift: "#f05138",
  PHP: "#4f5d95",
  Ruby: "#701516",
  Dart: "#00b4ab",
  Dockerfile: "#384d54",
  YAML: "#cb171e",
  Markdown: "#083fa1",
  JSON: "#8b949e",
  SQL: "#e38c00",
  Lua: "#000080",
  Zig: "#ec915c",
  Elixir: "#6e4a7e",
  Scala: "#c22d40",
  PowerShell: "#012456",
  Makefile: "#427819",
};

const INS_FALLBACK_COLORS = ["#4493f8", "#3fb950", "#d29922", "#a371f7", "#f78166", "#7d8590"];

export function linguistColor(name, index = 0) {
  return LINGUIST_COLORS[name] || INS_FALLBACK_COLORS[index % INS_FALLBACK_COLORS.length];
}

function insBlobUrl(fullName, shaOrBranch, filePath) {
  const ref = encodeURIComponent(shaOrBranch || "HEAD");
  return "https://github.com/" + fullName + "/blob/" + ref + "/" +
    String(filePath).split("/").map(encodeURIComponent).join("/");
}

function insSafeHomepage(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : "https://" + raw.trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function formatRepoSize(kb) {
  if (!Number.isFinite(kb) || kb <= 0) return "";
  if (kb < 1024) return kb + " КБ";
  const mb = kb / 1024;
  return (mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace(".", ",")) + " МБ";
}

export function renderRepoMeta(report, deps) {
  const { element, textNode } = deps;
  const repo = report.repository ?? {};
  const badgesEl = element("repo-badges");
  if (badgesEl) {
    const badges = [];
    badges.push([report.privateMode || repo.private ? "Private" : "Public", report.privateMode || repo.private ? "warn" : "neutral"]);
    if (repo.archived) badges.push(["Archived", "warn"]);
    if (repo.fork) badges.push(["Fork", "neutral"]);
    if (repo.is_template) badges.push(["Template", "neutral"]);
    if (repo.default_branch) badges.push([repo.default_branch, "mono"]);
    badgesEl.replaceChildren(...badges.map(([label, kind]) => {
      const span = textNode("span", label);
      span.className = "gh-pill gh-pill-" + kind;
      return span;
    }));
  }

  const topicsEl = element("repo-topics");
  if (topicsEl) {
    const topics = Array.isArray(repo.topics)
      ? repo.topics.filter(t => typeof t === "string" && /^[a-z0-9][a-z0-9-]{0,49}$/i.test(t)).slice(0, 8)
      : [];
    const homepage = insSafeHomepage(repo.homepage);
    const nodes = [];
    if (homepage) {
      const link = textNode("a", homepage.host + (homepage.pathname !== "/" ? homepage.pathname.replace(/\/$/, "") : ""));
      link.className = "gh-homepage";
      link.href = homepage.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      nodes.push(link);
    }
    for (const topic of topics) {
      const tag = textNode("a", topic);
      tag.className = "gh-topic";
      tag.href = "https://github.com/topics/" + encodeURIComponent(topic);
      tag.target = "_blank";
      tag.rel = "noopener noreferrer";
      nodes.push(tag);
    }
    topicsEl.replaceChildren(...nodes);
    topicsEl.hidden = !nodes.length;
  }
}

export function renderLanguageBar(container, entries, total, deps) {
  if (!container) return;
  if (!entries.length || total <= 0) {
    container.replaceChildren();
    container.hidden = true;
    return;
  }
  const top = entries.slice(0, 7);
  const shown = top.reduce((sum, [, size]) => sum + size, 0);
  const rest = total - shown;
  const segments = rest > 0 ? [...top, ["Другие", rest]] : top;
  container.hidden = false;
  container.replaceChildren(...segments.map(([lang, size], idx) => {
    const seg = document.createElement("span");
    seg.className = "lang-bar-seg";
    const pct = Math.max(0.6, (size / total) * 100);
    seg.style?.setProperty?.("--seg", pct.toFixed(2) + "%");
    seg.style?.setProperty?.("--lang-color", lang === "Другие" ? "#7d8590" : linguistColor(lang, idx));
    seg.title = lang + " · " + ((size / total) * 100).toFixed(1).replace(".", ",") + "%";
    return seg;
  }));
}

export function renderCommitHeatmap(container, commitDates, endDateMs, deps) {
  if (!container) return;
  const dates = Array.isArray(commitDates) ? commitDates : [];
  if (!dates.length || !Number.isFinite(endDateMs)) {
    container.replaceChildren();
    container.hidden = true;
    return;
  }
  const daysCount = 84; // 12 weeks
  const counts = Array(daysCount).fill(0);
  for (const iso of dates) {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) continue;
    const idx = daysCount - 1 + Math.floor((ts - endDateMs) / INS_DAY_MS);
    if (idx >= 0 && idx < daysCount) counts[idx]++;
  }
  const max = Math.max(1, ...counts);
  const activeDays = counts.filter(c => c > 0).length;

  const head = document.createElement("div");
  head.className = "heatmap-head";
  head.append(
    deps.textNode("span", "Календарь выборки (12 недель)"),
    deps.textNode("span", "Активных дней: " + activeDays)
  );

  const grid = document.createElement("div");
  grid.className = "heatmap-grid";
  grid.setAttribute?.("role", "img");
  grid.setAttribute?.("aria-label", "Тепловая карта активности за 12 недель: активных дней " + activeDays);

  const cells = counts.map((count, i) => {
    const cell = document.createElement("span");
    cell.className = "heatmap-cell";
    const level = count === 0 ? 0
      : count <= Math.ceil(max * 0.25) ? 1
      : count <= Math.ceil(max * 0.5) ? 2
      : count <= Math.ceil(max * 0.75) ? 3 : 4;
    cell.dataset.level = String(level);
    const dayStr = INS_SHORT_DATE.format(endDateMs - (daysCount - 1 - i) * INS_DAY_MS);
    cell.title = dayStr + " · " + count + " комм.";
    return cell;
  });
  grid.replaceChildren(...cells);

  const legend = document.createElement("div");
  legend.className = "heatmap-legend";
  legend.append(deps.textNode("span", "Меньше"));
  for (let lvl = 0; lvl <= 4; lvl++) {
    const dot = document.createElement("span");
    dot.className = "heatmap-cell";
    dot.dataset.level = String(lvl);
    legend.append(dot);
  }
  legend.append(deps.textNode("span", "Больше"));

  container.hidden = false;
  container.replaceChildren(head, grid, legend);
}

export function renderRecentCommits(container, report, deps) {
  if (!container) return;
  const list = Array.isArray(report.recentCommits) ? report.recentCommits.slice(0, 5) : [];
  if (!list.length) {
    container.replaceChildren();
    container.hidden = true;
    return;
  }
  const fullName = report.repository?.full_name ?? "";
  const title = deps.textNode("h4", "Последние коммиты");
  title.className = "subpanel-title";
  const ul = document.createElement("ul");
  ul.className = "commit-feed";
  for (const commit of list) {
    const li = document.createElement("li");
    li.className = "commit-item";
    const shaLink = deps.githubLink(commit.sha.slice(0, 7), "https://github.com/" + fullName + "/commit/" + commit.sha);
    shaLink.className = "commit-sha";
    const msg = deps.textNode("span", commit.message || "Без описания");
    msg.className = "commit-msg";
    msg.title = commit.message || "";
    const meta = deps.textNode("span", [commit.author, deps.formatRelative(commit.date) || deps.formatDate(commit.date)].filter(Boolean).join(" · "));
    meta.className = "commit-meta";
    li.append(shaLink, msg, meta);
    ul.append(li);
  }
  container.hidden = false;
  container.replaceChildren(title, ul);
}

export function renderLiveCiRuns(report, deps) {
  const runs = Array.isArray(report.ci?.runs) ? report.ci.runs : [];
  if (!runs.length) return null;
  const ul = document.createElement("ul");
  ul.className = "ci-runs-list";
  for (const run of runs) {
    const li = document.createElement("li");
    li.className = "ci-run-row";
    const state = run.conclusion === "success" ? "pass"
      : ["failure", "timed_out", "startup_failure"].includes(run.conclusion) ? "fail"
      : "pending";
    const dot = deps.textNode("span", state === "pass" ? "✓" : state === "fail" ? "✕" : "•");
    dot.className = "ci-dot ci-dot-" + state;
    dot.setAttribute?.("aria-hidden", "true");
    const nameEl = run.url ? deps.githubLink(run.name, run.url) : deps.textNode("span", run.name);
    nameEl.className = "ci-run-name";
    const meta = document.createElement("span");
    meta.className = "ci-run-meta";
    if (run.sha) {
      const code = deps.textNode("code", run.sha);
      meta.append(code);
    }
    const when = deps.formatRelative(run.createdAt) || deps.formatDate(run.createdAt);
    if (when && when !== "—") meta.append(deps.textNode("span", when));
    li.append(dot, nameEl, meta);
    ul.append(li);
  }
  return ul;
}

export function renderEngineeringSignals(report, deps) {
  const { element, textNode, githubLink } = deps;
  const panel = element("signals-panel");
  const listEl = element("signals-list");
  const busEl = element("bus-factor");
  const wfEl = element("workflows-list");
  if (!panel || !listEl) return;

  const sig = report.repoSignals;
  if (!sig || (!sig.available && !sig.busFactor)) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  if (busEl) {
    if (sig.busFactor) {
      const { coreCount, topShare, topAuthor } = sig.busFactor;
      const risk = topShare >= 75 ? "low" : topShare >= 50 ? "mid" : "high";
      busEl.dataset.tier = risk;
      const headline = risk === "low"
        ? "Высокая концентрация коммитов · Bus factor " + coreCount
        : "Распределение коммитов · Bus factor " + coreCount;
      const detail = "Топ-1 участник (" + topAuthor + ") — " + topShare + "% коммитов выборки" +
        (coreCount > 1 ? "; 50% кода написали " + coreCount + " чел." : ".");
      busEl.replaceChildren(textNode("strong", headline), textNode("span", detail));
      busEl.hidden = false;
    } else {
      busEl.replaceChildren();
      busEl.hidden = true;
    }
  }

  const fullName = report.repository?.full_name ?? "";
  const ref = report.commitSha || report.repository?.default_branch || "HEAD";
  const items = [
    ["SECURITY.md", sig.security],
    ["CONTRIBUTING.md", sig.contributing],
    ["CHANGELOG", sig.changelog],
    ["CODE_OF_CONDUCT", sig.codeOfConduct],
    ["Шаблоны Issue / PR", sig.templates],
    ["Dependabot / Renovate", sig.dependencyBot],
    ["Lockfile зависимостей", sig.lockfile],
    ["Линтер / типы", sig.linter],
    ["Docker / Devcontainer", sig.docker],
  ];

  listEl.replaceChildren(...items.map(([label, path]) => {
    const li = document.createElement("li");
    li.className = "signal-item" + (path ? " is-present" : " is-missing");
    const mark = textNode("span", path ? "✓" : "—");
    mark.className = "signal-mark";
    mark.setAttribute?.("aria-hidden", "true");
    const title = path ? githubLink(label, insBlobUrl(fullName, ref, path)) : textNode("span", label);
    li.append(mark, title);
    return li;
  }));

  if (wfEl) {
    if (sig.workflows?.length) {
      const label = textNode("span", "Workflows: ");
      label.className = "workflows-label";
      const links = sig.workflows.map(path => {
        const name = path.split("/").pop();
        const a = githubLink(name, insBlobUrl(fullName, ref, path));
        a.className = "workflow-chip";
        return a;
      });
      wfEl.replaceChildren(label, ...links);
      wfEl.hidden = false;
    } else {
      wfEl.replaceChildren();
      wfEl.hidden = true;
    }
  }
}

export function buildCloneCommand(report) {
  const fullName = report?.repository?.full_name;
  if (!fullName) return "";
  return "git clone https://github.com/" + fullName + ".git";
}

export function buildMarkdownSummary(report, deps) {
  if (!report?.repository) return "";
  const repo = report.repository;
  const score = report.score ?? {};
  const lines = [
    "## RepoScope · `" + repo.full_name + "`",
    "",
    "- **Health Score (web-3):** " + (score.total == null ? "нет оценки" : score.total + " / 100") + " (полнота " + (score.coverage ?? 0) + "%)",
    "- **Звёзды / Форки:** " + deps.formatNumber(repo.stargazers_count) + " / " + deps.formatNumber(repo.forks_count),
    "- **Последний коммит:** " + deps.formatDate(report.lastCommit),
    "- **GitHub Actions:** " + (report.ci?.checked ? report.ci.passed + " из " + report.ci.checked + " успешно" : "нет данных / не настроены"),
    "- **Тесты:** " + (report.hasTests ? (Number.isFinite(report.testCount) ? "найдено файлов: " + report.testCount : "найдены") : "не найдены"),
    "- **Лицензия:** " + (repo.license?.spdx_id || "не указана"),
  ];
  if (report.repoSignals?.busFactor) {
    const bf = report.repoSignals.busFactor;
    lines.push("- **Bus factor:** " + bf.coreCount + " (топ-1: " + bf.topAuthor + ", " + bf.topShare + "%)");
  }
  if (report.aiMentions?.length) {
    lines.push("- **ИИ в разработке:** " + report.aiMentions.slice(0, 3).join("; "));
  }
  if (score.warnings?.length) {
    lines.push("", "### Замечания", ...score.warnings.map(w => "- " + w));
  }
  lines.push("", "Источник: https://github.com/" + repo.full_name);
  return lines.join("\n");
}
