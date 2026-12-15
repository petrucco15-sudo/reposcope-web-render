import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

export const desktopFiles = [
  "RepoScope-Windows-x64.zip",
  "RepoScope-Ubuntu-26.04-x86_64.tar.gz",
  "RepoScope-Arch.tar.gz",
];
export const extensionFile = "RepoScope-extension.zip";
export const firefoxFile = "RepoScope-Firefox.zip";
const allowed = new Set([...desktopFiles, extensionFile, firefoxFile, "SHA256SUMS"]);
export const directory = new URL("../downloads/", import.meta.url);

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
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
    const { size } = await file.stat();
    const range = req.method === "GET" && req.headers.range;
    const bytes = range ? byteRange(range, size) : { start: 0, end: size - 1 };
    if (!bytes) return res.writeHead(416, { "Content-Range": "bytes */" + size }).end();
    const { start, end } = bytes;
    const type = name.endsWith(".zip") ? "application/zip" :
      name.endsWith(".tar.gz") ? "application/gzip" : "text/plain; charset=utf-8";
    res.writeHead(range ? 206 : 200, {
      "Content-Type": type,
      "Content-Disposition": 'attachment; filename="' + name + '"',
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
      "Cache-Control": "public, max-age=0, must-revalidate",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") return res.end();
    await pipeline(file.createReadStream({ start, end }), res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (error.code === "ENOENT") return res.writeHead(404).end();
    throw error;
  } finally {
    await file?.close();
  }
}
