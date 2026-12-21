import { checkoutBranding } from "../branding.js";
import { transaction } from "./db.js";
import { configuredPrices } from "./entitlements.js";
import { HttpError } from "./http.js";
import { matchesPrice } from "./price-catalog.js";
import { appUrl } from "./stripe.js";
import { refreshMinutes } from "../../worker/schedule.js";
import { tiers } from "../plans.js";

const conflict = () => new HttpError(409, "CHECK_BILLING_STATUS");
const unavailable = () => new HttpError(503, "CHECKOUT_UNAVAILABLE");
const requestOptions = { timeout: 6000, maxNetworkRetries: 0 };

// Check the selected price before creating a customer, reservation or session.
// A valid-looking ID could still point at the wrong amount, term or sandbox.
export async function verifyCheckoutPrice(stripe, priceId, planId) {
  const live = /^[rs]k_live_/.test(process.env.STRIPE_SECRET_KEY);
  let price;
  try {
    price = await stripe.prices.retrieve(priceId, {}, requestOptions);
  } catch {
    throw unavailable();
  }
  if (price?.id !== priceId || !matchesPrice(price, planId, live))
    throw unavailable();
}

async function lockEligibleAccount(client, accountId, customerId) {
  const owner = await client.query(
    `SELECT a.id FROM accounts a JOIN billing_customers c ON c.account_id=a.id
     WHERE a.id=$1 AND a.deleted_at IS NULL AND c.stripe_customer_id=$2 FOR UPDATE OF a`,
    [accountId, customerId],
  );
  if (!owner.rowCount) throw conflict();
  // The webhook takes the same account lock. Recheck after waiting, even
  // when the earlier page load or membership lookup allowed checkout.
  const billing = await client.query(
    `SELECT 1 FROM entitlements WHERE account_id=$1
       AND status IN ('active','trialing','grace') AND current_period_end > now()
     UNION ALL SELECT 1 FROM billing_subscriptions WHERE account_id=$1
       AND status NOT IN ('canceled','incomplete_expired') LIMIT 1`,
    [accountId],
  );
  if (billing.rowCount) throw conflict();
}

function verifySession(session, attempt, sessionId) {
  if (
    session.id !== sessionId ||
    !sessionId ||
    session.customer !== attempt.customer_id ||
    session.mode !== "subscription" ||
    session.client_reference_id !== attempt.attempt_id ||
    session.livemode !== /^[rs]k_live_/.test(process.env.STRIPE_SECRET_KEY)
  )
    throw unavailable();
}

async function resolveAttempt(client, stripe, attempt, priceId) {
  const sessions = stripe.checkout.sessions;
  let sessionId = attempt.session_id;
  if (!sessionId) {
    // An uncertain create must use the *same* key and expiry. Never retry
    // an unresolved attempt beyond its safe window or infer it was unpaid.
    const created = Math.floor(+attempt.created_at / 1000);
    if (Date.now() >= (created + 6 * 3600) * 1000) throw unavailable();
    if (attempt.price_id !== priceId) {
      // A replay may actually create a session if the first request never
      // reached Stripe. Keep unresolved retired reservations for reconciliation.
      const previous = configuredPrices().get(attempt.price_id);
      if (!previous || previous.legacy) throw unavailable();
      await verifyCheckoutPrice(stripe, attempt.price_id, previous.id);
    }
    const base = appUrl();
    const session = await sessions.create(
      {
        mode: "subscription",
        branding_settings: checkoutBranding,
        customer: attempt.customer_id,
        client_reference_id: attempt.attempt_id,
        subscription_data: {
          metadata: { checkout_attempt: attempt.attempt_id },
        },
        expires_at: created + 12 * 3600,
        payment_method_configuration:
          process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION || undefined,
        line_items: [{ price: attempt.price_id, quantity: 1 }],
        success_url: `${base}/pro?checkout=complete`,
        cancel_url: `${base}/pro?checkout=cancelled`,
        allow_promotion_codes: false,
      },
      {
        ...requestOptions,
        idempotencyKey: "checkout-v4-" + attempt.attempt_id,
      },
    );
    sessionId = session.id;
    verifySession(session, attempt, sessionId);
    await client.query(
      "UPDATE billing_checkout_attempts SET session_id=$2 WHERE account_id=$1",
      [attempt.account_id, sessionId],
    );
  }
  // A replay of create can return the original open response even after
  // payment. Retrieve the actual state before sending any checkout link.
  const session = await sessions.retrieve(sessionId, {}, requestOptions);
  verifySession(session, attempt, sessionId);
  if (session.status === "open") {
    if (attempt.price_id === priceId) {
      if (!session.url || new URL(session.url).protocol !== "https:")
        throw unavailable();
      return session.url;
    }
    // Changing plan invalidates the old tab before reserving another link.
    // A concurrent payment makes expiration fail and stops replacement.
    const expired = await sessions.expire(sessionId, {}, requestOptions);
    verifySession(expired, attempt, sessionId);
    if (expired.status !== "expired") throw conflict();
  } else if (session.status === "complete") {
    const closed = await client.query(
      `SELECT 1 FROM billing_subscriptions WHERE account_id=$1 AND stripe_subscription_id=$2
       AND status IN ('canceled','incomplete_expired')`,
      [attempt.account_id, session.subscription],
    );
    if (!closed.rowCount) throw conflict();
  } else if (session.status !== "expired") throw unavailable();
  await client.query(
    "DELETE FROM billing_checkout_attempts WHERE account_id=$1",
    [attempt.account_id],
  );
  return null;
}

// Budget each account as disjoint public Supporter feeds, reserving half of the
// theoretical one-minute cron throughput for deadlines, failures and jitter.
export function collectionLimit(env = process.env) {
  const raw = env.COLLECTION_ACCOUNT_LIMIT;
  if (raw === undefined && /^[rs]k_test_/.test(env.STRIPE_SECRET_KEY || ""))
    return null;
  if (!/^[12]$/.test(raw || "")) return 0;
  const capacity = 20 * refreshMinutes(env.FEED_REFRESH_MINUTES ?? "60");
  return Number(raw) * tiers.plus.feedLimit <= capacity ? Number(raw) : 0;
}

export async function reserveCollectionSeat(client, accountId) {
  const limit = collectionLimit();
  if (limit === null) return;
  // The account lock protects retries. Never expire a provider session or
  // drop its reservation just because the operator lowered the ceiling.
  if (
    (
      await client.query(
        "SELECT 1 FROM billing_checkout_attempts WHERE account_id=$1",
        [accountId],
      )
    ).rowCount
  )
    return;
  // Separate statements ensure a new READ COMMITTED snapshot after waiting.
  // Release with the reservation commit before any outbound provider call.
  if (limit) {
    await client.query("SELECT pg_advisory_xact_lock(19276525)");
    const {
      rows: [state],
    } = await client.query(
      "SELECT public.collection_seat_available($1) AS available",
      [limit],
    );
    if (state.available) return;
  }
  throw new HttpError(503, "CHECKOUT_CAPACITY_REACHED");
}

export async function checkoutUrl(stripe, accountId, customerId, priceId) {
  // Commit a reservation *before* any provider request. Keep the second
  // transaction bounded and serialized with other checkout and webhook work.
  for (let pass = 0; pass < 2; pass++) {
    await transaction(
      async (client) => {
        await lockEligibleAccount(client, accountId, customerId);
        await reserveCollectionSeat(client, accountId);
        await client.query(
          `INSERT INTO billing_checkout_attempts(account_id,customer_id,price_id)
         VALUES($1,$2,$3) ON CONFLICT (account_id) DO NOTHING`,
          [accountId, customerId, priceId],
        );
      },
      { accountId },
    );
    const url = await transaction(
      async (client) => {
        await lockEligibleAccount(client, accountId, customerId);
        const {
          rows: [attempt],
        } = await client.query(
          "SELECT * FROM billing_checkout_attempts WHERE account_id=$1 FOR UPDATE",
          [accountId],
        );
        if (!attempt) return null;
        if (attempt.customer_id !== customerId) throw conflict();
        return resolveAttempt(client, stripe, attempt, priceId);
      },
      { accountId },
    );
    if (url) return url;
  }
  throw conflict();
}
