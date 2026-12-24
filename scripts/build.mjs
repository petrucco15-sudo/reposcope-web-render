import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const header = await readFile("public/header.html", "utf8");
const projects = await readFile("public/projects.html", "utf8");
const files = [
  ["analyzer.html", "text/html; charset=utf-8"],
  ["home.mjs", "text/javascript; charset=utf-8"],
  ["chart.mjs", "text/javascript; charset=utf-8"],
  ["vite.svg", "image/svg+xml"],
  ["manrope-latin-wght-normal.woff2", "font/woff2", true],
  ["manrope-cyrillic-wght-normal.woff2", "font/woff2", true],
  ["Manrope-LICENSE.txt", "text/plain; charset=utf-8"],
  ["brand.svg", "image/svg+xml"],
  ["mark.svg", "image/svg+xml"],
  ["report.css", "text/css; charset=utf-8"],
  ["history.css", "text/css; charset=utf-8"],
  ["theme-light.css", "text/css; charset=utf-8"],
  ["animations.css", "text/css; charset=utf-8"],
  ["extras.css", "text/css; charset=utf-8"],
  ["index.html", "text/html; charset=utf-8"],
  ["privacy.html", "text/html; charset=utf-8"],
  ["style.css", "text/css; charset=utf-8"],
  ["theme.mjs", "text/javascript; charset=utf-8"],
  ["i18n.mjs", "text/javascript; charset=utf-8"],
  ["motion.mjs", "text/javascript; charset=utf-8"],
  ["contributors.mjs", "text/javascript; charset=utf-8"],
  ["insights.mjs", "text/javascript; charset=utf-8"],
  ["criteria.mjs", "text/javascript; charset=utf-8"],
  ["extras.mjs", "text/javascript; charset=utf-8"],
  ["markdown.mjs", "text/javascript; charset=utf-8"],
  ["history.mjs", "text/javascript; charset=utf-8"],
  ["connections.mjs", "text/javascript; charset=utf-8"],
  ["ai-panel.mjs", "text/javascript; charset=utf-8"],
  ["app.mjs", "text/javascript; charset=utf-8"],
  ["github.mjs", "text/javascript; charset=utf-8"],
  ["icon.png", "image/png", true],
];

const rawSite = process.env.SITE_URL || "https://reposcope-5z6p.onrender.com";
let siteUrl;
try {
  siteUrl = new URL(rawSite);
} catch {
  throw new Error("Invalid SITE_URL: " + rawSite);
}
if (!["https:", "http:"].includes(siteUrl.protocol) || siteUrl.username || siteUrl.password) {
  throw new Error("Unsupported SITE_URL: " + rawSite);
}
const siteRoot = siteUrl.origin + "/";
const assets = {};
await rm("dist", { recursive: true, force: true });
await mkdir("dist/server", { recursive: true });
for (const [file, type, binary] of files) {
  const path = "public/" + file;
  const source = await readFile(path, binary ? "base64" : "utf8");
  let content = source;
  if (file.endsWith(".html")) {
    const active = file === "index.html" ? "/" : file === "analyzer.html" ? "/analyzer" : "";
    const navigation = active ? header.replace(`<a href="${active}">`, `<a href="${active}" aria-current="page">`) : header;
    content = source.replaceAll("__SITE_ROOT__", siteRoot).replace("  <!-- masthead -->", navigation.trimEnd())
      .replace("    <!-- projects -->", projects.trimEnd());
  }
  assets["/" + file] = [type, content, Boolean(binary)];
  if (binary) await cp(path, "dist/" + file);
  else await writeFile("dist/" + file, content);
}
const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
  siteRoot + '</loc></url><url><loc>' + siteRoot + 'analyzer</loc></url><url><loc>' + siteRoot + 'privacy</loc></url></urlset>\n';
const robots = "User-agent: *\nDisallow: /api/\nSitemap: " + siteRoot + "sitemap.xml\n";
for (const [file, type, content] of [
  ["robots.txt", "text/plain; charset=utf-8", robots],
  ["sitemap.xml", "application/xml; charset=utf-8", sitemap],
]) {
  assets["/" + file] = [type, content, false];
  await writeFile("dist/" + file, content);
}
assets["/analyzer"] = assets["/analyzer.html"];
assets["/privacy"] = assets["/privacy.html"];
assets["/"] = assets["/index.html"];
const IMPORT_RE = /^[ \t]*import\s+(?:(?:[\w$*,\s{}]+?)\s+from\s+)?["'][^"'\r\n]+["']\s*;?[ \t]*(?:\r?\n|$)/gm;
const worker = await readFile("server/worker.mjs", "utf8");
const workerImports = [];
const workerBody = worker.replace(IMPORT_RE, line => {
  workerImports.push(line.replace(/(from\s+["'])\.\/([^"'\r\n]+["'])/, "$1../../server/$2").trimEnd());
  return "";
}).trimStart();
const builtWorker = (workerImports.length ? workerImports.join("\n") + "\n\n" : "") +
  "const assets = " + JSON.stringify(assets) + ";\n\n" + workerBody;
await writeFile("dist/server/index.js", builtWorker);

// A portable preview in the distribution archive, alongside the downloads folder.
// Embed modules so that opening a local HTML file does not require an HTTP server.
const inline = (file) => {
  const entry = assets["/" + file];
  if (!entry) throw new Error("Missing built asset: " + file);
  return entry[1];
};
for (const [page, output, modules] of [
  ["index.html", "RepoScope.html", ["theme.mjs", "i18n.mjs", "motion.mjs", "chart.mjs", "home.mjs"]],
  ["analyzer.html", "Analyzer.html", ["theme.mjs", "i18n.mjs", "motion.mjs", "github.mjs", "chart.mjs", "markdown.mjs", "history.mjs", "connections.mjs", "ai-panel.mjs", "contributors.mjs", "insights.mjs", "criteria.mjs", "extras.mjs", "app.mjs"]],
]) {
  const embedded = modules
    .map(file => inline(file).replace(IMPORT_RE, ""))
    .join("\n")
    .replace(/<\/(script)/gi, "<\\/$1");
  const preview = inline(page)
    .replace(/<link rel="stylesheet" href="\/(.*?)">/g, (_, file) => "<style>" + inline(file) + "</style>")
    .replace(/\/(manrope-[a-z]+-wght-normal.woff2)/g, (_, file) => "data:font/woff2;base64," + inline(file))
    .replace(/\/(brand|mark|vite)\.svg/g, (_, name) => "data:image/svg+xml;base64," + Buffer.from(inline(name+".svg")).toString("base64"))
    .replaceAll('href="/downloads/', 'href="downloads/')
    .replaceAll('href="/analyzer', 'href="Analyzer.html')
    .replaceAll('href="/#', 'href="RepoScope.html#')
    .replaceAll('href="/"', 'href="RepoScope.html"')
    .replace(/<script type="module" src="\/(app|home)\.mjs"><\/script>/, () => '<script type="module">' + embedded + '</script>');
  await writeFile("dist/" + output, preview);
}
