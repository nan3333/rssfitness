import assert from "node:assert/strict";
import test from "node:test";
import { NextResponse } from "next/server.js";
import { getScriptNonceFromHeaders } from "next/dist/server/app-render/get-script-nonce-from-header.js";
import { scriptPolicy } from "../lib/server/script-policy.js";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import nonceLoader from "../scripts/nonce-loader.cjs";

test("every App Router page is in the nonce proxy scope", () => {
  const pages = readdirSync(new URL("../app/", import.meta.url), { recursive: true })
    .map(path => path.replaceAll("\\", "/")).filter(path => /(^|\/)page\.[jt]sx?$/.test(path));
  assert.ok(pages.length);
  for (const page of pages)
    assert.match(page, /^(?:pro\/(?:[^/]+\/)*|(?:support|demo)\/)page\.[jt]sx?$/, page);
});

test("Next can nonce framework scripts when either request policy header is dropped", () => {
  const primary = "content-security-policy";
  const trial = "content-security-policy-report-only";
  const { headers, policy } = scriptPolicy({
    "x-nonce": "forged",
    "x-rss-script-policy": "script-src 'nonce-forged'",
    [primary]: "script-src 'nonce-forged'",
    [trial]: "script-src 'nonce-forged'",
  });
  const response = NextResponse.next({ request: { headers } });
  const forwarded = name => response.headers.get("x-middleware-request-" + name);
  const nonce = forwarded("x-nonce");
  assert.match(nonce, /^[A-Za-z0-9+/]{32}$/);
  assert.equal(forwarded("x-rss-script-policy"), policy);
  assert.equal(policy, `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; report-to local-trial`);
  // The custom header alone reaches app components but cannot nonce Next's scripts.
  assert.equal(getScriptNonceFromHeaders({ "x-nonce": nonce }), undefined);
  for (const name of [primary, trial]) {
    assert.equal(getScriptNonceFromHeaders({ [name]: forwarded(name) }), nonce, name);
    assert.equal(forwarded(name), policy);
  }
});

test("the bundled Next parser uses the generated policy even when both CSP headers are lost", async () => {
  const resourcePath = createRequire(import.meta.url).resolve("next/dist/esm/server/app-render/get-script-nonce-from-header.js");
  const source = readFileSync(resourcePath, "utf8");
  const transform = text => nonceLoader.call({ resourcePath }, text);
  assert.throws(() => transform("unknown parser"), /Review/);
  assert.throws(() => transform(source + source), /Review/);
  const adapted = await import("data:text/javascript;base64," + Buffer.from(transform(source)).toString("base64"));
  const { headers } = scriptPolicy({ "x-rss-script-policy": "script-src 'nonce-forged'" });
  const filtered = { "x-rss-script-policy": headers.get("x-rss-script-policy") };
  assert.equal(getScriptNonceFromHeaders(filtered), undefined);
  assert.equal(adapted.getScriptNonceFromHeaders(filtered), headers.get("x-nonce"));
  assert.equal(adapted.getScriptNonceFromHeaders({ ...filtered, "content-security-policy": "base-uri 'self'" }),
    headers.get("x-nonce"));
  assert.equal(adapted.getScriptNonceFromHeaders({ "x-rss-script-policy": "script-src 'nonce-bad<value'" }), undefined);
});
