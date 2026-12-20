// node tests/native-lifecycle.js --from 0.5.2 --to 0.5.3 [--edge]
// Test local staging archives only. No browser profile, signing key or store is shared.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { chromium } from "playwright";
import { firefoxVerdict } from "./native-firefox.js";

const { from, to, edge } = parseArgs({
  options: {
    from: { type: "string" },
    to: { type: "string" },
    edge: { type: "boolean" },
  },
}).values;
for (const version of [from, to]) assert.match(version, /^\d+\.\d+\.\d+$/);
assert(
  from.localeCompare(to, "en", { numeric: true }) < 0,
  "Expected an upgrade",
);
fs.mkdirSync("test-output", { recursive: true });
const root = path.resolve(fs.mkdtempSync("test-output/native054-"));
const target = edge ? "edge" : "chrome";

function extract(version, browser) {
  const release = "release/staging/v" + version;
  const name = "rssfitness-" + version + "-staging-" + browser + ".zip";
  const bytes = fs.readFileSync(path.join(release, name));
  const checksum = createHash("sha256").update(bytes).digest("hex");
  assert(
    fs
      .readFileSync(path.join(release, "SHA256SUMS.txt"), "utf8")
      .split(/\r?\n/)
      .includes(checksum + "  " + name),
    "Checksum mismatch " + name,
  );
  const files = unzipSync(bytes);
  const dir = path.join(root, browser + "-" + version);
  fs.mkdirSync(dir);
  for (const [file, data] of Object.entries(files)) {
    assert(/^[\w-]+\.\w+$/.test(file));
    fs.writeFileSync(path.join(dir, file), data);
  }
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]));
  assert.equal(manifest.version, version);
  console.log(name, checksum);
  return { dir, files, manifest };
}

// Chromium emits length-delimited protobuf fields in its RSA CRX3 header.
function field(bytes, number) {
  let offset = 0;
  function integer() {
    let n = 0;
    for (let i = 0; i < 5 && offset < bytes.length; i++) {
      const byte = bytes[offset++];
      n += (byte & 127) * 2 ** (7 * i);
      if (byte < 128) return n;
    }
    throw Error("Invalid CRX field");
  }
  while (offset < bytes.length) {
    const tag = integer();
    assert.equal(tag % 8, 2);
    const length = integer();
    assert(offset + length <= bytes.length);
    if (tag >> 3 === number) return bytes.subarray(offset, offset + length);
    offset += length;
  }
  throw Error("Missing CRX field " + number);
}

const builds = [from, to].map((version) => extract(version, target));
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const der = publicKey.export({ type: "spki", format: "der" });
const id = createHash("sha256").update(der).digest().subarray(0, 16);
const extensionId = id
  .toString("hex")
  .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
const key = path.join(root, "disposable.pem");
fs.writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), {
  mode: 0o600,
});
try {
  for (const { dir, files, manifest } of builds) {
    const result = spawnSync(
      chromium.executablePath(),
      [
        "--user-data-dir=" + path.join(root, "packer"),
        "--no-first-run",
        "--pack-extension=" + dir,
        "--pack-extension-key=" + key,
      ],
      { windowsHide: true, timeout: 20000 },
    );
    if (result.error) throw result.error;
    assert.equal(result.status, 0, String(result.stderr));
    const crx = fs.readFileSync(dir + ".crx");
    assert.equal(crx.toString("ascii", 0, 4), "Cr24");
    assert.equal(crx.readUInt32LE(4), 3);
    const offset = 12 + crx.readUInt32LE(8);
    const header = crx.subarray(12, offset);
    const proof = field(header, 2);
    const data = field(header, 10000);
    assert.deepEqual(field(proof, 1), der);
    assert.deepEqual(field(data, 1), id);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    const payload = crx.subarray(offset);
    const signed = Buffer.concat([
      Buffer.from("CRX3 SignedData\0"),
      size,
      data,
      payload,
    ]);
    assert(verify("sha256", signed, publicKey, field(proof, 2)));
    assert(
      !verify("sha256", signed.subarray(0, -1), publicKey, field(proof, 2)),
    );
    assert.deepEqual(unzipSync(payload), files);
    // Automated browsers load unpacked directories. Preserve the verified CRX identity.
    assert.equal(manifest.key, undefined);
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        ...manifest,
        key: der.toString("base64"),
      }),
    );
  }
} finally {
  fs.unlinkSync(key);
}
console.log(
  "Both native CRX3 signatures and archive contents verified under one disposable ID",
);

// This function also runs in Firefox's isolated extension page.
async function probe({ version, seed, wake }) {
  const api = globalThis.browser || chrome;
  const wait = async (predicate, message) => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error(message);
  };
  if (api.runtime.getManifest().version !== version)
    throw Error("Wrong version");
  if (seed) {
    await wait(
      () => document.querySelector("#welcome[open] #privateMode"),
      "No welcome",
    );
    document.querySelector("#privateMode").click();
  }
  await wait(
    () => document.querySelector("#welcome:not([open])"),
    "Onboarding lost",
  );
  await wait(
    async () =>
      (await api.alarms.get("poll"))?.periodInMinutes === 10 &&
      (await api.alarms.get("cleanup"))?.periodInMinutes === 1440,
    "Missing alarms",
  );
  const url = "https://news.invalid/feed",
    paused = url + "-paused",
    now = Date.now();
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open("reader");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  function transaction(write) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("feeds", write ? "readwrite" : "readonly");
      const store = tx.objectStore("feeds");
      if (write) write.forEach((row) => store.put(row));
      const active = store.get(url),
        other = store.get(paused);
      tx.oncomplete = () => resolve([active.result, other.result]);
      tx.onabort = () => reject(tx.error);
    });
  }
  try {
    const row = {
      url,
      title: "Notes",
      modified: now,
      due: now + 86400000,
      items: [
        {
          id: "story",
          title: "Saved",
          read: true,
          star: true,
          date: now,
          changed: now,
          received: now,
          link: url + "/1",
        },
      ],
    };
    const [active, other] = await transaction(
      seed
        ? [row, { ...row, url: paused, items: [], localPaused: true, due: 0 }]
        : null,
    );
    const article = active?.items[0];
    if (
      !article?.star ||
      !article.read ||
      article.title !== "Saved" ||
      !other?.localPaused
    )
      throw Error("Saved article or pause state lost");
    if (active.failures || other.failures)
      throw Error("Unexpected early refresh");
    if (seed) return;
    if (wake) {
      await api.alarms.create("poll", {
        when: Date.now() + 3000,
        periodInMinutes: 10,
      });
      return;
    }
    await transaction([{ ...active, due: 0 }]);
    if (!(await api.runtime.sendMessage({ action: "refresh" }))?.ok)
      throw Error("Background did not respond");
    const [updated, skipped] = await transaction();
    if (
      updated.failures !== 1 ||
      !updated.error.startsWith("Site access needed") ||
      !(updated.due > now) ||
      skipped.failures ||
      skipped.due !== 0
    )
      throw Error("Background refresh did not respect access and paused feeds");
  } finally {
    db.close();
  }
}

async function suspend(page, worker) {
  const session = await page.context().newCDPSession(page);
  let version;
  session.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    version = versions.find((v) => v.scriptURL === worker.url()) || version;
  });
  async function expectState(state) {
    for (let i = 0; i < 100; i++) {
      if (version?.runningStatus === state) return;
      await page.waitForTimeout(100);
    }
    throw Error("Expected " + state + ", saw " + version?.runningStatus);
  }
  await session.send("ServiceWorker.enable");
  await expectState("running");
  await page.evaluate(probe, { version: to, wake: true });
  await session.send("ServiceWorker.stopWorker", {
    versionId: version.versionId,
  });
  await expectState("stopped");
  // Set the due marker only once startup is over and the worker has stopped.
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("reader");
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const tx = r.result.transaction("feeds", "readwrite");
          const feeds = tx.objectStore("feeds");
          const active = feeds.get("https://news.invalid/feed");
          active.onsuccess = () => feeds.put({ ...active.result, due: 0 });
          tx.oncomplete = () => {
            r.result.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
  assert.equal(version.runningStatus, "stopped");
  await expectState("running");
  const durable = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const r = indexedDB.open("reader");
          r.onerror = () => reject(r.error);
          r.onsuccess = () => {
            const tx = r.result.transaction("feeds");
            const feeds = tx.objectStore("feeds");
            const active = feeds.get("https://news.invalid/feed");
            const paused = feeds.get("https://news.invalid/feed-paused");
            tx.oncomplete = () => {
              r.result.close();
              resolve(
                active.result.failures === 1 &&
                  active.result.due > Date.now() &&
                  active.result.error.startsWith("Site access needed") &&
                  active.result.items[0].star &&
                  paused.result.localPaused &&
                  !paused.result.failures &&
                  paused.result.due === 0,
              );
            };
          };
        }),
    );
  for (let i = 0; i < 50; i++) {
    if (await durable()) return;
    await page.waitForTimeout(100);
  }
  assert.fail("Alarm did not refresh only the due, unpaused feed");
}

// Exercise the alarm in a fresh profile so an older cached worker cannot mask
// a regression in the new listener, even when the manifest reports the new version.
for (const [build, profile] of [
  [builds[0], "profile"],
  [builds[1], "profile"],
  [builds[1], "alarm"],
]) {
  const { dir, manifest } = build;
  const ctx = await chromium.launchPersistentContext(path.join(root, profile), {
    channel: edge ? "msedge" : "chromium",
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  });
  try {
    const worker =
      ctx.serviceWorkers()[0] ||
      (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
    assert.equal(
      worker.url(),
      "chrome-extension://" + extensionId + "/background.js",
    );
    assert.equal(
      await worker.evaluate(() => chrome.runtime.getManifest().version),
      manifest.version,
    );
    const page = await ctx.newPage();
    await page.goto(worker.url().replace("background.js", "reader.html"));
    await page.evaluate(probe, {
      version: manifest.version,
      seed: manifest.version === from || profile === "alarm",
    });
    if (profile === "alarm") await suspend(page, worker);
  } finally {
    await ctx.close();
  }
}
console.log(
  target,
  "unpacked restart, upgrade, worker stop, alarm wake and paused-feed isolation passed",
);

if (!edge) {
  const uuid = crypto.randomUUID();
  for (const version of [from, to]) {
    const { dir, manifest } = extract(version, "firefox");
    const id = manifest.browser_specific_settings.gecko.id;
    assert.equal(id, "staging@rss.fitness");
    const params = JSON.stringify({ version, seed: version === from });
    fs.appendFileSync(
      path.join(dir, "reader.js"),
      "\n;(" +
        probe.toString() +
        ")(" +
        params +
        ').then(()=>document.title="PASS",e=>document.title="FAIL "+e.message);',
    );
    assert.equal(
      await firefoxVerdict(dir, id, path.join(root, "firefox"), uuid),
      "PASS",
    );
  }
  console.log(
    "Firefox temporary add-on restart, upgrade and paused-feed isolation passed",
  );
}
