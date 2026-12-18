import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { parseTarget } from "../public/github.mjs";
import { plot, dayMs } from "../public/chart.mjs";
import { renderMarkdown } from "../public/markdown.mjs";
import { activeRepository } from "../extension/target.mjs";
import { createGuard } from "../server/guard.mjs";
import { quota } from "../server/quota.mjs";
import worker from "../server/worker.mjs";

test("parseTarget handles SSH, @handle, www, trailing slashes and rejects unsafe URLs", () => {
  assert.deepEqual(parseTarget("git@github.com:vitejs/vite.git"), { owner: "vitejs", repo: "vite" });
  assert.deepEqual(parseTarget("git@github.com:vitejs/vite/"), { owner: "vitejs", repo: "vite" });
  assert.deepEqual(parseTarget("@torvalds"), { owner: "torvalds", repo: undefined });
  assert.deepEqual(parseTarget("https://www.github.com/facebook/react///"), { owner: "facebook", repo: "react" });
  assert.deepEqual(parseTarget("owner/repo/"), { owner: "owner", repo: "repo" });
  assert.deepEqual(parseTarget("github.com/rust-lang/rust.git"), { owner: "rust-lang", repo: "rust" });

  for (const bad of [
    "",
    null,
    undefined,
    "http://[invalid",
    "https://gitlab.com/a/b",
    "https://github.com.evil.example/a/b",
    "https://user:pass@github.com/a/b",
    "https://github.com:8443/a/b",
    "owner/..",
    "owner/.",
    "owner/repo/extra/path",
  ]) {
    assert.throws(() => parseTarget(bad), /Укажите/);
  }
});

test("chart plot renders tooltip, SVG cursor/dot markers, handles short arrays and pointer edges", t => {
  function makeEl(tag) {
    return {
      tag,
      attrs: {},
      styleProps: {},
      dataset: {},
      children: [],
      textContent: "",
      style: {
        setProperty(k, v) { this._host.styleProps[k] = v; },
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      querySelector(sel) {
        if (sel.startsWith(".")) {
          const cls = sel.slice(1);
          return this.children.find(c => c.attrs?.class === cls) ?? null;
        }
        return this.children.find(c => c.tag === sel) ?? null;
      },
    };
  }
  const make = tag => {
    const el = makeEl(tag);
    el.style._host = el;
    return el;
  };
  const savedDoc = globalThis.document;
  t.after(() => { globalThis.document = savedDoc; });
  globalThis.document = {
    createElement: make,
    createElementNS: (_ns, tag) => make(tag),
  };

  const svg = make("svg");
  const line = make("path"); line.setAttribute("class", "line");
  const area = make("path"); area.setAttribute("class", "area");
  svg.append(line, area);
  const axis = make("div"); axis.setAttribute("class", "axis");
  const slider = make("input"); slider.clientWidth = 0;
  const tooltip = make("output"); tooltip.setAttribute("class", "day-value");
  const heading = make("h3");
  const btn7 = make("button"); btn7.dataset.days = "7";
  const btn21 = make("button"); btn21.dataset.days = "21";

  const chart = {
    querySelector(sel) {
      return { svg, ".line": line, ".area": area, ".axis": axis, input: slider, ".day-value": tooltip, h3: heading }[sel];
    },
    querySelectorAll(sel) {
      return sel === "button" ? [btn7, btn21] : [];
    },
  };

  const end = Date.UTC(2026, 11, 15);
  // Short counts array (< 21 entries) should left-pad safely without throwing
  plot(chart, [1, 3, 5], end);

  assert.match(line.attrs.d, /^M0 /);
  assert.match(tooltip.textContent, /· 5$/);
  assert.equal(tooltip.styleProps["--day"], "100%");
  const cursor = svg.querySelector(".plot-cursor");
  const dot = svg.querySelector(".plot-dot");
  assert.ok(cursor, "SVG .plot-cursor created");
  assert.ok(dot, "SVG .plot-dot created");
  assert.equal(cursor.attrs.x1, "400");
  assert.equal(dot.attrs.cx, "400");
  assert.equal(heading.children[1].textContent, "9");

  // clientWidth === 0 should not produce NaN or undefined
  slider.onpointermove({ pointerType: "mouse", buttons: 0, offsetX: 50 });
  assert.ok(!tooltip.textContent.includes("undefined"));
  assert.ok(!tooltip.textContent.includes("NaN"));

  // Out-of-bounds negative & excessive offsetX should clamp safely
  slider.clientWidth = 200;
  slider.onpointermove({ pointerType: "mouse", buttons: 0, offsetX: -50 });
  assert.equal(slider.value, 0);
  assert.match(tooltip.textContent, /· 0$/);
  assert.equal(dot.attrs.cx, "0");

  slider.onpointermove({ pointerType: "mouse", buttons: 0, offsetX: 999 });
  assert.equal(slider.value, 20);
  assert.match(tooltip.textContent, /· 5$/);

  // Period switch to 7 days
  btn7.onclick();
  assert.equal(btn7.attrs["aria-pressed"], "true");
  assert.equal(btn21.attrs["aria-pressed"], "false");
  assert.equal(slider.max, 6);
  assert.equal(axis.children.length, 4);
  assert.equal(dayMs, 86400000);
});

test("renderMarkdown supports fenced langs, tilde fences, escaped pipes, compact tables and safe italics", t => {
  const savedDoc = globalThis.document;
  t.after(() => { globalThis.document = savedDoc; });
  const make = tag => ({
    tag,
    attrs: {},
    children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
  });
  globalThis.document = { createElement: make };

  const root = make("article");
  renderMarkdown(root, null);
  assert.equal(root.children.length, 0);

  const md = [
    "2 * 3 * 4 и *курсив* и **жирный** и `код`",
    "~~~py",
    "def f():",
    "    return '<script>alert(1)</script>'",
    "~~~",
    "| Поле | Значение |",
    "|--|--|",
    "| a \\| b | **ok** |",
    ">Цитата без пробела",
  ].join("\n");
  renderMarkdown(root, md);

  const p = root.children[0];
  assert.equal(p.tag, "p");
  // "2 * 3 * 4 и " remains plain text (not <em>)
  assert.equal(p.children[0], "2 * 3 * 4 и ");
  assert.equal(p.children[1].tag, "em");
  assert.equal(p.children[1].textContent, "курсив");
  assert.equal(p.children[3].tag, "strong");
  assert.equal(p.children[5].tag, "code");

  const pre = root.children[1];
  assert.equal(pre.tag, "pre");
  assert.equal(pre.attrs["data-lang"], "py");
  assert.equal(pre.children[0].tag, "code");
  assert.match(pre.children[0].textContent, /<script>alert\(1\)<\/script>/);

  const tableWrap = root.children[2];
  assert.equal(tableWrap.tag, "div");
  const table = tableWrap.children[0];
  assert.equal(table.tag, "table");
  const tbody = table.children[1];
  const firstCell = tbody.children[0].children[0];
  assert.equal(firstCell.children[0], "a | b");
  const secondCell = tbody.children[0].children[1];
  assert.equal(secondCell.children[0].tag, "strong");

  const quote = root.children[3];
  assert.equal(quote.tag, "blockquote");
  assert.equal(quote.children[0], "Цитата без пробела");
});

test("guard validates content-length, normalizes IPv4-mapped IPv6 and /64 IPv6, includes retry seconds", () => {
  const guard = createGuard();
  const base = { url: "/api/ai", method: "POST", headers: {}, socket: { remoteAddress: "192.0.2.50" } };

  for (const badLen of ["abc", "-5", "10.5", "100, 200"]) {
    assert.equal(guard({ ...base, headers: { "content-length": badLen } }, "/api/ai").status, 400);
  }
  assert.equal(guard({ ...base, headers: { "content-length": "99999999999999999999" } }, "/api/ai").status, 413);

  // IPv4 and ::ffff:IPv4 share the same per-client bucket (8 req/min)
  for (let i = 0; i < 4; i++) guard({ ...base, socket: { remoteAddress: "192.0.2.55" } }, "/api/ai").release();
  for (let i = 0; i < 4; i++) guard({ ...base, socket: { remoteAddress: "::ffff:192.0.2.55" } }, "/api/ai").release();
  const limited = guard({ ...base, socket: { remoteAddress: "::ffff:192.0.2.55" } }, "/api/ai");
  assert.equal(limited.status, 429);
  assert.match(limited.error, /\d+\s*с\./);

  // Rotating /64 IPv6 addresses share one bucket
  for (let i = 0; i < 8; i++) guard({ ...base, socket: { remoteAddress: `2001:db8:abcd:1::${i + 1}` } }, "/api/ai").release();
  assert.equal(guard({ ...base, socket: { remoteAddress: "2001:db8:abcd:1::99" } }, "/api/ai").status, 429);
});

test("quota returns structured limit reason for minute and daily caps without negative estimates", async () => {
  const pool = quota({ FREE_CF_TOKEN: "fixture-only" });
  const dailyBlocked = await pool.reserve("192.0.2.77", "flash", 2_000_000);
  assert.ok(dailyBlocked.retry > 0);
  assert.equal(dailyBlocked.reason, "daily");

  for (let i = 0; i < 30; i++) {
    const ticket = await pool.reserve(i % 2 ? "::ffff:192.0.2.77" : "0:0:0:0:0:ffff:c000:024d", "gemma", 10);
    assert.ok(!ticket.retry);
    await ticket.record({ prompt_tokens: 1, completion_tokens: 1 });
  }
  const minuteBlocked = await pool.reserve("192.0.2.77", "gemma", 10);
  assert.ok(minuteBlocked.retry > 0);
  assert.equal(minuteBlocked.reason, "minute");
  const st = await pool.status();
  assert.equal(st.requests, 0);
  assert.ok(st.estimate >= 0);
});

test("worker enforces 405 Allow, blocks privateMode in legacy config, expands secret checks and allows empty env fallbacks", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: "Краткий разбор кода." } }] })
  );

  // 405 with Allow header
  const putRes = await worker.fetch(new Request("https://example.test/api/ai", { method: "PUT" }), {});
  assert.equal(putRes.status, 405);
  assert.equal(putRes.headers.get("allow"), "GET, POST");

  // Legacy aiConfig still blocks privateMode: true
  const legacyEnv = {
    AI_BASE_URL: "https://llm.example/v1",
    AI_API_KEY: "test-legacy-key",
    AI_MODEL: "test-model",
    AI_ACCESS_CODE: "secret-code-123456",
  };
  const privRes = await worker.fetch(new Request("https://example.test/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accessCode: "secret-code-123456", question: "Обзор", context: { repo: "org/private", privateMode: true } }),
  }), legacyEnv);
  assert.equal(privRes.status, 400);
  assert.match((await privRes.json()).error, /Приватные/);

  // Expanded secret detection (GitLab PAT / HuggingFace token) blocks without reflecting secret
  const cfEnv = { CF_AI_TOKEN: "test-only", CF_ACCOUNT_ID: "c".repeat(32) };
  for (const token of ["glpat-" + "A".repeat(22), "hf_" + "B".repeat(28)]) {
    const res = await worker.fetch(new Request("https://example.test/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gemma", context: { repo: "org/demo", privateMode: false, readme: token } }),
    }), cfEnv);
    assert.equal(res.status, 400);
    assert.ok(!(await res.text()).includes(token));
  }
  assert.equal(mock.mock.callCount(), 0);

  // Empty env fallbacks (|| "", ?? "", .trim(), ?.trim()) are masked instead of false-positive 400
  const okRes = await worker.fetch(new Request("https://example.test/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gemma",
      context: {
        repo: "org/demo",
        privateMode: false,
        snippets: [{ path: "cfg.mjs", text: 'const apiKey = (env.AI_API_KEY || "").trim();\nconst secret = env.CF_AI_TOKEN.trim();\nconst authToken = env.CF_AI_TOKEN ?? "";' }],
      },
    }),
  }), cfEnv);
  assert.equal(okRes.status, 200);
  assert.equal(mock.mock.callCount(), 1);

  // Non-empty literal fallback inside parens must still be blocked
  const literalFallback = await worker.fetch(new Request("https://example.test/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gemma",
      context: {
        repo: "org/demo",
        privateMode: false,
        snippets: [{ path: "cfg.mjs", text: 'const apiKey = (env.AI_API_KEY || "hardcoded-secret-123").trim();' }],
      },
    }),
  }), cfEnv);
  assert.equal(literalFallback.status, 400);
  assert.equal(mock.mock.callCount(), 1);
});

test("extension activeRepository supports www.github.com and rejects insecure, credentialed or reserved URLs", () => {
  assert.deepEqual(
    activeRepository("https://www.github.com/vitejs/vite/pull/42?w=1#diff", parseTarget),
    { owner: "vitejs", repo: "vite" }
  );
  assert.deepEqual(
    activeRepository("https://github.com///facebook/react/actions", parseTarget),
    { owner: "facebook", repo: "react" }
  );
  for (const rejected of [
    "http://github.com/vitejs/vite",
    "https://user@github.com/vitejs/vite",
    "https://github.com:8443/vitejs/vite",
    "https://github.com/trending/javascript",
    "https://github.com/sponsors/vitejs",
    "https://github.com/copilot/chat",
    "https://github.com/codespaces/new",
    "https://github.com/advisories/GHSA-1234",
    "https://github.com/security/policy",
  ]) {
    assert.equal(activeRepository(rejected, parseTarget), null, `expected null for ${rejected}`);
  }
});

test("portable dist HTML bundles contain valid inline ES module scripts", async () => {
  for (const name of ["RepoScope.html", "Analyzer.html"]) {
    const html = await readFile(new URL("../dist/" + name, import.meta.url), "utf8");
    assert.doesNotMatch(html, /__SITE_ROOT__/);
    const scripts = [...html.matchAll(/<script\s+type="module">([\s\S]*?)<\/script>/gi)];
    assert.equal(scripts.length, 1, `${name} should contain one inline module script`);
    execFileSync(process.execPath, ["--input-type=module", "--check"], {
      input: scripts[0][1],
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
});
