import { parseTarget, analyze } from "./github.mjs";
import { activeRepository } from "./target.mjs";
const byId = id => document.getElementById(id);
const site = new URL("https://reposcope-5z6p.onrender.com/analyzer");
const status = byId("status");
const retry = byId("retry");
const open = byId("open");

async function check() {
  open.href = site.href;
  retry.hidden = byId("report").hidden = true;
  status.textContent = "Получаем данные GitHub…";
  try {
    const [tab] = await (globalThis.browser ?? globalThis.chrome).tabs.query({ active: true, currentWindow: true });
    const target = activeRepository(tab?.url, parseTarget);
    if (!target) {
      status.textContent = "Откройте публичный репозиторий на github.com и нажмите на значок RepoScope.";
      return;
    }
    byId("name").textContent = target.owner + "/" + target.repo;
    // Do not forward tab URLs, private repository names or credentials to a proxy.
    const report = await analyze(target, AbortSignal.timeout(18000), null);
    const { score, repository, lastCommit } = report;
    const link = new URL(site);
    link.searchParams.set("repo", repository.full_name);
    open.href = link.href;
    open.textContent = "Полный отчёт на сайте ↗";
    byId("name").textContent = repository.full_name;
    byId("ai-mention").hidden = !report.aiMentions.length;
    byId("ai-source").textContent = report.aiMentions.join(" · ");
    byId("score").textContent = score.total == null ? "—" : score.total + "/100";
    byId("score").style.setProperty("--score", (score.total ?? 0) + "%");
    byId("coverage").textContent = "Доступно данных · " + score.coverage + "%";
    byId("warning").textContent = score.warnings.join(" ");
    byId("details").replaceChildren(...score.breakdown.map(([label, points, max, info]) => {
      const row = document.createElement("div");
      const title = document.createElement("dt");
      const value = document.createElement("dd");
      title.textContent = label;
      value.textContent = points == null ? "Нет данных" : points + " / " + max;
      row.title = info;
      row.append(title, value);
      return row;
    }));
    byId("commit").textContent = Number.isFinite(Date.parse(lastCommit))
      ? "Последний коммит · " + new Date(lastCommit).toLocaleDateString("ru") : "";
    status.textContent = score.total != null && score.preliminary ? "Предварительная оценка" : "";
    byId("report").hidden = false;
  } catch (error) {
    status.textContent = error.name === "TimeoutError" ? "GitHub не ответил вовремя." :
      error.status ? error.message : "Не удалось прочитать вкладку или подключиться к GitHub.";
    retry.hidden = false;
  }
}
retry.addEventListener("click", check);
await check();
