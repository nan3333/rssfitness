# Stripe test sandbox walkthrough

Use a dedicated Stripe sandbox (or Test mode on accounts that still use the older Dashboard flow) for local development and staging. Keep the app's test database and test Clerk instance separate too. Stripe objects, API keys, and webhook signing secrets belong to one sandbox; do not mix IDs or secrets from another sandbox or from Live mode.

This app uses Stripe Checkout for subscriptions and Stripe's hosted customer portal for billing management. The server selects a configured monthly or yearly Price ID. Pro access is updated only when the app receives and verifies a `customer.subscription.*` webhook, so returning from Checkout by itself does not grant access.

## 1. Create the Stripe sandbox

1. Sign in to the [Stripe Dashboard](https://dashboard.stripe.com/).
2. Create a sandbox for this app from the Dashboard sandbox controls, or turn on **Test mode** if your account uses that mode. Confirm the Dashboard clearly shows the sandbox/test environment before creating anything.
3. Work only in this environment for the steps below. Stripe keeps sandbox/test objects and keys separate from Live mode.

Use an account-level [restricted test key](https://docs.stripe.com/keys) from the RSS fitness sandbox. The staging jobs service checks for the `rk_test_` prefix before accessing private feeds. A shared runtime key needs write access to Customers, Checkout Sessions and portal sessions, and read access to Subscriptions, Products and Prices. Keep catalog and webhook administration separate from the deployed key. The app opens server-created sessions and needs no publishable Stripe key.

## 2. Create the subscription product and prices

1. In the sandbox Dashboard, open **Product catalogue** and create **RSS fitness Pro** and **RSS fitness Supporter**.
2. Add recurring USD prices of $2.99 monthly and $29.99 yearly for Pro, and $7.99 monthly and $79.99 yearly for Supporter. Use a one-month interval for monthly and a one-year interval for yearly.
3. Save all four prices. Open each price's details and copy its `price_...` ID. Use the IDs for the sandbox prices, not the product ID and not Live-mode price IDs.

Free stays local with no Stripe product. Set product metadata `app=rssfitness` and `tier=pro` or `tier=plus` for Supporter. Set price metadata `app=rssfitness` and `plan` to the corresponding stable identifier below. Use licensed, per-unit prices without quantity transformations.

| Offer | Monthly identifier | Yearly identifier |
| --- | --- | --- |
| Pro | `monthly` | `yearly` |
| Supporter | `plus-monthly` | `plus-yearly` |

The server checks the selected price against the displayed amount, app, plan, currency, interval, billing model and Stripe mode before creating a customer or a checkout session. Keep price read access on the restricted key. Choose an interval under the corresponding plan on `/pro`.

## 3. Configure the customer portal

The app creates portal sessions at `/api/v1/billing/portal`. Set `STRIPE_PORTAL_CONFIGURATION` on the web project to an RSS fitness configuration ID (`bpc_…`) from the same Stripe environment. Leaving it blank uses the account default. Each environment needs its own ID.

1. Open the Dashboard's **Settings → Billing → Customer portal** (Stripe may label the entry **Customer portal** under Billing).
2. Use a separate configuration for RSS fitness. Set its headline to “Manage your RSS fitness subscription.” Keep the shared account default and public business information unchanged.
3. Check cancellation timing, payment-method updates, invoice history, and pause options. If enabling plan switching, limit the eligible list to both RSS fitness products and their four prices.
4. Review a fresh portal session from Manage billing. The account controls the portal business name, logo and colors. Checkout sets its own display name, icon, background and button color for this app.

The portal is optional for creating Checkout subscriptions, but required to exercise **Manage billing** successfully. See Stripe's [customer portal configuration guide](https://docs.stripe.com/customer-management/configure-portal).

## 4. Configure the app environment

In `pro/.env.local` (copy `pro/.env.example` first), set the server-side billing values:

```dotenv
STRIPE_SECRET_KEY=rk_test_...
STRIPE_PRICE_MONTHLY=price_...
STRIPE_PRICE_YEARLY=price_...
STRIPE_PRICE_PLUS_MONTHLY=price_...
STRIPE_PRICE_PLUS_YEARLY=price_...
STRIPE_LEGACY_PRICE_PLUS_MONTHLY=price_...
STRIPE_LEGACY_PRICE_PLUS_YEARLY=price_...
STRIPE_PORTAL_CONFIGURATION=bpc_...
STRIPE_PAYMENT_METHOD_CONFIGURATION=pmc_...
PUBLIC_APP_URL=http://localhost:3000
```

The optional legacy keys above identify the two previous prices for subscription reconciliation. Omit them in a fresh local sandbox with no prior subscribers. Keep the old prices on existing subscriptions. Select only the four current prices in the dedicated portal. Check [staging configuration](DEPLOY.md) before updating hosted targets.

Use IDs and the secret key copied from the same sandbox. `PUBLIC_APP_URL` must be the public origin of the app being tested; local development can use `http://localhost:3000`. It is used to construct the Checkout return URLs and customer portal return URL. Restart the app after changing environment values.

The account page also needs the app's test Clerk keys and database configuration before a signed-in test user can start Checkout. Follow [pro/README.md](README.md) for the isolated database, worker, Clerk, and encryption setup. Keep `.env.local` out of Git and do not put Stripe secret values in browser code.

## 5. Connect a webhook

The receiver is `POST /api/webhooks/stripe`. It needs the exact signing secret for the webhook destination that sends to the app.

### Local app with Stripe CLI

1. Install and authenticate the [Stripe CLI](https://docs.stripe.com/stripe-cli).
2. Run the app at `http://localhost:3000`.
3. In another terminal, run:

   ```sh
   stripe listen --forward-to localhost:3000/api/webhooks/stripe
   ```

4. Copy the `whsec_...` signing secret printed by `stripe listen` into `STRIPE_WEBHOOK_SECRET` in `pro/.env.local`, then restart the app. This CLI secret is for that local listener; do not substitute a Dashboard endpoint's secret.
5. Keep the CLI listener running while you test. It forwards Stripe sandbox events to the local app.

### Staging jobs service

The protected web preview cannot accept Stripe deliveries. Create a webhook destination in the same sandbox at `https://rssfitness-staging-jobs.vercel.app/api/webhooks/stripe`. Select these event types:

- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`

These are the subscription lifecycle events the route processes. Copy that destination's signing secret (`whsec_...`) into the staging server's `STRIPE_WEBHOOK_SECRET`, then redeploy/restart. Do not put the secret in a `NEXT_PUBLIC_` variable. Stripe's [webhook guide](https://docs.stripe.com/webhooks) describes creating and inspecting destinations.

## 6. Run a test subscription

1. Start the app and sign in with a disposable test account at `/pro`.
2. Choose monthly or yearly. Checkout should open Stripe-hosted payment. Use a Stripe [test card number](https://docs.stripe.com/testing) such as `4242 4242 4242 4242`, with a future expiration date and any valid CVC and postal code. Use a fictional test identity and do not enter real card details.
3. Complete Checkout. The app returns to `/pro?checkout=complete`; allow a moment for the webhook, then reload. The reader opens when the signed webhook grants access. Open Account and billing to manage the subscription.
4. Open **Manage billing** and verify the customer portal opens, displays the subscription, and offers the options enabled in step 3.
5. Cancel the test subscription in the portal. Check the Stripe Dashboard's webhook delivery and the app account status. With end-of-period cancellation, the subscription stays entitled until its period ends; use a test clock if you need to exercise renewal or period-end behavior without waiting.

## Verify a month of access without waiting a month

From the repository root run `node --test pro/test/cancellation.test.js`. This test signs synthetic Stripe events and runs the webhook against a migrated in-memory database. It checks the stored entitlement one millisecond before, exactly at and one day after the end, before delivering the cancellation event. It also checks duplicate deletion and a late update. The Stripe API response is simulated.

For the automated [Stripe Test Clock](https://docs.stripe.com/billing/testing/test-clocks/api-advanced-usage) check, run this from the repository root with the dedicated sandbox test secret and all four prices configured.

```sh
node --env-file=pro/.env.local pro/scripts/test-billing-clocks.js
```

This is a real sandbox integration test. It checks the product metadata, currency, amount and interval, creates one new clock per interval and adds three disposable customers to each. Pro exercises scheduled cancellation and paid renewal. Supporter exercises a failed renewal, the exact seven-day cutoff and paying the overdue invoice. The script deletes its clocks and associated customers in cleanup. If interrupted, remove only the disposable RSS fitness renewal QA simulations from that run.

The webhook processes Stripe events retrieved via the sandbox API and signed locally for replay. Subscription retrieval goes to Stripe. The app database is an ephemeral local instance. The test passes simulated time to the entitlement check because Stripe clocks do not change the application or database clock. It does not test hosted webhook delivery or Clerk sessions. Run `node --test pro/test/collection.test.js` to check scheduled and targeted collection against actual database time.

For a separate test of the deployed webhook and both signed-in readers, use these steps. Leave existing customers and canceled subscriptions alone.

1. Start a simulation at the current time with a **new** customer on the clock. Use a disposable app identity with no existing billing record. In the isolated test database, provision the same customer ID for that identity in both `billing_customers` and `stripe_customer_account_map` through an authorized fixture. Verify ownership in both directions. An unmapped event can receive HTTP 200 without changing access.
2. Use a test payment method and create one subscription with a configured sandbox price for that customer. Verify a signed event reaches the staging jobs endpoint, account status becomes active and a signed-in library request succeeds. Check that there is only one active subscription.
3. Schedule cancellation at period end. Verify the [updated event and later deletion](https://docs.stripe.com/billing/subscriptions/cancel), the paid-through timestamp and continued access before expiry. The account screen currently shows active until expiry. Check the cancellation schedule in Stripe.
4. Advance the clock just past the end. Wait for the simulation to finish and the deletion delivery to succeed. Confirm the stored subscription is canceled, `/api/v1/billing/status` returns inactive, and both web and device requests to `/api/v1/library` return 402 with valid sessions. Reload the reader. Check the local inbox still works and there is no renewal charge. Check worker eligibility separately.
5. Record only times, observed statuses and pass/fail. Clean up the isolated fixtures and simulation. Repeat with a renewing customer and a failed payment. The clock advances Stripe alone. The local test separately proves the application's time cutoff if delivery is delayed.

## Troubleshooting

- **Checkout says billing is unavailable:** check `STRIPE_SECRET_KEY`, all four `STRIPE_PRICE_*` values, and `PUBLIC_APP_URL`; restart the app. Confirm the price IDs belong to the same sandbox as the key.
- **Checkout opens but status stays inactive:** inspect the webhook delivery. Check the destination URL, selected subscription events, and whether `STRIPE_WEBHOOK_SECRET` matches the current CLI listener or Dashboard destination. The webhook requires a successful Stripe API retrieval and database access before it updates entitlements.
- **Signature verification fails locally:** copy the current `whsec_...` emitted by the running `stripe listen` process. A regenerated listener secret will not match the previous value.
- **Manage billing errors:** confirm that the test account has completed checkout and the selected portal configuration is active in the same sandbox.
- **Wrong-mode or missing price:** retrieve the sandbox price IDs again and ensure the app's `sk_test_...` key is from that same sandbox. Live and sandbox objects are not interchangeable.

## Clean up

Use disposable app accounts and sandbox customers. Cancel test subscriptions when finished and remove local secrets when the test environment is retired. Sandbox activity does not charge real cards; still treat credentials as secrets and keep the test database isolated from production data.
