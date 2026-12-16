import { transaction } from "./db.js";

export async function membership(accountId) {
  const result = await transaction(
    (client) =>
      client.query(
        `SELECT e.status,e.current_period_end,c.stripe_customer_id
       FROM accounts a LEFT JOIN entitlements e ON e.account_id=a.id
       LEFT JOIN billing_customers c ON c.account_id=a.id WHERE a.id=$1`,
        [accountId],
      ),
    { accountId },
  );
  return result.rows[0];
}
