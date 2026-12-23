// RepoScope Motion Controller
// Handles purposeful Health Score number tweening and subtle report entrance stagger (max 6 items).
// Zero scroll-hiding gimmicks; respects prefers-reduced-motion and degrades cleanly in mock DOMs.

let motion_initialized = false;
let motion_resultObserver = null;
let motion_scoreRaf = 0;
let motion_activeScore = null;
let motion_lastAnimateTime = 0;

function motion_now() {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function motion_isReduced() {
  try {
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)")?.matches) {
      return true;
    }
  } catch { /* Ignore unsupported matchMedia in mock environments. */ }
  return false;
}

function motion_cancelScoreAnimation(snapToFinal) {
  if (motion_scoreRaf && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(motion_scoreRaf);
  }
  motion_scoreRaf = 0;
  if (snapToFinal && motion_activeScore) {
    const { scoreEl, ringEl, target } = motion_activeScore;
    if (scoreEl) scoreEl.textContent = String(target);
    if (ringEl?.style?.setProperty) ringEl.style.setProperty("--score", target + "%");
  }
  motion_activeScore = null;
}

function motion_animateScore(root) {
  if (!root) return;
  const scoreEl = root.querySelector?.("#score-number")
    || (typeof document !== "undefined" ? document.getElementById?.("score-number") : null)
    || root.querySelector?.(".score-ring span");
  if (!scoreEl) return;

  const ringEl = root.querySelector?.("#score-ring")
    || (typeof document !== "undefined" ? document.getElementById?.("score-ring") : null)
    || root.querySelector?.(".score-ring");

  const rawText = String(scoreEl.textContent ?? "").trim();
  motion_cancelScoreAnimation(false);

  if (!/^\d+$/.test(rawText)) return;

  const target = Number(rawText);
  if (!Number.isFinite(target)) return;

  if (motion_isReduced() || target <= 0 || typeof requestAnimationFrame !== "function") {
    scoreEl.textContent = String(target);
    if (ringEl?.style?.setProperty) ringEl.style.setProperty("--score", target + "%");
    return;
  }

  const duration = 420;
  let start = null;
  motion_activeScore = { scoreEl, ringEl, target };

  scoreEl.textContent = "0";
  if (ringEl?.style?.setProperty) ringEl.style.setProperty("--score", "0%");

  const step = timestamp => {
    if (!motion_activeScore || motion_activeScore.scoreEl !== scoreEl) return;
    if (motion_isReduced()) {
      motion_cancelScoreAnimation(true);
      return;
    }
    const now = Number.isFinite(timestamp) ? timestamp : motion_now();
    if (start === null) start = now;
    const progress = Math.max(0, Math.min(1, (now - start) / duration));
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(target * eased);
    scoreEl.textContent = String(current);
    if (ringEl?.style?.setProperty) {
      ringEl.style.setProperty("--score", (target * eased).toFixed(2) + "%");
    }
    if (progress < 1) {
      motion_scoreRaf = requestAnimationFrame(step);
    } else {
      scoreEl.textContent = String(target);
      if (ringEl?.style?.setProperty) ringEl.style.setProperty("--score", target + "%");
      motion_scoreRaf = 0;
      motion_activeScore = null;
    }
  };

  motion_scoreRaf = requestAnimationFrame(step);
}

function motion_runReportAnimation(root, fromObserver = false) {
  const targetRoot = root || (typeof document !== "undefined" ? document.getElementById?.("result") : null);
  if (!targetRoot || targetRoot.hidden) return;

  const now = motion_now();
  if (fromObserver && now - motion_lastAnimateTime < 140) return;
  motion_lastAnimateTime = now;

  if (motion_isReduced()) {
    motion_animateScore(targetRoot);
    return;
  }

  const cardSet = new Set();
  if (typeof targetRoot.querySelectorAll === "function") {
    for (const selector of [".repo-header", "#checks", ".panel"]) {
      let matches;
      try { matches = targetRoot.querySelectorAll(selector); } catch { continue; }
      if (!matches) continue;
      for (const node of matches) {
        if (node && node.classList && !node.hidden) cardSet.add(node);
      }
    }
  }
  const cards = Array.from(cardSet).slice(0, 6);

  const barSet = new Set();
  if (typeof targetRoot.querySelectorAll === "function") {
    try {
      const bars = targetRoot.querySelectorAll(".score-bar-fill, .criterion-bar > span, .breakdown-bar > span, .score-bar > span, [data-bar]");
      for (const bar of bars) {
        if (bar && bar.classList) barSet.add(bar);
      }
    } catch { /* Ignore unsupported selectors in mock DOM. */ }
  }
  const bars = Array.from(barSet);

  for (const card of cards) card.classList.remove("motion-card-in");
  for (const bar of bars) bar.classList.remove("motion-bar-in");

  if (typeof targetRoot.offsetWidth === "number") {
    void targetRoot.offsetWidth;
  }

  cards.forEach((card, index) => {
    card.style?.setProperty?.("--motion-stagger", (index * 45) + "ms");
    card.classList.add("motion-card-in");
  });
  bars.forEach((bar, index) => {
    bar.style?.setProperty?.("--bar-delay", Math.min(60 + index * 40, 260) + "ms");
    bar.classList.add("motion-bar-in");
  });

  motion_animateScore(targetRoot);
}

function motion_observeResult() {
  if (typeof MutationObserver !== "function" || typeof document === "undefined") return;
  const resultEl = document.getElementById?.("result");
  if (!resultEl) return;

  let lastTitle = "";
  const titleEl = document.getElementById?.("repo-title");

  motion_resultObserver = new MutationObserver(() => {
    if (resultEl.hidden) {
      lastTitle = "";
      motion_cancelScoreAnimation(false);
      return;
    }
    const nextTitle = String(titleEl?.textContent ?? "").trim();
    if (nextTitle && nextTitle !== lastTitle) {
      lastTitle = nextTitle;
      motion_runReportAnimation(resultEl, true);
    } else if (!titleEl) {
      motion_runReportAnimation(resultEl, true);
    }
  });

  try {
    motion_resultObserver.observe(resultEl, { attributes: true, attributeFilter: ["hidden"] });
    if (titleEl) {
      motion_resultObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }
  } catch {
    motion_resultObserver = null;
  }
}

export function animateReport(root) {
  motion_runReportAnimation(root, false);
}

export function initMotion() {
  if (motion_initialized) return;
  motion_initialized = true;
  if (typeof document === "undefined") return;
  motion_observeResult();
}
