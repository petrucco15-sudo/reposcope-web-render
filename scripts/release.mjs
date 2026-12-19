import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  desktopFiles,
  directory as downloadsDir,
  extensionFile,
  firefoxFile,
  releaseBaseUrl,
  releaseRepo,
} from "./downloads.mjs";

const rootDir = new URL("../", import.meta.url);
const rootPath = fileURLToPath(rootDir);
const releaseAssetsDir = new URL("../release-assets/", import.meta.url);
const manifestUrl = new URL("../extension/manifest.json", import.meta.url);

function parseArgs(argv) {
  let publish = false;
  let tag = "";
  let title = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--publish") publish = true;
    else if (arg === "--dry-run") publish = false;
    else if (arg === "--tag" && argv[i + 1]) tag = argv[++i];
    else if (arg === "--title" && argv[i + 1]) title = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/release.mjs [--dry-run | --publish] [--tag <tag>] [--title <title>]",
      );
      process.exit(0);
    }
  }
  return { publish, tag, title };
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB (${bytes} B)`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB (${bytes} B)`;
  return `${bytes} B`;
}

function shellQuote(value) {
  return /^[a-zA-Z0-9_./:-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

async function sha256File(fileUrl) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(fileUrl)) hash.update(chunk);
  return hash.digest("hex");
}

async function locateArtifact(name) {
  for (const baseDir of [releaseAssetsDir, downloadsDir]) {
    const url = new URL(name, baseDir);
    const info = await stat(url).catch(() => null);
    if (info?.isFile()) {
      const fullPath = fileURLToPath(url);
      return {
        name,
        url,
        path: fullPath,
        relPath: relative(rootPath, fullPath),
        size: info.size,
      };
    }
  }
  return null;
}

const args = parseArgs(process.argv.slice(2));
const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
const extensionVersion = manifest.version || "0.0.0";
const tag = args.tag || `v${extensionVersion}`;
const title = args.title || `RepoScope ${tag}`;
const expectedArtifacts = [...desktopFiles, extensionFile, firefoxFile];

const found = [];
const missing = [];
for (const name of expectedArtifacts) {
  const item = await locateArtifact(name);
  if (!item) {
    missing.push(name);
    continue;
  }
  item.sha256 = await sha256File(item.url);
  found.push(item);
}

const releaseDirStat = await stat(releaseAssetsDir).catch(() => null);
let checksumsRelPath = null;
if (releaseDirStat?.isDirectory() && found.length > 0) {
  const sumsUrl = new URL("SHA256SUMS", releaseAssetsDir);
  const content = found.map(item => `${item.sha256}  ${item.name}\n`).join("");
  await writeFile(sumsUrl, content, "utf8");
  checksumsRelPath = relative(rootPath, fileURLToPath(sumsUrl));
}

const uploadPaths = [...found.map(item => item.relPath), ...(checksumsRelPath ? [checksumsRelPath] : [])];
const ghArgs = [
  "release",
  "create",
  tag,
  ...uploadPaths,
  "--repo",
  releaseRepo,
  "--title",
  title,
  "--latest",
  "--notes",
  `Desktop archives (Windows, Ubuntu, Arch Linux) and browser extensions v${extensionVersion}. Verify downloads with SHA256SUMS.`,
];
const ghCommand = ["gh", ...ghArgs.map(shellQuote)].join(" ");

console.log(`RepoScope release helper (${args.publish ? "publish" : "dry-run"})`);
console.log(`Repository:         ${releaseRepo}`);
console.log(`Extension version:  ${extensionVersion} (from extension/manifest.json)`);
console.log(`Release tag:        ${tag}`);
console.log(`Base download URL:  ${releaseBaseUrl()}`);
console.log("");

console.log("Found release artifacts:");
if (found.length === 0) {
  console.log("  (none)");
} else {
  for (const item of found) {
    console.log(`  - ${item.relPath}  [${formatSize(item.size)}]`);
    console.log(`    sha256: ${item.sha256}`);
  }
}
if (checksumsRelPath) {
  console.log(`  - ${checksumsRelPath}  (updated)`);
}
if (missing.length > 0) {
  console.log("");
  console.log("Missing artifacts:");
  for (const name of missing) console.log(`  - ${name}`);
}

console.log("");
console.log("GitHub CLI command:");
console.log(`  ${ghCommand}`);
console.log("");
console.log("Manual GitHub Releases upload checklist:");
console.log(`  1. Open https://github.com/${releaseRepo}/releases/new`);
console.log(`  2. Choose or create tag "${tag}" and set release title "${title}".`);
console.log("  3. Attach the following files:");
for (const path of uploadPaths) console.log(`     - ${path}`);
console.log('  4. Check "Set as the latest release" and publish.');
console.log("  5. Verify direct links:");
for (const name of desktopFiles) {
  console.log(`     - ${releaseBaseUrl()}${name}`);
}

if (!args.publish) {
  console.log("");
  console.log("Dry run complete. Pass --publish to execute gh release create.");
  process.exit(0);
}

if (uploadPaths.length === 0) {
  console.error("Cannot publish: no release artifacts found in release-assets/ or downloads/.");
  process.exit(1);
}

const probe = spawnSync("gh", ["--version"], { stdio: "ignore" });
if (probe.error?.code === "ENOENT" || probe.status !== 0) {
  console.error("");
  console.error("GitHub CLI (`gh`) is not installed or not available in PATH.");
  console.error("Install https://cli.github.com/ and run `gh auth login`, or use the manual upload checklist above.");
  process.exit(1);
}

console.log("");
console.log("Publishing release via GitHub CLI...");
const run = spawnSync("gh", ghArgs, { cwd: rootPath, stdio: "inherit" });
if (run.error) {
  console.error("Failed to invoke gh:", run.error.message);
  process.exit(1);
}
process.exit(run.status ?? 0);
