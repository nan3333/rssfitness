// Opt in explicitly. Real Stripe sandbox subscriptions, isolated app database.
// Replay the sandbox's events with a local signature, never a staging secret.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mock } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { stripeClient } from "../lib/server/stripe.js";
import { plans, tiers } from "../lib/plans.js";
import { matchesPrice } from "../lib/server/price-catalog.js";
import { membership } from "../lib/server/membership.js";
import { isEntitled } from "../lib/server/entitlements.js";
import { POST } from "../app/api/webhooks/stripe/route.js";

assert(process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_"), "Use the RSS fitness sandbox test key");
process.env.STRIPE_WEBHOOK_SECRET = randomBytes(32).toString("hex");
process.env.DATABASE_URL = "postgresql://fixture:replace-me@fixture.invalid/fixture";
const stripe = stripeClient();
const clocks = stripe.testHelpers.testClocks;
const db = new PGlite({ extensions: { pgcrypto } });
const day = 86400;
const started = Math.floor(Date.now() / 1000);
let step = "setup";

async function advance(clock, when) {
  step = "advance clock";
  await clocks.advance(clock.id, { frozen_time: when });
  for (let i = 0; i < 90; i++) {
    await sleep(1500);
    const state = await clocks.retrieve(clock.id);
    if (state.status === "ready" && state.frozen_time === when) return;
    assert.equal(state.status, "advancing");
  }
  throw Error("Clock timed out");
}

async function replay(row, suffix, expected, at) {
  step = row.kind + " replay " + suffix + " " + expected;
  const type = "customer.subscription." + suffix;
  let event;
  for (let i = 0; i < 10 && !event; i++) {
    const page = await stripe.events.list({ type, limit: 100, created: { gte: started - 60 } });
    event = page.data.find(e => e.data.object.id === row.sub.id && !row.seen.has(e.id) &&
      e.data.object.status === row.sub.status &&
      e.data.object.cancel_at_period_end === row.sub.cancel_at_period_end);
    if (!event) await sleep(1000);
  }
  assert(event && !event.livemode, "No matching Stripe event");
  row.seen.add(event.id);
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  const response = await POST(new Request("https://example.test/api/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": signature }, body: payload,
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).duplicate, false);
  const saved = await membership(row.account);
  assert.equal(saved.status, expected);
  assert.equal(isEntitled(saved, at * 1000), expected !== "cancelled");
  return saved;
}

async function simulate(interval) {
  step = "create " + interval + " clock";
  const clock = await clocks.create({ frozen_time: started, name: "RSS fitness " + interval + " renewal QA" });
  try {
    assert.equal(clock.livemode, false);
    const rows = [];
    for (const kind of ["cancel", "renew", "decline"]) {
      step = kind + " customer";
      const customer = await stripe.customers.create({
        test_clock: clock.id, description: "RSS fitness disposable billing test",
      });
      assert(!customer.livemode && customer.test_clock === clock.id);
      const card = await stripe.paymentMethods.attach("pm_card_visa", { customer: customer.id });
      const account = randomUUID();
      await db.exec(`SET app.account_id='${account}'; INSERT INTO accounts(id) VALUES ('${account}'); RESET app.account_id`);
      await db.query("INSERT INTO stripe_customer_account_map VALUES ($1,$2)", [customer.id, account]);
      const plan = plans.find(p => p.interval === interval && p.tier === (kind === "decline" ? "plus" : "pro"));
      step = kind + " initial subscription";
      const sub = await stripe.subscriptions.create({
        customer: customer.id, default_payment_method: card.id,
        items: [{ price: process.env[plan.env] }], payment_behavior: "error_if_incomplete",
      });
      assert(!sub.livemode && sub.test_clock === clock.id && sub.status === "active");
      const row = { kind, account, card, sub, seen: new Set(), end: sub.items.data[0].current_period_end };
      rows.push(row);
      const initial = await replay(row, "created", "active", started);
      assert.equal(initial.tier, plan.tier);
      assert.equal(+initial.current_period_end, row.end * 1000);
      if (kind === "cancel") {
        row.sub = await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
        const scheduled = await replay(row, "updated", "active", row.end - 1);
        assert.equal(isEntitled(scheduled, row.end * 1000), false);
      } else if (kind === "decline") {
        step = "attach declining payment method";
        const bad = await stripe.paymentMethods.attach("pm_card_chargeCustomerFail", { customer: customer.id });
        row.sub = await stripe.subscriptions.update(sub.id, { default_payment_method: bad.id });
      }
    }
    const [cancel, renew, fail] = rows;
    const end = cancel.end;
    assert(rows.every(row => row.end === end));
    console.log(interval, "initial payments and scheduled cancellation passed");
    // Let the renewal invoices finalize and automatic payment attempts settle.
    const after = end + 4 * 3600;
    await advance(clock, after);
    for (const row of rows) row.sub = await stripe.subscriptions.retrieve(row.sub.id);
    step = "period-end cancellation";
    assert.equal(cancel.sub.status, "canceled");
    await replay(cancel, "deleted", "cancelled", after);
    assert.equal((await stripe.invoices.list({ customer: cancel.sub.customer })).data.length, 1);
    step = "renewal payment";
    assert.equal((await stripe.invoices.retrieve(renew.sub.latest_invoice)).status, "paid");
    assert(renew.sub.items.data[0].current_period_end > end);
    const renewed = await replay(renew, "updated", "active", after);
    assert.equal(+renewed.current_period_end, renew.sub.items.data[0].current_period_end * 1000);
    console.log(interval, "cancellation without renewal charge and paid renewal passed");

    step = "failed renewal";
    assert.equal(fail.sub.status, "past_due");
    const grace = await replay(fail, "updated", "grace", after);
    const cutoff = end + 7 * day;
    assert.equal(+grace.current_period_end, cutoff * 1000);
    assert.equal(isEntitled(grace, cutoff * 1000 - 1), true);
    await advance(clock, cutoff);
    assert.equal(isEntitled(await membership(fail.account), cutoff * 1000), false);
    step = "recover overdue invoice";
    fail.sub = await stripe.subscriptions.retrieve(fail.sub.id);
    assert.equal(fail.sub.status, "past_due");
    await stripe.subscriptions.update(fail.sub.id, { default_payment_method: fail.card.id });
    const invoice = await stripe.invoices.pay(fail.sub.latest_invoice, { payment_method: fail.card.id });
    assert.equal(invoice.status, "paid");
    fail.sub = await stripe.subscriptions.retrieve(fail.sub.id);
    assert.equal(fail.sub.status, "active");
    const recovered = await replay(fail, "updated", "active", cutoff);
    assert.equal(+recovered.current_period_end, fail.sub.items.data[0].current_period_end * 1000);
    console.log(interval, "decline, exact 7-day cutoff and payment recovery passed");
  } finally {
    const deleted = await clocks.del(clock.id);
    assert(deleted.deleted);
    console.log(interval, "disposable clock and customers removed");
  }
}

try {
  for (const plan of plans) {
    const price = await stripe.prices.retrieve(process.env[plan.env], { expand: ["product"] });
    assert(matchesPrice(price, plan.id, false));
    assert(price.product.active && !price.product.livemode && price.product.metadata.app === "rssfitness");
    assert.equal(price.product.name, "RSS fitness " + tiers[plan.tier].name);
    assert.equal(price.currency, "usd");
    assert.equal(price.unit_amount, Math.round(Number(tiers[plan.tier][plan.interval]) * 100));
    assert.equal(price.recurring.interval, plan.interval === "monthly" ? "month" : "year");
  }
  await migrate(db, { log() {} });
  await db.exec("SET ROLE pro_app");
  mock.method(pg.Pool.prototype, "connect", async () => ({ query: db.query.bind(db), release() {} }));
  mock.method(pg.Pool.prototype, "query", db.query.bind(db));
  for (const interval of ["monthly", "yearly"]) await simulate(interval);
} catch (error) {
  // Stripe errors can contain request details. Avoid logging raw objects.
  console.error(step, error.type || error.name, error.code, error.param, error.detail?.code,
    error.stack?.match(/test-billing-clocks\.js:\d+/)?.[0]);
  process.exitCode = 1;
} finally {
  mock.restoreAll();
  await db.close();
}
