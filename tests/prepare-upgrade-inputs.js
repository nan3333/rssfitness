// Prepare the pinned staging pair from GitHub or rebuild from tracked source.
// Never sign, publish or replace an existing package.
import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { zipSync, unzipSync } from "fflate";

const origin = "https://rssfitness-22ma.vercel.app";
const pins = {
  "0.5.5": {
    ref: "01902be66096f03f2cf40fe5b8b06d455e934d3d",
    firefox: "e128b87dfdc0cd9b9a23dbfc80d4b8dcb0c8e62c21f18b21d316b7f022fdcb07",
    other: "a8a788c405e4cd2b0a48a1bff339ae1505ef9f54c7451edc53f051e1884eb1f2",
  },
  "0.5.6": {
    ref: "5724d5b3a5dc59ee18386c642429ff4d6b90ecee",
    firefox: "6bea97683272247595814a6aca0d9ea9170189a0d5aa335ff86b7117bd863890",
    other: "ea08e0946ad12921f3b04a50770f57610eba0f26c7a68626416ee50fedf0787e",
  },
};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const name = (v, target) => "rssfitness-" + v + "-staging-" + target + ".zip";
const zip = (files) =>
  zipSync(files, { mtime: new Date(2000, 0, 1), level: 9 });

export function sourceKit(v) {
  const { ref, firefox } = pins[v];
  const archive = execFileSync(
    "git",
    [
      "archive",
      "--format=zip",
      ref,
      "--",
      "src",
      "packages/reader-core",
      "NOTICE.md",
      "build.js",
      "package.json",
      "package-lock.json",
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const files = unzipSync(archive, { filter: (f) => !f.name.endsWith("/") });
  assert.equal(JSON.parse(Buffer.from(files["package.json"])).version, v);
  files["BUILD.txt"] = Buffer.from(
    [
      "RSS fitness Firefox staging " + v,
      "Source revision " + ref,
      "From this directory on Linux or macOS, use Node.js 22 with npm.",
      "npm ci",
      "PRO_ORIGIN=" + origin + " npm run build:staging",
      "Output release/staging/v" + v + "/" + name(v, "firefox"),
      "SHA-256 " + firefox,
      "The build uses esbuild, dependencies pinned by package-lock.json and the source transforms in build.js.",
      "Only the staging build is supported by this source kit. It needs no account or API credentials.",
      "",
    ].join("\n"),
  );
  return zip(files);
}

function rebuild(root, kit, v) {
  const cwd = path.join(root, "build-" + v);
  for (const [file, data] of Object.entries(unzipSync(kit))) {
    assert(/^[\w.-]+(?:\/[\w.-]+)*$/.test(file) && !file.includes(".."));
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), data, { flag: "wx" });
  }
  execSync("npm ci --no-audit --no-fund", { cwd, stdio: "inherit" });
  execFileSync(process.execPath, ["build.js", "--staging"], {
    cwd,
    stdio: "inherit",
    env: { ...process.env, PRO_ORIGIN: origin },
  });
  return path.join(cwd, "release/staging/v" + v);
}

export function checkedInputs(dir, v) {
  const files = {};
  const sums = [];
  for (const browser of ["chrome", "edge", "firefox", "safari"]) {
    const file = name(v, browser);
    const bytes = fs.readFileSync(path.join(dir, file));
    const expected = browser === "firefox" ? pins[v].firefox : pins[v].other;
    assert.equal(sha(bytes), expected, "Unexpected staging bytes for " + file);
    files[file] = bytes;
    sums.push(expected + "  " + file);
  }
  files["SHA256SUMS.txt"] = Buffer.from(sums.sort().join("\n") + "\n");
  return files;
}

// Keep the private-test candidate distinct from the managed CRX test inputs.
export function chromeBeta(input, v) {
  assert.equal(sha(input), pins[v].other, "Expected the reviewed Chrome ZIP");
  const files = unzipSync(input);
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]));
  manifest.name += " BETA";
  manifest.description =
    "THIS EXTENSION IS FOR BETA TESTING. " + manifest.description;
  files["manifest.json"] = Buffer.from(JSON.stringify(manifest, null, 2));
  const output = zip(files);
  const check = unzipSync(output);
  const labels = JSON.parse(Buffer.from(check["manifest.json"]));
  assert.equal(labels.name, "RSS fitness (Staging) BETA");
  assert(labels.description.startsWith("THIS EXTENSION IS FOR BETA TESTING"));
  assert(labels.description.length <= 132);
  for (const [file, data] of Object.entries(files))
    assert(Buffer.from(check[file]).equals(data));
  return output;
}

function prepare() {
  const args = process.argv.slice(2);
  assert(
    args.length === 0 || (args.length === 1 && args[0] === "--rebuild"),
    "Expected optional --rebuild",
  );
  assert(
    !fs.existsSync("release/staging"),
    "Use a fresh checkout. Existing release/staging must be preserved.",
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rss-upgrade-"));
  try {
    if (!args.length)
      execFileSync(
        "gh",
        [
          "run",
          "download",
          "50707992214",
          "-R",
          "nan3333/rssfitness",
          "-n",
          "staging-upgrade-inputs",
          "-D",
          path.join(root, "download"),
        ],
        { stdio: "inherit" },
      );
    const verified = [];
    for (const v of Object.keys(pins)) {
      const kit = sourceKit(v);
      const dir = args.length
        ? rebuild(root, kit, v)
        : path.join(root, "download", "v" + v);
      verified.push({ v, kit, files: checkedInputs(dir, v) });
    }
    fs.mkdirSync("release", { recursive: true });
    fs.mkdirSync("release/staging");
    fs.mkdirSync("release/staging/sources");
    fs.mkdirSync("release/staging/chrome-beta");
    for (const { v, kit, files } of verified) {
      const dest = "release/staging/v" + v + "/";
      fs.mkdirSync(dest + "safari", { recursive: true });
      for (const [file, bytes] of Object.entries(files))
        fs.writeFileSync(dest + file, bytes, { flag: "wx" });
      for (const [file, data] of Object.entries(
        unzipSync(files[name(v, "safari")]),
      )) {
        assert(/^[\w-]+\.\w+$/.test(file));
        fs.writeFileSync(dest + "safari/" + file, data, { flag: "wx" });
      }
      fs.writeFileSync("release/staging/sources/" + name(v, "source"), kit, {
        flag: "wx",
      });
      const beta = chromeBeta(files[name(v, "chrome")], v);
      fs.writeFileSync(
        "release/staging/chrome-beta/" + name(v, "chrome-beta"),
        beta,
        { flag: "wx" },
      );
      console.log(v, "separate unpublished Chrome beta SHA-256", sha(beta));
      console.log(v, "verified four pinned packages. Source SHA-256", sha(kit));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  prepare();
