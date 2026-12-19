const THEME_STORAGE_KEY = "reposcope.theme";
const THEME_COLOR_LIGHT = "#f5f8fc";
const THEME_COLOR_DARK = "#080c12";

let themeInitialized = false;
let themeBoundToggle = null;
let themeSwitchTimer = 0;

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

function themeBindToggle() {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const toggle = document.getElementById("theme-toggle");
  if (!toggle || toggle === themeBoundToggle || typeof toggle.addEventListener !== "function") return;
  themeBoundToggle = toggle;
  toggle.addEventListener("click", () => {
    const current = document.documentElement?.dataset?.theme === "light" ? "light" : "dark";
    const next = current === "light" ? "dark" : "light";
    themeWriteSaved(next);
    themeApply(next, true);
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
