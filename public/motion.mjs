// RepoScope Motion & Micro-Interaction Controller
// Self-contained ES module: zero imports, all internal identifiers prefixed with motion_,
// DOM-safe text/class updates only, and degrades cleanly in mock DOM / reduced-motion environments.

let motion_initialized = false;
let motion_observer = null;
let motion_resultObserver = null;
let motion_bodyObserver = null;
let motion_reducedQuery = null;
let motion_scoreRaf = 0;
let motion_activeScore = null;
let motion_fallbackTimer = 0;
let motion_scrollRaf = 0;
let motion_ioFired = false;
let motion_lastAnimateTime = 0;
const motion_pendingReveal = new Set();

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
  try {
    if (typeof document !== "undefined" && document.body?.classList?.contains?.("still")) {
      return true;
    }
  } catch { /* Ignore missing body/classList in mock environments. */ }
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

function motion_markRevealDone(el) {
  el?.classList?.add?.("reveal-done");
}

function motion_revealElement(el, immediate = false) {
  if (!el || !el.classList) return;
  motion_pendingReveal.delete(el);
  el.classList.add("is-visible");
  motion_observer?.unobserve?.(el);

  if (immediate) {
    motion_markRevealDone(el);
    return;
  }

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    motion_markRevealDone(el);
  };
  el.addEventListener?.("transitionend", event => {
    if (event.target === el) finish();
  }, { once: true });
  if (typeof setTimeout === "function") {
    setTimeout(finish, 950);
  }
}

function motion_revealAll() {
  for (const el of Array.from(motion_pendingReveal)) {
    motion_revealElement(el, true);
  }
  motion_pendingReveal.clear();
  if (typeof document !== "undefined") {
    document.documentElement?.classList?.remove?.("motion-ready");
  }
  motion_observer?.disconnect?.();
  motion_observer = null;
  if (motion_fallbackTimer && typeof clearTimeout === "function") {
    clearTimeout(motion_fallbackTimer);
    motion_fallbackTimer = 0;
  }
  motion_cancelScoreAnimation(true);
}

function motion_viewportHeight() {
  if (typeof window !== "undefined" && Number.isFinite(window.innerHeight) && window.innerHeight > 0) {
    return window.innerHeight;
  }
  if (typeof document !== "undefined" && Number.isFinite(document.documentElement?.clientHeight)) {
    return document.documentElement.clientHeight;
  }
  return 0;
}

function motion_isInOrAboveViewport(el) {
  if (typeof el?.getBoundingClientRect !== "function") return true;
  const vh = motion_viewportHeight();
  if (!vh) return true;
  const rect = el.getBoundingClientRect();
  return rect.top < vh * 0.96 || rect.bottom <= 0;
}

function motion_isExcludedRevealTarget(el) {
  if (!el || !el.classList || el.hidden) return true;
  const id = el.id || "";
  if (id === "analysis" || id === "result" || id === "report-skeleton" || id === "ai-panel" || id === "chat-panel") {
    return true;
  }
  if (el.classList.contains("intro")) return true;
  if (typeof el.closest === "function") {
    if (el.closest("#result, #report-skeleton, #ai-panel, #chat-panel, header.masthead")) {
      return true;
    }
  }
  return false;
}

function motion_tagRevealTargets() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
    return [];
  }
  const selectors = [
    "section",
    ".sample",
    ".platform",
    ".project-links a",
    ".questions details",
    ".comparison",
    ".runs",
  ];
  const seen = new Set();
  const targets = [];

  for (const selector of selectors) {
    let nodes;
    try {
      nodes = document.querySelectorAll(selector);
    } catch {
      continue;
    }
    if (!nodes) continue;
    for (const el of nodes) {
      if (seen.has(el) || motion_isExcludedRevealTarget(el)) continue;
      seen.add(el);
      targets.push(el);
    }
  }

  const staggerGroups = [".platforms .platform", ".project-links a", ".questions details"];
  for (const groupSelector of staggerGroups) {
    let items;
    try {
      items = document.querySelectorAll(groupSelector);
    } catch {
      continue;
    }
    if (!items) continue;
    const countsByParent = new WeakMap();
    for (const item of items) {
      if (!seen.has(item) || !item.classList) continue;
      const parent = item.parentElement || document.body;
      const idx = (countsByParent.get(parent) ?? 0);
      countsByParent.set(parent, idx + 1);
      const step = Math.min(idx + 1, 4);
      item.classList.add("reveal-d" + step);
    }
  }

  for (const el of targets) {
    el.classList.add("reveal");
    if (el.classList.contains("comparison") || el.classList.contains("runs")) {
      el.classList.add("reveal-d2");
    }
  }

  return targets;
}

function motion_sweepVisibleOnScroll() {
  motion_scrollRaf = 0;
  if (!motion_pendingReveal.size) return;
  if (motion_isReduced()) {
    motion_revealAll();
    return;
  }
  for (const el of Array.from(motion_pendingReveal)) {
    if (motion_isInOrAboveViewport(el)) {
      motion_revealElement(el, false);
    }
  }
}

function motion_onScroll() {
  if (motion_scrollRaf || !motion_pendingReveal.size) return;
  if (typeof requestAnimationFrame === "function") {
    motion_scrollRaf = requestAnimationFrame(motion_sweepVisibleOnScroll);
  } else {
    motion_sweepVisibleOnScroll();
  }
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

  // Preserve non-numeric placeholders like "—" untouched.
  if (!/^\d+$/.test(rawText)) return;

  const target = Number(rawText);
  if (!Number.isFinite(target)) return;

  if (motion_isReduced() || target <= 0 || typeof requestAnimationFrame !== "function") {
    scoreEl.textContent = String(target);
    if (ringEl?.style?.setProperty) ringEl.style.setProperty("--score", target + "%");
    return;
  }

  const duration = 550;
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
  const cardSelectors = [".repo-header", ".metric", "#metrics > div", "#checks", ".report-panel", ".panel"];
  if (typeof targetRoot.querySelectorAll === "function") {
    for (const selector of cardSelectors) {
      let matches;
      try {
        matches = targetRoot.querySelectorAll(selector);
      } catch {
        continue;
      }
      if (!matches) continue;
      for (const node of matches) {
        if (node && node.classList && !node.hidden) cardSet.add(node);
      }
    }
  }
  const cards = Array.from(cardSet);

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

  targetRoot.classList?.remove?.("motion-report-in");
  for (const card of cards) card.classList.remove("motion-card-in");
  for (const bar of bars) bar.classList.remove("motion-bar-in");

  // Single reflow so re-analyzing another repository cleanly replays CSS entrances.
  if (typeof targetRoot.offsetWidth === "number") {
    void targetRoot.offsetWidth;
  }

  targetRoot.classList?.add?.("motion-report-in");
  cards.forEach((card, index) => {
    card.style?.setProperty?.("--motion-stagger", Math.min(index * 45, 360) + "ms");
    card.classList.add("motion-card-in");
  });
  bars.forEach((bar, index) => {
    bar.style?.setProperty?.("--bar-delay", Math.min(100 + index * 55, 500) + "ms");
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

  // Watch report rendering so analyzer reports animate smoothly even without explicit calls.
  motion_observeResult();

  // Watch reduced-motion preference & body.still pause toggle.
  try {
    if (typeof matchMedia === "function") {
      motion_reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
      motion_reducedQuery?.addEventListener?.("change", () => {
        if (motion_isReduced()) motion_revealAll();
      });
    }
  } catch { /* Ignore unsupported matchMedia listener. */ }

  if (typeof MutationObserver === "function" && document.body) {
    try {
      motion_bodyObserver = new MutationObserver(() => {
        if (motion_isReduced()) motion_revealAll();
      });
      motion_bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    } catch {
      motion_bodyObserver = null;
    }
  }

  // Progressive enhancement: only enable scroll-reveal when IntersectionObserver exists and motion is allowed.
  if (typeof IntersectionObserver !== "function" || !document.documentElement?.classList || motion_isReduced()) {
    return;
  }

  const targets = motion_tagRevealTargets();
  if (!targets.length) return;

  document.documentElement.classList.add("motion-ready");

  motion_observer = new IntersectionObserver(entries => {
    motion_ioFired = true;
    for (const entry of entries) {
      if (entry.isIntersecting || (entry.boundingClientRect && entry.boundingClientRect.top < 0)) {
        motion_revealElement(entry.target, false);
      }
    }
  }, {
    rootMargin: "0px 0px -6% 0px",
    threshold: 0.08,
  });

  for (const el of targets) {
    if (motion_isInOrAboveViewport(el)) {
      motion_revealElement(el, true);
    } else {
      motion_pendingReveal.add(el);
      motion_observer.observe(el);
    }
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("scroll", motion_onScroll, { passive: true });
    const scrollContainer = document.getElementById?.("page-scroll");
    scrollContainer?.addEventListener?.("scroll", motion_onScroll, { passive: true });
  }

  // Safety fallback so nothing can ever stay invisible if an observer stalls.
  if (typeof setTimeout === "function") {
    motion_fallbackTimer = setTimeout(() => {
      motion_fallbackTimer = 0;
      if (!motion_ioFired) {
        motion_revealAll();
        return;
      }
      motion_sweepVisibleOnScroll();
    }, 1800);
  }
}
