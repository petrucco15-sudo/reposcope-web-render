// Real-browser Playwright E2E smoke suite for RepoScope.
// Run against a running local server:
//   BASE_URL=http://127.0.0.1:8787 node tests/e2e.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const artifactsDir = process.env.E2E_ARTIFACTS_DIR || "test-results/e2e";

async function loadPlaywright() {
  const candidates = ["playwright", "playwright-core"];
  if (process.env.NODE_PATH) {
    for (const dir of process.env.NODE_PATH.split(path.delimiter).filter(Boolean)) {
      candidates.push(path.join(dir, "playwright", "index.mjs"));
      candidates.push(path.join(dir, "playwright", "index.js"));
    }
  }
  for (const name of candidates) {
    try {
      return await import(name);
    } catch {
      // Try next package path.
    }
  }
  throw new Error("Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium");
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ headless: true });

async function withPage(viewport, name, fn) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on("console", msg => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", err => pageErrors.push(String(err)));
  page.on("response", res => {
    if (res.status() >= 400 && res.url().startsWith(baseUrl)) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  try {
    await fn(page);
    assert.deepEqual(consoleErrors, [], `[${name}] Console errors`);
    assert.deepEqual(pageErrors, [], `[${name}] Uncaught page errors`);
    assert.deepEqual(failedRequests, [], `[${name}] Failed local requests`);
  } catch (error) {
    await mkdir(artifactsDir, { recursive: true });
    await page.screenshot({ path: path.join(artifactsDir, `${name}.png`), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

try {
  // 1. Home page — Desktop & Mobile
  for (const [label, viewport] of [
    ["home-desktop", { width: 1440, height: 900 }],
    ["home-mobile", { width: 390, height: 844 }],
  ]) {
    await withPage(viewport, label, async page => {
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      assert.match(await page.title(), /RepoScope/i);

      const overflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      }));
      assert.ok(
        overflow.docScroll <= overflow.viewport,
        `[${label}] Horizontal overflow: ${overflow.docScroll} > ${overflow.viewport}`
      );

      // Navbar links must stay single-line
      const navHeights = await page.evaluate(() =>
        [...document.querySelectorAll("header nav a")].map(a => ({
          text: a.textContent.trim(),
          height: a.getBoundingClientRect().height,
        }))
      );
      assert.ok(navHeights.length >= 3, `[${label}] Missing nav links`);
      for (const link of navHeights) {
        assert.ok(link.height < 48, `[${label}] Nav link wrapped: ${link.text} (${link.height}px)`);
      }

      // FAQ accordion opens and closes
      const firstFaq = page.locator(".questions details").first();
      await firstFaq.locator("summary").click();
      assert.equal(await firstFaq.getAttribute("open"), "", `[${label}] FAQ failed to open`);
      await firstFaq.locator("summary").click();
      assert.equal(await firstFaq.getAttribute("open"), null, `[${label}] FAQ failed to close`);

      // Light/dark theme toggle works cleanly
      const toggle = page.locator("#theme-toggle");
      const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme || "dark");
      await toggle.click();
      const afterTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      assert.notEqual(afterTheme, beforeTheme, `[${label}] Theme toggle did not change data-theme`);
      await toggle.click();

      // Desktop downloads point to GitHub Releases (5 OSes)
      const releaseLinks = await page.locator('#downloads a[href*="releases/latest/download/"]').count();
      assert.ok(releaseLinks >= 5, `[${label}] Expected 5 GitHub Releases links in #downloads, got ${releaseLinks}`);
    });
    console.log(`OK — ${label}`);
  }

  // 2. Analyzer page — Desktop & Mobile
  for (const [label, viewport] of [
    ["analyzer-desktop", { width: 1440, height: 900 }],
    ["analyzer-mobile", { width: 390, height: 844 }],
  ]) {
    await withPage(viewport, label, async page => {
      await page.goto(`${baseUrl}/analyzer`, { waitUntil: "networkidle" });
      assert.match(await page.title(), /RepoScope/i);

      const overflow = await page.evaluate(() => {
        const scroller = document.getElementById("page-scroll");
        return {
          docScroll: document.documentElement.scrollWidth,
          viewport: window.innerWidth,
          paneScroll: scroller ? scroller.scrollWidth : 0,
          paneClient: scroller ? scroller.clientWidth : 0,
        };
      });
      assert.ok(
        overflow.docScroll <= overflow.viewport,
        `[${label}] Document horizontal overflow: ${overflow.docScroll} > ${overflow.viewport}`
      );
      assert.ok(
        overflow.paneScroll <= overflow.paneClient,
        `[${label}] #page-scroll horizontal overflow: ${overflow.paneScroll} > ${overflow.paneClient}`
      );

      // Navbar links must stay single-line
      const navHeights = await page.evaluate(() =>
        [...document.querySelectorAll("header nav a")].map(a => ({
          text: a.textContent.trim(),
          height: a.getBoundingClientRect().height,
        }))
      );
      for (const link of navHeights) {
        assert.ok(link.height < 48, `[${label}] Nav link wrapped: ${link.text} (${link.height}px)`);
      }

      // Private mode toggle hides AI chat dock (when AI is available) and shows private access UI
      const chatWasVisible = await page.locator("#chat-dock").isVisible();
      await page.locator("#private-mode").check();
      assert.equal(await page.locator("#chat-dock").isHidden(), true, `[${label}] #chat-dock should hide in private mode`);
      await page.locator("#private-mode").uncheck();
      if (chatWasVisible) {
        assert.equal(await page.locator("#chat-dock").isVisible(), true, `[${label}] #chat-dock should reappear`);
      }

      // Personal keys panel opens cleanly
      await page.locator("#connections > summary").click();
      assert.equal(await page.locator("#connections").getAttribute("open"), "", `[${label}] #connections failed to open`);

      // AI chat drawer opens and closes via Escape (waiting for 60fps close animation)
      if (chatWasVisible) {
        await page.locator("#chat-open").click();
        assert.equal(await page.locator("#chat-panel").isVisible(), true, `[${label}] #chat-panel did not open`);
        await page.keyboard.press("Escape");
        await page.locator("#chat-panel").waitFor({ state: "hidden", timeout: 2000 });
      }
    });
    console.log(`OK — ${label}`);
  }

  console.log("ALL E2E CHECKS PASSED");
} finally {
  await browser.close();
}
