import { renderMarkdown } from "./markdown.mjs";
import { plot, dayMs } from "./chart.mjs";
import { analyze, codeContext, listRepos, parseTarget } from "./github.mjs";

const element = id => document.getElementById(id);
const form = element("lookup");
const input = element("repository");
const run = element("run");
const result = element("result");
const pick = element("pick");
const options = element("repo-select");
const more = element("more-repos");
const aiForm = element("ai-form");
const answer = element("ai-answer");
const number = new Intl.NumberFormat("ru");
const date = new Intl.DateTimeFormat("ru", { dateStyle: "medium" });
let analysisRequest;
let aiRequest;
let currentReport;
let profile;

function textNode(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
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

function formatDate(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? date.format(time) : "—";
}

const historyKey = "reposcope.history.web2";
const dateTime = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "medium" });
const formatNumber = value => Number.isFinite(value) ? number.format(value) : "—";

function snapshot(report) {
  const { repository, score, ci, hasTests, testPath, lastCommit, commitSha, issueCount, pullCount } = report;
  return {
    aiMentions: report.aiMentions,
    name: repository.full_name, branch: repository.default_branch, checkedAt: report.checkedAt,
    commitSha, lastCommit, score, ci, hasTests, testPath, issueCount, pullCount,
    lastRelease: report.releases?.[0]?.published_at,
    archived: repository.archived, issuesEnabled: repository.has_issues,
    license: repository.license?.spdx_id, stars: repository.stargazers_count, forks: repository.forks_count,
  };
}

function button(label, listener) {
  const node = textNode("button", label);
  node.type = "button";
  node.addEventListener("click", listener);
  return node;
}

const historyPanel = document.createElement("details");
historyPanel.id = "history";
historyPanel.className = "panel";
result.before(historyPanel);
let persistent = true;
let records = [];
// Stored reports can outlive a schema change. Skip broken records individually.
function validSnapshot(row) {
  if (typeof row?.name !== "string" || typeof row.checkedAt !== "string" ||
      !Number.isFinite(Date.parse(row.checkedAt))) return false;
  const { score, ci } = row;
  if (typeof score?.version !== "string" || !Number.isFinite(score.coverage) ||
      !(score.total === null || Number.isFinite(score.total)) ||
      !Array.isArray(score.warnings) || !score.warnings.every(w => typeof w === "string")) return false;
  const texts = [row.branch, row.commitSha, row.lastCommit, row.lastRelease, row.license, ci?.latest];
  return texts.every(value => value == null || typeof value === "string") &&
    [ci?.checked, ci?.passed].every(value => value == null || Number.isFinite(value));
}
try {
  const saved = JSON.parse(localStorage.getItem(historyKey) || "[]");
  if (Array.isArray(saved)) records = saved.filter(validSnapshot).slice(0, 20);
} catch { persistent = false; }

function saveHistory(items) {
  records = items.slice(0, 20);
  try {
    localStorage.setItem(historyKey, JSON.stringify(records));
    persistent = true;
  } catch { persistent = false; }
  renderHistory();
}

function ciLabel(ci) {
  if (!ci) return "Нет данных";
  const states = {
    success: "Успех", failure: "Ошибка", timed_out: "Тайм-аут", cancelled: "Отменён",
    in_progress: "В работе", queued: "В очереди", skipped: "Пропущен", action_required: "Нужно действие",
  };
  return ci.latest ? states[ci.latest] ?? ci.latest : "Нет запусков";
}
function testLabel(value) {
  return value == null ? "Нет данных" : value ? "Найдены" : "Не найдены";
}

function renderHistory() {
  historyPanel.hidden = !records.length;
  if (!records.length) {
    historyPanel.replaceChildren();
    historyPanel.open = false;
    return;
  }
  const summary = textNode("summary", "История и сравнение · " + records.length);
  const note = textNode("p", persistent ? "До 20 последних проверок в этом браузере." : "История доступна только до закрытия страницы.");
  note.className = "muted";
  const selectors = document.createElement("div");
  selectors.className = "report-actions";
  const table = document.createElement("table");
  const hint = textNode("p", "");
  hint.className = "muted";
  const selects = Array.from({ length: Math.min(2, records.length) }, (_, index) => {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Проверка " + (index + 1));
    records.forEach((item, i) => select.add(new Option(item.name + " · " + dateTime.format(Date.parse(item.checkedAt)), i)));
    select.selectedIndex = index;
    select.addEventListener("change", compare);
    selectors.append(select);
    return select;
  });
  if (records.length >= 2) {
    const swap = button("⇄ Поменять", () => {
      const first = selects[0].selectedIndex;
      selects[0].selectedIndex = selects[1].selectedIndex;
      selects[1].selectedIndex = first;
      compare();
    });
    swap.title = "Поменять столбцы местами";
    selectors.append(swap);
  }
  const recheck = button("Повторить проверку", () => {
    const item = records[selects[0].selectedIndex];
    if (!item) return;
    input.value = item.name;
    element("analysis").scrollIntoView({ block: "start" });
    void search(item.name);
  });
  recheck.title = "Заново проанализировать выбранный слева репозиторий";
  selectors.append(recheck);
  function compare() {
    const items = [...new Set(selects.map(select => records[select.selectedIndex]))];
    const rows = [
      ["Репозиторий", r => r.name],
      ["Проверка", r => dateTime.format(Date.parse(r.checkedAt))],
      ["Ветка", r => r.branch],
      ["Коммит", r => String(r.commitSha ?? "—").slice(0, 8)],
      ["Health Score", r => r.score.total == null ? "—" : r.score.total + (r.score.preliminary ? " (предв.)" : "")],
      ["Нейросети", r => Array.isArray(r.aiMentions) ? r.aiMentions.join(" · ") || "Не обнаружены" : "—"],
      ["Полнота", r => r.score.coverage + "%"],
      ["Звёзды", r => formatNumber(r.stars)],
      ["Последний коммит", r => formatDate(r.lastCommit)],
      ["Последний релиз", r => formatDate(r.lastRelease)],
      ["Успешные проверки", r => r.ci?.checked ? r.ci.passed + " из " + r.ci.checked : "—"],
      ["Открытые issues", r => r.issuesEnabled === false ? "Отключены" : formatNumber(r.issueCount)],
      ["Открытые PR", r => formatNumber(r.pullCount)],
      ["Последний запуск CI", r => ciLabel(r.ci)],
      ["Признаки тестов", r => testLabel(r.hasTests)],
      ["Лицензия", r => r.license === "NOASSERTION" ? "Не определена" : r.license],
      ["Предупреждения", r => r.score.warnings.join(" ") || "—"],
    ];
    table.replaceChildren();
    let diffCount = 0;
    for (const [label, read] of rows) {
      const row = table.insertRow();
      const title = textNode("th", label);
      title.scope = "row";
      row.append(title);
      const values = items.map(item => read(item) ?? "—");
      for (const value of values) row.insertCell().textContent = value;
      if (items.length === 2 && values[0] !== values[1]) {
        row.className = "changed";
        diffCount += 1;
      }
    }
    hint.textContent = items.length === 1 ? "Для сравнения выберите две разные проверки."
      : items[0].score.version !== items[1].score.version || items.some(r => r.score.coverage < 100 || r.score.total == null)
        ? "Методика различается или данных недостаточно для прямого сравнения баллов."
        : diffCount ? "Отличий в таблице: " + diffCount + " (подсвечены цветом)." : "Показатели выбранных проверок совпадают.";
  }
  const clear = button("Очистить историю", () => {
    if (confirm("Удалить все сохранённые проверки из этого браузера?")) {
      saveHistory([]);
      syncCompareButton();
    }
  });
  historyPanel.replaceChildren(summary, note, selectors, hint, table, clear);
  compare();
  syncCompareButton();
}

const compareButton = button("История и сравнение", () => {
  historyPanel.open = true;
  historyPanel.scrollIntoView({ block: "start" });
  historyPanel.querySelector("summary").focus({preventScroll: true});
});
compareButton.setAttribute("aria-controls", "history");
function syncCompareButton() {
  compareButton.textContent = records.length ? "История и сравнение (" + records.length + ")" : "История и сравнение";
  compareButton.hidden = !records.length || Boolean(currentReport?.privateMode);
}
renderHistory();

const actions = document.createElement("div");
actions.className = "report-actions";
const originalLink = element("github-link");
originalLink.replaceWith(actions);
const exportButton = button("Скачать JSON", () => {
  if (!currentReport) return;
  const report = currentReport;
  const data = { ...snapshot(report), languages: report.languages, releases: report.releases?.map(r => r.tag_name),
    contributors: report.contributors?.map(r => ({ login: r.login, contributions: r.contributions })), hasReadme: report.hasReadme };
  const link = document.createElement("a");
  link.download = data.name.replace("/", "-") + "-reposcope.json";
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
});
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
const closePrivate = button("Закрыть отчёт", () => {
  leavePrivateMode();
  input.focus();
});
closePrivate.id = "close-private";
actions.append(element("ai-open"), originalLink, exportButton, copyLink, compareButton, closePrivate);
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
  checks.replaceChildren(...warnings.map(text => textNode("strong", text)), runStatus, tests);
}

function renderReport(report) {
  const repo = report.repository;
  element("repo-title").textContent = repo.full_name;
  element("github-link").href = "https://github.com/" + repo.full_name;
  element("description").textContent = repo.description ?? "";
  const relativeCommit = formatRelative(report.lastCommit);
  element("repo-info").textContent = [
    repo.default_branch,
    repo.license?.spdx_id === "NOASSERTION" ? repo.license.name : repo.license?.spdx_id,
    relativeCommit ? "обновлён " + relativeCommit : "",
    repo.archived ? "В архиве" : "",
  ].filter(Boolean).join(" · ");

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

  const { score } = report;
  const mentions = Array.isArray(report.aiMentions) ? report.aiMentions : [];
  element("ai-mention").hidden = !mentions.length;
  element("ai-source").textContent = mentions.join(" · ");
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
  showActivity(report);
  renderLanguages(report.languages);
  const contributorTotal = report.contributors?.length ?? 0;
  element("contributors-heading").textContent = contributorTotal > 5
    ? "Участники · топ-5 из " + (contributorTotal >= 100 ? "100+" : contributorTotal)
    : "Участники";
  renderRows("contributors", (report.contributors ?? []).slice(0, 5).map(user => [
    user.login ? githubLink(user.login, "https://github.com/" + encodeURIComponent(user.login)) : textNode("span", user.name ?? "Без имени"),
    textNode("span", formatNumber(user.contributions) + " комм."),
  ]), report.contributors ? "Нет данных об участниках." : "GitHub не предоставил список участников.");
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
  element("readme").textContent = readmeText || (report.hasReadme
    ? "Откройте репозиторий на GitHub, чтобы прочитать README."
    : report.hasReadme === false ? "README не найден." : "GitHub не предоставил README.");
  result.hidden = false;
}

function renderLanguages(languages) {
  const entries = Object.entries(languages ?? {}).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, size]) => sum + size, 0);
  const percentages = new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 });
  const list = element("languages");
  if (total === 0) {
    list.replaceChildren(textNode("li", languages ? "Данных о языках нет." : "GitHub не предоставил сведения о языках."));
    return;
  }
  list.replaceChildren(...entries.map(([language, size]) => {
    const row = document.createElement("li");
    const header = document.createElement("div");
    header.append(textNode("span", language), textNode("span", percentages.format(size / total)));
    const meter = document.createElement("meter");
    meter.value = size / total;
    meter.setAttribute("aria-label", "Доля языка " + language);
    row.append(header, meter);
    return row;
  }));
}

async function loadProfilePage(signal) {
  const activeProfile = profile;
  const page = account?.login
    ? await authRequest("profile",activeProfile.owner+":"+activeProfile.page,signal)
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

const cancel = button("Отменить", () => {
  analysisRequest?.abort();
  if (element("report-skeleton")) element("report-skeleton").hidden = true;
  status("status", "Анализ отменён.");
});
cancel.id = "cancel-analysis";
cancel.hidden = true;
element("status").after(cancel);

const privateToggle = element("private-mode");
const publicPlaceholder = input.placeholder;

let account;
let listing = false;
async function authRequest(path, body, signal) {
  const response = await fetch("/auth/" + path, {
    method: path === "session" ? "GET" : "POST", cache:"no-store", redirect:"error",
    headers:{"X-RepoScope":"1"}, body, signal:signal || AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  if (!data) throw new Error("Сервис временно недоступен.");
  if (response.status === 401) showAccount({...account, login:null});
  if (!response.ok) throw Object.assign(new Error(data.error || "Не удалось связаться с GitHub."),{status:response.status});
  return data;
}

function showAccount(data) {
  account = data;
  element("github-quota").textContent = data.login ? "Лимит GitHub · @" + data.login : "Без входа действует лимит вашего IP.";
  element("public-login").hidden = !data.enabled || !!data.login;
  element("public-logout").hidden = !data.login;
  element("account").hidden = !data.enabled;
  element("signed-in").hidden = !data.login;
  if (data.enabled) element("sign-in").href = "/auth/github";
  if (data.enabled) element("public-login").href = "/auth/github?mode=public";
  element("sign-in").hidden = !!data.login;
  element("account-name").textContent = data.login ? "@" + data.login : "";
  element("my-projects").replaceChildren();
  if (data.install) element("install").href = data.install;
  element("auth-unavailable").hidden = !!data.enabled;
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
    for (const repo of projects) select.add(new Option(repo,repo));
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
  if (location.protocol !== "https:" && location.hostname !== "localhost") return;
  const outcome = new URLSearchParams(location.search).get("login");
  try {
    const data = await authRequest("session", undefined, AbortSignal.timeout(5000));
    if (!data.enabled) return;
    showAccount(data);
    if (outcome) {
      history.replaceState(null,"","/analyzer");
      setPrivateMode(outcome!=="public");
      if (!data.login) status("status","Вход не завершён. Попробуйте ещё раз.",true);
    } else if (privateToggle.checked) void listProjects();
  } catch { /* Keep the unavailable notice visible. */ }
}

function setPrivateMode(enabled) {
  privateToggle.checked = enabled;
  element("public-account").hidden = enabled;
  input.setCustomValidity?.("");
  if (enabled && currentReport && !currentReport.privateMode) {
    aiRequest?.abort();
    clearAnswer();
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
    for (const id of ["repo-title", "description", "repo-info", "metrics", "checks", "contributors",
      "releases", "languages", "readme", "score-breakdown", "ai-source"]) element(id).replaceChildren();
    originalLink.removeAttribute?.("href");
    copyLink.hidden = true;
    syncCompareButton();
  }
}
setPrivateMode(false);
const accountReady = initAccount();
privateToggle.addEventListener("change", () => {
  if (privateToggle.checked) setPrivateMode(true);
  else leavePrivateMode();
  resetChat();
  if (privateToggle.checked && account?.enabled && !account.login) element("sign-in").focus();
  else input.focus();
});
globalThis.addEventListener?.("pagehide", () => {
  for (const form of providerForms) form.reset();
  element("access-code").value="";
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
  aiRequest?.abort();
  if (element("ai-panel").open) element("ai-panel").close();
  const controller = new AbortController();
  analysisRequest = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]);
  currentReport = null;
  aiModels=[];
  resetChat();
  result.hidden = true;
  if (element("report-skeleton")) element("report-skeleton").hidden = true;
  copyLink.hidden = true;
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
    syncChat();
    if (!privateMode) saveHistory([snapshot(report), ...records]);
    closePrivate.hidden = !privateMode;
    copyLink.hidden = privateMode || location.protocol === "file:";
    syncCompareButton();
    element("ai-open").hidden = privateMode || location.protocol==="file:";
    element("review-repo").textContent=privateMode ? "" : report.repository.full_name;
    element("question").value="";
    clearAnswer();
    historyPanel.open = false;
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
    } else void loadAiStatus();
  } catch (error) {
    if (controller.signal.aborted) return;
    pick.hidden = true;
    const message = !privateMode && error.status === 404
      ? "Публичный проект или профиль не найден. Проверьте ссылку или выберите «Приватный репозиторий»."
      : !privateMode && error.rateLimited && account?.enabled && !account.login
        ? "Лимит GitHub API для вашего IP исчерпан. Войдите через GitHub выше, чтобы увеличить лимит, или попробуйте позже."
      : error instanceof SyntaxError || error instanceof TypeError ? "Не удалось получить данные проекта." : error.message;
    status("status", signal.aborted ? "GitHub не ответил вовремя. Повторите запрос." : message, true);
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
    await loadProfilePage(AbortSignal.any([active.signal, AbortSignal.timeout(18000)]));
  } catch (error) {
    if (!active.signal.aborted) status("status", error.message, true);
  } finally {
    more.textContent = "Загрузить ещё";
    if (analysisRequest === active) more.disabled = false;
  }
});

const review=element("ai-panel");
let markdown="";
element("ai-open").addEventListener("click",()=>{
  if (!currentReport || currentReport.privateMode) return;
  toggleChat(false,false);
  review.showModal();
});
element("ai-close").addEventListener("click",()=>review.close());
review.addEventListener("click",event=>{
  if (event.target===review) review.close();
});
review.addEventListener("close",()=>{
  if (!element("ai-stop").hidden) element("ai-stop").click();
});
element("copy-md").addEventListener("click",async()=>{
  if (!markdown) return;
  try {
    await navigator.clipboard.writeText(markdown);
    element("copy-md").textContent="Скопировано";
    setTimeout(()=>{element("copy-md").textContent="Копировать Markdown";},1800);
  } catch { status("ai-status","Браузер запретил копирование. Можно скачать файл Markdown.",true); }
});
element("save-md").addEventListener("click",()=>{
  if (!markdown || !currentReport || currentReport.privateMode) return;
  const link=document.createElement("a");
  link.download=currentReport.repository.full_name.replace("/","-")+"-review.md";
  link.href=URL.createObjectURL(new Blob([markdown],{type:"text/markdown;charset=utf-8"}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
});
const modelSelect = element("ai-model");
let aiModels = [];
const codeSamples = new WeakMap();
function modelInfo() {
  const selected = aiModels.find(m => m.id === modelSelect.value);
  const extra = selected?.code ? " Для разбора отправятся до 24 путей и фрагменты до пяти публичных файлов. Код не запускается." : "";
  element("ai-data").textContent = (selected?.provider ?? "Провайдер") + " получит вопрос, метрики и начало публичного README." + extra;
  return selected;
}
function clearAnswer() {
  markdown="";
  element("review-output").hidden=true;
  element("review-files").hidden=true;
  element("review-paths").replaceChildren();
  answer.hidden = true;
  answer.textContent = "";
  status("ai-status", "");
}
modelSelect.addEventListener("change", () => {
  clearAnswer();
  modelInfo();
});
element("question").addEventListener("input", () => {
  if (!answer.hidden) clearAnswer();
});
element("question").addEventListener("keydown", event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault();
    aiForm.requestSubmit?.();
  }
});
for (const chip of element("ai-prompts").querySelectorAll("button[data-prompt]")) {
  chip.addEventListener("click", () => {
    const field = element("question");
    if (field.disabled) return;
    field.value = chip.dataset.prompt;
    if (!answer.hidden) clearAnswer();
    field.focus();
  });
}
element("ai-stop").addEventListener("click", () => {
  aiRequest?.abort();
  status("ai-status","Ожидание остановлено.");
});

async function loadAiStatus(message = "", isError = false) {
  aiRequest?.abort();
  element("ai-stop").hidden = true;
  modelSelect.disabled = element("question").disabled = false;
  const controller = new AbortController();
  aiRequest = controller;
  clearAnswer();
  aiForm.hidden = true;
  element("ai-run").disabled = false;
  status("ai-status", "Проверяем подключение…");
  try {
    const response = await fetch("/api/ai", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) throw new Error();
    const config = await response.json();
    if (controller.signal.aborted) return;
    renderConnections(config);
    aiModels = config.models ?? [];
    const previous=chatModel.value;
    chatModel.replaceChildren(...aiModels.map(m=>new Option(m.label,m.id)));
    if (aiModels.some(m=>m.id===previous)) chatModel.value=previous;
    else if (previous) clearChat();
    syncChat();
    modelSelect.replaceChildren(...aiModels.map(m=>new Option(m.label,m.id)));
    element("model-picker").hidden = !aiModels.length;
    element("access-label").hidden = element("access-code").hidden = element("access-code").disabled = !!aiModels.length;
    modelInfo();
    aiForm.hidden = !config.enabled;
    status("ai-status", message || (config.enabled ? "" : config.connected?.length ? "Модели временно недоступны. Нажмите «Обновить модели» в настройках нейросетей." : "Подключите нейросеть в начале страницы."), isError && Boolean(message));
  } catch {
    if (!controller.signal.aborted) status("ai-status", "ИИ сейчас недоступен.", true);
  }
}

async function sourceFor(report,selected,controller) {
    let source = {};
    if (selected?.code && report.sourceFiles?.length) {
      source = codeSamples.get(report) ?? (account?.login
        ? await authRequest("code",report.repository.full_name,controller.signal)
        : await codeContext(report, controller.signal));
      if (source.snippets?.length) codeSamples.set(report, source);
    }
    controller.signal.throwIfAborted();
    return source;
}
async function sendQuestion(report,source,selected,question,controller,history=[]) {
    const payload = {
        model: selected?.id,
        accessCode: selected ? undefined : element("access-code").value,
        question,
        context: {
          ...source,
          ...(history.length ? {conversation:history.slice(-3)} : {}),
          privateMode: report.privateMode,
          commit: report.commitSha,
          repo: report.repository.full_name,
          description: report.repository.description,
          stars: report.repository.stargazers_count,
          languages: Object.keys(report.languages ?? {}).slice(0, 15),
          score: report.score,
          contributorsInSampleUpTo100: report.contributorCount,
          ci: report.ci,
          hasTests: report.hasTests,
          archived: report.repository.archived,
          issuesEnabled: report.repository.has_issues,
          issues: report.issueCount,
          pullRequests: report.pullCount,
          lastCommit: report.lastCommit,
          readme: report.readme.slice(0, selected ? 1400 : 6000),
        },
    };
    // Keep source excerpts intact. Drop secondary metadata first for large Unicode reports.
    const size = () => new TextEncoder().encode(JSON.stringify(payload)).length;
    for (const field of ["readme","description","files","score"]) {
      if (size() <= 24500) break;
      delete payload.context[field];
    }
    while (size()>24500 && payload.context.conversation?.length) payload.context.conversation.shift();
    const response = await fetch("/api/ai", {
      method:"POST", redirect:"error", cache:"no-store", headers:{"Content-Type":"application/json"},
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(51000)]),
      body:JSON.stringify(payload),
    });
    const data = await response.json().catch(() => null);
    if (!controller.signal.aborted && report===currentReport && data?.free) showFree(data.free);
    return {response,data};
}

aiForm.addEventListener("submit", async event => {
  event.preventDefault();
  const report = currentReport;
  if (!report || report.privateMode) return;
  aiRequest?.abort();
  const controller = new AbortController();
  aiRequest = controller;
  const button = element("ai-run");
  button.disabled = true;
  clearAnswer();
  const selected = modelInfo();
  element("question").disabled = true;
  modelSelect.disabled = true;
  element("ai-stop").hidden = false;
  status("ai-status", selected?.code ? "Читаем публичные исходники…" : "Модель готовит ответ…");
  try {
    const source=await sourceFor(report,selected,controller);
    if (selected?.code && !source.snippets?.length) {
      status("ai-status", "Не удалось прочитать исходники. Проверьте доступность файлов и лимит GitHub. Запрос к ИИ не отправлен.", true);
      return;
    }
    if (source.snippets?.length) {
      element("review-count").textContent="Файлы для разбора: "+source.snippets.length+" из "+report.sourceFiles.length+" подходящих";
      element("review-paths").replaceChildren(...source.snippets.map(file=>
        textNode("li",file.path+(file.startLine===file.endLine ? " · строка "+file.startLine : " · строки "+file.startLine+"–"+file.endLine)+(file.partial?" · фрагмент":""))));
      element("review-files").hidden=false;
    }
    status("ai-status", "Модель разбирает код…");
    const {response,data}=await sendQuestion(report,source,selected,element("question").value,controller);
    if (controller.signal.aborted || currentReport !== report) return;
    if (!response.ok || typeof data?.answer !== "string" || !data.answer.trim()) {
      if ([401,403,404,429,503].includes(response.status)) return void loadAiStatus(data?.error, true);
      status("ai-status", data?.error || "Не удалось получить ответ. Попробуйте позже.", true);
      return;
    }
    if (Number.isFinite(data.remaining)) element("personal-message").textContent = (selected?.provider ?? "ИИ")+" · Осталось запросов: "+data.remaining;
    markdown=data.answer;
    renderMarkdown(answer,markdown);
    element("review-output").hidden=false;
    element("review-output").scrollIntoView({block:"start"});
    answer.hidden = false;
    status("ai-status", selected?.code ? (data.cached ? "Повторный ответ из кэша." : "Разбор готов.") : "");
  } catch (error) {
    if (!controller.signal.aborted) status("ai-status", error.name==="TimeoutError"
      ? "Время ожидания истекло. Попробуйте позже."
      : error.status ? error.message : "Не удалось получить ответ. Проверьте соединение.", true);
  } finally {
    if (aiRequest === controller) {
      button.disabled = modelSelect.disabled = element("question").disabled = false;
      element("ai-stop").hidden = true;
    }
  }
});

function showActivity(report) {
  const panel = element("live-chart");
  const dates = report.commitDates;
  panel.hidden = !dates?.length;
  if (panel.hidden) return;
  const end = Date.parse(report.checkedAt.slice(0, 10));
  const counts = Array(21).fill(0);
  for (const date of dates) {
    const index = 20 + Math.floor((Date.parse(date) - end) / dayMs);
    if (index >= 0 && index < counts.length) counts[index]++;
  }
  plot(panel, counts, end);
  panel.querySelector(".chart-note").textContent =
    "Основная ветка · UTC · Размер выборки: " + dates.length + (dates.length === 100 ? " (последние 100)" : "");
}
const chat=element("chat-panel");
const chatModel=element("chat-model");
const chatInput=element("chat-question");
const chatLog=element("chat-log");
const chatScroll=element("chat-scroll");
const chatOpen=element("chat-open");
const turns=[];
let chatRequest=null;
function resizeChatInput() {
  if (!chatInput.style || !Number.isFinite(chatInput.scrollHeight)) return;
  chatInput.style.height = "auto";
  chatInput.style.height = Math.min(chatInput.scrollHeight, 180) + "px";
}
function syncChatPrompts() {
  const prompts = element("chat-prompts");
  if (!prompts) return;
  const ready = Boolean(currentReport && !currentReport.privateMode && !privateToggle.checked && aiModels.length > 0);
  prompts.hidden = !ready || turns.length > 0 || Boolean(chatRequest);
}
function chatBusy(busy) {
  chatModel.disabled=chatInput.disabled=busy;
  element("chat-send").hidden=busy;
  element("chat-stop").hidden=!busy;
  syncChatPrompts();
}
function clearChat() {
  chatRequest?.abort();
  chatRequest=null;
  turns.length=0;
  chatLog.replaceChildren();
  chatInput.value="";
  if (chatInput.style) chatInput.style.height = "";
  status("chat-status","");
  chatBusy(false);
}
function toggleChat(open, focus=true) {
  chat.hidden=!open;
  element("chat-dock").hidden=open || privateToggle.checked || location.protocol==="file:";
  chatOpen.setAttribute("aria-expanded",String(open));
  if (focus) {
    const target=chatInput.disabled || element("chat-form").hidden ? element("chat-close") : chatInput;
    (open ? target : chatOpen).focus({preventScroll:true});
  }
}
function syncChat() {
  const valid=currentReport && !currentReport.privateMode && !privateToggle.checked;
  const ready=valid && aiModels.length>0;
  element("chat-repo").textContent=valid ? currentReport.repository.full_name : "RepoScope";
  chatOpen.title = valid ? "Открыть чат по " + currentReport.repository.full_name : "Открыть чат с ИИ";
  element("chat-hint").textContent=!valid ? "Сначала проанализируйте публичный репозиторий. Затем здесь можно будет задавать вопросы о коде." :
    !ready ? "Нет доступных моделей. Проверьте подключения и лимиты." :
    "Модель получит метрики, начало README, фрагменты до пяти публичных файлов и до трёх последних пар сообщений. Не отправляйте секреты.";
  element("chat-form").hidden=element("chat-settings").hidden=!ready;
  element("chat-start").hidden=!!valid;
  element("chat-dock").hidden=!chat.hidden || privateToggle.checked || location.protocol==="file:";
  syncChatPrompts();
}
function resetChat() {
  clearChat();
  toggleChat(false,false);
  syncChat();
}
chatOpen.addEventListener("click",()=>{syncChat();toggleChat(true);});
element("chat-close").addEventListener("click",()=>toggleChat(false));
element("chat-start").addEventListener("click",()=>{toggleChat(false,false);input.focus();});
element("chat-clear").addEventListener("click",()=>{clearChat();chatInput.focus();});
chatModel.addEventListener("change",clearChat);
element("chat-stop").addEventListener("click",()=>chatRequest?.abort());
globalThis.addEventListener?.("keydown",event=>{
  if (event.key==="Escape" && !chat.hidden && !review.open) toggleChat(false);
  if (event.key==="/" && !event.ctrlKey && !event.metaKey && !event.altKey && !review.open && chat.hidden) {
    const active = document.activeElement;
    const tag = active?.tagName?.toUpperCase();
    if (tag==="INPUT" || tag==="TEXTAREA" || tag==="SELECT" || active?.isContentEditable) return;
    event.preventDefault();
    input.focus();
    input.select?.();
  }
});
chatInput.addEventListener("input", resizeChatInput);
chatInput.addEventListener("keydown",event=>{
  if (event.key==="Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    element("chat-form").requestSubmit?.();
  }
});
for (const chip of element("chat-prompts").querySelectorAll("button[data-prompt]")) {
  chip.addEventListener("click", () => {
    chatInput.value = chip.dataset.prompt;
    resizeChatInput();
    element("chat-form").requestSubmit?.();
  });
}
function chatStatus(message,error=false) {
  status("chat-status",message,error);
  chatScroll.scrollTop=chatScroll.scrollHeight;
}
element("chat-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const report=currentReport;
  const question=chatInput.value.trim();
  const selected=aiModels.find(m=>m.id===chatModel.value);
  if (!question || !selected || !report || report.privateMode || privateToggle.checked || chatRequest) return;
  const controller=new AbortController();
  chatRequest=controller;
  chatBusy(true);
  chatInput.value="";
  if (chatInput.style) chatInput.style.height = "";
  const bubble=textNode("p",question);
  bubble.className="chat-question";
  chatLog.append(bubble);
  chatStatus(selected.code ? "Читаем код…" : "Модель готовит ответ…");
  try {
    const source=await sourceFor(report,selected,controller);
    if (selected.code && !source.snippets?.length) throw Object.assign(new Error("Не удалось прочитать исходники. Запрос модели не отправлен."),{status:400});
    chatStatus("Модель готовит ответ…");
    const {response,data}=await sendQuestion(report,source,selected,question,controller,turns);
    if (chatRequest!==controller || currentReport!==report) return;
    if (!response.ok || typeof data?.answer!=="string" || !data.answer.trim()) {
      throw Object.assign(new Error(data?.error || "Не удалось получить ответ."),{status:response.status});
    }
    const reply=document.createElement("article");
    reply.className="chat-answer";
    renderMarkdown(reply,data.answer);
    chatLog.append(reply);
    turns.push({question,answer:data.answer.slice(0,900)});
    if (turns.length>3) turns.shift();
    while (chatLog.childElementCount>40) chatLog.firstElementChild.remove();
    status("chat-status","");
    chatScroll.scrollTop=bubble.offsetTop-12;
  } catch(error) {
    if (chatRequest!==controller) return;
    bubble.remove?.();
    chatInput.value=question;
    resizeChatInput();
    chatStatus(controller.signal.aborted ? "Ответ остановлен." : error.status ? error.message :
      error.name==="TimeoutError" ? "Время ожидания истекло." : "Не удалось подключиться. Попробуйте позже.",true);
  } finally {
    if (chatRequest===controller) {
      chatRequest=null;
      chatBusy(false);
      if (!chat.hidden && !review.open && (chat.contains(document.activeElement) || document.activeElement===document.body)) chatInput.focus({preventScroll:true});
    }
  }
});
syncChat();

const requestedRepo = new URLSearchParams(location.search).get("repo");
if (requestedRepo && requestedRepo.length <= input.maxLength) {
  input.value = requestedRepo;
  void accountReady.then(() => { if (!analysisRequest && input.value === requestedRepo && !privateToggle.checked) return search(requestedRepo); });
}

const connections = element("connections");
const personalMessage = element("personal-message");
const providerForms = [...connections.querySelectorAll("form")];
const creditText = value => Number.isFinite(value) ? "OpenRouter · Остаток лимита ключа: "+value+" USD" : "OpenRouter не указал остаток лимита ключа.";
function showFree(free) {
  for (const id of ["free-summary","free-report"]) {
    const node=element(id);
    node.hidden=!free;
    if (!free) continue;
    if (free.unavailable) { node.textContent="Счётчик временно недоступен. Бесплатные запросы приостановлены."; continue; }
    const since=new Date(free.since).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});
    const count=free.estimate===null ? "Остаток неизвестен" : "Осталось ≈ "+free.estimate.toLocaleString("ru-RU")+" из 10 000 нейронов";
    node.textContent="Gemma 4 и GLM 4.7 Flash · Без ключа · "+count+" на всех до 03:00 МСК. Оценка по расходу сайта с "+since+" МСК, без учёта других приложений.";
  }
  element("minute-budget").textContent=free && !free.unavailable && Number.isFinite(free.requests)
    ? "До 4 запросов в минуту, 8 за 10 минут и 18 в сутки с одной сети. На весь сайт: до 40 за 10 минут и 2 000 нейронов в час с учётом резерва. Сейчас "+free.requests+" из 30 запросов в минуту доступно."
    : "";
}
function renderConnections(config) {
  showFree(config.free);
  const summaryNode = element("connections-summary");
  if (summaryNode) {
    const connected = config.connected ?? [];
    summaryNode.textContent = connected.length
      ? "Личные ключи и лимиты · подключено: " + connected.join(", ")
      : config.free && !config.free.unavailable
        ? "Личные ключи и лимиты · общий бесплатный доступ"
        : "Личные ключи и лимиты";
  }
  for (const form of providerForms) {
    const linked = config.connected?.includes(form.dataset.provider);
    form.dataset.action = linked ? "disconnect" : "connect";
    for (const input of form.querySelectorAll("input")) input.hidden = input.disabled = !!linked;
    form.querySelector("button").textContent = linked ? "Отключить" : form.dataset.provider==="OpenRouter" ? "Войти через OpenRouter" : "Подключить";
    if (form.querySelector("[data-limits]")) form.querySelector("[data-limits]").hidden = !linked;
  }
  const lines = (config.models ?? []).map(m=>m.provider+" · "+m.label);
  for (const m of config.paused ?? []) lines.push(m.label+" · пауза до "+new Date(m.until).toLocaleTimeString());
  if (lines.length) lines.unshift("Модели подключённых сервисов. Доступ проверяется при первом запросе.");
  for (const [provider,n] of Object.entries(config.remaining ?? {})) lines.push(provider+" · Осталось запросов по последнему ответу: "+n);
  if (config.credit!==undefined) lines.push(creditText(config.credit));
  element("personal-info").textContent = lines.join("\n");
}
async function refreshConnections(changed = false) {
  if (changed && currentReport && !currentReport.privateMode) return loadAiStatus();
  try {
    const res = await fetch("/api/ai");
    if (!res.ok) throw Error();
    renderConnections(await res.json());
  } catch { if (changed || connections.open) personalMessage.textContent="Не удалось проверить подключения."; }
}
let connecting = false;
async function changeProvider(form,action) {
  if (connecting) return;
  connecting = true;
  const provider = form.dataset.provider;
  const payload = {provider,action};
  if (action==="connect") {
    payload.key=form.querySelector("[data-token]")?.value.trim();
    payload.account=form.querySelector("[data-account]")?.value.trim();
  }
  form.reset();
  personalMessage.textContent="Подождите…";
  try {
    const res = await fetch("/api/personal",{method:"POST",redirect:"error",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error(data?.error || "Не удалось выполнить запрос. Проверьте подключение и данные.");
    if (data.url) return location.assign(data.url);
    if (action==="limits") return void (personalMessage.textContent=creditText(data.credit));
    clearChat();
    personalMessage.textContent=provider+(action==="connect" ? " · Ключ добавлен в сессию." : " отключён.");
    await refreshConnections(true);
  } catch (error) { personalMessage.textContent=error.message || "Не удалось выполнить запрос. Проверьте подключение и данные."; }
  finally { connecting=false; }
}
for (const form of providerForms) form.addEventListener("submit",event=>{
  event.preventDefault();
  void changeProvider(form,form.dataset.action ?? "connect");
});
connections.querySelector("[data-limits]").addEventListener("click",event=>changeProvider(event.target.form,"limits"));
element("refresh-models").onclick = () => refreshConnections(true);
if (location.protocol!=="file:" && !requestedRepo) void refreshConnections();
if (["#connected","#failed"].includes(location.hash)) {
  personalMessage.textContent=location.hash==="#connected" ? "OpenRouter подключён." : "Вход не завершён. Попробуйте снова.";
  history.replaceState(null,"",location.pathname);
  connections.open=true;
}
