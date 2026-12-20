import { transaction } from "./db.js";
import { tiers } from "../plans.js";

// Check Plus independently from the longest entitlement period. Overlapping
// subscriptions revert to Pro as soon as the last Plus period expires.
const tierSql = `CASE WHEN EXISTS (
  SELECT 1 FROM billing_subscriptions
  WHERE account_id=$1 AND tier='plus' AND status IN ('active','trialing','past_due')
    AND access_until > now()
) THEN 'plus' ELSE 'pro' END`;

// Called under the same account lock as the webhook and feed writes.
export async function feedCapacity(client, accountId) {
  const {
    rows: [row],
  } = await client.query(
    `SELECT ${tierSql} AS tier,
       (SELECT count(*) FROM public_feed_memberships WHERE account_id=$1 AND removed_at IS NULL) AS public_count,
       (SELECT count(*) FROM private_feeds WHERE account_id=$1 AND removed_at IS NULL) AS private_count`,
    [accountId],
  );
  const privateCount = Number(row.private_count);
  const total = Number(row.public_count) + privateCount;
  return {
    remaining: Math.max(0, tiers[row.tier].feedLimit - total),
    privateCount,
  };
}

export async function membership(accountId) {
  const result = await transaction(
    (client) =>
      client.query(
        `SELECT e.status,e.current_period_end,c.stripe_customer_id,${tierSql} AS tier,
          b.payment_due, b.cancel_at_period_end, b.billing_updated_at
       FROM accounts a LEFT JOIN entitlements e ON e.account_id=a.id
       CROSS JOIN LATERAL (
         SELECT count(*) FILTER (WHERE s.status='past_due') > 0 AS payment_due,
           CASE WHEN count(*)=1 THEN max(s.updated_at) END AS billing_updated_at,
           CASE WHEN count(*)=1 THEN bool_or(s.cancel_at_period_end) FILTER (
             WHERE s.status='active' AND e.status='active'
               AND s.access_until=e.current_period_end AND s.access_until>now()
           ) END AS cancel_at_period_end
         FROM billing_subscriptions s
         WHERE s.account_id=a.id AND s.status NOT IN ('canceled','incomplete_expired')
       ) b
       LEFT JOIN billing_customers c ON c.account_id=a.id WHERE a.id=$1`,
        [accountId],
      ),
    { accountId },
  );
  return result.rows[0];
}
