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
// Supersample the RSS mark. The 128px store image includes a 16px safe area.
function icon(size, padding = 0) {
  const png = new PNG({ width: size, height: size });
  const samples = size <= 48 ? 8 : 4;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let alpha = 0,
        white = 0;
      for (let j = 0; j < samples; j++)
        for (let k = 0; k < samples; k++) {
          const a = (x + (k + 0.5) / samples - padding) / (size - 2 * padding);
          const b = (y + (j + 0.5) / samples - padding) / (size - 2 * padding);
          if (
            Math.hypot(
              Math.max(0, Math.abs(a - 0.5) - 0.26),
              Math.max(0, Math.abs(b - 0.5) - 0.26),
            ) > 0.24
          )
            continue;
          alpha++;
          const dx = a - 0.225,
            dy = 0.775 - b,
            r = Math.hypot(dx, dy);
          if (
            r < 0.09 ||
            [0.295, 0.55].some(
              (radius) =>
                Math.hypot(
                  Math.min(0, dx),
                  Math.min(0, dy),
                  Math.hypot(Math.max(0, dx), Math.max(0, dy)) - radius,
                ) < 0.066,
            )
          )
            white++;
        }
      const mix = white / (alpha || 1);
      const color = [
        244 - (26 * y) / size,
        83 - (32 * y) / size,
        19 - (7 * y) / size,
      ];
      png.data.set(
        [
          ...color.map((c) => Math.round(c + (255 - c) * mix)),
          Math.round((255 * alpha) / samples ** 2),
        ],
        4 * (y * size + x),
      );
    }
  return PNG.sync.write(png);
}
fs.mkdirSync("chrome", { recursive: true });
for (const size of [16, 32, 48, 128]) {
  icons[size] = "icon" + size + ".png";
  fs.writeFileSync("chrome/" + icons[size], icon(size, size === 128 ? 16 : 0));
}
fs.writeFileSync("site/icon.png", icon(128));
fs.writeFileSync(destination + "/store-icon-300.png", icon(300));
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
  // Readability operates only on our detached allowlisted document. Preserve
  // its retry logic without parsing markup again or copying raw noscript HTML.
  plugins: [
    {
      name: "readability-dom-copy",
      setup(builder) {
        builder.onLoad({ filter: /[\\/]Readability\.js$/ }, ({ path }) => {
          let code = fs.readFileSync(path, "utf8");
          for (const [original, replacement] of [
            [
              "var pageCacheHtml = page.innerHTML;",
              "var cachedPage = page.cloneNode(true);",
            ],
            [
              "page.innerHTML = pageCacheHtml;",
              "page.replaceChildren(...Array.from(cachedPage.cloneNode(true).childNodes));",
            ],
            [
              "tmp.innerHTML = noscript.innerHTML;",
              "tmp.replaceChildren(...Array.from(noscript.cloneNode(true).childNodes));",
            ],
          ]) {
            assert(
              code.includes(original),
              "Review updated Mozilla Readability before packaging",
            );
            code = code.replace(original, replacement);
          }
          return { contents: code, loader: "js" };
        });
      },
    },
  ],
});
const { packages } = JSON.parse(fs.readFileSync("package-lock.json"));
const notices = Object.keys(packages)
  .filter((p) => p && !packages[p].dev)
  .map((p) => {
    const name = fs.readdirSync(p).find((f) => /^licen[cs]e/i.test(f));
    assert(name || p === "node_modules/saxes", "Missing license for " + p);
    return (
      p +
      " " +
      packages[p].version +
      " (" +
      packages[p].license +
      ")" +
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
const apache = fs
  .readFileSync("node_modules/playwright/LICENSE", "utf8")
  .split("   APPENDIX:")[0]
  .trimEnd();
assert(apache.endsWith("END OF TERMS AND CONDITIONS"));
fs.writeFileSync(
  "chrome/NOTICE.txt",
  "rss.fitness — All rights reserved.\nMozilla Readability modified by rss.fitness to clone DOM nodes in place of HTML assignments.\n\n" +
    notices +
    "\n\n" +
    apache +
    "\n",
);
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
        strict_min_version: "142.0",
        data_collection_permissions: { required: ["browsingActivity"] },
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
  "tests/upgrade.js",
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
