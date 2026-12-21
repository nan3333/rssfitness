import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { stripeClient } from "../lib/server/stripe.js";
import { membership } from "../lib/server/membership.js";
import { isEntitled } from "../lib/server/entitlements.js";
import { POST } from "../app/api/webhooks/stripe/route.js";

test("subscription expiry, replay and bounded failed-renewal grace", async (t) => {
  // Use the real webhook, Stripe signature verification and migrated SQL in isolation.
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = crypto.randomUUID();
  await db.exec(`SET ROLE pro_app; SET app.account_id='${account}';
    INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO stripe_customer_account_map VALUES ('cus_fixture','${account}');
    RESET app.account_id`);
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    query: db.query.bind(db), release() {},
  }));
  t.mock.method(pg.Pool.prototype, "query", db.query.bind(db));
  process.env.DATABASE_URL = "postgres://fixture:replace-me@localhost/fixture";
  process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_fixture";
  process.env.STRIPE_PRICE_MONTHLY = "price_fixture";
  process.env.STRIPE_PRICE_PLUS_YEARLY = "price_plus_fixture";
  const stripe = stripeClient();
  const end = Math.floor(Date.now() / 1000) + 30 * 86400;
  const scheduled = {
    id: "sub_fixture", customer: "cus_fixture", status: "active", livemode: false,
    cancel_at_period_end: true,
    items: { data: [{ price: { id: "price_fixture" }, current_period_end: end }] },
  };
  let current = scheduled;
  t.mock.method(stripe.subscriptions, "retrieve", async () => current);
  async function deliver(id, type, object) {
    const payload = JSON.stringify({
      id, type: "customer.subscription." + type, livemode: false, data: { object },
    });
    const signature = stripe.webhooks.generateTestHeaderString({
      payload, secret: process.env.STRIPE_WEBHOOK_SECRET,
    });
    const response = await POST(new Request("https://example.test/api/webhooks/stripe", {
      method: "POST", headers: { "stripe-signature": signature }, body: payload,
    }));
    assert.equal(response.status, 200);
    return response.json();
  }
  await deliver("evt_schedule", "updated", scheduled);
  const row = await membership(account);
  assert.equal(row.cancel_at_period_end, true);
  assert.equal(isEntitled(row, end * 1000 - 1), true);
  assert.equal(isEntitled(row, end * 1000), false);
  assert.equal(isEntitled(row, end * 1000 + 86400000), false);

  current = { ...scheduled, cancel_at_period_end: false, cancel_at: null };
  await deliver("evt_resume", "updated", current);
  assert.equal((await membership(account)).cancel_at_period_end, false);
  // The retrieved subscription wins even over a signed, delayed update.
  await deliver("evt_delayed_schedule", "updated", scheduled);
  assert.equal((await membership(account)).cancel_at_period_end, false);
  assert.equal((await deliver("evt_schedule", "updated", scheduled)).duplicate, true);
  assert.equal((await membership(account)).cancel_at_period_end, false);
  current = { ...current, cancel_at: end - 600 };
  await deliver("evt_custom", "updated", current);
  assert.equal((await membership(account)).cancel_at_period_end, null);
  current = { ...current, cancel_at: end };
  await deliver("evt_explicit", "updated", current);
  assert.equal((await membership(account)).cancel_at_period_end, true);
  // Never describe a second overlapping subscription as the whole account.
  current = { ...scheduled, id: "sub_overlap", cancel_at_period_end: false };
  await deliver("evt_overlap", "created", current);
  assert.equal((await membership(account)).cancel_at_period_end, null);
  current = { ...current, status: "canceled" };
  await deliver("evt_overlap_end", "deleted", current);
  assert.equal((await membership(account)).cancel_at_period_end, true);

  current = { ...scheduled, status: "canceled", ended_at: end };
  await deliver("evt_end", "deleted", current);
  assert.equal((await membership(account)).status, "cancelled");
  assert.equal((await membership(account)).cancel_at_period_end, null);
  assert.equal((await deliver("evt_end", "deleted", current)).duplicate, true);
  await deliver("evt_late", "updated", scheduled);
  assert.equal(isEntitled(await membership(account)), false);

  await t.test("signed updates for a previous price keep Supporter access until cancellation", async () => {
    process.env.STRIPE_LEGACY_PRICE_PLUS_YEARLY = "price_previous_year";
    current = {
      ...scheduled, id: "sub_previous",
      items: { data: [{ price: { id: "price_previous_year" }, current_period_end: end }] },
    };
    await deliver("evt_previous", "updated", current);
    const row = await membership(account);
    assert.equal(row.tier, "plus");
    assert.equal(row.cancel_at_period_end, true);
    assert.equal(isEntitled(row, end * 1000 - 1), true);
    assert.equal(isEntitled(row, end * 1000), false);
    const previous = current;
    current = { ...current, status: "canceled", ended_at: end };
    await deliver("evt_previous_end", "deleted", current);
    assert.equal((await deliver("evt_previous", "updated", previous)).duplicate, true);
    await deliver("evt_previous_delayed", "updated", previous);
    assert.equal((await membership(account)).status, "cancelled");
  });

  const day = 86400;
  const now = Math.floor(Date.now() / 1000);
  function unpaid(start) {
    return {
      ...scheduled, id: "sub_plus", cancel_at_period_end: false, status: "past_due",
      items: { data: [{
        price: { id: "price_plus_fixture" },
        current_period_start: start, current_period_end: start + 365 * day,
      }] },
    };
  }
  // Delayed delivery and even a later period while still delinquent must
  // never extend the original deadline. Paid recovery resets it.
  current = unpaid(now - 6 * day);
  await deliver("evt_failure", "updated", current);
  const grace = await membership(account);
  assert.equal(grace.status, "grace");
  assert.equal(grace.tier, "plus");
  assert.equal(grace.payment_due, true);
  assert.equal(grace.cancel_at_period_end, null);
  assert.equal(+grace.current_period_end, (now + day) * 1000);
  current = unpaid(now);
  await deliver("evt_retry", "updated", current);
  assert.equal(+(await membership(account)).current_period_end, +grace.current_period_end);
  current = { ...current, status: "active" };
  await deliver("evt_recovered", "updated", current);
  const paid = await membership(account);
  assert.equal(paid.status, "active");
  assert.equal(paid.payment_due, false);
  assert.equal(+paid.current_period_end, (now + 365 * day) * 1000);
  current = unpaid(now - 8 * day);
  await deliver("evt_overdue", "updated", current);
  const expired = await membership(account);
  assert.equal(expired.status, "expired");
  assert.equal(expired.payment_due, true);
  assert.equal(expired.tier, "pro");
  assert.equal(isEntitled(expired), false);
  current = { ...scheduled, cancel_at_period_end: false };
  await deliver("evt_other_plan", "created", current);
  const overlap = await membership(account);
  assert.equal(isEntitled(overlap), true);
  assert.equal(overlap.tier, "pro");
  assert.equal(+overlap.current_period_end, end * 1000);
});
