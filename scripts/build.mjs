import { layers } from "./layers.mjs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const files = [
  ["mark.svg", "image/svg+xml"],
  ["report.css", "text/css; charset=utf-8"],
  ["index.html", "text/html; charset=utf-8"],
  ["style.css", "text/css; charset=utf-8"],
  ["app.mjs", "text/javascript; charset=utf-8"],
  ["github.mjs", "text/javascript; charset=utf-8"],
  ["icon.png", "image/png", true],
];

const siteRoot = new URL(process.env.SITE_URL || "https://reposcope-5z6p.onrender.com").origin + "/";
const assets = {};
await rm("dist/server", { recursive: true, force: true });
await mkdir("dist/server", { recursive: true });
for (const [file, type, binary] of files) {
  const path = "public/" + file;
  const source = await readFile(path, binary ? "base64" : "utf8");
  const content = file === "index.html" ? source.replace("__SITE_ROOT__", siteRoot) : source;
  assets["/" + file] = [type, content, Boolean(binary)];
  if (binary) await cp(path, "dist/" + file);
  else await writeFile("dist/" + file, content);
}
const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
  siteRoot + '</loc></url></urlset>\n';
const robots = "User-agent: *\nDisallow: /api/\nSitemap: " + siteRoot + "sitemap.xml\n";
for (const [file, type, content] of [
  ["layers.svg", "image/svg+xml", layers()],
  ["robots.txt", "text/plain; charset=utf-8", robots],
  ["sitemap.xml", "application/xml; charset=utf-8", sitemap],
]) {
  assets["/" + file] = [type, content, false];
  await writeFile("dist/" + file, content);
}
assets["/"] = assets["/index.html"];
const worker = await readFile("server/worker.mjs", "utf8");
await writeFile("dist/server/index.js", "const assets = " + JSON.stringify(assets) + ";\n\n" + worker);

// A portable preview in the distribution archive, alongside the downloads folder.
// Embed modules so that opening a local HTML file does not require an HTTP server.
const inline = (file) => assets["/" + file][1];
const embedded = inline("github.mjs") + "\n" + inline("app.mjs").replace(/^import .*?;\s*/, "");
const preview = inline("index.html")
  .replace(/<link rel="stylesheet" href="\/(.*?)">/g, (_, file) => "<style>" + inline(file) + "</style>")
  .replace(/\/(mark|layers)\.svg/g, (_, name) => "data:image/svg+xml;base64," + Buffer.from(inline(name+".svg")).toString("base64"))
  .replaceAll('href="/downloads/', 'href="downloads/')
  .replace('href="/"', 'href="#analysis"')
  .replace('<script type="module" src="/app.mjs"></script>', () => '<script type="module">' + embedded + '</script>');
await writeFile("dist/RepoScope.html", preview);
