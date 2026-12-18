import { plans } from "../plans.js";

export function configuredPrices(env = process.env) {
  const prices = new Map();
  for (const plan of plans) {
    const id = env[plan.env]?.trim();
    if (!id) continue;
    if (prices.has(id)) throw Error("STRIPE_NOT_CONFIGURED");
    prices.set(id, plan);
  }
  return prices;
}

export function checkoutPrice(planId, env) {
  return [...configuredPrices(env)].find(([, plan]) => plan.id === planId)?.[0];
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
  const period =
    item && Number.isFinite(end) ? new Date(end * 1000).toISOString() : null;
  return {
    period,
    status: period ? subscription.status : "canceled",
    tier: prices.get(item?.price.id)?.tier ?? "pro",
  };
}
