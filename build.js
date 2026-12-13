import fs from "node:fs";
import { build } from "esbuild";
import { PNG } from "pngjs";
import { zipSync } from "fflate";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const { version } = JSON.parse(fs.readFileSync("package.json"));
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert(
  version !== "0.0.0" && version.split(".").every((n) => Number(n) <= 65535),
);
if (process.env.GITHUB_REF_TYPE === "tag")
  assert.equal(process.env.GITHUB_REF_NAME, "v" + version);
const destination = "release/v" + version;
fs.mkdirSync(destination, { recursive: true });
const checksums = [];
const icons = {};
fs.mkdirSync("site", { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const png = new PNG({ width: size, height: size });
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = 4 * (y * size + x),
        a = (x + 0.5) / size,
        b = (y + 0.5) / size;
      const inside =
        Math.hypot(
          Math.max(0, Math.abs(a - 0.5) - 0.3),
          Math.max(0, Math.abs(b - 0.5) - 0.3),
        ) < 0.2;
      const white =
        a > 0.21 &&
        a < (b > 0.6 ? 0.62 : 0.79) &&
        [0.29, 0.5, 0.71].some((v) => Math.abs(b - v) < 0.053);
      png.data.set(
        white ? [255, 255, 255, 255] : [34, 89, 204, inside ? 255 : 0],
        i,
      );
    }
  icons[size] = "icon" + size + ".png";
  fs.mkdirSync("chrome", { recursive: true });
  fs.writeFileSync("chrome/" + icons[size], PNG.sync.write(png));
}
const siteIcon = PNG.sync.read(fs.readFileSync("chrome/icon128.png"));
for (let i = 0; i < siteIcon.data.length; i += 4) {
  if (siteIcon.data[i] !== 255) siteIcon.data.set([235, 65, 16], i);
}
fs.writeFileSync("site/icon.png", PNG.sync.write(siteIcon));
fs.mkdirSync("site/browsers", { recursive: true });
const browserIcons = ["chrome", "edge", "firefox", "safari"].map((name) => {
  const file = "site/browsers/" + name + ".png";
  fs.copyFileSync(
    "node_modules/@browser-logos/" + name + "/" + name + "_128x128.png",
    file,
  );
  return file;
});
await build({
  entryPoints: ["src/reader.js", "src/background.js"],
  bundle: true,
  outdir: "chrome",
  target: "es2022",
  legalComments: "inline",
});
const { packages } = JSON.parse(fs.readFileSync("package-lock.json"));
const notices = Object.keys(packages)
  .filter((p) => p && !packages[p].dev)
  .map((p) => {
    const name = fs.readdirSync(p).find((f) => /^licen[cs]e/i.test(f));
    return (
      p +
      "\n" +
      (name
        ? fs.readFileSync(p + "/" + name, "utf8")
        : `ISC · Louis-Dominique Dubeau (saxes)
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`)
    );
  })
  .join("\n\n");
fs.writeFileSync("chrome/NOTICE.txt", notices);
for (const file of ["reader.css", "reader.html"])
  fs.copyFileSync("src/" + file, "chrome/" + file);
fs.copyFileSync("site/theme.js", "chrome/theme.js");
const common = [
  "theme.js",
  ...Object.values(icons),
  "reader.js",
  "background.js",
  "reader.html",
  "reader.css",
  "NOTICE.txt",
];
for (const dir of ["chrome", "firefox", "edge", "safari"]) {
  const ff = dir === "firefox";
  const manifest = {
    manifest_version: 3,
    name: "rss.fitness",
    version,
    description:
      "A local RSS and Atom inbox with folders, stars and keyboard shortcuts.",
    icons,
    action: { default_title: "Open rss.fitness", default_icon: icons },
    permissions: ["alarms"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    background: ff
      ? { scripts: ["background.js"] }
      : { service_worker: "background.js" },
  };
  if (dir !== "chrome") {
    fs.mkdirSync(dir, { recursive: true });
    for (const file of common)
      fs.copyFileSync("chrome/" + file, dir + "/" + file);
  }
  if (ff) {
    manifest.browser_specific_settings = {
      gecko: {
        id: "{181a4397-ba7a-4127-bd2b-1d6e7bfeaebc}",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
    };
  }
  fs.writeFileSync(dir + "/manifest.json", JSON.stringify(manifest, null, 2));

  pack(
    dir,
    [...common, "manifest.json"].map((f) => dir + "/" + f),
    dir.length + 1,
  );
}
function pack(name, files, skip = 0) {
  const entries = files
    .slice()
    .sort()
    .map((file) => [file.slice(skip), fs.readFileSync(file)]);
  const bytes = zipSync(Object.fromEntries(entries), {
    mtime: new Date(2000, 0, 1, 0, 0, 0),
    level: 9,
  });
  const filename = "rssfitness-" + version + "-" + name + ".zip";
  fs.writeFileSync(destination + "/" + filename, bytes);
  checksums.push(
    createHash("sha256").update(bytes).digest("hex") + "  " + filename,
  );
  if (["chrome", "firefox", "source"].includes(name))
    fs.writeFileSync("site/" + name + ".zip", bytes);
}
// Explicit allowlist. A local file must never silently become part of a download.
pack("source", [
  ...browserIcons,
  "src/article.js",
  "src/background.js",
  "src/core.js",
  "src/reader.css",
  "src/reader.html",
  "src/reader.js",
  "src/retention.js",
  "src/store.js",
  "tests/browser.js",
  "tests/core.test.js",
  "tests/firefox.js",
  "tests/live-articles.js",
  "tests/live.js",
  "tests/migration.js",
  "tests/site.js",
  "tests/packages.js",
  "site/demo.js",
  "site/index.html",
  "site/style.css",
  "site/theme.js",
  "site/icon.png",
  "site/privacy.html",
  "README.md",
  "NOTICE.md",
  "CHANGELOG.md",
  "build.js",
  "package.json",
  "package-lock.json",
  ".gitignore",
  ".gitattributes",
]);
fs.writeFileSync(
  destination + "/SHA256SUMS.txt",
  checksums.sort().join("\n") + "\n",
);
