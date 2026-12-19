// Run after building the app and the review kit. Never accept an earlier
// source ZIP alongside a freshly built browser package.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { unzipSync } from "fflate";

const read = fs.readFileSync;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const { version } = JSON.parse(read("package.json"));
const prefix = "rssfitness-" + version + "-";
const dir = "release/v" + version + "/";
const revision = git("rev-parse", "HEAD");
const dirty = !!git("status", "--porcelain", "--untracked-files=all");
if (process.argv.includes("--clean")) {
  assert(!dirty, "Release verification requires a clean checkout including new source files");
  if (process.env.GITHUB_SHA) assert.equal(revision, process.env.GITHUB_SHA);
}
const kit = read("release/" + prefix + "review-kit.zip");
const entries = unzipSync(kit);
const checksums = [];
for (const target of ["chrome","edge","firefox","safari","source"]) {
  const name = prefix + target + ".zip";
  const bytes = read(dir + name);
  assert(hash(entries[name]) === hash(bytes), "Stale kit package " + name);
  checksums.push(hash(bytes) + "  " + name);
  const files = unzipSync(bytes);
  for (const [file, content] of Object.entries(files)) {
    const path = target === "source" ? file : target + "/" + file;
    assert(!file.includes("..") && !/^[\\/]|:/.test(file));
    assert(hash(read(path)) === hash(content), "Outdated archive entry " + path);
    if (target !== "source" && file.endsWith(".js")) {
      const script = Buffer.from(content).toString();
      assert(!/https?:\/\/(?:localhost|127\.0\.0\.1|[\w.-]+\.vercel\.app)\b/i.test(script),
        "Non-production endpoint in " + path);
    }
  }
}
assert.equal(Buffer.from(entries["SHA256SUMS.txt"]).toString(), checksums.sort().join("\n") + "\n");
for (const name of ["SUBMISSION.md", "LISTING.md", "LAUNCH.md"])
  assert(hash(entries["review/" + name]) === hash(read("store/" + name)), "Stale review material " + name);
const result = { revision, dirty, version, reviewKit: hash(kit), checksums };
if (process.argv.includes("--clean")) fs.writeFileSync(dir + "candidate.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
