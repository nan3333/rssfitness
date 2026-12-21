# Deploy RSS fitness Pro

## Production readiness

**19 December 2026 · Staging candidate 0.5.6 through 0013 · Paid launch on hold**

The staging jobs bundle includes one static single-item feed at `/qa-feed.xml` for bounded collection rehearsals. Use a unique query per disposable subscription. Never target external publishers for a load test. The web and live builds omit this file.

### Small libraries in 0.5.6

The web reader and extensions opt in with `cursor=start&sync=1&compact=1`. A bounded snapshot includes all visible articles. A subsequent request with the same account-scoped `known` value can receive a short confirmation. The server checks access and recomputes the manifest on every pull. The extension requests fresh data if any feed is missing or has a pending local article change. Keep the raw manifest, validators and private content out of logs.

The shortcut accepts at most 500 visible items and at most the larger of 100 items or twice the feed count. The serialized snapshot must fit 64 KiB plus 640 bytes per feed. A dense or oversized library falls back to the per-feed index. A separate size marker lets an unchanged oversized library skip the next body-size check. It cannot authorize article reuse. Clients can cross either boundary and still use older hosts. Verify first load, idle reuse, a remote edit, removal, and the oversized fallback. No migration or feature flag is required.

### Incremental sync and private access in 0.5.5

Deploy the worker and API together before distributing snapshots. Schema 0013 is sufficient. Let older worker claims drain before allowing replacements. Clients still accept full library pages on rollback. Disable replacements during rollback and retain the new encrypted values. Rolling back application code cannot restore a revoked link.

The web reader keeps a per-session index in memory. The extension saves its index alongside the offline library. Initial sync requests all feeds. In paged mode later pulls compare an account-scoped index and fetch pages for changed feeds, checking the index again before installation. Database work still scales with visible items. Measure provider usage before revising the spending gate.

For an exposed credential, have the publisher revoke it before reactivating a paused subscription. Obtain a fresh HTTPS link on the same origin. In the active Pro feed choose **Edit feed → Replace private access**. Confirm the same subscription and enter the new link and any required bearer token. Leaving the token blank clears it. A failed publisher check leaves the connection unchanged. Resubmitting the current values is a no-op. Confirm the next collection succeeds and only revoke superseded credentials. Update or remove any retained local copy separately.

The reader cannot revoke publisher credentials, verify ownership of a different path on the same origin, or scrub past exports. Check that the publisher has removed the retired credential from future media links. Never put links or tokens in reports.

See the [0.5.6 launch checklist](../store/LAUNCH.md) for the remaining blockers and the distinction between paid API access and background collection.

The [staging workflow](../.github/workflows/build.yml) tests and deploys both Vercel projects. The scheduled collection and Stripe lifecycle checks below were separate staging exercises. Repeat them on the release candidate.

| Area | Status | Evidence or remaining work |
| --- | --- | --- |
| Build and deployment | Verified on staging | GitHub tests passed. Both projects deployed with the rotated secret. The protected web app served the landing page and Pro. Anonymous library requests returned 401. |
| Background collection | Verified on staging | A scheduled run collected 32 entries from an encrypted test feed. The jobs host rejected unauthenticated collection and returned 404 for the Pro page. Cron checks every minute. Feeds default to hourly refresh. |
| Private feed handling | Verified on staging | Local and hosted private feeds use separate key scopes. The collector decrypted a test link. Publisher passwords are unsupported. A production key recovery drill remains open. |
| Billing | Test Clocks passed | Monthly and annual Stripe sandbox cancellation, renewal, decline, seven-day cutoff and recovery passed with real Stripe events replayed locally. Verify deployed webhook delivery, portal recovery, reader access and plan changes after migration 0006. |
| Database migrations | Verified on staging | The clone and shared test database matched 0001. Both accepted the baseline and migrations through 0003, then a clean repeat run. A rollback-only test preserved a star and a recent entry while removing an old unstarred entry. |
| Storage and stars | Automated tests passed | The private article quota was tested at 250 MB and one byte over. Both public and private stars beyond the newest 100 entries sync. Shared public content is outside the allowance. |
| Recovery | Rehearsed on test data | A local backup restored into a fresh database. The Neon clone recovered a local private link and the separate staging key backup decrypted a synthetic private feed. Production needs its own restore drill. |
| Reader and account isolation | Multi-account feed check passed | The project owner verified feed separation using multiple accounts. Recheck revoked devices, queued edits and account switching on the final build. |
| Production infrastructure | Pending | Dedicated database, live provider settings, recovery, monitoring, release controls and domain cutover remain open. The staging workflow cannot publish the live app. |

### Remaining steps in order

1. **Verify the release candidate independently.** Use clean synthetic accounts and feeds. Record results for the [release checklist](#release-checklist) and [Stripe sandbox journeys](STRIPE_SANDBOX.md). Include free mode with no Pro traffic, both billing intervals from signup through activation, failed payment recovery, device revocation, offline replay and cross-account isolation. Resolve failures before enabling live payments.
2. **Prepare a controlled release.** Review and merge the staging changes to main when approved. Confirm Pages publishing is disabled on main. The manual [migration workflow](../.github/workflows/migrate.yml) requires main and does not perform the initial legacy baseline. Protect both database environments with reviewers and run the workflow against staging first. Choose a reviewed production commit and record the rollback procedure.
3. **Provision production separately.** Create a fresh database with restricted app and worker roles. Apply migrations, configure production-only secrets, Clerk redirects, Stripe prices and portal, signed webhook, cron and firewall rules. Run the [live configuration check](#runtime-and-billing). Set alerts for failed billing events, overdue feeds, database growth and spending. Test the protected production deployment before switching DNS.
4. **Cut over and verify.** Save the existing DNS records and rollback target. Follow [Hosting and DNS](#hosting-and-dns). Verify TLS, login, all four plan links, signed callbacks, scheduled collection and extension sync on the final domain before opening paid access. Keep the previous site available during cutover.

## Hosting and DNS

1. Import the repository into a paid Vercel project. Select Next.js, Node 22 and root directory `pro`. Enable files outside the root directory and include changes from `src`, `packages` and `site` in deployment triggers. The [Vercel configuration](vercel.json) installs both lockfiles and stages only public landing assets. Use a region close to PostgreSQL.
2. Test on a stable staging domain with its own Clerk and Stripe test configuration. Use the exact HTTPS origin for `PUBLIC_APP_URL`, with no trailing slash. Build a staging extension with `PRO_ORIGIN` set to the same origin. A preview build must never inherit live data, migration, payment or encryption credentials.
3. Add `rss.fitness` to the production project. In Namecheap Advanced DNS, if Namecheap manages the authoritative DNS, replace the conflicting GitHub Pages apex records with the exact A record Vercel displays for host `@`. Remove conflicting AAAA or redirect records for the same host. Use Vercel's suggested CNAME for `www` if desired. Preserve mail and verification records. Wait for domain verification and TLS before enabling live callbacks. Record the old values before cutover.
4. The staging branch builds the static site from the same commit as Pro. GitHub Pages publishing is disabled in this workflow. The previous Pages deployment remains live until cutover. Leave PAGES_ORIGIN empty for the bundled site.
5. Keep `/pro`, `/api`, `/_next` and Clerk endpoints on Vercel. Configure firewall rate limits on device authorization, polling, public article retrieval and billing before launch. Allow normal device polling every three seconds. Avoid logging bodies, signed URLs, authorization headers or cookies.

See [Vercel domain configuration](https://vercel.com/docs/domains/working-with-domains/add-a-domain) and [GitHub Pages domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/about-custom-domains-and-github-pages).

## Staging automation

The protected web address is https://rssfitness-22ma.vercel.app. The repository root `package.json` defines `stagingOrigin`. GitHub uses it for the snapshot build and sets `PUBLIC_APP_URL` on each web deployment. The staging status probe and preflight use the same value. The worker keeps its own address and receives no web origin. Direct deployments outside the workflow do not inherit this override.

When the Vercel team slug changes, confirm the intended alias on the protected project before updating the manifest and the independent test expectations. Deploy both services through staging, then test a fresh device approval, the actual Checkout destinations and both portal returns with the downloaded build. A redirect to Vercel sign-in alone does not identify the right alias.

Push reviewed changes to `codex/staging`. The validation workflow builds the app and extension packages, runs the migration and browser tests, then deploys through the GitHub environment `pro-staging`. Restrict it to that branch. Set environment variables `VERCEL_TEAM_ID`, `STAGING_APP_ID`, `STAGING_JOBS_ID` and `RSS_NEON_PROJECT_ID`. Pull requests receive no deployment credentials. No workflow here deploys the customer-facing production app.

Create two expiring [Vercel project tokens](https://vercel.com/docs/accounts/access-tokens) and save them as GitHub environment secrets in `pro-staging`. Expand the team and choose one project per token.

| Secret | Only permitted Vercel project |
| --- | --- |
| `VERCEL_APP_TOKEN` | `rssfitness` |
| `VERCEL_JOBS_TOKEN` | `rssfitness-staging-jobs` |

Before either deployment, the job checks project IDs, team and deployment protection. It also requires each credential to be denied access to the other project. A missing token, reuse, unexpected access or an inconclusive result stops both deployments. The job never falls back to `VERCEL_TOKEN`. After a successful rollout, remove the old GitHub environment secret and revoke its team token in Vercel. Both project tokens are available to this one trusted job. Limit who can push workflow changes. Each project token covers every environment within that project.

For agent access, use a project-scoped [Neon read-only OAuth grant](https://github.com/neondatabase/mcp-server-neon) with secrets hidden. The local `pro/scripts/staging-status.mjs` MCP server needs no credentials. It checks anonymous responses from the two Vercel sites and lists the paired staging workflow runs. It cannot inspect private logs, deploy or modify settings. Keep account-wide management grants and deployment tokens out of the app, agent configuration and repository.

The web project `rssfitness` uses a protected Vercel Preview. The separate `rssfitness-staging-jobs` project uses its own production slot for Vercel Cron with sandbox credentials only. Never attach the application repository directly to the jobs project. The source allowlist in `scripts/staging-files.js` limits its routes to the signed Stripe callback and authenticated collector. Its one-minute cron checks for eligible feeds. The refresh interval remains 60 minutes. The jobs deployment needs STAGING_JOBS=1, CRON_SECRET, DATABASE_URL_WORKER, DATABASE_URL, FEED_KEYRING, a restricted Stripe test key, test prices and its own webhook secret. The web preview needs DATABASE_URL, FEED_KEYRING, test Clerk and Stripe configuration, and PUBLIC_APP_URL. The app and jobs service must share the same test database, test prices and preview keyring. Never reuse the Stripe CLI listener secret. Use separate Stripe accounts or sandboxes for staging and production.

<a id="candidate-cutover-through-0011"></a>

### Candidate cutover through 0013

Pause checkout, API writes and reads of private data, webhook processing, immediate dispatch and scheduled collection together. Drain old work, record an approved inventory and verify a protected recovery point. Preserve unprocessed provider deliveries. Apply migrations in order through 0013 with the pinned owner. They add sync tombstones and pruning locks (0007), private enrollment keys (0008), checkout attempts (0009), erasure protections (0010), feed selection (0011), due queue indexes and collection capacity (0012), and nullable cancellation status (0013). Repeating the migration runner must make no changes.

1. Check [sync cleanup](../docs/runbooks/sync-cleanup.md) and run [private maintenance](../docs/runbooks/private-maintenance.md) before opening the app. Rotate exposed sources and complete cleanup for each environment.
2. Follow [billing reconciliation](../docs/runbooks/billing-reconciliation.md). Confirm the first unpaid renewal for every overdue account. Replaying a processed event is deduplicated. Resolve old open sessions, duplicate subscriptions and unknown prices before allowing checkout or erasure.
3. Start matching app and worker versions under restricted access. Resume signed callbacks and reconcile transitions during downtime. Test entitlement boundaries, downgrade selection, paused feeds and restoration of Supporter. Validate [collection health](../docs/runbooks/collection-health.md) and rehearse [erasure and restore](../docs/runbooks/account-erasure.md) before public access. Assign daily inactivity review and verify the 30-day backup limit.
4. On failure keep traffic and jobs paused. Prefer a reviewed forward correction. An old app can reintroduce unsafe behavior. A database restore loses later writes, requires replay of billing changes and must honor deletion records before reopening. Never restore an unsanitized backup to an exposed service.

Before opening checkout set an explicit COLLECTION_ACCOUNT_LIMIT. At the hourly interval the initial live ceiling is one or two accounts. Shorter intervals can lower it. Missing or unsupported values stop new live reservations. Existing accounts and retries retain access. Test keys skip this check unless configured. Review [capacity measurements](../docs/runbooks/collection-capacity.md) before choosing a limit. After migration, use the [renewal reconciliation procedure](../docs/runbooks/billing-reconciliation.md) before relying on renewal labels for older subscriptions.

New failed renewals have at most 168 hours of grace from Stripe’s item period start. Retries and later unpaid periods cannot extend it. Earlier cancellation or an earlier period end takes priority. A paid recovery clears the deadline. The raw subscription period stays in billing_subscriptions. The effective end controls the reader, sync, Supporter limits and collector. A past-due account with expired access is directed to its existing billing portal, preventing an additional checkout while Stripe can retry.

The worker rechecks eligibility at job selection and before loading the source. A private feed needs an eligible account and a shared public source needs at least one eligible subscriber. Expiry leaves the jobs in place for automatic resumption on the next due check after payment. Collection requires a dated entitlement, including for manually provisioned test accounts.

The staging deployment script generates a shared `STAGING_COLLECTION_TOKEN` for each pair of deployments. After saving subscriptions or accepting a manual refresh, the preview sends the affected IDs to the authenticated collector at `https://rssfitness-staging-jobs.vercel.app/api/cron/collect`. The token is separate from the cron secret. Deploy both projects together. Older previews fall back to scheduled collection. In a combined deployment, the app runs the same worker after responding using `DATABASE_URL_WORKER`.

Staging and local development can share this test database only. Their private feed keys, listings and worker leases are scoped separately. Public subscriptions, folder metadata, account settings and billing remain shared. Restart local workers on the updated code before using both. Legacy databases without the retention policy skip public pruning until baselined.

## Private feed keys

Store FEED_KEYRING as a sensitive server variable. Use JSON shaped like `{"current":"v1","keys":{"v1":"<64 lowercase hex digits>"}}`. Generate each version independently from 32 cryptographically random bytes using a trusted secret manager. Keep an encrypted recovery copy outside the database. The database column kms_key_id retains its historical name. Values such as preview:v1 and production:v1 identify the wrapping key. AES-256-GCM binds the URL, optional bearer token and data key to their account, feed and purpose. Password authentication is unsupported. Old password entries require removal and re-enrollment with a publisher-issued link.

To rotate, add v2 to both processes with v1 still current, deploy, then switch current to v2 on both and deploy again. The collector rewraps each data key on its next decryption. Keep v1 until all affected rows and required backup generations are accounted for. Use the restricted worker in the proper account context to verify key versions. Restore the previous keyring before restoring an older backup. Lost keys cannot be regenerated.

## Database setup

Use a dedicated PostgreSQL database with pgcrypto support. Take a snapshot first. Create two different restricted LOGIN roles through the provider, with inheritance and without ownership, admin, role creation or RLS bypass privileges. Create fresh credentials for each environment.

- Set `RSS_NEON_PROJECT_ID` independently from the database URL on each hosted service and in each migration environment. For migrations also set `RSS_NEON_BRANCH_ID` to the intended destination branch ID. This pin is optional on runtime connections. Each new pooled connection checks the Neon identity and the expected restricted role. The migration CLI checks the destination before taking a lock or applying SQL. These checks catch configuration mistakes. Only provider grants limit what a leaked credential can do.
- Put the direct TLS owner URL only in a protected release environment as `MIGRATION_DATABASE_URL`. Set `APP_LOGIN_ROLE` and `WORKER_LOGIN_ROLE` to the two login names. The runner applies role memberships when those names are provided. Without them it sets up the group roles only.
- For GitHub Actions, configure protected environments `database-staging` and `database-production`, restricted to main with required reviewers. Set the owner URL as an environment secret and the login names as environment variables. Run **Apply Pro database migrations** from main, first for staging. The workflow is manual and never runs on pull requests.
- Alternatively run `npm ci --prefix pro` then `node pro/db/migrate.js` from the repository root with the same release environment. The runner uses a transaction, an advisory lock and checksums. Add new numbered files under `db/migrations`. Never edit an applied migration or roles.sql.
- For a previously hand-installed schema only, first compare it to 0001, check role ownership and test on a disposable clone. Run `node pro/db/migrate.js --baseline-existing` once. Install dev dependencies for this one-time check. It compares tables, columns, constraints, indexes, row security, triggers and functions against an ephemeral PostgreSQL database built from 0001. It checks table ownership before recording the baseline and applying grants and later migrations. Investigate any mismatch before proceeding. Normal migrations do not need dev dependencies. Account-specific test data encrypted with LOCAL_FEED_KEY cannot be moved to production. Re-enroll private feeds in production using a new keyring.
- Runtime `DATABASE_URL` and `DATABASE_URL_WORKER` must be the corresponding restricted, pooled TLS connections. Never provide the owner URL to the web build or worker. For rollback, revert the deployment to a compatible build and use a tested database restore or forward fix. There is no destructive down migration.

## Storage and recovery

The collector and public-to-private conversion share an account lock. Each account has 250,000,000 bytes for private article IDs, URLs, titles, body text, markup and image metadata, including stars. Local and hosted test keys have separate scopes. Database overhead, shared public content (including public stars), downloaded full text and external media are outside this allowance. Monitor shared growth separately. This is a logical content limit, not a database size guarantee.

A private update that exceeds the limit rolls back as a batch. The worker clears conditional fetch validators, reports the limit to the reader and retries on schedule. Normal cleanup still runs. On refresh, unstarred private articles expire after 60 days or after 14 days if read and unchanged. Shared public articles expire on refresh after 60 days unless starred. Inactive sources can retain data beyond these windows. Both readers fetch the newest 100 entries per feed plus older stars. Web backup covers this window and can contain sensitive article or media links. It omits private subscription addresses and credentials.

Before migrations, retain a provider recovery point and a separately encrypted copy of all applicable key versions. Restore into an isolated database with scheduling and billing disabled. Check the schema, grants, tenant isolation, counts, stars and decryption using the matching keyring. Never print private URLs. Test collection only with a synthetic feed. Compare the restored state to the recovery point before redirecting traffic. A key backup bound to a developer's Windows account is insufficient for production.

## Runtime and billing

Use [the environment template](.env.example). Only the Clerk publishable key belongs in a public variable. Supply server secrets through Vercel environment settings. Use separate keyrings for staging and production. Never deploy LOCAL_FEED_KEY.

Existing subscriptions without a tier default to Pro. Both services need the same four distinct price IDs in `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_YEARLY`, `STRIPE_PRICE_PLUS_MONTHLY` and `STRIPE_PRICE_PLUS_YEARLY`.

Supporter retains the stored tier `plus` and the existing plan IDs. When replacing prices, preserve the old IDs in `STRIPE_LEGACY_PRICE_PLUS_MONTHLY` and `STRIPE_LEGACY_PRICE_PLUS_YEARLY` on both services. Existing customers keep their original prices and access. Do not migrate them automatically. Review unsettled checkout reservations before cutover. A retired price with an unknown session outcome requires [billing reconciliation](../docs/runbooks/billing-reconciliation.md).

The branch-restricted GitHub environment `pro-staging` supplies one `STAGING_STRIPE_CATALOG` JSON variable. Include exactly the six sandbox price ID keys above plus `STRIPE_PORTAL_CONFIGURATION`. Keep credentials out of the variable. Verify app ownership, mode, product names, metadata and terms against the [sandbox checklist](STRIPE_SANDBOX.md). The staging workflow passes the price IDs to the jobs service first, then to the web service with its dedicated portal ID. These deployment overrides take precedence over older project defaults. Use the workflow for both services. A direct rebuild from older settings can select stale prices.

If cutover fails, pause new sales, retain the union of recognized prices for existing customers, and verify the pending checkout and webhook queues before retrying. A rollback must preserve support for subscriptions created on either price. Restore the matching offer copy, primary IDs and portal together. Do not repoint a live target at a sandbox catalog.

Configure Clerk redirects for the exact deployment domain, the Stripe portal and a signed subscription webhook at `/api/webhooks/stripe`. See [sandbox tests](STRIPE_SANDBOX.md). With the intended environment injected, run `npm --prefix pro run check:deploy -- --staging-web`, substituting `--staging-jobs` on the jobs service or `--live` on the combined production service. This checks configuration shape only. Never export production secrets into a public CI job. Keep LIVE_CHECKOUT unset until launch approval, private support at support@rss.fitness, provider settings, retention and all release checks are verified. Only the explicit value `enabled` opens live sales. Removing it stops new requests. Existing hosted sessions still need separate review.

Vercel Cron calls `/api/cron/collect` each minute in production. Set a random `CRON_SECRET` with at least 32 characters. Use a separate staging project for scheduled tests. Do not run the long-lived worker alongside the scheduled collector by default. For local development use `npm run worker` from pro. Restart it after code or key changes.

`FEED_REFRESH_MINUTES` defaults to 60 and accepts integers from 15 through 1440. At 15 minutes each active source is eligible for 96 scheduled checks per day instead of 24. Public sources are shared, private sources count per account. Unchanged feeds may return 304. Failures back off. Each cron run starts at most ten batches of four public and four private jobs, subject to a 45-second budget for starting batches. This caps each pool at 40 starts per minute even under ideal conditions. Monitor overdue jobs, failures, function duration, database size and provider budgets. Lower intervals only with measured headroom. See [cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

## Release checklist

### Script policy trial

The hosted renderer can lose both standard policy request headers even when local builds pass. The proxy replaces `x-rss-script-policy` on every dynamic document with the same generated policy. A Turbopack loader adapts only Next’s nonce source selection at build time and keeps the framework nonce parser. It does not modify installed files. Review this adapter at every Next upgrade and remove it when standard forwarding works on staging. Check the raw HTML for all framework and inline script nonces in addition to exercising both browsers. Never copy an incoming client nonce into a response or add nonces to arbitrary rendered HTML.

The app keeps the enforced frame, base and object restrictions. The additional script policy is report-only. Dynamic pages use an independently generated nonce for every document, including Next, Clerk and theme scripts. These pages require dynamic rendering and cannot share cached HTML. Static landing files use same-origin scripts. Keep private documents out of shared caches.

Run the production build and `npm --prefix pro run test:smoke -- --demo` in an isolated checkout with both lockfiles installed. The test checks nonce reuse and header substitution, renders both readers, checks media, and inserts one harmless untrusted script into loopback HTML to confirm violation detection without blocking execution. The test records only directive and disposition. The reporting group has no network endpoint. Browser reports can contain private URLs and must stay local.

Before considering enforcement, use disposable staging profiles to exercise actual sign-in, account switching, protected redirects, portal return, checkout, external media and browser navigation. Inspect local securitypolicyviolation events. Record only aggregate directive counts and disposition. Do not upload reports, page addresses, script samples, tokens or nonces. Revisit the policy if any legitimate script is flagged. A violation-free synthetic trial alone does not authorize enforcement.

### Deployment checks

- Run `node tests/check-secrets.js --history`, both production npm audits, root `npm test`, `npm --prefix pro test`, `npm --prefix pro run vercel-build` and `npm --prefix pro run test:smoke`. The smoke test disables Clerk and only checks public pages and rejected anonymous requests. Pattern scans cannot prove that a repository contains no credentials. Enable GitHub push protection and review the staged diff.
- Have an independent reviewer exercise two separate accounts, device approval, session revocation, offline sync and replay, account switching, private feed encryption and deletion, feed ordering and large libraries against staging. Confirm a real scheduled run and playback of an authorized test podcast. Check that old token-bearing URLs are rotated and removed from shared data before importing any existing database.
- Test checkout, cancellation, renewal, price changes and replayed Stripe events using test prices. Check provider logs for accidental private data. Confirm backups and restore behavior.
- Before paid rollout, confirm storage behavior in both readers and review shared catalog growth, inactive source cleanup, account deletion and export. Signing out and canceling billing do not erase an account. Define the recovery window and verify the deletion process before accepting payments.
