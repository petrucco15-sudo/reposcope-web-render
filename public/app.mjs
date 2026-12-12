import { analyze, listRepos, parseTarget } from "./github.mjs";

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
  const link = textNode("a", label);
  const target = new URL(url);
  if (target.origin !== "https://github.com") return textNode("span", label);
  link.href = target.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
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

function renderReport(report) {
  const repo = report.repository;
  element("repo-title").textContent = repo.full_name;
  element("github-link").href = "https://github.com/" + repo.full_name;
  element("description").textContent = repo.description ?? "";
  element("repo-info").textContent = [
    repo.default_branch,
    repo.license?.spdx_id === "NOASSERTION" ? repo.license.name : repo.license?.spdx_id,
    repo.archived ? "В архиве" : "",
  ].filter(Boolean).join(" · ");

  const metrics = [
    ["Звёзды", number.format(repo.stargazers_count)],
    ["Форки", number.format(repo.forks_count)],
    ["Открытые issues", report.issueCount === null ? "—" : number.format(report.issueCount)],
    ["Открытые PR", report.pullCount === null ? "—" : number.format(report.pullCount)],
    ["Последний коммит", formatDate(report.lastCommit)],
  ];
  element("metrics").replaceChildren(...metrics.map(([label, value]) => {
    const item = document.createElement("div");
    item.append(textNode("dt", label), textNode("dd", value));
    return item;
  }));

  const { score } = report;
  element("score-number").textContent = score?.total ?? "—";
  element("score-ring").style.setProperty("--score", (score?.total ?? 0) + "%");
  element("score-caption").textContent = score
    ? score.total + " из 100 по пяти критериям RepoScope"
    : "GitHub не предоставил все данные для расчёта.";
  renderRows("score-breakdown", (score?.breakdown ?? []).map(([label, points, max]) =>
    [textNode("span", label), textNode("span", points + " / " + max)]), "Баллы по критериям недоступны.");
  renderLanguages(report.languages);
  renderRows("contributors", (report.contributors ?? []).slice(0, 5).map(user => [
    user.login ? githubLink(user.login, "https://github.com/" + encodeURIComponent(user.login)) : textNode("span", user.name ?? "Без имени"),
    textNode("span", number.format(user.contributions) + " комм."),
  ]), report.contributors ? "Нет данных об участниках." : "GitHub не предоставил список участников.");
  renderRows("releases", (report.releases ?? []).map(release => [
    githubLink(release.name || release.tag_name, "https://github.com/" + repo.full_name +
      "/releases/tag/" + encodeURIComponent(release.tag_name)),
    textNode("span", formatDate(release.published_at)),
  ]), report.releases ? "Релизы не опубликованы." : "GitHub не предоставил список релизов.");
  element("readme").textContent = report.readme || (report.hasReadme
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
  const page = await listRepos(activeProfile.owner, activeProfile.page, signal);
  if (signal.aborted) throw signal.reason;
  for (const repo of page.repositories) options.add(new Option(repo, repo));
  pick.hidden = options.length === 0;
  more.hidden = !page.hasNext;
  activeProfile.page += 1;
  status("status", options.length ? "" : "Публичных репозиториев не найдено.");
}

async function search(value) {
  analysisRequest?.abort();
  aiRequest?.abort();
  const controller = new AbortController();
  analysisRequest = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]);
  currentReport = null;
  result.hidden = true;
  pick.hidden = true;
  options.replaceChildren();
  more.hidden = true;
  run.disabled = true;
  status("status", "Загружаем данные из GitHub…");
  try {
    const target = parseTarget(value);
    if (!target.repo) {
      profile = { owner: target.owner, page: 1 };
      await loadProfilePage(signal);
      if (!pick.hidden) options.focus();
      return;
    }
    const report = await analyze(target, signal);
    currentReport = report;
    renderReport(report);
    status("status", "Готово. Отчёт по " + report.repository.full_name + " ниже.");
    void loadAiStatus();
  } catch (error) {
    if (controller.signal.aborted) return;
    pick.hidden = true;
    status("status", signal.aborted ? "GitHub не ответил вовремя. Повторите запрос." : error.message, true);
  } finally {
    if (analysisRequest === controller) run.disabled = false;
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  void search(input.value);
});
for (const example of document.querySelectorAll(".example")) {
  example.addEventListener("click", () => {
    input.value = example.dataset.repo;
    void search(input.value);
  });
}
element("pick-repo").addEventListener("click", () => {
  input.value = options.value;
  void search(input.value);
});
more.addEventListener("click", async () => {
  more.disabled = true;
  const active = analysisRequest;
  try {
    await loadProfilePage(AbortSignal.any([active.signal, AbortSignal.timeout(18000)]));
  } catch (error) {
    if (!active.signal.aborted) status("status", error.message, true);
  } finally {
    more.disabled = false;
  }
});

async function loadAiStatus() {
  const controller = new AbortController();
  aiRequest = controller;
  answer.hidden = true;
  aiForm.hidden = true;
  element("ai-run").disabled = false;
  status("ai-status", "Проверяем подключение…");
  try {
    const response = await fetch("/api/ai", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) throw new Error();
    const config = await response.json();
    if (controller.signal.aborted) return;
    aiForm.hidden = !config.enabled;
    status("ai-status", config.enabled ? "" : "Модель пока не подключена.");
  } catch {
    if (!controller.signal.aborted) status("ai-status", "ИИ сейчас недоступен.");
  }
}

aiForm.addEventListener("submit", async event => {
  event.preventDefault();
  const report = currentReport;
  if (!report) return;
  aiRequest?.abort();
  const controller = new AbortController();
  aiRequest = controller;
  const button = element("ai-run");
  button.disabled = true;
  answer.hidden = true;
  status("ai-status", "Модель готовит ответ…");
  try {
    const response = await fetch("/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(29000)]),
      body: JSON.stringify({
        accessCode: element("access-code").value,
        question: element("question").value,
        context: {
          repo: report.repository.full_name,
          description: report.repository.description,
          stars: report.repository.stargazers_count,
          languages: Object.keys(report.languages ?? {}).slice(0, 15),
          score: report.score,
          issues: report.issueCount,
          pullRequests: report.pullCount,
          lastCommit: report.lastCommit,
          readme: report.readme.slice(0, 6000),
        },
      }),
    });
    const data = await response.json();
    if (controller.signal.aborted) return;
    if (!response.ok) throw new Error(data.error);
    answer.textContent = data.answer;
    answer.hidden = false;
    status("ai-status", "Ответ получен.");
  } catch (error) {
    if (!controller.signal.aborted) status("ai-status", error.message || "Не удалось получить ответ.", true);
  } finally {
    if (aiRequest === controller) button.disabled = false;
  }
});
