import { plans } from "../plans.js";

// Preserve the stored "plus" tier and recognize earlier prices for Stripe
// renewals, cancellations and reconciliation after the Supporter rename.
const legacyKeys = new Map([
  ["plus-monthly", "STRIPE_LEGACY_PRICE_PLUS_MONTHLY"],
  ["plus-yearly", "STRIPE_LEGACY_PRICE_PLUS_YEARLY"],
]);

export function configuredPrices(env = process.env) {
  const prices = new Map();
  function add(key, plan) {
    const id = env[key]?.trim();
    if (!id) return;
    if (!/^price_[a-zA-Z0-9_]+$/.test(id) || prices.has(id))
      throw Error("STRIPE_NOT_CONFIGURED");
    prices.set(id, plan);
  }
  for (const plan of plans) {
    add(plan.env, plan);
    const legacy = legacyKeys.get(plan.id);
    if (legacy) add(legacy, { ...plan, env: legacy, legacy: true });
  }
  return prices;
}

export function checkoutPrice(planId, env) {
  return [...configuredPrices(env)].find(([, plan]) => !plan.legacy && plan.id === planId)?.[0];
}

export function isEntitled(row, now = Date.now()) {
  if (!row || !["active", "trialing", "grace"].includes(row.status))
    return false;
  // Locally provisioned memberships may have no billing record.
  if (!row.current_period_end)
    return row.status === "active" && process.env.NODE_ENV !== "production";
  return new Date(row.current_period_end).getTime() > now;
}

export function subscriptionState(subscription, prices = configuredPrices()) {
  const item = subscription.items?.data?.find(
    (i) => i.price?.id && prices.has(i.price.id),
  );
  const end = item?.current_period_end ?? subscription.current_period_end;
  const start = item?.current_period_start ?? subscription.current_period_start;
  const period =
    item && Number.isFinite(end) ? new Date(end * 1000).toISOString() : null;
  return {
    period,
    // Use the renewal boundary, never the delivery or retry time.
    graceUntil: period && subscription.status === "past_due" &&
      Number.isFinite(start) && start < end
      ? new Date((start + 7 * 86400) * 1000).toISOString()
      : null,
    status: period ? subscription.status : "canceled",
    tier: prices.get(item?.price.id)?.tier ?? "pro",
  };
}
