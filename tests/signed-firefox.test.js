import assert from "node:assert/strict";
import test from "node:test";
import { zipSync, strToU8 } from "fflate";
import { checkInstalled, checkPayload } from "./signed-firefox.js";

const version = "0.5.6";
const id = "staging@rss.fitness";
const manifest = {
  version,
  name: "RSS fitness (Staging)",
  browser_specific_settings: { gecko: { id } },
  permissions: ["alarms"],
  optional_host_permissions: ["https://*/*", "http://*/*"],
};
const payload = {
  "manifest.json": strToU8(JSON.stringify(manifest)),
  "pro.js": strToU8("https://rssfitness-22ma.vercel.app"),
};
// These inert bytes exercise only archive filtering. A trusted signature
// result must come from Firefox, never from the existence of these files.
const wrapper = Object.fromEntries(
  ["manifest.mf", "mozilla.sf", "mozilla.rsa", "cose.manifest", "cose.sig"].map(
    (name) => ["META-INF/" + name, strToU8("fixture")],
  ),
);
const pack = (additions) => zipSync({ ...payload, ...wrapper, ...additions });

test("Firefox archive check permits signature metadata but rejects an unsigned or changed payload", () => {
  const zip = zipSync(payload);
  assert.match(checkPayload(zip, pack(), version), /^[a-f0-9]{64}$/);
  assert.throws(() => checkPayload(zip, zip, version), /Missing Mozilla/);
  for (const additions of [
    { "pro.js": strToU8("different") },
    { "META-INF/mozilla.rsa": new Uint8Array() },
    { "META-INF/other.js": strToU8("extra") },
    { "extra.js": strToU8("extra") },
    { "../pro.js": strToU8("escape") },
    { "PRO.js": strToU8("case collision") },
  ])
    assert.throws(() => checkPayload(zip, pack(additions), version));
});

test("Firefox rejects matching bundles with a foreign identity, version, host or permission", () => {
  for (const patch of [
    { name: "RSS fitness" },
    { browser_specific_settings: { gecko: { id: "other@rss.fitness" } } },
    { version: "0.5.7" },
    { host_permissions: ["https://example.com/*"] },
    { permissions: ["alarms", "storage"] },
  ]) {
    const change = {
      "manifest.json": strToU8(JSON.stringify({ ...manifest, ...patch })),
    };
    assert.throws(() =>
      checkPayload(zipSync({ ...payload, ...change }), pack(change), version),
    );
  }
  const change = { "pro.js": strToU8("https://rss.fitness") };
  assert.throws(
    () =>
      checkPayload(zipSync({ ...payload, ...change }), pack(change), version),
    /origin/,
  );
});

test("Firefox acceptance requires a single active, signed, installed staging version", () => {
  const row = {
    id,
    version,
    location: "app-profile",
    active: true,
    signedState: 2,
  };
  checkInstalled([row], version);
  for (const patch of [
    { signedState: -1 },
    { signedState: 0 },
    { signedState: undefined },
    { location: "app-temporary" },
    { id: "production" },
    { active: false },
    { version: "0.5.5" },
  ])
    assert.throws(() => checkInstalled([{ ...row, ...patch }], version));
  assert.throws(() => checkInstalled([row, row], version));
});
