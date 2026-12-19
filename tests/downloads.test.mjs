import { test } from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import {
  desktopFiles,
  directory,
  extensionFile,
  firefoxFile,
  releaseBaseUrl,
  releaseRepo,
  serveDownload,
} from "../scripts/downloads.mjs";

async function download(name, method = "GET", headers = {}) {
  const hash = createHash("sha256");
  const chunks = [];
  let length = 0;
  const res = new Writable({
    write(chunk, _, done) {
      hash.update(chunk);
      length += chunk.length;
      if (length <= 4096) chunks.push(chunk);
      done();
    },
  });
  res.writeHead = (status, values) => {
    res.status = status;
    res.headers = new Headers(values);
    return res;
  };
  await serveDownload({ method, headers }, res, "/downloads/" + name);
  return { status: res.status, headers: res.headers, length, digest: hash.digest("hex"), data: Buffer.concat(chunks) };
}

test("releaseBaseUrl defaults to GitHub Releases and normalizes RELEASES_URL", () => {
  assert.equal(
    releaseBaseUrl({}),
    `https://github.com/${releaseRepo}/releases/latest/download/`,
  );
  assert.equal(
    releaseBaseUrl({ RELEASES_URL: "https://example.com/releases/v1.0.0" }),
    "https://example.com/releases/v1.0.0/",
  );
  assert.equal(
    releaseBaseUrl({ RELEASES_URL: "https://example.com/releases/v1.0.0/" }),
    "https://example.com/releases/v1.0.0/",
  );
  assert.equal(
    releaseBaseUrl({ RELEASES_URL: "not-a-url" }),
    `https://github.com/${releaseRepo}/releases/latest/download/`,
  );
});

test("local extension archives and SHA256SUMS have correct hashes, names and sizes", async () => {
  const sums = await download("SHA256SUMS");
  assert.equal(sums.status, 200);
  const lines = sums.data.toString().trim().split("\n").filter(Boolean);
  const files = new Map(lines.map(line => line.split("  ").reverse()));
  assert.ok(files.has(extensionFile), "SHA256SUMS should include extension archive");
  assert.ok(files.has(firefoxFile), "SHA256SUMS should include Firefox archive");
  for (const [name, expected] of files) {
    const { size } = await stat(new URL(name, directory));
    const head = await download(name, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-disposition"), 'attachment; filename="' + name + '"');
    assert.equal(Number(head.headers.get("content-length")), size);
    assert.equal(head.length, 0);
    const response = await download(name);
    assert.equal(response.status, 200);
    assert.equal(response.length, size);
    assert.equal(response.digest, expected);
  }
});

test("supports partial and resumed downloads for local archives", async () => {
  const file = extensionFile;
  const { size } = await stat(new URL(file, directory));
  const head = await download(file, "HEAD");
  const etag = head.headers.get("etag");
  assert.ok(etag);
  const get = (range, extra = {}) => download(file, "GET", { range, ...extra });
  const first = await get("bytes=0-1");
  assert.equal(first.status, 206);
  assert.equal(first.headers.get("content-range"), "bytes 0-1/" + size);
  assert.equal(first.data.toString(), "PK");
  const matched = await get("bytes=0-1", { "if-range": etag });
  assert.equal(matched.status, 206);
  const mismatched = await get("bytes=0-1", { "if-range": '"stale-etag"' });
  assert.equal(mismatched.status, 200);
  assert.equal(mismatched.length, size);
  const suffix = await get("bytes=-12");
  assert.deepEqual(suffix.data, (await get("bytes=" + (size - 12) + "-")).data);
  assert.equal((await get("bytes=" + size + "-")).status, 416);
  assert.equal((await get("bytes=5-1")).status, 416);
});

test("desktop files absent from downloads/ redirect 302 to GitHub Releases", async () => {
  for (const name of desktopFiles) {
    const presentLocally = Boolean(await stat(new URL(name, directory)).catch(() => null));
    assert.equal(presentLocally, false, `${name} should be hosted via release-assets / GitHub Releases`);
    for (const method of ["GET", "HEAD"]) {
      const response = await download(name, method);
      assert.equal(response.status, 302, `${method} ${name} should redirect`);
      assert.equal(response.headers.get("location"), releaseBaseUrl() + name);
      assert.equal(response.headers.get("cache-control"), "public, max-age=300");
      assert.equal(response.length, 0);
    }
  }
});

test("only explicitly listed files can be downloaded", async () => {
  for (const name of [".env", "%2e%2e%2fpackage.json", "other.zip", "", "SHA256SUMS/extra"]) {
    assert.equal((await download(name)).status, 404);
  }
  const postDesktop = await download(desktopFiles[0], "POST");
  assert.equal(postDesktop.status, 405);
  assert.equal(postDesktop.headers.get("allow"), "GET, HEAD");
  const postExt = await download(extensionFile, "POST");
  assert.equal(postExt.status, 405);
  assert.equal(postExt.headers.get("allow"), "GET, HEAD");
});
