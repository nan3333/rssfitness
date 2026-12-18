import {
  isEntitled,
  subscriptionState,
} from "../../../../lib/server/entitlements.js";
import { query, transaction } from "../../../../lib/server/db.js";
import { paymentsDisabled } from "../../../../lib/server/production.js";
import { stripeClient } from "../../../../lib/server/stripe.js";
import { errorResponse, json, readText } from "../../../../lib/server/http.js";

export const runtime = "nodejs";

export async function POST(request) {
  if (paymentsDisabled()) return json({ error: "PAYMENTS_DISABLED" }, 503);
  const signature = request.headers.get("stripe-signature");
  if (
    !signature ||
    !process.env.STRIPE_WEBHOOK_SECRET ||
    !process.env.STRIPE_SECRET_KEY
  )
    return json({ error: "WEBHOOK_NOT_CONFIGURED" }, 503);
  let raw;
  try {
    raw = await readText(request, 256_000);
  } catch (error) {
    return errorResponse(error);
  }

  let event;
  try {
    event = stripeClient().webhooks.constructEvent(
      raw,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch {
    return json({ error: "INVALID_WEBHOOK_SIGNATURE" }, 400);
  }

  if (event.livemode !== /^[rs]k_live_/.test(process.env.STRIPE_SECRET_KEY))
    return json({ error: "WEBHOOK_MODE_MISMATCH" }, 400);
  if (!event.type.startsWith("customer.subscription."))
    return json({ received: true });
  const eventSubscription = event.data.object;
  const subscriptionId = eventSubscription?.id;
  const customerId =
    typeof eventSubscription?.customer === "string"
      ? eventSubscription.customer
      : eventSubscription?.customer?.id;
  if (!subscriptionId || !customerId)
    return json({ error: "INVALID_SUBSCRIPTION_EVENT" }, 400);

  const mapped = await query(
    "SELECT account_id FROM stripe_customer_account_map WHERE stripe_customer_id = $1 LIMIT 1",
    [customerId],
  );
  const accountId = mapped.rows[0]?.account_id;
  if (!accountId) return json({ received: true });

  try {
    const result = await transaction(
      async (client) => {
        // Serialize per account before retrieving state. Retries and out-of-order
        // notifications must never restore an older plan.
        await client.query("SELECT id FROM accounts WHERE id=$1 FOR UPDATE", [
          accountId,
        ]);
        const inserted = await client.query(
          `INSERT INTO processed_webhook_events (event_id, event_type) VALUES ($1, $2)
         ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
          [event.id, event.type],
        );
        if (!inserted.rowCount) return { duplicate: true };
        let current = eventSubscription;
        try {
          current = await stripeClient().subscriptions.retrieve(subscriptionId);
        } catch (error) {
          if (
            event.type !== "customer.subscription.deleted" ||
            error?.statusCode !== 404
          )
            throw error;
        }
        const owner = typeof current.customer === "string" ? current.customer : current.customer?.id;
        if (owner !== customerId || current.livemode !== event.livemode)
          throw new Error("SUBSCRIPTION_CUSTOMER_MISMATCH");
        const { period, status, tier, graceUntil } = subscriptionState(current);
        const updated = await client.query(
          `INSERT INTO billing_subscriptions (stripe_subscription_id, account_id, status, current_period_end, tier, grace_until)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (stripe_subscription_id) DO UPDATE SET
           grace_until = CASE WHEN billing_subscriptions.status='past_due' AND EXCLUDED.status='past_due'
             THEN least(billing_subscriptions.grace_until, EXCLUDED.grace_until)
             ELSE EXCLUDED.grace_until END,
           tier = EXCLUDED.tier, status = EXCLUDED.status, current_period_end = EXCLUDED.current_period_end, updated_at = now()
         WHERE billing_subscriptions.account_id = EXCLUDED.account_id`,
          [subscriptionId, accountId, status, period, tier, graceUntil],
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
        const periodEnd = entitled?.current_period_end ?? active.rows[0]?.current_period_end ?? null;
        await client.query(
          `INSERT INTO entitlements (account_id, status, current_period_end)
         VALUES ($1, $2, $3)
         ON CONFLICT (account_id) DO UPDATE SET status = EXCLUDED.status,
           current_period_end = EXCLUDED.current_period_end, updated_at = now()`,
          [accountId, entitlementStatus, periodEnd],
        );
        return { duplicate: false };
      },
      { accountId },
    );
    return json({ received: true, duplicate: result.duplicate });
  } catch {
    return json({ error: "WEBHOOK_PROCESSING_FAILED" }, 503);
  }
}
