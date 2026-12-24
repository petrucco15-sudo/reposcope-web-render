// Run against a started server. No network calls to GitHub or the AI provider.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { PassThrough, Readable } from "node:stream";
import {
  desktopFiles,
  directory as downloadsDir,
  extensionFile,
  firefoxFile,
  releaseBaseUrl,
  releaseRepo,
  serveDownload,
} from "./downloads.mjs";

const base = new URL(process.env.BASE_URL || "http://127.0.0.1:8787");
const local = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
// CI sandboxes may disallow listening on TCP. In that case test the built handlers directly.
const worker = process.env.SMOKE_IN_PROCESS === "1" ? (await import("../dist/server/index.js")).default : null;
if (worker) console.log("Проверка сборки в памяти без HTTP-сервера");

function inProcess(url, method) {
  if (!url.pathname.startsWith("/downloads/")) return worker.fetch(new Request(url, { method }));
  return new Promise((resolve, reject) => {
    const stream = new PassThrough();
    stream.writeHead = (status, headers) => {
      stream.headersSent = true;
      const empty = method === "HEAD" || (status >= 300 && status < 400);
      resolve(new Response(empty ? null : Readable.toWeb(stream), { status, headers }));
      return stream;
    };
    serveDownload({ method, headers: {} }, stream, url.pathname).catch(reject);
  });
}

async function request(path, status = 200, method = "GET") {
  const url = new URL(path, base);
  assert.equal(url.origin, base.origin, `Внешний адрес: ${url}`);
  const redirect = status >= 300 && status < 400 ? "manual" : "error";
  const response = worker ? await inProcess(url, method)
    : await fetch(url, { method, redirect, signal: AbortSignal.timeout(90000) });
  assert.equal(response.status, status, `${method} ${path}: HTTP ${response.status} вместо ${status}`);
  return response;
}

async function readPage(path) {
  const response = await request(path);
  const headers = response.headers;
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("referrer-policy"), "no-referrer");
  assert.equal(headers.get("x-frame-options"), "DENY");
  assert.equal(headers.get("cross-origin-resource-policy"), "same-origin");
  assert.match(headers.get("permissions-policy"), /camera=\(\)/);
  assert.match(headers.get("content-security-policy"), /frame-ancestors 'none'/);
  return response.text();
}
const html = await readPage("/");
assert.match(html, /<title>[^<]*RepoScope[^<]*<\/title>/i);
assert.match(html, /<meta\b[^>]*name="description"[^>]*content="[^"]+"/i);
const analyzer = await readPage("/analyzer");
const privacy = await readPage("/privacy");
assert.match(privacy, /<title>[^<]*RepoScope[^<]*<\/title>/i);
assert.doesNotMatch(privacy, /__SITE_ROOT__/);
assert.doesNotMatch(html, /id="lookup"|id="result"/);
assert.match(html, /class="open-tool" href="\/analyzer"/);
assert.match(analyzer, /id="lookup"/);
assert.match(analyzer, /id="repository"/);
assert.doesNotMatch(analyzer, /class="sample"|id="downloads"/);
for (const page of [html, analyzer]) {
  assert.match(page, /class="brand" href="\/"/);
  assert.match(page, /aria-current="page"/);
  const examples = [...page.matchAll(/href="([^"]+)" data-repo="([^"]+)"/g)];
  assert.equal(examples.length, 3);
  for (const [, href, repo] of examples) {
    const target = new URL(href, base);
    assert.equal(target.pathname, "/analyzer");
    assert.equal(target.searchParams.get("repo"), repo);
  }
  const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, "Повторяющийся HTML id");
  for (const [, anchor] of page.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(ids.includes(anchor), `Отсутствует раздел #${anchor}`);
  }
  assert.doesNotMatch(page, /__SITE_ROOT__/);
}
const canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/i)?.[1];
assert.ok(canonical, "Нет канонического URL");
const root = new URL(canonical);
assert.equal(root.href, root.origin + "/");
if (process.env.SITE_URL) assert.equal(root.origin, new URL(process.env.SITE_URL).origin);
const robots = await (await request("/robots.txt")).text();
const sitemap = await (await request("/sitemap.xml")).text();
assert.ok(robots.includes(`Sitemap: ${root.href}sitemap.xml`));
assert.ok(sitemap.includes(`<loc>${root.href}</loc>`));
assert.ok(sitemap.includes(`<loc>${root.href}analyzer</loc>`));
assert.ok(sitemap.includes(`<loc>${root.href}privacy</loc>`));
console.log("OK — главная, анализатор, privacy, форма, canonical, robots.txt и sitemap.xml");

const paths = new Set([...(html + analyzer + privacy).matchAll(/\b(?:href|src)="(\/[^"]*)"/g)].map(m => m[1]));
paths.add("/chart.mjs");
paths.add("/markdown.mjs");
paths.add("/github.mjs"); // Imported by app.mjs, never linked directly from HTML.
paths.add("/history.mjs");
paths.add("/connections.mjs");
paths.add("/ai-panel.mjs");
paths.add("/theme.mjs");
paths.add("/i18n.mjs");
paths.add("/motion.mjs");
paths.add("/contributors.mjs");
paths.add("/insights.mjs");
paths.add("/criteria.mjs");
paths.add("/extras.mjs");
paths.add("/history.css");
paths.add("/theme-light.css");
paths.add("/animations.css");
paths.add("/extras.css");
for (const path of paths) {
  if (path.startsWith("/downloads/") || path.startsWith("/#")) continue;
  const response = await request(path);
  const bytes = await response.arrayBuffer();
  assert.ok(bytes.byteLength, `Пустой ресурс ${path}`);
  if (path.endsWith(".mjs")) assert.match(response.headers.get("content-type"), /javascript/);
  if (path.endsWith(".css")) assert.match(response.headers.get("content-type"), /text\/css/);
}
assert.equal((await (await request("/api/health")).json()).status, "ok");
assert.equal(typeof (await (await request("/api/ai")).json()).enabled, "boolean");
await request("/api/github/unsupported", 410);
await request("/does-not-exist", 404);
console.log("OK — ресурсы, API, обработка неизвестных адресов");

const downloadsSection = html.match(/<section\b[^>]*\bid="downloads"[^>]*>[\s\S]*?<\/section>/i)?.[0];
assert.ok(downloadsSection, "Нет раздела #downloads");
const releasesPage = `https://github.com/${releaseRepo}/releases/latest`;
assert.ok(downloadsSection.includes(releasesPage), `Нет ссылки на ${releasesPage} в #downloads`);
for (const file of desktopFiles) {
  const expectedUrl = releaseBaseUrl() + file;
  assert.ok(downloadsSection.includes(expectedUrl), `Нет ссылки GitHub Releases для ${file} в #downloads`);
}
console.log("OK — #downloads содержит ссылки GitHub Releases для Windows, Debian/Ubuntu, Arch, Fedora и macOS");

const archives = [...paths].filter(path => /^\/downloads\/.+\.(zip|tar\.gz)$/.test(path));
for (const expected of [extensionFile, firefoxFile]) {
  assert.ok(archives.includes("/downloads/" + expected), `Нет локальной ссылки на ${expected}`);
}
const sums = await (await request("/downloads/SHA256SUMS")).text();
const checksums = new Map([...sums.matchAll(/^([a-f0-9]{64}) {2}([^\r\n]+)$/gm)]
  .map(([, digest, file]) => [file, digest]));
for (const path of archives) {
  const name = path.split("/").pop();
  const head = await request(path, 200, "HEAD");
  const size = Number(head.headers.get("content-length"));
  assert.ok(size > 0, `Нет длины файла ${name}`);
  assert.match(head.headers.get("content-disposition"), /attachment/i);
  const expected = checksums.get(name);
  assert.ok(expected, `Нет SHA-256 для ${name}`);
  // Production checks avoid downloading large archives unless explicitly requested.
  if (worker || local || process.env.CHECK_BINARIES === "1") {
    const hash = createHash("sha256");
    let received = 0;
    for await (const chunk of (await request(path)).body) {
      hash.update(chunk);
      received += chunk.length;
    }
    assert.equal(received, size, name);
    assert.equal(hash.digest("hex"), expected, name);
    console.log(`OK — ${name}, ${size} байт, SHA-256 совпадает`);
  } else console.log(`OK — ${name}, HEAD, ${size} байт`);
}

const windowsFile = desktopFiles[0];
const windowsLocal = local && Boolean(await stat(new URL(windowsFile, downloadsDir)).catch(() => null));
if (!windowsLocal) {
  const redirect = await request("/downloads/" + windowsFile, 302, "GET");
  assert.equal(redirect.headers.get("location"), releaseBaseUrl() + windowsFile);
  console.log(`OK — /downloads/${windowsFile} -> 302 ${releaseBaseUrl()}${windowsFile}`);
}
