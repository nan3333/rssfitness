// Consume two previously signed staging XPIs. Never request signing or upload.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";

const id = "staging@rss.fitness";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const maxBytes = 16 * 1024 * 1024;
const metadata =
  /^META-INF\/(?:mozilla\.rsa|mozilla\.sf|manifest\.mf|cose\.manifest|cose\.sig)$/;

function files(bytes) {
  const names = new Set();
  let expanded = 0;
  assert(bytes.length <= maxBytes, "Oversized package");
  return unzipSync(bytes, {
    filter({ name, originalSize, attrs }) {
      const key = name.toLowerCase();
      assert(
        metadata.test(name) || /^[\w-]+\.\w+$/.test(name),
        "Unexpected package path",
      );
      assert(
        !names.has(key) && names.size < 64,
        "Unexpected or duplicate package entry",
      );
      names.add(key);
      assert(((attrs >>> 28) & 15) !== 10, "Link in package");
      expanded += originalSize;
      assert(expanded <= maxBytes, "Oversized package");
      return true;
    },
  });
}

// Signature file names alone establish nothing. Firefox itself must verify the
// signature and persist the exact unchanged XPI in a normal profile.
export function checkPayload(zip, xpi, version) {
  const expected = files(zip);
  const candidate = files(xpi);
  for (const name of ["manifest.mf", "mozilla.sf", "mozilla.rsa"])
    assert(
      candidate["META-INF/" + name]?.length,
      "Missing Mozilla signature metadata",
    );
  const entries = Object.keys(candidate).filter((name) => !metadata.test(name));
  assert.deepEqual(
    entries.sort(),
    Object.keys(expected).sort(),
    "Package file list changed",
  );
  for (const name of entries)
    assert.equal(
      digest(candidate[name]),
      digest(expected[name]),
      "Signed payload changed: " + name,
    );
  const m = JSON.parse(Buffer.from(candidate["manifest.json"]));
  assert.equal(m.name, "RSS fitness (Staging)");
  assert.equal(m.version, version);
  assert.equal(m.browser_specific_settings.gecko.id, id);
  assert.deepEqual(m.permissions, ["alarms"]);
  assert.deepEqual(m.host_permissions ?? [], []);
  assert.deepEqual(m.optional_host_permissions, ["https://*/*", "http://*/*"]);
  assert(
    Buffer.from(candidate["pro.js"]).includes(
      "https://rssfitness-22ma.vercel.app",
    ),
    "Wrong staging origin",
  );
  return digest(xpi);
}

function readPackage(version, label) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const release = path.join("release", "staging", "v" + version);
  const file = "rssfitness-" + version + "-staging-firefox.zip";
  const zip = fs.readFileSync(path.join(release, file));
  const sums = fs
    .readFileSync(path.join(release, "SHA256SUMS.txt"), "utf8")
    .split(/\r?\n/);
  assert(
    sums.includes(digest(zip) + "  " + file),
    "Staging archive checksum mismatch",
  );
  const source = path.resolve("signed", "firefox", label + ".xpi");
  const stat = fs.lstatSync(source);
  assert(stat.isFile() && stat.size <= maxBytes, "Invalid XPI");
  const sha = checkPayload(zip, fs.readFileSync(source), version);
  return { version, source, sha };
}

export function checkInstalled(addons, version) {
  const matches = addons.filter((a) => a.id === id);
  assert.equal(
    matches.length,
    1,
    "Expected exactly one installed staging add-on",
  );
  const [addon] = matches;
  assert.equal(addon.location, "app-profile");
  assert.equal(addon.version, version);
  assert.equal(addon.active, true);
  assert.equal(
    addon.signedState,
    2,
    "Firefox did not verify a production-root Mozilla signature",
  );
}

async function freePort() {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function run(previous, next, negative = false) {
  const { probe } = await import("./upgrade-probe.js");
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "rss-signed-firefox-"));
  const uuid = randomUUID();
  const driver = spawn(
    "geckodriver",
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--marionette-port",
      String(await freePort()),
    ],
    { stdio: "ignore" },
  );
  let failed = false;
  driver.on("error", () => {
    failed = true;
  });
  async function request(route, body, method = "POST") {
    const response = await fetch("http://127.0.0.1:" + port + route, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const { value } = await response.json();
    if (negative && route.endsWith("/moz/addon/install")) {
      assert(
        !response.ok &&
          /sign(?:ed|ature|ing)|corrupt|verification|ERROR_CORRUPT_FILE/i.test(
            value?.message,
          ),
        "Expected Firefox to reject an unsigned persistent install",
      );
      return;
    }
    assert(
      response.ok,
      "WebDriver failed at " +
        route.split("/").at(-1) +
        " (" +
        response.status +
        ")",
    );
    return value;
  }
  let permissions;
  async function session(build, install, seed) {
    const { sessionId, capabilities } = await request("/session", {
      capabilities: {
        alwaysMatch: {
          browserName: "firefox",
          "moz:firefoxOptions": {
            args: ["-headless", "-profile", profile],
            prefs: {
              "xpinstall.signatures.required": true,
              "xpinstall.signatures.dev-root": false,
              "extensions.update.enabled": false,
              // Pin the first URI only. Firefox must retain it on upgrade.
              ...(seed && {
                "extensions.webextensions.uuids": JSON.stringify({
                  [id]: uuid,
                }),
              }),
            },
          },
        },
      },
    });
    const base = "/session/" + sessionId;
    const post = (url, data) => request(base + url, data);
    try {
      assert.equal(
        fs.realpathSync(capabilities["moz:profile"]),
        fs.realpathSync(profile),
      );
      assert(parseInt(capabilities.browserVersion, 10) >= 142);
      if (negative) {
        await post("/moz/addon/install", {
          path: build.source,
          temporary: false,
        });
        console.log(
          "Firefox",
          capabilities.browserVersion,
          "rejected unsigned staging XPI",
        );
        return;
      }
      if (install)
        assert.equal(
          await post("/moz/addon/install", {
            path: build.source,
            temporary: false,
          }),
          id,
        );
      await post("/url", { url: "moz-extension://" + uuid + "/reader.html" });
      const state = await post("/execute/async", {
        script: `
          const done = arguments[arguments.length - 1];
          const options = arguments[0];
          (async () => {
            const api = globalThis.browser || chrome;
            if (api.runtime.id !== options.id || api.runtime.getManifest().version !== options.version)
              throw Error("Identity mismatch");
            await (${probe.toString()})(options);
            const permissions = await api.permissions.getAll();
            return {ok:true, permissions:permissions.permissions.sort(), origins:permissions.origins.sort()};
          })().then(done, () => done({ok:false}));`,
        args: [{ id, version: build.version, seed, restarted: !install }],
      });
      assert(state.ok, "Firefox identity or persistence probe failed");
      assert.deepEqual(state.origins, [], "Unexpected site permission");
      permissions ??= state;
      assert.deepEqual(state, permissions, "Firefox grants changed");
      console.log(
        "Firefox",
        capabilities.browserVersion,
        install ? "installed" : "restarted",
        build.version,
      );
    } finally {
      await request(base, undefined, "DELETE");
    }
    const record = JSON.parse(
      fs.readFileSync(path.join(profile, "extensions.json")),
    );
    checkInstalled(record.addons, build.version);
    const installed = fs.readFileSync(
      path.join(profile, "extensions", id + ".xpi"),
    );
    assert.equal(
      digest(installed),
      build.sha,
      "Installed XPI differs from verified input",
    );
  }
  try {
    for (let i = 0; i < 60; i++) {
      assert(
        !failed && driver.exitCode === null && i < 59,
        "Could not start geckodriver",
      );
      if ((await request("/status", undefined, "GET").catch(() => null))?.ready)
        break;
      await delay(100);
    }
    await session(previous, true, true);
    if (negative) return;
    await session(next, true, false);
    await session(next, false, false);
    console.log(
      "PASS persistent signed Firefox upgrade",
      previous.sha,
      next.sha,
    );
  } finally {
    driver.kill();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const {
    values: { from, to, negative },
  } = parseArgs({
    options: {
      from: { type: "string" },
      to: { type: "string" },
      negative: { type: "boolean" },
    },
  });
  assert(
    from && to && from.localeCompare(to, "en", { numeric: true }) < 0,
    "Expected an upgrade",
  );
  if (negative) {
    assert.match(to, /^\d+\.\d+\.\d+$/);
    const archive = path.resolve(
      "release/staging/v" + to + "/rssfitness-" + to + "-staging-firefox.zip",
    );
    const source = path.resolve("test-output/unsigned.xpi");
    fs.mkdirSync("test-output", { recursive: true });
    fs.copyFileSync(archive, source, fs.constants.COPYFILE_EXCL);
    await run({ source }, null, true);
  } else await run(readPackage(from, "from"), readPackage(to, "to"));
}
