import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getLang, setLang, t, applyI18n, initI18n } from "../public/i18n.mjs";

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function createTextNode(value) {
  return { nodeType: 3, nodeValue: value };
}

function createElement({
  id = "",
  tagName = "DIV",
  textContent = "",
  placeholder = "",
  title = "",
  attrs = {},
  childNodes = null,
} = {}) {
  const attributes = new Map(Object.entries(attrs));
  const listeners = new Map();
  const el = {
    nodeType: 1,
    id,
    tagName: tagName.toUpperCase(),
    textContent,
    placeholder,
    title,
    dataset: {},
    childNodes: childNodes ? [...childNodes] : [],
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get("click") || []) fn({ type: "click", target: el });
    },
    querySelectorAll() {
      return [];
    },
  };
  return el;
}

function createMockRoot({ elements = [], selectors = {}, title = "Анализатор репозиториев GitHub — RepoScope" } = {}) {
  const byId = new Map();
  for (const el of elements) {
    if (el.id) byId.set(el.id, el);
  }
  const documentElement = { lang: "ru", dataset: {} };
  const root = {
    documentElement,
    title,
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(selector) {
      if (selector.startsWith("#") && !selector.includes(" ")) {
        return byId.get(selector.slice(1)) || null;
      }
      return (selectors[selector] || [])[0] || null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-i18n]") {
        return elements.filter(el => el.getAttribute("data-i18n") !== null);
      }
      if (selector === "[data-i18n-placeholder]") {
        return elements.filter(el => el.getAttribute("data-i18n-placeholder") !== null);
      }
      if (selector === "[data-i18n-title]") {
        return elements.filter(el => el.getAttribute("data-i18n-title") !== null);
      }
      if (selector === "[data-i18n-aria]") {
        return elements.filter(el => el.getAttribute("data-i18n-aria") !== null);
      }
      return selectors[selector] || [];
    },
  };
  return root;
}

function withMockEnv(fn, { storage = createMockStorage(), windowEvents = [] } = {}) {
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const prevCustomEvent = globalThis.CustomEvent;

  globalThis.localStorage = storage;
  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  globalThis.window = {
    dispatchEvent(event) {
      windowEvents.push(event);
      return true;
    },
  };

  try {
    return fn({ storage, windowEvents });
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevCustomEvent === undefined) delete globalThis.CustomEvent;
    else globalThis.CustomEvent = prevCustomEvent;
  }
}

test("getLang defaults to 'ru' and handles empty, invalid, and throwing storage safely", () => {
  withMockEnv(() => {
    assert.equal(getLang(), "ru");
  });

  withMockEnv(() => {
    assert.equal(getLang(), "ru");
  }, { storage: createMockStorage({ reposcope_lang: "de" }) });

  withMockEnv(() => {
    assert.equal(getLang(), "en");
  }, { storage: createMockStorage({ reposcope_lang: "en" }) });

  const throwingStorage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  withMockEnv(() => {
    assert.equal(getLang(), "ru");
    assert.equal(setLang("en", null), "en");
  }, { storage: throwingStorage });
});

test("setLang persists language, normalizes values, and dispatches reposcope:lang event", () => {
  withMockEnv(({ storage, windowEvents }) => {
    const root = createMockRoot();
    assert.equal(setLang("en", root), "en");
    assert.equal(storage.getItem("reposcope_lang"), "en");
    assert.equal(getLang(), "en");
    assert.equal(root.documentElement.lang, "en");
    assert.equal(windowEvents.length, 1);
    assert.equal(windowEvents[0].type, "reposcope:lang");
    assert.deepEqual(windowEvents[0].detail, { lang: "en" });

    assert.equal(setLang("unknown-locale", root), "ru");
    assert.equal(storage.getItem("reposcope_lang"), "ru");
    assert.equal(getLang(), "ru");
    assert.equal(root.documentElement.lang, "ru");
    assert.equal(windowEvents.length, 2);
    assert.deepEqual(windowEvents[1].detail, { lang: "ru" });
  });
});

test("t() resolves keys, interpolates {vars}, handles zero values, and falls back cleanly", () => {
  withMockEnv(() => {
    assert.equal(t("analyzer.run", {}, "ru"), "Анализировать");
    assert.equal(t("analyzer.run", {}, "en"), "Analyze");

    assert.equal(t("report.scoreSummary", { score: 95, max: 100 }, "ru"), "95 из 100 баллов");
    assert.equal(t("report.scoreSummary", { score: 95, max: 100 }, "en"), "95 of 100 points");
    assert.equal(t("common.itemsCount", { count: 0 }, "en"), "Found: 0");
    assert.equal(t("report.repoChecked", { repo: "vitejs/vite" }, "en"), "Checked repository vitejs/vite");

    // Unprovided placeholders stay intact instead of rendering "undefined"
    assert.equal(t("common.error", {}, "en"), "Error: {message}");

    // Unknown key falls back to key itself
    assert.equal(t("nonexistent.key", {}, "en"), "nonexistent.key");
  });
});

test("applyI18n translates [data-i18n*] attributes and restores original Russian text on toggle", () => {
  withMockEnv(() => {
    const labelEl = createElement({
      textContent: "Скачать приложение",
      attrs: { "data-i18n": "nav.downloadApp" },
    });
    const inputEl = createElement({
      tagName: "INPUT",
      placeholder: "Поиск по истории…",
      attrs: { "data-i18n-placeholder": "history.searchPlaceholder" },
    });
    const titleEl = createElement({
      title: "Переключить тему",
      attrs: { "data-i18n-title": "header.themeToggle" },
    });
    const ariaEl = createElement({
      attrs: { "data-i18n-aria": "ai.closeAria", "aria-label": "Закрыть окно разбора" },
    });
    const root = createMockRoot({ elements: [labelEl, inputEl, titleEl, ariaEl] });

    // Initial RU pass must not mutate existing Russian strings
    applyI18n(root, "ru");
    assert.equal(labelEl.textContent, "Скачать приложение");
    assert.equal(labelEl.dataset.i18nOrig, undefined);
    assert.equal(inputEl.placeholder, "Поиск по истории…");

    // Switch to EN
    applyI18n(root, "en");
    assert.equal(labelEl.textContent, "Download App");
    assert.equal(labelEl.dataset.i18nOrig, "Скачать приложение");
    assert.equal(inputEl.placeholder, "Search history…");
    assert.equal(titleEl.title, "Toggle theme");
    assert.equal(ariaEl.getAttribute("aria-label"), "Close review dialog");

    // Switch back to RU restores exact originals
    applyI18n(root, "ru");
    assert.equal(labelEl.textContent, "Скачать приложение");
    assert.equal(inputEl.placeholder, "Поиск по истории…");
    assert.equal(titleEl.title, "Переключить тему");
    assert.equal(ariaEl.getAttribute("aria-label"), "Закрыть окно разбора");
  });
});

test("applyI18n translates known element IDs, preserves child SVGs/spans, and restores exact Russian", () => {
  withMockEnv(() => {
    const svgChild = createElement({ tagName: "SVG" });
    const runTextNode = createTextNode("Анализировать");
    const runBtn = createElement({
      id: "run",
      tagName: "BUTTON",
      childNodes: [runTextNode, svgChild],
    });

    const ghSpan = createElement({ tagName: "SPAN", textContent: "Войти через GitHub" });
    const publicLogin = createElement({
      id: "public-login",
      tagName: "A",
      childNodes: [createElement({ tagName: "SVG" }), ghSpan],
    });

    const heading = createElement({ id: "heading", tagName: "H1", textContent: "Анализатор репозиториев GitHub" });
    const headerGithubLabel = createElement({ id: "header-github-label", tagName: "SPAN", textContent: "Войти в GitHub" });
    const signalsHeading = createElement({ id: "signals-heading", tagName: "H3", textContent: "Инженерные сигналы" });
    const contributorsHeading = createElement({ id: "contributors-heading", tagName: "H3", textContent: "Участники" });
    const languagesHeading = createElement({ id: "languages-heading", tagName: "H3", textContent: "Языки" });
    const releasesHeading = createElement({ id: "releases-heading", tagName: "H3", textContent: "Последние релизы" });
    const healthHeading = createElement({ id: "health-heading", tagName: "H3", textContent: "Оценка проекта" });
    const criteriaHeading = createElement({ id: "criteria-heading", tagName: "H3", textContent: "Конструктор критериев" });
    const aiOpen = createElement({ id: "ai-open", tagName: "BUTTON", textContent: "Разбор кода с ИИ" });
    const historyHeading = createElement({ id: "history-heading", tagName: "H3", textContent: "История" });
    const compareHeading = createElement({ id: "compare-heading", tagName: "H3", textContent: "Сравнение" });
    const privacyHeading = createElement({ id: "privacy-heading", tagName: "H2", textContent: "Конфиденциальность" });
    const repoInput = createElement({ id: "repository", tagName: "INPUT", placeholder: "Ссылка, owner/repo или логин" });
    const langToggle = createElement({ id: "lang-toggle", tagName: "BUTTON", textContent: "EN" });

    const privateTextNode = createTextNode(" Приватный репозиторий");
    const privateToggle = createElement({
      tagName: "LABEL",
      childNodes: [createElement({ id: "private-mode", tagName: "INPUT" }), privateTextNode],
    });
    const commitsHeading = createElement({ tagName: "H3", textContent: "Коммиты" });
    const navHome = createElement({ tagName: "A", textContent: "Главная" });
    const navAnalyzer = createElement({ tagName: "A", textContent: "Анализатор" });

    const root = createMockRoot({
      elements: [
        heading, runBtn, publicLogin, headerGithubLabel, signalsHeading,
        contributorsHeading, languagesHeading, releasesHeading, healthHeading,
        criteriaHeading, aiOpen, historyHeading, compareHeading, privacyHeading,
        repoInput, langToggle,
      ],
      selectors: {
        ".private-toggle": [privateToggle],
        ".activity .chart-top h3": [commitsHeading],
        '.masthead nav a[href="/"]': [navHome],
        '.masthead nav a[href="/analyzer"]': [navAnalyzer],
      },
      title: "Анализатор репозиториев GitHub — RepoScope",
    });

    // Switch to English
    applyI18n(root, "en");
    assert.equal(root.documentElement.lang, "en");
    assert.equal(root.title, "GitHub Repository Analyzer — RepoScope");
    assert.equal(heading.textContent, "GitHub Repository Analyzer");
    assert.equal(runTextNode.nodeValue, "Analyze");
    assert.equal(runBtn.childNodes.length, 2); // SVG preserved
    assert.equal(ghSpan.textContent, "Sign in with GitHub");
    assert.equal(headerGithubLabel.textContent, "Sign in with GitHub");
    assert.equal(signalsHeading.textContent, "Engineering Signals");
    assert.equal(contributorsHeading.textContent, "Contributors");
    assert.equal(languagesHeading.textContent, "Languages");
    assert.equal(releasesHeading.textContent, "Latest Releases");
    assert.equal(healthHeading.textContent, "Health Score");
    assert.equal(criteriaHeading.textContent, "Scoring Criteria");
    assert.equal(aiOpen.textContent, "AI Code Review");
    assert.equal(historyHeading.textContent, "History");
    assert.equal(compareHeading.textContent, "Compare");
    assert.equal(privacyHeading.textContent, "Privacy");
    assert.equal(repoInput.placeholder, "URL, owner/repo, or username");
    assert.equal(privateTextNode.nodeValue, " Private repository");
    assert.equal(commitsHeading.textContent, "Commits");
    assert.equal(navHome.textContent, "Home");
    assert.equal(navAnalyzer.textContent, "Analyzer");
    assert.equal(langToggle.textContent, "RU");
    assert.equal(langToggle.dataset.lang, "en");
    assert.equal(langToggle.getAttribute("aria-pressed"), "true");

    // Switch back to Russian restores EVERY original string byte-for-byte
    applyI18n(root, "ru");
    assert.equal(root.documentElement.lang, "ru");
    assert.equal(root.title, "Анализатор репозиториев GitHub — RepoScope");
    assert.equal(heading.textContent, "Анализатор репозиториев GitHub");
    assert.equal(runTextNode.nodeValue, "Анализировать");
    assert.equal(ghSpan.textContent, "Войти через GitHub");
    assert.equal(headerGithubLabel.textContent, "Войти в GitHub");
    assert.equal(signalsHeading.textContent, "Инженерные сигналы");
    assert.equal(contributorsHeading.textContent, "Участники");
    assert.equal(languagesHeading.textContent, "Языки");
    assert.equal(releasesHeading.textContent, "Последние релизы");
    assert.equal(healthHeading.textContent, "Оценка проекта");
    assert.equal(criteriaHeading.textContent, "Конструктор критериев");
    assert.equal(aiOpen.textContent, "Разбор кода с ИИ");
    assert.equal(historyHeading.textContent, "История");
    assert.equal(compareHeading.textContent, "Сравнение");
    assert.equal(privacyHeading.textContent, "Конфиденциальность");
    assert.equal(repoInput.placeholder, "Ссылка, owner/repo или логин");
    assert.equal(privateTextNode.nodeValue, " Приватный репозиторий");
    assert.equal(commitsHeading.textContent, "Коммиты");
    assert.equal(navHome.textContent, "Главная");
    assert.equal(navAnalyzer.textContent, "Анализатор");
    assert.equal(langToggle.textContent, "EN");
    assert.equal(langToggle.dataset.lang, "ru");
    assert.equal(langToggle.getAttribute("aria-pressed"), "false");
  });
});

test("applyI18n distinguishes home vs analyzer #heading and preserves signed-in @username", () => {
  withMockEnv(() => {
    const homeHeading = createElement({
      id: "heading",
      tagName: "H1",
      textContent: "Проверка репозиториев GitHub до добавления в проект",
    });
    const signedInLabel = createElement({
      id: "header-github-label",
      tagName: "SPAN",
      textContent: "@octocat",
    });
    const root = createMockRoot({
      elements: [homeHeading, signedInLabel],
      title: "RepoScope — диагностика репозиториев GitHub",
    });

    applyI18n(root, "en");
    assert.equal(homeHeading.textContent, "Check GitHub repositories before adding them to your project");
    assert.equal(root.title, "RepoScope — GitHub Repository Diagnostics");
    assert.equal(signedInLabel.textContent, "@octocat");

    applyI18n(root, "ru");
    assert.equal(homeHeading.textContent, "Проверка репозиториев GitHub до добавления в проект");
    assert.equal(root.title, "RepoScope — диагностика репозиториев GitHub");
    assert.equal(signedInLabel.textContent, "@octocat");
  });
});

test("initI18n binds #lang-toggle click once, applies saved lang, and returns API", () => {
  withMockEnv(({ storage }) => {
    const heading = createElement({ id: "heading", tagName: "H1", textContent: "Анализатор репозиториев GitHub" });
    const toggle = createElement({ id: "lang-toggle", tagName: "BUTTON", textContent: "" });
    const root = createMockRoot({ elements: [heading, toggle] });

    const api = initI18n(root);
    assert.equal(typeof api.getLang, "function");
    assert.equal(typeof api.setLang, "function");
    assert.equal(typeof api.t, "function");
    assert.equal(typeof api.applyI18n, "function");

    // Initial RU load: heading untouched, toggle shows "EN"
    assert.equal(heading.textContent, "Анализатор репозиториев GitHub");
    assert.equal(heading.dataset.i18nOrig, undefined);
    assert.equal(toggle.textContent, "EN");
    assert.equal(toggle.dataset.lang, "ru");

    // Calling initI18n a second time must not double-bind click
    initI18n(root);

    // First click switches RU -> EN
    toggle.click();
    assert.equal(getLang(), "en");
    assert.equal(storage.getItem("reposcope_lang"), "en");
    assert.equal(heading.textContent, "GitHub Repository Analyzer");
    assert.equal(toggle.textContent, "RU");
    assert.equal(toggle.dataset.lang, "en");

    // Second click switches EN -> RU
    toggle.click();
    assert.equal(getLang(), "ru");
    assert.equal(storage.getItem("reposcope_lang"), "ru");
    assert.equal(heading.textContent, "Анализатор репозиториев GitHub");
    assert.equal(toggle.textContent, "EN");
    assert.equal(toggle.dataset.lang, "ru");
  });

  // Saved "en" in localStorage applies immediately on initI18n
  withMockEnv(() => {
    const signalsHeading = createElement({ id: "signals-heading", tagName: "H3", textContent: "Инженерные сигналы" });
    const toggle = createElement({ id: "lang-toggle", tagName: "BUTTON", textContent: "" });
    const root = createMockRoot({ elements: [signalsHeading, toggle] });

    initI18n(root);
    assert.equal(signalsHeading.textContent, "Engineering Signals");
    assert.equal(toggle.textContent, "RU");
    assert.equal(toggle.dataset.lang, "en");
  }, { storage: createMockStorage({ reposcope_lang: "en" }) });
});

test("public/i18n.mjs obeys portable bundle constraints (zero imports, i18n_-prefixed privates)", () => {
  const src = readFileSync(new URL("../public/i18n.mjs", import.meta.url), "utf8");
  assert.equal(/^\s*import\s+/m.test(src), false, "public/i18n.mjs must have zero import statements");

  const topLevelDecls = [...src.matchAll(/^(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1]);
  assert.ok(topLevelDecls.length > 0);
  for (const name of topLevelDecls) {
    assert.ok(name.startsWith("i18n_"), `Module-private identifier "${name}" must be prefixed with i18n_`);
  }
});
