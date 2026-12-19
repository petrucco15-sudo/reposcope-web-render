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
const sampleCounts = [4,6,1,0,0,14,2,7,2,0,0,0,12,3,6,6,2,0,0,10,8];
for (const chart of document.querySelectorAll(".sample .activity")) {
  plot(chart, sampleCounts, Date.UTC(2026, 11, 15));
}
element("explain").addEventListener("click", () => {
  const formula = element("formula");
  formula.hidden = !formula.hidden;
  element("explain").setAttribute("aria-expanded", !formula.hidden);
});

const motion = element("motion");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
function setMotion(paused) {
  document.body.classList.toggle("still", paused);
  motion.title = paused ? "Включить анимацию" : "Приостановить анимацию";
  motion.setAttribute("aria-label", motion.title);
}
function initialMotion() {
  let paused = reduced.matches;
  try { paused ||= localStorage.getItem("reposcope.motion") === "paused"; } catch {}
  setMotion(paused);
  motion.hidden = reduced.matches;
}
initialMotion();
reduced.addEventListener("change", initialMotion);
motion.addEventListener("click", () => {
  const paused = !document.body.classList.contains("still");
  setMotion(paused);
  try { localStorage.setItem("reposcope.motion", paused ? "paused" : "running"); } catch {}
});

// Suspend decorative work while the hero or the document is out of view.
const sky = document.querySelector(".sky");
let inView = true;
function syncVisibility() {
  sky.classList.toggle("offscreen", document.hidden || !inView);
}
document.addEventListener("visibilitychange", syncVisibility);
if ("IntersectionObserver" in window) {
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    syncVisibility();
  }).observe(sky);
}
syncVisibility();
