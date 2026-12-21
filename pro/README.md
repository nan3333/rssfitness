# RSS fitness Pro

This is the public-source Pro web app, API and feed worker. See the [deployment guide](DEPLOY.md) for the staging procedure, release checks and remaining launch gates.

The free extension and Pro use one extension. Signed-out users continue on IndexedDB; signing in opts that same installation into its account's Neon library. Neon stores Pro article data and reading state as well as feed instructions. Every account is for one person. Public feed entries may be shared in the catalog, with each person's memberships and state isolated. Publisher-provided private RSS (for example a paid creator feed) is encrypted and account-isolated; private/local-network feeds are not supported. The extension asks the user to review each local feed before transfer and keeps an account-keyed cache and offline outbox.

The public `/demo` route runs the shared reader with a fixed, fictional library. The illustration, music and silent animation in `public/samples` are original demo assets. No account or publisher requests are needed.

## Local setup

1. Create a disposable Neon database and two restricted login roles. Follow [database setup](DEPLOY.md#database-setup) to apply schema and grants with the migration runner.
2. Install the root dependencies with `npm ci`, then change into `pro`.
3. Copy `.env.example` to `.env.local`; use test-only Clerk and Stripe settings. Set `DATABASE_URL` and `DATABASE_URL_WORKER` to complete Neon connection URIs for their respective LOGIN roles, including each role's username and password. Never put real credentials in the repository or extension package.
4. Run `npm ci`, then `npm run dev`. Run `npm run worker` in a separate process with the worker database role and matching local encryption key.
5. Configure Stripe test-mode subscription prices and the signed webhook endpoint at `/api/webhooks/stripe`. The extension origin is requested only when the user chooses Connect.

For the Dashboard setup, local webhook forwarding, and a complete subscription test, follow [STRIPE_SANDBOX.md](STRIPE_SANDBOX.md).

For development at `http://localhost:3000`, run `npm run build:local` from the repository root. This updates the unpacked browser folders, local downloads and ZIPs under `release/local/v<version>/`. Reload the unpacked extension and reopen the reader after rebuilding. The server address is compiled into the extension.

For the protected preview set `PRO_ORIGIN` to `stagingOrigin` from the root `package.json` and run `npm run build:staging` from the repository root. Use the resulting `release/staging/v<version>` snapshots only in staging. Run `node tests/pro-import.js --staging` with the same variable for the offline regression. The default build points at `https://rss.fitness`. `PRO_ORIGIN` is public endpoint configuration, never a secret.

Public feeds are shared catalog content; memberships and reading state are account-scoped. Private RSS rows, content, jobs and encrypted source secrets are keyed by account. The worker must process private jobs under the job's account context. The app and worker use distinct database roles. Pro allows 100 active feeds and Supporter allows 500 for personal use. Both include up to 25 private feeds within that total. A downgrade preserves saved content, pauses excess feeds and lets readers choose which 100 remain active. Collection defaults to hourly and fetch responses are limited to 5 MB.

The Pro surface is disabled until provider settings are configured. Checkout trusts only server-selected monthly/yearly Stripe price IDs. Signed subscription callbacks and protected reconciliation use current Stripe state. The collector enforces a 250 MB private article limit per account. See [storage and recovery](DEPLOY.md#storage-and-recovery) for quota and backup behavior. Search covers retained article text and reading state. Star articles in the extension to keep their cached text offline. Remote media needs connectivity. Pro exports can restore subscriptions, folders and matching read and star state. Re-enter private URLs and credentials. Archived text stays available in the export when a publisher drops an article. See [cutover](DEPLOY.md#candidate-cutover-through-0013) for operating procedures. Never enable production credentials until account isolation, webhook ordering, private URL secrecy, safe fetching and the user's focused running-system journeys are independently examined.

## Verification approach

CI validates extension packages, Pro builds, schema setup, isolation and unauthenticated HTTP behavior. Browser gates include Chromium, Edge, Firefox and pinned Chromium profile upgrades. Before any production data or payments, a verifier other than the implementation author must use a clean staging deployment with synthetic accounts and feeds to examine the running web app, extension, API, database RLS and separate worker. Prioritize free mode with zero Pro traffic, same-extension sign-in and sync, offline edit replay, two-account isolation, private-feed secret handling and deletion, account switching/revocation, and Stripe test checkout/webhook transitions. Capture observed behavior and database evidence. Agent-written unit tests are optional, narrow supporting evidence and never the only proof. Local independent checks still need confirmation against the hosted candidate.

### Local private feed testing

For localhost use PUBLIC_APP_URL=http://localhost:3000 and a random 32-byte LOCAL_FEED_KEY encoded as 64 lowercase hex characters in the ignored pro/.env.local. Restart both processes together. Hosted deployments use a separate FEED_KEYRING as described in [DEPLOY.md](DEPLOY.md). Only personal feed links and publisher-issued bearer tokens are supported. Never enter a publisher password.

### Subscription organization

Drag feeds onto a folder name to file them, between entries to reorder, or onto the top-level target to ungroup. Settings → Subscriptions → Organize subscriptions offers keyboard controls and folder renaming. Pro stores the order of enrolled feed IDs in account_settings. The extension keeps local subscriptions on the device.
