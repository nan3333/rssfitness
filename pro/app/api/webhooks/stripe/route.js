import { synchronizeSubscription } from "../../../../lib/server/billing-state.js";
import { query, transaction } from "../../../../lib/server/db.js";
import { stripeClient } from "../../../../lib/server/stripe.js";
import { errorResponse, json, readText } from "../../../../lib/server/http.js";

export const runtime = "nodejs";

export async function POST(request) {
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
        await synchronizeSubscription(client, {
          accountId,
          customerId,
          subscriptionId,
          current,
          livemode: event.livemode,
        });
        return { duplicate: false };
      },
      { accountId },
    );
    return json({ received: true, duplicate: result.duplicate });
  } catch {
    return json({ error: "WEBHOOK_PROCESSING_FAILED" }, 503);
  }
}
