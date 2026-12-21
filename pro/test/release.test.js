import {GET as landing} from "../app/pages-origin/[...path]/route.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { refreshMinutes } from "../worker/schedule.js";
import { isEntitled, subscriptionState, configuredPrices, checkoutPrice } from "../lib/server/entitlements.js";
import { GET } from "../app/api/cron/collect/route.js";

test("subscription status is tied to a configured plan and non-expired period", () => {
  const sub = {
    status: "active",
    items: {
      data: [{ price: { id: "price_example" }, current_period_end: 100 }],
    },
  };
  assert.equal(subscriptionState(sub, new Map()).status, "canceled");
  const { status, period } = subscriptionState(sub, configuredPrices({ STRIPE_PRICE_MONTHLY: "price_example" }));
  assert.equal(isEntitled({ status, current_period_end: period }, 50000), true);
  assert.equal(
    isEntitled({ status, current_period_end: period }, 100000),
    false,
  );
  assert.equal(
    isEntitled({ status: "grace", current_period_end: period }, 120000),
    false,
  );
});
test("checkout and webhooks agree on both intervals and reject unconfigured prices", () => {
  const env = {
    STRIPE_PRICE_MONTHLY: "price_a", STRIPE_PRICE_YEARLY: "price_b",
    STRIPE_PRICE_PLUS_MONTHLY: "price_c", STRIPE_PRICE_PLUS_YEARLY: "price_d",
  };
  const prices = configuredPrices(env);
  for (const [plan, price, tier] of [
    ["monthly", "price_a", "pro"], ["yearly", "price_b", "pro"],
    ["plus-monthly", "price_c", "plus"], ["plus-yearly", "price_d", "plus"],
  ]) {
    assert.equal(checkoutPrice(plan, env), price);
    const current = { status: "active", current_period_end: 100, items: { data: [{ price: { id: price } }] } };
    assert.equal(subscriptionState(current, prices).tier, tier);
    assert.equal(subscriptionState(current, configuredPrices({})).status, "canceled");
  }
  assert.equal(checkoutPrice("price_c", env), undefined);
  assert.equal(checkoutPrice("plus-monthly", {}), undefined);
  assert.throws(() => configuredPrices({ ...env, STRIPE_PRICE_PLUS_YEARLY: "price_a" }));
});
test("retired monthly and yearly prices preserve Supporter access without opening checkout", () => {
  const retired = {
    STRIPE_LEGACY_PRICE_PLUS_MONTHLY: "price_old_monthly",
    STRIPE_LEGACY_PRICE_PLUS_YEARLY: "price_old_yearly",
  };
  const env = {
    ...retired,
    STRIPE_PRICE_PLUS_MONTHLY: "price_new_monthly",
    STRIPE_PRICE_PLUS_YEARLY: "price_new_yearly",
  };
  for (const interval of ["monthly", "yearly"]) {
    const id = "price_old_" + interval;
    const sub = { status: "active", current_period_end: 100, items: { data: [{ price: { id } }] } };
    const state = subscriptionState(sub, configuredPrices(env));
    assert.equal(state.tier, "plus");
    const account = { status: state.status, current_period_end: state.period };
    assert.equal(isEntitled(account, 99999), true);
    assert.equal(isEntitled(account, 100000), false);
    assert.equal(checkoutPrice("plus-" + interval, env), "price_new_" + interval);
    assert.equal(checkoutPrice("plus-" + interval, retired), undefined);
    assert.equal(checkoutPrice(id, env), undefined);
    assert.equal(checkoutPrice("legacy-plus-" + interval, env), undefined);
  }
  for (const plan of ["free", undefined, "supporter", "plus", "price_new_yearly"])
    assert.equal(checkoutPrice(plan, env), undefined);
  for (const id of ["price_new_monthly", " price_old_yearly ", "prod_old", "price_", "price_bad id"])
    assert.throws(() => checkoutPrice("plus-monthly", { ...env, STRIPE_LEGACY_PRICE_PLUS_MONTHLY: id }),
      /STRIPE_NOT_CONFIGURED/);
});
test("cron fails closed and intervals are bounded", async () => {
  delete process.env.CRON_SECRET;
  const request = new Request("http://localhost/api/cron/collect");
  assert.equal((await GET(request)).status, 401);
  process.env.CRON_SECRET = "s".repeat(40);
  assert.equal((await GET(request)).status, 401);
  assert.equal(refreshMinutes("15"), 15);
  assert.throws(() => refreshMinutes("0"));
});
test("Pages receives only an allowlisted asset, never credentials or query strings",async t=>{
  process.env.PAGES_ORIGIN="https://example.github.io/reader/";
  const req=new Request("https://example.test/?code=hidden",{headers:{cookie:"private",authorization:"secret"}});
  const upstream=t.mock.method(globalThis,"fetch",async (url,options)=>{
    assert.equal(url.href,"https://example.github.io/reader/index.html");
    assert.equal(options.headers,undefined);
    assert.equal(options.redirect,"error");
    return new Response("ok");
  });
  assert.equal((await landing(req,{params:{path:["index.html"]}})).status,200);
  assert.equal((await landing(req,{params:{path:[".env.local"]}})).status,404);
  assert.equal(upstream.mock.callCount(),1);
});
