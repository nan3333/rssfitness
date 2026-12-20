// Owner-authorized migration maintenance only. Never manufacture a Stripe
// event or edit the replay ledger. Emit aggregate counts, no identities.
import { pathToFileURL } from "node:url";
import { query, transaction } from "../lib/server/db.js";
import { reconcileRenewal, synchronizeSubscription } from "../lib/server/billing-state.js";
import { subscriptionState } from "../lib/server/entitlements.js";
import { stripeClient } from "../lib/server/stripe.js";

const idOf = (value) => (typeof value === "string" ? value : value?.id);
const incomplete = () => new Error("OVERDUE_RECONCILIATION_INCOMPLETE");

async function earliestUnpaid(stripe, customer, subscription, livemode) {
  let first;
  // The invoice service line has the renewal boundary. Invoice creation,
  // retries and the subscription's latest period can all be later.
  for await (const invoice of stripe.invoices.list({
    customer,
    subscription,
    status: "open",
    limit: 100,
  })) {
    if (
      idOf(invoice.customer) !== customer ||
      invoice.livemode !== livemode ||
      idOf(invoice.parent?.subscription_details?.subscription) !==
        subscription ||
      invoice.status !== "open"
    )
      throw incomplete();
    if (invoice.billing_reason !== "subscription_cycle") continue;
    if (invoice.lines?.has_more !== false || !(invoice.amount_remaining > 0))
      throw incomplete();
    const lines = invoice.lines.data.filter((line) => {
      const detail = line.parent?.subscription_item_details;
      return (
        detail?.subscription === subscription && detail.proration === false
      );
    });
    if (!lines.length) throw incomplete();
    for (const { period } of lines) {
      if (
        !Number.isSafeInteger(period?.start) ||
        period.start <= 0 ||
        period.start * 1000 > Date.now() ||
        period.start >= period.end
      )
        throw incomplete();
      first = Math.min(first ?? period.start, period.start);
    }
  }
  if (!first) throw incomplete();
  return first;
}

async function snapshot(client, accountId) {
  const result = await client.query(
    `SELECT s.stripe_subscription_id,s.status,s.tier,s.current_period_end,s.grace_until,s.cancel_at_period_end,
            e.status AS access, e.current_period_end AS deadline
       FROM billing_subscriptions s LEFT JOIN entitlements e USING (account_id)
       WHERE s.account_id=$1 ORDER BY s.stripe_subscription_id`,
    [accountId],
  );
  return JSON.stringify(result.rows);
}

export async function reconcileOverdue(stripe, apply = false) {
  return reconcile(stripe, apply, false);
}

export async function reconcileRenewals(stripe, apply = false) {
  return reconcile(stripe, apply, true);
}

async function reconcile(stripe, apply, renewals) {
  const livemode = /^[rs]k_live_/.test(process.env.STRIPE_SECRET_KEY);
  const mappings = await query(
    "SELECT account_id,stripe_customer_id FROM stripe_customer_account_map",
  );
  const report = { apply, inspected: 0, changedAccounts: 0,
    ...(renewals ? { active: 0, unknown: 0 } : { overdue: 0 }) };
  const rollback = new Error("DRY_RUN");
  for (const {
    account_id: accountId,
    stripe_customer_id: customerId,
  } of mappings.rows) {
    try {
      await transaction(
        async (client) => {
          const owner = await client.query(
            `SELECT id FROM accounts WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`,
            [accountId],
          );
          if (!owner.rowCount) return;
          report.inspected++;
          const { rows } = await client.query(
            "SELECT stripe_subscription_id FROM billing_subscriptions WHERE account_id=$1 AND status=$2",
            [accountId, renewals ? "active" : "past_due"],
          );
          if (!rows.length) return;
          const before = await snapshot(client, accountId);
          for (const { stripe_subscription_id: subscriptionId } of rows) {
            const current = await stripe.subscriptions.retrieve(subscriptionId);
            if (
              idOf(current.customer) !== customerId ||
              current.id !== subscriptionId ||
              current.livemode !== livemode
            )
              throw incomplete();
            if (renewals) {
              const flag = await reconcileRenewal(client, accountId, current);
              report.active++;
              if (flag === null) report.unknown++;
              continue;
            }
            const state = subscriptionState(current);
            if (
              state.status !== current.status ||
              (current.status === "past_due" && !state.graceUntil)
            )
              throw incomplete();
            const firstUnpaid =
              current.status === "past_due"
                ? await earliestUnpaid(
                    stripe,
                    customerId,
                    subscriptionId,
                    livemode,
                  )
                : undefined;
            await synchronizeSubscription(client, {
              accountId,
              customerId,
              subscriptionId,
              current,
              livemode,
              firstUnpaid,
            });
            report.overdue++;
          }
          if (before === (await snapshot(client, accountId))) throw rollback;
          report.changedAccounts++;
          if (!apply) throw rollback;
        },
        { accountId },
      );
    } catch (error) {
      if (error !== rollback) throw error;
    }
  }
  return report;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const args = process.argv.slice(2);
    const renewals = args[0] === "--renewals";
    if (renewals) args.shift();
    if (
      (args.length && (args.length !== 1 || args[0] !== "--apply")) ||
      !process.env.RSS_NEON_PROJECT_ID?.trim() ||
      !process.env.RSS_NEON_BRANCH_ID?.trim() ||
      !/^[rs]k_(test|live)_/.test(process.env.STRIPE_SECRET_KEY || "")
    )
      throw incomplete();
    const report = await reconcile(
      stripeClient(),
      args[0] === "--apply",
      renewals,
    );
    console.log(report);
    if (!report.apply && report.changedAccounts) process.exitCode = 1;
  } catch {
    console.error(
      "Reconciliation incomplete. Keep collection paused and verify pins, prices, ownership and unpaid invoices.",
    );
    process.exitCode = 2;
  }
}
