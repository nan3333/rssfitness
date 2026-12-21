import assert from "node:assert/strict";
import test from "node:test";
import { plans, tiers } from "../lib/plans.js";
import { matchesPrice } from "../lib/server/price-catalog.js";

test("Free stays local and the two paid tiers each have one monthly and yearly price", () => {
  assert.deepEqual(tiers, {
    pro: { name: "Pro", feedLimit: 100, monthly: "2.99", yearly: "29.99" },
    plus: { name: "Supporter", feedLimit: 500, monthly: "7.99", yearly: "79.99" },
  });
  assert.deepEqual(plans.map(p => p.id), ["monthly", "yearly", "plus-monthly", "plus-yearly"]);
  for (const [index, plan] of plans.entries()) {
    const price = {
      active: true, livemode: false, billing_scheme: "per_unit", currency: "usd",
      metadata: { app: "rssfitness", plan: plan.id },
      unit_amount: [299, 2999, 799, 7999][index],
      recurring: { interval: index % 2 ? "year" : "month", interval_count: 1, usage_type: "licensed" },
    };
    assert(matchesPrice(price, plan.id, false));
    assert(matchesPrice({ ...price, livemode: true }, plan.id, true));
    for (const id of ["free", "other", plans[(index + 1) % 4].id]) assert(!matchesPrice(price, id, false));
    for (const patch of [
      { active: false }, { livemode: true }, { currency: "eur" }, { billing_scheme: "tiered" },
      { metadata: undefined }, { metadata: { app: "other", plan: plan.id } },
      { metadata: { app: "rssfitness", plan: "unknown" } },
      { unit_amount: index % 2 ? 5999 : 599 }, { transform_quantity: { divide_by: 2 } }, { recurring: null },
      { recurring: { ...price.recurring, usage_type: "metered" } },
      { recurring: { ...price.recurring, interval_count: 2 } },
      { recurring: { ...price.recurring, interval: "week" } },
    ]) assert(!matchesPrice({ ...price, ...patch }, plan.id, false));
  }
});
