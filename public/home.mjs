import { plot } from "./chart.mjs";
import { initTheme } from "./theme.mjs";
import { initMotion } from "./motion.mjs";

initTheme();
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
