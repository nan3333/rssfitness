import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { paymentsDisabled } from "../../../../../lib/server/production.js";
import { transaction } from "../../../../../lib/server/db.js";
import { appUrl, stripeClient } from "../../../../../lib/server/stripe.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function POST() {
  if (paymentsDisabled()) return json({ error: "PAYMENTS_DISABLED" }, 503);
  try {
    const { accountId } = await requireClerkAccount();
    const result = await transaction(
      (client) => client.query("SELECT stripe_customer_id FROM billing_customers WHERE account_id = $1", [accountId]),
      { accountId },
    );
    const customerId = result.rows[0]?.stripe_customer_id;
    if (!customerId) return json({ error: "BILLING_CUSTOMER_NOT_FOUND" }, 404);
    const portal = await stripeClient().billingPortal.sessions.create({
      customer: customerId,
      configuration: process.env.STRIPE_PORTAL_CONFIGURATION?.trim() || undefined,
      return_url: `${appUrl()}/pro/account`,
    });
    return json({ url: portal.url });
  } catch (error) { return errorResponse(error); }
}
