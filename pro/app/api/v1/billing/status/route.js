import { isEntitled } from "../../../../../lib/server/entitlements.js";
import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { membership } from "../../../../../lib/server/membership.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function GET() {
  try {
    const { accountId } = await requireClerkAccount();
    const row = await membership(accountId);
    return json({
      tier: row?.tier,
      status: isEntitled(row) ? row.status : "inactive",
      currentPeriodEnd: row?.current_period_end || null,
      paymentDue: Boolean(row?.payment_due),
      hasCustomer: Boolean(row?.stripe_customer_id),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
