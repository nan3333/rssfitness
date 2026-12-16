export function isEntitled(row, now = Date.now()) {
  if (!row || !["active", "trialing", "grace"].includes(row.status))
    return false;
  // Locally provisioned memberships may have no billing record.
  if (!row.current_period_end)
    return row.status === "active" && process.env.NODE_ENV !== "production";
  return new Date(row.current_period_end).getTime() > now;
}

export function subscriptionState(subscription, prices) {
  const item = subscription.items?.data?.find(
    (i) => i.price?.id && prices.includes(i.price.id),
  );
  const end = item?.current_period_end ?? subscription.current_period_end;
  const period =
    item && Number.isFinite(end) ? new Date(end * 1000).toISOString() : null;
  return { period, status: period ? subscription.status : "canceled" };
}
