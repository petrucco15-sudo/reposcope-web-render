import { plot, dayMs } from "./chart.mjs";
import { analyze, listRepos, parseTarget } from "./github.mjs";
import { ciLabel, testLabel, exportReportJson, initHistory } from "./history.mjs";
import { initConnections } from "./connections.mjs";
import { initAiPanel } from "./ai-panel.mjs";
import { initTheme } from "./theme.mjs";
import { initI18n } from "./i18n.mjs";
import { initMotion, animateReport } from "./motion.mjs";
import { renderReadmeMarkdown } from "./markdown.mjs";
import { renderContributors, summarizeAiEvidence } from "./contributors.mjs";
import { linguistColor, formatRepoSize, renderRepoMeta, renderLanguageBar, renderCommitHeatmap, renderRecentCommits, renderLiveCiRuns, renderEngineeringSignals, buildCloneCommand, buildMarkdownSummary } from "./insights.mjs";
import { initCriteriaPanel } from "./criteria.mjs";
import { renderBadgeEmbed, renderScoreTrend, initRuntimeGuard } from "./extras.mjs";

initTheme();
initI18n();
initMotion();
initRuntimeGuard({ bannerEl: typeof document !== "undefined" ? document.getElementById("offline-banner") : null });

const element = id => document.getElementById(id);
const form = element("lookup");
const input = element("repository");
const run = element("run");
const result = element("result");
const pick = element("pick");
const options = element("repo-select");
const more = element("more-repos");
const answer = element("ai-answer");
const number = new Intl.NumberFormat("ru");
const date = new Intl.DateTimeFormat("ru", { dateStyle: "medium" });
const formatNumber = value => Number.isFinite(value) ? number.format(value) : "—";
let analysisRequest;
let currentReport;
let profile;

function textNode(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(label, listener) {
  const node = textNode("button", label);
  node.type = "button";
  node.addEventListener("click", listener);
  return node;
}

function status(id, message, error = false) {
  const label = element(id);
  label.textContent = message;
  label.dataset.error = error;
}

function githubLink(label, url) {
  let target;
  try { target = new URL(url); } catch { return textNode("span", label); }
  if (target.origin !== "https://github.com") return textNode("span", label);
  const link = textNode("a", label);
  link.href = target.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

const GITHUB_SUBPAGES = new Set([
  "tree", "blob", "issues", "pull", "pulls", "actions", "releases", "commits",
  "commit", "wiki", "discussions", "security", "pulse", "graphs", "network",
  "stargazers", "forks", "tags", "branches", "compare", "milestones", "labels",
  "projects", "packages", "settings", "insights", "watchers", "activity",
]);

function normalizeUserInput(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  if (/^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(trimmed)) return trimmed.slice(1);
  const ssh = /^git@github\.com:([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (ssh) return ssh[1] + "/" + ssh[2];
  if (/^(?:https?:\/\/|(?:www\.)?github\.com\/)/i.test(trimmed)) {
    try {
      const url = new URL(trimmed.includes("://") ? trimmed : "https://" + trimmed);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.port &&
          ["github.com", "www.github.com"].includes(url.hostname)) {
        const parts = url.pathname.replace(/^\/|\/$/g, "").split("/").filter(Boolean);
        if (parts.length >= 2 && (parts.length === 2 || GITHUB_SUBPAGES.has(parts[2].toLowerCase()))) {
          return parts[0] + "/" + parts[1].replace(/\.git$/i, "");
        }
        if (parts.length === 1) return parts[0];
      }
    } catch { /* Let parseTarget report the validation error. */ }
  }
  return trimmed;
}

function formatDate(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? date.format(time) : "—";
}

function formatRelative(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days < 0) return "";
  if (days === 0) return "сегодня";
  if (days === 1) return "вчера";
  if (days < 30) return days + " дн. назад";
  if (days < 365) return Math.floor(days / 30) + " мес. назад";
  const years = Math.floor(days / 365);
  return years === 1 ? "больше года назад" : years + " г. назад";
}

function scoreTier(ratio) {
  return ratio >= 0.75 ? "high" : ratio >= 0.45 ? "mid" : "low";
}

function scoreVerdict(total, archived) {
  if (archived) return "проект в архиве";
  if (total == null) return "недостаточно данных";
  if (total >= 85) return "отличная поддержка";
  if (total >= 65) return "хорошая поддержка";
  if (total >= 45) return "умеренная поддержка";
  return "слабые признаки поддержки";
}

function renderRows(id, rows, empty) {
  const list = element(id);
  list.replaceChildren(...(rows.length ? rows : [[textNode("span", empty)]])
    .map(nodes => {
      const row = document.createElement("li");
      row.append(...nodes);
      return row;
    }));
}

const historyManager = initHistory({
  resultEl: result,
  inputEl: input,
  analysisEl: element("analysis"),
  onRecheck: name => void search(name),
  getCurrentReport: () => currentReport,
  formatDate,
  formatNumber,
  textNode,
  button,
});

const actions = document.createElement("div");
actions.className = "report-actions";
const originalLink = element("github-link");
originalLink.replaceWith(actions);
const exportButton = button("Скачать JSON", () => exportReportJson(currentReport));
exportButton.id = "export-report";
const copyLink = button("Копировать ссылку", async () => {
  if (!currentReport || currentReport.privateMode || location.protocol === "file:") return;
  try {
    const share = new URL(location.href);
    share.searchParams.set("repo", currentReport.repository.full_name);
    share.hash = "";
    await navigator.clipboard.writeText(share.href);
    copyLink.textContent = "Ссылка скопирована ✓";
    setTimeout(() => { copyLink.textContent = "Копировать ссылку"; }, 1800);
  } catch {
    status("status", "Браузер запретил доступ к буферу обмена.", true);
  }
});
copyLink.id = "copy-link";
copyLink.hidden = true;
const copyClone = button("git clone", async () => {
  const cmd = buildCloneCommand(currentReport);
  if (!cmd) return;
  try {
    await navigator.clipboard.writeText(cmd);
    copyClone.textContent = "Скопировано ✓";
    setTimeout(() => { copyClone.textContent = "git clone"; }, 1800);
  } catch {
    status("status", "Браузер запретил доступ к буферу обмена.", true);
  }
});
copyClone.id = "copy-clone";
copyClone.className = "outline mono-btn";
const copySummary = button("Отчёт .md", async () => {
  const md = buildMarkdownSummary(currentReport, { formatNumber, formatDate });
  if (!md) return;
  try {
    await navigator.clipboard.writeText(md);
    copySummary.textContent = "Markdown скопирован ✓";
    setTimeout(() => { copySummary.textContent = "Отчёт .md"; }, 1800);
  } catch {
    status("status", "Браузер запретил доступ к буферу обмена.", true);
  }
});
copySummary.id = "copy-summary";
copySummary.className = "outline";
const closePrivate = button("Закрыть отчёт", () => {
  leavePrivateMode();
  input.focus();
});
closePrivate.id = "close-private";
actions.append(element("ai-open"), originalLink, copyClone, copySummary, exportButton, copyLink, historyManager.compareButton, closePrivate);

const checks = document.createElement("section");
checks.id = "checks";
checks.className = "panel";
element("metrics").after(checks);

function renderChecks(report) {
  const { score, ci, testPath, hasTests } = report;
  const ciText = "Последний запуск GitHub Actions в основной ветке — " + ciLabel(ci).toLowerCase() +
    (ci?.checked ? ". Успешных среди завершённых — " + ci.passed + " из " + ci.checked : "") + ".";
  const runStatus = textNode("p", ciText);
  if (ci?.url?.startsWith("https://github.com/")) runStatus.append(" ", githubLink("Открыть запуск ↗", ci.url));
  const tests = textNode("p", "Признаки тестов — " + testLabel(hasTests).toLowerCase() + ". ");
  if (testPath && report.commitSha) {
    tests.append(githubLink(testPath, "https://github.com/" + report.repository.full_name + "/blob/" +
      report.commitSha + "/" + testPath.split("/").map(encodeURIComponent).join("/")), " ");
  }
  tests.append("RepoScope не запускает код.");
  const warnings = [...score.warnings];
  if (report.rateLimited) warnings.push("Часть сведений недоступна из-за лимита GitHub API — повторите позже или войдите через GitHub.");
  const ciRuns = renderLiveCiRuns(report, { textNode, githubLink, formatRelative, formatDate });
  checks.replaceChildren(...warnings.map(text => textNode("strong", text)), runStatus, ...(ciRuns ? [ciRuns] : []), tests);
}

function showActivity(report) {
  const panel = element("live-chart");
  const dates = report.commitDates;
  panel.hidden = !dates?.length;
  if (panel.hidden) return;
  const end = Date.parse(report.checkedAt.slice(0, 10));
  const counts = Array(21).fill(0);
  for (const commitDate of dates) {
    const index = 20 + Math.floor((Date.parse(commitDate) - end) / dayMs);
    if (index >= 0 && index < counts.length) counts[index]++;
  }
  plot(panel, counts, end);
  panel.querySelector(".chart-note").textContent =
    "Основная ветка · UTC · Размер выборки: " + dates.length + (dates.length === 100 ? " (последние 100)" : "");
  renderCommitHeatmap(element("commit-heatmap"), dates, end, { textNode });
  renderRecentCommits(element("recent-commits"), report, { textNode, githubLink, formatRelative, formatDate });
}

function renderLanguages(languages) {
  const entries = Object.entries(languages ?? {}).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, size]) => sum + size, 0);
  const percentages = new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 });
  const list = element("languages");
  renderLanguageBar(element("language-bar"), entries, total, { textNode });
  if (total === 0) {
    list.replaceChildren(textNode("li", languages ? "Данных о языках нет." : "GitHub не предоставил сведения о языках."));
    return;
  }
  list.replaceChildren(...entries.map(([language, size], idx) => {
    const row = document.createElement("li");
    const color = linguistColor(language, idx);
    row.style?.setProperty?.("--lang-bar", color);
    const header = document.createElement("div");
    const nameWrap = document.createElement("span");
    nameWrap.className = "lang-name";
    const dot = document.createElement("i");
    dot.className = "lang-dot";
    dot.setAttribute?.("aria-hidden", "true");
    nameWrap.append(dot, language);
    header.append(nameWrap, textNode("span", percentages.format(size / total)));
    const meter = document.createElement("meter");
    meter.value = size / total;
    meter.setAttribute("aria-label", "Доля языка " + language);
    row.append(header, meter);
    return row;
  }));
}

function renderScoreSection(report) {
  const repo = report.repository;
  const score = criteriaPanel.evaluate(report);
  report.score = score;
  element("score-number").textContent = score?.total ?? "—";
  const ring = element("score-ring");
  ring.style.setProperty("--score", (score?.total ?? 0) + "%");
  if (score?.total == null) delete ring.dataset.tier;
  else ring.dataset.tier = scoreTier(score.total / 100);
  const rating = score.total == null ? "Без оценки" :
    (score.preliminary ? "Предварительно " : "") + score.total + " из 100";
  element("score-caption").textContent = rating + " · " + scoreVerdict(score.total, repo.archived) +
    ". Полнота анализа " + score.coverage + "%.";
  renderRows("score-breakdown", score.breakdown.map(([label, points, max, explanation]) => {
    const title = textNode("span", label);
    if (explanation) title.append(textNode("small", explanation));
    const badge = textNode("span", points == null ? "—" : points + " / " + max);
    const bar = document.createElement("div");
    bar.className = "score-bar";
    bar.setAttribute("aria-hidden", "true");
    const fill = document.createElement("span");
    fill.className = "score-bar-fill";
    if (points != null && max > 0) {
      const ratio = Math.max(0, Math.min(1, points / max));
      fill.style.setProperty("--fill", Math.round(ratio * 100) + "%");
      fill.dataset.tier = scoreTier(ratio);
    }
    bar.append(fill);
    return [title, badge, bar];
  }), "Баллы по критериям недоступны.");
  renderChecks(report);
}

const criteriaPanel = initCriteriaPanel({
  element,
  textNode,
  onChange: () => {
    if (currentReport) renderScoreSection(currentReport);
  },
});

function renderReport(report) {
  const repo = report.repository;
  element("repo-title").textContent = repo.full_name;
  element("github-link").href = "https://github.com/" + repo.full_name;
  element("description").textContent = repo.description ?? "";
  const relativeCommit = formatRelative(report.lastCommit);
  const repoSize = formatRepoSize(repo.size);
  const created = formatDate(repo.created_at);
  element("repo-info").textContent = [
    repo.license?.spdx_id === "NOASSERTION" ? repo.license.name : repo.license?.spdx_id,
    repoSize,
    created !== "—" ? "создан " + created : "",
    relativeCommit ? "обновлён " + relativeCommit : "",
  ].filter(Boolean).join(" · ");
  renderRepoMeta(report, { element, textNode });

  const metrics = [
    ["Звёзды", formatNumber(repo.stargazers_count)],
    ["Форки", formatNumber(repo.forks_count)],
    ["Открытые issues", repo.has_issues === false ? "Отключены" : formatNumber(report.issueCount)],
    ["Открытые PR", formatNumber(report.pullCount)],
    ["Последний коммит", formatDate(report.lastCommit), relativeCommit ? "Обновлён " + relativeCommit : ""],
  ];
  element("metrics").replaceChildren(...metrics.map(([label, value, hintText]) => {
    const item = document.createElement("div");
    const dd = textNode("dd", value);
    if (hintText) dd.title = hintText;
    item.append(textNode("dt", label), dd);
    return item;
  }));

  const mentions = Array.isArray(report.aiMentions) ? report.aiMentions : [];
  element("ai-mention").hidden = !mentions.length;
  element("ai-source").textContent = mentions.length ? summarizeAiEvidence(report) : "";
  renderScoreSection(report);
  const badgeBox = element("badge-embed");
  if (badgeBox) renderBadgeEmbed(badgeBox, report, { textNode, button });
  const trendBox = element("score-trend");
  if (trendBox && historyManager?.getRecords) {
    const records = historyManager.getRecords();
    const withCurrent = report.privateMode ? records : [...records, { name: repo.full_name, checkedAt: report.checkedAt, score: report.score }];
    renderScoreTrend(trendBox, withCurrent, repo.full_name, { textNode });
  }
  showActivity(report);
  renderLanguages(report.languages);
  renderEngineeringSignals(report, { element, textNode, githubLink });
  renderContributors(report, { element, textNode, githubLink, formatNumber });
  renderRows("releases", (report.releases ?? []).map(release => [
    githubLink(release.name || release.tag_name, "https://github.com/" + repo.full_name +
      "/releases/tag/" + encodeURIComponent(release.tag_name)),
    textNode("span", formatDate(release.published_at)),
  ]), report.releases ? "Релизы не опубликованы." : "GitHub не предоставил список релизов.");
  const readmeText = report.readme || "";
  const readmeSummary = element("readme-summary");
  if (readmeSummary) {
    if (readmeText) {
      const kb = (new TextEncoder().encode(readmeText).length / 1024).toFixed(1).replace(".", ",");
      readmeSummary.textContent = "README · " + kb + " КБ" + (readmeText.length >= 16000 ? " (фрагмент)" : "");
    } else {
      readmeSummary.textContent = report.hasReadme ? "README · доступен на GitHub"
        : report.hasReadme === false ? "README · не найден" : "README";
    }
  }
  const readmeEl = element("readme");
  if (readmeText) {
    renderReadmeMarkdown(readmeEl, readmeText, { fullName: repo.full_name, branch: repo.default_branch });
  } else {
    const emptyMsg = textNode("p", report.hasReadme
      ? "Откройте репозиторий на GitHub, чтобы прочитать README."
      : report.hasReadme === false ? "README не найден." : "GitHub не предоставил README.");
    emptyMsg.className = "muted";
    readmeEl.replaceChildren(emptyMsg);
  }
  result.hidden = false;
  animateReport(result);
}

async function loadProfilePage(signal) {
  const activeProfile = profile;
  const page = account?.login
    ? await authRequest("profile", activeProfile.owner + ":" + activeProfile.page, signal)
    : await listRepos(activeProfile.owner, activeProfile.page, signal);
  signal.throwIfAborted();
  if (activeProfile !== profile) return;
  for (const repo of page.repositories) options.add(new Option(repo, repo));
  const count = options.length ?? options.nodes?.length ?? 0;
  pick.hidden = count === 0;
  more.hidden = !page.hasNext;
  const pickLabel = element("pick-label");
  if (pickLabel) pickLabel.textContent = "Репозитории профиля @" + activeProfile.owner + (count ? " · " + count : "");
  activeProfile.page += 1;
  status("status", count ? "Выберите репозиторий из списка ниже и нажмите «Открыть» (или Enter)." : "Публичных репозиториев не найдено.");
}

function combinedTimeoutSignal(parent, ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    const timer = AbortSignal.timeout(ms);
    if (!parent) return timer;
    if (typeof AbortSignal.any === "function") return AbortSignal.any([parent, timer]);
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onAbort, { once: true });
  }
  const id = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), ms);
  controller.signal.addEventListener("abort", () => {
    clearTimeout(id);
    parent?.removeEventListener?.("abort", onAbort);
  }, { once: true });
  return controller.signal;
}

const cancel = button("Отменить", () => {
  analysisRequest?.abort();
  if (element("report-skeleton")) element("report-skeleton").hidden = true;
  status("status", "Анализ отменён.");
});
cancel.id = "cancel-analysis";
cancel.hidden = true;
const retryButton = button("Повторить", () => {
  if (!input.value.trim()) return;
  void search(input.value, privateToggle.checked);
});
retryButton.id = "retry-analysis";
retryButton.className = "outline";
retryButton.hidden = true;
element("status").after(cancel, retryButton);

const privateToggle = element("private-mode");
const publicPlaceholder = input.placeholder;
const requestedRepo = new URLSearchParams(location.search).get("repo");

let account;
let listing = false;
async function authRequest(path, body, signal) {
  const response = await fetch("/auth/" + path, {
    method: path === "session" ? "GET" : "POST", cache: "no-store", redirect: "error",
    headers: { "X-RepoScope": "1" }, body, signal: signal || AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  if (!data) throw new Error("Сервис временно недоступен.");
  if (response.status === 401) showAccount({ ...account, login: null });
  if (!response.ok) throw Object.assign(new Error(data.error || "Не удалось связаться с GitHub."), { status: response.status });
  return data;
}

const connectionsPanel = initConnections({
  element,
  onReloadAi: () => aiPanel.loadAiStatus(),
  onClearChat: () => aiPanel.clearChat(),
  isPublicReportReady: () => Boolean(currentReport && !currentReport.privateMode),
  hasRequestedRepo: Boolean(requestedRepo),
});

const aiPanel = initAiPanel({
  element,
  textNode,
  status,
  getCurrentReport: () => currentReport,
  getAccount: () => account,
  authRequest,
  privateToggle,
  inputEl: input,
  renderConnections: connectionsPanel.renderConnections,
  showFree: connectionsPanel.showFree,
});

let syncCodeBusy = false;
let currentSyncCode = "";

function syncHeaderAuth(data) {
  const link = element("header-github-auth");
  const label = element("header-github-label");
  if (!link) return;
  if (data?.login) {
    if (link.dataset) link.dataset.connected = "true";
    if (label) label.textContent = "@" + data.login;
    link.href = "/analyzer";
    link.title = "Вход синхронизирован · @" + data.login;
  } else if (data?.enabled) {
    if (link.dataset) delete link.dataset.connected;
    if (label) label.textContent = "Войти в GitHub";
    link.href = "/auth/github?mode=public";
    link.title = "Войти через GitHub — вход сохранится навсегда для сайта, приложения и расширения";
  } else {
    if (link.dataset) delete link.dataset.connected;
    if (label) label.textContent = "Войти в GitHub";
    link.href = "/analyzer";
    link.title = "Открыть анализатор RepoScope";
  }
}

function resetSyncCode() {
  currentSyncCode = "";
  const output = element("sync-code-output");
  const row = element("sync-code-row");
  const value = element("sync-code-value");
  const hint = element("sync-code-hint");
  if (output) output.hidden = true;
  if (row) row.hidden = false;
  if (value) value.textContent = "";
  if (hint) {
    hint.textContent = "Действует 5 минут — вставьте в приложении или расширении, если вход не подхватился автоматически";
    if (hint.dataset) delete hint.dataset.error;
  }
}

function showAccount(data) {
  account = data;
  const banner = element("public-account");
  const syncRow = element("account-sync-row");
  const syncUser = element("account-sync-user");
  const syncBtn = element("sync-code-btn");
  const quota = element("github-quota");
  if (data.login) {
    if (banner?.dataset) banner.dataset.state = "connected";
    if (syncRow) syncRow.hidden = false;
    if (syncUser) syncUser.textContent = "@" + data.login;
    if (quota) quota.textContent = "Лимит 5 000 зап/ч · Вход сохранён навсегда";
  } else if (data.enabled) {
    if (banner?.dataset) banner.dataset.state = "signed-out";
    if (syncRow) syncRow.hidden = true;
    if (syncUser) syncUser.textContent = "";
    if (quota) quota.textContent = "Лимит 5 000 зап/ч · Вход сохраняется навсегда и синхронизируется с приложением и расширением";
    resetSyncCode();
  } else {
    if (banner?.dataset) delete banner.dataset.state;
    if (syncRow) syncRow.hidden = true;
    if (syncUser) syncUser.textContent = "";
    if (quota) quota.textContent = "Без входа действует лимит вашего IP.";
    resetSyncCode();
  }
  element("public-login").hidden = !data.enabled || !!data.login;
  element("public-logout").hidden = !data.login;
  if (syncBtn) syncBtn.hidden = !data.login;
  element("account").hidden = !data.enabled;
  element("signed-in").hidden = !data.login;
  if (data.enabled) element("sign-in").href = "/auth/github";
  if (data.enabled) element("public-login").href = "/auth/github?mode=public";
  element("sign-in").hidden = !!data.login;
  element("account-name").textContent = data.login ? "@" + data.login : "";
  element("my-projects").replaceChildren();
  if (data.install) element("install").href = data.install;
  element("auth-unavailable").hidden = !!data.enabled;
  syncHeaderAuth(data);
}

const syncCodeBtn = element("sync-code-btn");
if (syncCodeBtn) {
  syncCodeBtn.addEventListener("click", async () => {
    if (syncCodeBusy || !account?.login) return;
    syncCodeBusy = true;
    syncCodeBtn.disabled = true;
    syncCodeBtn.textContent = "Создаём код…";
    const output = element("sync-code-output");
    const row = element("sync-code-row");
    const value = element("sync-code-value");
    const hint = element("sync-code-hint");
    const copyBtn = element("sync-code-copy");
    try {
      const data = await authRequest("sync/code");
      const code = typeof data?.code === "string" ? data.code.trim() : "";
      if (!code) throw new Error("Сервер не вернул код синхронизации.");
      currentSyncCode = code;
      if (value) value.textContent = code;
      if (row) row.hidden = false;
      if (hint) {
        hint.textContent = "Действует 5 минут — вставьте в приложении или расширении, если вход не подхватился автоматически";
        if (hint.dataset) delete hint.dataset.error;
      }
      if (copyBtn) copyBtn.textContent = "Копировать код";
      if (output) output.hidden = false;
    } catch (e) {
      currentSyncCode = "";
      if (e?.status === 401 || !account?.login) {
        resetSyncCode();
        status("status", e?.message || "Войдите через GitHub ещё раз.", true);
      } else {
        if (row) row.hidden = true;
        if (hint) {
          hint.textContent = e?.message || "Не удалось создать код синхронизации.";
          if (hint.dataset) hint.dataset.error = "true";
        }
        if (output) output.hidden = false;
      }
    } finally {
      syncCodeBusy = false;
      syncCodeBtn.disabled = false;
      syncCodeBtn.textContent = "Код для приложения";
    }
  });
}

const syncCodeCopy = element("sync-code-copy");
if (syncCodeCopy) {
  syncCodeCopy.addEventListener("click", async () => {
    if (!currentSyncCode) return;
    try {
      await navigator.clipboard.writeText(currentSyncCode);
      syncCodeCopy.textContent = "Код скопирован ✓";
      setTimeout(() => { syncCodeCopy.textContent = "Копировать код"; }, 1800);
    } catch {
      status("status", "Браузер запретил доступ к буферу обмена.", true);
    }
  });
}

async function listProjects() {
  if (listing || !account?.login) return;
  listing = true;
  const owner = account;
  const select = element("my-projects");
  element("reload-projects").disabled = true;
  status("project-status", "Загружаем проекты…");
  try {
    const { projects } = await authRequest("projects");
    if (owner !== account) return;
    select.replaceChildren(new Option("Выберите проект или вставьте ссылку выше", ""));
    for (const repo of projects) select.add(new Option(repo, repo));
    select.hidden = !projects.length;
    status("project-status", projects.length ? "Если проекта нет в списке, вставьте его ссылку выше." :
      "Выберите проекты на GitHub, затем вернитесь сюда и нажмите «Обновить список».");
  } catch (e) { status("project-status", e.message, true); }
  finally { listing = false; element("reload-projects").disabled = false; }
}

element("my-projects").addEventListener("change", event => {
  input.value = event.target.value;
  input.setCustomValidity("");
  if (input.value) run.focus();
});
element("reload-projects").addEventListener("click", listProjects);
element("public-logout").addEventListener("click", () => element("sign-out").click());
element("sign-out").addEventListener("click", async () => {
  analysisRequest?.abort();
  try {
    await authRequest("logout");
    location.replace("/analyzer");
  } catch { status("status", "Не удалось выйти. Повторите попытку.", true); }
});

async function initAccount() {
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  const outcome = new URLSearchParams(location.search).get("login");
  try {
    const data = await authRequest("session", undefined, AbortSignal.timeout(5000));
    if (!data.enabled) return;
    showAccount(data);
    if (outcome) {
      history.replaceState(null, "", "/analyzer");
      setPrivateMode(outcome !== "public" && outcome !== "extension");
      if (!data.login) {
        status("status", "Вход не завершён. Попробуйте ещё раз.", true);
      } else if (outcome === "extension") {
        status("status", "Вход через GitHub выполнен и синхронизирован с сайтом, приложением и расширением.");
      } else if (outcome === "public") {
        status("status", "Вход через GitHub выполнен и синхронизирован с сайтом, приложением и расширением.");
      }
    } else if (privateToggle.checked) void listProjects();
  } catch { /* Keep the unavailable notice visible. */ }
}

function setPrivateMode(enabled) {
  privateToggle.checked = enabled;
  element("public-account").hidden = enabled;
  input.setCustomValidity?.("");
  if (enabled && currentReport && !currentReport.privateMode) {
    aiPanel.abort();
    aiPanel.clearAnswer();
    element("question").value = "";
    currentReport = null;
    result.hidden = true;
  }
  if (enabled && account?.login) void listProjects();
  element("private-access").hidden = !enabled;
  input.placeholder = enabled ? "Владелец/проект или ссылка на GitHub" : publicPlaceholder;
  pick.hidden = true;
  status("status", "");
}

function leavePrivateMode() {
  setPrivateMode(false);
  input.value = "";
  if (currentReport?.privateMode) {
    result.hidden = true;
    currentReport = null;
    for (const id of ["repo-title", "repo-badges", "repo-topics", "description", "repo-info", "metrics", "checks", "contributors",
      "releases", "languages", "language-bar", "signals-list", "bus-factor", "workflows-list", "commit-heatmap", "recent-commits",
      "readme", "score-breakdown", "ai-source", "contributor-faces", "ai-agent-list"]) element(id)?.replaceChildren?.();
    originalLink.removeAttribute?.("href");
    copyLink.hidden = true;
    historyManager.syncCompareButton();
  }
}

setPrivateMode(false);
const accountReady = initAccount();
privateToggle.addEventListener("change", () => {
  if (privateToggle.checked) setPrivateMode(true);
  else leavePrivateMode();
  aiPanel.resetChat();
  if (privateToggle.checked && account?.enabled && !account.login) element("sign-in").focus();
  else input.focus();
});
globalThis.addEventListener?.("pagehide", () => {
  connectionsPanel.resetForms();
  element("access-code").value = "";
  if (privateToggle.checked || currentReport?.privateMode) {
    analysisRequest?.abort();
    leavePrivateMode();
  }
});

async function search(value, privateMode = false) {
  if (!privateMode && privateToggle.checked) setPrivateMode(false);
  if (privateMode && !account?.login) {
    status("status", account?.enabled ? "Сначала войдите через GitHub." : "Вход через GitHub недоступен.", true);
    return;
  }
  privateToggle.disabled = true;
  analysisRequest?.abort();
  aiPanel.abort();
  aiPanel.closeReview();
  const controller = new AbortController();
  analysisRequest = controller;
  const signal = combinedTimeoutSignal(controller.signal, 35000);
  currentReport = null;
  aiPanel.resetModels();
  aiPanel.resetChat();
  result.hidden = true;
  if (element("report-skeleton")) element("report-skeleton").hidden = true;
  copyLink.hidden = true;
  retryButton.hidden = true;
  pick.hidden = true;
  options.replaceChildren();
  more.hidden = true;
  more.disabled = false;
  cancel.hidden = false;
  profile = null;
  element("question").value = "";
  element("access-code").value = "";
  answer.textContent = "";
  run.disabled = true;
  status("status", "Загружаем данные из GitHub…");
  try {
    await accountReady;
    signal.throwIfAborted();
    const cleaned = normalizeUserInput(value);
    const target = parseTarget(cleaned);
    if (cleaned && cleaned !== String(value ?? "").trim() && input.value === value) input.value = cleaned;
    if (privateMode && !target.repo) throw new Error("Укажите владельца и название проекта, например owner/repo.");
    if (!target.repo) {
      status("status", "Загружаем репозитории @" + target.owner + "…");
      profile = { owner: target.owner, page: 1 };
      await loadProfilePage(signal);
      if (!pick.hidden) options.focus();
      return;
    }
    status("status", "Загружаем данные " + target.owner + "/" + target.repo + " из GitHub…");
    if (element("report-skeleton")) element("report-skeleton").hidden = false;
    const report = privateMode || account?.login
      ? await authRequest(privateMode ? "analyze" : "public", target.owner + "/" + target.repo, signal)
      : await analyze(target, signal, true);
    signal.throwIfAborted();
    if (analysisRequest !== controller) return;
    report.checkedAt = new Date().toISOString();
    renderReport(report);
    currentReport = report;
    aiPanel.syncChat();
    if (!privateMode) historyManager.record(report);
    closePrivate.hidden = !privateMode;
    copyLink.hidden = privateMode || location.protocol === "file:";
    historyManager.syncCompareButton();
    element("ai-open").hidden = privateMode || location.protocol === "file:";
    element("review-repo").textContent = privateMode ? "" : report.repository.full_name;
    element("question").value = "";
    aiPanel.clearAnswer();
    historyManager.close();
    const url = new URL(location.href);
    if (privateMode) {
      if (url.searchParams.has("repo")) {
        url.searchParams.delete("repo");
        try { history.replaceState(null, "", url); } catch { /* The report is still usable. */ }
      }
    } else if (location.protocol !== "file:") {
      url.searchParams.set("repo", report.repository.full_name);
      // Some local-file browsers disallow changing the query string.
      try { history.replaceState(null, "", url); } catch { /* The report is still usable. */ }
    }
    element("analysis").scrollIntoView({ block: "start" });
    status("status", report.rateLimited ? "Часть данных недоступна из-за лимита GitHub." : "Готово.");
    if (privateMode) {
      element("repo-info").textContent = "Приватный режим · Без истории и ИИ · " + element("repo-info").textContent;
      result.scrollIntoView({ block: "start" });
    } else if (location.protocol === "file:") {
      status("ai-status", "Для разбора с ИИ нужна серверная версия RepoScope.");
    } else void aiPanel.loadAiStatus();
  } catch (error) {
    if (controller.signal.aborted) return;
    pick.hidden = true;
    const message = !privateMode && error.status === 404
      ? "Публичный проект или профиль не найден. Проверьте ссылку или выберите «Приватный репозиторий»."
      : !privateMode && error.rateLimited && account?.enabled && !account.login
        ? "Лимит GitHub API для вашего IP исчерпан. Войдите через GitHub выше, чтобы увеличить лимит, или попробуйте позже."
      : error instanceof SyntaxError || error instanceof TypeError ? "Не удалось получить данные проекта." : error.message;
    status("status", signal.aborted ? "GitHub не ответил вовремя. Повторите запрос." : message, true);
    retryButton.hidden = !input.value.trim();
  } finally {
    if (analysisRequest === controller) {
      if (element("report-skeleton")) element("report-skeleton").hidden = true;
      privateToggle.disabled = false;
      run.disabled = false;
      cancel.hidden = true;
    }
  }
}

input.addEventListener("input", () => input.setCustomValidity?.(""));
form.addEventListener("submit", event => {
  event.preventDefault();
  const cleaned = normalizeUserInput(input.value);
  if (cleaned && cleaned !== input.value.trim()) input.value = cleaned;
  if (privateToggle.checked) {
    try {
      if (!parseTarget(input.value).repo) throw new Error("Укажите владельца и название проекта, например owner/repo.");
    } catch (error) {
      input.setCustomValidity?.(error.message);
      input.reportValidity?.();
      return;
    }
  }
  void search(input.value, privateToggle.checked);
});
for (const example of document.querySelectorAll(".projects [data-repo]")) {
  example.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    input.value = example.dataset.repo;
    element("analysis").scrollIntoView({ block: "start" });
    void search(input.value);
  });
}
function openPickedRepo() {
  if (!options.value) return;
  input.value = options.value;
  void search(input.value);
}
element("pick-repo").addEventListener("click", openPickedRepo);
options.addEventListener("dblclick", openPickedRepo);
options.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    openPickedRepo();
  }
});
more.addEventListener("click", async () => {
  const active = analysisRequest;
  if (!active) return;
  more.disabled = true;
  more.textContent = "Загружаем ещё…";
  try {
    await loadProfilePage(combinedTimeoutSignal(active.signal, 25000));
  } catch (error) {
    if (!active.signal.aborted) status("status", error.message, true);
  } finally {
    more.textContent = "Загрузить ещё";
    if (analysisRequest === active) more.disabled = false;
  }
});

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("keydown", event => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    const tag = event.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
    event.preventDefault();
    input.focus();
    input.select?.();
  });
}

if (requestedRepo && requestedRepo.length <= input.maxLength) {
  input.value = requestedRepo;
  void accountReady.then(() => { if (!analysisRequest && input.value === requestedRepo && !privateToggle.checked) return search(requestedRepo); });
}
