import { plans, tiers } from "../plans.js";

// Prices are immutable in Stripe, but a deployment can point at the wrong
// price. Check the provider response against the same offer the reader saw.
export function matchesPrice(price, planId, live) {
  const plan = plans.find(p => p.id === planId);
  if (!plan || typeof live !== "boolean") return false;
  const cents = Math.round(Number(tiers[plan.tier][plan.interval]) * 100);
  return price?.active === true && price.livemode === live &&
    price.metadata?.app === "rssfitness" && price.metadata.plan === plan.id &&
    price.currency === "usd" && price.unit_amount === cents &&
    price.billing_scheme === "per_unit" && !price.transform_quantity &&
    price.recurring?.interval === (plan.interval === "monthly" ? "month" : "year") &&
    price.recurring.interval_count === 1 && price.recurring.usage_type === "licensed";
}
