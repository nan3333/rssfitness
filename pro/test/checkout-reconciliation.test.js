import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import pg from "pg";
import { migrate } from "../db/migrate.js";
import { stripeClient } from "../lib/server/stripe.js";
import { membership } from "../lib/server/membership.js";
import { POST as webhook } from "../app/api/webhooks/stripe/route.js";
import { reconcileOverdue, reconcileRenewals } from "../scripts/reconcile-overdue.js";

test("one payable checkout survives retries, plan changes and a delayed webhook", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  await db.exec("SET ROLE pro_app");
  // PGlite has one connection. Serialize individual SQL transactions only,
  // so both requests can reserve before either resolves its checkout.
  let available = Promise.resolve();
  t.mock.method(pg.Pool.prototype, "connect", async () => {
    const prev = available;
    let release;
    available = new Promise((resolve) => {
      release = resolve;
    });
    await prev;
    return { query: db.query.bind(db), release };
  });
  t.mock.method(pg.Pool.prototype, "query", db.query.bind(db));
  Object.assign(process.env, {
    DATABASE_URL: "postgres://test:replace-me@fixture.invalid/db",
    VERCEL_ENV: "preview",
    CLERK_SECRET_KEY: "fixture",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "fixture",
    STRIPE_SECRET_KEY: "rk_test_fixture",
    STRIPE_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
    STRIPE_PRICE_MONTHLY: "price_first",
    STRIPE_PRICE_YEARLY: "price_second",
    STRIPE_PRICE_PLUS_MONTHLY: "price_supporter",
    STRIPE_PRICE_PLUS_YEARLY: "price_supporter_year",
    STRIPE_LEGACY_PRICE_PLUS_MONTHLY: "price_previous",
    STRIPE_LEGACY_PRICE_PLUS_YEARLY: "price_previous_year",
    PUBLIC_APP_URL: "https://reader.test",
  });
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== "@clerk/nextjs/server") return next(name, context);
      const mock =
        'export const auth=async()=>({userId:"alice",isAuthenticated:true}), currentUser=async()=>null;';
      return {
        url: "data:text/javascript," + encodeURIComponent(mock),
        shortCircuit: true,
      };
    },
  });
  const { POST } = await import("../app/api/v1/billing/checkout/route.js");
  const { GET: billingStatus } = await import("../app/api/v1/billing/status/route.js");
  const { POST: openPortal } = await import("../app/api/v1/billing/portal/route.js");
  const status = async () => {
    const response = await billingStatus();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return response.json();
  };
  const { GET } = await import("../app/api/v1/library/route.js");
  const { resolveAccount, digest } = await import("../lib/server/auth.js");
  hooks.deregister();
  const account = await resolveAccount("alice");
  const stripe = stripeClient();
  const customer = "cus_synthetic";
  const sessions = new Map();
  let loseResponse = true;
  const calls = [];
  const api = stripe.checkout.sessions;
  const customers = t.mock.method(stripe.customers, "create", async () => ({ id: customer }));
  const catalog = new Map([
    ["price_first", [299, "month", "monthly"]],
    ["price_second", [2999, "year", "yearly"]],
    ["price_supporter", [799, "month", "plus-monthly"]],
    ["price_supporter_year", [7999, "year", "plus-yearly"]],
  ]);
  let override;
  t.mock.method(stripe.prices, "retrieve", async id => {
    if (override instanceof Error) throw override;
    const [unit_amount, interval, plan] = catalog.get(id);
    return {
      id, active: true, livemode: false, currency: "usd", unit_amount,
      metadata: { app: "rssfitness", plan },
      recurring: { interval, interval_count: 1, usage_type: "licensed" },
      billing_scheme: "per_unit", ...override,
    };
  });
  t.mock.method(api, "create", async (body, { idempotencyKey }) => {
    calls.push(idempotencyKey);
    const id = body.client_reference_id;
    if (!sessions.has(id)) {
      assert.ok([...sessions.values()].every((s) => s.status === "expired"));
      assert.equal(body.subscription_data.metadata.checkout_attempt, id);
      sessions.set(id, {
        id,
        price: body.line_items[0].price,
        status: "open",
        customer,
        mode: "subscription",
        livemode: false,
        client_reference_id: id,
        url: "https://checkout.test/" + id,
      });
    }
    if (loseResponse) {
      loseResponse = false;
      throw Error("lost");
    }
    return sessions.get(id);
  });
  t.mock.method(api, "retrieve", async (id) => sessions.get(id));
  t.mock.method(api, "expire", async (id) =>
    Object.assign(sessions.get(id), { status: "expired" }),
  );
  const checkout = (plan) =>
    POST(
      new Request("https://reader.test/api/v1/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan }),
      }),
    );
  assert.equal((await checkout("bad")).status, 400);
  assert.equal((await checkout("free")).status, 400);
  assert.equal((await checkout("price_previous")).status, 400);
  for (override of [
    { metadata: { app: "another-product", plan: "monthly" } },
    { id: "price_other" }, { unit_amount: 599 }, { active: false }, { livemode: true },
    { currency: "cad" }, new Error("sensitive provider failure"),
  ]) {
    const blocked = await checkout("plus-monthly");
    assert.equal(blocked.status, 503);
    assert.deepEqual(await blocked.json(), { error: "CHECKOUT_UNAVAILABLE" });
  }
  override = undefined;
  assert.equal(customers.mock.callCount(), 0);
  assert.equal(calls.length, 0);
  assert.equal((await checkout("monthly")).status, 500);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 600_000);
  const tabs = await Promise.all([checkout("monthly"), checkout("monthly")]);
  clock.mock.restore();
  assert.deepEqual(
    tabs.map((r) => r.status),
    [200, 200],
  );
  assert.equal((await tabs[0].json()).url, (await tabs[1].json()).url);
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls).size, 1);
  assert.equal(sessions.size, 1);
  const change = await checkout("yearly");
  assert.equal(change.status, 200);
  const [old, current] = [...sessions.values()];
  assert.equal(old.status, "expired");
  assert.equal(current.status, "open");
  assert.equal((await change.json()).url, current.url);
  current.status = "complete";
  current.subscription = "sub_realized";
  assert.equal((await checkout("monthly")).status, 409);
  assert.equal(sessions.size, 2);

  const day = 86400,
    start = Math.floor(now / 1000) - day;
  const sub = {
    id: current.subscription,
    customer,
    status: "active",
    livemode: false,
    metadata: { checkout_attempt: current.id },
    items: {
      data: [
        {
          price: { id: "price_second" },
          current_period_start: start,
          current_period_end: start + 365 * day,
        },
      ],
    },
  };
  const retrieval = t.mock.method(
    stripe.subscriptions,
    "retrieve",
    async () => sub,
  );
  const deliver = async (id, expectedStatus = 200) => {
    const body = JSON.stringify({
      id,
      type: "customer.subscription.updated",
      livemode: false,
      data: { object: sub },
    });
    const signature = stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: process.env.STRIPE_WEBHOOK_SECRET,
    });
    const result = await webhook(
      new Request("https://reader.test/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": signature },
        body,
      }),
    );
    assert.equal(result.status, expectedStatus);
    return result.json();
  };
  assert.equal((await deliver("evt_active")).duplicate, false);
  assert.equal((await checkout("monthly")).status, 409);
  assert.equal((await membership(account)).status, "active");
  // The first delivery had no schedule. A manual refresh verifies live
  // provider state without reusing a signed event or changing entitlement.
  const legacy = await status();
  assert.equal(legacy.cancelAtPeriodEnd, null);
  assert.equal(legacy.status, "active");
  let marker;
  t.mock.method(stripe.billingPortal.sessions, "create", async (details) => {
    assert.equal(details.customer, customer);
    const url = new URL(details.return_url);
    assert.equal(url.origin + url.pathname, "https://reader.test/pro/account");
    assert.equal(url.searchParams.get("billing"), "return");
    marker = Number(url.searchParams.get("since"));
    assert(Number.isSafeInteger(marker) && marker >= Date.parse(legacy.billingUpdatedAt));
    return { url: "https://portal.test/" };
  });
  assert.equal((await openPortal()).status, 200);
  sub.cancel_at_period_end = true;
  assert.deepEqual(await reconcileRenewals(stripe), {
    apply:false, inspected:1, active:1, unknown:0, changedAccounts:1,
  });
  assert.deepEqual(await status(), legacy);
  const period = sub.items.data[0].current_period_end;
  sub.items.data[0].current_period_end++;
  await assert.rejects(reconcileRenewals(stripe, true), /RENEWAL_STATE_MISMATCH/);
  sub.items.data[0].current_period_end = period;
  sub.customer = "cus_wrong";
  await assert.rejects(reconcileRenewals(stripe, true), /INCOMPLETE/);
  sub.customer = customer;
  assert.deepEqual(await status(), legacy);
  assert.equal((await reconcileRenewals(stripe, true)).changedAccounts, 1);
  assert.equal((await reconcileRenewals(stripe, true)).changedAccounts, 0);
  assert.deepEqual(await status(), { ...legacy, cancelAtPeriodEnd: true });
  sub.cancel_at_period_end = false;
  assert.equal((await reconcileRenewals(stripe, true)).changedAccounts, 1);
  assert.deepEqual(await status(), { ...legacy, cancelAtPeriodEnd: false });
  await db.exec(`SET app.account_id='${account}'`);
  assert.equal(
    (await db.query("SELECT * FROM billing_checkout_attempts")).rows.length,
    0,
  );
  assert.equal(
    (await db.query("SELECT * FROM billing_subscriptions")).rows.length,
    1,
  );
  // After a successful checkout the reservation is gone. A configuration
  // change or incomplete provider response must never simulate cancellation.
  const paidItem = sub.items.data[0];
  const priorCalls = calls.length;
  for (const invalid of [
    { price: { id: "price_retired" } },
    { current_period_end: undefined },
    { current_period_end: 0 },
    { current_period_end: start },
    { current_period_end: start + 0.5 },
  ]) {
    sub.items.data[0] = { ...paidItem, ...invalid };
    assert.deepEqual(await deliver("evt_due", 503), {
      error: "WEBHOOK_PROCESSING_FAILED",
    });
    const kept = await membership(account);
    assert.equal(kept.status, "active");
    assert.equal(+kept.current_period_end, paidItem.current_period_end * 1000);
    assert.deepEqual(
      (await db.query("SELECT status FROM billing_subscriptions")).rows,
      [{ status: "active" }],
    );
    assert.equal((await checkout("monthly")).status, 409);
    assert.equal(calls.length, priorCalls);
  }
  sub.items.data[0] = paidItem;
  sub.status = "past_due";
  // The failure rolls back the processed event record, allowing redelivery.
  assert.equal((await deliver("evt_due")).duplicate, false);
  assert.equal((await checkout("yearly")).status, 409);
  const before = retrieval.mock.callCount();
  assert.equal((await deliver("evt_due")).duplicate, true);
  assert.equal(retrieval.mock.callCount(), before);
  assert.equal((await membership(account)).status, "grace");
  assert.equal((await status()).cancelAtPeriodEnd, null);
  assert.equal((await status()).billingUpdatedAt, null);

  // Simulate legacy renewal data. The latest service period started one day
  // ago but the oldest unpaid renewal was eight days ago.
  const renewal = (stamp) => ({
    customer,
    livemode: false,
    status: "open",
    billing_reason: "subscription_cycle",
    amount_remaining: 1000,
    parent: { subscription_details: { subscription: sub.id } },
    lines: {
      has_more: false,
      data: [
        {
          period: { start: stamp, end: stamp + day * 365 },
          parent: {
            subscription_item_details: {
              subscription: sub.id,
              proration: false,
            },
          },
        },
      ],
    },
  });
  const invoices = [];
  t.mock.method(stripe.invoices, "list", () => invoices);
  await assert.rejects(reconcileOverdue(stripe, true), /INCOMPLETE/);
  invoices.push(renewal(start), renewal(start - 7 * day));
  invoices[0].customer = "other";
  await assert.rejects(reconcileOverdue(stripe, true), /INCOMPLETE/);
  invoices[0].customer = customer;
  assert.equal((await reconcileOverdue(stripe)).changedAccounts, 1);
  assert.equal((await membership(account)).status, "grace");
  assert.equal((await reconcileOverdue(stripe, true)).changedAccounts, 1);
  assert.equal((await reconcileOverdue(stripe, true)).changedAccounts, 0);
  const expired = await membership(account);
  assert.equal(expired.status, "expired");
  assert.equal(+expired.current_period_end, start * 1000);
  assert.equal(
    (await db.query("SELECT * FROM processed_webhook_events")).rows.length,
    2,
  );
  const token = randomBytes(32).toString("base64url"),
    device = randomUUID();
  await db.query(
    "INSERT INTO devices(id,account_id,platform) VALUES ($1,$2,'chrome')",
    [device, account],
  );
  await db.query(
    "INSERT INTO device_access_tokens(token_hash,account_id,device_id,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
    [digest(token), account, device],
  );
  for (const headers of [{}, { authorization: "Bearer " + token }])
    assert.equal(
      (
        await GET(
          new Request("https://reader.test/api/v1/library", { headers }),
        )
      ).status,
      402,
    );
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  assert.equal(
    (await db.query("SELECT can_collect_account($1) AS allowed", [account]))
      .rows[0].allowed,
    false,
  );
  await db.exec("RESET ROLE; SET ROLE pro_app");
  sub.status = "canceled";
  sub.items.data = [];
  assert.equal((await deliver("evt_ended")).duplicate, false);
  assert.equal((await membership(account)).status, "cancelled");
  assert.equal((await deliver("evt_ended")).duplicate, true);

  await t.test("a retired reservation is reconciled before issuing Supporter checkout", async () => {
    // Simulate a pre-cutover attempt whose create response never arrived.
    await db.exec(`SET app.account_id='${account}'`);
    const { rows: [{ attempt_id }] } = await db.query(
      "INSERT INTO billing_checkout_attempts(account_id,customer_id,price_id) VALUES($1,$2,'price_previous') RETURNING attempt_id",
      [account, customer],
    );
    const before = calls.length;
    assert.equal((await checkout("plus-monthly")).status, 503);
    assert.equal(calls.length, before);
    assert.deepEqual((await db.query("SELECT attempt_id, session_id FROM billing_checkout_attempts")).rows,
      [{ attempt_id, session_id: null }]);

    // Recover the known open session. The old tab must close first.
    sessions.clear();
    sessions.set(attempt_id, {
      ...old, id: attempt_id, client_reference_id: attempt_id, price: "price_previous",
      url: "https://checkout.test/" + attempt_id, status: "open",
    });
    await db.query("UPDATE billing_checkout_attempts SET session_id=$1 WHERE account_id=$2", [attempt_id, account]);
    const replacement = await checkout("plus-monthly");
    assert.equal(replacement.status, 200);
    assert.equal(sessions.get(attempt_id).status, "expired");
    const issued = [...sessions.values()].find(s => s.status === "open");
    assert.equal(issued.price, "price_supporter");
    assert.equal((await replacement.json()).url, issued.url);
    const annual = await checkout("plus-yearly");
    assert.equal(annual.status, 200);
    assert.equal(issued.status, "expired");
    const yearly = [...sessions.values()].find(s => s.status === "open");
    assert.equal(yearly.price, "price_supporter_year");
    assert.equal((await annual.json()).url, yearly.url);
  });
});
