import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { stripeClient } from "../lib/server/stripe.js";
import { POST } from "../app/api/webhooks/stripe/route.js";

process.env.STRIPE_SECRET_KEY = "rk_test_fixture";
process.env.STRIPE_WEBHOOK_SECRET = randomBytes(32).toString("hex");
function deliver(livemode, secret = process.env.STRIPE_WEBHOOK_SECRET) {
  const payload = JSON.stringify({ type: "ping", livemode });
  const signature = stripeClient().webhooks.generateTestHeaderString({ payload, secret });
  return POST(new Request("https://example.test/api/webhooks/stripe", {
    method: "POST", body: payload, headers: { "stripe-signature": signature },
  }));
}
test("accept signed test callbacks and reject invalid signatures", async () => {
  assert.equal((await deliver(false)).status, 200);
  assert.equal((await deliver(false, "invalid")).status, 400);
});
test("reject live events in the sandbox even if signed", async () => {
  assert.equal((await deliver(true)).status, 400);
});
