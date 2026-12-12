// Run against a started server. No network calls to GitHub or the AI provider.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { serveDownload } from "./downloads.mjs";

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
      resolve(new Response(method === "HEAD" ? null : Readable.toWeb(stream), { status, headers }));
      return stream;
    };
    serveDownload({ method, headers: {} }, stream, url.pathname).catch(reject);
  });
}

async function request(path, status = 200, method = "GET") {
  const url = new URL(path, base);
  assert.equal(url.origin, base.origin, `Внешний адрес: ${url}`);
  const response = worker ? await inProcess(url, method)
    : await fetch(url, { method, redirect: "error", signal: AbortSignal.timeout(90000) });
  assert.equal(response.status, status, `${method} ${path}: HTTP ${response.status} вместо ${status}`);
  return response;
}

const html = await (await request("/")).text();
assert.match(html, /<title>[^<]*RepoScope[^<]*<\/title>/i);
assert.match(html, /<meta\b[^>]*name="description"[^>]*content="[^"]+"/i);
assert.match(html, /id="lookup"/);
assert.match(html, /id="repository"/);
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
assert.equal(new Set(ids).size, ids.length, "Повторяющийся HTML id");
for (const [, anchor] of html.matchAll(/href="#([^"]+)"/g)) {
  assert.ok(ids.includes(anchor), `Отсутствует раздел #${anchor}`);
}
assert.doesNotMatch(html, /__SITE_ROOT__/);
const canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/i)?.[1];
assert.ok(canonical, "Нет канонического URL");
const root = new URL(canonical);
assert.equal(root.href, root.origin + "/");
if (process.env.SITE_URL) assert.equal(root.origin, new URL(process.env.SITE_URL).origin);
const robots = await (await request("/robots.txt")).text();
const sitemap = await (await request("/sitemap.xml")).text();
assert.ok(robots.includes(`Sitemap: ${root.href}sitemap.xml`));
assert.ok(sitemap.includes(`<loc>${root.href}</loc>`));
console.log("OK — главная, форма, canonical, robots.txt и sitemap.xml");

const paths = new Set([...html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)].map(m => m[1]));
paths.add("/github.mjs"); // Imported by app.mjs, never linked directly from HTML.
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
await request("/api/github/unsupported", 400);
await request("/does-not-exist", 404);
console.log("OK — ресурсы, API, обработка неизвестных адресов");

const archives = [...paths].filter(path => /^\/downloads\/.+\.(zip|tar\.gz)$/.test(path));
for (const platform of ["Windows", "Ubuntu", "Arch", "extension"]) {
  assert.ok(archives.some(path => path.includes(platform)), `Нет ссылки на сборку ${platform}`);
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
  // Production checks avoid downloading all desktop binaries unless explicitly requested.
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
