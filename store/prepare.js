// Keep review materials separate from the uploadable browser packages.
import fs from "node:fs";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
const { version } = JSON.parse(fs.readFileSync("package.json"));
const dir = "release/v" + version;
const out = dir + "/review/";
fs.mkdirSync(out + "screenshots", { recursive: true });
for (const file of ["SUBMISSION.md", "LISTING.md"])
  fs.copyFileSync("store/" + file, out + file);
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
  fs.writeFileSync(out + dest, bytes);
}
console.log("Verified listing artwork and staged " + out);
