import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { directory, desktopFiles, extensionFile, firefoxFile } from "./downloads.mjs";

const desktopSet = new Set(desktopFiles);
const checksums = [];
for (const name of [...desktopFiles, extensionFile, firefoxFile]) {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(new URL(name, directory))) hash.update(chunk);
  } catch (error) {
    if (error.code === "ENOENT" && (desktopSet.has(name) || name === extensionFile)) continue;
    throw error;
  }
  checksums.push(hash.digest("hex") + "  " + name + "\n");
}
await writeFile(new URL("SHA256SUMS", directory), checksums.join(""));
