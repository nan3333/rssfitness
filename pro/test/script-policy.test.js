import assert from "node:assert/strict";
import test from "node:test";
import { NextResponse } from "next/server.js";
import { getScriptNonceFromHeaders } from "next/dist/server/app-render/get-script-nonce-from-header.js";
import { scriptPolicy } from "../lib/server/script-policy.js";

test("Next can nonce framework scripts when either request policy header is dropped", () => {
  const primary = "content-security-policy";
  const trial = "content-security-policy-report-only";
  const { headers, policy } = scriptPolicy({
    "x-nonce": "forged",
    [primary]: "script-src 'nonce-forged'",
    [trial]: "script-src 'nonce-forged'",
  });
  const response = NextResponse.next({ request: { headers } });
  const forwarded = name => response.headers.get("x-middleware-request-" + name);
  const nonce = forwarded("x-nonce");
  assert.match(nonce, /^[A-Za-z0-9+/]{32}$/);
  assert.equal(policy, `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; report-to local-trial`);
  // The custom header alone reaches app components but cannot nonce Next's scripts.
  assert.equal(getScriptNonceFromHeaders({ "x-nonce": nonce }), undefined);
  for (const name of [primary, trial]) {
    assert.equal(getScriptNonceFromHeaders({ [name]: forwarded(name) }), nonce, name);
    assert.equal(forwarded(name), policy);
  }
});
