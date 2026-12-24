import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildBadgeSnippets,
  renderBadgeEmbed,
  computeScoreTrend,
  renderScoreTrend,
  initRuntimeGuard,
} from "../public/extras.mjs";

// Minimal mock DOM without classList (matches tests/report.test.mjs conventions).
class MockElem {
  constructor(tag, ns = null) {
    this.tag = tag;
    this.ns = ns;
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.nodes = [];
    this.textContent = "";
    this.hidden = false;
    this.className = "";
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    this[name] = String(value);
  }
  append(...nodes) {
    this.nodes.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.nodes = [...nodes];
  }
  addEventListener(type, cb) {
    this.listeners[type] = cb;
  }
  click() {
    this.listeners.click?.();
  }
}

function collectNodes(root, predicate, out = []) {
  if (!root || typeof root !== "object") return out;
  if (predicate(root)) out.push(root);
  if (Array.isArray(root.nodes)) {
    for (const child of root.nodes) collectNodes(child, predicate, out);
  }
  return out;
}

function withMockEnv({ withNS = true, location = new URL("https://reposcope-5z6p.onrender.com/analyzer"), clipboard = null, onLine = true, withWindow = true } = {}, fn) {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const prevNav = globalThis.navigator;
  const prevWin = globalThis.window;

  const winListeners = new Map();
  const mockWin = withWindow ? {
    addEventListener(type, cb) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(cb);
    },
    removeEventListener(type, cb) {
      winListeners.get(type)?.delete(cb);
    },
    dispatch(type) {
      for (const cb of winListeners.get(type) ?? []) cb();
    },
  } : undefined;

  const mockDoc = {
    createElement: tag => new MockElem(tag),
  };
  if (withNS) {
    mockDoc.createElementNS = (ns, tag) => new MockElem(tag, ns);
  }

  globalThis.document = mockDoc;
  if (location === undefined) delete globalThis.location;
  else globalThis.location = location;

  Object.defineProperty(globalThis, "navigator", {
    value: { onLine, clipboard },
    configurable: true,
    writable: true,
  });

  if (mockWin === undefined) delete globalThis.window;
  else globalThis.window = mockWin;

  const restore = () => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevLoc === undefined) delete globalThis.location;
    else globalThis.location = prevLoc;
    Object.defineProperty(globalThis, "navigator", {
      value: prevNav,
      configurable: true,
      writable: true,
    });
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  };

  let asyncPending = false;
  try {
    const out = fn({ mockDoc, mockWin, winListeners });
    if (out && typeof out.finally === "function") {
      asyncPending = true;
      return out.finally(restore);
    }
    return out;
  } finally {
    if (!asyncPending) restore();
  }
}

test("buildBadgeSnippets builds valid snippets for standard and special-char repos", () => {
  const res = buildBadgeSnippets("vitejs/vite");
  assert.deepEqual(res, {
    svgUrl: "https://reposcope-5z6p.onrender.com/badge/vitejs/vite.svg",
    reportUrl: "https://reposcope-5z6p.onrender.com/analyzer?repo=vitejs%2Fvite",
    markdown: "[![RepoScope Health](https://reposcope-5z6p.onrender.com/badge/vitejs/vite.svg)](https://reposcope-5z6p.onrender.com/analyzer?repo=vitejs%2Fvite)",
    html: '<a href="https://reposcope-5z6p.onrender.com/analyzer?repo=vitejs%2Fvite"><img src="https://reposcope-5z6p.onrender.com/badge/vitejs/vite.svg" alt="RepoScope Health"></a>',
  });

  const special = buildBadgeSnippets("my_org.1/repo-name_2.js", "https://example.com/");
  assert.equal(special.svgUrl, "https://example.com/badge/my_org.1/repo-name_2.js.svg");
  assert.equal(special.reportUrl, "https://example.com/analyzer?repo=my_org.1%2Frepo-name_2.js");
  assert.match(special.markdown, /^\[!\[RepoScope Health\]\(https:\/\/example\.com\/badge\/my_org\.1\/repo-name_2\.js\.svg\)\]/);
  assert.match(special.html, /^<a href="https:\/\/example\.com\/analyzer\?repo=my_org\.1%2Frepo-name_2\.js">/);
});

test("buildBadgeSnippets rejects invalid repository identifiers", () => {
  const invalid = [
    null,
    undefined,
    "",
    123,
    "vitejs",
    "vitejs/vite/extra",
    "vitejs/vite?foo=bar",
    "vitejs/vite#hash",
    "vitejs/bad repo",
    "vitejs/<script>",
    "../secret",
    "owner/..",
    "a".repeat(40) + "/repo",
    "owner/" + "b".repeat(101),
  ];
  for (const input of invalid) {
    assert.equal(buildBadgeSnippets(input), null, "expected null for " + String(input));
  }
});

test("computeScoreTrend handles 0/1 points, trends, case-insensitive matching, invalid scores, and 12-point cap", () => {
  assert.deepEqual(computeScoreTrend([], "vitejs/vite"), {
    points: [], latest: null, previous: null, delta: null, direction: "none",
  });

  const single = computeScoreTrend([
    { name: "vitejs/vite", checkedAt: "2026-01-01T00:00:00Z", score: { total: 82 } },
  ], "vitejs/vite");
  assert.equal(single.points.length, 1);
  assert.equal(single.latest, 82);
  assert.equal(single.previous, null);
  assert.equal(single.delta, null);
  assert.equal(single.direction, "none");

  // Unsorted input, case-insensitive match, ignores null/NaN/out-of-range/other repos
  const up = computeScoreTrend([
    { name: "ViteJS/Vite", checkedAt: "2026-01-03T00:00:00Z", score: { total: 91 } },
    { name: "other/repo", checkedAt: "2026-01-02T00:00:00Z", score: { total: 40 } },
    { name: "vitejs/vite", checkedAt: "2026-01-02T00:00:00Z", score: { total: null } },
    { name: "vitejs/vite", checkedAt: "2026-01-02T01:00:00Z", score: { total: 120 } },
    { name: "vitejs/vite", checkedAt: "2026-01-02T02:00:00Z", score: { total: -5 } },
    { name: "vitejs/vite", checkedAt: "2026-01-01T00:00:00Z", score: { total: 78 } },
  ], "vitejs/vite");
  assert.deepEqual(up.points.map(p => p.total), [78, 91]);
  assert.equal(up.previous, 78);
  assert.equal(up.latest, 91);
  assert.equal(up.delta, 13);
  assert.equal(up.direction, "up");

  const down = computeScoreTrend([
    { name: "a/b", checkedAt: "2026-01-01T00:00:00Z", score: { total: 80 } },
    { name: "a/b", checkedAt: "2026-01-02T00:00:00Z", score: { total: 74 } },
  ], "A/B");
  assert.equal(down.delta, -6);
  assert.equal(down.direction, "down");

  const flat = computeScoreTrend([
    { name: "a/b", checkedAt: "2026-01-01T00:00:00Z", score: { total: 85 } },
    { name: "a/b", checkedAt: "2026-01-02T00:00:00Z", score: { total: 85 } },
  ], "a/b");
  assert.equal(flat.delta, 0);
  assert.equal(flat.direction, "flat");

  // Caps to last 12 chronological points
  const many = Array.from({ length: 16 }, (_, idx) => ({
    name: "cap/test",
    checkedAt: new Date(Date.UTC(2026, 0, idx + 1)).toISOString(),
    score: { total: 50 + idx },
  }));
  const capped = computeScoreTrend(many, "cap/test");
  assert.equal(capped.points.length, 12);
  assert.equal(capped.points[0].total, 54);
  assert.equal(capped.points[11].total, 65);
  assert.equal(capped.previous, 64);
  assert.equal(capped.latest, 65);
  assert.equal(capped.delta, 1);
  assert.equal(capped.direction, "up");
});

test("renderBadgeEmbed hides on private repos & file: protocol, renders preview + copy buttons on public repos", async () => {
  const copied = [];
  await withMockEnv({
    clipboard: {
      writeText(text) {
        copied.push(text);
        return Promise.resolve();
      },
    },
  }, async () => {
    const container = new MockElem("div");

    // Private report -> hidden
    renderBadgeEmbed(container, { privateMode: true, repository: { full_name: "org/secret" } });
    assert.equal(container.hidden, true);
    assert.equal(container.nodes.length, 0);

    // Public report -> visible with img, code, copy buttons
    const snippets = renderBadgeEmbed(container, {
      privateMode: false,
      repository: { full_name: "vitejs/vite", private: false },
    });
    assert.equal(container.hidden, false);
    assert.ok(container.className.includes("badge-embed"));
    assert.equal(snippets.svgUrl, "https://reposcope-5z6p.onrender.com/badge/vitejs/vite.svg");

    const imgs = collectNodes(container, n => n.tag === "img");
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].src, "/badge/vitejs/vite.svg");
    assert.equal(imgs[0].alt, "RepoScope Health badge");
    assert.equal(imgs[0].height, 20);
    assert.equal(imgs[0].attrs.height, "20");

    const codes = collectNodes(container, n => n.tag === "code");
    assert.equal(codes.length, 1);
    assert.equal(codes[0].textContent, snippets.markdown);

    const buttons = collectNodes(container, n => n.tag === "button");
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].textContent, "Копировать Markdown");
    assert.equal(buttons[1].textContent, "HTML");

    buttons[0].click();
    buttons[1].click();
    await Promise.resolve();
    assert.deepEqual(copied, [snippets.markdown, snippets.html]);
    assert.equal(buttons[0].textContent, "✓ Скопировано");
    assert.equal(buttons[0].dataset.copied, "true");
    assert.equal(buttons[1].textContent, "✓ Скопировано");
    assert.equal(buttons[1].dataset.copied, "true");
  });

  // file: protocol -> hidden
  withMockEnv({ location: new URL("file:///tmp/Analyzer.html") }, () => {
    const container = new MockElem("div");
    renderBadgeEmbed(container, { privateMode: false, repository: { full_name: "vitejs/vite" } });
    assert.equal(container.hidden, true);
    assert.equal(container.nodes.length, 0);
  });
});

test("renderScoreTrend hides when <2 points and renders SVG sparkline + semantic delta pill when >=2 points", () => {
  withMockEnv({ withNS: true }, () => {
    const container = new MockElem("div");

    renderScoreTrend(container, [
      { name: "vitejs/vite", checkedAt: "2026-01-01T00:00:00Z", score: { total: 78 } },
    ], "vitejs/vite");
    assert.equal(container.hidden, true);
    assert.equal(container.nodes.length, 0);

    // Upward trend
    renderScoreTrend(container, [
      { name: "vitejs/vite", checkedAt: "2026-01-01T00:00:00Z", score: { total: 78 } },
      { name: "vitejs/vite", checkedAt: "2026-01-02T00:00:00Z", score: { total: 91 } },
    ], "vitejs/vite");
    assert.equal(container.hidden, false);
    assert.equal(container.dataset.dir, "up");

    const svgs = collectNodes(container, n => n.tag === "svg");
    assert.equal(svgs.length, 1);
    assert.equal(svgs[0].ns, "http://www.w3.org/2000/svg");
    assert.equal(svgs[0].attrs.viewBox, "0 0 220 44");

    const polylines = collectNodes(container, n => n.tag === "polyline");
    assert.equal(polylines.length, 1);
    assert.equal(polylines[0].ns, "http://www.w3.org/2000/svg");
    assert.equal(polylines[0].attrs.points.split(" ").length, 2);

    const pills = collectNodes(container, n => n.className === "trend-delta");
    assert.equal(pills.length, 1);
    assert.equal(pills[0].dataset.dir, "up");
    assert.equal(pills[0].textContent, "78 → 91 (+13)");

    // Downward trend
    renderScoreTrend(container, [
      { name: "vitejs/vite", checkedAt: "2026-01-01T00:00:00Z", score: { total: 80 } },
      { name: "vitejs/vite", checkedAt: "2026-01-02T00:00:00Z", score: { total: 74 } },
    ], "vitejs/vite");
    const downPill = collectNodes(container, n => n.className === "trend-delta")[0];
    assert.equal(downPill.dataset.dir, "down");
    assert.equal(downPill.textContent, "80 → 74 (-6)");

    // Flat trend
    renderScoreTrend(container, [
      { name: "vitejs/vite", checkedAt: "2026-01-01T00:00:00Z", score: { total: 88 } },
      { name: "vitejs/vite", checkedAt: "2026-01-02T00:00:00Z", score: { total: 88 } },
    ], "vitejs/vite");
    const flatPill = collectNodes(container, n => n.className === "trend-delta")[0];
    assert.equal(flatPill.dataset.dir, "flat");
    assert.match(flatPill.textContent, /без изменений/);
  });

  // Fallback when document.createElementNS is unavailable (minimal mock DOM)
  withMockEnv({ withNS: false }, () => {
    const container = new MockElem("div");
    renderScoreTrend(container, [
      { name: "a/b", checkedAt: "2026-01-01T00:00:00Z", score: { total: 60 } },
      { name: "a/b", checkedAt: "2026-01-02T00:00:00Z", score: { total: 75 } },
    ], "a/b");
    assert.equal(container.hidden, false);
    assert.equal(collectNodes(container, n => n.tag === "polyline").length, 1);
  });
});

test("initRuntimeGuard toggles offline banner on window offline/online events and works without window", () => {
  withMockEnv({ withWindow: true, onLine: true }, ({ mockWin }) => {
    const banner = new MockElem("div");
    const guard = initRuntimeGuard({ bannerEl: banner });
    assert.equal(banner.hidden, true);

    mockWin.dispatch("offline");
    assert.equal(banner.hidden, false);
    assert.equal(
      banner.textContent,
      "Нет подключения к сети — анализ новых репозиториев недоступен, сохранённая история доступна локально."
    );

    mockWin.dispatch("online");
    assert.equal(banner.hidden, true);

    guard.destroy();
    mockWin.dispatch("offline");
    assert.equal(banner.hidden, true);
  });

  // Non-browser environment without window
  withMockEnv({ withWindow: false, onLine: false }, () => {
    const banner = new MockElem("div");
    const guard = initRuntimeGuard({ bannerEl: banner });
    assert.equal(banner.hidden, false);
    guard.update(false);
    assert.equal(banner.hidden, true);
    guard.destroy();
  });
});

test("static CSP, portable bundle, and CSS constraints on public/extras.mjs and public/extras.css", () => {
  const js = readFileSync(new URL("../public/extras.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /\binnerHTML\b/);
  assert.doesNotMatch(js, /\bouterHTML\b/);
  assert.doesNotMatch(js, /\beval\s*\(/);
  assert.doesNotMatch(js, /\bnew\s+Function\b/);
  assert.doesNotMatch(js, /\bclassList\b/);
  assert.doesNotMatch(js, /\bstyle\s*=/);

  // Verify single-line imports only (or zero imports)
  const importMatches = js.match(/^[ \t]*import\b/gm) ?? [];
  for (const line of js.split(/\r?\n/)) {
    if (/^[ \t]*import\b/.test(line)) {
      assert.match(line, /["'][^"']+["']\s*;?\s*$/, "import must be single-line: " + line);
    }
  }
  assert.equal(importMatches.length, 0);

  // Verify every top-level module-private helper/constant is prefixed with ext_
  for (const line of js.split(/\r?\n/)) {
    const m = /^(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m) {
      assert.match(m[1], /^ext_/, "module-private identifier must start with ext_: " + m[1]);
    }
  }

  // Verify CSS Unslop & GitHub Primer Dark/Light rules (zero gradients, blur, glow)
  const css = readFileSync(new URL("../public/extras.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /linear-gradient|radial-gradient|backdrop-filter|filter:\s*blur/i);
  for (const selector of [
    ".badge-embed",
    ".score-trend",
    ".trend-delta",
    ".lang-toggle",
    "#lang-toggle",
    ".offline-banner",
    ".legal-shell",
    ".legal-grid",
    ".legal-card",
    'html[data-theme="light"]',
    "@media (prefers-color-scheme: light)",
    "tabular-nums",
  ]) {
    assert.ok(css.includes(selector), "extras.css missing " + selector);
  }
});
