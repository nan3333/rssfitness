import { isEntitled, subscriptionState } from "./entitlements.js";

function verifiedState(current) {
  const state = subscriptionState(current);
  // The entitlement helper denies access to an unrecognized plan. Its
  // fallback is never proof of cancellation for checkout or data erasure.
  if (["canceled", "incomplete_expired"].includes(current.status))
    return { ...state, status: current.status };
  const item = current.items?.data?.[0];
  const end = item?.current_period_end ?? current.current_period_end;
  const start = item?.current_period_start ?? current.current_period_start;
  if (
    !["active", "trialing", "past_due", "incomplete", "unpaid", "paused"].includes(current.status) ||
    state.status !== current.status ||
    current.items?.data?.length !== 1 ||
    current.items.has_more ||
    !Number.isSafeInteger(end) ||
    end <= 0 ||
    (start != null && (!Number.isSafeInteger(start) || start <= 0 || start >= end)) ||
    (current.status === "past_due" && !state.graceUntil)
  )
    throw new Error("SUBSCRIPTION_STATE_UNRESOLVED");
  return state;
}

function cancellationAtBoundary(current, period) {
  if (current.status !== "active" || !period) return null;
  if (current.cancel_at != null)
    return current.cancel_at === Date.parse(period) / 1000 ? true : null;
  if (current.cancel_at_period_end === true) return true;
  if (current.cancel_at_period_end !== false || current.pause_collection || current.schedule)
    return null;
  return false;
}

// A schedule backfill may only annotate an already matching active period.
// Changes of plan, term or status must use full billing reconciliation.
export async function reconcileRenewal(client, accountId, current) {
  const { status, period, tier } = verifiedState(current);
  if (status !== "active") throw new Error("RENEWAL_STATE_MISMATCH");
  const flag = cancellationAtBoundary(current, period);
  const updated = await client.query(
    `UPDATE billing_subscriptions SET cancel_at_period_end=$5
      WHERE account_id=$1 AND stripe_subscription_id=$2 AND status='active'
        AND current_period_end=$3 AND tier=$4`,
    [accountId, current.id, period, tier, flag],
  );
  if (updated.rowCount !== 1) throw new Error("RENEWAL_STATE_MISMATCH");
  return flag;
}

// Call under the account lock after retrieving the authoritative subscription.
// The one-off reconciliation can shorten grace with earlier invoice evidence.
export async function synchronizeSubscription(
  client,
  { accountId, customerId, subscriptionId, current, livemode, firstUnpaid },
) {
  const owner =
    typeof current.customer === "string"
      ? current.customer
      : current.customer?.id;
  if (
    owner !== customerId ||
    current.id !== subscriptionId ||
    current.livemode !== livemode
  )
    throw new Error("SUBSCRIPTION_CUSTOMER_MISMATCH");
  const {
    period,
    status,
    tier,
    graceUntil: renewalDeadline,
  } = verifiedState(current);
  const graceUntil =
    renewalDeadline && firstUnpaid !== undefined
      ? new Date(
          Math.min(
            Date.parse(renewalDeadline),
            (firstUnpaid + 7 * 86400) * 1000,
          ),
        ).toISOString()
      : renewalDeadline;
  const updated = await client.query(
    `INSERT INTO billing_subscriptions (stripe_subscription_id, account_id, status, current_period_end, tier, grace_until, cancel_at_period_end)
   VALUES ($1, $2, $3, $4, $5, $6, $7)
   ON CONFLICT (stripe_subscription_id) DO UPDATE SET
     grace_until = CASE WHEN billing_subscriptions.status='past_due' AND EXCLUDED.status='past_due'
       THEN least(billing_subscriptions.grace_until, EXCLUDED.grace_until)
       ELSE EXCLUDED.grace_until END,
     cancel_at_period_end = EXCLUDED.cancel_at_period_end,
     tier = EXCLUDED.tier, status = EXCLUDED.status, current_period_end = EXCLUDED.current_period_end, updated_at = now()
   WHERE billing_subscriptions.account_id = EXCLUDED.account_id`,
    [subscriptionId, accountId, status, period, tier, graceUntil, cancellationAtBoundary(current, period)],
  );
  if (!updated.rowCount)
    throw new Error("BILLING_SUBSCRIPTION_OWNERSHIP_CONFLICT");
  const active = await client.query(
    `SELECT status, access_until AS current_period_end FROM billing_subscriptions
   WHERE account_id = $1 AND status IN ('active', 'trialing', 'past_due')
   ORDER BY access_until DESC NULLS LAST, (status='past_due')`,
    [accountId],
  );
  const now = Date.now();
  const entitled = active.rows.find((row) =>
    isEntitled(
      {
        ...row,
        status: row.status === "past_due" ? "grace" : row.status,
      },
      now,
    ),
  );
  const entitlementStatus = entitled
    ? entitled.status === "past_due"
      ? "grace"
      : entitled.status
    : active.rows.length
      ? "expired"
      : "cancelled";
  const periodEnd =
    entitled?.current_period_end ?? active.rows[0]?.current_period_end ?? null;
  await client.query(
    `INSERT INTO entitlements (account_id, status, current_period_end)
   VALUES ($1, $2, $3)
   ON CONFLICT (account_id) DO UPDATE SET status = EXCLUDED.status,
     current_period_end = EXCLUDED.current_period_end, updated_at = now()`,
    [accountId, entitlementStatus, periodEnd],
  );
  const attempt = current.metadata?.checkout_attempt;
  if (attempt && current.status === status) {
    await client.query(
      "DELETE FROM billing_checkout_attempts WHERE account_id=$1 AND customer_id=$2 AND attempt_id::text=$3",
      [accountId, customerId, attempt],
    );
  }
}
