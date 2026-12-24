import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initAiPanel } from "../public/ai-panel.mjs";

const HTML_IDS = [...readFileSync(new URL("../public/analyzer.html", import.meta.url), "utf8").matchAll(/id="([^"]+)"/g)].map(m => m[1]);

function createMockEnv(t) {
  const store = new Map();
  class MockElem {
    constructor(tag) {
      this.tag = tag;
      this.listeners = {};
      this.style = { setProperty() {} };
      this.dataset = {};
      this.nodes = [];
      this.value = "";
      this.textContent = "";
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.offsetTop = 20;
      this.scrollTop = 0;
      this.scrollHeight = 100;
    }
    set id(val) {
      this._id = val;
      store.set(val, this);
    }
    get id() {
      return this._id;
    }
    get childElementCount() {
      return this.nodes.length;
    }
    get firstElementChild() {
      return this.nodes[0];
    }
    setAttribute(name, value) {
      this[name] = value;
    }
    querySelector(name) {
      return this[name] ??= new MockElem(name);
    }
    querySelectorAll() {
      return [];
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") n._parent = this;
      }
      this.nodes.push(...nodes);
    }
    remove() {
      if (!this._parent) return;
      const idx = this._parent.nodes.indexOf(this);
      if (idx >= 0) this._parent.nodes.splice(idx, 1);
    }
    replaceChildren(...nodes) {
      this.nodes = [...nodes];
    }
    addEventListener(type, cb) {
      this.listeners[type] = cb;
    }
    before(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object" && n._id) store.set(n._id, n);
      }
    }
    after(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object" && n._id) store.set(n._id, n);
      }
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      this.listeners.close?.();
    }
    focus() {}
    contains() {
      return false;
    }
    scrollIntoView() {}
    click() {
      this.onclick?.();
      this.listeners.click?.();
    }
  }

  for (const id of HTML_IDS) {
    const el = new MockElem("div");
    el.id = id;
  }

  const savedDoc = globalThis.document;
  const savedOption = globalThis.Option;
  const savedLocation = globalThis.location;
  const savedFetch = globalThis.fetch;

  t.after(() => {
    globalThis.document = savedDoc;
    globalThis.Option = savedOption;
    globalThis.location = savedLocation;
    globalThis.fetch = savedFetch;
  });

  globalThis.document = {
    createElement: tag => new MockElem(tag),
    getElementById: id => store.get(id),
    querySelectorAll: () => [],
    activeElement: null,
    body: new MockElem("body"),
  };
  globalThis.Option = function Option(label, value) {
    const el = new MockElem("option");
    el.textContent = label;
    el.value = value;
    return el;
  };
  globalThis.location = new URL("https://reposcope.test/analyzer");

  const element = id => store.get(id);
  const textNode = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  const status = (id, message, error = false) => {
    const node = element(id);
    node.textContent = message;
    node.dataset.error = error;
  };

  let currentReport = {
    privateMode: false,
    commitSha: "abc1234567890",
    repository: {
      full_name: "Owner/Demo",
      description: null,
      stargazers_count: 0,
      archived: false,
      has_issues: true,
    },
    languages: { JavaScript: 1200 },
    score: { total: 80, coverage: 100 },
    contributorCount: 3,
    ci: undefined,
    hasTests: true,
    issueCount: null,
    pullCount: 2,
    lastCommit: "",
    readme: "R".repeat(2500),
    sourceFiles: [{ path: "src/index.js", sha: "1".repeat(40), size: 32 }],
  };

  const panel = initAiPanel({
    element,
    textNode,
    status,
    getCurrentReport: () => currentReport,
    getAccount: () => ({ login: "tester" }),
    authRequest: async () => ({
      files: ["src/index.js"],
      snippets: [{ path: "src/index.js", startLine: 1, endLine: 2, text: "export const ok = true;\n" }],
    }),
    privateToggle: element("private-mode"),
    inputEl: element("repository"),
    renderConnections: () => {},
    showFree: () => {},
  });

  return {
    element,
    panel,
    getReport: () => currentReport,
    setReport: next => { currentReport = next; },
  };
}

test("client review cache hits on mode switch back with 0 extra POSTs and regenBtn bypasses cache", async t => {
  const { element, panel } = createMockEnv(t);
  let postCount = 0;
  const posted = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (url !== "/api/ai") throw new Error("unexpected url: " + url);
    if (opts.method === "POST") {
      postCount++;
      posted.push(JSON.parse(opts.body));
      return Response.json({
        answer: "Ответ ревью #" + postCount,
        analyzedFiles: [{ path: "src/index.js", startLine: 1, endLine: 2, partial: false }],
      });
    }
    return Response.json({
      enabled: true,
      models: [{ id: "gemma", label: "Gemma 4", provider: "Cloudflare", code: true }],
    });
  };

  await panel.loadAiStatus();
  element("ai-model").value = "gemma";
  element("question").value = "  Проверить   код  ";

  // First run hits the server.
  await element("ai-form").listeners.submit({ preventDefault() {} });
  assert.equal(postCount, 1);
  assert.equal(element("ai-answer").nodes[0].nodes[0], "Ответ ревью #1");
  assert.equal(element("ai-status").textContent, "Разбор готов.");

  // Switch mode away to bugs, then back to audit.
  const modeButtons = element("ai-modes").nodes;
  const bugsBtn = modeButtons.find(b => b.dataset.mode === "bugs");
  const auditBtn = modeButtons.find(b => b.dataset.mode === "audit");
  assert.ok(bugsBtn && auditBtn);
  bugsBtn.click();
  assert.equal(element("ai-answer").hidden, true);
  auditBtn.click();

  // Normalized whitespace/case should still hit local cache with 0 POST calls.
  element("question").value = "проверить код";
  await element("ai-form").listeners.submit({ preventDefault() {} });
  assert.equal(postCount, 1, "expected 0 extra /api/ai POST calls on cache hit");
  assert.equal(element("ai-answer").nodes[0].nodes[0], "Ответ ревью #1");
  assert.match(element("ai-status").textContent, /0 нейронов/);
  assert.equal(element("review-files").hidden, false);

  // Clicking "Перегенерировать" bypasses cache and triggers a fresh POST.
  const regenBtn = element("ai-regenerate");
  assert.ok(regenBtn);
  regenBtn.click();
  // Wait for async void runReview({ bypassCache: true }) to settle.
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(postCount, 2, "regenBtn must bypass local cache");
  assert.equal(element("ai-answer").nodes[0].nodes[0], "Ответ ревью #2");

  // Subsequent normal submit returns the updated cached answer with 0 extra POSTs.
  bugsBtn.click();
  auditBtn.click();
  await element("ai-form").listeners.submit({ preventDefault() {} });
  assert.equal(postCount, 2);
  assert.equal(element("ai-answer").nodes[0].nodes[0], "Ответ ревью #2");
  assert.match(element("ai-status").textContent, /0 нейронов/);
});

test("chat first-turn cache hits on repeat, follow-ups omit readme unless asked, strip empty fields, and trim history", async t => {
  const { element, panel } = createMockEnv(t);
  const posted = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (url !== "/api/ai") throw new Error("unexpected url: " + url);
    if (opts.method === "POST") {
      const body = JSON.parse(opts.body);
      posted.push(body);
      return Response.json({ answer: "Ответ " + posted.length + ": " + "X".repeat(900) });
    }
    return Response.json({
      enabled: true,
      models: [{ id: "gemma", label: "Gemma 4", provider: "Cloudflare", code: true }],
    });
  };

  await panel.loadAiStatus();
  element("chat-model").value = "gemma";

  // First chat turn: sends POST, caps code-model readme at 1000 chars, strips null/undefined/"" fields.
  element("chat-question").value = "С чего начать?";
  await element("chat-form").listeners.submit({ preventDefault() {} });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].context.readme.length, 1000, "code model readme should be capped at 1000 chars");
  assert.equal(Object.hasOwn(posted[0].context, "description"), false, "null description should be stripped");
  assert.equal(Object.hasOwn(posted[0].context, "ci"), false, "undefined ci should be stripped");
  assert.equal(Object.hasOwn(posted[0].context, "issueCount"), false);
  assert.equal(Object.hasOwn(posted[0].context, "issues"), false, "null issues should be stripped");
  assert.equal(Object.hasOwn(posted[0].context, "lastCommit"), false, "empty string lastCommit should be stripped");
  assert.equal(posted[0].context.privateMode, false, "boolean false must be preserved");
  assert.equal(posted[0].context.stars, 0, "number 0 must be preserved");

  // Clear chat and ask the same first question (different case/spaces) -> local cache hit!
  element("chat-clear").click();
  element("chat-question").value = "  с   чего начать?  ";
  await element("chat-form").listeners.submit({ preventDefault() {} });
  assert.equal(posted.length, 1, "first-turn chat cache should avoid extra POST");
  assert.match(element("chat-status").textContent, /0 нейронов/);
  assert.equal(element("chat-export").disabled, false);

  // Follow-up turn NOT mentioning README: omits readme and includes cached first turn in conversation.
  element("chat-question").value = "Как устроен модуль авторизации? " + "Q".repeat(500);
  await element("chat-form").listeners.submit({ preventDefault() {} });
  assert.equal(posted.length, 2);
  assert.equal(Object.hasOwn(posted[1].context, "readme"), false, "follow-up should omit readme");
  assert.equal(posted[1].context.conversation.length, 1);
  assert.equal(posted[1].context.conversation[0].question, "с   чего начать?");
  assert.ok(posted[1].context.conversation[0].answer.length <= 650, "answer in history capped at 650 chars");

  // Follow-up turn mentioning README/установка: re-includes readme (capped at 1000).
  element("chat-question").value = "Что написано про установку в документации?";
  await element("chat-form").listeners.submit({ preventDefault() {} });
  assert.equal(posted.length, 3);
  assert.equal(posted[2].context.readme.length, 1000, "follow-up asking about docs/install should include readme");

  // Fourth turn: long 3-turn history is trimmed to last 2 turns with max 400q / 650a chars.
  element("chat-question").value = "А как обрабатываются ошибки?";
  await element("chat-form").listeners.submit({ preventDefault() {} });
  assert.equal(posted.length, 4);
  assert.equal(Object.hasOwn(posted[3].context, "readme"), false);
  assert.equal(posted[3].context.conversation.length, 2, "long history should trim to last 2 turns");
  for (const turn of posted[3].context.conversation) {
    assert.ok(turn.question.length <= 400, "history question capped at 400 chars");
    assert.ok(turn.answer.length <= 650, "history answer capped at 650 chars");
  }
});

test("GET /api/ai status is cached for 30 seconds and supports forced reload and TTL expiry", async t => {
  const { element, panel } = createMockEnv(t);
  let getCount = 0;
  let now = 1_700_000_000_000;
  const savedNow = Date.now;
  t.after(() => { Date.now = savedNow; });
  Date.now = () => now;

  globalThis.fetch = async (url, opts = {}) => {
    if (url !== "/api/ai") throw new Error("unexpected url: " + url);
    if (!opts.method || opts.method === "GET") {
      getCount++;
      return Response.json({
        enabled: true,
        models: [{ id: "m" + getCount, label: "Model " + getCount, provider: "Cloudflare", code: true }],
      });
    }
    return Response.json({ answer: "ok" });
  };

  // First load fetches GET /api/ai.
  await panel.loadAiStatus();
  assert.equal(getCount, 1);
  assert.equal(element("ai-model").nodes[0].value, "m1");

  // Switching repos within 30s (resetModels + loadAiStatus) reuses cached status with 0 extra GETs.
  now += 15_000;
  panel.resetModels();
  await panel.loadAiStatus();
  assert.equal(getCount, 1, "expected 0 extra GET /api/ai calls within 30s TTL");
  assert.equal(element("ai-model").nodes[0].value, "m1");

  // Forced reload via options object fetches fresh status.
  await panel.loadAiStatus("", false, { force: true });
  assert.equal(getCount, 2, "force: true must bypass 30s GET cache");
  assert.equal(element("ai-model").nodes[0].value, "m2");

  // Forced reload via boolean third arg also fetches fresh status.
  await panel.loadAiStatus("", false, true);
  assert.equal(getCount, 3);
  assert.equal(element("ai-model").nodes[0].value, "m3");

  // Refresh button click invalidates cache.
  element("refresh-models").click();
  await panel.loadAiStatus();
  assert.equal(getCount, 4);

  // Advancing past 30s TTL triggers a fresh GET.
  now += 31_000;
  await panel.loadAiStatus();
  assert.equal(getCount, 5, "expired 30s TTL should fetch fresh GET /api/ai");
});

test("duplicate rapid clicks are ignored while review or chat request is active", async t => {
  const { element, panel } = createMockEnv(t);
  t.after(() => {
    panel.abort();
    panel.clearChat();
  });
  let postCount = 0;
  let resolvePost;
  globalThis.fetch = async (url, opts = {}) => {
    if (url !== "/api/ai") throw new Error("unexpected url: " + url);
    if (opts.method === "POST") {
      postCount++;
      return new Promise(resolve => {
        resolvePost = () => resolve(Response.json({ answer: "Готовый ответ #" + postCount }));
      });
    }
    return Response.json({
      enabled: true,
      models: [{ id: "flash", label: "GLM", provider: "Cloudflare", code: false }],
    });
  };

  await panel.loadAiStatus();
  element("ai-model").value = "flash";
  element("chat-model").value = "flash";

  // Duplicate review submissions while in-flight produce only 1 POST.
  const firstReview = element("ai-form").listeners.submit({ preventDefault() {} });
  const secondReview = element("ai-form").listeners.submit({ preventDefault() {} });
  element("ai-regenerate").click();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(postCount, 1, "duplicate rapid review clicks must be ignored while active");
  resolvePost();
  await Promise.all([firstReview, secondReview]);
  assert.equal(postCount, 1);

  // Duplicate chat submissions while in-flight produce only 1 POST.
  element("chat-question").value = "Первый вопрос";
  const firstChat = element("chat-form").listeners.submit({ preventDefault() {} });
  element("chat-question").value = "Второй быстрый вопрос";
  const secondChat = element("chat-form").listeners.submit({ preventDefault() {} });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(postCount, 2, "duplicate rapid chat submits must be ignored while active");
  resolvePost();
  await Promise.all([firstChat, secondChat]);
  assert.equal(postCount, 2);
});
