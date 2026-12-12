import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const files = [
  ["index.html", "text/html; charset=utf-8"],
  ["style.css", "text/css; charset=utf-8"],
  ["app.mjs", "text/javascript; charset=utf-8"],
  ["github.mjs", "text/javascript; charset=utf-8"],
  ["icon.png", "image/png", true],
];

const assets = {};
await rm("dist/server", { recursive: true, force: true });
await mkdir("dist/server", { recursive: true });
for (const [file, type, binary] of files) {
  const path = "public/" + file;
  const content = await readFile(path, binary ? "base64" : "utf8");
  assets["/" + file] = [type, content, Boolean(binary)];
  await cp(path, "dist/" + file);
}
assets["/"] = assets["/index.html"];
const worker = await readFile("server/worker.mjs", "utf8");
await writeFile("dist/server/index.js", "const assets = " + JSON.stringify(assets) + ";\n\n" + worker);
