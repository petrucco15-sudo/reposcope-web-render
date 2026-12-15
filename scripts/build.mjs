import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const files = [
  ["index.html", "text/html; charset=utf-8"],
  ["analyzer.html", "text/html; charset=utf-8"],
  ["home.css", "text/css; charset=utf-8"],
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
  const content = file.endsWith(".html") ? source.replace("__SITE_ROOT__", siteRoot) : source;
  assets["/" + file] = [type, content, Boolean(binary)];
  if (binary) await cp(path, "dist/" + file);
  else await writeFile("dist/" + file, content);
}
const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
  siteRoot + '</loc></url><url><loc>' + siteRoot + 'analyzer</loc></url></urlset>\n';
const robots = "User-agent: *\nDisallow: /api/\nSitemap: " + siteRoot + "sitemap.xml\n";
for (const [file, type, content] of [
  ["robots.txt", "text/plain; charset=utf-8", robots],
  ["sitemap.xml", "application/xml; charset=utf-8", sitemap],
]) {
  assets["/" + file] = [type, content, false];
  await writeFile("dist/" + file, content);
}
assets["/"] = assets["/index.html"];
assets["/analyzer"] = assets["/analyzer.html"];
const worker = await readFile("server/worker.mjs", "utf8");
await writeFile("dist/server/index.js", "const assets = " + JSON.stringify(assets) + ";\n\n" + worker);
