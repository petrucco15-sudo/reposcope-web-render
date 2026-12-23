const THEME_STORAGE_KEY = "reposcope.theme";
const THEME_COLOR_LIGHT = "#fafafa";
const THEME_COLOR_DARK = "#141415";

let themeInitialized = false;
let themeBoundToggle = null;
let themeSwitchTimer = 0;
let themeActiveTransition = null;

function themeReadSaved() {
  try {
    const value = globalThis.localStorage?.getItem?.(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function themeWriteSaved(mode) {
  try {
    globalThis.localStorage?.setItem?.(THEME_STORAGE_KEY, mode);
  } catch { /* Private browsing or restricted storage */ }
}

function themePrefersLight() {
  try {
    return Boolean(globalThis.matchMedia?.("(prefers-color-scheme: light)")?.matches);
  } catch {
    return false;
  }
}

function themePrefersReducedMotion() {
  try {
    return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

function themeResolveMode() {
  return themeReadSaved() ?? (themePrefersLight() ? "light" : "dark");
}

function themeApply(mode, animate = false) {
  const resolved = mode === "light" ? "light" : "dark";
  if (typeof document === "undefined") return resolved;

  const root = document.documentElement;
  if (animate && root?.classList && !themePrefersReducedMotion()) {
    root.classList.add("theme-switching");
    if (themeSwitchTimer) clearTimeout(themeSwitchTimer);
    themeSwitchTimer = setTimeout(() => {
      root.classList.remove("theme-switching");
      themeSwitchTimer = 0;
    }, 240);
  }

  if (root?.dataset) {
    root.dataset.theme = resolved;
  }

  const meta = typeof document.querySelector === "function"
    ? document.querySelector('meta[name="theme-color"]')
    : null;
  if (meta && typeof meta.setAttribute === "function") {
    meta.setAttribute("content", resolved === "light" ? THEME_COLOR_LIGHT : THEME_COLOR_DARK);
  }

  const toggle = typeof document.getElementById === "function"
    ? document.getElementById("theme-toggle")
    : null;
  if (toggle) {
    const isLight = resolved === "light";
    const label = isLight ? "Переключить на тёмную тему" : "Переключить на светлую тему";
    toggle.setAttribute?.("aria-pressed", String(isLight));
    toggle.setAttribute?.("aria-label", label);
    toggle.title = isLight ? "Тёмная тема" : "Светлая тема";
  }

  return resolved;
}

function themeOriginFromEvent(event, toggle) {
  const vw = globalThis.innerWidth || 1280;
  const vh = globalThis.innerHeight || 720;
  let x = vw - 48;
  let y = 36;
  if (toggle && typeof toggle.getBoundingClientRect === "function") {
    const rect = toggle.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height / 2;
    }
  } else if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY) && (event.clientX > 0 || event.clientY > 0)) {
    x = event.clientX;
    y = event.clientY;
  }
  const radius = Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y));
  return { x, y, radius };
}

function themeSwitchTelegram(next, event, toggle) {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const paused = Boolean(document?.body?.classList?.contains?.("still"));
  if (!root || themePrefersReducedMotion() || paused) {
    themeApply(next, false);
    return;
  }
  const { x, y, radius } = themeOriginFromEvent(event, toggle);
  const toDark = next === "dark";

  if (typeof document.startViewTransition === "function") {
    if (themeActiveTransition?.skipTransition) {
      try { themeActiveTransition.skipTransition(); } catch {}
    }
    root.classList?.remove?.("theme-switching");
    root.classList?.add?.("theme-vt-active");
    if (toDark) root.classList?.add?.("theme-to-dark");
    else root.classList?.remove?.("theme-to-dark");

    const transition = document.startViewTransition(() => {
      themeApply(next, false);
    });
    themeActiveTransition = transition;
    transition.ready?.then?.(() => {
      const start = `circle(0px at ${x}px ${y}px)`;
      const end = `circle(${radius}px at ${x}px ${y}px)`;
      try {
        root.animate?.(
          { clipPath: toDark ? [end, start] : [start, end] },
          {
            duration: toDark ? 440 : 480,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            pseudoElement: toDark ? "::view-transition-old(root)" : "::view-transition-new(root)",
          }
        );
      } catch { /* Fallback to instant snapshot swap */ }
    }).catch?.(() => {});
    transition.finished?.finally?.(() => {
      if (themeActiveTransition === transition) themeActiveTransition = null;
      root.classList?.remove?.("theme-vt-active", "theme-to-dark");
    });
    return;
  }

  // Smooth 60fps fallback for browsers without View Transitions API
  if (typeof document.createElement === "function" && document.body?.append) {
    const overlay = document.createElement("div");
    overlay.className = "theme-ripple-fallback";
    overlay.setAttribute?.("aria-hidden", "true");
    document.body.append(overlay);
    themeApply(next, true);
    if (typeof overlay.animate === "function") {
      const anim = overlay.animate(
        [
          { clipPath: `circle(0px at ${x}px ${y}px)`, opacity: 0.42 },
          { clipPath: `circle(${radius}px at ${x}px ${y}px)`, opacity: 0 },
        ],
        { duration: 460, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
      );
      anim.onfinish = () => overlay.remove?.();
      anim.oncancel = () => overlay.remove?.();
    } else {
      setTimeout(() => overlay.remove?.(), 300);
    }
    return;
  }

  themeApply(next, true);
}

function themeBindToggle() {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const toggle = document.getElementById("theme-toggle");
  if (!toggle || toggle === themeBoundToggle || typeof toggle.addEventListener !== "function") return;
  themeBoundToggle = toggle;
  toggle.addEventListener("click", event => {
    const current = document.documentElement?.dataset?.theme === "light" ? "light" : "dark";
    const next = current === "light" ? "dark" : "light";
    themeWriteSaved(next);
    themeSwitchTelegram(next, event, toggle);
  });
}

export function initTheme() {
  const mode = themeApply(themeResolveMode(), false);
  themeBindToggle();

  if (themeInitialized) return mode;
  themeInitialized = true;

  if (typeof globalThis.window !== "undefined" && typeof globalThis.window.addEventListener === "function") {
    globalThis.window.addEventListener("storage", event => {
      if (event && event.key !== null && event.key !== THEME_STORAGE_KEY) return;
      const next = event?.newValue === "light" || event?.newValue === "dark"
        ? event.newValue
        : themeResolveMode();
      themeApply(next, true);
    });
  }

  try {
    const media = globalThis.matchMedia?.("(prefers-color-scheme: light)");
    media?.addEventListener?.("change", event => {
      if (themeReadSaved() !== null) return;
      themeApply(event?.matches ? "light" : "dark", true);
    });
  } catch { /* matchMedia unavailable in mock/non-browser environments */ }

  return mode;
}

if (typeof document !== "undefined") {
  initTheme();
  if (document.readyState === "loading" && typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", () => {
      initTheme();
    }, { once: true });
  }
}
