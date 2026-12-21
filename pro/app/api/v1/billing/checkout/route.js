import { checkoutUrl, verifyCheckoutPrice } from "../../../../../lib/server/checkout.js";
import { checkoutEnabled } from "../../../../../lib/server/sales.js";
import { currentUser } from "@clerk/nextjs/server";
import { membership } from "../../../../../lib/server/membership.js";
import {
  checkoutPrice,
  isEntitled,
} from "../../../../../lib/server/entitlements.js";
import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { stripeClient } from "../../../../../lib/server/stripe.js";
import {
  errorResponse,
  json,
  readJson,
} from "../../../../../lib/server/http.js";

export async function POST(request) {
  try {
    if (!checkoutEnabled()) return json({ error: "CHECKOUT_PAUSED" }, 503);
    const { accountId, subject } = await requireClerkAccount();
    const body = await readJson(request, 2_000);
    const priceId = checkoutPrice(body?.plan);
    if (!priceId) return json({ error: "BILLING_PLAN_UNAVAILABLE" }, 400);

    const account = await membership(accountId);
    // An overdue subscription can still recover through Stripe retries.
    if (isEntitled(account) || account?.payment_due)
      return json(
        { error: "Use Manage billing to update your current subscription." },
        409,
      );
    const stripe = stripeClient();
    await verifyCheckoutPrice(stripe, priceId, body.plan);
    let customerId = account?.stripe_customer_id;
    if (!customerId) {
      const user = await currentUser();
      const primary = user?.primaryEmailAddress;
      // Never accept an address from the checkout request or an unverified identity.
      const details =
        user?.id === subject && primary?.verification?.status === "verified"
          ? { email: primary.emailAddress }
          : {};
      const customer = await stripe.customers.create(details, {
        idempotencyKey: `account-customer-${accountId}`,
      });
      customerId = customer.id;
    }
    await transaction(
      async (client) => {
        if (!account?.stripe_customer_id) {
          const result = await client.query(
            `INSERT INTO billing_customers (account_id, stripe_customer_id) VALUES ($1, $2)
           ON CONFLICT (account_id) DO UPDATE SET stripe_customer_id = billing_customers.stripe_customer_id
           RETURNING stripe_customer_id`,
            [accountId, customerId],
          );
          customerId = result.rows[0].stripe_customer_id;
        }
        await client.query(
          `INSERT INTO stripe_customer_account_map (stripe_customer_id, account_id) VALUES ($1, $2)
         ON CONFLICT (stripe_customer_id) DO NOTHING`,
          [customerId, accountId],
        );
        const owner = await client.query(
          "SELECT account_id FROM stripe_customer_account_map WHERE stripe_customer_id = $1",
          [customerId],
        );
        if (owner.rows[0]?.account_id !== accountId)
          throw new Error("BILLING_CUSTOMER_OWNERSHIP_CONFLICT");
      },
      { accountId },
    );
    return json({
      url: await checkoutUrl(stripe, accountId, customerId, priceId),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
