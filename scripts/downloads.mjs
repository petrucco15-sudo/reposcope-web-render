import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

export const releaseRepo = "petrucco15-sudo/reposcope-web-render";
const defaultReleasesUrl = `https://github.com/${releaseRepo}/releases/latest/download/`;

export function releaseBaseUrl(env = process.env) {
  const raw = typeof env?.RELEASES_URL === "string" ? env.RELEASES_URL.trim() : "";
  if (!raw) return defaultReleasesUrl;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return defaultReleasesUrl;
    }
    const base = url.origin + url.pathname;
    return base.endsWith("/") ? base : base + "/";
  } catch {
    return defaultReleasesUrl;
  }
}

export const desktopFiles = [
  "RepoScope-Setup-Windows-x64.exe",
  "RepoScope-Debian-Ubuntu-amd64.deb",
  "RepoScope-Arch-any.pkg.tar.zst",
  "RepoScope-Fedora-noarch.rpm",
  "RepoScope-macOS.dmg",
];
const desktopSet = new Set(desktopFiles);
export const extensionFile = "RepoScope-extension.zip";
export const firefoxFile = "RepoScope-Firefox.zip";
const allowed = new Set([...desktopFiles, extensionFile, firefoxFile, "SHA256SUMS"]);
export const directory = new URL("../downloads/", import.meta.url);

function byteRange(header, size) {
  if (typeof header !== "string" || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start, end;
  if (match[1]) {
    start = Number(match[1]);
    end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  } else {
    const suffix = Number(match[2]);
    if (!suffix) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  }
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && start < size
    ? { start, end }
    : null;
}

function ifRangeMatches(header, etag, mtimeMs) {
  if (typeof header !== "string" || !header.trim()) return true;
  const value = header.trim();
  if (value.startsWith("W/")) return false;
  if (value.startsWith('"')) return value === etag;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return false;
  return parsed === Math.trunc(mtimeMs / 1000) * 1000;
}

// Large archives never enter the generated Worker bundle or the JS heap.
export async function serveDownload(req, res, pathname) {
  const name = pathname.slice("/downloads/".length);
  if (!allowed.has(name)) return res.writeHead(404).end();
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.writeHead(405, { Allow: "GET, HEAD" }).end();
  }
  let file;
  try {
    file = await open(new URL(name, directory), "r");
    const { size, mtimeMs } = await file.stat();
    const etag = `"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
    const rawRange = req.headers?.range;
    const useRange = Boolean(rawRange && ifRangeMatches(req.headers?.["if-range"], etag, mtimeMs));
    const type = name.endsWith(".zip") ? "application/zip" :
      name.endsWith(".tar.gz") ? "application/gzip" :
      name.endsWith(".zst") ? "application/zstd" :
      name.endsWith(".deb") ? "application/vnd.debian.binary-package" :
      name.endsWith(".rpm") ? "application/x-rpm" :
      name.endsWith(".exe") ? "application/vnd.microsoft.portable-executable" :
      name.endsWith(".dmg") ? "application/x-apple-diskimage" : "text/plain; charset=utf-8";
    const baseHeaders = {
      "Content-Type": type,
      "Content-Disposition": 'attachment; filename="' + name + '"',
      "Accept-Ranges": "bytes",
      "ETag": etag,
      "Cache-Control": "public, max-age=0, must-revalidate",
      "X-Content-Type-Options": "nosniff",
    };
    if (useRange) {
      const bytes = byteRange(rawRange, size);
      if (!bytes) return res.writeHead(416, { "Content-Range": "bytes */" + size, "ETag": etag }).end();
      const { start, end } = bytes;
      res.writeHead(206, {
        ...baseHeaders,
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${size}`,
      });
      if (req.method === "HEAD") return res.end();
      await pipeline(file.createReadStream({ start, end }), res);
      return;
    }
    res.writeHead(200, { ...baseHeaders, "Content-Length": size });
    if (req.method === "HEAD" || size === 0) return res.end();
    await pipeline(file.createReadStream({ start: 0, end: size - 1 }), res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (error.code === "ENOENT") {
      if (desktopSet.has(name)) {
        return res.writeHead(302, {
          Location: releaseBaseUrl() + name,
          "Cache-Control": "public, max-age=300",
        }).end();
      }
      return res.writeHead(404).end();
    }
    throw error;
  } finally {
    await file?.close();
  }
}
