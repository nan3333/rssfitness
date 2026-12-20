import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { appUrl, stripeClient } from "../../../../../lib/server/stripe.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function POST() {
  try {
    const { accountId } = await requireClerkAccount();
    const result = await transaction(
      (client) => client.query("SELECT stripe_customer_id, clock_timestamp() AS opened_at FROM billing_customers WHERE account_id = $1", [accountId]),
      { accountId },
    );
    const customerId = result.rows[0]?.stripe_customer_id;
    if (!customerId) return json({ error: "BILLING_CUSTOMER_NOT_FOUND" }, 404);
    const portal = await stripeClient().billingPortal.sessions.create({
      customer: customerId,
      configuration: process.env.STRIPE_PORTAL_CONFIGURATION?.trim() || undefined,
      // Compare against the subscription write on the same database clock.
      // The marker carries no customer identity and never authorizes a change.
      return_url: `${appUrl()}/pro/account?billing=return&since=${result.rows[0].opened_at.getTime()}`,
    });
    return json({ url: portal.url });
  } catch (error) { return errorResponse(error); }
}
