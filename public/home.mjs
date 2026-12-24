import { plot } from "./chart.mjs";
import { initTheme } from "./theme.mjs";
import { initI18n } from "./i18n.mjs";
import { initMotion } from "./motion.mjs";

initTheme();
initI18n();
initMotion();

const element = id => document.getElementById(id);
const repo = new URLSearchParams(location.search).get("repo");
if (repo) {
  const target = new URL(document.querySelector(".open-tool").href);
  target.searchParams.set("repo", repo);
  location.replace(target.href);
}

// Vite snapshot, 25 Nov – 15 Dec 2026 UTC. Source: github.com/vitejs/vite/commits/main.
const sampleCounts = [4, 6, 1, 0, 0, 14, 2, 7, 2, 0, 0, 0, 12, 3, 6, 6, 2, 0, 0, 10, 8];
for (const chart of document.querySelectorAll(".sample .activity")) {
  plot(chart, sampleCounts, Date.UTC(2026, 11, 15));
}

const explain = element("explain");
if (explain) {
  explain.addEventListener("click", () => {
    const formula = element("formula");
    if (!formula) return;
    formula.hidden = !formula.hidden;
    explain.setAttribute("aria-expanded", !formula.hidden);
  });
}

async function initHomeAuth() {
  const link = element("header-github-auth");
  const label = element("header-github-label");
  if (!link) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  try {
    const response = await fetch("/auth/session", {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      headers: { "X-RepoScope": "1" },
      signal: AbortSignal.timeout(5000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) return;
    if (data.login) {
      if (link.dataset) link.dataset.connected = "true";
      if (label) label.textContent = "@" + data.login;
      link.href = "/analyzer";
      link.title = "Вход синхронизирован · @" + data.login;
    } else if (data.enabled) {
      if (link.dataset) delete link.dataset.connected;
      if (label) label.textContent = "Войти в GitHub";
      link.href = "/auth/github?mode=public";
      link.title = "Войти через GitHub — вход сохранится навсегда для сайта, приложения и расширения";
    } else {
      if (link.dataset) delete link.dataset.connected;
      link.href = "/analyzer";
      link.title = "Открыть анализатор RepoScope";
    }
  } catch { /* Keep the default /analyzer link on offline or portable builds. */ }
}

void initHomeAuth();
