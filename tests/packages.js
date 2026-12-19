import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { unzipSync } from "fflate";
const { version } = JSON.parse(fs.readFileSync("package.json"));
const dir = "release/v" + version + "/";
const hashes = fs.readFileSync(dir + "SHA256SUMS.txt", "utf8");
const expected = [];
for (const target of ["chrome", "firefox", "edge", "safari", "source"]) {
  const filename = "rssfitness-" + version + "-" + target + ".zip";
  const bytes = fs.readFileSync(dir + filename);
  expected.push(
    createHash("sha256").update(bytes).digest("hex") + "  " + filename,
  );
  const archive = unzipSync(bytes);
  if (target === "source") {
    assert(
      archive["package-lock.json"] &&
        archive["build.js"] &&
        archive["NOTICE.md"],
    );
    for (const path of Object.keys(archive))
      assert(
        !/(^|\/)(PLAN\.md|PRO\.md|\.env.*|\.git|node_modules|test-output|\.\.)($|\/)/i.test(
          path,
        ),
      );
    continue;
  }
  const manifest = JSON.parse(Buffer.from(archive["manifest.json"]));
  assert.match(Buffer.from(archive["reader.js"]).toString(), /Raw HTML disabled in RSS fitness/);
  for (const script of ["pro.js", "pro-sync.js", "background.js"]) {
    const code = Buffer.from(archive[script]).toString();
    assert(code.includes('"https://rss.fitness"'), script + " must target production");
  }
  assert.match(
    Buffer.from(archive["NOTICE.txt"]).toString(),
    /END OF TERMS AND CONDITIONS/,
  );
  if (target === "firefox")
    assert.deepEqual(
      manifest.browser_specific_settings.gecko.data_collection_permissions,
      {
        required: ["browsingActivity"],
        optional: ["authenticationInfo", "personallyIdentifyingInfo", "websiteActivity", "websiteContent"],
      },
    );
  assert.equal(manifest.version, version);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "RSS fitness");
  assert.deepEqual(manifest.permissions, ["alarms"]);
  assert.deepEqual(manifest.optional_host_permissions, [
    "https://*/*",
    "http://*/*",
  ]);
  assert(!manifest.host_permissions && !manifest.content_scripts);
  assert.deepEqual(
    manifest.background,
    target === "firefox"
      ? { scripts: ["background.js"] }
      : { service_worker: "background.js" },
  );
  if (target === "firefox")
    assert.match(
      manifest.browser_specific_settings.gecko.id,
      /^\{[a-f0-9-]{36}\}$/,
    );
  const files = [
    "manifest.json",
    "background.js",
    "pro.js",
    "pro-sync.js",
    "reader.html",
    "reader.css",
    "reader.js",
    "theme.js",
    "NOTICE.txt",
    ...Object.values(manifest.icons),
  ];
  assert.deepEqual(Object.keys(archive).sort(), files.sort());
  for (const name of files)
    assert.deepEqual(
      Buffer.from(archive[name]),
      fs.readFileSync(target + "/" + name),
    );
}
assert.equal(hashes, expected.sort().join("\n") + "\n");
execFileSync(process.execPath, ["build.js"]);
assert.equal(fs.readFileSync(dir + "SHA256SUMS.txt", "utf8"), hashes);
console.log(
  "Four manifests, source bundle, SHA-256 and repeat builds verified",
);
