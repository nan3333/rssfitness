// Keep review materials separate from the uploadable browser packages.
import fs from "node:fs";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { zipSync } from "fflate";
const { version } = JSON.parse(fs.readFileSync("package.json"));
const dir = "release/v" + version;
const out = dir + "/review/";
fs.mkdirSync(out + "screenshots", { recursive: true });
const kit = {};
const read = file => fs.readFileSync(dir + "/" + file);
kit["SHA256SUMS.txt"] = read("SHA256SUMS.txt");
const checksums = [];
for (const target of ["chrome", "edge", "firefox", "safari", "source"]) {
  const name = `rssfitness-${version}-${target}.zip`;
  kit[name] = read(name);
  checksums.push(createHash("sha256").update(kit[name]).digest("hex") + "  " + name);
}
assert.equal(kit["SHA256SUMS.txt"].toString(), checksums.sort().join("\n") + "\n");
function stage(file, bytes) {
  fs.writeFileSync(out + file, bytes);
  kit["review/" + file] = bytes;
}
for (const file of ["SUBMISSION.md", "LISTING.md", "LAUNCH.md"])
  stage(file, fs.readFileSync("store/" + file));
// Keep the launch checklist usable in both the Actions artifact and the kit.
// Link to reference files at the build revision instead of copying config.
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const reference = `https://github.com/nan3333/rssfitness/blob/${revision}/pro/`;
fs.mkdirSync(dir + "/pro", { recursive: true });
for (const file of ["DEPLOY.md", "STRIPE_SANDBOX.md"]) {
  const name = "pro/" + file;
  const doc = fs.readFileSync(name, "utf8").replace(/\]\(([^)]+)\)/g, (link, target) => {
    if (target === "../store/LAUNCH.md") return "](../review/LAUNCH.md)";
    if (target.startsWith("#") || target === "STRIPE_SANDBOX.md" || target.startsWith("https:")) return link;
    return "](" + new URL(target, reference).href + ")";
  });
  kit[name] = Buffer.from(doc);
  fs.writeFileSync(dir + "/" + name, kit[name]);
}
for (const [source, dest, width, height] of [
  ["chrome/icon128.png", "icon128.png", 128, 128],
  [dir + "/store-icon-300.png", "icon300.png", 300, 300],
  ...["inbox", "reading", "promo"].map((name) => {
    const file = "screenshots/" + name + ".png";
    return ["store/" + file, file, ...(name === "promo" ? [440, 280] : [1280, 800])];
  }),
]) {
  const bytes = fs.readFileSync(source);
  const png = PNG.sync.read(bytes);
  assert.deepEqual([png.width, png.height], [width, height], source);
  stage(dest, bytes);
}
fs.writeFileSync(`release/rssfitness-${version}-review-kit.zip`,
  zipSync(kit, { level: 0, mtime: new Date(2000, 0, 1) }));
console.log("Verified listing artwork and staged " + out);
