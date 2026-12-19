import { parseTarget, analyze } from "./github.mjs";
import { activeRepository } from "./target.mjs";

const byId = id => document.getElementById(id);
const site = new URL("https://reposcope-5z6p.onrender.com/analyzer");
const status = byId("status");
const retry = byId("retry");
const open = byId("open");
const refresh = byId("refresh");
const skeleton = byId("skeleton");
const meta = byId("meta");
const stats = byId("stats");
const grade = byId("grade");
const number = new Intl.NumberFormat("ru", { notation: "compact", maximumFractionDigits: 1 });
let activeRun = 0;

function scoreTier(value) {
  if (value == null) return { tone: "none", color: "#536580", label: "Без оценки" };
  if (value >= 80) return { tone: "high", color: "#4ade80", label: "Отлично" };
  if (value >= 60) return { tone: "blue", color: "#5d9bff", label: "Хорошо" };
  if (value >= 40) return { tone: "mid", color: "#fbbf24", label: "Средне" };
  return { tone: "low", color: "#f87171", label: "Низкий" };
}

function ciSummary(ci) {
  if (!ci) return "Нет данных";
  if (ci.checked) return ci.passed + " / " + ci.checked;
  const states = {
    success: "Успех", failure: "Ошибка", timed_out: "Тайм-аут", cancelled: "Отменён",
    in_progress: "В работе", queued: "В очереди", skipped: "Пропущен", action_required: "Действие",
  };
  return ci.latest ? states[ci.latest] ?? ci.latest : "Нет запусков";
}

function statCell(label, value) {
  const cell = document.createElement("div");
  cell.className = "stat-cell";
  const k = document.createElement("span");
  k.className = "stat-label";
  k.textContent = label;
  const v = document.createElement("span");
  v.className = "stat-value";
  v.textContent = value;
  cell.append(k, v);
  return cell;
}

function queryActiveTab() {
  const query = { active: true, currentWindow: true };
  if (globalThis.browser?.tabs?.query) {
    return globalThis.browser.tabs.query(query);
  }
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.tabs?.query) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = tabs => {
      if (settled) return;
      settled = true;
      const err = chromeApi.runtime?.lastError;
      if (err) reject(new Error(err.message || String(err)));
      else resolve(Array.isArray(tabs) ? tabs : []);
    };
    try {
      const result = chromeApi.tabs.query(query);
      if (result && typeof result.then === "function") {
        result.then(finish, err => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        return;
      }
    } catch {
      // Fallback to callback API on callback-only Chromium/Opera wrappers.
    }
    chromeApi.tabs.query(query, finish);
  });
}

function setStatus(text, tone = "") {
  status.textContent = text;
  status.className = tone ? "tone-" + tone : "";
}

async function check() {
  const runId = ++activeRun;
  open.href = site.href;
  open.textContent = "Открыть RepoScope";
  retry.hidden = byId("report").hidden = true;
  meta.hidden = stats.hidden = grade.hidden = true;
  refresh.disabled = true;
  setStatus("Получаем данные GitHub…");
  try {
    const [tab] = await queryActiveTab();
    if (runId !== activeRun) return;
    const target = activeRepository(tab?.url, parseTarget);
    if (!target) {
      skeleton.hidden = true;
      refresh.hidden = true;
      byId("name").textContent = "Проверка репозитория";
      setStatus("Откройте публичный репозиторий на github.com и нажмите на значок RepoScope.", "hint");
      return;
    }
    byId("name").textContent = target.owner + "/" + target.repo;
    refresh.hidden = false;
    skeleton.hidden = false;
    // Do not forward tab URLs, private repository names or credentials to a proxy.
    const report = await analyze(target, AbortSignal.timeout(18000));
    if (runId !== activeRun) return;
    const { score, repository, lastCommit, ci } = report;
    const link = new URL(site);
    link.searchParams.set("repo", repository.full_name);
    open.href = link.href;
    open.textContent = "Полный отчёт на сайте ↗";
    byId("name").textContent = repository.full_name;

    const metaParts = [
      repository.default_branch,
      repository.license?.spdx_id === "NOASSERTION" ? repository.license.name : repository.license?.spdx_id,
      repository.archived ? "В архиве" : "",
    ].filter(Boolean);
    meta.textContent = metaParts.join(" · ");
    meta.hidden = !metaParts.length;

    const tier = scoreTier(score.total);
    byId("ai-mention").hidden = !report.aiMentions.length;
    byId("ai-source").textContent = report.aiMentions.join(" · ");
    const scoreNode = byId("score");
    scoreNode.textContent = score.total == null ? "—" : score.total + "/100";
    scoreNode.style.setProperty("--score", (score.total ?? 0) + "%");
    scoreNode.style.setProperty("--ring-color", tier.color);
    grade.textContent = tier.label;
    grade.className = "grade-pill tone-" + tier.tone;
    grade.hidden = false;
    byId("coverage").textContent = "Доступно данных · " + score.coverage + "%";

    const statItems = [];
    if (Number.isFinite(repository.stargazers_count)) statItems.push(["Звёзды", number.format(repository.stargazers_count)]);
    if (Number.isFinite(repository.forks_count)) statItems.push(["Форки", number.format(repository.forks_count)]);
    statItems.push(["CI", ciSummary(ci)]);
    stats.replaceChildren(...statItems.map(([k, v]) => statCell(k, v)));
    stats.hidden = statItems.length < 2;

    byId("warning").textContent = score.warnings.join(" ");
    byId("details").replaceChildren(...score.breakdown.map(([label, points, max, info]) => {
      const row = document.createElement("div");
      row.className = "detail-row";
      row.title = info;
      const top = document.createElement("div");
      top.className = "detail-top";
      const title = document.createElement("dt");
      const value = document.createElement("dd");
      title.textContent = label;
      value.textContent = points == null ? "Нет данных" : points + " / " + max;
      top.append(title, value);
      const bar = document.createElement("div");
      bar.className = "detail-bar";
      const fill = document.createElement("span");
      const ratio = points == null || !max ? 0 : Math.max(0, Math.min(100, Math.round((points / max) * 100)));
      const fillTone = points == null ? "none" : ratio >= 80 ? "high" : ratio >= 45 ? "mid" : "low";
      fill.className = "detail-fill tone-" + fillTone;
      fill.style.setProperty("--fill", ratio + "%");
      bar.append(fill);
      row.append(top, bar);
      return row;
    }));
    byId("commit").textContent = Number.isFinite(Date.parse(lastCommit))
      ? "Последний коммит · " + new Date(lastCommit).toLocaleDateString("ru") : "";
    const isPrelim = score.total != null && score.preliminary;
    setStatus(isPrelim ? "Предварительная оценка" : "", isPrelim ? "prelim" : "");
    skeleton.hidden = true;
    byId("report").hidden = false;
  } catch (error) {
    if (runId !== activeRun) return;
    skeleton.hidden = true;
    setStatus(
      error?.name === "TimeoutError" ? "GitHub не ответил вовремя." :
        error?.status ? error.message : "Не удалось прочитать вкладку или подключиться к GitHub.",
      "error"
    );
    retry.hidden = false;
  } finally {
    if (runId === activeRun) refresh.disabled = false;
  }
}

retry.addEventListener("click", check);
refresh.addEventListener("click", check);
await check();
